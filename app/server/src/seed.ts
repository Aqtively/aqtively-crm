import crypto from 'node:crypto';
import { config } from './config.js';
import { closeDb, withTenant } from './db.js';
import { hashPassword } from './auth.js';
import { createLead } from './leads.js';
import { ingestBooking } from './bookings.js';
import type { LeadInput } from './schemas.js';

const uuid = () => crypto.randomUUID();

const CONSENT_EN =
  'I agree to be contacted by phone, text message and email about life insurance options. I understand I can opt out at any time.';
const CONSENT_ES =
  'Acepto que me contacten por teléfono, mensaje de texto y correo electrónico sobre opciones de seguros de vida. Entiendo que puedo darme de baja en cualquier momento.';

function atToday(hourUtc: number): Date {
  const d = new Date();
  d.setUTCHours(hourUtc, 0, 0, 0);
  return d;
}
function minutesAgo(n: number): Date {
  return new Date(Date.now() - n * 60 * 1000);
}
function hoursAgo(n: number): Date {
  return new Date(Date.now() - n * 3600 * 1000);
}
function daysAgo(n: number): Date {
  return new Date(Date.now() - n * 24 * 3600 * 1000);
}

const SOURCES: { key: string; label: string; channel: string }[] = [
  { key: 'website_main', label: 'Website', channel: 'website' },
  { key: 'meta_lead_ads', label: 'Meta Lead Ads', channel: 'meta_lead_ads' },
  { key: 'referral', label: 'Referral', channel: 'referral' },
  { key: 'vendor_a', label: 'Lead Vendor A', channel: 'vendor' },
  { key: 'manual', label: 'Manual', channel: 'manual' },
  { key: 'calendar_booking', label: 'Calendar booking', channel: 'other' },
  { key: 'other', label: 'Other', channel: 'other' },
];

const CAMPAIGNS: { name: string; utm: string }[] = [
  { name: 'final-expense-fl', utm: 'final-expense-fl' },
  { name: 'final-expense-es', utm: 'final-expense-es' },
  { name: 'mortgage-protection', utm: 'mortgage-protection' },
  { name: 'term-life', utm: 'term-life' },
  { name: 'iul-retirement', utm: 'iul-retirement' },
];

