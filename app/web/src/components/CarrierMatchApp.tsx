import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  api,
  type Carrier,
  type CarrierPayload,
  type ChosenCarrier,
  type MatchReason,
  type MatchResult,
  type MedicationMatch,
  type QualifyAnswers,
  type RateRow,
  type SavedQualification,
} from '../api';
import { useI18n } from '../i18nContext';
import { useNow, type CallWindowFields } from '../callWindow';
import { DialButton } from './DialButton';

// Carrier Match mini app: shown over the lead record during a call.
// Left side: the usual application questions. Right side: live carrier matches.
// The second tab holds the carrier guide (starter rules, editable by owner/admin).

const PRODUCTS = [
  'final_expense', 'term_life', 'iul', 'whole_life', 'living_benefits',
  'mortgage_protection', 'business_protection', 'key_person', 'buy_sell', 'annuity', 'will_trust', 'other',
] as const;

const CARRIER_REQUIREMENTS = [
  'exam', 'labs', 'aps', 'medical_records', 'phone_interview', 'tax_returns', 'financial_statement', 'buy_sell_docs',
] as const;

const HEALTH_CONDITIONS = [
  'high_bp', 'high_cholesterol', 'diabetes', 'heart_disease', 'stroke', 'cancer', 'copd', 'asthma',
  'kidney_disease', 'liver_disease', 'depression', 'arthritis', 'sleep_apnea', 'thyroid', 'blood_clot',
  'aneurysm', 'alzheimers', 'hiv', 'transplant', 'oxygen', 'hospice', 'amputation', 'huntington_als',
  'sickle_cell', 'hospitalized', 'disability',
] as const;
const OTHER_CONDITIONS = ['dui', 'felony', 'declined'] as const;
const ALL_CONDITIONS = [...HEALTH_CONDITIONS, ...OTHER_CONDITIONS];

type T = (key: string, vars?: Record<string, string | number>) => string;

export function reasonLabel(r: MatchReason, t: T): string {
  if (r.code === 'condition') return r.condition ? t(`qualify.cond.${r.condition}`) : '';
  if (r.code === 'age') return t('qualify.reason.age', { min: r.min ?? 0, max: r.max ?? 0 });
  if (r.code === 'state') return t('qualify.reason.state', { state: r.state ?? '' });
  if (r.code === 'tobacco') return t('qualify.reason.tobacco');
  if (r.code === 'coverage_min') return t('qualify.reason.coverage_min', { min: (r.min ?? 0).toLocaleString() });
  if (r.code === 'coverage_max') return t('qualify.reason.coverage_max', { max: (r.max ?? 0).toLocaleString() });
  if (r.code === 'build') {
    if (r.unit === 'lb') return t('qualify.reason.buildWeight', { value: r.value ?? 0, max: r.max ?? 0 });
    return t('qualify.reason.build', { value: r.value ?? 0, max: r.max ?? 0 });
  }
  return r.code;
}

function money(n: number): string {
  return `$${Math.round(n).toLocaleString()}`;
}

export interface CarrierMatchLead extends CallWindowFields {
  id: string;
  name: string;
  phone: string | null;
  dnc: boolean;
  state: string | null;
  product: string | null;
}

