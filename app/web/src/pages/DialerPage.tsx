import { useCallback, useEffect, useState } from 'react';
import { api, type CallLeadItem, type DialerJob, type DialerStatus } from '../api';
import { useI18n } from '../i18nContext';

function fmtDateTime(iso: string | null, locale: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);
}

export function DialerPage() {
  const { t, lang } = useI18n();
  const locale = lang === 'es' ? 'es-ES' : 'en-US';
  const [status, setStatus] = useState<DialerStatus | null>(null);
  const [jobs, setJobs] = useState<DialerJob[]>([]);
  const [leads, setLeads] = useState<CallLeadItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, j] = await Promise.all([api.dialerStatus(), api.dialerJobs()]);
      setStatus(s);
      setJobs(j.jobs);
      setError(false);
      try {
        const c = await api.callList();
        setLeads(c.leads);
      } catch {
        setLeads([]);
      }
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function togglePause() {
    if (!status) return;
    setBusy(true);
    setActionError(null);
    setMessage(null);
    try {
      const res = await api.dialerPause(!status.paused);
      setStatus(res.status);
    } catch {
      setActionError(t('dialer.actionError'));
    } finally {
      setBusy(false);
    }
  }

  async function queueLeads(payload: { lead_ids?: string[]; auto?: boolean; limit?: number }) {
    setBusy(true);
    setActionError(null);
    setMessage(null);
    try {
      const res = await api.dialerQueue(payload);
      setSelected(new Set());
      setMessage(t('dialer.queuedResult', { queued: res.queued.length, skipped: res.skipped.length }));
      await load();
    } catch {
      setActionError(t('dialer.actionError'));
    } finally {
      setBusy(false);
    }
  }

  async function cancelJob(id: string) {
    setBusy(true);
    setActionError(null);
    setMessage(null);
    try {
      await api.dialerCancel(id);
      await load();
    } catch {
      setActionError(t('dialer.actionError'));
    } finally {
      setBusy(false);
    }
  }

  function toggleLead(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const configured = Boolean(status?.configured);
  const eligible = leads.filter((l) => l.has_call_consent);
  const statusTone = (s: DialerJob['status']) =>
    s === 'queued' ? 'b-contact' : s === 'claimed' ? 'b-new' : s === 'done' ? 'b-booked' : s === 'failed' ? 'b-cancelled' : 'b-new';

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('dialer.title')}</h1>
          <p>{t('dialer.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            {t('dialer.refresh')}
          </button>
        </div>
      </div>

      {status && !configured && (
        <div className="panel panelpad" style={{ marginBottom: 14 }}>
          <div className="section-title" style={{ marginTop: 0 }}>{t('dialer.setupTitle')}</div>
          <p className="helper" style={{ margin: 0 }}>
            {t('dialer.setupBody', { env: status.env.webhook })}
          </p>
        </div>
      )}

      {error && <div className="panel"><div className="errorbox">{t('dialer.loadError')}</div></div>}

      {status && (
        <div className="panel panelpad" style={{ marginBottom: 14 }}>
          <div className="coachbar">
            <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'center' }}>
              <div>
                <div className="section-title" style={{ margin: 0 }}>{t('dialer.linesInUse')}</div>
                <div style={{ fontSize: 28, fontWeight: 700 }}>{status.active} / {status.max_concurrent}</div>
              </div>
              <div>
                <div className="section-title" style={{ margin: 0 }}>{t('dialer.col.status')}</div>
                <span className={`badge ${status.paused ? 'b-cancelled' : 'b-booked'}`}>
                  {status.paused ? t('dialer.off') : t('dialer.on')}
                </span>
              </div>
              <div>
                <div className="section-title" style={{ margin: 0 }}>{t('dialer.col.queued')}</div>
                <div style={{ fontSize: 20, fontWeight: 600 }}>{status.counts.queued ?? 0}</div>
              </div>
              <div>
                <div className="section-title" style={{ margin: 0 }}>{t('dialer.col.done')}</div>
                <div style={{ fontSize: 20, fontWeight: 600 }}>{status.counts.done ?? 0}</div>
              </div>
              <div>
                <div className="section-title" style={{ margin: 0 }}>{t('dialer.callingHours')}</div>
                <div style={{ fontSize: 13 }}>
                  {status.calling_hours.start}–{status.calling_hours.end} ({status.calling_hours.timezone}) ·{' '}
                  {status.calling_hours.open_now ? t('dialer.hoursOpen') : t('dialer.hoursClosed')}
                </div>
              </div>
            </div>
            <div className="coachbar-actions">
              <button
                type="button"
                className={`btn ${status.paused ? 'primary' : ''}`}
                onClick={() => void togglePause()}
                disabled={busy || !configured}
              >
                {status.paused ? t('dialer.turnOn') : t('dialer.pause')}
              </button>
            </div>
          </div>
          <p className="helper" style={{ marginTop: 10, marginBottom: 0 }}>
            {status.paused
              ? t('dialer.pausedNote')
              : t('dialer.agentNote', { claim: status.claim_path, complete: status.complete_path })}
          </p>
          {actionError && <div className="form-error" style={{ marginTop: 8 }}>{actionError}</div>}
          {message && <span className="savedmsg" style={{ display: 'inline-block', marginTop: 8 }}>{message}</span>}
        </div>
      )}

      {status && !status.paused && status.active_claims.length > 0 && (
        <div className="panel panelpad" style={{ marginBottom: 14 }}>
          <div className="section-title" style={{ marginTop: 0 }}>{t('dialer.activeLines')}</div>
          {status.active_claims.map((c) => (
            <div key={c.id} style={{ fontSize: 13, marginBottom: 4 }}>
              <b>{c.first_name} {c.last_name}</b> · {c.phone_e164} · {c.claimed_by ?? 'agent'} · {fmtDateTime(c.claimed_at, locale)}
            </div>
          ))}
        </div>
      )}

      <div className="panel" style={{ marginBottom: 14 }}>
        <div className="tabs">
          <span className="tab on" style={{ cursor: 'default' }}>
            {t('dialer.eligible')} <span className="n">{eligible.length}</span>
          </span>
        </div>
        {loading ? (
          <div className="state-box">{t('dialer.loading')}</div>
        ) : eligible.length === 0 ? (
          <div className="state-box">
            <b>{t('dialer.noEligibleTitle')}</b>
            <span>{t('dialer.noEligibleBody')}</span>
          </div>
        ) : (
          <>
            <div className="panelpad" style={{ paddingBottom: 0 }}>
              <div className="row">
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={busy || !configured || selected.size === 0}
                  onClick={() => void queueLeads({ lead_ids: Array.from(selected) })}
                >
                  {t('dialer.queueSelected', { count: selected.size })}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy || !configured}
                  onClick={() => void queueLeads({ auto: true, limit: 10 })}
                >
                  {t('dialer.queueAuto')}
                </button>
              </div>
              <p className="helper" style={{ marginTop: 8 }}>
                {t('dialer.consentNote')}
              </p>
            </div>
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 28 }} />
                    <th>{t('dialer.col.lead')}</th>
                    <th>{t('dialer.col.phone')}</th>
                    <th>{t('dialer.col.stage')}</th>
                  </tr>
                </thead>
                <tbody>
                  {eligible.map((l) => (
                    <tr key={l.lead_id} className={`row${selected.has(l.lead_id) ? ' sel' : ''}`} onClick={() => toggleLead(l.lead_id)}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selected.has(l.lead_id)}
                          onChange={() => toggleLead(l.lead_id)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`${l.first_name} ${l.last_name}`}
                        />
                      </td>
                      <td>
                        <b style={{ fontSize: 13 }}>{l.first_name} {l.last_name}</b>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {[l.city, l.state].filter(Boolean).join(', ') || l.source_label} · {t('leads.table.score')} {l.score}
                        </div>
                      </td>
                      <td>{l.phone_e164}</td>
                      <td><span className="badge b-contact">{t(`stage.${l.status}`)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="panel">
        <div className="tabs">
          <span className="tab on" style={{ cursor: 'default' }}>
            {t('dialer.jobs')} <span className="n">{jobs.length}</span>
          </span>
        </div>
        {jobs.length === 0 ? (
          <div className="state-box">{t('dialer.noJobs')}</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>{t('dialer.col.when')}</th>
                  <th>{t('dialer.col.lead')}</th>
                  <th>{t('dialer.col.status')}</th>
                  <th>{t('dialer.col.attempts')}</th>
                  <th>{t('dialer.col.outcome')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id} className="row" style={{ cursor: 'default' }}>
                    <td>{fmtDateTime(j.created_at, locale)}</td>
                    <td>
                      <b style={{ fontSize: 13 }}>{j.first_name} {j.last_name}</b>
                      <div className="muted" style={{ fontSize: 11.5 }}>{j.phone_e164}</div>
                    </td>
                    <td>
                      <span className={`badge ${statusTone(j.status)}`}>{t(`dialer.status.${j.status}`)}</span>
                      {j.error && <div className="muted" style={{ fontSize: 11 }}>{j.error}</div>}
                    </td>
                    <td>{j.attempts} / {j.max_attempts}</td>
                    <td>
                      {j.outcome ? t(`outcome.${j.outcome}`) : <span className="muted">{j.call_status ?? '—'}</span>}
                    </td>
                    <td>
                      {j.status === 'queued' && (
                        <button type="button" className="btn sm" disabled={busy} onClick={() => void cancelJob(j.id)}>
                          {t('dialer.cancel')}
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
    </>
  );
}
