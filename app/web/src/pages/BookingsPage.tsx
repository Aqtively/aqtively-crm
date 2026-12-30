import { useEffect, useState } from 'react';
import { api, type BookingListItem } from '../api';
import { useI18n } from '../i18nContext';

function statusClass(status: string): string {
  if (status === 'cancelled') return 'sb-cancelled';
  if (status === 'completed') return 'sb-completed';
  if (status === 'rescheduled') return 'sb-rescheduled';
  return 'sb-booked';
}

function providerLabel(provider: string): string {
  const map: Record<string, string> = {
    calcom: 'Cal.com',
    microsoft_bookings: 'Microsoft Bookings',
    google_calendar: 'Google Calendar',
  };
  return map[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}

export function BookingsPage() {
  const { t, lang } = useI18n();
  const [bookings, setBookings] = useState<BookingListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    api
      .bookings()
      .then((r) => {
        if (!cancel) {
          setBookings(r.bookings);
          setError(false);
        }
      })
      .catch(() => {
        if (!cancel) setError(true);
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [refresh]);

  const locale = lang === 'es' ? 'es-US' : 'en-US';
  const fmtDateTime = (iso: string | null) =>
    iso
      ? new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(
          new Date(iso),
        )
      : '—';

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('bookings.title')}</h1>
          <p>{t('bookings.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => setRefresh((r) => r + 1)}>
            {t('bookings.refresh')}
          </button>
        </div>
      </div>

      <div className="panel">
        {error ? (
          <div className="errorbox">{t('bookings.loadError')}</div>
        ) : loading ? (
          <div className="state-box">{t('bookings.loading')}</div>
        ) : bookings.length === 0 ? (
          <div className="state-box">
            <b>{t('bookings.emptyTitle')}</b>
            <span>{t('bookings.emptyBody')}</span>
          </div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>{t('bookings.col.when')}</th>
                  <th>{t('bookings.col.lead')}</th>
                  <th>{t('bookings.col.event')}</th>
                  <th>{t('bookings.col.provider')}</th>
                  <th>{t('bookings.col.status')}</th>
                  <th>{t('bookings.col.join')}</th>
                </tr>
              </thead>
              <tbody>
                {bookings.map((b) => (
                  <tr key={b.id}>
                    <td>
                      {fmtDateTime(b.start_time)}
                      {b.timezone ? <div className="muted" style={{ fontSize: 11 }}>{b.timezone}</div> : null}
                    </td>
                    <td>
                      <b>{b.first_name} {b.last_name}</b>
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        {b.email ?? b.phone_e164 ?? '—'}
                      </div>
                    </td>
                    <td>
                      {b.event_title ?? '—'}
                      {b.calendar_name ? <div className="muted" style={{ fontSize: 11.5 }}>{b.calendar_name}</div> : null}
                    </td>
                    <td>{providerLabel(b.provider)}</td>
                    <td>
                      <span className={`status-badge ${statusClass(b.status)}`}>{t(`bookings.status.${b.status}`)}</span>
                    </td>
                    <td>
                      {b.meeting_url ? (
                        <a href={b.meeting_url} target="_blank" rel="noreferrer noopener">
                          {t('bookings.join')}
                        </a>
                      ) : (
                        <span className="muted">{b.location ?? '—'}</span>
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
