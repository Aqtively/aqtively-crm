import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  api,
  type AiStatus,
  type PublishedScenario,
  type Business,
  type BusinessCoachBrief,
  type CallLeadItem,
  type CallScore,
  type CaseReview,
  type CoachCertification,
  type CoachGateStatus,
  type CoachLineFeedback,
  type CoachObjection,
  type CoachObjectionsResponse,
  type CoachPersona,
  type CoachPlan,
  type CoachProgress,
  type CoachScenarioPreset,
  type CoachScorecards,
  type CoachSessionDetail,
  type CoachTask,
  type CoachTeamDetail,
  type CoachTeamMember,
  type KbConflict,
  type KbDocument,
  type KbSource,
  type LiveSuggestion,
  type QuickSpeechResult,
  type SpeechStatus,
} from '../api';
import { useI18n } from '../i18nContext';
import { reasonLabel } from '../components/CarrierMatchApp';
import { getAiModel, setAiModel } from '../aiModel';
import {
  getStoredVoice,
  getVoiceSourcePref,
  listVoices,
  pickVoice as pickHumanVoice,
  storeVoice,
  storeVoiceSourcePref,
  type VoiceSource,
} from '../voice';
import { ModelSelect } from '../ModelSelect';
import { Icon } from '../components/Icon';
import { Hint } from '../components/Hint';
import { ControlCenterPanel, ScriptsPanel } from '../components/CoachControl';

const EMPTY_STATUS: AiStatus = { configured: false, model: null, models: [], free_count: 0, providers: [] };

const SCENARIOS = [
  'final_expense',
  'term_life',
  'mortgage_protection',
  'objection_price',
  'objection_no_need',
  'cold_call',
  'appointment_setter',
  'policy_review',
  'term_vs_whole',
  'iul_cash_value',
  'retirement_annuity',
  'referral_ask',
  'health_hesitation',
  'follow_up',
  'objection_spouse',
  'objection_trust',
  'objection_timing',
  'objection_group_coverage',
  'death_claim_service',
  'beneficiary_change',
  'lapse_prevention',
  'cash_value_loan',
  'disability_income',
  'business_owner_protection',
  'single_parent',
  'aging_parent_policy',
  'annuity_vs_cd',
  'declined_before',
] as const;
type Scenario = string;

type ScenarioCategory = 'sales' | 'objections' | 'service';
const SCENARIO_CATEGORY: Record<string, ScenarioCategory> = {
  final_expense: 'sales',
  term_life: 'sales',
  mortgage_protection: 'sales',
  objection_price: 'objections',
  objection_no_need: 'objections',
  cold_call: 'sales',
  appointment_setter: 'sales',
  policy_review: 'sales',
  term_vs_whole: 'sales',
  iul_cash_value: 'sales',
  retirement_annuity: 'sales',
  referral_ask: 'sales',
  health_hesitation: 'sales',
  follow_up: 'sales',
  objection_spouse: 'objections',
  objection_trust: 'objections',
  objection_timing: 'objections',
  objection_group_coverage: 'objections',
  death_claim_service: 'service',
  beneficiary_change: 'service',
  lapse_prevention: 'service',
  cash_value_loan: 'service',
  disability_income: 'sales',
  business_owner_protection: 'sales',
  single_parent: 'sales',
  aging_parent_policy: 'sales',
  annuity_vs_cd: 'sales',
  declined_before: 'sales',
};

type ScenarioChoice = { key: string; label: string; category: string };

function defaultScenarioChoices(): ScenarioChoice[] {
  return SCENARIOS.map((s) => ({ key: s, label: '', category: SCENARIO_CATEGORY[s] ?? 'sales' }));
}

function scenarioLabel(s: ScenarioChoice, t: (key: string) => string): string {
  return s.label || (s.key in SCENARIO_CATEGORY ? t(`coach.scenario.${s.key}`) : s.key);
}

/** Published scenarios from the control center, or null while loading / when unavailable. */
function usePublishedScenarios(): PublishedScenario[] | null {
  const [list, setList] = useState<PublishedScenario[] | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .coachPublishedScenarios()
      .then((r) => {
        if (alive) setList(r.scenarios);
      })
      .catch(() => {
        if (alive) setList(null);
      });
    return () => {
      alive = false;
    };
  }, []);
  return list;
}

const SKILL_KEYS = ['opening', 'discovery', 'accuracy', 'objections', 'compliance', 'next_step'] as const;

const PRODUCTS = [
  'final_expense',
  'term_life',
  'iul',
  'whole_life',
  'living_benefits',
  'mortgage_protection',
  'business_protection',
  'key_person',
  'buy_sell',
  'annuity',
  'will_trust',
  'other',
] as const;

const DIFFICULTIES = ['easy', 'normal', 'hard', 'expert'] as const;
type Difficulty = (typeof DIFFICULTIES)[number];

type Turn = { role: 'user' | 'assistant'; content: string; model?: string };
type LivePhase = 'idle' | 'listening' | 'thinking' | 'speaking';
type LiveConfig = { scenario: Scenario | null; custom_scenario: string | null; difficulty: Difficulty; model: string | null };

// Minimal web speech recognition types (Chrome / Edge) for voice input in the Studio.
interface SpeechResultLike {
  0: { transcript: string };
  isFinal: boolean;
  length: number;
}
interface SpeechEventLike {
  results: { length: number; [index: number]: SpeechResultLike };
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: SpeechEventLike) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onend: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function scoreColor(n: number): string {
  if (n >= 80) return '#2e7d4f';
  if (n >= 60) return '#b07d1a';
  return '#b23b3b';
}

function skillLabel(key: string, t: (k: string) => string): string {
  return (SKILL_KEYS as readonly string[]).includes(key) ? t(`coach.skill.${key}`) : key;
}

function formatDueDate(iso: string | null): string {
  return iso ? String(iso).slice(0, 10) : '—';
}

function taskStatusLabel(task: CoachTask, t: (k: string) => string): string {
  if (task.status === 'done') return t('tasks.status.done');
  if (task.status === 'dismissed') return t('tasks.status.dismissed');
  return task.overdue ? t('tasks.status.overdue') : t('tasks.status.open');
}

function taskStatusClass(task: CoachTask): string {
  if (task.status === 'done') return 'good';
  if (task.status === 'open' && !task.overdue) return 'mid';
  return 'low';
}

interface DeliveryStats {
  talkPct: number;
  fillers: number;
  avgWords: number;
}

const FILLER_RE = /\b(um+|uh+|like|you know|basically|actually|literally|sort of|kind of|i mean)\b/gi;

