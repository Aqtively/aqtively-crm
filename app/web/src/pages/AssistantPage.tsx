import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type AiStatus } from '../api';
import { useI18n } from '../i18nContext';
import { getAiModel, setAiModel } from '../aiModel';
import { ModelSelect } from '../ModelSelect';

type Msg = { role: 'user' | 'assistant'; content: string; model?: string };

const EMPTY_STATUS: AiStatus = { configured: false, model: null, models: [], free_count: 0 };

export function AssistantPage() {
  const { t } = useI18n();
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [modelChoice, setModelChoice] = useState<string>(() => getAiModel() ?? '');
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api.aiStatus().then(setStatus).catch(() => setStatus(EMPTY_STATUS));
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, busy]);

  function chooseModel(id: string) {
    setModelChoice(id);
    setAiModel(id || null);
  }

  async function ask(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setError(false);
    setBusy(true);
    const history = messages.slice(-8).map((m) => ({ role: m.role, content: m.content }));
    setMessages((prev) => [...prev, { role: 'user', content: q }]);
    setQuestion('');
    try {
      const res = await api.aiAssistant(q, history, modelChoice || null);
      setMessages((prev) => [...prev, { role: 'assistant', content: res.answer, model: res.model }]);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void ask(question);
  }

  if (!status) {
    return <div className="panel"><div className="state-box">{t('common.loading')}</div></div>;
  }

  if (!status.configured) {
    return (
      <>
        <div className="pagehead">
          <div>
            <h1>{t('ai.title')}</h1>
            <p>{t('ai.subtitle')}</p>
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
          <h1>{t('ai.title')}</h1>
          <p>{t('ai.subtitle')}</p>
        </div>
      </div>

      <div className="panel panelpad" style={{ maxWidth: 900 }}>
        <div style={{ marginBottom: 12 }}>
          <ModelSelect models={status.models} value={modelChoice} onChange={chooseModel} />
        </div>
        {messages.length === 0 && (
          <div className="stack" style={{ marginBottom: 12 }}>
            {[t('ai.sample1'), t('ai.sample2'), t('ai.sample3')].map((s) => (
              <button key={s} type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => void ask(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        <div className="chatlog" style={{ maxHeight: 460 }}>
          {messages.map((m, i) => (
            <div key={i} className={`chatmsg ${m.role === 'user' ? 'out' : 'in'}`}>
              <div className="bubble">{m.content}</div>
              <small>
                {m.role === 'user'
                  ? t('ai.you')
                  : m.model
                    ? `${t('ai.assistant')} · ${t('ai.via', { model: m.model })}`
                    : t('ai.assistant')}
              </small>
            </div>
          ))}
          {busy && <div className="chatmsg in"><div className="bubble">{t('ai.thinking')}</div></div>}
          <div ref={endRef} />
        </div>
        {error && <div className="form-error" style={{ marginTop: 10 }}>{t('ai.error')}</div>}
        <form className="noteform" style={{ margin: '10px 0 0' }} onSubmit={submit}>
          <textarea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={t('ai.placeholder')}
            aria-label={t('ai.placeholder')}
            maxLength={2000}
          />
          <div className="row">
            <button type="submit" className="btn primary sm" disabled={busy || !question.trim()}>
              {busy ? t('ai.thinking') : t('ai.send')}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
