import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, type AiStatus, type CallScore, type KbDocument, type KbSource } from '../api';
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

function KnowledgePanel() {
  const { t } = useI18n();
  const [docs, setDocs] = useState<KbDocument[]>([]);
  const [chunkCount, setChunkCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.kbDocuments();
      setDocs(res.documents);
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

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setError(null);
    setNotice(null);
    if (f.size > 300 * 1024) {
      setError(t('kb.errorTooBig'));
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setText(String(reader.result ?? ''));
      if (!title.trim()) setTitle(f.name.replace(/\.(txt|md)$/i, ''));
      setNotice(t('kb.loadedFile'));
    };
    reader.onerror = () => setError(t('kb.fileError'));
    reader.readAsText(f);
    if (fileRef.current) fileRef.current.value = '';
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    if (!title.trim() || text.trim().length < 20) {
      setError(t('kb.errorTooShort'));
      return;
    }
    setBusy(true);
    try {
      await api.addKbDocument({ title: title.trim(), source: source.trim() || null, text });
      setTitle('');
      setSource('');
      setText('');
      setNotice(t('kb.added'));
      await load();
    } catch {
      setError(t('kb.errorGeneric'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!window.confirm(t('kb.deleteConfirm'))) return;
    setError(null);
    setNotice(null);
    try {
      await api.deleteKbDocument(id);
      setNotice(t('kb.deleted'));
      await load();
    } catch {
      setError(t('kb.errorGeneric'));
    }
  }

  return (
    <div className="panelpad">
      <p className="helper" style={{ marginBottom: 10 }}>{t('kb.sub')}</p>
      {loadError && <div className="form-error">{t('kb.errorLoad')}</div>}
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <p className="savedmsg" style={{ marginBottom: 8 }}>{notice}</p>}

      <form onSubmit={add} className="stack">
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
        </div>
        <div className="field">
          <label htmlFor="kb-text">{t('kb.docText')}</label>
          <textarea
            id="kb-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('kb.docTextPlaceholder')}
            style={{ minHeight: 170 }}
            maxLength={200000}
          />
          <p className="helper" style={{ marginTop: 4 }}>{t('kb.modelNote')}</p>
        </div>
        <div className="row">
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.md,text/plain,text/markdown"
            style={{ display: 'none' }}
            onChange={onFile}
          />
          <button type="button" className="btn sm" onClick={() => fileRef.current?.click()}>
            {t('kb.uploadFile')}
          </button>
          <button type="submit" className="btn primary sm" disabled={busy || !title.trim() || text.trim().length < 20}>
            {busy ? t('kb.adding') : t('kb.addBtn')}
          </button>
        </div>
      </form>

      <div className="section-title">{t('kb.title')}</div>
      {loading ? (
        <p className="helper">{t('common.loading')}</p>
      ) : docs.length === 0 ? (
        <p className="helper">{t('kb.empty')}</p>
      ) : (
        <>
          <p className="helper" style={{ marginBottom: 8 }}>
            {t('kb.total', { docs: docs.length, chunks: chunkCount })}
          </p>
          <ul className="steps" style={{ listStyle: 'none', paddingLeft: 0 }}>
            {docs.map((d) => (
              <li key={d.id} style={{ marginBottom: 8, display: 'flex', gap: 10, alignItems: 'flex-start', justifyContent: 'space-between' }}>
                <div>
                  <b>{d.title}</b>{' '}
                  <small className="muted">{t('kb.chunks', { count: d.chunk_count })}</small>
                  {d.source && <div className="muted" style={{ fontSize: 12 }}>{d.source}</div>}
                </div>
                <button type="button" className="btn sm" onClick={() => void remove(d.id)}>
                  {t('kb.delete')}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function CoachPage() {
  const { t } = useI18n();
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [tab, setTab] = useState<'roleplay' | 'score' | 'study' | 'knowledge'>('roleplay');
  const [modelChoice, setModelChoice] = useState<string>(() => getAiModel() ?? '');

  // Role-play
  const [scenario, setScenario] = useState<Scenario | 'custom'>('final_expense');
  const [customScenario, setCustomScenario] = useState('');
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

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [turns.length, busy]);

  function chooseModel(id: string) {
    setModelChoice(id);
    setAiModel(id || null);
  }

  function scenarioPayload() {
    if (scenario === 'custom') {
      return { scenario: null, custom_scenario: customScenario.trim() || null };
    }
    return { scenario, custom_scenario: null };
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
    setBusy(true);
    const history = turns.slice(-20).map((m) => ({ role: m.role, content: m.content }));
    setTurns((prev) => [...prev, { role: 'user', content: text }]);
    setInput('');
    try {
      const res = await api.aiCoach({ ...scenarioPayload(), message: text, history, model: modelChoice || null });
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
    if (scenario === 'custom' && customScenario.trim().length < 5) {
      setScoreError(t('coach.customPlaceholder'));
      return;
    }
    setScoreError(null);
    setAskError(false);
    setScoring(true);
    try {
      const res = await api.aiScore({ ...scenarioPayload(), transcript: text, model: modelChoice || null });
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
      const res = await api.aiScore({ scenario: scoreScenario || null, custom_scenario: null, transcript: text, model: modelChoice || null });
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
          <button type="button" className={`tab${tab === 'study' ? ' on' : ''}`} onClick={() => setTab('study')}>
            {t('coach.tab.study')}
          </button>
          <button type="button" className={`tab${tab === 'knowledge' ? ' on' : ''}`} onClick={() => setTab('knowledge')}>
            {t('coach.tab.knowledge')}
          </button>
        </div>

        {tab === 'roleplay' && (
          <div className="panelpad">
            <div className="coachbar">
              <div className="field" style={{ marginBottom: 0, minWidth: 260 }}>
                <label htmlFor="coach-scenario">{t('coach.scenario')}</label>
                <select
                  id="coach-scenario"
                  value={scenario}
                  onChange={(e) => {
                    setScenario(e.target.value as Scenario | 'custom');
                    reset();
                  }}
                >
                  {SCENARIOS.map((s) => (
                    <option key={s} value={s}>{t(`coach.scenario.${s}`)}</option>
                  ))}
                  <option value="custom">{t('coach.scenario.custom')}</option>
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
        )}

        {tab === 'score' && (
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

        {tab === 'study' && <StudyPanel modelChoice={modelChoice} />}
        {tab === 'knowledge' && <KnowledgePanel />}
      </div>
    </>
  );
}
