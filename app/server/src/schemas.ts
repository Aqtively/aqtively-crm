import { z } from 'zod';
import { CONSENT_CHANNELS, CONSENT_PURPOSES, PRODUCTS, STAGES, STATE_CODES, LEAD_EVENT_TYPES } from './constants.js';

const optionalText = (max: number) => z.string().trim().max(max).optional().nullable();

export const attributionSchema = z.object({
  utm_source: optionalText(120),
  utm_medium: optionalText(120),
  utm_campaign: optionalText(160),
  utm_term: optionalText(160),
  utm_content: optionalText(160),
  referrer: optionalText(1000),
  landing_page_url: optionalText(1000),
  gclid: optionalText(200),
  fbclid: optionalText(200),
  fb_form_id: optionalText(200),
  campaign_key: optionalText(160),
}).optional();

export const consentItemSchema = z.object({
  channel: z.enum(CONSENT_CHANNELS),
  purpose: z.enum(CONSENT_PURPOSES),
  status: z.enum(['granted', 'revoked']),
  text: z.string().trim().min(5).max(2000),
  source: optionalText(80),
  evidence: z.record(z.string(), z.unknown()).optional(),
});

export const CONTACT_TYPES = ['residential', 'business'] as const;
export type ContactType = (typeof CONTACT_TYPES)[number];
export const PHONE_TYPES = ['mobile', 'home', 'work'] as const;
export type PhoneType = (typeof PHONE_TYPES)[number];

// Residential vs business profile. Residential addresses go to the household;
// business name and address go to the company record linked to the person.
const contactProfileFields = {
  contact_type: z.enum(CONTACT_TYPES).optional().nullable(),
  company_name: optionalText(160),
  job_title: optionalText(120),
  address_line1: optionalText(160),
  phone_type: z.enum(PHONE_TYPES).optional().nullable(),
  dnc: z.boolean().optional(),
};

export const leadInputSchema = z.object({
  first_name: z.string().trim().min(1).max(120),
  last_name: z.string().trim().min(1).max(120),
  email: z.string().trim().max(320).optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  city: optionalText(120),
  state: z.string().trim().max(2).refine((v) => !v || STATE_CODES.has(v.toUpperCase()), {
    message: 'invalid_state',
  }).optional().nullable(),
  zip: optionalText(12),
  ...contactProfileFields,
  product_interest: z.enum(PRODUCTS).optional().nullable(),
  language: z.enum(['en', 'es']).optional(),
  next_step_label: optionalText(200),
  next_step_at: z.string().datetime().optional().nullable(),
  attribution: attributionSchema,
  consent: z.array(consentItemSchema).max(20).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type LeadInput = z.infer<typeof leadInputSchema>;

export const manualLeadSchema = leadInputSchema.extend({
  source_key: z.string().trim().max(80).optional(),
});

export const importLeadsSchema = z.object({
  csv: z.string().min(1).max(1_500_000),
  source_key: optionalText(80),
  language: z.enum(['en', 'es']).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().min(3).max(320),
  password: z.string().min(1).max(200),
});

export const signupSchema = z.object({
  agency_name: z.string().trim().min(2, 'Enter your agency name.').max(100),
  full_name: z.string().trim().min(2, 'Enter your full name.').max(120),
  email: z.string().trim().max(320).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address.'),
  password: z.string().min(8, 'Use at least 8 characters.').max(200),
  plan: z.enum(['starter', 'growth', 'agency']),
});

export const localeSchema = z.object({ locale: z.enum(['en', 'es']) });

export const noteSchema = z.object({ body: z.string().trim().min(1).max(4000) });

export const passwordChangeSchema = z.object({
  current_password: z.string().min(1).max(200),
  new_password: z.string().min(8).max(200),
});

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const LOGO_DATA = /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/;
const LOGO_HTTP = /^https?:\/\/[^\s]+$/i;

export const brandingSchema = z.object({
  brand_name: z.string().trim().min(1).max(60),
  brand_tagline: optionalText(80),
  logo_url: z
    .string()
    .trim()
    .max(300000)
    .refine((v) => !v || LOGO_DATA.test(v) || LOGO_HTTP.test(v), { message: 'invalid_logo' })
    .optional()
    .nullable(),
  color_primary: z.string().trim().regex(HEX_COLOR, 'invalid_color'),
  color_accent: z.string().trim().regex(HEX_COLOR, 'invalid_color'),
  color_bg: z.string().trim().regex(HEX_COLOR, 'invalid_color'),
});

// ---------- Phase 2: inbox and website chat ----------
export const chatStartSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: optionalText(320),
  phone: optionalText(40),
  page_url: optionalText(1000),
  message: z.string().trim().min(1).max(2000),
});
export type ChatStartInput = z.infer<typeof chatStartSchema>;

export const chatMessageSchema = z.object({ body: z.string().trim().min(1).max(2000) });
export const inboxReplySchema = z.object({ body: z.string().trim().min(1).max(4000) });

// ---------- Phase 2: call log, reports and AI ----------
export const CALL_OUTCOMES = [
  'connected', 'callback_requested', 'appointment_set', 'voicemail',
  'no_answer', 'not_interested', 'wrong_number',
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

export const callLogSchema = z.object({
  outcome: z.enum(CALL_OUTCOMES),
  notes: optionalText(2000),
  duration_seconds: z.number().int().min(0).max(7200).optional().nullable(),
});
export type CallLogInput = z.infer<typeof callLogSchema>;

export const COACH_SCENARIOS = [
  'final_expense', 'term_life', 'mortgage_protection', 'objection_price', 'objection_no_need',
  'cold_call', 'appointment_setter', 'policy_review', 'term_vs_whole', 'iul_cash_value',
  'retirement_annuity', 'referral_ask', 'health_hesitation', 'follow_up',
  'objection_spouse', 'objection_trust', 'objection_timing', 'objection_group_coverage',
  'death_claim_service', 'beneficiary_change', 'lapse_prevention', 'cash_value_loan',
  'disability_income', 'business_owner_protection', 'single_parent', 'aging_parent_policy',
  'annuity_vs_cd', 'declined_before',
] as const;
// Scenario keys are editable in the control center; the built-in list is the default set.
export type CoachScenario = string;

const coachSlugText = (max: number) => z.string().trim().max(max).regex(/^[a-z0-9][a-z0-9_]*$/).optional().nullable();

export const COACH_DIFFICULTIES = ['easy', 'normal', 'hard', 'expert'] as const;
export type CoachDifficulty = (typeof COACH_DIFFICULTIES)[number];

const aiTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(4000),
});

export const aiModelChoiceSchema = z.string().trim().max(200).optional().nullable();

export const aiAssistantSchema = z.object({
  question: z.string().trim().min(2).max(2000),
  history: z.array(aiTurnSchema).max(10).optional(),
  model: aiModelChoiceSchema,
});
export type AiAssistantInput = z.infer<typeof aiAssistantSchema>;