export function CarrierMatchApp({
  lead,
  saved,
  chosen,
  canManageCarriers,
  onClose,
  onSaved,
}: {
  lead: CarrierMatchLead;
  saved: SavedQualification | null;
  chosen: ChosenCarrier | null;
  canManageCarriers: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const now = useNow();
  const [tab, setTab] = useState<'match' | 'carriers'>('match');
  const [rulesVersion, setRulesVersion] = useState(0);

  // Answers
  const [age, setAge] = useState(saved?.answers.age ? String(saved.answers.age) : '');
  const [gender, setGender] = useState<'' | 'male' | 'female'>(
    saved?.answers.gender === 'male' || saved?.answers.gender === 'female' ? saved.answers.gender : '',
  );
  const [stateCode, setStateCode] = useState(saved?.answers.state ?? lead.state ?? '');
  const [product, setProduct] = useState(saved?.answers.product ?? lead.product ?? 'final_expense');
  const [tobacco, setTobacco] = useState<'' | 'no' | 'yes' | 'quit'>(
    saved?.answers.tobacco === 'no' || saved?.answers.tobacco === 'yes' || saved?.answers.tobacco === 'quit'
      ? saved.answers.tobacco
      : '',
  );
  const [coverage, setCoverage] = useState(saved?.answers.coverage ? String(saved.answers.coverage) : '');
  const [heightFt, setHeightFt] = useState(saved?.answers.height_ft != null ? String(saved.answers.height_ft) : '');
  const [heightIn, setHeightIn] = useState(saved?.answers.height_in != null ? String(saved.answers.height_in) : '');
  const [weight, setWeight] = useState(saved?.answers.weight != null ? String(saved.answers.weight) : '');
  const [conditions, setConditions] = useState<Set<string>>(new Set(saved?.answers.conditions ?? []));
  const [notes, setNotes] = useState(saved?.answers.notes ?? '');

  // Medication search linked to conditions
  const [medQuery, setMedQuery] = useState('');
  const [medResults, setMedResults] = useState<MedicationMatch[]>([]);
  const [medSearched, setMedSearched] = useState(false);
  const [medError, setMedError] = useState(false);
  const [medAdded, setMedAdded] = useState<string | null>(null);

  // Live match state
  const [result, setResult] = useState<MatchResult | null>(saved?.result ?? null);
  const [matching, setMatching] = useState(false);
  const [matchError, setMatchError] = useState(false);
  const seq = useRef(0);

  // Save state
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Chosen carrier for this lead
  const [chosenId, setChosenId] = useState<string | null>(chosen?.id ?? null);
  const [chooseBusy, setChooseBusy] = useState<string | null>(null);
  const [chooseError, setChooseError] = useState(false);

  useEffect(() => {
    setChosenId(chosen?.id ?? null);
  }, [chosen?.id]);

  // Escape closes the mini app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function buildPayload(): QualifyAnswers | null {
    const ageNum = Number(age);
    if (!age.trim() || !Number.isInteger(ageNum) || ageNum < 18 || ageNum > 100) return null;
    const covNum = Number(coverage);
    const ftNum = Number(heightFt);
    const inNum = heightIn.trim() === '' ? 0 : Number(heightIn);
    const wtNum = Number(weight);
    const hasBuild = heightFt.trim() !== '' && Number.isInteger(ftNum) && ftNum >= 3 && ftNum <= 8
      && Number.isInteger(inNum) && inNum >= 0 && inNum <= 11
      && weight.trim() !== '' && Number.isFinite(wtNum) && wtNum >= 50 && wtNum <= 1000;
    return {
      age: ageNum,
      gender: gender || null,
      state: stateCode.trim().toUpperCase() || null,
      product: product || null,
      tobacco: tobacco || null,
      coverage: coverage.trim() !== '' && Number.isFinite(covNum) && covNum > 0 ? Math.round(covNum) : null,
      height_ft: hasBuild ? ftNum : null,
      height_in: hasBuild ? inNum : null,
      weight: hasBuild ? Math.round(wtNum) : null,
      conditions: Array.from(conditions),
      notes: notes.trim() || null,
    };
  }

  // Match as the answers change (short pause so typing does not flood the server).
  useEffect(() => {
    if (tab !== 'match') return;
    const payload = buildPayload();
    if (!payload) {
      seq.current += 1;
      setResult(null);
      setMatching(false);
      setMatchError(false);
      return;
    }
    const id = ++seq.current;
    setMatching(true);
    const timer = window.setTimeout(() => {
      api
        .matchCarriers(payload)
        .then((r) => {
          if (id !== seq.current) return;
          setResult(r.result);
          setMatchError(false);
        })
        .catch(() => {
          if (id === seq.current) setMatchError(true);
        })
        .finally(() => {
          if (id === seq.current) setMatching(false);
        });
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [age, gender, stateCode, product, tobacco, coverage, heightFt, heightIn, weight, conditions, notes, tab, rulesVersion]);

  // Search medications as the agent types (short pause so typing does not flood the server).
  useEffect(() => {
    const q = medQuery.trim();
    setMedError(false);
    setMedAdded(null);
    if (q.length < 2) {
      setMedResults([]);
      setMedSearched(false);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      api
        .searchMedications(q)
        .then((r) => {
          if (!alive) return;
          setMedResults(r.medications);
          setMedSearched(true);
        })
        .catch(() => {
          if (!alive) return;
          setMedError(true);
          setMedResults([]);
        });
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [medQuery]);

  function addMedicationCondition(condition: string) {
    setSaveMsg(null);
    setConditions((prev) => {
      const next = new Set(prev);
      next.add(condition);
      return next;
    });
    setMedAdded(condition);
  }

  function toggleCondition(c: string) {
    setSaveMsg(null);
    setConditions((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });
  }

  function resetAnswers() {
    setAge('');
    setGender('');
    setStateCode(lead.state ?? '');
    setProduct(lead.product ?? 'final_expense');
    setTobacco('');
    setCoverage('');
    setHeightFt('');
    setHeightIn('');
    setWeight('');
    setConditions(new Set());
    setNotes('');
    setMedQuery('');
    setMedResults([]);
    setMedSearched(false);
    setMedAdded(null);
    setResult(null);
    setSaveMsg(null);
    setSaveError(null);
  }

  async function save() {
    if (saveBusy) return;
    setSaveMsg(null);
    setSaveError(null);
    const payload = buildPayload();
    if (!payload) {
      setSaveError(t('qualify.ageError'));
      return;
    }
    setSaveBusy(true);
    try {
      const r = await api.saveQualification(lead.id, payload);
      setResult(r.qualification.result);
      setSaveMsg(t('qualify.saved'));
      onSaved();
    } catch {
      setSaveError(t('qualify.saveError'));
    } finally {
      setSaveBusy(false);
    }
  }

  async function choose(carrierId: string | null) {
    if (chooseBusy !== null) return;
    setChooseError(false);
    setChooseBusy(carrierId ?? 'clear');
    try {
      const r = await api.chooseCarrier(lead.id, carrierId);
      setChosenId(r.chosen_carrier?.id ?? null);
      onSaved();
    } catch {
      setChooseError(true);
    } finally {
      setChooseBusy(null);
    }
  }

  const ageValid = buildPayload() !== null;

  return (
    <>
      <div className="expand-back" onClick={onClose} />
      <div className="qualify-app" role="dialog" aria-modal="true" aria-label={t('qualify.title')}>
        <div className="qualify-head">
          <div className="qualify-head-main">
            <h2>{t('qualify.title')}</h2>
            <p>
              <b>{lead.name}</b>
              {lead.phone && (
                <>
                  {' · '}
                  <DialButton
                    leadId={lead.id}
                    name={lead.name}
                    phone={lead.phone}
                    dnc={lead.dnc}
                    windowLead={lead}
                    now={now}
                  />
                </>
              )}
            </p>
          </div>
          <div className="tabs qualify-tabs">
            <button type="button" className={`tab${tab === 'match' ? ' on' : ''}`} onClick={() => setTab('match')}>
              {t('qualify.tab.match')}
            </button>
            <button type="button" className={`tab${tab === 'carriers' ? ' on' : ''}`} onClick={() => setTab('carriers')}>
              {t('qualify.tab.carriers')}
            </button>
          </div>
          <button type="button" className="modal-close qualify-close" onClick={onClose} aria-label={t('qualify.close')}>
            ✕
          </button>
        </div>

        {tab === 'carriers' ? (
          <div className="qualify-body">
            <CarrierGuide canManage={canManageCarriers} onRulesChanged={() => setRulesVersion((v) => v + 1)} />
          </div>
        ) : (
          <div className="qualify-body qualify-grid">
            <div className="qualify-form">
              <p className="helper">{t('qualify.subtitle')}</p>

              <div className="section-title">{t('qualify.section.basics')}</div>
              <div className="qgrid">
                <div className="field">
                  <label htmlFor="q-age">{t('qualify.age')} *</label>
                  <input
                    id="q-age"
                    type="number"
                    min={18}
                    max={100}
                    inputMode="numeric"
                    placeholder={t('qualify.agePh')}
                    value={age}
                    onChange={(e) => {
                      setAge(e.target.value);
                      setSaveMsg(null);
                    }}
                  />
                </div>
                <div className="field">
                  <label htmlFor="q-gender">{t('qualify.gender')}</label>
                  <select
                    id="q-gender"
                    value={gender}
                    onChange={(e) => {
                      setGender(e.target.value as '' | 'male' | 'female');
                      setSaveMsg(null);
                    }}
                  >
                    <option value="">{t('qualify.gender.any')}</option>
                    <option value="male">{t('qualify.gender.male')}</option>
                    <option value="female">{t('qualify.gender.female')}</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="q-state">{t('qualify.state')}</label>
                  <input
                    id="q-state"
                    value={stateCode}
                    onChange={(e) => {
                      setStateCode(e.target.value.toUpperCase());
                      setSaveMsg(null);
                    }}
                    maxLength={2}
                    placeholder="FL"
                  />
                </div>
                <div className="field">
                  <label htmlFor="q-tobacco">{t('qualify.tobacco')}</label>
                  <select
                    id="q-tobacco"
                    value={tobacco}
                    onChange={(e) => {
                      setTobacco(e.target.value as '' | 'no' | 'yes' | 'quit');
                      setSaveMsg(null);
                    }}
                  >
                    <option value="">{t('qualify.tobacco.unknown')}</option>
                    <option value="no">{t('qualify.tobacco.no')}</option>
                    <option value="yes">{t('qualify.tobacco.yes')}</option>
                    <option value="quit">{t('qualify.tobacco.quit')}</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="q-product">{t('qualify.product')}</label>
                  <select
                    id="q-product"
                    value={product}
                    onChange={(e) => {
                      setProduct(e.target.value);
                      setSaveMsg(null);
                    }}
                  >
                    {PRODUCTS.map((p) => (
                      <option key={p} value={p}>{t(`product.${p}`)}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="q-coverage">{t('qualify.coverage')}</label>
                  <input
                    id="q-coverage"
                    type="number"
                    min={0}
                    inputMode="numeric"
                    placeholder={t('qualify.coveragePh')}
                    value={coverage}
                    onChange={(e) => {
                      setCoverage(e.target.value);
                      setSaveMsg(null);
                    }}
                  />
                </div>
                <div className="field">
                  <label htmlFor="q-ft">{t('qualify.height')}</label>
                  <div className="qheight">
                    <input
                      id="q-ft"
                      type="number"
                      min={3}
                      max={8}
                      inputMode="numeric"
                      placeholder={t('qualify.ft')}
                      value={heightFt}
                      onChange={(e) => {
                        setHeightFt(e.target.value);
                        setSaveMsg(null);
                      }}
                    />
                    <span>ft</span>
                    <input
                      id="q-in"
                      type="number"
                      min={0}
                      max={11}
                      inputMode="numeric"
                      placeholder={t('qualify.in')}
                      aria-label={t('qualify.heightIn')}
                      value={heightIn}
                      onChange={(e) => {
                        setHeightIn(e.target.value);
                        setSaveMsg(null);
                      }}
                    />
                    <span>in</span>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="q-weight">{t('qualify.weight')}</label>
                  <input
                    id="q-weight"
                    type="number"
                    min={50}
                    max={1000}
                    inputMode="numeric"
                    placeholder={t('qualify.weightPh')}
                    value={weight}
                    onChange={(e) => {
                      setWeight(e.target.value);
                      setSaveMsg(null);
                    }}
                  />
                </div>
              </div>

              <div className="section-title">{t('qualify.section.health')}</div>
              <p className="helper qhint">{t('qualify.conditionsHint')}</p>
              <div className="field qmedsearch">
                <label htmlFor="q-med">{t('qualify.medSearch')}</label>
                <input
                  id="q-med"
                  value={medQuery}
                  onChange={(e) => setMedQuery(e.target.value)}
                  placeholder={t('qualify.medSearchPh')}
                  maxLength={60}
                  autoComplete="off"
                />
                <p className="helper">{t('qualify.medSearchHint')}</p>
                {medError && <div className="form-error" role="alert">{t('qualify.medSearchError')}</div>}
                {medAdded && <p className="savedmsg">{t('qualify.medAdded', { condition: t(`qualify.cond.${medAdded}`) })}</p>}
                {medResults.length > 0 && (
                  <div className="qmedresults">
                    {medResults.map((m, i) => (
                      <button
                        key={`${m.name}-${m.condition}-${i}`}
                        type="button"
                        className="qmeditem"
                        onClick={() => addMedicationCondition(m.condition)}
                      >
                        <b>{m.name}{m.brand ? ` (${m.brand})` : ''}</b>
                        <span>{t('qualify.medAdds', { condition: t(`qualify.cond.${m.condition}`) })}</span>
                      </button>
                    ))}
                  </div>
                )}
                {medSearched && medResults.length === 0 && !medError && (
                  <p className="helper">{t('qualify.medNoMatch')}</p>
                )}
              </div>
              <div className="chips">
                {HEALTH_CONDITIONS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`chip${conditions.has(c) ? ' on' : ''}`}
                    aria-pressed={conditions.has(c)}
                    onClick={() => toggleCondition(c)}
                  >
                    {t(`qualify.cond.${c}`)}
                  </button>
                ))}
              </div>

              <div className="section-title">{t('qualify.section.lifestyle')}</div>
              <div className="chips">
                {OTHER_CONDITIONS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`chip${conditions.has(c) ? ' on' : ''}`}
                    aria-pressed={conditions.has(c)}
                    onClick={() => toggleCondition(c)}
                  >
                    {t(`qualify.cond.${c}`)}
                  </button>
                ))}
              </div>

              <div className="field qnotes">
                <label htmlFor="q-notes">{t('qualify.agentNotes')}</label>
                <textarea
                  id="q-notes"
                  rows={2}
                  maxLength={1000}
                  placeholder={t('qualify.agentNotesPh')}
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    setSaveMsg(null);
                  }}
                />
              </div>
              <button type="button" className="btn sm" onClick={resetAnswers}>{t('qualify.reset')}</button>
            </div>

            <div className="qualify-results">
              <div className="qualify-results-head">
                <div>
                  <h3>{t('qualify.results')}</h3>
                  <span className="muted qstatus">
                    {matching ? t('qualify.liveMatching') : result ? t('qualify.matchCount', { n: result.matches.length }) : ''}
                  </span>
                </div>
                <button type="button" className="btn primary sm" onClick={save} disabled={saveBusy || !ageValid}>
                  {saveBusy ? t('qualify.saving') : t('qualify.save')}
                </button>
              </div>
              {saveMsg && <p className="savedmsg">{saveMsg}</p>}
              {saveError && <div className="form-error" role="alert">{saveError}</div>}
              {matchError && <div className="form-error" role="alert">{t('qualify.liveError')}</div>}
              {chooseError && <div className="form-error" role="alert">{t('qualify.chooseError')}</div>}

              {!ageValid ? (
                <div className="state-box">
                  <b>{t('qualify.resultsHint')}</b>
                </div>
              ) : !result ? (
                <div className="state-box">{matching ? t('qualify.liveMatching') : '…'}</div>
              ) : (
                <>
                  {result.matches.length === 0 && (
                    <div className="state-box">
                      <b>{result.skipped > 0 && result.total === result.skipped ? t('qualify.noCarriers') : t('qualify.noMatches')}</b>
                    </div>
                  )}
                  {result.matches.some((m) => m.monthly_premium != null) && (
                    <p className="helper">{t('qualify.sortedByValue')}</p>
                  )}
                  {result.matches.length > 0 && (
                    <div className="qmatches">
                      {result.matches.map((m) => (
                        <div key={m.carrier_id} className="qmatch">
                          <div className="qmatch-top">
                            <div>
                              <b>{m.name}</b>
                              {m.plan && <span className="qplan">{m.plan}</span>}
                              {m.best_value && <span className="badge good qbest">{t('qualify.bestValue')}</span>}
                            </div>
                            <div className="qmatch-side">
                              {m.monthly_premium != null && (
                                <span className="qpremium">{t('qualify.premium', { amount: m.monthly_premium.toFixed(2) })}</span>
                              )}
                              <span className={`badge ${m.fit === 'strong' ? 'good' : 'mid'}`}>
                                {m.underwriting === 'guaranteed' ? t('qualify.fit.guaranteed') : t(`qualify.fit.${m.fit}`)}
                              </span>
                            </div>
                          </div>
                          {m.watch_outs.length > 0 && (
                            <ul className="qwatch">
                              {m.watch_outs.map((w, i) => (
                                <li key={i}>{reasonLabel(w, t)}</li>
                              ))}
                            </ul>
                          )}
                          {m.requirements.length > 0 && (
                            <p className="qnote">
                              {t('qualify.requires')}: {m.requirements.map((r) => t(`carriers.req.${r}`)).join(' · ')}
                            </p>
                          )}
                          {m.notes && <p className="qnote">{m.notes}</p>}
                          <div className="qmatch-actions">
                            {m.eapp_url && /^https?:\/\//i.test(m.eapp_url) && (
                              <a className="linkbtn" href={m.eapp_url} target="_blank" rel="noopener noreferrer">
                                {t('qualify.openApp')}
                              </a>
                            )}
                            {chosenId === m.carrier_id ? (
                              <>
                                <span className="badge good">{t('qualify.chosen')}</span>
                                <button
                                  type="button"
                                  className="linkbtn"
                                  onClick={() => void choose(null)}
                                  disabled={chooseBusy !== null}
                                >
                                  {t('qualify.clearChoice')}
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="btn sm"
                                onClick={() => void choose(m.carrier_id)}
                                disabled={chooseBusy !== null}
                              >
                                {chooseBusy === m.carrier_id ? t('qualify.saving') : t('qualify.choose')}
                              </button>
                            )}
                            <small className="muted">
                              {m.source_checked_at
                                ? t('qualify.guideChecked', { date: m.source_checked_at })
                                : t('qualify.guideNotChecked')}
                            </small>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {result.skipped > 0 && (
                    <p className="helper">{t('qualify.skipped', { n: result.skipped })}</p>
                  )}
                  {result.declined.length > 0 && (
                    <details className="qdeclined">
                      <summary>{t('qualify.declined', { n: result.declined.length })}</summary>
                      <div className="qdeclist">
                        {result.declined.map((d) => (
                          <div key={d.carrier_id} className="qdec">
                            <b>{d.name}</b>
                            <span>{d.reasons.map((r) => reasonLabel(r, t)).join(' · ')}</span>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </>
              )}
              <p className="helper qdisclaimer">{t('qualify.disclaimer')}</p>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

// ---------- Carrier guide (view for all users, edit for owner/admin) ----------

function CarrierGuide({ canManage, onRulesChanged }: { canManage: boolean; onRulesChanged: () => void }) {
  const { t } = useI18n();
  const [carriers, setCarriers] = useState<Carrier[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [editing, setEditing] = useState<Carrier | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const r = await api.carriers();
      setCarriers(r.carriers);
      setLoadError(false);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function remove(c: Carrier) {
    if (!window.confirm(t('carriers.deleteConfirm'))) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteCarrier(c.id);
      await load();
      onRulesChanged();
    } catch {
      setError(t('carriers.error'));
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <CarrierForm
        key={editing === 'new' ? 'new' : editing.id}
        initial={editing === 'new' ? null : editing}
        onCancel={() => setEditing(null)}
        onSaved={async () => {
          setEditing(null);
          await load();
          onRulesChanged();
        }}
      />
    );
  }

  return (
    <div className="carrierguide">
      <p className="helper">{t('carriers.hint')}</p>
      {error && <div className="form-error" role="alert">{error}</div>}
      {!canManage && <p className="helper">{t('carriers.readOnly')}</p>}
      {loadError && <div className="form-error">{t('carriers.loadError')}</div>}
      {loading ? (
        <div className="state-box">…</div>
      ) : (
        <>
          <div className="carrierlist">
            {carriers.map((c) => (
              <div key={c.id} className="carrieritem">
                <div className="carrieritem-main">
                  <b>{c.name}</b>
                  {c.plan && <span className="qplan">{c.plan}</span>}
                  <small className="muted">
                    {t('carriers.ages')}: {c.min_age}–{c.max_age} · {money(c.min_coverage)}–{c.max_coverage > 0 ? money(c.max_coverage) : t('carriers.noLimit')}
                    {c.senior_age != null && c.senior_max_coverage != null
                      ? ` · ${t('carriers.seniorShort', { age: c.senior_age, max: money(c.senior_max_coverage) })}`
                      : ''}
                    {' · '}
                    {t(`carriers.tobacco.${c.tobacco}`)}
                    {c.excluded_states.length > 0 ? ` · ${t('carriers.excludedShort')}: ${c.excluded_states.join(', ')}` : ''}
                  </small>
                  <small className="muted">
                    {c.products.map((p) => t(`product.${p}`)).join(', ')}
                  </small>
                  {c.age_bands.length > 0 && (
                    <small className="muted">
                      {t('carriers.ageBandsShort')}:{' '}
                      {c.age_bands
                        .map((b) => t('carriers.ageBandShort', { min: b.min_age, max: b.max_age, maxCov: money(b.max_coverage) }))
                        .join(' · ')}
                    </small>
                  )}
                  {c.build_chart.length > 0 && (
                    <small className="muted">{t('carriers.buildChartShort', { n: c.build_chart.length })}</small>
                  )}
                  {c.requirements.length > 0 && (
                    <small className="muted">
                      {t('carriers.requirementsShort')}: {c.requirements.map((r) => t(`carriers.req.${r}`)).join(' · ')}
                    </small>
                  )}
                  <small className="muted">
                    {c.rates.length > 0 ? t('carriers.ratesShort', { n: c.rates.length }) : t('carriers.ratesNone')}
                  </small>
                  <small className="muted">
                    {c.source_checked_at
                      ? t('qualify.guideChecked', { date: c.source_checked_at })
                      : t('qualify.guideNotChecked')}
                  </small>
                </div>
                <div className="carrieritem-side">
                  <span className={`badge ${c.underwriting === 'guaranteed' ? 'b-contact' : 'b-nurture'}`}>
                    {t(`carriers.underwriting.${c.underwriting}`)}
                  </span>
                  {c.eapp_url && /^https?:\/\//i.test(c.eapp_url) && (
                    <a className="linkbtn" href={c.eapp_url} target="_blank" rel="noopener noreferrer">
                      {t('qualify.openApp')}
                    </a>
                  )}
                  {canManage && (
                    <div className="carrieritem-actions">
                      <button type="button" className="linkbtn" onClick={() => setEditing(c)}>{t('carriers.edit')}</button>
                      <button type="button" className="linkbtn dangerlink" onClick={() => void remove(c)} disabled={busy}>
                        {t('carriers.delete')}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
          {canManage && (
            <button type="button" className="btn primary sm" onClick={() => setEditing('new')}>
              + {t('carriers.add')}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function carrierToForm(c: Carrier | null) {
  // Older guides used one senior limit. Show it as an age band so an edit keeps it.
  const seededBands =
    (c?.age_bands?.length ?? 0) > 0
      ? c!.age_bands
      : c?.senior_age != null && c.senior_max_coverage != null
        ? [{ min_age: c.senior_age, max_age: c.max_age, max_coverage: c.senior_max_coverage }]
        : [];
  return {
    name: c?.name ?? '',
    plan: c?.plan ?? '',
    underwriting: c?.underwriting ?? ('simplified' as 'simplified' | 'guaranteed' | 'full'),
    products: new Set<string>(c?.products ?? ['final_expense']),
    requirements: new Set<string>(c?.requirements ?? []),
    minAge: String(c?.min_age ?? 45),
    maxAge: String(c?.max_age ?? 85),
    minCov: String(c?.min_coverage ?? 5000),
    maxCov: String(c?.max_coverage ?? 25000),
    tobacco: c?.tobacco ?? ('accepted' as 'accepted' | 'declined'),
    excluded: (c?.excluded_states ?? []).join(', '),
    maxBmi: c?.max_bmi != null ? String(c.max_bmi) : '',
    notes: c?.notes ?? '',
    rules: { ...(c?.rules ?? {}) } as Record<string, 'review' | 'decline'>,
    sourceDate: c?.source_checked_at ?? '',
    eappUrl: c?.eapp_url ?? '',
    ageBands: seededBands.map((b) => ({ minAge: String(b.min_age), maxAge: String(b.max_age), maxCov: String(b.max_coverage) })),
    buildChart: (c?.build_chart ?? []).map((p) => ({
      ft: String(Math.floor(p.height_in / 12)),
      inch: String(p.height_in % 12),
      maxWeight: String(p.max_weight),
    })),
    rates: (c?.rates ?? []).map((r) => ({
      product: r.product,
      ageMin: String(r.age_min),
      ageMax: String(r.age_max),
      gender: r.gender,
      tobacco: r.tobacco,
      face: String(r.face_amount),
      premium: String(r.monthly_premium),
    })),
  };
}

type RateRowForm = {
  product: string;
  ageMin: string;
  ageMax: string;
  gender: 'any' | 'male' | 'female';
  tobacco: 'any' | 'no' | 'yes' | 'quit';
  face: string;
  premium: string;
};

function emptyRateRow(defaultProduct: string): RateRowForm {
  return { product: defaultProduct, ageMin: '', ageMax: '', gender: 'any', tobacco: 'any', face: '', premium: '' };
}

function CarrierForm({
  initial,
  onCancel,
  onSaved,
}: {
  initial: Carrier | null;
  onCancel: () => void;
  onSaved: (c: Carrier) => void;
}) {
  const { t } = useI18n();
  const init = carrierToForm(initial);
  const [name, setName] = useState(init.name);
  const [plan, setPlan] = useState(init.plan);
  const [underwriting, setUnderwriting] = useState<'simplified' | 'guaranteed' | 'full'>(init.underwriting);
  const [products, setProducts] = useState<Set<string>>(init.products);
  const [requirements, setRequirements] = useState<Set<string>>(init.requirements);
  const [minAge, setMinAge] = useState(init.minAge);
  const [maxAge, setMaxAge] = useState(init.maxAge);
  const [minCov, setMinCov] = useState(init.minCov);
  const [maxCov, setMaxCov] = useState(init.maxCov);
  const [sourceDate, setSourceDate] = useState(init.sourceDate);
  const [eappUrl, setEappUrl] = useState(init.eappUrl);
  const [ageBands, setAgeBands] = useState(init.ageBands);
  const [buildChart, setBuildChart] = useState(init.buildChart);
  const [rates, setRates] = useState<RateRowForm[]>(init.rates);
  const [tobacco, setTobacco] = useState<'accepted' | 'declined'>(init.tobacco);
  const [excluded, setExcluded] = useState(init.excluded);
  const [maxBmi, setMaxBmi] = useState(init.maxBmi);
  const [notes, setNotes] = useState(init.notes);
  const [rules, setRules] = useState<Record<string, 'review' | 'decline'>>(init.rules);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function numOrNull(v: string): number | null {
    if (v.trim() === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function toggleProduct(p: string) {
    setProducts((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  }

  function toggleRequirement(r: string) {
    setRequirements((prev) => {
      const next = new Set(prev);
      if (next.has(r)) next.delete(r);
      else next.add(r);
      return next;
    });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const minA = Number(minAge);
    const maxA = Number(maxAge);
    if (!name.trim() || products.size === 0 || !Number.isInteger(minA) || !Number.isInteger(maxA)) {
      setError(t('carriers.error'));
      return;
    }
    // Age bands: skip fully blank rows; each filled row needs a valid range and a top coverage.
    const bands: { min_age: number; max_age: number; max_coverage: number }[] = [];
    for (const b of ageBands) {
      if (!b.minAge.trim() && !b.maxAge.trim() && !b.maxCov.trim()) continue;
      const bMin = Number(b.minAge);
      const bMax = Number(b.maxAge);
      const bCov = Number(b.maxCov);
      if (
        b.minAge.trim() === '' || b.maxAge.trim() === '' || b.maxCov.trim() === ''
        || !Number.isInteger(bMin) || !Number.isInteger(bMax) || bMin < 0 || bMax > 120 || bMax < bMin
        || !Number.isFinite(bCov) || bCov < 0
      ) {
        setError(t('carriers.error'));
        return;
      }
      bands.push({ min_age: bMin, max_age: bMax, max_coverage: Math.round(bCov) });
    }
    // Height and weight chart: skip fully blank rows; each filled row needs a height and a top weight.
    const chart: { height_in: number; max_weight: number }[] = [];
    for (const p of buildChart) {
      if (!p.ft.trim() && !p.inch.trim() && !p.maxWeight.trim()) continue;
      const ft = Number(p.ft);
      const inch = p.inch.trim() === '' ? 0 : Number(p.inch);
      const wt = Number(p.maxWeight);
      if (
        p.ft.trim() === '' || p.maxWeight.trim() === ''
        || !Number.isInteger(ft) || ft < 3 || ft > 8 || !Number.isInteger(inch) || inch < 0 || inch > 11
        || !Number.isFinite(wt) || wt < 50 || wt > 1000
      ) {
        setError(t('carriers.error'));
        return;
      }
      chart.push({ height_in: ft * 12 + inch, max_weight: Math.round(wt) });
    }
    // Rate table: skip fully blank rows; each filled row needs product, age range, face amount and premium.
    const rateRows: RateRow[] = [];
    for (const r of rates) {
      if (!r.ageMin.trim() && !r.ageMax.trim() && !r.face.trim() && !r.premium.trim()) continue;
      const aMin = Number(r.ageMin);
      const aMax = Number(r.ageMax);
      const face = Number(r.face);
      const prem = Number(r.premium);
      if (
        r.ageMin.trim() === '' || r.ageMax.trim() === '' || r.face.trim() === '' || r.premium.trim() === ''
        || !Number.isInteger(aMin) || !Number.isInteger(aMax) || aMin < 0 || aMax > 120 || aMax < aMin
        || !Number.isFinite(face) || face <= 0 || face > 10000000
        || !Number.isFinite(prem) || prem <= 0 || prem > 100000
      ) {
        setError(t('carriers.error'));
        return;
      }
      rateRows.push({
        product: r.product,
        age_min: aMin,
        age_max: aMax,
        gender: r.gender,
        tobacco: r.tobacco,
        face_amount: Math.round(face),
        monthly_premium: Math.round(prem * 100) / 100,
      });
    }
    const payload: CarrierPayload = {
      name: name.trim(),
      plan: plan.trim() || null,
      underwriting,
      products: Array.from(products),
      min_age: minA,
      max_age: maxA,
      min_coverage: Math.max(0, Math.round(Number(minCov) || 0)),
      max_coverage: Math.max(0, Math.round(Number(maxCov) || 0)),
      senior_age: null,
      senior_max_coverage: null,
      age_bands: bands,
      build_chart: chart,
      rates: rateRows,
      source_checked_at: sourceDate.trim() || null,
      eapp_url: eappUrl.trim() || null,
      requirements: Array.from(requirements),
      tobacco,
      excluded_states: excluded
        .split(/[,\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z]{2}$/.test(s)),
      max_bmi: numOrNull(maxBmi),
      rules: underwriting === 'guaranteed' ? {} : rules,
      notes: notes.trim() || null,
    };
    setBusy(true);
    try {
      const r = initial ? await api.updateCarrier(initial.id, payload) : await api.addCarrier(payload);
      onSaved(r.carrier);
    } catch {
      setError(t('carriers.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="carrierform" onSubmit={save}>
      <div className="qualify-results-head">
        <h3>{initial ? t('carriers.editTitle', { name: initial.name }) : t('carriers.addTitle')}</h3>
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="qgrid">
        <div className="field">
          <label htmlFor="c-name">{t('carriers.name')} *</label>
          <input id="c-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        </div>
        <div className="field">
          <label htmlFor="c-plan">{t('carriers.plan')}</label>
          <input id="c-plan" value={plan} onChange={(e) => setPlan(e.target.value)} maxLength={160} placeholder={t('carriers.planPh')} />
        </div>
        <div className="field">
          <label htmlFor="c-uw">{t('carriers.underwriting')}</label>
          <select id="c-uw" value={underwriting} onChange={(e) => setUnderwriting(e.target.value as 'simplified' | 'guaranteed' | 'full')}>
            <option value="simplified">{t('carriers.underwriting.simplified')}</option>
            <option value="guaranteed">{t('carriers.underwriting.guaranteed')}</option>
            <option value="full">{t('carriers.underwriting.full')}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="c-min-age">{t('carriers.minAge')}</label>
          <input id="c-min-age" type="number" min={0} max={120} value={minAge} onChange={(e) => setMinAge(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="c-max-age">{t('carriers.maxAge')}</label>
          <input id="c-max-age" type="number" min={0} max={120} value={maxAge} onChange={(e) => setMaxAge(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="c-min-cov">{t('carriers.coverageMin')}</label>
          <input id="c-min-cov" type="number" min={0} value={minCov} onChange={(e) => setMinCov(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="c-max-cov">{t('carriers.saveCoverageMax')}</label>
          <input id="c-max-cov" type="number" min={0} value={maxCov} onChange={(e) => setMaxCov(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="c-source-date">{t('carriers.sourceDate')}</label>
          <input
            id="c-source-date"
            type="date"
            value={sourceDate}
            onChange={(e) => setSourceDate(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="c-eapp">{t('carriers.eappUrl')}</label>
          <input
            id="c-eapp"
            type="url"
            maxLength={500}
            value={eappUrl}
            onChange={(e) => setEappUrl(e.target.value)}
            placeholder={t('carriers.eappUrlPh')}
          />
        </div>
        <div className="field">
          <label htmlFor="c-tobacco">{t('carriers.tobacco')}</label>
          <select id="c-tobacco" value={tobacco} onChange={(e) => setTobacco(e.target.value as 'accepted' | 'declined')}>
            <option value="accepted">{t('carriers.tobacco.accepted')}</option>
            <option value="declined">{t('carriers.tobacco.declined')}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="c-bmi">{t('carriers.bmi')}</label>
          <input id="c-bmi" type="number" min={0} max={100} step="0.1" value={maxBmi} onChange={(e) => setMaxBmi(e.target.value)} placeholder={t('carriers.bmiPh')} />
        </div>
        <div className="field">
          <label htmlFor="c-excluded">{t('carriers.excluded')}</label>
          <input id="c-excluded" value={excluded} onChange={(e) => setExcluded(e.target.value)} placeholder={t('carriers.excludedPh')} />
        </div>
      </div>
      <div className="field">
        <span>{t('carriers.ageBands')}</span>
        <p className="helper">{t('carriers.ageBandsHint')}</p>
        {ageBands.map((b, i) => (
          <div key={i} className="qband-row">
            <input
              type="number"
              min={0}
              max={120}
              aria-label={t('carriers.ageBandFrom')}
              placeholder={t('carriers.ageBandFrom')}
              value={b.minAge}
              onChange={(e) => setAgeBands((prev) => prev.map((row, idx) => (idx === i ? { ...row, minAge: e.target.value } : row)))}
            />
            <input
              type="number"
              min={0}
              max={120}
              aria-label={t('carriers.ageBandTo')}
              placeholder={t('carriers.ageBandTo')}
              value={b.maxAge}
              onChange={(e) => setAgeBands((prev) => prev.map((row, idx) => (idx === i ? { ...row, maxAge: e.target.value } : row)))}
            />
            <input
              type="number"
              min={0}
              aria-label={t('carriers.ageBandMax')}
              placeholder={t('carriers.ageBandMax')}
              value={b.maxCov}
              onChange={(e) => setAgeBands((prev) => prev.map((row, idx) => (idx === i ? { ...row, maxCov: e.target.value } : row)))}
            />
            <button type="button" className="linkbtn dangerlink" onClick={() => setAgeBands((prev) => prev.filter((_, idx) => idx !== i))}>
              {t('carriers.remove')}
            </button>
          </div>
        ))}
        <button type="button" className="btn sm" onClick={() => setAgeBands((prev) => [...prev, { minAge: '', maxAge: '', maxCov: '' }])}>
          {t('carriers.ageBandAdd')}
        </button>
      </div>
      <div className="field">
        <span>{t('carriers.buildChart')}</span>
        <p className="helper">{t('carriers.buildChartHint')}</p>
        {buildChart.map((p, i) => (
          <div key={i} className="qband-row">
            <input
              type="number"
              min={3}
              max={8}
              aria-label={t('carriers.buildFt')}
              placeholder={t('carriers.buildFt')}
              value={p.ft}
              onChange={(e) => setBuildChart((prev) => prev.map((row, idx) => (idx === i ? { ...row, ft: e.target.value } : row)))}
            />
            <input
              type="number"
              min={0}
              max={11}
              aria-label={t('carriers.buildIn')}
              placeholder={t('carriers.buildIn')}
              value={p.inch}
              onChange={(e) => setBuildChart((prev) => prev.map((row, idx) => (idx === i ? { ...row, inch: e.target.value } : row)))}
            />
            <input
              type="number"
              min={50}
              max={1000}
              aria-label={t('carriers.buildMaxWeight')}
              placeholder={t('carriers.buildMaxWeight')}
              value={p.maxWeight}
              onChange={(e) => setBuildChart((prev) => prev.map((row, idx) => (idx === i ? { ...row, maxWeight: e.target.value } : row)))}
            />
            <button type="button" className="linkbtn dangerlink" onClick={() => setBuildChart((prev) => prev.filter((_, idx) => idx !== i))}>
              {t('carriers.remove')}
            </button>
          </div>
        ))}
        <button type="button" className="btn sm" onClick={() => setBuildChart((prev) => [...prev, { ft: '', inch: '', maxWeight: '' }])}>
          {t('carriers.buildChartAdd')}
        </button>
      </div>
      <div className="field">
        <span>{t('carriers.rates')}</span>
        <p className="helper">{t('carriers.ratesHint')}</p>
        {rates.map((r, i) => (
          <div key={i} className="qband-row qrate-row">
            <select
              aria-label={t('carriers.rateProduct')}
              value={r.product}
              onChange={(e) => setRates((prev) => prev.map((row, idx) => (idx === i ? { ...row, product: e.target.value } : row)))}
            >
              {PRODUCTS.map((p) => (
                <option key={p} value={p}>{t(`product.${p}`)}</option>
              ))}
            </select>
            <input
              type="number"
              min={0}
              max={120}
              aria-label={t('carriers.rateAgeFrom')}
              placeholder={t('carriers.rateAgeFrom')}
              value={r.ageMin}
              onChange={(e) => setRates((prev) => prev.map((row, idx) => (idx === i ? { ...row, ageMin: e.target.value } : row)))}
            />
            <input
              type="number"
              min={0}
              max={120}
              aria-label={t('carriers.rateAgeTo')}
              placeholder={t('carriers.rateAgeTo')}
              value={r.ageMax}
              onChange={(e) => setRates((prev) => prev.map((row, idx) => (idx === i ? { ...row, ageMax: e.target.value } : row)))}
            />
            <select
              aria-label={t('carriers.rateGender')}
              value={r.gender}
              onChange={(e) => setRates((prev) => prev.map((row, idx) => (idx === i ? { ...row, gender: e.target.value as RateRowForm['gender'] } : row)))}
            >
              <option value="any">{t('carriers.rateAny')}</option>
              <option value="male">{t('qualify.gender.male')}</option>
              <option value="female">{t('qualify.gender.female')}</option>
            </select>
            <select
              aria-label={t('carriers.rateTobacco')}
              value={r.tobacco}
              onChange={(e) => setRates((prev) => prev.map((row, idx) => (idx === i ? { ...row, tobacco: e.target.value as RateRowForm['tobacco'] } : row)))}
            >
              <option value="any">{t('carriers.rateAny')}</option>
              <option value="no">{t('qualify.tobacco.no')}</option>
              <option value="yes">{t('qualify.tobacco.yes')}</option>
              <option value="quit">{t('qualify.tobacco.quit')}</option>
            </select>
            <input
              type="number"
              min={0}
              aria-label={t('carriers.rateFace')}
              placeholder={t('carriers.rateFace')}
              value={r.face}
              onChange={(e) => setRates((prev) => prev.map((row, idx) => (idx === i ? { ...row, face: e.target.value } : row)))}
            />
            <input
              type="number"
              min={0}
              step="0.01"
              aria-label={t('carriers.ratePremium')}
              placeholder={t('carriers.ratePremium')}
              value={r.premium}
              onChange={(e) => setRates((prev) => prev.map((row, idx) => (idx === i ? { ...row, premium: e.target.value } : row)))}
            />
            <button type="button" className="linkbtn dangerlink" onClick={() => setRates((prev) => prev.filter((_, idx) => idx !== i))}>
              {t('carriers.remove')}
            </button>
          </div>
        ))}
        <button type="button" className="btn sm" onClick={() => setRates((prev) => [...prev, emptyRateRow(Array.from(products)[0] ?? 'final_expense')])}>
          {t('carriers.ratesAdd')}
        </button>
      </div>
      <div className="field">
        <span>{t('carriers.products')} *</span>
        <p className="helper">{t('carriers.productsHint')}</p>
        <div className="chips">
          {PRODUCTS.map((p) => (
            <button
              key={p}
              type="button"
              className={`chip${products.has(p) ? ' on' : ''}`}
              aria-pressed={products.has(p)}
              onClick={() => toggleProduct(p)}
            >
              {t(`product.${p}`)}
            </button>
          ))}
        </div>
      </div>
      {underwriting !== 'guaranteed' && (
        <div className="field">
          <span>{t('carriers.requirements')}</span>
          <p className="helper">{t('carriers.requirementsHint')}</p>
          <div className="chips">
            {CARRIER_REQUIREMENTS.map((r) => (
              <button
                key={r}
                type="button"
                className={`chip${requirements.has(r) ? ' on' : ''}`}
                aria-pressed={requirements.has(r)}
                onClick={() => toggleRequirement(r)}
              >
                {t(`carriers.req.${r}`)}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="field">
        <label htmlFor="c-notes">{t('carriers.notes')}</label>
        <textarea id="c-notes" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('carriers.notesPh')} />
      </div>
      {underwriting !== 'guaranteed' ? (
        <details className="carrier-rules">
          <summary>{t('carriers.rules')}</summary>
          <p className="helper">{t('carriers.rulesHint')}</p>
          <div className="rulegrid">
            {ALL_CONDITIONS.map((c) => (
              <label key={c} className="rulerow">
                <span>{t(`qualify.cond.${c}`)}</span>
                <select
                  value={rules[c] ?? ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    setRules((prev) => {
                      const next = { ...prev };
                      if (v === 'review' || v === 'decline') next[c] = v;
                      else delete next[c];
                      return next;
                    });
                  }}
                >
                  <option value="">{t('carriers.rule.ok')}</option>
                  <option value="review">{t('carriers.rule.review')}</option>
                  <option value="decline">{t('carriers.rule.decline')}</option>
                </select>
              </label>
            ))}
          </div>
        </details>
      ) : (
        <p className="helper">{t('carriers.guaranteedNoRules')}</p>
      )}
      <div className="scriptactions">
        <button type="submit" className="btn primary sm" disabled={busy}>
          {busy ? t('carriers.saving') : t('carriers.save')}
        </button>
        <button type="button" className="btn sm" onClick={onCancel} disabled={busy}>{t('carriers.cancel')}</button>
      </div>
    </form>
  );
}
