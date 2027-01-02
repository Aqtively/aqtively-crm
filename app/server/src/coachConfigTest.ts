import type { Db } from './db.js';
import { DomainError } from './errors.js';
import {
  coachGenerateScenario, coachLineFeedback, coachObjectionDrill, coachPlan, coachReply, liveSuggest, scanCompliance, scoreCall, studyAnswer,
} from './ai.js';
import {
  COACH_PROMPT_KEYS, loadCoachConfig, validateConfigItem,
  type CoachConfigKind, type CoachConfigOverride, type CoachRuntimeConfig,
} from './coachConfig.js';
import type { CoachConfigTestInput } from './schemas.js';

/**
 * Sandbox test for a draft configuration. Runs the real AI path with the draft
 * values overlaid on the published config. Nothing is published, and no agent
 * session, score or certification is saved.
 */
export async function testCoachConfig(
  client: Db,
  tenantId: string,
  input: CoachConfigTestInput,
  userId: string,
  ip?: string | null,
): Promise<{ kind: CoachConfigKind; item_key: string; result: Record<string, unknown>; model: string | null; note: string }> {
  const kind = input.kind;
  const key = input.item_key;
  // Validate with the same rules as a draft save, using the live item as the base.
  const itemRes = await client.query(
    'select title, body, meta from coach_config_items where tenant_id = $1 and kind = $2 and item_key = $3 limit 1',
    [tenantId, kind, key],
  );
  const item = itemRes.rows[0] as { title: string; body: string; meta: unknown } | undefined;
  let existing: { title: string; body: string; meta: Record<string, unknown> } | null = null;
  if (item) {
    let meta: Record<string, unknown> = {};
    try {
      meta = typeof item.meta === 'string' ? (JSON.parse(item.meta) as Record<string, unknown>) : ((item.meta as Record<string, unknown>) ?? {});
    } catch {
      meta = {};
    }
    existing = { title: item.title, body: item.body, meta };
  }
  const clean = validateConfigItem(kind, key, { title: input.title, body: input.body, meta: input.meta }, existing);
  const override: CoachConfigOverride = {
    kind,
    item_key: key,
    title: clean.title,
    body: clean.body,
    meta: clean.meta,
  };
  const sample = (input.sample ?? '').trim();
  const cfg = await loadCoachConfig(client, tenantId, override);

  if (kind === 'script') {
    return { kind, item_key: key, result: { preview: clean.body }, model: null, note: 'Scripts are plain text. No AI call was made.' };
  }
  if (kind === 'setting') {
    return {
      kind,
      item_key: key,
      result: key === 'objection' ? { pass_score: clean.meta.pass_score } : { default_model: (clean.meta.default_model as string) || null },
      model: null,
      note: 'Saved settings apply after publish.',
    };
  }
  if (kind === 'objection_category') {
    return { kind, item_key: key, result: { name: clean.title, description: clean.body }, model: null, note: 'Categories are plain labels. No AI call was made.' };
  }
  if (kind === 'objection') {
    return { kind, item_key: key, result: { title: clean.title, objection: clean.body, ...clean.meta }, model: null, note: 'Preview only. The drill uses the published objection after publish.' };
  }
  if (kind === 'compliance_rule') {
    const flags = scanCompliance(sample || 'You are guaranteed approval today and the payout is tax-free.', cfg.complianceRules);
    const rule = cfg.complianceRules.find((r) => r.key === key);
    return {
      kind,
      item_key: key,
      result: { pattern_valid: Boolean(rule?.re), flags, sample_used: sample || 'You are guaranteed approval today and the payout is tax-free.' },
      model: null,
      note: 'Tested with the built-in phrase check. No AI call was made.',
    };
  }
  if (kind === 'scenario') {
    const res = await coachReply(
      client,
      tenantId,
      {
        scenario: key,
        difficulty: 'normal',
        message: sample || 'Hello, this is Walter from Aqtively Life. Is now a good time?',
        history: [],
        model: input.model ?? null,
      },
      override,
    );
    return {
      kind,
      item_key: key,
      result: { prospect_reply: res.reply, scenario_text: clean.body },
      model: res.model,
      note: 'The prospect answered using the draft scenario. Nothing was saved.',
    };
  }
  if (kind === 'rubric') {
    const transcript =
      sample ||
      'Agent: Hi, this is Walter from Aqtively. Prospect: I need help with funeral costs for my family. Agent: Can I ask what monthly amount feels comfortable?';
    const res = await scoreCall(
      {
        scenario: null,
        custom_scenario: null,
        difficulty: 'normal',
        source: 'transcript',
        transcript,
        model: input.model ?? null,
      },
      client,
      tenantId,
      undefined,
      undefined,
      override,
    );
    return {
      kind,
      item_key: key,
      result: {
        score: res.score,
        rubric: res.rubric,
        summary: res.summary,
        compliance_flags: res.compliance_flags,
        better_response: res.better_response,
        categories_used: clean.meta.categories,
      },
      model: res.model,
      note: 'Scored a sample transcript with the draft rubric. No session was saved.',
    };
  }
  // prompt modules
  if (!(COACH_PROMPT_KEYS as readonly string[]).includes(key)) {
    throw new DomainError('validation_error', 422, 'That prompt key is not a coach module.');
  }
  const out = await runPromptModule(client, tenantId, cfg, key, override, input, sample, userId, ip);
  return out;
}

