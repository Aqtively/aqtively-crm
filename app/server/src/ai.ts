import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { AiAssistantInput, AiCoachInput, AiScoreInput, CoachScenario } from './schemas.js';
import { getDashboard } from './leads.js';
import { callHistory } from './calls.js';

/**
 * AI provider adapter. Uses any OpenAI-compatible chat completions endpoint.
 * Configure with secrets:
 *   AI_API_KEY   (required to turn AI on)
 *   AI_BASE_URL  (optional, default https://api.openai.com/v1)
 *   AI_MODEL     (optional, default gpt-4o-mini)
 * Without a key the CRM runs normally and the AI routes return 503.
 */
function aiSettings() {
  const apiKey = (process.env.AI_API_KEY ?? '').trim();
  const baseUrl = ((process.env.AI_BASE_URL ?? '').trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = (process.env.AI_MODEL ?? '').trim() || 'gpt-4o-mini';
  return { apiKey, baseUrl, model, configured: Boolean(apiKey) };
}

export function aiStatus(): { configured: boolean; model: string | null } {
  const s = aiSettings();
  return { configured: s.configured, model: s.configured ? s.model : null };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

async function chat(messages: ChatMessage[], opts: { temperature?: number; maxTokens?: number } = {}): Promise<string> {
  const s = aiSettings();
  if (!s.configured) throw new DomainError('ai_not_configured', 503, 'Add AI_API_KEY to turn on AI.');
  let res: Response;
  try {
    res = await fetch(`${s.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.apiKey}` },
      body: JSON.stringify({
        model: s.model,
        messages,
        temperature: opts.temperature ?? 0.3,
        max_tokens: opts.maxTokens ?? 700,
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new DomainError('ai_unavailable', 502, 'The AI service did not answer.');
  }
  if (!res.ok) throw new DomainError('ai_unavailable', 502, 'The AI service returned an error.');
  let data: { choices?: { message?: { content?: string } }[] };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    throw new DomainError('ai_unavailable', 502, 'The AI service returned an invalid answer.');
  }
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new DomainError('ai_unavailable', 502, 'The AI service returned an empty answer.');
  return text;
}

const BASE_RULES =
  'You work inside Aqtively CRM, a life-insurance lead CRM for a licensed insurance agent in the United States. ' +
  'Never invent leads, numbers, carriers, rates, laws or policy terms. ' +
  'Never give legal, tax, medical or underwriting advice; tell the user to confirm with the carrier or a licensed professional. ' +
  'Never promise or guarantee returns or approval. Keep answers short and practical. Reply in the language of the user.';

/** Compact snapshot of this tenant's data for grounded answers. */
async function crmSnapshot(client: Db, tenantId: string): Promise<string> {
  const dash = (await getDashboard(client, tenantId)) as {
    cards: Record<string, number>;
    stages: { status: string; count: number }[];
    sources: { key: string; label: string; count: number }[];
  };
  const leads = await client.query(
    `select p.first_name, p.last_name, p.city, p.state, l.status, l.score, l.product_interest,
            l.next_step_label, l.next_step_at, l.last_contacted_at, l.first_seen_at,
            ls.label as source
       from leads l join persons p on p.id = l.person_id
       join lead_sources ls on ls.id = l.lead_source_id
      where l.tenant_id = $1
      order by l.score desc, l.first_seen_at desc
      limit 30`,
    [tenantId],
  );
  const bookings = await client.query(
    `select b.event_title, b.start_time, b.status, p.first_name, p.last_name
       from calendar_bookings b join persons p on p.id = b.person_id
      where b.tenant_id = $1 and b.start_time >= $2
      order by b.start_time asc limit 5`,
    [tenantId, new Date().toISOString()],
  );
  const conversations = await client.query(
    `select c.status, c.subject, c.last_message_at, p.first_name, p.last_name
       from conversations c join persons p on p.id = c.person_id
      where c.tenant_id = $1
      order by c.last_message_at desc limit 5`,
    [tenantId],
  );
  const calls = (await callHistory(client, tenantId)) as Record<string, unknown>[];
  const snapshot = {
    today_utc: new Date().toISOString().slice(0, 10),
    counts: dash.cards,
    leads_by_stage: dash.stages,
    leads_by_first_source: dash.sources,
    top_leads: leads.rows,
    upcoming_bookings: bookings.rows,
    recent_conversations: conversations.rows,
    recent_calls: calls.slice(0, 5).map((c) => ({
      name: `${c.first_name} ${c.last_name}`, outcome: c.outcome, notes: c.notes, called_at: c.called_at,
    })),
  };
  return JSON.stringify(snapshot);
}

export async function assistantAsk(
  client: Db,
  tenantId: string,
  input: AiAssistantInput,
  userId: string,
  ip?: string | null,
): Promise<{ answer: string }> {
  const data = await crmSnapshot(client, tenantId);
  const history: ChatMessage[] = (input.history ?? []).map((h) => ({ role: h.role, content: h.content }));
  const answer = await chat(
    [
      {
        role: 'system',
        content: `${BASE_RULES}\n\nUse ONLY the CRM data below. If the data does not contain the answer, say so and suggest where to look in the app.\n\nCRM DATA (JSON):\n${data}`,
      },
      ...history,
      { role: 'user', content: input.question },
    ],
    { temperature: 0.2, maxTokens: 600 },
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'ai.assistant_asked', 'user', $2, $3, $4)`,
    [tenantId, userId, JSON.stringify({ question_chars: input.question.length }), ip ?? null],
  );
  return { answer };
}

/** Draft a reply to the visitor in a web chat conversation. Nothing is sent until the agent clicks Send. */
export async function suggestReply(client: Db, tenantId: string, conversationId: string): Promise<{ draft: string }> {
  const conv = await client.query(
    `select c.id, c.subject, p.first_name, p.last_name, p.city, p.state,
            l.status as lead_status, l.product_interest
       from conversations c join persons p on p.id = c.person_id
       left join leads l on l.id = c.lead_id
      where c.id = $1 and c.tenant_id = $2 limit 1`,
    [conversationId, tenantId],
  );
  const c = conv.rows[0];
  if (!c) throw new DomainError('not_found', 404, 'Conversation not found.');
  const msgs = await client.query(
    `select direction, body from messages
      where conversation_id = $1 and tenant_id = $2
      order by created_at desc limit 20`,
    [conversationId, tenantId],
  );
  const transcript = (msgs.rows as { direction: string; body: string }[])
    .reverse()
    .map((m) => `${m.direction === 'inbound' ? 'Visitor' : 'Agent'}: ${m.body}`)
    .join('\n');
  const draft = await chat(
    [
      {
        role: 'system',
        content:
          `${BASE_RULES}\n\nWrite a short, warm reply that the licensed agent can send to a website visitor. ` +
          '2 to 4 sentences. No false claims, no guaranteed rates, no medical questions. Answer in the visitor\'s language. ' +
          'Offer a next step: a call, a text, or a calendar booking. Return only the reply text, without a greeting label.',
      },
      {
        role: 'user',
        content: `Visitor: ${c.first_name} ${c.last_name}${c.city || c.state ? ` (${[c.city, c.state].filter(Boolean).join(', ')})` : ''}. Lead status: ${c.lead_status ?? 'unknown'}. Product interest: ${c.product_interest ?? 'unknown'}.\n\nConversation:\n${transcript}`,
      },
    ],
    { temperature: 0.4, maxTokens: 300 },
  );
  return { draft };
}

const SCENARIOS: Record<CoachScenario, string> = {
  final_expense: 'A 62-year-old on a fixed income who wants final expense coverage to avoid leaving funeral bills to family. Cautious about price.',
  term_life: 'A 35-year-old parent who wants term life to protect two young children and a mortgage. Has no policy yet and is comparing options.',
  mortgage_protection: 'A 42-year-old homeowner who just refinanced and wants the mortgage paid off if they pass away. Busy and skeptical of sales calls.',
  objection_price: 'A 48-year-old who wants coverage but says every quote is too expensive. Pushes back on price and asks about cheaper alternatives.',
  objection_no_need: 'A 55-year-old who says they do not need life insurance right now. Polite but doubtful and asks why they should care.',
};

export async function coachReply(input: AiCoachInput): Promise<{ reply: string }> {
  const persona = SCENARIOS[input.scenario];
  const history: ChatMessage[] = (input.history ?? []).map((h) => ({ role: h.role, content: h.content }));
  const reply = await chat(
    [
      {
        role: 'system',
        content:
          'You are role-playing a prospective life insurance client for agent training. ' +
          `Scenario: ${persona}. ` +
          'Stay in character as the prospect. Reply like a real person on a phone call: 1 to 3 short sentences. ' +
          'Share realistic details when asked (age, family, budget, goals) and raise natural concerns or objections. ' +
          'Never break character, never give insurance advice, never approve or sell a policy. Do not mention that you are an AI.',
      },
      ...history,
      { role: 'user', content: input.message },
    ],
    { temperature: 0.7, maxTokens: 250 },
  );
  return { reply };
}

export interface CallScore {
  score: number;
  summary: string;
  strengths: string[];
  improvements: string[];
}

function parseScore(raw: string): CallScore {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new DomainError('ai_bad_response', 502, 'The AI answer could not be read.');
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new DomainError('ai_bad_response', 502, 'The AI answer could not be read.');
  }
  const scoreRaw = Number(obj.score);
  const score = Number.isFinite(scoreRaw) ? Math.max(0, Math.min(100, Math.round(scoreRaw))) : 0;
  const list = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 6) : [];
  return {
    score,
    summary: typeof obj.summary === 'string' ? obj.summary.trim().slice(0, 1000) : '',
    strengths: list(obj.strengths),
    improvements: list(obj.improvements),
  };
}

/** Score a call transcript (or role-play transcript) and give coaching tips. */
export async function scoreCall(input: AiScoreInput): Promise<CallScore> {
  const scenario = input.scenario ? `Scenario: ${SCENARIOS[input.scenario]}\n` : '';
  const raw = await chat(
    [
      {
        role: 'system',
        content:
          'You are a sales coach for licensed life insurance agents. Score the agent in the transcript from 0 to 100. ' +
          'Judge: opening and rapport, needs discovery, accurate and non-misleading product talk, objection handling, ' +
          'consent and compliance (no guaranteed returns, no pressure, clear identification), and a clear next step. ' +
          'Do not give legal advice. ' +
          'Return ONLY a JSON object with this exact shape: ' +
          '{"score": number, "summary": string, "strengths": string[], "improvements": string[]}. ' +
          'Use at most 4 short items per list. Reply in the language of the transcript.',
      },
      { role: 'user', content: `${scenario}Transcript:\n${input.transcript}` },
    ],
    { temperature: 0.2, maxTokens: 600 },
  );
  return parseScore(raw);
}
