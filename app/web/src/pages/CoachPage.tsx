import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type AiStatus, type CallScore } from '../api';
import { useI18n } from '../i18nContext';
import { getAiModel, setAiModel } from '../aiModel';
import { ModelSelect } from '../ModelSelect';

const EMPTY_STATUS: AiStatus = { configured: false, model: null, models: [], free_count: 0 };

const SCENARIOS = ['final_expense', 'term_life', 'mortgage_protection', 'objection_price', 'objection_no_need'] as const;
type Scenario = (typeof SCENARIOS)[number];

type Turn = { role: 'user' | 'assistant'; content: string; model?: string };

function ScorePanel({ score }: { score: CallScore }) {
  const { t } = useI18n();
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
      {score.model && <p className="helper" style={{ marginTop: 10 }}>{t('ai.via', { model: score.model })}</p>}
      <p className="helper" style={{ marginTop: 10 }}>{t('coach.scoreHint')}</p>
    </div>
  );
}

export function CoachPage() {
  const { t } = useI18n();
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [tab, setTab] = useState<'roleplay' | 'score'>('roleplay');
  const [modelChoice, setModelChoice] = useState<string>(() => getAiModel() ?? '');

  // Role-play
  const [scenario, setScenario] = useState<Scenario>('final_expense');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [askError, setAskError] = useState(false);
  const [feedback, setFeedback] = useState<CallScore | null>(null);
  const [scoring, setScoring] = useState(false);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  // Score a pasted transcript
  const [transcript, setTranscript] = useState('');
  const [scoreScenario, setScoreScenario] = useState<Scenario | ''>('');
  const [pasteScore, setPasteScore] = useState<CallScore | null>(null);
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteError, setPasteError] = useState(false);

  useEffect(() => {
    api.aiStatus().then(setStatus).catch(() => setStatus(EMPTY_STATUS));
  }, []);

  function chooseModel(id: string) {
    setModelChoice(id);
    setAiModel(id || null);
  }

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [turns.length, busy]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setAskError(false);
    setFeedback(null);
    setScoreError(null);
    setBusy(true);
    const history = turns.slice(-20);
    setTurns((prev) => [...prev, { role: 'user', content: text }]);
    setInput('');
    try {
      const res = await api.aiCoach({ scenario, message: text, history, model: modelChoice || null });
      setTurns((prev) => [...prev, { role: 'assistant', content: res.reply, model: res.model }]);
    } catch {
      setAskError(true);
    } finally {
      setBusy(false);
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
    setScoreError(null);
    setAskError(false);
    setScoring(true);
    try {
      const res = await api.aiScore({ scenario, transcript: text, model: modelChoice || null });
      setFeedback(res);
    } catch {
      setScoreError(t('coach.scoreError'));
    } finally {
      setScoring(false);
    }
  }

  function reset() {
    setTurns([]);
    setInput('');
    setFeedback(null);
    setScoreError(null);
    setAskError(false);
  }

  async function scoreTranscript(e: FormEvent) {
    e.preventDefault();
    const text = transcript.trim();
    if (text.length < 10 || pasteBusy) return;
    setPasteError(false);
    setPasteBusy(true);
    try {
      const res = await api.aiScore({ scenario: scoreScenario || null, transcript: text, model: modelChoice || null });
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

  if (!status.configured) {
    return (
      <>
        <div className="pagehead">
          <div>
            <h1>{t('coach.title')}</h1>
            <p>{t('coach.subtitle')}</p>
          </div>
        </div>
        <div className="panel panelpad" style={{ maxWidth: 760 }}>
          <h3>{t('ai.notConfiguredTitle')}</h3>
          <p className="helper" style={{ marginTop: 6 }}>{t('ai.notConfiguredBody')}</p>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('coach.title')}</h1>
          <p>{t('coach.subtitle')}</p>
        </div>
      </div>

      <div className="panel">
        <div className="panelpad" style={{ paddingBottom: 0 }}>
          <ModelSelect models={status.models} value={modelChoice} onChange={chooseModel} />
        </div>
        <div className="tabs">
          <button type="button" className={`tab${tab === 'roleplay' ? ' on' : ''}`} onClick={() => setTab('roleplay')}>
            {t('coach.tab.roleplay')}
          </button>
          <button type="button" className={`tab${tab === 'score' ? ' on' : ''}`} onClick={() => setTab('score')}>
            {t('coach.tab.score')}
          </button>
        </div>

        {tab === 'roleplay' ? (
          <div className="panelpad">
            <div className="coachbar">
              <div className="field" style={{ marginBottom: 0, minWidth: 260 }}>
                <label htmlFor="coach-scenario">{t('coach.scenario')}</label>
                <select
                  id="coach-scenario"
                  value={scenario}
                  onChange={(e) => {
                    setScenario(e.target.value as Scenario);
                    reset();
                  }}
                >
                  {SCENARIOS.map((s) => (
                    <option key={s} value={s}>{t(`coach.scenario.${s}`)}</option>
                  ))}
                </select>
              </div>
              <div className="coachbar-actions">
                <button type="button" className="btn" onClick={getFeedback} disabled={scoring || busy || turns.length === 0}>
                  {scoring ? t('coach.scoring') : t('coach.feedback')}
                </button>
                <button type="button" className="btn" onClick={reset} disabled={busy || turns.length === 0}>
                  {t('coach.reset')}
                </button>
              </div>
            </div>

            <div className="chatlog" style={{ maxHeight: 420, marginTop: 14 }}>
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
              {busy && <div className="chatmsg in"><div className="bubble">{t('coach.thinking')}</div></div>}
              <div ref={endRef} />
            </div>

            {askError && <div className="form-error" style={{ marginTop: 10 }}>{t('coach.askError')}</div>}
            {scoreError && <div className="form-error" style={{ marginTop: 10 }}>{scoreError}</div>}

            <form className="noteform" style={{ margin: '10px 0 0' }} onSubmit={send}>
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={t('coach.placeholder')}
                aria-label={t('coach.placeholder')}
                maxLength={1500}
              />
              <div className="row">
                <button type="submit" className="btn primary sm" disabled={busy || !input.trim()}>
                  {busy ? t('coach.thinking') : t('coach.send')}
                </button>
              </div>
            </form>

            {feedback && (
              <div style={{ marginTop: 14 }}>
                <ScorePanel score={feedback} />
              </div>
            )}
          </div>
        ) : (
          <form className="panelpad" onSubmit={scoreTranscript}>
            <div className="field" style={{ maxWidth: 320 }}>
              <label htmlFor="score-scenario">{t('coach.scenario')}</label>
              <select id="score-scenario" value={scoreScenario} onChange={(e) => setScoreScenario(e.target.value as Scenario | '')}>
                <option value="">—</option>
                {SCENARIOS.map((s) => (
                  <option key={s} value={s}>{t(`coach.scenario.${s}`)}</option>
                ))}
              </select>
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
                <ScorePanel score={pasteScore} />
              </div>
            )}
          </form>
        )}
      </div>
    </>
  );
}
