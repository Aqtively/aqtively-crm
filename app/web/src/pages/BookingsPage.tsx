import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, type BookingListItem, type CalendarEvent, type LeadListItem, type MissedAppointment, type RecentAppointmentAlert } from '../api';
import { useI18n } from '../i18nContext';

const EVENT_TYPES = ['appointment', 'schedule', 'follow_up', 'call_back', 'other'] as const;
type EventType = (typeof EVENT_TYPES)[number];

type ModalState =
  | { kind: 'new'; date: string; time: string; prefill?: CalendarEvent }
  | { kind: 'edit'; event: CalendarEvent }
  | { kind: 'view'; event: CalendarEvent };

const pad2 = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const parseYmd = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
};
const localDateTime = (iso: string) => {
  const d = new Date(iso);
  return { date: ymd(d), time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}` };
};

function statusClass(status: string): string {
  if (status === 'cancelled') return 'sb-cancelled';
  if (status === 'completed') return 'sb-completed';
  if (status === 'rescheduled') return 'sb-rescheduled';
  return 'sb-booked';
}

function providerLabel(provider: string): string {
  const map: Record<string, string> = {
    calendly: 'Calendly',
    calcom: 'Cal.com',
    microsoft_bookings: 'Microsoft Bookings',
    google_calendar: 'Google Calendar',
  };
  return map[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}

export function BookingsPage() {
  const { t, lang } = useI18n();
  const locale = lang === 'es' ? 'es-US' : 'en-US';
  const weekStart = lang === 'es' ? 1 : 0;
  const [bookings, setBookings] = useState<BookingListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState(false);
  const [leads, setLeads] = useState<LeadListItem[]>([]);
  const [viewMonth, setViewMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [modal, setModal] = useState<ModalState | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [missed, setMissed] = useState<MissedAppointment[]>([]);
  const [missedBusy, setMissedBusy] = useState<string | null>(null);
  const [missedError, setMissedError] = useState(false);
  const [recentAlerts, setRecentAlerts] = useState<RecentAppointmentAlert[]>([]);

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

  useEffect(() => {
    api
      .leads()
      .then((r) => setLeads(r.leads))
      .catch(() => {});
  }, [refresh]);

  useEffect(() => {
    let cancel = false;
    api
      .missedAppointments()
      .then((r) => {
        if (!cancel) setMissed(r.missed);
      })
      .catch(() => {});
    api
      .appointmentAlerts()
      .then((r) => {
        if (!cancel) setRecentAlerts(r.recent);
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [refresh]);

  const gridStart = useMemo(() => {
    const offset = (viewMonth.getDay() - weekStart + 7) % 7;
    return addDays(viewMonth, -offset);
  }, [viewMonth, weekStart]);

  const gridDays = useMemo(() => Array.from({ length: 42 }, (_, i) => addDays(gridStart, i)), [gridStart]);

  useEffect(() => {
    let cancel = false;
    const from = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate()).toISOString();
    const endDay = addDays(gridStart, 42);
    const to = new Date(endDay.getFullYear(), endDay.getMonth(), endDay.getDate()).toISOString();
    setEventsLoading(true);
    api
      .calendarEvents(from, to)
      .then((r) => {
        if (!cancel) {
          setEvents(r.events);
          setEventsError(false);
        }
      })
      .catch(() => {
        if (!cancel) setEventsError(true);
      })
      .finally(() => {
        if (!cancel) setEventsLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [gridStart, refresh]);

  const weekdayLabels = useMemo(() => {
    const baseSunday = new Date(2024, 0, 7);
    return Array.from({ length: 7 }, (_, i) =>
      new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(addDays(baseSunday, weekStart + i)),
    );
  }, [locale, weekStart]);

  const monthLabel = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(viewMonth);
  const todayKey = ymd(new Date());

  const fmtTime = (iso: string) => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  const fmtDateTime = (iso: string | null) =>
    iso
      ? new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(
          new Date(iso),
        )
      : '—';

  const eventsByDay = useMemo(() => {
    const map: Record<string, CalendarEvent[]> = {};
    for (const ev of events) {
      const key = ymd(new Date(ev.starts_at));
      (map[key] ??= []).push(ev);
    }
    return map;
  }, [events]);

  function openDay(dateKey: string) {
    setModal({ kind: 'new', date: dateKey, time: '09:00' });
  }

  function openEvent(ev: CalendarEvent) {
    if (ev.source === 'booking') {
      setModal({ kind: 'view', event: ev });
    } else if (ev.source === 'next_step') {
      const { date, time } = localDateTime(ev.starts_at);
      setModal({ kind: 'new', date, time, prefill: ev });
    } else {
      setModal({ kind: 'edit', event: ev });
    }
  }

  function onSaved(ev?: CalendarEvent) {
    setModal(null);
    setRefresh((r) => r + 1);
    window.dispatchEvent(new Event('aqtively:alerts'));
    if (ev) {
      const d = new Date(ev.starts_at);
      setViewMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    }
  }

  async function markMissed(m: MissedAppointment, action: 'completed' | 'not_interested') {
    setMissedBusy(m.id);
    setMissedError(false);
    try {
      if (action === 'completed') await api.updateLead(m.lead_id, { status: 'appointment_completed' });
      else await api.updateLead(m.lead_id, { not_interested: true });
      setRefresh((r) => r + 1);
      window.dispatchEvent(new Event('aqtively:alerts'));
    } catch {
      setMissedError(true);
    } finally {
      setMissedBusy(null);
    }
  }

  function rescheduleMissed(m: MissedAppointment) {
    if (m.source === 'booking') return;
    if (m.source === 'crm' && m.event_id) {
      const ev = events.find((e) => e.id === m.event_id) ?? {
        id: m.event_id, source: 'crm' as const, event_type: 'appointment', title: m.title, starts_at: m.starts_at,
        duration_minutes: m.duration_minutes, notes: m.notes, lead_id: m.lead_id, lead_name: m.lead_name, lead_phone: m.lead_phone,
      };
      setModal({ kind: 'edit', event: ev });
      return;
    }
    const prefill: CalendarEvent = {
      id: m.id, source: 'next_step', event_type: 'appointment', title: m.title, starts_at: m.starts_at,
      duration_minutes: m.duration_minutes, notes: m.notes, lead_id: m.lead_id, lead_name: m.lead_name, lead_phone: m.lead_phone,
    };
    const { date, time } = localDateTime(m.starts_at);
    setModal({ kind: 'new', date, time, prefill });
  }

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('nav.bookings')}</h1>
          <p>{t('calendar.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => setRefresh((r) => r + 1)}>
            {t('bookings.refresh')}
          </button>
          <button type="button" className="btn primary" onClick={() => openDay(todayKey)}>
            + {t('calendar.scheduleLead')}
          </button>
        </div>
      </div>

      <div className="panel missed-panel" style={{ marginBottom: 16 }}>
        <div className="cal-listhead">
          <h3>{t('missed.title')} ({missed.length})</h3>
          <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>{t('missed.hint')}</p>
        </div>
        {missed.length === 0 ? (
          <div className="helper" style={{ padding: '0 14px 12px' }}>{t('missed.empty')}</div>
        ) : (
          <div className="missed-list">
            {missed.map((m) => (
              <div className="missed-row" key={m.id}>
                <div className="missed-info">
                  <b>{m.lead_name}</b>
                  {m.lead_phone ? <span className="muted"> · {m.lead_phone}</span> : null}
                  <div>{m.title} · {fmtDateTime(m.starts_at)}</div>
                </div>
                <div className="missed-actions">
                  {m.source !== 'booking' && (
                    <button type="button" className="btn sm" disabled={missedBusy === m.id} onClick={() => rescheduleMissed(m)}>
                      {t('missed.reschedule')}
                    </button>
                  )}
                  <button type="button" className="btn sm" disabled={missedBusy === m.id} onClick={() => void markMissed(m, 'completed')}>
                    {t('missed.complete')}
                  </button>
                  <button type="button" className="btn sm" disabled={missedBusy === m.id} onClick={() => void markMissed(m, 'not_interested')}>
                    {t('missed.notInterested')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {missedError && <div className="err" style={{ padding: '0 14px 10px' }}>{t('missed.error')}</div>}
      </div>

      {recentAlerts.length > 0 && (
        <div className="panel missed-panel" style={{ marginBottom: 16 }}>
          <div className="cal-listhead">
            <h3>{t('alerts.recentTitle')}</h3>
            <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>{t('alerts.recentHint')}</p>
          </div>
          <div className="alert-list">
            {recentAlerts.slice(0, 8).map((a) => (
              <div className="alert-row" key={a.id}>
                <span className={`badge alertch-${a.channel}`}>{t(`alerts.channel.${a.channel}`)}</span>
                <span className="alert-msg">{a.message}</span>
                <span className={`badge ${a.status === 'failed' ? 'b-hot' : a.status === 'sent' || a.status === 'acknowledged' ? 'b-issued' : 'b-new'}`}>
                  {t(`alerts.status.${a.status}`)}
                </span>
                {a.error && <div className="alert-err">{a.error}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="calhead">
          <div className="calnav">
            <button type="button" className="btn sm" aria-label={t('calendar.prev')} onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))}>
              ‹
            </button>
            <button type="button" className="btn sm" onClick={() => setViewMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>
              {t('calendar.today')}
            </button>
            <button type="button" className="btn sm" aria-label={t('calendar.next')} onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))}>
              ›
            </button>
            <b className="calmonth">{monthLabel}</b>
          </div>
          {eventsLoading && <span className="helper">{t('bookings.loading')}</span>}
        </div>

        {eventsError ? (
          <div className="errorbox" style={{ margin: 12 }}>{t('calendar.loadError')}</div>
        ) : (
          <>
            <div className="callegend">
              {(['appointment', 'schedule', 'follow_up', 'call_back', 'other', 'booking'] as const).map((k) => (
                <span key={k}>
                  <i className={`legenddot calev ${k}`} style={{ padding: 0, width: 9, height: 9, borderLeftWidth: 0 }} />
                  {t(`calendar.type.${k}`)}
                </span>
              ))}
            </div>
            <div className="calbodywrap">
              <div className="calwrap">
                <div className="calweek">
                  {weekdayLabels.map((w) => (
                    <div key={w}>{w}</div>
                  ))}
                </div>
                <div className="calgrid">
                  {gridDays.map((day) => {
                    const key = ymd(day);
                    const dayEvents = eventsByDay[key] ?? [];
                    const inMonth = day.getMonth() === viewMonth.getMonth();
                    const cls = `calday${inMonth ? '' : ' out'}${key === todayKey ? ' today' : ''}`;
                    return (
                      <div className={cls} key={key} data-date={key}>
                        <div className="caldayhead">
                          <span className="caldaynum">{day.getDate()}</span>
                          <button
                            type="button"
                            className="caladd"
                            aria-label={`${t('calendar.scheduleLead')} ${key}`}
                            title={t('calendar.scheduleLead')}
                            onClick={() => openDay(key)}
                          >
                            +
                          </button>
                        </div>
                        {dayEvents.map((ev) => (
                          <button
                            key={ev.id}
                            type="button"
                            className={`calev ${ev.event_type}`}
                            title={`${fmtTime(ev.starts_at)} · ${ev.title} · ${ev.lead_name}`}
                            onClick={() => openEvent(ev)}
                          >
                            <b>{fmtTime(ev.starts_at)}</b> {ev.lead_name}
                            {ev.title && ev.title !== ev.lead_name ? ` · ${ev.title}` : ''}
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="helper" style={{ padding: '10px 14px' }}>{t('calendar.hint')}</div>
          </>
        )}
      </div>

      <div className="panel">
        <div className="cal-listhead">
          <h3>{t('bookings.title')}</h3>
          <div className="sub">{t('bookings.subtitle')}</div>
        </div>
        {error ? (
          <div className="errorbox" style={{ margin: 12 }}>{t('bookings.loadError')}</div>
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

      {modal && (
        <CalendarEventModal
          key={
            modal.kind === 'new'
              ? `new-${modal.date}-${modal.time}-${modal.prefill?.id ?? 'blank'}`
              : `${modal.kind}-${modal.event.id}`
          }
          modal={modal}
          leads={leads}
          fmtDateTime={fmtDateTime}
          onClose={() => setModal(null)}
          onSaved={onSaved}
        />
      )}
    </>
  );
}

function CalendarEventModal({
  modal,
  leads,
  fmtDateTime,
  onClose,
  onSaved,
}: {
  modal: ModalState;
  leads: LeadListItem[];
  fmtDateTime: (iso: string | null) => string;
  onClose: () => void;
  onSaved: (ev?: CalendarEvent) => void;
}) {
  const { t } = useI18n();
  const [leadId, setLeadId] = useState(() => {
    if (modal.kind === 'new') return modal.prefill?.lead_id ?? '';
    if (modal.kind === 'edit') return modal.event.lead_id;
    return '';
  });
  const [leadSearch, setLeadSearch] = useState('');
  const [eventType, setEventType] = useState<EventType>(() => {
    if (modal.kind === 'new') {
      if (!modal.prefill) return 'appointment';
      return (EVENT_TYPES as readonly string[]).includes(modal.prefill.event_type)
        ? (modal.prefill.event_type as EventType)
        : 'follow_up';
    }
    if (modal.kind === 'edit') {
      const v = modal.event.event_type;
      return (EVENT_TYPES as readonly string[]).includes(v) ? (v as EventType) : 'follow_up';
    }
    return 'appointment';
  });
  const [title, setTitle] = useState(() => (modal.kind === 'new' ? (modal.prefill?.title ?? '') : modal.kind === 'edit' ? modal.event.title : ''));
  const initialWhen = (() => {
    if (modal.kind === 'new') return { date: modal.date, time: modal.time };
    if (modal.kind === 'edit') return localDateTime(modal.event.starts_at);
    return { date: '', time: '09:00' };
  })();
  const [date, setDate] = useState(initialWhen.date);
  const [time, setTime] = useState(initialWhen.time);
  const [duration, setDuration] = useState(() => (modal.kind === 'edit' ? String(modal.event.duration_minutes || 30) : '30'));
  const [notes, setNotes] = useState(() => (modal.kind === 'edit' ? (modal.event.notes ?? '') : ''));
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (modal.kind === 'view') {
    const ev = modal.event;
    return (
      <div className="modal-back" role="dialog" aria-modal="true" aria-label={t('calendar.detailsTitle')} onClick={onClose}>
        <div className="modal" style={{ maxWidth: 470 }} onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <h2>{t('calendar.detailsTitle')}</h2>
            <button type="button" className="modal-close" onClick={onClose} aria-label={t('calendar.close')}>×</button>
          </div>
          <div className="modal-body">
            <dl className="caldetail">
              <dt>{t('calendar.titleLabel')}</dt>
              <dd>{ev.title}</dd>
              <dt>{t('bookings.col.when')}</dt>
              <dd>{fmtDateTime(ev.starts_at)}</dd>
              <dt>{t('calendar.leadLabel')}</dt>
              <dd>{ev.lead_name}{ev.lead_phone ? ` · ${ev.lead_phone}` : ''}</dd>
              <dt>{t('calendar.typeLabel')}</dt>
              <dd>{t('calendar.type.booking')}{ev.provider ? ` · ${providerLabel(ev.provider)}` : ''}</dd>
              {ev.booking_status && (
                <>
                  <dt>{t('calendar.statusLabel')}</dt>
                  <dd><span className={`status-badge ${statusClass(ev.booking_status)}`}>{t(`bookings.status.${ev.booking_status}`)}</span></dd>
                </>
              )}
              {ev.location && (
                <>
                  <dt>{t('calendar.notesLabel')}</dt>
                  <dd>{ev.location}</dd>
                </>
              )}
            </dl>
            {ev.meeting_url && (
              <p style={{ marginTop: 12 }}>
                <a className="btn sm" href={ev.meeting_url} target="_blank" rel="noreferrer noopener">{t('calendar.openMeeting')}</a>
              </p>
            )}
          </div>
          <div className="modal-foot">
            <button type="button" className="btn sm" onClick={onClose}>{t('calendar.close')}</button>
          </div>
        </div>
      </div>
    );
  }

  const editing = modal.kind === 'edit';
  const leadLocked = editing || Boolean(modal.kind === 'new' && modal.prefill);
  const currentLead = leads.find((l) => l.id === leadId);
  const q = leadSearch.trim().toLowerCase();
  let visibleLeads = q
    ? leads.filter((l) => `${l.first_name} ${l.last_name} ${l.phone_e164 ?? ''} ${l.city ?? ''} ${l.state ?? ''}`.toLowerCase().includes(q))
    : leads;
  if (currentLead && !visibleLeads.some((l) => l.id === currentLead.id)) visibleLeads = [currentLead, ...visibleLeads];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!leadLocked && !leadId) {
      setError(t('calendar.leadRequired'));
      return;
    }
    if (!date || !time) {
      setError(t('calendar.timeRequired'));
      return;
    }
    const starts = new Date(`${date}T${time}:00`);
    if (Number.isNaN(starts.getTime())) {
      setError(t('calendar.timeRequired'));
      return;
    }
    setBusy('save');
    try {
      const payload = {
        event_type: eventType,
        title: title.trim() || null,
        starts_at: starts.toISOString(),
        duration_minutes: Number(duration) || 30,
        notes: notes.trim() || null,
      };
      let ev: CalendarEvent;
      if (editing) {
        ev = (await api.updateCalendarEvent(modal.event.id, payload)).event;
      } else {
        ev = (await api.createCalendarEvent({ lead_id: leadId, ...payload })).event;
      }
      onSaved(ev);
    } catch {
      setError(t('calendar.error'));
      setBusy(null);
    }
  }

  async function remove() {
    if (!editing) return;
    if (!window.confirm(t('calendar.confirmDelete'))) return;
    setError(null);
    setBusy('delete');
    try {
      await api.deleteCalendarEvent(modal.event.id);
      onSaved();
    } catch {
      setError(t('calendar.deleteError'));
      setBusy(null);
    }
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={editing ? t('calendar.editTitle') : t('calendar.newTitle')} onClick={onClose}>
      <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{editing ? t('calendar.editTitle') : t('calendar.newTitle')}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('calendar.cancel')}>×</button>
        </div>
        <form onSubmit={submit}>
          <div className="modal-body">
            {error && <div className="form-error" role="alert">{error}</div>}
            <div className="field">
              <label htmlFor="cal-lead">{t('calendar.leadLabel')}</label>
              {leadLocked ? (
                <div>
                  <b>{currentLead ? `${currentLead.first_name} ${currentLead.last_name}` : (modal.kind === 'new' ? modal.prefill?.lead_name : modal.event.lead_name)}</b>
                  {currentLead?.phone_e164 ? <span className="muted"> · {currentLead.phone_e164}</span> : null}
                  <div className="helper">{t('calendar.leadLocked')}</div>
                </div>
              ) : (
                <>
                  <input
                    type="search"
                    value={leadSearch}
                    onChange={(e) => setLeadSearch(e.target.value)}
                    placeholder={t('calendar.leadSearchPh')}
                    aria-label={t('calendar.leadSearch')}
                    style={{ marginBottom: 6 }}
                  />
                  <select id="cal-lead" value={leadId} onChange={(e) => setLeadId(e.target.value)}>
                    <option value="">{t('calendar.leadSelect')}</option>
                    {visibleLeads.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.first_name} {l.last_name}{l.phone_e164 ? ` · ${l.phone_e164}` : ''}{l.language === 'es' ? ' · ES' : ''}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </div>

            <div className="calmodal-grid">
              <div className="field">
                <label htmlFor="cal-type">{t('calendar.typeLabel')}</label>
                <select id="cal-type" value={eventType} onChange={(e) => setEventType(e.target.value as EventType)}>
                  {EVENT_TYPES.map((et) => (
                    <option key={et} value={et}>{t(`calendar.type.${et}`)}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="cal-duration">{t('calendar.durationLabel')}</label>
                <select id="cal-duration" value={duration} onChange={(e) => setDuration(e.target.value)}>
                  {[15, 30, 45, 60, 90, 120].map((m) => (
                    <option key={m} value={String(m)}>{m}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="cal-date">{t('calendar.dateLabel')}</label>
                <input id="cal-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="cal-time">{t('calendar.timeLabel')}</label>
                <input id="cal-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
              </div>
            </div>

            <div className="field">
              <label htmlFor="cal-title">{t('calendar.titleLabel')}</label>
              <input
                id="cal-title"
                value={title}
                maxLength={160}
                placeholder={t('calendar.titlePlaceholder')}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="cal-notes">{t('calendar.notesLabel')}</label>
              <textarea id="cal-notes" rows={3} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
            {(eventType === 'appointment' || eventType === 'schedule') && (
              <p className="helper" style={{ marginTop: 8 }}>{t('calendar.alertsNote')}</p>
            )}
          </div>
          <div className="modal-foot" style={{ justifyContent: editing ? 'space-between' : 'flex-end' }}>
            {editing && (
              <button type="button" className="btn sm danger" onClick={() => void remove()} disabled={busy !== null}>
                {busy === 'delete' ? t('calendar.deleting') : t('calendar.delete')}
              </button>
            )}
            <div className="row">
              <button type="button" className="btn sm" onClick={onClose} disabled={busy !== null}>{t('calendar.cancel')}</button>
              <button type="submit" className="btn sm primary" disabled={busy !== null}>
                {busy === 'save' ? t('calendar.saving') : editing ? t('calendar.save') : t('calendar.scheduleBtn')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
