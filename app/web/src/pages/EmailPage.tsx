import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type EmailMailbox, type EmailOverview } from '../api';
import { useI18n } from '../i18nContext';

function fmtDateTime(iso: string | null, locale: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);
}

const ERROR_KEYS: Record<string, string> = {
  settings_required: 'email.err.settingsRequired',
  no_recipients: 'email.err.noRecipients',
  mailbox_paused: 'email.err.mailboxPaused',
  mailbox_busy: 'email.err.mailboxBusy',
  mailbox_exists: 'email.err.mailboxExists',
  invalid_email: 'email.err.invalidEmail',
  invalid_ramp: 'email.err.invalidRamp',
  mailbox_not_found: 'email.err.mailboxNotFound',
};

export function EmailPage() {
  const { t, lang } = useI18n();
  const locale = lang === 'es' ? 'es-ES' : 'en-US';
  const [data, setData] = useState<EmailOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Settings form
  const [fromName, setFromName] = useState('');
  const [address, setAddress] = useState('');
  const [replyTo, setReplyTo] = useState('');
  const [footer, setFooter] = useState('');
  const [unsubBase, setUnsubBase] = useState('');

  // Mailbox form
  const [mbLabel, setMbLabel] = useState('');
  const [mbEmail, setMbEmail] = useState('');
  const [mbRole, setMbRole] = useState<'sender' | 'seed'>('sender');
  const [mbRampStart, setMbRampStart] = useState('10');
  const [mbRampStep, setMbRampStep] = useState('1');
  const [mbRampMax, setMbRampMax] = useState('40');

  // Blast form
  const [campMailbox, setCampMailbox] = useState('');
  const [campSubject, setCampSubject] = useState('');
  const [campBody, setCampBody] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.emailOverview();
      setData(res);
      setFromName(res.settings.from_name ?? '');
      setAddress(res.settings.physical_address ?? '');
      setReplyTo(res.settings.reply_to ?? '');
      setFooter(res.settings.footer_text ?? '');
      setUnsubBase(res.settings.unsubscribe_base_url ?? '');
      setError(false);
      const firstSender = res.mailboxes.find((m) => m.role === 'sender');
      setCampMailbox((prev) => (prev && res.mailboxes.some((m) => m.id === prev) ? prev : (firstSender?.id ?? '')));
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function fail(e: unknown) {
    const code = e instanceof ApiError ? e.code : '';
    setActionError(t(ERROR_KEYS[code] ?? 'email.actionError'));
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setActionError(null);
    setMessage(null);
    try {
      await fn();
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function saveSettings(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api.emailUpdateSettings({
        from_name: fromName.trim() || null,
        physical_address: address.trim() || null,
        reply_to: replyTo.trim() || null,
        footer_text: footer.trim() || null,
        unsubscribe_base_url: unsubBase.trim() || null,
      });
      setMessage(t('email.saved'));
    });
  }

  async function toggleWarmup() {
    if (!data) return;
    await run(async () => {
      await api.emailUpdateSettings({ warmup_enabled: !data.settings.warmup_enabled });
    });
  }

  async function addMailbox(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api.emailAddMailbox({
        label: mbLabel.trim(),
        email_address: mbEmail.trim(),
        role: mbRole,
        ramp_start: Number(mbRampStart) || 10,
        ramp_step: Number(mbRampStep) || 0,
        ramp_max: Number(mbRampMax) || 40,
      });
      setMbLabel('');
      setMbEmail('');
      setMessage(t('email.mailboxAdded'));
    });
  }

  async function togglePause(mb: EmailMailbox) {
    await run(async () => {
      await api.emailUpdateMailbox(mb.id, { paused: !mb.paused });
    });
  }

  async function removeMailbox(mb: EmailMailbox) {
    await run(async () => {
      await api.emailDeleteMailbox(mb.id);
    });
  }

  async function sendBlast(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      const res = await api.emailCreateCampaign({
        mailbox_id: campMailbox,
        subject: campSubject.trim(),
        body: campBody,
      });
      setCampSubject('');
      setCampBody('');
      setMessage(t('email.blastQueued', { count: res.recipients }));
    });
  }

  async function cancelCampaign(id: string) {
    await run(async () => {
      await api.emailCancelCampaign(id);
    });
  }

  const senders = data?.mailboxes.filter((m) => m.role === 'sender') ?? [];
  const progressFor = (id: string) => data?.progress.find((p) => p.mailbox_id === id);
  const hasAddress = Boolean(data?.settings.physical_address);

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('email.title')}</h1>
          <p>{t('email.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => void load()}>{t('email.refresh')}</button>
        </div>
      </div>

      {error && <div className="panel"><div className="errorbox">{t('email.loadError')}</div></div>}
      {loading && !data && <div className="panel panelpad">{t('email.loading')}</div>}

      {data && (
        <>
          {!data.configured && (
            <div className="panel panelpad" style={{ marginBottom: 14 }}>
              <div className="section-title" style={{ marginTop: 0 }}>{t('email.setupTitle')}</div>
              <p className="helper" style={{ margin: 0 }}>{t('email.setupBody', { env: data.env.worker })}</p>
            </div>
          )}

          {message && <div className="panel panelpad" style={{ marginBottom: 14 }}>{message}</div>}
          {actionError && <div className="panel" style={{ marginBottom: 14 }}><div className="errorbox">{actionError}</div></div>}

          {/* Warm-up control */}
          <div className="panel panelpad" style={{ marginBottom: 14 }}>
            <div className="coachbar">
              <div>
                <div className="section-title" style={{ margin: 0 }}>{t('email.warmupTitle')}</div>
                <p className="helper" style={{ margin: '6px 0 0' }}>{t('email.warmupHelp')}</p>
              </div>
              <div className="coachbar-actions">
                <span className={`badge ${data.settings.warmup_enabled ? 'b-booked' : 'b-cancelled'}`}>
                  {data.settings.warmup_enabled ? t('email.on') : t('email.off')}
                </span>
                <button type="button" className={`btn ${data.settings.warmup_enabled ? '' : 'primary'}`} disabled={busy} onClick={() => void toggleWarmup()}>
                  {data.settings.warmup_enabled ? t('email.turnOff') : t('email.turnOn')}
                </button>
              </div>
            </div>
          </div>

          <div className="grid2" style={{ marginBottom: 14 }}>
            {/* Mailboxes */}
            <div className="panel panelpad">
              <div className="section-title" style={{ marginTop: 0 }}>{t('email.mailboxesTitle')}</div>
              <p className="helper">{t('email.mailboxesHelp')}</p>

              {data.mailboxes.length === 0 ? (
                <div className="muted">{t('email.noMailboxes')}</div>
              ) : (
                <div className="tablewrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>{t('email.col.mailbox')}</th>
                        <th>{t('email.col.role')}</th>
                        <th>{t('email.col.today')}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {data.mailboxes.map((mb) => {
                        const p = progressFor(mb.id);
                        return (
                          <tr key={mb.id}>
                            <td>
                              <b>{mb.label || mb.email_address}</b>
                              <div className="muted" style={{ fontSize: 12 }}>{mb.email_address}</div>
                            </td>
                            <td>
                              <span className={`badge ${mb.role === 'sender' ? 'b-new' : 'b-nurture'}`}>{t(`email.role.${mb.role}`)}</span>
                              {mb.paused && <span className="badge b-cancelled" style={{ marginLeft: 6 }}>{t('email.paused')}</span>}
                            </td>
                            <td>
                              {mb.role === 'sender' && p ? (
                                <>
                                  <b>{p.sent_today + p.queued_today} / {p.target_today}</b>
                                  <div className="muted" style={{ fontSize: 12 }}>{t('email.dayN', { day: p.day })}</div>
                                </>
                              ) : '—'}
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <button type="button" className="btn sm" disabled={busy} onClick={() => void togglePause(mb)}>
                                {mb.paused ? t('email.resume') : t('email.pause')}
                              </button>{' '}
                              <button type="button" className="btn sm" disabled={busy} onClick={() => void removeMailbox(mb)}>
                                {t('email.remove')}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <form onSubmit={addMailbox} style={{ marginTop: 14 }}>
                <div className="section-title">{t('email.addMailbox')}</div>
                <div className="formgrid">
                  <label>
                    <span>{t('email.field.label')}</span>
                    <input value={mbLabel} onChange={(e) => setMbLabel(e.target.value)} placeholder={t('email.field.labelPh')} />
                  </label>
                  <label>
                    <span>{t('email.field.email')}</span>
                    <input type="email" required value={mbEmail} onChange={(e) => setMbEmail(e.target.value)} placeholder="you@yourdomain.com" />
                  </label>
                  <label>
                    <span>{t('email.field.role')}</span>
                    <select value={mbRole} onChange={(e) => setMbRole(e.target.value as 'sender' | 'seed')}>
                      <option value="sender">{t('email.role.sender')}</option>
                      <option value="seed">{t('email.role.seed')}</option>
                    </select>
                  </label>
                  {mbRole === 'sender' && (
                    <>
                      <label>
                        <span>{t('email.field.rampStart')}</span>
                        <input type="number" min={1} max={500} value={mbRampStart} onChange={(e) => setMbRampStart(e.target.value)} />
                      </label>
                      <label>
                        <span>{t('email.field.rampStep')}</span>
                        <input type="number" min={0} max={50} value={mbRampStep} onChange={(e) => setMbRampStep(e.target.value)} />
                      </label>
                      <label>
                        <span>{t('email.field.rampMax')}</span>
                        <input type="number" min={1} max={500} value={mbRampMax} onChange={(e) => setMbRampMax(e.target.value)} />
                      </label>
                    </>
                  )}
                </div>
                <button type="submit" className="btn primary sm" disabled={busy || !mbEmail.trim()}>{t('email.addMailboxBtn')}</button>
              </form>
            </div>

            {/* Sender settings */}
            <div className="panel panelpad">
              <div className="section-title" style={{ marginTop: 0 }}>{t('email.settingsTitle')}</div>
              <p className="helper">{t('email.settingsHelp')}</p>
              <form onSubmit={saveSettings}>
                <label className="field">
                  <span>{t('email.field.fromName')}</span>
                  <input value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder="Walter from Aqtively" />
                </label>
                <label className="field">
                  <span>{t('email.field.address')}</span>
                  <textarea rows={2} required value={address} onChange={(e) => setAddress(e.target.value)} placeholder={t('email.field.addressPh')} />
                </label>
                <label className="field">
                  <span>{t('email.field.replyTo')}</span>
                  <input type="email" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder="you@yourdomain.com" />
                </label>
                <label className="field">
                  <span>{t('email.field.footer')}</span>
                  <input value={footer} onChange={(e) => setFooter(e.target.value)} placeholder={t('email.field.footerPh')} />
                </label>
                <label className="field">
                  <span>{t('email.field.unsubBase')}</span>
                  <input value={unsubBase} onChange={(e) => setUnsubBase(e.target.value)} placeholder="https://crm.aqtively.com" />
                </label>
                <button type="submit" className="btn primary sm" disabled={busy}>{t('email.saveSettings')}</button>
              </form>
            </div>
          </div>

          {/* Blast composer */}
          <div className="panel panelpad" style={{ marginBottom: 14 }}>
            <div className="section-title" style={{ marginTop: 0 }}>{t('email.blastTitle')}</div>
            <p className="helper">{t('email.blastHelp', { suppressed: data.email_suppressed })}</p>
            {!hasAddress && <div className="errorbox" style={{ marginBottom: 10 }}>{t('email.needAddress')}</div>}
            {senders.length === 0 && <div className="errorbox" style={{ marginBottom: 10 }}>{t('email.needSender')}</div>}
            <form onSubmit={sendBlast}>
              <div className="formgrid">
                <label>
                  <span>{t('email.field.sender')}</span>
                  <select value={campMailbox} onChange={(e) => setCampMailbox(e.target.value)}>
                    {senders.map((m) => (
                      <option key={m.id} value={m.id}>{m.email_address}{m.paused ? ` (${t('email.paused')})` : ''}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>{t('email.field.subject')}</span>
                  <input required value={campSubject} onChange={(e) => setCampSubject(e.target.value)} placeholder={t('email.field.subjectPh')} />
                </label>
              </div>
              <label className="field">
                <span>{t('email.field.body')}</span>
                <textarea rows={6} required value={campBody} onChange={(e) => setCampBody(e.target.value)} placeholder={t('email.field.bodyPh')} />
              </label>
              <p className="helper" style={{ marginTop: 0 }}>{t('email.varsHelp')}</p>
              <button type="submit" className="btn primary sm" disabled={busy || !campMailbox || !hasAddress || !campSubject.trim() || !campBody.trim()}>
                {t('email.queueBlast')}
              </button>
            </form>
          </div>

          {/* Campaigns */}
          <div className="panel panelpad" style={{ marginBottom: 14 }}>
            <div className="section-title" style={{ marginTop: 0 }}>{t('email.campaignsTitle')}</div>
            {data.campaigns.length === 0 ? (
              <div className="muted">{t('email.noCampaigns')}</div>
            ) : (
              <div className="tablewrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t('email.col.subject')}</th>
                      <th>{t('email.col.status')}</th>
                      <th>{t('email.col.progress')}</th>
                      <th>{t('email.col.date')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.campaigns.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <b>{c.subject}</b>
                          <div className="muted" style={{ fontSize: 12 }}>{c.from_email ?? '—'}</div>
                        </td>
                        <td>
                          <span className={`badge ${c.status === 'sent' ? 'b-booked' : c.status === 'sending' ? 'b-new' : 'b-cancelled'}`}>
                            {t(`email.status.${c.status}`)}
                          </span>
                        </td>
                        <td>{c.sent} / {c.total}{c.failed ? ` · ${t('email.failedN', { count: c.failed })}` : ''}</td>
                        <td>{fmtDateTime(c.created_at, locale)}</td>
                        <td>
                          {c.status === 'sending' && (
                            <button type="button" className="btn sm" disabled={busy} onClick={() => void cancelCampaign(c.id)}>
                              {t('email.cancel')}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Recent jobs */}
          <div className="panel panelpad">
            <div className="section-title" style={{ marginTop: 0 }}>{t('email.recentTitle')}</div>
            {data.recent.length === 0 ? (
              <div className="muted">{t('email.noRecent')}</div>
            ) : (
              <div className="tablewrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t('email.col.kind')}</th>
                      <th>{t('email.col.to')}</th>
                      <th>{t('email.col.subject')}</th>
                      <th>{t('email.col.status')}</th>
                      <th>{t('email.col.date')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recent.map((j) => (
                      <tr key={j.id}>
                        <td><span className={`badge ${j.kind === 'warmup' ? 'b-nurture' : 'b-new'}`}>{t(`email.kind.${j.kind}`)}</span></td>
                        <td>{j.recipient_email}</td>
                        <td>
                          {j.subject}
                          {j.error && <div className="muted" style={{ fontSize: 12 }}>{j.error}</div>}
                        </td>
                        <td>{t(`email.job.${j.status}`)}</td>
                        <td>{fmtDateTime(j.sent_at ?? j.created_at, locale)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
