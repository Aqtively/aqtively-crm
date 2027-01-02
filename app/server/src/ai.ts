import crypto from 'node:crypto';
import type { Db } from './db.js';
import { PRODUCTS, type ProductKey } from './constants.js';
import { DomainError } from './errors.js';
import type {
  AiAssistantInput,
  AiCaseInput,
  AiCoachInput,
  AiCoachLineInput,
  AiCoachPlanInput,
  AiCoachScenarioInput,
  AiLiveInput,
  AiScoreInput,
  AiStudyInput,
  BusinessCoachInput,
  CoachScenarioSaveInput,
  MediaScriptAssistInput,
  QualifyAnswersInput,
  CoachDifficulty,
  CoachScenario,
} from './schemas.js';
import { getDashboard } from './leads.js';
import { getBusinessDetail } from './business.js';
import { callHistory } from './calls.js';
import { citeLabel, formatSources, searchKnowledge } from './knowledge.js';
import {
  conditionLabel, conditionsFromMedications, conditionsFromText, listCarriers, matchCarriers, reasonText,
  type MatchReason,
} from './carrierMatch.js';
import {
  compileComplianceRule, DEFAULT_COMPLIANCE_RULES, DEFAULT_SKILL_SCENARIOS, defaultCoachConfig, loadCoachConfig,
  renderPrompt, rubricKeysOf, skillScenarioFor,
  type CoachComplianceRule, type CoachConfigOverride, type CoachRuntimeConfig,
} from './coachConfig.js';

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
 *   OPENAI_API_KEY      OpenAI GPT
 *   DEEPSEEK_API_KEY    DeepSeek direct API
 *   POE_API_KEY         Poe (many models through one key)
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
  providers: AiProviderStatus[];
}

// Provider keys shown as connection cards in the AI Coach Studio.
const PROVIDER_ENV: { key: string; label: string; env: string }[] = [
  { key: 'openrouter', label: 'OpenRouter', env: 'OPENROUTER_API_KEY' },
  { key: 'groq', label: 'Groq', env: 'GROQ_API_KEY' },
  { key: 'gemini', label: 'Google Gemini', env: 'GEMINI_API_KEY' },
  { key: 'anthropic', label: 'Anthropic Claude', env: 'ANTHROPIC_API_KEY' },
  { key: 'openai', label: 'OpenAI', env: 'OPENAI_API_KEY' },
  { key: 'deepseek', label: 'DeepSeek', env: 'DEEPSEEK_API_KEY' },
  { key: 'poe', label: 'Poe', env: 'POE_API_KEY' },
  { key: 'globalgpt', label: 'GlobalGPT', env: 'GLOBALGPT_API_KEY' },
  { key: 'custom', label: 'Custom endpoint', env: 'AI_API_KEY' },
];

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

// Preferred free models for conversation and JSON tasks. Lower number = tried first.
const FREE_MODEL_PREFERENCE = [
  'nemotron-3-ultra',
  'nemotron-3.5-lightning',
  'nemotron-3',
  'gemma-4',
  'intellect',
  'gpt-oss',
  'deepseek',
  'qwen',
  'llama-3.3',
  'llama-4',
  'mistral',
  'minimax',
  'kimi',
  'grok',
  'command',
  'flint',
  'glm',
];

function freeModelRank(id: string): number {
  const lower = id.toLowerCase();
  const i = FREE_MODEL_PREFERENCE.findIndex((k) => lower.includes(k));
  return i < 0 ? FREE_MODEL_PREFERENCE.length : i;
}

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
        if (Array.isArray(out) && !out.includes('text')) return false;
        // Skip special-purpose models that cannot hold a sales-conversation or JSON prompt.
        return !/embed|rerank|whisper|tts|lyria|moderation|guard|image|vision-only|audio|realtime|suno|flux|stable-diffusion/i.test(m.id);
      })
      // Prefer general chat models that answer reliably and follow JSON instructions. Unknown models go last.
      .map((m) => ({ id: m.id as string, name: m.name, rank: freeModelRank(m.id as string) }))
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 10)
      .map((m) => ({ model: m.id, label: (m.name ?? m.id).trim(), free: true }));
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

// Live model list for any OpenAI-compatible provider. Cached for one hour; empty on failure.
// A failed lookup is cached for 5 minutes, so a wrong base URL cannot slow down every AI call.
const MODEL_LIST_RETRY_MS = 5 * 60 * 1000;
const modelListCache = new Map<string, { at: number; models: string[] }>();
async function openAiModelList(baseUrl: string, apiKey: string): Promise<string[]> {
  const hit = modelListCache.get(baseUrl);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.models;
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const data = (await res.json()) as { data?: { id?: string }[] };
    const models = (data.data ?? [])
      .map((m) => (typeof m.id === 'string' ? m.id.trim() : ''))
      .filter((id) => id.length > 0 && !/embed|rerank|whisper|tts|moderation|image|audio/i.test(id))
      .slice(0, 12);
    if (models.length === 0) throw new Error('empty_catalog');
    modelListCache.set(baseUrl, { at: Date.now(), models });
    return models;
  } catch {
    modelListCache.set(baseUrl, { at: Date.now() - (60 * 60 * 1000 - MODEL_LIST_RETRY_MS), models: hit?.models ?? [] });
    return hit?.models ?? [];
  }
}