/** Simple delivery numbers from the role-play transcript: talk share, filler words and turn length. */
function deliveryStats(turns: Turn[]): DeliveryStats | null {
  const words = (s: string) => (s.match(/\b[\w']+\b/g) ?? []).length;
  const agentTurns = turns.filter((x) => x.role === 'user').map((x) => x.content.trim()).filter(Boolean);
  if (agentTurns.length === 0) return null;
  const agentWords = agentTurns.reduce((n, s) => n + words(s), 0);
  const totalWords = turns.reduce((n, x) => n + words(x.content), 0);
  if (agentWords === 0 || totalWords === 0) return null;
  const fillers = (agentTurns.join(' ').match(FILLER_RE) ?? []).length;
  return {
    talkPct: Math.round((agentWords / totalWords) * 100),
    fillers,
    avgWords: Math.round(agentWords / agentTurns.length),
  };
}

function ScorePanel({
  score,
  onPractice,
  delivery,
}: {
  score: CallScore;
  onPractice?: (scenario: string) => void;
  delivery?: DeliveryStats | null;
}) {
  const { t } = useI18n();
  const rubric = score.rubric ?? [];
  const flags = score.compliance_flags ?? [];
  const missed = score.missed_opportunities ?? [];
  const sources = score.sources ?? [];
  const drillScenario = score.next_scenario && (SCENARIOS as readonly string[]).includes(score.next_scenario)
    ? score.next_scenario
    : null;
  return (
    <div className="scorepanel">
      <div className="scorehead">
        <div className="scorenum">{score.score}</div>
        <div>
          <div className="k" style={{ fontSize: 11, letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--muted)', fontWeight: 700 }}>
            {t('coach.result')}
          </div>
          <p style={{ margin: '3px 0 0', fontSize: 13 }}>{score.summary}</p>
        </div>
      </div>

      {(score.certifications_earned ?? []).length > 0 && (
        <div className="coach-cert-earned">
          <b>{t('coach.cert.earned')}:</b> {(score.certifications_earned ?? []).map((s) => skillLabel(s, t)).join(' · ')}
        </div>
      )}

      {delivery && (
        <>
          <div className="section-title">{t('coach.delivery')}</div>
          <div className="coach-delivery">
            <div><span className="helper">{t('coach.talkRatio')}</span><b>{delivery.talkPct}%</b></div>
            <div><span className="helper">{t('coach.fillers')}</span><b>{delivery.fillers}</b></div>
            <div><span className="helper">{t('coach.avgTurn')}</span><b>{delivery.avgWords}</b></div>
          </div>
        </>
      )}

      {rubric.length > 0 && (
        <>
          <div className="section-title">{t('coach.rubric')}</div>
          <div className="stack" style={{ gap: 8 }}>
            {rubric.map((r) => (
              <div key={r.key}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600, marginBottom: 3 }}>
                  <span>{t(`coach.skill.${r.key}`)}</span>
                  <span>{r.score}/10</span>
                </div>
                <div className="skillbar">
                  <i style={{ width: `${Math.max(0, Math.min(10, r.score)) * 10}%`, background: scoreColor(r.score * 10) }} />
                </div>
                {r.note && <p className="helper" style={{ margin: '3px 0 0' }}>{r.note}</p>}
              </div>
            ))}
          </div>
        </>
      )}

      <div className="section-title">{t('coach.complianceFlags')}</div>
      {flags.length === 0 ? (
        <p className="helper" style={{ margin: 0 }}>{t('coach.complianceClear')}</p>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {flags.map((f, i) => (
            <div key={i} className={`flagbox ${f.severity}`}>
              <b>{f.severity === 'high' ? t('coach.flagHigh') : t('coach.flagMedium')}:</b> {f.issue}
              {f.human_review && <span className="badge mid" style={{ marginLeft: 6 }}>{t('coach.humanReview')}</span>}
              {f.fix && <div className="helper" style={{ marginTop: 3 }}>{f.fix}</div>}
              {f.source && <div className="helper" style={{ marginTop: 2 }}>{t('coach.ruleSource', { source: f.source })}</div>}
            </div>
          ))}
        </div>
      )}

      {score.strengths.length > 0 && (
        <>
          <div className="section-title">{t('coach.strengths')}</div>
          <ul className="steps">
            {score.strengths.map((s, i) => <li key={i}>{s}</li>)}
          </ul>
        </>
      )}
      {score.improvements.length > 0 && (
        <>
          <div className="section-title">{t('coach.improvements')}</div>
          <ul className="steps">
            {score.improvements.map((s, i) => <li key={i}>{s}</li>)}
          </ul>
        </>
      )}
      {missed.length > 0 && (
        <>
          <div className="section-title">{t('coach.missed')}</div>
          <ul className="steps">
            {missed.map((s, i) => <li key={i}>{s}</li>)}
          </ul>
        </>
      )}
      {(score.missed_questions ?? []).length > 0 && (
        <>
          <div className="section-title">{t('coach.missedQuestions')}</div>
          <ul className="steps">
            {(score.missed_questions ?? []).map((s, i) => <li key={i}>{s}</li>)}
          </ul>
        </>
      )}
      {(score.wrong_statements ?? []).length > 0 && (
        <>
          <div className="section-title">{t('coach.wrongStatements')}</div>
          <ul className="steps">
            {(score.wrong_statements ?? []).map((s, i) => <li key={i}>{s}</li>)}
          </ul>
        </>
      )}
      {score.closing_effectiveness && (
        <>
          <div className="section-title">{t('coach.closing')}</div>
          <p style={{ margin: 0, fontSize: 13 }}>{score.closing_effectiveness}</p>
        </>
      )}
      {(score.exercises ?? []).length > 0 && (
        <>
          <div className="section-title">{t('coach.exercises')}</div>
          <ol className="steps">
            {(score.exercises ?? []).map((s, i) => <li key={i}>{s}</li>)}
          </ol>
        </>
      )}
      {score.better_response && (
        <>
          <div className="section-title">{t('coach.betterResponse')}</div>
          <div className="scorepanel" style={{ background: 'var(--soft)', borderStyle: 'dashed' }}>
            <p style={{ margin: 0, fontSize: 13 }}>{score.better_response}</p>
          </div>
        </>
      )}

      {(drillScenario || score.next_drill) && (
        <>
          <div className="section-title">{t('coach.nextDrill')}</div>
          {score.next_drill && <p style={{ margin: '0 0 8px', fontSize: 13 }}>{score.next_drill}</p>}
          {drillScenario && onPractice && (
            <button type="button" className="btn sm" onClick={() => onPractice(drillScenario)}>
              {t('coach.practiceNext')}: {t(`coach.scenario.${drillScenario}`)}
            </button>
          )}
        </>
      )}

      {sources.length > 0 && (
        <>
          <div className="section-title">{t('coach.sources')}</div>
          <p className="helper" style={{ margin: 0 }}>{sources.map((s) => s.title).join(' · ')}</p>
        </>
      )}
      {score.model && <p className="helper" style={{ marginTop: 10 }}>{t('ai.via', { model: score.model })}</p>}
      <p className="helper" style={{ marginTop: 10 }}>{t('coach.scoreHint')}</p>
    </div>
  );
}

function ProgressPanel({ onPractice, modelChoice, langCode }: { onPractice: (scenario: string) => void; modelChoice: string; langCode: 'en' | 'es' }) {
  const { t } = useI18n();
  const [data, setData] = useState<CoachProgress | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  // AI coaching plan
  const [focus, setFocus] = useState('');
  const [plan, setPlan] = useState<CoachPlan | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState(false);

  // Skill certifications
  const [certs, setCerts] = useState<CoachCertification[]>([]);

  // Saved call review
  const [session, setSession] = useState<CoachSessionDetail | null>(null);
  const [sessionBusy, setSessionBusy] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.coachProgress());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
    // The latest saved coaching plan and skill certifications survive a reload or tab switch.
    api.coachPlanLatest().then((r) => setPlan(r.plan)).catch(() => undefined);
    api.coachCertifications().then((r) => setCerts(r.certifications)).catch(() => undefined);
  }, []);

  async function openSession(id: string) {
    if (sessionBusy) return;
    setSessionError(false);
    setSessionBusy(id);
    try {
      const res = await api.coachSession(id);
      setSession(res.session);
    } catch {
      setSessionError(true);
    } finally {
      setSessionBusy(null);
    }
  }

  useEffect(() => {
    void load();
  }, [load]);

  async function buildPlan() {
    if (planBusy) return;
    setPlanError(false);
    setPlanBusy(true);
    try {
      const res = await api.coachPlan({ focus: focus.trim() || null, language: langCode, model: modelChoice || null });
      setPlan(res);
    } catch {
      setPlanError(true);
    } finally {
      setPlanBusy(false);
    }
  }

  if (loading && !data) return <div className="panelpad"><p className="helper">{t('common.loading')}</p></div>;
  if (error && !data) {
    return (
      <div className="panelpad">
        <div className="form-error">{t('progress.loadError')}</div>
      </div>
    );
  }
  if (!data) return null;

  const { totals, skills, readiness, drills, recent, trend } = data;
  const readinessClass = readiness === 'ready' ? 'good' : readiness === 'developing' ? 'mid' : 'low';
  const readinessLabel = readiness === 'ready' ? t('progress.ready') : readiness === 'developing' ? t('progress.developing') : t('progress.notReady');
  const maxTrend = Math.max(100, ...trend.map((s) => s.score));

  return (
    <div className="panelpad">
      <div className="coachbar" style={{ marginBottom: 12 }}>
        <div>
          <div className="helper" style={{ margin: 0 }}>{t('progress.readiness')}</div>
          <span className={`badge ${readinessClass}`}>{readinessLabel}</span>
          <p className="helper" style={{ margin: '6px 0 0', maxWidth: 520 }}>{t('progress.readinessHint')}</p>
        </div>
        <button type="button" className="btn sm" onClick={() => void load()} disabled={loading}>
          {t('progress.refresh')}
        </button>
      </div>
      {error && <div className="form-error" style={{ marginBottom: 10 }}>{t('progress.loadError')}</div>}

      <div className="coach-card" style={{ marginBottom: 14 }}>
        <h4>{t('plan.title')}</h4>
        <p className="helper" style={{ margin: '0 0 8px' }}>{t('plan.hint')}</p>
        <div className="field" style={{ marginBottom: 8 }}>
          <label htmlFor="plan-focus">{t('plan.focusLabel')}</label>
          <input
            id="plan-focus"
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            placeholder={t('plan.focusPh')}
            maxLength={300}
          />
        </div>
        {planError && <div className="form-error" style={{ marginBottom: 8 }}>{t('plan.error')}</div>}
        <button type="button" className="btn primary sm" onClick={() => void buildPlan()} disabled={planBusy}>
          {planBusy ? t('plan.busy') : t('plan.btn')}
        </button>
        {plan && (
          <div style={{ marginTop: 12 }}>
            {plan.created_at && (
              <p className="helper" style={{ margin: '0 0 4px' }}>
                {t('plan.saved')} · {String(plan.created_at).slice(0, 10)}
              </p>
            )}
            {plan.headline && <p className="coach-cue" style={{ marginBottom: 4 }}>{plan.headline}</p>}
            {plan.summary && <p style={{ margin: '0 0 8px', fontSize: 13 }}>{plan.summary}</p>}
            {plan.focus.length > 0 && (
              <>
                <div className="section-title">{t('plan.focus')}</div>
                <div className="stack" style={{ gap: 8 }}>
                  {plan.focus.map((f, i) => (
                    <div key={i} className="scorepanel" style={{ background: 'var(--soft)' }}>
                      <b style={{ fontSize: 13 }}>{skillLabel(f.skill, t)}</b>
                      {f.why && <p style={{ margin: '4px 0 0', fontSize: 12.5 }}>{f.why}</p>}
                      {f.drill && <p className="helper" style={{ margin: '4px 0 0' }}>{t('plan.drill')}: {f.drill}</p>}
                      {f.action && (
                        <p style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                          <b>{t('plan.action')}:</b> {f.action}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
            {plan.week.length > 0 && (
              <>
                <div className="section-title">{t('plan.week')}</div>
                <ul className="steps">
                  {plan.week.map((w, i) => (
                    <li key={i}>
                      {w.day && <b>{w.day}: </b>}
                      {w.task}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {plan.metrics.length > 0 && (
              <>
                <div className="section-title">{t('plan.metrics')}</div>
                <ul className="steps">
                  {plan.metrics.map((m, i) => <li key={i}>{m}</li>)}
                </ul>
              </>
            )}
            {plan.note && <p className="helper" style={{ margin: '8px 0 0' }}>{plan.note}</p>}
            {plan.model && <p className="helper" style={{ margin: '6px 0 0' }}>{t('ai.via', { model: plan.model })}</p>}
          </div>
        )}
      </div>

      {data.week && (
        <>
          <div className="section-title">{t('week.title')}</div>
          <div className="statgrid" style={{ marginBottom: 14 }}>
            <div className="statbox"><span className="helper">{t('week.sessions')}</span><b>{data.week.sessions}</b></div>
            <div className="statbox">
              <span className="helper">{t('week.avg')}</span>
              <b>
                {data.week.avg_score ?? '—'}
                {data.week.avg_delta !== null && data.week.avg_delta !== 0 && (
                  <small className={data.week.avg_delta > 0 ? 'delta up' : 'delta down'}>
                    {' '}{data.week.avg_delta > 0 ? '+' : ''}{data.week.avg_delta}
                  </small>
                )}
              </b>
            </div>
            <div className="statbox"><span className="helper">{t('week.certs')}</span><b>{data.week.certifications_earned}</b></div>
            <div className="statbox">
              <span className="helper">{t('week.tasks')}</span>
              <b>
                {data.week.tasks_open}
                {data.week.tasks_overdue > 0 && <small className="delta down"> {t('week.overdueN', { n: data.week.tasks_overdue })}</small>}
              </b>
            </div>
          </div>
        </>
      )}

      {totals.sessions === 0 ? (
        <p className="helper">{t('progress.empty')}</p>
      ) : (
        <>
          <div className="statgrid">
            <div className="statbox"><span className="helper">{t('progress.sessions')}</span><b>{totals.sessions}</b></div>
            <div className="statbox"><span className="helper">{t('progress.avg')}</span><b>{totals.avg_score ?? '—'}</b></div>
            <div className="statbox"><span className="helper">{t('progress.best')}</span><b>{totals.best_score ?? '—'}</b></div>
            <div className="statbox"><span className="helper">{t('progress.streak')}</span><b>{totals.streak_days}</b></div>
          </div>

          {trend.length > 1 && (
            <>
              <div className="section-title">{t('progress.trend')}</div>
              <div className="trendrow">
                {trend.map((s) => (
                  <div key={s.id} className="trendcol" title={`${s.score}`}>
                    <div
                      className="trendbar"
                      style={{ height: `${Math.max(6, (s.score / maxTrend) * 64)}px`, background: scoreColor(s.score) }}
                    />
                    <small>{s.score}</small>
                  </div>
                ))}
              </div>
            </>
          )}

          <div className="section-title">{t('progress.skills')}</div>
          {skills.every((s) => s.count === 0) ? (
            <p className="helper">{t('progress.noSkills')}</p>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {skills.map((s) => (
                <div key={s.key}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600, marginBottom: 3 }}>
                    <span>{t(`coach.skill.${s.key}`)}</span>
                    <span>{s.avg !== null ? `${s.avg}/10` : '—'}</span>
                  </div>
                  <div className="skillbar">
                    <i style={{ width: `${s.avg !== null ? Math.max(0, Math.min(10, s.avg)) * 10 : 0}%`, background: scoreColor((s.avg ?? 0) * 10) }} />
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="section-title">{t('coach.cert.title')}</div>
          <p className="helper" style={{ margin: '0 0 8px' }}>{t('coach.cert.hint', { skill: 8, overall: 75 })}</p>
          <div className="coach-certs">
            {certs.map((c) => (
              <div key={c.skill} className={`coach-cert${c.certified ? ' on' : ''}`}>
                <div className="coach-cert-head">
                  <b>{skillLabel(c.skill, t)}</b>
                  <span className={`badge ${c.certified ? 'good' : 'low'}`}>
                    {c.certified ? t('coach.cert.badge') : t('coach.cert.notYet')}
                  </span>
                </div>
                {c.certified ? (
                  <p className="helper" style={{ margin: '4px 0 0' }}>
                    {t('coach.cert.badge')} · {c.score}/10 · {String(c.certified_at ?? '').slice(0, 10)}
                  </p>
                ) : (
                  <p className="helper" style={{ margin: '4px 0 0' }}>
                    {t('coach.cert.best')}: {c.best_skill_score !== null ? `${c.best_skill_score}/10` : '—'}
                  </p>
                )}
                {!c.certified && (
                  <button type="button" className="btn sm" onClick={() => onPractice(c.scenario)}>
                    {t('coach.cert.start')}
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="section-title">{t('progress.drills')}</div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {drills.map((d) => (
              <button
                key={`${d.scenario}-${d.skill}`}
                type="button"
                className="btn sm"
                onClick={() => onPractice(d.scenario)}
                disabled={!(SCENARIOS as readonly string[]).includes(d.scenario)}
              >
                {t(`coach.scenario.${d.scenario}`)}
                {d.score !== null && ` · ${t(`coach.skill.${d.skill}`)} ${d.score}/10`}
              </button>
            ))}
          </div>

          <div className="section-title">{t('progress.recent')}</div>
          {sessionError && <div className="form-error" style={{ marginBottom: 8 }}>{t('coach.sessionError')}</div>}
          <ul className="steps" style={{ listStyle: 'none', paddingLeft: 0 }}>
            {recent.map((s) => (
              <li key={s.id} style={{ display: 'flex', gap: 10, alignItems: 'baseline', marginBottom: 6 }}>
                <b style={{ color: scoreColor(s.score), minWidth: 30 }}>{s.score}</b>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13 }}>
                    {s.scenario && (SCENARIOS as readonly string[]).includes(s.scenario)
                      ? t(`coach.scenario.${s.scenario}`)
                      : t('coach.scenario.custom')}
                    {s.difficulty ? ` · ${t(`coach.diff.${s.difficulty}`)}` : ''}
                  </div>
                  {s.summary && <div className="helper">{s.summary}</div>}
                </div>
                {s.has_transcript && (
                  <button type="button" className="btn sm" onClick={() => void openSession(s.id)} disabled={sessionBusy === s.id}>
                    {sessionBusy === s.id ? t('coach.loadingSession') : t('coach.review')}
                  </button>
                )}
                <small className="muted">{String(s.created_at).slice(0, 10)}</small>
              </li>
            ))}
          </ul>

          {session && (
            <div className="coach-replay">
              <div className="coach-replay-head">
                <h4>{t('coach.replayTitle')} · {String(session.created_at).slice(0, 10)}</h4>
                <button type="button" className="btn sm" onClick={() => setSession(null)}>{t('coach.close')}</button>
              </div>
              {session.transcript && (
                <>
                  <div className="section-title">{t('coach.transcript')}</div>
                  <pre className="coach-transcript">{session.transcript}</pre>
                </>
              )}
              <ScorePanel
                score={{
                  score: session.score,
                  summary: session.summary ?? '',
                  strengths: session.strengths,
                  improvements: session.improvements,
                  rubric: session.rubric,
                  compliance_flags: session.compliance_flags,
                  missed_opportunities: session.missed_opportunities,
                  better_response: session.better_response,
                  next_drill: session.next_drill,
                  next_scenario: session.next_scenario,
                  missed_questions: session.missed_questions,
                  wrong_statements: session.wrong_statements,
                  closing_effectiveness: session.closing_effectiveness,
                  exercises: session.exercises,
                }}
                onPractice={onPractice}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}

function LineCoachPanel({ modelChoice, langCode }: { modelChoice: string; langCode: 'en' | 'es' }) {
  const { t } = useI18n();
  const [line, setLine] = useState('');
  const [context, setContext] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [result, setResult] = useState<CoachLineFeedback | null>(null);

  async function run(e: FormEvent) {
    e.preventDefault();
    const text = line.trim();
    if (text.length < 5 || busy) return;
    setError(false);
    setBusy(true);
    try {
      const res = await api.coachLine({
        line: text,
        context: context.trim() || null,
        language: langCode,
        model: modelChoice || null,
      });
      setResult(res);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panelpad" style={{ paddingTop: 0 }}>
      <form className="coach-card" onSubmit={run}>
        <h4>{t('coach.line.title')}</h4>
        <p className="helper" style={{ margin: '0 0 8px' }}>{t('coach.line.hint')}</p>
        <div className="field">
          <label htmlFor="line-text">{t('coach.line.label')}</label>
          <textarea
            id="line-text"
            value={line}
            onChange={(e) => setLine(e.target.value)}
            placeholder={t('coach.line.placeholder')}
            maxLength={1500}
            style={{ minHeight: 70 }}
          />
        </div>
        <div className="field">
          <label htmlFor="line-context">{t('coach.line.context')}</label>
          <textarea
            id="line-context"
            value={context}
            onChange={(e) => setContext(e.target.value)}
            placeholder={t('coach.line.contextPh')}
            maxLength={1000}
            style={{ minHeight: 54 }}
          />
        </div>
        {error && <div className="form-error" style={{ marginBottom: 8 }}>{t('coach.line.error')}</div>}
        <button type="submit" className="btn primary sm" disabled={busy || line.trim().length < 5}>
          {busy ? t('coach.line.busy') : t('coach.line.btn')}
        </button>
        {result && (
          <div className="coach-line-result">
            <div className="scorehead">
              <div className="scorenum">{result.score}</div>
              <div>
                <div className="k" style={{ fontSize: 11, letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--muted)', fontWeight: 700 }}>
                  {t('coach.line.score')}
                </div>
                <p style={{ margin: '3px 0 0', fontSize: 13 }}>{result.verdict}</p>
              </div>
            </div>
            {result.strengths.length > 0 && (
              <>
                <div className="section-title">{t('coach.line.strengths')}</div>
                <ul className="steps">{result.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </>
            )}
            {result.fixes.length > 0 && (
              <>
                <div className="section-title">{t('coach.line.fixes')}</div>
                <ul className="steps">{result.fixes.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </>
            )}
            {result.stronger_lines.length > 0 && (
              <>
                <div className="section-title">{t('coach.line.stronger')}</div>
                <div className="stack" style={{ gap: 8 }}>
                  {result.stronger_lines.map((s, i) => (
                    <div key={i} className="scorepanel" style={{ background: 'var(--soft)', borderStyle: 'dashed' }}>
                      <p style={{ margin: 0, fontSize: 13 }}>{s}</p>
                    </div>
                  ))}
                </div>
                {result.why && <p style={{ margin: '8px 0 0', fontSize: 13 }}><b>{t('coach.line.why')}:</b> {result.why}</p>}
              </>
            )}
            {result.model && <p className="helper" style={{ marginTop: 10 }}>{t('ai.via', { model: result.model })}</p>}
          </div>
        )}
      </form>
    </div>
  );
}

function CasePanel({ modelChoice }: { modelChoice: string }) {
  const { t } = useI18n();
  const [leads, setLeads] = useState<CallLeadItem[]>([]);
  const [leadId, setLeadId] = useState('');
  const [age, setAge] = useState('');
  const [sex, setSex] = useState('');
  const [stateCode, setStateCode] = useState('');
  const [tobacco, setTobacco] = useState<'' | 'no' | 'yes' | 'quit'>('');
  const [height, setHeight] = useState('');
  const [weight, setWeight] = useState('');
  const [productType, setProductType] = useState('');
  const [coverage, setCoverage] = useState('');
  const [budget, setBudget] = useState('');
  const [conditions, setConditions] = useState('');
  const [meds, setMeds] = useState('');
  const [existing, setExisting] = useState('');
  const [goal, setGoal] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CaseReview | null>(null);
  const resultRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api.callList().then((r) => setLeads(r.leads)).catch(() => setLeads([]));
  }, []);

  function pickLead(id: string) {
    setLeadId(id);
    const l = leads.find((x) => x.lead_id === id);
    if (!l) return;
    if (l.state && !stateCode) setStateCode(l.state);
    if (l.product_interest && (PRODUCTS as readonly string[]).includes(l.product_interest) && !productType) {
      setProductType(l.product_interest);
    }
  }

  async function run(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const ageNum = Number(age);
    if (!Number.isInteger(ageNum) || ageNum < 18 || ageNum > 100) {
      setError(t('case.ageError'));
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await api.aiCase({
        lead_id: leadId || null,
        age: ageNum,
        sex: sex || null,
        state: stateCode.trim().toUpperCase() || null,
        tobacco: tobacco || null,
        height: height.trim() || null,
        weight: weight.trim() || null,
        product_type: productType || null,
        coverage_amount: coverage.trim() || null,
        budget: budget.trim() || null,
        health_conditions: conditions.trim() || null,
        medications: meds.trim() || null,
        existing_coverage: existing.trim() || null,
        goal: goal.trim() || null,
        notes: notes.trim() || null,
        model: modelChoice || null,
      });
      setResult(res);
      window.setTimeout(() => resultRef.current?.scrollIntoView({ block: 'start' }), 50);
    } catch {
      setError(t('case.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panelpad">
      <p className="helper" style={{ marginBottom: 10 }}>{t('case.hint')}</p>
      <form onSubmit={run} className="stack">
        <div className="grid2">
          <div className="field">
            <label htmlFor="case-lead">{t('case.lead')}</label>
            <select id="case-lead" value={leadId} onChange={(e) => pickLead(e.target.value)}>
              <option value="">{t('case.noLead')}</option>
              {leads.map((l) => (
                <option key={l.lead_id} value={l.lead_id}>
                  {l.first_name} {l.last_name} · {l.phone_e164 ?? l.state ?? ''}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="case-age">{t('case.age')}</label>
            <input id="case-age" type="number" min={18} max={100} value={age} onChange={(e) => setAge(e.target.value)} inputMode="numeric" />
          </div>
          <div className="field">
            <label htmlFor="case-sex">{t('case.sex')}</label>
            <select id="case-sex" value={sex} onChange={(e) => setSex(e.target.value)}>
              <option value="">{t('case.sex.any')}</option>
              <option value="male">{t('case.sex.male')}</option>
              <option value="female">{t('case.sex.female')}</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="case-state">{t('case.state')}</label>
            <input id="case-state" value={stateCode} onChange={(e) => setStateCode(e.target.value.toUpperCase())} maxLength={2} />
          </div>
          <div className="field">
            <label htmlFor="case-tobacco">{t('case.tobacco')}</label>
            <select id="case-tobacco" value={tobacco} onChange={(e) => setTobacco(e.target.value as '' | 'no' | 'yes' | 'quit')}>
              <option value="">{t('case.sex.any')}</option>
              <option value="no">{t('case.tobacco.no')}</option>
              <option value="yes">{t('case.tobacco.yes')}</option>
              <option value="quit">{t('case.tobacco.quit')}</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="case-product">{t('case.product')}</label>
            <select id="case-product" value={productType} onChange={(e) => setProductType(e.target.value)}>
              <option value="">{t('case.product.none')}</option>
              {PRODUCTS.map((p) => (
                <option key={p} value={p}>{t(`product.${p}`)}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="case-height">{t('case.height')}</label>
            <input id="case-height" value={height} onChange={(e) => setHeight(e.target.value)} placeholder={t('case.heightPh')} maxLength={20} />
          </div>
          <div className="field">
            <label htmlFor="case-weight">{t('case.weight')}</label>
            <input id="case-weight" value={weight} onChange={(e) => setWeight(e.target.value)} placeholder={t('case.weightPh')} maxLength={20} />
          </div>
          <div className="field">
            <label htmlFor="case-coverage">{t('case.coverage')}</label>
            <input id="case-coverage" value={coverage} onChange={(e) => setCoverage(e.target.value)} placeholder={t('case.coveragePh')} maxLength={40} />
          </div>
          <div className="field">
            <label htmlFor="case-budget">{t('case.budget')}</label>
            <input id="case-budget" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder={t('case.budgetPh')} maxLength={40} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="case-conditions">{t('case.conditions')}</label>
          <textarea id="case-conditions" value={conditions} onChange={(e) => setConditions(e.target.value)} placeholder={t('case.conditionsPh')} maxLength={600} style={{ minHeight: 58 }} />
        </div>
        <div className="grid2">
          <div className="field">
            <label htmlFor="case-meds">{t('case.meds')}</label>
            <textarea id="case-meds" value={meds} onChange={(e) => setMeds(e.target.value)} placeholder={t('case.medsPh')} maxLength={400} style={{ minHeight: 58 }} />
          </div>
          <div className="field">
            <label htmlFor="case-existing">{t('case.existing')}</label>
            <textarea id="case-existing" value={existing} onChange={(e) => setExisting(e.target.value)} placeholder={t('case.existingPh')} maxLength={300} style={{ minHeight: 58 }} />
          </div>
          <div className="field">
            <label htmlFor="case-goal">{t('case.goal')}</label>
            <textarea id="case-goal" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={t('case.goalPh')} maxLength={500} style={{ minHeight: 58 }} />
          </div>
          <div className="field">
            <label htmlFor="case-notes">{t('case.notes')}</label>
            <textarea id="case-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('case.notesPh')} maxLength={1200} style={{ minHeight: 58 }} />
          </div>
        </div>
        {error && <div className="form-error">{error}</div>}
        <div className="row">
          <button type="submit" className="btn primary" disabled={busy || !age.trim()}>
            {busy ? t('case.running') : t('case.run')}
          </button>
        </div>
      </form>

      {result && (
        <div ref={resultRef} style={{ marginTop: 16 }}>
          <div className="scorepanel">
            <div className="section-title" style={{ marginTop: 0 }}>{t('case.result')}</div>
            <p style={{ margin: '0 0 8px', fontSize: 14 }}>{result.summary}</p>

            {result.product_fit && (
              <>
                <div className="section-title">{t('case.productFit')}</div>
                <p style={{ margin: '0 0 8px', fontSize: 13 }}>{result.product_fit}</p>
              </>
            )}

            <div className="section-title">{t('case.carriers')}</div>
            {typeof result.guide_total === 'number' && (
              <div className="caseguide">
                <small className="muted">
                  {t('case.guideSummary', {
                    total: result.guide_total,
                    fit: result.carrier_options.length,
                    declined: result.guide_declined?.length ?? 0,
                  })}
                </small>
                {result.guide_conditions?.length > 0 && (
                  <small className="muted">{t('case.guideConditions', { list: result.guide_conditions.join(', ') })}</small>
                )}
              </div>
            )}
            {result.carrier_options.length === 0 ? (
              <p className="helper" style={{ margin: 0 }}>{t('case.noCarriers')}</p>
            ) : (
              <div className="stack" style={{ gap: 8 }}>
                {result.carrier_options.map((c, i) => (
                  <div key={i} className="scorepanel" style={{ background: 'var(--soft)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                      <div>
                        <b>{c.carrier}</b>
                        {c.plan && <span className="qplan">{c.plan}</span>}
                        {c.best_value && <span className="badge good qbest">{t('case.bestValue')}</span>}
                      </div>
                      <div className="qmatch-side">
                        {c.monthly_premium != null && (
                          <span className="qpremium">{t('case.premium', { amount: c.monthly_premium.toFixed(2) })}</span>
                        )}
                        <span className={`badge ${c.fit === 'strong' ? 'good' : c.fit === 'possible' ? 'mid' : 'low'}`}>
                          {t(`case.fit.${c.fit}`)}
                        </span>
                      </div>
                    </div>
                    {c.why && <p style={{ margin: '6px 0 0', fontSize: 13 }}>{c.why}</p>}
                    {c.watch_out && (
                      <p style={{ margin: '4px 0 0', fontSize: 12 }} className="muted">
                        {t('case.watchOut')}: {c.watch_out}
                      </p>
                    )}
                    {(c.source_checked_at || c.eapp_url) && (
                      <div className="qmatch-actions">
                        {c.eapp_url && /^https?:\/\//i.test(c.eapp_url) && (
                          <a className="linkbtn" href={c.eapp_url} target="_blank" rel="noopener noreferrer">
                            {t('qualify.openApp')}
                          </a>
                        )}
                        <small className="muted">
                          {c.source_checked_at
                            ? t('qualify.guideChecked', { date: c.source_checked_at })
                            : t('qualify.guideNotChecked')}
                        </small>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {result.guide_skipped > 0 && (
              <p className="helper">{t('case.guideSkipped', { n: result.guide_skipped })}</p>
            )}
            {result.guide_declined?.length > 0 && (
              <details className="qdeclined">
                <summary>{t('case.guideDeclined', { n: result.guide_declined.length })}</summary>
                <div className="qdeclist">
                  {result.guide_declined.map((d, i) => (
                    <div key={i} className="qdec">
                      <b>{d.name}{d.plan ? ` — ${d.plan}` : ''}</b>
                      <span>{d.reasons.map((r) => reasonLabel(r, t)).join(' · ')}</span>
                    </div>
                  ))}
                </div>
              </details>
            )}

            {result.health_notes.length > 0 && (
              <>
                <div className="section-title">{t('case.healthNotes')}</div>
                <ul className="steps">{result.health_notes.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </>
            )}
            {result.missing_info.length > 0 && (
              <>
                <div className="section-title">{t('case.missing')}</div>
                <ul className="steps">{result.missing_info.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </>
            )}
            {result.next_steps.length > 0 && (
              <>
                <div className="section-title">{t('case.nextSteps')}</div>
                <ul className="steps">{result.next_steps.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </>
            )}
            {result.compliance_notes.length > 0 && (
              <>
                <div className="section-title">{t('case.compliance')}</div>
                <ul className="steps">{result.compliance_notes.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </>
            )}
            {result.sources.length > 0 && (
              <>
                <div className="section-title">{t('case.sources')}</div>
                <p className="helper" style={{ margin: 0 }}>{result.sources.map((s) => s.title).join(' · ')}</p>
              </>
            )}
            {result.model && <p className="helper" style={{ marginTop: 10 }}>{t('ai.via', { model: result.model })}</p>}
            <p className="helper" style={{ marginTop: 10 }}>{t('case.disclaimer')}</p>
          </div>
        </div>
      )}
    </div>
  );
}

type StudyMsg = { role: 'user' | 'assistant'; content: string; sources?: KbSource[]; model?: string | null };

function StudyPanel({ modelChoice }: { modelChoice: string }) {
  const { t } = useI18n();
  const [msgs, setMsgs] = useState<StudyMsg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [msgs.length, busy]);

  async function ask(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setError(false);
    setBusy(true);
    const history = msgs.slice(-8).map((m) => ({ role: m.role, content: m.content }));
    setMsgs((prev) => [...prev, { role: 'user', content: q }]);
    setInput('');
    try {
      const res = await api.aiStudy(q, history, modelChoice || null);
      setMsgs((prev) => [...prev, { role: 'assistant', content: res.answer, sources: res.sources, model: res.model }]);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void ask(input);
  }

  return (
    <div className="panelpad">
      <p className="helper" style={{ marginBottom: 10 }}>{t('study.hint')}</p>
      <div className="chatlog" style={{ maxHeight: 420 }}>
        {msgs.map((m, i) => (
          <div key={i} className={`chatmsg ${m.role === 'user' ? 'out' : 'in'}`}>
            <div className="bubble">
              {m.content}
              {m.sources && m.sources.length > 0 && (
                <div className="helper" style={{ marginTop: 6 }}>
                  {t('study.sources')}: {m.sources.map((s) => s.title).join(' · ')}
                </div>
              )}
            </div>
            <small>
              {m.role === 'user'
                ? t('study.you')
                : m.model
                  ? `${t('study.coach')} · ${t('ai.via', { model: m.model })}`
                  : t('study.coach')}
            </small>
          </div>
        ))}
        {busy && <div className="chatmsg in"><div className="bubble">{t('study.thinking')}</div></div>}
        <div ref={endRef} />
      </div>
      {error && <div className="form-error" style={{ marginTop: 10 }}>{t('study.error')}</div>}
      <form className="noteform" style={{ margin: '10px 0 0' }} onSubmit={submit}>
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={t('study.placeholder')}
          aria-label={t('study.placeholder')}
          maxLength={2000}
        />
        <div className="row">
          <button type="submit" className="btn primary sm" disabled={busy || !input.trim()}>
            {busy ? t('study.thinking') : t('study.send')}
          </button>
        </div>
      </form>
    </div>
  );
}

const KB_CATS = ['carrier', 'product', 'underwriting', 'sales', 'training', 'compliance', 'state', 'agency', 'other'];

function KnowledgePanel({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useI18n();
  const [docs, setDocs] = useState<KbDocument[]>([]);
  const [conflicts, setConflicts] = useState<KbConflict[]>([]);
  const [chunkCount, setChunkCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('');
  const [category, setCategory] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [urlBusy, setUrlBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.kbDocuments();
      setDocs(res.documents);
      setConflicts(res.conflicts ?? []);
      setChunkCount(res.chunks);
      setLoadError(false);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function clearForm() {
    setEditingId(null);
    setTitle('');
    setSource('');
    setCategory('');
    setExpiryDate('');
    setText('');
    setFile(null);
    if (fileRef.current) fileRef.current.value = '';
  }

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setError(null);
    setNotice(null);
    if (f.size > 6 * 1024 * 1024) {
      setError(t('kb.errorTooBig'));
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = String(reader.result ?? '');
      setFile({ name: f.name, base64 });
      if (!title.trim()) setTitle(f.name.replace(/\.[^.]+$/, ''));
      setNotice(t('kb.fileSelected', { name: f.name }));
    };
    reader.onerror = () => setError(t('kb.fileError'));
    reader.readAsDataURL(f);
    if (fileRef.current) fileRef.current.value = '';
  }

  function errMsg(e: unknown): string {
    if (e && typeof e === 'object' && 'detail' in e && typeof (e as { detail?: unknown }).detail === 'string') {
      return (e as { detail: string }).detail;
    }
    return t('kb.errorGeneric');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    if (!title.trim()) {
      setError(t('kb.errorTitle'));
      return;
    }
    if (!editingId && !file && text.trim().length < 20) {
      setError(t('kb.errorTooShort'));
      return;
    }
    setBusy(true);
    try {
      const payload: Parameters<typeof api.addKbDocument>[0] = {
        title: title.trim(),
        source: source.trim() || null,
        category: category || null,
        expiry_date: expiryDate || null,
      };
      if (file) {
        payload.file_name = file.name;
        payload.file_base64 = file.base64;
      } else if (text.trim()) {
        payload.text = text;
      }
      if (editingId) {
        await api.updateKbDocument(editingId, payload);
        setNotice(t('kb.updated'));
      } else {
        await api.addKbDocument(payload);
        setNotice(t('kb.added'));
      }
      clearForm();
      await load();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function fetchUrlPage(e: FormEvent) {
    e.preventDefault();
    const link = url.trim();
    if (!link || urlBusy) return;
    setError(null);
    setNotice(null);
    setUrlBusy(true);
    try {
      await api.fetchKbUrl({
        url: link,
        title: title.trim() || null,
        category: category || null,
        expiry_date: expiryDate || null,
      });
      setUrl('');
      setNotice(t('kb.urlAdded'));
      await load();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setUrlBusy(false);
    }
  }

  function startEdit(d: KbDocument) {
    setError(null);
    setNotice(t('kb.replaceHint'));
    setEditingId(d.id);
    setTitle(d.title);
    setSource(d.source ?? '');
    setCategory(d.category ?? '');
    setExpiryDate(d.expiry_date ?? '');
    setText('');
    setFile(null);
  }

  async function remove(d: KbDocument) {
    if (!window.confirm(t('kb.deleteConfirm'))) return;
    setError(null);
    setNotice(null);
    try {
      await api.deleteKbDocument(d.id);
      if (editingId === d.id) clearForm();
      setNotice(t('kb.deleted'));
      await load();
    } catch (err) {
      setError(errMsg(err));
    }
  }

  return (
    <div className="panelpad">
      <p className="helper" style={{ marginBottom: 10 }}>{t('kb.sub')}</p>
      {loadError && <div className="form-error">{t('kb.errorLoad')}</div>}
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <p className="savedmsg" style={{ marginBottom: 8 }}>{notice}</p>}

      {conflicts.length > 0 && (
        <div className="flagbox medium" style={{ marginBottom: 12 }}>
          <b>{t('kb.conflictTitle')}:</b>{' '}
          {conflicts.map((c, i) => (
            <span key={i}>
              {i > 0 ? ' · ' : ''}
              {t(`kb.cat.${c.category}`) || c.category}: {c.documents.map((d) => d.title).join(' / ')}
            </span>
          ))}
          <div className="helper" style={{ marginTop: 3 }}>{t('kb.conflictHint')}</div>
        </div>
      )}

      <form onSubmit={submit} className="stack">
        <div className="grid2">
          <div className="field">
            <label htmlFor="kb-title">{t('kb.docTitle')}</label>
            <input
              id="kb-title"
              value={title}
              maxLength={160}
              placeholder={t('kb.docTitlePlaceholder')}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="kb-source">{t('kb.docSource')}</label>
            <input
              id="kb-source"
              value={source}
              maxLength={300}
              placeholder={t('kb.docSourcePlaceholder')}
              onChange={(e) => setSource(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="kb-cat">{t('kb.category')}</label>
            <select id="kb-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">{t('kb.cat.none')}</option>
              {KB_CATS.map((c) => (
                <option key={c} value={c}>{t(`kb.cat.${c}`)}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="kb-expiry">{t('kb.expiry')}</label>
            <input id="kb-expiry" type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
            <p className="helper" style={{ marginTop: 3 }}>{t('kb.expiryHint')}</p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="kb-text">{t('kb.docText')}</label>
          <textarea
            id="kb-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={editingId ? t('kb.replaceTextPh') : t('kb.docTextPlaceholder')}
            style={{ minHeight: 150 }}
            maxLength={200000}
          />
          <p className="helper" style={{ marginTop: 4 }}>{t('kb.modelNote')}</p>
        </div>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,.docx,.xlsx,.csv,.txt,.md,.html,.htm"
            style={{ display: 'none' }}
            onChange={onFile}
          />
          <button type="button" className="btn sm" onClick={() => fileRef.current?.click()}>
            {t('kb.uploadFile')}
          </button>
          {file && (
            <>
              <span className="badge mid">{file.name}</span>
              <button type="button" className="btn sm" onClick={() => setFile(null)}>{t('kb.clearFile')}</button>
            </>
          )}
          <button type="submit" className="btn primary sm" disabled={busy}>
            {busy ? (editingId ? t('kb.updating') : t('kb.adding')) : editingId ? t('kb.updateBtn') : t('kb.addBtn')}
          </button>
          {editingId && (
            <button type="button" className="btn sm" onClick={() => { clearForm(); setNotice(null); }}>
              {t('kb.cancel')}
            </button>
          )}
        </div>
      </form>

      {isAdmin && (
        <form onSubmit={fetchUrlPage} className="coach-card" style={{ marginTop: 14 }}>
          <h4>{t('kb.urlTitle')}</h4>
          <p className="helper" style={{ margin: '0 0 8px' }}>{t('kb.urlHint')}</p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div className="field" style={{ flex: '1 1 260px', marginBottom: 0 }}>
              <label htmlFor="kb-url">{t('kb.urlLabel')}</label>
              <input id="kb-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" maxLength={1000} />
            </div>
            <button type="submit" className="btn sm" disabled={urlBusy || url.trim().length < 8}>
              {urlBusy ? t('kb.fetching') : t('kb.fetchUrl')}
            </button>
          </div>
        </form>
      )}

      <div style={{ marginTop: 16 }}>
        <p className="helper" style={{ marginBottom: 8 }}>{t('kb.total', { docs: docs.length, chunks: chunkCount })}</p>
        {loading ? (
          <p className="helper">{t('common.loading')}</p>
        ) : docs.length === 0 ? (
          <p className="helper">{t('kb.empty')}</p>
        ) : (
          <ul className="steps" style={{ listStyle: 'none', paddingLeft: 0 }}>
            {docs.map((d) => (
              <li key={d.id} className="kb-doc">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <b>{d.title}</b>
                    <span className="badge mid">v{d.version}</span>
                    {d.category && <span className="badge mid">{t(`kb.cat.${d.category}`)}</span>}
                    {d.outdated && <span className="badge low">{t('kb.outdated')}</span>}
                    {d.index_status !== 'indexed' && <span className="badge low">{d.index_status}</span>}
                  </div>
                  <small className="muted">{t('kb.chunks', { count: d.chunk_count })}</small>
                  {d.source && <div className="muted" style={{ fontSize: 12 }}>{d.source}</div>}
                  <div className="muted" style={{ fontSize: 12 }}>
                    {t(`kb.type.${d.source_type}`)}
                    {d.file_name ? ` · ${d.file_name}` : ''}
                    {d.expiry_date ? ` · ${t('kb.expiresOn')} ${d.expiry_date}` : ''}
                  </div>
                </div>
                {isAdmin && (
                  <div className="row" style={{ gap: 6 }}>
                    <button type="button" className="btn sm" onClick={() => startEdit(d)}>{t('kb.edit')}</button>
                    <button type="button" className="btn sm" onClick={() => void remove(d)}>{t('kb.delete')}</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function TasksPanel({ onPractice }: { onPractice: (scenario: string) => void }) {
  const { t } = useI18n();
  const publishedScenarios = usePublishedScenarios();
  const [tasks, setTasks] = useState<CoachTask[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setTasks((await api.coachTasks()).tasks);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function setStatus(task: CoachTask, status: 'open' | 'done') {
    if (busyId) return;
    setBusyId(task.id);
    try {
      await api.updateCoachTask(task.id, { status });
      await load();
    } catch {
      setError(true);
    } finally {
      setBusyId(null);
    }
  }

  if (loading && !tasks) return <div className="panelpad"><p className="helper">{t('common.loading')}</p></div>;
  if (!tasks) return <div className="panelpad"><div className="form-error">{t('tasks.loadError')}</div></div>;

  const open = tasks.filter((x) => x.status === 'open');
  const closed = tasks.filter((x) => x.status !== 'open');
  const overdue = open.filter((x) => x.overdue).length;
  const visible = showClosed ? [...open, ...closed] : open;

  return (
    <div className="panelpad">
      <div className="coachbar" style={{ marginBottom: 12 }}>
        <p className="helper" style={{ margin: 0, maxWidth: 560 }}>{t('tasks.hint')}</p>
        <button type="button" className="btn sm" onClick={() => void load()} disabled={loading}>{t('progress.refresh')}</button>
      </div>
      {error && <div className="form-error" style={{ marginBottom: 10 }}>{t('tasks.loadError')}</div>}

      <div className="statgrid" style={{ marginBottom: 14 }}>
        <div className="statbox"><span className="helper">{t('tasks.open')}</span><b>{open.length}</b></div>
        <div className="statbox"><span className="helper">{t('tasks.overdue')}</span><b>{overdue}</b></div>
        <div className="statbox"><span className="helper">{t('tasks.done')}</span><b>{closed.filter((x) => x.status === 'done').length}</b></div>
      </div>

      {visible.length === 0 ? (
        <p className="helper">{t('tasks.empty')}</p>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {visible.map((task) => (
            <div key={task.id} className={`coach-task${task.status === 'open' ? '' : ' closed'}${task.overdue ? ' overdue' : ''}`}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="coach-task-head">
                  <b>{task.title}</b>
                  <span className={`badge ${taskStatusClass(task)}`}>{taskStatusLabel(task, t)}</span>
                </div>
                <div className="helper" style={{ marginTop: 3 }}>
                  {task.assigner_name ? `${t('tasks.assignedBy')}: ${task.assigner_name}` : ''}
                  {task.due_at ? ` · ${t('tasks.due')}: ${formatDueDate(task.due_at)}` : ''}
                  {task.skill ? ` · ${t('tasks.focus')}: ${skillLabel(task.skill, t)}` : ''}
                  {task.created_at ? ` · ${t('tasks.assignedOn')}: ${String(task.created_at).slice(0, 10)}` : ''}
                </div>
                {task.notes && <p className="helper" style={{ margin: '4px 0 0' }}>{task.notes}</p>}
              </div>
              <div className="coach-task-actions">
                {task.status === 'open' && task.scenario && (SCENARIOS as readonly string[]).includes(task.scenario) && (
                  <button type="button" className="btn sm" onClick={() => onPractice(task.scenario as string)}>{t('tasks.practice')}</button>
                )}
                {task.status === 'open' ? (
                  <button type="button" className="btn sm primary" onClick={() => void setStatus(task, 'done')} disabled={busyId === task.id}>
                    {busyId === task.id ? t('common.loading') : t('tasks.markDone')}
                  </button>
                ) : (
                  <button type="button" className="btn sm" onClick={() => void setStatus(task, 'open')} disabled={busyId === task.id}>
                    {busyId === task.id ? t('common.loading') : t('tasks.reopen')}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {closed.length > 0 && (
        <p style={{ marginTop: 10 }}>
          <button type="button" className="linkbtn" onClick={() => setShowClosed((v) => !v)}>
            {showClosed ? t('tasks.hideClosed') : t('tasks.showClosed')}
          </button>
        </p>
      )}
    </div>
  );
}

function TeamPanel() {
  const { t } = useI18n();
  const publishedScenarios = usePublishedScenarios();
  const [team, setTeam] = useState<CoachTeamMember[] | null>(null);
  const [cards, setCards] = useState<CoachScorecards | null>(null);
  const [tasks, setTasks] = useState<CoachTask[]>([]);
  const [gate, setGate] = useState<CoachGateStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [detail, setDetail] = useState<CoachTeamDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState<string | null>(null);
  const [detailError, setDetailError] = useState(false);

  // Coaching task form
  const [tMember, setTMember] = useState('');
  const [tTitle, setTTitle] = useState('');
  const [tSkill, setTSkill] = useState('');
  const [tScenario, setTScenario] = useState('');
  const [tDue, setTDue] = useState('');
  const [tNotes, setTNotes] = useState('');
  const [tBusy, setTBusy] = useState(false);
  const [tError, setTError] = useState<string | null>(null);
  const [tNotice, setTNotice] = useState<string | null>(null);
  const [taskBusy, setTaskBusy] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const taskFormRef = useRef<HTMLDivElement | null>(null);
  const taskTitleRef = useRef<HTMLInputElement | null>(null);

  // Certificate gate form
  const [gateEnabled, setGateEnabled] = useState(false);
  const [gateProducts, setGateProducts] = useState<string[]>([]);
  const [gateSkills, setGateSkills] = useState<string[]>([]);
  const [gateBusy, setGateBusy] = useState(false);
  const [gateSaved, setGateSaved] = useState<string | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [teamRes, cardsRes, tasksRes, gateRes] = await Promise.all([
        api.coachTeam(),
        api.coachScorecards(),
        api.coachTasks(true),
        api.coachGate(),
      ]);
      setTeam(teamRes.team);
      setCards(cardsRes);
      setTasks(tasksRes.tasks);
      setGate(gateRes);
      setGateEnabled(gateRes.settings.enabled);
      setGateProducts(gateRes.settings.products);
      setGateSkills(gateRes.settings.skills);
      setTMember((cur) => cur || (teamRes.team.find((m) => m.role === 'agent') ?? teamRes.team[0])?.user_id || '');
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function open(userId: string) {
    if (detailBusy) return;
    setDetailError(false);
    setDetailBusy(userId);
    try {
      setDetail(await api.coachTeamMember(userId));
    } catch {
      setDetailError(true);
    } finally {
      setDetailBusy(null);
    }
  }

  function assignTo(userId: string) {
    setTMember(userId);
    taskFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    taskTitleRef.current?.focus();
  }

  async function assignTask(e: FormEvent) {
    e.preventDefault();
    if (tBusy) return;
    const title = tTitle.trim();
    if (!tMember || title.length < 2) {
      setTError(t('tasks.formError'));
      return;
    }
    setTError(null);
    setTNotice(null);
    setTBusy(true);
    try {
      await api.createCoachTask({
        assigned_to: tMember,
        title,
        notes: tNotes.trim() || null,
        skill: tSkill || null,
        scenario: tScenario || null,
        due_at: tDue ? new Date(tDue).toISOString() : null,
      });
      setTTitle('');
      setTNotes('');
      setTSkill('');
      setTScenario('');
      setTDue('');
      setTNotice(t('tasks.assigned'));
      await load();
    } catch {
      setTError(t('tasks.saveError'));
    } finally {
      setTBusy(false);
    }
  }

  async function taskStatus(task: CoachTask, status: 'open' | 'done') {
    if (taskBusy) return;
    setTaskBusy(task.id);
    try {
      await api.updateCoachTask(task.id, { status });
      await load();
    } catch {
      setTError(t('tasks.saveError'));
    } finally {
      setTaskBusy(null);
    }
  }

  async function removeTask(taskId: string) {
    if (taskBusy) return;
    setTaskBusy(taskId);
    try {
      await api.deleteCoachTask(taskId);
      await load();
    } catch {
      setTError(t('tasks.saveError'));
    } finally {
      setTaskBusy(null);
    }
  }

  function toggle(list: string[], value: string): string[] {
    return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
  }

  async function saveGate() {
    if (gateBusy) return;
    setGateSaved(null);
    setGateError(null);
    setGateBusy(true);
    try {
      const res = await api.saveCoachGate({ enabled: gateEnabled, products: gateProducts, skills: gateSkills });
      setGateEnabled(res.settings.enabled);
      setGateProducts(res.settings.products);
      setGateSkills(res.settings.skills);
      setGateSaved(t('gate.saved'));
      await load();
    } catch {
      setGateError(t('gate.saveError'));
    } finally {
      setGateBusy(false);
    }
  }

  const readinessClass = (r: CoachTeamMember['readiness']) => (r === 'ready' ? 'good' : r === 'developing' ? 'mid' : 'low');
  const readinessLabel = (r: CoachTeamMember['readiness']) =>
    r === 'ready' ? t('progress.ready') : r === 'developing' ? t('progress.developing') : t('progress.notReady');

  if (loading && !team) return <div className="panelpad"><p className="helper">{t('common.loading')}</p></div>;
  if (!team) return <div className="panelpad"><div className="form-error">{t('coach.team.loadError')}</div></div>;

  const withSessions = team.filter((m) => m.sessions > 0);
  const avg = withSessions.length > 0
    ? Math.round(withSessions.reduce((n, m) => n + (m.avg_score ?? 0), 0) / withSessions.length)
    : null;
  const totalSessions = team.reduce((n, m) => n + m.sessions, 0);
  const totalCerts = team.reduce((n, m) => n + m.certifications, 0);
  const detailReadiness = detail?.progress.readiness ?? 'not_ready';

  return (
    <div className="panelpad">
      <div className="coachbar" style={{ marginBottom: 12 }}>
        <p className="helper" style={{ margin: 0, maxWidth: 560 }}>{t('coach.team.hint')}</p>
        <button type="button" className="btn sm" onClick={() => void load()} disabled={loading}>
          {t('progress.refresh')}
        </button>
      </div>
      {error && <div className="form-error" style={{ marginBottom: 10 }}>{t('coach.team.loadError')}</div>}

      <div className="statgrid" style={{ marginBottom: 14 }}>
        <div className="statbox"><span className="helper">{t('coach.team.members')}</span><b>{team.length}</b></div>
        <div className="statbox"><span className="helper">{t('coach.team.sessions')}</span><b>{totalSessions}</b></div>
        <div className="statbox"><span className="helper">{t('coach.team.avg')}</span><b>{avg ?? '—'}</b></div>
        <div className="statbox"><span className="helper">{t('coach.team.certs')}</span><b>{totalCerts}</b></div>
      </div>

      {cards && (
        <>
          <div className="section-title">{t('score.title')}</div>
          <p className="helper" style={{ margin: '0 0 8px' }}>
            {t('score.period', { from: String(cards.period.from).slice(0, 10), to: String(cards.period.to).slice(0, 10) })}
          </p>
          <div className="tablewrap" style={{ marginBottom: 6 }}>
            <table className="acct-table">
              <thead>
                <tr>
                  <th>{t('score.member')}</th>
                  <th>{t('week.sessions')}</th>
                  <th>{t('week.avg')}</th>
                  <th>{t('score.certs')}</th>
                  <th>{t('score.tasks')}</th>
                  <th>{t('score.flags')}</th>
                </tr>
              </thead>
              <tbody>
                {cards.members.map((m) => (
                  <tr key={m.user_id}>
                    <td>
                      <b>{m.full_name || m.email}</b> <small className="muted">{m.role}</small>
                    </td>
                    <td>
                      {m.week.sessions}
                      {m.week.roleplay_sessions > 0 ? ` (${m.week.roleplay_sessions} ${t('score.roleplay')})` : ''}
                    </td>
                    <td>
                      {m.week.avg_score ?? '—'}
                      {m.week.avg_delta !== null && m.week.avg_delta !== 0 && (
                        <small className={m.week.avg_delta > 0 ? 'delta up' : 'delta down'}>
                          {' '}{m.week.avg_delta > 0 ? '+' : ''}{m.week.avg_delta}
                        </small>
                      )}
                    </td>
                    <td>{m.week.certifications_earned} / {m.certifications_total}</td>
                    <td>{t('score.tasksCell', { done: m.week.tasks_done, open: m.week.tasks_open, overdue: m.week.tasks_overdue })}</td>
                    <td>{m.week.high_flags}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="helper" style={{ marginBottom: 8 }}>
            {t('score.teamLine', {
              sessions: cards.team.sessions,
              avg: cards.team.avg_score ?? '—',
              certs: cards.team.certifications_earned,
              done: cards.team.tasks_done,
              open: cards.team.tasks_open,
              overdue: cards.team.tasks_overdue,
            })}
          </p>
        </>
      )}

      {team.length === 0 ? (
        <p className="helper">{t('coach.team.empty')}</p>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {team.map((m) => (
            <div key={m.user_id} className="coach-team-row">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <b>{m.full_name || m.email}</b>
                  <span className={`badge ${readinessClass(m.readiness)}`}>{readinessLabel(m.readiness)}</span>
                  <small className="muted">{m.role}</small>
                </div>
                <div className="helper" style={{ marginTop: 3 }}>
                  {t('coach.team.callsCount', { n: m.sessions })} · {t('progress.avg')}: {m.avg_score ?? '—'} · {t('coach.team.certs')}: {m.certifications} · {t('tasks.open')}: {tasks.filter((x) => x.status === 'open' && x.assigned_to === m.user_id).length}
                  {tasks.some((x) => x.status === 'open' && x.overdue && x.assigned_to === m.user_id)
                    ? ` (${tasks.filter((x) => x.status === 'open' && x.overdue && x.assigned_to === m.user_id).length} ${t('tasks.overdueLower')})`
                    : ''}
                  {m.weakest_skill ? ` · ${t('coach.team.weakest')}: ${skillLabel(m.weakest_skill, t)} (${m.weakest_score ?? '—'}/10)` : ''}
                  {m.last_activity ? ` · ${t('team.lastActivity')}: ${String(m.last_activity).slice(0, 10)}` : ` · ${t('coach.team.never')}`}
                </div>
              </div>
              <button type="button" className="btn sm" onClick={() => assignTo(m.user_id)}>{t('tasks.assign')}</button>
              <button type="button" className="btn sm" onClick={() => void open(m.user_id)} disabled={detailBusy === m.user_id}>
                {detailBusy === m.user_id ? t('common.loading') : t('coach.team.view')}
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="section-title">{t('tasks.teamTitle')}</div>
      <div className="coach-card" ref={taskFormRef}>
        <h4>{t('tasks.assignTitle')}</h4>
        <form className="acct-form" onSubmit={(e) => void assignTask(e)}>
          <div className="field">
            <label htmlFor="task-member">{t('tasks.member')}</label>
            <select id="task-member" value={tMember} onChange={(e) => setTMember(e.target.value)}>
              {team.map((m) => (
                <option key={m.user_id} value={m.user_id}>{m.full_name || m.email}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="task-title">{t('tasks.titleLabel')}</label>
            <input
              id="task-title"
              ref={taskTitleRef}
              value={tTitle}
              onChange={(e) => setTTitle(e.target.value)}
              maxLength={160}
              placeholder={t('tasks.titlePh')}
            />
          </div>
          <div className="field">
            <label htmlFor="task-skill">{t('tasks.focus')}</label>
            <select id="task-skill" value={tSkill} onChange={(e) => setTSkill(e.target.value)}>
              <option value="">{t('tasks.none')}</option>
              {SKILL_KEYS.map((k) => (
                <option key={k} value={k}>{skillLabel(k, t)}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="task-scenario">{t('tasks.scenario')}</label>
            <select id="task-scenario" value={tScenario} onChange={(e) => setTScenario(e.target.value)}>
              <option value="">{t('tasks.none')}</option>
              {(publishedScenarios ?? defaultScenarioChoices()).map((s) => (
                <option key={s.key} value={s.key}>{scenarioLabel(s, t)}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="task-due">{t('tasks.due')}</label>
            <input id="task-due" type="datetime-local" value={tDue} onChange={(e) => setTDue(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="task-notes">{t('tasks.notes')}</label>
            <input id="task-notes" value={tNotes} onChange={(e) => setTNotes(e.target.value)} maxLength={1000} placeholder={t('tasks.notesPh')} />
          </div>
          <div className="acct-submit">
            <button type="submit" className="btn primary sm" disabled={tBusy}>{tBusy ? t('tasks.saving') : t('tasks.assignBtn')}</button>
            {tNotice && <span className="helper">{tNotice}</span>}
          </div>
        </form>
        {tError && <div className="form-error" style={{ marginTop: 8, marginBottom: 0 }}>{tError}</div>}
      </div>

      {(() => {
        const openTasks = tasks.filter((x) => x.status === 'open');
        const closedTasks = tasks.filter((x) => x.status !== 'open');
        const visibleTasks = showClosed ? [...openTasks, ...closedTasks] : openTasks;
        return (
          <>
            {visibleTasks.length === 0 ? (
              <p className="helper">{t('tasks.teamEmpty')}</p>
            ) : (
              <div className="stack" style={{ gap: 8 }}>
                {visibleTasks.map((task) => (
                  <div key={task.id} className={`coach-task${task.status === 'open' ? '' : ' closed'}${task.overdue ? ' overdue' : ''}`}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="coach-task-head">
                        <b>{task.title}</b>
                        <span className={`badge ${taskStatusClass(task)}`}>{taskStatusLabel(task, t)}</span>
                      </div>
                      <div className="helper" style={{ marginTop: 3 }}>
                        {t('tasks.for')}: {task.assignee_name || task.assignee_email}
                        {task.due_at ? ` · ${t('tasks.due')}: ${formatDueDate(task.due_at)}` : ''}
                        {task.skill ? ` · ${t('tasks.focus')}: ${skillLabel(task.skill, t)}` : ''}
                        {task.assigned_by && task.assigner_name ? ` · ${t('tasks.assignedBy')}: ${task.assigner_name}` : ''}
                      </div>
                      {task.notes && <p className="helper" style={{ margin: '4px 0 0' }}>{task.notes}</p>}
                    </div>
                    <div className="coach-task-actions">
                      {task.status === 'open' && (
                        <button type="button" className="btn sm" onClick={() => void taskStatus(task, 'done')} disabled={taskBusy === task.id}>
                          {taskBusy === task.id ? t('common.loading') : t('tasks.markDone')}
                        </button>
                      )}
                      {task.status !== 'open' && (
                        <button type="button" className="btn sm" onClick={() => void taskStatus(task, 'open')} disabled={taskBusy === task.id}>
                          {taskBusy === task.id ? t('common.loading') : t('tasks.reopen')}
                        </button>
                      )}
                      <button type="button" className="btn sm" onClick={() => void removeTask(task.id)} disabled={taskBusy === task.id}>
                        {t('tasks.remove')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {closedTasks.length > 0 && (
              <p style={{ margin: '8px 0 0' }}>
                <button type="button" className="linkbtn" onClick={() => setShowClosed((v) => !v)}>
                  {showClosed ? t('tasks.hideClosed') : t('tasks.showClosed')}
                </button>
              </p>
            )}
          </>
        );
      })()}

      <div className="section-title">{t('gate.title')}</div>
      <div className="coach-card">
        <h4>{t('gate.heading')}</h4>
        <p className="helper" style={{ margin: '0 0 8px', maxWidth: 640 }}>{t('gate.hint')}</p>
        <label className="acct-check">
          <input type="checkbox" checked={gateEnabled} onChange={(e) => setGateEnabled(e.target.checked)} />
          <span><b>{t('gate.enable')}</b></span>
        </label>
        <div className="acct-gate-cols">
          <div>
            <div className="helper" style={{ fontWeight: 650, marginBottom: 4 }}>{t('gate.products')}</div>
            <div className="acct-checks">
              {PRODUCTS.map((p) => (
                <label key={p} className="acct-check">
                  <input type="checkbox" checked={gateProducts.includes(p)} onChange={() => setGateProducts((cur) => toggle(cur, p))} />
                  <span>{t(`product.${p}`)}</span>
                </label>
              ))}
            </div>
          </div>
          <div>
            <div className="helper" style={{ fontWeight: 650, marginBottom: 4 }}>{t('gate.skills')}</div>
            <div className="acct-checks">
              {SKILL_KEYS.map((k) => (
                <label key={k} className="acct-check">
                  <input type="checkbox" checked={gateSkills.includes(k)} onChange={() => setGateSkills((cur) => toggle(cur, k))} />
                  <span>{skillLabel(k, t)}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
        {gate?.active && gate.applies_to_me && (
          <p className="helper" style={{ marginTop: 8 }}>
            {t('gate.current', { products: gate.settings.products.length, skills: gate.settings.skills.length })}
            {gate.missing.length > 0 ? ` · ${t('gate.youMissing', { skills: gate.missing.map((s) => skillLabel(s, t)).join(', ') })}` : ''}
          </p>
        )}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
          <button type="button" className="btn primary sm" onClick={() => void saveGate()} disabled={gateBusy}>
            {gateBusy ? t('common.loading') : t('gate.save')}
          </button>
          {gateSaved && <span className="helper">{gateSaved}</span>}
          {gateError && <span className="err">{gateError}</span>}
        </div>
      </div>

      {detailError && <div className="form-error" style={{ marginTop: 10 }}>{t('coach.team.detailError')}</div>}
      {detail && (
        <div className="coach-replay">
          <div className="coach-replay-head">
            <h4>{detail.member.full_name || detail.member.email}</h4>
            <button type="button" className="btn sm" onClick={() => setDetail(null)}>{t('coach.close')}</button>
          </div>
          <div className="helper" style={{ marginBottom: 8 }}>
            {t('progress.readiness')}: {readinessLabel(detailReadiness)} · {t('coach.team.sessions')}: {detail.progress.totals.sessions} · {t('progress.avg')}: {detail.progress.totals.avg_score ?? '—'}
          </div>

          <div className="section-title">{t('coach.cert.title')}</div>
          <div className="coach-certs">
            {detail.certifications.map((c) => (
              <div key={c.skill} className={`coach-cert${c.certified ? ' on' : ''}`}>
                <div className="coach-cert-head">
                  <b>{skillLabel(c.skill, t)}</b>
                  <span className={`badge ${c.certified ? 'good' : 'low'}`}>
                    {c.certified ? t('coach.cert.badge') : t('coach.cert.notYet')}
                  </span>
                </div>
                {c.certified && (
                  <p className="helper" style={{ margin: '4px 0 0' }}>{c.score}/10 · {String(c.certified_at ?? '').slice(0, 10)}</p>
                )}
              </div>
            ))}
          </div>

          <div className="section-title">{t('progress.skills')}</div>
          {detail.progress.skills.every((s) => s.count === 0) ? (
            <p className="helper">{t('progress.noSkills')}</p>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {detail.progress.skills.map((s) => (
                <div key={s.key}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600, marginBottom: 3 }}>
                    <span>{t(`coach.skill.${s.key}`)}</span>
                    <span>{s.avg !== null ? `${s.avg}/10` : '—'}</span>
                  </div>
                  <div className="skillbar">
                    <i style={{ width: `${s.avg !== null ? Math.max(0, Math.min(10, s.avg)) * 10 : 0}%`, background: scoreColor((s.avg ?? 0) * 10) }} />
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="section-title">{t('progress.recent')}</div>
          {detail.progress.recent.length === 0 ? (
            <p className="helper">{t('coach.team.never')}</p>
          ) : (
            <ul className="steps" style={{ listStyle: 'none', paddingLeft: 0 }}>
              {detail.progress.recent.map((s) => (
                <li key={s.id} style={{ display: 'flex', gap: 10, alignItems: 'baseline', marginBottom: 6 }}>
                  <b style={{ color: scoreColor(s.score), minWidth: 30 }}>{s.score}</b>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13 }}>
                      {s.scenario && (SCENARIOS as readonly string[]).includes(s.scenario)
                        ? t(`coach.scenario.${s.scenario}`)
                        : t('coach.scenario.custom')}
                    </div>
                    {s.summary && <div className="helper">{s.summary}</div>}
                  </div>
                  <small className="muted">{String(s.created_at).slice(0, 10)}</small>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function BusinessCoachPanel({
  modelChoice,
  language,
  initialBusinessId,
  onPractice,
}: {
  modelChoice: string;
  language: 'en' | 'es';
  initialBusinessId?: string | null;
  onPractice: (prompt: string) => void;
}) {
  const { t } = useI18n();
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [businessId, setBusinessId] = useState(initialBusinessId ?? '');
  const [focus, setFocus] = useState('');
  const [brief, setBrief] = useState<BusinessCoachBrief | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setListLoading(true);
    setListError(false);
    try {
      const r = await api.businesses();
      setBusinesses(r.businesses);
      setBusinessId((prev) => {
        if (prev && r.businesses.some((b) => b.id === prev)) return prev;
        if (initialBusinessId && r.businesses.some((b) => b.id === initialBusinessId)) return initialBusinessId;
        return r.businesses[0]?.id ?? '';
      });
    } catch {
      setListError(true);
    } finally {
      setListLoading(false);
    }
  }, [initialBusinessId]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (initialBusinessId) setBusinessId(initialBusinessId);
  }, [initialBusinessId]);

  useEffect(() => {
    if (!businessId) {
      setBrief(null);
      return;
    }
    let alive = true;
    setBriefLoading(true);
    setError(null);
    api
      .businessCoachLatest(businessId)
      .then((r) => {
        if (alive) setBrief(r.brief);
      })
      .catch(() => {
        if (alive) setBrief(null);
      })
      .finally(() => {
        if (alive) setBriefLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [businessId]);

  async function build(e: FormEvent) {
    e.preventDefault();
    if (!businessId || busy) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.coachBusiness({
        business_id: businessId,
        focus: focus.trim() || null,
        language,
        model: modelChoice || null,
      });
      setBrief(res.brief);
    } catch {
      setError(t('coach.business.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panelpad">
      <p className="helper" style={{ marginBottom: 10 }}>{t('coach.business.hint')}</p>
      {listLoading ? (
        <div className="state-box">{t('biz.loading')}</div>
      ) : listError ? (
        <div className="form-error" role="alert">
          {t('coach.business.loadError')}{' '}
          <button type="button" className="btn sm" onClick={() => void loadList()}>{t('biz.refresh')}</button>
        </div>
      ) : businesses.length === 0 ? (
        <div className="state-box">{t('coach.business.noBusinesses')}</div>
      ) : (
        <>
          <form onSubmit={build} className="stack">
            <div className="grid2">
              <div className="field">
                <label htmlFor="coach-business">{t('coach.business.pick')}</label>
                <select id="coach-business" value={businessId} onChange={(e) => setBusinessId(e.target.value)} disabled={busy}>
                  {businesses.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} · {t(`biz.stage.${b.stage}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="coach-business-focus">{t('coach.business.focus')}</label>
                <input
                  id="coach-business-focus"
                  value={focus}
                  onChange={(e) => setFocus(e.target.value)}
                  placeholder={t('coach.business.focusPh')}
                  maxLength={300}
                  disabled={busy}
                />
              </div>
            </div>
            {error && <div className="form-error" role="alert">{error}</div>}
            <div className="row">
              <button type="submit" className="btn primary" disabled={busy || !businessId}>
                {busy ? t('coach.business.building') : t('coach.business.build')}
              </button>
              <small className="muted">{t('coach.business.estimateNote')}</small>
            </div>
          </form>

          {briefLoading ? (
            <div className="state-box" style={{ marginTop: 12 }}>{t('biz.loading')}</div>
          ) : brief ? (
            <div className="scorepanel" style={{ marginTop: 16 }}>
              <div className="section-title" style={{ marginTop: 0 }}>{t('coach.business.latest')}</div>
              <h3 style={{ margin: '0 0 6px' }}>{brief.headline}</h3>
              <p style={{ margin: '0 0 10px', fontSize: 14 }}>{brief.summary}</p>
              <small className="muted">
                {[brief.model, new Date(brief.created_at).toLocaleString()].filter(Boolean).join(' · ')}
              </small>

              {brief.priorities.length > 0 && (
                <>
                  <div className="section-title">{t('coach.business.priorities')}</div>
                  <div className="stack" style={{ gap: 8 }}>
                    {brief.priorities.map((p, i) => (
                      <div key={i}>
                        <b style={{ fontSize: 13 }}>{p.area}</b>
                        {p.why && <p className="helper" style={{ margin: '2px 0 0' }}>{p.why}</p>}
                        {p.action && <p style={{ margin: '2px 0 0', fontSize: 13 }}>{p.action}</p>}
                      </div>
                    ))}
                  </div>
                </>
              )}

              {brief.missing_info.length > 0 && (
                <>
                  <div className="section-title">{t('coach.business.missing')}</div>
                  <ul className="steps" style={{ margin: 0 }}>
                    {brief.missing_info.map((m, i) => (
                      <li key={i}>{m}</li>
                    ))}
                  </ul>
                </>
              )}

              {brief.meeting_plan.length > 0 && (
                <>
                  <div className="section-title">{t('coach.business.plan')}</div>
                  <div className="stack" style={{ gap: 8 }}>
                    {brief.meeting_plan.map((s, i) => (
                      <div key={i}>
                        <b style={{ fontSize: 13 }}>{s.section}</b>
                        <ul className="steps" style={{ margin: '2px 0 0' }}>
                          {s.points.map((p, j) => (
                            <li key={j}>{p}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {brief.talking_points.length > 0 && (
                <>
                  <div className="section-title">{t('coach.business.talking')}</div>
                  <ul className="steps" style={{ margin: 0 }}>
                    {brief.talking_points.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                </>
              )}

              {brief.compliance_notes.length > 0 && (
                <>
                  <div className="section-title">{t('coach.business.compliance')}</div>
                  <div className="stack" style={{ gap: 6 }}>
                    {brief.compliance_notes.map((c, i) => (
                      <div key={i} className="flagbox medium">{c}</div>
                    ))}
                  </div>
                </>
              )}

              {brief.practice_prompt && (
                <div className="row" style={{ marginTop: 12 }}>
                  <button type="button" className="btn primary sm" onClick={() => onPractice(brief.practice_prompt)}>
                    {t('coach.business.practice')}
                  </button>
                  <small className="muted">{t('coach.business.practiceHint')}</small>
                </div>
              )}
            </div>
          ) : (
            <p className="helper" style={{ marginTop: 12 }}>{t('coach.business.none')}</p>
          )}
        </>
      )}
    </div>
  );
}

type DrillMsg = { role: 'user' | 'assistant'; content: string };

function ObjectionTrainerPanel() {
  const { t } = useI18n();
  const [data, setData] = useState<CoachObjectionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [category, setCategory] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [passed, setPassed] = useState<string[]>([]);
  const [drill, setDrill] = useState(false);
  const [msgs, setMsgs] = useState<DrillMsg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [drillError, setDrillError] = useState(false);
  const [last, setLast] = useState<{ score: number; passed: boolean; feedback: string; tip: string; pass_score: number } | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api
      .coachObjections()
      .then((r) => {
        setData(r);
        setPassed(r.passed);
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [msgs.length, busy]);

  const objections = data?.objections ?? [];
  const shown = category ? objections.filter((o) => o.category === category) : objections;
  const selected: CoachObjection | undefined = objections.find((o) => o.key === selectedKey);

  function pick(key: string) {
    setSelectedKey(key);
    setDrill(false);
    setMsgs([]);
    setLast(null);
    setDrillError(false);
    setInput('');
  }

  function startDrill() {
    if (!selected) return;
    setDrill(true);
    setLast(null);
    setDrillError(false);
    setInput('');
    setMsgs([{ role: 'assistant', content: `“${selected.text}”` }]);
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!selected || text.length < 2 || busy || !drill) return;
    setDrillError(false);
    setBusy(true);
    const history = msgs.map((m) => ({ role: m.role, content: m.content }));
    setMsgs((prev) => [...prev, { role: 'user', content: text }]);
    setInput('');
    try {
      const res = await api.coachObjectionDrill({ key: selected.key, message: text, history });
      setMsgs((prev) => [...prev, { role: 'assistant', content: res.reply }]);
      setLast({ score: res.score, passed: res.passed, feedback: res.feedback, tip: res.tip, pass_score: res.pass_score });
      if (res.passed) setPassed((prev) => (prev.includes(selected.key) ? prev : [...prev, selected.key]));
    } catch {
      setDrillError(true);
    } finally {
      setBusy(false);
    }
  }

  const fields: [string, keyof CoachObjection][] = [
    ['obj.meaning', 'meaning'], ['obj.avoid', 'avoid'], ['obj.response', 'response'], ['obj.alternative', 'alternative'],
    ['obj.followUp', 'follow_up'], ['obj.principle', 'principle'], ['obj.nextStep', 'next_step'], ['obj.compliance', 'compliance'],
  ];

  return (
    <div className="panelpad">
      <h3>{t('obj.title')}</h3>
      <p className="sub">{t('obj.sub')}</p>
      {loadError && <div className="form-error">{t('obj.loadError')}</div>}
      {loading ? (
        <p className="helper">{t('common.loading')}</p>
      ) : objections.length === 0 ? (
        <p className="helper">{t('obj.empty')}</p>
      ) : (
        <>
          <div className="coachbar" style={{ marginBottom: 10 }}>
            <div className="field" style={{ maxWidth: 320, marginBottom: 0 }}>
              <label htmlFor="obj-cat">{t('obj.category')}</label>
              <select id="obj-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">{t('obj.all')}</option>
                {(data?.categories ?? []).map((c) => (
                  <option key={c.key} value={c.key}>{c.name}</option>
                ))}
              </select>
            </div>
            <span className="badge mid">{t('obj.passScore', { n: data?.pass_score ?? 0 })}</span>
          </div>
          <div className="coach-studio-grid">
            <div className="coach-card">
              <h4>{t('obj.title')}</h4>
              <div className="stack" style={{ gap: 6 }}>
                {shown.map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    className={`btn sm${selectedKey === o.key ? ' primary' : ''}`}
                    style={{ textAlign: 'left' }}
                    onClick={() => pick(o.key)}
                  >
                    {o.title}
                    {passed.includes(o.key) && <span className="badge good" style={{ marginLeft: 6 }}>{t('obj.proficient')}</span>}
                  </button>
                ))}
              </div>
            </div>
            <div className="stack" style={{ gap: 12 }}>
              {!selected ? (
                <p className="helper">{t('obj.pick')}</p>
              ) : (
                <>
                  <div className="coach-card">
                    <h4>{selected.title}</h4>
                    <p className="helper" style={{ margin: '0 0 8px' }}>{t('obj.say')}:</p>
                    <p style={{ margin: '0 0 10px', fontSize: 14 }}><b>“{selected.text}”</b></p>
                    <div className="coach-persona">
                      {fields.map(([label, key]) =>
                        String(selected[key] ?? '') ? (
                          <div key={key}>
                            <span>{t(label)}</span>
                            <p>{String(selected[key])}</p>
                          </div>
                        ) : null,
                      )}
                    </div>
                    <div className="row" style={{ marginTop: 10 }}>
                      <button type="button" className="btn primary sm" onClick={startDrill} disabled={busy}>
                        {drill ? t('obj.restart') : t('obj.startDrill')}
                      </button>
                    </div>
                  </div>
                  {drill && (
                    <div className="coach-card">
                      <div className="chatlog" style={{ maxHeight: 320 }}>
                        {msgs.map((m, i) => (
                          <div key={i} className={`chatmsg ${m.role === 'user' ? 'out' : 'in'}`}>
                            <div className="bubble">{m.content}</div>
                            <small>{m.role === 'user' ? t('obj.you') : t('obj.prospect')}</small>
                          </div>
                        ))}
                        {busy && <div className="chatmsg in"><div className="bubble">{t('obj.busy')}</div></div>}
                        <div ref={endRef} />
                      </div>
                      {last && (
                        <div className="scorepanel" style={{ marginTop: 10, background: 'var(--soft)' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <b>{t('obj.score')}: {last.score}/10</b>
                            <span className={`badge ${last.passed ? 'good' : 'mid'}`}>
                              {last.passed ? t('obj.proficient') : `${last.pass_score}/10`}
                            </span>
                          </div>
                          <p style={{ margin: '6px 0 0', fontSize: 13 }}>{last.passed ? t('obj.passed') : t('obj.notYet')}</p>
                          {last.feedback && <p style={{ margin: '6px 0 0', fontSize: 13 }}><b>{t('obj.feedback')}:</b> {last.feedback}</p>}
                          {last.tip && <p style={{ margin: '4px 0 0', fontSize: 13 }}><b>{t('obj.tip')}:</b> {last.tip}</p>}
                        </div>
                      )}
                      {drillError && <div className="form-error" style={{ marginTop: 8 }}>{t('obj.error')}</div>}
                      <form className="noteform" style={{ margin: '10px 0 0' }} onSubmit={send}>
                        <textarea
                          value={input}
                          onChange={(e) => setInput(e.target.value)}
                          placeholder={t('obj.inputPh')}
                          aria-label={t('obj.inputPh')}
                          maxLength={1500}
                        />
                        <div className="row">
                          <button type="submit" className="btn primary sm" disabled={busy || input.trim().length < 2}>
                            {busy ? t('obj.busy') : t('obj.send')}
                          </button>
                        </div>
                      </form>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const COACH_TABS = ['roleplay', 'score', 'case', 'objections', 'business', 'progress', 'tasks', 'scripts', 'study', 'knowledge', 'team', 'control'] as const;
type CoachTab = (typeof COACH_TABS)[number];

export function CoachPage({
  role,
  initialTab,
  onTabChange,
  initialLeadId,
  initialBusinessId,
}: {
  role: string;
  initialTab?: string | null;
  onTabChange?: (tab: string) => void;
  initialLeadId?: string | null;
  initialBusinessId?: string | null;
}) {
  const { t, lang } = useI18n();
  const isAdmin = role === 'owner' || role === 'admin';
  const langCode: 'en' | 'es' = lang === 'es' ? 'es' : 'en';
  const publishedScenarios = usePublishedScenarios();
  const [practiceName, setPracticeName] = useState<string | null>(null);
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [tab, setTab] = useState<CoachTab>(() =>
    initialTab && (COACH_TABS as readonly string[]).includes(initialTab) ? (initialTab as CoachTab) : 'roleplay',
  );

  function changeTab(next: CoachTab) {
    setTab(next);
    onTabChange?.(next);
  }

  // Deep link: #/coach?tab=team opens that tab (the team tab needs an admin role).
  useEffect(() => {
    if (!initialTab || !(COACH_TABS as readonly string[]).includes(initialTab)) return;
    if ((initialTab === 'team' || initialTab === 'control') && !isAdmin) return;
    setTab(initialTab as CoachTab);
  }, [initialTab, isAdmin]);

  // Deep link: #/coach?lead=<id> builds a role-play from a real lead record.
  useEffect(() => {
    if (!initialLeadId) return;
    let alive = true;
    api
      .leadDetail(initialLeadId)
      .then((res) => {
        if (!alive) return;
        const l = res.lead;
        const name = `${l.first_name} ${l.last_name}`.trim() || 'the prospect';
        const place = [l.city, l.state].filter(Boolean).join(', ');
        const product = l.product_interest ? t(`product.${l.product_interest}`) : '';
        const stage = t(`stage.${l.status}`);
        const parts: string[] = [`A life insurance prospect named ${name}${place ? ` from ${place}` : ''}.`];
        if (product && !product.startsWith('product.')) parts.push(`Asked about ${product}.`);
        if (stage && !stage.startsWith('stage.')) parts.push(`Lead stage: ${stage}.`);
        if (l.source_label) parts.push(`Lead source: ${l.source_label}.`);
        const lastCall = [...(res.activities ?? [])].reverse().find((a) => a.type === 'call' && a.body);
        if (lastCall?.body) parts.push(`Note from the last call: ${lastCall.body.replace(/\s+/g, ' ').slice(0, 240)}`);
        if (l.next_step_label) parts.push(`The agent planned this next step: ${l.next_step_label}.`);
        parts.push('React like a real person from this lead record. Do not mention this record.');
        updateTurns(() => []);
        setFeedback(null);
        setScoreError(null);
        setAskError(false);
        setHint(null);
        setPersona(null);
        setCustomScenario(parts.join(' '));
        setScenario('custom');
        setPracticeName(name);
        changeTab('roleplay');
      })
      .catch(() => {
        if (alive) setPracticeName(null);
      });
    return () => {
      alive = false;
    };
    // Run once for each lead deep link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialLeadId]);
  const [modelChoice, setModelChoice] = useState<string>(() => getAiModel() ?? '');

  // Studio (role-play)
  const [scenario, setScenario] = useState<Scenario | 'custom'>('final_expense');
  const [category, setCategory] = useState<ScenarioCategory | 'all'>('all');
  const [customScenario, setCustomScenario] = useState('');
  const [persona, setPersona] = useState<CoachPersona | null>(null);
  const [difficulty, setDifficulty] = useState<Difficulty>('normal');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [askError, setAskError] = useState(false);
  const [feedback, setFeedback] = useState<CallScore | null>(null);
  const [scoring, setScoring] = useState(false);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const [hint, setHint] = useState<LiveSuggestion | null>(null);
  const [hintBusy, setHintBusy] = useState(false);
  const [hintError, setHintError] = useState(false);
  const [speak, setSpeak] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceName, setVoiceName] = useState('');
  const [showBasicVoices, setShowBasicVoices] = useState(false);
  const [speechStatus, setSpeechStatus] = useState<SpeechStatus | null>(null);
  const [voiceSource, setVoiceSource] = useState<VoiceSource>(() => getVoiceSourcePref().source);
  const [serverVoiceChoice, setServerVoiceChoice] = useState<{ open_source?: string; paid?: string }>(() => {
    const pref = getVoiceSourcePref();
    return { open_source: pref.open_source, paid: pref.paid };
  });
  const [rate, setRate] = useState(1);
  const [listening, setListening] = useState(false);
  const [micMessage, setMicMessage] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);

  // Live voice call: the prospect speaks, the mic opens again after each answer.
  const [liveOn, setLiveOn] = useState(false);
  const [livePhase, setLivePhase] = useState<LivePhase>('idle');
  const [interim, setInterim] = useState('');

  // Scenario builder and saved scenarios
  const [idea, setIdea] = useState('');
  const [builderProduct, setBuilderProduct] = useState('');
  const [building, setBuilding] = useState(false);
  const [buildError, setBuildError] = useState(false);
  const [presets, setPresets] = useState<CoachScenarioPreset[]>([]);
  const [saveName, setSaveName] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetNotice, setPresetNotice] = useState<string | null>(null);
  const [presetError, setPresetError] = useState(false);

  const chatRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const turnsRef = useRef<Turn[]>([]);
  const liveRef = useRef(false);
  const liveConfigRef = useRef<LiveConfig | null>(null);
  const liveHeardRef = useRef('');
  const liveSpeechSeqRef = useRef(0);
  const liveSilenceRef = useRef<number | null>(null);
  const liveRetryRef = useRef<number | null>(null);
  const liveSpeakGuardRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const speechAbortRef = useRef(0);

  // Score a pasted transcript
  const [transcript, setTranscript] = useState('');
  const [scoreScenario, setScoreScenario] = useState<Scenario | ''>('');
  const [pasteScore, setPasteScore] = useState<CallScore | null>(null);
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteError, setPasteError] = useState(false);

  useEffect(() => {
    api.aiStatus().then(setStatus).catch(() => setStatus(EMPTY_STATUS));
    api.coachScenarios().then((r) => setPresets(r.scenarios)).catch(() => setPresets([]));
    api.speechStatus().then(setSpeechStatus).catch(() => setSpeechStatus(null));
  }, []);

  // The saved voice choice is shared by read-aloud and the live call, and follows the UI language.
  useEffect(() => {
    setVoiceName(getStoredVoice(lang === 'es' ? 'es' : 'en'));
  }, [lang]);

  useEffect(() => {
    // Scroll only the chat box, so the page does not jump while the agent types.
    const el = chatRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns.length, busy, hint]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const load = () => setVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.addEventListener('voiceschanged', load);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', load);
      liveRef.current = false;
      if (liveSilenceRef.current) window.clearTimeout(liveSilenceRef.current);
      if (liveRetryRef.current) window.clearTimeout(liveRetryRef.current);
      if (liveSpeakGuardRef.current) window.clearTimeout(liveSpeakGuardRef.current);
      recognitionRef.current?.stop();
      stopAudio();
    };
  }, []);

  const callActive = turns.length > 0 && !feedback;
  useEffect(() => {
    if (!callActive) {
      setElapsed(0);
      return;
    }
    const timer = window.setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [callActive]);

  function chooseModel(id: string) {
    setModelChoice(id);
    setAiModel(id || null);
  }

  function updateTurns(updater: (prev: Turn[]) => Turn[]) {
    const next = updater(turnsRef.current);
    turnsRef.current = next;
    setTurns(next);
  }

  function clearLiveTimers() {
    if (liveSilenceRef.current) { window.clearTimeout(liveSilenceRef.current); liveSilenceRef.current = null; }
    if (liveRetryRef.current) { window.clearTimeout(liveRetryRef.current); liveRetryRef.current = null; }
    if (liveSpeakGuardRef.current) { window.clearTimeout(liveSpeakGuardRef.current); liveSpeakGuardRef.current = null; }
  }

  function pickVoice(): SpeechSynthesisVoice | undefined {
    // Prefer a natural voice. Never default to a robotic legacy voice when a human one exists.
    return pickHumanVoice(voices, lang === 'es' ? 'es' : 'en', voiceName);
  }

  /** Stop the browser voice and any server audio that is playing or loading. */
  function stopAudio() {
    speechAbortRef.current += 1;
    if (audioRef.current) {
      try { audioRef.current.pause(); } catch { /* ignore */ }
      audioRef.current.src = '';
      audioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  }

  /** Which voice source will speak now: the open-source worker, paid voices or the browser. */
  function activeSource(): 'open_source' | 'paid' | 'browser' {
    const open = speechStatus?.open_source.available ?? false;
    const paid = speechStatus?.paid.available ?? false;
    if (voiceSource === 'browser') return 'browser';
    if (voiceSource === 'open_source') return open ? 'open_source' : 'browser';
    if (voiceSource === 'paid') return paid ? 'paid' : 'browser';
    return open ? 'open_source' : paid ? 'paid' : 'browser';
  }

  function serverVoicesFor(src: 'open_source' | 'paid') {
    const code = lang === 'es' ? 'es' : 'en';
    return (speechStatus?.voices ?? []).filter((v) => v.provider === src && (v.lang === code || v.lang === 'multi'));
  }

  function selectedServerVoiceId(src: 'open_source' | 'paid'): string {
    const list = serverVoicesFor(src);
    const saved = serverVoiceChoice[src];
    if (saved && list.some((v) => v.id === saved)) return saved;
    return list[0]?.id ?? '';
  }

  function chooseSource(next: VoiceSource) {
    setVoiceSource(next);
    const pref = getVoiceSourcePref();
    storeVoiceSourcePref({ ...pref, source: next });
  }

  function chooseServerVoice(src: 'open_source' | 'paid', id: string) {
    const next = { ...serverVoiceChoice, [src]: id };
    setServerVoiceChoice(next);
    const pref = getVoiceSourcePref();
    storeVoiceSourcePref({ ...pref, ...next, source: voiceSource });
  }

  function browserSay(text: string, onDone?: () => void) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      onDone?.();
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang === 'es' ? 'es-US' : 'en-US';
      const picked = pickVoice();
      if (picked) u.voice = picked;
      u.rate = rate;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (liveSpeakGuardRef.current) { window.clearTimeout(liveSpeakGuardRef.current); liveSpeakGuardRef.current = null; }
        onDone?.();
      };
      u.onend = finish;
      u.onerror = finish;
      if (onDone) {
        // Some mobile browsers do not fire onend. Continue the call after a safe wait.
        const wait = Math.max(4000, text.split(/\s+/).length * 420 + 2500);
        liveSpeakGuardRef.current = window.setTimeout(finish, wait);
      }
      window.speechSynthesis.speak(u);
      window.speechSynthesis.resume?.();
    } catch {
      onDone?.();
    }
  }

  function say(text: string, onDone?: () => void) {
    const src = activeSource();
    if (src === 'browser') {
      stopAudio();
      browserSay(text, onDone);
      return;
    }
    stopAudio();
    const token = speechAbortRef.current;
    const voice = selectedServerVoiceId(src) || null;
    const language = lang === 'es' ? 'es' : 'en';
    void (async () => {
      let res: QuickSpeechResult;
      try {
        res = await api.speak({ text, provider: src, voice, language });
      } catch {
        res = { status: 'failed' };
      }
      if (res.status === 'queued' && res.job_id) {
        const jobId = res.job_id;
        const deadline = Date.now() + 40000;
        while (token === speechAbortRef.current && res.status === 'queued' && Date.now() < deadline) {
          await new Promise((r) => window.setTimeout(r, 650));
          if (token !== speechAbortRef.current) break;
          try {
            res = await api.speechJob(jobId);
          } catch {
            res = { status: 'failed' };
          }
        }
      }
      if (token !== speechAbortRef.current) return;
      if (res.status === 'done' && res.audio_base64 && res.audio_mime) {
        const a = new Audio(`data:${res.audio_mime};base64,${res.audio_base64}`);
        a.playbackRate = Math.min(1.3, Math.max(0.7, rate));
        audioRef.current = a;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          if (audioRef.current === a) audioRef.current = null;
          if (token === speechAbortRef.current) onDone?.();
        };
        const fallback = () => {
          if (done) return;
          done = true;
          if (audioRef.current === a) audioRef.current = null;
          if (token === speechAbortRef.current) browserSay(text, onDone);
        };
        a.onended = finish;
        a.onerror = fallback;
        try {
          await a.play();
        } catch {
          fallback();
        }
        return;
      }
      // The voice service failed or timed out. Use the browser voice so the call continues.
      if (token === speechAbortRef.current) browserSay(text, onDone);
    })();
  }

  function toggleSpeak() {
    setSpeak((prev) => {
      const next = !prev;
      if (!next) stopAudio();
      return next;
    });
  }

  function scenarioPayload() {
    if (scenario === 'custom') {
      return { scenario: null, custom_scenario: customScenario.trim() || null };
    }
    return { scenario, custom_scenario: null };
  }

  function stopListening() {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    setListening(false);
  }

  function reset() {
    if (liveRef.current) stopLive(false);
    updateTurns(() => []);
    setInput('');
    setFeedback(null);
    setScoreError(null);
    setAskError(false);
    setHint(null);
    setHintError(false);
    setMicMessage(null);
    stopListening();
    stopAudio();
  }

  function liveSupported(): boolean {
    if (typeof window === 'undefined') return false;
    const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
    return Boolean(w.SpeechRecognition ?? w.webkitSpeechRecognition);
  }

  function cancelLiveListen() {
    if (liveSilenceRef.current) { window.clearTimeout(liveSilenceRef.current); liveSilenceRef.current = null; }
    if (liveRetryRef.current) { window.clearTimeout(liveRetryRef.current); liveRetryRef.current = null; }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try { rec.stop(); } catch { /* ignore */ }
    }
    liveHeardRef.current = '';
    setInterim('');
    setListening(false);
  }

  function stopLive(score: boolean) {
    const wasLive = liveRef.current;
    liveRef.current = false;
    liveSpeechSeqRef.current += 1;
    setLiveOn(false);
    setLivePhase('idle');
    liveHeardRef.current = '';
    setInterim('');
    cancelLiveListen();
    clearLiveTimers();
    stopAudio();
    if (wasLive && score && turnsRef.current.length >= 2) void getFeedback();
  }

  function startLiveListenAfter(ms: number) {
    if (liveRetryRef.current) window.clearTimeout(liveRetryRef.current);
    liveRetryRef.current = window.setTimeout(() => {
      liveRetryRef.current = null;
      if (liveRef.current) startLiveListen();
    }, ms);
  }

  function startLiveListen() {
    if (!liveRef.current) return;
    clearLiveTimers();
    liveHeardRef.current = '';
    setInterim('');
    const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      setMicMessage(t('coach.liveUnsupported'));
      stopLive(false);
      return;
    }
    const rec = new Ctor();
    rec.lang = lang === 'es' ? 'es-US' : 'en-US';
    rec.interimResults = true;
    rec.continuous = true;
    let ended = false;
    rec.onresult = (e) => {
      let heard = '';
      for (let i = 0; i < e.results.length; i += 1) heard += e.results[i][0].transcript;
      liveHeardRef.current = heard.trim();
      setInterim(liveHeardRef.current);
      if (liveSilenceRef.current) window.clearTimeout(liveSilenceRef.current);
      liveSilenceRef.current = null;
      if (liveHeardRef.current) {
        // Send the agent's turn after a short pause in speech.
        liveSilenceRef.current = window.setTimeout(() => finishLiveTurn(), 1100);
      }
    };
    rec.onerror = (ev) => {
      const code = String((ev as { error?: string } | null)?.error ?? '');
      if (code === 'aborted' || code === 'no-speech') return;
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        setMicMessage(t('coach.liveNoMic'));
        stopLive(false);
        return;
      }
      setMicMessage(t('coach.liveNetwork'));
      ended = true;
      if (recognitionRef.current === rec) recognitionRef.current = null;
      setListening(false);
      startLiveListenAfter(700);
    };
    rec.onend = () => {
      if (ended) return;
      ended = true;
      if (recognitionRef.current === rec) recognitionRef.current = null;
      setListening(false);
      if (!liveRef.current) return;
      if (liveSilenceRef.current !== null) return; // the silence timer sends the turn
      if (liveHeardRef.current.trim()) {
        void finishLiveTurn();
        return;
      }
      // The browser closed the mic after silence. Open it again.
      startLiveListenAfter(350);
    };
    recognitionRef.current = rec;
    try {
      rec.start();
      setListening(true);
      setLivePhase('listening');
    } catch {
      startLiveListenAfter(500);
    }
  }

  function finishLiveTurn() {
    if (!liveRef.current) return;
    const text = liveHeardRef.current.trim();
    cancelLiveListen();
    if (!text) {
      startLiveListenAfter(300);
      return;
    }
    void sendLiveTurn(text);
  }

  async function sendLiveTurn(text: string) {
    const cfg = liveConfigRef.current;
    if (!liveRef.current || !cfg) return;
    setAskError(false);
    setLivePhase('thinking');
    const history = turnsRef.current.slice(-20).map((m) => ({ role: m.role, content: m.content }));
    updateTurns((prev) => [...prev, { role: 'user', content: text }]);
    try {
      const res = await api.aiCoach({
        scenario: cfg.scenario,
        custom_scenario: cfg.custom_scenario,
        difficulty: cfg.difficulty,
        message: text,
        history,
        model: cfg.model,
      });
      if (!liveRef.current) return;
      updateTurns((prev) => [...prev, { role: 'assistant', content: res.reply, model: res.model }]);
      setLivePhase('speaking');
      const seq = liveSpeechSeqRef.current + 1;
      liveSpeechSeqRef.current = seq;
      say(res.reply, () => {
        if (liveRef.current && liveSpeechSeqRef.current === seq) startLiveListen();
      });
    } catch {
      if (liveRef.current) {
        setAskError(true);
        stopLive(false);
      }
    }
  }

  function interruptLive() {
    if (!liveRef.current) return;
    liveSpeechSeqRef.current += 1;
    stopAudio();
    clearLiveTimers();
    setLivePhase('listening');
    startLiveListenAfter(150);
  }

  async function startLive() {
    if (liveRef.current) return;
    if (scenario === 'custom' && customScenario.trim().length < 5) {
      setAskError(true);
      return;
    }
    if (!liveSupported()) {
      setMicMessage(t('coach.liveUnsupported'));
      return;
    }
    setAskError(false);
    setScoreError(null);
    setFeedback(null);
    setHint(null);
    setHintError(false);
    setMicMessage(null);
    stopListening();
    clearLiveTimers();
    updateTurns(() => []);
    liveHeardRef.current = '';
    setInterim('');
    liveSpeechSeqRef.current += 1;
    liveConfigRef.current = { ...scenarioPayload(), difficulty, model: modelChoice || null };
    liveRef.current = true;
    setLiveOn(true);
    setLivePhase('thinking');
    try {
      const res = await api.aiCoach({
        ...liveConfigRef.current,
        message: '[Stage direction: you are the customer. The insurance agent just called you. Pick up the phone and greet the agent in character as the customer.]',
        history: [],
      });
      if (!liveRef.current) return;
      updateTurns(() => [{ role: 'assistant', content: res.reply, model: res.model }]);
      setLivePhase('speaking');
      const seq = liveSpeechSeqRef.current + 1;
      liveSpeechSeqRef.current = seq;
      say(res.reply, () => {
        if (liveRef.current && liveSpeechSeqRef.current === seq) startLiveListen();
      });
    } catch {
      if (liveRef.current) {
        liveRef.current = false;
        setLiveOn(false);
        setLivePhase('idle');
        setAskError(true);
      }
    }
  }

  function toggleTalk() {
    if (listening) {
      stopListening();
      return;
    }
    const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      setMicMessage(t('coach.micUnsupported'));
      return;
    }
    const base = input.trim();
    const rec = new Ctor();
    rec.lang = lang === 'es' ? 'es-US' : 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (e) => {
      let heard = '';
      for (let i = 0; i < e.results.length; i += 1) heard += e.results[i][0].transcript;
      setInput(`${base ? `${base} ` : ''}${heard.trim()}`);
    };
    rec.onerror = () => {
      setMicMessage(t('coach.micError'));
      setListening(false);
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    try {
      rec.start();
      setMicMessage(null);
      setListening(true);
    } catch {
      setMicMessage(t('coach.micError'));
      setListening(false);
    }
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    if (scenario === 'custom' && customScenario.trim().length < 5) {
      setAskError(true);
      return;
    }
    setAskError(false);
    setFeedback(null);
    setScoreError(null);
    setHint(null);
    setHintError(false);
    setBusy(true);
    if (liveRef.current) {
      cancelLiveListen();
      setLivePhase('thinking');
    }
    const history = turnsRef.current.slice(-20).map((m) => ({ role: m.role, content: m.content }));
    updateTurns((prev) => [...prev, { role: 'user', content: text }]);
    setInput('');
    try {
      const res = await api.aiCoach({ ...scenarioPayload(), difficulty, message: text, history, model: modelChoice || null });
      updateTurns((prev) => [...prev, { role: 'assistant', content: res.reply, model: res.model }]);
      if (liveRef.current) {
        setLivePhase('speaking');
        const seq = liveSpeechSeqRef.current + 1;
        liveSpeechSeqRef.current = seq;
        say(res.reply, () => {
          if (liveRef.current && liveSpeechSeqRef.current === seq) startLiveListen();
        });
      } else if (speak) {
        say(res.reply);
      }
    } catch {
      setAskError(true);
      if (liveRef.current) stopLive(false);
    } finally {
      setBusy(false);
    }
  }

  async function getHint() {
    if (hintBusy || turns.length === 0) return;
    setHintError(false);
    setHintBusy(true);
    try {
      const res = await api.aiLiveSuggest({
        lead_id: null,
        transcript: turns.slice(-14).map((m) => ({ speaker: m.role === 'user' ? 'agent' : 'client', text: m.content })),
        model: modelChoice || null,
      });
      setHint(res);
    } catch {
      setHintError(true);
    } finally {
      setHintBusy(false);
    }
  }

  async function getFeedback() {
    if (scoring) return;
    const text = turns
      .map((m) => `${m.role === 'user' ? 'Agent' : 'Prospect'}: ${m.content}`)
      .join('\n');
    if (text.length < 20) {
      setScoreError(t('coach.needMore'));
      return;
    }
    if (scenario === 'custom' && customScenario.trim().length < 5) {
      setScoreError(t('coach.customPlaceholder'));
      return;
    }
    setScoreError(null);
    setAskError(false);
    setScoring(true);
    try {
      const res = await api.aiScore({ ...scenarioPayload(), difficulty, source: 'roleplay', transcript: text, model: modelChoice || null });
      setFeedback(res);
    } catch {
      setScoreError(t('coach.scoreError'));
    } finally {
      setScoring(false);
    }
  }

  function practice(next: string) {
    if (!(SCENARIOS as readonly string[]).includes(next)) return;
    setScenario(next as Scenario);
    setPersona(null);
    reset();
    changeTab('roleplay');
  }

  function practiceBusiness(prompt: string) {
    const text = prompt.trim().slice(0, 500);
    if (text.length < 5) return;
    setScenario('custom');
    setCustomScenario(text);
    setPersona(null);
    setPracticeName(null);
    reset();
    changeTab('roleplay');
  }

  async function buildScenario() {
    const text = idea.trim();
    if (text.length < 5 || building) return;
    setBuildError(false);
    setPresetError(false);
    setPresetNotice(null);
    setBuilding(true);
    try {
      const res = await api.coachScenarioGenerate({
        idea: text,
        difficulty,
        product: builderProduct || null,
        language: langCode,
        model: modelChoice || null,
      });
      reset();
      setPersona(res.persona);
      setCustomScenario(res.summary);
      setScenario('custom');
      setSaveName(res.persona.name || '');
      const opening = res.persona.opening_line;
      if (opening) {
        updateTurns(() => [{ role: 'assistant', content: opening, model: res.model }]);
        if (speak) say(opening);
      }
    } catch {
      setBuildError(true);
    } finally {
      setBuilding(false);
    }
  }

  async function saveScenario() {
    const name = saveName.trim();
    if (!name || customScenario.trim().length < 5 || savingPreset) {
      setPresetError(true);
      return;
    }
    setPresetError(false);
    setPresetNotice(null);
    setSavingPreset(true);
    try {
      const res = await api.saveCoachScenario({
        name,
        scenario: customScenario.trim(),
        difficulty,
        persona,
      });
      setPresets((prev) => [res.scenario, ...prev.filter((x) => x.id !== res.scenario.id)]);
      setPresetNotice(t('coach.presetSaved'));
    } catch {
      setPresetError(true);
    } finally {
      setSavingPreset(false);
    }
  }

  async function deletePreset(id: string) {
    if (!window.confirm(t('coach.presetDeleteConfirm'))) return;
    setPresetError(false);
    setPresetNotice(null);
    try {
      await api.deleteCoachScenario(id);
      setPresets((prev) => prev.filter((x) => x.id !== id));
    } catch {
      setPresetError(true);
    }
  }

  async function sharePreset(p: CoachScenarioPreset) {
    setPresetError(false);
    setPresetNotice(null);
    try {
      const res = await api.shareCoachScenario(p.id, !p.is_shared);
      setPresets((prev) => prev.map((x) => (x.id === p.id ? { ...x, is_shared: res.shared } : x)));
    } catch {
      setPresetError(true);
    }
  }

  function usePreset(p: CoachScenarioPreset) {
    setScenario('custom');
    setCustomScenario(p.scenario);
    setPersona(p.persona);
    if ((DIFFICULTIES as readonly string[]).includes(p.difficulty ?? '')) setDifficulty(p.difficulty as Difficulty);
    setSaveName(p.name);
    setPresetNotice(null);
    reset();
    changeTab('roleplay');
  }

  async function scoreTranscript(e: FormEvent) {
    e.preventDefault();
    const text = transcript.trim();
    if (text.length < 10 || pasteBusy) return;
    setPasteError(false);
    setPasteBusy(true);
    try {
      const res = await api.aiScore({
        scenario: scoreScenario || null,
        custom_scenario: null,
        difficulty,
        source: 'transcript',
        transcript: text,
        model: modelChoice || null,
      });
      setPasteScore(res);
    } catch {
      setPasteError(true);
    } finally {
      setPasteBusy(false);
    }
  }

  if (!status) {
    return <div className="panel"><div className="state-box">{t('common.loading')}</div></div>;
  }

  const speakingSource = activeSource();
  const speakingServer: 'open_source' | 'paid' | null = speakingSource === 'browser' ? null : speakingSource;
  const browserVoiceList = listVoices(voices, lang === 'es' ? 'es' : 'en', showBasicVoices);
  const hasHiddenBrowserVoices =
    listVoices(voices, lang === 'es' ? 'es' : 'en', false).length <
    listVoices(voices, lang === 'es' ? 'es' : 'en', true).length;

  return (
    <div className="aistudio coachpage">
      <div className="aihero">
        <div className="aihero-main">
          <span className="aihero-ico"><Icon name="target" size={26} /></span>
          <div className="aihero-txt">
            <span className="aihero-tag">{t('coach.heroTag')}</span>
            <h1>{t('coach.title')}</h1>
            <p>{t('coach.subtitle')}</p>
          </div>
        </div>
        {(status.providers ?? []).length > 0 && (
          <div className="aihero-stats">
            {(status.providers ?? []).map((p) => (
              <Hint key={p.key} title={t('ai.howTitle')} text={t('ai.provider.how')}>
                <span className={`aihero-stat${p.configured ? ' on' : ''}`}>
                  <span className="aihero-dot" />
                  <span>
                    <b>{p.label}</b>
                    <small>{p.configured ? t('coach.providerOn') : t('coach.providerOff')}</small>
                  </span>
                </span>
              </Hint>
            ))}
          </div>
        )}
      </div>

      {!status.configured && (
        <div className="ai-note">
          <span className="ai-note-ico"><Icon name="sparkles" size={16} /></span>
          <div className="ai-note-txt">
            <b>{t('ai.notConfiguredTitle')}</b>
            <p>{t('ai.notConfiguredBody')}</p>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="coach-modelbar">
          <ModelSelect models={status.models} value={modelChoice} onChange={chooseModel} />
          <Hint title={t('ai.howTitle')} text={t('ai.provider.how')}>
            <span className="hint-q" aria-hidden="true">?</span>
            <span className="hint-link">{t('media.engine.howLink')}</span>
          </Hint>
        </div>
        <div className="tabs ai-tabs" role="tablist">
          {(
            [
              ['roleplay', 'coach.tab.roleplay'],
              ['score', 'coach.tab.score'],
              ['case', 'coach.tab.case'],
              ['business', 'coach.tab.business'],
              ['progress', 'coach.tab.progress'],
              ['tasks', 'coach.tab.tasks'],
              ['objections', 'coach.tab.objections'],
              ['scripts', 'coach.tab.scripts'],
              ...(isAdmin ? ([['team', 'coach.tab.team'], ['control', 'coach.tab.control']] as const) : []),
              ['study', 'coach.tab.study'],
              ['knowledge', 'coach.tab.knowledge'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`tab${tab === key ? ' on' : ''}`}
              onClick={() => changeTab(key)}
            >
              {t(label)}
            </button>
          ))}
        </div>

        {tab === 'roleplay' && (
          <div className="panelpad">
            <div className="coach-studio-grid">
              <div className="coach-main">
                {practiceName && (
                  <p className="helper" style={{ margin: '0 0 8px' }}>{t('coach.practiceFrom', { name: practiceName })}</p>
                )}
                <div className="field" style={{ marginBottom: 0 }}>
                  <label htmlFor="coach-scenario">{t('coach.scenario')}</label>
                  <select
                    id="coach-scenario"
                    value={scenario}
                    disabled={liveOn}
                    onChange={(e) => {
                      setScenario(e.target.value as Scenario | 'custom');
                      reset();
                    }}
                  >
                    {(publishedScenarios ?? defaultScenarioChoices()).map((s) => (
                      <option key={s.key} value={s.key}>{scenarioLabel(s, t)}</option>
                    ))}
                    <option value="custom">{t('coach.scenario.custom')}</option>
                  </select>
                </div>

                {scenario === 'custom' && (
                  <div className="field" style={{ marginTop: 10, marginBottom: 0 }}>
                    <label htmlFor="coach-custom">{t('coach.scenario.custom')}</label>
                    <textarea
                      id="coach-custom"
                      value={customScenario}
                      onChange={(e) => setCustomScenario(e.target.value)}
                      placeholder={t('coach.customPlaceholder')}
                      maxLength={500}
                      style={{ minHeight: 64 }}
                    />
                  </div>
                )}

                <div className={`coach-livebar${liveOn ? ' on' : ''}`}>
                  {!liveOn ? (
                    <>
                      <button type="button" className="btn primary coach-livebtn" onClick={() => void startLive()} disabled={busy}>
                        {t('coach.liveStart')}
                      </button>
                      <p className="helper" style={{ margin: '6px 0 0' }}>{t('coach.liveHint')}</p>
                    </>
                  ) : (
                    <div className="coach-live-row">
                      <span className={`coach-live-state ${livePhase}`} role="status" aria-live="polite">
                        <i className="coach-live-dot" />
                        {livePhase === 'listening'
                          ? t('coach.liveListening')
                          : livePhase === 'speaking'
                            ? t('coach.liveSpeaking')
                            : t('coach.liveThinking')}
                      </span>
                      {livePhase === 'speaking' && (
                        <button type="button" className="btn sm" onClick={interruptLive}>
                          {t('coach.liveInterrupt')}
                        </button>
                      )}
                      <button type="button" className="btn sm primary" onClick={() => stopLive(true)}>
                        {t('coach.liveEnd')}
                      </button>
                    </div>
                  )}
                </div>

                <div className="coach-callbar">
                  <label htmlFor="coach-difficulty">
                    {t('coach.difficulty')}
                    <select
                      id="coach-difficulty"
                      value={difficulty}
                      disabled={liveOn}
                      onChange={(e) => setDifficulty(e.target.value as Difficulty)}
                    >
                      {DIFFICULTIES.map((d) => (
                        <option key={d} value={d}>{t(`coach.diff.${d}`)}</option>
                      ))}
                    </select>
                  </label>
                  <span>{t('coach.callTime')}: <b>{formatTime(elapsed)}</b></span>
                  <button
                    type="button"
                    className={`btn sm${speak ? ' primary' : ''}`}
                    aria-pressed={speak}
                    onClick={toggleSpeak}
                  >
                    {speak ? t('coach.speakOn') : t('coach.speakOff')}
                  </button>
                </div>

                {(speak || liveOn) && (
                  <div className="coach-callbar">
                    <label htmlFor="coach-voice-source">
                      {t('coach.voiceSource')}
                      <select
                        id="coach-voice-source"
                        value={voiceSource}
                        onChange={(e) => chooseSource(e.target.value as VoiceSource)}
                      >
                        <option value="auto">{t('coach.voiceSource.auto')}</option>
                        <option value="open_source" disabled={!speechStatus?.open_source.available}>
                          {t('coach.voiceSource.open_source')}
                        </option>
                        <option value="paid" disabled={!speechStatus?.paid.available}>
                          {t('coach.voiceSource.paid')}
                        </option>
                        <option value="browser">{t('coach.voiceSource.browser')}</option>
                      </select>
                    </label>
                    {speakingServer ? (
                      <label htmlFor="coach-voice">
                        {t('coach.voice')}
                        <select
                          id="coach-voice"
                          value={selectedServerVoiceId(speakingServer)}
                          onChange={(e) => chooseServerVoice(speakingServer, e.target.value)}
                        >
                          {serverVoicesFor(speakingServer).map((v) => (
                            <option key={v.id} value={v.id}>{v.name} · {v.note}</option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <>
                        <label htmlFor="coach-voice">
                          {t('coach.voice')}
                          <select
                            id="coach-voice"
                            value={voiceName}
                            onChange={(e) => {
                              setVoiceName(e.target.value);
                              storeVoice(lang === 'es' ? 'es' : 'en', e.target.value);
                            }}
                          >
                            <option value="">{t('coach.voiceDefault')}</option>
                            {browserVoiceList.map((v) => (
                              <option key={`${v.name}-${v.lang}`} value={v.name}>{v.label}</option>
                            ))}
                          </select>
                        </label>
                        {hasHiddenBrowserVoices && (
                          <label className="coach-voice-all">
                            <input
                              type="checkbox"
                              checked={showBasicVoices}
                              onChange={(e) => setShowBasicVoices(e.target.checked)}
                            />
                            {t('coach.voiceShowAll')}
                          </label>
                        )}
                        <span className="helper coach-voice-hint">
                          {voiceSource === 'open_source'
                            ? t('coach.voiceOpenUnavailable')
                            : voiceSource === 'paid'
                              ? t('coach.voicePaidUnavailable')
                              : t('coach.voiceHint')}
                        </span>
                      </>
                    )}
                    <label htmlFor="coach-rate">
                      {t('coach.rate')}
                      <input
                        id="coach-rate"
                        type="range"
                        min={0.7}
                        max={1.3}
                        step={0.05}
                        value={rate}
                        onChange={(e) => setRate(Number(e.target.value))}
                      />
                      <b>{rate.toFixed(2)}×</b>
                    </label>
                  </div>
                )}

                <div className="chatlog" ref={chatRef} aria-live="polite" style={{ maxHeight: 400, marginTop: 14 }}>
                  {turns.length === 0 && (
                    <div className="chatmsg in"><div className="bubble">{t('coach.startHint')}</div></div>
                  )}
                  {turns.map((m, i) => (
                    <div key={i} className={`chatmsg ${m.role === 'user' ? 'out' : 'in'}`}>
                      <div className="bubble">{m.content}</div>
                      <small>
                        {m.role === 'user'
                          ? t('coach.you')
                          : m.model
                            ? `${t('coach.prospect')} · ${t('ai.via', { model: m.model })}`
                            : t('coach.prospect')}
                      </small>
                    </div>
                  ))}
                  {(busy || (liveOn && livePhase === 'thinking')) && (
                    <div className="chatmsg in"><div className="bubble">{t('coach.thinking')}</div></div>
                  )}
                  {liveOn && livePhase === 'listening' && (
                    <div className="chatmsg out live">
                      <div className="bubble">
                        {interim || t('coach.liveHearing')}
                        <span className="coach-live-caret" />
                      </div>
                      <small>{t('coach.you')}</small>
                    </div>
                  )}
                </div>

                {hintError && <div className="form-error" style={{ marginTop: 10 }}>{t('coach.hintError')}</div>}
                {hint && (
                  <div className="scorepanel" style={{ marginTop: 12 }}>
                    <div className="section-title" style={{ marginTop: 0 }}>{t('coach.hintTitle')}</div>
                    <p style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{hint.suggest}</p>
                    {hint.objection && <p style={{ margin: '8px 0 0', fontSize: 13 }}><b>{t('live.objection')}:</b> {hint.objection}</p>}
                    {hint.next_question && <p style={{ margin: '4px 0 0', fontSize: 13 }}><b>{t('live.nextQuestion')}:</b> {hint.next_question}</p>}
                    {hint.sources.length > 0 && (
                      <p className="helper" style={{ margin: '6px 0 0' }}>
                        {t('coach.sources')}: {hint.sources.map((s) => s.title).join(' · ')}
                      </p>
                    )}
                  </div>
                )}

                {askError && <div className="form-error" style={{ marginTop: 10 }}>{t('coach.askError')}</div>}
                {scoreError && <div className="form-error" style={{ marginTop: 10 }}>{scoreError}</div>}
                {micMessage && <p className="helper" style={{ margin: '8px 0 0' }}>{micMessage}</p>}

                <form className="noteform" style={{ margin: '10px 0 0' }} onSubmit={send}>
                  <textarea
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder={t('coach.placeholder')}
                    aria-label={t('coach.placeholder')}
                    maxLength={1500}
                  />
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    <button type="submit" className="btn primary sm" disabled={busy || !input.trim()}>
                      {busy ? t('coach.thinking') : t('coach.send')}
                    </button>
                    {!liveOn && (
                      <button
                        type="button"
                        className={`btn sm coach-micbtn${listening ? ' on' : ''}`}
                        aria-pressed={listening}
                        onClick={toggleTalk}
                      >
                        {listening ? t('coach.listening') : t('coach.talk')}
                      </button>
                    )}
                    <span className="coach-actions" style={{ marginLeft: 'auto' }}>
                      <button type="button" className="btn sm" onClick={() => void getHint()} disabled={hintBusy || busy || livePhase === 'thinking' || turns.length === 0}>
                        {hintBusy ? t('coach.hinting') : t('coach.hint')}
                      </button>
                      <button type="button" className="btn sm" onClick={getFeedback} disabled={scoring || busy || liveOn || turns.length === 0}>
                        {scoring ? t('coach.scoring') : t('coach.feedback')}
                      </button>
                      <button type="button" className="btn sm" onClick={reset} disabled={busy || turns.length === 0}>
                        {t('coach.reset')}
                      </button>
                    </span>
                  </div>
                </form>

                {feedback && (
                  <div style={{ marginTop: 14 }}>
                    <ScorePanel score={feedback} onPractice={practice} delivery={deliveryStats(turns)} />
                  </div>
                )}
              </div>

              <div className="coach-side">
                <div className="coach-card">
                  <h4>{t('coach.scenarioLibrary')}</h4>
                  <div className="coach-cats">
                    {(['all', 'sales', 'objections', 'service'] as const).map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={`coach-cat${category === c ? ' on' : ''}`}
                        onClick={() => setCategory(c)}
                      >
                        {t(`coach.category.${c}`)}
                      </button>
                    ))}
                  </div>
                  <div className="coach-scenarios">
                    {(publishedScenarios ?? defaultScenarioChoices()).filter((s) => category === 'all' || s.category === category).map((s) => (
                      <button
                        key={s.key}
                        type="button"
                        className={`coach-scenario${scenario === s.key ? ' on' : ''}`}
                        onClick={() => {
                          setScenario(s.key);
                          reset();
                        }}
                      >
                        <b>{scenarioLabel(s, t)}</b>
                        <small>{t(`coach.category.${s.category}`)}</small>
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`coach-scenario${scenario === 'custom' ? ' on' : ''}`}
                      onClick={() => {
                        setScenario('custom');
                        reset();
                      }}
                    >
                      <b>{t('coach.scenario.custom')}</b>
                      <small>{t('coach.builder')}</small>
                    </button>
                  </div>
                </div>

                <div className="coach-card">
                  <h4>{t('coach.builder')}</h4>
                  <p className="helper" style={{ margin: '0 0 8px' }}>{t('coach.builderHint')}</p>
                  <div className="field" style={{ marginBottom: 8 }}>
                    <label htmlFor="coach-idea">{t('coach.builderIdea')}</label>
                    <textarea
                      id="coach-idea"
                      value={idea}
                      onChange={(e) => setIdea(e.target.value)}
                      placeholder={t('coach.builderIdeaPh')}
                      maxLength={500}
                      style={{ minHeight: 60 }}
                    />
                  </div>
                  <div className="field" style={{ marginBottom: 8 }}>
                    <label htmlFor="coach-idea-product">{t('coach.builderProduct')}</label>
                    <select id="coach-idea-product" value={builderProduct} onChange={(e) => setBuilderProduct(e.target.value)}>
                      <option value="">{t('coach.builderProductNone')}</option>
                      {PRODUCTS.map((p) => (
                        <option key={p} value={p}>{t(`product.${p}`)}</option>
                      ))}
                    </select>
                  </div>
                  {buildError && <div className="form-error" style={{ marginBottom: 8 }}>{t('coach.builderError')}</div>}
                  <button
                    type="button"
                    className="btn primary sm"
                    onClick={() => void buildScenario()}
                    disabled={building || idea.trim().length < 5}
                  >
                    {building ? t('coach.building') : t('coach.builderBtn')}
                  </button>
                </div>

                {persona && (
                  <div className="coach-card">
                    <h4>{t('coach.persona')}</h4>
                    <div className="coach-persona">
                      {persona.name && (
                        <>
                          <span>{t('coach.personaName')}</span>
                          <p><b>{persona.name}</b>{persona.age ? ` · ${persona.age}` : ''}</p>
                        </>
                      )}
                      {persona.occupation && (
                        <>
                          <span>{t('coach.personaOccupation')}</span>
                          <p>{persona.occupation}</p>
                        </>
                      )}
                      {persona.location && (
                        <>
                          <span>{t('coach.personaLocation')}</span>
                          <p>{persona.location}</p>
                        </>
                      )}
                      {persona.family && (
                        <>
                          <span>{t('coach.personaFamily')}</span>
                          <p>{persona.family}</p>
                        </>
                      )}
                      {persona.goal && (
                        <>
                          <span>{t('coach.personaGoal')}</span>
                          <p>{persona.goal}</p>
                        </>
                      )}
                      {persona.main_objection && (
                        <>
                          <span>{t('coach.personaObjection')}</span>
                          <p>{persona.main_objection}</p>
                        </>
                      )}
                      {persona.opening_line && (
                        <>
                          <span>{t('coach.personaOpening')}</span>
                          <p>{persona.opening_line}</p>
                        </>
                      )}
                      {([
                        ['personality', persona.personality], ['communication_style', persona.communication_style],
                        ['emotional_state', persona.emotional_state], ['initial_interest', persona.initial_interest],
                        ['budget_sensitivity', persona.budget_sensitivity], ['objection_frequency', persona.objection_frequency],
                        ['willingness_to_engage', persona.willingness_to_engage], ['insurance_knowledge', persona.insurance_knowledge],
                        ['business_ownership', persona.business_ownership], ['financial_situation', persona.financial_situation],
                        ['buying_signals', persona.buying_signals], ['objectives', persona.objectives],
                        ['expected_agent_behavior', persona.expected_agent_behavior], ['evaluation_criteria', persona.evaluation_criteria],
                      ] as [string, string | undefined][]).map(([key, value]) =>
                        value ? (
                          <div key={key}>
                            <span>{t(`cc.persona.${key}`)}</span>
                            <p>{value}</p>
                          </div>
                        ) : null,
                      )}
                    </div>
                  </div>
                )}

                {scenario === 'custom' && customScenario.trim().length >= 5 && (
                  <div className="coach-card">
                    <h4>{t('coach.savePreset')}</h4>
                    <div className="field" style={{ marginBottom: 8 }}>
                      <label htmlFor="coach-save-name">{t('coach.personaSave')}</label>
                      <input
                        id="coach-save-name"
                        value={saveName}
                        onChange={(e) => setSaveName(e.target.value)}
                        placeholder={t('coach.personaSavePh')}
                        maxLength={80}
                      />
                    </div>
                    {presetError && <div className="form-error" style={{ marginBottom: 8 }}>{t('coach.presetError')}</div>}
                    {presetNotice && <p className="savedmsg" style={{ marginBottom: 8 }}>{presetNotice}</p>}
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void saveScenario()}
                      disabled={savingPreset || !saveName.trim()}
                    >
                      {savingPreset ? t('coach.savingPreset') : t('coach.savePreset')}
                    </button>
                  </div>
                )}

                <div className="coach-card">
                  <h4>{t('coach.presets')}</h4>
                  {presets.length === 0 ? (
                    <p className="helper" style={{ margin: 0 }}>{t('coach.presetsEmpty')}</p>
                  ) : (
                    <div className="stack" style={{ gap: 8, marginTop: 8 }}>
                      {presets.map((p) => (
                        <div key={p.id} className="coach-preset">
                          <div>
                            <b>{p.name}</b>
                            {p.is_shared && <span className="badge good" style={{ marginLeft: 6 }}>{t('coach.teamShared')}</span>}
                            {p.difficulty && <small>{t(`coach.diff.${p.difficulty}`)}</small>}
                            {p.is_shared && p.owner_name && <small>{t('coach.sharedBy', { name: p.owner_name })}</small>}
                          </div>
                          <div className="coach-actions">
                            <button type="button" className="btn sm" onClick={() => usePreset(p)}>
                              {t('coach.presetLoad')}
                            </button>
                            {isAdmin && (
                              <button type="button" className="btn sm" onClick={() => void sharePreset(p)}>
                                {p.is_shared ? t('coach.unshare') : t('coach.share')}
                              </button>
                            )}
                            {!p.is_shared && (
                              <button type="button" className="btn sm" onClick={() => void deletePreset(p.id)}>
                                {t('coach.presetDelete')}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'score' && (
          <div>
            <form className="panelpad" onSubmit={scoreTranscript}>
              <div className="coachbar" style={{ marginBottom: 12 }}>
                <div className="field" style={{ maxWidth: 320, marginBottom: 0, flex: '1 1 240px' }}>
                  <label htmlFor="score-scenario">{t('coach.scenario')}</label>
                  <select id="score-scenario" value={scoreScenario} onChange={(e) => setScoreScenario(e.target.value as Scenario | '')}>
                    <option value="">—</option>
                    {(publishedScenarios ?? defaultScenarioChoices()).map((s) => (
                      <option key={s.key} value={s.key}>{scenarioLabel(s, t)}</option>
                    ))}
                  </select>
                </div>
                <div className="field" style={{ maxWidth: 220, marginBottom: 0 }}>
                  <label htmlFor="score-difficulty">{t('coach.difficulty')}</label>
                  <select id="score-difficulty" value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty)}>
                    {DIFFICULTIES.map((d) => (
                      <option key={d} value={d}>{t(`coach.diff.${d}`)}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="score-transcript">{t('coach.transcript')}</label>
                <textarea
                  id="score-transcript"
                  value={transcript}
                  onChange={(e) => setTranscript(e.target.value)}
                  placeholder={t('coach.transcriptPlaceholder')}
                  style={{ minHeight: 180 }}
                  maxLength={10000}
                />
              </div>
              {pasteError && <div className="form-error">{t('coach.scoreError')}</div>}
              <button type="submit" className="btn primary" disabled={pasteBusy || transcript.trim().length < 10}>
                {pasteBusy ? t('coach.scoring') : t('coach.scoreBtn')}
              </button>
              {pasteScore && (
                <div style={{ marginTop: 14 }}>
                  <ScorePanel score={pasteScore} onPractice={practice} />
                </div>
              )}
            </form>
            <LineCoachPanel modelChoice={modelChoice} langCode={langCode} />
          </div>
        )}

        {tab === 'case' && <CasePanel modelChoice={modelChoice} />}
        {tab === 'objections' && <ObjectionTrainerPanel />}
        {tab === 'business' && (
          <BusinessCoachPanel
            modelChoice={modelChoice}
            language={langCode}
            initialBusinessId={initialBusinessId}
            onPractice={practiceBusiness}
          />
        )}
        {tab === 'progress' && <ProgressPanel onPractice={practice} modelChoice={modelChoice} langCode={langCode} />}
        {tab === 'tasks' && <TasksPanel onPractice={practice} />}
        {tab === 'team' && isAdmin && <TeamPanel />}
        {tab === 'study' && <StudyPanel modelChoice={modelChoice} />}
        {tab === 'knowledge' && <KnowledgePanel isAdmin={isAdmin} />}
        {tab === 'scripts' && <ScriptsPanel />}
        {tab === 'control' && isAdmin && <ControlCenterPanel />}
      </div>
    </div>
  );
}
