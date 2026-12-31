import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import {
  api,
  type Business,
  type BusinessAdvisor,
  type BusinessAdvisorPayload,
  type BusinessCoverage,
  type BusinessCoveragePayload,
  type BusinessDetail,
  type BusinessPayload,
  type BusinessPerson,
  type BusinessPersonPayload,
  type LeadListItem,
} from '../api';
import { useI18n } from '../i18nContext';
import { Icon } from '../components/Icon';
import { EmptyState } from '../components/EmptyState';

// Business Protection workspace (Step 2).
// Left: business records with a pipeline filter. Right: one record with overview,
// owners and key people, advisors, and existing coverage. Every value is entered
// by the agent. The CRM never invents a valuation, a rate or a carrier fact.

const STAGES = ['lead', 'assessment', 'design', 'presented', 'application', 'underwriting', 'placed', 'renewal'] as const;
const ENTITY_TYPES = ['sole_proprietor', 'partnership', 'llc', 's_corp', 'c_corp', 'nonprofit', 'other'] as const;
const BUY_SELL = ['none', 'informal', 'funded', 'review'] as const;
const ADVISOR_KINDS = ['cpa', 'attorney', 'other'] as const;
const PRODUCTS = [
  'final_expense', 'term_life', 'iul', 'whole_life', 'living_benefits',
  'mortgage_protection', 'business_protection', 'key_person', 'buy_sell', 'annuity', 'will_trust', 'other',
] as const;

type Tab = 'overview' | 'people' | 'advisors' | 'coverage';

type ModalState =
  | { kind: 'business'; editing: BusinessDetail | null }
  | { kind: 'person'; editing: BusinessPerson | null }
  | { kind: 'advisor'; editing: BusinessAdvisor | null }
  | { kind: 'coverage'; editing: BusinessCoverage | null };

function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function numText(n: number | null | undefined): string {
  return n === null || n === undefined ? '' : String(n);
}

function parseNum(s: string): number | null | 'bad' {
  const v = s.trim();
  if (v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return 'bad';
  return n;
}

function toPayload(b: BusinessDetail): BusinessPayload {
  return {
    name: b.name,
    dba: b.dba,
    entity_type: b.entity_type,
    industry: b.industry,
    website: b.website,
    phone: b.phone,
    email: b.email,
    address_line1: b.address_line1,
    city: b.city,
    state: b.state,
    zip: b.zip,
    years_open: b.years_open,
    employees: b.employees,
    annual_revenue: b.annual_revenue,
    net_profit: b.net_profit,
    total_debt: b.total_debt,
    business_value: b.business_value,
    valuation_source: b.valuation_source,
    buy_sell_status: b.buy_sell_status,
    stage: b.stage,
    lead_id: b.lead_id,
    notes: b.notes,
  };
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() ?? '')
    .join('');
}

