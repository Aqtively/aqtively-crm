import { useCallback, useEffect, useState } from 'react';
import { api, type DashboardResponse, type ReportsResponse, type SessionUser } from '../api';
import { useI18n } from '../i18nContext';
import type { Go } from '../nav';
import { EmptyState } from '../components/EmptyState';
import { Icon, type IconName } from '../components/Icon';

const FUNNEL = [
  'new',
  'contact_attempted',
  'contacted',
  'appointment_scheduled',
  'appointment_completed',
  'needs_analysis',
  'presentation',
  'application_submitted',
  'underwriting',
  'approved',
  'issued',
  'paid',
];

function Kpi({
  icon,
  tone,
  label,
  value,
  sub,
}: {
  icon: IconName;
  tone: 'blue' | 'green' | 'amber' | 'violet' | 'red';
  label: string;
  value: number;
  sub: string;
}) {
  return (
    <div className={`card kpi kpi-${tone}`}>
      <div className="kpi-head">
        <span className="kpi-ico">
          <Icon name={icon} size={17} />
        </span>
        <span className="k">{label}</span>
      </div>
      <div className="v">{value.toLocaleString()}</div>
      <div className="d">{sub}</div>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <>
      <div className="cards five">
        {[0, 1, 2, 3, 4].map((i) => (
          <div className="card kpi" key={i}>
            <div className="skel skel-line" style={{ width: '55%' }} />
            <div className="skel skel-big" />
            <div className="skel skel-line" style={{ width: '70%' }} />
          </div>
        ))}
      </div>
      <div className="dashgrid">
        <div className="panel panelpad">
          <div className="skel skel-line" style={{ width: 160, marginBottom: 14 }} />
          <div className="skel skel-row" />
          <div className="skel skel-row" />
          <div className="skel skel-row" />
        </div>
        <div className="panel panelpad">
          <div className="skel skel-line" style={{ width: 140, marginBottom: 14 }} />
          <div className="skel skel-chart" />
        </div>
      </div>
    </>
  );
}

