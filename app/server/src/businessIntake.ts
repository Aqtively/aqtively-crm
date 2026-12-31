import crypto from 'node:crypto';
import type { Db } from './db.js';
import { createLead } from './leads.js';
import { createBusiness } from './business.js';
import { saveAssessment } from './businessAssessment.js';
import type { BusinessAssessmentIntake, LeadInput } from './schemas.js';

/**
 * Website intake for the Business Protection assessment (Prospectier).
 * One request creates (or finds) the lead, creates (or finds) the business record linked
 * to that lead, saves the 12 answers and writes a timeline note on the lead.
 */

export interface BusinessAssessmentIntakeResult {
  leadId: string;
  personId: string | null;
  businessId: string;
  readinessScore: number;
  readinessBand: string;
  leadCreated: boolean;
  businessCreated: boolean;
  idempotent: boolean;
  possibleDuplicate: boolean;
  doNotContact: boolean;
}

export async function ingestBusinessAssessment(
  client: Db,
  tenantId: string,
  input: BusinessAssessmentIntake,
  opts: {
    sourceKey: string;
    assignedUserId: string | null;
    idempotencyKey: string | null;
    ip?: string | null;
    userAgent?: string | null;
  },
): Promise<BusinessAssessmentIntakeResult> {
  const b = input.business ?? {};
  const leadInput: LeadInput = {
    first_name: input.first_name,
    last_name: input.last_name,
    email: input.email ?? null,
    phone: input.phone ?? null,
    city: input.city ?? b.city ?? null,
    state: input.state ?? b.state ?? null,
    zip: input.zip ?? b.zip ?? null,
    contact_type: 'business',
    company_name: b.name ?? null,
    product_interest: input.product_interest ?? 'business_protection',
    language: input.language ?? 'en',
    attribution: input.attribution,
    consent: input.consent,
    metadata: {
      ...(input.metadata ?? {}),
      assessment_source: 'website',
      assessment: input.answers,
    },
  };

  const lead = await createLead(client, tenantId, leadInput, {
    sourceKey: opts.sourceKey,
    assignedUserId: opts.assignedUserId,
    idempotencyKey: opts.idempotencyKey,
    actorType: 'api',
    ip: opts.ip,
    userAgent: opts.userAgent,
  });

  const existing = await client.query(
    'select id from businesses where lead_id = $1 and tenant_id = $2 limit 1',
    [lead.leadId, tenantId],
  );
  let businessId: string;
  let businessCreated = false;
  if (existing.rows[0]) {
    businessId = String(existing.rows[0].id);
  } else {
    const business = await createBusiness(
      client,
      tenantId,
      {
        name: (b.name && b.name.trim()) || `${input.first_name} ${input.last_name}`.trim(),
        dba: b.dba ?? null,
        entity_type: b.entity_type ?? null,
        industry: b.industry ?? null,
        website: b.website ?? null,
        phone: b.phone ?? input.phone ?? null,
        email: b.email ?? input.email ?? null,
        address_line1: b.address_line1 ?? input.address_line1 ?? null,
        city: b.city ?? input.city ?? null,
        state: b.state ?? input.state ?? null,
        zip: b.zip ?? input.zip ?? null,
        years_open: b.years_open ?? null,
        employees: b.employees ?? null,
        annual_revenue: b.annual_revenue ?? null,
        net_profit: b.net_profit ?? null,
        total_debt: b.total_debt ?? null,
        business_value: b.business_value ?? null,
        valuation_source: null,
        buy_sell_status: 'none',
        stage: 'assessment',
        language: input.language === 'es' ? 'es' : 'en',
        lead_id: lead.leadId,
        notes: null,
      },
      opts.assignedUserId,
      opts.ip,
    );
    businessId = business.id;
    businessCreated = true;
  }

  const assessment = await saveAssessment(client, tenantId, businessId, input.answers, {
    userId: opts.assignedUserId,
    ip: opts.ip,
    source: 'website',
  });

  if (!lead.idempotent) {
    await client.query(
      `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, occurred_at)
       values ($1, $2, $3, $4, 'system', $5, $6, $7)`,
      [
        crypto.randomUUID(),
        tenantId,
        lead.leadId,
        lead.personId,
        `Business assessment received: readiness score ${assessment.readiness_score}/100 (${assessment.readiness_band}).`,
        JSON.stringify({
          business_id: businessId,
          readiness_score: assessment.readiness_score,
          readiness_band: assessment.readiness_band,
          source: 'website',
        }),
        new Date().toISOString(),
      ],
    );
  }

  if (!lead.idempotent) {
    try {
      const { afterAssessmentIntake } = await import('./automations.js');
      await afterAssessmentIntake(client, tenantId, {
        leadId: lead.leadId,
        businessId,
        personId: lead.personId,
        businessName: (b.name && b.name.trim()) || `${input.first_name} ${input.last_name}`.trim(),
        language: input.language === 'es' ? 'es' : 'en',
        readinessScore: assessment.readiness_score,
        readinessBand: assessment.readiness_band,
        answers: input.answers as unknown as Record<string, unknown>,
        estimates: assessment.results?.estimates as unknown as Record<string, unknown>[],
        recommended: (assessment.results?.recommendations ?? []).map((r) => r.key),
        state: b.state ?? input.state ?? null,
        industry: b.industry ?? null,
      });
    } catch {
      // Prospecting automations are best effort; the intake must still save.
    }
  }

  return {
    leadId: lead.leadId,
    personId: lead.personId,
    businessId,
    readinessScore: assessment.readiness_score,
    readinessBand: assessment.readiness_band,
    leadCreated: lead.created,
    businessCreated,
    idempotent: lead.idempotent,
    possibleDuplicate: lead.possibleDuplicate,
    doNotContact: lead.doNotContact,
  };
}
