import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type CallLeadItem, type LiveSuggestion } from '../api';
import { useI18n } from '../i18nContext';
import { callWindowOpen, callWindowText, useNow } from '../callWindow';
import { getAiModel } from '../aiModel';

interface SpeechResultAlt {
  transcript: string;
}
interface SpeechResultLike {
  isFinal: boolean;
  0: SpeechResultAlt;
}
interface SpeechEventLike {
  resultIndex: number;
  results: { length: number; [index: number]: SpeechResultLike };
}
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechEventLike) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type SpeechCtor = new () => SpeechRecognitionLike;

function getSpeechCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Minimum time between automatic hint requests. Hints stay quiet and controlled. */
const MIN_HINT_GAP_MS = 4500;

type Turn = { speaker: 'agent' | 'client' | 'unknown'; text: string };

export function LiveCallPage({ initialLeadId }: { initialLeadId?: string | null }) {
  const { t, lang } = useI18n();
  const now = useNow();
  const [leads, setLeads] = useState<CallLeadItem[]>([]);
  const [leadId, setLeadId] = useState(initialLeadId ?? '');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [interim, setInterim] = useState('');
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(true);
  const [typed, setTyped] = useState('');
  const [suggestion, setSuggestion] = useState<LiveSuggestion | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [hintAt, setHintAt] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hintError, setHintError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  const turnsRef = useRef<Turn[]>([]);
  const leadIdRef = useRef(leadId);
  const pausedRef = useRef(false);
  const listeningRef = useRef(false);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const trailingRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const suggestSeqRef = useRef(0);
  const lastSuggestAtRef = useRef(0);
  const endRef = useRef<HTMLDivElement | null>(null);

  leadIdRef.current = leadId;

  useEffect(() => {
    if (initialLeadId) setLeadId(initialLeadId);
  }, [initialLeadId]);

  useEffect(() => {
    setSupported(Boolean(getSpeechCtor()));
    api
      .callList()
      .then((r) => setLeads(r.leads))
      .catch(() => setLeads([]));
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [turns.length, interim, suggesting]);

  useEffect(() => {
    if (startedAt === null) {
      setElapsed(0);
      return;
    }
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);

  useEffect(
    () => () => {
      listeningRef.current = false;
      try {
        recRef.current?.stop();
      } catch {
        // ignore
      }
      if (trailingRef.current) window.clearTimeout(trailingRef.current);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const runSuggest = useCallback(
    async (nextTurns: Turn[]) => {
      if (nextTurns.length === 0) return;
      const seq = suggestSeqRef.current + 1;
      suggestSeqRef.current = seq;
      lastSuggestAtRef.current = Date.now();
      setSuggesting(true);
      setHintError(null);
      try {
        const res = await api.aiLiveSuggest({
          lead_id: leadIdRef.current || null,
          transcript: nextTurns.slice(-30),
          model: getAiModel(),
        });
        // A newer request was sent while this one was running. Keep the newer hint.
        if (seq !== suggestSeqRef.current) return;
        setSuggestion(res);
        setHintAt(Date.now());
        setCopied(false);
      } catch {
        // Keep the last good hint on screen. A quiet note shows that refresh failed.
        if (seq === suggestSeqRef.current) setHintError(t('live.suggestErrorQuiet'));
      } finally {
        if (seq === suggestSeqRef.current) setSuggesting(false);
      }
    },
    [t],
  );

  function queueSuggest(nextTurns: Turn[]) {
    if (pausedRef.current) return;
    if (trailingRef.current) {
      window.clearTimeout(trailingRef.current);
      trailingRef.current = null;
    }
    const wait = Math.max(900, MIN_HINT_GAP_MS - (Date.now() - lastSuggestAtRef.current));
    trailingRef.current = window.setTimeout(() => {
      trailingRef.current = null;
      if (pausedRef.current) return;
      void runSuggest(nextTurns);
    }, wait);
  }

  function addTurn(text: string, speaker: Turn['speaker'] = 'unknown') {
    const clean = text.trim();
    if (!clean) return;
    const next = [...turnsRef.current, { speaker, text: clean }].slice(-40);
    turnsRef.current = next;
    setTurns(next);
    setSavedMsg(null);
    queueSuggest(next);
  }

  function startListening() {
    const Ctor = getSpeechCtor();
    if (!Ctor) {
      setSupported(false);
      return;
    }
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = lang === 'es' ? 'es-US' : 'en-US';
    rec.onresult = (e) => {
      let interimText = '';
      for (let i = e.resultIndex; i < e.results.length; i += 1) {
        const r = e.results[i];
        const text = r[0]?.transcript ?? '';
        if (r.isFinal) {
          if (text.trim()) addTurn(text, 'unknown');
        } else {
          interimText += text;
        }
      }
      setInterim(interimText);
    };
    rec.onerror = (e) => {
      const code = e.error ?? '';
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        listeningRef.current = false;
        setListening(false);
        setError(t('live.micDenied'));
      } else if (code !== 'no-speech' && code !== 'aborted') {
        setError(t('live.micError'));
      }
    };
    rec.onend = () => {
      if (listeningRef.current) {
        try {
          rec.start();
        } catch {
          // ignore
        }
      }
    };
    recRef.current = rec;
    listeningRef.current = true;
    setListening(true);
    setError(null);
    setStartedAt((prev) => prev ?? Date.now());
    try {
      rec.start();
    } catch {
      listeningRef.current = false;
      setListening(false);
    }
  }

  function stopListening() {
    listeningRef.current = false;
    setListening(false);
    try {
      recRef.current?.stop();
    } catch {
      // ignore
    }
    recRef.current = null;
    setInterim('');
  }

  function clearAll() {
    if (trailingRef.current) {
      window.clearTimeout(trailingRef.current);
      trailingRef.current = null;
    }
    suggestSeqRef.current += 1;
    lastSuggestAtRef.current = 0;
    turnsRef.current = [];
    setTurns([]);
    setInterim('');
    setSuggestion(null);
    setSuggesting(false);
    setHintAt(null);
    setHintError(null);
    setCopied(false);
    setError(null);
    setSavedMsg(null);
    setSaveError(null);
    setStartedAt(listeningRef.current ? Date.now() : null);
  }

  function togglePause() {
    const next = !pausedRef.current;
    pausedRef.current = next;
    setPaused(next);
    if (next) {
      if (trailingRef.current) {
        window.clearTimeout(trailingRef.current);
        trailingRef.current = null;
      }
      suggestSeqRef.current += 1;
      setSuggesting(false);
      setHintError(null);
    } else if (turnsRef.current.length > 0) {
      void runSuggest(turnsRef.current);
    }
  }

  function submitTyped(e: FormEvent) {
    e.preventDefault();
    addTurn(typed, 'unknown');
    setTyped('');
  }

  function suggestNow() {
    if (turnsRef.current.length === 0) return;
    if (trailingRef.current) {
      window.clearTimeout(trailingRef.current);
      trailingRef.current = null;
    }
    void runSuggest(turnsRef.current);
  }

  async function copyLine() {
    if (!suggestion) return;
    try {
      await navigator.clipboard.writeText(suggestion.suggest);
      setCopied(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be blocked; the line stays on screen.
    }
  }

  async function saveNotes() {
    if (!leadId) {
      setSaveError(t('live.needLeadForSave'));
      return;
    }
    if (turnsRef.current.length === 0) return;
    setSaving(true);
    setSaveError(null);
    setSavedMsg(null);
    try {
      const body = `${t('live.notesHeader')}\n` + turnsRef.current.map((x) => `- ${x.text}`).join('\n');
      await api.addNote(leadId, body.slice(0, 3980));
      setSavedMsg(t('live.saved'));
    } catch {
      setSaveError(t('live.saveError'));
    } finally {
      setSaving(false);
    }
  }

  const selectedLead = leads.find((l) => l.lead_id === leadId) ?? null;
  const cue = suggestion ? suggestion.cue || suggestion.next_question || suggestion.objection || '' : '';
  const updatedLabel = hintAt
    ? new Date(hintAt).toLocaleTimeString(lang === 'es' ? 'es-US' : 'en-US', { hour: 'numeric', minute: '2-digit' })
    : '';

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('live.title')}</h1>
          <p>{t('live.subtitle')}</p>
        </div>
      </div>

      <div className="panel panelpad" style={{ maxWidth: 980, marginBottom: 14 }}>
        <p className="helper" style={{ margin: 0 }}>{t('live.compliance')}</p>
      </div>

      <div className="panel panelpad" style={{ maxWidth: 980, marginBottom: 14 }}>
        <div className="coachbar">
          <div className="field" style={{ marginBottom: 0, minWidth: 260, flex: '1 1 300px' }}>
            <label htmlFor="live-lead">{t('live.lead')}</label>
            <select id="live-lead" value={leadId} disabled={listening} onChange={(e) => setLeadId(e.target.value)}>
              <option value="">{t('live.noLead')}</option>
              {leads.map((l) => (
                <option key={l.lead_id} value={l.lead_id}>
                  {l.first_name} {l.last_name} · {l.phone_e164 ?? ''}
                </option>
              ))}
            </select>
          </div>
          <div className="coachbar-actions">
            {selectedLead?.phone_e164 &&
              (callWindowOpen(selectedLead, now) ? (
                <a className="btn" href={`tel:${selectedLead.phone_e164}`}>
                  ✆ {t('live.callNow')}
                </a>
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled
                  title={t('leads.dialHours', { window: callWindowText(selectedLead) })}
                >
                  ✆ {t('live.callNow')}
                </button>
              ))}
            {!listening ? (
              <button type="button" className="btn primary" onClick={startListening} disabled={!supported}>
                ◉ {t('live.start')}
              </button>
            ) : (
              <button type="button" className="btn" onClick={stopListening}>
                ■ {t('live.stop')}
              </button>
            )}
            <button type="button" className="btn" onClick={clearAll} disabled={turns.length === 0 && !suggestion}>
              {t('live.clear')}
            </button>
          </div>
        </div>
        <p className="helper" style={{ marginTop: 10, marginBottom: 0 }}>
          {listening
            ? `${t('live.listening')} · ${t('live.callTime')} ${formatTime(elapsed)} · ${t('live.autoNote')}`
            : supported
              ? t('live.setupHint')
              : t('live.notSupported')}
        </p>
      </div>

      <div className={`whisper${suggestion ? ' has' : ''}${paused ? ' paused' : ''}`} aria-live="polite">
        <div className="whisper-head">
          <span className="whisper-label">
            <i className="whisper-dot" /> {t('live.hintTitle')}
          </span>
          {cue && <span className="whisper-cue">{cue}</span>}
          <span className="whisper-tools">
            {paused && <span className="whisper-tag">{t('live.hintsPaused')}</span>}
            {suggesting && <span className="whisper-tag">{t('live.suggestingShort')}</span>}
            {hintAt && !suggesting && !paused && (
              <span className="whisper-tag">{t('live.updatedAt', { time: updatedLabel })}</span>
            )}
            <button type="button" className="btn sm" onClick={togglePause}>
              {paused ? t('live.resumeHints') : t('live.pauseHints')}
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={suggestNow}
              disabled={suggesting || paused || turns.length === 0}
            >
              {t('live.getSuggestion')}
            </button>
          </span>
        </div>

        {suggestion ? (
          <>
            <p className="whisper-line">{suggestion.suggest}</p>
            {(suggestion.objection || suggestion.next_question || suggestion.why) && (
              <div className="whisper-meta">
                {suggestion.objection && (
                  <span><b>{t('live.objection')}:</b> {suggestion.objection}</span>
                )}
                {suggestion.next_question && (
                  <span><b>{t('live.nextQuestion')}:</b> {suggestion.next_question}</span>
                )}
                {suggestion.why && <span className="whisper-why">{suggestion.why}</span>}
              </div>
            )}
            <div className="whisper-foot">
              <button type="button" className="btn sm" onClick={() => void copyLine()}>
                {copied ? t('live.copied') : t('live.copyLine')}
              </button>
              {suggestion.model && <span className="helper">{t('ai.via', { model: suggestion.model })}</span>}
            </div>
          </>
        ) : (
          <p className="helper whisper-empty">
            {paused ? t('live.hintsPausedHint') : suggesting ? t('live.suggesting') : t('live.noSuggestion')}
          </p>
        )}
        {hintError && <p className="whisper-err">{hintError}</p>}
      </div>

      <div className="leads" style={{ alignItems: 'start', maxWidth: 980 }}>
        <div className="panel">
          <div className="tabs">
            <span className="tab on" style={{ cursor: 'default' }}>{t('live.transcript')}</span>
          </div>
          <div className="panelpad">
            <div className="chatlog" style={{ maxHeight: 380 }}>
              {turns.length === 0 && !interim && (
                <div className="chatmsg in"><div className="bubble">{t('live.emptyTranscript')}</div></div>
              )}
              {turns.map((x, i) => (
                <div key={i} className="chatmsg in">
                  <div className="bubble">{x.text}</div>
                  <small>{t('live.callLine')}</small>
                </div>
              ))}
              {interim && (
                <div className="chatmsg in">
                  <div className="bubble" style={{ opacity: 0.65 }}>{interim}</div>
                  <small>{t('live.listening')}</small>
                </div>
              )}
              <div ref={endRef} />
            </div>
            {error && <div className="form-error" style={{ marginTop: 10 }}>{error}</div>}
            <form className="noteform" style={{ margin: '10px 0 0' }} onSubmit={submitTyped}>
              <textarea
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={t('live.typePlaceholder')}
                aria-label={t('live.typePlaceholder')}
                maxLength={1500}
                style={{ minHeight: 54 }}
              />
              <div className="row">
                <button type="submit" className="btn sm" disabled={!typed.trim()}>
                  {t('live.addLine')}
                </button>
              </div>
            </form>
          </div>
        </div>

        <aside className="panel detail">
          <div className="panelpad">
            <h3 style={{ margin: '0 0 8px' }}>{t('live.notesTitle')}</h3>
            <div className="section-title" style={{ marginTop: 0 }}>{t('live.sources')}</div>
            {suggestion && suggestion.sources.length > 0 ? (
              <p style={{ margin: 0, fontSize: 12.5 }} className="muted">
                {suggestion.sources.map((s) => s.title).join(' · ')}
              </p>
            ) : (
              <p className="helper" style={{ margin: 0 }}>{t('live.noSources')}</p>
            )}
            <p className="helper" style={{ margin: '10px 0 0' }}>{t('live.speakerTip')}</p>
            <div className="row" style={{ marginTop: 12, alignItems: 'center' }}>
              <button
                type="button"
                className="btn primary sm"
                onClick={() => void saveNotes()}
                disabled={saving || turns.length === 0}
              >
                {saving ? t('live.saving') : t('live.saveNotes')}
              </button>
              {savedMsg && <span className="savedmsg">{savedMsg}</span>}
              {saveError && <span className="err">{saveError}</span>}
            </div>
          </div>
        </aside>
      </div>
    </>
  );
}
