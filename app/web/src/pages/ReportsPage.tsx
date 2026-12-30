import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type ReportsResponse } from '../api';
import { useI18n } from '../i18nContext';

export function ReportsPage() {
  const { t } = useI18n();
  const [data, setData] = useState<ReportsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.reports();
      setData(res);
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

  const label = (key: string, fallback: string) => {
    const s = t(key);
    return s === key ? fallback : s;
  };

  const dailyText = useMemo(() => {
    if (!data) return '';
    const lines = [
      `${t('reports.dailyTitle')} — ${data.daily.date}`,
      `${t('reports.newLeads')}: ${data.daily.new_leads}`,
      `${t('reports.callsToday')}: ${data.daily.calls}`,
      `${t('reports.chatsToday')}: ${data.daily.chats}`,
      `${t('reports.bookingsToday')}: ${data.daily.bookings}`,
      `${t('reports.notContacted')}: ${data.daily.not_contacted}`,
    ];
    if (data.tasks.length > 0) {
      lines.push('');
      lines.push(`${t('reports.tasks')}: ${data.tasks.length}`);
      for (const task of data.tasks) {
        lines.push(
          `- ${task.first_name} ${task.last_name}${task.next_step_label ? ` — ${task.next_step_label}` : ''}${task.overdue ? ` (${t('reports.overdue')})` : ''}`,
        );
      }
    }
    return lines.join('\n');
  }, [data, t]);

  async function copyDaily() {
    try {
      await navigator.clipboard.writeText(dailyText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // The text is still in the box when the clipboard is blocked.
    }
  }

  const cards = data
    ? [
        { k: t('reports.newLeads'), v: data.daily.new_leads },
        { k: t('reports.callsToday'), v: data.daily.calls },
        { k: t('reports.chatsToday'), v: data.daily.chats },
        { k: t('reports.bookingsToday'), v: data.daily.bookings },
        { k: t('reports.notContacted'), v: data.daily.not_contacted },
      ]
    : [];

  const maxStage = data ? Math.max(1, ...data.stages.map((s) => s.count)) : 1;
  const maxProduct = data ? Math.max(1, ...data.products.map((p) => p.count)) : 1;

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('reports.title')}</h1>
          <p>{t('reports.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => void load()}>{t('reports.refresh')}</button>
          <button type="button" className="btn" onClick={copyDaily} disabled={!data}>
            {copied ? t('reports.copied') : t('reports.copyDaily')}
          </button>
        </div>
      </div>

      {error ? (
        <div className="panel"><div className="errorbox">{t('reports.loadError')}</div></div>
      ) : loading || !data ? (
        <div className="panel"><div className="state-box">{t('common.loading')}</div></div>
      ) : (
        <>
          <div className="cards five">
            {cards.map((c) => (
              <div className="card" key={c.k}>
                <div className="k">{c.k}</div>
                <div className="v">{c.v}</div>
              </div>
            ))}
          </div>

          <div className="dash">
            <div className="panel panelpad">
              <h3>{t('reports.dailyTitle')}</h3>
              <div className="sub">{t('reports.dailySub')}</div>
              <pre className="codebox">{dailyText}</pre>
            </div>
            <div className="panel panelpad">
              <h3>{t('reports.tasks')}</h3>
              <div className="sub">{t('reports.dailyTitle')} · {data.daily.date}</div>
              {data.tasks.length === 0 ? (
                <div className="helper">{t('reports.tasksEmpty')}</div>
              ) : (
                <div className="rows">
                  {data.tasks.map((task) => (
                    <div className="src" key={task.lead_id} style={{ marginBottom: 0 }}>
                      <b>{task.first_name} {task.last_name}</b>
                      <span>{task.next_step_label ?? t('leads.noNextStep')}</span>
                      <span className="seed">
                        {new Date(task.next_step_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        {task.overdue ? ` · ${t('reports.overdue')}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="panel">
            <div className="panelpad" style={{ paddingBottom: 0 }}>
              <h3>{t('reports.sources')}</h3>
              <div className="sub">{t('reports.sourcesSub')}</div>
            </div>
            {data.sources.length === 0 ? (
              <div className="state-box">{t('reports.empty')}</div>
            ) : (
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('reports.col.source')}</th>
                      <th>{t('reports.col.leads')}</th>
                      <th>{t('reports.col.contacted')}</th>
                      <th>{t('reports.col.appointments')}</th>
                      <th>{t('reports.col.issued')}</th>
                      <th>{t('reports.col.rate')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.sources.map((s) => {
                      const total = Number(s.total);
                      const appts = Number(s.appointments);
                      const rate = total > 0 ? Math.round((appts / total) * 100) : 0;
                      return (
                        <tr key={s.key} className="row" style={{ cursor: 'default' }}>
                          <td><b style={{ fontSize: 13 }}>{label(`source.${s.key}`, s.label)}</b></td>
                          <td>{total}</td>
                          <td>{Number(s.contacted)}</td>
                          <td>{appts}</td>
                          <td>{Number(s.issued)}</td>
                          <td>{rate}%</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="dash">
            <div className="panel panelpad">
              <h3>{t('reports.funnel')}</h3>
              <div className="rows">
                {data.stages.map((s) => (
                  <div className="srow" key={s.status}>
                    <span>{t(`stageShort.${s.status}`) === `stageShort.${s.status}` ? s.status : t(`stageShort.${s.status}`)}</span>
                    <div className="track">
                      <div className="fill2" style={{ width: `${Math.round((Number(s.count) / maxStage) * 100)}%` }} />
                    </div>
                    <b>{Number(s.count)}</b>
                  </div>
                ))}
              </div>
            </div>

            <div className="panel panelpad">
              <h3>{t('reports.products')}</h3>
              <div className="rows">
                {data.products.length === 0 ? (
                  <div className="helper">{t('reports.empty')}</div>
                ) : (
                  data.products.map((p) => (
                    <div className="srow" key={p.product_interest ?? 'none'}>
                      <span>{p.product_interest ? label(`product.${p.product_interest}`, p.product_interest) : t('reports.noProduct')}</span>
                      <div className="track">
                        <div className="fill2" style={{ width: `${Math.round((Number(p.count) / maxProduct) * 100)}%` }} />
                      </div>
                      <b>{Number(p.count)}</b>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="dash">
            <div className="panel panelpad">
              <h3>{t('reports.channels')}</h3>
              <div className="rows">
                <div className="src" style={{ marginBottom: 0 }}>
                  <b>{t('reports.bookings')}</b>
                  <span>{data.bookings.total} · {data.bookings.upcoming} {t('reports.upcoming')}</span>
                </div>
                <div className="src" style={{ marginBottom: 0 }}>
                  <b>{t('reports.calls')}</b>
                  <span>{data.calls.total} · {data.calls.connected} {t('outcome.connected').toLowerCase()}</span>
                </div>
                <div className="src" style={{ marginBottom: 0 }}>
                  <b>{t('reports.inbox')}</b>
                  <span>{data.inbox.conversations} {t('reports.conversations')} · {data.inbox.unread} {t('reports.unread')}</span>
                </div>
              </div>
            </div>

            <div className="panel">
              <div className="panelpad" style={{ paddingBottom: 0 }}>
                <h3>{t('reports.trend')}</h3>
              </div>
              <div className="tablewrap">
                <table style={{ minWidth: 0 }}>
                  <thead>
                    <tr>
                      <th>{t('reports.col.date')}</th>
                      <th>{t('reports.col.leads')}</th>
                      <th>{t('reports.col.calls')}</th>
                      <th>{t('reports.col.chats')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.trend.map((d) => (
                      <tr key={d.date} className="row" style={{ cursor: 'default' }}>
                        <td>{d.date}</td>
                        <td>{d.leads}</td>
                        <td>{d.calls}</td>
                        <td>{d.chats}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
