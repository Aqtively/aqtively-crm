import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type CallHistoryItem, type CallLeadItem, type CallOutcome } from '../api';
import { useI18n } from '../i18nContext';
import { callWindowOpen, callWindowText, useNow } from '../callWindow';

const OUTCOMES: CallOutcome[] = [
  'connected',
  'callback_requested',
  'appointment_set',
  'voicemail',
  'no_answer',
  'not_interested',
  'wrong_number',
];

function fmtDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function CallsPage() {
  const { t } = useI18n();
  const now = useNow();
  const [leads, setLeads] = useState<CallLeadItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [history, setHistory] = useState<CallHistoryItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<CallOutcome | ''>('');
  const [notes, setNotes] = useState('');
  const [minutes, setMinutes] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.callList();
      setLeads(res.leads);
      setError(false);
      setSelectedId((prev) => (prev && res.leads.some((l) => l.lead_id === prev) ? prev : (res.leads[0]?.lead_id ?? null)));
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
    try {
      const h = await api.callHistory();
      setHistory(h.calls);
    } catch {
      // History is secondary; the call list error shows the load state.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = leads.find((l) => l.lead_id === selectedId) ?? null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!selected) return;
    if (!outcome) {
      setSaveError(t('calls.outcomeRequired'));
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const mins = minutes.trim() ? Number(minutes) : null;
      await api.logCall(selected.lead_id, {
        outcome,
        notes: notes.trim() || null,
        duration_seconds: mins !== null && Number.isFinite(mins) && mins >= 0 ? Math.round(mins * 60) : null,
      });
      setNotes('');
      setMinutes('');
      setOutcome('');
      setSaved(true);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'validation_error') setSaveError(t('calls.outcomeRequired'));
      else setSaveError(t('calls.saveError'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('calls.title')}</h1>
          <p>{t('calls.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            {t('calls.refresh')}
          </button>
        </div>
      </div>

      {error && <div className="panel"><div className="errorbox">{t('calls.loadError')}</div></div>}

      <div className="leads">
        <div className="panel">
          <div className="tabs">
            <span className="tab on" style={{ cursor: 'default' }}>
              {t('calls.list')} <span className="n">{leads.length}</span>
            </span>
          </div>
          {loading ? (
            <div className="state-box">{t('common.loading')}</div>
          ) : leads.length === 0 ? (
            <div className="state-box">
              <b>{t('calls.emptyTitle')}</b>
              <span>{t('calls.emptyBody')}</span>
            </div>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('calls.col.lead')}</th>
                    <th>{t('calls.col.phone')}</th>
                    <th>{t('calls.col.stage')}</th>
                    <th>{t('calls.col.lastOutcome')}</th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map((l) => (
                    <tr
                      key={l.lead_id}
                      className={`row${selectedId === l.lead_id ? ' sel' : ''}`}
                      onClick={() => {
                        setSelectedId(l.lead_id);
                        setSaved(false);
                        setSaveError(null);
                      }}
                    >
                      <td>
                        <b style={{ fontSize: 13 }}>{l.first_name} {l.last_name}</b>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {[l.city, l.state].filter(Boolean).join(', ') || l.source_label} · {t('leads.table.score')} {l.score}
                        </div>
                      </td>
                      <td>
                        {l.phone_e164}
                        {!l.has_call_consent && (
                          <div className="muted" style={{ fontSize: 11, color: 'var(--red)' }}>{t('calls.noConsent')}</div>
                        )}
                      </td>
                      <td><span className="badge b-contact">{t(`stage.${l.status}`)}</span></td>
                      <td>
                        {l.last_outcome ? (
                          <>
                            <span className="badge b-new">{t(`outcome.${l.last_outcome}`)}</span>
                            <div className="muted" style={{ fontSize: 11 }}>{fmtDateTime(l.last_called_at)}</div>
                          </>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <aside className="panel detail">
          {!selected ? (
            <div className="state-box">
              <b>{t('calls.select')}</b>
            </div>
          ) : (
            <>
              <div className="dhead">
                <div className="ava a1">{`${selected.first_name[0] ?? ''}${selected.last_name[0] ?? ''}`.toUpperCase()}</div>
                <div style={{ minWidth: 0 }}>
                  <h2>{selected.first_name} {selected.last_name}</h2>
                  <p>{selected.phone_e164}</p>
                </div>
                <span className="score" style={{ marginLeft: 'auto' }}>{selected.score}</span>
              </div>

              <div className="sec">
                <div className="callbar">
                  {callWindowOpen(selected, now) ? (
                    <a className="btn amber" href={`tel:${selected.phone_e164 ?? ''}`}>{t('calls.callNow')}</a>
                  ) : (
                    <button
                      type="button"
                      className="btn amber"
                      disabled
                      title={t('leads.dialHours', { window: callWindowText(selected) })}
                    >
                      {t('calls.callNow')}
                    </button>
                  )}
                  <a className="btn" href={`#/live?lead=${encodeURIComponent(selected.lead_id)}`}>{t('calls.liveHints')}</a>
                  <span className={`helper`} style={{ color: selected.has_call_consent ? 'var(--green)' : 'var(--red)' }}>
                    {selected.has_call_consent ? t('calls.consent') : t('calls.noConsent')}
                  </span>
                </div>
                {selected.product_interest && (
                  <p className="helper" style={{ marginTop: 8 }}>{t(`product.${selected.product_interest}`)}</p>
                )}
              </div>

              <form className="noteform" onSubmit={submit} style={{ marginTop: 14 }}>
                <div className="section-title" style={{ margin: '0 0 2px' }}>{t('calls.logTitle')}</div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label htmlFor="call-outcome">{t('calls.outcome')}</label>
                  <select
                    id="call-outcome"
                    value={outcome}
                    onChange={(e) => setOutcome(e.target.value as CallOutcome | '')}
                  >
                    <option value="">—</option>
                    {OUTCOMES.map((o) => (
                      <option key={o} value={o}>{t(`outcome.${o}`)}</option>
                    ))}
                  </select>
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label htmlFor="call-notes">{t('calls.notes')}</label>
                  <textarea
                    id="call-notes"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder={t('calls.notesPlaceholder')}
                    maxLength={2000}
                  />
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label htmlFor="call-minutes">{t('calls.duration')}</label>
                  <input
                    id="call-minutes"
                    type="number"
                    min={0}
                    max={120}
                    step={1}
                    value={minutes}
                    onChange={(e) => setMinutes(e.target.value)}
                  />
                </div>
                <div className="row">
                  <button type="submit" className="btn primary sm" disabled={saving || !outcome}>
                    {saving ? t('calls.saving') : t('calls.save')}
                  </button>
                  {saved && <span className="savedmsg">{t('calls.saved')}</span>}
                  {saveError && <span className="err">{saveError}</span>}
                </div>
              </form>
            </>
          )}
        </aside>
      </div>

      <div className="panel">
        <div className="tabs">
          <span className="tab on" style={{ cursor: 'default' }}>
            {t('calls.history')} <span className="n">{history.length}</span>
          </span>
        </div>
        {history.length === 0 ? (
          <div className="state-box">{t('calls.historyEmpty')}</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>{t('calls.col.when')}</th>
                  <th>{t('calls.col.lead')}</th>
                  <th>{t('calls.col.outcome')}</th>
                  <th>{t('calls.col.notes')}</th>
                  <th>{t('calls.col.agent')}</th>
                </tr>
              </thead>
              <tbody>
                {history.map((c) => (
                  <tr key={c.id} className="row" style={{ cursor: 'default' }}>
                    <td>{fmtDateTime(c.called_at)}</td>
                    <td>
                      <b style={{ fontSize: 13 }}>{c.first_name} {c.last_name}</b>
                      <div className="muted" style={{ fontSize: 11.5 }}>{c.phone_e164}</div>
                    </td>
                    <td><span className="badge b-new">{t(`outcome.${c.outcome}`)}</span></td>
                    <td style={{ maxWidth: 340, fontSize: 12.5 }}>{c.notes ?? '—'}</td>
                    <td className="muted">{c.actor_name ?? '—'}</td>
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