async function runPromptModule(
  client: Db,
  tenantId: string,
  cfg: CoachRuntimeConfig,
  key: string,
  override: CoachConfigOverride,
  input: CoachConfigTestInput,
  sample: string,
  userId: string,
  ip?: string | null,
): Promise<{ kind: CoachConfigKind; item_key: string; result: Record<string, unknown>; model: string | null; note: string }> {
  const model = input.model ?? null;
  if (key === 'roleplay' || key === 'master') {
    const scenarioKey = cfg.scenarios[0]?.key ?? 'cold_call';
    const res = await coachReply(
      client,
      tenantId,
      {
        scenario: scenarioKey,
        difficulty: 'normal',
        message: sample || 'Hello, this is Walter from Aqtively Life. Is now a good time?',
        history: [],
        model,
      },
      override,
    );
    return {
      kind: 'prompt',
      item_key: key,
      result: { prospect_reply: res.reply, scenario_used: scenarioKey },
      model: res.model,
      note: 'Tested as one role-play turn with the draft instructions. Nothing was saved.',
    };
  }
  if (key === 'scoring') {
    const transcript =
      sample ||
      'Agent: Hi, this is Walter from Aqtively. Prospect: I need help with funeral costs for my family. Agent: Can I ask what monthly amount feels comfortable?';
    const res = await scoreCall(
      {
        scenario: null,
        custom_scenario: null,
        difficulty: 'normal',
        source: 'transcript',
        transcript,
        model,
      },
      client,
      tenantId,
      undefined,
      undefined,
      override,
    );
    return {
      kind: 'prompt',
      item_key: key,
      result: {
        score: res.score, rubric: res.rubric, summary: res.summary, compliance_flags: res.compliance_flags, better_response: res.better_response,
      },
      model: res.model,
      note: 'Scored a sample transcript with the draft prompt. No session was saved.',
    };
  }
  if (key === 'line_coach') {
    const res = await coachLineFeedback(
      {
        line: sample || 'You are guaranteed approval today. What do you think?',
        context: 'The prospect asked how approval works.',
        scenario: null,
        custom_scenario: null,
        language: 'en',
        model,
      },
      cfg,
    );
    return {
      kind: 'prompt',
      item_key: key,
      result: {
        score: res.score, verdict: res.verdict, strengths: res.strengths, fixes: res.fixes, stronger_lines: res.stronger_lines, why: res.why,
      },
      model: res.model,
      note: 'Graded a sample line with the draft prompt.',
    };
  }
  if (key === 'plan') {
    const res = await coachPlan(client, tenantId, userId, { focus: sample || null, language: 'en', model }, ip, override);
    return {
      kind: 'prompt',
      item_key: key,
      result: { headline: res.headline, summary: res.summary, focus: res.focus, week: res.week },
      model: res.model,
      note: 'The test plan is saved in your own plan history.',
    };
  }
  if (key === 'scenario_builder') {
    const res = await coachGenerateScenario(
      {
        idea: sample || 'A small business owner with two partners who wants key person coverage',
        difficulty: 'normal',
        product: 'key_person',
        language: 'en',
        model,
      },
      client,
      tenantId,
      userId,
      ip,
      override,
    );
    return {
      kind: 'prompt',
      item_key: key,
      result: { persona: res.persona, summary: res.summary },
      model: res.model,
      note: 'Built one sample prospect with the draft prompt.',
    };
  }
  if (key === 'study') {
    const res = await studyAnswer(
      client,
      tenantId,
      { question: sample || 'What is final expense insurance?', history: [], model },
      userId,
      ip,
      override,
    );
    return {
      kind: 'prompt',
      item_key: key,
      result: { answer: res.answer, sources: res.sources },
      model: res.model ?? res.model_id,
      note: 'Answered from the knowledge library with the draft prompt.',
    };
  }
  if (key === 'objection') {
    const first = cfg.objections[0];
    if (!first) throw new DomainError('validation_error', 422, 'Add an objection first.');
    const res = await coachObjectionDrill(
      client,
      tenantId,
      userId,
      { key: first.key, message: sample || 'That is a fair concern. Can I ask what monthly amount would feel comfortable?', history: [], model },
      override,
    );
    return {
      kind: 'prompt',
      item_key: key,
      result: { reply: res.reply, score: res.score, passed: res.passed, feedback: res.feedback, tip: res.tip, pass_score: res.pass_score },
      model: res.model,
      note: 'Tested one drill turn with the draft prompt. It counts as a drill attempt in your history.',
    };
  }
  // live_copilot
  const res = await liveSuggest(
    client,
    tenantId,
    {
      lead_id: null,
      transcript: [
        { speaker: 'agent', text: 'This is Walter from Aqtively Life.' },
        { speaker: 'client', text: sample || 'I already have life insurance through my job.' },
      ],
      model,
    },
    userId,
    ip,
    override,
  );
  return {
    kind: 'prompt',
    item_key: key,
    result: { cue: res.cue, suggest: res.suggest, objection: res.objection, next_question: res.next_question, why: res.why },
    model: res.model,
    note: 'Suggested a next line for a sample live transcript with the draft prompt.',
  };
}
