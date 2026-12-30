export type Lang = 'en' | 'es';

export interface SessionUser {
  id: string;
  email: string;
  full_name: string;
  role: string;
  locale: Lang;
}

export interface LeadListItem {
  id: string;
  status: string;
  score: number;
  product_interest: string | null;
  next_step_label: string | null;
  next_step_at: string | null;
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
  source_label: string;
  source_key: string;
  source_channel: string;
  owner_name: string | null;
}

export interface LeadDetailResponse {
  lead: {
    id: string;
    status: string;
    score: number;
    score_reasons: { code: string; points: number }[];
    product_interest: string | null;
    next_step_label: string | null;
    next_step_at: string | null;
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
    source_label: string;
    source_key: string;
    owner_name: string | null;
  };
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
  issues?: { path: string; message: string }[];
  constructor(status: number, code: string, issues?: { path: string; message: string }[]) {
    super(code);
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: 'include',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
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
  if (!res.ok) {
    const body = (data ?? {}) as { error?: string; issues?: { path: string; message: string }[] };
    throw new ApiError(res.status, body.error ?? 'request_failed', body.issues);
  }
  return data as T;
}

export const api = {
  me: () => request<{ user: SessionUser }>('/api/auth/me'),
  login: (email: string, password: string) =>
    request<{ user: SessionUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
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
  meta: () => request<MetaResponse>('/api/meta'),
  leads: (params: { tab?: string; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.tab && params.tab !== 'all') qs.set('tab', params.tab);
    if (params.q && params.q.trim()) qs.set('q', params.q.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ leads: LeadListItem[] }>(`/api/leads${suffix}`);
  },
  leadDetail: (id: string) => request<LeadDetailResponse>(`/api/leads/${id}`),
  createLead: (payload: Record<string, unknown>) =>
    request<{ lead_id: string; person_id: string; score: number }>('/api/leads', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  addNote: (leadId: string, body: string) =>
    request<{ activity: { id: string } }>(`/api/leads/${leadId}/activities`, {
      method: 'POST',
      body: JSON.stringify({ body }),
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
  inboxConversations: () => request<{ conversations: ConversationListItem[] }>('/api/inbox/conversations'),
  inboxConversation: (id: string) => request<ConversationDetail>(`/api/inbox/conversations/${id}`),
  inboxReply: (id: string, body: string) =>
    request<{ message: InboxMessage }>(`/api/inbox/conversations/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    }),
};
