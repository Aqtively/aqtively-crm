import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ApiError,
  api,
  type DashboardResponse,
  type LeadContactPayload,
  type LeadDetailResponse,
  type LeadListItem,
  type LeadReferral,
  type LeadScript,
  type MessageChannel,
} from '../api';
import { useI18n } from '../i18nContext';
import { NewLeadModal } from '../components/NewLeadModal';
import { ImportLeadsModal } from '../components/ImportLeadsModal';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { MessageComposerModal } from '../components/MessageComposerModal';
import { JdiSendModal } from '../components/JdiSendModal';
import { CarrierMatchApp } from '../components/CarrierMatchApp';
import { DIAL_PROVIDERS, LEAD_DIALED_EVENT, getDialProvider, prettyPhone, setDialProvider, type DialProvider } from '../dial';
import { callWindowOpen, localTimeLabel, useNow, type LeadSort } from '../callWindow';
import { DialButton } from '../components/DialButton';
import { EmailLeadModal } from '../components/EmailLeadModal';
import { LeadTasks } from '../components/LeadTasks';

const TABS = ['all', 'new', 'hot', 'followup', 'appointment', 'not_interested'] as const;
const STAGE_KEYS = [
  'new', 'contact_attempted', 'contacted', 'appointment_scheduled', 'appointment_completed',
  'needs_analysis', 'presentation', 'application_submitted', 'underwriting', 'approved',
  'issued', 'paid', 'lost', 'nurture',
];
const REF_ERRORS = ['already_a_lead', 'contact_required', 'invalid_phone', 'invalid_email'];
const SIDE_W_KEY = 'aqtively.record_side_w';
const SIDE_W_DEFAULT = 340;
const SIDE_W_MIN = 260;
const SIDE_W_MAX = 760;

function avatarClass(id: string): string {
  let sum = 0;
  for (let i = 0; i < id.length; i += 1) sum += id.charCodeAt(i);
  return `a${(sum % 5) + 1}`;
}

function initialsOf(first: string, last: string): string {
  return `${first[0] ?? ''}${last[0] ?? ''}`.toUpperCase();
}

function stageBadge(status: string): string {
  if (status === 'new') return 'b-new';
  if (status === 'contacted') return 'b-contact';
  if (status === 'appointment_scheduled' || status === 'appointment_completed') return 'b-appt';
  if (['approved', 'issued', 'paid'].includes(status)) return 'b-issued';
  if (['contact_attempted', 'nurture', 'needs_analysis', 'presentation'].includes(status)) return 'b-nurture';
  if (status === 'lost') return 'b-lost';
  return 'b-contact';
}

function scoreColor(score: number): string {
  if (score >= 75) return '#e0574a';
  if (score >= 60) return '#e59a1d';
  return '#2f9e6e';
}

function isoToLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function useDateFmt() {
  const { lang } = useI18n();
  const locale = lang === 'es' ? 'es-US' : 'en-US';
  return {
    fmtDate: (iso: string | null) =>
      iso ? new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(new Date(iso)) : '',
    fmtDateTime: (iso: string | null) =>
      iso
        ? new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(
            new Date(iso),
          )
        : '',
    fmtTime: (iso: string | null) =>
      iso ? new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : '',
  };
}

