import { useEffect, useState } from 'react';
import { api, type LeadListItem } from '../api';
import { useI18n } from '../i18nContext';
import type { Go } from '../nav';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';

const ACTIVE_STAGES = [
  'new', 'contact_attempted', 'contacted', 'appointment_scheduled', 'appointment_completed',
  'needs_analysis', 'presentation', 'application_submitted', 'underwriting', 'approved', 'issued', 'paid',
];

export function PipelinePage({ go }: { go: Go }) {
  const { t } = useI18n();
  const [leads, setLeads] = useState<LeadListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);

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
  }, [reload]);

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
        <div className="head-actions">
          <button type="button" className="btn primary" onClick={() => go('leads', { new: '1' })}>
            <Icon name="plus" size={16} /> {t('pipeline.addLead')}
          </button>
        </div>
      </div>

      {error ? (
        <div className="panel">
          <div className="errorbox" style={{ margin: 16 }}>
            {t('pipeline.loadError')}{' '}
            <button type="button" className="linkbtn" onClick={() => setReload((r) => r + 1)}>
              {t('dash.retry')}
            </button>
          </div>
        </div>
      ) : loading ? (
        <div className="panel">
          <div className="state-box">{t('pipeline.loading')}</div>
        </div>
      ) : leads.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon="columns"
            title={t('pipeline.emptyTitle')}
            body={t('pipeline.emptyBody')}
            actions={
              <>
                <button type="button" className="btn primary" onClick={() => go('leads', { new: '1' })}>
                  <Icon name="plus" size={16} /> {t('pipeline.addLead')}
                </button>
                <button type="button" className="btn" onClick={() => go('leads')}>
                  {t('pipeline.openLeads')}
                </button>
              </>
            }
          />
        </div>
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
                  <div className="muted" style={{ fontSize: 12, padding: '2px 4px 6px' }}>{t('pipeline.empty')}</div>
                ) : (
                  items.map((l) => (
                    <button
                      type="button"
                      className="deal"
                      key={l.id}
                      onClick={() => go('leads', { lead: l.id })}
                      title={`${l.first_name} ${l.last_name}`}
                    >
                      <b>
                        {l.first_name} {l.last_name}
                      </b>
                      <small>
                        {[product(l.product_interest), `${t('leads.table.score')} ${l.score}`].filter(Boolean).join(' · ')}
                      </small>
                      <div className="foot">
                        <span>{source(l.source_key, l.source_label)}</span>
                        <span style={{ marginLeft: 'auto', color: 'var(--muted)' }}>
                          {[l.city, l.state].filter(Boolean).join(', ')}
                        </span>
                      </div>
                    </button>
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
