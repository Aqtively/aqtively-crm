export type Lang = 'en' | 'es';

// CSRF token for the current session. The server returns it on login, signup and /api/auth/me.
let csrfToken = '';

export interface SessionUser {
  id: string;
  email: string;
  full_name: string;
  role: string;
  locale: Lang;
  can_delete_leads?: boolean;
}

export interface TeamMember {
  id: string;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
  can_delete_leads: boolean;
  created_at: string;
}

export interface LeadListItem {
  id: string;
  status: string;
  score: number;
  product_interest: string | null;
  language?: 'en' | 'es';
  next_step_label: string | null;
  next_step_at: string | null;
  first_seen_at: string;
  last_contacted_at: string | null;
  do_not_contact: boolean;
  dnc?: boolean | number;
  person_id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone_e164: string | null;
  city: string | null;
  state: string | null;
  call_ok?: boolean;
  call_timezones?: string[];
  call_window?: { start: string; end: string };
  timezone_label?: string | null;
  source_label: string;
  source_key: string;
  source_channel: string;
  owner_name: string | null;
  not_interested?: boolean | number;
  contact_type?: 'residential' | 'business';
  company_name?: string | null;
  referred_by_lead_id?: string | null;
  referred_by_name?: string | null;
}

export interface LeadReferral {
  lead_id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone_e164: string | null;
  status?: string;
  score?: number;
  created_at?: string;
}

export interface ReferralPayload {
  first_name: string;
  last_name: string;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  consent?: boolean;
  consent_text?: string | null;
}

export type MessageChannel = 'sms' | 'voice_drop';

export interface MessageCampaignResult {
  campaign_id: string | null;
  queued: { job_id: string; lead_id: string }[];
  skipped: { lead_id: string; reason: string }[];
}

export interface MessageStatus {
  configured: boolean;
  counts: Record<string, number>;
  campaigns: { id: string; channel: MessageChannel; body: string; status: string; created_at: string; total: number; pending: number }[];
  worker: { claim_path: string; complete_path: string };
  env: { worker: string };
}

export interface ImportLeadRowOutcome {
  row: number;
  name: string;
  status: 'imported' | 'skipped' | 'failed';
  code?: string;
  lead_id?: string;
}

export interface ImportLeadsResult {
  total: number;
  imported: number;
  skipped: number;
  failed: number;
  results: ImportLeadRowOutcome[];
}

export interface MissedAppointment {
  id: string;
  source: 'crm' | 'booking' | 'next_step';
  event_id: string | null;
  lead_id: string;
  lead_name: string;
  lead_phone: string | null;
  title: string;
  starts_at: string;
  duration_minutes: number;
  notes: string | null;
}

export interface AppointmentAlertPopup {
  id: string;
  lead_id: string;
  event_id: string | null;
  kind: string;
  title: string;
  message: string;
  due_at: string;
}

export interface RecentAppointmentAlert {
  id: string;
  lead_id: string;
  lead_name?: string;
  channel: 'popup' | 'email' | 'sms';
  kind: string;
  status: string;
  title: string;
  message: string;
  due_at: string;
  recipient?: string | null;
  error?: string | null;
  sent_at?: string | null;
  ack_at?: string | null;
  created_at?: string;
}

export interface CalendarEvent {
  id: string;
  source: 'crm' | 'booking' | 'next_step';
  event_type: string;
  title: string;
  starts_at: string;
  duration_minutes: number;
  notes: string | null;
  lead_id: string;
  lead_name: string;
  lead_phone?: string | null;
  lead_status?: string | null;
  provider?: string;
  booking_status?: string;
  meeting_url?: string | null;
  location?: string | null;
}

export interface LeadCompany {
  id: string;
  name: string;
  phone_e164: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  industry: string | null;
}

export interface LeadHousehold {
  id: string;
  name: string | null;
  phone_e164: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
}

export interface ContactMethodPayload {
  label?: string | null;
  value: string;
}

export interface ContactMethod {
  id: string | null;
  value: string;
  label: string | null;
  primary: boolean;
}

export interface LeadEmailHistory {
  id: string;
  subject: string;
  body: string;
  status: string;
  recipient_email: string;
  created_at: string;
  sent_at: string | null;
  error: string | null;
  campaign_id: string | null;
  from_email: string | null;
}

export interface LeadContactPayload {
  first_name?: string;
  last_name?: string;
  email?: string | null;
  phone?: string | null;
  additional_emails?: ContactMethodPayload[];
  additional_phones?: ContactMethodPayload[];
  contact_type?: 'residential' | 'business';
  company_name?: string | null;
  job_title?: string | null;
  address_line1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  phone_type?: 'mobile' | 'home' | 'work';
  dnc?: boolean;
}

export interface DialSettings {
  configured: boolean;
  phone: string | null;
  caller_id: string | null;
}

export interface LeadScript {
  id: string;
  name: string;
  text: string;
  source_filename: string | null;
  created_at: string;
  updated_at: string;
}

export interface QualifyAnswers {
  age: number;
  gender?: 'male' | 'female' | null;
  state?: string | null;
  product?: string | null;
  tobacco?: 'no' | 'yes' | 'quit' | null;
  coverage?: number | null;
  height_ft?: number | null;
  height_in?: number | null;
  weight?: number | null;
  conditions?: string[];
  notes?: string | null;
}

export interface MatchReason {
  code: string;
  condition?: string;
  state?: string;
  min?: number;
  max?: number;
  value?: number;
  unit?: 'bmi' | 'lb';
}

export interface CarrierMatch {
  carrier_id: string;
  name: string;
  plan: string | null;
  underwriting: 'simplified' | 'guaranteed' | 'full';
  fit: 'strong' | 'possible';
  watch_outs: MatchReason[];
  requirements: string[];
  notes: string | null;
  eapp_url: string | null;
  source_checked_at: string | null;
  monthly_premium: number | null;
  best_value: boolean;
}

export interface CarrierDecline {
  carrier_id: string;
  name: string;
  plan: string | null;
  underwriting: 'simplified' | 'guaranteed' | 'full';
  reasons: MatchReason[];
}

export interface MatchResult {
  matches: CarrierMatch[];
  declined: CarrierDecline[];
  skipped: number;
  total: number;
}

export interface SavedQualification {
  answers: QualifyAnswers;
  result: MatchResult;
  saved_at: string;
}

export interface AgeBand {
  min_age: number;
  max_age: number;
  max_coverage: number;
}

export interface BuildPoint {
  height_in: number;
  max_weight: number;
}

export interface RateRow {
  product: string;
  age_min: number;
  age_max: number;
  gender: 'any' | 'male' | 'female';
  tobacco: 'any' | 'no' | 'yes' | 'quit';
  face_amount: number;
  monthly_premium: number;
}

export interface MedicationMatch {
  name: string;
  brand: string | null;
  condition: string;
}

export interface ChosenCarrier {
  id: string | null;
  name: string;
  plan: string | null;
  underwriting: 'simplified' | 'guaranteed' | 'full' | null;
  eapp_url: string | null;
  chosen_at: string;
}

