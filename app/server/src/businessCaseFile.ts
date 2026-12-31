import type { Db } from './db.js';
import { getBusinessDetail } from './business.js';

/**
 * Business Protection step 5: the per-business case file.
 * One read shows what is complete, what is missing, the linked lead and the record
 * timeline. Every item comes from the saved business record and its audit events.
 */

export interface CaseFileCheck {
  key: string;
  done: boolean;
}

export interface CaseFileTimelineItem {
  id: string;
  action: string;
  created_at: string;
  actor_name: string | null;
  meta: Record<string, unknown> | null;
}

export interface BusinessCaseFile {
  business_id: string;
  business_name: string;
  generated_at: string;
  completeness: CaseFileCheck[];
  missing: string[];
  percent_complete: number;
  stats: {
    people: number;
    owners: number;
    key_people: number;
    advisors: number;
    coverage: number;
    matches: number;
    chosen_matches: number;
    requirements: { pending: number; requested: number; received: number; not_needed: number };
    documents: number;
    document_bytes: number;
    has_assessment: boolean;
    readiness_score: number | null;
    readiness_band: string | null;
  };
  linked_lead: {
    id: string;
    first_name: string;
    last_name: string;
    status: string;
    phone: string | null;
    email: string | null;
    next_step_label: string | null;
    next_step_at: string | null;
    source_label: string | null;
  } | null;
  timeline: CaseFileTimelineItem[];
}

function parseAfter(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function getBusinessCaseFile(client: Db, tenantId: string, businessId: string): Promise<BusinessCaseFile> {
  const b = await getBusinessDetail(client, tenantId, businessId);

  const owners = b.people.filter((p) => p.ownership_pct !== null).length;
  const requirements = { pending: 0, requested: 0, received: 0, not_needed: 0 };
  for (const m of b.matches) {
    for (const r of m.requirements) requirements[r.status] += 1;
  }
  const chosen = b.matches.filter((m) => m.chosen_carrier !== null).length;
  const hasFinancials =
    b.annual_revenue !== null || b.net_profit !== null || b.total_debt !== null || b.business_value !== null;

  const completeness: CaseFileCheck[] = [
    { key: 'profile', done: Boolean(b.entity_type && b.industry && b.state) },
    { key: 'financials', done: b.annual_revenue !== null && b.net_profit !== null && b.total_debt !== null && b.business_value !== null },
    { key: 'owners', done: b.people.length > 0 && owners > 0 },
    { key: 'key_people', done: b.people.some((p) => p.is_key_person) },
    { key: 'advisors', done: b.advisors.length > 0 },
    { key: 'coverage', done: b.coverage.length > 0 },
    { key: 'assessment', done: b.assessment !== null },
    { key: 'match', done: b.matches.length > 0 },
    { key: 'carrier', done: chosen > 0 },
    { key: 'documents', done: b.documents.length > 0 },
  ];
  const missing = completeness.filter((c) => !c.done).map((c) => c.key);
  const doneCount = completeness.length - missing.length;
  const percent_complete = Math.round((doneCount / completeness.length) * 100);

  let linked_lead: BusinessCaseFile['linked_lead'] = null;
  if (b.lead_id) {
    const leadRes = await client.query(
      `select l.id, p.first_name, p.last_name, l.status, p.phone_e164, p.email_normalized,
              l.next_step_label, l.next_step_at, ls.label as source_label
         from leads l
         join persons p on p.id = l.person_id and p.tenant_id = l.tenant_id
         left join lead_sources ls on ls.id = l.lead_source_id and ls.tenant_id = l.tenant_id
        where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
      [b.lead_id, tenantId],
    );
    const row = leadRes.rows[0];
    if (row) {
      linked_lead = {
        id: String(row.id),
        first_name: String(row.first_name),
        last_name: String(row.last_name),
        status: String(row.status),
        phone: (row.phone_e164 as string | null) ?? null,
        email: (row.email_normalized as string | null) ?? null,
        next_step_label: (row.next_step_label as string | null) ?? null,
        next_step_at: (row.next_step_at as string | null) ?? null,
        source_label: (row.source_label as string | null) ?? null,
      };
    }
  }

  const timelineRes = await client.query(
    `select a.id, a.action, a.occurred_at, a.after, u.full_name as actor_name
       from audit_events a
       left join users u on u.id = a.actor_id and u.tenant_id = a.tenant_id
      where a.tenant_id = $1 and a.entity_type = 'business' and a.entity_id = $2
      order by a.occurred_at desc, a.id desc
      limit 100`,
    [tenantId, businessId],
  );
  const timeline: CaseFileTimelineItem[] = timelineRes.rows.map((row) => ({
    id: String(row.id),
    action: String(row.action),
    created_at: String(row.occurred_at),
    actor_name: (row.actor_name as string | null) ?? null,
    meta: parseAfter(row.after),
  }));

  return {
    business_id: b.id,
    business_name: b.name,
    generated_at: new Date().toISOString(),
    completeness,
    missing,
    percent_complete,
    stats: {
      people: b.people.length,
      owners,
      key_people: b.people.filter((p) => p.is_key_person).length,
      advisors: b.advisors.length,
      coverage: b.coverage.length,
      matches: b.matches.length,
      chosen_matches: chosen,
      requirements,
      documents: b.documents.length,
      document_bytes: b.documents.reduce((sum, d) => sum + d.size_bytes, 0),
      has_assessment: Boolean(b.assessment),
      readiness_score: b.assessment ? b.assessment.readiness_score : null,
      readiness_band: b.assessment ? b.assessment.readiness_band : null,
    },
    linked_lead,
    timeline,
  };
}
