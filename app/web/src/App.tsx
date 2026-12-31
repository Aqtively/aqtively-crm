import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type AppointmentAlertPopup, type SessionUser } from './api';
import { useBranding } from './branding';
import { LanguageSwitch, useI18n } from './i18nContext';
import { LeadsPage } from './pages/LeadsPage';
import { PipelinePage } from './pages/PipelinePage';
import { DashboardPage } from './pages/DashboardPage';
import { BookingsPage } from './pages/BookingsPage';
import { SettingsPage } from './pages/SettingsPage';
import { InboxPage } from './pages/InboxPage';
import { CallsPage } from './pages/CallsPage';
import { ReportsPage } from './pages/ReportsPage';
import { AssistantPage } from './pages/AssistantPage';
import { CoachPage } from './pages/CoachPage';
import { MediaStudioPage } from './pages/MediaStudioPage';
import { LiveCallPage } from './pages/LiveCallPage';
import { VoiceCallsPage } from './pages/VoiceCallsPage';
import { DialerPage } from './pages/DialerPage';
import { JdiPage } from './pages/JdiPage';
import { EmailPage } from './pages/EmailPage';
import { DialRetryBar } from './components/DialRetryBar';
import { BridgeCallBar } from './components/BridgeCallBar';

/** Shows due appointment alert popups on screen until the user clicks OK. */
function AppointmentAlertHost() {
  const { t } = useI18n();
  const [popups, setPopups] = useState<AppointmentAlertPopup[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancel = false;
    const load = () => {
      api
        .appointmentAlerts()
        .then((r) => {
          if (!cancel) setPopups(r.popups);
        })
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 15000);
    const onAlerts = () => load();
    const onFocus = () => load();
    window.addEventListener('aqtively:alerts', onAlerts);
    window.addEventListener('focus', onFocus);
    return () => {
      cancel = true;
      window.clearInterval(timer);
      window.removeEventListener('aqtively:alerts', onAlerts);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  async function ack(id: string) {
    setBusy(true);
    try {
      await api.ackAppointmentAlert(id);
      setPopups((prev) => prev.filter((p) => p.id !== id));
      const r = await api.appointmentAlerts();
      setPopups(r.popups);
    } catch {
      // Keep the popup if the click could not be saved.
    } finally {
      setBusy(false);
    }
  }

  const current = popups[0];
  if (!current) return null;
  return (
    <div className="modal-back alertpop-back" role="alertdialog" aria-modal="true" aria-label={t('alerts.popupTitle')}>
      <div className="modal alertpop" style={{ maxWidth: 430 }}>
        <div className="modal-head">
          <h2>⏰ {t('alerts.popupTitle')}</h2>
        </div>
        <div className="modal-body">
          <p className="alertpop-msg">{current.message}</p>
          {popups.length > 1 && <p className="muted">{t('alerts.more').replace('{n}', String(popups.length - 1))}</p>}
        </div>
        <div className="modal-foot" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void ack(current.id)}>
            {t('alerts.ok')}
          </button>
        </div>
      </div>
    </div>
  );
}

type View = 'leads' | 'bookings' | 'pipeline' | 'dashboard' | 'inbox' | 'calls' | 'live' | 'voice' | 'dialer' | 'jdi' | 'email' | 'assistant' | 'coach' | 'media' | 'reports' | 'settings' | 'soon';

type NavItem = { id: string; view: View; key: string; ic: string; later?: boolean };

// One flat menu. Every subject can be dragged to a new position; the order is saved in this browser.
const NAV_ITEMS: NavItem[] = [
  { id: 'leads', view: 'leads', key: 'nav.leads', ic: '◆' },
  { id: 'bookings', view: 'bookings', key: 'nav.bookings', ic: '◷' },
  { id: 'pipeline', view: 'pipeline', key: 'nav.pipeline', ic: '▤' },
  { id: 'dashboard', view: 'dashboard', key: 'nav.dashboard', ic: '▲' },
  { id: 'inbox', view: 'inbox', key: 'nav.inbox', ic: '☎' },
  { id: 'calls', view: 'calls', key: 'nav.calls', ic: '✆' },
  { id: 'live', view: 'live', key: 'nav.live', ic: '◉' },
  { id: 'voice', view: 'voice', key: 'nav.voice', ic: '☏' },
  { id: 'dialer', view: 'dialer', key: 'nav.dialer', ic: '⇶' },
  { id: 'jdi', view: 'jdi', key: 'nav.jdi', ic: '☏' },
  { id: 'email', view: 'email', key: 'nav.email', ic: '✉' },
  { id: 'assistant', view: 'assistant', key: 'nav.assistant', ic: '✦' },
  { id: 'coach', view: 'coach', key: 'nav.coach', ic: '◎' },
  { id: 'media', view: 'media', key: 'nav.media', ic: '▶' },
  { id: 'reports', view: 'reports', key: 'nav.reports', ic: '▦' },
  { id: 'applications', view: 'soon', key: 'nav.applications', ic: '▢', later: true },
  { id: 'policies', view: 'soon', key: 'nav.policies', ic: '★', later: true },
  { id: 'commissions', view: 'soon', key: 'nav.commissions', ic: '⚑', later: true },
  { id: 'settings', view: 'settings', key: 'nav.settings', ic: '⚙' },
];

const NAV_ORDER_KEY = 'aqtively_nav_order';
const SIDE_KEY = 'aqtively_side_open';
const DIM_KEY = 'aqtively_dim';

function loadDim(): boolean {
  try {
    const saved = localStorage.getItem(DIM_KEY);
    if (saved === '0' || saved === '1') return saved === '1';
  } catch {
    // ignore storage errors
  }
  return false;
}

function applyDim(on: boolean): void {
  document.documentElement.classList.toggle('dim', on);
}

function loadOrder(): string[] {
  const known = NAV_ITEMS.map((i) => i.id);
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(NAV_ORDER_KEY) ?? '[]');
    if (Array.isArray(saved)) {
      const kept = saved.filter((id): id is string => typeof id === 'string' && known.includes(id));
      return [...kept, ...known.filter((id) => !kept.includes(id))];
    }
  } catch {
    // ignore storage errors
  }
  return known;
}