export function DashboardPage({ user, go }: { user: SessionUser; go: Go }) {
  const { t, lang } = useI18n();
  const locale = lang === 'es' ? 'es-US' : 'en-US';
  const [dash, setDash] = useState<DashboardResponse | null>(null);
  const [reports, setReports] = useState<ReportsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(() => {
    let cancel = false;
    setLoading(true);
    setError(false);
    Promise.all([api.dashboard(), api.reports()])
      .then(([d, r]) => {
        if (cancel) return;
        setDash(d);
        setReports(r);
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
  }, []);

  useEffect(() => load(), [load]);

  const hour = new Date().getHours();
  const greet = hour < 12 ? t('dash.greetingMorning') : hour < 18 ? t('dash.greetingAfternoon') : t('dash.greetingEvening');
  const firstName = user.full_name.trim().split(/\s+/)[0] || user.full_name;
  const todayLabel = new Intl.DateTimeFormat(locale, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());

  const stageLabel = (status: string) => {
    const s = t(`stage.${status}`);
    return s === `stage.${status}` ? status.replace(/_/g, ' ') : s;
  };

  const cards = dash?.cards;
  const total = cards?.total ?? 0;
  const tasks = [...(reports?.tasks ?? [])].sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    return new Date(a.next_step_at).getTime() - new Date(b.next_step_at).getTime();
  });
  const shownTasks = tasks.slice(0, 5);
  const overdueCount = tasks.filter((task) => task.overdue).length;
  const days = (reports?.trend ?? []).slice(-7);
  const trendMax = Math.max(1, ...days.flatMap((d) => [d.leads, d.calls, d.chats]));

  const sources = [...(dash?.sources ?? [])].sort((a, b) => b.count - a.count);
  const sourceMax = Math.max(1, ...sources.map((s) => s.count));
  const stageMap = new Map((dash?.stages ?? []).map((s) => [s.status, s.count]));
  const funnel = FUNNEL.map((status) => ({ status, count: stageMap.get(status) ?? 0 })).filter((s) => s.count > 0);
  const funnelMax = Math.max(1, ...funnel.map((s) => s.count));

  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(
      new Date(iso),
    );

  return (
    <>
      <div className="pagehead dashhead">
        <div>
          <h1>
            {greet}, {firstName}
          </h1>
          <p>
            <span className="dashdate">{todayLabel}</span> · {t('dash.homeSubtitle')}
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn primary" onClick={() => go('leads', { new: '1' })}>
            <Icon name="plus" size={16} /> {t('dash.newLead')}
          </button>
          <button type="button" className="btn" onClick={() => go('coach')}>
            <Icon name="target" size={16} /> {t('dash.openCoach')}
          </button>
        </div>
      </div>

      {error ? (
        <div className="panel">
          <div className="errorbox" style={{ margin: 16 }}>
            {t('dash.loadError')}{' '}
            <button type="button" className="linkbtn" onClick={() => load()}>
              {t('dash.retry')}
            </button>
          </div>
        </div>
      ) : loading && !dash ? (
        <DashboardSkeleton />
      ) : dash && cards && total === 0 ? (
        <div className="panel">
          <EmptyState
            icon="users"
            title={t('dash.emptyTitle')}
            body={t('dash.emptyBody')}
            actions={
              <>
                <button type="button" className="btn primary" onClick={() => go('leads', { new: '1' })}>
                  <Icon name="plus" size={16} /> {t('dash.newLead')}
                </button>
                <button type="button" className="btn" onClick={() => go('coach')}>
                  <Icon name="target" size={16} /> {t('dash.emptyCoach')}
                </button>
                <button type="button" className="btn" onClick={() => go('pipeline')}>
                  <Icon name="columns" size={16} /> {t('dash.emptyPipeline')}
                </button>
              </>
            }
          />
        </div>
      ) : dash && cards ? (
        <>
          <div className="cards five">
            <Kpi icon="users" tone="blue" label={t('dash.cards.total')} value={cards.total} sub={t('dash.sub.total')} />
            <Kpi icon="sparkles" tone="green" label={t('dash.cards.newToday')} value={cards.new_today} sub={t('dash.sub.newToday')} />
            <Kpi icon="clock" tone="amber" label={t('dash.cards.notContacted')} value={cards.not_contacted} sub={t('dash.sub.notContacted')} />
            <Kpi icon="calendar" tone="violet" label={t('dash.cards.appointments')} value={cards.appointments} sub={t('dash.sub.appointments')} />
            <Kpi icon="bolt" tone="red" label={t('dash.cards.hot')} value={cards.hot} sub={t('dash.sub.hot')} />
          </div>

          <section className="panel panelpad qa-panel">
            <div className="cardhead">
              <div>
                <h3>{t('growth.quickTitle')}</h3>
                <div className="sub">{t('growth.quickSub')}</div>
              </div>
            </div>
            <div className="qa-row">
              <button type="button" className="btn sm" onClick={() => go('leads', { new: '1' })}><Icon name="plus" size={14} /> {t('dash.newLead')}</button>
              <button type="button" className="btn sm" onClick={() => go('growth', { tab: 'reviews' })}><Icon name="target" size={14} /> {t('growth.tab.reviews')}</button>
              <button type="button" className="btn sm" onClick={() => go('growth', { tab: 'social' })}><Icon name="sparkles" size={14} /> {t('growth.tab.social')}</button>
              <button type="button" className="btn sm" onClick={() => go('growth', { tab: 'sites' })}><Icon name="file" size={14} /> {t('growth.tab.sites')}</button>
              <button type="button" className="btn sm" onClick={() => go('growth', { tab: 'payments' })}><Icon name="dollar" size={14} /> {t('growth.tab.payments')}</button>
              <button type="button" className="btn sm" onClick={() => go('growth', { tab: 'receptionist' })}><Icon name="headset" size={14} /> {t('growth.tab.receptionist')}</button>
              <button type="button" className="btn sm" onClick={() => go('inbox')}><Icon name="inbox" size={14} /> {t('nav.inbox')}</button>
            </div>
          </section>

          <div className="dashgrid">
            <section className="panel panelpad">
              <div className="cardhead">
                <div>
                  <h3>{t('dash.todayTitle')}</h3>
                  <div className="sub">{t('dash.todaySub')}</div>
                </div>
                {overdueCount > 0 && (
                  <span className="badge b-hot">
                    {overdueCount} {t('dash.overdue')}
                  </span>
                )}
              </div>
              {shownTasks.length === 0 ? (
                <div className="taskclear">
                  <span className="taskclear-ico">
                    <Icon name="check" size={18} />
                  </span>
                  <div>
                    <b>{t('dash.noTasksTitle')}</b>
                    <small>{t('dash.noTasksBody')}</small>
                  </div>
                </div>
              ) : (
                <div className="tasklist">
                  {shownTasks.map((task) => (
                    <button
                      key={`${task.lead_id}-${task.next_step_at}`}
                      type="button"
                      className={`taskrow${task.overdue ? ' overdue' : ''}`}
                      onClick={() => go('leads', { lead: task.lead_id })}
                    >
                      <span className="taskdot" aria-hidden="true" />
                      <span className="taskwho">
                        <b>
                          {task.first_name} {task.last_name}
                        </b>
                        <small>{task.next_step_label || stageLabel(task.status)}</small>
                      </span>
                      <span className="taskwhen">
                        {task.overdue && <span className="badge b-hot">{t('dash.overdue')}</span>}
                        <small>{when(task.next_step_at)}</small>
                      </span>
                      <Icon name="chevronRight" size={15} />
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className="panel panelpad">
              <div className="cardhead">
                <div>
                  <h3>{t('dash.activityTitle')}</h3>
                  <div className="sub">{t('dash.activitySub')}</div>
                </div>
                <div className="legend">
                  <span>
                    <i className="lg lg-leads" /> {t('dash.legendLeads')}
                  </span>
                  <span>
                    <i className="lg lg-calls" /> {t('dash.legendCalls')}
                  </span>
                  <span>
                    <i className="lg lg-chats" /> {t('dash.legendChats')}
                  </span>
                </div>
              </div>
              <div className="trendchart" role="img" aria-label={t('dash.activityTitle')}>
                {days.map((d) => {
                  const day = new Date(`${d.date}T00:00:00`);
                  const label = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(day);
                  return (
                    <div className="tday" key={d.date}>
                      <div className="tbars">
                        <i
                          className="tbar tbar-leads"
                          style={{ height: `${Math.max(3, Math.round((d.leads / trendMax) * 100))}%` }}
                          title={`${t('dash.legendLeads')}: ${d.leads}`}
                        />
                        <i
                          className="tbar tbar-calls"
                          style={{ height: `${Math.max(3, Math.round((d.calls / trendMax) * 100))}%` }}
                          title={`${t('dash.legendCalls')}: ${d.calls}`}
                        />
                        <i
                          className="tbar tbar-chats"
                          style={{ height: `${Math.max(3, Math.round((d.chats / trendMax) * 100))}%` }}
                          title={`${t('dash.legendChats')}: ${d.chats}`}
                        />
                      </div>
                      <small>{label}</small>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          <div className="dash">
            <section className="panel panelpad">
              <div className="cardhead">
                <div>
                  <h3>{t('dash.bySource')}</h3>
                  <div className="sub">{t('dash.bySourceSub')}</div>
                </div>
              </div>
              {sources.length === 0 ? (
                <p className="helper">{t('dash.sourcesEmpty')}</p>
              ) : (
                <div className="rows">
                  {sources.map((s) => (
                    <div className="srow" key={s.key}>
                      <span className="slabel" title={s.label}>
                        {s.label}
                      </span>
                      <div className="track">
                        <div className="fill2" style={{ width: `${Math.max(2, Math.round((s.count / sourceMax) * 100))}%` }} />
                      </div>
                      <b>{s.count}</b>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="panel panelpad">
              <div className="cardhead">
                <div>
                  <h3>{t('dash.funnel')}</h3>
                  <div className="sub">{t('dash.funnelSub')}</div>
                </div>
              </div>
              {funnel.length === 0 ? (
                <p className="helper">{t('dash.funnelEmpty')}</p>
              ) : (
                <div className="rows">
                  {funnel.map((s) => (
                    <div className="srow stage" key={s.status}>
                      <span className="slabel" title={stageLabel(s.status)}>
                        {stageLabel(s.status)}
                      </span>
                      <div className="track">
                        <div
                          className={`fill2 fill-stage fill-${s.status}`}
                          style={{ width: `${Math.max(2, Math.round((s.count / funnelMax) * 100))}%` }}
                        />
                      </div>
                      <b>{s.count}</b>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      ) : null}
    </>
  );
}
