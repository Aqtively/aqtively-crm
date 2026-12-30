import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type MessageCampaignResult, type MessageChannel, type MessageStatus } from '../api';
import { useI18n } from '../i18nContext';

const REASONS = ['not_found', 'do_not_contact', 'dnc', 'no_phone', 'suppressed', 'no_consent', 'closed', 'already_queued'];

export interface MessageTarget {
  id: string;
  name: string;
}

/**
 * Compose one text or voice drop for one lead or for the selected leads.
 * Shows how many were queued and why other leads were skipped.
 */
export function MessageComposerModal({
  open,
  channel,
  targets,
  initialBody,
  onClose,
  onDone,
}: {
  open: boolean;
  channel: MessageChannel;
  targets: MessageTarget[];
  initialBody?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [body, setBody] = useState('');
  const [status, setStatus] = useState<MessageStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MessageCampaignResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setBody(initialBody ?? '');
    setBusy(false);
    setError(null);
    setResult(null);
    api
      .messageStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
    // initialBody is only read when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, channel]);

  if (!open) return null;

  const nameById = new Map(targets.map((x) => [x.id, x.name]));
  const skipped = result?.skipped ?? [];
  const maxLen = channel === 'sms' ? 1600 : 1000;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.sendMessages({ channel, body: body.trim(), lead_ids: targets.map((x) => x.id) });
      setResult(res);
      if (res.queued.length > 0) onDone();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      if (code === 'body_too_long') setError(t('messages.error.body_too_long'));
      else if (code === 'validation_error') setError(t('messages.error.validation_error'));
      else setError(t('messages.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={t(`messages.title.${channel}`)}>
      <div className="modal">
        <div className="modal-head">
          <h2>{t(`messages.title.${channel}`)}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('messages.close')}>
            ×
          </button>
        </div>
        <form onSubmit={submit}>
          <div className="modal-body">
            {status && !status.configured && (
              <div className="form-error" role="status">{t('messages.workerOff').replace('{env}', 'MESSAGE_WORKER_TOKEN')}</div>
            )}
            <p className="helper" style={{ marginBottom: 10 }}>
              {targets.length === 1
                ? t('messages.toOne').replace('{name}', targets[0].name)
                : t('messages.to').replace('{names}', targets.slice(0, 4).map((x) => x.name).join(', ') + (targets.length > 4 ? ` +${targets.length - 4}` : ''))}
            </p>
            {!result && (
              <>
                {error && <div className="form-error" role="alert">{error}</div>}
                <div className="field">
                  <span>{t(`messages.body.${channel}`)}</span>
                  <textarea
                    rows={5}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder={t(`messages.bodyPh.${channel}`)}
                    maxLength={maxLen}
                    aria-label={t(`messages.body.${channel}`)}
                  />
                  <small className="muted">{body.length} / {maxLen}</small>
                </div>
                <p className="helper">{t(`messages.note.${channel}`)}</p>
              </>
            )}
            {result && (
              <>
                <div className="import-summary">
                  <b>
                    {t('messages.queued').replace('{n}', String(result.queued.length))}
                    {' · '}
                    {t('messages.skipped').replace('{n}', String(result.skipped.length))}
                  </b>
                  {result.queued.length > 0 && <span>{t('messages.queuedBanner')}</span>}
                </div>
                {skipped.length > 0 && (
                  <div className="import-problems">
                    {skipped.map((s) => (
                      <div key={s.lead_id} className="import-problem">
                        <b>{nameById.get(s.lead_id) ?? s.lead_id}</b>
                        <span className="ip-status failed">{t('messages.skipped')}</span>
                        <span className="ip-reason">
                          {REASONS.includes(s.reason) ? t(`messages.reason.${s.reason}`) : t('messages.reason.not_eligible')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="modal-foot">
            {!result ? (
              <>
                <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('messages.cancel')}</button>
                <button type="submit" className="btn primary" disabled={busy || !body.trim() || targets.length === 0}>
                  {busy ? t('messages.sending') : t('messages.send')}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn" onClick={() => setResult(null)}>{t('messages.sendAgain')}</button>
                <button type="button" className="btn primary" onClick={onClose}>{t('messages.close')}</button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