export const aiCoachSchema = z.object({
  scenario: coachSlugText(80),
  custom_scenario: z.string().trim().min(5).max(500).optional().nullable(),
  difficulty: z.enum(COACH_DIFFICULTIES).optional().nullable(),
  message: z.string().trim().min(1).max(1500),
  history: z.array(aiTurnSchema).max(30).optional(),
  model: aiModelChoiceSchema,
});
export type AiCoachInput = z.infer<typeof aiCoachSchema>;

export const aiScoreSchema = z.object({
  scenario: coachSlugText(80),
  custom_scenario: z.string().trim().min(5).max(500).optional().nullable(),
  difficulty: z.enum(COACH_DIFFICULTIES).optional().nullable(),
  source: z.enum(['roleplay', 'transcript']).optional(),
  transcript: z.string().trim().min(10).max(10000),
  model: aiModelChoiceSchema,
});
export type AiScoreInput = z.infer<typeof aiScoreSchema>;

// ---------- AI Coach Studio: scenario builder, saved scenarios, line coach and plan ----------
export const coachLanguageSchema = z.enum(['en', 'es']).optional().nullable();

export const coachPersonaSchema = z.object({
  name: optionalText(80),
  age: z.number().int().min(18).max(100).optional().nullable(),
  occupation: optionalText(120),
  location: optionalText(120),
  family: optionalText(300),
  situation: optionalText(600),
  goal: optionalText(300),
  main_objection: optionalText(300),
  opening_line: optionalText(500),
  business_ownership: optionalText(300),
  financial_situation: optionalText(300),
  insurance_knowledge: optionalText(300),
  personality: optionalText(200),
  communication_style: optionalText(200),
  emotional_state: optionalText(200),
  initial_interest: optionalText(200),
  budget_sensitivity: optionalText(200),
  objection_frequency: optionalText(200),
  willingness_to_engage: optionalText(200),
  buying_signals: optionalText(300),
  objectives: optionalText(400),
  expected_agent_behavior: optionalText(400),
  evaluation_criteria: optionalText(400),
});
export type CoachPersonaInput = z.infer<typeof coachPersonaSchema>;

export const coachShareSchema = z.object({ shared: z.boolean() });

export const objectionDrillSchema = z.object({
  key: z.string().trim().regex(/^[a-z0-9][a-z0-9_]{1,79}$/),
  message: z.string().trim().min(2).max(1500),
  history: z.array(aiTurnSchema).max(30).optional(),
  model: aiModelChoiceSchema,
});
export type ObjectionDrillInput = z.infer<typeof objectionDrillSchema>;

export const coachScenarioGenSchema = z.object({
  idea: z.string().trim().min(5).max(500),
  difficulty: z.enum(COACH_DIFFICULTIES).optional().nullable(),
  product: z.enum(PRODUCTS).optional().nullable(),
  language: coachLanguageSchema,
  model: aiModelChoiceSchema,
});
export type AiCoachScenarioInput = z.infer<typeof coachScenarioGenSchema>;

export const coachScenarioSaveSchema = z.object({
  name: z.string().trim().min(1).max(80),
  scenario: z.string().trim().min(5).max(500),
  difficulty: z.enum(COACH_DIFFICULTIES).optional().nullable(),
  persona: coachPersonaSchema.optional().nullable(),
});
export type CoachScenarioSaveInput = z.infer<typeof coachScenarioSaveSchema>;

export const coachLineSchema = z.object({
  line: z.string().trim().min(5).max(1500),
  context: optionalText(1000),
  scenario: coachSlugText(80),
  custom_scenario: z.string().trim().min(5).max(500).optional().nullable(),
  language: coachLanguageSchema,
  model: aiModelChoiceSchema,
});
export type AiCoachLineInput = z.infer<typeof coachLineSchema>;

export const coachPlanSchema = z.object({
  focus: optionalText(300),
  language: coachLanguageSchema,
  model: aiModelChoiceSchema,
});
export type AiCoachPlanInput = z.infer<typeof coachPlanSchema>;

// ---------- Team accountability: coaching tasks and the certificate gate ----------
export const COACH_SKILL_KEYS = ['opening', 'discovery', 'accuracy', 'objections', 'compliance', 'next_step'] as const;

export const coachTaskCreateSchema = z.object({
  assigned_to: z.string().uuid(),
  title: z.string().trim().min(2).max(160),
  notes: optionalText(1000),
  skill: coachSlugText(60),
  scenario: coachSlugText(80),
  due_at: z.string().datetime().optional().nullable(),
});
export type CoachTaskCreateInput = z.infer<typeof coachTaskCreateSchema>;

export const coachTaskUpdateSchema = z.object({
  status: z.enum(['open', 'done', 'dismissed']).optional(),
  title: z.string().trim().min(2).max(160).optional(),
  notes: optionalText(1000),
  skill: coachSlugText(60),
  scenario: coachSlugText(80),
  due_at: z.string().datetime().optional().nullable(),
});
export type CoachTaskUpdateInput = z.infer<typeof coachTaskUpdateSchema>;

export const coachGateSchema = z.object({
  enabled: z.boolean(),
  products: z.array(z.enum(PRODUCTS)).max(PRODUCTS.length),
  skills: z.array(z.string().trim().regex(/^[a-z0-9][a-z0-9_]{1,59}$/)).max(12),
});

// ---------- AI Coach control center: editable configuration ----------
export const coachConfigKindSchema = z.enum(['prompt', 'scenario', 'script', 'rubric', 'compliance_rule', 'objection_category', 'objection', 'setting']);

export const coachConfigDraftSchema = z.object({
  title: optionalText(160),
  body: optionalText(20000),
  meta: z.record(z.string(), z.unknown()).optional().nullable(),
  note: optionalText(300),
});
export type CoachConfigDraftInput = z.infer<typeof coachConfigDraftSchema>;

export const coachConfigDuplicateSchema = z.object({
  new_key: z.string().trim().regex(/^[a-z0-9][a-z0-9_]{1,79}$/),
  title: optionalText(160),
});

export const coachConfigRollbackSchema = z.object({ version: z.number().int().min(1) });

export const coachConfigArchiveSchema = z.object({ archived: z.boolean() });

export const coachConfigTestSchema = z.object({
  kind: coachConfigKindSchema,
  item_key: z.string().trim().regex(/^[a-z0-9][a-z0-9_]{1,79}$/),
  title: optionalText(160),
  body: optionalText(20000),
  meta: z.record(z.string(), z.unknown()).optional().nullable(),
  sample: optionalText(3000),
  model: aiModelChoiceSchema,
});
export type CoachConfigTestInput = z.infer<typeof coachConfigTestSchema>;
export type CoachGateInputSchema = z.infer<typeof coachGateSchema>;

// ---------- Phase 4: knowledge base and live call copilot ----------
export const KB_CATEGORIES = ['carrier', 'product', 'underwriting', 'sales', 'training', 'compliance', 'state', 'agency', 'other'] as const;
export const KB_SOURCE_TYPES = ['text', 'file', 'url', 'crm'] as const;

