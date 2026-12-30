import { useEffect, useState } from 'react';
import { api, type DashboardResponse } from '../api';
import { useI18n } from '../i18nContext';

const FUNNEL = ['new', 'contact_attempted', 'contacted', 'appointment_scheduled', 'needs_analysis', 'presentation', 'application_submitted', 'issued', 'paid'];

export function DashboardPage() {
  const { t } = useI18n();
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    api
      .dashboard()
      .then((d) => {
        if (!cancel) {
          setData(d);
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
  }, []);

  const cards = data
    ? [
        { k: t('dash.cards.total'), v: data.cards.total },
        { k: t('dash.cards.newToday'), v: data.cards.new_today },
        { k: t('dash.cards.notContacted'), v: data.cards.not_contacted },
        { k: t('dash.cards.appointments'), v: data.cards.appointments },
        { k: t('dash.cards.hot'), v: data.cards.hot },
      ]
    : [];

  const maxSource = data ? Math.max(1, ...data.sources.map((s) => s.count)) : 1;
  const stageCount = (status: string) => data?.stages.find((s) => s.status === status)?.count ?? 0;
  const maxFunnel = data ? Math.max(1, ...FUNNEL.map((s) => stageCount(s))) : 1;

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('dash.title')}</h1>
          <p>{t('dash.subtitle')}</p>
        </div>
      </div>

      {error ? (
        <div className="panel"><div className="errorbox">{t('dash.loadError')}</div></div>
      ) : loading || !data ? (
        <div className="panel"><div className="state-box">{t('dash.loading')}</div></div>
      ) : data.cards.total === 0 ? (
        <div className="panel"><div className="state-box"><b>{t('dash.empty')}</b></div></div>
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
              <h3>{t('dash.bySource')}</h3>
              <div className="sub">{t('dash.bySourceSub')}</div>
              <div className="rows">
                {data.sources.map((s) => {
                  const label = (() => {
                    const tr = t(`source.${s.key}`);
                    return tr === `source.${s.key}` ? s.label : tr;
                  })();
                  return (
                    <div className="srow" key={s.key}>
                      <span>{label}</span>
                      <div className="track">
                        <div className="fill2" style={{ width: `${Math.round((s.count / maxSource) * 100)}%` }} />
                      </div>
                      <b>{s.count}</b>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="panel panelpad">
              <h3>{t('dash.funnel')}</h3>
              <div className="sub">{t('dash.funnelSub')}</div>
              <div className="bars">
                {FUNNEL.map((status) => {
                  const count = stageCount(status);
                  const h = count === 0 ? 0 : Math.max(6, Math.round((count / maxFunnel) * 100));
                  return (
                    <div className="bar" key={status}>
                      <div className="fill" style={{ height: `${h}%`, opacity: count === 0 ? 0.25 : 1 }} />
                      <span className="lbl">{t(`stageShort.${status}`)} {count}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
