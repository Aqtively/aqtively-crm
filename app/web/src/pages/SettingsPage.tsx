import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, ApiError, type BillingState, type Branding, type IntegrationSettings, type PlanDef } from '../api';
import { applyBranding, DEFAULT_BRANDING, useBranding } from '../branding';
import { useI18n } from '../i18nContext';
import { ScriptLibrary } from '../components/ScriptLibrary';
import { CallSettings } from '../components/CallSettings';
import { TeamSettings } from '../components/TeamSettings';
import { PushNotifications } from '../components/PushSettings';
import { Hint } from '../components/Hint';

const PRESETS: { key: string; color_primary: string; color_accent: string; color_bg: string }[] = [
  { key: 'default', color_primary: '#0f1e3d', color_accent: '#f0a020', color_bg: '#f4f6fb' },
  { key: 'ocean', color_primary: '#0b3b5c', color_accent: '#22b8cf', color_bg: '#f2f8fb' },
  { key: 'forest', color_primary: '#123d2b', color_accent: '#e0a526', color_bg: '#f3f7f3' },
  { key: 'crimson', color_primary: '#4a1420', color_accent: '#f08a5d', color_bg: '#faf5f4' },
  { key: 'graphite', color_primary: '#1f2937', color_accent: '#8b5cf6', color_bg: '#f5f6f8' },
];

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_LOGO_BYTES = 200 * 1024;