const kbDate = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable();
export const kbDocumentSchema = z.object({
  title: optionalText(160),
  source: optionalText(300),
  category: optionalText(60),
  expiry_date: kbDate,
  text: optionalText(200000),
  file_name: optionalText(160),
  file_base64: z.string().max(8_000_000).optional().nullable(),
});
export type KbDocumentInput = z.infer<typeof kbDocumentSchema>;

export const kbUpdateSchema = kbDocumentSchema.extend({
  source_type: z.enum(['text', 'file', 'crm']).optional().nullable(),
});
export type KbUpdateInput = z.infer<typeof kbUpdateSchema>;

export const kbFetchUrlSchema = z.object({
  url: z.string().trim().min(8).max(1000),
  title: optionalText(160),
  source: optionalText(300),
  category: optionalText(60),
  expiry_date: kbDate,
});
export type KbFetchUrlInput = z.infer<typeof kbFetchUrlSchema>;

export const kbComplianceRuleMetaSchema = z.object({
  issue: z.string().trim().min(1).max(300),
  fix: z.string().trim().max(300).optional(),
  severity: z.enum(['high', 'medium']).optional(),
  rule_type: z.enum(['pattern', 'ai']).optional(),
  source: z.string().trim().max(200).optional(),
  human_review: z.boolean().optional(),
});

export const aiStudySchema = z.object({
  question: z.string().trim().min(2).max(2000),
  history: z.array(aiTurnSchema).max(10).optional(),
  model: aiModelChoiceSchema,
});
export type AiStudyInput = z.infer<typeof aiStudySchema>;

export const liveTurnSchema = z.object({
  speaker: z.enum(['agent', 'client', 'unknown']).optional(),
  text: z.string().trim().min(1).max(1500),
});
export const aiLiveSchema = z.object({
  lead_id: z.string().trim().max(64).optional().nullable(),
  transcript: z.array(liveTurnSchema).min(1).max(40),
  model: aiModelChoiceSchema,
});
export type AiLiveInput = z.infer<typeof aiLiveSchema>;

export const inboxSuggestSchema = z.object({ model: aiModelChoiceSchema });

// ---------- AI case assistant: client profile to product and carrier fit ----------
export const aiCaseSchema = z.object({
  lead_id: z.string().trim().max(64).optional().nullable(),
  age: z.number().int().min(18).max(100),
  sex: z.enum(['male', 'female']).optional().nullable(),
  state: optionalText(2),
  tobacco: z.enum(['no', 'yes', 'quit']).optional().nullable(),
  height: optionalText(20),
  weight: optionalText(20),
  health_conditions: optionalText(600),
  medications: optionalText(400),
  coverage_amount: optionalText(40),
  budget: optionalText(40),
  product_type: z.enum(PRODUCTS).optional().nullable(),
  existing_coverage: optionalText(300),
  goal: optionalText(500),
  notes: optionalText(1200),
  model: aiModelChoiceSchema,
});
export type AiCaseInput = z.infer<typeof aiCaseSchema>;

// ---------- Phase 5: AI voice agents (inbound and outbound calls) ----------
export const VOICE_CALL_STATUSES = ['ringing', 'in_progress', 'completed', 'failed', 'no_answer', 'voicemail'] as const;
export type VoiceCallStatus = (typeof VOICE_CALL_STATUSES)[number];

export const voiceTurnSchema = z.object({
  speaker: z.enum(['agent', 'caller', 'system', 'unknown']).optional(),
  text: z.string().trim().min(1).max(2000),
  at: optionalText(40),
});
export type VoiceTurn = z.infer<typeof voiceTurnSchema>;

export const voiceEventSchema = z.object({
  external_id: z.string().trim().min(1).max(200),
  provider: optionalText(40),
  direction: z.enum(['inbound', 'outbound']).optional(),
  status: z.enum(VOICE_CALL_STATUSES).optional(),
  outcome: z.enum(CALL_OUTCOMES).optional().nullable(),
  lead_id: optionalText(64),
  from_number: optionalText(40),
  to_number: optionalText(40),
  started_at: z.string().datetime({ offset: true }).optional().nullable(),
  ended_at: z.string().datetime({ offset: true }).optional().nullable(),
  duration_seconds: z.number().int().min(0).max(7200).optional().nullable(),
  transcript: z.union([z.array(voiceTurnSchema).max(400), z.string().max(50000)]).optional(),
  summary: optionalText(4000),
  recording_url: optionalText(1000),
  booking_id: optionalText(64),
  job_id: optionalText(64),
});
export type VoiceEventInput = z.infer<typeof voiceEventSchema>;

// ---------- Phase 5: outbound AI dialer queue ----------
export const dialerQueueSchema = z
  .object({
    lead_ids: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
    auto: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).optional(),
    notes: optionalText(500),
  })
  .refine((v) => (v.lead_ids?.length ?? 0) > 0 || v.auto === true, { message: 'lead_ids_required' });
export type DialerQueueInput = z.infer<typeof dialerQueueSchema>;

export const dialerPauseSchema = z.object({ paused: z.boolean() });
export type DialerPauseInput = z.infer<typeof dialerPauseSchema>;

export const dialerClaimSchema = z.object({ worker_id: z.string().trim().max(80).optional() });
export type DialerClaimInput = z.infer<typeof dialerClaimSchema>;

export const dialerCompleteSchema = z.object({
  result: z.enum(['done', 'no_answer', 'failed']),
  outcome: z.enum(CALL_OUTCOMES).optional().nullable(),
  error: optionalText(300),
  voice_call_id: optionalText(64),
  notes: optionalText(1000),
});
export type DialerCompleteInput = z.infer<typeof dialerCompleteSchema>;

export const voiceAvailabilitySchema = z.object({
  from: z.string().datetime({ offset: true }).optional().nullable(),
  to: z.string().datetime({ offset: true }).optional().nullable(),
  days: z.number().int().min(1).max(31).optional(),
  timezone: optionalText(80),
  lead_id: optionalText(64),
});
export type VoiceAvailabilityInput = z.infer<typeof voiceAvailabilitySchema>;

export const voiceBookSchema = z.object({
  start: z.string().datetime({ offset: true }),
  name: optionalText(120),
  email: optionalText(320),
  phone: optionalText(40),
  timezone: optionalText(80),
  lead_id: optionalText(64),
  notes: optionalText(1000),
  event_title: optionalText(200),
});
export type VoiceBookInput = z.infer<typeof voiceBookSchema>;

export const contactMethodSchema = z.object({
  label: optionalText(40),
  value: z.string().trim().min(1).max(320),
});
export const contactUpdateSchema = z.object({
  first_name: optionalText(120),
  last_name: optionalText(120),
  email: optionalText(320),
  phone: optionalText(40),
  additional_emails: z.array(contactMethodSchema).max(20).optional(),
  additional_phones: z.array(contactMethodSchema).max(20).optional(),
  contact_type: z.enum(CONTACT_TYPES).optional(),
  company_name: optionalText(160),
  job_title: optionalText(120),
  address_line1: optionalText(160),
  city: optionalText(120),
  state: optionalText(2),
  zip: optionalText(12),
  phone_type: z.enum(PHONE_TYPES).optional().nullable(),
  dnc: z.boolean().optional(),
});
export type ContactUpdateInput = z.infer<typeof contactUpdateSchema>;
export type ContactProfileInput = Pick<LeadInput, 'contact_type' | 'company_name' | 'job_title' | 'address_line1' | 'city' | 'state' | 'zip' | 'phone_type' | 'dnc'>;

