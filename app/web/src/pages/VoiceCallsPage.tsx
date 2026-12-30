import { useCallback, useEffect, useState } from 'react';
import { api, type VoiceCallItem, type VoiceStatus } from '../api';
import { useI18n } from '../i18nContext';

function fmtDateTime(iso: string | null, locale: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);
}

function fmtDuration(seconds: number | null): string {
  if (seconds === null || seconds === undefined) return '—';
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

export function VoiceCallsPage({ onOpenBookings }: { onOpenBookings?: () => void }) {
  const { t, lang } = useI18n();
  const locale = lang === 'es' ? 'es-ES' : 'en-US';
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [calls, setCalls] = useState<VoiceCallItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, c] = await Promise.all([api.voiceStatus(), api.voiceCalls()]);
      setStatus(s);
      setCalls(c.calls);
      setSelectedId((prev) => (prev && c.calls.some((x) => x.id === prev) ? prev : (c.calls[0]?.id ?? null)));
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = calls.find((c) => c.id === selectedId) ?? null;
  const webhookReady = Boolean(status?.webhook_configured);
  const calendarReady = Boolean(status?.calendar_configured);

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('voice.title')}</h1>
          <p>{t('voice.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            {t('voice.refresh')}
          </button>
        </div>
      </div>

      {status && (!webhookReady || !calendarReady) && (
        <div className="panel panelpad" style={{ marginBottom: 14 }}>
          <div className="section-title" style={{ marginTop: 0 }}>{t('voice.setupTitle')}</div>
          <p className="helper" style={{ marginTop: 0 }}>
            {t('voice.setupBridge', { provider: status.provider })}
          </p>
          <p className="helper" style={{ margin: '4px 0' }}>
            <b>{t('voice.setupWebhookLabel')}:</b>{' '}
            {webhookReady ? t('voice.setupReady') : t('voice.setupWebhook', { env: status.env.webhook })}
          </p>
          <p className="helper" style={{ margin: '4px 0' }}>
            <b>{t('voice.setupCalendarLabel')}:</b>{' '}
            {calendarReady ? t('voice.setupReady') : t('voice.setupCalendar', { env: status.env.calendar.join(' + ') })}
          </p>
        </div>
      )}

      {error && <div className="panel"><div className="errorbox">{t('voice.loadError')}</div></div>}

      <div className="leads">
        <div className="panel">
          <div className="tabs">
            <span className="tab on" style={{ cursor: 'default' }}>
              {t('voice.calls')} <span className="n">{calls.length}</span>
            </span>
          </div>
          {loading ? (
            <div className="state-box">{t('voice.loading')}</div>
          ) : calls.length === 0 ? (
            <div className="state-box">
              <b>{t('voice.emptyTitle')}</b>
              <span>{t('voice.emptyBody')}</span>
            </div>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('voice.col.when')}</th>
                    <th>{t('voice.col.caller')}</th>
                    <th>{t('voice.col.direction')}</th>
                    <th>{t('voice.col.outcome')}</th>
                    <th>{t('voice.col.duration')}</th>
                  </tr>
                </thead>
                <tbody>
                  {calls.map((c) => (
                    <tr
                      key={c.id}
                      className={`row${selectedId === c.id ? ' sel' : ''}`}
                      onClick={() => setSelectedId(c.id)}
                    >
                      <td>{fmtDateTime(c.started_at ?? c.created_at, locale)}</td>
                      <td>
                        <b style={{ fontSize: 13 }}>
                          {c.first_name ? `${c.first_name} ${c.last_name ?? ''}`.trim() : t('voice.unknownCaller')}
                        </b>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {c.direction === 'inbound' ? (c.from_number ?? '—') : (c.to_number ?? c.phone_e164 ?? '—')}
                        </div>
                      </td>
                      <td>
                        <span className="badge b-contact">{t(`voice.direction.${c.direction}`)}</span>
                      </td>
                      <td>
                        {c.outcome ? (
                          <span className="badge b-new">{t(`outcome.${c.outcome}`)}</span>
                        ) : (
                          <span className="muted">{t(`voice.status.${c.status}`)}</span>
                        )}
                      </td>
                      <td>{fmtDuration(c.duration_seconds)}</td>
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
              <b>{t('voice.select')}</b>
            </div>
          ) : (
            <>
              <div className="dhead">
                <div className="ava a1">
                  {selected.first_name
                    ? `${selected.first_name[0] ?? ''}${(selected.last_name ?? '')[0] ?? ''}`.toUpperCase()
                    : 'AI'}
                </div>
                <div style={{ minWidth: 0 }}>
                  <h2>
                    {selected.first_name ? `${selected.first_name} ${selected.last_name ?? ''}`.trim() : t('voice.unknownCaller')}
                  </h2>
                  <p>
                    {fmtDateTime(selected.started_at ?? selected.created_at, locale)} · {t(`voice.direction.${selected.direction}`)} ·{' '}
                    {fmtDuration(selected.duration_seconds)}
                  </p>
                </div>
                {selected.outcome ? (
                  <span className="badge b-new" style={{ marginLeft: 'auto' }}>{t(`outcome.${selected.outcome}`)}</span>
                ) : (
                  <span className="badge b-contact" style={{ marginLeft: 'auto' }}>{t(`voice.status.${selected.status}`)}</span>
                )}
              </div>

              <div className="sec">
                <div className="section-title">{t('voice.summary')}</div>
                <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
                  {selected.summary ?? t('voice.noSummary')}
                </p>
              </div>

              <div className="sec">
                <div className="section-title">{t('voice.booking')}</div>
                {selected.booking_start ? (
                  <div style={{ fontSize: 13 }}>
                    <b>{selected.booking_title ?? t('bookings.title')}</b>
                    <div>{fmtDateTime(selected.booking_start, locale)}</div>
                    {selected.booking_status && (
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        {t(`bookings.status.${selected.booking_status}`)}
                      </div>
                    )}
                    <div className="row" style={{ marginTop: 8 }}>
                      {selected.booking_meeting_url && (
                        <a className="btn sm" href={selected.booking_meeting_url} target="_blank" rel="noreferrer noopener">
                          {t('bookings.join')}
                        </a>
                      )}
                      {onOpenBookings && (
                        <button type="button" className="btn sm" onClick={onOpenBookings}>
                          {t('voice.openBookings')}
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="helper" style={{ margin: 0 }}>{t('voice.noBooking')}</p>
                )}
              </div>

              {selected.recording_url && (
                <div className="sec">
                  <a href={selected.recording_url} target="_blank" rel="noreferrer noopener">
                    {t('voice.recording')}
                  </a>
                </div>
              )}

              <div className="sec">
                <div className="section-title">{t('voice.transcript')}</div>
                {selected.transcript.length === 0 ? (
                  <p className="helper" style={{ margin: 0 }}>{t('voice.noTranscript')}</p>
                ) : (
                  <div className="chatlog" style={{ maxHeight: 340 }}>
                    {selected.transcript.map((turn, i) => (
                      <div key={i} className={`chatmsg ${turn.speaker === 'agent' ? 'out' : 'in'}`}>
                        <div className="bubble">{turn.text}</div>
                        <small>{t(`voice.speaker.${turn.speaker}`)}</small>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