// Free Gemini models. Google retires old model names, so the list is read live and
// only falls back to these names when the lookup fails.
const GEMINI_FALLBACK_MODELS: ModelSpec[] = [
  { model: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Google free)', free: true },
  { model: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite (Google free)', free: true },
  { model: 'gemini-flash-latest', label: 'Gemini Flash Latest (Google free)', free: true },
];
let geminiCache: { at: number; models: ModelSpec[] } | null = null;
function geminiRank(id: string): number {
  const lower = id.toLowerCase();
  // Newest stable version first, then the fastest family: flash-lite, flash, pro.
  const v = lower.match(/gemini-(\d+)(?:\.(\d+))?/);
  const version = v ? Number(v[1]) * 100 + Number(v[2] ?? 0) : 0;
  const family = lower.includes('flash-lite') ? 0 : lower.includes('flash') ? 1 : lower.includes('pro') ? 2 : 3;
  const preview = lower.includes('preview') ? 1 : 0;
  return -version * 10 + family + preview * 5;
}
async function geminiFreeModels(apiKey: string): Promise<ModelSpec[]> {
  if (geminiCache && Date.now() - geminiCache.at < 60 * 60 * 1000) return geminiCache.models;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const data = (await res.json()) as { models?: { name?: string; supportedGenerationMethods?: string[] }[] };
    const models = (data.models ?? [])
      .filter((m) => {
        const name = (m.name ?? '').replace(/^models\//, '');
        if (!name.startsWith('gemini-')) return false;
        if (/tts|image|audio|embed|live|native|computer|robotics|deep-research/i.test(name)) return false;
        const methods = m.supportedGenerationMethods;
        return !Array.isArray(methods) || methods.includes('generateContent');
      })
      .map((m) => (m.name ?? '').replace(/^models\//, ''))
      .sort((a, b) => geminiRank(a) - geminiRank(b) || a.localeCompare(b))
      .slice(0, 4)
      .map((model) => ({ model, label: prettyModel('Gemini', model), free: true }));
    if (models.length === 0) throw new Error('empty_catalog');
    geminiCache = { at: Date.now(), models };
    return models;
  } catch {
    const fallback = geminiCache?.models ?? GEMINI_FALLBACK_MODELS;
    geminiCache = { at: Date.now() - (60 * 60 * 1000 - MODEL_LIST_RETRY_MS), models: fallback };
    return fallback;
  }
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
    out.push({
      key: 'gemini',
      label: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: geminiKey,
      kind: 'openai',
      models: custom
        ? custom.map((m) => ({ model: m, label: prettyModel('Gemini', m), free: true }))
        : await geminiFreeModels(geminiKey),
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

  const openaiKey = env('OPENAI_API_KEY');
  if (openaiKey) {
    const custom = envModels('OPENAI_MODELS');
    const defaults: ModelSpec[] = [
      { model: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', free: false },
      { model: 'gpt-6-sol', label: 'GPT-6 Sol', free: false },
      { model: 'gpt-5.5-pro', label: 'GPT-5.5 Pro', free: false },
      { model: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', free: false },
    ];
    out.push({
      key: 'openai',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: openaiKey,
      kind: 'openai',
      models: custom ? custom.map((m) => ({ model: m, label: prettyModel('OpenAI', m), free: false })) : defaults,
    });
  }

  const deepseekKey = env('DEEPSEEK_API_KEY');
  if (deepseekKey) {
    const custom = envModels('DEEPSEEK_MODELS');
    const defaults: ModelSpec[] = [
      { model: 'deepseek-flash', label: 'DeepSeek Flash', free: false },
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

  const poeKey = env('POE_API_KEY');
  if (poeKey) {
    const custom = envModels('POE_MODELS');
    const defaults: ModelSpec[] = [
      { model: 'claude-sonnet-5.6', label: 'Claude Sonnet 5.6 (Poe)', free: false },
      { model: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Poe)', free: false },
      { model: 'gpt-5.4', label: 'GPT-5.4 (Poe)', free: false },
      { model: 'gpt-5.4-mini', label: 'GPT-5.4 Mini (Poe)', free: false },
    ];
    out.push({
      key: 'poe',
      label: 'Poe',
      baseUrl: 'https://api.poe.com/v1',
      apiKey: poeKey,
      kind: 'openai',
      models: custom ? custom.map((m) => ({ model: m, label: prettyModel('Poe', m), free: false })) : defaults,
    });
  }

  const globalgptKey = env('GLOBALGPT_API_KEY');
  if (globalgptKey) {
    // OpenAI-compatible endpoint. Set GLOBALGPT_BASE_URL if the account uses another base URL,
    // and GLOBALGPT_MODELS (comma separated) to skip the live /models lookup.
    const baseUrl = (env('GLOBALGPT_BASE_URL') || 'https://api.globalgpt.com/v1').replace(/\/+$/, '');
    const custom = envModels('GLOBALGPT_MODELS');
    const models: ModelSpec[] = custom
      ? custom.map((m) => ({ model: m, label: prettyModel('GlobalGPT', m), free: false }))
      : (await openAiModelList(baseUrl, globalgptKey)).map((m) => ({ model: m, label: prettyModel('GlobalGPT', m), free: false }));
    if (models.length > 0) {
      out.push({
        key: 'globalgpt',
        label: 'GlobalGPT',
        baseUrl,
        apiKey: globalgptKey,
        kind: 'openai',
        models,
      });
    }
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

// Models that failed or hit a limit in the last few minutes are tried last, so one bad or
// rate-limited model does not burn time and free daily requests on every call.
const failureCooldown = new Map<string, number>();
const FAILURE_COOLDOWN_MS = 5 * 60 * 1000;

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
    providers: PROVIDER_ENV.map((p) => ({ ...p, configured: Boolean(env(p.env)) })),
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
  /** Max time per model attempt. Defaults to PER_MODEL_TIMEOUT_MS. */
  perModelTimeoutMs?: number;
  /** Max total time for the whole call. Defaults to TOTAL_BUDGET_MS. */
  budgetMs?: number;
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
const PER_MODEL_TIMEOUT_MS = 8_000;
const TOTAL_BUDGET_MS = 24_000;
// JSON tasks (scenario builder, line coach, coaching plan, call scoring) need a longer budget.
const JSON_PER_MODEL_TIMEOUT_MS = 14_000;
const JSON_BUDGET_MS = 40_000;

async function callOpenAiCompatible(
  p: ProviderDef,
  model: string,
  messages: ChatMessage[],
  opts: ChatOptions,
  timeoutMs: number,
): Promise<string> {
  const maxTokens = opts.maxTokens ?? 700;
  const post = (body: Record<string, unknown>) =>
    fetch(`${p.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  // Free OpenRouter models are often reasoning models. Reasoning uses the whole token
  // budget and leaves an empty answer, so ask OpenRouter to turn it off by default.
  const noReasoning = p.key === 'openrouter';
  const base = { model, messages, temperature: opts.temperature ?? 0.3 };
  let res = await post({ ...base, max_tokens: maxTokens, ...(noReasoning ? { reasoning: { enabled: false } } : {}) });
  if (!res.ok && noReasoning && res.status === 400) {
    const errText = await res.text().catch(() => '');
    if (/reasoning/i.test(errText)) {
      // This endpoint requires reasoning. Retry once with reasoning on and extra room for it.
      res = await post({ ...base, max_tokens: Math.max(maxTokens * 3, 1500) });
    } else {
      throw new Error('http_400');
    }
  }
  if (!res.ok) throw new Error(`http_${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string | null } }[] };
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
  const paid = entries.filter((e) => !e.info.free);
  const pool = free.length > 0 ? free : entries;

  const pinned = opts.modelId ? entries.find((e) => e.info.id === opts.modelId) : undefined;
  const start = cursor % pool.length;
  const rotated = [...pool.slice(start), ...pool.slice(0, start)];
  const now = Date.now();
  const cooling = (e: ModelEntry) => (failureCooldown.get(e.info.id) ?? 0) > now;
  // Healthy models keep their order; recently failed ones move to the back.
  const healthyFirst = (list: ModelEntry[]) => [...list].sort((a, b) => Number(cooling(a)) - Number(cooling(b)));
  // Free models stay first. When free models fail or hit their daily limit, paid models
  // that are configured (Claude, OpenAI, GlobalGPT and others) answer instead of an error.
  // Up to 4 free models are tried first, so a broken free pool cannot eat the whole time budget.
  const auto = free.length > 0
    ? [...healthyFirst(rotated).slice(0, 4), ...healthyFirst(paid)]
    : healthyFirst(entries);
  const candidates = pinned
    ? [pinned, ...auto.filter((e) => e.info.id !== pinned.info.id)]
    : auto;
  const ordered = candidates.filter((e, i) => candidates.findIndex((x) => x.info.id === e.info.id) === i);

  // Try up to 8 models; stop at the first answer or when the total budget is used.
  const budgetMs = opts.budgetMs ?? TOTAL_BUDGET_MS;
  const perModelMs = opts.perModelTimeoutMs ?? PER_MODEL_TIMEOUT_MS;
  const startedAt = Date.now();
  for (const entry of ordered.slice(0, 8)) {
    const remaining = budgetMs - (Date.now() - startedAt);
    if (remaining < 500) break;
    const timeoutMs = Math.min(perModelMs, remaining);
    try {
      const text =
        entry.provider.kind === 'anthropic'
          ? await callAnthropic(entry.provider, entry.info.model, messages, opts, timeoutMs)
          : await callOpenAiCompatible(entry.provider, entry.info.model, messages, opts, timeoutMs);
      failureCooldown.delete(entry.info.id);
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
      failureCooldown.set(entry.info.id, Date.now() + FAILURE_COOLDOWN_MS);
      continue;
    }
  }
  throw new DomainError(
    'ai_unavailable',
    502,
    'No AI model could answer. All configured models failed, hit their free limit, or have no credits. Check the provider keys in Render → Environment, add credits, or add GROQ_API_KEY or GEMINI_API_KEY for free models.',
  );
}

/** Parse the first JSON object in a model answer. Returns null when the answer is not valid JSON. */
function tryParseJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Ask for a JSON object. Uses a longer budget for slow free models. If the answer
 * is not valid JSON, asks once more for a JSON-only repair before failing.
 */
async function chatJson(
  messages: ChatMessage[],
  opts: ChatOptions = {},
): Promise<{ obj: Record<string, unknown>; result: ChatResult }> {
  const jsonOpts: ChatOptions = {
    ...opts,
    budgetMs: opts.budgetMs ?? JSON_BUDGET_MS,
    perModelTimeoutMs: opts.perModelTimeoutMs ?? JSON_PER_MODEL_TIMEOUT_MS,
  };
  const first = await chat(messages, jsonOpts);
  const obj = tryParseJson(first.text);
  if (obj) return { obj, result: first };
  const repaired = await chat(
    [
      ...messages,
      { role: 'assistant', content: first.text.slice(0, 4000) },
      { role: 'user', content: 'Your last answer was not valid JSON. Return ONLY the JSON object with the exact shape requested. No markdown, no notes.' },
    ],
    { ...jsonOpts, temperature: 0 },
  );
  const fixed = tryParseJson(repaired.text);
  if (!fixed) throw new DomainError('ai_bad_response', 502, 'The AI answer could not be read.');
  return { obj: fixed, result: repaired };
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
  cold_call: 'A 45-year-old who did not expect your call. You are at work, you did not ask for a quote, and you want to know quickly why you are calling.',
  appointment_setter: 'A 38-year-old who filled out a website form for a life insurance quote two days ago. You want a price idea soon, but you do not want a long call now.',
  policy_review: 'A 52-year-old who bought a whole life policy five years ago and does not remember the details. You want to know if the policy still fits your family and if the price is fair.',
  term_vs_whole: 'A 40-year-old who is deciding between term and whole life. You want low cost now, but you also like the idea of cash value and coverage for life.',
  iul_cash_value: 'A 46-year-old who heard about indexed universal life as a savings tool. You are curious about cash value and tax-free loans, but you are afraid of market risk and high fees.',
  retirement_annuity: 'A 64-year-old who retires in one year. You worry your savings will not last, and an advisor mentioned an annuity with lifetime income.',
  referral_ask: 'A 58-year-old existing client who just thanked you for help with a claim. You are happy with the service, but you do not expect a request for referrals.',
  health_hesitation: 'A 51-year-old with high blood pressure and a past knee surgery. You worry about health questions and that you may be declined.',
  follow_up: 'A 44-year-old who asked for a quote three weeks ago and never replied. You are polite but vague and say you have been busy.',
  objection_spouse: 'A 44-year-old who is interested but says "I need to talk to my spouse first." You will not commit on this call and you want to know what information to bring to the conversation.',
  objection_trust: 'A 50-year-old who has heard bad stories about insurance companies. You doubt the agent is legitimate and question whether claims really get paid.',
  objection_timing: 'A 47-year-old who says "I am busy, call me next month." You are polite but you keep delaying and do not want to set a date right now.',
  objection_group_coverage: 'A 39-year-old who says "I already have life insurance through my job." You think group coverage is enough and do not see the need for a personal policy.',
  death_claim_service: 'A 60-year-old calling to report the death of a parent who had a policy with your agency. You are grieving, you have questions about the claim process and needed documents, and you want clear, patient answers.',
  beneficiary_change: 'A 55-year-old existing client who wants to change the beneficiary on a policy after a divorce. You want to know the steps and whether it costs money.',
  lapse_prevention: 'A 63-year-old client who missed two premium payments. You got a lapse notice and you are worried about losing coverage; you want to know what options you have to catch up.',
  cash_value_loan: 'A 58-year-old whole life client who asks how much cash value the policy has and whether you can take a loan against it. You want to know how it works and what the risks are.',
  disability_income: 'A 36-year-old software worker with a mortgage who wants to protect income if a disability stops them from working. You are comparing disability coverage and wonder if it is worth the cost.',
  business_owner_protection: 'A 49-year-old owner of a small construction business with two partners. You want to protect the business if a partner dies and you want to know about key person coverage and buy-sell.',
  single_parent: 'A 29-year-old single parent with one child and a tight budget. You want coverage that protects your child if something happens to you, but you are worried you cannot afford it.',
  aging_parent_policy: 'A 45-year-old who wants to buy a policy for a 74-year-old parent with health problems. You are helping your parent and you worry about cost, health questions and whether it is even possible.',
  annuity_vs_cd: 'A 66-year-old retiree whose bank certificate of deposit matures soon. You are comparing a fixed annuity with another CD, and you want safety, income and access to your money.',
  declined_before: 'A 54-year-old who was declined for life insurance three years ago after a cancer diagnosis. You are not sure if you can get coverage now and you are afraid of being rejected again.',
};

const DIFFICULTY_GUIDE: Record<CoachDifficulty, string> = {
  easy: 'The prospect is warm and patient. Accept reasonable answers, raise only 1 or 2 mild objections, and agree to a next step if the agent asks clearly. Show a buying signal (ask about price, coverage or next steps) when the agent is clear and honest.',
  normal: 'The prospect is realistic. Raise 2 or 3 natural objections, ask for details, and agree to a next step only when the agent handles concerns well. Sometimes interrupt with a short question or hesitation, challenge one assumption, and show a buying signal when the agent earns it with clear, honest answers.',
  hard: 'The prospect is skeptical and busy. Push back on price and trust, compare other options, question the value of the meeting, and move toward a next step only when the agent earns it with clear, honest answers. Interrupt now and then, hesitate, ask unexpected questions, and test the agent. Show a buying signal only when the agent handles the concerns well.',
  expert: 'The prospect is a seasoned, analytical shopper who knows the products. Interrupt often, challenge assumptions, ask unexpected and detailed questions (costs, guarantees, underwriting, riders), ask for clarification, and do not accept vague or memorized answers. Push back on any compliance risk. Show a buying signal (ask about price, coverage amounts or next steps) only when the agent answers with clear, honest facts.',
};

/** Extra persona text from the structured scenario fields (stored in scenario meta). */
function scenarioDetailText(meta: Record<string, unknown> | undefined): string {
  if (!meta) return '';
  const labels: [string, string][] = [
    ['prospect_name', 'Name'], ['age', 'Age'], ['occupation', 'Occupation'], ['family_situation', 'Family situation'],
    ['business_ownership', 'Business ownership'], ['financial_situation', 'Financial situation'],
    ['insurance_knowledge', 'Insurance knowledge'], ['personality', 'Personality'], ['communication_style', 'Communication style'],
    ['emotional_state', 'Emotional state'], ['initial_interest', 'Initial interest level'], ['budget_sensitivity', 'Budget sensitivity'],
    ['objection_frequency', 'Objection frequency'], ['willingness_to_engage', 'Willingness to engage'], ['buying_signals', 'Buying signals'],
    ['objectives', 'Scenario objectives'], ['expected_agent_behavior', 'Expected agent behavior'], ['evaluation_criteria', 'Evaluation criteria'],
  ];
  const lines: string[] = [];
  for (const [key, label] of labels) {
    const v = meta[key];
    if (typeof v === 'string' && v.trim()) lines.push(`${label}: ${v.trim()}`);
  }
  return lines.length > 0 ? `\n\nProspect profile:\n${lines.join('\n')}` : '';
}

/** Use a custom scenario when given, else the published scenario from the control center. */
function resolveScenario(
  cfg: CoachRuntimeConfig,
  input: { scenario?: CoachScenario | null; custom_scenario?: string | null },
): string {
  const custom = (input.custom_scenario ?? '').trim();
  if (custom) return custom;
  if (input.scenario) {
    const hit = cfg.scenarios.find((s) => s.key === input.scenario);
    if (hit) return hit.text + scenarioDetailText(hit.meta);
    if (SCENARIOS[input.scenario]) return SCENARIOS[input.scenario];
  }
  throw new DomainError('validation_error', 422, 'Choose a scenario or write a custom one.');
}

/**
 * Role-play: the AI plays a life insurance prospect. The knowledge library grounds
 * product facts so the prospect stays realistic and does not invent policy terms.
 */
export async function coachReply(
  client: Db,
  tenantId: string,
  input: AiCoachInput,
  override?: CoachConfigOverride,
): Promise<{ reply: string; model: string; model_id: string }> {
  const cfg = await loadCoachConfig(client, tenantId, override);
  const persona = resolveScenario(cfg, input);
  const difficulty: CoachDifficulty = input.difficulty ?? 'normal';
  // A generated prospect can open the call with its own line. Keep that opening out of
  // the chat history (some models reject an assistant-first turn) and pass it as context.
  const rawHistory: ChatMessage[] = (input.history ?? []).map((h) => ({ role: h.role, content: h.content }));
  const openingLines: string[] = [];
  while (rawHistory.length > 0 && rawHistory[0].role === 'assistant') {
    const first = rawHistory.shift();
    if (first) openingLines.push(first.content.slice(0, 500));
  }
  const history = rawHistory;
  const openingSection =
    openingLines.length > 0
      ? `\nYou (the customer) already opened the call with: "${openingLines.join(' ')}". Continue from there.`
      : '';
  // Label each turn so the model cannot mix up who is the agent and who is the customer.
  const labeled = history.map((h) => ({
    role: h.role,
    content: h.role === 'user' ? `AGENT (the insurance agent): ${h.content}` : `CUSTOMER (you): ${h.content}`,
  }));
  const current = /^\s*\[/.test(input.message)
    ? `STAGE DIRECTION (not speech, do not repeat it): ${input.message}`
    : `AGENT (the insurance agent): ${input.message}`;
  const recentAgentText = [...history]
    .reverse()
    .find((h) => h.role === 'user')?.content;
  const hits = await searchKnowledge(client, tenantId, `${persona} ${input.message} ${recentAgentText ?? ''}`, 3);
  const kbSection =
    hits.length > 0
      ? '\n\nReference facts (use ONLY when the agent mentions these topics; stay in character; never invent rates, carriers or policy terms beyond this):\n' +
        hits.map((h, i) => `[${i + 1}] ${citeLabel(h)}\n${h.content}`).join('\n\n')
      : '';
  const systemPrompt = [
    cfg.masterPrompt,
    renderPrompt(cfg.prompts.roleplay, {
      scenario: persona.slice(0, 700),
      difficulty,
      difficulty_guide: DIFFICULTY_GUIDE[difficulty],
      opening: openingSection,
      kb: kbSection,
    }),
  ].join('\n\n');
  const result = await chat(
    [
      { role: 'system', content: systemPrompt },
      ...labeled,
      { role: 'user', content: current },
    ],
    { temperature: 0.7, maxTokens: 250, modelId: input.model || cfg.defaultModel || null },
  );
  return { reply: result.text, model: result.model, model_id: result.modelId };
}

const SKILL_KEYS = ['opening', 'discovery', 'accuracy', 'objections', 'compliance', 'next_step'] as const;
type SkillKey = string;

/** Practice scenario recommended for the weakest skill (defaults; other rubric keys fall back safely). */
const SKILL_TO_SCENARIO: Record<string, string> = { ...DEFAULT_SKILL_SCENARIOS };

export interface ScoreCriterion {
  key: SkillKey;
  score: number; // 0-10
  note: string;
}

export interface ComplianceFlag {
  severity: 'high' | 'medium';
  issue: string;
  fix: string;
  /** Rule key, when the flag comes from a configured rule. */
  rule_key?: string;
  /** Flagged items marked for human review. */
  human_review?: boolean;
  /** Rule source (carrier, state, agency policy). */
  source?: string;
}

export interface CallScore {
  score: number;
  summary: string;
  strengths: string[];
  improvements: string[];
  rubric: ScoreCriterion[];
  compliance_flags: ComplianceFlag[];
  missed_opportunities: string[];
  better_response: string;
  next_drill: string;
  next_scenario: CoachScenario | null;
  missed_questions: string[];
  wrong_statements: string[];
  closing_effectiveness: string;
  /** Three personalized improvement exercises. */
  exercises: string[];
  sources: SourceRef[];
  model: string;
  model_id: string;
  session_id: string | null;
  /** Skills newly certified by this role-play score. */
  certifications_earned: string[];
}

function parseScore(obj: Record<string, unknown>, cfg: CoachRuntimeConfig): Omit<CallScore, 'sources' | 'model' | 'model_id' | 'session_id' | 'certifications_earned'> {
  const list = (v: unknown, max = 6): string[] =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()).slice(0, max)
      : [];

  const byKey = new Map<string, ScoreCriterion>();
  const allowedKeys = rubricKeysOf(cfg);
  if (Array.isArray(obj.rubric)) {
    for (const item of obj.rubric) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const key = String(r.key ?? '');
      if (!allowedKeys.includes(key) || byKey.has(key)) continue;
      const rawScore = Number(r.score);
      byKey.set(key, {
        key,
        score: Number.isFinite(rawScore) ? Math.max(0, Math.min(10, Math.round(rawScore))) : 0,
        note: typeof r.note === 'string' ? r.note.trim().slice(0, 400) : '',
      });
    }
  }
  const rubric = allowedKeys.filter((k) => byKey.has(k)).map((k) => byKey.get(k)!);

  const scoreRaw = Number(obj.score);
  let score = Number.isFinite(scoreRaw) ? Math.max(0, Math.min(100, Math.round(scoreRaw))) : NaN;
  if (!Number.isFinite(score) && rubric.length > 0) {
    // Weighted fallback when the model leaves out the overall score.
    const weights = new Map(cfg.rubric.categories.map((c) => [c.key, c.weight > 0 ? c.weight : 1]));
    let sum = 0;
    let weightSum = 0;
    for (const r of rubric) {
      const w = weights.get(r.key) ?? 1;
      sum += r.score * w;
      weightSum += w;
    }
    score = Math.round((sum / weightSum) * 10);
  }
  if (!Number.isFinite(score)) score = 0;

  const flags: ComplianceFlag[] = [];
  const rawFlags = Array.isArray(obj.compliance_flags) ? obj.compliance_flags : Array.isArray(obj.compliance) ? obj.compliance : [];
  for (const item of rawFlags) {
    if (flags.length >= 6) break;
    if (typeof item === 'string' && item.trim()) {
      flags.push({ severity: 'medium', issue: item.trim().slice(0, 300), fix: '' });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    const issue = typeof f.issue === 'string' ? f.issue.trim().slice(0, 300) : '';
    if (!issue) continue;
    flags.push({
      severity: /high|critical|severe/i.test(String(f.severity ?? '')) ? 'high' : 'medium',
      issue,
      fix: typeof f.fix === 'string' ? f.fix.trim().slice(0, 300) : '',
    });
  }

  const improvements = list(obj.improvements);
  let weakest: ScoreCriterion | null = null;
  for (const r of rubric) {
    if (!weakest || r.score < weakest.score) weakest = r;
  }

  const missedQuestions = list(obj.missed_questions, 6);
  const wrongStatements = list(obj.wrong_statements, 6);
  const closingEffectiveness = typeof obj.closing_effectiveness === 'string' ? obj.closing_effectiveness.trim().slice(0, 600) : '';
  // Three exercises: take what the model gives, then fill from the real notes (no invented facts).
  const exercises = list(obj.exercises, 3);
  const weakestName = weakest ? cfg.rubric.categories.find((c) => c.key === weakest!.key)?.name || weakest.key : 'your weakest skill';
  const fillers = [
    ...improvements.map((s) => `Practice drill: ${s}`),
    ...missedQuestions.map((s) => `Write and say the question you missed: ${s}`),
    `Repeat the scenario and focus on ${weakestName}.`,
  ];
  for (const f of fillers) {
    if (exercises.length >= 3) break;
    if (!exercises.includes(f)) exercises.push(f);
  }
  while (exercises.length < 3) exercises.push(`Practice the scenario again and focus on ${weakestName} (${exercises.length + 1} of 3).`);

  return {
    score,
    summary: typeof obj.summary === 'string' ? obj.summary.trim().slice(0, 1000) : '',
    strengths: list(obj.strengths),
    improvements,
    rubric,
    compliance_flags: flags,
    missed_opportunities: list(obj.missed_opportunities, 4),
    better_response: typeof obj.better_response === 'string' ? obj.better_response.trim().slice(0, 1200) : '',
    next_drill: (weakest?.note || improvements[0] || '').slice(0, 400),
    next_scenario: weakest ? skillScenarioFor(cfg, weakest.key) : null,
    missed_questions: missedQuestions,
    wrong_statements: wrongStatements,
    closing_effectiveness: closingEffectiveness,
    exercises,
  };
}

/**
 * Deterministic compliance safety net. Free models sometimes miss banned phrases, so a
 * fixed phrase list always adds a high-severity flag, regardless of what the model wrote.
 */
/** Default rules (the original built-in phrase list), compiled once. */
const DEFAULT_RULES: CoachComplianceRule[] = DEFAULT_COMPLIANCE_RULES.map(compileComplianceRule);

/** Text the agent actually said. For role-play transcripts, only Agent lines are scanned. */
function agentTextOf(transcript: string): string {
  const agentLines = transcript
    .split(/\r?\n/)
    .filter((line) => /^\s*agent\s*:/i.test(line));
  return agentLines.length > 0 ? agentLines.join('\n') : transcript;
}

/** Compliance flags from the editable rules (defaults keep the original high-severity checks). */
export function scanCompliance(text: string, rules?: CoachComplianceRule[]): ComplianceFlag[] {
  const out: ComplianceFlag[] = [];
  for (const p of rules ?? DEFAULT_RULES) {
    if (p.rule_type === 'ai' || !p.re) continue;
    p.re.lastIndex = 0;
    if (p.re.test(text)) {
      out.push({
        severity: p.severity,
        issue: p.issue,
        fix: p.fix,
        rule_key: p.key,
        human_review: p.human_review,
        source: p.source,
      });
    }
  }
  return out;
}

/** Mandatory compliance rules block for the scoring prompt (pattern and AI rules). */
function complianceRuleLines(cfg: CoachRuntimeConfig): string {
  if (cfg.complianceRules.length === 0) return '';
  const lines = cfg.complianceRules.map((r) => {
    const how = r.rule_type === 'ai' && r.pattern ? ` (${r.pattern})` : '';
    const fix = r.fix ? ` Compliant alternative: ${r.fix}` : '';
    const review = r.human_review ? ' [requires human review]' : '';
    return `- ${r.title}: ${r.issue}${how}${fix} Source: ${r.source}.${review}`;
  });
  return `\n\nMandatory compliance rules (flag any breach with the same issue text; use severity high unless the rule says medium):\n${lines.join('\n')}`;
}

/** Merge engine flags first, then model flags, with no near-duplicates, max 6. */
function mergeFlags(engine: ComplianceFlag[], model: ComplianceFlag[]): ComplianceFlag[] {
  const out: ComplianceFlag[] = [];
  const seen = new Set<string>();
  for (const f of [...engine, ...model]) {
    const key = f.issue.toLowerCase().slice(0, 60);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
    if (out.length >= 6) break;
  }
  return out;
}

/** Score a call transcript (or role-play transcript) against a 6-point rubric, check compliance, and save the session. */
function rubricLines(cfg: CoachRuntimeConfig): string {
  return cfg.rubric.categories
    .map((c) => `"${c.key}" (${c.name}, weight ${c.weight}): ${c.description}`)
    .join('\n');
}

export async function scoreCall(
  input: AiScoreInput,
  client?: Db,
  tenantId?: string,
  userId?: string,
  ip?: string | null,
  override?: CoachConfigOverride,
): Promise<CallScore> {
  const cfg = client && tenantId ? await loadCoachConfig(client, tenantId, override) : defaultCoachConfig();
  let scenario = '';
  if ((input.custom_scenario ?? '').trim() || input.scenario) {
    try {
      scenario = `Scenario: ${resolveScenario(cfg, input)}\n`;
    } catch {
      scenario = '';
    }
  }
  const difficulty: CoachDifficulty = input.difficulty ?? 'normal';
  let kbSection = '';
  let sources: SourceRef[] = [];
  if (client && tenantId) {
    const hits = await searchKnowledge(client, tenantId, input.transcript, 3);
    sources = formatSources(hits);
    if (hits.length > 0) {
      kbSection =
        '\n\nReference library (check accuracy against it; never invent facts):\n' +
        hits.map((h, i) => `[${i + 1}] ${citeLabel(h)}\n${h.content}`).join('\n\n') +
        '\n';
    }
  }
  const { obj, result } = await chatJson(
    [
      {
        role: 'system',
        content: [
          cfg.masterPrompt,
          renderPrompt(cfg.prompts.scoring, {
            category_count: String(cfg.rubric.categories.length),
            difficulty,
            rubric: rubricLines(cfg),
            kb: kbSection,
          }) +
            '\n\nAlways add these keys to the same JSON object: ' +
            '"missed_questions": string[] (questions the agent should have asked), ' +
            '"wrong_statements": string[] (facts the agent stated that were wrong or unverified), ' +
            '"closing_effectiveness": string (short note on how well the agent asked for the next step), ' +
            '"exercises": string[] (exactly 3 short personalized practice exercises based on this call). ' +
            'Use an empty list when there is nothing to report. Never invent call content.' +
            complianceRuleLines(cfg),
        ].join('\n\n'),
      },
      { role: 'user', content: `${scenario}Transcript:\n${input.transcript}` },
    ],
    { temperature: 0.2, maxTokens: 800, modelId: input.model ?? null },
  );
  const parsed = parseScore(obj, cfg);
  // Deterministic phrase check always runs, so a free model cannot miss a banned promise.
  const engineFlags = scanCompliance(agentTextOf(input.transcript), cfg.complianceRules);
  parsed.compliance_flags = mergeFlags(engineFlags, parsed.compliance_flags);
  const source = input.source ?? 'transcript';
  let sessionId: string | null = null;
  if (client && tenantId && userId) {
    sessionId = crypto.randomUUID();
    try {
      await client.query(
        `insert into coach_sessions
           (id, tenant_id, user_id, source, scenario, difficulty, score, summary, strengths, improvements,
            rubric, compliance_flags, missed_opportunities, better_response, next_drill, next_scenario, model_id, created_at, transcript,
            missed_questions, wrong_statements, exercises, closing_effectiveness)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
        [
          sessionId,
          tenantId,
          userId,
          source,
          input.custom_scenario?.trim() ? 'custom' : input.scenario ?? null,
          difficulty,
          parsed.score,
          parsed.summary,
          JSON.stringify(parsed.strengths),
          JSON.stringify(parsed.improvements),
          JSON.stringify(parsed.rubric),
          JSON.stringify(parsed.compliance_flags),
          JSON.stringify(parsed.missed_opportunities),
          parsed.better_response,
          parsed.next_drill,
          parsed.next_scenario,
          result.modelId,
          new Date().toISOString(),
          input.transcript.slice(0, 10000),
          JSON.stringify(parsed.missed_questions),
          JSON.stringify(parsed.wrong_statements),
          JSON.stringify(parsed.exercises),
          parsed.closing_effectiveness,
        ],
      );
      await client.query(
        `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
         values ($1, 'user', $2, 'ai.coach_scored', 'coach_session', $3, $4, $5)`,
        [
          tenantId,
          userId,
          sessionId,
          JSON.stringify({
            score: parsed.score,
            source,
            scenario: input.custom_scenario?.trim() ? 'custom' : input.scenario ?? null,
            high_flags: parsed.compliance_flags.filter((f) => f.severity === 'high').length,
            engine_flags: engineFlags.length,
            model_id: result.modelId,
          }),
          ip ?? null,
        ],
      );
    } catch {
      sessionId = null;
    }
  }
  // Skill certification: only a scored role-play can earn a badge. A saved transcript
  // (from any real or pasted call) can never certify.
  let certificationsEarned: string[] = [];
  if (client && tenantId && userId && sessionId) {
    try {
      certificationsEarned = await issueCertifications(client, tenantId, userId, sessionId, parsed, source, cfg, ip);
    } catch {
      certificationsEarned = [];
    }
  }
  return {
    ...parsed,
    sources,
    model: result.model,
    model_id: result.modelId,
    session_id: sessionId,
    certifications_earned: certificationsEarned,
  };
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
  has_transcript: boolean;
}

/** Progress, skill gaps and readiness for one agent, built from saved coach sessions. */
export async function coachProgress(client: Db, tenantId: string, userId: string) {
  const cfg = await loadCoachConfig(client, tenantId);
  const res = await client.query(
    `select id, score, scenario, difficulty, source, summary, rubric, compliance_flags, created_at,
            (transcript is not null) as has_transcript
       from coach_sessions
      where tenant_id = $1 and user_id = $2
      order by created_at desc limit 50`,
    [tenantId, userId],
  );
  const rows = res.rows as {
    id: string;
    score: number;
    scenario: string | null;
    difficulty: string | null;
    source: string;
    summary: string | null;
    rubric: string | null;
    compliance_flags: string | null;
    created_at: string;
    has_transcript: number | boolean | null;
  }[];

  const toSummary = (r: (typeof rows)[number]): CoachSessionSummary => ({
    id: r.id,
    score: Number(r.score),
    scenario: r.scenario ?? null,
    difficulty: r.difficulty ?? null,
    source: r.source,
    summary: r.summary ?? null,
    created_at: r.created_at,
    has_transcript: Boolean(r.has_transcript),
  });

  const scores = rows.map((r) => Number(r.score));
  const total = rows.length;
  const avg = total > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / total) : null;
  const best = total > 0 ? Math.max(...scores) : null;

  const highFlag = (raw: string | null): boolean => {
    if (!raw) return false;
    try {
      const flags = JSON.parse(raw) as { severity?: string }[];
      return Array.isArray(flags) && flags.some((f) => f?.severity === 'high');
    } catch {
      return false;
    }
  };
  const highFlagsRecent = rows.slice(0, 3).filter((r) => highFlag(r.compliance_flags)).length;

  const days = new Set(rows.map((r) => String(r.created_at).slice(0, 10)));
  let streak = 0;
  const day = new Date();
  if (!days.has(day.toISOString().slice(0, 10))) day.setUTCDate(day.getUTCDate() - 1);
  while (days.has(day.toISOString().slice(0, 10))) {
    streak += 1;
    day.setUTCDate(day.getUTCDate() - 1);
  }

  const sums = new Map<string, { total: number; count: number }>();
  const allowedKeys = rubricKeysOf(cfg);
  for (const r of rows.slice(0, 20)) {
    if (!r.rubric) continue;
    try {
      const rubric = JSON.parse(r.rubric) as { key?: string; score?: number }[];
      if (!Array.isArray(rubric)) continue;
      for (const item of rubric) {
        const key = String(item?.key ?? '');
        if (!allowedKeys.includes(key)) continue;
        const n = Number(item?.score);
        if (!Number.isFinite(n)) continue;
        const cur = sums.get(key) ?? { total: 0, count: 0 };
        cur.total += n;
        cur.count += 1;
        sums.set(key, cur);
      }
    } catch {
      // ignore a damaged row
    }
  }
  const skills = allowedKeys.map((key) => {
    const s = sums.get(key);
    return { key, avg: s && s.count > 0 ? Math.round((s.total / s.count) * 10) / 10 : null, count: s?.count ?? 0 };
  });

  const last5 = scores.slice(0, 5);
  const avgRecent = last5.length > 0 ? last5.reduce((a, b) => a + b, 0) / last5.length : 0;
  let readiness: CoachReadiness = 'not_ready';
  if (total > 0) {
    if (avgRecent >= cfg.rubric.ready_score && highFlagsRecent === 0) readiness = 'ready';
    else if (avgRecent >= cfg.rubric.developing_score) readiness = 'developing';
  }

  const ranked = skills.filter((s) => s.avg !== null && s.count > 0).sort((a, b) => (a.avg ?? 0) - (b.avg ?? 0));
  const drills = ranked.slice(0, 2).map((s) => ({ scenario: skillScenarioFor(cfg, s.key), skill: s.key, score: s.avg }));
  if (drills.length === 0) {
    const firstKey = cfg.rubric.categories[0]?.key ?? 'opening';
    drills.push({ scenario: skillScenarioFor(cfg, firstKey), skill: firstKey, score: null });
  }

  return {
    totals: { sessions: total, avg_score: avg, best_score: best, last_score: total > 0 ? scores[0] : null, streak_days: streak, high_flags_recent: highFlagsRecent },
    skills,
    readiness,
    drills,
    trend: rows.slice(0, 12).reverse().map(toSummary),
    recent: rows.slice(0, 10).map(toSummary),
    week: await coachWeekStats(client, tenantId, userId),
  };
}

export interface CoachSessionDetail extends Omit<CoachSessionSummary, 'has_transcript'> {
  strengths: string[];
  improvements: string[];
  rubric: ScoreCriterion[];
  compliance_flags: ComplianceFlag[];
  missed_opportunities: string[];
  better_response: string;
  next_drill: string;
  next_scenario: CoachScenario | null;
  missed_questions: string[];
  wrong_statements: string[];
  closing_effectiveness: string;
  exercises: string[];
  transcript: string | null;
  model_id: string | null;
}

/** One saved coach session with its transcript, for review and re-drill. Owner only. */
export async function coachSessionDetail(
  client: Db,
  tenantId: string,
  userId: string,
  id: string,
): Promise<CoachSessionDetail> {
  const res = await client.query(
    `select id, score, scenario, difficulty, source, summary, strengths, improvements, rubric, compliance_flags,
            missed_opportunities, better_response, next_drill, next_scenario, transcript, model_id, created_at,
            missed_questions, wrong_statements, closing_effectiveness, exercises
       from coach_sessions
      where id = $1 and tenant_id = $2 and user_id = $3 limit 1`,
    [id, tenantId, userId],
  );
  const r = res.rows[0] as
    | {
        id: string;
        score: number;
        scenario: string | null;
        difficulty: string | null;
        source: string;
        summary: string | null;
        strengths: string | null;
        improvements: string | null;
        rubric: string | null;
        compliance_flags: string | null;
        missed_opportunities: string | null;
        better_response: string | null;
        next_drill: string | null;
        next_scenario: string | null;
        transcript: string | null;
        model_id: string | null;
        created_at: string;
        missed_questions: string | null;
        wrong_statements: string | null;
        closing_effectiveness: string | null;
        exercises: string | null;
      }
    | undefined;
  if (!r) throw new DomainError('not_found', 404, 'Session not found.');
  const jsonList = <T,>(raw: string | null): T[] => {
    if (!raw) return [];
    try {
      const v = JSON.parse(raw) as unknown;
      return Array.isArray(v) ? (v as T[]) : [];
    } catch {
      return [];
    }
  };
  const nextScenario = r.next_scenario && r.next_scenario in SCENARIOS ? (r.next_scenario as CoachScenario) : null;
  return {
    id: r.id,
    score: Number(r.score),
    scenario: r.scenario ?? null,
    difficulty: r.difficulty ?? null,
    source: r.source,
    summary: r.summary ?? null,
    created_at: r.created_at,
    strengths: jsonList<string>(r.strengths),
    improvements: jsonList<string>(r.improvements),
    rubric: jsonList<ScoreCriterion>(r.rubric),
    compliance_flags: jsonList<ComplianceFlag>(r.compliance_flags),
    missed_opportunities: jsonList<string>(r.missed_opportunities),
    better_response: r.better_response ?? '',
    next_drill: r.next_drill ?? '',
    next_scenario: nextScenario,
    missed_questions: jsonList<string>(r.missed_questions),
    wrong_statements: jsonList<string>(r.wrong_statements),
    closing_effectiveness: r.closing_effectiveness ?? '',
    exercises: jsonList<string>(r.exercises),
    transcript: r.transcript ?? null,
    model_id: r.model_id ?? null,
  };
}

// ---------- Skill certification and manager team dashboard ----------
/** A skill badge needs a role-play call that meets every bar, with no high compliance flag. */
export const CERT_TARGET_SKILL = 8;
export const CERT_TARGET_OVERALL = 75;

export interface CoachCertificationStatus {
  skill: SkillKey;
  certified: boolean;
  certified_at: string | null;
  score: number | null;
  overall: number | null;
  session_id: string | null;
  scenario: CoachScenario;
  target_skill: number;
  target_overall: number;
  best_skill_score: number | null;
  best_overall: number | null;
}

/** Save a new skill certification when a role-play score passes the bar. Returns newly earned skills. */
async function issueCertifications(
  client: Db,
  tenantId: string,
  userId: string,
  sessionId: string,
  parsed: Omit<CallScore, 'sources' | 'model' | 'model_id' | 'session_id' | 'certifications_earned'>,
  source: string,
  cfg: CoachRuntimeConfig,
  ip?: string | null,
): Promise<string[]> {
  if (source !== 'roleplay') return [];
  if (parsed.score < cfg.rubric.cert_target_overall) return [];
  if (parsed.compliance_flags.some((f) => f.severity === 'high')) return [];
  const byKey = new Map<string, number>();
  for (const r of parsed.rubric) byKey.set(r.key, r.score);
  const earned: string[] = [];
  for (const cat of cfg.rubric.categories) {
    const skill = cat.key;
    const skillScore = byKey.get(skill);
    if (skillScore === undefined || skillScore < cfg.rubric.cert_target_skill) continue;
    try {
      const res = await client.query(
        `insert into coach_certifications (id, tenant_id, user_id, skill, session_id, score, overall, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (tenant_id, user_id, skill) do nothing`,
        [crypto.randomUUID(), tenantId, userId, skill, sessionId, skillScore, parsed.score, new Date().toISOString()],
      );
      if (res.rowCount && res.rowCount > 0) {
        earned.push(skill);
        await client.query(
          `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
           values ($1, 'user', $2, 'coach.certified', 'user', $2, $3, $4)`,
          [tenantId, userId, JSON.stringify({ skill, session_id: sessionId, score: skillScore, overall: parsed.score }), ip ?? null],
        );
      }
    } catch {
      // A certification save problem must not break call scoring.
    }
  }
  return earned;
}

/** All six skill certifications for one agent, with the bar, best evidence and checkpoint scenario. */
export async function listCoachCertifications(
  client: Db,
  tenantId: string,
  userId: string,
): Promise<CoachCertificationStatus[]> {
  const cfg = await loadCoachConfig(client, tenantId);
  const allowedKeys = rubricKeysOf(cfg);
  const certRes = await client.query(
    `select skill, session_id, score, overall, created_at from coach_certifications
      where tenant_id = $1 and user_id = $2`,
    [tenantId, userId],
  );
  const certs = new Map<string, { session_id: string; score: number; overall: number; created_at: string }>();
  for (const row of certRes.rows as { skill: string; session_id: string; score: number; overall: number; created_at: string }[]) {
    certs.set(row.skill, { session_id: row.session_id, score: Number(row.score), overall: Number(row.overall), created_at: row.created_at });
  }
  const sessRes = await client.query(
    `select score, rubric from coach_sessions
      where tenant_id = $1 and user_id = $2 and source = 'roleplay'
      order by created_at desc limit 100`,
    [tenantId, userId],
  );
  const bestSkill = new Map<string, number>();
  let bestOverall: number | null = null;
  for (const row of sessRes.rows as { score: number; rubric: string | null }[]) {
    const overall = Number(row.score);
    if (Number.isFinite(overall) && (bestOverall === null || overall > bestOverall)) bestOverall = overall;
    if (!row.rubric) continue;
    try {
      const rubric = JSON.parse(row.rubric) as { key?: string; score?: number }[];
      if (!Array.isArray(rubric)) continue;
      for (const item of rubric) {
        const key = String(item?.key ?? '');
        const n = Number(item?.score);
        if (!allowedKeys.includes(key) || !Number.isFinite(n)) continue;
        const cur = bestSkill.get(key);
        if (cur === undefined || n > cur) bestSkill.set(key, n);
      }
    } catch {
      // ignore a damaged row
    }
  }
  return cfg.rubric.categories.map((cat) => {
    const skill = cat.key;
    const cert = certs.get(skill);
    return {
      skill,
      certified: Boolean(cert),
      certified_at: cert?.created_at ?? null,
      score: cert?.score ?? null,
      overall: cert?.overall ?? null,
      session_id: cert?.session_id ?? null,
      scenario: skillScenarioFor(cfg, skill),
      target_skill: cfg.rubric.cert_target_skill,
      target_overall: cfg.rubric.cert_target_overall,
      best_skill_score: bestSkill.get(skill) ?? null,
      best_overall: bestOverall,
    };
  });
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
  weakest_skill: SkillKey | null;
  weakest_score: number | null;
  certifications: number;
  last_activity: string | null;
  drill: { scenario: CoachScenario; skill: SkillKey; score: number | null } | null;
}

/** Manager dashboard: one row per active team member with coaching numbers and certifications. */
export async function coachTeam(client: Db, tenantId: string): Promise<{ team: CoachTeamMember[] }> {
  const res = await client.query(
    `select id, full_name, email, role, is_active from users
      where tenant_id = $1 and is_active = 1
      order by case role when 'owner' then 0 when 'admin' then 1 else 2 end, created_at asc`,
    [tenantId],
  );
  const users = res.rows as { id: string; full_name: string; email: string; role: string; is_active: number | boolean }[];
  const team: CoachTeamMember[] = [];
  for (const u of users) {
    const progress = await coachProgress(client, tenantId, u.id);
    const certRes = await client.query(
      'select count(*) as n from coach_certifications where tenant_id = $1 and user_id = $2',
      [tenantId, u.id],
    );
    const certCount = Number((certRes.rows[0] as { n?: number } | undefined)?.n ?? 0);
    const weakest = progress.skills
      .filter((s) => s.avg !== null && s.count > 0)
      .sort((a, b) => (a.avg ?? 0) - (b.avg ?? 0))[0];
    team.push({
      user_id: u.id,
      full_name: u.full_name,
      email: u.email,
      role: u.role,
      is_active: Boolean(u.is_active),
      sessions: progress.totals.sessions,
      avg_score: progress.totals.avg_score,
      best_score: progress.totals.best_score,
      last_score: progress.totals.last_score,
      streak_days: progress.totals.streak_days,
      readiness: progress.readiness,
      high_flags_recent: progress.totals.high_flags_recent,
      weakest_skill: weakest ? (weakest.key as SkillKey) : null,
      weakest_score: weakest ? weakest.avg : null,
      certifications: certCount,
      last_activity: progress.recent[0]?.created_at ?? null,
      drill: progress.drills[0] ?? null,
    });
  }
  return { team };
}

/** Manager detail for one team member: skills, readiness, certifications and recent sessions. */
export async function coachTeamMember(
  client: Db,
  tenantId: string,
  userId: string,
): Promise<{
  member: { user_id: string; full_name: string; email: string; role: string; is_active: boolean };
  progress: Awaited<ReturnType<typeof coachProgress>>;
  certifications: CoachCertificationStatus[];
}> {
  const res = await client.query(
    'select id, full_name, email, role, is_active from users where id = $1 and tenant_id = $2 limit 1',
    [userId, tenantId],
  );
  const u = res.rows[0] as { id: string; full_name: string; email: string; role: string; is_active: number | boolean } | undefined;
  if (!u) throw new DomainError('not_found', 404, 'Team member not found.');
  const progress = await coachProgress(client, tenantId, userId);
  const certifications = await listCoachCertifications(client, tenantId, userId);
  return {
    member: { user_id: u.id, full_name: u.full_name, email: u.email, role: u.role, is_active: Boolean(u.is_active) },
    progress,
    certifications,
  };
}

// ---------- Team accountability: coaching tasks, weekly scorecards, certificate gate ----------
export const COACH_TASK_STATUSES = ['open', 'done', 'dismissed'] as const;
export type CoachTaskStatus = (typeof COACH_TASK_STATUSES)[number];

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
  status: CoachTaskStatus;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  overdue: boolean;
}

interface CoachTaskRow {
  id: string;
  assigned_to: string;
  assignee_name: string | null;
  assignee_email: string;
  assigned_by: string | null;
  assigner_name: string | null;
  title: string;
  notes: string | null;
  skill: string | null;
  scenario: string | null;
  due_at: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

function toCoachTask(r: CoachTaskRow, nowIso = new Date().toISOString()): CoachTask {
  const status = (COACH_TASK_STATUSES as readonly string[]).includes(r.status) ? (r.status as CoachTaskStatus) : 'open';
  return {
    id: r.id,
    assigned_to: r.assigned_to,
    assignee_name: r.assignee_name ?? '',
    assignee_email: r.assignee_email,
    assigned_by: r.assigned_by ?? null,
    assigner_name: r.assigner_name ?? null,
    title: r.title,
    notes: r.notes ?? null,
    skill: r.skill ?? null,
    scenario: r.scenario ?? null,
    due_at: r.due_at ?? null,
    status,
    created_at: r.created_at,
    updated_at: r.updated_at,
    completed_at: r.completed_at ?? null,
    overdue: status === 'open' && Boolean(r.due_at) && String(r.due_at) < nowIso,
  };
}

const COACH_TASK_SELECT = `
  select t.id, t.assigned_to, au.full_name as assignee_name, au.email as assignee_email,
         t.assigned_by, bu.full_name as assigner_name, t.title, t.notes, t.skill, t.scenario,
         t.due_at, t.status, t.created_at, t.updated_at, t.completed_at
    from coach_tasks t
    join users au on au.id = t.assigned_to
    left join users bu on bu.id = t.assigned_by`;

function cleanTaskSkill(skill: string | null | undefined): string | null {
  return skill && /^[a-z0-9][a-z0-9_]{1,59}$/.test(skill) ? skill : null;
}

function cleanTaskScenario(scenario: string | null | undefined): string | null {
  if (!scenario) return null;
  const s = scenario.trim();
  return /^[a-z0-9][a-z0-9_]{1,79}$/.test(s) ? s : null;
}

/** Coaching tasks for one agent, or for the whole team when assignedTo is not set. */
export async function listCoachTasks(
  client: Db,
  tenantId: string,
  opts: { assignedTo?: string | null } = {},
): Promise<{ tasks: CoachTask[] }> {
  const params: unknown[] = [tenantId];
  let where = 'where t.tenant_id = $1';
  if (opts.assignedTo) {
    params.push(opts.assignedTo);
    where += ` and t.assigned_to = $${params.length}`;
  }
  const res = await client.query(
    `${COACH_TASK_SELECT} ${where}
      order by case t.status when 'open' then 0 else 1 end,
               case when t.due_at is null then 1 else 0 end, t.due_at asc, t.created_at desc
      limit 300`,
    params,
  );
  return { tasks: (res.rows as unknown as CoachTaskRow[]).map((r) => toCoachTask(r)) };
}

export interface CoachTaskInput {
  assigned_to: string;
  title: string;
  notes?: string | null;
  skill?: string | null;
  scenario?: string | null;
  due_at?: string | null;
}

/** Manager assigns one coaching task to an active team member. */
export async function createCoachTask(
  client: Db,
  tenantId: string,
  actorId: string,
  input: CoachTaskInput,
  ip?: string | null,
): Promise<CoachTask> {
  const u = await client.query(
    'select id from users where id = $1 and tenant_id = $2 and is_active = 1 limit 1',
    [input.assigned_to, tenantId],
  );
  if (!u.rows[0]) throw new DomainError('not_found', 404, 'Team member not found.');
  const cfg = await loadCoachConfig(client, tenantId);
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const skill = cleanTaskSkill(input.skill);
  if (input.skill && (!skill || !rubricKeysOf(cfg).includes(skill))) {
    throw new DomainError('validation_error', 422, 'Unknown rubric skill.');
  }
  const scenario = cleanTaskScenario(input.scenario);
  if (input.scenario && (!scenario || !cfg.scenarios.some((s) => s.key === scenario))) {
    throw new DomainError('validation_error', 422, 'Unknown scenario.');
  }
  await client.query(
    `insert into coach_tasks (id, tenant_id, assigned_to, assigned_by, title, notes, skill, scenario, due_at, status, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'open', $10, $10)`,
    [id, tenantId, input.assigned_to, actorId, input.title.trim(), input.notes?.trim() || null, skill, scenario, input.due_at ?? null, nowIso],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'coach.task_assigned', 'user', $3, $4, $5)`,
    [tenantId, actorId, input.assigned_to, JSON.stringify({ task_id: id, title: input.title.trim(), skill, scenario, due_at: input.due_at ?? null }), ip ?? null],
  );
  const res = await client.query(`${COACH_TASK_SELECT} where t.tenant_id = $1 and t.id = $2 limit 1`, [tenantId, id]);
  return toCoachTask(res.rows[0] as unknown as CoachTaskRow, nowIso);
}

export interface CoachTaskUpdate {
  status?: CoachTaskStatus;
  title?: string;
  notes?: string | null;
  skill?: string | null;
  scenario?: string | null;
  due_at?: string | null;
}

/** The assignee can close or reopen their own task. A manager can also change the details. */
export async function updateCoachTask(
  client: Db,
  tenantId: string,
  actor: { id: string; role: string },
  taskId: string,
  input: CoachTaskUpdate,
  ip?: string | null,
): Promise<CoachTask> {
  const cur = await client.query(
    `select id, assigned_to, title, notes, skill, scenario, due_at, status, completed_at
       from coach_tasks where id = $1 and tenant_id = $2 limit 1`,
    [taskId, tenantId],
  );
  const row = cur.rows[0] as
    | {
        id: string;
        assigned_to: string;
        title: string;
        notes: string | null;
        skill: string | null;
        scenario: string | null;
        due_at: string | null;
        status: string;
        completed_at: string | null;
      }
    | undefined;
  if (!row) throw new DomainError('not_found', 404, 'Task not found.');
  const admin = actor.role === 'owner' || actor.role === 'admin';
  if (!admin && row.assigned_to !== actor.id) {
    throw new DomainError('forbidden', 403, 'You can only update your own tasks.');
  }
  if (
    !admin &&
    (input.title !== undefined || input.notes !== undefined || input.skill !== undefined || input.scenario !== undefined || input.due_at !== undefined)
  ) {
    throw new DomainError('forbidden', 403, 'Only a manager can change the task details.');
  }
  const nextStatus = input.status ?? (row.status as CoachTaskStatus);
  const nowIso = new Date().toISOString();
  const completedAt = nextStatus === 'done' ? (row.status === 'done' && row.completed_at ? row.completed_at : nowIso) : null;
  const nextTitle = admin && input.title !== undefined ? input.title.trim() : row.title;
  const nextNotes = admin && input.notes !== undefined ? input.notes?.trim() || null : row.notes;
  const nextSkill = admin && input.skill !== undefined ? cleanTaskSkill(input.skill) : row.skill;
  const nextScenario = admin && input.scenario !== undefined ? cleanTaskScenario(input.scenario) : row.scenario;
  if (admin && (input.skill !== undefined || input.scenario !== undefined)) {
    const cfg = await loadCoachConfig(client, tenantId);
    if (input.skill !== undefined && input.skill && (!nextSkill || !rubricKeysOf(cfg).includes(nextSkill))) {
      throw new DomainError('validation_error', 422, 'Unknown rubric skill.');
    }
    if (input.scenario !== undefined && input.scenario && (!nextScenario || !cfg.scenarios.some((s) => s.key === nextScenario))) {
      throw new DomainError('validation_error', 422, 'Unknown scenario.');
    }
  }
  const nextDue = admin && input.due_at !== undefined ? input.due_at ?? null : row.due_at;
  await client.query(
    `update coach_tasks
        set status = $3, title = $4, notes = $5, skill = $6, scenario = $7, due_at = $8, completed_at = $9, updated_at = $10
      where id = $1 and tenant_id = $2`,
    [taskId, tenantId, nextStatus, nextTitle, nextNotes, nextSkill, nextScenario, nextDue, completedAt, nowIso],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'coach.task_updated', 'user', $3, $4, $5)`,
    [tenantId, actor.id, row.assigned_to, JSON.stringify({ task_id: taskId, status: nextStatus }), ip ?? null],
  );
  const res = await client.query(`${COACH_TASK_SELECT} where t.tenant_id = $1 and t.id = $2 limit 1`, [tenantId, taskId]);
  return toCoachTask(res.rows[0] as unknown as CoachTaskRow, nowIso);
}

/** Manager removes one coaching task. */
export async function deleteCoachTask(
  client: Db,
  tenantId: string,
  actorId: string,
  taskId: string,
  ip?: string | null,
): Promise<{ ok: true }> {
  const cur = await client.query('select id, assigned_to, title from coach_tasks where id = $1 and tenant_id = $2 limit 1', [taskId, tenantId]);
  const row = cur.rows[0] as { id: string; assigned_to: string; title: string } | undefined;
  if (!row) throw new DomainError('not_found', 404, 'Task not found.');
  await client.query('delete from coach_tasks where id = $1 and tenant_id = $2', [taskId, tenantId]);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'coach.task_deleted', 'user', $3, $4, $5)`,
    [tenantId, actorId, row.assigned_to, JSON.stringify({ task_id: taskId, title: row.title }), ip ?? null],
  );
  return { ok: true };
}

const DAY_MS = 24 * 60 * 60 * 1000;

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

/** Last 7 days of practice, certificates and tasks, with the 7 days before for a trend. */
export async function coachWeekStats(client: Db, tenantId: string, userId: string, now = new Date()): Promise<CoachWeekStats> {
  const nowIso = now.toISOString();
  const from = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const prevFrom = new Date(now.getTime() - 14 * DAY_MS).toISOString();
  const sess = await client.query(
    `select score, source, compliance_flags, created_at from coach_sessions
      where tenant_id = $1 and user_id = $2 and created_at >= $3 and created_at <= $4`,
    [tenantId, userId, prevFrom, nowIso],
  );
  const cur: number[] = [];
  const prev: number[] = [];
  let roleplay = 0;
  let highFlags = 0;
  for (const row of sess.rows as { score: number; source: string; compliance_flags: string | null; created_at: string }[]) {
    const score = Number(row.score);
    if (!Number.isFinite(score)) continue;
    if (row.created_at >= from) {
      cur.push(score);
      if (row.source === 'roleplay') roleplay += 1;
      if (row.compliance_flags) {
        try {
          const flags = JSON.parse(row.compliance_flags) as { severity?: string }[];
          if (Array.isArray(flags) && flags.some((f) => f?.severity === 'high')) highFlags += 1;
        } catch {
          // ignore a damaged row
        }
      }
    } else {
      prev.push(score);
    }
  }
  const avg = (a: number[]): number | null => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
  const avgNow = avg(cur);
  const avgPrev = avg(prev);
  const certRes = await client.query(
    'select count(*) as n from coach_certifications where tenant_id = $1 and user_id = $2 and created_at >= $3 and created_at <= $4',
    [tenantId, userId, from, nowIso],
  );
  const taskRes = await client.query(
    'select status, due_at, completed_at from coach_tasks where tenant_id = $1 and assigned_to = $2',
    [tenantId, userId],
  );
  let tasksDone = 0;
  let tasksOpen = 0;
  let tasksOverdue = 0;
  for (const t of taskRes.rows as { status: string; due_at: string | null; completed_at: string | null }[]) {
    if (t.status === 'open') {
      tasksOpen += 1;
      if (t.due_at && t.due_at < nowIso) tasksOverdue += 1;
    } else if (t.status === 'done' && t.completed_at && t.completed_at >= from) {
      tasksDone += 1;
    }
  }
  return {
    from,
    to: nowIso,
    sessions: cur.length,
    avg_score: avgNow,
    roleplay_sessions: roleplay,
    high_flags: highFlags,
    prev_sessions: prev.length,
    prev_avg_score: avgPrev,
    avg_delta: avgNow !== null && avgPrev !== null ? avgNow - avgPrev : null,
    certifications_earned: Number((certRes.rows[0] as { n?: number } | undefined)?.n ?? 0),
    tasks_done: tasksDone,
    tasks_open: tasksOpen,
    tasks_overdue: tasksOverdue,
  };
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

/** Weekly scorecard for every active team member: practice, scores, certificates and tasks. */
export async function coachScorecards(client: Db, tenantId: string, now = new Date()): Promise<CoachScorecards> {
  const res = await client.query(
    `select id, full_name, email, role from users
      where tenant_id = $1 and is_active = 1
      order by case role when 'owner' then 0 when 'admin' then 1 else 2 end, created_at asc`,
    [tenantId],
  );
  const users = res.rows as { id: string; full_name: string; email: string; role: string }[];
  const members: CoachScorecardMember[] = [];
  let curSessions = 0;
  let curWeighted = 0;
  let prevSessions = 0;
  let prevWeighted = 0;
  const team = {
    members: users.length,
    sessions: 0,
    avg_score: null as number | null,
    prev_avg_score: null as number | null,
    avg_delta: null as number | null,
    roleplay_sessions: 0,
    high_flags: 0,
    certifications_earned: 0,
    tasks_open: 0,
    tasks_overdue: 0,
    tasks_done: 0,
  };
  for (const u of users) {
    const progress = await coachProgress(client, tenantId, u.id);
    const week = progress.week;
    const certRes = await client.query(
      'select count(*) as n from coach_certifications where tenant_id = $1 and user_id = $2',
      [tenantId, u.id],
    );
    members.push({
      user_id: u.id,
      full_name: u.full_name,
      email: u.email,
      role: u.role,
      readiness: progress.readiness,
      certifications_total: Number((certRes.rows[0] as { n?: number } | undefined)?.n ?? 0),
      week,
    });
    team.sessions += week.sessions;
    team.roleplay_sessions += week.roleplay_sessions;
    team.high_flags += week.high_flags;
    team.certifications_earned += week.certifications_earned;
    team.tasks_open += week.tasks_open;
    team.tasks_overdue += week.tasks_overdue;
    team.tasks_done += week.tasks_done;
    if (week.avg_score !== null) {
      curSessions += week.sessions;
      curWeighted += week.avg_score * week.sessions;
    }
    if (week.prev_avg_score !== null) {
      prevSessions += week.prev_sessions;
      prevWeighted += week.prev_avg_score * week.prev_sessions;
    }
  }
  team.avg_score = curSessions > 0 ? Math.round(curWeighted / curSessions) : null;
  team.prev_avg_score = prevSessions > 0 ? Math.round(prevWeighted / prevSessions) : null;
  team.avg_delta = team.avg_score !== null && team.prev_avg_score !== null ? team.avg_score - team.prev_avg_score : null;
  return {
    period: { from: new Date(now.getTime() - 7 * DAY_MS).toISOString(), to: now.toISOString() },
    team,
    members,
  };
}

export interface CoachGateSettings {
  enabled: boolean;
  products: string[];
  skills: string[];
  updated_at: string | null;
}

function parseStringList(raw: string | null | undefined, allowed?: readonly string[]): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    const seen = new Set<string>();
    for (const item of v) {
      if (typeof item !== 'string') continue;
      if (allowed && !allowed.includes(item)) continue;
      seen.add(item);
    }
    return [...seen];
  } catch {
    return [];
  }
}

/** Certificate gate settings for a tenant. Off by default. */
export async function getCoachGate(client: Db, tenantId: string): Promise<CoachGateSettings> {
  const res = await client.query(
    'select enabled, products, skills, updated_at from coach_gate_settings where tenant_id = $1 limit 1',
    [tenantId],
  );
  const row = res.rows[0] as { enabled: number | boolean; products: string; skills: string; updated_at: string } | undefined;
  if (!row) return { enabled: false, products: [], skills: [], updated_at: null };
  return {
    enabled: Boolean(row.enabled),
    products: parseStringList(row.products, PRODUCTS),
    skills: parseStringList(row.skills),
    updated_at: row.updated_at ?? null,
  };
}

export interface CoachGateStatus {
  settings: CoachGateSettings;
  /** Gate is on and has at least one product and one skill. */
  active: boolean;
  /** Gate applies to this user (an agent). */
  applies_to_me: boolean;
  /** Required skills this user does not hold yet. */
  missing: string[];
  /** Required skills this user holds. */
  certified: string[];
}

/** Gate settings plus the signed-in user's certificate status. */
export async function coachGateStatus(client: Db, tenantId: string, userId: string, role: string): Promise<CoachGateStatus> {
  const settings = await getCoachGate(client, tenantId);
  const active = settings.enabled && settings.products.length > 0 && settings.skills.length > 0;
  const certRes = await client.query(
    'select skill from coach_certifications where tenant_id = $1 and user_id = $2',
    [tenantId, userId],
  );
  const have = new Set((certRes.rows as { skill: string }[]).map((r) => r.skill));
  return {
    settings,
    active,
    applies_to_me: role === 'agent' && active,
    missing: settings.skills.filter((s) => !have.has(s)),
    certified: settings.skills.filter((s) => have.has(s)),
  };
}

// Closing out a lead is always allowed, so a gated lead can still be marked lost or nurture.
const GATE_OPEN_STAGES = new Set(['lost', 'nurture']);

/** For one lead and one user: does the gate block a stage change, and which skills are missing? */
export async function coachGateForLead(
  client: Db,
  tenantId: string,
  userId: string,
  role: string,
  product: string | null,
): Promise<{ applies: boolean; missing: string[] }> {
  if (role !== 'agent') return { applies: false, missing: [] };
  const status = await coachGateStatus(client, tenantId, userId, role);
  if (!status.active) return { applies: false, missing: [] };
  if (!product || !status.settings.products.includes(product)) return { applies: false, missing: [] };
  return { applies: status.missing.length > 0, missing: status.missing };
}

/** Manager turns the gate on or off and picks the lead types and required certificates. */
export async function setCoachGate(
  client: Db,
  tenantId: string,
  actorId: string,
  input: { enabled: boolean; products: string[]; skills: string[] },
  ip?: string | null,
): Promise<CoachGateSettings> {
  const cfg = await loadCoachConfig(client, tenantId);
  const products = Array.from(new Set(input.products.filter((p): p is ProductKey => (PRODUCTS as readonly string[]).includes(p))));
  const allowedSkills = new Set(rubricKeysOf(cfg));
  if (input.skills.some((s) => !allowedSkills.has(s))) {
    throw new DomainError('validation_error', 422, 'Unknown rubric skill.');
  }
  const skills = Array.from(new Set(input.skills));
  const nowIso = new Date().toISOString();
  await client.query(
    `insert into coach_gate_settings (tenant_id, enabled, products, skills, updated_by, updated_at)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (tenant_id) do update set enabled = excluded.enabled, products = excluded.products,
       skills = excluded.skills, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    [tenantId, input.enabled ? 1 : 0, JSON.stringify(products), JSON.stringify(skills), actorId, nowIso],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'coach.gate_updated', 'tenant', $1, $3, $4)`,
    [tenantId, actorId, JSON.stringify({ enabled: input.enabled, products, skills }), ip ?? null],
  );
  return { enabled: input.enabled, products, skills, updated_at: nowIso };
}

/** Block an agent's stage change on a gated lead when required certificates are missing. */
export async function assertCertificateGate(
  client: Db,
  tenantId: string,
  user: { id: string; role: string },
  leadId: string,
  nextStatus: string,
): Promise<void> {
  if (user.role !== 'agent') return;
  if (GATE_OPEN_STAGES.has(nextStatus)) return;
  const settings = await getCoachGate(client, tenantId);
  if (!settings.enabled || settings.products.length === 0 || settings.skills.length === 0) return;
  const lead = await client.query(
    'select product_interest from leads where id = $1 and tenant_id = $2 and deleted_at is null limit 1',
    [leadId, tenantId],
  );
  const product = (lead.rows[0] as { product_interest: string | null } | undefined)?.product_interest ?? null;
  if (!product || !settings.products.includes(product)) return;
  const certRes = await client.query(
    'select skill from coach_certifications where tenant_id = $1 and user_id = $2',
    [tenantId, user.id],
  );
  const have = new Set((certRes.rows as { skill: string }[]).map((r) => r.skill));
  const missing = settings.skills.filter((s) => !have.has(s));
  if (missing.length > 0) {
    throw new DomainError('certification_required', 403, `Certification required first: ${missing.join(', ')}.`, {
      missing_skills: missing,
    });
  }
}

// ---------- AI Coach Studio: scenario builder, saved scenarios, line coach and plan ----------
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
  business_ownership: string;
  financial_situation: string;
  insurance_knowledge: string;
  personality: string;
  communication_style: string;
  emotional_state: string;
  initial_interest: string;
  budget_sensitivity: string;
  objection_frequency: string;
  willingness_to_engage: string;
  buying_signals: string;
  objectives: string;
  expected_agent_behavior: string;
  evaluation_criteria: string;
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const obj = tryParseJson(raw);
  if (!obj) throw new DomainError('ai_bad_response', 502, 'The AI answer could not be read.');
  return obj;
}

function strOf(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function listOf(v: unknown, maxItems = 4, maxChars = 400): string[] {
  return Array.isArray(v)
    ? v
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim().slice(0, maxChars))
        .slice(0, maxItems)
    : [];
}

function toPersona(obj: Record<string, unknown>): CoachPersona {
  const ageRaw = Number(obj.age);
  return {
    name: strOf(obj.name, 80),
    age: Number.isFinite(ageRaw) && ageRaw > 0 ? Math.max(18, Math.min(100, Math.round(ageRaw))) : null,
    occupation: strOf(obj.occupation, 120),
    location: strOf(obj.location, 120),
    family: strOf(obj.family, 300),
    situation: strOf(obj.situation, 600),
    goal: strOf(obj.goal, 300),
    main_objection: strOf(obj.main_objection ?? obj.objection, 300),
    opening_line: strOf(obj.opening_line, 500),
    business_ownership: strOf(obj.business_ownership, 300),
    financial_situation: strOf(obj.financial_situation, 300),
    insurance_knowledge: strOf(obj.insurance_knowledge, 300),
    personality: strOf(obj.personality, 200),
    communication_style: strOf(obj.communication_style, 200),
    emotional_state: strOf(obj.emotional_state, 200),
    initial_interest: strOf(obj.initial_interest, 200),
    budget_sensitivity: strOf(obj.budget_sensitivity, 200),
    objection_frequency: strOf(obj.objection_frequency, 200),
    willingness_to_engage: strOf(obj.willingness_to_engage, 200),
    buying_signals: strOf(obj.buying_signals, 300),
    objectives: strOf(obj.objectives, 400),
    expected_agent_behavior: strOf(obj.expected_agent_behavior, 400),
    evaluation_criteria: strOf(obj.evaluation_criteria, 400),
  };
}

function coachLanguageRule(lang: 'en' | 'es' | null | undefined): string {
  return lang === 'es' ? ' Write in Spanish.' : ' Write in English.';
}

/** Build a realistic prospect profile for role-play from one short agent idea. */
export async function coachGenerateScenario(
  input: AiCoachScenarioInput,
  client?: Db,
  tenantId?: string,
  userId?: string,
  ip?: string | null,
  override?: CoachConfigOverride,
): Promise<{
  persona: CoachPersona;
  summary: string;
  difficulty: CoachDifficulty;
  model: string;
  model_id: string;
}> {
  const cfg = client && tenantId ? await loadCoachConfig(client, tenantId, override) : defaultCoachConfig();
  const difficulty: CoachDifficulty = input.difficulty ?? 'normal';
  const { obj, result } = await chatJson(
    [
      {
        role: 'system',
        content: [cfg.masterPrompt, cfg.prompts.scenario_builder + coachLanguageRule(input.language)].join('\n\n'),
      },
      {
        role: 'user',
        content:
          `Agent idea: ${input.idea}` +
          `${input.product ? `\nProduct focus: ${input.product.replace(/_/g, ' ')}` : ''}` +
          `\nDifficulty: ${difficulty}. ${DIFFICULTY_GUIDE[difficulty]}` +
          '\nAlso include these keys in the same JSON object (short strings): ' +
          '"business_ownership", "financial_situation", "insurance_knowledge", "personality", "communication_style", ' +
          '"emotional_state", "initial_interest", "budget_sensitivity", "objection_frequency", "willingness_to_engage", ' +
          '"buying_signals", "objectives", "expected_agent_behavior", "evaluation_criteria".',
      },
    ],
    { temperature: 0.8, maxTokens: 900, modelId: input.model || cfg.defaultModel || null },
  );
  const persona = toPersona(obj);
  if (client && tenantId && userId) {
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
       values ($1, 'user', $2, 'ai.coach_scenario_generated', 'user', $2, $3, $4)`,
      [tenantId, userId, JSON.stringify({ product: input.product ?? null, difficulty, model_id: result.modelId }), ip ?? null],
    );
  }
  const summary = [
    persona.name ? `${persona.name}${persona.age ? `, ${persona.age}` : ''}${persona.occupation ? `, ${persona.occupation}` : ''}.` : '',
    persona.situation,
    persona.goal ? `Goal: ${persona.goal}` : '',
    persona.main_objection ? `Main objection: ${persona.main_objection}` : '',
    persona.personality ? `Personality: ${persona.personality}.` : '',
    persona.initial_interest ? `Initial interest: ${persona.initial_interest}.` : '',
    persona.buying_signals ? `Buying signals: ${persona.buying_signals}.` : '',
    persona.evaluation_criteria ? `Evaluation criteria: ${persona.evaluation_criteria}.` : '',
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 900);
  return { persona, summary, difficulty, model: result.model, model_id: result.modelId };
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

/** Grade one line the agent said or plans to say, with stronger compliant options. */
export async function coachLineFeedback(input: AiCoachLineInput, cfgIn?: CoachRuntimeConfig): Promise<CoachLineFeedback> {
  const cfg = cfgIn ?? defaultCoachConfig();
  let scenarioLine = '';
  try {
    if ((input.custom_scenario ?? '').trim() || input.scenario) scenarioLine = `Scenario: ${resolveScenario(cfg, input)}\n`;
  } catch {
    scenarioLine = '';
  }
  const { obj, result } = await chatJson(
    [
      {
        role: 'system',
        content: [cfg.masterPrompt, cfg.prompts.line_coach + coachLanguageRule(input.language)].join('\n\n'),
      },
      {
        role: 'user',
        content: `${scenarioLine}${input.context ? `Prospect said: ${input.context}\n` : ''}Agent line: ${input.line}`,
      },
    ],
    { temperature: 0.3, maxTokens: 700, modelId: input.model || cfg.defaultModel || null },
  );
  const scoreRaw = Number(obj.score);
  // Deterministic compliance check on the exact line the agent wrote.
  const engineFlags = scanCompliance(input.line, cfg.complianceRules);
  const parsedFixes = listOf(obj.fixes, 3, 300);
  const fixes = [...engineFlags.map((f) => `Compliance: ${f.issue} ${f.fix}`.trim()), ...parsedFixes].slice(0, 4);
  let score = Number.isFinite(scoreRaw) ? Math.max(0, Math.min(10, Math.round(scoreRaw))) : 0;
  if (engineFlags.length > 0) score = Math.min(score, 5);
  return {
    score,
    verdict: strOf(obj.verdict, 600),
    strengths: listOf(obj.strengths, 3, 300),
    fixes,
    stronger_lines: listOf(obj.stronger_lines, 3, 500),
    why: strOf(obj.why, 600),
    model: result.model,
    model_id: result.modelId,
  };
}

export interface CoachPlanFocus {
  skill: string;
  why: string;
  drill: string;
  action: string;
}

export interface CoachPlanWeek {
  day: string;
  task: string;
}

export interface CoachPlan {
  headline: string;
  summary: string;
  focus: CoachPlanFocus[];
  week: CoachPlanWeek[];
  metrics: string[];
  note: string;
  model: string;
  model_id: string;
  /** Set when the plan was loaded from saved history. */
  created_at?: string;
}

/** Personal coaching plan built from the agent's saved coach sessions. */
export async function coachPlan(
  client: Db,
  tenantId: string,
  userId: string,
  input: AiCoachPlanInput,
  ip?: string | null,
  override?: CoachConfigOverride,
): Promise<CoachPlan> {
  const cfg = await loadCoachConfig(client, tenantId, override);
  const progress = await coachProgress(client, tenantId, userId);
  const data = {
    totals: progress.totals,
    readiness: progress.readiness,
    skills: progress.skills,
    drills: progress.drills,
    recent: progress.recent.map((r) => ({
      score: r.score,
      scenario: r.scenario,
      difficulty: r.difficulty,
      source: r.source,
      date: String(r.created_at).slice(0, 10),
      summary: r.summary,
    })),
  };
  const skillKeys = cfg.rubric.categories.map((c) => c.key);
  const drillOptions = skillKeys.map((skill) => `${skill}: ${skillScenarioFor(cfg, skill)}`).join(', ');
  const { obj, result } = await chatJson(
    [
      {
        role: 'system',
        content: [
          cfg.masterPrompt,
          renderPrompt(cfg.prompts.plan, { skill_keys: skillKeys.join(', '), drill_options: drillOptions }) +
            coachLanguageRule(input.language),
        ].join('\n\n'),
      },
      {
        role: 'user',
        content: `Agent progress data (JSON):\n${JSON.stringify(data)}${input.focus ? `\nAgent focus request: ${input.focus}` : ''}`,
      },
    ],
    { temperature: 0.4, maxTokens: 900, modelId: input.model || cfg.defaultModel || null },
  );
  const focus: CoachPlanFocus[] = [];
  if (Array.isArray(obj.focus)) {
    for (const item of obj.focus.slice(0, 3)) {
      if (!item || typeof item !== 'object') continue;
      const f = item as Record<string, unknown>;
      const skill = strOf(f.skill, 40);
      if (!skill) continue;
      focus.push({ skill, why: strOf(f.why, 400), drill: strOf(f.drill, 200), action: strOf(f.action, 400) });
    }
  }
  const week: CoachPlanWeek[] = [];
  if (Array.isArray(obj.week)) {
    for (const item of obj.week.slice(0, 7)) {
      if (!item || typeof item !== 'object') continue;
      const w = item as Record<string, unknown>;
      const task = strOf(w.task, 300);
      if (!task) continue;
      week.push({ day: strOf(w.day, 40), task });
    }
  }
  const plan: CoachPlan = {
    headline: strOf(obj.headline, 160),
    summary: strOf(obj.summary, 1200),
    focus,
    week,
    metrics: listOf(obj.metrics, 3, 200),
    note: strOf(obj.note, 400),
    model: result.model,
    model_id: result.modelId,
  };
  const createdAt = new Date().toISOString();
  try {
    await client.query(
      `insert into coach_plans (id, tenant_id, user_id, language, plan, model_id, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [crypto.randomUUID(), tenantId, userId, input.language ?? null, JSON.stringify(plan), result.modelId, createdAt],
    );
  } catch {
    // A plan save problem must not hide the plan the agent just built.
  }
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'ai.coach_plan', 'user', $2, $3, $4)`,
    [tenantId, userId, JSON.stringify({ readiness: progress.readiness, sessions: progress.totals.sessions, model_id: result.modelId }), ip ?? null],
  );
  return { ...plan, created_at: createdAt };
}

/** Latest saved coaching plan for one agent, or null when none was built yet. */
export async function latestCoachPlan(client: Db, tenantId: string, userId: string): Promise<CoachPlan | null> {
  const res = await client.query(
    `select plan, model_id, created_at from coach_plans
      where tenant_id = $1 and user_id = $2
      order by created_at desc limit 1`,
    [tenantId, userId],
  );
  const row = res.rows[0] as { plan: string; model_id: string | null; created_at: string } | undefined;
  if (!row) return null;
  try {
    const obj = JSON.parse(row.plan) as Partial<CoachPlan>;
    return {
      headline: typeof obj.headline === 'string' ? obj.headline : '',
      summary: typeof obj.summary === 'string' ? obj.summary : '',
      focus: Array.isArray(obj.focus) ? obj.focus : [],
      week: Array.isArray(obj.week) ? obj.week : [],
      metrics: Array.isArray(obj.metrics) ? obj.metrics : [],
      note: typeof obj.note === 'string' ? obj.note : '',
      model: typeof obj.model === 'string' ? obj.model : '',
      model_id: typeof obj.model_id === 'string' ? obj.model_id : row.model_id ?? '',
      created_at: row.created_at,
    };
  } catch {
    return null;
  }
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

function personaFromDb(raw: string | null): CoachPersona | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    return toPersona(parsed as Record<string, unknown>);
  } catch {
    return null;
  }
}

export async function listCoachScenarios(client: Db, tenantId: string, userId: string): Promise<CoachScenarioPreset[]> {
  const res = await client.query(
    `select s.id, s.name, s.scenario, s.difficulty, s.persona, s.created_at, s.is_shared, u.full_name as owner_name
       from coach_scenarios s
       left join users u on u.id = s.user_id
      where s.tenant_id = $1 and (s.user_id = $2 or s.is_shared = 1)
      order by s.created_at desc limit 100`,
    [tenantId, userId],
  );
  return (
    res.rows as {
      id: string; name: string; scenario: string; difficulty: string | null; persona: string | null; created_at: string;
      is_shared: number | boolean; owner_name: string | null;
    }[]
  ).map((r) => ({
    id: r.id,
    name: r.name,
    scenario: r.scenario,
    difficulty: r.difficulty ?? null,
    persona: personaFromDb(r.persona),
    created_at: r.created_at,
    is_shared: Boolean(r.is_shared),
    owner_name: r.owner_name ?? null,
  }));
}

/** Admin: share a saved scenario with all agents, or stop sharing it. */
export async function setCoachScenarioShared(
  client: Db,
  tenantId: string,
  actorId: string,
  id: string,
  shared: boolean,
  ip?: string | null,
): Promise<{ ok: true; shared: boolean }> {
  const res = await client.query(
    `update coach_scenarios set is_shared = $1, shared_at = $2
      where id = $3 and tenant_id = $4 returning id, name`,
    [shared ? 1 : 0, shared ? new Date().toISOString() : null, id, tenantId],
  );
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Scenario not found.');
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'coach.scenario_shared', 'coach_scenario', $3, $4, $5)`,
    [tenantId, actorId, id, JSON.stringify({ shared, name: (res.rows[0] as { name: string }).name }), ip ?? null],
  );
  return { ok: true, shared };
}

export async function saveCoachScenario(
  client: Db,
  tenantId: string,
  userId: string,
  input: CoachScenarioSaveInput,
  ip?: string | null,
): Promise<CoachScenarioPreset> {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const personaBuilt = input.persona ? toPersona(input.persona as unknown as Record<string, unknown>) : null;
  const hasPersona = personaBuilt !== null && Object.values(personaBuilt).some((v) => v !== '' && v !== null);
  const persona = hasPersona ? personaBuilt : null;
  await client.query(
    `insert into coach_scenarios (id, tenant_id, user_id, name, scenario, difficulty, persona, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, tenantId, userId, input.name, input.scenario, input.difficulty ?? null, persona ? JSON.stringify(persona) : null, createdAt],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'coach.scenario_saved', 'coach_scenario', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ name: input.name, difficulty: input.difficulty ?? null }), ip ?? null],
  );
  return { id, name: input.name, scenario: input.scenario, difficulty: input.difficulty ?? null, persona, created_at: createdAt, is_shared: false, owner_name: null };
}

export async function deleteCoachScenario(
  client: Db,
  tenantId: string,
  userId: string,
  id: string,
  ip?: string | null,
): Promise<{ ok: true }> {
  const res = await client.query(
    `delete from coach_scenarios where id = $1 and tenant_id = $2 and user_id = $3 returning id, name`,
    [id, tenantId, userId],
  );
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Scenario not found.');
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'coach.scenario_deleted', 'coach_scenario', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ name: (res.rows[0] as { name: string }).name }), ip ?? null],
  );
  return { ok: true };
}

// ---------- Objection trainer: interactive drill until proficiency ----------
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

/** One turn of the objection drill. The AI plays the prospect, scores the agent reply and repeats until the pass mark. */
export async function coachObjectionDrill(
  client: Db,
  tenantId: string,
  userId: string,
  input: { key: string; message: string; history?: { role: 'user' | 'assistant'; content: string }[]; model?: string | null },
  override?: CoachConfigOverride,
): Promise<ObjectionDrillResult> {
  const cfg = await loadCoachConfig(client, tenantId, override);
  const objection = cfg.objections.find((o) => o.key === input.key);
  if (!objection) throw new DomainError('not_found', 404, 'Objection not found.');
  const category = cfg.objectionCategories.find((c) => c.key === objection.category)?.name || objection.category;
  const passScore = cfg.objectionPassScore;
  const labeled: ChatMessage[] = (input.history ?? []).slice(-12).map((h) => ({
    role: h.role,
    content: h.role === 'user' ? `AGENT (the insurance agent): ${h.content}` : `PROSPECT (you): ${h.content}`,
  }));
  const systemPrompt = [
    cfg.masterPrompt,
    renderPrompt(cfg.prompts.objection, {
      objection: `${objection.title}: "${objection.text}"`,
      category,
      pass_score: String(passScore),
    }),
  ].join('\n\n');
  const { obj, result } = await chatJson(
    [
      { role: 'system', content: systemPrompt },
      ...labeled,
      { role: 'user', content: `AGENT (the insurance agent): ${input.message}` },
    ],
    { temperature: 0.5, maxTokens: 450, modelId: input.model || cfg.defaultModel || null },
  );
  const score = Math.max(0, Math.min(10, Math.round(Number(obj.score))));
  const safeScore = Number.isFinite(score) ? score : 0;
  const reply = typeof obj.reply === 'string' && obj.reply.trim() ? obj.reply.trim().slice(0, 800) : objection.text;
  const passed = safeScore >= passScore;
  try {
    await client.query(
      `insert into coach_objection_attempts (id, tenant_id, user_id, objection_key, score, passed, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [crypto.randomUUID(), tenantId, userId, objection.key, safeScore, passed ? 1 : 0, new Date().toISOString()],
    );
  } catch {
    // A saved attempt is helpful but not required for the drill to work.
  }
  return {
    reply,
    score: safeScore,
    passed,
    feedback: typeof obj.feedback === 'string' ? obj.feedback.trim().slice(0, 800) : '',
    tip: typeof obj.tip === 'string' ? obj.tip.trim().slice(0, 400) : '',
    pass_score: passScore,
    model: result.model,
    model_id: result.modelId,
  };
}

/** Objections this agent already passed at least once. */
export async function listObjectionProgress(client: Db, tenantId: string, userId: string): Promise<{ passed: string[] }> {
  const res = await client.query(
    'select distinct objection_key from coach_objection_attempts where tenant_id = $1 and user_id = $2 and passed = 1',
    [tenantId, userId],
  );
  return { passed: (res.rows as { objection_key: string }[]).map((r) => r.objection_key) };
}

interface SourceRef {
  document_id: string;
  title: string;
  page?: number | null;
}

/** Study coach: answer questions ONLY from the uploaded life insurance library, with sources. */
export async function studyAnswer(
  client: Db,
  tenantId: string,
  input: AiStudyInput,
  userId: string,
  ip?: string | null,
  override?: CoachConfigOverride,
): Promise<{ answer: string; sources: SourceRef[]; model: string | null; model_id: string | null }> {
  const cfg = await loadCoachConfig(client, tenantId, override);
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
  const library = hits.map((h, i) => `[${i + 1}] ${citeLabel(h)}\n${h.content}`).join('\n\n');
  const history: ChatMessage[] = (input.history ?? []).map((h) => ({ role: h.role, content: h.content }));
  const result = await chat(
    [
      {
        role: 'system',
        content: [cfg.masterPrompt, renderPrompt(cfg.prompts.study, { library })].join('\n\n'),
      },
      ...history,
      { role: 'user', content: input.question },
    ],
    { temperature: 0.2, maxTokens: 700, modelId: input.model || cfg.defaultModel || null },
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
  override?: CoachConfigOverride,
): Promise<{
  cue: string;
  suggest: string;
  objection: string;
  next_question: string;
  why: string;
  sources: SourceRef[];
  model: string;
  model_id: string;
}> {
  const cfg = await loadCoachConfig(client, tenantId, override);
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
        hits.map((h, i) => `[${i + 1}] ${citeLabel(h)}\n${h.content}`).join('\n\n')
      : '';

  const result = await chat(
    [
      {
        role: 'system',
        content: [cfg.masterPrompt, renderPrompt(cfg.prompts.live_copilot, { kb: kbSection })].join('\n\n'),
      },
      { role: 'user', content: `${leadLine}\n\nLIVE TRANSCRIPT (oldest first):\n${transcriptText}` },
    ],
    { temperature: 0.4, maxTokens: 450, modelId: input.model || cfg.defaultModel || null },
  );

  let obj: { cue?: unknown; suggest?: unknown; objection?: unknown; next_question?: unknown; why?: unknown } = {};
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
    cue: textOf(obj.cue, 140),
    suggest,
    objection: textOf(obj.objection, 300),
    next_question: textOf(obj.next_question, 400),
    why: textOf(obj.why, 400),
    sources,
    model: result.model,
    model_id: result.modelId,
  };
}

export interface CarrierOption {
  carrier: string;
  fit: 'strong' | 'possible' | 'check';
  why: string;
  watch_out: string;
  /** Extra guide data from the shared Carrier Match guide (same as the lead tool). */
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
  sources: SourceRef[];
  model: string;
  model_id: string;
  /** Conditions the guide read from the case text and medications. */
  guide_conditions: string[];
  /** Carriers the agency guide ruled out for this case. */
  guide_declined: CaseGuideDecline[];
  guide_skipped: number;
  guide_total: number;
}

// ---------- Case text parsers (feed the shared carrier guide) ----------

function parseHeightText(text: string | null | undefined): { ft: number; inch: number } | null {
  const raw = (text ?? '').trim().toLowerCase();
  if (!raw) return null;
  let totalIn: number | null = null;
  const ftIn = raw.match(/(\d)\s*(?:ft|feet|foot|')\s*(?:(\d{1,2})\s*(?:in|inch|inches|")?)?/);
  if (ftIn) totalIn = Number(ftIn[1]) * 12 + (ftIn[2] ? Number(ftIn[2]) : 0);
  if (totalIn == null) {
    const inches = raw.match(/^(\d{2,3})\s*(?:in|inch|inches|")?$/);
    if (inches) totalIn = Number(inches[1]);
  }
  if (totalIn == null || totalIn < 36 || totalIn > 95) return null;
  const ft = Math.floor(totalIn / 12);
  const inch = totalIn % 12;
  if (ft < 3 || ft > 8 || inch < 0 || inch > 11) return null;
  return { ft, inch };
}

function parseWeightText(text: string | null | undefined): number | null {
  const raw = (text ?? '').trim().toLowerCase();
  if (!raw) return null;
  const m = raw.match(/(\d{2,4})(?:\.\d+)?/);
  if (!m) return null;
  const lb = Math.round(Number(m[1]));
  return lb >= 50 && lb <= 1000 ? lb : null;
}

function parseMoneyText(text: string | null | undefined): number | null {
  const raw = (text ?? '').trim().toLowerCase();
  if (!raw) return null;
  const m = raw.match(/(\d[\d,]*(?:\.\d+)?)\s*(k|thousand)?/);
  if (!m) return null;
  let n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  if (m[2] === 'k' || m[2] === 'thousand') n *= 1000;
  const val = Math.round(n);
  return val > 0 && val <= 10000000 ? val : null;
}

/**
 * Case assistant: a client profile (age, health, state, goal, budget) becomes
 * product-fit guidance and carrier options. Carrier suggestions come ONLY from
 * the knowledge library, so the agent must add carrier underwriting guides there.
 * It never quotes rates, promises approval, or gives medical advice.
 */
export async function caseReview(
  client: Db,
  tenantId: string,
  input: AiCaseInput,
  userId: string,
  ip?: string | null,
): Promise<CaseReview> {
  let leadLine = '';
  if (input.lead_id) {
    const leadRes = await client.query(
      `select p.first_name, p.last_name, p.city, p.state, l.status, l.product_interest
         from leads l join persons p on p.id = l.person_id
        where l.id = $1 and l.tenant_id = $2 limit 1`,
      [input.lead_id, tenantId],
    );
    const l = leadRes.rows[0];
    if (!l) throw new DomainError('not_found', 404, 'Lead not found.');
    leadLine =
      `CRM lead: ${l.first_name} ${l.last_name} (${[l.city, l.state].filter(Boolean).join(', ') || 'location unknown'}). ` +
      `Stage: ${l.status}. Product interest: ${l.product_interest ?? 'unknown'}.`;
  }

  const lines: string[] = [`Age: ${input.age}`];
  if (input.sex) lines.push(`Sex: ${input.sex}`);
  if (input.state) lines.push(`State: ${String(input.state).toUpperCase()}`);
  if (input.tobacco) lines.push(`Tobacco use: ${input.tobacco === 'quit' ? 'quit' : input.tobacco === 'yes' ? 'yes' : 'no'}`);
  if (input.height || input.weight) lines.push(`Height / weight: ${input.height ?? '?'} / ${input.weight ?? '?'}`);
  if (input.product_type) lines.push(`Product the agent is considering: ${input.product_type}`);
  if (input.coverage_amount) lines.push(`Coverage amount wanted: ${input.coverage_amount}`);
  if (input.budget) lines.push(`Monthly budget: ${input.budget}`);
  if (input.health_conditions) lines.push(`Health conditions: ${input.health_conditions}`);
  if (input.medications) lines.push(`Medications: ${input.medications}`);
  if (input.existing_coverage) lines.push(`Existing coverage: ${input.existing_coverage}`);
  if (input.goal) lines.push(`Client goal: ${input.goal}`);
  if (input.notes) lines.push(`Agent notes: ${input.notes}`);
  if (leadLine) lines.push(leadLine);
  const caseText = lines.join('\n');

  // The Coach case review reads the SAME carrier guide as Carrier Match on the lead.
  // The guide decides carrier names, fit and rule reasons; the AI explains them.
  const guideCarriers = await listCarriers(client, tenantId);
  const parsedHeight = parseHeightText(input.height);
  const parsedWeight = parseWeightText(input.weight);
  const parsedCoverage = parseMoneyText(input.coverage_amount);
  const guideConditions = Array.from(new Set([
    ...conditionsFromText(input.health_conditions),
    ...conditionsFromMedications(input.medications),
  ]));
  const guideAnswers: QualifyAnswersInput = {
    age: input.age,
    gender: input.sex ?? null,
    state: input.state ? input.state.toUpperCase() : null,
    product: input.product_type ?? null,
    tobacco: input.tobacco ?? null,
    coverage: parsedCoverage,
    height_ft: parsedHeight ? parsedHeight.ft : null,
    height_in: parsedHeight ? parsedHeight.inch : null,
    weight: parsedHeight && parsedWeight ? parsedWeight : null,
    conditions: guideConditions,
    notes: null,
  };
  const guide = matchCarriers(guideCarriers, guideAnswers);
  const guideLines: string[] = [
    `Carriers in the agency Carrier Match guide: ${guide.total}. Product filter: ${input.product_type ?? 'all products'}.`,
  ];
  if (guide.matches.length > 0) {
    guideLines.push('Guide matches (in best-value order):');
    for (const m of guide.matches) {
      const bits = [
        `${m.name}${m.plan ? ` (${m.plan})` : ''}`,
        `fit: ${m.fit}`,
        m.underwriting === 'guaranteed' ? 'guaranteed issue' : m.underwriting === 'full' ? 'fully underwritten' : 'health questions',
      ];
      if (m.requirements.length > 0) bits.push(`carrier asks for: ${m.requirements.join(', ')}`);
      if (m.monthly_premium != null) bits.push(`monthly premium $${m.monthly_premium.toFixed(2)}`);
      if (m.watch_outs.length > 0) bits.push(`watch-outs: ${m.watch_outs.map(reasonText).join('; ')}`);
      bits.push(m.source_checked_at ? `guide checked ${m.source_checked_at}` : 'guide not checked yet');
      if (m.notes) bits.push(`note: ${m.notes.slice(0, 220)}`);
      guideLines.push(`- ${bits.join(' | ')}`);
    }
  } else {
    guideLines.push('Guide matches: none. No carrier in the agency guide fits this profile.');
  }
  if (guide.declined.length > 0) {
    guideLines.push(`Not eligible in the guide (${guide.declined.length}):`);
    for (const d of guide.declined.slice(0, 12)) {
      guideLines.push(`- ${d.name}${d.plan ? ` (${d.plan})` : ''}: ${d.reasons.map(reasonText).join('; ')}`);
    }
  }
  if (guide.skipped > 0) guideLines.push(`${guide.skipped} carriers skipped: they do not offer this product.`);
  if (guideConditions.length > 0) {
    guideLines.push(`Conditions read from the case: ${guideConditions.map(conditionLabel).join(', ')}.`);
  }
  const guideSection = `\n\nCARRIER GUIDE MATCH (same rules and results as the Carrier Match tool on the lead):\n${guideLines.join('\n')}`;

  const queryA = [
    input.state,
    input.product_type,
    input.health_conditions,
    input.goal,
    'carrier underwriting guidelines eligibility',
  ]
    .filter(Boolean)
    .join(' ');
  const hitsA = await searchKnowledge(client, tenantId, queryA, 4);
  const hitsB = input.health_conditions || input.medications
    ? await searchKnowledge(client, tenantId, `${input.health_conditions ?? ''} ${input.medications ?? ''}`, 4)
    : [];
  const seen = new Set<string>();
  const hits = [...hitsA, ...hitsB].filter((h) => {
    const key = `${h.document_id}:${h.content}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 6);
  const sources = formatSources(hits);
  const kbSection =
    hits.length > 0
      ? '\n\nREFERENCE LIBRARY (use for product facts and client guidance; the CARRIER GUIDE MATCH above is the source for carrier names and fit):\n' +
        hits.map((h, i) => `[${i + 1}] ${citeLabel(h)}\n${h.content}`).join('\n\n')
      : '\n\nREFERENCE LIBRARY: empty for this case. Use only the CARRIER GUIDE MATCH above for carriers.';

  const result = await chat(
    [
      {
        role: 'system',
        content:
          `${BASE_RULES}\n\nYou help a licensed life insurance agent review ONE client case before an application. ` +
          'Use the CARRIER GUIDE MATCH below for carrier names, underwriting rules, state rules and carrier fit. It comes from the same agency Carrier Match guide the lead tool uses, so both tools give the same answers. Use the REFERENCE LIBRARY for product facts. ' +
          'Never invent carrier names, rates, approval odds, medical facts or state rules. ' +
          'Take carrier names and fits ONLY from the guide matches. Never name a carrier that is not in the guide matches list. If the guide match list is empty, return an empty carrier_options list and put the missing information in missing_info. ' +
          'Do not give medical advice and do not diagnose. Never promise approval or a rate: say "could fit" or "check with the carrier". ' +
          'Reply in English unless the client goal or agent notes are clearly in Spanish; then reply in Spanish. ' +
          'Return ONLY a JSON object with this exact shape: ' +
          '{"summary": string, "product_fit": string, "carrier_options": [{"carrier": string, "fit": "strong"|"possible"|"check", "why": string, "watch_out": string}], ' +
          '"health_notes": string[], "missing_info": string[], "next_steps": string[], "compliance_notes": string[]}. ' +
          'product_fit: 2 to 4 sentences that explain which product types fit this goal and why. ' +
          'carrier_options: at most 4 carriers, each from the guide matches list only, with the fit shown in the guide. ' +
          'health_notes: what the client must disclose and what the agent should verify with the carrier (no medical advice). ' +
          'missing_info: facts that would sharpen this case, including guide entries to check or add. ' +
          'next_steps: 3 to 5 concrete actions for the agent. compliance_notes: 1 to 3 short reminders for this case. ' +
          'Use at most 4 short items per list.' +
          guideSection +
          kbSection,
      },
      { role: 'user', content: `CLIENT CASE:\n${caseText}` },
    ],
    { temperature: 0.2, maxTokens: 900, modelId: input.model ?? null },
  );

  let obj: Record<string, unknown> = {};
  const start = result.text.indexOf('{');
  const end = result.text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      obj = JSON.parse(result.text.slice(start, end + 1)) as Record<string, unknown>;
    } catch {
      obj = {};
    }
  }
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const list = (v: unknown, max = 5): string[] =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim().slice(0, 400)).slice(0, max)
      : [];
  const carrierOptions: CarrierOption[] = [];
  if (Array.isArray(obj.carrier_options)) {
    for (const item of obj.carrier_options) {
      if (carrierOptions.length >= 4) break;
      if (!item || typeof item !== 'object') continue;
      const c = item as Record<string, unknown>;
      const carrier = str(c.carrier, 120);
      if (!carrier) continue;
      const fitRaw = str(c.fit, 20).toLowerCase();
      carrierOptions.push({
        carrier,
        fit: fitRaw === 'strong' || fitRaw === 'possible' ? fitRaw : 'check',
        why: str(c.why, 400),
        watch_out: str(c.watch_out ?? c.watchOut, 300),
      });
    }
  }
  const summary = str(obj.summary, 1200) || result.text.trim().slice(0, 1200);

  // Carrier options always come from the shared guide result, so the Case tab and
  // Carrier Match list the same carriers with the same fit. The AI only adds words.
  const guideOptions: CarrierOption[] = guide.matches.slice(0, 4).map((m) => {
    const ai = carrierOptions.find((o) => o.carrier.toLowerCase() === m.name.toLowerCase());
    const watch = m.watch_outs.map(reasonText).join('; ');
    const fallbackWhy = m.fit === 'strong'
      ? 'Fits the agency carrier guide rules.'
      : `Fits the guide, with items to review${watch ? `: ${watch}` : ''}.`;
    const whyWithPremium = m.monthly_premium != null
      ? `${fallbackWhy} Monthly premium $${m.monthly_premium.toFixed(2)} from the rate table.`
      : fallbackWhy;
    return {
      carrier: m.name,
      fit: m.fit,
      why: ai?.why || whyWithPremium,
      watch_out: ai?.watch_out || watch,
      plan: m.plan,
      underwriting: m.underwriting,
      requirements: m.requirements,
      monthly_premium: m.monthly_premium,
      best_value: m.best_value,
      eapp_url: m.eapp_url,
      source_checked_at: m.source_checked_at,
    };
  });

  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'ai.case_reviewed', $3, $4, $5, $6)`,
    [
      tenantId,
      userId,
      input.lead_id ? 'lead' : 'user',
      input.lead_id ?? userId,
      JSON.stringify({
        age: input.age,
        state: input.state ? String(input.state).toUpperCase() : null,
        product_type: input.product_type ?? null,
        carriers: guideOptions.length,
        guide_matches: guide.matches.length,
        guide_declined: guide.declined.length,
        sources: sources.length,
        model_id: result.modelId,
      }),
      ip ?? null,
    ],
  );
  return {
    summary,
    product_fit: str(obj.product_fit, 1500),
    carrier_options: guideOptions,
    health_notes: list(obj.health_notes),
    missing_info: list(obj.missing_info),
    next_steps: list(obj.next_steps),
    compliance_notes: list(obj.compliance_notes, 3),
    sources,
    model: result.model,
    model_id: result.modelId,
    guide_conditions: guideConditions.map(conditionLabel),
    guide_declined: guide.declined.map((d) => ({ name: d.name, plan: d.plan, reasons: d.reasons })),
    guide_skipped: guide.skipped,
    guide_total: guide.total,
  };
}

/** Rewrite or translate a Media Studio script with the configured AI models. */
export async function studioScript(input: MediaScriptAssistInput): Promise<{ text: string; model: string; model_id: string }> {
  const modeRules: Record<MediaScriptAssistInput['mode'], string> = {
    polish: 'Rewrite the script so it sounds natural when spoken aloud. Keep the same meaning and length.',
    shorten: 'Make the script shorter and sharper for spoken delivery. Keep the main point and call to action.',
    expand: 'Add useful detail and a clear call to action. Keep it natural for spoken delivery.',
    translate_es: 'Translate the script into natural, professional Spanish for a United States Hispanic audience.',
    translate_en: 'Translate the script into clear, natural English.',
    hook: 'Rewrite the opening line as a strong hook that earns attention in the first five seconds.',
  };
  const targetLang = input.mode === 'translate_es' ? 'Spanish' : input.mode === 'translate_en' ? 'English' : input.language === 'es' ? 'Spanish' : 'English';
  const system =
    'You are the script writer inside Aqtively Media Studio. Write short, natural spoken scripts for a licensed life insurance agent. ' +
    'Never promise approval, returns or guaranteed rates. Never invent carrier names, numbers or policy terms. ' +
    'Return only the finished script text. Do not add headings, notes, quotes or markdown. ' +
    `Write in ${targetLang}.`;
  const user =
    `Mode: ${modeRules[input.mode]}\nFormat: ${input.format.replace(/_/g, ' ')}\nTone: ${input.tone || 'warm, confident'}\n` +
    `Script:\n${input.text}`;
  const result = await chat(
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { temperature: 0.6, maxTokens: 900 },
  );
  const text = result.text
    .replace(/^```[a-z]*\n?/i, '')
    .replace(/```$/i, '')
    .trim()
    .slice(0, 5000);
  return { text, model: result.model, model_id: result.modelId };
}

/** Draft an advisor brief for a new Business Protection assessment. Returns plain text. */
export async function advisorBrief(input: {
  business_name: string;
  industry?: string | null;
  readiness_score: number;
  readiness_band: string;
  answers: Record<string, unknown>;
  estimates?: unknown[];
  recommended?: string[];
  language?: string | null;
}): Promise<{ brief: string; model: string; model_id: string }> {
  const es = input.language === 'es';
  const result = await chat(
    [
      {
        role: 'system',
        content:
          `${BASE_RULES}\n\nYou write short internal advisor briefs for a licensed life insurance agent. ` +
          'A business owner just completed an online Business Protection assessment. ' +
          'Write 4 short sections with plain headings: Snapshot, Main risks, Questions to ask on the call, Suggested next step. ' +
          'Use only the data given. Do not invent numbers, rates, carriers, laws or policy terms. ' +
          'Say clearly that all estimates come from the owner answers and are not a quote. ' +
          `Write in ${es ? 'Spanish' : 'English'}. Plain text only, no markdown, max 220 words.`,
      },
      {
        role: 'user',
        content: JSON.stringify({
          business: input.business_name,
          industry: input.industry ?? null,
          readiness_score: input.readiness_score,
          readiness_band: input.readiness_band,
          answers: input.answers,
          estimates: input.estimates ?? [],
          recommended_focus: input.recommended ?? [],
        }),
      },
    ],
    { temperature: 0.3, maxTokens: 500 },
  );
  return { brief: result.text, model: result.model, model_id: result.modelId };
}

// ---------- Business Protection step 5: AI Coach business brief ----------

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

/**
 * AI Coach business tab: build an advisor brief from ONE saved business record.
 * Every fact comes from the record, its assessment and its saved matches. All dollar
 * figures are estimates from entered numbers. The CRM never invents a carrier, rate,
 * valuation or requirement.
 */
export async function businessCoachBrief(
  client: Db,
  tenantId: string,
  userId: string,
  input: BusinessCoachInput,
  ip?: string | null,
): Promise<BusinessCoachBrief> {
  const b = await getBusinessDetail(client, tenantId, input.business_id);
  const record = {
    business: {
      name: b.name,
      dba: b.dba,
      entity_type: b.entity_type,
      industry: b.industry,
      city: b.city,
      state: b.state,
      years_open: b.years_open,
      employees: b.employees,
      annual_revenue: b.annual_revenue,
      net_profit: b.net_profit,
      total_debt: b.total_debt,
      business_value: b.business_value,
      valuation_source: b.valuation_source,
      buy_sell_status: b.buy_sell_status,
      stage: b.stage,
      notes: b.notes,
    },
    people: b.people.map((p) => ({
      name: p.name, role: p.role, ownership_pct: p.ownership_pct, is_key_person: p.is_key_person, notes: p.notes,
    })),
    advisors: b.advisors.map((a) => ({ kind: a.kind, name: a.name, firm: a.firm })),
    coverage: b.coverage.map((c) => ({
      subject: c.subject_type === 'person' && c.subject_name ? c.subject_name : 'business',
      carrier: c.carrier, product: c.product, coverage_amount: c.coverage_amount,
      monthly_premium: c.monthly_premium, notes: c.notes,
    })),
    assessment: b.assessment
      ? {
        readiness_score: b.assessment.readiness_score,
        readiness_band: b.assessment.readiness_band,
        source: b.assessment.source,
        answers: b.assessment.answers,
        estimates: b.assessment.results.estimates,
        recommendations: b.assessment.results.recommendations,
        breakdown: b.assessment.results.breakdown,
      }
      : null,
    matches: b.matches.map((m) => ({
      person_name: m.person_name,
      product: m.product,
      chosen_carrier: m.chosen_carrier
        ? { name: m.chosen_carrier.name, plan: m.chosen_carrier.plan, underwriting: m.chosen_carrier.underwriting }
        : null,
      requirements: m.requirements.map((r) => ({
        label: r.label ?? r.requirement_key, status: r.status, notes: r.notes,
      })),
    })),
    documents: b.documents.map((d) => ({ title: d.title, category: d.category, file_name: d.file_name })),
  };

  const { obj, result } = await chatJson(
    [
      {
        role: 'system',
        content:
          `${BASE_RULES}\n\nYou are an elite coach for a licensed life insurance agent working a Business Protection case. ` +
          'Build a short, practical advisor brief from ONLY the business record JSON below. ' +
          'Every dollar figure is an estimate from entered numbers: call it an estimate. Never invent a business value, a premium, a rate, a carrier, a requirement, a tax rule or a legal rule. ' +
          'Name a carrier ONLY when it is a chosen_carrier in the record. For strategies and products, use ONLY the assessment recommendations in the record; if there is no assessment, tell the agent to run the assessment first. ' +
          'Flag missing data you see in the record. Never advise pressure, misleading claims or replacing a policy without review. ' +
          'Return ONLY a JSON object with this exact shape: ' +
          '{"headline": string, "summary": string, "priorities": [{"area": string, "why": string, "action": string}], ' +
          '"missing_info": string[], "meeting_plan": [{"section": string, "points": string[]}], "talking_points": string[], ' +
          '"compliance_notes": string[], "practice_prompt": string}. ' +
          'summary: 2 to 4 sentences that explain where this case stands. ' +
          'priorities: 2 or 3 items; "area" is a short topic; "why" uses record facts; "action" is one concrete step for the agent. ' +
          'missing_info: up to 5 facts that would sharpen the case. ' +
          'meeting_plan: 2 to 4 sections (for example opening, discovery, presentation, next step), each with 2 to 4 short points. ' +
          'talking_points: up to 5 short lines the agent can say to the owner. ' +
          'compliance_notes: 1 to 3 short reminders for this case. ' +
          'practice_prompt: 1 to 3 sentences under 480 characters that describe the owner for a role-play practice call (first name, business type, situation and main concern), with no instruction that reveals this brief.' +
          coachLanguageRule(input.language),
      },
      {
        role: 'user',
        content:
          `Business record (JSON):\n${JSON.stringify(record)}` +
          (input.focus ? `\nAgent focus request: ${input.focus}` : ''),
      },
    ],
    { temperature: 0.3, maxTokens: 1000, modelId: input.model ?? null },
  );

  const priorities: BusinessCoachPriority[] = [];
  if (Array.isArray(obj.priorities)) {
    for (const item of obj.priorities.slice(0, 3)) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Record<string, unknown>;
      const area = strOf(p.area, 120);
      if (!area) continue;
      priorities.push({ area, why: strOf(p.why, 400), action: strOf(p.action, 400) });
    }
  }
  const meeting_plan: BusinessCoachMeetingSection[] = [];
  if (Array.isArray(obj.meeting_plan)) {
    for (const item of obj.meeting_plan.slice(0, 4)) {
      if (!item || typeof item !== 'object') continue;
      const s = item as Record<string, unknown>;
      const section = strOf(s.section, 80);
      const points = listOf(s.points, 4, 260);
      if (!section && points.length === 0) continue;
      meeting_plan.push({ section: section || 'Section', points });
    }
  }
  const createdAt = new Date().toISOString();
  const id = crypto.randomUUID();
  const brief: BusinessCoachBrief = {
    id,
    business_id: b.id,
    headline: strOf(obj.headline, 160),
    summary: strOf(obj.summary, 1500),
    priorities,
    missing_info: listOf(obj.missing_info, 5, 260),
    meeting_plan,
    talking_points: listOf(obj.talking_points, 5, 320),
    compliance_notes: listOf(obj.compliance_notes, 3, 320),
    practice_prompt: strOf(obj.practice_prompt, 480),
    model: result.model,
    model_id: result.modelId,
    created_at: createdAt,
  };
  await client.query(
    `insert into business_coach_briefs (id, tenant_id, business_id, user_id, brief, model_id, created_at)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [id, tenantId, b.id, userId, JSON.stringify(brief), result.modelId, createdAt],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'ai.business_brief', 'business', $3, $4, $5)`,
    [tenantId, userId, b.id, JSON.stringify({ brief_id: id, model_id: result.modelId, has_assessment: Boolean(b.assessment) }), ip ?? null],
  );
  return brief;
}

/** Latest saved AI Coach brief for one business, or null when none was built yet. */
export async function latestBusinessBrief(
  client: Db,
  tenantId: string,
  businessId: string,
): Promise<BusinessCoachBrief | null> {
  const exists = await client.query('select id from businesses where id = $1 and tenant_id = $2 limit 1', [businessId, tenantId]);
  if (!exists.rows[0]) throw new DomainError('not_found', 404, 'Business not found.');
  const res = await client.query(
    `select id, brief, model_id, created_at from business_coach_briefs
      where tenant_id = $1 and business_id = $2
      order by created_at desc, id desc limit 1`,
    [tenantId, businessId],
  );
  const row = res.rows[0] as { id: string; brief: string; model_id: string | null; created_at: string } | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.brief) as Partial<BusinessCoachBrief>;
    return {
      id: row.id,
      business_id: businessId,
      headline: typeof parsed.headline === 'string' ? parsed.headline : '',
      summary: typeof parsed.summary === 'string' ? parsed.summary : '',
      priorities: Array.isArray(parsed.priorities) ? parsed.priorities : [],
      missing_info: Array.isArray(parsed.missing_info) ? parsed.missing_info : [],
      meeting_plan: Array.isArray(parsed.meeting_plan) ? parsed.meeting_plan : [],
      talking_points: Array.isArray(parsed.talking_points) ? parsed.talking_points : [],
      compliance_notes: Array.isArray(parsed.compliance_notes) ? parsed.compliance_notes : [],
      practice_prompt: typeof parsed.practice_prompt === 'string' ? parsed.practice_prompt : '',
      model: typeof parsed.model === 'string' ? parsed.model : '',
      model_id: typeof parsed.model_id === 'string' ? parsed.model_id : row.model_id ?? '',
      created_at: row.created_at,
    };
  } catch {
    return null;
  }
}

/** Generic text draft for other modules (reviews, social posts, receptionist). */
export async function aiDraft(
  system: string,
  user: string,
  modelId?: string | null,
): Promise<{ text: string; model: string; model_id: string }> {
  const result = await chat(
    [
      { role: 'system', content: `${BASE_RULES}\n\n${system}` },
      { role: 'user', content: user },
    ],
    { temperature: 0.4, maxTokens: 800, modelId: modelId ?? null },
  );
  return { text: result.text, model: result.model, model_id: result.modelId };
}

/** Generic JSON draft for other modules (workflow builder, social content plan). */
export async function aiDraftJson(
  system: string,
  user: string,
  modelId?: string | null,
): Promise<{ obj: Record<string, unknown>; model: string; model_id: string }> {
  const { obj, result } = await chatJson(
    [
      { role: 'system', content: `${BASE_RULES}\n\n${system}` },
      { role: 'user', content: user },
    ],
    { temperature: 0.2, modelId: modelId ?? null },
  );
  return { obj, model: result.model, model_id: result.modelId };
}
