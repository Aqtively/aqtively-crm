import type { Db } from './db.js';
import { STAGES } from './constants.js';

const FUNNEL_ADVANCED = [
  'appointment_scheduled', 'appointment_completed', 'needs_analysis', 'presentation',
  'application_submitted', 'underwriting', 'approved', 'issued', 'paid',
];

function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Advanced reports and the daily report. All numbers come from this tenant only. */
export async function getReports(client: Db, tenantId: string) {
  const now = new Date();
  const today = utcDay(now);
  const dayStart = `${today}T00:00:00.000Z`;
  const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const tomorrowIso = tomorrow.toISOString();
  const days: string[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    days.push(utcDay(d));
  }
  const weekStart = `${days[0]}T00:00:00.000Z`;

  const sourcesRes = await client.query(
    `select ls.source_key as key, ls.label,
            count(*) as total,
            coalesce(sum(case when l.last_contacted_at is not null then 1 else 0 end), 0) as contacted,
            coalesce(sum(case when l.status in ('appointment_scheduled','appointment_completed','needs_analysis','presentation','application_submitted','underwriting','approved','issued','paid') then 1 else 0 end), 0) as appointments,
            coalesce(sum(case when l.status in ('issued','paid') then 1 else 0 end), 0) as issued
       from leads l join lead_sources ls on ls.id = l.lead_source_id
      where l.tenant_id = $1 and l.deleted_at is null
      group by ls.source_key, ls.label
      order by total desc, ls.label asc`,
    [tenantId],
  );

  const productsRes = await client.query(
    `select product_interest, count(*) as count
       from leads where tenant_id = $1 and deleted_at is null
      group by product_interest
      order by count desc`,
    [tenantId],
  );

  const stagesRes = await client.query(
    'select status, count(*) as count from leads where tenant_id = $1 and deleted_at is null group by status',
    [tenantId],
  );
  const stageMap = new Map<string, number>();
  for (const row of stagesRes.rows) stageMap.set(row.status as string, Number(row.count));
  const stages = STAGES.map((status) => ({ status, count: stageMap.get(status) ?? 0 }));

  const bookingsRes = await client.query(
    `select
       count(*) as total,
       coalesce(sum(case when status = 'booked' and start_time >= $2 then 1 else 0 end), 0) as upcoming
     from calendar_bookings where tenant_id = $1`,
    [tenantId, now.toISOString()],
  );
  const bookingsByStatus = await client.query(
    'select status, count(*) as count from calendar_bookings where tenant_id = $1 group by status order by count desc',
    [tenantId],
  );

  const callsRes = await client.query(
    `select
       count(*) as total,
       coalesce(sum(case when outcome in ('connected', 'appointment_set', 'callback_requested') then 1 else 0 end), 0) as connected,
       coalesce(sum(case when called_at >= $2 then 1 else 0 end), 0) as today
     from call_logs where tenant_id = $1`,
    [tenantId, dayStart],
  );
  const callsByOutcome = await client.query(
    'select outcome, count(*) as count from call_logs where tenant_id = $1 group by outcome order by count desc',
    [tenantId],
  );

  const inboxRes = await client.query(
    `select
       (select count(*) from conversations where tenant_id = $1) as conversations,
       (select count(*) from conversations where tenant_id = $1 and status = 'open') as open,
       (select count(*) from messages where tenant_id = $1 and direction = 'inbound' and read_at is null) as unread,
       (select count(*) from messages where tenant_id = $1 and direction = 'inbound' and created_at >= $2) as chats_today
     `,
    [tenantId, dayStart],
  );

  const leadsTrend = await client.query(
    `select substr(first_seen_at, 1, 10) as day, count(*) as count
       from leads where tenant_id = $1 and deleted_at is null and first_seen_at >= $2
      group by substr(first_seen_at, 1, 10)`,
    [tenantId, weekStart],
  );
  const callsTrend = await client.query(
    `select substr(called_at, 1, 10) as day, count(*) as count
       from call_logs where tenant_id = $1 and called_at >= $2
      group by substr(called_at, 1, 10)`,
    [tenantId, weekStart],
  );
  const chatsTrend = await client.query(
    `select substr(created_at, 1, 10) as day, count(*) as count
       from messages where tenant_id = $1 and direction = 'inbound' and created_at >= $2
      group by substr(created_at, 1, 10)`,
    [tenantId, weekStart],
  );
  const toMap = (rows: Record<string, any>[]) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(String(r.day), Number(r.count));
    return m;
  };
  const lm = toMap(leadsTrend.rows);
  const cm = toMap(callsTrend.rows);
  const hm = toMap(chatsTrend.rows);
  const trend = days.map((date) => ({ date, leads: lm.get(date) ?? 0, calls: cm.get(date) ?? 0, chats: hm.get(date) ?? 0 }));

  const dailyLeads = await client.query(
    `select
       coalesce(sum(case when first_seen_at >= $2 then 1 else 0 end), 0) as new_leads,
       coalesce(sum(case when status = 'new' and last_contacted_at is null then 1 else 0 end), 0) as not_contacted
     from leads where tenant_id = $1 and deleted_at is null`,
    [tenantId, dayStart],
  );
  const dailyBookings = await client.query(
    'select count(*) as count from calendar_bookings where tenant_id = $1 and created_at >= $2',
    [tenantId, dayStart],
  );

  const tasksRes = await client.query(
    `select l.id as lead_id, l.status, l.next_step_label, l.next_step_at, p.first_name, p.last_name
       from leads l join persons p on p.id = l.person_id
      where l.tenant_id = $1
        and l.deleted_at is null
        and l.status not in ('lost', 'paid')
        and l.next_step_at is not null
        and l.next_step_at < $2
      order by l.next_step_at asc
      limit 15`,
    [tenantId, tomorrowIso],
  );
  const tasks = tasksRes.rows.map((r) => ({
    lead_id: r.lead_id,
    status: r.status,
    first_name: r.first_name,
    last_name: r.last_name,
    next_step_label: r.next_step_label,
    next_step_at: r.next_step_at,
    overdue: String(r.next_step_at) < dayStart,
  }));

  return {
    sources: sourcesRes.rows,
    products: productsRes.rows,
    stages,
    bookings: {
      total: Number(bookingsRes.rows[0]?.total ?? 0),
      upcoming: Number(bookingsRes.rows[0]?.upcoming ?? 0),
      by_status: bookingsByStatus.rows,
    },
    calls: {
      total: Number(callsRes.rows[0]?.total ?? 0),
      connected: Number(callsRes.rows[0]?.connected ?? 0),
      today: Number(callsRes.rows[0]?.today ?? 0),
      by_outcome: callsByOutcome.rows,
    },
    inbox: {
      conversations: Number(inboxRes.rows[0]?.conversations ?? 0),
      open: Number(inboxRes.rows[0]?.open ?? 0),
      unread: Number(inboxRes.rows[0]?.unread ?? 0),
    },
    trend,
    daily: {
      new_leads: Number(dailyLeads.rows[0]?.new_leads ?? 0),
      not_contacted: Number(dailyLeads.rows[0]?.not_contacted ?? 0),
      calls: Number(callsRes.rows[0]?.today ?? 0),
      chats: Number(inboxRes.rows[0]?.chats_today ?? 0),
      bookings: Number(dailyBookings.rows[0]?.count ?? 0),
      date: today,
    },
    tasks,
    funnel_stages: FUNNEL_ADVANCED,
  };
}