// ---------- Phase 7: self-hosted email warm-up and blasts ----------
export const emailSettingsSchema = z.object({
  from_name: optionalText(120),
  physical_address: optionalText(300),
  reply_to: optionalText(320),
  footer_text: optionalText(1000),
  unsubscribe_base_url: optionalText(300),
  warmup_enabled: z.boolean().optional(),
});
export type EmailSettingsInput = z.infer<typeof emailSettingsSchema>;

export const emailMailboxSchema = z.object({
  label: optionalText(80),
  email_address: z.string().trim().min(3).max(320),
  role: z.enum(['sender', 'seed']),
  provider: optionalText(40),
  daily_limit: z.number().int().min(1).max(500).optional(),
  ramp_start: z.number().int().min(1).max(500).optional(),
  ramp_step: z.number().int().min(0).max(50).optional(),
  ramp_max: z.number().int().min(1).max(500).optional(),
  ramp_enabled: z.boolean().optional(),
  paused: z.boolean().optional(),
});
export type EmailMailboxInput = z.infer<typeof emailMailboxSchema>;

export const emailMailboxUpdateSchema = emailMailboxSchema.partial();
export type EmailMailboxUpdateInput = z.infer<typeof emailMailboxUpdateSchema>;

export const emailCampaignSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(10).max(20000),
  mailbox_id: z.string().trim().min(1).max(64),
  limit: z.number().int().min(1).max(2000).optional(),
});
export type EmailCampaignInput = z.infer<typeof emailCampaignSchema>;

export const leadEmailSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(10).max(20000),
  mailbox_id: z.string().trim().min(1).max(64),
  to: optionalText(320),
});
export type LeadEmailInput = z.infer<typeof leadEmailSchema>;

export const emailWorkerClaimSchema = z.object({ worker_id: z.string().trim().max(80).optional() });
export const emailWorkerCompleteSchema = z.object({
  ok: z.boolean(),
  error: optionalText(300),
});
export type EmailWorkerCompleteInput = z.infer<typeof emailWorkerCompleteSchema>;
export const emailEventSchema = z.object({
  email: z.string().trim().min(3).max(320),
  type: z.enum(['bounce', 'complaint', 'unsubscribe', 'reply']),
  detail: optionalText(500),
});
export type EmailEventInput = z.infer<typeof emailEventSchema>;

// ---------- Media Studio ----------
export const mediaProviderChoice = z.string().trim().max(40).optional().nullable();

export const mediaVoiceSettingsSchema = z.object({
  stability: z.number().min(0).max(1).optional(),
  similarity_boost: z.number().min(0).max(1).optional(),
  style: z.number().min(0).max(1).optional(),
  speed: z.number().min(0.7).max(1.2).optional(),
  use_speaker_boost: z.boolean().optional(),
}).optional().nullable();
export type MediaVoiceSettings = z.infer<typeof mediaVoiceSettingsSchema>;

export const mediaVoiceCloneSchema = z.object({
  name: z.string().trim().min(1).max(80),
  consent: z.literal(true),
  sample_mime: z.string().trim().min(3).max(60),
  sample_audio: z.string().min(10).max(12_000_000),
  provider: mediaProviderChoice,
  engine: mediaProviderChoice,
  description: z.string().trim().max(300).optional().nullable(),
  language: z.enum(['en', 'es']).optional().nullable(),
});
export type MediaVoiceCloneInput = z.infer<typeof mediaVoiceCloneSchema>;

export const mediaVoiceImportSchema = z.object({
  provider: z.enum(['elevenlabs', 'heygen']),
  model_voice_id: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(80),
  language: z.string().trim().max(20).optional().nullable(),
  gender: z.string().trim().max(30).optional().nullable(),
  preview_url: z.string().trim().max(500).optional().nullable(),
});
export type MediaVoiceImportInput = z.infer<typeof mediaVoiceImportSchema>;

export const mediaSpeechSchema = z.object({
  voice_id: z.string().trim().min(1).max(64),
  text: z.string().trim().min(1).max(5000),
  provider: mediaProviderChoice,
  engine: mediaProviderChoice,
  title: z.string().trim().max(120).optional().nullable(),
  model: z.string().trim().max(60).optional().nullable(),
  tone: z.string().trim().max(30).optional().nullable(),
  language: z.enum(['en', 'es']).optional().nullable(),
  voice_settings: mediaVoiceSettingsSchema,
});
export type MediaSpeechInput = z.infer<typeof mediaSpeechSchema>;

export const mediaWorkerClaimSchema = z.object({ worker_id: z.string().trim().max(80).optional() });

export const mediaWorkerCompleteSchema = z.object({
  output_mime: z.string().trim().max(60).optional().nullable(),
  output_audio: z.string().max(12_000_000).optional().nullable(),
  model_voice_id: z.string().trim().max(200).optional().nullable(),
});

export const mediaWorkerFailSchema = z.object({ error: z.string().trim().min(1).max(500) });

export const quickSpeechSchema = z.object({
  text: z.string().trim().min(1).max(1500),
  provider: z.enum(['auto', 'open_source', 'paid']).optional().nullable(),
  voice: z.string().trim().max(200).optional().nullable(),
  language: z.enum(['en', 'es']).optional().nullable(),
});
export type QuickSpeechInput = z.infer<typeof quickSpeechSchema>;

