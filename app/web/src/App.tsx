import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type SessionUser } from './api';
import { useBranding } from './branding';
import { LanguageSwitch, useI18n } from './i18nContext';
import { LeadsPage } from './pages/LeadsPage';
import { PipelinePage } from './pages/PipelinePage';
import { DashboardPage } from './pages/DashboardPage';
import { BookingsPage } from './pages/BookingsPage';
import { SettingsPage } from './pages/SettingsPage';

type View = 'leads' | 'bookings' | 'pipeline' | 'dashboard' | 'settings' | 'soon';

const NAV: { group: string; items: { view: View; key: string; ic: string; later?: boolean }[] }[] = [
  {
    group: 'nav.work',
    items: [
      { view: 'leads', key: 'nav.leads', ic: '◆' },
      { view: 'bookings', key: 'nav.bookings', ic: '◷' },
      { view: 'pipeline', key: 'nav.pipeline', ic: '▤' },
      { view: 'dashboard', key: 'nav.dashboard', ic: '▲' },
      { view: 'soon', key: 'nav.inbox', ic: '☎', later: true },
      { view: 'soon', key: 'nav.calls', ic: '✆', later: true },
    ],
  },
  {
    group: 'nav.book',
    items: [
      { view: 'soon', key: 'nav.applications', ic: '▢', later: true },
      { view: 'soon', key: 'nav.policies', ic: '★', later: true },
      { view: 'soon', key: 'nav.commissions', ic: '⚑', later: true },
    ],
  },
  {
    group: 'nav.grow',
    items: [
      { view: 'soon', key: 'nav.coach', ic: '◎', later: true },
      { view: 'soon', key: 'nav.reports', ic: '▦', later: true },
      { view: 'settings', key: 'nav.settings', ic: '⚙' },
    ],
  },
];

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

function LoginPage({ onLogin }: { onLogin: (user: SessionUser) => void }) {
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
        <div className="login-top">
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

function Shell({ user, onLogout }: { user: SessionUser; onLogout: () => void }) {
  const { t, lang } = useI18n();
  const [view, setView] = useState<View>('leads');
  const [query, setQuery] = useState('');

  // Keep the owner's saved language in sync with the account.
  useEffect(() => {
    api.setLocale(lang).catch(() => {});
  }, [lang]);

  return (
    <div className="app">
      <aside className="side">
        <BrandMark />
        {NAV.map((group) => (
          <div key={group.group}>
            <div className="navlabel">{t(group.group)}</div>
            {group.items.map((item) => {
              const active = item.later ? view === 'soon' : view === item.view;
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`navbtn${active ? ' on' : ''}`}
                  onClick={() => setView(item.view)}
                >
                  <span className="ic">{item.ic}</span>
                  {t(item.key)}
                  {item.later && <span className="pill soft">{t('nav.later')}</span>}
                </button>
              );
            })}
          </div>
        ))}
        <div className="sidefoot">{t('nav.footer')}</div>
      </aside>

      <div className="main">
        <div className="top">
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
          {view === 'leads' && <LeadsPage query={query} />}
          {view === 'bookings' && <BookingsPage />}
          {view === 'pipeline' && <PipelinePage />}
          {view === 'dashboard' && <DashboardPage />}
          {view === 'settings' && <SettingsPage />}
          {view === 'soon' && <SoonPage onBack={() => setView('leads')} />}
        </div>
      </div>
    </div>
  );
}

export function App() {
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined);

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
    return <LoginPage onLogin={setUser} />;
  }
  return (
    <Shell
      user={user}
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
