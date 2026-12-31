import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  api,
  type BusinessCaseFile,
  type BusinessCoachBrief,
  type BusinessDetail,
  type BusinessDocumentCategory,
  type BusinessDocumentMeta,
} from '../api';
import { useI18n } from '../i18nContext';
import { Icon } from './Icon';

// Business Protection step 5: document vault, per-business case file and printable advisor pack.
// All content comes from the saved business record. The CRM never invents values.

const DOC_CATEGORIES: BusinessDocumentCategory[] = ['financial', 'legal', 'carrier', 'identity', 'other'];
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const PRODUCTS = [
  'final_expense', 'term_life', 'iul', 'whole_life', 'living_benefits',
  'mortgage_protection', 'business_protection', 'key_person', 'buy_sell', 'annuity', 'will_trust', 'other',
] as const;

function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function base64ToBlob(b64: string, mime: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'application/octet-stream' });
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('read_error'));
    reader.readAsDataURL(file);
  });
}

// ---------- Document vault ----------

export function DocumentsTab({
  business,
  onSaved,
  onError,
}: {
  business: BusinessDetail;
  onSaved: (b: BusinessDetail) => void;
  onError: (msg: string) => void;
}) {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<BusinessDocumentCategory>('other');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [downloadBusy, setDownloadBusy] = useState<string | null>(null);

  function pickFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null;
    setFormError(null);
    setFile(f);
    if (f && !title.trim()) setTitle(f.name.replace(/\.[^.]+$/, '').slice(0, 160));
  }

  async function upload(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    if (!file) {
      setFormError(t('biz.docs.needFile'));
      return;
    }
    if (!title.trim()) {
      setFormError(t('biz.docs.needTitle'));
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setFormError(t('biz.docs.tooLarge'));
      return;
    }
    if (file.size === 0) {
      setFormError(t('biz.docs.readError'));
      return;
    }
    setBusy(true);
    try {
      const data_base64 = await readAsBase64(file);
      const res = await api.addBusinessDocument(business.id, {
        title: title.trim(),
        category,
        file_name: file.name.slice(0, 200),
        mime_type: (file.type || 'application/octet-stream').slice(0, 100),
        data_base64,
        notes: notes.trim() || null,
      });
      onSaved(res.business);
      setTitle('');
      setCategory('other');
      setNotes('');
      setFile(null);
      setFileKey((k) => k + 1);
    } catch {
      setFormError(t('biz.saveError'));
    } finally {
      setBusy(false);
    }
  }

  async function download(doc: BusinessDocumentMeta) {
    setDownloadBusy(doc.id);
    setFormError(null);
    try {
      const res = await api.getBusinessDocument(business.id, doc.id);
      const blob = base64ToBlob(res.document.data_base64, res.document.mime_type);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.document.file_name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      onError(t('biz.docs.downloadError'));
    } finally {
      setDownloadBusy(null);
    }
  }

  async function remove(doc: BusinessDocumentMeta) {
    if (!window.confirm(t('biz.docs.deleteConfirm', { name: doc.title }))) return;
    setFormError(null);
    try {
      const res = await api.deleteBusinessDocument(business.id, doc.id);
      onSaved(res.business);
    } catch {
      onError(t('biz.saveError'));
    }
  }

  return (
    <div className="biz-tabpane">
      <p className="helper">{t('biz.docs.hint')}</p>
      <form className="biz-docup" onSubmit={upload}>
        <div className="section-title" style={{ marginTop: 0 }}>{t('biz.docs.upload')}</div>
        {formError && <div className="form-error" role="alert">{formError}</div>}
        <div className="formgrid">
          <label>
            <span>{t('biz.docs.file')}</span>
            <input key={fileKey} type="file" onChange={pickFile} />
          </label>
          <label>
            <span>{t('biz.docs.title')}</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('biz.docs.titlePh')} maxLength={160} />
          </label>
          <label>
            <span>{t('biz.docs.category')}</span>
            <select value={category} onChange={(e) => setCategory(e.target.value as BusinessDocumentCategory)}>
              {DOC_CATEGORIES.map((c) => (
                <option key={c} value={c}>{t(`biz.docs.cat.${c}`)}</option>
              ))}
            </select>
          </label>
          <label>
            <span>{t('biz.docs.notes')}</span>
            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('biz.docs.notesPh')} maxLength={1000} />
          </label>
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <button type="submit" className="btn primary sm" disabled={busy}>
            {busy ? t('biz.docs.uploading') : t('biz.docs.upload')}
          </button>
          <small className="muted">{t('biz.docs.limit')}</small>
        </div>
      </form>

      {business.documents.length === 0 ? (
        <div className="state-box">{t('biz.docs.empty')}</div>
      ) : (
        <div className="biz-cards">
          {business.documents.map((d) => (
            <div key={d.id} className="biz-card">
              <div className="biz-card-top">
                <div>
                  <b>
                    {d.title}
                    <span className="biz-chip">{t(`biz.docs.cat.${d.category}`)}</span>
                  </b>
                  <span className="muted">
                    {[d.file_name, sizeText(d.size_bytes), d.uploader_name, new Date(d.created_at).toLocaleDateString()]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                <div className="biz-card-actions">
                  <button type="button" className="btn sm" onClick={() => void download(d)} disabled={downloadBusy === d.id}>
                    {downloadBusy === d.id ? t('biz.loading') : t('biz.docs.download')}
                  </button>
                  <button type="button" className="btn sm" onClick={() => void remove(d)}>{t('biz.delete')}</button>
                </div>
              </div>
              {d.notes && <p className="biz-card-notes">{d.notes}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Case file ----------

const CASE_ACTIONS: Record<string, string> = {
  'business.added': 'biz.case.action.added',
  'business.updated': 'biz.case.action.updated',
  'business.deleted': 'biz.case.action.deleted',
  'business.person_added': 'biz.case.action.person_added',
  'business.person_updated': 'biz.case.action.person_updated',
  'business.person_deleted': 'biz.case.action.person_deleted',
  'business.advisor_added': 'biz.case.action.advisor_added',
  'business.advisor_updated': 'biz.case.action.advisor_updated',
  'business.advisor_deleted': 'biz.case.action.advisor_deleted',
  'business.coverage_added': 'biz.case.action.coverage_added',
  'business.coverage_updated': 'biz.case.action.coverage_updated',
  'business.coverage_deleted': 'biz.case.action.coverage_deleted',
  'business.assessment_saved': 'biz.case.action.assessment_saved',
  'business.match_saved': 'biz.case.action.match_saved',
  'business.match_deleted': 'biz.case.action.match_deleted',
  'business.match_carrier_chosen': 'biz.case.action.match_carrier_chosen',
  'business.match_carrier_cleared': 'biz.case.action.match_carrier_cleared',
  'business.match_requirement_updated': 'biz.case.action.match_requirement_updated',
  'business.match_requirement_added': 'biz.case.action.match_requirement_added',
  'business.document_added': 'biz.case.action.document_added',
  'business.document_downloaded': 'biz.case.action.document_downloaded',
  'business.document_deleted': 'biz.case.action.document_deleted',
  'ai.business_brief': 'biz.case.action.ai_brief',
};

export function CaseFileTab({ business }: { business: BusinessDetail }) {
  const { t } = useI18n();
  const [data, setData] = useState<BusinessCaseFile | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.businessCaseFile(business.id);
      setData(res.case_file);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [business.id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <div className="biz-tabpane"><div className="state-box">{t('biz.loading')}</div></div>;
  if (failed || !data) {
    return (
      <div className="biz-tabpane">
        <div className="form-error" role="alert">{t('biz.case.loadError')}</div>
        <button type="button" className="btn sm" onClick={() => void load()}>{t('biz.refresh')}</button>
      </div>
    );
  }

  const s = data.stats;
  return (
    <div className="biz-tabpane biz-casefile">
      <p className="helper">{t('biz.case.hint')}</p>

      <div className="biz-casebar">
        <div className="biz-scorebody" style={{ flex: 1 }}>
          <div className="biz-scorehead">
            <b>{t('biz.case.completeness')}</b>
            <span className="biz-chip">{t('biz.case.percent', { pct: data.percent_complete })}</span>
          </div>
          <div className="biz-scorebar" aria-hidden="true">
            <span style={{ width: `${data.percent_complete}%` }} />
          </div>
        </div>
        <button type="button" className="btn sm" onClick={() => void load()}>{t('biz.refresh')}</button>
      </div>

      <div className="biz-checkgrid">
        {data.completeness.map((c) => (
          <span key={c.key} className={`biz-chip biz-check${c.done ? ' done' : ' todo'}`}>
            {c.done ? '✓' : '○'} {t(`biz.case.check.${c.key}`)}
          </span>
        ))}
      </div>

      <div className="section-title">{t('biz.case.missingTitle')}</div>
      {data.missing.length === 0 ? (
        <p className="helper">{t('biz.case.missingAllDone')}</p>
      ) : (
        <div className="biz-tags">
          {data.missing.map((k) => (
            <span key={k} className="badge mid">{t(`biz.case.check.${k}`)}</span>
          ))}
        </div>
      )}

      <div className="section-title">{t('biz.case.statsTitle')}</div>
      <div className="biz-facts">
        <div className="biz-fact"><span>{t('biz.case.stat.people')}</span><b>{s.people}</b></div>
        <div className="biz-fact"><span>{t('biz.case.stat.owners')}</span><b>{s.owners}</b></div>
        <div className="biz-fact"><span>{t('biz.case.stat.keyPeople')}</span><b>{s.key_people}</b></div>
        <div className="biz-fact"><span>{t('biz.case.stat.advisors')}</span><b>{s.advisors}</b></div>
        <div className="biz-fact"><span>{t('biz.case.stat.coverage')}</span><b>{s.coverage}</b></div>
        <div className="biz-fact"><span>{t('biz.case.stat.matches')}</span><b>{s.matches}</b></div>
        <div className="biz-fact">
          <span>{t('biz.case.stat.checklist')}</span>
          <b>{t('biz.case.stat.checklistValue', { received: s.requirements.received, open: s.requirements.pending + s.requirements.requested })}</b>
        </div>
        <div className="biz-fact"><span>{t('biz.case.stat.documents')}</span><b>{t('biz.case.stat.docsValue', { n: s.documents, size: sizeText(s.document_bytes) })}</b></div>
        <div className="biz-fact">
          <span>{t('biz.case.stat.readiness')}</span>
          <b>{s.has_assessment && s.readiness_score !== null ? t('biz.case.stat.readinessValue', { score: s.readiness_score, band: t(`biz.assess.band.${s.readiness_band}`) }) : t('biz.noValue')}</b>
        </div>
      </div>

      <div className="section-title">{t('biz.case.linkedLead')}</div>
      {data.linked_lead ? (
        <div className="biz-leadline">
          <b>{`${data.linked_lead.first_name} ${data.linked_lead.last_name}`.trim()}</b>
          <span className="biz-chip">{t(`stage.${data.linked_lead.status}`)}</span>
          {data.linked_lead.phone && <span className="muted">{data.linked_lead.phone}</span>}
          {data.linked_lead.email && <span className="muted">{data.linked_lead.email}</span>}
          {data.linked_lead.source_label && <span className="muted">{data.linked_lead.source_label}</span>}
          {data.linked_lead.next_step_label && (
            <span className="muted">
              {t('biz.case.nextStep')}: {data.linked_lead.next_step_label}
              {data.linked_lead.next_step_at ? ` · ${new Date(data.linked_lead.next_step_at).toLocaleDateString()}` : ''}
            </span>
          )}
        </div>
      ) : (
        <p className="helper">{t('biz.case.noLead')}</p>
      )}

      <div className="section-title">{t('biz.case.timeline')}</div>
      {data.timeline.length === 0 ? (
        <p className="helper">{t('biz.case.noTimeline')}</p>
      ) : (
        <ul className="biz-timeline">
          {data.timeline.map((item) => (
            <li key={item.id}>
              <span className="biz-timeline-dot" aria-hidden="true" />
              <div>
                <b>{CASE_ACTIONS[item.action] ? t(CASE_ACTIONS[item.action]) : item.action}</b>
                <small className="muted">
                  {[item.actor_name, new Date(item.created_at).toLocaleString()].filter(Boolean).join(' · ')}
                </small>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- Advisor pack (printable) ----------

export function AdvisorPackTab({ business: b }: { business: BusinessDetail }) {
  const { t } = useI18n();
  const [brief, setBrief] = useState<BusinessCoachBrief | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .businessCoachLatest(b.id)
      .then((r) => {
        if (alive) setBrief(r.brief);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [b.id]);

  const loc = [b.city, b.state, b.zip].filter(Boolean).join(', ');
  return (
    <div className="biz-tabpane">
      <div className="biz-panehead">
        <p className="helper">{t('biz.pack.hint')}</p>
        <button type="button" className="btn primary sm" onClick={() => window.print()}>
          <Icon name="file" size={14} />
          {t('biz.pack.print')}
        </button>
      </div>

      <div className="biz-pack">
        <div className="biz-pack-head">
          <div>
            <div className="biz-pack-kicker">{t('biz.pack.title')}</div>
            <h2>{b.name}</h2>
            <p className="muted">
              {[b.dba, b.entity_type ? t(`biz.entity.${b.entity_type}`) : null, b.industry].filter(Boolean).join(' · ')}
            </p>
          </div>
          <div className="biz-pack-date">
            {t('biz.pack.generated', { date: new Date().toLocaleDateString() })}
            <br />
            {t(`biz.stage.${b.stage}`)} · {t(b.language === 'es' ? 'language.es' : 'language.en')}
          </div>
        </div>

        <p className="biz-pack-disclaimer">{t('biz.pack.disclaimer')}</p>

        <div className="biz-pack-section">
          <h3>{t('biz.pack.snapshot')}</h3>
          <div className="biz-pack-grid">
            <span>{t('biz.phone')}</span><b>{b.phone ?? '—'}</b>
            <span>{t('biz.email')}</span><b>{b.email ?? '—'}</b>
            <span>{t('biz.website')}</span><b>{b.website ?? '—'}</b>
            <span>{t('biz.address')}</span><b>{[b.address_line1, loc].filter(Boolean).join(', ') || '—'}</b>
            <span>{t('biz.yearsOpen')}</span><b>{b.years_open ?? '—'}</b>
            <span>{t('biz.employees')}</span><b>{b.employees ?? '—'}</b>
            <span>{t('biz.annualRevenue')}</span><b>{money(b.annual_revenue)}</b>
            <span>{t('biz.netProfit')}</span><b>{money(b.net_profit)}</b>
            <span>{t('biz.totalDebt')}</span><b>{money(b.total_debt)}</b>
            <span>{t('biz.businessValue')}</span><b>{money(b.business_value)}</b>
            <span>{t('biz.valuationSource')}</span><b>{b.valuation_source ?? '—'}</b>
            <span>{t('biz.buySell')}</span><b>{t(`biz.buySell.${b.buy_sell_status}`)}</b>
          </div>
          {b.notes && <p className="biz-pack-notes">{b.notes}</p>}
        </div>

        <div className="biz-pack-section">
          <h3>{t('biz.pack.people')}</h3>
          {b.people.length === 0 ? (
            <p className="muted">{t('biz.pack.noPeople')}</p>
          ) : (
            <table className="biz-pack-table">
              <thead>
                <tr>
                  <th>{t('biz.case.stat.people')}</th>
                  <th>{t('biz.people.role')}</th>
                  <th>{t('biz.people.ownership')}</th>
                  <th>{t('biz.pack.keyPerson')}</th>
                </tr>
              </thead>
              <tbody>
                {b.people.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td>{p.role ?? '—'}</td>
                    <td>{p.ownership_pct != null ? `${p.ownership_pct}%` : '—'}</td>
                    <td>{p.is_key_person ? t('biz.pack.yes') : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="biz-pack-section">
          <h3>{t('biz.pack.advisors')}</h3>
          {b.advisors.length === 0 ? (
            <p className="muted">{t('biz.pack.noAdvisors')}</p>
          ) : (
            <table className="biz-pack-table">
              <thead>
                <tr>
                  <th>{t('biz.advisors.kind')}</th>
                  <th>{t('biz.name')}</th>
                  <th>{t('biz.advisors.firm')}</th>
                  <th>{t('biz.phone')}</th>
                  <th>{t('biz.email')}</th>
                </tr>
              </thead>
              <tbody>
                {b.advisors.map((a) => (
                  <tr key={a.id}>
                    <td>{t(`biz.advisors.kind.${a.kind}`)}</td>
                    <td>{a.name}</td>
                    <td>{a.firm ?? '—'}</td>
                    <td>{a.phone ?? '—'}</td>
                    <td>{a.email ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="biz-pack-section">
          <h3>{t('biz.pack.coverage')}</h3>
          {b.coverage.length === 0 ? (
            <p className="muted">{t('biz.pack.noCoverage')}</p>
          ) : (
            <table className="biz-pack-table">
              <thead>
                <tr>
                  <th>{t('biz.pack.heldBy')}</th>
                  <th>{t('biz.coverage.carrier')}</th>
                  <th>{t('biz.coverage.product')}</th>
                  <th>{t('biz.coverage.amount')}</th>
                  <th>{t('biz.coverage.premium')}</th>
                </tr>
              </thead>
              <tbody>
                {b.coverage.map((c) => (
                  <tr key={c.id}>
                    <td>{c.subject_type === 'person' && c.subject_name ? c.subject_name : t('biz.coverage.onBusiness')}</td>
                    <td>{c.carrier ?? '—'}</td>
                    <td>{c.product && (PRODUCTS as readonly string[]).includes(c.product) ? t(`product.${c.product}`) : c.product ?? '—'}</td>
                    <td>{money(c.coverage_amount)}</td>
                    <td>{c.monthly_premium != null ? `${money(c.monthly_premium)}/${t('biz.pack.month')}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="biz-pack-section">
          <h3>{t('biz.pack.assessment')}</h3>
          {!b.assessment ? (
            <p className="muted">{t('biz.pack.noAssessment')}</p>
          ) : (
            <>
              <p>
                <b>{t('biz.case.stat.readiness')}:</b> {b.assessment.readiness_score}/100{' '}
                <span className={`biz-band biz-band-${b.assessment.readiness_band}`}>
                  {t(`biz.assess.band.${b.assessment.readiness_band}`)}
                </span>
              </p>
              <h4>{t('biz.pack.estimates')}</h4>
              <table className="biz-pack-table">
                <thead>
                  <tr>
                    <th>{t('biz.assess.estTitle')}</th>
                    <th>{t('biz.pack.estimate')}</th>
                    <th>{t('biz.pack.formula')}</th>
                  </tr>
                </thead>
                <tbody>
                  {b.assessment.results.estimates.map((e) => (
                    <tr key={e.id}>
                      <td>{t(`biz.est.${e.id}.title`)}</td>
                      <td>{e.amount === null ? '—' : `${money(e.amount)} (${t('biz.pack.estimateTag')})`}</td>
                      <td>{t(`biz.est.${e.id}.formula`)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h4>{t('biz.pack.strategies')}</h4>
              <ul className="biz-pack-list">
                {b.assessment.results.recommendations.map((r) => (
                  <li key={r.key}>
                    <b>{t(`biz.strategy.${r.key}`)}</b> — {t(`biz.assess.priority.${r.priority}`)}
                    {' · '}
                    {r.products.map((p) => t(`product.${p}`)).join(', ')}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        <div className="biz-pack-section">
          <h3>{t('biz.pack.matches')}</h3>
          {b.matches.length === 0 ? (
            <p className="muted">{t('biz.pack.noMatches')}</p>
          ) : (
            b.matches.map((m) => (
              <div key={m.id} className="biz-pack-match">
                <b>
                  {m.person_name ?? t('biz.match.insuredUnnamed')} · {t(`product.${m.product}`)}
                </b>
                <span className="muted">
                  {m.chosen_carrier
                    ? `${t('biz.match.chosen')}: ${m.chosen_carrier.name}${m.chosen_carrier.plan ? ` (${m.chosen_carrier.plan})` : ''}`
                    : t('biz.match.noChosen')}
                </span>
                {m.requirements.length > 0 && (
                  <ul className="biz-pack-list">
                    {m.requirements.map((r) => (
                      <li key={r.id}>
                        {r.label ?? (r.requirement_key ? t(`carriers.req.${r.requirement_key}`) : '—')} — {t(`biz.match.reqStatus.${r.status}`)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))
          )}
        </div>

        <div className="biz-pack-section">
          <h3>{t('biz.pack.documents')}</h3>
          {b.documents.length === 0 ? (
            <p className="muted">{t('biz.pack.noDocuments')}</p>
          ) : (
            <ul className="biz-pack-list">
              {b.documents.map((d) => (
                <li key={d.id}>
                  {d.title} — {t(`biz.docs.cat.${d.category}`)} · {d.file_name} ({sizeText(d.size_bytes)})
                </li>
              ))}
            </ul>
          )}
        </div>

        {brief && (
          <div className="biz-pack-section">
            <h3>{t('biz.pack.brief')}</h3>
            <p><b>{brief.headline}</b></p>
            <p>{brief.summary}</p>
            {brief.priorities.length > 0 && (
              <ul className="biz-pack-list">
                {brief.priorities.map((p, i) => (
                  <li key={i}>
                    <b>{p.area}:</b> {p.action}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