export function BusinessPage() {
  const { t } = useI18n();
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [stage, setStage] = useState<string>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<BusinessDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  const [modal, setModal] = useState<ModalState | null>(null);
  const [leads, setLeads] = useState<LeadListItem[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [stageBusy, setStageBusy] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.businesses();
      setBusinesses(r.businesses);
      setError(false);
      setSelectedId((prev) => (prev && r.businesses.some((b) => b.id === prev) ? prev : (r.businesses[0]?.id ?? null)));
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    api
      .leads()
      .then((r) => setLeads(r.leads))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancel = false;
    setDetailLoading(true);
    setDetailError(false);
    api
      .business(selectedId)
      .then((r) => {
        if (!cancel) setDetail(r.business);
      })
      .catch(() => {
        if (!cancel) setDetailError(true);
      })
      .finally(() => {
        if (!cancel) setDetailLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [selectedId]);

  const counts = useMemo(() => {
    const out: Record<string, number> = { all: businesses.length };
    for (const s of STAGES) out[s] = 0;
    for (const b of businesses) out[b.stage] = (out[b.stage] ?? 0) + 1;
    return out;
  }, [businesses]);

  const filtered = useMemo(
    () => (stage === 'all' ? businesses : businesses.filter((b) => b.stage === stage)),
    [businesses, stage],
  );

  const personOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const l of leads) {
      if (!l.person_id || seen.has(l.person_id)) continue;
      seen.set(l.person_id, `${l.first_name} ${l.last_name}`.trim());
    }
    if (detail) {
      for (const p of detail.people) {
        if (p.person_id && p.person_name && !seen.has(p.person_id)) seen.set(p.person_id, p.person_name);
      }
    }
    return Array.from(seen.entries()).map(([id, name]) => ({ id, name }));
  }, [leads, detail]);

  function applyDetail(next: BusinessDetail) {
    setDetail(next);
    setSelectedId(next.id);
    void load();
  }

  function pick(id: string) {
    setActionError(null);
    setTab('overview');
    setDetail(null);
    setSelectedId(id);
  }

  async function changeStage(next: string) {
    if (!detail) return;
    setStageBusy(true);
    setActionError(null);
    try {
      const r = await api.updateBusiness(detail.id, { ...toPayload(detail), stage: next });
      applyDetail(r.business);
    } catch {
      setActionError(t('biz.saveError'));
    } finally {
      setStageBusy(false);
    }
  }

  async function removeBusiness() {
    if (!detail) return;
    if (!window.confirm(t('biz.deleteConfirm'))) return;
    setDeleteBusy(true);
    setActionError(null);
    try {
      await api.deleteBusiness(detail.id);
      setDetail(null);
      setSelectedId(null);
      setTab('overview');
      await load();
    } catch {
      setActionError(t('biz.deleteError'));
    } finally {
      setDeleteBusy(false);
    }
  }

  async function removePerson(p: BusinessPerson) {
    if (!detail) return;
    if (!window.confirm(t('biz.people.deleteConfirm', { name: p.name }))) return;
    setActionError(null);
    try {
      const r = await api.deleteBusinessPerson(detail.id, p.id);
      applyDetail(r.business);
    } catch {
      setActionError(t('biz.saveError'));
    }
  }

  async function removeAdvisor(a: BusinessAdvisor) {
    if (!detail) return;
    if (!window.confirm(t('biz.advisors.deleteConfirm', { name: a.name }))) return;
    setActionError(null);
    try {
      const r = await api.deleteBusinessAdvisor(detail.id, a.id);
      applyDetail(r.business);
    } catch {
      setActionError(t('biz.saveError'));
    }
  }

  async function removeCoverage(c: BusinessCoverage) {
    if (!detail) return;
    if (!window.confirm(t('biz.coverage.deleteConfirm'))) return;
    setActionError(null);
    try {
      const r = await api.deleteBusinessCoverage(detail.id, c.id);
      applyDetail(r.business);
    } catch {
      setActionError(t('biz.saveError'));
    }
  }

  const tabCount: Record<Tab, number | null> = {
    overview: null,
    people: detail?.people.length ?? 0,
    advisors: detail?.advisors.length ?? 0,
    coverage: detail?.coverage.length ?? 0,
  };

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('biz.title')}</h1>
          <p>{t('biz.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            {t('biz.refresh')}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              setActionError(null);
              setModal({ kind: 'business', editing: null });
            }}
          >
            <Icon name="plus" size={15} />
            {t('biz.new')}
          </button>
        </div>
      </div>

      {error && (
        <div className="panel panelpad">
          <div className="form-error" role="alert">{t('biz.loadError')}</div>
        </div>
      )}

      <div className="panel biz-stages" role="tablist" aria-label={t('biz.stageLabel')}>
        <button
          type="button"
          role="tab"
          aria-selected={stage === 'all'}
          className={`biz-stage${stage === 'all' ? ' on' : ''}`}
          onClick={() => setStage('all')}
        >
          {t('biz.all')} <b>{counts.all ?? 0}</b>
        </button>
        {STAGES.map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={stage === s}
            className={`biz-stage${stage === s ? ' on' : ''}`}
            onClick={() => setStage(s)}
          >
            {t(`biz.stage.${s}`)} <b>{counts[s] ?? 0}</b>
          </button>
        ))}
      </div>

      <div className="biz-grid">
        <div className="panel biz-listpanel">
          {loading ? (
            <div className="state-box">{t('biz.loading')}</div>
          ) : businesses.length === 0 ? (
            <EmptyState
              icon="building"
              title={t('biz.emptyTitle')}
              body={t('biz.emptyBody')}
              actions={
                <button type="button" className="btn primary" onClick={() => setModal({ kind: 'business', editing: null })}>
                  {t('biz.emptyAction')}
                </button>
              }
            />
          ) : filtered.length === 0 ? (
            <div className="state-box">{t('biz.noneInStage')}</div>
          ) : (
            <div className="biz-list">
              {filtered.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={`biz-item${selectedId === b.id ? ' on' : ''}`}
                  onClick={() => pick(b.id)}
                >
                  <span className="biz-item-top">
                    <b>{b.name}</b>
                    <span className={`biz-badge biz-badge-${b.stage}`}>{t(`biz.stage.${b.stage}`)}</span>
                  </span>
                  <small className="muted">
                    {[b.dba, b.industry || (b.entity_type ? t(`biz.entity.${b.entity_type}`) : null), [b.city, b.state].filter(Boolean).join(', ') || null]
                      .filter(Boolean)
                      .join(' · ') || t('biz.noDetails')}
                  </small>
                  <span className="biz-item-meta">
                    {b.annual_revenue != null && (
                      <span>{t('biz.revenueShort', { amount: money(b.annual_revenue) })}</span>
                    )}
                    <span>{t('biz.peopleCount', { n: b.people_count })}</span>
                    {b.key_people_count > 0 && <span>{t('biz.keyCount', { n: b.key_people_count })}</span>}
                    {b.coverage_count > 0 && <span>{t('biz.coverageCount', { n: b.coverage_count })}</span>}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="panel biz-detail">
          {!selectedId ? (
            <div className="state-box">{t('biz.pick')}</div>
          ) : detailError ? (
            <div className="state-box">
              <div className="form-error" role="alert">{t('biz.detailError')}</div>
            </div>
          ) : !detail || detailLoading ? (
            <div className="state-box">{t('biz.loading')}</div>
          ) : (
            <>
              <div className="biz-detail-head">
                <div className="biz-detail-title">
                  <div className="biz-logo" aria-hidden="true">{initials(detail.name)}</div>
                  <div>
                    <h2>{detail.name}</h2>
                    <p className="muted">
                      {[detail.dba, detail.entity_type ? t(`biz.entity.${detail.entity_type}`) : null, detail.industry]
                        .filter(Boolean)
                        .join(' · ') || t('biz.noDetails')}
                    </p>
                  </div>
                </div>
                <div className="biz-detail-actions">
                  <label className="biz-stagepick">
                    <span className="sr-only">{t('biz.stageLabel')}</span>
                    <select
                      value={detail.stage}
                      disabled={stageBusy}
                      onChange={(e) => void changeStage(e.target.value)}
                      aria-label={t('biz.stageLabel')}
                    >
                      {STAGES.map((s) => (
                        <option key={s} value={s}>{t(`biz.stage.${s}`)}</option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className="btn sm" onClick={() => setModal({ kind: 'business', editing: detail })}>
                    {t('biz.edit')}
                  </button>
                  <button type="button" className="btn sm" onClick={() => void removeBusiness()} disabled={deleteBusy}>
                    {t('biz.delete')}
                  </button>
                </div>
              </div>

              {actionError && <div className="form-error" role="alert">{actionError}</div>}

              <div className="tabs biz-tabs">
                {(Object.keys(tabCount) as Tab[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    className={`tab${tab === key ? ' on' : ''}`}
                    onClick={() => setTab(key)}
                  >
                    {t(`biz.tab.${key}`)}
                    {tabCount[key] != null && <span className="n">{tabCount[key]}</span>}
                  </button>
                ))}
              </div>

              {tab === 'overview' && <OverviewTab business={detail} />}
              {tab === 'people' && (
                <PeopleTab
                  business={detail}
                  onAdd={() => setModal({ kind: 'person', editing: null })}
                  onEdit={(p) => setModal({ kind: 'person', editing: p })}
                  onRemove={(p) => void removePerson(p)}
                />
              )}
              {tab === 'advisors' && (
                <AdvisorsTab
                  business={detail}
                  onAdd={() => setModal({ kind: 'advisor', editing: null })}
                  onEdit={(a) => setModal({ kind: 'advisor', editing: a })}
                  onRemove={(a) => void removeAdvisor(a)}
                />
              )}
              {tab === 'coverage' && (
                <CoverageTab
                  business={detail}
                  onAdd={() => setModal({ kind: 'coverage', editing: null })}
                  onEdit={(c) => setModal({ kind: 'coverage', editing: c })}
                  onRemove={(c) => void removeCoverage(c)}
                />
              )}
            </>
          )}
        </div>
      </div>

      {modal?.kind === 'business' && (
        <BusinessFormModal
          initial={modal.editing}
          onClose={() => setModal(null)}
          onSaved={(b) => {
            setModal(null);
            setTab('overview');
            setDetail(b);
            setSelectedId(b.id);
            void load();
          }}
        />
      )}
      {modal?.kind === 'person' && detail && (
        <PersonFormModal
          business={detail}
          initial={modal.editing}
          personOptions={personOptions}
          onClose={() => setModal(null)}
          onSaved={(b) => {
            setModal(null);
            applyDetail(b);
          }}
        />
      )}
      {modal?.kind === 'advisor' && detail && (
        <AdvisorFormModal
          business={detail}
          initial={modal.editing}
          onClose={() => setModal(null)}
          onSaved={(b) => {
            setModal(null);
            applyDetail(b);
          }}
        />
      )}
      {modal?.kind === 'coverage' && detail && (
        <CoverageFormModal
          business={detail}
          initial={modal.editing}
          onClose={() => setModal(null)}
          onSaved={(b) => {
            setModal(null);
            applyDetail(b);
          }}
        />
      )}
    </>
  );
}

// ---------- Overview ----------

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="biz-fact">
      <span>{label}</span>
      <b>{children}</b>
    </div>
  );
}

function OverviewTab({ business: b }: { business: BusinessDetail }) {
  const { t } = useI18n();
  const none = <span className="muted">{t('biz.noValue')}</span>;
  const loc = [b.city, b.state, b.zip].filter(Boolean).join(', ');
  return (
    <div className="biz-overview">
      <div className="section-title">{t('biz.factsBasics')}</div>
      <div className="biz-facts">
        <Fact label={t('biz.name')}>{b.name}</Fact>
        <Fact label={t('biz.dba')}>{b.dba ?? none}</Fact>
        <Fact label={t('biz.entity')}>{b.entity_type ? t(`biz.entity.${b.entity_type}`) : none}</Fact>
        <Fact label={t('biz.industry')}>{b.industry ?? none}</Fact>
        <Fact label={t('biz.phone')}>
          {b.phone ? <a href={`tel:${b.phone.replace(/[^\d+]/g, '')}`}>{b.phone}</a> : none}
        </Fact>
        <Fact label={t('biz.email')}>
          {b.email ? <a href={`mailto:${b.email}`}>{b.email}</a> : none}
        </Fact>
        <Fact label={t('biz.website')}>
          {b.website ? (
            /^https?:\/\//i.test(b.website)
              ? <a href={b.website} target="_blank" rel="noopener noreferrer">{b.website}</a>
              : b.website
          ) : none}
        </Fact>
        <Fact label={t('biz.address')}>{b.address_line1 ?? none}</Fact>
        <Fact label={t('biz.location')}>{loc || none}</Fact>
        <Fact label={t('biz.yearsOpen')}>{b.years_open != null ? String(b.years_open) : none}</Fact>
        <Fact label={t('biz.employees')}>{b.employees != null ? String(b.employees) : none}</Fact>
      </div>

      <div className="section-title">{t('biz.factsMoney')}</div>
      <div className="biz-facts">
        <Fact label={t('biz.annualRevenue')}>{money(b.annual_revenue)}</Fact>
        <Fact label={t('biz.netProfit')}>{money(b.net_profit)}</Fact>
        <Fact label={t('biz.totalDebt')}>{money(b.total_debt)}</Fact>
        <Fact label={t('biz.businessValue')}>{money(b.business_value)}</Fact>
        <Fact label={t('biz.valuationSource')}>{b.valuation_source ?? none}</Fact>
      </div>

      <div className="section-title">{t('biz.factsStatus')}</div>
      <div className="biz-facts">
        <Fact label={t('biz.stageLabel')}>{t(`biz.stage.${b.stage}`)}</Fact>
        <Fact label={t('biz.buySell')}>{t(`biz.buySell.${b.buy_sell_status}`)}</Fact>
        <Fact label={t('biz.peopleSummary')}>
          {t('biz.peopleSummaryValue', { owners: b.owners_count, people: b.people_count, key: b.key_people_count })}
        </Fact>
        <Fact label={t('biz.coverageSummary')}>{t('biz.coverageCount', { n: b.coverage_count })}</Fact>
      </div>

      {b.notes && (
        <>
          <div className="section-title">{t('biz.notes')}</div>
          <p className="biz-notes">{b.notes}</p>
        </>
      )}
    </div>
  );
}

// ---------- People ----------

function PeopleTab({
  business,
  onAdd,
  onEdit,
  onRemove,
}: {
  business: BusinessDetail;
  onAdd: () => void;
  onEdit: (p: BusinessPerson) => void;
  onRemove: (p: BusinessPerson) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="biz-tabpane">
      <div className="biz-panehead">
        <p className="helper">{t('biz.people.hint')}</p>
        <button type="button" className="btn primary sm" onClick={onAdd}>
          <Icon name="plus" size={14} />
          {t('biz.people.add')}
        </button>
      </div>
      {business.people.length === 0 ? (
        <div className="state-box">{t('biz.people.empty')}</div>
      ) : (
        <div className="biz-cards">
          {business.people.map((p) => (
            <div key={p.id} className="biz-card">
              <div className="biz-card-top">
                <div className="biz-person">
                  <div className="biz-avatar" aria-hidden="true">{initials(p.name)}</div>
                  <div>
                    <b>{p.name}</b>
                    <span className="muted">{[p.role, p.person_id && p.person_name ? t('biz.crmPerson', { name: p.person_name }) : null].filter(Boolean).join(' · ') || null}</span>
                    <span className="biz-tags">
                      {p.ownership_pct != null && <span className="badge good">{t('biz.people.ownerBadge', { pct: p.ownership_pct })}</span>}
                      {p.is_key_person && <span className="badge mid">{t('biz.people.keyBadge')}</span>}
                    </span>
                  </div>
                </div>
                <div className="biz-card-actions">
                  <button type="button" className="btn sm" onClick={() => onEdit(p)}>{t('biz.edit')}</button>
                  <button type="button" className="btn sm" onClick={() => onRemove(p)}>{t('biz.delete')}</button>
                </div>
              </div>
              {(p.phone || p.email) && (
                <div className="biz-contactline">
                  {p.phone && <a href={`tel:${p.phone.replace(/[^\d+]/g, '')}`}>{p.phone}</a>}
                  {p.email && <a href={`mailto:${p.email}`}>{p.email}</a>}
                </div>
              )}
              {p.notes && <p className="biz-card-notes">{p.notes}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Advisors ----------

function AdvisorsTab({
  business,
  onAdd,
  onEdit,
  onRemove,
}: {
  business: BusinessDetail;
  onAdd: () => void;
  onEdit: (a: BusinessAdvisor) => void;
  onRemove: (a: BusinessAdvisor) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="biz-tabpane">
      <div className="biz-panehead">
        <p className="helper">{t('biz.advisors.hint')}</p>
        <button type="button" className="btn primary sm" onClick={onAdd}>
          <Icon name="plus" size={14} />
          {t('biz.advisors.add')}
        </button>
      </div>
      {business.advisors.length === 0 ? (
        <div className="state-box">{t('biz.advisors.empty')}</div>
      ) : (
        <div className="biz-cards">
          {business.advisors.map((a) => (
            <div key={a.id} className="biz-card">
              <div className="biz-card-top">
                <div className="biz-person">
                  <div className="biz-avatar" aria-hidden="true">{initials(a.name)}</div>
                  <div>
                    <b>{a.name}</b>
                    <span className="muted">{[t(`biz.advisors.kind.${a.kind}`), a.firm].filter(Boolean).join(' · ')}</span>
                  </div>
                </div>
                <div className="biz-card-actions">
                  <button type="button" className="btn sm" onClick={() => onEdit(a)}>{t('biz.edit')}</button>
                  <button type="button" className="btn sm" onClick={() => onRemove(a)}>{t('biz.delete')}</button>
                </div>
              </div>
              {(a.phone || a.email) && (
                <div className="biz-contactline">
                  {a.phone && <a href={`tel:${a.phone.replace(/[^\d+]/g, '')}`}>{a.phone}</a>}
                  {a.email && <a href={`mailto:${a.email}`}>{a.email}</a>}
                </div>
              )}
              {a.notes && <p className="biz-card-notes">{a.notes}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Coverage ----------

function CoverageTab({
  business,
  onAdd,
  onEdit,
  onRemove,
}: {
  business: BusinessDetail;
  onAdd: () => void;
  onEdit: (c: BusinessCoverage) => void;
  onRemove: (c: BusinessCoverage) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="biz-tabpane">
      <div className="biz-panehead">
        <p className="helper">{t('biz.coverage.hint')}</p>
        <button type="button" className="btn primary sm" onClick={onAdd}>
          <Icon name="plus" size={14} />
          {t('biz.coverage.add')}
        </button>
      </div>
      {business.coverage.length === 0 ? (
        <div className="state-box">{t('biz.coverage.empty')}</div>
      ) : (
        <div className="biz-cards">
          {business.coverage.map((c) => (
            <div key={c.id} className="biz-card">
              <div className="biz-card-top">
                <div>
                  <b>
                    {c.carrier || t('biz.coverage.noCarrier')}
                    {c.product ? <span className="qplan">{t(`product.${c.product}`)}</span> : null}
                  </b>
                  <span className="muted">
                    {c.subject_type === 'person' && c.subject_name
                      ? t('biz.coverage.onPerson', { name: c.subject_name })
                      : t('biz.coverage.onBusiness')}
                  </span>
                </div>
                <div className="biz-card-actions">
                  <button type="button" className="btn sm" onClick={() => onEdit(c)}>{t('biz.edit')}</button>
                  <button type="button" className="btn sm" onClick={() => onRemove(c)}>{t('biz.delete')}</button>
                </div>
              </div>
              <div className="biz-contactline">
                {c.coverage_amount != null && <span>{t('biz.coverage.amountShort', { amount: money(c.coverage_amount) })}</span>}
                {c.monthly_premium != null && <span>{t('biz.coverage.premiumShort', { amount: money(c.monthly_premium) })}</span>}
              </div>
              {c.notes && <p className="biz-card-notes">{c.notes}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Modals ----------

function ModalShell({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="modal" style={{ maxWidth: wide ? 760 : 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('biz.form.cancel')}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function BusinessFormModal({
  initial,
  onClose,
  onSaved,
}: {
  initial: BusinessDetail | null;
  onClose: () => void;
  onSaved: (b: BusinessDetail) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? '');
  const [dba, setDba] = useState(initial?.dba ?? '');
  const [entityType, setEntityType] = useState(initial?.entity_type ?? '');
  const [industry, setIndustry] = useState(initial?.industry ?? '');
  const [website, setWebsite] = useState(initial?.website ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [address, setAddress] = useState(initial?.address_line1 ?? '');
  const [city, setCity] = useState(initial?.city ?? '');
  const [stateCode, setStateCode] = useState(initial?.state ?? '');
  const [zip, setZip] = useState(initial?.zip ?? '');
  const [yearsOpen, setYearsOpen] = useState(numText(initial?.years_open));
  const [employees, setEmployees] = useState(numText(initial?.employees));
  const [revenue, setRevenue] = useState(numText(initial?.annual_revenue));
  const [netProfit, setNetProfit] = useState(numText(initial?.net_profit));
  const [totalDebt, setTotalDebt] = useState(numText(initial?.total_debt));
  const [businessValue, setBusinessValue] = useState(numText(initial?.business_value));
  const [valuationSource, setValuationSource] = useState(initial?.valuation_source ?? '');
  const [buySell, setBuySell] = useState(initial?.buy_sell_status ?? 'none');
  const [stage, setStage] = useState(initial?.stage ?? 'lead');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError(t('biz.form.nameRequired'));
      return;
    }
    if (stateCode.trim() && !/^[A-Za-z]{2}$/.test(stateCode.trim())) {
      setError(t('biz.form.badState'));
      return;
    }
    const years = parseNum(yearsOpen);
    const emp = parseNum(employees);
    const rev = parseNum(revenue);
    const profit = parseNum(netProfit);
    const debt = parseNum(totalDebt);
    const value = parseNum(businessValue);
    if (years === 'bad' || emp === 'bad' || rev === 'bad' || profit === 'bad' || debt === 'bad' || value === 'bad') {
      setError(t('biz.form.badNumber'));
      return;
    }
    const trimOrNull = (s: string) => s.trim() || null;
    const payload: BusinessPayload = {
      name: name.trim(),
      dba: trimOrNull(dba),
      entity_type: entityType || null,
      industry: trimOrNull(industry),
      website: trimOrNull(website),
      phone: trimOrNull(phone),
      email: trimOrNull(email),
      address_line1: trimOrNull(address),
      city: trimOrNull(city),
      state: stateCode.trim() ? stateCode.trim().toUpperCase() : null,
      zip: trimOrNull(zip),
      years_open: years,
      employees: emp,
      annual_revenue: rev,
      net_profit: profit,
      total_debt: debt,
      business_value: value,
      valuation_source: trimOrNull(valuationSource),
      buy_sell_status: buySell,
      stage,
      lead_id: initial?.lead_id ?? null,
      notes: trimOrNull(notes),
    };
    setBusy(true);
    setError(null);
    try {
      const r = initial
        ? await api.updateBusiness(initial.id, payload)
        : await api.addBusiness(payload);
      onSaved(r.business);
    } catch {
      setError(t('biz.saveError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell title={initial ? t('biz.form.editTitle', { name: initial.name }) : t('biz.form.newTitle')} onClose={onClose} wide>
      <form onSubmit={submit}>
        <div className="modal-body">
          {error && <div className="form-error" role="alert">{error}</div>}

          <div className="section-title biz-formsection">{t('biz.form.basics')}</div>
          <div className="formgrid">
            <label>
              <span>{t('biz.form.name')} *</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} placeholder={t('biz.form.namePh')} required />
            </label>
            <label>
              <span>{t('biz.form.dba')}</span>
              <input value={dba} onChange={(e) => setDba(e.target.value)} maxLength={160} placeholder={t('biz.form.dbaPh')} />
            </label>
            <label>
              <span>{t('biz.form.entity')}</span>
              <select value={entityType} onChange={(e) => setEntityType(e.target.value)}>
                <option value="">{t('biz.form.entityPick')}</option>
                {ENTITY_TYPES.map((v) => (
                  <option key={v} value={v}>{t(`biz.entity.${v}`)}</option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('biz.form.industry')}</span>
              <input value={industry} onChange={(e) => setIndustry(e.target.value)} maxLength={120} placeholder={t('biz.form.industryPh')} />
            </label>
            <label>
              <span>{t('biz.form.website')}</span>
              <input value={website} onChange={(e) => setWebsite(e.target.value)} maxLength={300} placeholder="https://" />
            </label>
            <label>
              <span>{t('biz.form.yearsOpen')}</span>
              <input type="number" min={0} max={200} step={1} value={yearsOpen} onChange={(e) => setYearsOpen(e.target.value)} />
            </label>
            <label>
              <span>{t('biz.form.employees')}</span>
              <input type="number" min={0} step={1} value={employees} onChange={(e) => setEmployees(e.target.value)} />
            </label>
          </div>

          <div className="section-title biz-formsection">{t('biz.form.contact')}</div>
          <div className="formgrid">
            <label>
              <span>{t('biz.form.phone')}</span>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} />
            </label>
            <label>
              <span>{t('biz.form.email')}</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} />
            </label>
            <label>
              <span>{t('biz.form.address')}</span>
              <input value={address} onChange={(e) => setAddress(e.target.value)} maxLength={200} />
            </label>
            <label>
              <span>{t('biz.form.city')}</span>
              <input value={city} onChange={(e) => setCity(e.target.value)} maxLength={120} />
            </label>
            <label>
              <span>{t('biz.form.state')}</span>
              <input value={stateCode} onChange={(e) => setStateCode(e.target.value)} maxLength={2} placeholder="FL" />
            </label>
            <label>
              <span>{t('biz.form.zip')}</span>
              <input value={zip} onChange={(e) => setZip(e.target.value)} maxLength={20} />
            </label>
          </div>

          <div className="section-title biz-formsection">{t('biz.form.money')}</div>
          <div className="formgrid">
            <label>
              <span>{t('biz.form.annualRevenue')}</span>
              <input type="number" min={0} step="any" value={revenue} onChange={(e) => setRevenue(e.target.value)} />
            </label>
            <label>
              <span>{t('biz.form.netProfit')}</span>
              <input type="number" step="any" value={netProfit} onChange={(e) => setNetProfit(e.target.value)} />
            </label>
            <label>
              <span>{t('biz.form.totalDebt')}</span>
              <input type="number" min={0} step="any" value={totalDebt} onChange={(e) => setTotalDebt(e.target.value)} />
            </label>
            <label>
              <span>{t('biz.form.businessValue')}</span>
              <input type="number" min={0} step="any" value={businessValue} onChange={(e) => setBusinessValue(e.target.value)} />
            </label>
            <label>
              <span>{t('biz.form.valuationSource')}</span>
              <input value={valuationSource} onChange={(e) => setValuationSource(e.target.value)} maxLength={200} placeholder={t('biz.form.valuationSourcePh')} />
            </label>
          </div>

          <div className="section-title biz-formsection">{t('biz.form.status')}</div>
          <div className="formgrid">
            <label>
              <span>{t('biz.form.stage')}</span>
              <select value={stage} onChange={(e) => setStage(e.target.value)}>
                {STAGES.map((s) => (
                  <option key={s} value={s}>{t(`biz.stage.${s}`)}</option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('biz.form.buySell')}</span>
              <select value={buySell} onChange={(e) => setBuySell(e.target.value)}>
                {BUY_SELL.map((s) => (
                  <option key={s} value={s}>{t(`biz.buySell.${s}`)}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="field">
            <span>{t('biz.form.notes')}</span>
            <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} placeholder={t('biz.form.notesPh')} />
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('biz.form.cancel')}</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? t('biz.form.saving') : t('biz.form.save')}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function PersonFormModal({
  business,
  initial,
  personOptions,
  onClose,
  onSaved,
}: {
  business: BusinessDetail;
  initial: BusinessPerson | null;
  personOptions: { id: string; name: string }[];
  onClose: () => void;
  onSaved: (b: BusinessDetail) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? '');
  const [role, setRole] = useState(initial?.role ?? '');
  const [ownership, setOwnership] = useState(numText(initial?.ownership_pct));
  const [keyPerson, setKeyPerson] = useState(initial?.is_key_person ?? false);
  const [personId, setPersonId] = useState(initial?.person_id ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError(t('biz.people.nameRequired'));
      return;
    }
    const pct = parseNum(ownership);
    if (pct === 'bad' || (pct != null && (pct < 0 || pct > 100))) {
      setError(t('biz.people.badPct'));
      return;
    }
    const payload: BusinessPersonPayload = {
      person_id: personId || null,
      name: name.trim(),
      role: role.trim() || null,
      ownership_pct: pct,
      is_key_person: keyPerson,
      phone: phone.trim() || null,
      email: email.trim() || null,
      notes: notes.trim() || null,
    };
    setBusy(true);
    setError(null);
    try {
      const r = initial
        ? await api.updateBusinessPerson(business.id, initial.id, payload)
        : await api.addBusinessPerson(business.id, payload);
      onSaved(r.business);
    } catch {
      setError(t('biz.saveError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell title={initial ? t('biz.people.editTitle', { name: initial.name }) : t('biz.people.newTitle')} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="modal-body">
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="grid2">
            <label className="field">
              <span>{t('biz.people.name')} *</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} required />
            </label>
            <label className="field">
              <span>{t('biz.people.role')}</span>
              <input value={role} onChange={(e) => setRole(e.target.value)} maxLength={120} placeholder={t('biz.people.rolePh')} />
            </label>
            <label className="field">
              <span>{t('biz.people.ownership')}</span>
              <input type="number" min={0} max={100} step="any" value={ownership} onChange={(e) => setOwnership(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('biz.people.link')}</span>
              <select value={personId} onChange={(e) => setPersonId(e.target.value)}>
                <option value="">{t('biz.people.linkNone')}</option>
                {personOptions.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('biz.form.phone')}</span>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} />
            </label>
            <label className="field">
              <span>{t('biz.form.email')}</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} />
            </label>
          </div>
          <label className="biz-check">
            <input type="checkbox" checked={keyPerson} onChange={(e) => setKeyPerson(e.target.checked)} />
            <span>{t('biz.people.keyPerson')}</span>
          </label>
          <label className="field">
            <span>{t('biz.notes')}</span>
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
          </label>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('biz.form.cancel')}</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? t('biz.form.saving') : t('biz.people.save')}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function AdvisorFormModal({
  business,
  initial,
  onClose,
  onSaved,
}: {
  business: BusinessDetail;
  initial: BusinessAdvisor | null;
  onClose: () => void;
  onSaved: (b: BusinessDetail) => void;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState(initial?.kind ?? 'cpa');
  const [name, setName] = useState(initial?.name ?? '');
  const [firm, setFirm] = useState(initial?.firm ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError(t('biz.advisors.nameRequired'));
      return;
    }
    const payload: BusinessAdvisorPayload = {
      kind,
      name: name.trim(),
      firm: firm.trim() || null,
      phone: phone.trim() || null,
      email: email.trim() || null,
      notes: notes.trim() || null,
    };
    setBusy(true);
    setError(null);
    try {
      const r = initial
        ? await api.updateBusinessAdvisor(business.id, initial.id, payload)
        : await api.addBusinessAdvisor(business.id, payload);
      onSaved(r.business);
    } catch {
      setError(t('biz.saveError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell title={initial ? t('biz.advisors.editTitle', { name: initial.name }) : t('biz.advisors.newTitle')} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="modal-body">
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="grid2">
            <label className="field">
              <span>{t('biz.advisors.kind')}</span>
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                {ADVISOR_KINDS.map((k) => (
                  <option key={k} value={k}>{t(`biz.advisors.kind.${k}`)}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('biz.advisors.name')} *</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} required />
            </label>
            <label className="field">
              <span>{t('biz.advisors.firm')}</span>
              <input value={firm} onChange={(e) => setFirm(e.target.value)} maxLength={160} />
            </label>
            <label className="field">
              <span>{t('biz.form.phone')}</span>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} />
            </label>
            <label className="field">
              <span>{t('biz.form.email')}</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} />
            </label>
          </div>
          <label className="field">
            <span>{t('biz.notes')}</span>
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
          </label>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('biz.form.cancel')}</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? t('biz.form.saving') : t('biz.advisors.save')}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function CoverageFormModal({
  business,
  initial,
  onClose,
  onSaved,
}: {
  business: BusinessDetail;
  initial: BusinessCoverage | null;
  onClose: () => void;
  onSaved: (b: BusinessDetail) => void;
}) {
  const { t } = useI18n();
  const [subjectType, setSubjectType] = useState(initial?.subject_type ?? 'business');
  const [subjectPersonId, setSubjectPersonId] = useState(initial?.subject_person_id ?? '');
  const [carrier, setCarrier] = useState(initial?.carrier ?? '');
  const [product, setProduct] = useState(initial?.product ?? '');
  const [amount, setAmount] = useState(numText(initial?.coverage_amount));
  const [premium, setPremium] = useState(numText(initial?.monthly_premium));
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (subjectType === 'person' && !subjectPersonId) {
      setError(t('biz.coverage.personRequired'));
      return;
    }
    const amt = parseNum(amount);
    const prem = parseNum(premium);
    if (amt === 'bad' || prem === 'bad' || (amt != null && amt < 0) || (prem != null && prem < 0)) {
      setError(t('biz.form.badNumber'));
      return;
    }
    const payload: BusinessCoveragePayload = {
      subject_type: subjectType,
      subject_person_id: subjectType === 'person' ? subjectPersonId : null,
      carrier: carrier.trim() || null,
      product: product || null,
      coverage_amount: amt,
      monthly_premium: prem,
      notes: notes.trim() || null,
    };
    setBusy(true);
    setError(null);
    try {
      const r = initial
        ? await api.updateBusinessCoverage(business.id, initial.id, payload)
        : await api.addBusinessCoverage(business.id, payload);
      onSaved(r.business);
    } catch {
      setError(t('biz.saveError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell title={initial ? t('biz.coverage.editTitle') : t('biz.coverage.newTitle')} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="modal-body">
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="grid2">
            <label className="field">
              <span>{t('biz.coverage.subject')}</span>
              <select value={subjectType} onChange={(e) => setSubjectType(e.target.value)}>
                <option value="business">{t('biz.coverage.subject.business')}</option>
                <option value="person">{t('biz.coverage.subject.person')}</option>
              </select>
            </label>
            {subjectType === 'person' && (
              <label className="field">
                <span>{t('biz.coverage.person')}</span>
                <select value={subjectPersonId} onChange={(e) => setSubjectPersonId(e.target.value)}>
                  <option value="">{t('biz.coverage.personPick')}</option>
                  {business.people.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span>{t('biz.coverage.carrier')}</span>
              <input value={carrier} onChange={(e) => setCarrier(e.target.value)} maxLength={120} placeholder={t('biz.coverage.carrierPh')} />
            </label>
            <label className="field">
              <span>{t('biz.coverage.product')}</span>
              <select value={product} onChange={(e) => setProduct(e.target.value)}>
                <option value="">{t('biz.coverage.productPick')}</option>
                {PRODUCTS.map((p) => (
                  <option key={p} value={p}>{t(`product.${p}`)}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('biz.coverage.amount')}</span>
              <input type="number" min={0} step="any" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('biz.coverage.premium')}</span>
              <input type="number" min={0} step="any" value={premium} onChange={(e) => setPremium(e.target.value)} />
            </label>
          </div>
          <label className="field">
            <span>{t('biz.notes')}</span>
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
          </label>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('biz.form.cancel')}</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? t('biz.form.saving') : t('biz.coverage.save')}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
