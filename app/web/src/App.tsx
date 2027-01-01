import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type AppointmentAlertPopup, type SessionUser } from './api';
import { useBranding } from './branding';
import { LanguageSwitch, useI18n } from './i18nContext';
import { LeadsPage } from './pages/LeadsPage';
import { BusinessPage } from './pages/BusinessPage';
import { PipelinePage } from './pages/PipelinePage';
import { DashboardPage } from './pages/DashboardPage';
import { BookingsPage } from './pages/BookingsPage';
import { SettingsPage } from './pages/SettingsPage';
import { AutomationsPage } from './pages/AutomationsPage';
import { GrowthPage } from './pages/GrowthPage';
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
import { Icon, type IconName } from './components/Icon';
import { EmptyState } from './components/EmptyState';
import { CommandPalette } from './components/CommandPalette';
import { NAV_GROUPS, SETTINGS_ITEM, type NavItem, type View } from './nav';
import { navigateTo, paramsToRecord, parseRoute, replaceTo, type Route } from './router';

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

const SIDE_KEY = 'aqtively_side_open';
const DIM_KEY = 'aqtively_dim';
const NAV_ORDER_KEY = 'aqtively_nav_order_v2';
const LATER_ICON: Record<string, IconName> = { applications: 'file', policies: 'shield', commissions: 'dollar' };

type NavOrder = Record<string, string[]>;

function defaultNavOrder(): NavOrder {
  const out: NavOrder = {};
  for (const g of NAV_GROUPS) out[g.key] = g.items.map((i) => i.id);
  return out;
}

// Saved sidebar order. Each group keeps its own list, and an item can move to another group.
function loadNavOrder(): NavOrder {
  const base = defaultNavOrder();
  const known = new Set(NAV_GROUPS.flatMap((g) => g.items).map((i) => i.id));
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(NAV_ORDER_KEY) ?? 'null');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const saved = raw as Record<string, unknown>;
      const seen = new Set<string>();
      const out: NavOrder = {};
      for (const g of NAV_GROUPS) {
        const rawList = saved[g.key];
        const list: unknown[] = Array.isArray(rawList) ? rawList : [];
        out[g.key] = list.filter((id): id is string => typeof id === 'string' && known.has(id) && !seen.has(id));
        for (const id of out[g.key]) seen.add(id);
      }
      for (const g of NAV_GROUPS) {
        for (const item of g.items) if (!seen.has(item.id)) out[g.key].push(item.id);
      }
      return out;
    }
  } catch {
    // ignore storage errors
  }
  return base;
}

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
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [agency, setAgency] = useState('');
  const [fullName, setFullName] = useState('');
  const [plan, setPlan] = useState<'starter' | 'growth' | 'agency'>('growth');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'signup') {
        const res = await api.signup({
          agency_name: agency.trim(),
          full_name: fullName.trim(),
          email: email.trim(),
          password,
          plan,
        });
        onLogin(res.user);
        return;
      }
      const res = await api.login(email.trim(), password);
      if (!hasSavedLang() && (res.user.locale === 'es' || res.user.locale === 'en')) {
        setLang(res.user.locale);
      }
      onLogin(res.user);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'invalid_credentials') setError(t('login.invalid'));
        else if (err.code === 'too_many_attempts') setError(t('login.throttled'));
        else if (err.code === 'email_in_use') setError(t('login.emailInUse'));
        else if (mode === 'signup') setError(err.detail || t('login.signupError'));
        else setError(t('login.error'));
      } else {
        setError(mode === 'signup' ? t('login.signupError') : t('login.error'));
      }
    } finally {
      setBusy(false);
    }
  }

  function switchMode(next: 'login' | 'signup') {
    setMode(next);
    setError(null);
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
            className="btn sm iconbtn"
            onClick={onToggleDim}
            aria-pressed={dim}
            title={t(dim ? 'top.bright' : 'top.dim')}
            aria-label={t(dim ? 'top.bright' : 'top.dim')}
          >
            <Icon name={dim ? 'sun' : 'moon'} size={15} />
          </button>
          <LanguageSwitch />
        </div>
        <div className="login-box">
          <h2>{t(mode === 'signup' ? 'login.signupTitle' : 'login.title')}</h2>
          <p className="sub">{t(mode === 'signup' ? 'login.signupSub' : 'login.subtitle')}</p>
          {error && <div className="form-error" role="alert">{error}</div>}
          <form onSubmit={submit}>
            {mode === 'signup' && (
              <>
                <div className="field">
                  <label htmlFor="signup-agency">{t('login.agency')}</label>
                  <input
                    id="signup-agency"
                    autoComplete="organization"
                    value={agency}
                    onChange={(e) => setAgency(e.target.value)}
                    maxLength={100}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="signup-name">{t('login.fullName')}</label>
                  <input
                    id="signup-name"
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    maxLength={120}
                    required
                  />
                </div>
              </>
            )}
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
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                minLength={mode === 'signup' ? 8 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            {mode === 'signup' && (
              <div className="field">
                <label htmlFor="signup-plan">{t('login.plan')}</label>
                <select id="signup-plan" value={plan} onChange={(e) => setPlan(e.target.value as 'starter' | 'growth' | 'agency')}>
                  <option value="starter">{t('login.planStarter')}</option>
                  <option value="growth">{t('login.planGrowth')}</option>
                  <option value="agency">{t('login.planAgency')}</option>
                </select>
                <p className="login-note">{t('login.planNote')}</p>
              </div>
            )}
            <button className="btn primary block" type="submit" disabled={busy}>
              {busy
                ? t(mode === 'signup' ? 'login.signupSubmitting' : 'login.submitting')
                : t(mode === 'signup' ? 'login.signupSubmit' : 'login.submit')}
            </button>
          </form>
          <p className="login-note">
            <button type="button" className="btn sm" onClick={() => switchMode(mode === 'signup' ? 'login' : 'signup')}>
              {t(mode === 'signup' ? 'login.haveAccount' : 'login.needAccount')}
            </button>
          </p>
          {mode === 'login' && <p className="login-note">{t('login.demoNote')}</p>}
        </div>
      </div>
    </div>
  );
}