export interface Carrier {
  id: string;
  name: string;
  plan: string | null;
  underwriting: 'simplified' | 'guaranteed' | 'full';
  products: string[];
  min_age: number;
  max_age: number;
  min_coverage: number;
  max_coverage: number;
  senior_age: number | null;
  senior_max_coverage: number | null;
  age_bands: AgeBand[];
  build_chart: BuildPoint[];
  rates: RateRow[];
  source_checked_at: string | null;
  eapp_url: string | null;
  tobacco: 'accepted' | 'declined';
  excluded_states: string[];
  max_bmi: number | null;
  requirements: string[];
  rules: Record<string, 'review' | 'decline'>;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export type CarrierPayload = Omit<Carrier, 'id' | 'created_at' | 'updated_at'>;

export interface LeadDetailResponse {
  certificate_gate?: { applies: boolean; missing: string[] } | null;
  lead: {
    id: string;
    status: string;
    score: number;
    score_reasons: { code: string; points: number }[];
    product_interest: string | null;
    language?: 'en' | 'es';
    next_step_label: string | null;
    next_step_at: string | null;
    not_interested?: boolean;
    first_seen_at: string;
    last_contacted_at: string | null;
    do_not_contact: boolean;
    person_id: string;
    first_name: string;
    last_name: string;
    email: string | null;
    phone_e164: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
    call_ok?: boolean;
    call_timezones?: string[];
    call_window?: { start: string; end: string };
    timezone_label?: string | null;
    source_label: string;
    source_key: string;
    owner_name: string | null;
    contact_type?: 'residential' | 'business';
    job_title?: string | null;
    phone_type?: 'mobile' | 'home' | 'work';
    dnc?: boolean;
    household_id?: string | null;
    company_id?: string | null;
    referred_by_lead_id?: string | null;
  };
  company?: LeadCompany | null;
  household?: LeadHousehold | null;
  referred_by?: (LeadReferral & { deleted?: boolean }) | null;
  referrals?: LeadReferral[];
  emails?: ContactMethod[];
  phones?: ContactMethod[];
  email_history?: LeadEmailHistory[];
  scripts?: LeadScript[];
  qualification?: SavedQualification | null;
  chosen_carrier?: ChosenCarrier | null;
  attributions: {
    id: string;
    source_key: string;
    campaign_key: string | null;
    utm_source: string | null;
    utm_medium: string | null;
    utm_campaign: string | null;
    utm_term: string | null;
    utm_content: string | null;
    referrer: string | null;
    landing_page_url: string | null;
    gclid: string | null;
    fbclid: string | null;
    fb_form_id: string | null;
    occurred_at: string;
  }[];
  consents: {
    id: string;
    channel: string;
    purpose: string;
    status: string;
    consent_text: string;
    evidence: Record<string, unknown>;
    granted_at: string;
    revoked_at: string | null;
    source: string;
    lead_id: string | null;
  }[];
  activities: {
    id: string;
    type: string;
    body: string | null;
    metadata: Record<string, unknown>;
    occurred_at: string;
    actor_name: string | null;
  }[];
  bookings: {
    id: string;
    provider: string;
    status: string;
    event_title: string | null;
    calendar_name: string | null;
    start_time: string;
    end_time: string | null;
    meeting_url: string | null;
    location: string | null;
  }[];
}

export interface DashboardResponse {
  cards: {
    total: number;
    new_today: number;
    not_contacted: number;
    appointments: number;
    hot: number;
  };
  stages: { status: string; count: number }[];
  sources: { key: string; label: string; count: number }[];
}

export interface MetaResponse {
  states: { code: string; name: string }[];
  products: string[];
}

export interface Branding {
  brand_name: string;
  brand_tagline: string | null;
  logo_url: string | null;
  color_primary: string;
  color_accent: string;
  color_bg: string;
}

export interface BookingListItem {
  id: string;
  provider: string;
  status: string;
  event_title: string | null;
  calendar_name: string | null;
  start_time: string;
  end_time: string | null;
  timezone: string | null;
  meeting_url: string | null;
  location: string | null;
  lead_id: string;
  created_at: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone_e164: string | null;
  lead_status: string;
  lead_source_key: string;
  source_label: string;
}

export interface IntegrationSettings {
  ingest_key: string | null;
  lead_ingest_path: string;
  calendar_booking_path: string;
  chat_widget_path: string;
  ai: AiStatus;
}

export interface AiModelInfo {
  id: string;
  label: string;
  provider: string;
  model: string;
  free: boolean;
}

export interface AiProviderStatus {
  key: string;
  label: string;
  env: string;
  configured: boolean;
}

export interface AiStatus {
  configured: boolean;
  model: string | null;
  models: AiModelInfo[];
  free_count: number;
  providers?: AiProviderStatus[];
}

export type CallOutcome =
  | 'connected'
  | 'callback_requested'
  | 'appointment_set'
  | 'voicemail'
  | 'no_answer'
  | 'not_interested'
  | 'wrong_number';

export interface CallLeadItem {
  lead_id: string;
  status: string;
  score: number;
  product_interest: string | null;
  next_step_label: string | null;
  next_step_at: string | null;
  first_seen_at: string;
  last_contacted_at: string | null;
  person_id: string;
  first_name: string;
  last_name: string;
  phone_e164: string | null;
  city: string | null;
  state: string | null;
  call_ok?: boolean;
  call_timezones?: string[];
  call_window?: { start: string; end: string };
  timezone_label?: string | null;
  source_label: string;
  source_key: string;
  last_outcome: CallOutcome | null;
  last_called_at: string | null;
  call_count: number;
  has_call_consent: boolean | number;
}

export interface CallHistoryItem {
  id: string;
  lead_id: string;
  outcome: CallOutcome;
  notes: string | null;
  duration_seconds: number | null;
  called_at: string;
  first_name: string;
  last_name: string;
  phone_e164: string | null;
  actor_name: string | null;
}

export interface ReportsResponse {
  sources: { key: string; label: string; total: number; contacted: number; appointments: number; issued: number }[];
  products: { product_interest: string | null; count: number }[];
  stages: { status: string; count: number }[];
  bookings: { total: number; upcoming: number; by_status: { status: string; count: number }[] };
  calls: { total: number; connected: number; today: number; by_outcome: { outcome: string; count: number }[] };
  inbox: { conversations: number; open: number; unread: number };
  trend: { date: string; leads: number; calls: number; chats: number }[];
  daily: { new_leads: number; not_contacted: number; calls: number; chats: number; bookings: number; date: string };
  tasks: {
    lead_id: string;
    status: string;
    first_name: string;
    last_name: string;
    next_step_label: string | null;
    next_step_at: string;
    overdue: boolean;
  }[];
}

export interface ScoreCriterion {
  key: string;
  score: number;
  note: string;
}

export interface ComplianceFlag {
  severity: 'high' | 'medium';
  issue: string;
  fix: string;
  rule_key?: string;
  human_review?: boolean;
  source?: string;
}

export interface CallScore {
  score: number;
  summary: string;
  strengths: string[];
  improvements: string[];
  rubric?: ScoreCriterion[];
  compliance_flags?: ComplianceFlag[];
  missed_opportunities?: string[];
  better_response?: string;
  next_drill?: string;
  next_scenario?: string | null;
  missed_questions?: string[];
  wrong_statements?: string[];
  closing_effectiveness?: string;
  exercises?: string[];
  sources?: KbSource[];
  model?: string;
  model_id?: string;
  session_id?: string | null;
  certifications_earned?: string[];
}

export interface CoachCertification {
  skill: string;
  certified: boolean;
  certified_at: string | null;
  score: number | null;
  overall: number | null;
  session_id: string | null;
  scenario: string;
  target_skill: number;
  target_overall: number;
  best_skill_score: number | null;
  best_overall: number | null;
}

export interface CoachTeamMember {
  user_id: string;
  full_name: string;
  email: string;
  role: string;
  is_active: boolean;
  sessions: number;
  avg_score: number | null;
  best_score: number | null;
  last_score: number | null;
  streak_days: number;
  readiness: CoachReadiness;
  high_flags_recent: number;
  weakest_skill: string | null;
  weakest_score: number | null;
  certifications: number;
  last_activity: string | null;
  drill: { scenario: string; skill: string; score: number | null } | null;
}

export interface CoachTeamDetail {
  member: { user_id: string; full_name: string; email: string; role: string; is_active: boolean };
  progress: CoachProgress;
  certifications: CoachCertification[];
}

export interface CoachWeekStats {
  from: string;
  to: string;
  sessions: number;
  avg_score: number | null;
  roleplay_sessions: number;
  high_flags: number;
  prev_sessions: number;
  prev_avg_score: number | null;
  avg_delta: number | null;
  certifications_earned: number;
  tasks_done: number;
  tasks_open: number;
  tasks_overdue: number;
}

export interface CoachTask {
  id: string;
  assigned_to: string;
  assignee_name: string;
  assignee_email: string;
  assigned_by: string | null;
  assigner_name: string | null;
  title: string;
  notes: string | null;
  skill: string | null;
  scenario: string | null;
  due_at: string | null;
  status: 'open' | 'done' | 'dismissed';
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  overdue: boolean;
}

export interface CoachScorecardMember {
  user_id: string;
  full_name: string;
  email: string;
  role: string;
  readiness: CoachReadiness;
  certifications_total: number;
  week: CoachWeekStats;
}

export interface CoachScorecards {
  period: { from: string; to: string };
  team: {
    members: number;
    sessions: number;
    avg_score: number | null;
    prev_avg_score: number | null;
    avg_delta: number | null;
    roleplay_sessions: number;
    high_flags: number;
    certifications_earned: number;
    tasks_open: number;
    tasks_overdue: number;
    tasks_done: number;
  };
  members: CoachScorecardMember[];
}

export interface CoachGateSettings {
  enabled: boolean;
  products: string[];
  skills: string[];
  updated_at: string | null;
}

export interface CoachGateStatus {
  settings: CoachGateSettings;
  active: boolean;
  applies_to_me: boolean;
  missing: string[];
  certified: string[];
}

export type CoachReadiness = 'ready' | 'developing' | 'not_ready';

export interface CoachSessionSummary {
  id: string;
  score: number;
  scenario: string | null;
  difficulty: string | null;
  source: string;
  summary: string | null;
  created_at: string;
  has_transcript?: boolean;
}

export interface CoachSessionDetail extends Omit<CoachSessionSummary, 'has_transcript'> {
  strengths: string[];
  improvements: string[];
  rubric: ScoreCriterion[];
  compliance_flags: ComplianceFlag[];
  missed_opportunities: string[];
  better_response: string;
  next_drill: string;
  next_scenario: string | null;
  missed_questions: string[];
  wrong_statements: string[];
  closing_effectiveness: string;
  exercises: string[];
  transcript: string | null;
  model_id: string | null;
}

export interface CoachProgress {
  totals: {
    sessions: number;
    avg_score: number | null;
    best_score: number | null;
    last_score: number | null;
    streak_days: number;
    high_flags_recent: number;
  };
  skills: { key: string; avg: number | null; count: number }[];
  readiness: CoachReadiness;
  drills: { scenario: string; skill: string; score: number | null }[];
  trend: CoachSessionSummary[];
  recent: CoachSessionSummary[];
  week: CoachWeekStats;
}

export interface CoachPersona {
  name: string;
  age: number | null;
  occupation: string;
  location: string;
  family: string;
  situation: string;
  goal: string;
  main_objection: string;
  opening_line: string;
  business_ownership?: string;
  financial_situation?: string;
  insurance_knowledge?: string;
  personality?: string;
  communication_style?: string;
  emotional_state?: string;
  initial_interest?: string;
  budget_sensitivity?: string;
  objection_frequency?: string;
  willingness_to_engage?: string;
  buying_signals?: string;
  objectives?: string;
  expected_agent_behavior?: string;
  evaluation_criteria?: string;
}

export interface CoachGeneratedScenario {
  persona: CoachPersona;
  summary: string;
  difficulty: string;
  model: string;
  model_id: string;
}

export interface CoachScenarioPreset {
  id: string;
  name: string;
  scenario: string;
  difficulty: string | null;
  persona: CoachPersona | null;
  created_at: string;
  is_shared: boolean;
  owner_name: string | null;
}

export interface CoachLineFeedback {
  score: number;
  verdict: string;
  strengths: string[];
  fixes: string[];
  stronger_lines: string[];
  why: string;
  model: string;
  model_id: string;
}

export interface CoachPlan {
  headline: string;
  summary: string;
  focus: { skill: string; why: string; drill: string; action: string }[];
  week: { day: string; task: string }[];
  metrics: string[];
  note: string;
  model: string;
  model_id: string;
  created_at?: string;
}

export interface KbDocument {
  id: string;
  title: string;
  source: string | null;
  category: string | null;
  expiry_date: string | null;
  outdated: boolean;
  version: number;
  source_type: string;
  file_name: string | null;
  url: string | null;
  index_status: string;
  index_error: string | null;
  chunk_count: number;
  created_at: string;
  updated_at: string;
}
export interface KbConflict {
  category: string;
  documents: { id: string; title: string; version: number }[];
}
export interface KbSource {
  document_id: string;
  title: string;
  page?: number | null;
}

export interface LiveSuggestion {
  cue: string;
  suggest: string;
  objection: string;
  next_question: string;
  why: string;
  sources: KbSource[];
  model: string;
  model_id: string;
}

export interface CarrierOption {
  carrier: string;
  fit: 'strong' | 'possible' | 'check';
  why: string;
  watch_out: string;
  plan?: string | null;
  underwriting?: 'simplified' | 'guaranteed' | 'full';
  requirements?: string[];
  monthly_premium?: number | null;
  best_value?: boolean;
  eapp_url?: string | null;
  source_checked_at?: string | null;
}

export interface CaseGuideDecline {
  name: string;
  plan: string | null;
  reasons: MatchReason[];
}

export interface CaseReview {
  summary: string;
  product_fit: string;
  carrier_options: CarrierOption[];
  health_notes: string[];
  missing_info: string[];
  next_steps: string[];
  compliance_notes: string[];
  sources: KbSource[];
  model: string;
  model_id: string;
  guide_conditions: string[];
  guide_declined: CaseGuideDecline[];
  guide_skipped: number;
  guide_total: number;
}

export interface CaseReviewInput {
  lead_id?: string | null;
  age: number;
  sex?: string | null;
  state?: string | null;
  tobacco?: 'no' | 'yes' | 'quit' | null;
  height?: string | null;
  weight?: string | null;
  health_conditions?: string | null;
  medications?: string | null;
  coverage_amount?: string | null;
  budget?: string | null;
  product_type?: string | null;
  existing_coverage?: string | null;
  goal?: string | null;
  notes?: string | null;
  model?: string | null;
}

export interface MediaProviderInfo {
  key: string;
  label: string;
  kinds: string[];
  tier?: 'free' | 'paid';
  open_source?: boolean;
  configured: boolean;
}

export interface MediaEngineInfo {
  key: string;
  provider: string;
  kind: 'voice' | 'avatar';
  tier: 'free' | 'paid';
  open_source: boolean;
  clone: boolean;
  configured: boolean;
}

export interface MediaStatus {
  providers: MediaProviderInfo[];
  engines?: MediaEngineInfo[];
  planned: { key: string; label: string; kinds: string[] }[];
  jobs: Record<string, number>;
  voices: Record<string, number>;
  eleven_models?: string[];
}

export interface SpeechVoiceOption {
  id: string;
  provider: 'open_source' | 'paid';
  engine: string;
  voice: string;
  name: string;
  lang: 'en' | 'es' | 'multi';
  gender: string | null;
  note: string;
}
export interface SpeechStatus {
  open_source: { available: boolean; engine: string; setup: string };
  paid: { available: boolean; engine: string; setup: string };
  voices: SpeechVoiceOption[];
}
export interface QuickSpeechResult {
  status: 'queued' | 'done' | 'failed';
  job_id?: string;
  audio_mime?: string;
  audio_base64?: string;
  error?: string;
}

export interface MediaCatalogVoice {
  id: string;
  name: string;
  language: string | null;
  gender: string | null;
  preview_url: string | null;
}
export interface MediaCatalogAvatar {
  id: string;
  name: string;
  preview_url: string | null;
  gender: string | null;
}
export interface MediaCatalog {
  elevenlabs: { configured: boolean; voices: MediaCatalogVoice[]; error: string | null };
  heygen: { configured: boolean; avatars: MediaCatalogAvatar[]; voices: MediaCatalogVoice[]; error: string | null };
  saved_avatars: { id: string; name: string; avatar_id: string; preview_url: string | null; status: string; created_at: string }[];
}
export interface MediaProject {
  id: string;
  title: string;
  format: 'voiceover' | 'avatar_video';
  script: string;
  voice_id: string | null;
  avatar_id: string | null;
  language: 'en' | 'es';
  tone: string | null;
  options: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}
export interface MediaVoiceSettingsPayload {
  stability?: number;
  similarity_boost?: number;
  style?: number;
  speed?: number;
  use_speaker_boost?: boolean;
}

export interface MediaVoice {
  id: string;
  name: string;
  provider: string;
  status: 'pending' | 'ready' | 'failed';
  model_voice_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface MediaJob {
  id: string;
  kind: 'voice_clone' | 'speech' | 'avatar_video';
  status: 'queued' | 'running' | 'done' | 'failed' | 'canceled';
  provider: string;
  title?: string | null;
  voice_id: string | null;
  voice_name: string | null;
  input_text: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  output_thumb_url?: string | null;
  has_output: boolean;
}

export interface ConversationListItem {
  id: string;
  channel: string;
  status: string;
  subject: string | null;
  lead_id: string | null;
  person_id: string;
  last_message_at: string | null;
  created_at: string;
  first_name: string;
  last_name: string;
  lead_status: string | null;
  last_body: string | null;
  last_direction: string | null;
  unread: number;
}

export interface InboxMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  sender_name: string | null;
  body: string;
  created_at: string;
  actor_name?: string | null;
}

export interface ConversationDetail {
  conversation: {
    id: string;
    channel: string;
    status: string;
    subject: string | null;
    lead_id: string | null;
    person_id: string;
    page_url: string | null;
    last_message_at: string | null;
    created_at: string;
    first_name: string;
    last_name: string;
    email: string | null;
    phone_e164: string | null;
    lead_status: string | null;
    lead_score: number | null;
  };
  messages: InboxMessage[];
}

export class ApiError extends Error {
  status: number;
  code: string;
  detail?: string;
  issues?: { path: string; message: string }[];
  constructor(status: number, code: string, issues?: { path: string; message: string }[], detail?: string) {
    super(detail || code);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.issues = issues;
  }
}

// ---------- Business Protection workspace ----------
export interface Business {
  id: string;
  name: string;
  dba: string | null;
  entity_type: string | null;
  industry: string | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  years_open: number | null;
  employees: number | null;
  annual_revenue: number | null;
  net_profit: number | null;
  total_debt: number | null;
  business_value: number | null;
  valuation_source: string | null;
  buy_sell_status: string;
  stage: string;
  language: 'en' | 'es';
  lead_id: string | null;
  notes: string | null;
  people_count: number;
  key_people_count: number;
  owners_count: number;
  coverage_count: number;
  created_at: string;
  updated_at: string;
}

export interface BusinessPerson {
  id: string;
  person_id: string | null;
  person_name: string | null;
  name: string;
  role: string | null;
  ownership_pct: number | null;
  is_key_person: boolean;
  phone: string | null;
  email: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface BusinessAdvisor {
  id: string;
  kind: string;
  name: string;
  firm: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface BusinessCoverage {
  id: string;
  subject_type: string;
  subject_person_id: string | null;
  subject_name: string | null;
  carrier: string | null;
  product: string | null;
  coverage_amount: number | null;
  monthly_premium: number | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface BusinessDetail extends Business {
  people: BusinessPerson[];
  advisors: BusinessAdvisor[];
  coverage: BusinessCoverage[];
  assessment: BusinessAssessment | null;
  matches: BusinessMatch[];
  documents: BusinessDocumentMeta[];
}

// ---------- Business Protection document vault, case file and AI coach brief ----------
export type BusinessDocumentCategory = 'financial' | 'legal' | 'carrier' | 'identity' | 'other';

export interface BusinessDocumentMeta {
  id: string;
  business_id: string;
  title: string;
  category: BusinessDocumentCategory;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  notes: string | null;
  uploaded_by: string | null;
  uploader_name: string | null;
  created_at: string;
}

export interface BusinessDocumentData extends BusinessDocumentMeta {
  data_base64: string;
}

export interface BusinessDocumentPayload {
  title: string;
  category: BusinessDocumentCategory;
  file_name: string;
  mime_type: string;
  data_base64: string;
  notes?: string | null;
}

export interface BusinessCaseFileCheck {
  key: string;
  done: boolean;
}

export interface BusinessCaseFileTimelineItem {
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
  completeness: BusinessCaseFileCheck[];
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
  timeline: BusinessCaseFileTimelineItem[];
}

export interface BusinessCoachPriority {
  area: string;
  why: string;
  action: string;
}

export interface BusinessCoachMeetingSection {
  section: string;
  points: string[];
}

export interface BusinessCoachBrief {
  id: string;
  business_id: string;
  headline: string;
  summary: string;
  priorities: BusinessCoachPriority[];
  missing_info: string[];
  meeting_plan: BusinessCoachMeetingSection[];
  talking_points: string[];
  compliance_notes: string[];
  practice_prompt: string;
  model: string;
  model_id: string;
  created_at: string;
}

// ---------- Business Protection carrier match and requirement checklist ----------
export type MatchRequirementStatus = 'pending' | 'requested' | 'received' | 'not_needed';

export interface BusinessMatchRequirement {
  id: string;
  requirement_key: string | null;
  label: string | null;
  status: MatchRequirementStatus;
  notes: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface BusinessMatchChosenCarrier {
  id: string | null;
  name: string;
  plan: string | null;
  underwriting: 'simplified' | 'guaranteed' | 'full' | null;
  eapp_url: string | null;
  chosen_at: string;
}

export interface BusinessMatch {
  id: string;
  business_id: string;
  person_id: string | null;
  person_name: string | null;
  product: string;
  answers: QualifyAnswers;
  result: MatchResult;
  chosen_carrier: BusinessMatchChosenCarrier | null;
  requirements: BusinessMatchRequirement[];
  created_at: string;
  updated_at: string;
}

export interface BusinessMatchPayload {
  person_id: string | null;
  person_name: string | null;
  product: string;
  answers: QualifyAnswers;
}

// ---------- Business Protection assessment ----------
export type AssessmentQuestionKey =
  | 'owner_dependence' | 'key_person_impact' | 'absence_runway' | 'buy_sell_status' | 'reserve_funding'
  | 'key_person_coverage' | 'debt_coverage' | 'customer_concentration' | 'owner_age_band' | 'tenure'
  | 'advisors' | 'succession';

// The 12 required answers plus optional numbers that feed the estimates.
export interface AssessmentAnswers {
  owner_dependence: string;
  key_person_impact: string;
  absence_runway: string;
  buy_sell_status: string;
  reserve_funding: string;
  key_person_coverage: string;
  debt_coverage: string;
  customer_concentration: string;
  owner_age_band: string;
  tenure: string;
  advisors: string;
  succession: string;
  owners_count: number | null;
  main_owner_share_pct: number | null;
  key_person_name: string | null;
  key_person_role: string | null;
  key_person_salary: number | null;
  key_person_revenue_pct: number | null;
  recovery_months: number | null;
  buy_sell_funding: number | null;
  exec_bonus_pct: number | null;
  split_dollar_premium: number | null;
  split_dollar_employer_pct: number | null;
  notes: string | null;
}

export interface AssessmentBreakdownItem {
  key: AssessmentQuestionKey;
  value: string;
  points: number;
  max: number;
}

export interface AssessmentEstimate {
  id: 'key_person' | 'buy_sell' | 'loan' | 'lost_profit' | 'exec_bonus' | 'split_dollar';
  amount: number | null;
  inputs: Record<string, number | null>;
  methods?: Record<string, number | null>;
  missing: string[];
}

export interface AssessmentRecommendation {
  key: string;
  priority: 'high' | 'medium' | 'low';
  reasons: string[];
  products: string[];
}

export interface AssessmentResult {
  score: number;
  band: 'critical' | 'exposed' | 'developing' | 'strong';
  breakdown: AssessmentBreakdownItem[];
  estimates: AssessmentEstimate[];
  recommendations: AssessmentRecommendation[];
}

export interface BusinessAssessment {
  id: string;
  business_id: string;
  answers: AssessmentAnswers;
  results: AssessmentResult;
  readiness_score: number;
  readiness_band: string;
  source: string;
  created_at: string;
  updated_at: string;
}

export type BusinessPayload = Omit<Business, 'id' | 'people_count' | 'key_people_count' | 'owners_count' | 'coverage_count' | 'created_at' | 'updated_at'>;
export type BusinessPersonPayload = Omit<BusinessPerson, 'id' | 'person_name' | 'created_at' | 'updated_at'>;
export type BusinessAdvisorPayload = Omit<BusinessAdvisor, 'id' | 'created_at' | 'updated_at'>;
export type BusinessCoveragePayload = Omit<BusinessCoverage, 'id' | 'subject_name' | 'created_at' | 'updated_at'>;

// Signals & Outbound (Business Protection, phase 0).
export interface SignalSourceConfig {
  cities: string[];
  zips: string[];
  occupation_codes: string[];
  include_new_license: boolean;
  new_license_days: number;
  include_long_tenure: boolean;
  min_years_open: number;
  active_only: boolean;
  auto_create_business: boolean;
  max_businesses_per_run: number;
  loan_min_amount: number;
  loan_max_amount: number;
  job_boards: string[];
}

export interface SignalSource {
  key: string;
  state: string;
  state_name: string;
  kind: 'license' | 'sba' | 'jobs' | 'news';
  label: string;
  description: string;
  cadence: string;
  interval_days: number;
  dataset_url: string;
  enabled: boolean;
  config: SignalSourceConfig;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  run_requested_at: string | null;
  next_run_at: string | null;
  pending: boolean;
  updated_at: string;
}

export interface SignalEvent {
  id: string;
  source_key: string;
  type: string;
  business_id: string | null;
  business_name: string;
  dba: string | null;
  person_name: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
  email: string | null;
  event_date: string | null;
  found_at: string;
  source_url: string;
  evidence_text: string;
  details: Record<string, unknown>;
  scores: Record<string, number>;
  score: number;
  status: string;
  outreach: SignalOutreachSummary | null;
  created_at: string;
}

export interface SignalOutreachSummary {
  id: string;
  status: 'active' | 'done' | 'canceled' | 'failed';
  current_step: number;
  total_steps: number;
  recipient_email: string;
  next_run_at: string | null;
}

export interface SignalOutreachStepInput {
  delay_days: number;
  subject: string;
  body: string;
}

export interface SignalOutreachDetail extends SignalOutreachSummary {
  signal_event_id: string | null;
  business_name: string;
  recipient_name: string | null;
  mailbox_id: string;
  approved_at: string;
  steps: (SignalOutreachStepInput & {
    id: string;
    step_no: number;
    status: string;
    scheduled_for: string | null;
    sent_at: string | null;
    error: string | null;
  })[];
}

export interface SignalRun {
  id: string;
  source_key: string;
  status: string;
  worker_id: string | null;
  started_at: string;
  finished_at: string | null;
  rows_scanned: number;
  rows_matched: number;
  signals_new: number;
  businesses_created: number;
  error: string | null;
}

export interface SignalSourceCatalogItem {
  key: string;
  state: string;
  state_name: string;
  kind: 'license' | 'sba' | 'jobs' | 'news';
  label: string;
  description: string;
  cadence: string;
  interval_days: number;
  dataset_url: string;
  dataset_urls?: string[];
  first_seen_only?: boolean;
}

export interface SignalsOverview {
  sources: SignalSource[];
  catalog: SignalSourceCatalogItem[];
  events: SignalEvent[];
  runs: SignalRun[];
  counts: { new: number; dismissed: number; total: number };
  worker_configured: boolean;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const needsCsrf = method !== 'GET' && method !== 'HEAD' && csrfToken;
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: 'include',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(needsCsrf ? { 'x-csrf-token': csrfToken } : {}),
        ...(options.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(0, 'network_error');
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (res.ok) {
    const token = (data as { csrf_token?: unknown } | null)?.csrf_token;
    if (typeof token === 'string' && token) csrfToken = token;
    if (path === '/api/auth/logout') csrfToken = '';
  }
  if (!res.ok) {
    const body = (data ?? {}) as { error?: string; message?: string; issues?: { path: string; message: string }[] };
    throw new ApiError(res.status, body.error ?? 'request_failed', body.issues, body.message);
  }
  return data as T;
}

export interface VoiceTurn {
  speaker: 'agent' | 'caller' | 'system' | 'unknown';
  text: string;
  at?: string | null;
}

export interface VoiceCallItem {
  id: string;
  provider: string;
  external_id: string;
  direction: 'inbound' | 'outbound';
  status: string;
  outcome: CallOutcome | null;
  lead_id: string | null;
  from_number: string | null;
  to_number: string | null;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  transcript: VoiceTurn[];
  summary: string | null;
  recording_url: string | null;
  booking_id: string | null;
  created_at: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone_e164: string | null;
  booking_start: string | null;
  booking_end: string | null;
  booking_status: string | null;
  booking_title: string | null;
  booking_meeting_url: string | null;
}

export interface VoiceStatus {
  webhook_configured: boolean;
  calendar_configured: boolean;
  provider: string;
  timezone: string;
  slot_minutes: number;
  webhook_path: string;
  tools: { availability_path: string; book_path: string };
  env: { webhook: string; calendar: string[] };
}

export interface DialerStatus {
  configured: boolean;
  paused: boolean;
  max_concurrent: number;
  max_attempts: number;
  calling_hours: { start: string; end: string; timezone: string; open_now: boolean };
  active: number;
  queued: number;
  counts: Record<string, number>;
  active_claims: { id: string; lead_id: string; claimed_by: string | null; claimed_at: string | null; first_name: string; last_name: string; phone_e164: string }[];
  claim_path: string;
  complete_path: string;
  env: { webhook: string; concurrency: string };
}

export interface DialerJob {
  id: string;
  lead_id: string;
  phone_e164: string;
  status: 'queued' | 'claimed' | 'done' | 'failed' | 'canceled';
  attempts: number;
  max_attempts: number;
  claimed_by: string | null;
  started_at: string | null;
  finished_at: string | null;
  outcome: CallOutcome | null;
  call_status: string | null;
  error: string | null;
  notes: string | null;
  source: string;
  voice_call_id: string | null;
  created_at: string;
  first_name: string;
  last_name: string;
  lead_status: string;
}

export interface DialerQueueResult {
  queued: { job_id: string; lead_id: string }[];
  skipped: { lead_id: string; reason: string }[];
}

export interface EmailSettings {
  from_name: string | null;
  physical_address: string | null;
  reply_to: string | null;
  footer_text: string | null;
  unsubscribe_base_url: string | null;
  warmup_enabled: boolean;
  updated_at: string;
}

export interface EmailMailbox {
  id: string;
  label: string;
  email_address: string;
  role: 'sender' | 'seed';
  provider: string;
  daily_limit: number;
  ramp_start: number;
  ramp_step: number;
  ramp_max: number;
  ramp_enabled: boolean;
  warmup_started_at: string;
  paused: boolean;
  created_at: string;
  updated_at: string;
}

export interface EmailProgress {
  mailbox_id: string;
  email_address: string;
  label: string;
  role: 'sender' | 'seed';
  paused: boolean;
  day: number;
  target_today: number;
  sent_today: number;
  queued_today: number;
}

export interface EmailCampaign {
  id: string;
  subject: string;
  status: 'sending' | 'sent' | 'canceled';
  total: number;
  sent: number;
  failed: number;
  created_at: string;
  from_email: string | null;
  created_by_name: string | null;
}

export interface EmailJobRow {
  id: string;
  kind: 'warmup' | 'blast';
  status: string;
  recipient_email: string;
  subject: string;
  created_at: string;
  sent_at: string | null;
  error: string | null;
  from_email: string | null;
}

export interface EmailOverview {
  configured: boolean;
  settings: EmailSettings;
  mailboxes: EmailMailbox[];
  progress: EmailProgress[];
  counts: { warmup?: Record<string, number>; blast?: Record<string, number> };
  recent: EmailJobRow[];
  email_suppressed: number;
  campaigns: EmailCampaign[];
  worker: { claim_path: string; complete_path: string };
  env: { worker: string };
}

export interface JdiSettings {
  tenant_id: string;
  enabled: boolean;
  audio_source: 'own' | 'library' | 'tts';
  audio_url_en: string | null;
  audio_url_es: string | null;
  tts_text_en: string | null;
  tts_text_es: string | null;
  tts_voice_en: string | null;
  tts_voice_es: string | null;
  caller_ids: string | null;
  also_sms: boolean;
  sms_text_en: string | null;
  sms_text_es: string | null;
  timezone: string;
  start_time: string;
  stop_time: string;
  run_days: string;
  start_date: string | null;
  stop_date: string | null;
  throttle: number;
  lead_local_window: boolean;
  skip_dnc: boolean;
  skip_not_interested: boolean;
  cooldown_days: number;
  trigger_new_lead: boolean;
  trigger_new_lead_delay_minutes: number;
  trigger_stage_change: boolean;
  trigger_stage: string;
  trigger_stage_delay_minutes: number;
  trigger_appointment: boolean;
  trigger_appointment_minutes_before: number;
  trigger_missed: boolean;
  trigger_missed_delay_minutes: number;
  updated_at?: string;
}
export type JdiSettingsPayload = Partial<Omit<JdiSettings, 'tenant_id' | 'updated_at'>>;
export interface JdiAudioItem { id: string; name: string; url: string }
export interface JdiSendRow {
  id: string;
  lead_id: string | null;
  lead_name: string | null;
  trigger: 'manual' | 'new_lead' | 'stage_change' | 'appointment' | 'missed';
  channel: 'voicemail' | 'sms' | 'both';
  language: 'en' | 'es';
  phone: string | null;
  status: 'scheduled' | 'queued' | 'started' | 'paused' | 'stopped' | 'partial' | 'failed' | 'canceled';
  scheduled_at: string;
  jdi_campaign_id: string | null;
  jdi_campaign_name: string | null;
  sms_job_id: string | null;
  sms_status: string | null;
  error: string | null;
  created_at: string;
}
export interface JdiStatus {
  configured: boolean;
  auth: { configured: boolean; email_set: boolean; base_url: string };
  connected: boolean;
  auth_error: string | null;
  settings: JdiSettings;
  audio_library: JdiAudioItem[];
  voices: string[];
  sends: JdiSendRow[];
  sms: { configured: boolean; env: string; note: string };
}
export interface JdiSendResult {
  scheduled: { id: string; lead_id: string; lead_name: string; channel: string; language: string; scheduled_at: string }[];
  skipped: { lead_id: string; name?: string; reason: string }[];
}

export interface PushSettings {
  public_key: string;
  enabled: boolean;
  new_leads: boolean;
  new_messages: boolean;
  subscriptions: number;
}

// ---------- AI Coach control center (admin) ----------
export type CoachConfigKind = 'prompt' | 'scenario' | 'script' | 'rubric' | 'compliance_rule' | 'objection_category' | 'objection' | 'setting';

export interface CoachObjectionCategory {
  key: string;
  name: string;
  description: string;
}

export interface CoachObjection {
  key: string;
  title: string;
  text: string;
  category: string;
  meaning: string;
  avoid: string;
  response: string;
  alternative: string;
  follow_up: string;
  principle: string;
  next_step: string;
  compliance: string;
}

export interface CoachObjectionsResponse {
  categories: CoachObjectionCategory[];
  objections: CoachObjection[];
  pass_score: number;
  passed: string[];
}

export interface ObjectionDrillResult {
  reply: string;
  score: number;
  passed: boolean;
  feedback: string;
  tip: string;
  pass_score: number;
  model: string;
  model_id: string;
}

export interface CoachConfigItemSummary {
  kind: CoachConfigKind;
  item_key: string;
  title: string;
  is_active: boolean;
  published_version: number;
  has_draft: boolean;
  draft_version: number | null;
  updated_at: string;
  updated_by_name: string | null;
  published_at: string | null;
}

export interface CoachConfigVersion {
  version: number;
  title: string;
  body: string;
  meta: Record<string, unknown>;
  status: 'draft' | 'published' | 'archived';
  note: string | null;
  created_at: string;
  created_by_name: string | null;
  published_at: string | null;
}

export interface CoachConfigDetail {
  kind: CoachConfigKind;
  item_key: string;
  published: { title: string; body: string; meta: Record<string, unknown>; version: number; is_active: boolean } | null;
  draft: CoachConfigVersion | null;
  versions: CoachConfigVersion[];
}

export interface CoachConfigTestResult {
  kind: CoachConfigKind;
  item_key: string;
  result: Record<string, unknown>;
  model: string | null;
  note: string;
}

export interface CoachScriptItem {
  key: string;
  title: string;
  body: string;
  category: string;
  product: string | null;
  language: string;
  updated_at: string;
}

export interface PublishedScenario {
  key: string;
  label: string;
  category: string;
  product: string | null;
}

export const api = {
  me: () => request<{ user: SessionUser; csrf_token: string }>('/api/auth/me'),
  login: (email: string, password: string) =>
    request<{ user: SessionUser; csrf_token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  signup: (payload: { agency_name: string; full_name: string; email: string; password: string; plan: string }) =>
    request<{ user: SessionUser; csrf_token: string; billing: BillingState }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  billingPlans: () => request<{ plans: PlanDef[] }>('/api/billing/plans'),
  billingStatus: () => request<{ billing: BillingState; plans: PlanDef[] }>('/api/billing/status'),
  billingUpdatePlan: (plan: string) =>
    request<{ billing: BillingState; plans: PlanDef[] }>('/api/billing/plan', { method: 'PATCH', body: JSON.stringify({ plan }) }),
  setLocale: (locale: Lang) =>
    request<{ ok: boolean; locale: Lang }>('/api/auth/locale', {
      method: 'PATCH',
      body: JSON.stringify({ locale }),
    }),
  changePassword: (current_password: string, new_password: string) =>
    request<{ ok: boolean }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ current_password, new_password }),
    }),
  pushSettings: () => request<PushSettings>('/api/push/settings'),
  pushSubscribe: (payload: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    request<PushSettings>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pushUnsubscribe: (endpoint: string) =>
    request<PushSettings>('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),
  updatePushPreferences: (payload: { enabled?: boolean; new_leads?: boolean; new_messages?: boolean }) =>
    request<PushSettings>('/api/push/preferences', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  pushTest: () => request<{ sent: number; failed: number }>('/api/push/test', { method: 'POST' }),
  meta: () => request<MetaResponse>('/api/meta'),
  leads: (params: { tab?: string; q?: string; sort?: string; language?: string; business?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (params.tab && params.tab !== 'all') qs.set('tab', params.tab);
    if (params.q && params.q.trim()) qs.set('q', params.q.trim());
    if (params.sort && params.sort !== 'score') qs.set('sort', params.sort);
    if (params.language === 'en' || params.language === 'es') qs.set('language', params.language);
    if (params.business) qs.set('business', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ leads: LeadListItem[] }>(`/api/leads${suffix}`);
  },
  leadDetail: (id: string) => request<LeadDetailResponse>(`/api/leads/${id}`),
  createLead: (payload: Record<string, unknown>) =>
    request<{ lead_id: string; person_id: string; score: number }>('/api/leads', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  importLeads: (csv: string, source_key?: string | null, language?: 'en' | 'es') =>
    request<ImportLeadsResult>('/api/leads/import', {
      method: 'POST',
      body: JSON.stringify({ csv, source_key: source_key || null, language: language || 'en' }),
    }),
  addNote: (leadId: string, body: string) =>
    request<{ activity: { id: string } }>(`/api/leads/${leadId}/activities`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    }),
  updateLead: (leadId: string, payload: { status?: string; language?: 'en' | 'es'; not_interested?: boolean; next_step_label?: string | null; next_step_at?: string | null }) =>
    request<{ lead_id: string; status: string; language?: string; not_interested?: boolean; next_step_label: string | null; next_step_at: string | null }>(`/api/leads/${leadId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteLead: (leadId: string) =>
    request<{ deleted: string[]; not_found: string[] }>(`/api/leads/${leadId}`, { method: 'DELETE' }),
  deleteLeads: (leadIds: string[]) =>
    request<{ deleted: string[]; not_found: string[] }>('/api/leads/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ lead_ids: leadIds }),
    }),
  bulkDismissLeads: (leadIds: string[]) =>
    request<{ updated: string[]; unchanged: string[]; not_found: string[] }>('/api/leads/bulk-dismiss', {
      method: 'POST',
      body: JSON.stringify({ lead_ids: leadIds }),
    }),
  bulkUpdateLeadLanguage: (leadIds: string[], language: 'en' | 'es') =>
    request<{ updated: string[]; unchanged: string[]; not_found: string[] }>('/api/leads/bulk-language', {
      method: 'POST',
      body: JSON.stringify({ lead_ids: leadIds, language }),
    }),
  team: () => request<{ team: TeamMember[] }>('/api/team'),
  createTeamMember: (payload: { full_name: string; email: string; password: string; role: 'agent' | 'admin'; can_delete_leads?: boolean }) =>
    request<{ member: TeamMember }>('/api/team', { method: 'POST', body: JSON.stringify(payload) }),
  updateTeamMember: (id: string, payload: { can_delete_leads?: boolean; is_active?: boolean }) =>
    request<{ member: TeamMember }>(`/api/team/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  createReferral: (leadId: string, payload: ReferralPayload) =>
    request<{ referral: LeadReferral & { referred_by_lead_id: string; referred_by_name: string } }>(`/api/leads/${leadId}/referrals`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  scripts: () => request<{ scripts: LeadScript[] }>('/api/scripts'),
  createScript: (payload: { name?: string | null; text: string; source_filename?: string | null }) =>
    request<{ script: LeadScript }>('/api/scripts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  renameScript: (scriptId: string, name: string) =>
    request<{ script: LeadScript }>(`/api/scripts/${scriptId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),
  deleteScript: (scriptId: string) =>
    request<{ ok: boolean }>(`/api/scripts/${scriptId}`, { method: 'DELETE' }),
  setLeadScripts: (leadId: string, scriptIds: string[]) =>
    request<{ scripts: LeadScript[] }>(`/api/leads/${leadId}/scripts`, {
      method: 'PUT',
      body: JSON.stringify({ script_ids: scriptIds }),
    }),
  dialSettings: () => request<DialSettings>('/api/dial/settings'),
  updateDialSettings: (phone: string | null) =>
    request<DialSettings>('/api/dial/settings', {
      method: 'PUT',
      body: JSON.stringify({ phone }),
    }),
  startBridgeCall: (leadId: string) =>
    request<{ ok: boolean; lead_name: string; status: string; call_sid: string }>('/api/dial/call', {
      method: 'POST',
      body: JSON.stringify({ lead_id: leadId }),
    }),
  carriers: () => request<{ carriers: Carrier[] }>('/api/carriers'),
  addCarrier: (payload: CarrierPayload) =>
    request<{ carrier: Carrier }>('/api/carriers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCarrier: (id: string, payload: CarrierPayload) =>
    request<{ carrier: Carrier }>(`/api/carriers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteCarrier: (id: string) => request<{ ok: boolean }>(`/api/carriers/${id}`, { method: 'DELETE' }),
  searchMedications: (q: string) =>
    request<{ medications: MedicationMatch[] }>(`/api/carriers/medications?q=${encodeURIComponent(q)}`),
  matchCarriers: (answers: QualifyAnswers) =>
    request<{ result: MatchResult }>('/api/carriers/match', {
      method: 'POST',
      body: JSON.stringify(answers),
    }),
  saveQualification: (leadId: string, answers: QualifyAnswers) =>
    request<{ qualification: SavedQualification }>(`/api/leads/${leadId}/qualification`, {
      method: 'PUT',
      body: JSON.stringify(answers),
    }),
  chooseCarrier: (leadId: string, carrierId: string | null) =>
    request<{ chosen_carrier: ChosenCarrier | null }>(`/api/leads/${leadId}/chosen-carrier`, {
      method: 'PUT',
      body: JSON.stringify({ carrier_id: carrierId }),
    }),
  businesses: () => request<{ businesses: Business[] }>('/api/businesses'),
  business: (id: string) => request<{ business: BusinessDetail }>(`/api/businesses/${id}`),
  addBusiness: (payload: BusinessPayload) =>
    request<{ business: BusinessDetail }>('/api/businesses', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBusiness: (id: string, payload: BusinessPayload) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteBusiness: (id: string) => request<{ ok: boolean }>(`/api/businesses/${id}`, { method: 'DELETE' }),
  addBusinessPerson: (businessId: string, payload: BusinessPersonPayload) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/people`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBusinessPerson: (businessId: string, personRowId: string, payload: BusinessPersonPayload) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/people/${personRowId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteBusinessPerson: (businessId: string, personRowId: string) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/people/${personRowId}`, { method: 'DELETE' }),
  addBusinessAdvisor: (businessId: string, payload: BusinessAdvisorPayload) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/advisors`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBusinessAdvisor: (businessId: string, advisorId: string, payload: BusinessAdvisorPayload) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/advisors/${advisorId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteBusinessAdvisor: (businessId: string, advisorId: string) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/advisors/${advisorId}`, { method: 'DELETE' }),
  addBusinessCoverage: (businessId: string, payload: BusinessCoveragePayload) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/coverage`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBusinessCoverage: (businessId: string, coverageId: string, payload: BusinessCoveragePayload) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/coverage/${coverageId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteBusinessCoverage: (businessId: string, coverageId: string) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/coverage/${coverageId}`, { method: 'DELETE' }),
  saveBusinessAssessment: (businessId: string, answers: AssessmentAnswers) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/assessment`, {
      method: 'POST',
      body: JSON.stringify(answers),
    }),
  saveBusinessMatch: (businessId: string, payload: BusinessMatchPayload) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/matches`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteBusinessMatch: (businessId: string, matchId: string) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/matches/${matchId}`, { method: 'DELETE' }),
  chooseBusinessMatchCarrier: (businessId: string, matchId: string, carrierId: string | null) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/matches/${matchId}/chosen-carrier`, {
      method: 'PUT',
      body: JSON.stringify({ carrier_id: carrierId }),
    }),
  addBusinessMatchRequirement: (businessId: string, matchId: string, label: string) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/matches/${matchId}/requirements`, {
      method: 'POST',
      body: JSON.stringify({ label }),
    }),
  updateBusinessMatchRequirement: (
    businessId: string,
    matchId: string,
    requirementId: string,
    payload: { status?: MatchRequirementStatus; notes?: string | null },
  ) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/matches/${matchId}/requirements/${requirementId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  addBusinessDocument: (businessId: string, payload: BusinessDocumentPayload) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/documents`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getBusinessDocument: (businessId: string, documentId: string) =>
    request<{ document: BusinessDocumentData }>(`/api/businesses/${businessId}/documents/${documentId}`),
  deleteBusinessDocument: (businessId: string, documentId: string) =>
    request<{ business: BusinessDetail }>(`/api/businesses/${businessId}/documents/${documentId}`, { method: 'DELETE' }),
  businessCaseFile: (businessId: string) =>
    request<{ case_file: BusinessCaseFile }>(`/api/businesses/${businessId}/case-file`),
  businessCoachLatest: (businessId: string) =>
    request<{ brief: BusinessCoachBrief | null }>(`/api/businesses/${businessId}/coach-brief`),
  signalsOverview: () => request<SignalsOverview>('/api/signals/overview'),
  addSignalSource: (key: string) =>
    request<{ source: SignalSource }>('/api/signals/sources', {
      method: 'POST',
      body: JSON.stringify({ key }),
    }),
  removeSignalSource: (key: string) =>
    request<{ key: string; removed: boolean }>(`/api/signals/sources/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    }),
  updateSignalSource: (key: string, payload: { enabled?: boolean; config?: Partial<SignalSourceConfig> }) =>
    request<{ source: SignalSource }>(`/api/signals/sources/${encodeURIComponent(key)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  runSignalSource: (key: string) =>
    request<{ source: SignalSource }>(`/api/signals/sources/${encodeURIComponent(key)}/run`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  setSignalEventStatus: (id: string, status: 'new' | 'dismissed') =>
    request<{ event: SignalEvent }>(`/api/signals/events/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  bulkDismissSignalEvents: (eventIds: string[]) =>
    request<{ updated: string[]; unchanged: string[]; not_found: string[] }>('/api/signals/events/bulk-dismiss', {
      method: 'POST',
      body: JSON.stringify({ event_ids: eventIds }),
    }),
  addSignalEventToBusiness: (id: string) =>
    request<{ event: SignalEvent; business_id: string; created: boolean }>(`/api/signals/events/${id}/add-business`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  approveSignalOutreach: (eventId: string, payload: {
    mailbox_id: string;
    recipient_email: string;
    recipient_name?: string;
    steps: SignalOutreachStepInput[];
  }) =>
    request<{ outreach: SignalOutreachDetail }>(`/api/signals/events/${eventId}/outreach`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cancelSignalOutreach: (id: string) =>
    request<{ outreach: SignalOutreachDetail }>(`/api/signals/outreach/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  coachBusiness: (payload: { business_id: string; focus?: string | null; language?: 'en' | 'es'; model?: string | null }) =>
    request<{ brief: BusinessCoachBrief }>('/api/coach/business', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  messageStatus: () => request<MessageStatus>('/api/messages/status'),
  sendMessages: (payload: { channel: MessageChannel; body: string; lead_ids: string[] }) =>
    request<MessageCampaignResult>('/api/messages/campaigns', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  dashboard: () => request<DashboardResponse>('/api/dashboard'),
  branding: () => request<Branding>('/api/branding'),
  updateBranding: (payload: Branding) =>
    request<{ branding: Branding }>('/api/settings/branding', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  integrations: () => request<IntegrationSettings>('/api/settings/integrations'),
  bookings: () => request<{ bookings: BookingListItem[] }>('/api/bookings'),
  calendarEvents: (from: string, to: string) =>
    request<{ events: CalendarEvent[] }>(`/api/calendar/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  createCalendarEvent: (payload: {
    lead_id: string;
    event_type: string;
    title?: string | null;
    starts_at: string;
    duration_minutes?: number;
    notes?: string | null;
  }) => request<{ event: CalendarEvent }>('/api/calendar/events', { method: 'POST', body: JSON.stringify(payload) }),
  updateCalendarEvent: (
    id: string,
    payload: { event_type?: string; title?: string | null; starts_at?: string; duration_minutes?: number; notes?: string | null },
  ) => request<{ event: CalendarEvent }>(`/api/calendar/events/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteCalendarEvent: (id: string) => request<{ deleted: string }>(`/api/calendar/events/${id}`, { method: 'DELETE' }),
  appointmentAlerts: () => request<{ popups: AppointmentAlertPopup[]; recent: RecentAppointmentAlert[] }>('/api/appointments/alerts'),
  ackAppointmentAlert: (id: string) => request<{ ok: boolean }>(`/api/appointments/alerts/${id}/ack`, { method: 'POST' }),
  missedAppointments: () => request<{ missed: MissedAppointment[] }>('/api/appointments/missed'),
  inboxConversations: () => request<{ conversations: ConversationListItem[] }>('/api/inbox/conversations'),
  inboxConversation: (id: string) => request<ConversationDetail>(`/api/inbox/conversations/${id}`),
  inboxReply: (id: string, body: string) =>
    request<{ message: InboxMessage }>(`/api/inbox/conversations/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    }),
  inboxSuggest: (id: string, model?: string | null) =>
    request<{ draft: string; model: string; model_id: string }>(`/api/inbox/conversations/${id}/suggest`, {
      method: 'POST',
      body: JSON.stringify({ model: model ?? null }),
    }),
  callList: () => request<{ leads: CallLeadItem[] }>('/api/calls/list'),
  callHistory: () => request<{ calls: CallHistoryItem[] }>('/api/calls/history'),
  logCall: (leadId: string, payload: { outcome: CallOutcome; notes?: string | null; duration_seconds?: number | null }) =>
    request<{ call: { id: string; outcome: CallOutcome; status: string; stage_changed: boolean } }>(`/api/leads/${leadId}/calls`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  reports: () => request<ReportsResponse>('/api/reports'),
  aiStatus: () => request<AiStatus>('/api/ai/status'),
  aiAssistant: (question: string, history: { role: 'user' | 'assistant'; content: string }[], model?: string | null) =>
    request<{ answer: string; model: string; model_id: string }>('/api/ai/assistant', {
      method: 'POST',
      body: JSON.stringify({ question, history, model: model ?? null }),
    }),
  aiCoach: (payload: {
    scenario?: string | null;
    custom_scenario?: string | null;
    difficulty?: string | null;
    message: string;
    history: { role: 'user' | 'assistant'; content: string }[];
    model?: string | null;
  }) =>
    request<{ reply: string; model: string; model_id: string }>('/api/ai/coach', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  aiScore: (payload: {
    scenario?: string | null;
    custom_scenario?: string | null;
    difficulty?: string | null;
    source?: 'roleplay' | 'transcript';
    transcript: string;
    model?: string | null;
  }) =>
    request<CallScore>('/api/ai/score', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  coachProgress: () => request<CoachProgress>('/api/coach/progress'),
  coachScenarioGenerate: (payload: {
    idea: string;
    difficulty?: string | null;
    product?: string | null;
    language?: 'en' | 'es' | null;
    model?: string | null;
  }) =>
    request<CoachGeneratedScenario>('/api/coach/scenarios/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  coachScenarios: () => request<{ scenarios: CoachScenarioPreset[] }>('/api/coach/scenarios'),
  saveCoachScenario: (payload: {
    name: string;
    scenario: string;
    difficulty?: string | null;
    persona?: CoachPersona | null;
  }) =>
    request<{ scenario: CoachScenarioPreset }>('/api/coach/scenarios', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteCoachScenario: (id: string) =>
    request<{ ok: boolean }>(`/api/coach/scenarios/${id}`, { method: 'DELETE' }),
  shareCoachScenario: (id: string, shared: boolean) =>
    request<{ ok: boolean; shared: boolean }>(`/api/coach/scenarios/${id}/share`, {
      method: 'POST',
      body: JSON.stringify({ shared }),
    }),
  coachObjections: () => request<CoachObjectionsResponse>('/api/coach/objections'),
  coachObjectionDrill: (payload: {
    key: string;
    message: string;
    history?: { role: 'user' | 'assistant'; content: string }[];
    model?: string | null;
  }) =>
    request<ObjectionDrillResult>('/api/coach/objections/drill', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  coachLine: (payload: {
    line: string;
    context?: string | null;
    scenario?: string | null;
    custom_scenario?: string | null;
    language?: 'en' | 'es' | null;
    model?: string | null;
  }) =>
    request<CoachLineFeedback>('/api/coach/line', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  coachPlan: (payload: { focus?: string | null; language?: 'en' | 'es' | null; model?: string | null }) =>
    request<CoachPlan>('/api/coach/plan', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  coachPlanLatest: () => request<{ plan: CoachPlan | null }>('/api/coach/plan'),
  coachSession: (id: string) => request<{ session: CoachSessionDetail }>(`/api/coach/sessions/${id}`),
  coachCertifications: () => request<{ certifications: CoachCertification[] }>('/api/coach/certifications'),
  coachTeam: () => request<{ team: CoachTeamMember[] }>('/api/coach/team'),
  coachTeamMember: (userId: string) => request<CoachTeamDetail>(`/api/coach/team/${userId}`),
  coachTasks: (all = false) => request<{ tasks: CoachTask[] }>(`/api/coach/tasks${all ? '?all=1' : ''}`),
  createCoachTask: (payload: {
    assigned_to: string;
    title: string;
    notes?: string | null;
    skill?: string | null;
    scenario?: string | null;
    due_at?: string | null;
  }) =>
    request<{ task: CoachTask }>('/api/coach/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCoachTask: (id: string, payload: {
    status?: 'open' | 'done' | 'dismissed';
    title?: string;
    notes?: string | null;
    skill?: string | null;
    scenario?: string | null;
    due_at?: string | null;
  }) =>
    request<{ task: CoachTask }>(`/api/coach/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteCoachTask: (id: string) => request<{ ok: boolean }>(`/api/coach/tasks/${id}`, { method: 'DELETE' }),
  coachScorecards: () => request<CoachScorecards>('/api/coach/scorecards'),
  coachPublishedScenarios: () => request<{ scenarios: PublishedScenario[] }>('/api/coach/scenarios/published'),
  coachScripts: () => request<{ scripts: CoachScriptItem[] }>('/api/coach/scripts'),
  coachConfigItems: () => request<{ items: CoachConfigItemSummary[] }>('/api/coach/control/items'),
  coachConfigItem: (kind: string, key: string) => request<CoachConfigDetail>(`/api/coach/control/items/${kind}/${key}`),
  saveCoachConfigDraft: (kind: string, key: string, payload: { title?: string | null; body?: string | null; meta?: Record<string, unknown> | null; note?: string | null }) =>
    request<CoachConfigDetail>(`/api/coach/control/items/${kind}/${key}`, { method: 'PUT', body: JSON.stringify(payload) }),
  publishCoachConfig: (kind: string, key: string) =>
    request<CoachConfigDetail>(`/api/coach/control/items/${kind}/${key}/publish`, { method: 'POST' }),
  rollbackCoachConfig: (kind: string, key: string, version: number) =>
    request<CoachConfigDetail>(`/api/coach/control/items/${kind}/${key}/rollback`, { method: 'POST', body: JSON.stringify({ version }) }),
  duplicateCoachConfig: (kind: string, key: string, new_key: string, title?: string | null) =>
    request<CoachConfigDetail>(`/api/coach/control/items/${kind}/${key}/duplicate`, { method: 'POST', body: JSON.stringify({ new_key, title: title ?? null }) }),
  archiveCoachConfig: (kind: string, key: string, archived: boolean) =>
    request<CoachConfigDetail>(`/api/coach/control/items/${kind}/${key}/archive`, { method: 'POST', body: JSON.stringify({ archived }) }),
  discardCoachConfigDraft: (kind: string, key: string) =>
    request<CoachConfigDetail | { deleted: true }>(`/api/coach/control/items/${kind}/${key}/draft`, { method: 'DELETE' }),
  deleteCoachConfigItem: (kind: string, key: string) =>
    request<{ ok: boolean }>(`/api/coach/control/items/${kind}/${key}`, { method: 'DELETE' }),
  testCoachConfig: (payload: {
    kind: CoachConfigKind; item_key: string; title?: string | null; body?: string | null;
    meta?: Record<string, unknown> | null; sample?: string | null; model?: string | null;
  }) => request<CoachConfigTestResult>('/api/coach/control/test', { method: 'POST', body: JSON.stringify(payload) }),
  coachGate: () => request<CoachGateStatus>('/api/coach/gate'),
  saveCoachGate: (payload: { enabled: boolean; products: string[]; skills: string[] }) =>
    request<{ settings: CoachGateSettings }>('/api/coach/gate', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  aiCase: (payload: CaseReviewInput) =>
    request<CaseReview>('/api/ai/case', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  kbDocuments: () =>
    request<{ documents: KbDocument[]; chunks: number; conflicts?: KbConflict[] }>('/api/kb/documents'),
  addKbDocument: (payload: {
    title?: string | null;
    source?: string | null;
    category?: string | null;
    expiry_date?: string | null;
    text?: string | null;
    file_name?: string | null;
    file_base64?: string | null;
  }) =>
    request<{ document: KbDocument }>('/api/kb/documents', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateKbDocument: (
    id: string,
    payload: {
      title?: string | null;
      source?: string | null;
      category?: string | null;
      expiry_date?: string | null;
      text?: string | null;
      file_name?: string | null;
      file_base64?: string | null;
      source_type?: 'text' | 'file' | 'crm' | null;
    },
  ) =>
    request<{ document: KbDocument }>(`/api/kb/documents/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  fetchKbUrl: (payload: { url: string; title?: string | null; source?: string | null; category?: string | null; expiry_date?: string | null }) =>
    request<{ document: KbDocument }>('/api/kb/fetch-url', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteKbDocument: (id: string) =>
    request<{ ok: boolean }>(`/api/kb/documents/${id}`, { method: 'DELETE' }),
  aiStudy: (question: string, history: { role: 'user' | 'assistant'; content: string }[], model?: string | null) =>
    request<{ answer: string; sources: KbSource[]; model: string | null; model_id: string | null }>('/api/ai/study', {
      method: 'POST',
      body: JSON.stringify({ question, history, model: model ?? null }),
    }),
  aiLiveSuggest: (payload: {
    lead_id?: string | null;
    transcript: { speaker?: 'agent' | 'client' | 'unknown'; text: string }[];
    model?: string | null;
  }) =>
    request<LiveSuggestion>('/api/ai/live-suggest', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  mediaStatus: () => request<MediaStatus>('/api/media/status'),
  mediaVoices: () => request<{ voices: MediaVoice[] }>('/api/media/voices'),
  createVoiceClone: (payload: { name: string; consent: true; sample_mime: string; sample_audio: string; description?: string | null; language?: 'en' | 'es' | null; provider?: string | null; engine?: string | null }) =>
    request<{ voice: MediaVoice; job: MediaJob }>('/api/media/voices', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  importVoice: (payload: { provider: 'elevenlabs' | 'heygen'; model_voice_id: string; name: string; language?: string | null; gender?: string | null; preview_url?: string | null }) =>
    request<{ voice: MediaVoice }>('/api/media/voices/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  mediaCatalog: () => request<MediaCatalog>('/api/media/catalog'),
  createPhotoAvatar: (payload: { name: string; image_mime: string; image_base64: string }) =>
    request<{ avatar: MediaCatalog['saved_avatars'][number] }>('/api/media/avatars/photo', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  mediaJobs: () => request<{ jobs: MediaJob[] }>('/api/media/jobs'),
  createSpeech: (payload: {
    voice_id: string;
    text: string;
    provider?: string | null;
    engine?: string | null;
    title?: string | null;
    model?: string | null;
    tone?: string | null;
    language?: 'en' | 'es' | null;
    voice_settings?: MediaVoiceSettingsPayload | null;
  }) =>
    request<{ job: MediaJob }>('/api/media/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createAvatarVideo: (payload: {
    voice_id: string;
    text: string;
    avatar_mime?: string | null;
    avatar_image?: string | null;
    avatar_id?: string | null;
    provider?: string | null;
    engine?: string | null;
    title?: string | null;
    tone?: string | null;
    language?: 'en' | 'es' | null;
    model?: string | null;
    voice_settings?: MediaVoiceSettingsPayload | null;
  }) =>
    request<{ job: MediaJob }>('/api/media/jobs/avatar', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  mediaScriptAssist: (payload: {
    mode: 'polish' | 'shorten' | 'expand' | 'translate_es' | 'translate_en' | 'hook';
    format: 'voiceover' | 'avatar_video' | 'voicemail' | 'follow_up' | 'appointment' | 'cold_intro';
    tone?: string | null;
    language: 'en' | 'es';
    text: string;
  }) =>
    request<{ text: string; model: string; model_id: string }>('/api/media/script-assist', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  mediaProjects: () => request<{ projects: MediaProject[] }>('/api/media/projects'),
  createMediaProject: (payload: { title: string; format: 'voiceover' | 'avatar_video'; script: string; voice_id?: string | null; avatar_id?: string | null; language: 'en' | 'es'; tone?: string | null; options?: Record<string, unknown> | null }) =>
    request<{ project: MediaProject }>('/api/media/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteMediaProject: (id: string) => request<{ ok: boolean }>(`/api/media/projects/${id}`, { method: 'DELETE' }),
  mediaJobMediaUrl: (id: string) => `/api/media/jobs/${id}/media`,
  speechStatus: () => request<SpeechStatus>('/api/speech/status'),
  speak: (payload: { text: string; provider?: 'auto' | 'open_source' | 'paid' | null; voice?: string | null; language?: 'en' | 'es' | null }) =>
    request<QuickSpeechResult>('/api/speech', { method: 'POST', body: JSON.stringify(payload) }),
  speechJob: (id: string) => request<QuickSpeechResult>(`/api/speech/${id}`),
  voiceStatus: () => request<VoiceStatus>('/api/voice/status'),
  voiceCalls: () => request<{ calls: VoiceCallItem[] }>('/api/voice/calls'),
  dialerStatus: () => request<DialerStatus>('/api/dialer/status'),
  dialerJobs: () => request<{ jobs: DialerJob[] }>('/api/dialer/jobs'),
  dialerQueue: (payload: { lead_ids?: string[]; auto?: boolean; limit?: number; notes?: string | null }) =>
    request<DialerQueueResult>('/api/dialer/queue', { method: 'POST', body: JSON.stringify(payload) }),
  dialerCancel: (id: string) => request<{ job_id: string; status: string }>(`/api/dialer/jobs/${id}/cancel`, { method: 'POST' }),
  dialerPause: (paused: boolean) =>
    request<{ status: DialerStatus }>('/api/dialer/pause', { method: 'POST', body: JSON.stringify({ paused }) }),
  updateLeadContact: (id: string, payload: LeadContactPayload) =>
    request<{ ok: boolean }>(`/api/leads/${id}/contact`, { method: 'PATCH', body: JSON.stringify(payload) }),
  sendLeadEmail: (id: string, payload: { mailbox_id: string; subject: string; body: string; to?: string | null }) =>
    request<{ job_id: string; campaign_id: string; status: string; recipient_email: string }>(
      `/api/leads/${id}/emails`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  emailOverview: () => request<EmailOverview>('/api/email/overview'),
  emailUpdateSettings: (payload: Partial<Pick<EmailSettings, 'from_name' | 'physical_address' | 'reply_to' | 'footer_text' | 'unsubscribe_base_url' | 'warmup_enabled'>>) =>
    request<EmailSettings>('/api/email/settings', { method: 'PATCH', body: JSON.stringify(payload) }),
  emailAddMailbox: (payload: { label?: string; email_address: string; role: 'sender' | 'seed'; ramp_start?: number; ramp_step?: number; ramp_max?: number; daily_limit?: number }) =>
    request<{ mailbox: EmailMailbox }>('/api/email/mailboxes', { method: 'POST', body: JSON.stringify(payload) }),
  emailUpdateMailbox: (id: string, payload: { paused?: boolean; ramp_start?: number; ramp_step?: number; ramp_max?: number; label?: string }) =>
    request<{ mailbox: EmailMailbox }>(`/api/email/mailboxes/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  emailDeleteMailbox: (id: string) => request<{ ok: boolean }>(`/api/email/mailboxes/${id}`, { method: 'DELETE' }),
  emailCreateCampaign: (payload: { mailbox_id: string; subject: string; body: string; limit?: number }) =>
    request<{ campaign_id: string; recipients: number; status: string }>('/api/email/campaigns', { method: 'POST', body: JSON.stringify(payload) }),
  emailCancelCampaign: (id: string) => request<{ campaign_id: string; status: string }>(`/api/email/campaigns/${id}/cancel`, { method: 'POST' }),
  jdiStatus: () => request<JdiStatus>('/api/jdi/status'),
  jdiUpdateSettings: (payload: JdiSettingsPayload) =>
    request<JdiSettings>('/api/jdi/settings', { method: 'PATCH', body: JSON.stringify(payload) }),
  jdiUploadAudio: (payload: { language: 'en' | 'es'; filename: string; data_base64: string }) =>
    request<{ url: string }>('/api/jdi/audio/upload', { method: 'POST', body: JSON.stringify(payload) }),
  jdiTts: (payload: { language: 'en' | 'es'; text: string; voice?: string | null }) =>
    request<{ url: string }>('/api/jdi/audio/tts', { method: 'POST', body: JSON.stringify(payload) }),
  jdiSend: (payload: { lead_ids: string[]; scheduled_at?: string | null; channel?: 'voicemail' | 'sms' | 'both' }) =>
    request<JdiSendResult>('/api/jdi/send', { method: 'POST', body: JSON.stringify(payload) }),
  jdiSendAction: (id: string, action: 'pause' | 'resume' | 'stop') =>
    request<{ ok: boolean; status: string }>(`/api/jdi/sends/${id}/action`, { method: 'POST', body: JSON.stringify({ action }) }),
  automations: () => request<{ automations: AutomationSetting[] }>('/api/automations'),
  updateAutomation: (key: string, payload: { enabled?: boolean; config?: Record<string, unknown> }) =>
    request<{ automation: AutomationSetting }>(`/api/automations/${encodeURIComponent(key)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  runAutomation: (key: string) =>
    request<{ result: Record<string, unknown> }>(`/api/automations/${encodeURIComponent(key)}/run`, { method: 'POST' }),
  automationRuns: (key?: string) =>
    request<{ runs: AutomationRun[] }>(`/api/automations/runs${key ? `?key=${encodeURIComponent(key)}` : ''}`),
  automationFollowups: () => request<{ due: FollowupDue[] }>('/api/automations/followups'),
  reactivationPreview: (payload: { stage?: string; language?: 'en' | 'es' | 'any'; state?: string; days?: number }) =>
    request<{ leads: ReactivationLead[]; script_en: string; script_es: string }>('/api/automations/reactivation/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  reactivationSend: (payload: { lead_ids: string[]; channel: 'email' | 'voicemail' }) =>
    request<{ queued: string[]; skipped: { lead_id: string; reason: string }[] }>('/api/automations/reactivation/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  digestPreview: (locale: 'en' | 'es') =>
    request<{ text: string }>(`/api/automations/digest/preview?locale=${locale}`),
  digestSend: () => request<{ sent: number; reason: string | null; text: string }>('/api/automations/digest/send', { method: 'POST' }),
  leadTasks: (leadId: string) => request<{ tasks: LeadTask[] }>(`/api/leads/${leadId}/tasks`),
  updateLeadTask: (leadId: string, taskId: string, status: 'open' | 'done' | 'dismissed') =>
    request<{ task: LeadTask }>(`/api/leads/${leadId}/tasks/${taskId}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  growthOverview: () => request<GrowthOverview>('/api/growth/overview'),
  growthUpdateSettings: (payload: Partial<GrowthSettings>) =>
    request<{ settings: GrowthSettings }>('/api/growth/settings', { method: 'PATCH', body: JSON.stringify(payload) }),
  growthCreateReview: (payload: { lead_id?: string | null; customer_name?: string; customer_email?: string }) =>
    request<{ review: ReviewRequest }>('/api/growth/reviews', { method: 'POST', body: JSON.stringify(payload) }),
  growthSendReview: (id: string) => request<{ review: ReviewRequest; sent: boolean }>(`/api/growth/reviews/${id}/send`, { method: 'POST' }),
  growthReviewAi: (id: string, model?: string | null) =>
    request<{ draft: string; model: string }>(`/api/growth/reviews/${id}/ai-reply`, { method: 'POST', body: JSON.stringify({ model: model ?? null }) }),
  growthUpdateReview: (id: string, payload: { reply?: string | null; status?: string }) =>
    request<{ review: ReviewRequest }>(`/api/growth/reviews/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  growthDeleteReview: (id: string) => request<{ ok: true }>(`/api/growth/reviews/${id}`, { method: 'DELETE' }),
  growthSocialConnection: () => request<SocialConnectionInfo>('/api/growth/social/connection'),
  growthCreateSocial: (payload: SocialPostPayload) =>
    request<{ post: SocialPost }>('/api/growth/social/posts', { method: 'POST', body: JSON.stringify(payload) }),
  growthSocialAi: (payload: { topic: string; channel: string; count?: number; model?: string | null }) =>
    request<{ posts: { body: string }[]; model: string }>('/api/growth/social/ai-draft', { method: 'POST', body: JSON.stringify(payload) }),
  growthUpdateSocial: (id: string, payload: Partial<SocialPostPayload>) =>
    request<{ post: SocialPost }>(`/api/growth/social/posts/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  growthPublishSocial: (id: string) => request<{ post: SocialPost }>(`/api/growth/social/posts/${id}/publish`, { method: 'POST' }),
  growthDeleteSocial: (id: string) => request<{ ok: true }>(`/api/growth/social/posts/${id}`, { method: 'DELETE' }),
  growthCreateSite: (payload: LandingPagePayload) =>
    request<{ page: LandingPage }>('/api/growth/sites', { method: 'POST', body: JSON.stringify(payload) }),
  growthUpdateSite: (id: string, payload: Partial<LandingPagePayload>) =>
    request<{ page: LandingPage }>(`/api/growth/sites/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  growthDeleteSite: (id: string) => request<{ ok: true }>(`/api/growth/sites/${id}`, { method: 'DELETE' }),
  growthCreateForm: (payload: GrowthFormPayload) =>
    request<{ form: GrowthForm }>('/api/growth/forms', { method: 'POST', body: JSON.stringify(payload) }),
  growthUpdateForm: (id: string, payload: Partial<GrowthFormPayload>) =>
    request<{ form: GrowthForm }>(`/api/growth/forms/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  growthDeleteForm: (id: string) => request<{ ok: true }>(`/api/growth/forms/${id}`, { method: 'DELETE' }),
  growthCreateProduct: (payload: GrowthProductPayload) =>
    request<{ product: GrowthProduct }>('/api/growth/products', { method: 'POST', body: JSON.stringify(payload) }),
  growthUpdateProduct: (id: string, payload: Partial<GrowthProductPayload>) =>
    request<{ product: GrowthProduct }>(`/api/growth/products/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  growthDeleteProduct: (id: string) => request<{ ok: true }>(`/api/growth/products/${id}`, { method: 'DELETE' }),
  growthCreatePayment: (payload: PaymentPayload) =>
    request<{ payment: PaymentRequest }>('/api/growth/payments', { method: 'POST', body: JSON.stringify(payload) }),
  growthSyncPayment: (id: string) => request<{ payment: PaymentRequest }>(`/api/growth/payments/${id}/sync`, { method: 'POST' }),
  growthMarkPaid: (id: string) => request<{ payment: PaymentRequest }>(`/api/growth/payments/${id}/mark-paid`, { method: 'POST' }),
  growthCancelPayment: (id: string) => request<{ payment: PaymentRequest }>(`/api/growth/payments/${id}/cancel`, { method: 'POST' }),
  growthCreateSchedule: (payload: ReportSchedulePayload) =>
    request<{ schedule: ReportSchedule }>('/api/growth/reports/schedules', { method: 'POST', body: JSON.stringify(payload) }),
  growthUpdateSchedule: (id: string, payload: Partial<ReportSchedulePayload>) =>
    request<{ schedule: ReportSchedule }>(`/api/growth/reports/schedules/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  growthDeleteSchedule: (id: string) => request<{ ok: true }>(`/api/growth/reports/schedules/${id}`, { method: 'DELETE' }),
  growthSendSchedule: (id: string) => request<{ sent: number; text: string }>(`/api/growth/reports/schedules/${id}/send`, { method: 'POST' }),
  growthWorkflowAi: (payload: { prompt: string; model?: string | null }) =>
    request<WorkflowDraft>('/api/growth/workflows/ai', { method: 'POST', body: JSON.stringify(payload) }),
  growthCreateWorkflow: (payload: WorkflowPayload) =>
    request<{ workflow: Workflow }>('/api/growth/workflows', { method: 'POST', body: JSON.stringify(payload) }),
  growthUpdateWorkflow: (id: string, payload: Partial<WorkflowPayload>) =>
    request<{ workflow: Workflow }>(`/api/growth/workflows/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  growthDeleteWorkflow: (id: string) => request<{ ok: true }>(`/api/growth/workflows/${id}`, { method: 'DELETE' }),
  growthRunWorkflow: (id: string) =>
    request<{ summary: string; tasks: number; reviews: number; emails?: number; leads: number }>(`/api/growth/workflows/${id}/run`, { method: 'POST' }),
  growthUpdateInquiry: (id: string, status: 'open' | 'done') =>
    request<{ ok: true }>(`/api/growth/inquiries/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
};

export interface BillingState {
  plan: 'starter' | 'growth' | 'agency';
  plan_name: string;
  status: 'none' | 'trialing' | 'active' | 'past_due' | 'canceled';
  active: boolean;
  trial_ends_at: string | null;
  current_period_end: string | null;
  features: string[];
}

export interface PlanDef {
  key: 'starter' | 'growth' | 'agency';
  name: string;
  price_cents: number;
  features: string[];
}

export interface GrowthSettings {
  reviews_enabled: boolean;
  review_delay_days: number;
  review_subject_en: string;
  review_body_en: string;
  review_subject_es: string;
  review_body_es: string;
  google_review_url: string | null;
  facebook_review_url: string | null;
  receptionist_enabled: boolean;
  receptionist_ai_enabled: boolean;
  receptionist_greeting: string;
  receptionist_after_hours: string;
  receptionist_forward_phone: string | null;
  receptionist_sms_reply: string;
  receptionist_allowed_origins: string;
  payments_enabled: boolean;
  payment_instructions: string;
  social_auto_publish: boolean;
  stripe_key_set: boolean;
  social_publish_url: string;
  social_token_set: boolean;
  social_worker_token_set: boolean;
  ayrshare_key_set: boolean;
  postiz_key_set: boolean;
  postiz_url: string;
  ai_api_key_set: boolean;
  ai_model: string;
  ai_base_url: string;
  // Writable fields only. Secrets are sent when set and never returned.
  stripe_secret_key?: string;
  clear_stripe_secret_key?: boolean;
  social_publish_token?: string;
  clear_social_publish_token?: boolean;
  social_worker_token?: string;
  clear_social_worker_token?: boolean;
  ayrshare_api_key?: string;
  clear_ayrshare_api_key?: boolean;
  postiz_api_key?: string;
  clear_postiz_api_key?: boolean;
  ai_api_key?: string;
  clear_ai_api_key?: boolean;
}

export interface ReviewRequest {
  id: string;
  lead_id: string | null;
  customer_name: string;
  customer_email: string | null;
  token: string;
  status: string;
  rating: number | null;
  feedback: string | null;
  reply: string | null;
  ai_reply: string | null;
  scheduled_for: string | null;
  send_error: string | null;
  created_at: string;
  sent_at: string | null;
  responded_at: string | null;
}

export interface SocialConnectionInfo {
  provider: 'postiz' | 'ayrshare' | 'webhook' | 'worker' | 'none';
  connected: boolean;
  verified: boolean;
  accounts: string[];
  email: string | null;
  title: string | null;
  post_count: number | null;
  post_quota: number | null;
  error: string | null;
}

export interface SocialPost {
  id: string;
  channel: string;
  body: string;
  link_url: string | null;
  media_url: string | null;
  status: string;
  scheduled_at: string | null;
  published_at: string | null;
  external_id: string | null;
  error: string | null;
  created_at: string;
}

export interface SocialPostPayload {
  channel: string;
  body: string;
  link_url?: string | null;
  media_url?: string | null;
  scheduled_at?: string | null;
  publish_now?: boolean;
}

export interface LandingPage {
  id: string;
  slug: string;
  title: string;
  headline: string;
  subheadline: string;
  body: string;
  cta_label: string;
  fields_json: Record<string, unknown>;
  thank_you: string;
  accent_color: string;
  published: boolean;
  views: number;
  submissions: number;
  created_at: string;
}

export interface LandingPagePayload {
  slug: string;
  title: string;
  headline?: string;
  subheadline?: string;
  body?: string;
  cta_label?: string;
  thank_you?: string;
  accent_color?: string;
  fields_json?: Record<string, unknown>;
  published?: boolean;
}

export type GrowthFormFieldType = 'text' | 'email' | 'phone' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'rating' | 'hidden';

export interface GrowthFormField {
  key: string;
  label: string;
  type: GrowthFormFieldType;
  required: boolean;
  placeholder: string;
  options: string[];
  help: string;
}

export interface GrowthForm {
  id: string;
  name: string;
  kind: 'form' | 'survey';
  slug: string;
  title: string;
  description: string;
  submit_label: string;
  success_message: string;
  redirect_url: string | null;
  fields: GrowthFormField[];
  consent_text: string;
  require_consent: boolean;
  published: boolean;
  views: number;
  submissions: number;
  created_at: string;
  updated_at: string;
}

export interface GrowthFormPayload {
  name: string;
  kind: 'form' | 'survey';
  slug: string;
  title: string;
  description: string;
  submit_label: string;
  success_message: string;
  redirect_url: string | null;
  fields: { key: string; label: string; type: GrowthFormFieldType; required?: boolean; placeholder?: string | null; options?: string[] | null; help?: string | null }[];
  consent_text: string;
  require_consent: boolean;
  published: boolean;
}

export interface GrowthFormSubmission {
  id: string;
  form_id: string;
  form_name: string;
  form_kind: 'form' | 'survey';
  lead_id: string | null;
  answers: Record<string, unknown>;
  submitter_name: string | null;
  submitter_email: string | null;
  submitter_phone: string | null;
  created_at: string;
}

export interface GrowthProduct {
  id: string;
  name: string;
  description: string;
  amount_cents: number;
  currency: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface GrowthProductPayload {
  name: string;
  description?: string;
  amount_cents: number;
  currency?: string;
  active?: boolean;
}

export interface PaymentRequest {
  id: string;
  lead_id: string | null;
  product_id: string | null;
  customer_name: string;
  customer_email: string | null;
  description: string;
  amount_cents: number;
  currency: string;
  status: string;
  token: string;
  stripe_session_id: string | null;
  stripe_checkout_url: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface PaymentPayload {
  lead_id?: string | null;
  product_id?: string | null;
  customer_name?: string | null;
  customer_email?: string | null;
  description?: string | null;
  amount_cents?: number | null;
  currency?: string;
  create_checkout?: boolean;
}

export interface ReportSchedule {
  id: string;
  name: string;
  frequency: 'daily' | 'weekly' | 'monthly';
  recipients: string;
  enabled: boolean;
  last_sent_at: string | null;
  last_status: string | null;
  next_run_at: string | null;
  created_at: string;
}

export interface ReportSchedulePayload {
  name: string;
  frequency: 'daily' | 'weekly' | 'monthly';
  recipients: string;
  enabled?: boolean;
}

export interface WorkflowStep {
  type: 'task' | 'email' | 'wait' | 'send_email' | 'review_request';
  title?: string;
  subject?: string;
  body?: string;
  delay_days?: number;
}

export interface Workflow {
  id: string;
  name: string;
  trigger_type: 'new_lead' | 'form_submitted' | 'appointment_booked' | 'policy_issued' | 'payment_paid' | 'review_received' | 'no_contact';
  prompt: string;
  steps: WorkflowStep[];
  enabled: boolean;
  last_run_at: string | null;
  created_at: string;
}

export interface WorkflowPayload {
  name: string;
  trigger_type: string;
  prompt?: string;
  steps: Record<string, unknown>[];
  enabled?: boolean;
}

export interface WorkflowDraft {
  name: string;
  trigger_type: string;
  steps: WorkflowStep[];
  summary: string;
  model: string;
}

export interface GrowthOverview {
  settings: GrowthSettings;
  reviews: ReviewRequest[];
  social: SocialPost[];
  pages: LandingPage[];
  forms: GrowthForm[];
  formSubmissions: GrowthFormSubmission[];
  products: GrowthProduct[];
  payments: PaymentRequest[];
  inquiries: Record<string, unknown>[];
  schedules: ReportSchedule[];
  workflows: Workflow[];
  runs: Record<string, unknown>[];
  enrollments: Record<string, unknown>[];
  leads: { id: string; first_name: string; last_name: string; email: string | null; status: string }[];
  status: {
    stripe_configured: boolean;
    social_postiz_configured: boolean;
    social_ayrshare_configured: boolean;
    social_webhook_configured: boolean;
    social_worker_configured: boolean;
    ai_configured: boolean;
    email_ready: boolean;
  };
  billing: BillingState;
}

export interface AutomationSetting {
  key: string;
  enabled: boolean;
  config: Record<string, unknown>;
  updated_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
}

export interface AutomationRun {
  id: string;
  key: string;
  status: string;
  entity_type: string | null;
  entity_id: string | null;
  summary: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface FollowupDue {
  id: string;
  first_name: string;
  last_name: string;
  status: string;
  score: number;
  language: string;
  email: string | null;
  phone_e164: string | null;
  touched_at: string;
}

export interface ReactivationLead {
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone_e164: string | null;
  language: string;
  status: string;
  city: string | null;
  state: string | null;
  last_touch: string;
}

export interface LeadTask {
  id: string;
  lead_id: string;
  title: string;
  notes: string | null;
  due_at: string | null;
  status: 'open' | 'done' | 'dismissed';
  source: string;
  automation_key: string | null;
  created_at: string;
  completed_at: string | null;
}
