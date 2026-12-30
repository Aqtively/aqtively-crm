import { useEffect, useState } from 'react';
import { api, type LeadListItem } from '../api';
import { useI18n } from '../i18nContext';

const ACTIVE_STAGES = [
  'new', 'contact_attempted', 'contacted', 'appointment_scheduled', 'appointment_completed',
  'needs_analysis', 'presentation', 'application_submitted', 'underwriting', 'approved', 'issued', 'paid',
];

export function PipelinePage() {
  const { t } = useI18n();
  const [leads, setLeads] = useState<LeadListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    api
      .leads()
      .then((r) => {
        if (!cancel) {
          setLeads(r.leads);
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

  const product = (key: string | null) => {
    if (!key) return '';
    const s = t(`product.${key}`);
    return s === `product.${key}` ? key : s;
  };
  const source = (key: string, fallback: string) => {
    const s = t(`source.${key}`);
    return s === `source.${key}` ? fallback : s;
  };

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('pipeline.title')}</h1>
          <p>{t('pipeline.subtitle')}</p>
        </div>
      </div>

      {error ? (
        <div className="panel"><div className="errorbox">{t('pipeline.loadError')}</div></div>
      ) : loading ? (
        <div className="panel"><div className="state-box">{t('pipeline.loading')}</div></div>
      ) : (
        <div className="kanban" data-testid="kanban">
          {ACTIVE_STAGES.map((stage) => {
            const items = leads.filter((l) => l.status === stage);
            return (
              <div className="col" key={stage}>
                <h4>
                  {t(`stage.${stage}`)}
                  <span>{items.length}</span>
                </h4>
                {items.length === 0 ? (
                  <div className="muted" style={{ fontSize: 11.5, padding: '2px 4px 6px' }}>{t('pipeline.empty')}</div>
                ) : (
                  items.map((l) => (
                    <div className="deal" key={l.id}>
                      <b>{l.first_name} {l.last_name}</b>
                      <small>
                        {[product(l.product_interest), `${t('leads.table.score')} ${l.score}`].filter(Boolean).join(' · ')}
                      </small>
                      <div className="foot">
                        <span>{source(l.source_key, l.source_label)}</span>
                        <span style={{ marginLeft: 'auto', color: 'var(--muted)' }}>
                          {[l.city, l.state].filter(Boolean).join(', ')}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
