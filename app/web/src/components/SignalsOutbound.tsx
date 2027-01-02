import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  api,
  ApiError,
  type EmailOverview,
  type SignalEvent,
  type SignalOutreachStepInput,
  type SignalSource,
  type SignalSourceConfig,
  type SignalsOverview,
} from '../api';
import { useI18n } from '../i18nContext';
import { EmptyState } from './EmptyState';

// Signals & Outbound (Business Protection, phase 0).
// Every source is off until the owner turns it on. Outreach sequences are approved
// by a user before step 1 is queued for the email worker.

function listText(arr: string[]): string {
  return arr.join(', ');
}

function parseList(value: string, upper: boolean): string[] {
  const seen = new Set<string>();
  for (const part of value.split(/[,;\n]+/)) {
    const s = part.trim();
    if (!s) continue;
    seen.add(upper ? s.toUpperCase() : s);
  }
  return Array.from(seen);
}

function fmtWhen(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

function errorCode(e: unknown): string {
  return (e as { code?: string } | null)?.code ?? '';
}

function SourceCard({
  source,
  onChanged,
  onRemoved,
  onError,
}: {
  source: SignalSource;
  onChanged: (source: SignalSource) => void;
  onRemoved: (key: string) => void;
  onError: (messageKey: string) => void;
}) {
  const { t } = useI18n();
  const [cities, setCities] = useState(listText(source.config.cities));
  const [zips, setZips] = useState(listText(source.config.zips));
  const [occupations, setOccupations] = useState(listText(source.config.occupation_codes));
  const [includeNew, setIncludeNew] = useState(source.config.include_new_license);
  const [newDays, setNewDays] = useState(String(source.config.new_license_days));
  const [includeLong, setIncludeLong] = useState(source.config.include_long_tenure);
  const [minYears, setMinYears] = useState(String(source.config.min_years_open));
  const [autoCreate, setAutoCreate] = useState(source.config.auto_create_business);
  const [maxRecords, setMaxRecords] = useState(String(source.config.max_businesses_per_run));
  const [loanMin, setLoanMin] = useState(String(source.config.loan_min_amount ?? 0));
  const [loanMax, setLoanMax] = useState(String(source.config.loan_max_amount ?? 0));
  const [jobBoards, setJobBoards] = useState(listText(source.config.job_boards ?? []));
  const [busy, setBusy] = useState<string | null>(null);
  const isLoan = source.kind === 'sba';
  const isJobs = source.kind === 'jobs';
  const isNews = source.kind === 'news';

  useEffect(() => {
    setCities(listText(source.config.cities));
    setZips(listText(source.config.zips));
    setOccupations(listText(source.config.occupation_codes));
    setIncludeNew(source.config.include_new_license);
    setNewDays(String(source.config.new_license_days));
    setIncludeLong(source.config.include_long_tenure);
    setMinYears(String(source.config.min_years_open));
    setAutoCreate(source.config.auto_create_business);
    setMaxRecords(String(source.config.max_businesses_per_run));
    setLoanMin(String(source.config.loan_min_amount ?? 0));
    setLoanMax(String(source.config.loan_max_amount ?? 0));
    setJobBoards(listText(source.config.job_boards ?? []));
  }, [source.updated_at]);

  async function save(nextEnabled?: boolean) {
    setBusy(nextEnabled === undefined ? 'save' : 'toggle');
    onError('');
    try {
      const config: Partial<SignalSourceConfig> = {
        cities: parseList(cities, true),
        zips: parseList(zips, false),
        occupation_codes: parseList(occupations, true),
        include_new_license: includeNew,
        new_license_days: Number(newDays),
        include_long_tenure: includeLong,
        min_years_open: Number(minYears),
        auto_create_business: autoCreate,
        max_businesses_per_run: Number(maxRecords),
        loan_min_amount: Number(loanMin),
        loan_max_amount: Number(loanMax),
        job_boards: parseList(jobBoards, false),
      };
      const payload: { enabled?: boolean; config: Partial<SignalSourceConfig> } = { config };
      if (nextEnabled !== undefined) payload.enabled = nextEnabled;
      const r = await api.updateSignalSource(source.key, payload);
      onChanged(r.source);
    } catch (e) {
      onError(errorCode(e) === 'signal_filter_required' ? 'sig.filterRequired' : 'sig.saveError');
    } finally {
      setBusy(null);
    }
  }

  async function runNow() {
    setBusy('run');
    onError('');
    try {
      const r = await api.runSignalSource(source.key);
      onChanged(r.source);
    } catch (e) {
      onError(errorCode(e) === 'source_disabled' ? 'sig.filterRequired' : 'sig.runError');
    } finally {
      setBusy(null);
    }
  }

  async function removeSource() {
    if (!window.confirm(t('sig.removeConfirm', { state: source.state_name }))) return;
    setBusy('remove');
    onError('');
    try {
      await api.removeSignalSource(source.key);
      onRemoved(source.key);
    } catch {
      onError('sig.removeError');
    } finally {
      setBusy(null);
    }
  }

  const statusLabel = source.pending
    ? t('sig.queued')
    : source.last_status
      ? t(`sig.status.${source.last_status}`)
      : t('sig.never');

  return (
    <div className="panel sig-card">
      <div className="sig-head">
        <div>
          <h3>{source.label}</h3>
          <p className="muted">{source.description}</p>
        </div>
        <span className={`sig-state${source.enabled ? ' on' : ''}`}>{source.enabled ? t('sig.on') : t('sig.off')}</span>
      </div>

      <div className="sig-meta">
        <span>{source.cadence === 'quarterly' ? t('sig.cadenceQuarterly') : t('sig.cadenceWeekly')}</span>
        <span>{t('sig.lastRun', { when: source.last_run_at ? fmtWhen(source.last_run_at) : t('sig.never') })}</span>
        <span>{t('sig.statusLine', { status: statusLabel })}</span>
      </div>
      {source.last_error && <div className="form-error" role="alert">{t('sig.lastError', { error: source.last_error })}</div>}

      <div className="sig-actions">
        <button
          type="button"
          className={`btn sm${source.enabled ? '' : ' primary'}`}
          onClick={() => void save(!source.enabled)}
          disabled={busy !== null}
        >
          {source.enabled ? t('sig.disable') : t('sig.enable')}
        </button>
        <button type="button" className="btn sm" onClick={() => void runNow()} disabled={busy !== null || !source.enabled}>
          {t('sig.runNow')}
        </button>
        <button type="button" className="btn sm" onClick={() => void save()} disabled={busy !== null}>
          {busy === 'save' ? t('sig.saving') : t('sig.save')}
        </button>
        <a className="sig-link" href={source.dataset_url} target="_blank" rel="noopener noreferrer">{t('sig.dataset')}</a>
        <button type="button" className="btn sm" onClick={() => void removeSource()} disabled={busy !== null}>
          {t('sig.removeState')}
        </button>
      </div>

      <div className="sig-form">
        <label className="sig-field">
          <span>{t('sig.cities')}</span>
          <input value={cities} onChange={(e) => setCities(e.target.value)} placeholder={t('sig.citiesPh')} />
        </label>
        <label className="sig-field">
          <span>{t('sig.zips')}</span>
          <input value={zips} onChange={(e) => setZips(e.target.value)} placeholder={t('sig.zipsPh')} />
        </label>
        {source.kind === 'license' && (
          <label className="sig-field">
            <span>{t('sig.occupations')}</span>
            <input value={occupations} onChange={(e) => setOccupations(e.target.value)} placeholder={t('sig.occupationsPh')} />
          </label>
        )}
        {isJobs && (
          <label className="sig-field" style={{ gridColumn: '1 / -1' }}>
            <span>{t('sig.jobBoards')}</span>
            <input value={jobBoards} onChange={(e) => setJobBoards(e.target.value)} placeholder={t('sig.jobBoardsPh')} />
          </label>
        )}
        <label className="sig-field">
          <span>{isLoan ? t('sig.loanDays') : isJobs ? t('sig.jobDays') : isNews ? t('sig.newsDays') : t('sig.newLicenseDays')}</span>
          <input type="number" min={1} max={isNews ? 14 : 365} value={newDays} onChange={(e) => setNewDays(e.target.value)} />
        </label>
        {isLoan ? (
          <>
            <label className="sig-field">
              <span>{t('sig.loanMin')}</span>
              <input type="number" min={0} max={100000000} value={loanMin} onChange={(e) => setLoanMin(e.target.value)} />
            </label>
            <label className="sig-field">
              <span>{t('sig.loanMax')}</span>
              <input type="number" min={0} max={100000000} value={loanMax} onChange={(e) => setLoanMax(e.target.value)} />
            </label>
          </>
        ) : source.kind === 'license' ? (
          <label className="sig-field">
            <span>{t('sig.minYears')}</span>
            <input type="number" min={1} max={80} value={minYears} onChange={(e) => setMinYears(e.target.value)} />
          </label>
        ) : null}
        <label className="sig-field">
          <span>{t('sig.maxBusinesses')}</span>
          <input type="number" min={1} max={200} value={maxRecords} onChange={(e) => setMaxRecords(e.target.value)} />
        </label>
        <label className="sig-check">
          <input type="checkbox" checked={includeNew} onChange={(e) => setIncludeNew(e.target.checked)} />
          <span>{isLoan ? t('sig.newLoans') : isJobs ? t('sig.newJobs') : isNews ? t('sig.newNews') : t('sig.newLicense')}</span>
        </label>
        {source.kind === 'license' && (
          <label className="sig-check">
            <input type="checkbox" checked={includeLong} onChange={(e) => setIncludeLong(e.target.checked)} />
            <span>{t('sig.longTenure')}</span>
          </label>
        )}
        <label className="sig-check">
          <input type="checkbox" checked={autoCreate} onChange={(e) => setAutoCreate(e.target.checked)} />
          <span>{t('sig.autoCreate')}</span>
        </label>
      </div>
    </div>
  );
}

const OUTREACH_ERRORS: Record<string, string> = {
  settings_required: 'sig.outreach.err.settings_required',
  mailbox_not_found: 'sig.outreach.err.mailbox_not_found',
  mailbox_paused: 'sig.outreach.err.mailbox_paused',
  invalid_email: 'sig.outreach.err.invalid_email',
  suppressed: 'sig.outreach.err.suppressed',
  already_queued: 'sig.outreach.err.already_queued',
  outreach_exists: 'sig.outreach.err.outreach_exists',
  signal_dismissed: 'sig.outreach.err.signal_dismissed',
  not_found: 'sig.outreach.err.not_found',
  validation_error: 'sig.outreach.err.generic',
};

function defaultOutreachSteps(
  event: SignalEvent,
  t: (key: string, vars?: Record<string, string | number>) => string,
): SignalOutreachStepInput[] {
  const reason = t(`sig.outreach.reason.${event.type}`);
  const raw = (key: string) => t(key).replace(/\{signal_reason\}/g, reason);
  return [1, 2, 3].map((n) => ({
    delay_days: n === 1 ? 0 : n === 2 ? 3 : 7,
    subject: raw(`sig.outreach.tpl.${n}.subject`),
    body: raw(`sig.outreach.tpl.${n}.body`),
  }));
}

function OutreachModal({
  event,
  onClose,
  onApproved,
}: {
  event: SignalEvent;
  onClose: () => void;
  onApproved: () => void;
}) {
  const { t } = useI18n();
  const [overview, setOverview] = useState<EmailOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [email, setEmail] = useState(event.email ?? '');
  const [name, setName] = useState(event.person_name ?? event.business_name ?? '');
  const [mailbox, setMailbox] = useState('');
  const [steps, setSteps] = useState<SignalOutreachStepInput[]>(() => defaultOutreachSteps(event, t));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancel = false;
    api
      .emailOverview()
      .then((res) => {
        if (cancel) return;
        setOverview(res);
        const list = res.mailboxes.filter((m) => m.role === 'sender');
        // Mailbox rotation: start each sequence from the sender with the most room left today.
        const progressBy = new Map(res.progress.map((p) => [p.mailbox_id, p]));
        const room = (m: (typeof list)[number]) => {
          if (m.paused) return -1;
          const p = progressBy.get(m.id);
          return p ? p.target_today - p.sent_today - p.queued_today : m.daily_limit;
        };
        const best = [...list].sort((a, b) => room(b) - room(a))[0] ?? list[0];
        setMailbox(best?.id ?? '');
      })
      .catch(() => {
        if (!cancel) setLoadError(t('sig.outreach.loadError'));
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [t]);

  const senders = overview?.mailboxes.filter((m) => m.role === 'sender') ?? [];
  const hasAddress = Boolean(overview?.settings.physical_address);
  const stepsValid = steps.length > 0 && steps.every((s) => s.subject.trim().length > 0 && s.body.trim().length >= 10 && s.delay_days >= 0);
  const canApprove = Boolean(overview && mailbox && hasAddress && senders.length > 0 && email.trim() && stepsValid);

  function updateStep(index: number, patch: Partial<SignalOutreachStepInput>) {
    setSteps((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  function addStep() {
    if (steps.length >= 5) return;
    setSteps((prev) => [...prev, {
      delay_days: 3,
      subject: t('sig.outreach.tpl.2.subject'),
      body: t('sig.outreach.tpl.2.body'),
    }]);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canApprove || busy) return;
    setBusy(true);
    setError('');
    try {
      await api.approveSignalOutreach(event.id, {
        mailbox_id: mailbox,
        recipient_email: email.trim(),
        recipient_name: name.trim() || undefined,
        steps: steps.map((s, i) => ({
          delay_days: i === 0 ? 0 : Math.max(0, Math.min(60, Math.round(Number(s.delay_days) || 0))),
          subject: s.subject.trim(),
          body: s.body.trim(),
        })),
      });
      onApproved();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      setError(t(OUTREACH_ERRORS[code] ?? 'sig.outreach.err.generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={t('sig.outreach.title', { name: event.business_name })} onClick={onClose}>
      <div className="modal" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{t('sig.outreach.title', { name: event.business_name })}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('sig.outreach.close')}>×</button>
        </div>
        {loading ? (
          <div className="modal-body">{t('sig.outreach.loading')}</div>
        ) : (
          <form className="outreach-form" onSubmit={submit}>
            <div className="modal-body">
              {loadError && <div className="form-error" role="alert">{loadError}</div>}
              {error && <div className="form-error" role="alert">{error}</div>}
              {overview && !hasAddress && <div className="form-error">{t('sig.outreach.needAddress')}</div>}
              {overview && senders.length === 0 && <div className="form-error">{t('sig.outreach.needSender')}</div>}
              <p className="helper" style={{ marginBottom: 12 }}>{t('sig.outreach.intro')}</p>
              <div className="outreach-grid">
                <label className="field">
                  <span>{t('sig.outreach.to')}</span>
                  <input type="email" required maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} />
                </label>
                <label className="field">
                  <span>{t('sig.outreach.name')}</span>
                  <input maxLength={160} value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="field">
                  <span>{t('sig.outreach.from')}</span>
                  <select value={mailbox} onChange={(e) => setMailbox(e.target.value)}>
                    <option value="">—</option>
                    {senders.map((m) => (
                      <option key={m.id} value={m.id} disabled={m.paused}>
                        {m.email_address}{m.paused ? ` (${t('email.paused')})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {steps.map((step, i) => (
                <div className="outreach-step" key={i}>
                  <div className="outreach-step-head">
                    <h3>{t('sig.outreach.step', { n: i + 1 })}</h3>
                    {steps.length > 1 && (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => setSteps((prev) => prev.filter((_, idx) => idx !== i))}
                      >
                        {t('sig.outreach.removeStep')}
                      </button>
                    )}
                  </div>
                  {i === 0 ? (
                    <p className="helper" style={{ marginBottom: 10 }}>{t('sig.outreach.delayFirst')}</p>
                  ) : (
                    <label className="field">
                      <span>{t('sig.outreach.delay')}</span>
                      <input
                        type="number"
                        min={0}
                        max={60}
                        value={step.delay_days}
                        onChange={(e) => updateStep(i, { delay_days: Number(e.target.value) })}
                      />
                    </label>
                  )}
                  <label className="field">
                    <span>{t('sig.outreach.subject')}</span>
                    <input
                      required
                      maxLength={200}
                      value={step.subject}
                      onChange={(e) => updateStep(i, { subject: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>{t('sig.outreach.body')}</span>
                    <textarea
                      rows={7}
                      required
                      minLength={10}
                      maxLength={5000}
                      value={step.body}
                      onChange={(e) => updateStep(i, { body: e.target.value })}
                    />
                  </label>
                </div>
              ))}
              {steps.length < 5 && (
                <button type="button" className="btn sm" style={{ marginTop: 10 }} onClick={addStep}>
                  {t('sig.outreach.addStep')}
                </button>
              )}
              <p className="helper" style={{ marginTop: 12 }}>{t('sig.outreach.vars')}</p>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn sm" onClick={onClose} disabled={busy}>{t('sig.outreach.close')}</button>
              <button type="submit" className="btn sm primary" disabled={busy || !canApprove}>
                {busy ? t('sig.outreach.approving') : t('sig.outreach.approve')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function EventRow({
  event,
  selected,
  onToggle,
  onOpenBusiness,
  onAddBusiness,
  onDismiss,
  onStartOutreach,
  onCancelOutreach,
  outreachBusy,
  busy,
}: {
  event: SignalEvent;
  selected: boolean;
  onToggle: (id: string) => void;
  onOpenBusiness?: (id: string) => void;
  onAddBusiness: (event: SignalEvent) => void;
  onDismiss: (event: SignalEvent, status: 'new' | 'dismissed') => void;
  onStartOutreach: (event: SignalEvent) => void;
  onCancelOutreach: (event: SignalEvent) => void;
  outreachBusy: boolean;
  busy: boolean;
}) {
  const { t } = useI18n();
  const loc = [event.address_line1, event.city, event.state, event.zip].filter(Boolean).join(', ');
  const license = (event.details.license_number as string | undefined) ?? null;
  const phone = event.phone || (event.details.phone as string | undefined) || null;
  const email = event.email || (event.details.email as string | undefined) || null;
  return (
    <div className={`panel sig-event${selected ? ' selected' : ''}`}>
      <div className="sig-event-top">
        <label className="sig-pick">
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onToggle(event.id)}
            aria-label={event.business_name}
          />
        </label>
        <div className="sig-event-main">
          <span className="sig-type">{t(`sig.event.${event.type}`)}</span>
          <h3>{event.business_name}</h3>
          <p className="muted">{loc || t('sig.noAddress')}</p>
        </div>
        <span className="sig-score" title={t('sig.scoreLabel')}>{event.score}</span>
      </div>
      <p className="sig-evidence">{event.evidence_text}</p>
      <div className="sig-event-meta">
        {license && <span>{t('sig.license', { n: license })}</span>}
        {event.person_name && <span>{t('sig.person', { name: event.person_name })}</span>}
        {phone && (
          <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} title={t('sig.contactFromFile')}>{phone}</a>
        )}
        {email && (
          <a href={`mailto:${email}`} title={t('sig.contactFromFile')}>{email}</a>
        )}
        <span>{t('sig.found', { when: fmtWhen(event.found_at) })}</span>
      </div>
      {event.outreach && (
        <div className={`sig-outreach st-${event.outreach.status}`}>
          <span>{t(`sig.outreach.status.${event.outreach.status}`)}</span>
          {event.outreach.total_steps > 0 && (
            <span>{t('sig.outreach.progress', { step: event.outreach.current_step, total: event.outreach.total_steps })}</span>
          )}
          {event.outreach.status === 'active' && event.outreach.next_run_at && (
            <span className="sig-outreach-next">{t('sig.outreach.next', { when: fmtWhen(event.outreach.next_run_at) })}</span>
          )}
        </div>
      )}
      <div className="sig-event-actions">
        <a className="btn sm" href={event.source_url} target="_blank" rel="noopener noreferrer">{t('sig.proof')}</a>
        {event.business_id && onOpenBusiness && (
          <button type="button" className="btn sm primary" onClick={() => onOpenBusiness(event.business_id!)}>
            {t('sig.openBusiness')}
          </button>
        )}
        {!event.business_id && (
          <button type="button" className="btn sm primary" onClick={() => onAddBusiness(event)} disabled={busy}>
            {t('sig.addBusiness')}
          </button>
        )}
        {event.outreach?.status === 'active' ? (
          <button type="button" className="btn sm" onClick={() => onCancelOutreach(event)} disabled={busy || outreachBusy}>
            {outreachBusy ? t('sig.outreach.canceling') : t('sig.outreach.cancel')}
          </button>
        ) : (
          <button type="button" className="btn sm" onClick={() => onStartOutreach(event)} disabled={busy || outreachBusy}>
            {t('sig.outreach.start')}
          </button>
        )}
        <button type="button" className="btn sm" onClick={() => onDismiss(event, 'dismissed')} disabled={busy}>
          {t('sig.dismiss')}
        </button>
      </div>
    </div>
  );
}

export function SignalsOutbound({ onOpenBusiness }: { onOpenBusiness?: (id: string) => void }) {
  const { t } = useI18n();
  const [data, setData] = useState<SignalsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [actionError, setActionError] = useState('');
  const [dismissBusy, setDismissBusy] = useState<string | null>(null);
  const [addBusy, setAddBusy] = useState<string | null>(null);
  const [addStateKey, setAddStateKey] = useState('');
  const [addingState, setAddingState] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMsg, setBulkMsg] = useState('');
  const [outreachEvent, setOutreachEvent] = useState<SignalEvent | null>(null);
  const [outreachBusy, setOutreachBusy] = useState<string | null>(null);
  const [outreachMsg, setOutreachMsg] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.signalsOverview();
      setData(r);
      setSelected(new Set());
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

  function replaceSource(next: SignalSource) {
    setData((prev) => (prev ? { ...prev, sources: prev.sources.map((s) => (s.key === next.key ? next : s)) } : prev));
  }

  function removeSource(key: string) {
    setData((prev) => (prev ? { ...prev, sources: prev.sources.filter((s) => s.key !== key) } : prev));
  }

  async function addState() {
    if (!data) return;
    const available = data.catalog.filter((c) => !data.sources.some((s) => s.key === c.key));
    const key = addStateKey && available.some((c) => c.key === addStateKey) ? addStateKey : (available[0]?.key ?? '');
    if (!key) return;
    setAddingState(true);
    setActionError('');
    try {
      const r = await api.addSignalSource(key);
      setData((prev) => (prev ? { ...prev, sources: [...prev.sources, r.source] } : prev));
      setAddStateKey('');
    } catch {
      setActionError('sig.addStateError');
    } finally {
      setAddingState(false);
    }
  }

  async function addToBusiness(event: SignalEvent) {
    setAddBusy(event.id);
    setActionError('');
    try {
      const r = await api.addSignalEventToBusiness(event.id);
      setData((prev) =>
        prev ? { ...prev, events: prev.events.map((e) => (e.id === event.id ? r.event : e)) } : prev,
      );
    } catch {
      setActionError(t('sig.addError'));
    } finally {
      setAddBusy(null);
    }
  }

  async function dismiss(event: SignalEvent) {
    setDismissBusy(event.id);
    setActionError('');
    try {
      await api.setSignalEventStatus(event.id, 'dismissed');
      setData((prev) =>
        prev
          ? {
              ...prev,
              events: prev.events.filter((e) => e.id !== event.id),
              counts: { ...prev.counts, new: Math.max(0, prev.counts.new - (event.status === 'new' ? 1 : 0)), dismissed: prev.counts.dismissed + 1 },
            }
          : prev,
      );
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(event.id);
        return next;
      });
    } catch {
      setActionError(t('sig.dismissError'));
    } finally {
      setDismissBusy(null);
    }
  }

  async function cancelOutreach(event: SignalEvent) {
    if (!event.outreach || outreachBusy) return;
    if (!window.confirm(t('sig.outreach.cancelConfirm'))) return;
    setOutreachBusy(event.id);
    setActionError('');
    setOutreachMsg('');
    try {
      await api.cancelSignalOutreach(event.outreach.id);
      await load();
      setOutreachMsg(t('sig.outreach.status.canceled'));
    } catch {
      setActionError(t('sig.outreach.cancelError'));
    } finally {
      setOutreachBusy(null);
    }
  }

  function outreachApproved() {
    setOutreachEvent(null);
    setActionError('');
    setOutreachMsg(t('sig.outreach.approved'));
    void load();
  }

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function bulkDismiss() {
    if (selected.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    setActionError('');
    setBulkMsg('');
    try {
      const r = await api.bulkDismissSignalEvents([...selected]);
      const done = new Set(r.updated);
      setData((prev) => {
        if (!prev) return prev;
        const removed = prev.events.filter((e) => done.has(e.id));
        return {
          ...prev,
          events: prev.events.filter((e) => !done.has(e.id)),
          counts: {
            ...prev.counts,
            new: Math.max(0, prev.counts.new - removed.filter((e) => e.status === 'new').length),
            dismissed: prev.counts.dismissed + r.updated.length,
          },
        };
      });
      setSelected(new Set());
      setBulkMsg(
        r.updated.length > 0
          ? t('sig.bulkDismissDone', { n: r.updated.length })
          : t('sig.bulkDismissNoChange'),
      );
    } catch {
      setBulkMsg(t('sig.bulkDismissError'));
    } finally {
      setBulkBusy(false);
    }
  }

  if (loading && !data) {
    return <div className="panel state-box">{t('sig.loading')}</div>;
  }
  if (error || !data) {
    return (
      <div className="panel panelpad">
        <div className="form-error" role="alert">{t('sig.loadError')}</div>
        <button type="button" className="btn sm" onClick={() => void load()}>{t('sig.refresh')}</button>
      </div>
    );
  }

  return (
    <div className="sig-wrap">
      <div className="panel panelpad sig-intro">
        <div>
          <h3>{t('sig.title')}</h3>
          <p className="sub">{t('sig.subtitle')}</p>
        </div>
        <button type="button" className="btn sm" onClick={() => void load()} disabled={loading}>
          {t('sig.refresh')}
        </button>
      </div>

      <div className={`panel panelpad sig-note${data.worker_configured ? ' ok' : ''}`}>
        {data.worker_configured ? t('sig.workerReady') : t('sig.workerMissing')}
      </div>

      {actionError && <div className="form-error" role="alert">{actionError}</div>}
      {outreachMsg && <div className="dialnotice" role="status">{outreachMsg}</div>}

      <h2 className="sig-h2">{t('sig.sources')}</h2>
      {(() => {
        const available = data.catalog.filter((c) => !data.sources.some((s) => s.key === c.key));
        const picked = addStateKey && available.some((c) => c.key === addStateKey) ? addStateKey : (available[0]?.key ?? '');
        return available.length > 0 ? (
          <div className="panel panelpad sig-add-state">
            <label className="sig-field">
              <span>{t('sig.statePick')}</span>
              <select value={picked} onChange={(e) => setAddStateKey(e.target.value)}>
                {available.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.state_name} — {c.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn sm primary" onClick={() => void addState()} disabled={addingState || !picked}>
              {addingState ? t('sig.addingState') : t('sig.addState')}
            </button>
          </div>
        ) : null;
      })()}
      {data.sources.length === 0 ? (
        <div className="panel state-box">{data.catalog.length > 0 ? t('sig.noStates') : t('sig.noSources')}</div>
      ) : (
        <div className="sig-sources">
          {data.sources.map((s) => (
            <SourceCard key={s.key} source={s} onChanged={replaceSource} onRemoved={removeSource} onError={setActionError} />
          ))}
        </div>
      )}

      <div className="sig-feed-head">
        <h2 className="sig-h2">
          {t('sig.feed')} <span className="sig-count">{t('sig.feedCount', { n: data.counts.new })}</span>
        </h2>
        {data.events.length > 0 && (
          <div className="sig-feed-tools">
            <label className="sig-check">
              <input
                type="checkbox"
                checked={data.events.every((e) => selected.has(e.id))}
                onChange={(e) => setSelected(e.target.checked ? new Set(data.events.map((ev) => ev.id)) : new Set())}
              />
              <span>{t('sig.selectAll')}</span>
            </label>
            {selected.size > 0 && (
              <>
                <span className="muted">{t('sig.selectedCount', { n: selected.size })}</span>
                <button type="button" className="btn sm" disabled={bulkBusy} onClick={() => void bulkDismiss()}>
                  {bulkBusy ? t('sig.bulkDismissing') : t('sig.bulkDismiss')}
                </button>
                <button type="button" className="btn sm" onClick={() => setSelected(new Set())}>
                  {t('sig.clearSelection')}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {bulkMsg && <div className="dialnotice" role="status">{bulkMsg}</div>}
      {data.events.length === 0 ? (
        <div className="panel panelpad">
          <EmptyState icon="building" title={t('sig.noSignalsTitle')} body={t('sig.noSignals')} />
        </div>
      ) : (
        <div className="sig-events">
          {data.events.map((e) => (
            <EventRow
              key={e.id}
              event={e}
              selected={selected.has(e.id)}
              onToggle={toggleSelect}
              onOpenBusiness={onOpenBusiness}
              onAddBusiness={(ev) => void addToBusiness(ev)}
              onDismiss={(ev) => void dismiss(ev)}
              onStartOutreach={(ev) => {
                setOutreachMsg('');
                setOutreachEvent(ev);
              }}
              onCancelOutreach={(ev) => void cancelOutreach(ev)}
              outreachBusy={outreachBusy === e.id}
              busy={dismissBusy === e.id || addBusy === e.id || bulkBusy || outreachBusy === e.id}
            />
          ))}
        </div>
      )}

      {outreachEvent && (
        <OutreachModal
          event={outreachEvent}
          onClose={() => setOutreachEvent(null)}
          onApproved={outreachApproved}
        />
      )}

      {data.runs.length > 0 && (
        <>
          <h2 className="sig-h2">{t('sig.runs')}</h2>
          <div className="panel sig-runs">
            {data.runs.map((r) => (
              <div key={r.id} className="sig-run">
                <span>{fmtWhen(r.started_at)}</span>
                <span>{t(`sig.status.${r.status}`)}</span>
                <span>{t('sig.runStats', { scanned: r.rows_scanned, signals: r.signals_new, records: r.businesses_created })}</span>
                {r.error && <span className="sig-run-error">{r.error}</span>}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