export function LeadsPage({
  query,
  role,
  canDeleteLeads,
  openLeadId,
  autoNew,
  autoImport,
  onOpenLead,
  onClearParam,
}: {
  query: string;
  role: string;
  canDeleteLeads?: boolean;
  openLeadId?: string | null;
  autoNew?: boolean;
  autoImport?: boolean;
  onOpenLead?: (id: string | null) => void;
  onClearParam?: (key: string) => void;
}) {
  const { t } = useI18n();
  const { fmtDate, fmtTime } = useDateFmt();
  const canDelete = role === 'owner' || role === 'admin' || Boolean(canDeleteLeads);
  const canBulkDelete = role === 'owner' || role === 'admin';
  const [leads, setLeads] = useState<LeadListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<string>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const openLead = (id: string | null) => {
    setOpenId(id);
    onOpenLead?.(id);
  };
  const [dash, setDash] = useState<DashboardResponse | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkChannel, setBulkChannel] = useState<MessageChannel | null>(null);
  const [jdiOpen, setJdiOpen] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkLang, setBulkLang] = useState<'en' | 'es'>('es');
  const [bulkLangBusy, setBulkLangBusy] = useState(false);
  const [bulkDismissBusy, setBulkDismissBusy] = useState(false);
  const [bulkLangMsg, setBulkLangMsg] = useState<string | null>(null);
  const [bulkLangErr, setBulkLangErr] = useState(false);
  const bulkLangTimerRef = useRef<number | null>(null);
  const [rowDelete, setRowDelete] = useState<{ id: string; name: string } | null>(null);
  const [dialer, setDialer] = useState<DialProvider>(() => getDialProvider());
  const [dialConfigured, setDialConfigured] = useState<boolean | null>(null);
  const [sort, setSort] = useState<LeadSort>('score');
  const [langFilter, setLangFilter] = useState<'all' | 'en' | 'es' | 'business'>('all');
  const [queue, setQueue] = useState({ active: false, paused: false, finished: false });
  const pendingAdvanceRef = useRef(false);
  const queueTimerRef = useRef<number | null>(null);
  const now = useNow();

  // A new search always returns to the lead list.
  useEffect(() => {
    if (query.trim()) setOpenId(null);
  }, [query]);

  // Deep link: #/leads?lead=<id> opens that lead record.
  useEffect(() => {
    setOpenId(openLeadId ?? null);
  }, [openLeadId]);

  // Quick actions can ask the page to open a modal once.
  useEffect(() => {
    if (autoNew) {
      setModalOpen(true);
      onClearParam?.('new');
    }
  }, [autoNew, onClearParam]);

  useEffect(() => {
    if (autoImport) {
      setImportOpen(true);
      onClearParam?.('import');
    }
  }, [autoImport, onClearParam]);

  // A new tab, search, sort or language filter starts a new selection and stops the dial queue.
  useEffect(() => {
    setSelected(new Set());
    pendingAdvanceRef.current = false;
    if (queueTimerRef.current !== null) {
      window.clearTimeout(queueTimerRef.current);
      queueTimerRef.current = null;
    }
    setQueue((q) => (q.active ? { active: false, paused: false, finished: false } : q));
  }, [tab, query, sort, langFilter]);

  // List + cards
  useEffect(() => {
    let cancel = false;
    setLoading(true);
    api
      .leads({
        tab,
        q: query,
        sort,
        language: langFilter === 'en' || langFilter === 'es' ? langFilter : undefined,
        business: langFilter === 'business' || undefined,
      })
      .then((r) => {
        if (cancel) return;
        setLeads(r.leads);
        setError(false);
        setSelected((prev) => {
          const ids = new Set(r.leads.map((l) => l.id));
          const next = new Set([...prev].filter((id) => ids.has(id)));
          return next.size === prev.size ? prev : next;
        });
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
  }, [tab, query, sort, langFilter, refresh]);

  useEffect(() => () => {
    if (queueTimerRef.current !== null) window.clearTimeout(queueTimerRef.current);
    if (bulkLangTimerRef.current !== null) window.clearTimeout(bulkLangTimerRef.current);
  }, []);

  // Check whether the server can place CRM calls. If My iPhone was saved but
  // Twilio is not set up, use Google Voice so click-to-dial still works.
  useEffect(() => {
    let cancel = false;
    api
      .dialSettings()
      .then((s) => {
        if (cancel) return;
        setDialConfigured(s.configured);
        if (!s.configured && getDialProvider() === 'my_iphone') {
          setDialer('google_voice');
          setDialProvider('google_voice');
        }
      })
      .catch(() => {
        if (!cancel) setDialConfigured(null);
      });
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    let cancel = false;
    api
      .dashboard()
      .then((d) => {
        if (!cancel) setDash(d);
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [refresh]);

  const productLabel = (key: string | null) => (key ? t(`product.${key}`) : '—');
  const sourceLabel = (key: string, fallback: string) => {
    const translated = t(`source.${key}`);
    return translated === `source.${key}` ? fallback : translated;
  };
  const nextStepText = (l: LeadListItem) => {
    if (l.next_step_label) return l.next_step_label;
    if (l.status === 'new' && !l.last_contacted_at) return t('leads.uncontacted');
    return t('leads.noNextStep');
  };

  const cards = useMemo(
    () => [
      { k: t('leads.card.total'), v: dash?.cards.total, d: t('leads.card.totalSub') },
      { k: t('leads.card.newToday'), v: dash?.cards.new_today, d: t('leads.card.newTodaySub') },
      { k: t('leads.card.notContacted'), v: dash?.cards.not_contacted, d: t('leads.card.notContactedSub') },
      { k: t('leads.card.appointments'), v: dash?.cards.appointments, d: t('leads.card.appointmentsSub') },
    ],
    [dash, t],
  );

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected((prev) => (prev.size === leads.length ? new Set() : new Set(leads.map((l) => l.id))));
  }

  async function applyBulkLanguage() {
    if (selected.size === 0) return;
    setBulkLangBusy(true);
    setBulkLangMsg(null);
    setBulkLangErr(false);
    const langLabel = t(bulkLang === 'es' ? 'language.es' : 'language.en');
    try {
      const r = await api.bulkUpdateLeadLanguage([...selected], bulkLang);
      setSelected(new Set());
      setRefresh((v) => v + 1);
      setBulkLangMsg(
        r.updated.length > 0
          ? t('leads.bulkLanguageDone').replace('{n}', String(r.updated.length)).replace('{lang}', langLabel)
          : t('leads.bulkLanguageNoChange').replace('{lang}', langLabel),
      );
    } catch {
      setBulkLangErr(true);
      setBulkLangMsg(t('leads.bulkLanguageError'));
    } finally {
      setBulkLangBusy(false);
      if (bulkLangTimerRef.current !== null) window.clearTimeout(bulkLangTimerRef.current);
      bulkLangTimerRef.current = window.setTimeout(() => setBulkLangMsg(null), 5000);
    }
  }

  async function applyBulkDismiss() {
    if (selected.size === 0) return;
    setBulkDismissBusy(true);
    setBulkLangMsg(null);
    setBulkLangErr(false);
    try {
      const r = await api.bulkDismissLeads([...selected]);
      setSelected(new Set());
      setRefresh((v) => v + 1);
      setBulkLangMsg(
        r.updated.length > 0
          ? t('leads.bulkDismissDone').replace('{n}', String(r.updated.length))
          : t('leads.bulkDismissNoChange'),
      );
    } catch {
      setBulkLangErr(true);
      setBulkLangMsg(t('leads.bulkDismissError'));
    } finally {
      setBulkDismissBusy(false);
      if (bulkLangTimerRef.current !== null) window.clearTimeout(bulkLangTimerRef.current);
      bulkLangTimerRef.current = window.setTimeout(() => setBulkLangMsg(null), 5000);
    }
  }

  const selectedLeads = leads.filter((l) => selected.has(l.id));

  // Dial queue: callable leads in the current tab, search, language filter and sort order.
  const callableLeads = useMemo(
    () => leads.filter((l) => Boolean(l.phone_e164) && !(l.do_not_contact || l.dnc) && !l.not_interested && callWindowOpen(l, now)),
    [leads, now],
  );
  const queueIndex = openId ? callableLeads.findIndex((l) => l.id === openId) : -1;
  const queueLead = queueIndex >= 0 ? callableLeads[queueIndex] : null;

  function cancelQueueTimer() {
    if (queueTimerRef.current !== null) {
      window.clearTimeout(queueTimerRef.current);
      queueTimerRef.current = null;
    }
  }

  function startQueue(startId?: string | null) {
    if (callableLeads.length === 0) return;
    const target = startId && callableLeads.some((l) => l.id === startId) ? startId : callableLeads[0].id;
    cancelQueueTimer();
    pendingAdvanceRef.current = false;
    setQueue({ active: true, paused: false, finished: false });
    openLead(target);
  }

  function moveToNextLead(fromId: string | null) {
    const idx = fromId ? callableLeads.findIndex((l) => l.id === fromId) : -1;
    const next = idx >= 0 ? callableLeads[idx + 1] : callableLeads[0];
    cancelQueueTimer();
    pendingAdvanceRef.current = false;
    if (!next) {
      setQueue((q) => ({ ...q, paused: false, finished: true }));
      return;
    }
    setQueue((q) => ({ ...q, finished: false }));
    openLead(next.id);
  }

  function pauseQueue() {
    cancelQueueTimer();
    setQueue((q) => ({ ...q, paused: true }));
  }

  function resumeQueue() {
    const shouldAdvance = pendingAdvanceRef.current;
    pendingAdvanceRef.current = false;
    cancelQueueTimer();
    setQueue((q) => ({ ...q, paused: false, finished: false }));
    if (!shouldAdvance) return;
    const idx = openId ? callableLeads.findIndex((l) => l.id === openId) : -1;
    const next = idx >= 0 ? callableLeads[idx + 1] : undefined;
    if (next) openLead(next.id);
    else setQueue((q) => ({ ...q, paused: false, finished: true }));
  }

  function stopQueue() {
    cancelQueueTimer();
    pendingAdvanceRef.current = false;
    setQueue({ active: false, paused: false, finished: false });
  }

  // After a call starts, jump to the next callable lead. Paused: wait for Resume.
  // The small delay lets the browser open the dial link before the page changes.
  useEffect(() => {
    function onDialed(ev: Event) {
      if (!queue.active || queue.finished) return;
      const leadId = (ev as CustomEvent<{ leadId?: string }>).detail?.leadId ?? null;
      if (!leadId) return;
      const idx = callableLeads.findIndex((l) => l.id === leadId);
      if (idx < 0) return;
      if (queue.paused) {
        pendingAdvanceRef.current = true;
        return;
      }
      const next = callableLeads[idx + 1];
      cancelQueueTimer();
      if (!next) {
        setQueue((q) => ({ ...q, paused: false, finished: true }));
        return;
      }
      queueTimerRef.current = window.setTimeout(() => {
        queueTimerRef.current = null;
        openLead(next.id);
      }, 250);
    }
    window.addEventListener(LEAD_DIALED_EVENT, onDialed);
    return () => window.removeEventListener(LEAD_DIALED_EVENT, onDialed);
  }, [queue.active, queue.paused, queue.finished, callableLeads]);

  const queueBar = queue.active ? (
    <div className={`queuebar${queue.finished ? ' done' : ''}`} role="status" aria-live="polite">
      <div className="queuebar-text">
        <b>{queue.finished ? t('dialQueue.finished') : queue.paused ? t('dialQueue.paused') : t('dialQueue.title')}</b>
        <span>
          {queue.finished
            ? t('dialQueue.finishedSub').replace('{n}', String(callableLeads.length))
            : queueLead
              ? (queue.paused ? t('dialQueue.pausedSub') : t('dialQueue.progress'))
                  .replace('{i}', String(queueIndex + 1))
                  .replace('{n}', String(callableLeads.length))
                  .replace('{name}', `${queueLead.first_name} ${queueLead.last_name}`)
              : t('dialQueue.outside')}
        </span>
      </div>
      <div className="queuebar-actions">
        {queue.finished ? (
          <>
            <button type="button" className="btn sm primary" onClick={() => startQueue(null)}>
              {t('dialQueue.restart')}
            </button>
            <button type="button" className="btn sm" onClick={stopQueue}>
              {t('dialQueue.close')}
            </button>
          </>
        ) : (
          <>
            {queue.paused ? (
              <button type="button" className="btn sm primary" onClick={resumeQueue}>
                {t('dialQueue.resume')}
              </button>
            ) : (
              <button type="button" className="btn sm" onClick={pauseQueue}>
                {t('dialQueue.pause')}
              </button>
            )}
            <button type="button" className="btn sm" onClick={() => moveToNextLead(openId)}>
              {t('dialQueue.next')}
            </button>
            <button type="button" className="btn sm" onClick={stopQueue}>
              {t('dialQueue.stop')}
            </button>
          </>
        )}
      </div>
    </div>
  ) : null;

  if (openId) {
    return (
      <>
        {queueBar}
        <LeadRecord
          leadId={openId}
          canDelete={canDelete}
          onBack={() => openLead(null)}
          onOpenLead={(id) => openLead(id)}
          onChanged={() => setRefresh((r) => r + 1)}
          onStartQueue={() => startQueue(openId)}
          queueActive={queue.active}
          dialProvider={dialer}
        />
      </>
    );
  }

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('leads.title')}</h1>
          <p>{t('leads.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn"
            onClick={() => startQueue(null)}
            disabled={callableLeads.length === 0 || loading}
            title={t('dialQueue.startHint')}
          >
            {t('dialQueue.start')}
          </button>
          <button type="button" className="btn" onClick={() => setImportOpen(true)}>
            {t('leads.importCsv')}
          </button>
          <button type="button" className="btn primary" onClick={() => setModalOpen(true)}>
            + {t('leads.new')}
          </button>
        </div>
      </div>
      {queueBar}

      <div className="cards">
        {cards.map((c) => (
          <div className="card" key={c.k}>
            <div className="k">{c.k}</div>
            <div className="v">{c.v ?? '–'}</div>
            <div className="d">{c.d}</div>
          </div>
        ))}
      </div>

      <div className="panel">
        <div className="tabs">
          {TABS.map((tb) => (
            <button
              key={tb}
              type="button"
              className={`tab${tab === tb ? ' on' : ''}`}
              onClick={() => setTab(tb)}
            >
              {t(`leads.tabs.${tb}`)}
            </button>
          ))}
          <div className="langpick" role="group" aria-label={t('leads.languageFilter')}>
            {(['all', 'en', 'es', 'business'] as const).map((lf) => (
              <button
                key={lf}
                type="button"
                className={`btn sm langbtn${langFilter === lf ? ' primary' : ''}`}
                aria-pressed={langFilter === lf}
                onClick={() => setLangFilter(lf)}
              >
                {lf === 'all'
                  ? t('leads.langAll')
                  : lf === 'en'
                    ? t('leads.langEnglish')
                    : lf === 'es'
                      ? t('leads.langSpanish')
                      : t('leads.langBusiness')}
              </button>
            ))}
          </div>
          <label className="dialpick">
            <span>{t('leads.dialFrom')}</span>
            <select
              value={dialer}
              aria-label={t('leads.dialFrom')}
              onChange={(e) => {
                const p = e.target.value as DialProvider;
                setDialer(p);
                setDialProvider(p);
              }}
            >
              {DIAL_PROVIDERS.map((p) => (
                <option key={p.id} value={p.id} disabled={p.id === 'my_iphone' && dialConfigured === false}>
                  {t(`dial.provider.${p.id}`)}{p.id === 'my_iphone' && dialConfigured === false ? ` (${t('dial.provider.notSetUp')})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="dialpick">
            <span>{t('leads.sortBy')}</span>
            <select
              value={sort}
              aria-label={t('leads.sortBy')}
              onChange={(e) => setSort(e.target.value as LeadSort)}
            >
              <option value="score">{t('leads.sort.score')}</option>
              <option value="city">{t('leads.sort.city')}</option>
              <option value="state">{t('leads.sort.state')}</option>
              <option value="timezone">{t('leads.sort.timezone')}</option>
            </select>
          </label>
        </div>

        {dialConfigured === false && (
          <div className="dialnotice" role="status">{t('dial.notConfiguredShort')}</div>
        )}

        {bulkLangMsg && (
          <div className={bulkLangErr ? 'errorbox' : 'dialnotice'} role="status" style={{ marginBottom: 10 }}>
            {bulkLangMsg}
          </div>
        )}

        {selected.size > 0 && (
          <div className="bulkbar">
            <b>{t('messages.selected').replace('{n}', String(selected.size))}</b>
            <button type="button" className="btn sm primary" onClick={() => setBulkChannel('sms')}>
              {t('messages.textSelected')}
            </button>
            <button type="button" className="btn sm" onClick={() => setBulkChannel('voice_drop')}>
              {t('messages.voiceDropSelected')}
            </button>
            <button type="button" className="btn sm" onClick={() => setJdiOpen(true)}>
              {t('leads.jdiSend')}
            </button>
            <label className="bulk-lang">
              <span>{t('leads.bulkLanguage')}</span>
              <select
                value={bulkLang}
                aria-label={t('leads.bulkLanguage')}
                disabled={bulkLangBusy}
                onChange={(e) => setBulkLang(e.target.value as 'en' | 'es')}
              >
                <option value="en">{t('language.en')}</option>
                <option value="es">{t('language.es')}</option>
              </select>
            </label>
            <button type="button" className="btn sm" disabled={bulkLangBusy} onClick={() => void applyBulkLanguage()}>
              {bulkLangBusy ? t('leads.bulkLanguageSaving') : t('leads.bulkLanguageApply')}
            </button>
            <button type="button" className="btn sm" disabled={bulkDismissBusy || bulkLangBusy} onClick={() => void applyBulkDismiss()}>
              {bulkDismissBusy ? t('leads.bulkDismissing') : t('leads.bulkDismiss')}
            </button>
            {canBulkDelete && (
              <button type="button" className="btn sm danger" onClick={() => setBulkDeleteOpen(true)}>
                {t('delete.selected')}
              </button>
            )}
            <button type="button" className="btn sm" onClick={() => setSelected(new Set())}>
              {t('messages.clear')}
            </button>
          </div>
        )}

        {error ? (
          <div className="errorbox">{t('leads.loadError')}</div>
        ) : loading ? (
          <div className="state-box">{t('leads.loading')}</div>
        ) : leads.length === 0 ? (
          <div className="panel">
            {tab === 'all' && !query.trim() ? (
              <EmptyState
                icon="users"
                title={t('leads.emptyTitle')}
                body={t('leads.emptyBody')}
                actions={
                  <>
                    <button type="button" className="btn primary" onClick={() => setModalOpen(true)}>
                      <Icon name="plus" size={16} /> {t('leads.new')}
                    </button>
                    <button type="button" className="btn" onClick={() => setImportOpen(true)}>
                      {t('leads.importCsv')}
                    </button>
                  </>
                }
              />
            ) : (
              <EmptyState icon="search" title={t('leads.emptyFiltered')} />
            )}
          </div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th className="selcol">
                    <input
                      type="checkbox"
                      checked={leads.length > 0 && selected.size === leads.length}
                      onChange={toggleAll}
                      aria-label={t('leads.selectAll')}
                    />
                  </th>
                  <th>{t('leads.table.prospect')}</th>
                  <th>{t('leads.table.phone')}</th>
                  <th>{t('leads.table.source')}</th>
                  <th>{t('leads.table.interest')}</th>
                  <th>{t('leads.table.stage')}</th>
                  <th>{t('leads.table.score')}</th>
                  <th>{t('leads.table.nextStep')}</th>
                  <th aria-label={t('record.open')} />
                </tr>
              </thead>
              <tbody>
                {leads.map((l) => (
                  <tr
                    key={l.id}
                    className={`row${selected.has(l.id) ? ' checked' : ''}`}
                    tabIndex={0}
                    title={t('record.open')}
                    onClick={() => openLead(l.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openLead(l.id);
                      }
                    }}
                  >
                    <td className="selcol" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selected.has(l.id)}
                        onChange={() => toggleSelect(l.id)}
                        aria-label={t('leads.selectLead')}
                      />
                    </td>
                    <td>
                      <div className="who">
                        <div className={`ava ${avatarClass(l.person_id)}`}>{initialsOf(l.first_name, l.last_name)}</div>
                        <div>
                          <b>
                            {l.first_name} {l.last_name}
                            <span
                              className={`langtag ${l.language === 'es' ? 'es' : 'en'}`}
                              title={`${t('detail.callLanguage')}: ${t(l.language === 'es' ? 'language.es' : 'language.en')}`}
                            >
                              {l.language === 'es' ? 'ES' : 'EN'}
                            </span>
                            {l.referred_by_lead_id && (
                              <span className="badge b-referral" title={t('referral.referredBy').replace('{name}', l.referred_by_name ?? '')}>
                                {t('referral.badge')}
                              </span>
                            )}
                          </b>
                          <span>
                            {l.contact_type === 'business' && l.company_name
                              ? l.company_name
                              : [l.city, l.state].filter(Boolean).join(', ') || l.email || l.phone_e164 || '—'}
                            {l.timezone_label && (
                              <span className="tzlabel" title={t('leads.localTime')}>
                                {' '}· {l.timezone_label} {localTimeLabel(l, now)}
                              </span>
                            )}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {l.phone_e164 ? (
                        <DialButton
                          leadId={l.id}
                          name={`${l.first_name} ${l.last_name}`.trim()}
                          phone={l.phone_e164}
                          dnc={Boolean(l.do_not_contact || l.dnc)}
                          windowLead={l}
                          now={now}
                          provider={dialer}
                        />
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {sourceLabel(l.source_key, l.source_label)}
                      <br />
                      <small className="muted">{fmtDate(l.first_seen_at)}</small>
                    </td>
                    <td>{productLabel(l.product_interest)}</td>
                    <td>
                      <span className={`badge ${stageBadge(l.status)}`}>{t(`stage.${l.status}`)}</span>
                      {l.not_interested ? (
                        <span className="badge b-ni" style={{ marginLeft: 5 }}>{t('leads.notInterestedBadge')}</span>
                      ) : null}
                      {l.do_not_contact && (
                        <span className="badge b-hot" style={{ marginLeft: 5 }}>{t('detail.dnc')}</span>
                      )}
                    </td>
                    <td>
                      <span className="score">
                        <span className="sdot" style={{ background: scoreColor(l.score) }} />
                        {l.score}
                      </span>
                    </td>
                    <td>
                      {nextStepText(l)}
                      {l.next_step_at ? <div className="muted" style={{ fontSize: 11 }}>{fmtTime(l.next_step_at)}</div> : null}
                    </td>
                    <td className="rowacts" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                      {canDelete && (
                        <button
                          type="button"
                          className="rowdel"
                          title={t('delete.lead')}
                          onClick={() => setRowDelete({ id: l.id, name: `${l.first_name} ${l.last_name}`.trim() })}
                        >
                          {t('delete.lead')}
                        </button>
                      )}
                      <span className="rowgo" aria-hidden="true">›</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <NewLeadModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={(leadId) => {
          setModalOpen(false);
          setTab('all');
          openLead(leadId);
          setRefresh((r) => r + 1);
        }}
      />
      <ImportLeadsModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => setRefresh((r) => r + 1)}
      />
      {jdiOpen && (
        <JdiSendModal
          leadIds={[...selected]}
          onClose={() => setJdiOpen(false)}
          onDone={(msg) => {
            setSelected(new Set());
            setRefresh((r) => r + 1);
            setBulkLangErr(false);
            setBulkLangMsg(msg);
            if (bulkLangTimerRef.current !== null) window.clearTimeout(bulkLangTimerRef.current);
            bulkLangTimerRef.current = window.setTimeout(() => setBulkLangMsg(null), 8000);
          }}
        />
      )}
      {bulkChannel && (
        <MessageComposerModal
          open={Boolean(bulkChannel)}
          channel={bulkChannel}
          targets={selectedLeads.map((l) => ({ id: l.id, name: `${l.first_name} ${l.last_name}` }))}
          onClose={() => setBulkChannel(null)}
          onDone={() => {
            setSelected(new Set());
            setRefresh((r) => r + 1);
          }}
        />
      )}
      {bulkDeleteOpen && canBulkDelete && (
        <DeleteLeadsModal
          targets={selectedLeads.map((l) => ({ id: l.id, name: `${l.first_name} ${l.last_name}` }))}
          onClose={() => setBulkDeleteOpen(false)}
          onDone={() => {
            setBulkDeleteOpen(false);
            setSelected(new Set());
            setRefresh((r) => r + 1);
          }}
        />
      )}
      {rowDelete && canDelete && (
        <DeleteLeadsModal
          targets={[rowDelete]}
          onClose={() => setRowDelete(null)}
          onDone={() => {
            setSelected((prev) => {
              const next = new Set(prev);
              next.delete(rowDelete.id);
              return next;
            });
            setRowDelete(null);
            setRefresh((r) => r + 1);
          }}
        />
      )}
    </>
  );
}

// Full lead record, like HubSpot or Salesforce: click a lead in the list to open it.
// Notes and referrals sit in their own panels on the right. Activity is on the left.
function LeadRecord({
  leadId,
  canDelete,
  onBack,
  onOpenLead,
  onChanged,
  onStartQueue,
  queueActive,
  dialProvider,
}: {
  leadId: string;
  canDelete: boolean;
  onBack: () => void;
  onOpenLead: (id: string) => void;
  onChanged: () => void;
  onStartQueue?: () => void;
  queueActive?: boolean;
  dialProvider: DialProvider;
}) {
  const { t } = useI18n();
  const { fmtDateTime } = useDateFmt();
  const now = useNow();
  const [detail, setDetail] = useState<LeadDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [meName, setMeName] = useState('');
  const [note, setNote] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement | null>(null);

  // Stage and next step
  const [stageBusy, setStageBusy] = useState(false);
  const [stageError, setStageError] = useState<string | null>(null);
  const [notBusy, setNotBusy] = useState(false);
  const [notError, setNotError] = useState(false);
  const [editingNext, setEditingNext] = useState(false);
  const [nextLabel, setNextLabel] = useState('');
  const [nextAt, setNextAt] = useState('');
  const [nextBusy, setNextBusy] = useState(false);
  const [nextError, setNextError] = useState(false);
  const [langBusy, setLangBusy] = useState(false);
  const [langError, setLangError] = useState(false);

  // Referral form (one referral at a time)
  const [refOpen, setRefOpen] = useState(false);
  const [refFirst, setRefFirst] = useState('');
  const [refLast, setRefLast] = useState('');
  const [refPhone, setRefPhone] = useState('');
  const [refEmail, setRefEmail] = useState('');
  const [refNotes, setRefNotes] = useState('');
  const [refConsent, setRefConsent] = useState(false);
  const [refBusy, setRefBusy] = useState(false);
  const [refError, setRefError] = useState<string | null>(null);

  // Text composer
  const [textOpen, setTextOpen] = useState(false);
  const [textBody, setTextBody] = useState('');

  // Email composer and open email history item
  const [emailOpen, setEmailOpen] = useState(false);
  const [openEmail, setOpenEmail] = useState<string | null>(null);

  // Delete lead (owner and admin only)
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Expanded contact card shown large over the page
  const [expanded, setExpanded] = useState<'contact' | null>(null);

  // Notes right column width, dragged by the divider. Saved in this browser.
  const recordRef = useRef<HTMLDivElement | null>(null);
  const [sideW, setSideW] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(SIDE_W_KEY));
      if (Number.isFinite(v) && v >= SIDE_W_MIN && v <= SIDE_W_MAX) return Math.round(v);
    } catch {
      // ignore storage errors
    }
    return SIDE_W_DEFAULT;
  });

  useEffect(() => {
    try {
      localStorage.setItem(SIDE_W_KEY, String(sideW));
    } catch {
      // ignore storage errors
    }
  }, [sideW]);

  // Keep the main column at least 360px wide when the notes column is stretched.
  function clampSide(w: number): number {
    const containerW = recordRef.current?.getBoundingClientRect().width ?? 1200;
    const max = Math.max(SIDE_W_MIN, Math.min(SIDE_W_MAX, containerW - 26 - 360));
    return Math.round(Math.min(Math.max(w, SIDE_W_MIN), max));
  }

  function startResize(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startW = sideW;
    el.setPointerCapture(pointerId);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      setSideW(clampSide(startW + (startX - ev.clientX)));
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onEnd);
      el.removeEventListener('pointercancel', onEnd);
      try {
        el.releasePointerCapture(pointerId);
      } catch {
        // pointer already released
      }
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onEnd);
    el.addEventListener('pointercancel', onEnd);
  }

  // Carrier Match mini app overlay
  const [qualifyOpen, setQualifyOpen] = useState(false);
  const [chosenBusy, setChosenBusy] = useState(false);
  const [chosenError, setChosenError] = useState(false);

  async function clearChosenCarrier() {
    if (chosenBusy) return;
    setChosenError(false);
    setChosenBusy(true);
    try {
      await api.chooseCarrier(leadId, null);
      setLocalRefresh((r) => r + 1);
      onChanged();
    } catch {
      setChosenError(true);
    } finally {
      setChosenBusy(false);
    }
  }

  useEffect(() => {
    api
      .me()
      .then((r) => setMeName(r.user.full_name))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    api
      .leadDetail(leadId)
      .then((d) => {
        if (!cancel) {
          setDetail(d);
          setError(false);
          setNoteError(false);
        }
      })
      .catch(() => {
        if (!cancel) {
          setDetail(null);
          setError(true);
        }
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [leadId, localRefresh]);

  // Reset per-lead edit state when another lead opens.
  useEffect(() => {
    setEditingNext(false);
    setRefOpen(false);
    setDeleteOpen(false);
    setExpanded(null);
    setQualifyOpen(false);
    setStageError(null);
  }, [leadId]);

  // Escape closes the expanded card.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  const productLabel = (key: string | null) => (key ? t(`product.${key}`) : '—');
  const sourceLabel = (key: string, fallback: string) => {
    const translated = t(`source.${key}`);
    return translated === `source.${key}` ? fallback : translated;
  };

  async function saveNote(e: FormEvent) {
    e.preventDefault();
    if (!note.trim()) return;
    setNoteBusy(true);
    setNoteError(false);
    try {
      await api.addNote(leadId, note.trim());
      setNote('');
      setLocalRefresh((r) => r + 1);
      onChanged();
    } catch {
      setNoteError(true);
    } finally {
      setNoteBusy(false);
    }
  }

  async function changeStage(status: string) {
    if (!detail?.lead || status === detail.lead.status) return;
    setStageBusy(true);
    setStageError(null);
    try {
      await api.updateLead(leadId, { status });
      setLocalRefresh((r) => r + 1);
      onChanged();
    } catch (e) {
      setStageError(e instanceof ApiError && e.code === 'certification_required' ? 'cert' : 'error');
    } finally {
      setStageBusy(false);
    }
  }

  async function toggleNotInterested() {
    if (!detail?.lead) return;
    setNotBusy(true);
    setNotError(false);
    try {
      await api.updateLead(leadId, { not_interested: !detail.lead.not_interested });
      setLocalRefresh((r) => r + 1);
      onChanged();
      window.dispatchEvent(new Event('aqtively:alerts'));
    } catch {
      setNotError(true);
    } finally {
      setNotBusy(false);
    }
  }

  function startNextEdit() {
    setNextLabel(detail?.lead.next_step_label ?? '');
    setNextAt(isoToLocalInput(detail?.lead.next_step_at ?? null));
    setNextError(false);
    setEditingNext(true);
  }

  async function changeLanguage(next: 'en' | 'es') {
    setLangBusy(true);
    setLangError(false);
    try {
      await api.updateLead(leadId, { language: next });
      setLocalRefresh((r) => r + 1);
      onChanged();
    } catch {
      setLangError(true);
    } finally {
      setLangBusy(false);
    }
  }

  async function saveNext(e: FormEvent) {
    e.preventDefault();
    setNextBusy(true);
    setNextError(false);
    try {
      await api.updateLead(leadId, {
        next_step_label: nextLabel.trim() || null,
        next_step_at: nextAt ? new Date(nextAt).toISOString() : null,
      });
      setEditingNext(false);
      setLocalRefresh((r) => r + 1);
      onChanged();
    } catch {
      setNextError(true);
    } finally {
      setNextBusy(false);
    }
  }

  async function clearNext() {
    setNextBusy(true);
    setNextError(false);
    try {
      await api.updateLead(leadId, { next_step_label: null, next_step_at: null });
      setEditingNext(false);
      setLocalRefresh((r) => r + 1);
      onChanged();
    } catch {
      setNextError(true);
    } finally {
      setNextBusy(false);
    }
  }

  async function saveReferral(e: FormEvent) {
    e.preventDefault();
    if (!detail?.lead) return;
    setRefBusy(true);
    setRefError(null);
    try {
      const consentText = t('new.consentText');
      await api.createReferral(leadId, {
        first_name: refFirst.trim(),
        last_name: refLast.trim(),
        phone: refPhone.trim() || null,
        email: refEmail.trim() || null,
        notes: refNotes.trim() || null,
        consent: refConsent,
        consent_text: consentText,
      });
      setRefFirst('');
      setRefLast('');
      setRefPhone('');
      setRefEmail('');
      setRefNotes('');
      setRefConsent(false);
      setRefOpen(false);
      setLocalRefresh((r) => r + 1);
      onChanged();
    } catch (err) {
      const code = (err as { code?: string }).code ?? '';
      setRefError(REF_ERRORS.includes(code) ? t(`referral.error.${code}`) : t('referral.error.generic'));
    } finally {
      setRefBusy(false);
    }
  }

  function introFor(leadName: { first_name: string; last_name: string }, referrer: LeadReferral | null | undefined): string {
    if (referrer) {
      const refName = `${referrer.first_name} ${referrer.last_name}`.trim();
      const template = meName ? t('referral.introTemplate') : t('referral.introTemplateNoMe');
      return template
        .replace('{first}', leadName.first_name)
        .replace('{me}', meName)
        .replace('{referrer}', refName);
    }
    return meName ? t('messages.textIntro').replace('{first}', leadName.first_name).replace('{me}', meName) : `Hi ${leadName.first_name}, `;
  }

  function openText() {
    if (!detail?.lead) return;
    setTextBody(introFor(detail.lead, detail.referred_by));
    setTextOpen(true);
  }

  const lead = detail?.lead;
  const firstAttr = detail?.attributions?.[0];
  const notes = detail?.activities?.filter((a) => a.type === 'note') ?? [];
  const timeline = detail?.activities?.filter((a) => a.type !== 'note') ?? [];
  const referrals = detail?.referrals ?? [];
  const referredBy = detail?.referred_by ?? null;
  const isBusiness = lead?.contact_type === 'business';
  const addr = isBusiness ? detail?.company : detail?.household;
  const addressText = addr
    ? [addr.address_line1, [addr.city, addr.state].filter(Boolean).join(', '), addr.zip].filter(Boolean).join(' ')
    : '';

  return (
    <>
      <div className="pagehead">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="btn sm" onClick={onBack}>← {t('record.back')}</button>
          <h1>{t('record.title')}</h1>
        </div>
        {lead && (canDelete || (onStartQueue && !queueActive)) && (
          <div className="head-actions">
            {onStartQueue && !queueActive && (
              <button type="button" className="btn sm" onClick={onStartQueue}>
                {t('dialQueue.start')}
              </button>
            )}
            {canDelete && (
              <button type="button" className="btn sm danger" onClick={() => setDeleteOpen(true)}>
                {t('delete.lead')}
              </button>
            )}
          </div>
        )}
      </div>

      {error ? (
        <div className="errorbox">{t('leads.loadError')}</div>
      ) : !lead ? (
        <div className="panel state-box">
          <b>{loading ? t('detail.loading') : t('leads.loadError')}</b>
        </div>
      ) : (
        <>
          <div className="panel record-top">
            {referredBy && (
              <div className="referral-banner">
                <span className="badge b-referral">{t('referral.badge')}</span>
                <span>
                  {t('referral.referredBy').replace('{name}', `${referredBy.first_name} ${referredBy.last_name}`)}
                </span>
                {!referredBy.deleted && (
                  <button type="button" className="linkbtn" onClick={() => onOpenLead(referredBy.lead_id)}>
                    {t('referral.openReferrer').replace('{name}', `${referredBy.first_name} ${referredBy.last_name}`)}
                  </button>
                )}
              </div>
            )}
            <div className="dhead">
              <div className={`ava ${avatarClass(lead.person_id)}`}>
                {initialsOf(lead.first_name, lead.last_name)}
              </div>
              <div style={{ minWidth: 0 }}>
                <h2>{lead.first_name} {lead.last_name}</h2>
                <p>
                  {isBusiness && detail?.company?.name ? detail.company.name : [lead.city, lead.state].filter(Boolean).join(', ')}
                  {lead.product_interest ? ` · ${productLabel(lead.product_interest)}` : ''}
                </p>
              </div>
              <div className="record-badges">
                {lead.not_interested && <span className="badge b-ni">{t('leads.notInterestedBadge')}</span>}
                <select
                  className="stage-select"
                  value={lead.status}
                  onChange={(e) => changeStage(e.target.value)}
                  disabled={stageBusy}
                  aria-label={t('detail.stage')}
                  title={t('record.stageHint')}
                >
                  {STAGE_KEYS.map((s) => (
                    <option key={s} value={s}>{t(`stage.${s}`)}</option>
                  ))}
                </select>
                <span className="score">
                  <span className="sdot" style={{ background: scoreColor(lead.score) }} />
                  {lead.score}
                </span>
              </div>
            </div>
            {stageError && (
              <div className="form-error" style={{ margin: '8px 0 0' }}>
                {stageError === 'cert' ? t('gate.blockedLead') : t('record.stageError')}
                {stageError === 'cert' && (
                  <>
                    {' '}
                    <a href="#/coach?tab=progress" style={{ fontWeight: 700 }}>{t('gate.openCoach')}</a>
                  </>
                )}
              </div>
            )}
            <div className="actions">
              <button type="button" className="btn amber" disabled title={t('detail.phase2Title')}>{t('detail.call')}</button>
              <a className="btn" href={`#/live?lead=${encodeURIComponent(lead.id)}`}>{t('live.hints')}</a>
              <a className="btn" href={`#/coach?lead=${encodeURIComponent(lead.id)}`}>{t('leads.practice')}</a>
              <button type="button" className="btn" onClick={openText}>{t('detail.text')}</button>
              <button type="button" className="btn" onClick={() => setEmailOpen(true)}>{t('detail.emailBtn')}</button>
              <button type="button" className="btn" onClick={() => noteRef.current?.focus()}>{t('detail.note')}</button>
              <button
                type="button"
                className={`btn${lead.not_interested ? ' danger' : ''}`}
                aria-pressed={Boolean(lead.not_interested)}
                disabled={notBusy}
                title={t('detail.notInterestedHint')}
                onClick={() => void toggleNotInterested()}
              >
                {lead.not_interested ? t('detail.notInterestedActive') : t('detail.notInterested')}
              </button>
              <button type="button" className="btn primary" onClick={() => setQualifyOpen(true)}>{t('qualify.title')}</button>
            </div>
            {detail?.certificate_gate?.applies && (
              <div className="gate-note">
                <b>{t('gate.leadTitle')}</b>
                <span>
                  {t('gate.leadBody', {
                    skills: detail.certificate_gate.missing
                      .map((s) => {
                        const label = t(`coach.skill.${s}`);
                        return label.startsWith('coach.skill.') ? s : label;
                      })
                      .join(', '),
                  })}
                </span>
                <a href="#/coach?tab=progress">{t('gate.openCoach')}</a>
              </div>
            )}
            {notError && <span className="err">{t('detail.notInterestedError')}</span>}
          </div>

          {expanded && <div className="expand-back" onClick={() => setExpanded(null)} />}
          <div className="record" ref={recordRef} style={{ '--side-w': `${sideW}px` } as CSSProperties}>
            <div className="record-main stack">
              <div className={`panel${expanded === 'contact' ? ' panel-expanded' : ''}`}>
                <div className="sec">
                  <div className="sec-head">
                    <h3>{t('detail.contact')}</h3>
                    <button type="button" className="linkbtn" onClick={() => setExpanded(expanded === 'contact' ? null : 'contact')}>
                      {expanded === 'contact' ? t('record.collapse') : t('record.expand')}
                    </button>
                  </div>
                  <dl className="kv">
                    <dt>{t('detail.phone')}</dt>
                    <dd>
                      {lead.phone_e164 ? (
                        <DialButton
                          leadId={lead.id}
                          name={`${lead.first_name} ${lead.last_name}`.trim()}
                          phone={lead.phone_e164}
                          dnc={Boolean(lead.do_not_contact || lead.dnc)}
                          windowLead={lead}
                          now={now}
                          provider={dialProvider}
                        />
                      ) : (
                        <span className="muted">{t('leads.noPhone')}</span>
                      )}
                      {lead.phone_e164 && (
                        <span className="muted" style={{ fontWeight: 400 }}>
                          {' '}· {t(`contact.${lead.phone_type === 'home' ? 'home' : lead.phone_type === 'work' ? 'work' : 'mobile'}`)}
                        </span>
                      )}
                      {lead.timezone_label && (
                        <span className="muted" style={{ fontWeight: 400 }} title={t('leads.localTime')}>
                          {' '}· {lead.timezone_label} {localTimeLabel(lead, now)}
                        </span>
                      )}
                    </dd>
                    <dt>{t('detail.callLanguage')}</dt>
                    <dd>
                      <select
                        value={lead.language === 'es' ? 'es' : 'en'}
                        disabled={langBusy}
                        aria-label={t('detail.callLanguage')}
                        onChange={(e) => void changeLanguage(e.target.value as 'en' | 'es')}
                      >
                        <option value="en">{t('language.en')}</option>
                        <option value="es">{t('language.es')}</option>
                      </select>
                      {langError && <span className="err"> {t('detail.languageError')}</span>}
                    </dd>
                    <dt>{t('detail.email')}</dt>
                    <dd>
                      {lead.email ?? <span className="muted">{t('leads.noEmail')}</span>}
                      {(detail?.emails ?? []).filter((m) => !m.primary).map((m) => {
                        const lbl = m.label ? t(`contact.label.${m.label}`) : '';
                        return (
                          <div key={m.value} className="muted" style={{ fontWeight: 400 }}>
                            {m.value}{lbl && !lbl.startsWith('contact.label.') ? ` · ${lbl}` : ''}
                          </div>
                        );
                      })}
                    </dd>
                    {(detail?.phones ?? []).some((m) => !m.primary) && (
                      <>
                        <dt>{t('detail.otherPhones')}</dt>
                        <dd>
                          {(detail?.phones ?? []).filter((m) => !m.primary).map((m) => {
                            const lbl = m.label ? t(`contact.label.${m.label}`) : '';
                            return (
                              <div key={m.value} style={{ fontWeight: 400 }}>
                                {prettyPhone(m.value)}{lbl && !lbl.startsWith('contact.label.') ? ` · ${lbl}` : ''}
                              </div>
                            );
                          })}
                        </dd>
                      </>
                    )}
                    <dt>{t('detail.stage')}</dt>
                    <dd><span className={`badge ${stageBadge(lead.status)}`}>{t(`stage.${lead.status}`)}</span></dd>
                    <dt>{t('detail.nextStep')}</dt>
                    <dd>
                      {editingNext ? (
                        <form className="nextform" onSubmit={saveNext}>
                          <input
                            value={nextLabel}
                            onChange={(e) => setNextLabel(e.target.value)}
                            placeholder={t('record.nextStepPh')}
                            aria-label={t('record.nextStepLabel')}
                          />
                          <input
                            type="datetime-local"
                            value={nextAt}
                            onChange={(e) => setNextAt(e.target.value)}
                            aria-label={t('record.nextStepWhen')}
                          />
                          <div className="row">
                            <button type="submit" className="btn primary sm" disabled={nextBusy}>{t('record.nextStepSave')}</button>
                            <button type="button" className="btn sm" onClick={clearNext} disabled={nextBusy}>{t('record.nextStepClear')}</button>
                            <button type="button" className="btn sm" onClick={() => setEditingNext(false)} disabled={nextBusy}>{t('contact.cancel')}</button>
                          </div>
                          {nextError && <span className="err">{t('record.nextStepError')}</span>}
                        </form>
                      ) : (
                        <>
                          {lead.next_step_label ?? t('leads.noNextStep')}
                          {lead.next_step_at ? <div className="muted" style={{ fontWeight: 400 }}>{fmtDateTime(lead.next_step_at)}</div> : null}
                          <button type="button" className="linkbtn" onClick={startNextEdit}>{t('record.nextStepEdit')}</button>
                        </>
                      )}
                    </dd>
                    {lead.owner_name && (
                      <>
                        <dt>{t('detail.owner')}</dt>
                        <dd>{lead.owner_name}</dd>
                      </>
                    )}
                    <dt>{t('contact.type')}</dt>
                    <dd>{t(`contact.${isBusiness ? 'business' : 'residential'}`)}</dd>
                    {detail?.company && (
                      <>
                        <dt>{t('contact.company')}</dt>
                        <dd>{detail.company.name}{lead.job_title ? ` · ${lead.job_title}` : ''}</dd>
                      </>
                    )}
                    <dt>{t('contact.address')}</dt>
                    <dd>{addressText || <span className="muted">—</span>}</dd>
                    {lead.dnc && (
                      <>
                        <dt>{t('contact.dnc')}</dt>
                        <dd><span className="badge b-cancelled">{t('contact.dncOn')}</span></dd>
                      </>
                    )}
                  </dl>
                  <LeadTasks leadId={lead.id} />
                  <ContactEditor
                    key={`${lead.id}:${localRefresh}`}
                    detail={detail}
                    onSaved={() => {
                      setLocalRefresh((r) => r + 1);
                      onChanged();
                    }}
                  />
                </div>
              </div>

              <div className="panel">
                <div className="sec">
                  <div className="sec-head">
                    <h3>{t('qualify.cardTitle')}</h3>
                    <button type="button" className="linkbtn" onClick={() => setQualifyOpen(true)}>{t('qualify.openBtn')}</button>
                  </div>
                  {detail.qualification ? (
                    <div className="qualify-summary">
                      <b>
                        {detail.qualification.result.matches.length > 0
                          ? detail.qualification.result.matches.slice(0, 3).map((m) => m.name).join(' · ')
                          : t('qualify.noShort')}
                      </b>
                      {detail.qualification.result.matches[0] && (
                        <span className="muted">
                          {detail.qualification.result.matches[0].plan ?? ''}
                        </span>
                      )}
                      <small className="muted">{t('qualify.cardSavedAt', { date: fmtDateTime(detail.qualification.saved_at) })}</small>
                    </div>
                  ) : (
                    <div className="muted" style={{ fontSize: 12.5 }}>{t('qualify.cardEmpty')}</div>
                  )}
                  {detail.chosen_carrier && (
                    <div className="chosen-carrier">
                      <span className="badge good">{t('qualify.chosen')}</span>
                      <b>{detail.chosen_carrier.name}</b>
                      {detail.chosen_carrier.plan && <span className="muted">{detail.chosen_carrier.plan}</span>}
                      <small className="muted">
                        {t('qualify.chosenOn', { date: fmtDateTime(detail.chosen_carrier.chosen_at) })}
                      </small>
                      <div className="chosen-carrier-actions">
                        {detail.chosen_carrier.eapp_url && /^https?:\/\//i.test(detail.chosen_carrier.eapp_url) && (
                          <a
                            className="linkbtn"
                            href={detail.chosen_carrier.eapp_url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {t('qualify.openApp')}
                          </a>
                        )}
                        <button
                          type="button"
                          className="linkbtn dangerlink"
                          onClick={() => void clearChosenCarrier()}
                          disabled={chosenBusy}
                        >
                          {t('qualify.clearChoice')}
                        </button>
                      </div>
                    </div>
                  )}
                  {chosenError && <div className="form-error" role="alert">{t('qualify.chooseError')}</div>}
                  <button type="button" className="btn amber sm" style={{ marginTop: 10 }} onClick={() => setQualifyOpen(true)}>
                    {t('qualify.openBtn')}
                  </button>
                </div>
              </div>

              <div className="panel">
                <div className="sec">
                  <h3>{t('emailHistory.title')}</h3>
                  {(detail?.email_history?.length ?? 0) === 0 ? (
                    <div className="muted" style={{ fontSize: 12.5 }}>{t('emailHistory.empty')}</div>
                  ) : (
                    <div className="emailhist-list">
                      {(detail?.email_history ?? []).map((m) => (
                        <div key={m.id} className="emailhist">
                          <div className="emailhist-head">
                            <b>{m.subject}</b>
                            <span className={`badge ${m.status === 'sent' ? 'b-booked' : m.status === 'failed' || m.status === 'canceled' ? 'b-cancelled' : 'b-new'}`}>
                              {t(`email.job.${m.status}`)}
                            </span>
                          </div>
                          <div className="muted emailhist-meta">
                            {t('emailHistory.to')} {m.recipient_email}
                            {m.from_email ? ` · ${t('emailHistory.from')} ${m.from_email}` : ''}
                            {' · '}{fmtDateTime(m.sent_at ?? m.created_at)}
                          </div>
                          {m.error && <div className="err">{m.error}</div>}
                          <button
                            type="button"
                            className="linkbtn"
                            onClick={() => setOpenEmail(openEmail === m.id ? null : m.id)}
                          >
                            {openEmail === m.id ? t('emailHistory.hide') : t('emailHistory.view')}
                          </button>
                          {openEmail === m.id && <pre className="emailbody">{m.body}</pre>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="panel">
                <div className="sec">
                  <h3>{t('record.activity')}</h3>
                  {timeline.length === 0 ? (
                    <div className="muted" style={{ fontSize: 12.5 }}>{t('record.noActivity')}</div>
                  ) : (
                    <div className="tl">
                      {timeline.map((a) => (
                        <div key={a.id} className={`tlitem ${a.type}`}>
                          <b>{t(`activity.${a.type}`)}</b>
                          {a.body && <p className="body">{a.body}</p>}
                          <span>{fmtDateTime(a.occurred_at)}{a.actor_name ? ` · ${a.actor_name}` : ''}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="panel">
                <div className="sec">
                  <h3>{t('detail.sourceLocked')}</h3>
                  <div className="src">
                    <b>{sourceLabel(lead.source_key, lead.source_label)}</b>
                    {firstAttr && <span className="seed">{fmtDateTime(firstAttr.occurred_at)}</span>}
                  </div>
                  {firstAttr?.utm_source && (
                    <div className="src"><span>{t('detail.utm_source')}</span><b>{firstAttr.utm_source}</b></div>
                  )}
                  {firstAttr?.utm_medium && (
                    <div className="src"><span>{t('detail.utm_medium')}</span><b>{firstAttr.utm_medium}</b></div>
                  )}
                  {firstAttr?.utm_campaign && (
                    <div className="src"><span>{t('detail.utm_campaign')}</span><b>{firstAttr.utm_campaign}</b></div>
                  )}
                  {firstAttr?.referrer && (
                    <div className="src"><span>{t('detail.referrer')}</span><b>{firstAttr.referrer}</b></div>
                  )}
                  {firstAttr?.landing_page_url && (
                    <div className="src"><span>{t('detail.landingPage')}</span><b>{firstAttr.landing_page_url}</b></div>
                  )}
                </div>
              </div>

              <div className="panel">
                <div className="sec">
                  <h3>{t('detail.consent')}</h3>
                  {!detail?.consents?.length ? (
                    <div className="muted" style={{ fontSize: 12.5 }}>{t('detail.consentNone')}</div>
                  ) : (
                    detail.consents.map((c) => (
                      <div key={c.id} className={`consent-item${c.status === 'revoked' ? ' revoked' : ''}`}>
                        <b>
                          {c.status === 'granted' ? `✓ ${t('detail.consentGranted')}` : t('detail.consentRevoked')} ·{' '}
                          {t(`detail.channel.${c.channel}`)} · {t(`detail.purpose.${c.purpose}`)}
                        </b>
                        <small>“{c.consent_text}”</small>
                        <small>{fmtDateTime(c.granted_at)}</small>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {detail?.bookings && detail.bookings.length > 0 && (
                <div className="panel">
                  <div className="sec">
                    <h3>{t('detail.bookings')}</h3>
                    {detail.bookings.map((b) => (
                      <div className="src" key={b.id}>
                        <b>{b.event_title ?? b.provider}</b>
                        <span className="seed">{fmtDateTime(b.start_time)}</span>
                        <span className={`status-badge ${b.status === 'cancelled' ? 'sb-cancelled' : b.status === 'completed' ? 'sb-completed' : b.status === 'rescheduled' ? 'sb-rescheduled' : 'sb-booked'}`}>
                          {t(`bookings.status.${b.status}`)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div
              className="record-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label={t('record.resizeNotes')}
              aria-valuemin={SIDE_W_MIN}
              aria-valuemax={SIDE_W_MAX}
              aria-valuenow={sideW}
              tabIndex={0}
              title={t('record.resizeNotes')}
              onPointerDown={startResize}
              onDoubleClick={() => setSideW(SIDE_W_DEFAULT)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  setSideW((w) => clampSide(w + 24));
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  setSideW((w) => clampSide(w - 24));
                } else if (e.key === 'Home') {
                  e.preventDefault();
                  setSideW(SIDE_W_DEFAULT);
                }
              }}
            >
              <span className="record-grip" />
            </div>

            <aside className="record-side stack">
              <section className="panel notescard" aria-label={t('record.notes')}>
                <div className="notehead">
                  <h3>{t('record.notes')}</h3>
                  <div className="notehead-tools">
                    <span className="notecount">{notes.length}</span>
                  </div>
                </div>
                <form className="noteform" onSubmit={saveNote}>
                  <textarea
                    ref={noteRef}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t('detail.notePlaceholder')}
                    aria-label={t('detail.notePlaceholder')}
                    rows={4}
                  />
                  <div className="row">
                    <button type="submit" className="btn primary sm" disabled={noteBusy || !note.trim()}>
                      {noteBusy ? t('detail.savingNote') : t('detail.saveNote')}
                    </button>
                    {noteError && <span className="err">{t('detail.noteError')}</span>}
                  </div>
                </form>
                {notes.length === 0 ? (
                  <div className="notesempty muted">{t('record.noNotes')}</div>
                ) : (
                  <div className="notelist">
                    {notes.map((n) => (
                      <article key={n.id} className="noteitem">
                        <p>{n.body}</p>
                        <small>{fmtDateTime(n.occurred_at)}{n.actor_name ? ` · ${n.actor_name}` : ''}</small>
                      </article>
                    ))}
                  </div>
                )}
              </section>

              <ScriptsCard
                leadId={lead.id}
                scripts={detail.scripts ?? []}
                onChanged={() => {
                  setLocalRefresh((r) => r + 1);
                  onChanged();
                }}
              />

              <section className="panel referralscard" aria-label={t('referral.title')}>
                <div className="notehead">
                  <h3>{t('referral.title')}</h3>
                  <span className="notecount">{referrals.length}</span>
                </div>
                <div className="refbody">
                  <p className="helper">{t('referral.subtitle')}</p>
                  {referrals.length > 0 && (
                    <div className="reflist">
                      {referrals.map((r) => (
                        <button type="button" key={r.lead_id} className="refitem" onClick={() => onOpenLead(r.lead_id)}>
                          <div>
                            <b>{r.first_name} {r.last_name}</b>
                            <span>{r.phone_e164 ?? r.email ?? ''}</span>
                          </div>
                          {r.status && <span className={`badge ${stageBadge(r.status)}`}>{t(`stage.${r.status}`)}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                  {!refOpen ? (
                    <button type="button" className="btn amber sm" onClick={() => { setRefError(null); setRefOpen(true); }}>
                      + {t('referral.add').replace('{n}', String(referrals.length + 1))}
                    </button>
                  ) : (
                    <form className="refform" onSubmit={saveReferral}>
                      {refError && <div className="form-error" role="alert">{refError}</div>}
                      <div className="grid2">
                        <div className="field">
                          <span>{t('referral.firstName')} *</span>
                          <input value={refFirst} onChange={(e) => setRefFirst(e.target.value)} required />
                        </div>
                        <div className="field">
                          <span>{t('referral.lastName')} *</span>
                          <input value={refLast} onChange={(e) => setRefLast(e.target.value)} required />
                        </div>
                      </div>
                      <div className="field">
                        <span>{t('referral.phone')}</span>
                        <input value={refPhone} onChange={(e) => setRefPhone(e.target.value)} placeholder="(813) 555-0100" />
                      </div>
                      <div className="field">
                        <span>{t('referral.email')}</span>
                        <input type="email" value={refEmail} onChange={(e) => setRefEmail(e.target.value)} />
                      </div>
                      <div className="field">
                        <span>{t('referral.notes')}</span>
                        <input value={refNotes} onChange={(e) => setRefNotes(e.target.value)} placeholder={t('referral.notesPh')} />
                      </div>
                      <label className="check">
                        <input type="checkbox" checked={refConsent} onChange={(e) => setRefConsent(e.target.checked)} />
                        <span>{t('referral.consent')}</span>
                      </label>
                      <div className="row" style={{ display: 'flex', gap: 8 }}>
                        <button type="submit" className="btn primary sm" disabled={refBusy}>
                          {refBusy ? t('referral.saving') : t('referral.save')}
                        </button>
                        <button type="button" className="btn sm" onClick={() => setRefOpen(false)} disabled={refBusy}>
                          {t('contact.cancel')}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </section>
            </aside>
          </div>

          {qualifyOpen && (
            <CarrierMatchApp
              lead={{
                id: lead.id,
                name: `${lead.first_name} ${lead.last_name}`.trim(),
                phone: lead.phone_e164 ?? null,
                dnc: Boolean(lead.do_not_contact || lead.dnc),
                state: lead.state ?? null,
                product: lead.product_interest ?? null,
                call_timezones: lead.call_timezones,
                call_window: lead.call_window,
                timezone_label: lead.timezone_label,
              }}
              saved={detail.qualification ?? null}
              chosen={detail.chosen_carrier ?? null}
              canManageCarriers={canDelete}
              onClose={() => setQualifyOpen(false)}
              onSaved={() => {
                setLocalRefresh((r) => r + 1);
                onChanged();
              }}
            />
          )}

          <MessageComposerModal
            open={textOpen}
            channel="sms"
            targets={[{ id: lead.id, name: `${lead.first_name} ${lead.last_name}` }]}
            initialBody={textBody}
            onClose={() => setTextOpen(false)}
            onDone={() => {
              setLocalRefresh((r) => r + 1);
              onChanged();
            }}
          />
          {emailOpen && (
            <EmailLeadModal
              leadId={lead.id}
              leadName={`${lead.first_name} ${lead.last_name}`.trim()}
              emails={detail?.emails ?? []}
              onClose={() => setEmailOpen(false)}
              onDone={() => {
                setLocalRefresh((r) => r + 1);
                onChanged();
              }}
            />
          )}
          {deleteOpen && canDelete && (
            <DeleteLeadsModal
              targets={[{ id: lead.id, name: `${lead.first_name} ${lead.last_name}` }]}
              onClose={() => setDeleteOpen(false)}
              onDone={() => {
                setDeleteOpen(false);
                onChanged();
                onBack();
              }}
            />
          )}
        </>
      )}
    </>
  );
}

// Call scripts chosen for one lead from the shared team library (Settings > Call scripts).
// Any signed-in user can pick which scripts show for the lead.
function ScriptsCard({ leadId, scripts, onChanged }: { leadId: string; scripts: LeadScript[]; onChanged: () => void }) {
  const { t } = useI18n();
  const [openId, setOpenId] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [library, setLibrary] = useState<LeadScript[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset per-lead state when another lead opens.
  useEffect(() => {
    setOpenId(null);
    setChoosing(false);
    setError(null);
  }, [leadId]);

  async function openChooser() {
    setError(null);
    setBusy(true);
    try {
      const res = await api.scripts();
      setLibrary(res.scripts);
      setPicked(new Set(scripts.map((s) => s.id)));
      setChoosing(true);
    } catch {
      setError(t('scripts.error'));
    } finally {
      setBusy(false);
    }
  }

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function savePick() {
    setBusy(true);
    setError(null);
    try {
      await api.setLeadScripts(leadId, Array.from(picked));
      setChoosing(false);
      onChanged();
    } catch {
      setError(t('scripts.error'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api.setLeadScripts(leadId, scripts.filter((s) => s.id !== id).map((s) => s.id));
      if (openId === id) setOpenId(null);
      onChanged();
    } catch {
      setError(t('scripts.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel scriptscard" aria-label={t('scripts.title')}>
      <div className="notehead">
        <h3>{t('scripts.title')}</h3>
        <span className="notecount">{scripts.length}</span>
      </div>
      <div className="scriptbody">
        {error && <div className="form-error" role="alert">{error}</div>}
        {scripts.length === 0 && !choosing && <p className="helper">{t('scripts.empty')}</p>}
        {scripts.length > 0 && (
          <div className="scriptlist">
            {scripts.map((s) => (
              <div key={s.id} className="scriptitem">
                <div className="scripthead">
                  <button
                    type="button"
                    className="scriptname"
                    onClick={() => setOpenId(openId === s.id ? null : s.id)}
                    aria-expanded={openId === s.id}
                  >
                    {openId === s.id ? '▾' : '▸'} {s.name}
                  </button>
                  <div className="scripttools">
                    <button
                      type="button"
                      className="linkbtn dangerlink"
                      onClick={() => void remove(s.id)}
                      disabled={busy}
                    >
                      {t('scripts.remove')}
                    </button>
                  </div>
                </div>
                {openId === s.id && <pre className="scripttext">{s.text}</pre>}
                {s.source_filename && (
                  <small className="scriptsrc">{t('scripts.fileLabel')}: {s.source_filename}</small>
                )}
              </div>
            ))}
          </div>
        )}
        {choosing ? (
          <div className="scriptpick">
            <div className="scriptpick-head">{t('scripts.chooseTitle')}</div>
            {library.length === 0 ? (
              <p className="helper">{t('scripts.noLibrary')}</p>
            ) : (
              <div className="scriptpick-list">
                {library.map((s) => (
                  <label key={s.id} className="scriptpick-row">
                    <input type="checkbox" checked={picked.has(s.id)} onChange={() => toggle(s.id)} />
                    <span>{s.name}</span>
                  </label>
                ))}
              </div>
            )}
            <div className="scriptactions">
              <button type="button" className="btn primary sm" onClick={() => void savePick()} disabled={busy}>
                {busy ? t('scripts.saving') : t('scripts.saveChoice')}
              </button>
              <button type="button" className="btn sm" onClick={() => setChoosing(false)} disabled={busy}>
                {t('contact.cancel')}
              </button>
            </div>
          </div>
        ) : (
          <div>
            <button type="button" className="btn amber sm" onClick={() => void openChooser()} disabled={busy}>
              {t('scripts.choose')}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

// Full contact editor: names, primary email and phone, extra emails and phones
// with labels, residential or business address, phone type and the DNC flag.
const CONTACT_ERROR_KEYS: Record<string, string> = {
  company_required: 'contact.companyRequired',
  name_required: 'contact.nameRequired',
  invalid_email: 'contact.invalidEmail',
  invalid_phone: 'contact.invalidPhone',
  email_in_use: 'contact.emailInUse',
  phone_in_use: 'contact.phoneInUse',
  contact_required: 'contact.contactRequired',
};
const EMAIL_LABELS = ['personal', 'work', 'other'] as const;
const PHONE_LABELS = ['mobile', 'home', 'work', 'other'] as const;

function ContactEditor({ detail, onSaved }: { detail: LeadDetailResponse | null; onSaved: () => void }) {
  const { t } = useI18n();
  const lead = detail?.lead;
  const company = detail?.company ?? null;
  const household = detail?.household ?? null;
  const initialType = lead?.contact_type === 'business' ? 'business' : 'residential';
  const initialAddr = initialType === 'business' ? company : household;

  const [open, setOpen] = useState(false);
  const [firstName, setFirstName] = useState(lead?.first_name ?? '');
  const [lastName, setLastName] = useState(lead?.last_name ?? '');
  const [email, setEmail] = useState(lead?.email ?? '');
  const [phone, setPhone] = useState(lead?.phone_e164 ?? '');
  const [extraEmails, setExtraEmails] = useState<{ label: string; value: string }[]>(() =>
    (detail?.emails ?? []).filter((m) => !m.primary).map((m) => ({ label: m.label ?? 'other', value: m.value })),
  );
  const [extraPhones, setExtraPhones] = useState<{ label: string; value: string }[]>(() =>
    (detail?.phones ?? []).filter((m) => !m.primary).map((m) => ({ label: m.label ?? 'other', value: m.value })),
  );
  const [contactType, setContactType] = useState<'residential' | 'business'>(initialType);
  const [companyName, setCompanyName] = useState(company?.name ?? '');
  const [jobTitle, setJobTitle] = useState(lead?.job_title ?? '');
  const [addressLine, setAddressLine] = useState(initialAddr?.address_line1 ?? '');
  const [city, setCity] = useState(initialAddr?.city ?? lead?.city ?? '');
  const [stateCode, setStateCode] = useState(initialAddr?.state ?? lead?.state ?? '');
  const [zip, setZip] = useState(initialAddr?.zip ?? lead?.zip ?? '');
  const [phoneType, setPhoneType] = useState<'mobile' | 'home' | 'work'>(lead?.phone_type ?? 'mobile');
  const [dnc, setDnc] = useState(Boolean(lead?.dnc));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!lead) return null;

  const labelText = (label: string) => {
    const key = `contact.label.${label}`;
    const text = t(key);
    return text === key ? label : text;
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!lead) return;
    setBusy(true);
    setError(null);
    try {
      const payload: LeadContactPayload = {
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        email: email.trim() || null,
        phone: phone.trim() || null,
        additional_emails: extraEmails
          .map((x) => ({ label: x.label || null, value: x.value.trim() }))
          .filter((x) => x.value.length > 0),
        additional_phones: extraPhones
          .map((x) => ({ label: x.label || null, value: x.value.trim() }))
          .filter((x) => x.value.length > 0),
        contact_type: contactType,
        company_name: contactType === 'business' ? companyName.trim() : null,
        job_title: jobTitle.trim() || null,
        address_line1: addressLine.trim() || null,
        city: city.trim() || null,
        state: stateCode.trim().toUpperCase() || null,
        zip: zip.trim() || null,
        phone_type: phoneType,
        dnc,
      };
      await api.updateLeadContact(lead.id, payload);
      setOpen(false);
      onSaved();
    } catch (err) {
      const code = (err as { code?: string }).code ?? '';
      const key = CONTACT_ERROR_KEYS[code];
      setError(key ? t(key) : t('contact.error'));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div className="contact-edit">
        <button type="button" className="btn sm" onClick={() => setOpen(true)}>{t('contact.edit')}</button>
      </div>
    );
  }

  return (
    <form className="contact-edit" onSubmit={save}>
      <div className="grid2">
        <div className="field">
          <span>{t('contact.firstName')}</span>
          <input value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
        </div>
        <div className="field">
          <span>{t('contact.lastName')}</span>
          <input value={lastName} onChange={(e) => setLastName(e.target.value)} required />
        </div>
      </div>
      <div className="grid2">
        <div className="field">
          <span>{t('contact.email')}</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
        </div>
        <div className="field">
          <span>{t('contact.phone')}</span>
          <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(941) 555-0100" />
        </div>
      </div>
      {extraEmails.length > 0 && (
        <div className="field">
          <span>{t('contact.otherEmails')}</span>
          {extraEmails.map((row, i) => (
            <div className="method-row" key={`email-${i}`}>
              <select
                value={row.label}
                aria-label={t('contact.emailLabel')}
                onChange={(e) => setExtraEmails((prev) => prev.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
              >
                {EMAIL_LABELS.map((l) => (
                  <option key={l} value={l}>{labelText(l)}</option>
                ))}
              </select>
              <input
                type="email"
                value={row.value}
                placeholder={t('contact.emailPh')}
                onChange={(e) => setExtraEmails((prev) => prev.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
              />
              <button
                type="button"
                className="btn sm"
                onClick={() => setExtraEmails((prev) => prev.filter((_, j) => j !== i))}
              >
                {t('contact.remove')}
              </button>
            </div>
          ))}
        </div>
      )}
      <button
        type="button"
        className="btn sm method-add"
        onClick={() => setExtraEmails((prev) => [...prev, { label: 'work', value: '' }])}
      >
        + {t('contact.addEmail')}
      </button>
      {extraPhones.length > 0 && (
        <div className="field">
          <span>{t('contact.otherPhones')}</span>
          {extraPhones.map((row, i) => (
            <div className="method-row" key={`phone-${i}`}>
              <select
                value={row.label}
                aria-label={t('contact.phoneLabel')}
                onChange={(e) => setExtraPhones((prev) => prev.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
              >
                {PHONE_LABELS.map((l) => (
                  <option key={l} value={l}>{labelText(l)}</option>
                ))}
              </select>
              <input
                type="tel"
                value={row.value}
                placeholder="(941) 555-0100"
                onChange={(e) => setExtraPhones((prev) => prev.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
              />
              <button
                type="button"
                className="btn sm"
                onClick={() => setExtraPhones((prev) => prev.filter((_, j) => j !== i))}
              >
                {t('contact.remove')}
              </button>
            </div>
          ))}
        </div>
      )}
      <button
        type="button"
        className="btn sm method-add"
        onClick={() => setExtraPhones((prev) => [...prev, { label: 'home', value: '' }])}
      >
        + {t('contact.addPhone')}
      </button>
      <div className="field">
        <span>{t('contact.type')}</span>
        <select value={contactType} onChange={(e) => setContactType(e.target.value as 'residential' | 'business')}>
          <option value="residential">{t('contact.residential')}</option>
          <option value="business">{t('contact.business')}</option>
        </select>
      </div>
      {contactType === 'business' && (
        <>
          <div className="field">
            <span>{t('contact.company')}</span>
            <input value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder={t('contact.companyPh')} />
          </div>
          <div className="field">
            <span>{t('contact.jobTitle')}</span>
            <input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder={t('contact.jobTitlePh')} />
          </div>
        </>
      )}
      <div className="field">
        <span>{contactType === 'business' ? t('contact.companyAddress') : t('contact.homeAddress')}</span>
        <input value={addressLine} onChange={(e) => setAddressLine(e.target.value)} placeholder={t('contact.addressPh')} />
      </div>
      <div className="grid2">
        <div className="field">
          <span>{t('contact.city')}</span>
          <input value={city} onChange={(e) => setCity(e.target.value)} />
        </div>
        <div className="field">
          <span>{t('contact.state')}</span>
          <input value={stateCode} onChange={(e) => setStateCode(e.target.value)} placeholder="FL" maxLength={2} />
        </div>
      </div>
      <div className="field">
        <span>{t('contact.zip')}</span>
        <input value={zip} onChange={(e) => setZip(e.target.value)} />
      </div>
      <div className="field">
        <span>{t('contact.phoneType')}</span>
        <select value={phoneType} onChange={(e) => setPhoneType(e.target.value as 'mobile' | 'home' | 'work')}>
          <option value="mobile">{t('contact.mobile')}</option>
          <option value="home">{t('contact.home')}</option>
          <option value="work">{t('contact.work')}</option>
        </select>
      </div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, marginBottom: 12 }}>
        <input type="checkbox" checked={dnc} onChange={(e) => setDnc(e.target.checked)} />
        {t('contact.dnc')}
      </label>
      {error && <div className="err" style={{ marginBottom: 8 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          type="submit"
          className="btn primary sm"
          disabled={busy || !firstName.trim() || !lastName.trim() || (contactType === 'business' && !companyName.trim())}
        >
          {busy ? t('contact.saving') : t('contact.save')}
        </button>
        <button type="button" className="btn sm" disabled={busy} onClick={() => setOpen(false)}>{t('contact.cancel')}</button>
      </div>
    </form>
  );
}

// Confirm and delete one or more leads. The server only allows owners and admins.
function DeleteLeadsModal({ targets, onClose, onDone }: { targets: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const one = targets.length === 1;
  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      if (one) await api.deleteLead(targets[0].id);
      else await api.deleteLeads(targets.map((x) => x.id));
      onDone();
    } catch (err) {
      const code = (err as { code?: string }).code;
      setError(code === 'forbidden' ? t('delete.forbidden') : t('delete.error'));
      setBusy(false);
    }
  }
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={t('delete.lead')} onClick={onClose}>
      <div className="modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{one ? t('delete.titleOne').replace('{name}', targets[0]?.name ?? '') : t('delete.titleMany').replace('{n}', String(targets.length))}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('messages.close')}>×</button>
        </div>
        <div className="modal-body">
          <p style={{ margin: '0 0 8px', fontSize: 13 }}>{one ? t('delete.bodyOne') : t('delete.bodyMany')}</p>
          <p className="helper" style={{ margin: 0 }}>{t('delete.note')}</p>
          {error && <div className="form-error" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>{error}</div>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn sm" onClick={onClose} disabled={busy}>{t('delete.cancel')}</button>
          <button type="button" className="btn sm danger" onClick={() => void confirm()} disabled={busy}>
            {busy ? t('delete.deleting') : one ? t('delete.lead') : t('delete.selected')}
          </button>
        </div>
      </div>
    </div>
  );
}