export const mediaAvatarSchema = z.object({
  voice_id: z.string().trim().min(1).max(64),
  text: z.string().trim().min(1).max(5000),
  avatar_mime: z.enum(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']).optional().nullable(),
  avatar_image: z.string().min(10).max(12_000_000).optional().nullable(),
  avatar_id: z.string().trim().min(1).max(200).optional().nullable(),
  provider: mediaProviderChoice,
  engine: mediaProviderChoice,
  title: z.string().trim().max(120).optional().nullable(),
  tone: z.string().trim().max(30).optional().nullable(),
  language: z.enum(['en', 'es']).optional().nullable(),
  model: z.string().trim().max(60).optional().nullable(),
  voice_settings: mediaVoiceSettingsSchema,
});
export type MediaAvatarInput = z.infer<typeof mediaAvatarSchema>;

export const mediaPhotoAvatarSchema = z.object({
  name: z.string().trim().min(1).max(80),
  image_mime: z.enum(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']),
  image_base64: z.string().min(10).max(12_000_000),
});
export type MediaPhotoAvatarInput = z.infer<typeof mediaPhotoAvatarSchema>;

export const mediaProjectSchema = z.object({
  title: z.string().trim().min(1).max(120),
  format: z.enum(['voiceover', 'avatar_video']).default('voiceover'),
  script: z.string().max(5000).default(''),
  voice_id: z.string().trim().max(64).optional().nullable(),
  avatar_id: z.string().trim().max(200).optional().nullable(),
  language: z.enum(['en', 'es']).default('en'),
  tone: z.string().trim().max(30).optional().nullable(),
  options: z.record(z.string(), z.unknown()).optional().nullable(),
});
export type MediaProjectInput = z.infer<typeof mediaProjectSchema>;
export const mediaProjectUpdateSchema = mediaProjectSchema.partial();
export type MediaProjectUpdateInput = z.infer<typeof mediaProjectUpdateSchema>;

export const mediaScriptAssistSchema = z.object({
  mode: z.enum(['polish', 'shorten', 'expand', 'translate_es', 'translate_en', 'hook']),
  format: z.enum(['voiceover', 'avatar_video', 'voicemail', 'follow_up', 'appointment', 'cold_intro']).default('voiceover'),
  tone: z.string().trim().max(30).optional().nullable(),
  language: z.enum(['en', 'es']).default('en'),
  text: z.string().trim().min(1).max(5000),
});
export type MediaScriptAssistInput = z.infer<typeof mediaScriptAssistSchema>;

// ---------- Phase 8: stage and next step, referrals, texts and voice drops ----------
export const leadUpdateSchema = z.object({
  status: z.enum(STAGES).optional(),
  language: z.enum(['en', 'es']).optional(),
  not_interested: z.boolean().optional(),
  next_step_label: optionalText(200),
  next_step_at: z.string().datetime().optional().nullable(),
});
export type LeadUpdateInput = z.infer<typeof leadUpdateSchema>;

export const referralCreateSchema = z.object({
  first_name: z.string().trim().min(1).max(120),
  last_name: z.string().trim().min(1).max(120),
  phone: optionalText(40),
  email: optionalText(320),
  notes: optionalText(500),
  consent: z.boolean().optional(),
  consent_text: optionalText(500),
});
export type ReferralCreateInput = z.infer<typeof referralCreateSchema>;

export const messageCampaignSchema = z.object({
  channel: z.enum(['sms', 'voice_drop']),
  body: z.string().trim().min(1).max(1600),
  lead_ids: z.array(z.string().trim().min(1).max(64)).min(1).max(500),
});
export type MessageCampaignInput = z.infer<typeof messageCampaignSchema>;

export const messageWorkerClaimSchema = z.object({ worker_id: z.string().trim().max(80).optional() });
export const messageWorkerCompleteSchema = z.object({
  ok: z.boolean(),
  error: optionalText(300),
  provider_id: optionalText(120),
});
export type MessageWorkerCompleteInput = z.infer<typeof messageWorkerCompleteSchema>;

// ---------- Phase 9: admin-only lead delete ----------
export const leadIdsSchema = z.object({
  lead_ids: z.array(z.string().trim().min(1).max(64)).min(1).max(500),
});

export const leadLanguageBulkSchema = z.object({
  lead_ids: z.array(z.string().trim().min(1).max(64)).min(1).max(500),
  language: z.enum(['en', 'es']),
});

// ---------- JDI ringless voicemail and text queue settings ----------
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const jdiSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  audio_source: z.enum(['own', 'library', 'tts']).optional(),
  audio_url_en: optionalText(1000),
  audio_url_es: optionalText(1000),
  tts_text_en: optionalText(5000),
  tts_text_es: optionalText(5000),
  tts_voice_en: optionalText(50),
  tts_voice_es: optionalText(50),
  caller_ids: optionalText(500),
  also_sms: z.boolean().optional(),
  sms_text_en: optionalText(1600),
  sms_text_es: optionalText(1600),
  timezone: z.string().trim().min(1).max(80).optional(),
  start_time: hhmm.optional(),
  stop_time: hhmm.optional(),
  run_days: z.string().regex(/^[0-6](,[0-6])*$/).optional(),
  start_date: ymd.optional().nullable(),
  stop_date: ymd.optional().nullable(),
  throttle: z.number().int().min(1).max(20000).optional(),
  lead_local_window: z.boolean().optional(),
  skip_dnc: z.boolean().optional(),
  skip_not_interested: z.boolean().optional(),
  cooldown_days: z.number().int().min(0).max(365).optional(),
  trigger_new_lead: z.boolean().optional(),
  trigger_new_lead_delay_minutes: z.number().int().min(0).max(43200).optional(),
  trigger_stage_change: z.boolean().optional(),
  trigger_stage: z.enum(STAGES).optional(),
  trigger_stage_delay_minutes: z.number().int().min(0).max(43200).optional(),
  trigger_appointment: z.boolean().optional(),
  trigger_appointment_minutes_before: z.number().int().min(0).max(20160).optional(),
  trigger_missed: z.boolean().optional(),
  trigger_missed_delay_minutes: z.number().int().min(0).max(43200).optional(),
});
export type JdiSettingsInput = z.infer<typeof jdiSettingsSchema>;

export const jdiSendSchema = z.object({
  lead_ids: z.array(z.string().trim().min(1).max(64)).min(1).max(500),
  scheduled_at: z.string().datetime().optional().nullable(),
  channel: z.enum(['voicemail', 'sms', 'both']).optional(),
});
export type JdiSendInput = z.infer<typeof jdiSendSchema>;

export const jdiAudioUploadSchema = z.object({
  language: z.enum(['en', 'es']),
  filename: z.string().trim().min(1).max(200),
  data_base64: z.string().min(10).max(14_000_000),
});

export const jdiTtsSchema = z.object({
  language: z.enum(['en', 'es']),
  text: z.string().trim().min(10).max(5000),
  voice: optionalText(50),
});

export const jdiSendActionSchema = z.object({
  action: z.enum(['pause', 'resume', 'stop']),
});

