import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type ContactMethod, type EmailOverview } from '../api';
import { useI18n } from '../i18nContext';

const ERROR_KEYS: Record<string, string> = {
  settings_required: 'emailLead.err.settingsRequired',
  mailbox_not_found: 'emailLead.err.mailboxNotFound',
  mailbox_paused: 'emailLead.err.mailboxPaused',
  invalid_email: 'emailLead.err.invalidEmail',
  email_not_on_lead: 'emailLead.err.emailNotOnLead',
  no_email: 'emailLead.err.noEmail',
  suppressed: 'emailLead.err.suppressed',
  already_queued: 'emailLead.err.alreadyQueued',
  validation_error: 'emailLead.err.validation',
};

/** Compose one email to one contact. The worker sends it from the same queue as email blasts. */
export function EmailLeadModal({
  leadId,
  leadName,
  emails,
  onClose,
  onDone,
}: {
  leadId: string;
  leadName: string;
  emails: ContactMethod[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [overview, setOverview] = useState<EmailOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [to, setTo] = useState(emails[0]?.value ?? '');
  const [mailbox, setMailbox] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  useEffect(() => {
    let cancel = false;
    api
      .emailOverview()
      .then((res) => {
        if (cancel) return;
        setOverview(res);
        const firstSender = res.mailboxes.find((m) => m.role === 'sender');
        setMailbox(firstSender?.id ?? '');
      })
      .catch(() => {
        if (!cancel) setError(t('emailLead.loadError'));
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [t]);

  const senders = overview?.mailboxes.filter((m) => m.role === 'sender') ?? [];
  const hasAddress = Boolean(overview?.settings.physical_address);
  const hasEmails = emails.length > 0;
  const canSend = Boolean(
    overview && mailbox && hasAddress && hasEmails && to && subject.trim().length > 0 && body.trim().length >= 10,
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSend || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.sendLeadEmail(leadId, {
        mailbox_id: mailbox,
        to,
        subject: subject.trim(),
        body: body.trim(),
      });
      setSentTo(res.recipient_email);
      onDone();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      setError(t(ERROR_KEYS[code] ?? 'emailLead.err.generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={t('emailLead.title', { name: leadName })} onClick={onClose}>
      <div className="modal" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{t('emailLead.title', { name: leadName })}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('emailLead.close')}>×</button>
        </div>
        {loading ? (
          <div className="modal-body">{t('emailLead.loading')}</div>
        ) : sentTo ? (
          <>
            <div className="modal-body">
              <div className="okbox" role="status">{t('emailLead.sent', { email: sentTo })}</div>
              {overview && !overview.configured && (
                <p className="helper" style={{ marginTop: 10 }}>{t('email.setupBody', { env: overview.env.worker })}</p>
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn sm primary" onClick={onClose}>{t('emailLead.close')}</button>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <div className="modal-body">
              {error && <div className="form-error" role="alert">{error}</div>}
              {overview && !overview.configured && (
                <div className="form-error" role="status">{t('email.setupBody', { env: overview.env.worker })}</div>
              )}
              {overview && !hasAddress && <div className="form-error">{t('email.needAddress')}</div>}
              {overview && senders.length === 0 && <div className="form-error">{t('email.needSender')}</div>}
              {!hasEmails && <div className="form-error">{t('emailLead.noEmail')}</div>}
              {hasEmails && (
                <div className="formgrid">
                  <label>
                    <span>{t('emailLead.to')}</span>
                    <select value={to} onChange={(e) => setTo(e.target.value)}>
                      {emails.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.value}{m.label ? ` (${t(`contact.label.${m.label}`) === `contact.label.${m.label}` ? m.label : t(`contact.label.${m.label}`)})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>{t('emailLead.from')}</span>
                    <select value={mailbox} onChange={(e) => setMailbox(e.target.value)}>
                      {senders.map((m) => (
                        <option key={m.id} value={m.id} disabled={m.paused}>
                          {m.email_address}{m.paused ? ` (${t('email.paused')})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
              <label className="field">
                <span>{t('emailLead.subject')}</span>
                <input required maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={t('email.field.subjectPh')} />
              </label>
              <label className="field">
                <span>{t('emailLead.body')}</span>
                <textarea
                  rows={7}
                  required
                  minLength={10}
                  maxLength={20000}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={t('email.field.bodyPh')}
                />
              </label>
              <p className="helper" style={{ margin: 0 }}>{t('email.varsHelp')}</p>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn sm" onClick={onClose} disabled={busy}>{t('contact.cancel')}</button>
              <button type="submit" className="btn sm primary" disabled={busy || !canSend}>
                {busy ? t('emailLead.sending') : t('emailLead.send')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