function loadSideOpen(): boolean {
  try {
    const saved = localStorage.getItem(SIDE_KEY);
    if (saved === '0' || saved === '1') return saved === '1';
  } catch {
    // ignore storage errors
  }
  return window.innerWidth > 900;
}

function hasSavedLang(): boolean {
  try {
    return Boolean(localStorage.getItem('aqtively_lang'));
  } catch {
    return false;
  }
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() ?? '')
    .join('');
}

function BrandMark() {
  const { branding } = useBranding();
  const { t } = useI18n();
  const initial = (branding.brand_name.trim()[0] ?? 'A').toUpperCase();
  return (
    <div className="brand">
      <div className="logo">{branding.logo_url ? <img src={branding.logo_url} alt="" /> : initial}</div>
      <div>
        <b>{branding.brand_name}</b>
        <small>{branding.brand_tagline || t('app.tagline')}</small>
      </div>
    </div>
  );
}

function LoginPage({ onLogin, dim, onToggleDim }: { onLogin: (user: SessionUser) => void; dim: boolean; onToggleDim: () => void }) {
  const { t, setLang } = useI18n();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.login(email.trim(), password);
      if (!hasSavedLang() && (res.user.locale === 'es' || res.user.locale === 'en')) {
        setLang(res.user.locale);
      }
      onLogin(res.user);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'invalid_credentials') setError(t('login.invalid'));
        else if (err.code === 'too_many_attempts') setError(t('login.throttled'));
        else setError(t('login.error'));
      } else {
        setError(t('login.error'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-brand">
        <BrandMark />
        <h1>{t('login.headline')}</h1>
        <ul>
          <li>{t('login.brand1')}</li>
          <li>{t('login.brand2')}</li>
          <li>{t('login.brand3')}</li>
        </ul>
        <div className="foot">{t('app.demoBadge')}</div>
      </div>
      <div className="login-side">
        <div className="login-top" style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, alignItems: 'center' }}>
          <button
            type="button"
            className="btn sm"
            onClick={onToggleDim}
            aria-pressed={dim}
            title={t(dim ? 'top.bright' : 'top.dim')}
          >
            ◐
          </button>
          <LanguageSwitch />
        </div>
        <div className="login-box">
          <h2>{t('login.title')}</h2>
          <p className="sub">{t('login.subtitle')}</p>
          {error && <div className="form-error" role="alert">{error}</div>}
          <form onSubmit={submit}>
            <div className="field">
              <label htmlFor="login-email">{t('login.email')}</label>
              <input
                id="login-email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="login-password">{t('login.password')}</label>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            <button className="btn primary block" type="submit" disabled={busy}>
              {busy ? t('login.submitting') : t('login.submit')}
            </button>
          </form>
          <p className="login-note">{t('login.demoNote')}</p>
        </div>
      </div>
    </div>
  );
}