// ---------- Phase 12: carrier match mini app on the lead record ----------
const ageBandSchema = z.object({
  min_age: z.number().int().min(0).max(120),
  max_age: z.number().int().min(0).max(120),
  max_coverage: z.number().int().min(0).max(10000000),
});
const buildPointSchema = z.object({
  height_in: z.number().int().min(36).max(96),
  max_weight: z.number().int().min(50).max(1000),
});
const eappUrlText = z.string().trim().max(500).regex(/^https?:\/\//i, 'invalid_eapp_url');
const rateSchema = z.object({
  product: z.enum(PRODUCTS),
  age_min: z.number().int().min(0).max(120),
  age_max: z.number().int().min(0).max(120),
  gender: z.enum(['any', 'male', 'female']).optional().default('any'),
  tobacco: z.enum(['any', 'no', 'yes', 'quit']).optional().default('any'),
  face_amount: z.number().int().min(0).max(10000000),
  monthly_premium: z.number().min(0.01).max(100000),
});

export const CARRIER_REQUIREMENTS = [
  'exam', 'labs', 'aps', 'medical_records', 'phone_interview', 'tax_returns', 'financial_statement', 'buy_sell_docs',
] as const;
export type CarrierRequirement = (typeof CARRIER_REQUIREMENTS)[number];

export const carrierSchema = z.object({
  name: z.string().trim().min(1).max(120),
  plan: optionalText(160),
  underwriting: z.enum(['simplified', 'guaranteed', 'full']).optional().default('simplified'),
  products: z.array(z.enum(PRODUCTS)).min(1).max(12),
  min_age: z.number().int().min(0).max(120),
  max_age: z.number().int().min(0).max(120),
  min_coverage: z.number().int().min(0).max(10000000),
  max_coverage: z.number().int().min(0).max(10000000),
  senior_age: z.number().int().min(0).max(120).optional().nullable(),
  senior_max_coverage: z.number().int().min(0).max(10000000).optional().nullable(),
  tobacco: z.enum(['accepted', 'declined']).optional().default('accepted'),
  excluded_states: z
    .array(z.string().trim().regex(/^[A-Za-z]{2}$/).transform((s) => s.toUpperCase()))
    .max(60)
    .optional()
    .default([]),
  max_bmi: z.number().min(0).max(100).optional().nullable(),
  age_bands: z.array(ageBandSchema).max(20).optional().default([]),
  build_chart: z.array(buildPointSchema).max(120).optional().default([]),
  rates: z.array(rateSchema).max(1000).optional().default([]),
  source_checked_at: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'invalid_date').optional().nullable(),
  eapp_url: eappUrlText.optional().nullable(),
  requirements: z.array(z.enum(CARRIER_REQUIREMENTS)).max(12).optional().default([]),
  rules: z.record(z.string(), z.enum(['review', 'decline'])).optional().default({}),
  notes: optionalText(500),
});
export type CarrierInput = z.infer<typeof carrierSchema>;

export const chosenCarrierSchema = z.object({
  carrier_id: z.string().trim().min(1).max(64).nullable(),
});
export type ChosenCarrierInput = z.infer<typeof chosenCarrierSchema>;

export const qualifyAnswersSchema = z.object({
  age: z.number().int().min(18).max(100),
  gender: z.enum(['male', 'female']).optional().nullable(),
  state: optionalText(2),
  product: optionalText(40),
  tobacco: z.enum(['no', 'yes', 'quit']).optional().nullable(),
  coverage: z.number().int().min(0).max(10000000).optional().nullable(),
  height_ft: z.number().int().min(3).max(8).optional().nullable(),
  height_in: z.number().int().min(0).max(11).optional().nullable(),
  weight: z.number().int().min(50).max(1000).optional().nullable(),
  conditions: z.array(z.string().trim().min(1).max(40)).max(40).optional().default([]),
  notes: optionalText(1000),
});
export type QualifyAnswersInput = z.infer<typeof qualifyAnswersSchema>;

// ---------- Phase 11 / 13: shared call scripts (owned in Settings) ----------
export const scriptCreateSchema = z.object({
  name: optionalText(120),
  text: z.string().trim().min(1).max(100000),
  source_filename: optionalText(200),
});
export type ScriptCreateInput = z.infer<typeof scriptCreateSchema>;

export const scriptRenameSchema = z.object({
  name: z.string().trim().min(1).max(120),
});
export type ScriptRenameInput = z.infer<typeof scriptRenameSchema>;

export const leadScriptsSetSchema = z.object({
  script_ids: z.array(z.string().uuid()).max(100),
});
export type LeadScriptsSetInput = z.infer<typeof leadScriptsSetSchema>;

// ---------- Phase 16: click-to-call from the CRM (iPhone bridge) ----------
export const dialPhoneSchema = z.object({
  phone: z.string().trim().max(40).optional().nullable(),
});
export type DialPhoneInput = z.infer<typeof dialPhoneSchema>;

export const dialCallSchema = z.object({
  lead_id: z.string().trim().min(1).max(64),
});
export type DialCallInput = z.infer<typeof dialCallSchema>;

// ---------- Phase 17: team and lead delete permission ----------
export const teamCreateSchema = z.object({
  full_name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(200),
  password: z.string().min(8).max(200),
  role: z.enum(['agent', 'admin']).optional().default('agent'),
  can_delete_leads: z.boolean().optional().default(false),
});
export type TeamCreateInput = z.infer<typeof teamCreateSchema>;

export const teamUpdateSchema = z.object({
  can_delete_leads: z.boolean().optional(),
  is_active: z.boolean().optional(),
});
export type TeamUpdateInput = z.infer<typeof teamUpdateSchema>;

// ---------- Phase 19: lead calendar events ----------
export const calendarEventCreateSchema = z.object({
  lead_id: z.string().trim().min(1).max(64),
  event_type: z.enum(LEAD_EVENT_TYPES),
  title: optionalText(160),
  starts_at: z.string().datetime(),
  duration_minutes: z.number().int().min(5).max(720).optional(),
  notes: optionalText(1000),
});
export type CalendarEventCreateInput = z.infer<typeof calendarEventCreateSchema>;

export const calendarEventUpdateSchema = z.object({
  event_type: z.enum(LEAD_EVENT_TYPES).optional(),
  title: optionalText(160),
  starts_at: z.string().datetime().optional(),
  duration_minutes: z.number().int().min(5).max(720).optional(),
  notes: optionalText(1000),
});
export type CalendarEventUpdateInput = z.infer<typeof calendarEventUpdateSchema>;

// ---------- Web push notifications ----------
export const pushSubscribeSchema = z.object({
  endpoint: z.string().trim().min(10).max(2000),
  keys: z.object({
    p256dh: z.string().trim().min(16).max(200),
    auth: z.string().trim().min(8).max(100),
  }),
});
export type PushSubscribeInput = z.infer<typeof pushSubscribeSchema>;

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().trim().min(10).max(2000),
});

export const pushPreferencesSchema = z.object({
  enabled: z.boolean().optional(),
  new_leads: z.boolean().optional(),
  new_messages: z.boolean().optional(),
}).refine((v) => v.enabled !== undefined || v.new_leads !== undefined || v.new_messages !== undefined, {
  message: 'validation_error',
});
export type PushPreferencesInput = z.infer<typeof pushPreferencesSchema>;

// ---------- Business Protection workspace ----------
export const BUSINESS_STAGES = ['lead', 'assessment', 'design', 'presented', 'application', 'underwriting', 'placed', 'renewal'] as const;
export type BusinessStage = (typeof BUSINESS_STAGES)[number];

export const BUSINESS_ENTITY_TYPES = ['sole_proprietor', 'partnership', 'llc', 's_corp', 'c_corp', 'nonprofit', 'other'] as const;
export type BusinessEntityType = (typeof BUSINESS_ENTITY_TYPES)[number];

export const BUY_SELL_STATUSES = ['none', 'informal', 'funded', 'review'] as const;
export type BuySellStatus = (typeof BUY_SELL_STATUSES)[number];

