import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type AiStatus } from '../api';
import { useI18n } from '../i18nContext';
import { getAiModel, setAiModel } from '../aiModel';
import { ModelSelect } from '../ModelSelect';
import { Icon } from '../components/Icon';
import { Hint } from '../components/Hint';

type Msg = { role: 'user' | 'assistant'; content: string; model?: string };

const EMPTY_STATUS: AiStatus = { configured: false, model: null, models: [], free_count: 0 };
const PROMPT_ICONS = ['target', 'chart', 'clock'] as const;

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

  return (
    <div className="aistudio aipage">
      <div className="aihero">
        <div className="aihero-main">
          <span className="aihero-ico"><Icon name="sparkles" size={26} /></span>
          <div className="aihero-txt">
            <span className="aihero-tag">{t('ai.heroTag')}</span>
            <h1>{t('ai.title')}</h1>
            <p>{t('ai.subtitle')}</p>
          </div>
          <div className="aihero-actions">
            <Hint title={t('ai.howTitle')} text={t('ai.provider.how')} align="right">
              <span className={`aihero-stat${status.configured ? ' on' : ''}`}>
                <span className="aihero-dot" />
                <span>
                  <b>{status.configured ? t('ai.connected') : t('coach.providerOff')}</b>
                  <small>{t('ai.modelsReady', { n: status.models.length })}</small>
                </span>
              </span>
            </Hint>
          </div>
        </div>
      </div>

      {!status.configured ? (
        <div className="ai-note">
          <span className="ai-note-ico"><Icon name="alert" size={16} /></span>
          <div className="ai-note-txt">
            <b>{t('ai.notConfiguredTitle')}</b>
            <p>{t('ai.notConfiguredBody')}</p>
          </div>
        </div>
      ) : (
        <div className="aichat">
          <div className="aichat-top">
            <ModelSelect models={status.models} value={modelChoice} onChange={chooseModel} />
            <span className="aichat-status">
              <i />
              {t('ai.connected')} · {t('ai.modelsReady', { n: status.models.length })}
              <Hint title={t('ai.howTitle')} text={t('ai.provider.how')} align="right">
                <span className="hint-q" aria-hidden="true">?</span>
              </Hint>
            </span>
          </div>

          <div className="aichat-log" aria-live="polite">
            {messages.length === 0 && !busy && (
              <div className="aichat-empty">
                <span className="aichat-orb"><Icon name="sparkles" size={30} /></span>
                <h2>{t('ai.emptyTitle')}</h2>
                <p>{t('ai.emptySub')}</p>
                <div className="aichat-prompts">
                  {[t('ai.sample1'), t('ai.sample2'), t('ai.sample3')].map((s, i) => (
                    <button key={s} type="button" className="aichat-prompt" onClick={() => void ask(s)}>
                      <span className="aichat-prompt-ico"><Icon name={PROMPT_ICONS[i] ?? 'message'} size={17} /></span>
                      <span>{s}</span>
                      <span className="aichat-prompt-go">
                        {t('ai.promptUse')} <Icon name="arrowRight" size={13} />
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={`aichat-row ${m.role === 'user' ? 'out' : 'in'}`}>
                <span className="aichat-ava"><Icon name={m.role === 'user' ? 'user' : 'sparkles'} size={15} /></span>
                <div>
                  <div className="aichat-bubble">{m.content}</div>
                  <div className="aichat-meta">
                    {m.role === 'user'
                      ? t('ai.you')
                      : m.model
                        ? `${t('ai.assistant')} · ${t('ai.via', { model: m.model })}`
                        : t('ai.assistant')}
                  </div>
                </div>
              </div>
            ))}
            {busy && (
              <div className="aichat-row in">
                <span className="aichat-ava"><Icon name="sparkles" size={15} /></span>
                <div className="aichat-bubble">
                  <span className="aichat-typing" aria-label={t('ai.thinking')}><i /><i /><i /></span>
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {error && <div className="form-error" style={{ margin: '0 16px 10px' }}>{t('ai.error')}</div>}

          <form className="aichat-composer" onSubmit={submit}>
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={t('ai.placeholder')}
              aria-label={t('ai.placeholder')}
              maxLength={2000}
              rows={2}
            />
            <button type="submit" className="aichat-send" disabled={busy || !question.trim()}>
              {busy ? t('ai.thinking') : t('ai.send')}
              <Icon name="arrowRight" size={15} />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