function SoonPage({ onBack }: { onBack: () => void }) {
  const { t } = useI18n();
  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('soon.title')}</h1>
          <p>{t('leads.laterTitle')}</p>
        </div>
        <div className="head-actions">
          <button className="btn" type="button" onClick={onBack}>← {t('soon.back')}</button>
        </div>
      </div>
      <div className="panel panelpad" style={{ maxWidth: 760 }}>
        <p style={{ margin: '0 0 8px' }}>{t('soon.inbox')}</p>
        <p style={{ margin: '0 0 8px' }}>{t('soon.apps')}</p>
        <p style={{ margin: '0 0 8px' }}>{t('soon.coach')}</p>
        <p style={{ margin: 0 }}>{t('soon.reports')}</p>
      </div>
    </>
  );
}

function Shell({ user, onLogout, dim, onToggleDim }: { user: SessionUser; onLogout: () => void; dim: boolean; onToggleDim: () => void }) {
  const { t, lang } = useI18n();
  const [view, setView] = useState<View>('leads');
  const [query, setQuery] = useState('');
  const [sideOpen, setSideOpen] = useState(loadSideOpen);
  const [order, setOrder] = useState<string[]>(loadOrder);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  function saveSideOpen(open: boolean) {
    try {
      localStorage.setItem(SIDE_KEY, open ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }

  function toggleSide() {
    const next = !sideOpen;
    setSideOpen(next);
    saveSideOpen(next);
  }

  function moveItem(id: string, targetId: string) {
    setOrder((prev) => {
      const from = prev.indexOf(id);
      const to = prev.indexOf(targetId);
      if (from < 0 || to < 0 || from === to) return prev;
      const next = [...prev];
      next.splice(from, 1);
      next.splice(to, 0, id);
      try {
        localStorage.setItem(NAV_ORDER_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  function pickView(next: View) {
    setView(next);
    if (window.innerWidth <= 900 && sideOpen) {
      setSideOpen(false);
      saveSideOpen(false);
    }
  }

  const byId = new Map(NAV_ITEMS.map((i) => [i.id, i]));
  const orderedItems = order.map((id) => byId.get(id)).filter((i): i is NavItem => Boolean(i));

  // Keep the owner's saved language in sync with the account.
  useEffect(() => {
    api.setLocale(lang).catch(() => {});
  }, [lang]);

  return (
    <div className={`app${sideOpen ? '' : ' side-closed'}`}>
      <aside className="side">
        <div className="side-head">
          <BrandMark />
          <button
            type="button"
            className="side-close"
            onClick={toggleSide}
            aria-label={t('top.toggleSide')}
            title={t('top.toggleSide')}
          >
            ✕
          </button>
        </div>
        {orderedItems.map((item) => {
          const active = item.later ? view === 'soon' : view === item.view;
          return (
            <div
              key={item.id}
              className={`navitem${dragId === item.id ? ' dragging' : ''}${overId === item.id && dragId !== item.id ? ' dragover' : ''}`}
              draggable
              onDragStart={(e) => {
                setDragId(item.id);
                e.dataTransfer.effectAllowed = 'move';
                try {
                  e.dataTransfer.setData('text/plain', item.id);
                } catch {
                  // ignore
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragId && overId !== item.id) setOverId(item.id);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const id = dragId || e.dataTransfer.getData('text/plain');
                if (id && id !== item.id) moveItem(id, item.id);
                setDragId(null);
                setOverId(null);
              }}
              onDragEnd={() => {
                setDragId(null);
                setOverId(null);
              }}
            >
              <button
                type="button"
                className={`navbtn${active ? ' on' : ''}`}
                onClick={() => pickView(item.view)}
                title={t('nav.dragHint')}
              >
                <span className="grip" aria-hidden="true">⋮⋮</span>
                <span className="ic">{item.ic}</span>
                {t(item.key)}
                {item.later && <span className="pill soft">{t('nav.later')}</span>}
              </button>
            </div>
          );
        })}
        <div className="sidefoot">{t('nav.footer')}</div>
      </aside>

      <div className="main">
        <div className="top">
          <button
            type="button"
            className="btn sm side-toggle"
            onClick={toggleSide}
            aria-label={t('top.toggleSide')}
            aria-expanded={sideOpen}
            title={t('top.toggleSide')}
          >
            ☰
          </button>
          <div className="search">
            <span>⌕</span>
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (view !== 'leads') setView('leads');
              }}
              onFocus={() => {
                if (view !== 'leads') setView('leads');
              }}
              placeholder={t('top.search')}
              aria-label={t('top.search')}
            />
          </div>
          <div className="spacer" />
          <button
            type="button"
            className="btn sm"
            onClick={onToggleDim}
            aria-pressed={dim}
            title={t(dim ? 'top.bright' : 'top.dim')}
          >
            ◐
          </button>
          <LanguageSwitch />
          <button
            type="button"
            className="btn sm"
            onClick={onLogout}
            title={t('top.logout')}
          >
            {t('top.logout')}
          </button>
          <div className="avatar" title={user.full_name}>{initials(user.full_name)}</div>
        </div>

        <div className="view">
          {view === 'leads' && <LeadsPage query={query} role={user.role} canDeleteLeads={Boolean(user.can_delete_leads)} />}
          {view === 'bookings' && <BookingsPage />}
          {view === 'pipeline' && <PipelinePage />}
          {view === 'dashboard' && <DashboardPage />}
          {view === 'inbox' && <InboxPage />}
          {view === 'calls' && <CallsPage />}
          {view === 'live' && <LiveCallPage />}
          {view === 'voice' && <VoiceCallsPage onOpenBookings={() => setView('bookings')} />}
          {view === 'dialer' && <DialerPage />}
          {view === 'jdi' && <JdiPage role={user.role} />}
          {view === 'email' && <EmailPage />}
          {view === 'assistant' && <AssistantPage />}
          {view === 'coach' && <CoachPage role={user.role} />}
          {view === 'media' && <MediaStudioPage />}
          {view === 'reports' && <ReportsPage />}
          {view === 'settings' && <SettingsPage role={user.role} />}
          {view === 'soon' && <SoonPage onBack={() => setView('leads')} />}
        </div>
        <DialRetryBar />
        <BridgeCallBar />
        <AppointmentAlertHost />
      </div>
    </div>
  );
}

export function App() {
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined);
  const [dim, setDim] = useState(loadDim);

  useEffect(() => {
    applyDim(dim);
    try {
      localStorage.setItem(DIM_KEY, dim ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [dim]);

  useEffect(() => {
    api
      .me()
      .then((r) => setUser(r.user))
      .catch(() => setUser(null));
  }, []);

  if (user === undefined) {
    return <div className="boot">…</div>;
  }
  if (!user) {
    return <LoginPage onLogin={setUser} dim={dim} onToggleDim={() => setDim((d) => !d)} />;
  }
  return (
    <Shell
      user={user}
      dim={dim}
      onToggleDim={() => setDim((d) => !d)}
      onLogout={async () => {
        try {
          await api.logout();
        } finally {
          setUser(null);
        }
      }}
    />
  );
}
