import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { AiAssistantInput, AiCoachInput, AiLiveInput, AiScoreInput, AiStudyInput, CoachScenario } from './schemas.js';
import { getDashboard } from './leads.js';
import { callHistory } from './calls.js';
import { formatSources, searchKnowledge } from './knowledge.js';

/**
 * AI provider router. Uses free models in turn and moves to the next model when
 * one fails, times out, or hits its free limit (HTTP 429 / 402 / 403).
 *
 * Free-tier keys (add any; more keys = more free models in the rotation):
 *   OPENROUTER_API_KEY  free models on OpenRouter (the live free list loads automatically)
 *   GROQ_API_KEY        free tier on Groq
 *   GEMINI_API_KEY      free tier on Google Gemini
 * Optional paid keys (selectable in the model picker, not in the free rotation):
 *   ANTHROPIC_API_KEY   Claude (Sonnet, Haiku)
 *   DEEPSEEK_API_KEY    DeepSeek direct API
 * Legacy single-provider setup (also a custom OpenAI-compatible endpoint):
 *   AI_API_KEY, AI_BASE_URL (default https://api.openai.com/v1), AI_MODEL (default gpt-4o-mini)
 *
 * Each key can override its model list with <PROVIDER>_MODELS (comma separated).
 * Without a key the CRM runs normally and the AI routes return 503.
 */

export interface AiModelInfo {
  id: string; // "provider:model"
  label: string;
  provider: string;
  model: string;
  free: boolean;
}

export interface AiStatus {
  configured: boolean;
  model: string | null;
  models: AiModelInfo[];
  free_count: number;
}

interface ModelSpec {
  model: string;
  label: string;
  free: boolean;
}

type ProviderKind = 'openai' | 'anthropic';

interface ProviderDef {
  key: string;
  label: string;
  baseUrl: string;
  apiKey: string;
  kind: ProviderKind;
  models: ModelSpec[];
}

interface ModelEntry {
  info: AiModelInfo;
  provider: ProviderDef;
}

// Fallback free models for OpenRouter, used only when the live model list cannot be loaded.
const OPENROUTER_FALLBACK: ModelSpec[] = [
  { model: 'z-ai/glm-5.3:free', label: 'GLM 5.3 (free)', free: true },
  { model: 'nvidia/nemotron-3-ultra-550b-a55b:free', label: 'Nemotron 3 Ultra (free)', free: true },
  { model: 'google/gemma-4-31b-it:free', label: 'Gemma 4 31B (free)', free: true },
  { model: 'prime-intellect/intellect-4:free', label: 'INTELLECT-4 (free)', free: true },
  { model: 'nvidia/nemotron-3.5-lightning:free', label: 'Nemotron 3.5 Lightning (free)', free: true },
  { model: 'recursive/flint-v1.1:free', label: 'Flint 1.1 (free)', free: true },
];

const OPENROUTER_TTL_MS = 60 * 60 * 1000;
const OPENROUTER_RETRY_MS = 5 * 60 * 1000;
let openRouterCache: { at: number; models: ModelSpec[] } | null = null;

/**
 * Load the live free text models from the public OpenRouter model list, so the
 * defaults cannot go stale. Cached for one hour; on failure, retries in 5 minutes
 * using the last good list or the fallback list.
 */