export function SettingsPage({ role }: { role: string }) {
  const { t } = useI18n();
  const isAdmin = role === 'owner' || role === 'admin';
  const { branding, setBranding } = useBranding();
  const [draft, setDraft] = useState<Branding>(branding);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationSettings | null>(null);
  const [integrationsError, setIntegrationsError] = useState(false);
  const [billing, setBilling] = useState<BillingState | null>(null);
  const [plans, setPlans] = useState<PlanDef[]>([]);
  const [planChoice, setPlanChoice] = useState('');
  const [billingBusy, setBillingBusy] = useState(false);
  const [billingSaved, setBillingSaved] = useState(false);
  const [billingError, setBillingError] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwSaved, setPwSaved] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const savedRef = useRef(branding);
  savedRef.current = branding;

  useEffect(() => {
    setDraft(branding);
  }, [branding]);

  // Live preview while editing; restore the saved branding when leaving the page.
  useEffect(() => {
    applyBranding(draft);
  }, [draft]);
  useEffect(
    () => () => {
      applyBranding(savedRef.current);
    },
    [],
  );

  useEffect(() => {
    api
      .integrations()
      .then((r) => setIntegrations(r))
      .catch(() => setIntegrationsError(true));
  }, []);

  useEffect(() => {
    api
      .billingStatus()
      .then((r) => {
        setBilling(r.billing);
        setPlans(r.plans);
        setPlanChoice(r.billing.plan);
      })
      .catch(() => setBillingError(true));
  }, []);

  async function savePlan() {
    if (!planChoice) return;
    setBillingBusy(true);
    setBillingError(false);
    setBillingSaved(false);
    try {
      const r = await api.billingUpdatePlan(planChoice);
      setBilling(r.billing);
      setPlans(r.plans);
      setPlanChoice(r.billing.plan);
      setBillingSaved(true);
    } catch {
      setBillingError(true);
    } finally {
      setBillingBusy(false);
    }
  }

  function update(patch: Partial<Branding>) {
    setSaved(false);
    setError(null);
    setDraft((d) => ({ ...d, ...patch }));
  }

  async function save() {
    if (!draft.brand_name.trim()) {
      setError(t('settings.nameRequired'));
      return;
    }
    if (!HEX_RE.test(draft.color_primary) || !HEX_RE.test(draft.color_accent) || !HEX_RE.test(draft.color_bg)) {
      setError(t('settings.invalidColor'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.updateBranding({ ...draft, brand_name: draft.brand_name.trim() });
      setBranding(res.branding);
      setDraft(res.branding);
      setSaved(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_color') setError(t('settings.invalidColor'));
      else if (err instanceof ApiError && err.code === 'invalid_logo') setError(t('settings.logoBadType'));
      else setError(t('settings.saveError'));
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    setDraft(branding);
    setSaved(false);
    setError(null);
  }

  function onLogoFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(file.type)) {
      setError(t('settings.logoBadType'));
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError(t('settings.logoTooBig'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') update({ logo_url: reader.result });
    };
    reader.readAsDataURL(file);
    if (fileRef.current) fileRef.current.value = '';
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setPwSaved(false);
    setPwError(null);
    if (newPw.length < 8) {
      setPwError(t('settings.passwordTooShort'));
      return;
    }
    if (newPw !== confirmPw) {
      setPwError(t('settings.passwordMismatch'));
      return;
    }
    setPwBusy(true);
    try {
      await api.changePassword(currentPw, newPw);
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
      setPwSaved(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_current_password') setPwError(t('settings.passwordWrong'));
      else if (err instanceof ApiError && err.code === 'validation_error') setPwError(t('settings.passwordTooShort'));
      else setPwError(t('settings.passwordError'));
    } finally {
      setPwBusy(false);
    }
  }

  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied((c) => (c === label ? null : c)), 1600);
    } catch {
      // Clipboard can be blocked in some embeds; the value is still selectable.
    }
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const bookingUrl = `${origin}${integrations?.calendar_booking_path ?? '/api/v1/calendar/bookings'}`;
  const key = integrations?.ingest_key ?? '';
  const logoUrlValue = draft.logo_url && !draft.logo_url.startsWith('data:') ? draft.logo_url : '';
  const initial = (draft.brand_name.trim()[0] ?? 'A').toUpperCase();
  const sampleCurl = `curl -X POST ${bookingUrl} \\
  -H 'Content-Type: application/json' \\
  -H 'x-api-key: <YOUR_API_KEY>' \\
  -d '{"first_name":"Maria","last_name":"Lopez","email":"maria@example.com","phone":"(813) 555-0142","start_time":"2027-01-05T15:00:00Z","event_title":"Life insurance review","provider":"generic","id":"booking-123"}'`;

  const colorRow = (labelKey: string, field: 'color_primary' | 'color_accent' | 'color_bg') => (
    <div className="color-row" key={field}>
      <label htmlFor={`set-${field}`}>{t(labelKey)}</label>
      <input
        id={`set-${field}`}
        type="color"
        value={HEX_RE.test(draft[field]) ? draft[field] : '#000000'}
        onChange={(e) => update({ [field]: e.target.value } as Partial<Branding>)}
      />
      <input
        type="text"
        aria-label={t(labelKey)}
        maxLength={7}
        value={draft[field]}
        onChange={(e) => update({ [field]: e.target.value } as Partial<Branding>)}
        spellCheck={false}
      />
    </div>
  );

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('settings.title')}</h1>
          <p>{t('settings.subtitle')}</p>
        </div>
      </div>

      <div className="settings">
        <div className="panel panelpad">
          <h3>{t('settings.branding')} <Hint title={t('settings.hintTitle')} text={t('settings.hint.branding')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
          <div className="sub">{t('settings.brandingSub')}</div>
          {error && <div className="form-error" role="alert">{error}</div>}

          <div className="field">
            <label>{t('settings.logo')}</label>
            <div className="logo-upload">
              <div className="logo logo-preview">
                {draft.logo_url ? <img src={draft.logo_url} alt="" /> : initial}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                style={{ display: 'none' }}
                onChange={onLogoFile}
              />
              <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
                {t('settings.logoUpload')}
              </button>
              {draft.logo_url && (
                <button type="button" className="btn" onClick={() => update({ logo_url: null })}>
                  {t('settings.logoRemove')}
                </button>
              )}
            </div>
            <p className="helper" style={{ marginTop: 6 }}>{t('settings.logoHint')}</p>
          </div>

          <div className="field">
            <label htmlFor="set-logo-url">{t('settings.logoUrl')}</label>
            <input
              id="set-logo-url"
              type="url"
              placeholder={t('settings.logoUrlPlaceholder')}
              value={logoUrlValue}
              onChange={(e) => update({ logo_url: e.target.value.trim() || null })}
            />
          </div>

          <div className="grid2">
            <div className="field">
              <label htmlFor="set-brand-name">{t('settings.brandName')}</label>
              <input
                id="set-brand-name"
                value={draft.brand_name}
                maxLength={60}
                placeholder={t('settings.brandNamePlaceholder')}
                onChange={(e) => update({ brand_name: e.target.value })}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="set-brand-tagline">{t('settings.brandTagline')}</label>
              <input
                id="set-brand-tagline"
                value={draft.brand_tagline ?? ''}
                maxLength={80}
                placeholder={t('settings.brandTaglinePlaceholder')}
                onChange={(e) => update({ brand_tagline: e.target.value || null })}
              />
            </div>
          </div>

          <div className="section-title">{t('settings.colors')}</div>
          {colorRow('settings.primary', 'color_primary')}
          {colorRow('settings.accent', 'color_accent')}
          {colorRow('settings.background', 'color_bg')}

          <div className="section-title">{t('settings.presets')}</div>
          <div className="presets">
            {PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                className="preset"
                onClick={() => update({ color_primary: p.color_primary, color_accent: p.color_accent, color_bg: p.color_bg })}
              >
                <span
                  className="sw"
                  style={{ background: `linear-gradient(135deg, ${p.color_primary} 0 50%, ${p.color_accent} 50% 100%)` }}
                />
                {t(`settings.preset.${p.key}`)}
              </button>
            ))}
          </div>

          <p className="helper" style={{ margin: '12px 0 14px' }}>{t('settings.liveNote')}</p>
          <div className="logo-upload">
            <button type="button" className="btn primary" onClick={save} disabled={busy}>
              {busy ? t('settings.saving') : t('settings.save')}
            </button>
            <button type="button" className="btn" onClick={cancel} disabled={busy}>
              {t('settings.cancel')}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setSaved(false);
                setError(null);
                setDraft({ ...DEFAULT_BRANDING });
              }}
              disabled={busy}
            >
              {t('settings.reset')}
            </button>
            {saved && <span className="savedmsg">{t('settings.saved')}</span>}
          </div>
        </div>

        <div className="panel panelpad">
          <h3>{t('settings.calendar')} <Hint title={t('settings.hintTitle')} text={t('settings.hint.calendar')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
          <div className="sub">{t('settings.calendarSub')}</div>
          <p className="helper" style={{ marginBottom: 12 }}>{t('settings.anyCalendar')}</p>

          {integrationsError ? (
            <div className="form-error">{t('settings.integrationsError')}</div>
          ) : (
            <div className="stack">
              <div>
                <div className="section-title" style={{ marginTop: 0 }}>{t('settings.webhookUrl')}</div>
                <div className="copyrow">
                  <div className="mono">{bookingUrl}</div>
                  <button type="button" className="btn sm" onClick={() => copy('url', bookingUrl)}>
                    {copied === 'url' ? t('settings.copied') : t('settings.copy')}
                  </button>
                </div>
              </div>

              <div>
                <div className="section-title">{t('settings.apiKey')}</div>
                {key ? (
                  <div className="copyrow">
                    <div className="mono">{showKey ? key : '•'.repeat(Math.min(key.length, 28))}</div>
                    <button type="button" className="btn sm" onClick={() => setShowKey((s) => !s)}>
                      {showKey ? t('settings.hide') : t('settings.show')}
                    </button>
                    <button type="button" className="btn sm" onClick={() => copy('key', key)}>
                      {copied === 'key' ? t('settings.copied') : t('settings.copy')}
                    </button>
                  </div>
                ) : (
                  <p className="helper">{t('settings.keyMissing')}</p>
                )}
              </div>

              <div>
                <div className="section-title">{t('settings.howTo')}</div>
                <ol className="steps">
                  <li>{t('settings.step1')}</li>
                  <li>{t('settings.step2')}</li>
                  <li>{t('settings.step3')}</li>
                </ol>
              </div>

              <div>
                <div className="section-title">{t('settings.curlTitle')}</div>
                <pre className="codebox">{sampleCurl}</pre>
                <button type="button" className="btn sm" style={{ marginTop: 7 }} onClick={() => copy('curl', sampleCurl)}>
                  {copied === 'curl' ? t('settings.copied') : t('settings.copy')}
                </button>
              </div>

              <div>
                <div className="section-title">{t('settings.sourcesTitle')}</div>
                <p className="helper">{t('settings.sourcesBody')}</p>
              </div>
            </div>
          )}
        </div>

        <div className="panel panelpad">
          <h3>{t('scripts.libraryTitle')}</h3>
          <div className="sub">{t('scripts.librarySub')}</div>
          <ScriptLibrary />
        </div>

        <div className="panel panelpad">
          <h3>{t('dial.settingsTitle')} <Hint title={t('settings.hintTitle')} text={t('settings.hint.call')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
          <div className="sub">{t('dial.settingsSub')}</div>
          <CallSettings />
        </div>

        <div className="panel panelpad">
          <h3>{t('settings.chatWidget')} <Hint title={t('settings.hintTitle')} text={t('settings.hint.chatWidget')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
          <div className="sub">{t('settings.chatWidgetSub')}</div>
          <div className="section-title">{t('settings.chatWidgetCode')}</div>
          <div className="copyrow">
            <div className="mono">{`<script src="${origin}${integrations?.chat_widget_path ?? '/aqtively-chat.js'}" async></script>`}</div>
            <button
              type="button"
              className="btn sm"
              onClick={() => copy('widget', `<script src="${origin}${integrations?.chat_widget_path ?? '/aqtively-chat.js'}" async></script>`)}
            >
              {copied === 'widget' ? t('settings.copied') : t('settings.copy')}
            </button>
          </div>
          <p className="helper" style={{ marginTop: 10 }}>{t('settings.chatWidgetStep')}</p>
        </div>

        <div className="panel panelpad">
          <h3>{t('settings.ai')} <Hint title={t('settings.hintTitle')} text={t('settings.hint.ai')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
          <div className="sub">{t('settings.aiSub')}</div>
          {integrations?.ai.configured ? (
            <>
              <p className="helper">
                {t('settings.aiOn', {
                  count: integrations.ai.free_count || integrations.ai.models.length,
                  model: integrations.ai.model ?? '',
                })}
              </p>
              <ul className="steps">
                {integrations.ai.models.map((m) => (
                  <li key={m.id}>{m.label}</li>
                ))}
              </ul>
            </>
          ) : (
            <p className="helper">{t('settings.aiOff')}</p>
          )}
        </div>

        {isAdmin && (
          <div className="panel panelpad">
            <h3>{t('team.title')} <Hint title={t('settings.hintTitle')} text={t('settings.hint.team')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
            <div className="sub">{t('team.sub')}</div>
            <TeamSettings />
          </div>
        )}

        <div className="panel panelpad">
          <h3>{t('push.title')} <Hint title={t('settings.hintTitle')} text={t('settings.hint.push')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
          <div className="sub">{t('push.sub')}</div>
          <PushNotifications />
        </div>

        <div className="panel panelpad">
          <h3>{t('billing.title')}</h3>
          <div className="sub">{t('billing.sub')}</div>
          {billingError && !billing && <div className="form-error">{t('billing.error')}</div>}
          {billing && (
            <div className="stack">
              <div className="grow-card-head">
                <div>
                  <b>{t('billing.current')}: {billing.plan_name}</b>
                  <div className="helper">{t('billing.status')}: {t(`billing.status.${billing.status}`)}{billing.trial_ends_at ? ` · ${t('billing.trialEnds')}: ${new Date(billing.trial_ends_at).toLocaleDateString()}` : ''}</div>
                </div>
                <span className={`grow-pill ${billing.active ? 'ok' : 'bad'}`}>{t(`billing.status.${billing.status}`)}</span>
              </div>
              <div>
                <div className="section-title">{t('billing.features')}</div>
                <ul className="steps">
                  {billing.features.map((f) => <li key={f}>{t(`billing.feature.${f}`)}</li>)}
                </ul>
              </div>
              <p className="helper">{t('billing.manualNote')}</p>
              {isAdmin ? (
                <>
                  <div className="field">
                    <label htmlFor="set-plan">{t('billing.change')}</label>
                    <select id="set-plan" value={planChoice} onChange={(e) => { setPlanChoice(e.target.value); setBillingSaved(false); }} disabled={billingBusy}>
                      {plans.map((p) => (
                        <option key={p.key} value={p.key}>{p.name} — ${(p.price_cents / 100).toFixed(0)}/mo</option>
                      ))}
                    </select>
                    <p className="helper">{t('billing.upgradeNote')}</p>
                  </div>
                  <div className="logo-upload">
                    <button type="button" className="btn primary" onClick={() => void savePlan()} disabled={billingBusy || planChoice === billing.plan}>
                      {billingBusy ? t('settings.saving') : t('billing.save')}
                    </button>
                    {billingSaved && <span className="savedmsg">{t('billing.saved')}</span>}
                  </div>
                </>
              ) : (
                <p className="helper">{t('billing.adminOnly')}</p>
              )}
            </div>
          )}
        </div>

        <div className="panel panelpad">
          <h3>{t('settings.account')}</h3>
          <div className="sub">{t('settings.accountSub')}</div>
          {pwError && <div className="form-error" role="alert">{pwError}</div>}
          <form onSubmit={changePassword} className="stack">
            <div className="field">
              <label htmlFor="set-current-pw">{t('settings.currentPassword')}</label>
              <input
                id="set-current-pw"
                type="password"
                autoComplete="current-password"
                value={currentPw}
                onChange={(e) => setCurrentPw(e.target.value)}
                required
              />
            </div>
            <div className="grid2">
              <div className="field">
                <label htmlFor="set-new-pw">{t('settings.newPassword')}</label>
                <input
                  id="set-new-pw"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="set-confirm-pw">{t('settings.confirmPassword')}</label>
                <input
                  id="set-confirm-pw"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  value={confirmPw}
                  onChange={(e) => setConfirmPw(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="logo-upload">
              <button type="submit" className="btn primary" disabled={pwBusy}>
                {pwBusy ? t('settings.saving') : t('settings.changePassword')}
              </button>
              {pwSaved && <span className="savedmsg">{t('settings.passwordChanged')}</span>}
            </div>
          </form>
        </div>
      </div>
    </>
  );
}
