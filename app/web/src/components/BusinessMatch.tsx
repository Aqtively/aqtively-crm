import { useState, type FormEvent, type ReactNode } from 'react';
import {
  api,
  type BusinessDetail,
  type BusinessMatch,
  type BusinessMatchRequirement,
  type MatchRequirementStatus,
  type QualifyAnswers,
} from '../api';
import { useI18n } from '../i18nContext';
import { Icon } from './Icon';
import { reasonLabel } from './CarrierMatchApp';

// Business Protection step 4: business carrier match and requirement checklist.
// A match runs the same carrier guide rules as the lead Carrier Match tool, saved on
// one business for one insured person and one product. Choosing a carrier builds the
// checklist from the requirements set in the carrier guide. The CRM never invents a
// carrier, a rate or a requirement.

const PRODUCTS = [
  'final_expense', 'term_life', 'iul', 'whole_life', 'living_benefits',
  'mortgage_protection', 'business_protection', 'key_person', 'buy_sell', 'annuity', 'will_trust', 'other',
] as const;

const MATCH_HEALTH_CONDITIONS = [
  'high_bp', 'high_cholesterol', 'diabetes', 'heart_disease', 'stroke', 'cancer', 'copd', 'asthma',
  'kidney_disease', 'liver_disease', 'depression', 'arthritis', 'sleep_apnea', 'thyroid', 'blood_clot',
  'aneurysm', 'alzheimers', 'hiv', 'transplant', 'oxygen', 'hospice', 'amputation', 'huntington_als',
  'sickle_cell', 'hospitalized', 'disability',
] as const;
const MATCH_OTHER_CONDITIONS = ['dui', 'felony', 'declined'] as const;
const REQ_STATUSES: MatchRequirementStatus[] = ['pending', 'requested', 'received', 'not_needed'];