export const BUSINESS_ADVISOR_KINDS = ['cpa', 'attorney', 'other'] as const;
export type BusinessAdvisorKind = (typeof BUSINESS_ADVISOR_KINDS)[number];

export const BUSINESS_COVERAGE_SUBJECTS = ['business', 'person'] as const;
export type BusinessCoverageSubject = (typeof BUSINESS_COVERAGE_SUBJECTS)[number];

const optionalEmail = z.string().trim().email().max(200).optional().nullable();
const moneyAmount = z.number().min(-1_000_000_000_000).max(1_000_000_000_000).optional().nullable();
const positiveAmount = z.number().min(0).max(1_000_000_000_000).optional().nullable();

// The agent enters every value. Business value and the valuation source stay blank until known.
export const businessSchema = z.object({
  name: z.string().trim().min(1).max(160),
  dba: optionalText(160),
  entity_type: z.enum(BUSINESS_ENTITY_TYPES).optional().nullable(),
  industry: optionalText(120),
  website: optionalText(300),
  phone: optionalText(40),
  email: optionalEmail,
  address_line1: optionalText(200),
  city: optionalText(120),
  state: z.string().trim().regex(/^[A-Za-z]{2}$/, 'invalid_state').transform((s) => s.toUpperCase()).optional().nullable(),
  zip: optionalText(20),
  years_open: z.number().int().min(0).max(200).optional().nullable(),
  employees: z.number().int().min(0).max(1_000_000).optional().nullable(),
  annual_revenue: positiveAmount,
  net_profit: moneyAmount,
  total_debt: positiveAmount,
  business_value: positiveAmount,
  valuation_source: optionalText(200),
  buy_sell_status: z.enum(BUY_SELL_STATUSES).optional().default('none'),
  stage: z.enum(BUSINESS_STAGES).optional().default('lead'),
  language: z.enum(['en', 'es']).optional().default('en'),
  lead_id: z.string().trim().min(1).max(64).optional().nullable(),
  notes: optionalText(4000),
});
export type BusinessInput = z.infer<typeof businessSchema>;

export const businessPersonSchema = z.object({
  person_id: z.string().trim().min(1).max(64).optional().nullable(),
  name: z.string().trim().min(1).max(160),
  role: optionalText(120),
  ownership_pct: z.number().min(0).max(100).optional().nullable(),
  is_key_person: z.boolean().optional().default(false),
  phone: optionalText(40),
  email: optionalEmail,
  notes: optionalText(1000),
});
export type BusinessPersonInput = z.infer<typeof businessPersonSchema>;

export const businessAdvisorSchema = z.object({
  kind: z.enum(BUSINESS_ADVISOR_KINDS).optional().default('other'),
  name: z.string().trim().min(1).max(160),
  firm: optionalText(160),
  phone: optionalText(40),
  email: optionalEmail,
  notes: optionalText(1000),
});
export type BusinessAdvisorInput = z.infer<typeof businessAdvisorSchema>;

export const businessCoverageSchema = z.object({
  subject_type: z.enum(BUSINESS_COVERAGE_SUBJECTS).optional().default('business'),
  subject_person_id: z.string().trim().min(1).max(64).optional().nullable(),
  carrier: optionalText(120),
  product: z.enum(PRODUCTS).optional().nullable(),
  coverage_amount: positiveAmount,
  monthly_premium: positiveAmount,
  notes: optionalText(1000),
});
export type BusinessCoverageInput = z.infer<typeof businessCoverageSchema>;

// ---------- Business Protection step 3: 12-question dependency assessment ----------
// Allowed answers per question. The scoring weights live in businessAssessment.ts.
export const ASSESSMENT_QUESTION_KEYS = [
  'owner_dependence', 'key_person_impact', 'absence_runway', 'buy_sell_status', 'reserve_funding',
  'key_person_coverage', 'debt_coverage', 'customer_concentration', 'owner_age_band', 'tenure',
  'advisors', 'succession',
] as const;
export type AssessmentQuestionKey = (typeof ASSESSMENT_QUESTION_KEYS)[number];

const pctAmount = z.number().min(0).max(100).optional().nullable();
const nonNeg = z.number().min(0).max(1_000_000_000_000).optional().nullable();
const smallCount = z.number().int().min(1).max(10000).optional().nullable();

// The 12 required answers plus optional numbers that feed the estimates.
export const assessmentSchema = z.object({
  owner_dependence: z.enum(['high', 'some', 'low']),
  key_person_impact: z.enum(['critical', 'moderate', 'minimal']),
  absence_runway: z.enum(['under_1m', '1_3m', 'over_3m']),
  buy_sell_status: z.enum(['none', 'informal', 'review', 'funded']),
  reserve_funding: z.enum(['none', 'some', 'full']),
  key_person_coverage: z.enum(['none', 'unsure', 'partial', 'adequate']),
  debt_coverage: z.enum(['none', 'some', 'full']),
  customer_concentration: z.enum(['over_50', '25_50', 'under_25']),
  owner_age_band: z.enum(['65_plus', '55_64', 'under_55']),
  tenure: z.enum(['under_3', '3_10', 'over_10']),
  advisors: z.enum(['none', 'one', 'both']),
  succession: z.enum(['none', 'informal', 'written']),
  owners_count: smallCount,
  main_owner_share_pct: pctAmount,
  key_person_name: optionalText(160),
  key_person_role: optionalText(120),
  key_person_salary: nonNeg,
  key_person_revenue_pct: pctAmount,
  recovery_months: z.number().int().min(0).max(120).optional().nullable(),
  buy_sell_funding: nonNeg,
  exec_bonus_pct: pctAmount,
  split_dollar_premium: nonNeg,
  split_dollar_employer_pct: pctAmount,
  notes: optionalText(2000),
});
export type AssessmentInput = z.infer<typeof assessmentSchema>;

// Business details a website form can send with the assessment answers. All optional.
export const assessmentIntakeBusinessSchema = z.object({
  name: z.string().trim().min(1).max(160).optional().nullable(),
  dba: optionalText(160),
  entity_type: z.enum(BUSINESS_ENTITY_TYPES).optional().nullable(),
  industry: optionalText(120),
  website: optionalText(300),
  phone: optionalText(40),
  email: optionalEmail,
  address_line1: optionalText(200),
  city: optionalText(120),
  state: z.string().trim().regex(/^[A-Za-z]{2}$/, 'invalid_state').transform((s) => s.toUpperCase()).optional().nullable(),
  zip: optionalText(20),
  years_open: z.number().int().min(0).max(200).optional().nullable(),
  employees: z.number().int().min(0).max(1_000_000).optional().nullable(),
  annual_revenue: positiveAmount,
  net_profit: moneyAmount,
  total_debt: positiveAmount,
  business_value: positiveAmount,
});
export type AssessmentIntakeBusiness = z.infer<typeof assessmentIntakeBusinessSchema>;

// Public website intake: contact fields (same rules as a lead), optional business details and answers.
export const businessAssessmentIntakeSchema = leadInputSchema.extend({
  business: assessmentIntakeBusinessSchema.optional().nullable(),
  answers: assessmentSchema,
});
export type BusinessAssessmentIntake = z.infer<typeof businessAssessmentIntakeSchema>;