export async function seed(): Promise<{
  tenantName: string;
  ownerEmail: string;
  ownerCreated: boolean;
  leadsInserted: number;
  apiKeyReady: boolean;
}> {
  if (!config.ownerPassword) {
    throw new Error('OWNER_PASSWORD is not set. Add it to app/.env before seeding.');
  }
  const ownerEmailNorm = config.ownerEmail.trim().toLowerCase();

  return withTenant(config.tenantId, async (client) => {
    await client.query(
      `insert into tenants (id, name, default_locale) values ($1, $2, 'en')
       on conflict (id) do nothing`,
      [config.tenantId, config.tenantName],
    );

    // Sources
    const sourceIds = new Map<string, string>();
    for (const s of SOURCES) {
      const { rows } = await client.query(
        `insert into lead_sources (id, tenant_id, source_key, label, channel)
         values ($1, $2, $3, $4, $5)
         on conflict (tenant_id, source_key) do update set label = excluded.label, channel = excluded.channel
         returning id`,
        [uuid(), config.tenantId, s.key, s.label, s.channel],
      );
      sourceIds.set(s.key, rows[0].id);
    }

    // Campaigns
    for (const c of CAMPAIGNS) {
      const existing = await client.query('select id from campaigns where utm_campaign = $1 and tenant_id = $2 limit 1', [c.utm, config.tenantId]);
      if (!existing.rows[0]) {
        await client.query(
          'insert into campaigns (id, tenant_id, lead_source_id, name, utm_campaign) values ($1, $2, $3, $4, $5)',
          [uuid(), config.tenantId, sourceIds.get('website_main'), c.name, c.utm],
        );
      }
    }

    // Owner
    const existingOwner = await client.query('select id from users where email_normalized = $1 and tenant_id = $2', [ownerEmailNorm, config.tenantId]);
    let ownerId: string;
    let ownerCreated = false;
    if (existingOwner.rows[0]) {
      ownerId = existingOwner.rows[0].id;
      if (process.env.OWNER_PASSWORD_RESET === 'true') {
        await client.query('update users set password_hash = $1 where id = $2', [await hashPassword(config.ownerPassword), ownerId]);
      }
    } else {
      ownerId = uuid();
      await client.query(
        `insert into users (id, tenant_id, email, email_normalized, password_hash, full_name, role, locale)
         values ($1, $2, $3, $4, $5, $6, 'owner', 'en')`,
        [ownerId, config.tenantId, config.ownerEmail, ownerEmailNorm, await hashPassword(config.ownerPassword), config.ownerName],
      );
      ownerCreated = true;
    }

    // Demo ingest API key for the website source.
    let apiKeyReady = false;
    if (config.demoIngestKey) {
      const keyHash = crypto.createHash('sha256').update(config.demoIngestKey).digest('hex');
      const existingKey = await client.query('select id from api_keys where key_hash = $1 and tenant_id = $2', [keyHash, config.tenantId]);
      if (!existingKey.rows[0]) {
        await client.query(
          `insert into api_keys (id, tenant_id, lead_source_id, label, key_prefix, key_hash)
           values ($1, $2, $3, $4, $5, $6)`,
          [uuid(), config.tenantId, sourceIds.get('website_main'), 'Demo website form', config.demoIngestKey.slice(0, 10), keyHash],
        );
      }
      apiKeyReady = true;
    }

    const leadCount = await client.query('select count(*) as n from leads where tenant_id = $1', [config.tenantId]);
    let leadsInserted = 0;

    if (leadCount.rows[0].n === 0) {
      const consent = (channels: string[], text: string, purpose: 'marketing' | 'service' = 'marketing') =>
        channels.map((channel) => ({
          channel: channel as 'call' | 'sms' | 'email',
          purpose,
          status: 'granted' as const,
          text,
          source: 'demo_website_form',
          evidence: { ip: '203.0.113.10', form: 'demo_form' },
        }));

      interface DemoLead {
        input: LeadInput;
        sourceKey: string;
        firstSeenAt: Date;
        stage?: string;
        lastContactedAt?: Date;
        nextStepLabel?: string;
        nextStepAt?: Date;
        callNote?: string;
        note?: string;
      }

      const demo: DemoLead[] = [
        {
          sourceKey: 'website_main',
          firstSeenAt: daysAgo(1),
          stage: 'contacted',
          lastContactedAt: hoursAgo(2),
          nextStepLabel: 'Call back today, 4:00 PM',
          nextStepAt: atToday(16),
          callNote: 'Outbound call · 6 min 12 sec · disposition: call back',
          input: {
            first_name: 'Maria', last_name: 'Lopez',
            email: 'maria.lopez@example.com', phone: '+1 813-555-0142',
            city: 'Tampa', state: 'FL', zip: '33607',
            product_interest: 'final_expense',
            attribution: {
              utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'final-expense-fl',
              landing_page_url: 'https://garcialife.com/final-expense', referrer: 'https://www.google.com/',
            },
            consent: consent(['call', 'sms', 'email'], CONSENT_EN),
            metadata: { form: 'final-expense-landing' },
          },
        },
        {
          sourceKey: 'meta_lead_ads',
          firstSeenAt: minutesAgo(10),
          stage: 'new',
          input: {
            first_name: 'James', last_name: 'Carter',
            email: 'jcarter@example.com', phone: '+1 727-555-0198',
            city: 'St. Petersburg', state: 'FL', zip: '33701',
            product_interest: 'mortgage_protection',
            attribution: {
              utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'mortgage-protection',
              fbclid: 'demo_fbclid_001', fb_form_id: 'demo_form_mp',
            },
            consent: consent(['call'], CONSENT_EN),
            metadata: { platform: 'meta_lead_ads' },
          },
        },
        {
          sourceKey: 'referral',
          firstSeenAt: daysAgo(2),
          stage: 'appointment_scheduled',
          lastContactedAt: daysAgo(1),
          nextStepLabel: 'Meeting Thursday 10:00 AM',
          nextStepAt: new Date(Date.now() + 2 * 24 * 3600 * 1000),
          callNote: 'Outbound call · 14 min 30 sec · disposition: appointment set',
          input: {
            first_name: 'Diane', last_name: 'Brooks',
            email: 'dianeb@example.com', phone: '+1 941-555-0177',
            city: 'Sarasota', state: 'FL', zip: '34236',
            product_interest: 'iul',
            attribution: { campaign_key: 'client-referral', referrer: 'referral: R. Patel' },
            consent: consent(['call', 'email'], CONSENT_EN),
            metadata: { referred_by: 'R. Patel' },
          },
        },
        {
          sourceKey: 'website_main',
          firstSeenAt: minutesAgo(35),
          stage: 'new',
          input: {
            first_name: 'Robert', last_name: 'Nguyen',
            email: 'r.nguyen@example.com', phone: '+1 512-555-0116',
            city: 'Austin', state: 'TX', zip: '78701',
            product_interest: 'term_life',
            attribution: { utm_source: 'google', utm_medium: 'organic', utm_campaign: 'term-life', landing_page_url: 'https://garcialife.com/term-life' },
            consent: consent(['call', 'sms'], CONSENT_EN),
          },
        },
        {
          sourceKey: 'vendor_a',
          firstSeenAt: daysAgo(3),
          stage: 'contact_attempted',
          lastContactedAt: daysAgo(2),
          nextStepLabel: 'Attempt 2 of 5 · tomorrow',
          nextStepAt: new Date(Date.now() + 24 * 3600 * 1000),
          callNote: 'Outbound call · no answer · disposition: left voicemail',
          note: 'Purchased lead. Confirm consent proof with vendor before second call.',
          input: {
            first_name: 'Angela', last_name: 'Foster',
            email: 'afoster@example.com', phone: '+1 863-555-0135',
            city: 'Lakeland', state: 'FL', zip: '33801',
            product_interest: 'final_expense',
            attribution: { campaign_key: 'vendor-a-batch-14' },
            consent: consent(['call'], CONSENT_EN),
            metadata: { vendor: 'Vendor A', batch: '14' },
          },
        },
        {
          sourceKey: 'website_main',
          firstSeenAt: daysAgo(4),
          stage: 'needs_analysis',
          lastContactedAt: daysAgo(1),
          nextStepLabel: 'Send illustration request',
          nextStepAt: atToday(15),
          callNote: 'Outbound call · 18 min 40 sec · disposition: needs analysis done',
          note: 'Wants living benefits rider. Confirm with carrier before presenting numbers.',
          input: {
            first_name: 'Kevin', last_name: "O'Neal",
            email: 'kevin.o@example.com', phone: '+1 727-555-0122',
            city: 'Clearwater', state: 'FL', zip: '33755',
            product_interest: 'living_benefits',
            attribution: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'iul-retirement', landing_page_url: 'https://garcialife.com/living-benefits' },
            consent: consent(['call', 'sms', 'email'], CONSENT_EN),
          },
        },
        {
          sourceKey: 'referral',
          firstSeenAt: daysAgo(21),
          stage: 'issued',
          lastContactedAt: daysAgo(2),
          nextStepLabel: 'Welcome call + referral ask',
          nextStepAt: new Date(Date.now() + 3 * 24 * 3600 * 1000),
          callNote: 'Outbound call · 9 min 05 sec · disposition: policy issued, welcome call done',
          input: {
            first_name: 'Patricia', last_name: 'Sims',
            email: 'psims@example.com', phone: '+1 941-555-0164',
            city: 'Bradenton', state: 'FL', zip: '34205',
            product_interest: 'whole_life',
            attribution: { campaign_key: 'client-referral' },
            consent: consent(['call', 'sms', 'email'], CONSENT_EN),
          },
        },
        {
          sourceKey: 'meta_lead_ads',
          firstSeenAt: minutesAgo(9),
          stage: 'new',
          input: {
            first_name: 'Daniel', last_name: 'Kim',
            email: 'dkim@example.com', phone: '+1 813-555-0189',
            city: 'Tampa', state: 'FL', zip: '33609',
            product_interest: 'final_expense',
            attribution: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'final-expense-fl', fbclid: 'demo_fbclid_002', fb_form_id: 'demo_form_fe' },
            consent: consent(['call'], CONSENT_EN),
          },
        },
        {
          sourceKey: 'website_main',
          firstSeenAt: hoursAgo(5),
          stage: 'contacted',
          lastContactedAt: hoursAgo(1),
          nextStepLabel: 'Llamar hoy a las 5:00 PM',
          nextStepAt: atToday(17),
          callNote: 'Llamada saliente · 7 min 20 seg · resultado: volver a llamar',
          input: {
            first_name: 'Sofia', last_name: 'Ramirez',
            email: 'sofia.ramirez@example.com', phone: '+1 602-555-0173',
            city: 'Phoenix', state: 'AZ', zip: '85004',
            product_interest: 'final_expense',
            attribution: {
              utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'final-expense-es',
              landing_page_url: 'https://garcialife.com/seguro-final-es',
            },
            consent: consent(['call', 'sms', 'email'], CONSENT_ES),
            metadata: { preferred_language: 'es', form: 'final-expense-es' },
          },
        },
        {
          sourceKey: 'website_main',
          firstSeenAt: daysAgo(2),
          stage: 'contact_attempted',
          lastContactedAt: daysAgo(1),
          nextStepLabel: 'Attempt 2 of 5 · tomorrow',
          nextStepAt: new Date(Date.now() + 24 * 3600 * 1000),
          callNote: 'Outbound call · no answer · disposition: left voicemail',
          input: {
            first_name: 'Michael', last_name: 'Johnson',
            email: 'michael.j@example.com', phone: '+1 614-555-0155',
            city: 'Columbus', state: 'OH', zip: '43215',
            product_interest: 'iul',
            attribution: { utm_source: 'google', utm_medium: 'organic', utm_campaign: 'iul-retirement' },
            consent: consent(['call', 'email'], CONSENT_EN),
          },
        },
        {
          sourceKey: 'meta_lead_ads',
          firstSeenAt: hoursAgo(6),
          stage: 'new',
          input: {
            first_name: 'Emily', last_name: 'Chen',
            email: 'emily.chen@example.com', phone: '+1 408-555-0143',
            city: 'San Jose', state: 'CA', zip: '95113',
            product_interest: 'term_life',
            attribution: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'term-life', fbclid: 'demo_fbclid_003', fb_form_id: 'demo_form_tl' },
            consent: consent(['call'], CONSENT_EN),
          },
        },
        {
          sourceKey: 'referral',
          firstSeenAt: daysAgo(6),
          stage: 'presentation',
          lastContactedAt: hoursAgo(3),
          nextStepLabel: 'Follow up on presentation',
          nextStepAt: new Date(Date.now() + 24 * 3600 * 1000),
          callNote: 'Outbound call · 22 min 10 sec · disposition: presentation done, decide tomorrow',
          input: {
            first_name: 'David', last_name: 'Williams',
            email: 'd.williams@example.com', phone: '+1 212-555-0118',
            city: 'New York', state: 'NY', zip: '10001',
            product_interest: 'mortgage_protection',
            attribution: { campaign_key: 'client-referral' },
            consent: consent(['call', 'sms'], CONSENT_EN),
          },
        },
      ];

      for (const d of demo) {
        const res = await createLead(client, config.tenantId, d.input, {
          sourceKey: d.sourceKey,
          assignedUserId: ownerId,
          actorType: 'system',
          firstSeenAt: d.firstSeenAt,
        });
        if (!d.stage) {
          // Still set next step for some "new" leads? Keep new leads without next step.
          leadsInserted += 1;
          continue;
        }
        await client.query(
          'update leads set status = $1, last_contacted_at = $2, next_step_label = $3, next_step_at = $4 where id = $5 and tenant_id = $6',
          [d.stage, d.lastContactedAt ?? null, d.nextStepLabel ?? null, d.nextStepAt ?? null, res.leadId, config.tenantId],
        );
        if (d.lastContactedAt) {
          await client.query(
            `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, occurred_at, actor_user_id)
             values ($1, $2, $3, $4, 'call', $5, $6, $7)`,
            [uuid(), config.tenantId, res.leadId, res.personId, d.callNote ?? 'Outbound call', d.lastContactedAt, ownerId],
          );
        }
        if (d.note) {
          await client.query(
            `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, occurred_at, actor_user_id)
             values ($1, $2, $3, $4, 'note', $5, $6, $7)`,
            [uuid(), config.tenantId, res.leadId, res.personId, d.note, d.lastContactedAt ?? d.firstSeenAt, ownerId],
          );
        }
        leadsInserted += 1;
      }

      // One demo calendar booking so the Bookings page is not empty on first run.
      const demoStart = new Date(Date.now() + 2 * 24 * 3600 * 1000);
      demoStart.setUTCHours(15, 0, 0, 0);
      const demoEnd = new Date(demoStart.getTime() + 30 * 60 * 1000);
      await ingestBooking(
        client,
        config.tenantId,
        {
          event: 'invitee.created',
          payload: {
            uri: 'https://api.calendly.com/scheduled_events/demo/invitees/demo-001',
            name: 'Diane Brooks',
            email: 'dianeb@example.com',
            timezone: 'America/New_York',
            event: {
              name: 'Life insurance review',
              start_time: demoStart.toISOString(),
              end_time: demoEnd.toISOString(),
              location: { join_url: 'https://meet.example.com/demo-review' },
            },
          },
        },
        { actorType: 'system' },
      );
    }

    return {
      tenantName: config.tenantName,
      ownerEmail: config.ownerEmail,
      ownerCreated,
      leadsInserted,
      apiKeyReady,
    };
  });
}

// Allow `npm run seed`.
if (process.argv[1] && process.argv[1].endsWith('seed.ts')) {
  seed()
    .then((s) => {
      console.log(
        `Seed done: owner=${s.ownerEmail} (${s.ownerCreated ? 'created' : 'existing'}), demo leads inserted=${s.leadsInserted}, api key ready=${s.apiKeyReady}`,
      );
      return closeDb();
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