function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function parseNum(s: string): number | null | 'bad' {
  const v = s.trim();
  if (v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return 'bad';
  return n;
}

type T = (key: string, vars?: Record<string, string | number>) => string;

function matchAnswersLine(m: BusinessMatch, t: T): string {
  const a = m.answers;
  const parts: string[] = [];
  if (a.age != null) parts.push(`${t('qualify.age')}: ${a.age}`);
  if (a.gender) parts.push(t(`qualify.gender.${a.gender}`));
  if (a.state) parts.push(a.state);
  if (a.coverage != null) parts.push(`${t('qualify.coverage')}: ${money(a.coverage)}`);
  if (a.tobacco) parts.push(`${t('qualify.tobacco')}: ${t(`qualify.tobacco.${a.tobacco}`)}`);
  if (a.height_ft != null) parts.push(`${t('qualify.height')}: ${a.height_ft}'${a.height_in ?? 0}"`);
  if (a.weight != null) parts.push(`${t('qualify.weight')}: ${a.weight} lb`);
  return parts.join(' · ');
}

export function CarrierMatchTab({
  business,
  onNew,
  onSaved,
}: {
  business: BusinessDetail;
  onNew: () => void;
  onSaved: (b: BusinessDetail) => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function run(key: string, fn: () => Promise<{ business: BusinessDetail }>, errorKey = 'biz.match.saveError') {
    setBusy(key);
    setError(null);
    try {
      const r = await fn();
      onSaved(r.business);
    } catch {
      setError(t(errorKey));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="biz-tabpane biz-matchtab">
      <div className="biz-panehead">
        <p className="helper">{t('biz.match.hint')}</p>
        <button type="button" className="btn primary sm" onClick={onNew}>
          <Icon name="plus" size={14} />
          {t('biz.match.new')}
        </button>
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
      {business.matches.length === 0 ? (
        <div className="state-box">{t('biz.match.empty')}</div>
      ) : (
        <div className="biz-cards">
          {business.matches.map((m) => (
            <MatchCard
              key={m.id}
              match={m}
              busy={busy}
              onChoose={(matchId, carrierId) =>
                void run(`choose-${matchId}-${carrierId ?? 'none'}`, () =>
                  api.chooseBusinessMatchCarrier(business.id, matchId, carrierId), 'biz.match.chooseError')}
              onDelete={(matchId) =>
                void run(`delete-${matchId}`, () => api.deleteBusinessMatch(business.id, matchId))}
              onAddRequirement={(matchId, label) =>
                void run(`add-${matchId}`, () => api.addBusinessMatchRequirement(business.id, matchId, label))}
              onUpdateRequirement={(matchId, reqId, payload) =>
                run(`req-${reqId}`, () => api.updateBusinessMatchRequirement(business.id, matchId, reqId, payload))}
            />
          ))}
        </div>
      )}
      <p className="helper biz-match-disclaimer">{t('qualify.disclaimer')}</p>
    </div>
  );
}

function MatchCard({
  match: m,
  busy,
  onChoose,
  onDelete,
  onAddRequirement,
  onUpdateRequirement,
}: {
  match: BusinessMatch;
  busy: string | null;
  onChoose: (matchId: string, carrierId: string | null) => void;
  onDelete: (matchId: string) => void;
  onAddRequirement: (matchId: string, label: string) => void;
  onUpdateRequirement: (
    matchId: string,
    reqId: string,
    payload: { status?: MatchRequirementStatus; notes?: string | null },
  ) => Promise<void>;
}) {
  const { t } = useI18n();
  const [itemLabel, setItemLabel] = useState('');
  const [itemError, setItemError] = useState<string | null>(null);
  const res = m.result;
  const conditions = m.answers.conditions ?? [];
  const doneCount = m.requirements.filter((r) => r.status === 'received' || r.status === 'not_needed').length;

  function addItem(e: FormEvent) {
    e.preventDefault();
    const label = itemLabel.trim();
    if (!label) {
      setItemError(t('biz.match.addItemError'));
      return;
    }
    setItemError(null);
    onAddRequirement(m.id, label);
    setItemLabel('');
  }

  return (
    <div className="biz-card biz-matchcard">
      <div className="biz-card-top">
        <div>
          <b>{m.person_name || t('biz.match.insuredUnnamed')}</b>
          <span className="qplan">{t(`product.${m.product}`)}</span>
          <span className="muted biz-matchdate">{new Date(m.created_at).toLocaleDateString()}</span>
        </div>
        <div className="biz-card-actions">
          <button
            type="button"
            className="btn sm"
            disabled={busy === `delete-${m.id}`}
            onClick={() => {
              if (window.confirm(t('biz.match.deleteConfirm'))) onDelete(m.id);
            }}
          >
            {t('biz.delete')}
          </button>
        </div>
      </div>

      <div className="biz-matchmeta">
        <span>{matchAnswersLine(m, t)}</span>
        {conditions.length > 0 && (
          <span>
            {t('biz.match.conditions')}: {conditions.map((c) => t(`qualify.cond.${c}`)).join(', ')}
          </span>
        )}
      </div>

      <div className="biz-matchsummary">
        <b>{t('qualify.matchCount', { n: res.matches.length })}</b>
        {res.skipped > 0 && <span className="muted"> · {t('qualify.skipped', { n: res.skipped })}</span>}
      </div>

      {res.matches.length === 0 && (
        <p className="biz-matchnone">
          {res.declined.length === 0 ? t('qualify.noCarriers') : t('qualify.noMatches')}
        </p>
      )}

      {res.matches.length > 0 && (
        <div className="biz-cmlist">
          {res.matches.map((cm) => {
            const isChosen = m.chosen_carrier?.id === cm.carrier_id && m.chosen_carrier?.name === cm.name;
            const key = `choose-${m.id}-${cm.carrier_id}`;
            return (
              <div key={cm.carrier_id} className={`biz-cmrow${isChosen ? ' chosen' : ''}`}>
                <div className="biz-cmrow-top">
                  <div>
                    <b>{cm.name}</b>
                    {cm.plan && <span className="muted"> · {cm.plan}</span>}
                  </div>
                  <div className="biz-matchtags">
                    <span className={`biz-fit biz-fit-${cm.fit}`}>
                      {cm.underwriting === 'guaranteed' ? t('qualify.fit.guaranteed') : t(`qualify.fit.${cm.fit}`)}
                    </span>
                    {cm.best_value && <span className="biz-prio biz-prio-low">{t('qualify.bestValue')}</span>}
                    <span className="biz-chip">{t(`carriers.underwriting.${cm.underwriting}`)}</span>
                  </div>
                </div>
                <div className="biz-cmrow-meta">
                  <span>
                    {t(`product.${m.product}`)} · {cm.source_checked_at
                      ? t('qualify.guideChecked', { date: cm.source_checked_at })
                      : t('qualify.guideNotChecked')}
                  </span>
                  {cm.monthly_premium != null && (
                    <b>{t('qualify.premium', { amount: Math.round(cm.monthly_premium).toLocaleString('en-US') })}</b>
                  )}
                </div>
                {cm.watch_outs.length > 0 && (
                  <ul className="biz-watchouts">
                    {cm.watch_outs.map((w, i) => (
                      <li key={i}>{reasonLabel(w, t)}</li>
                    ))}
                  </ul>
                )}
                {cm.requirements.length > 0 && (
                  <div className="biz-cmrow-reqs">
                    <span className="muted">{t('qualify.requires')}:</span>{' '}
                    {cm.requirements.map((r) => t(`carriers.req.${r}`)).join(' · ')}
                  </div>
                )}
                {cm.notes && <p className="biz-card-notes">{cm.notes}</p>}
                <div className="biz-cmrow-actions">
                  {isChosen ? (
                    <span className="biz-chosen-tag">{t('qualify.chosen')}</span>
                  ) : (
                    <button
                      type="button"
                      className="btn sm primary"
                      disabled={busy === key}
                      onClick={() => onChoose(m.id, cm.carrier_id)}
                    >
                      {t('qualify.choose')}
                    </button>
                  )}
                  {cm.eapp_url && (
                    <a className="btn sm" href={cm.eapp_url} target="_blank" rel="noopener noreferrer">
                      {t('qualify.openApp')}
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {m.chosen_carrier && (
        <div className="biz-chosenbox">
          <div>
            <span className="biz-chosen-tag">{t('biz.match.chosen')}</span>{' '}
            <b>{m.chosen_carrier.name}</b>
            {m.chosen_carrier.plan && <span className="muted"> · {m.chosen_carrier.plan}</span>}
            <div className="muted biz-chosen-date">
              {t('qualify.chosenOn', { date: new Date(m.chosen_carrier.chosen_at).toLocaleDateString() })}
            </div>
          </div>
          <button
            type="button"
            className="btn sm"
            disabled={busy === `choose-${m.id}-none`}
            onClick={() => onChoose(m.id, null)}
          >
            {t('qualify.clearChoice')}
          </button>
        </div>
      )}

      {res.declined.length > 0 && (
        <div className="biz-declined">
          <div className="biz-declined-title">{t('qualify.declined', { n: res.declined.length })}</div>
          {res.declined.map((d) => (
            <div key={d.carrier_id} className="biz-declined-row">
              <b>{d.name}</b>
              {d.plan && <span className="muted"> · {d.plan}</span>}
              <span className="biz-declined-why">{d.reasons.map((r) => reasonLabel(r, t)).join(' · ')}</span>
            </div>
          ))}
        </div>
      )}

      {(m.chosen_carrier || m.requirements.length > 0) && (
        <div className="biz-checklist">
          <div className="biz-check-head">
            <b>{t('biz.match.checklistTitle')}</b>
            <span className="muted">{t('biz.match.checklistProgress', { done: doneCount, total: m.requirements.length })}</span>
          </div>
          {m.requirements.length === 0 ? (
            <p className="helper">{t('biz.match.checklistEmpty')}</p>
          ) : (
            <div className="biz-check-rows">
              {m.requirements.map((r) => (
                <RequirementRow
                  key={r.id}
                  req={r}
                  onUpdate={(payload) => onUpdateRequirement(m.id, r.id, payload)}
                />
              ))}
            </div>
          )}
          <form className="biz-check-add" onSubmit={addItem}>
            <input
              value={itemLabel}
              onChange={(e) => setItemLabel(e.target.value)}
              placeholder={t('biz.match.reqAddPh')}
              maxLength={160}
              aria-label={t('biz.match.reqAddPh')}
            />
            <button type="submit" className="btn sm">{t('biz.match.reqAdd')}</button>
          </form>
          {itemError && <div className="form-error" role="alert">{itemError}</div>}
        </div>
      )}
    </div>
  );
}

function RequirementRow({
  req: r,
  onUpdate,
}: {
  req: BusinessMatchRequirement;
  onUpdate: (payload: { status?: MatchRequirementStatus; notes?: string | null }) => Promise<void>;
}) {
  const { t } = useI18n();
  const [notes, setNotes] = useState(r.notes ?? '');
  const [busy, setBusy] = useState(false);

  async function save(payload: { status?: MatchRequirementStatus; notes?: string | null }) {
    setBusy(true);
    try {
      await onUpdate(payload);
    } finally {
      setBusy(false);
    }
  }

  const label = r.requirement_key ? t(`carriers.req.${r.requirement_key}`) : (r.label ?? '');

  return (
    <div className={`biz-checkrow st-${r.status}`}>
      <div className="biz-checkrow-main">
        <select
          value={r.status}
          disabled={busy}
          aria-label={label}
          onChange={(e) => void save({ status: e.target.value as MatchRequirementStatus })}
        >
          {REQ_STATUSES.map((s) => (
            <option key={s} value={s}>{t(`biz.match.reqStatus.${s}`)}</option>
          ))}
        </select>
        <span className="biz-checkrow-label">
          {label}
          {!r.requirement_key && <span className="biz-chip">{t('biz.match.reqCustom')}</span>}
        </span>
      </div>
      <input
        className="biz-checkrow-note"
        value={notes}
        placeholder={t('biz.match.reqNotePh')}
        maxLength={500}
        disabled={busy}
        onChange={(e) => setNotes(e.target.value)}
        onBlur={() => {
          if (notes.trim() !== (r.notes ?? '')) void save({ notes: notes.trim() || null });
        }}
      />
    </div>
  );
}

function MatchModalShell({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="modal" style={{ maxWidth: 760 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('biz.form.cancel')}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function MatchFormModal({
  business,
  onClose,
  onSaved,
}: {
  business: BusinessDetail;
  onClose: () => void;
  onSaved: (b: BusinessDetail) => void;
}) {
  const { t } = useI18n();
  const [personId, setPersonId] = useState('');
  const [personName, setPersonName] = useState('');
  const [product, setProduct] = useState('');
  const [age, setAge] = useState('');
  const [gender, setGender] = useState<'' | 'male' | 'female'>('');
  const [stateCode, setStateCode] = useState(business.state ?? '');
  const [tobacco, setTobacco] = useState<'' | 'no' | 'yes' | 'quit'>('');
  const [coverage, setCoverage] = useState('');
  const [heightFt, setHeightFt] = useState('');
  const [heightIn, setHeightIn] = useState('');
  const [weight, setWeight] = useState('');
  const [conditions, setConditions] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function pickPerson(id: string) {
    setPersonId(id);
    const p = business.people.find((x) => x.id === id);
    if (p) setPersonName(p.name);
  }

  function toggleCondition(id: string) {
    setConditions((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!product) {
      setError(t('biz.match.productRequired'));
      return;
    }
    const ageNum = parseNum(age);
    if (ageNum === null || ageNum === 'bad' || !Number.isInteger(ageNum) || ageNum < 18 || ageNum > 100) {
      setError(t('qualify.ageError'));
      return;
    }
    if (stateCode.trim() && !/^[A-Za-z]{2}$/.test(stateCode.trim())) {
      setError(t('biz.form.badState'));
      return;
    }
    const cov = parseNum(coverage);
    const ft = parseNum(heightFt);
    const hin = parseNum(heightIn);
    const wt = parseNum(weight);
    if (
      cov === 'bad' || ft === 'bad' || hin === 'bad' || wt === 'bad'
      || (cov != null && (cov < 0 || cov > 10000000))
      || (ft != null && (!Number.isInteger(ft) || ft < 3 || ft > 8))
      || (hin != null && (!Number.isInteger(hin) || hin < 0 || hin > 11))
      || (wt != null && (!Number.isInteger(wt) || wt < 50 || wt > 1000))
    ) {
      setError(t('biz.form.badNumber'));
      return;
    }
    const answers: QualifyAnswers = {
      age: ageNum,
      gender: gender || null,
      state: stateCode.trim() ? stateCode.trim().toUpperCase() : null,
      product,
      tobacco: tobacco || null,
      coverage: cov === null ? null : Math.round(cov),
      height_ft: ft,
      height_in: hin,
      weight: wt,
      conditions: Array.from(conditions),
      notes: notes.trim() || null,
    };
    setBusy(true);
    setError(null);
    try {
      const r = await api.saveBusinessMatch(business.id, {
        person_id: personId || null,
        person_name: personName.trim() || null,
        product,
        answers,
      });
      onSaved(r.business);
    } catch {
      setError(t('biz.match.saveError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <MatchModalShell title={t('biz.match.new')} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="modal-body">
          {error && <div className="form-error" role="alert">{error}</div>}

          <div className="section-title biz-formsection">{t('biz.match.secWho')}</div>
          <div className="grid2">
            <label className="field">
              <span>{t('biz.match.person')}</span>
              <select value={personId} onChange={(e) => pickPerson(e.target.value)}>
                <option value="">{t('biz.match.personNone')}</option>
                {business.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}{p.role ? ` — ${p.role}` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('biz.match.personName')}</span>
              <input value={personName} onChange={(e) => setPersonName(e.target.value)} maxLength={160} />
            </label>
            <label className="field">
              <span>{t('qualify.product')} *</span>
              <select value={product} onChange={(e) => setProduct(e.target.value)} required>
                <option value="">{t('biz.coverage.productPick')}</option>
                {PRODUCTS.map((p) => (
                  <option key={p} value={p}>{t(`product.${p}`)}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('qualify.age')} *</span>
              <input type="number" min={18} max={100} step={1} value={age} onChange={(e) => setAge(e.target.value)} required />
            </label>
            <label className="field">
              <span>{t('qualify.gender')}</span>
              <select value={gender} onChange={(e) => setGender(e.target.value as '' | 'male' | 'female')}>
                <option value="">{t('qualify.gender.any')}</option>
                <option value="male">{t('qualify.gender.male')}</option>
                <option value="female">{t('qualify.gender.female')}</option>
              </select>
            </label>
            <label className="field">
              <span>{t('qualify.state')}</span>
              <input value={stateCode} onChange={(e) => setStateCode(e.target.value)} maxLength={2} placeholder="FL" />
            </label>
            <label className="field">
              <span>{t('qualify.tobacco')}</span>
              <select value={tobacco} onChange={(e) => setTobacco(e.target.value as '' | 'no' | 'yes' | 'quit')}>
                <option value="">{t('qualify.tobacco.unknown')}</option>
                <option value="no">{t('qualify.tobacco.no')}</option>
                <option value="yes">{t('qualify.tobacco.yes')}</option>
                <option value="quit">{t('qualify.tobacco.quit')}</option>
              </select>
            </label>
            <label className="field">
              <span>{t('qualify.coverage')}</span>
              <input type="number" min={0} step={1} value={coverage} onChange={(e) => setCoverage(e.target.value)} placeholder={t('qualify.coveragePh')} />
            </label>
          </div>

          <div className="section-title biz-formsection">{t('biz.match.secHealth')}</div>
          <div className="biz-matchbody">
            <label className="field">
              <span>{t('qualify.height')} (ft)</span>
              <input type="number" min={3} max={8} step={1} value={heightFt} onChange={(e) => setHeightFt(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('qualify.heightIn')}</span>
              <input type="number" min={0} max={11} step={1} value={heightIn} onChange={(e) => setHeightIn(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('qualify.weight')}</span>
              <input type="number" min={50} max={1000} step={1} value={weight} onChange={(e) => setWeight(e.target.value)} placeholder={t('qualify.weightPh')} />
            </label>
          </div>

          <div className="section-title biz-formsection">{t('biz.match.conditions')}</div>
          <p className="helper">{t('qualify.conditionsHint')}</p>
          <div className="biz-condgrid">
            {MATCH_HEALTH_CONDITIONS.map((c) => (
              <button
                key={c}
                type="button"
                className={`biz-cond${conditions.has(c) ? ' on' : ''}`}
                aria-pressed={conditions.has(c)}
                onClick={() => toggleCondition(c)}
              >
                {t(`qualify.cond.${c}`)}
              </button>
            ))}
          </div>
          <div className="biz-condgrid biz-condgrid-other">
            {MATCH_OTHER_CONDITIONS.map((c) => (
              <button
                key={c}
                type="button"
                className={`biz-cond${conditions.has(c) ? ' on' : ''}`}
                aria-pressed={conditions.has(c)}
                onClick={() => toggleCondition(c)}
              >
                {t(`qualify.cond.${c}`)}
              </button>
            ))}
          </div>

          <label className="field">
            <span>{t('qualify.agentNotes')}</span>
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder={t('qualify.agentNotesPh')} />
          </label>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('biz.form.cancel')}</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? t('biz.match.running') : t('biz.match.run')}
          </button>
        </div>
      </form>
    </MatchModalShell>
  );
}