// ---------- Business Protection step 4: business carrier match and requirement checklist ----------
// Uses the same answer rules and carrier guide as the lead Carrier Match tool.
export const businessMatchSchema = z.object({
  person_id: z.string().trim().min(1).max(64).optional().nullable(),
  person_name: optionalText(160),
  product: z.enum(PRODUCTS),
  answers: qualifyAnswersSchema,
});
export type BusinessMatchInput = z.infer<typeof businessMatchSchema>;

export const MATCH_REQUIREMENT_STATUSES = ['pending', 'requested', 'received', 'not_needed'] as const;
export type MatchRequirementStatus = (typeof MATCH_REQUIREMENT_STATUSES)[number];

export const businessMatchCarrierSchema = z.object({
  carrier_id: z.string().trim().min(1).max(64).nullable(),
});
export type BusinessMatchCarrierInput = z.infer<typeof businessMatchCarrierSchema>;

export const businessMatchRequirementUpdateSchema = z.object({
  status: z.enum(MATCH_REQUIREMENT_STATUSES).optional(),
  notes: optionalText(500),
}).refine((v) => v.status !== undefined || v.notes !== undefined, { message: 'validation_error' });
export type BusinessMatchRequirementUpdateInput = z.infer<typeof businessMatchRequirementUpdateSchema>;

export const businessMatchRequirementCreateSchema = z.object({
  label: z.string().trim().min(1).max(160),
});
export type BusinessMatchRequirementCreateInput = z.infer<typeof businessMatchRequirementCreateSchema>;

// ---------- Business Protection step 5: document vault and AI Coach business brief ----------
export const BUSINESS_DOCUMENT_CATEGORIES = ['financial', 'legal', 'carrier', 'identity', 'other'] as const;
export type BusinessDocumentCategory = (typeof BUSINESS_DOCUMENT_CATEGORIES)[number];

export const businessDocumentSchema = z.object({
  title: z.string().trim().min(1).max(160),
  category: z.enum(BUSINESS_DOCUMENT_CATEGORIES).optional().default('other'),
  file_name: z.string().trim().min(1).max(200),
  mime_type: z.string().trim().min(1).max(100),
  size_bytes: z.number().int().min(1).max(5 * 1024 * 1024).optional(),
  data_base64: z.string().trim().min(4).max(7_000_000),
  notes: optionalText(1000),
});
export type BusinessDocumentInput = z.infer<typeof businessDocumentSchema>;

export const businessCoachSchema = z.object({
  business_id: z.string().trim().min(1).max(64),
  focus: optionalText(300),
  language: coachLanguageSchema,
  model: aiModelChoiceSchema,
});
export type BusinessCoachInput = z.infer<typeof businessCoachSchema>;

// ---------- Signals & Outbound (Business Protection, phase 0) ----------
export const signalSourceConfigSchema = z.object({
  cities: z.array(z.string().trim().max(80)).max(200).optional(),
  zips: z.array(z.string().trim().max(10)).max(200).optional(),
  occupation_codes: z.array(z.string().trim().max(12)).max(200).optional(),
  include_new_license: z.boolean().optional(),
  new_license_days: z.number().int().min(1).max(365).optional(),
  include_long_tenure: z.boolean().optional(),
  min_years_open: z.number().int().min(1).max(80).optional(),
  active_only: z.boolean().optional(),
  auto_create_business: z.boolean().optional(),
  max_businesses_per_run: z.number().int().min(1).max(200).optional(),
  loan_min_amount: z.number().int().min(0).max(100_000_000).optional(),
  loan_max_amount: z.number().int().min(0).max(100_000_000).optional(),
  job_boards: z.array(z.string().trim().max(300)).max(200).optional(),
}).strict();

export const signalSourceUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  config: signalSourceConfigSchema.optional(),
}).refine((v) => v.enabled !== undefined || v.config !== undefined, { message: 'validation_error' });
export type SignalSourceUpdateInput = z.infer<typeof signalSourceUpdateSchema>;

export const signalSourceAddSchema = z.object({
  key: z.string().trim().min(1).max(80),
}).strict();

export const signalEventStatusSchema = z.object({
  status: z.enum(['new', 'dismissed']),
});

export const signalEventBulkDismissSchema = z.object({
  event_ids: z.array(z.string().trim().min(1).max(64)).min(1).max(500),
});

export const signalOutreachSchema = z.object({
  mailbox_id: z.string().trim().min(1).max(64),
  recipient_email: z.string().trim().min(3).max(320),
  recipient_name: optionalText(160),
  steps: z.array(z.object({
    delay_days: z.number().int().min(0).max(60),
    subject: z.string().trim().min(1).max(200),
    body: z.string().trim().min(10).max(5000),
  })).min(1).max(5),
});
export type SignalOutreachInput = z.infer<typeof signalOutreachSchema>;

export const signalWorkerClaimSchema = z.object({
  worker_id: z.string().trim().min(1).max(120).optional(),
  tenant_id: z.string().trim().regex(/^[0-9a-fA-F-]{36}$/).optional(),
});

const signalCandidateSchema = z.object({
  type: z.enum(['license_new', 'license_long_tenure', 'sba_loan', 'job_post', 'news_event']),
  first_seen: z.boolean().optional(),
  external_id: z.string().trim().min(1).max(64),
  business_name: z.string().trim().min(1).max(200),
  dba: optionalText(200),
  person_name: optionalText(200),
  occupation_code: optionalText(12),
  class_code: optionalText(12),
  address_line1: optionalText(160),
  city: optionalText(80),
  state: optionalText(2),
  zip: optionalText(20),
  phone: optionalText(40),
  email: optionalText(200),
  county_code: optionalText(10),
  license_number: optionalText(64),
  original_date: optionalText(20),
  effective_date: optionalText(20),
  expiration_date: optionalText(20),
  primary_status: optionalText(4),
  secondary_status: optionalText(4),
  loan_amount: z.number().nonnegative().max(1_000_000_000).optional().nullable(),
  loan_program: optionalText(20),
  lender_name: optionalText(200),
  naics_code: optionalText(20),
  job_title: optionalText(200),
  news_kind: optionalText(40),
  source_url: z.string().trim().min(1).max(500),
  evidence_text: z.string().trim().max(1000),
  event_date: optionalText(20),
  scores: z.record(z.string(), z.number()).optional(),
});

export const signalWorkerCompleteSchema = z.object({
  status: z.enum(['done', 'failed']),
  error: optionalText(500),
  rows_scanned: z.number().int().min(0).max(10_000_000).optional(),
  candidates: z.array(signalCandidateSchema).max(500).optional(),
  seen_ids: z.array(z.string().trim().min(1).max(64)).max(100000).optional(),
  worker_id: optionalText(120),
  tenant_id: z.string().trim().regex(/^[0-9a-fA-F-]{36}$/).optional(),
});