function SoonPage({ feature, onBack }: { feature: string; onBack: () => void }) {
  const { t } = useI18n();
  const icon = LATER_ICON[feature] ?? 'sparkles';
  const label = t(`nav.${feature}`);
  const title = label === `nav.${feature}` ? t('soon.title') : label;
  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{title}</h1>
          <p>{t('leads.laterTitle')}</p>
        </div>
        <div className="head-actions">
          <button className="btn" type="button" onClick={onBack}>
            <Icon name="arrowLeft" size={15} /> {t('soon.back')}
          </button>
        </div>
      </div>
      <div className="panel">
        <EmptyState
          icon={icon}
          title={title}
          body={t('soon.apps')}
          actions={
            <button className="btn primary" type="button" onClick={onBack}>
              {t('soon.back')}
            </button>
          }
        />
      </div>
    </>
  );
}

function Shell({ user, onLogout, dim, onToggleDim }: { user: SessionUser; onLogout: () => void; dim: boolean; onToggleDim: () => void }) {
  const { t, lang } = useI18n();
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [sideOpen, setSideOpen] = useState(loadSideOpen);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [alertCount, setAlertCount] = useState(0);
  const [navOrder, setNavOrder] = useState<NavOrder>(loadNavOrder);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const { view, params } = route;
  const query = view === 'leads' ? params.get('q') ?? '' : '';
  const openLeadId = view === 'leads' ? params.get('lead') : null;
  const autoNew = view === 'leads' && params.get('new') === '1';
  const autoImport = view === 'leads' && params.get('import') === '1';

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

  function go(next: View, nextParams?: Record<string, string>) {
    navigateTo(next, nextParams);
    if (window.innerWidth <= 900) {
      setSideOpen(false);
      saveSideOpen(false);
    }
    setPaletteOpen(false);
    setUserMenuOpen(false);
  }

  function replaceCurrentParams(sp: URLSearchParams) {
    replaceTo(view, paramsToRecord(sp));
  }

  // Deep link for a lead: keep the URL in sync without creating extra Back steps.
  function setLeadParam(id: string | null) {
    const sp = new URLSearchParams(params);
    if (id) sp.set('lead', id);
    else sp.delete('lead');
    sp.delete('new');
    sp.delete('import');
    replaceCurrentParams(sp);
  }

  function clearParam(key: string) {
    const sp = new URLSearchParams(params);
    sp.delete(key);
    replaceCurrentParams(sp);
  }

  function coachTabChange(tab: string) {
    const sp = new URLSearchParams(params);
    if (tab === 'roleplay') sp.delete('tab');
    else sp.set('tab', tab);
    replaceCurrentParams(sp);
  }

  // URL routing: hash changes from links, Back/Forward and deep links.
  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Keep the owner's saved language in sync with the account.
  useEffect(() => {
    api.setLocale(lang).catch(() => {});
  }, [lang]);

  // Cmd/Ctrl+K opens the search palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Close the avatar menu on an outside click or Escape.
  useEffect(() => {
    if (!userMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setUserMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUserMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [userMenuOpen]);

  // Due appointment alerts for the bell badge.
  useEffect(() => {
    let cancel = false;
    const load = () => {
      api
        .appointmentAlerts()
        .then((r) => {
          if (!cancel) setAlertCount(r.popups.length);
        })
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 30000);
    window.addEventListener('aqtively:alerts', load);
    window.addEventListener('focus', load);
    return () => {
      cancel = true;
      window.clearInterval(timer);
      window.removeEventListener('aqtively:alerts', load);
      window.removeEventListener('focus', load);
    };
  }, []);

  const isActive = (item: NavItem) =>
    item.later ? view === 'soon' && params.get('feature') === item.id : view === item.view;

  const navById = new Map(NAV_GROUPS.flatMap((g) => g.items).map((i) => [i.id, i]));

  function moveNavItem(id: string, targetId: string) {
    if (id === targetId) return;
    setNavOrder((prev) => {
      let fromKey: string | null = null;
      let toKey: string | null = null;
      for (const key of Object.keys(prev)) {
        if (prev[key].includes(id)) fromKey = key;
        if (prev[key].includes(targetId)) toKey = key;
      }
      if (!fromKey || !toKey) return prev;
      const next: NavOrder = {};
      for (const key of Object.keys(prev)) next[key] = [...prev[key]];
      next[fromKey] = next[fromKey].filter((x) => x !== id);
      const at = next[toKey].indexOf(targetId);
      next[toKey].splice(at < 0 ? next[toKey].length : at, 0, id);
      try {
        localStorage.setItem(NAV_ORDER_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  const renderNavItem = (item: NavItem) => {
    const active = isActive(item);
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
          if (id && id !== item.id) moveNavItem(id, item.id);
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
          aria-current={active ? 'page' : undefined}
          title={t('nav.dragHint')}
          onClick={() => go(item.view, item.later ? { feature: item.id } : undefined)}
        >
          <span className="grip" aria-hidden="true">⋮⋮</span>
          <span className="navico">
            <Icon name={item.icon} size={17} />
          </span>
          <span className="navtxt">{t(item.key)}</span>
          {item.later && <span className="pill soft">{t('nav.later')}</span>}
        </button>
      </div>
    );
  };

  return (
    <div className={`app${sideOpen ? '' : ' side-closed'}`}>
      {sideOpen && (
        <button type="button" className="side-scrim" aria-label={t('top.toggleSide')} onClick={toggleSide} />
      )}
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
            <Icon name="x" size={15} />
          </button>
        </div>
        <nav className="sidenav" aria-label={t('top.menu')}>
          {NAV_GROUPS.map((group) => {
            const items = (navOrder[group.key] ?? [])
              .map((id) => navById.get(id))
              .filter((i): i is NavItem => Boolean(i));
            if (items.length === 0) return null;
            return (
              <div className="navgroup" key={group.key}>
                <div className="navlabel">{t(group.key)}</div>
                {items.map(renderNavItem)}
              </div>
            );
          })}
          <div className="navgroup navgroup-end">{renderNavItem(SETTINGS_ITEM)}</div>
        </nav>
        <div className="sidefoot">
          <div className="sidefoot-user">
            <span className="avatar sm">{initials(user.full_name)}</span>
            <span className="sidefoot-who">
              <b>{user.full_name}</b>
              <small>{user.role}</small>
            </span>
          </div>
          <span className="sidefoot-note">{t('nav.footer')}</span>
        </div>
      </aside>

      <div className="main">
        <header className="top">
          <button
            type="button"
            className="btn sm iconbtn side-toggle"
            onClick={toggleSide}
            aria-label={t('top.toggleSide')}
            aria-expanded={sideOpen}
            title={t('top.toggleSide')}
          >
            <Icon name="menu" size={17} />
          </button>
          <button type="button" className="topsearch" onClick={() => setPaletteOpen(true)} aria-label={t('palette.title')}>
            <Icon name="search" size={16} />
            <span>{t('top.search')}</span>
            <kbd>⌘K</kbd>
          </button>
          <div className="spacer" />
          <button
            type="button"
            className="btn sm iconbtn topbell"
            onClick={() => go('bookings')}
            aria-label={t('top.alerts')}
            title={t('top.alerts')}
          >
            <Icon name="bell" size={16} />
            {alertCount > 0 && <span className="bellcount">{alertCount}</span>}
          </button>
          <button
            type="button"
            className="btn sm iconbtn themebtn"
            onClick={onToggleDim}
            aria-pressed={dim}
            title={t(dim ? 'top.bright' : 'top.dim')}
            aria-label={t('top.theme')}
          >
            <Icon name={dim ? 'sun' : 'moon'} size={16} />
            <span className="btnlabel">{t(dim ? 'top.bright' : 'top.dim')}</span>
          </button>
          <LanguageSwitch />
          <div className="usermenu" ref={menuRef}>
            <button
              type="button"
              className="usermenu-btn"
              onClick={() => setUserMenuOpen((o) => !o)}
              aria-haspopup="menu"
              aria-expanded={userMenuOpen}
              aria-label={t('top.account')}
            >
              <span className="avatar">{initials(user.full_name)}</span>
              <span className="usermenu-name">
                <b>{user.full_name}</b>
                <small>{user.role}</small>
              </span>
              <Icon name="chevronDown" size={14} />
            </button>
            {userMenuOpen && (
              <div className="usermenu-pop" role="menu">
                <div className="usermenu-head">
                  <b>{user.full_name}</b>
                  <small>{user.email}</small>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="usermenu-item"
                  onClick={() => {
                    setUserMenuOpen(false);
                    go('settings');
                  }}
                >
                  <Icon name="settings" size={16} />
                  {t('nav.settings')}
                </button>
                <div className="usermenu-sep" />
                <button type="button" role="menuitem" className="usermenu-item danger" onClick={onLogout}>
                  <Icon name="logout" size={16} />
                  {t('top.logout')}
                </button>
              </div>
            )}
          </div>
        </header>

        <div className="view">
          {view === 'leads' && (
            <LeadsPage
              query={query}
              role={user.role}
              canDeleteLeads={Boolean(user.can_delete_leads)}
              openLeadId={openLeadId}
              autoNew={autoNew}
              autoImport={autoImport}
              onOpenLead={setLeadParam}
              onClearParam={clearParam}
            />
          )}
          {view === 'business' && <BusinessPage />}
          {view === 'bookings' && <BookingsPage />}
          {view === 'pipeline' && <PipelinePage go={go} />}
          {view === 'dashboard' && <DashboardPage user={user} go={go} />}
          {view === 'inbox' && <InboxPage />}
          {view === 'calls' && <CallsPage />}
          {view === 'live' && <LiveCallPage initialLeadId={params.get('lead')} />}
          {view === 'voice' && <VoiceCallsPage onOpenBookings={() => go('bookings')} />}
          {view === 'dialer' && <DialerPage />}
          {view === 'jdi' && <JdiPage role={user.role} />}
          {view === 'email' && <EmailPage />}
          {view === 'assistant' && <AssistantPage />}
          {view === 'coach' && (
            <CoachPage role={user.role} initialTab={params.get('tab')} onTabChange={coachTabChange} initialLeadId={params.get('lead')} initialBusinessId={params.get('business')} />
          )}
          {view === 'media' && <MediaStudioPage />}
          {view === 'reports' && <ReportsPage />}
          {view === 'automations' && <AutomationsPage role={user.role} />}
          {view === 'growth' && <GrowthPage role={user.role} initialTab={params.get('tab')} />}
          {view === 'settings' && <SettingsPage role={user.role} />}
          {view === 'soon' && <SoonPage feature={params.get('feature') ?? 'applications'} onBack={() => go('leads')} />}
        </div>
        <DialRetryBar />
        <BridgeCallBar />
        <AppointmentAlertHost />
        <CommandPalette open={paletteOpen} role={user.role} onClose={() => setPaletteOpen(false)} go={go} />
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
