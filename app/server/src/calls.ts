import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { CallLogInput, CallOutcome } from './schemas.js';
import { callWindowForState } from './callWindow.js';

const uuid = () => crypto.randomUUID();

// Stages where a call outcome can move the lead forward. Later stages are never moved back.
const EARLY_STAGES = new Set(['new', 'contact_attempted', 'contacted']);

export function nextStageForCall(current: string, outcome: CallOutcome): string {
  if (!EARLY_STAGES.has(current)) return current;
  if (outcome === 'appointment_set') return 'appointment_scheduled';
  if (outcome === 'connected' || outcome === 'callback_requested') {
    return current === 'new' ? 'contacted' : current;
  }
  return current === 'new' ? 'contact_attempted' : current;
}

/**
 * Preview call list: leads with a phone number that are not suppressed or closed,
 * least-called first, then highest score. No phone line is needed: the page opens
 * the device dialer with a tel: link and the outcome is logged here.
 */
export async function callList(client: Db, tenantId: string) {
  const { rows } = await client.query(
    `select l.id as lead_id, l.status, l.score, l.product_interest, l.next_step_label, l.next_step_at,
            l.first_seen_at, l.last_contacted_at, p.id as person_id, p.first_name, p.last_name,
            p.phone_e164, p.city, p.state,
            ls.label as source_label, ls.source_key,
            (select c.outcome from call_logs c
              where c.lead_id = l.id and c.tenant_id = l.tenant_id
              order by c.called_at desc limit 1) as last_outcome,
            (select c.called_at from call_logs c
              where c.lead_id = l.id and c.tenant_id = l.tenant_id
              order by c.called_at desc limit 1) as last_called_at,
            (select count(*) from call_logs c where c.lead_id = l.id and c.tenant_id = l.tenant_id) as call_count,
            exists (select 1 from person_contact_permissions pcp
                     where pcp.tenant_id = l.tenant_id and pcp.person_id = p.id
                       and pcp.channel = 'call' and pcp.status = 'granted') as has_call_consent
       from leads l
       join persons p on p.id = l.person_id
       join lead_sources ls on ls.id = l.lead_source_id
      where l.tenant_id = $1
        and l.do_not_contact = 0
        and p.dnc = 0
        and l.status not in ('lost', 'paid', 'application_submitted', 'underwriting', 'approved', 'issued')
        and p.phone_e164 is not null and p.phone_e164 <> ''
      order by call_count asc, l.score desc, l.first_seen_at asc
      limit 50`,
    [tenantId],
  );
  const now = new Date();
  return rows.map((row: Record<string, any>) => ({ ...row, ...callWindowForState(row.state, now) }));
}

export async function logCall(
  client: Db,
  tenantId: string,
  leadId: string,
  input: CallLogInput,
  userId: string,
  ip?: string | null,
) {
  const lead = await client.query(
    `select l.id, l.person_id, l.status, p.first_name, p.last_name
       from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 limit 1`,
    [leadId, tenantId],
  );
  const row = lead.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Lead not found.');

  const id = uuid();
  const notes = input.notes?.trim() || null;
  const { rows } = await client.query(
    `insert into call_logs (id, tenant_id, lead_id, person_id, actor_user_id, outcome, notes, duration_seconds)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id, outcome, notes, duration_seconds, called_at`,
    [id, tenantId, leadId, row.person_id, userId, input.outcome, notes, input.duration_seconds ?? null],
  );

  const nextStatus = nextStageForCall(row.status as string, input.outcome);
  await client.query(
    `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, actor_user_id)
     values ($1, $2, $3, $4, 'call', $5, $6, $7)`,
    [
      uuid(), tenantId, leadId, row.person_id,
      notes ? `${input.outcome}: ${notes.length > 480 ? notes.slice(0, 480) + '…' : notes}` : input.outcome,
      JSON.stringify({ call_id: id, outcome: input.outcome, duration_seconds: input.duration_seconds ?? null }),
      userId,
    ],
  );
  if (nextStatus !== row.status) {
    await client.query(
      `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, occurred_at, actor_user_id)
       values ($1, $2, $3, $4, 'stage_change', $5, $6, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), $7)`,
      [
        uuid(), tenantId, leadId, row.person_id,
        `${row.status} → ${nextStatus}`,
        JSON.stringify({ from: row.status, to: nextStatus, reason: 'call_logged' }),
        userId,
      ],
    );
  }

  await client.query(
    `update leads
        set last_contacted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            status = $2,
            updated_at = updated_at
      where id = $1 and tenant_id = $3`,
    [leadId, nextStatus, tenantId],
  );

  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'lead.call_logged', 'lead', $3, $4, $5)`,
    [tenantId, userId, leadId, JSON.stringify({ call_id: id, outcome: input.outcome, status: nextStatus }), ip ?? null],
  );

  return {
    ...rows[0],
    lead_id: leadId,
    lead_name: `${row.first_name} ${row.last_name}`,
    status: nextStatus,
    stage_changed: nextStatus !== row.status,
  };
}

export async function callHistory(client: Db, tenantId: string) {
  const { rows } = await client.query(
    `select c.id, c.lead_id, c.outcome, c.notes, c.duration_seconds, c.called_at,
            p.first_name, p.last_name, p.phone_e164, u.full_name as actor_name
       from call_logs c
       join persons p on p.id = c.person_id
       left join users u on u.id = c.actor_user_id
      where c.tenant_id = $1
      order by c.called_at desc
      limit 100`,
    [tenantId],
  );
  return rows;
}