async function openRouterFreeModels(): Promise<ModelSpec[]> {
  if (openRouterCache && Date.now() - openRouterCache.at < OPENROUTER_TTL_MS) return openRouterCache.models;
  try {
    const res = await fetch('https://openrouter.ai/api/v1/models', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const data = (await res.json()) as {
      data?: { id?: string; name?: string; architecture?: { output_modalities?: string[] } }[];
    };
    const models: ModelSpec[] = (data.data ?? [])
      .filter((m) => {
        if (typeof m.id !== 'string' || !m.id.endsWith(':free') || m.id.startsWith('~')) return false;
        const out = m.architecture?.output_modalities;
        return Array.isArray(out) ? out.includes('text') : true;
      })
      .slice(0, 10)
      .map((m) => ({ model: m.id as string, label: (m.name ?? (m.id as string)).trim(), free: true }));
    if (models.length === 0) throw new Error('empty_catalog');
    openRouterCache = { at: Date.now(), models };
    return models;
  } catch {
    const fallback = openRouterCache?.models ?? OPENROUTER_FALLBACK;
    openRouterCache = { at: Date.now() - (OPENROUTER_TTL_MS - OPENROUTER_RETRY_MS), models: fallback };
    return fallback;
  }
}

function env(name: string): string {
  return (process.env[name] ?? '').trim();
}

function envModels(name: string): string[] | null {
  const raw = env(name);
  if (!raw) return null;
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : null;
}

function prettyModel(provider: string, model: string): string {
  const bare = model.replace(/^.*\//, '').replace(/:free$/, '');
  const base = bare.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return `${base} (${provider})`;
}

/** Build the list of configured providers from env at call time. */
async function configuredProviders(): Promise<ProviderDef[]> {
  const out: ProviderDef[] = [];

  const openrouterKey = env('OPENROUTER_API_KEY');
  if (openrouterKey) {
    const custom = envModels('OPENROUTER_MODELS');
    // Without OPENROUTER_MODELS, load the live free model list automatically.
    const models: ModelSpec[] = custom
      ? custom.map((m) => ({ model: m, label: prettyModel('OpenRouter', m), free: m.endsWith(':free') }))
      : await openRouterFreeModels();
    out.push({
      key: 'openrouter',
      label: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: openrouterKey,
      kind: 'openai',
      models,
    });
  }

  const groqKey = env('GROQ_API_KEY');
  if (groqKey) {
    const custom = envModels('GROQ_MODELS');
    const defaults: ModelSpec[] = [
      { model: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B (Groq free)', free: true },
      { model: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B (Groq free)', free: true },
    ];
    out.push({
      key: 'groq',
      label: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: groqKey,
      kind: 'openai',
      models: custom ? custom.map((m) => ({ model: m, label: prettyModel('Groq', m), free: true })) : defaults,
    });
  }

  const geminiKey = env('GEMINI_API_KEY');
  if (geminiKey) {
    const custom = envModels('GEMINI_MODELS');
    const defaults: ModelSpec[] = [
      { model: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Google free)', free: true },
      { model: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite (Google free)', free: true },
    ];
    out.push({
      key: 'gemini',
      label: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: geminiKey,
      kind: 'openai',
      models: custom ? custom.map((m) => ({ model: m, label: prettyModel('Gemini', m), free: true })) : defaults,
    });
  }

  const anthropicKey = env('ANTHROPIC_API_KEY');
  if (anthropicKey) {
    const custom = envModels('ANTHROPIC_MODELS');
    const defaults: ModelSpec[] = [
      { model: 'claude-sonnet-5', label: 'Claude Sonnet 5', free: false },
      { model: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', free: false },
    ];
    out.push({
      key: 'anthropic',
      label: 'Anthropic Claude',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: anthropicKey,
      kind: 'anthropic',
      models: custom ? custom.map((m) => ({ model: m, label: prettyModel('Claude', m), free: false })) : defaults,
    });
  }

  const deepseekKey = env('DEEPSEEK_API_KEY');
  if (deepseekKey) {
    const custom = envModels('DEEPSEEK_MODELS');
    const defaults: ModelSpec[] = [
      { model: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', free: false },
      { model: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', free: false },
    ];
    out.push({
      key: 'deepseek',
      label: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: deepseekKey,
      kind: 'openai',
      models: custom ? custom.map((m) => ({ model: m, label: prettyModel('DeepSeek', m), free: false })) : defaults,
    });
  }

  const customKey = env('AI_API_KEY');
  if (customKey) {
    const baseUrl = (env('AI_BASE_URL') || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const model = env('AI_MODEL') || 'gpt-4o-mini';
    out.push({
      key: 'custom',
      label: 'Custom',
      baseUrl,
      apiKey: customKey,
      kind: 'openai',
      models: [{ model, label: model, free: true }],
    });
  }

  return out;
}

async function catalog(): Promise<ModelEntry[]> {
  const out: ModelEntry[] = [];
  for (const p of await configuredProviders()) {
    for (const spec of p.models) {
      out.push({
        provider: p,
        info: {
          id: `${p.key}:${spec.model}`,
          label: spec.label,
          provider: p.key,
          model: spec.model,
          free: spec.free,
        },
      });
    }
  }
  return out;
}

/** Index of the next free model to try. Advances after every answer, so calls use free models in turn. */
let cursor = 0;

/** Which model would answer the next automatic (Auto) call right now. */
function nextModelLabel(entries: ModelEntry[]): string | null {
  const free = entries.filter((e) => e.info.free);
  const pool = free.length > 0 ? free : entries;
  return pool.length > 0 ? pool[cursor % pool.length].info.label : null;
}

export async function aiStatus(): Promise<AiStatus> {
  const entries = await catalog();
  const models = entries.map((e) => e.info);
  return {
    configured: models.length > 0,
    model: nextModelLabel(entries),
    models,
    free_count: models.filter((m) => m.free).length,
  };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  /** Model id from aiStatus().models; null or empty = automatic free rotation. */
  modelId?: string | null;
}

export interface ChatResult {
  text: string;
  /** Display name of the model that answered. */
  model: string;
  /** Model id (provider:model). */
  modelId: string;
  provider: string;
}

// Short timeout per model, and a total budget per AI call, so dead or slow models cannot stall a request.
const PER_MODEL_TIMEOUT_MS = 6_000;
const TOTAL_BUDGET_MS = 18_000;

async function callOpenAiCompatible(
  p: ProviderDef,
  model: string,
  messages: ChatMessage[],
  opts: ChatOptions,
  timeoutMs: number,
): Promise<string> {
  const res = await fetch(`${p.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.apiKey}` },
    body: JSON.stringify({
      model,
      messages,
      temperature: opts.temperature ?? 0.3,
      max_tokens: opts.maxTokens ?? 700,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('empty_answer');
  return text;
}

async function callAnthropic(
  p: ProviderDef,
  model: string,
  messages: ChatMessage[],
  opts: ChatOptions,
  timeoutMs: number,
): Promise<string> {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const flat = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  if (flat.length === 0 || flat[0].role !== 'user') flat.unshift({ role: 'user', content: 'Continue.' });
  // Claude needs alternating roles; merge back-to-back turns with the same role.
  const turns: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const m of flat) {
    const last = turns[turns.length - 1];
    if (last && last.role === m.role) last.content += `\n\n${m.content}`;
    else turns.push({ role: m.role, content: m.content });
  }
  const res = await fetch(`${p.baseUrl}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': p.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      system: system || undefined,
      messages: turns,
      temperature: opts.temperature ?? 0.3,
      max_tokens: opts.maxTokens ?? 700,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  const data = (await res.json()) as { content?: { type?: string; text?: string }[] };
  const text = (data.content ?? [])
    .filter((b) => typeof b.text === 'string')
    .map((b) => b.text ?? '')
    .join('')
    .trim();
  if (!text) throw new Error('empty_answer');
  return text;
}

async function chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
  const entries = await catalog();
  if (entries.length === 0) {
    throw new DomainError('ai_not_configured', 503, 'Add a free AI key to turn on AI.');
  }
  const free = entries.filter((e) => e.info.free);
  const pool = free.length > 0 ? free : entries;

  const pinned = opts.modelId ? entries.find((e) => e.info.id === opts.modelId) : undefined;
  const start = cursor % pool.length;
  const rotated = [...pool.slice(start), ...pool.slice(0, start)];
  const candidates = pinned ? [pinned, ...rotated.filter((e) => e.info.id !== pinned.info.id)] : rotated;

  // Try up to 8 models; stop at the first answer or when the total budget is used.
  const startedAt = Date.now();
  for (const entry of candidates.slice(0, 8)) {
    const remaining = TOTAL_BUDGET_MS - (Date.now() - startedAt);
    if (remaining < 500) break;
    const timeoutMs = Math.min(PER_MODEL_TIMEOUT_MS, remaining);
    try {
      const text =
        entry.provider.kind === 'anthropic'
          ? await callAnthropic(entry.provider, entry.info.model, messages, opts, timeoutMs)
          : await callOpenAiCompatible(entry.provider, entry.info.model, messages, opts, timeoutMs);
      const poolIndex = pool.findIndex((e) => e.info.id === entry.info.id);
      if (poolIndex >= 0) cursor = (poolIndex + 1) % pool.length;
      return {
        text,
        model: entry.info.label,
        modelId: entry.info.id,
        provider: entry.info.provider,
      };
    } catch {
      // This model failed, timed out, or hit its free limit. Try the next one.
      continue;
    }
  }
  throw new DomainError('ai_unavailable', 502, 'No AI model could answer. All configured models failed or hit their free limit.');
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
): Promise<{ answer: string; model: string; model_id: string }> {
  const data = await crmSnapshot(client, tenantId);
  const history: ChatMessage[] = (input.history ?? []).map((h) => ({ role: h.role, content: h.content }));
  const result = await chat(
    [
      {
        role: 'system',
        content: `${BASE_RULES}\n\nUse ONLY the CRM data below. If the data does not contain the answer, say so and suggest where to look in the app.\n\nCRM DATA (JSON):\n${data}`,
      },
      ...history,
      { role: 'user', content: input.question },
    ],
    { temperature: 0.2, maxTokens: 600, modelId: input.model ?? null },
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'ai.assistant_asked', 'user', $2, $3, $4)`,
    [tenantId, userId, JSON.stringify({ question_chars: input.question.length, model_id: result.modelId }), ip ?? null],
  );
  return { answer: result.text, model: result.model, model_id: result.modelId };
}

/** Draft a reply to the visitor in a web chat conversation. Nothing is sent until the agent clicks Send. */
export async function suggestReply(
  client: Db,
  tenantId: string,
  conversationId: string,
  modelId?: string | null,
): Promise<{ draft: string; model: string; model_id: string }> {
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
  const result = await chat(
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
    { temperature: 0.4, maxTokens: 300, modelId: modelId ?? null },
  );
  return { draft: result.text, model: result.model, model_id: result.modelId };
}

const SCENARIOS: Record<CoachScenario, string> = {
  final_expense: 'A 62-year-old on a fixed income who wants final expense coverage to avoid leaving funeral bills to family. Cautious about price.',
  term_life: 'A 35-year-old parent who wants term life to protect two young children and a mortgage. Has no policy yet and is comparing options.',
  mortgage_protection: 'A 42-year-old homeowner who just refinanced and wants the mortgage paid off if they pass away. Busy and skeptical of sales calls.',
  objection_price: 'A 48-year-old who wants coverage but says every quote is too expensive. Pushes back on price and asks about cheaper alternatives.',
  objection_no_need: 'A 55-year-old who says they do not need life insurance right now. Polite but doubtful and asks why they should care.',
};

/** Use a custom scenario when given, else a preset. */
function resolveScenario(input: { scenario?: CoachScenario | null; custom_scenario?: string | null }): string {
  const custom = (input.custom_scenario ?? '').trim();
  if (custom) return custom;
  if (input.scenario) return SCENARIOS[input.scenario];
  throw new DomainError('validation_error', 422, 'Choose a scenario or write a custom one.');
}

export async function coachReply(input: AiCoachInput): Promise<{ reply: string; model: string; model_id: string }> {
  const persona = resolveScenario(input);
  const history: ChatMessage[] = (input.history ?? []).map((h) => ({ role: h.role, content: h.content }));
  const result = await chat(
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
    { temperature: 0.7, maxTokens: 250, modelId: input.model ?? null },
  );
  return { reply: result.text, model: result.model, model_id: result.modelId };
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
export async function scoreCall(
  input: AiScoreInput,
  client?: Db,
  tenantId?: string,
): Promise<CallScore & { model: string; model_id: string }> {
  let scenario = '';
  if ((input.custom_scenario ?? '').trim() || input.scenario) {
    scenario = `Scenario: ${resolveScenario(input)}\n`;
  }
  let kbSection = '';
  if (client && tenantId) {
    const hits = await searchKnowledge(client, tenantId, input.transcript, 3);
    if (hits.length > 0) {
      kbSection =
        '\n\nReference library (check accuracy against it; never invent facts):\n' +
        hits.map((h, i) => `[${i + 1}] ${h.title}\n${h.content}`).join('\n\n') +
        '\n';
    }
  }
  const result = await chat(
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
          'Use at most 4 short items per list. Reply in the language of the transcript.' +
          kbSection,
      },
      { role: 'user', content: `${scenario}Transcript:\n${input.transcript}` },
    ],
    { temperature: 0.2, maxTokens: 600, modelId: input.model ?? null },
  );
  return { ...parseScore(result.text), model: result.model, model_id: result.modelId };
}

interface SourceRef {
  document_id: string;
  title: string;
}

/** Study coach: answer questions ONLY from the uploaded life insurance library, with sources. */
export async function studyAnswer(
  client: Db,
  tenantId: string,
  input: AiStudyInput,
  userId: string,
  ip?: string | null,
): Promise<{ answer: string; sources: SourceRef[]; model: string | null; model_id: string | null }> {
  const query = [input.question, ...(input.history ?? []).slice(-2).map((h) => h.content)].join(' ');
  const hits = await searchKnowledge(client, tenantId, query, 5);
  const sources = formatSources(hits);
  const audit = async (modelId: string | null) => {
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
       values ($1, 'user', $2, 'ai.study_asked', 'user', $2, $3, $4)`,
      [tenantId, userId, JSON.stringify({ question_chars: input.question.length, sources: sources.length, model_id: modelId }), ip ?? null],
    );
  };
  if (hits.length === 0) {
    await audit(null);
    return {
      answer:
        'I could not find this in the knowledge library. Add a carrier guide, product sheet or agency note about it in the Knowledge tab, then ask again.',
      sources: [],
      model: null,
      model_id: null,
    };
  }
  const library = hits.map((h, i) => `[${i + 1}] ${h.title}\n${h.content}`).join('\n\n');
  const history: ChatMessage[] = (input.history ?? []).map((h) => ({ role: h.role, content: h.content }));
  const result = await chat(
    [
      {
        role: 'system',
        content:
          `${BASE_RULES}\n\nYou are a life insurance study coach for a licensed agent. ` +
          'Answer ONLY from the reference library below. If the library does not contain the answer, say so and name what document or topic is missing. ' +
          'Cite sources by their number, like [1]. Never invent rates, carriers, policy terms, laws or numbers.\n\n' +
          `REFERENCE LIBRARY:\n${library}`,
      },
      ...history,
      { role: 'user', content: input.question },
    ],
    { temperature: 0.2, maxTokens: 700, modelId: input.model ?? null },
  );
  await audit(result.modelId);
  return { answer: result.text, sources, model: result.model, model_id: result.modelId };
}

/** Live call copilot: read the room transcript and suggest the agent's next line. */
export async function liveSuggest(
  client: Db,
  tenantId: string,
  input: AiLiveInput,
  userId: string,
  ip?: string | null,
): Promise<{
  suggest: string;
  objection: string;
  next_question: string;
  why: string;
  sources: SourceRef[];
  model: string;
  model_id: string;
}> {
  let leadLine = 'No lead record is linked. Ask for the details you need before giving advice.';
  if (input.lead_id) {
    const leadRes = await client.query(
      `select p.first_name, p.last_name, p.city, p.state, l.status, l.score, l.product_interest,
              l.next_step_label, l.next_step_at
         from leads l join persons p on p.id = l.person_id
        where l.id = $1 and l.tenant_id = $2 limit 1`,
      [input.lead_id, tenantId],
    );
    const l = leadRes.rows[0];
    if (!l) throw new DomainError('not_found', 404, 'Lead not found.');
    const place = l.city || l.state ? ` (${[l.city, l.state].filter(Boolean).join(', ')})` : '';
    leadLine =
      `Lead: ${l.first_name} ${l.last_name}${place}. Stage: ${l.status}. Score: ${l.score}. ` +
      `Product interest: ${l.product_interest ?? 'unknown'}. ` +
      `Next step: ${l.next_step_label ?? 'none'}${l.next_step_at ? ` at ${l.next_step_at}` : ''}.`;
  }

  const transcriptText = input.transcript
    .map((t) => `${t.speaker === 'agent' ? 'Agent' : t.speaker === 'client' ? 'Client' : 'Call'}: ${t.text}`)
    .join('\n');
  const recent = input.transcript.slice(-4).map((t) => t.text).join(' ');
  const hits = await searchKnowledge(client, tenantId, recent, 4);
  const sources = formatSources(hits);
  const kbSection =
    hits.length > 0
      ? '\n\nREFERENCE LIBRARY (use when relevant; never invent facts):\n' +
        hits.map((h, i) => `[${i + 1}] ${h.title}\n${h.content}`).join('\n\n')
      : '';

  const result = await chat(
    [
      {
        role: 'system',
        content:
          `${BASE_RULES}\n\nYou help a licensed life insurance agent during a LIVE call. ` +
          'The transcript comes from a microphone in the room, so it can include both the agent and the client. Infer who is who from context. ' +
          "Suggest the agent's next line: 2 or 3 short, natural sentences the agent can say out loud now. " +
          'Name any objection you hear, the next question to ask, and a short reason. Reply in the language of the conversation. ' +
          'Return ONLY a JSON object with this exact shape: ' +
          '{"suggest": string, "objection": string, "next_question": string, "why": string}.' +
          kbSection,
      },
      { role: 'user', content: `${leadLine}\n\nLIVE TRANSCRIPT (oldest first):\n${transcriptText}` },
    ],
    { temperature: 0.4, maxTokens: 450, modelId: input.model ?? null },
  );

  let obj: { suggest?: unknown; objection?: unknown; next_question?: unknown; why?: unknown } = {};
  const start = result.text.indexOf('{');
  const end = result.text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      obj = JSON.parse(result.text.slice(start, end + 1)) as typeof obj;
    } catch {
      obj = {};
    }
  }
  const textOf = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const suggest = textOf(obj.suggest, 1200) || result.text.slice(0, 800);

  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'ai.live_suggested', $3, $4, $5, $6)`,
    [
      tenantId,
      userId,
      input.lead_id ? 'lead' : 'user',
      input.lead_id ?? userId,
      JSON.stringify({ turns: input.transcript.length, sources: sources.length, model_id: result.modelId }),
      ip ?? null,
    ],
  );
  return {
    suggest,
    objection: textOf(obj.objection, 300),
    next_question: textOf(obj.next_question, 400),
    why: textOf(obj.why, 400),
    sources,
    model: result.model,
    model_id: result.modelId,
  };
}
