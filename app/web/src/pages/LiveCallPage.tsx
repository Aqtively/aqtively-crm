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

type Turn = { speaker: 'agent' | 'client' | 'unknown'; text: string };

export function LiveCallPage() {
  const { t, lang } = useI18n();
  const now = useNow();
  const [leads, setLeads] = useState<CallLeadItem[]>([]);
  const [leadId, setLeadId] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [interim, setInterim] = useState('');
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(true);
  const [typed, setTyped] = useState('');
  const [suggestion, setSuggestion] = useState<LiveSuggestion | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const turnsRef = useRef<Turn[]>([]);
  const leadIdRef = useRef('');
  const listeningRef = useRef(false);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const debounceRef = useRef<number | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  leadIdRef.current = leadId;

  useEffect(() => {
    setSupported(Boolean(getSpeechCtor()));
    api
      .callList()
      .then((r) => setLeads(r.leads))
      .catch(() => setLeads([]));
  }, []);

  useEffect(() => {
    if (lang === 'es') {
      /* language change takes effect on the next Start */
    }
  }, [lang]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [turns.length, interim, suggesting]);

  useEffect(
    () => () => {
      listeningRef.current = false;
      try {
        recRef.current?.stop();
      } catch {
        // ignore
      }
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    },
    [],
  );

  const suggestFor = useCallback(async (nextTurns: Turn[]) => {
    if (nextTurns.length === 0) return;
    setSuggesting(true);
    setError(null);
    try {
      const res = await api.aiLiveSuggest({
        lead_id: leadIdRef.current || null,
        transcript: nextTurns.slice(-30),
        model: getAiModel(),
      });
      setSuggestion(res);
    } catch {
      setError(t('live.suggestError'));
    } finally {
      setSuggesting(false);
    }
  }, [t]);

  function queueSuggest(nextTurns: Turn[]) {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      void suggestFor(nextTurns);
    }, 800);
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
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        listeningRef.current = false;
        setListening(false);
        setError(t('live.micDenied'));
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
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    turnsRef.current = [];
    setTurns([]);
    setInterim('');
    setSuggestion(null);
    setError(null);
    setSavedMsg(null);
    setSaveError(null);
  }

  function submitTyped(e: FormEvent) {
    e.preventDefault();
    addTurn(typed, 'unknown');
    setTyped('');
  }

  function suggestNow() {
    if (turnsRef.current.length === 0) return;
    void suggestFor(turnsRef.current);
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
            <select id="live-lead" value={leadId} onChange={(e) => setLeadId(e.target.value)}>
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
          {listening ? `${t('live.listening')} · ${t('live.autoNote')}` : supported ? t('live.autoNote') : t('live.notSupported')}
        </p>
      </div>

      <div className="leads" style={{ alignItems: 'start' }}>
        <div className="panel" style={{ maxWidth: 980 }}>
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

        <aside className="panel detail" style={{ maxWidth: 980 }}>
          <div className="panelpad">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <h3 style={{ margin: 0 }}>{t('live.suggest')}</h3>
              <button type="button" className="btn sm" onClick={suggestNow} disabled={suggesting || turns.length === 0}>
                {suggesting ? t('live.suggesting') : t('live.getSuggestion')}
              </button>
            </div>

            {suggestion ? (
              <div className="scorepanel">
                <p style={{ margin: 0, fontSize: 17, lineHeight: 1.45, fontWeight: 600 }}>{suggestion.suggest}</p>
                {suggestion.objection && (
                  <>
                    <div className="section-title">{t('live.objection')}</div>
                    <p style={{ margin: 0, fontSize: 13 }}>{suggestion.objection}</p>
                  </>
                )}
                {suggestion.next_question && (
                  <>
                    <div className="section-title">{t('live.nextQuestion')}</div>
                    <p style={{ margin: 0, fontSize: 13 }}>{suggestion.next_question}</p>
                  </>
                )}
                {suggestion.why && (
                  <>
                    <div className="section-title">{t('live.why')}</div>
                    <p style={{ margin: 0, fontSize: 13 }}>{suggestion.why}</p>
                  </>
                )}
                {suggestion.sources.length > 0 && (
                  <>
                    <div className="section-title">{t('live.sources')}</div>
                    <p style={{ margin: 0, fontSize: 12 }} className="muted">
                      {suggestion.sources.map((s) => s.title).join(' · ')}
                    </p>
                  </>
                )}
                {suggestion.model && <p className="helper" style={{ marginTop: 10 }}>{t('ai.via', { model: suggestion.model })}</p>}
              </div>
            ) : (
              <p className="helper">{suggesting ? t('live.suggesting') : t('live.noSuggestion')}</p>
            )}

            <div className="row" style={{ marginTop: 12, alignItems: 'center' }}>
              <button type="button" className="btn primary sm" onClick={() => void saveNotes()} disabled={saving || turns.length === 0}>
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
