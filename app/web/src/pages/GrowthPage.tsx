import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type GrowthForm,
  type GrowthFormFieldType,
  type GrowthFormPayload,
  type GrowthOverview,
  type GrowthSettings,
  type LandingPage,
  type ReviewRequest,
  type SocialConnectionInfo,
  type SocialPost,
  type Workflow,
  type WorkflowDraft,
  type WorkflowStep,
} from '../api';
import { useI18n } from '../i18nContext';
import { getAiModel } from '../aiModel';
import { Hint } from '../components/Hint';
import { navigateTo } from '../router';
import '../growth.css';

type Tab = 'reviews' | 'social' | 'sites' | 'forms' | 'payments' | 'receptionist' | 'reports' | 'workflows' | 'connections';
const TABS: Tab[] = ['reviews', 'social', 'sites', 'forms', 'payments', 'receptionist', 'reports', 'workflows', 'connections'];
const WORKFLOW_TRIGGERS = ['new_lead', 'form_submitted', 'appointment_booked', 'policy_issued', 'payment_paid', 'review_received', 'no_contact'] as const;
const WORKFLOW_STEP_TYPES = ['task', 'email', 'send_email', 'wait', 'review_request'] as const;

function errText(e: unknown, fallback: string): string {
  if (e instanceof ApiError) return e.message || e.code || fallback;
  return fallback;
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function money(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: (currency || 'usd').toUpperCase() }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

function origin(): string {
  return typeof window !== 'undefined' ? window.location.origin : '';
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function Notice({ n }: { n: { text: string; err: boolean } | null }) {
  if (!n) return null;
  return <div className={`grow-msg${n.err ? ' err' : ''}`} role={n.err ? 'alert' : 'status'}>{n.text}</div>;
}

function SetupNote({ tone, title, items }: { tone: 'warn' | 'ok' | 'info'; title: string; items?: string[] }) {
  return (
    <div className={`grow-setup ${tone}`}>
      <span className="grow-setup-ico" aria-hidden="true">{tone === 'ok' ? '✓' : tone === 'warn' ? '!' : 'i'}</span>
      <div>
        <b>{title}</b>
        {items && items.length > 0 && (
          <ul>
            {items.map((it, i) => <li key={i}>{it}</li>)}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------- shared small hook ----------
function useAction() {
  const [notice, setNotice] = useState<{ text: string; err: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const flash = useCallback((text: string, err = false) => {
    setNotice({ text, err });
    window.setTimeout(() => setNotice(null), 7000);
  }, []);
  return { notice, setNotice, busy, setBusy, flash };
}

// ---------- Reviews ----------
function ReviewsTab({ data, reload, isAdmin }: { data: GrowthOverview; reload: () => Promise<void>; isAdmin: boolean }) {
  const { t } = useI18n();
  const { notice, busy, setBusy, flash } = useAction();
  const [leadId, setLeadId] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [settings, setSettings] = useState<GrowthSettings>(data.settings);

  async function create() {
    setBusy('create');
    try {
      await api.growthCreateReview({ lead_id: leadId || null, customer_name: name, customer_email: email });
      setName(''); setEmail(''); setLeadId('');
      flash(t('growth.reviews.created'));
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function act(key: string, fn: () => Promise<unknown>, okKey: string) {
    setBusy(key);
    try { await fn(); flash(t(okKey)); await reload(); }
    catch (e) { flash(errText(e, t('growth.error')), true); await reload(); }
    finally { setBusy(null); }
  }

  async function aiReply(r: ReviewRequest) {
    setBusy(`ai-${r.id}`);
    try {
      const res = await api.growthReviewAi(r.id, getAiModel());
      setDrafts((p) => ({ ...p, [r.id]: res.draft }));
      flash(t('growth.reviews.aiReady'));
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function saveSettings() {
    setBusy('settings');
    try {
      const res = await api.growthUpdateSettings(settings);
      setSettings(res.settings);
      flash(t('growth.saved'));
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function copyLink(r: ReviewRequest) {
    const ok = await copyText(`${origin()}/r/${r.token}`);
    flash(ok ? t('growth.copied') : `${origin()}/r/${r.token}`, !ok);
  }

  const setS = <K extends keyof GrowthSettings>(k: K, v: GrowthSettings[K]) => setSettings((p) => ({ ...p, [k]: v }));
  const leads = data.leads.filter((l) => l.email);

  return (
    <div className="grow-grid">
      <SetupNote
        tone={data.status.email_ready ? 'ok' : 'warn'}
        title={t(data.status.email_ready ? 'growth.setup.reviewsReady' : 'growth.setup.reviewsWarn')}
        items={data.status.email_ready
          ? [t('growth.setup.reviewsOk1')]
          : [t('growth.setup.reviewsWarn1'), t('growth.setup.reviewsWarn2')]}
      />
      <div className="grow-stack">
        <section className="panel panelpad">
          <h3>{t('growth.reviews.newTitle')}</h3>
          <div className="sub">{t('growth.reviews.newSub')}</div>
          <div className="field">
            <label htmlFor="gr-lead">{t('growth.reviews.lead')}</label>
            <select id="gr-lead" value={leadId} onChange={(e) => setLeadId(e.target.value)}>
              <option value="">{t('growth.reviews.manual')}</option>
              {leads.map((l) => (
                <option key={l.id} value={l.id}>{l.first_name} {l.last_name} — {l.status}</option>
              ))}
            </select>
          </div>
          {!leadId && (
            <div className="grow-form-row">
              <div className="field"><label htmlFor="gr-name">{t('growth.reviews.name')}</label><input id="gr-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={160} /></div>
              <div className="field"><label htmlFor="gr-email">{t('growth.reviews.email')}</label><input id="gr-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} /></div>
            </div>
          )}
          <button type="button" className="btn primary" onClick={() => void create()} disabled={busy === 'create'}>
            {busy === 'create' ? t('growth.working') : t('growth.reviews.create')}
          </button>
        </section>

        <section className="panel panelpad">
          <h3>{t('growth.reviews.settingsTitle')} <Hint title={t('growth.hintTitle')} text={t('growth.reviews.settingsHint')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
          <div className="sub">{t('growth.reviews.settingsSub')}</div>
          <div className="grow-checks">
            <label><input type="checkbox" checked={settings.reviews_enabled} onChange={(e) => setS('reviews_enabled', e.target.checked)} disabled={!isAdmin} /> {t('growth.reviews.enabled')}</label>
          </div>
          <div className="grow-form-row">
            <div className="field"><label htmlFor="gr-delay">{t('growth.reviews.delay')}</label><input id="gr-delay" type="number" min={0} max={365} value={settings.review_delay_days} onChange={(e) => setS('review_delay_days', Number(e.target.value) || 0)} disabled={!isAdmin} /></div>
            <div className="field"><label htmlFor="gr-google">{t('growth.reviews.googleUrl')}</label><input id="gr-google" value={settings.google_review_url ?? ''} onChange={(e) => setS('google_review_url', e.target.value)} placeholder="https://" disabled={!isAdmin} /></div>
          </div>
          <div className="field"><label htmlFor="gr-fb">{t('growth.reviews.facebookUrl')}</label><input id="gr-fb" value={settings.facebook_review_url ?? ''} onChange={(e) => setS('facebook_review_url', e.target.value)} placeholder="https://" disabled={!isAdmin} /></div>
          <div className="field"><label htmlFor="gr-subj-en">{t('growth.reviews.subjectEn')}</label><input id="gr-subj-en" value={settings.review_subject_en} onChange={(e) => setS('review_subject_en', e.target.value)} disabled={!isAdmin} /></div>
          <div className="field"><label htmlFor="gr-body-en">{t('growth.reviews.bodyEn')}</label><textarea id="gr-body-en" rows={4} value={settings.review_body_en} onChange={(e) => setS('review_body_en', e.target.value)} disabled={!isAdmin} /></div>
          <div className="field"><label htmlFor="gr-subj-es">{t('growth.reviews.subjectEs')}</label><input id="gr-subj-es" value={settings.review_subject_es} onChange={(e) => setS('review_subject_es', e.target.value)} disabled={!isAdmin} /></div>
          <div className="field"><label htmlFor="gr-body-es">{t('growth.reviews.bodyEs')}</label><textarea id="gr-body-es" rows={4} value={settings.review_body_es} onChange={(e) => setS('review_body_es', e.target.value)} disabled={!isAdmin} /></div>
          <p className="helper">{t('growth.reviews.tokensHint')}</p>
          {isAdmin ? (
            <button type="button" className="btn primary" onClick={() => void saveSettings()} disabled={busy === 'settings'}>
              {busy === 'settings' ? t('growth.saving') : t('growth.save')}
            </button>
          ) : (
            <p className="helper">{t('growth.adminOnly')}</p>
          )}
        </section>
      </div>

      <section className="panel panelpad">
        <h3>{t('growth.reviews.listTitle')}</h3>
        <div className="sub">{t('growth.reviews.listSub')}</div>
        <Notice n={notice} />
        {data.reviews.length === 0 ? (
          <div className="grow-empty">{t('growth.reviews.empty')}</div>
        ) : (
          <div className="grow-list">
            {data.reviews.map((r) => (
              <div className="grow-card" key={r.id}>
                <div className="grow-card-head">
                  <div>
                    <b>{r.customer_name}</b>
                    <div className="grow-meta">{r.customer_email ?? '—'} · {fmtDate(r.created_at)}</div>
                  </div>
                  <div className="grow-meta">
                    {r.rating !== null && (
                      <span className="grow-stars" aria-label={`${r.rating}/5`}>
                        {'★'.repeat(r.rating)}<span className="off">{'★'.repeat(5 - r.rating)}</span>
                      </span>
                    )}
                    <span className={`grow-pill ${r.status === 'reviewed' ? 'ok' : r.status === 'pending' ? 'warn' : 'info'}`}>{t(`growth.status.${r.status}`)}</span>
                  </div>
                </div>
                {r.status === 'pending' && r.scheduled_for && (
                  <div className="grow-meta">{t('growth.reviews.scheduledFor')}: {fmtDate(r.scheduled_for)}</div>
                )}
                {r.send_error && <div className="grow-meta" style={{ color: 'var(--red)' }}>{t('growth.reviews.sendError')}: {r.send_error}</div>}
                {r.feedback && <div className="grow-body">“{r.feedback}”</div>}
                <div className="field" style={{ marginTop: 8 }}>
                  <label htmlFor={`reply-${r.id}`}>{t('growth.reviews.reply')}</label>
                  <textarea
                    id={`reply-${r.id}`}
                    rows={2}
                    value={drafts[r.id] ?? r.reply ?? ''}
                    onChange={(e) => setDrafts((p) => ({ ...p, [r.id]: e.target.value }))}
                    placeholder={t('growth.reviews.replyPlaceholder')}
                  />
                </div>
                <div className="grow-actions">
                  {r.status !== 'reviewed' && (
                    <button type="button" className="btn sm" onClick={() => void copyLink(r)}>{t('growth.copyLink')}</button>
                  )}
                  {r.status !== 'reviewed' && (
                    <button type="button" className="btn sm primary" disabled={busy === `send-${r.id}`} onClick={() => void act(`send-${r.id}`, () => api.growthSendReview(r.id), 'growth.reviews.sent')}>
                      {busy === `send-${r.id}` ? t('growth.working') : t('growth.reviews.send')}
                    </button>
                  )}
                  {r.feedback && (
                    <button type="button" className="btn sm" disabled={busy === `ai-${r.id}`} onClick={() => void aiReply(r)}>
                      {busy === `ai-${r.id}` ? t('growth.working') : t('growth.reviews.aiReply')}
                    </button>
                  )}
                  <button type="button" className="btn sm" disabled={busy === `save-${r.id}`} onClick={() => void act(`save-${r.id}`, () => api.growthUpdateReview(r.id, { reply: drafts[r.id] ?? r.reply ?? '' }), 'growth.saved')}>
                    {t('growth.reviews.saveReply')}
                  </button>
                  <button type="button" className="btn sm" disabled={busy === `del-${r.id}`} onClick={() => { if (window.confirm(t('growth.confirmDelete'))) void act(`del-${r.id}`, () => api.growthDeleteReview(r.id), 'growth.deleted'); }}>
                    {t('growth.delete')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Social ----------
const CHANNELS = ['facebook', 'instagram', 'linkedin', 'google_business', 'x', 'tiktok', 'youtube'];
const CHANNEL_LIMIT: Record<string, number> = {
  facebook: 63206, instagram: 2200, linkedin: 3000, google_business: 1500, x: 280, tiktok: 2200, youtube: 5000,
};
const CHANNEL_ICON: Record<string, string> = {
  facebook: 'f', instagram: 'IG', linkedin: 'in', google_business: 'G', x: 'X', tiktok: '♪', youtube: '▶',
};
const POSTIZ_GUIDE_URL = 'https://docs.postiz.com/self-host/installation/docker-compose';
const POSTIZ_HOME = 'https://postiz.com/';
const POSTIZ_KEY_HELP = 'https://docs.postiz.com/public-api/introduction';

function channelIcon(key: string): string {
  return CHANNEL_ICON[key] ?? key.slice(0, 2).toUpperCase();
}

function SocialTab({ data, reload, isAdmin }: { data: GrowthOverview; reload: () => Promise<void>; isAdmin: boolean }) {
  const { t } = useI18n();
  const { notice, busy, setBusy, flash } = useAction();
  const [channel, setChannel] = useState('facebook');
  const [body, setBody] = useState('');
  const [link, setLink] = useState('');
  const [media, setMedia] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [topic, setTopic] = useState('');
  const [aiPosts, setAiPosts] = useState<string[]>([]);
  const [connection, setConnection] = useState<SocialConnectionInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [postizUrl, setPostizUrl] = useState(data.settings.postiz_url || '');
  const [postizKey, setPostizKey] = useState('');

  const hasPostiz = Boolean(data.status.social_postiz_configured);
  const hasAyr = Boolean(data.status.social_ayrshare_configured);
  const hasHook = Boolean(data.status.social_webhook_configured);
  const hasWorker = Boolean(data.status.social_worker_configured);
  const socialReady = hasPostiz || hasAyr || hasHook || hasWorker;
  const provider: SocialConnectionInfo['provider'] = connection?.provider
    ?? (hasPostiz ? 'postiz' : hasAyr ? 'ayrshare' : hasHook ? 'webhook' : hasWorker ? 'worker' : 'none');
  const verified = !(hasPostiz || hasAyr) || !connection || connection.verified;
  const accounts = connection?.accounts ?? [];

  const checkConnection = useCallback(async () => {
    if (!socialReady) { setConnection(null); return; }
    setChecking(true);
    try {
      const info = await api.growthSocialConnection();
      setConnection(info);
    } catch (e) {
      setConnection({
        provider: hasPostiz ? 'postiz' : hasAyr ? 'ayrshare' : hasHook ? 'webhook' : 'worker', connected: true, verified: false,
        accounts: [], email: null, title: null, post_count: null, post_quota: null, error: errText(e, t('growth.error')),
      });
    } finally { setChecking(false); }
  }, [socialReady, hasPostiz, hasAyr, hasHook, t]);

  useEffect(() => { void checkConnection(); }, [checkConnection]);

  const channelLabel = (key: string) => (CHANNELS.includes(key) ? t(`growth.channel.${key}`) : key.charAt(0).toUpperCase() + key.slice(1));

  async function connectPostiz() {
    if (!postizUrl.trim() || !postizKey.trim()) return;
    setBusy('connect');
    try {
      await api.growthUpdateSettings({ postiz_url: postizUrl.trim(), postiz_api_key: postizKey.trim() });
      setPostizKey('');
      setShowKeyForm(false);
      const info = await api.growthSocialConnection();
      setConnection(info);
      await reload();
      if (info.verified) {
        flash(info.accounts.length > 0 ? t('growth.social.connectedMsg') : t('growth.social.connectedNoAccounts'));
      } else {
        flash(info.error || t('growth.social.verifyError'), true);
      }
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function disconnectPostiz() {
    if (!window.confirm(t('growth.social.confirmDisconnect'))) return;
    setBusy('disconnect');
    try {
      await api.growthUpdateSettings({ clear_postiz_api_key: true, postiz_url: '' });
      setConnection(null);
      setShowKeyForm(false);
      setPostizKey('');
      setPostizUrl('');
      flash(t('growth.social.disconnected'));
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function create(publishNow: boolean) {
    setBusy(publishNow ? 'publish' : 'save');
    try {
      await api.growthCreateSocial({
        channel,
        body,
        link_url: link || null,
        media_url: media || null,
        scheduled_at: scheduledAt ? new Date(scheduledAt).toISOString() : null,
        publish_now: publishNow,
      });
      setBody(''); setLink(''); setMedia(''); setScheduledAt(''); setAiPosts([]);
      flash(t(publishNow ? 'growth.social.savedPublish' : 'growth.social.saved'));
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); await reload(); } finally { setBusy(null); }
  }

  async function draftAi() {
    if (!topic.trim()) return;
    setBusy('ai');
    try {
      const res = await api.growthSocialAi({ topic: topic.trim(), channel, count: 3, model: getAiModel() });
      setAiPosts(res.posts.map((p) => p.body));
      if (res.posts[0]) setBody(res.posts[0].body);
      flash(t('growth.social.aiReady'));
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function act(key: string, fn: () => Promise<unknown>, okKey: string) {
    setBusy(key);
    try { await fn(); flash(t(okKey)); await reload(); }
    catch (e) { flash(errText(e, t('growth.error')), true); await reload(); }
    finally { setBusy(null); }
  }

  function keyForm() {
    return (
      <div className="grow-keyform">
        <label htmlFor="gs-postiz-url">{t('growth.social.serverUrl')}</label>
        <input
          id="gs-postiz-url" autoComplete="off" value={postizUrl}
          onChange={(e) => setPostizUrl(e.target.value)} placeholder={t('growth.social.serverUrlPlaceholder')} maxLength={500}
        />
        <p className="helper">{t('growth.social.serverUrlHint')}</p>
        <label htmlFor="gs-postiz-key" style={{ marginTop: 10 }}>{t('growth.social.apiKey')}</label>
        <div className="copyrow">
          <input
            id="gs-postiz-key" type="password" autoComplete="off" value={postizKey}
            onChange={(e) => setPostizKey(e.target.value)} placeholder={t('growth.social.apiKeyPlaceholder')} maxLength={500}
          />
          <button type="button" className="btn primary" disabled={!postizUrl.trim() || !postizKey.trim() || busy === 'connect'} onClick={() => void connectPostiz()}>
            {busy === 'connect' ? t('growth.social.connecting') : t('growth.social.connectBtn')}
          </button>
        </div>
        <p className="helper">{t('growth.social.apiKeyHint')}</p>
      </div>
    );
  }

  const limit = CHANNEL_LIMIT[channel] ?? 2200;
  const overLimit = body.length > limit;
  return (
    <div className="grow-grid">
      <section className={`grow-connect${socialReady ? ' is-live' : ''}`}>
        <div className="grow-connect-glow" aria-hidden="true" />
        <div className="grow-connect-head">
          <div className="grow-connect-id">
            <span className="grow-connect-mark" aria-hidden="true">{socialReady ? '✓' : '↗'}</span>
            <div>
              <div className="grow-connect-kicker">{t('growth.social.connectKicker')}</div>
              <h3>{t(socialReady ? 'growth.social.connectedTitle' : 'growth.social.connectTitle')}</h3>
              <p>{t(socialReady ? 'growth.social.connectedSub' : 'growth.social.connectSub')}</p>
            </div>
          </div>
          <span className={`grow-connect-status ${socialReady ? (verified ? 'ok' : 'warn') : 'off'}`}>
            <i aria-hidden="true" />
            {t(socialReady ? (verified ? 'growth.social.statusConnected' : 'growth.social.statusCheck') : 'growth.social.statusSetup')}
          </span>
        </div>
        <div className="grow-connect-notice"><Notice n={notice} /></div>

        {provider === 'postiz' ? (
          <div className="grow-connect-body single">
            <div className="grow-connect-main">
              {connection?.error && <div className="grow-connect-alert" role="alert">{connection.error}</div>}
              <div className="grow-provider-row">
                <span className="grow-provider-badge">{t('growth.social.providerLabel')}: <b>{t('growth.social.providerPostiz')}</b></span>
                {connection?.title && <span>{connection.title}</span>}
                {connection?.email && <span>{connection.email}</span>}
                {connection?.post_quota != null && connection.post_count != null && (
                  <span>{t('growth.social.quota')}: <b>{connection.post_count} / {connection.post_quota}</b></span>
                )}
              </div>
              <div className="grow-accounts-title">{t('growth.social.accountsTitle')}</div>
              {accounts.length > 0 ? (
                <div className="grow-accounts">
                  {accounts.map((a) => (
                    <span className="grow-account-chip" key={a}>
                      <span className="grow-ch-icon" data-channel={a}>{channelIcon(a)}</span>
                      {channelLabel(a)}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="grow-connect-empty">{connection?.error ? t('growth.social.verifyError') : t('growth.social.accountsEmpty')}</div>
              )}
              {!connection?.error && accounts.length === 0 && <p className="grow-connect-hint">{t('growth.social.connectedNoAccounts')}</p>}
              <div className="grow-connect-actions">
                <a className="btn primary" href={/^https:\/\//i.test(data.settings.postiz_url) ? data.settings.postiz_url : POSTIZ_HOME} target="_blank" rel="noreferrer">{t('growth.social.manageAccounts')}</a>
                <button type="button" className="btn" onClick={() => void checkConnection()} disabled={checking}>
                  {checking ? t('growth.social.checking') : t('growth.social.refresh')}
                </button>
                {isAdmin && <button type="button" className="btn" onClick={() => setShowKeyForm((v) => !v)}>{t('growth.social.changeKey')}</button>}
              </div>
              {isAdmin && showKeyForm && keyForm()}
              <details className="grow-connect-advanced">
                <summary>{t('growth.social.advancedTitle')}</summary>
                <p>{t('growth.social.advancedBody')}</p>
                <button type="button" className="grow-linkbtn" onClick={() => navigateTo('growth', { tab: 'connections' })}>{t('growth.social.openConnections')}</button>
              </details>
              {isAdmin && (
                <button type="button" className="grow-disconnect" onClick={() => void disconnectPostiz()} disabled={busy === 'disconnect'}>
                  {t('growth.social.disconnect')}
                </button>
              )}
            </div>
          </div>
        ) : provider !== 'none' ? (
          <div className="grow-connect-body single">
            <div className="grow-connect-main">
              <div className="grow-provider-row">
                <span className="grow-provider-badge">
                  {t('growth.social.providerLabel')}: <b>{t(provider === 'webhook' ? 'growth.social.providerWebhook' : provider === 'worker' ? 'growth.social.providerWorker' : 'growth.social.providerAyrshare')}</b>
                </span>
              </div>
              <p className="grow-connect-hint">{t('growth.social.advancedConnected')}</p>
              <div className="grow-connect-actions">
                <button type="button" className="btn" onClick={() => navigateTo('growth', { tab: 'connections' })}>{t('growth.social.openConnections')}</button>
                {isAdmin && <button type="button" className="btn primary" onClick={() => setShowKeyForm((v) => !v)}>{t('growth.social.switchTitle')}</button>}
              </div>
              {isAdmin && showKeyForm && keyForm()}
            </div>
          </div>
        ) : !isAdmin ? (
          <div className="grow-connect-body single"><div className="grow-connect-empty">{t('growth.social.notAdminConnect')}</div></div>
        ) : (
          <div className="grow-connect-body">
            <div className="grow-connect-main">
              <div className="grow-onboard-steps">
                <div className="grow-onboard-step">
                  <span className="grow-onboard-num">1</span>
                  <div className="grow-onboard-copy">
                    <b>{t('growth.social.step1Title')}</b>
                    <p>{t('growth.social.step1Body')}</p>
                  </div>
                  <a className="btn sm" href={POSTIZ_GUIDE_URL} target="_blank" rel="noreferrer">{t('growth.social.step1Btn')}</a>
                </div>
                <div className="grow-onboard-step">
                  <span className="grow-onboard-num">2</span>
                  <div className="grow-onboard-copy">
                    <b>{t('growth.social.step2Title')}</b>
                    <p>{t('growth.social.step2Body')}</p>
                  </div>
                  <a className="btn sm" href={POSTIZ_HOME} target="_blank" rel="noreferrer">{t('growth.social.step2Btn')}</a>
                </div>
                <div className="grow-onboard-step is-key">
                  <span className="grow-onboard-num">3</span>
                  <div className="grow-onboard-copy grow-onboard-key">
                    <b>{t('growth.social.step3Title')}</b>
                    <p>{t('growth.social.step3Body')}</p>
                    {keyForm()}
                    <a className="grow-link-light" href={POSTIZ_KEY_HELP} target="_blank" rel="noreferrer">{t('growth.social.openKeyPage')}</a>
                  </div>
                </div>
              </div>
              <details className="grow-connect-advanced">
                <summary>{t('growth.social.advancedTitle')}</summary>
                <p>{t('growth.social.advancedBody')}</p>
                <button type="button" className="grow-linkbtn" onClick={() => navigateTo('growth', { tab: 'connections' })}>{t('growth.social.openConnections')}</button>
              </details>
            </div>
            <aside className="grow-connect-side">
              <div className="grow-connect-side-title">{t('growth.social.whatYouNeed')}</div>
              <ul>
                <li>{t('growth.social.need1')}</li>
                <li>{t('growth.social.need2')}</li>
                <li>{t('growth.social.need3')}</li>
                <li>{t('growth.social.need4')}</li>
              </ul>
              <p>{t('growth.social.secureNote')}</p>
            </aside>
          </div>
        )}
      </section>

      <section className="panel panelpad grow-composer">
        <h3>{t('growth.social.newTitle')} <Hint title={t('growth.hintTitle')} text={t('growth.social.hint')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
        <div className="sub">{t('growth.social.newSub')}</div>
        <div className="field">
          <label>{t('growth.social.channel')}</label>
          <div className="grow-channels" role="group" aria-label={t('growth.social.channel')}>
            {CHANNELS.map((c) => (
              <button
                key={c} type="button" className={`grow-channel${channel === c ? ' on' : ''}`}
                aria-pressed={channel === c} data-channel={c} onClick={() => setChannel(c)}
              >
                <span className="grow-ch-icon" data-channel={c} aria-hidden="true">{channelIcon(c)}</span>
                <span>{t(`growth.channel.${c}`)}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="grow-ai-box">
          <div className="grow-ai-head">
            <div>
              <b>{t('growth.social.aiTitle')}</b>
              <span>{t('growth.social.aiSub')}</span>
            </div>
          </div>
          <div className="copyrow">
            <input id="gs-topic" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder={t('growth.social.aiTopicPlaceholder')} maxLength={500} aria-label={t('growth.social.aiTopic')} />
            <button type="button" className="btn sm primary" disabled={busy === 'ai' || !topic.trim()} onClick={() => void draftAi()}>
              {busy === 'ai' ? t('growth.working') : t('growth.social.aiDraft')}
            </button>
          </div>
          {aiPosts.length > 1 && (
            <div className="grow-ai-drafts">
              {aiPosts.map((p, i) => (
                <button key={i} type="button" className="grow-ai-draft" onClick={() => setBody(p)}>
                  <b>{t('growth.social.useDraft')} {i + 1}</b>
                  <span>{p}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="field">
          <div className="grow-label-row">
            <label htmlFor="gs-body">{t('growth.social.body')}</label>
            <span className={`grow-char-count${overLimit ? ' over' : ''}`}>{body.length} / {limit}</span>
          </div>
          <textarea id="gs-body" rows={6} value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} placeholder={t('growth.social.bodyPlaceholder')} />
        </div>
        <div className="grow-preview">
          <div className="grow-preview-label">{t('growth.social.preview')}</div>
          <div className="grow-preview-card">
            <div className="grow-preview-head">
              <span className="grow-ch-icon" data-channel={channel} aria-hidden="true">{channelIcon(channel)}</span>
              <b>{channelLabel(channel)}</b>
            </div>
            <div className="grow-preview-body">{body.trim() || t('growth.social.previewEmpty')}</div>
            {(link.trim() || media.trim()) && (
              <div className="grow-preview-meta">
                {media.trim() && <span>{t('growth.social.mediaAttached')}</span>}
                {link.trim() && <span className="grow-preview-link">{link.trim()}</span>}
              </div>
            )}
          </div>
        </div>
        <div className="grow-form-row">
          <div className="field">
            <label htmlFor="gs-when">{t('growth.social.schedule')}</label>
            <input id="gs-when" type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
            <p className="helper">{t('growth.social.scheduleHint')}</p>
          </div>
          <div className="field">
            <label htmlFor="gs-link">{t('growth.social.link')}</label>
            <input id="gs-link" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" />
          </div>
        </div>
        <div className="field">
          <label htmlFor="gs-media">{t('growth.social.media')}</label>
          <input id="gs-media" value={media} onChange={(e) => setMedia(e.target.value)} placeholder="https://" />
          <p className="helper">{t('growth.social.mediaHint')}</p>
        </div>
        {!socialReady && <div className="grow-msg">{t('growth.social.connectFirst')}</div>}
        {overLimit && <div className="grow-msg err">{t('growth.social.overLimit')}</div>}
        <div className="grow-actions">
          <button type="button" className="btn" disabled={!body.trim() || overLimit || busy === 'save'} onClick={() => void create(false)}>
            {scheduledAt ? t('growth.social.scheduleBtn') : t('growth.social.saveDraft')}
          </button>
          <button type="button" className="btn primary" disabled={!body.trim() || overLimit || busy === 'publish' || !socialReady} onClick={() => void create(true)}>
            {busy === 'publish' ? t('growth.working') : t('growth.social.publishNow')}
          </button>
        </div>
      </section>

      <section className="panel panelpad">
        <h3>{t('growth.social.listTitle')} <span className="grow-tabcount">{data.social.length}</span></h3>
        <div className="sub">{t('growth.social.listSub')}</div>
        {data.social.length === 0 ? (
          <div className="grow-empty">{t('growth.social.empty')}</div>
        ) : (
          <div className="grow-list">
            {data.social.map((p: SocialPost) => (
              <div className={`grow-card grow-post${p.status === 'published' ? ' is-published' : ''}`} key={p.id}>
                <div className="grow-card-head">
                  <div className="grow-post-channel">
                    <span className="grow-ch-icon" data-channel={p.channel} aria-hidden="true">{channelIcon(p.channel)}</span>
                    <b>{channelLabel(p.channel)}</b>
                  </div>
                  <span className={`grow-pill ${p.status === 'published' ? 'ok' : p.status === 'failed' ? 'bad' : p.status === 'scheduled' || p.status === 'queued' ? 'warn' : 'info'}`}>
                    {t(`growth.status.${p.status}`)}
                  </span>
                </div>
                <div className="grow-body">{p.body}</div>
                {(p.media_url || p.link_url) && (
                  <div className="grow-post-attachments">
                    {p.media_url && <span>{t('growth.social.mediaAttached')}</span>}
                    {p.link_url && <a className="grow-link" href={p.link_url} target="_blank" rel="noreferrer">{p.link_url}</a>}
                  </div>
                )}
                <div className="grow-meta">
                  {p.scheduled_at && <span>{t('growth.social.when')}: {fmtDate(p.scheduled_at)}</span>}
                  {p.published_at && <span>{t('growth.social.publishedAt')}: {fmtDate(p.published_at)}</span>}
                  {p.error && <span style={{ color: 'var(--red)' }}>{p.error}</span>}
                </div>
                <div className="grow-actions">
                  {p.status !== 'published' && (
                    <button type="button" className="btn sm primary" disabled={busy === `pub-${p.id}` || !socialReady} onClick={() => void act(`pub-${p.id}`, () => api.growthPublishSocial(p.id), 'growth.social.published')}>
                      {busy === `pub-${p.id}` ? t('growth.working') : t('growth.social.publishNow')}
                    </button>
                  )}
                  <button type="button" className="btn sm" disabled={busy === `del-${p.id}`} onClick={() => { if (window.confirm(t('growth.confirmDelete'))) void act(`del-${p.id}`, () => api.growthDeleteSocial(p.id), 'growth.deleted'); }}>
                    {t('growth.delete')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Landing pages ----------
function emptyPage() {
  return {
    slug: '', title: '', headline: '', subheadline: '', body: '', cta_label: 'Get my free quote',
    thank_you: 'Thank you! We will contact you soon.', accent_color: '#1f4fd1', published: false,
    fields_json: { show_phone: true, show_city: true, show_state: true, show_zip: true, show_product: true } as Record<string, unknown>,
  };
}

function SitesTab({ data, reload, isAdmin }: { data: GrowthOverview; reload: () => Promise<void>; isAdmin: boolean }) {
  const { t } = useI18n();
  const { notice, busy, setBusy, flash } = useAction();
  const [form, setForm] = useState(emptyPage());
  const [editingId, setEditingId] = useState<string | null>(null);

  const setF = (patch: Partial<ReturnType<typeof emptyPage>>) => setForm((p) => ({ ...p, ...patch }));
  const setField = (key: string, value: boolean) => setForm((p) => ({ ...p, fields_json: { ...p.fields_json, [key]: value } }));

  function edit(page: LandingPage) {
    setEditingId(page.id);
    setForm({
      slug: page.slug, title: page.title, headline: page.headline, subheadline: page.subheadline, body: page.body,
      cta_label: page.cta_label, thank_you: page.thank_you, accent_color: page.accent_color, published: page.published,
      fields_json: { show_phone: true, show_city: true, show_state: true, show_zip: true, show_product: true, ...page.fields_json },
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function reset() { setEditingId(null); setForm(emptyPage()); }

  async function save() {
    setBusy('save');
    try {
      if (editingId) await api.growthUpdateSite(editingId, form);
      else await api.growthCreateSite(form);
      flash(t('growth.saved'));
      reset();
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function act(key: string, fn: () => Promise<unknown>, okKey: string) {
    setBusy(key);
    try { await fn(); flash(t(okKey)); await reload(); }
    catch (e) { flash(errText(e, t('growth.error')), true); }
    finally { setBusy(null); }
  }

  return (
    <div className="grow-grid">
      <SetupNote tone="ok" title={t('growth.setup.sitesOk')} items={[t('growth.setup.sitesOk1'), t('growth.setup.sitesTip')]} />
      {isAdmin ? (
      <section className="panel panelpad">
        <h3>{editingId ? t('growth.sites.editTitle') : t('growth.sites.newTitle')} <Hint title={t('growth.hintTitle')} text={t('growth.sites.hint')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
        <div className="sub">{t('growth.sites.newSub')}</div>
        <Notice n={notice} />
        <div className="grow-form-row">
          <div className="field"><label htmlFor="gl-slug">{t('growth.sites.address')}</label><input id="gl-slug" value={form.slug} onChange={(e) => setF({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} placeholder="free-quote" maxLength={60} /></div>
          <div className="field"><label htmlFor="gl-title">{t('growth.sites.pageTitle')}</label><input id="gl-title" value={form.title} onChange={(e) => setF({ title: e.target.value })} maxLength={160} /></div>
        </div>
        <div className="field"><label htmlFor="gl-headline">{t('growth.sites.headline')}</label><input id="gl-headline" value={form.headline} onChange={(e) => setF({ headline: e.target.value })} maxLength={200} /></div>
        <div className="field"><label htmlFor="gl-sub">{t('growth.sites.subheadline')}</label><input id="gl-sub" value={form.subheadline} onChange={(e) => setF({ subheadline: e.target.value })} maxLength={400} /></div>
        <div className="field"><label htmlFor="gl-body">{t('growth.sites.body')}</label><textarea id="gl-body" rows={5} value={form.body} onChange={(e) => setF({ body: e.target.value })} maxLength={8000} /></div>
        <div className="grow-form-row">
          <div className="field"><label htmlFor="gl-cta">{t('growth.sites.cta')}</label><input id="gl-cta" value={form.cta_label} onChange={(e) => setF({ cta_label: e.target.value })} maxLength={80} /></div>
          <div className="field"><label htmlFor="gl-thanks">{t('growth.sites.thankYou')}</label><input id="gl-thanks" value={form.thank_you} onChange={(e) => setF({ thank_you: e.target.value })} maxLength={500} /></div>
        </div>
        <div className="grow-form-row">
          <div className="field"><label htmlFor="gl-accent">{t('growth.sites.accent')}</label><input id="gl-accent" type="color" value={/^#[0-9a-fA-F]{6}$/.test(form.accent_color) ? form.accent_color : '#1f4fd1'} onChange={(e) => setF({ accent_color: e.target.value })} style={{ height: 38, padding: 3 }} /></div>
          <div className="field" style={{ display: 'flex', alignItems: 'flex-end' }}>
            <label className="grow-checks" style={{ margin: 0 }}><input type="checkbox" checked={form.published} onChange={(e) => setF({ published: e.target.checked })} /> {t('growth.sites.published')}</label>
          </div>
        </div>
        <div className="section-title">{t('growth.sites.formFields')}</div>
        <div className="grow-checks">
          {(['show_phone', 'show_city', 'show_state', 'show_zip', 'show_product'] as const).map((k) => (
            <label key={k}><input type="checkbox" checked={form.fields_json[k] !== false} onChange={(e) => setField(k, e.target.checked)} /> {t(`growth.sites.field.${k}`)}</label>
          ))}
        </div>
        <div className="grow-actions">
          <button type="button" className="btn primary" onClick={() => void save()} disabled={busy === 'save' || !form.slug || !form.title}>
            {busy === 'save' ? t('growth.saving') : editingId ? t('growth.saveChanges') : t('growth.create')}
          </button>
          {editingId && <button type="button" className="btn" onClick={reset}>{t('growth.cancel')}</button>}
        </div>
      </section>
      ) : (
        <div className="panel panelpad"><p className="helper" style={{ margin: 0 }}>{t('growth.adminOnly')}</p></div>
      )}

      <section className="panel panelpad">
        <h3>{t('growth.sites.listTitle')}</h3>
        <div className="sub">{t('growth.sites.listSub')}</div>
        {data.pages.length === 0 ? (
          <div className="grow-empty">{t('growth.sites.empty')}</div>
        ) : (
          <div className="grow-list">
            {data.pages.map((p) => (
              <div className="grow-card" key={p.id}>
                <div className="grow-card-head">
                  <div>
                    <b>{p.title}</b>
                    <div className="grow-meta">/{p.slug}</div>
                  </div>
                  <span className={`grow-pill ${p.published ? 'ok' : 'warn'}`}>{p.published ? t('growth.sites.live') : t('growth.sites.draft')}</span>
                </div>
                {p.headline && <div className="grow-body">{p.headline}</div>}
                <div className="grow-meta">
                  <span>{t('growth.sites.views')}: {p.views}</span>
                  <span>{t('growth.sites.submissions')}: {p.submissions}</span>
                </div>
                <div className="grow-actions">
                  <a className="btn sm" href={`/s/${p.slug}`} target="_blank" rel="noreferrer">{t('growth.open')}</a>
                  <button type="button" className="btn sm" onClick={async () => { const ok = await copyText(`${origin()}/s/${p.slug}`); flash(ok ? t('growth.copied') : `${origin()}/s/${p.slug}`, !ok); }}>{t('growth.copyLink')}</button>
                  {isAdmin && (
                    <>
                      <button type="button" className="btn sm" onClick={() => edit(p)}>{t('growth.edit')}</button>
                      <button type="button" className="btn sm" disabled={busy === `pub-${p.id}`} onClick={() => void act(`pub-${p.id}`, () => api.growthUpdateSite(p.id, { published: !p.published }), p.published ? 'growth.sites.unpublished' : 'growth.sites.publishedMsg')}>
                        {p.published ? t('growth.sites.unpublish') : t('growth.sites.publish')}
                      </button>
                      <button type="button" className="btn sm" disabled={busy === `del-${p.id}`} onClick={() => { if (window.confirm(t('growth.confirmDelete'))) void act(`del-${p.id}`, () => api.growthDeleteSite(p.id), 'growth.deleted'); }}>
                        {t('growth.delete')}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Forms and surveys ----------
const FORM_FIELD_TYPES: GrowthFormFieldType[] = ['text', 'email', 'phone', 'textarea', 'select', 'radio', 'checkbox', 'rating', 'hidden'];

function emptyFormField(key = '', label = '', type: GrowthFormFieldType = 'text', required = false): GrowthFormPayload['fields'][number] {
  return { key, label, type, required, placeholder: '', options: [], help: '' };
}

function emptyForm(): GrowthFormPayload {
  return {
    name: '', kind: 'form', slug: '', title: '', description: '',
    submit_label: 'Submit', success_message: 'Thank you! We received your answer.',
    redirect_url: null, consent_text: 'I agree to be contacted about my request.',
    require_consent: true, published: false,
    fields: [
      emptyFormField('first_name', 'First name', 'text', true),
      emptyFormField('last_name', 'Last name', 'text', true),
      emptyFormField('email', 'Email', 'email', true),
      emptyFormField('phone', 'Phone', 'phone', false),
      emptyFormField('message', 'How can we help?', 'textarea', false),
    ],
  };
}

function formAnswerText(v: unknown): string {
  if (Array.isArray(v)) return v.map(String).join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (v === null || v === undefined) return '';
  return String(v);
}

function FormsTab({ data, reload, isAdmin }: { data: GrowthOverview; reload: () => Promise<void>; isAdmin: boolean }) {
  const { t } = useI18n();
  const { notice, busy, setBusy, flash } = useAction();
  const [form, setForm] = useState<GrowthFormPayload>(emptyForm());
  const [editingId, setEditingId] = useState<string | null>(null);

  const setF = (patch: Partial<GrowthFormPayload>) => setForm((p) => ({ ...p, ...patch }));
  const setFieldAt = (i: number, patch: Partial<GrowthFormPayload['fields'][number]>) =>
    setForm((p) => ({ ...p, fields: p.fields.map((f, idx) => (idx === i ? { ...f, ...patch } : f)) }));

  function edit(f: GrowthForm) {
    setEditingId(f.id);
    setForm({
      name: f.name, kind: f.kind, slug: f.slug, title: f.title, description: f.description,
      submit_label: f.submit_label, success_message: f.success_message, redirect_url: f.redirect_url,
      fields: f.fields.map((x) => ({ key: x.key, label: x.label, type: x.type, required: x.required, placeholder: x.placeholder, options: x.options, help: x.help })),
      consent_text: f.consent_text, require_consent: f.require_consent, published: f.published,
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function reset() { setEditingId(null); setForm(emptyForm()); }

  async function save() {
    setBusy('save');
    try {
      const payload: GrowthFormPayload = { ...form, slug: form.slug.trim().toLowerCase(), redirect_url: form.redirect_url?.trim() || null };
      if (editingId) await api.growthUpdateForm(editingId, payload);
      else await api.growthCreateForm(payload);
      flash(t('growth.saved'));
      reset();
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function act(key: string, fn: () => Promise<unknown>, okKey: string) {
    setBusy(key);
    try { await fn(); flash(t(okKey)); await reload(); }
    catch (e) { flash(errText(e, t('growth.error')), true); }
    finally { setBusy(null); }
  }

  return (
    <div className="grow-grid">
      <SetupNote tone="info" title={t('growth.forms.title')} items={[t('growth.forms.sub'), t('growth.forms.hint')]} />
      {isAdmin ? (
      <section className="panel panelpad">
        <h3>{editingId ? t('growth.forms.editTitle') : t('growth.forms.newTitle')}</h3>
        <div className="sub">{t('growth.forms.sub')}</div>
        <Notice n={notice} />
        <div className="grow-form-row">
          <div className="field"><label htmlFor="gf-name">{t('growth.forms.name')}</label><input id="gf-name" value={form.name} onChange={(e) => setF({ name: e.target.value })} maxLength={120} /></div>
          <div className="field"><label htmlFor="gf-kind">{t('growth.forms.kind')}</label><select id="gf-kind" value={form.kind} onChange={(e) => setF({ kind: e.target.value as 'form' | 'survey' })}><option value="form">{t('growth.forms.kind.form')}</option><option value="survey">{t('growth.forms.kind.survey')}</option></select></div>
        </div>
        <div className="grow-form-row">
          <div className="field"><label htmlFor="gf-slug">{t('growth.forms.slug')}</label><input id="gf-slug" value={form.slug} onChange={(e) => setF({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} placeholder="free-quote" maxLength={60} /></div>
          <div className="field"><label htmlFor="gf-title">{t('growth.forms.titleLabel')}</label><input id="gf-title" value={form.title} onChange={(e) => setF({ title: e.target.value })} maxLength={160} /></div>
        </div>
        <div className="field"><label htmlFor="gf-desc">{t('growth.forms.description')}</label><textarea id="gf-desc" rows={2} value={form.description} onChange={(e) => setF({ description: e.target.value })} maxLength={2000} /></div>
        <div className="grow-form-row">
          <div className="field"><label htmlFor="gf-submit">{t('growth.forms.submitLabel')}</label><input id="gf-submit" value={form.submit_label} onChange={(e) => setF({ submit_label: e.target.value })} maxLength={60} /></div>
          <div className="field"><label htmlFor="gf-success">{t('growth.forms.successMessage')}</label><input id="gf-success" value={form.success_message} onChange={(e) => setF({ success_message: e.target.value })} maxLength={500} /></div>
        </div>
        <div className="grow-form-row">
          <div className="field"><label htmlFor="gf-redirect">{t('growth.forms.redirectUrl')}</label><input id="gf-redirect" value={form.redirect_url ?? ''} onChange={(e) => setF({ redirect_url: e.target.value })} placeholder="https://" maxLength={500} /></div>
          <div className="field" style={{ display: 'flex', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
            <label className="grow-checks" style={{ margin: 0 }}><input type="checkbox" checked={form.require_consent} onChange={(e) => setF({ require_consent: e.target.checked })} /> {t('growth.forms.requireConsent')}</label>
            <label className="grow-checks" style={{ margin: 0 }}><input type="checkbox" checked={form.published} onChange={(e) => setF({ published: e.target.checked })} /> {t('growth.forms.published')}</label>
          </div>
        </div>
        {form.require_consent && (
          <div className="field"><label htmlFor="gf-consent">{t('growth.forms.consentText')}</label><input id="gf-consent" value={form.consent_text} onChange={(e) => setF({ consent_text: e.target.value })} maxLength={500} /></div>
        )}

        <div className="section-title">{t('growth.forms.fields')}</div>
        <div className="grow-stack">
          {form.fields.map((f, i) => (
            <div className="grow-card" key={i}>
              <div className="grow-form-row">
                <div className="field"><label>{t('growth.forms.fieldLabel')}</label><input value={f.label ?? ''} onChange={(e) => setFieldAt(i, { label: e.target.value })} maxLength={120} /></div>
                <div className="field"><label>{t('growth.forms.fieldKey')}</label><input value={f.key} onChange={(e) => setFieldAt(i, { key: e.target.value.replace(/[^a-zA-Z0-9_]/g, '_') })} maxLength={40} /></div>
              </div>
              <div className="grow-form-row">
                <div className="field"><label>{t('growth.forms.fieldType')}</label><select value={f.type} onChange={(e) => setFieldAt(i, { type: e.target.value as GrowthFormFieldType })}>{FORM_FIELD_TYPES.map((ft) => <option key={ft} value={ft}>{t(`growth.forms.fieldType.${ft}`)}</option>)}</select></div>
                <div className="field" style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
                  <label className="grow-checks" style={{ margin: 0 }}><input type="checkbox" checked={Boolean(f.required)} onChange={(e) => setFieldAt(i, { required: e.target.checked })} /> {t('growth.forms.fieldRequired')}</label>
                  <button type="button" className="btn sm" onClick={() => setF({ fields: form.fields.filter((_, idx) => idx !== i) })}>{t('growth.forms.removeField')}</button>
                </div>
              </div>
              {(['select', 'radio', 'checkbox'] as GrowthFormFieldType[]).includes(f.type) && (
                <div className="field"><label>{t('growth.forms.fieldOptions')}</label><input value={(f.options ?? []).join(', ')} onChange={(e) => setFieldAt(i, { options: e.target.value.split(',').map((o) => o.trim()).filter(Boolean) })} placeholder="Option one, Option two" /></div>
              )}
              {f.type === 'hidden' && (
                <div className="field"><label>{t('growth.forms.fieldPlaceholder')}</label><input value={f.placeholder ?? ''} onChange={(e) => setFieldAt(i, { placeholder: e.target.value })} maxLength={160} /></div>
              )}
            </div>
          ))}
        </div>
        <div className="grow-actions">
          <button type="button" className="btn" onClick={() => setF({ fields: [...form.fields, emptyFormField(`field_${form.fields.length + 1}`, 'New question', 'text', false)] })} disabled={form.fields.length >= 30}>{t('growth.forms.addField')}</button>
        </div>
        <div className="grow-actions">
          <button type="button" className="btn primary" onClick={() => void save()} disabled={busy === 'save' || !form.name.trim() || !form.slug || form.fields.length === 0}>
            {busy === 'save' ? t('growth.saving') : editingId ? t('growth.saveChanges') : t('growth.create')}
          </button>
          {editingId && <button type="button" className="btn" onClick={reset}>{t('growth.cancel')}</button>}
        </div>
      </section>
      ) : (
        <div className="panel panelpad"><p className="helper" style={{ margin: 0 }}>{t('growth.adminOnly')}</p></div>
      )}

      <section className="panel panelpad">
        <h3>{t('growth.forms.listTitle')}</h3>
        <div className="sub">{t('growth.forms.listSub')}</div>
        {data.forms.length === 0 ? (
          <div className="grow-empty">{t('growth.forms.empty')}</div>
        ) : (
          <div className="grow-list">
            {data.forms.map((f) => (
              <div className="grow-card" key={f.id}>
                <div className="grow-card-head">
                  <div>
                    <b>{f.name}</b>
                    <div className="grow-meta">/{f.slug} · {t(`growth.forms.kind.${f.kind}`)}</div>
                  </div>
                  <span className={`grow-pill ${f.published ? 'ok' : 'warn'}`}>{f.published ? t('growth.sites.live') : t('growth.sites.draft')}</span>
                </div>
                {f.title && f.title !== f.name && <div className="grow-body">{f.title}</div>}
                <div className="grow-meta">
                  <span>{t('growth.forms.views')}: {f.views}</span>
                  <span>{t('growth.forms.submissions')}: {f.submissions}</span>
                  <span>{f.fields.length} {t('growth.forms.fields')}</span>
                </div>
                <div className="grow-actions">
                  <a className="btn sm" href={`/f/${f.slug}`} target="_blank" rel="noreferrer">{t('growth.open')}</a>
                  <button type="button" className="btn sm" onClick={async () => { const ok = await copyText(`${origin()}/f/${f.slug}`); flash(ok ? t('growth.copied') : `${origin()}/f/${f.slug}`, !ok); }}>{t('growth.copyLink')}</button>
                  <button type="button" className="btn sm" onClick={async () => { const code = `<iframe src="${origin()}/f/${f.slug}" width="100%" height="720" style="border:0" title="${f.name.replace(/"/g, '')}"></iframe>`; const ok = await copyText(code); flash(ok ? t('growth.copied') : code, !ok); }}>{t('growth.forms.copyEmbed')}</button>
                  {isAdmin && (
                    <>
                      <button type="button" className="btn sm" onClick={() => edit(f)}>{t('growth.edit')}</button>
                      <button type="button" className="btn sm" disabled={busy === `pub-${f.id}`} onClick={() => void act(`pub-${f.id}`, () => api.growthUpdateForm(f.id, { published: !f.published }), f.published ? 'growth.sites.unpublished' : 'growth.sites.publishedMsg')}>
                        {f.published ? t('growth.sites.unpublish') : t('growth.sites.publish')}
                      </button>
                      <button type="button" className="btn sm" disabled={busy === `del-${f.id}`} onClick={() => { if (window.confirm(t('growth.forms.confirmDelete'))) void act(`del-${f.id}`, () => api.growthDeleteForm(f.id), 'growth.deleted'); }}>
                        {t('growth.delete')}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel panelpad">
        <h3>{t('growth.forms.submissionsTitle')}</h3>
        <div className="sub">{t('growth.forms.submissionsSub')}</div>
        {data.formSubmissions.length === 0 ? (
          <div className="grow-empty">{t('growth.forms.submissionsEmpty')}</div>
        ) : (
          <div className="grow-list">
            {data.formSubmissions.map((s) => {
              const def = data.forms.find((f) => f.id === s.form_id);
              const entries = Object.entries(s.answers).filter(([, v]) => !(v === '' || v === false || (Array.isArray(v) && v.length === 0)));
              return (
                <div className="grow-card" key={s.id}>
                  <div className="grow-card-head">
                    <div>
                      <b>{s.submitter_name || s.submitter_email || s.submitter_phone || t('growth.forms.anonymous')}</b>
                      <div className="grow-meta">{s.form_name} · {fmtDate(s.created_at)}</div>
                    </div>
                    <span className={`grow-pill ${s.lead_id ? 'ok' : 'info'}`}>{s.lead_id ? t('growth.forms.lead') : t('growth.forms.anonymous')}</span>
                  </div>
                  {entries.length > 0 && (
                    <div className="grow-meta" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                      {entries.map(([k, v]) => (
                        <span key={k}><b>{def?.fields.find((f) => f.key === k)?.label ?? k}:</b> {formAnswerText(v)}</span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Payments ----------
function PaymentsTab({ data, reload, isAdmin }: { data: GrowthOverview; reload: () => Promise<void>; isAdmin: boolean }) {
  const { t } = useI18n();
  const { notice, busy, setBusy, flash } = useAction();
  const [leadId, setLeadId] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [productId, setProductId] = useState('');
  const [desc, setDesc] = useState('');
  const [amount, setAmount] = useState('');
  const [checkout, setCheckout] = useState(true);
  const [settings, setSettings] = useState<GrowthSettings>(data.settings);
  const [prodName, setProdName] = useState('');
  const [prodDesc, setProdDesc] = useState('');
  const [prodAmount, setProdAmount] = useState('');

  function useProduct(id: string) {
    setProductId(id);
    const p = data.products.find((x) => x.id === id);
    if (p) {
      setDesc([p.name, p.description].filter(Boolean).join(' — ').slice(0, 300));
      setAmount((p.amount_cents / 100).toFixed(2));
    }
  }

  async function addProduct() {
    const cents = Math.round(Number(prodAmount) * 100);
    if (!prodName.trim() || !Number.isFinite(cents) || cents < 50) { flash(t('growth.products.badInput'), true); return; }
    setBusy('product');
    try {
      await api.growthCreateProduct({ name: prodName.trim(), description: prodDesc.trim(), amount_cents: cents });
      setProdName(''); setProdDesc(''); setProdAmount('');
      flash(t('growth.products.created'));
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function create() {
    const cents = productId && !amount ? null : Math.round(Number(amount) * 100);
    if (cents !== null && (!Number.isFinite(cents) || cents < 50)) { flash(t('growth.payments.badAmount'), true); return; }
    setBusy('create');
    try {
      await api.growthCreatePayment({ lead_id: leadId || null, product_id: productId || null, customer_name: name || null, customer_email: email || null, description: desc || null, amount_cents: cents, create_checkout: checkout && onlineReady });
      setLeadId(''); setName(''); setEmail(''); setProductId(''); setDesc(''); setAmount('');
      flash(t('growth.payments.created'));
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function act(key: string, fn: () => Promise<unknown>, okKey: string) {
    setBusy(key);
    try { await fn(); flash(t(okKey)); await reload(); }
    catch (e) { flash(errText(e, t('growth.error')), true); await reload(); }
    finally { setBusy(null); }
  }

  async function saveSettings() {
    setBusy('settings');
    try {
      const res = await api.growthUpdateSettings(settings);
      setSettings(res.settings);
      flash(t('growth.saved'));
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  const onlineReady = data.status.stripe_configured && settings.payments_enabled;
  const payTone: 'ok' | 'warn' | 'info' = !data.status.stripe_configured ? 'warn' : settings.payments_enabled ? 'ok' : 'info';
  return (
    <div className="grow-grid">
      <SetupNote
        tone={payTone}
        title={t(!data.status.stripe_configured ? 'growth.setup.payWarn' : settings.payments_enabled ? 'growth.setup.payOk' : 'growth.setup.payOff')}
        items={!data.status.stripe_configured
          ? [t('growth.setup.payWarn1'), t('growth.setup.payWarn2')]
          : settings.payments_enabled ? [t('growth.setup.payOk1')] : [t('growth.setup.payOff1')]}
      />
      <div className="grow-stack">
        {isAdmin && (
        <section className="panel panelpad">
          <h3>{t('growth.payments.newTitle')} <Hint title={t('growth.hintTitle')} text={t('growth.payments.hint')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
          <div className="sub">{t('growth.payments.newSub')}</div>
          <Notice n={notice} />
          <div className="field">
            <label htmlFor="gp-lead">{t('growth.payments.lead')}</label>
            <select id="gp-lead" value={leadId} onChange={(e) => setLeadId(e.target.value)}>
              <option value="">{t('growth.reviews.manual')}</option>
              {data.leads.map((l) => <option key={l.id} value={l.id}>{l.first_name} {l.last_name} — {l.status}</option>)}
            </select>
          </div>
          {!leadId && (
            <div className="grow-form-row">
              <div className="field"><label htmlFor="gp-name">{t('growth.reviews.name')}</label><input id="gp-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={160} /></div>
              <div className="field"><label htmlFor="gp-email">{t('growth.reviews.email')}</label><input id="gp-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} /></div>
            </div>
          )}
          {data.products.filter((p) => p.active).length > 0 && (
            <div className="field">
              <label htmlFor="gp-product">{t('growth.products.choose')}</label>
              <select id="gp-product" value={productId} onChange={(e) => useProduct(e.target.value)}>
                <option value="">{t('growth.products.none')}</option>
                {data.products.filter((p) => p.active).map((p) => (
                  <option key={p.id} value={p.id}>{p.name} — {money(p.amount_cents, p.currency)}</option>
                ))}
              </select>
            </div>
          )}
          <div className="field"><label htmlFor="gp-desc">{t('growth.payments.description')}</label><input id="gp-desc" value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={300} placeholder={t('growth.payments.descPlaceholder')} /></div>
          <div className="grow-form-row">
            <div className="field"><label htmlFor="gp-amount">{t('growth.payments.amount')}</label><input id="gp-amount" type="number" min={0.5} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="150.00" /></div>
            <div className="field" style={{ display: 'flex', alignItems: 'flex-end' }}>
              <label className="grow-checks" style={{ margin: 0 }}><input type="checkbox" checked={checkout && onlineReady} onChange={(e) => setCheckout(e.target.checked)} disabled={!onlineReady} /> {t('growth.payments.checkout')}</label>
            </div>
          </div>
          {!data.status.stripe_configured && <p className="helper">{t('growth.payments.stripeNotSet')}</p>}
          {data.status.stripe_configured && !settings.payments_enabled && <p className="helper">{t('growth.payments.needOnline')}</p>}
          <button type="button" className="btn primary" onClick={() => void create()} disabled={busy === 'create' || (!desc.trim() && !productId) || (!amount && !productId)}>
            {busy === 'create' ? t('growth.working') : t('growth.payments.create')}
          </button>
        </section>
        )}

        <section className="panel panelpad">
          <h3>{t('growth.payments.settingsTitle')}</h3>
          <div className="sub">{t('growth.payments.settingsSub')}</div>
          <div className="grow-checks">
            <label><input type="checkbox" checked={settings.payments_enabled} onChange={(e) => setSettings((p) => ({ ...p, payments_enabled: e.target.checked }))} disabled={!isAdmin || !data.status.stripe_configured} /> {t('growth.payments.enabled')}</label>
          </div>
          <div className="field"><label htmlFor="gp-instr">{t('growth.payments.instructions')}</label><textarea id="gp-instr" rows={3} value={settings.payment_instructions} onChange={(e) => setSettings((p) => ({ ...p, payment_instructions: e.target.value }))} disabled={!isAdmin} /></div>
          {isAdmin ? (
            <button type="button" className="btn primary" onClick={() => void saveSettings()} disabled={busy === 'settings'}>
              {busy === 'settings' ? t('growth.saving') : t('growth.save')}
            </button>
          ) : (
            <p className="helper">{t('growth.adminOnly')}</p>
          )}
        </section>

        <section className="panel panelpad">
          <h3>{t('growth.products.title')}</h3>
          <div className="sub">{t('growth.products.sub')}</div>
          {isAdmin && (
            <>
              <div className="field"><label htmlFor="gpr-name">{t('growth.products.name')}</label><input id="gpr-name" value={prodName} onChange={(e) => setProdName(e.target.value)} maxLength={160} placeholder={t('growth.products.namePlaceholder')} /></div>
              <div className="field"><label htmlFor="gpr-desc">{t('growth.products.description')}</label><input id="gpr-desc" value={prodDesc} onChange={(e) => setProdDesc(e.target.value)} maxLength={500} /></div>
              <div className="grow-form-row">
                <div className="field"><label htmlFor="gpr-amount">{t('growth.products.price')}</label><input id="gpr-amount" type="number" min={0.5} step="0.01" value={prodAmount} onChange={(e) => setProdAmount(e.target.value)} placeholder="150.00" /></div>
                <div className="field" style={{ display: 'flex', alignItems: 'flex-end' }}>
                  <button type="button" className="btn" onClick={() => void addProduct()} disabled={busy === 'product' || !prodName.trim() || !prodAmount}>{busy === 'product' ? t('growth.working') : t('growth.products.add')}</button>
                </div>
              </div>
            </>
          )}
          {data.products.length > 0 && (
            <div className="grow-list" style={{ marginTop: 12 }}>
              {data.products.map((p) => (
                <div className="grow-card" key={p.id}>
                  <div className="grow-card-head">
                    <div><b>{p.name}</b><div className="grow-meta">{money(p.amount_cents, p.currency)}{p.description ? ` · ${p.description}` : ''}</div></div>
                    <span className={`grow-pill ${p.active ? 'ok' : 'warn'}`}>{p.active ? t('growth.products.active') : t('growth.products.inactive')}</span>
                  </div>
                  {isAdmin && (
                    <div className="grow-actions">
                      {p.active && <button type="button" className="btn sm" onClick={() => { setProductId(p.id); setDesc([p.name, p.description].filter(Boolean).join(' — ').slice(0, 300)); setAmount((p.amount_cents / 100).toFixed(2)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>{t('growth.products.use')}</button>}
                      <button type="button" className="btn sm" disabled={busy === `prod-${p.id}`} onClick={() => void act(`prod-${p.id}`, () => api.growthUpdateProduct(p.id, { active: !p.active }), 'growth.saved')}>
                        {p.active ? t('growth.reports.turnOff') : t('growth.reports.turnOn')}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="panel panelpad">
        <h3>{t('growth.payments.listTitle')}</h3>
        <div className="sub">{t('growth.payments.listSub')}</div>
        {data.payments.length === 0 ? (
          <div className="grow-empty">{t('growth.payments.empty')}</div>
        ) : (
          <div className="grow-list">
            {data.payments.map((p) => (
              <div className="grow-card" key={p.id}>
                <div className="grow-card-head">
                  <div>
                    <b>{money(p.amount_cents, p.currency)} · {p.customer_name}</b>
                    <div className="grow-meta">{p.description}</div>
                    {p.customer_email && <div className="grow-meta">{p.customer_email}</div>}
                  </div>
                  <span className={`grow-pill ${p.status === 'paid' ? 'ok' : p.status === 'cancelled' ? 'bad' : 'warn'}`}>{t(`growth.status.${p.status}`)}</span>
                </div>
                <div className="grow-meta">{fmtDate(p.created_at)}{p.paid_at ? ` · ${t('growth.payments.paidAt')} ${fmtDate(p.paid_at)}` : ''}</div>
                <div className="grow-actions">
                  <a className="btn sm" href={`/pay/${p.token}`} target="_blank" rel="noreferrer">{t('growth.open')}</a>
                  <button type="button" className="btn sm" onClick={async () => { const ok = await copyText(`${origin()}/pay/${p.token}`); flash(ok ? t('growth.copied') : `${origin()}/pay/${p.token}`, !ok); }}>{t('growth.copyLink')}</button>
                  {isAdmin && p.status === 'pending' && p.stripe_session_id && data.status.stripe_configured && (
                    <button type="button" className="btn sm" disabled={busy === `sync-${p.id}`} onClick={() => void act(`sync-${p.id}`, () => api.growthSyncPayment(p.id), 'growth.saved')}>{t('growth.payments.sync')}</button>
                  )}
                  {isAdmin && p.status === 'pending' && (
                    <button type="button" className="btn sm primary" disabled={busy === `paid-${p.id}`} onClick={() => void act(`paid-${p.id}`, () => api.growthMarkPaid(p.id), 'growth.saved')}>{t('growth.payments.markPaid')}</button>
                  )}
                  {isAdmin && p.status === 'pending' && (
                    <button type="button" className="btn sm" disabled={busy === `cancel-${p.id}`} onClick={() => void act(`cancel-${p.id}`, () => api.growthCancelPayment(p.id), 'growth.saved')}>{t('growth.cancel')}</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Receptionist ----------
function ReceptionistTab({ data, reload, isAdmin }: { data: GrowthOverview; reload: () => Promise<void>; isAdmin: boolean }) {
  const { t } = useI18n();
  const { notice, busy, setBusy, flash } = useAction();
  const [settings, setSettings] = useState<GrowthSettings>(data.settings);
  const [chat, setChat] = useState<{ role: 'user' | 'assistant'; text: string }[]>([]);
  const [question, setQuestion] = useState('');

  async function save() {
    setBusy('save');
    try {
      const res = await api.growthUpdateSettings(settings);
      setSettings(res.settings);
      flash(t('growth.saved'));
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function ask() {
    if (!question.trim()) return;
    const q = question.trim();
    setQuestion('');
    setChat((p) => [...p, { role: 'user', text: q }]);
    setBusy('chat');
    try {
      const res = await fetch('/api/v1/receptionist/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q, history: chat.slice(-8).map((c) => ({ role: c.role, content: c.text })) }),
      });
      const j = (await res.json()) as { answer?: string; message?: string; error?: string };
      setChat((p) => [...p, { role: 'assistant', text: j.answer ?? j.message ?? j.error ?? t('growth.error') }]);
      await reload();
    } catch {
      setChat((p) => [...p, { role: 'assistant', text: t('growth.error') }]);
    } finally { setBusy(null); }
  }

  async function markDone(id: string) {
    setBusy(`inq-${id}`);
    try { await api.growthUpdateInquiry(id, 'done'); await reload(); }
    catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  const setS = <K extends keyof GrowthSettings>(k: K, v: GrowthSettings[K]) => setSettings((p) => ({ ...p, [k]: v }));

  return (
    <div className="grow-grid">
      <SetupNote
        tone={settings.receptionist_enabled ? 'ok' : 'warn'}
        title={t(!settings.receptionist_enabled ? 'growth.setup.phoneWarn' : settings.receptionist_ai_enabled ? 'growth.setup.phoneOk' : 'growth.setup.phoneNoAi')}
        items={settings.receptionist_enabled
          ? [t('growth.setup.phoneOk1'), t('growth.setup.phoneWarn1'), t('growth.setup.phoneWarn2')]
          : [t('growth.setup.phoneWarn1'), t('growth.setup.phoneWarn2')]}
      />
      <div className="grow-stack">
        <section className="panel panelpad">
          <h3>{t('growth.receptionist.settingsTitle')} <Hint title={t('growth.hintTitle')} text={t('growth.receptionist.hint')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
          <div className="sub">{t('growth.receptionist.settingsSub')}</div>
          <Notice n={notice} />
          <div className="grow-checks">
            <label><input type="checkbox" checked={settings.receptionist_enabled} onChange={(e) => setS('receptionist_enabled', e.target.checked)} disabled={!isAdmin} /> {t('growth.receptionist.enabled')}</label>
            <label><input type="checkbox" checked={settings.receptionist_ai_enabled} onChange={(e) => setS('receptionist_ai_enabled', e.target.checked)} disabled={!isAdmin} /> {t('growth.receptionist.aiEnabled')}</label>
          </div>
          <div className="field"><label htmlFor="greet">{t('growth.receptionist.greeting')}</label><textarea id="greet" rows={2} value={settings.receptionist_greeting} onChange={(e) => setS('receptionist_greeting', e.target.value)} disabled={!isAdmin} /></div>
          <div className="field"><label htmlFor="after">{t('growth.receptionist.afterHours')}</label><textarea id="after" rows={2} value={settings.receptionist_after_hours} onChange={(e) => setS('receptionist_after_hours', e.target.value)} disabled={!isAdmin} /></div>
          <div className="field"><label htmlFor="sms-reply">{t('growth.receptionist.smsReply')}</label><input id="sms-reply" value={settings.receptionist_sms_reply} onChange={(e) => setS('receptionist_sms_reply', e.target.value)} disabled={!isAdmin} />
            <p className="helper">{t('growth.receptionist.smsHint')}</p>
          </div>
          <div className="field"><label htmlFor="allowed-origins">{t('growth.receptionist.allowedOrigins')}</label><input id="allowed-origins" value={settings.receptionist_allowed_origins} onChange={(e) => setS('receptionist_allowed_origins', e.target.value)} disabled={!isAdmin} placeholder="https://www.youragency.com" />
            <p className="helper">{t('growth.receptionist.allowedOriginsHint')}</p>
          </div>
          <p className="helper">{t('growth.receptionist.aiHint')}</p>
          {isAdmin ? (
            <button type="button" className="btn primary" onClick={() => void save()} disabled={busy === 'save'}>
              {busy === 'save' ? t('growth.saving') : t('growth.save')}
            </button>
          ) : (
            <p className="helper">{t('growth.adminOnly')}</p>
          )}
        </section>

        <section className="panel panelpad">
          <h3>{t('growth.receptionist.testTitle')}</h3>
          <div className="sub">{t('growth.receptionist.testSub')}</div>
          {settings.receptionist_enabled ? (
            <>
              <div className="grow-chat">
                {chat.length === 0 && <div className="grow-empty">{t('growth.receptionist.testEmpty')}</div>}
                {chat.map((c, i) => <div key={i} className={`grow-bubble ${c.role === 'user' ? 'user' : 'bot'}`}>{c.text}</div>)}
              </div>
              <div className="copyrow">
                <input value={question} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void ask(); }} placeholder={t('growth.receptionist.testPlaceholder')} maxLength={2000} aria-label={t('growth.receptionist.testPlaceholder')} />
                <button type="button" className="btn sm primary" disabled={busy === 'chat' || !question.trim()} onClick={() => void ask()}>{busy === 'chat' ? t('growth.working') : t('growth.receptionist.ask')}</button>
              </div>
            </>
          ) : (
            <div className="grow-msg">{t('growth.receptionist.turnOnFirst')}</div>
          )}
        </section>

        <section className="panel panelpad">
          <h3>{t('growth.receptionist.widgetTitle')}</h3>
          <div className="sub">{t('growth.receptionist.widgetSub')}</div>
          <Notice n={notice} />
          <div className="copyrow">
            <input readOnly value={`<script src="${origin()}/api/v1/receptionist/widget.js" async></script>`} onFocus={(e) => e.currentTarget.select()} aria-label={t('growth.receptionist.widgetTitle')} />
            <button type="button" className="btn sm primary" onClick={async () => { const code = `<script src="${origin()}/api/v1/receptionist/widget.js" async></script>`; const ok = await copyText(code); flash(ok ? t('growth.copied') : code, !ok); }}>{t('growth.receptionist.copyWidget')}</button>
          </div>
          <p className="helper">{t('growth.receptionist.widgetHint')}</p>
        </section>
      </div>

      <section className="panel panelpad">
        <h3>{t('growth.receptionist.inboxTitle')}</h3>
        <div className="sub">{t('growth.receptionist.inboxSub')}</div>
        {data.inquiries.length === 0 ? (
          <div className="grow-empty">{t('growth.receptionist.inboxEmpty')}</div>
        ) : (
          <div className="grow-list">
            {data.inquiries.map((raw) => {
              const i = raw as Record<string, any>;
              const done = i.status === 'done';
              return (
                <div className="grow-card" key={String(i.id)}>
                  <div className="grow-card-head">
                    <b>{i.kind === 'missed_call' ? t('growth.receptionist.missedCall') : t('growth.receptionist.chat')} · {String(i.name || i.phone || i.phone || t('growth.receptionist.visitor'))}</b>
                    <span className={`grow-pill ${done ? 'ok' : 'warn'}`}>{t(done ? 'growth.status.done' : 'growth.status.open')}</span>
                  </div>
                  {i.phone && <div className="grow-meta">{String(i.phone)}</div>}
                  {i.question && <div className="grow-body">{t('growth.receptionist.question')}: {String(i.question)}</div>}
                  {i.answer && <div className="grow-body">{t('growth.receptionist.answer')}: {String(i.answer)}</div>}
                  <div className="grow-meta">{fmtDate(String(i.created_at))}</div>
                  {!done && (
                    <div className="grow-actions">
                      <button type="button" className="btn sm" disabled={busy === `inq-${i.id}`} onClick={() => void markDone(String(i.id))}>{t('growth.receptionist.markDone')}</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Reports ----------
function ReportsTab({ data, reload, isAdmin }: { data: GrowthOverview; reload: () => Promise<void>; isAdmin: boolean }) {
  const { t } = useI18n();
  const { notice, busy, setBusy, flash } = useAction();
  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState<'daily' | 'weekly' | 'monthly'>('weekly');
  const [recipients, setRecipients] = useState('');
  const [enabled, setEnabled] = useState(false);

  async function create() {
    setBusy('create');
    try {
      await api.growthCreateSchedule({ name, frequency, recipients, enabled });
      setName(''); setRecipients(''); setEnabled(false);
      flash(t('growth.reports.created'));
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function act(key: string, fn: () => Promise<unknown>, okKey: string) {
    setBusy(key);
    try { await fn(); flash(t(okKey)); await reload(); }
    catch (e) { flash(errText(e, t('growth.error')), true); await reload(); }
    finally { setBusy(null); }
  }

  return (
    <div className="grow-grid">
      <SetupNote
        tone={data.status.email_ready ? 'ok' : 'warn'}
        title={t(data.status.email_ready ? 'growth.setup.reportsOk' : 'growth.setup.reportsWarn')}
        items={[t(data.status.email_ready ? 'growth.setup.reportsOk1' : 'growth.setup.reportsWarn1')]}
      />
      {isAdmin && (
      <section className="panel panelpad">
        <h3>{t('growth.reports.newTitle')} <Hint title={t('growth.hintTitle')} text={t('growth.reports.hint')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
        <div className="sub">{t('growth.reports.newSub')}</div>
        <Notice n={notice} />
        {!data.status.email_ready && <div className="grow-msg">{t('growth.reports.noMailbox')}</div>}
        <div className="field"><label htmlFor="rep-name">{t('growth.reports.name')}</label><input id="rep-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder={t('growth.reports.namePlaceholder')} /></div>
        <div className="grow-form-row">
          <div className="field">
            <label htmlFor="rep-freq">{t('growth.reports.frequency')}</label>
            <select id="rep-freq" value={frequency} onChange={(e) => setFrequency(e.target.value as 'daily' | 'weekly' | 'monthly')}>
              <option value="daily">{t('growth.reports.daily')}</option>
              <option value="weekly">{t('growth.reports.weekly')}</option>
              <option value="monthly">{t('growth.reports.monthly')}</option>
            </select>
          </div>
          <div className="field"><label htmlFor="rep-to">{t('growth.reports.recipients')}</label><input id="rep-to" value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="owner@agency.com, team@agency.com" /></div>
        </div>
        <div className="grow-checks">
          <label><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> {t('growth.reports.enabled')}</label>
        </div>
        <button type="button" className="btn primary" onClick={() => void create()} disabled={busy === 'create' || !name.trim() || !recipients.trim()}>
          {busy === 'create' ? t('growth.working') : t('growth.reports.create')}
        </button>
      </section>
      )}
      {!isAdmin && <div className="panel panelpad"><p className="helper" style={{ margin: 0 }}>{t('growth.adminOnly')}</p></div>}

      <section className="panel panelpad">
        <h3>{t('growth.reports.listTitle')}</h3>
        <div className="sub">{t('growth.reports.listSub')}</div>
        {data.schedules.length === 0 ? (
          <div className="grow-empty">{t('growth.reports.empty')}</div>
        ) : (
          <div className="grow-list">
            {data.schedules.map((s) => (
              <div className="grow-card" key={s.id}>
                <div className="grow-card-head">
                  <div>
                    <b>{s.name}</b>
                    <div className="grow-meta">{t(`growth.reports.${s.frequency}`)} · {s.recipients}</div>
                  </div>
                  <span className={`grow-pill ${s.enabled ? 'ok' : 'warn'}`}>{s.enabled ? t('growth.reports.on') : t('growth.reports.off')}</span>
                </div>
                <div className="grow-meta">
                  <span>{t('growth.reports.next')}: {fmtDate(s.next_run_at)}</span>
                  <span>{t('growth.reports.last')}: {fmtDate(s.last_sent_at)}</span>
                  {s.last_status && <span>{s.last_status}</span>}
                </div>
                {isAdmin && (
                <div className="grow-actions">
                  <button type="button" className="btn sm primary" disabled={busy === `send-${s.id}`} onClick={() => void act(`send-${s.id}`, () => api.growthSendSchedule(s.id), 'growth.reports.sent')}>
                    {busy === `send-${s.id}` ? t('growth.working') : t('growth.reports.sendNow')}
                  </button>
                  <button type="button" className="btn sm" disabled={busy === `tog-${s.id}`} onClick={() => void act(`tog-${s.id}`, () => api.growthUpdateSchedule(s.id, { enabled: !s.enabled }), 'growth.saved')}>
                    {s.enabled ? t('growth.reports.turnOff') : t('growth.reports.turnOn')}
                  </button>
                  <button type="button" className="btn sm" disabled={busy === `del-${s.id}`} onClick={() => { if (window.confirm(t('growth.confirmDelete'))) void act(`del-${s.id}`, () => api.growthDeleteSchedule(s.id), 'growth.deleted'); }}>
                    {t('growth.delete')}
                  </button>
                </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Workflows ----------
function WorkflowsTab({ data, reload, isAdmin }: { data: GrowthOverview; reload: () => Promise<void>; isAdmin: boolean }) {
  const { t } = useI18n();
  const { notice, busy, setBusy, flash } = useAction();
  const [prompt, setPrompt] = useState('');
  const [draft, setDraft] = useState<WorkflowDraft | null>(null);
  const [editingWorkflowId, setEditingWorkflowId] = useState<string | null>(null);
  const [wfName, setWfName] = useState('');
  const [wfTrigger, setWfTrigger] = useState<Workflow['trigger_type']>('new_lead');
  const [wfSteps, setWfSteps] = useState<WorkflowStep[]>([]);
  const [wfEnabled, setWfEnabled] = useState(false);

  function resetBuilder() {
    setEditingWorkflowId(null); setWfName(''); setWfTrigger('new_lead'); setWfSteps([]); setWfEnabled(false);
  }

  function editWorkflow(w: Workflow) {
    setEditingWorkflowId(w.id);
    setWfName(w.name);
    setWfTrigger(w.trigger_type);
    setWfSteps(w.steps.map((s) => ({ ...s })));
    setWfEnabled(w.enabled);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function addManualStep(type: WorkflowStep['type']) {
    const step: WorkflowStep = type === 'wait'
      ? { type: 'wait', delay_days: 1 }
      : type === 'task'
        ? { type: 'task', title: 'Call {{first_name}}' }
        : type === 'review_request'
          ? { type: 'review_request' }
          : { type, subject: type === 'send_email' ? 'Checking in' : 'Checking in', body: 'Hi {{first_name}}, I wanted to follow up on your request. When is a good time for a short call?' };
    setWfSteps((p) => (p.length >= 10 ? p : [...p, step]));
  }

  function updateManualStep(i: number, patch: Partial<WorkflowStep>) {
    setWfSteps((p) => p.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  }

  function moveManualStep(i: number, dir: -1 | 1) {
    setWfSteps((p) => {
      const j = i + dir;
      if (j < 0 || j >= p.length) return p;
      const next = [...p];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  async function saveManualWorkflow() {
    if (!wfName.trim() || wfSteps.length === 0) return;
    setBusy('manual');
    try {
      const payload = {
        name: wfName.trim(),
        trigger_type: wfTrigger,
        steps: wfSteps as unknown as Record<string, unknown>[],
        enabled: wfEnabled,
      };
      if (editingWorkflowId) await api.growthUpdateWorkflow(editingWorkflowId, payload);
      else await api.growthCreateWorkflow(payload);
      flash(t('growth.workflows.updated'));
      resetBuilder();
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function generate() {
    setBusy('ai');
    try {
      const res = await api.growthWorkflowAi({ prompt: prompt.trim(), model: getAiModel() });
      setDraft(res);
      flash(t('growth.workflows.aiReady'));
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function saveDraft() {
    if (!draft) return;
    setBusy('save');
    try {
      await api.growthCreateWorkflow({
        name: draft.name,
        trigger_type: draft.trigger_type,
        prompt,
        steps: draft.steps as unknown as Record<string, unknown>[],
        enabled: false,
      });
      setDraft(null); setPrompt('');
      flash(t('growth.workflows.created'));
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  async function act(key: string, fn: () => Promise<unknown>, okKey: string) {
    setBusy(key);
    try { await fn(); flash(t(okKey)); await reload(); }
    catch (e) { flash(errText(e, t('growth.error')), true); await reload(); }
    finally { setBusy(null); }
  }

  async function run(w: Workflow) {
    setBusy(`run-${w.id}`);
    try {
      const res = await api.growthRunWorkflow(w.id);
      flash(res.summary);
      await reload();
    } catch (e) { flash(errText(e, t('growth.error')), true); } finally { setBusy(null); }
  }

  return (
    <div className="grow-grid">
      <SetupNote
        tone="info"
        title={t('growth.setup.workflowsInfo')}
        items={[t('growth.setup.workflowsInfo1'), t('growth.setup.workflowsInfo2')]}
      />
      <div className="grow-stack">
        {isAdmin && (
        <section className="panel panelpad">
          <h3>{t('growth.workflows.manualTitle')}</h3>
          <div className="sub">{t('growth.workflows.manualSub')}</div>
          <Notice n={notice} />
          <div className="grow-form-row">
            <div className="field"><label htmlFor="wf-name">{t('growth.workflows.name')}</label><input id="wf-name" value={wfName} onChange={(e) => setWfName(e.target.value)} maxLength={120} /></div>
            <div className="field"><label htmlFor="wf-trigger">{t('growth.workflows.triggerLabel')}</label><select id="wf-trigger" value={wfTrigger} onChange={(e) => setWfTrigger(e.target.value as Workflow['trigger_type'])}>{WORKFLOW_TRIGGERS.map((tr) => <option key={tr} value={tr}>{t(`growth.workflows.trigger.${tr}`)}</option>)}</select></div>
          </div>
          {wfSteps.length === 0 && <div className="grow-empty">{t('growth.workflows.stepsEmpty')}</div>}
          <div className="grow-stack">
            {wfSteps.map((s, i) => (
              <div className="grow-card" key={i}>
                <div className="grow-card-head">
                  <b>{i + 1}. {t(`growth.workflows.step.${s.type}`)}{s.delay_days ? ` · ${s.delay_days}d` : ''}</b>
                  <div className="grow-actions" style={{ margin: 0 }}>
                    <button type="button" className="btn sm" onClick={() => moveManualStep(i, -1)} disabled={i === 0} title={t('growth.workflows.moveUp')}>↑</button>
                    <button type="button" className="btn sm" onClick={() => moveManualStep(i, 1)} disabled={i === wfSteps.length - 1} title={t('growth.workflows.moveDown')}>↓</button>
                    <button type="button" className="btn sm" onClick={() => setWfSteps((p) => p.filter((_, idx) => idx !== i))}>{t('growth.workflows.removeStep')}</button>
                  </div>
                </div>
                {s.type === 'wait' && (
                  <div className="field"><label>{t('growth.workflows.stepDays')}</label><input type="number" min={1} max={30} value={s.delay_days ?? 1} onChange={(e) => updateManualStep(i, { delay_days: Math.max(1, Math.min(30, Number(e.target.value) || 1)) })} /></div>
                )}
                {s.type === 'task' && (
                  <div className="field"><label>{t('growth.workflows.stepTitle')}</label><input value={s.title ?? ''} onChange={(e) => updateManualStep(i, { title: e.target.value })} maxLength={200} /></div>
                )}
                {(s.type === 'email' || s.type === 'send_email') && (
                  <>
                    <div className="field"><label>{t('growth.workflows.stepSubject')}</label><input value={s.subject ?? ''} onChange={(e) => updateManualStep(i, { subject: e.target.value })} maxLength={200} /></div>
                    <div className="field"><label>{t('growth.workflows.stepBody')}</label><textarea rows={3} value={s.body ?? ''} onChange={(e) => updateManualStep(i, { body: e.target.value })} maxLength={2000} /></div>
                    {s.type === 'send_email' && <p className="helper">{t('growth.workflows.sendEmailHint')}</p>}
                  </>
                )}
                {s.type === 'review_request' && <p className="helper">{t('growth.workflows.reviewHint')}</p>}
              </div>
            ))}
          </div>
          <div className="grow-actions">
            {WORKFLOW_STEP_TYPES.map((st) => (
              <button key={st} type="button" className="btn sm" onClick={() => addManualStep(st)} disabled={wfSteps.length >= 10}>{t('growth.workflows.addStep')}: {t(`growth.workflows.step.${st}`)}</button>
            ))}
          </div>
          <div className="grow-form-row" style={{ alignItems: 'flex-end' }}>
            <div className="field" style={{ marginBottom: 0 }}>
              <label className="grow-checks" style={{ margin: 0 }}><input type="checkbox" checked={wfEnabled} onChange={(e) => setWfEnabled(e.target.checked)} /> {t('growth.reports.on')}</label>
            </div>
            <div className="grow-actions" style={{ margin: 0 }}>
              <button type="button" className="btn primary" onClick={() => void saveManualWorkflow()} disabled={busy === 'manual' || !wfName.trim() || wfSteps.length === 0}>
                {busy === 'manual' ? t('growth.saving') : t('growth.workflows.saveWorkflow')}
              </button>
              {editingWorkflowId && <button type="button" className="btn" onClick={resetBuilder}>{t('growth.cancel')}</button>}
            </div>
          </div>
        </section>
        )}
        {isAdmin && (
        <section className="panel panelpad">
          <h3>{t('growth.workflows.buildTitle')} <Hint title={t('growth.hintTitle')} text={t('growth.workflows.hint')}><span className="hint-q" aria-hidden="true">?</span></Hint></h3>
          <div className="sub">{t('growth.workflows.buildSub')}</div>
          <Notice n={notice} />
          <div className="field">
            <label htmlFor="wf-prompt">{t('growth.workflows.prompt')}</label>
            <textarea id="wf-prompt" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={2000} placeholder={t('growth.workflows.promptPlaceholder')} />
          </div>
          <div className="grow-actions">
            <button type="button" className="btn primary" disabled={busy === 'ai' || prompt.trim().length < 5} onClick={() => void generate()}>
              {busy === 'ai' ? t('growth.working') : t('growth.workflows.generate')}
            </button>
          </div>

          {draft && (
            <div className="grow-card" style={{ marginTop: 12 }}>
              <div className="grow-card-head">
                <div>
                  <b>{draft.name}</b>
                  <div className="grow-meta">{t(`growth.workflows.trigger.${draft.trigger_type}`)} · {draft.model}</div>
                </div>
                <span className="grow-pill info">{t('growth.workflows.draft')}</span>
              </div>
              {draft.summary && <div className="grow-body">{draft.summary}</div>}
              <div className="grow-steps">
                {draft.steps.map((s, i) => (
                  <div className="grow-step" key={i}>
                    <span className="n">{i + 1}</span>
                    <span>
                      <b>{t(`growth.workflows.step.${s.type}`)}</b>
                      {s.delay_days ? ` · ${s.delay_days}d` : ''}
                      {s.title ? ` · ${s.title}` : ''}
                      {s.subject ? ` · ${s.subject}` : ''}
                    </span>
                  </div>
                ))}
              </div>
              <div className="grow-actions">
                <button type="button" className="btn primary" disabled={busy === 'save'} onClick={() => void saveDraft()}>
                  {busy === 'save' ? t('growth.saving') : t('growth.workflows.save')}
                </button>
                <button type="button" className="btn" onClick={() => setDraft(null)}>{t('growth.cancel')}</button>
              </div>
            </div>
          )}
        </section>
        )}
        {!isAdmin && <div className="panel panelpad"><p className="helper" style={{ margin: 0 }}>{t('growth.adminOnly')}</p></div>}

        <section className="panel panelpad">
          <h3>{t('growth.workflows.runsTitle')}</h3>
          <div className="sub">{t('growth.workflows.runsSub')}</div>
          {data.runs.length === 0 ? (
            <div className="grow-empty">{t('growth.workflows.runsEmpty')}</div>
          ) : (
            <div className="grow-list">
              {data.runs.map((raw) => {
                const r = raw as Record<string, any>;
                return (
                  <div className="grow-card" key={String(r.id)}>
                    <div className="grow-card-head">
                      <b>{String(r.workflow_name ?? '')}</b>
                      <span className={`grow-pill ${r.status === 'done' ? 'ok' : r.status === 'failed' ? 'bad' : 'warn'}`}>{String(r.status)}</span>
                    </div>
                    <div className="grow-body">{String(r.summary ?? '')}</div>
                    <div className="grow-meta">{fmtDate(String(r.created_at))}</div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="panel panelpad">
          <h3>{t('growth.workflows.pendingTitle')}</h3>
          <div className="sub">{t('growth.workflows.pendingSub')}</div>
          {data.enrollments.length === 0 ? (
            <div className="grow-empty">{t('growth.workflows.pendingEmpty')}</div>
          ) : (
            <div className="grow-list">
              {data.enrollments.map((raw) => {
                const e = raw as Record<string, any>;
                const type = String(e.next_step_type ?? '');
                return (
                  <div className="grow-card" key={String(e.id)}>
                    <div className="grow-card-head">
                      <div>
                        <b>{String(e.lead_name || t('growth.receptionist.visitor'))}</b>
                        <div className="grow-meta">{String(e.workflow_name ?? '')}</div>
                      </div>
                      <span className="grow-pill warn">{Number(e.next_step_index ?? 0) + 1}/{Number(e.steps_total ?? 0)}</span>
                    </div>
                    <div className="grow-meta">
                      {type && <span>{t('growth.workflows.nextStep')}: {t(`growth.workflows.step.${type}`)}</span>}
                      <span>{t('growth.workflows.nextRun')}: {fmtDate(String(e.next_run_at))}</span>
                    </div>
                    {e.last_error && <div className="grow-meta" style={{ color: 'var(--red)' }}>{String(e.last_error)}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <section className="panel panelpad">
        <h3>{t('growth.workflows.listTitle')}</h3>
        <div className="sub">{t('growth.workflows.listSub')}</div>
        {data.workflows.length === 0 ? (
          <div className="grow-empty">{t('growth.workflows.empty')}</div>
        ) : (
          <div className="grow-list">
            {data.workflows.map((w) => (
              <div className="grow-card" key={w.id}>
                <div className="grow-card-head">
                  <div>
                    <b>{w.name}</b>
                    <div className="grow-meta">{t(`growth.workflows.trigger.${w.trigger_type}`)} · {t('growth.workflows.lastRun')}: {fmtDate(w.last_run_at)}</div>
                  </div>
                  <span className={`grow-pill ${w.enabled ? 'ok' : 'warn'}`}>{w.enabled ? t('growth.reports.on') : t('growth.reports.off')}</span>
                </div>
                <div className="grow-steps">
                  {w.steps.map((s, i) => (
                    <div className="grow-step" key={i}>
                      <span className="n">{i + 1}</span>
                      <span>
                        <b>{t(`growth.workflows.step.${s.type}`)}</b>
                        {s.delay_days ? ` · ${s.delay_days}d` : ''}
                        {s.title ? ` · ${s.title}` : ''}
                        {s.subject ? ` · ${s.subject}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
                {isAdmin && (
                <div className="grow-actions">
                  <button type="button" className="btn sm primary" disabled={busy === `run-${w.id}`} onClick={() => void run(w)}>
                    {busy === `run-${w.id}` ? t('growth.working') : t('growth.workflows.runNow')}
                  </button>
                  <button type="button" className="btn sm" onClick={() => editWorkflow(w)}>{t('growth.edit')}</button>
                  <button type="button" className="btn sm" disabled={busy === `tog-${w.id}`} onClick={() => void act(`tog-${w.id}`, () => api.growthUpdateWorkflow(w.id, { enabled: !w.enabled }), 'growth.saved')}>
                    {w.enabled ? t('growth.reports.turnOff') : t('growth.reports.turnOn')}
                  </button>
                  <button type="button" className="btn sm" disabled={busy === `del-${w.id}`} onClick={() => { if (window.confirm(t('growth.confirmDelete'))) void act(`del-${w.id}`, () => api.growthDeleteWorkflow(w.id), 'growth.deleted'); }}>
                    {t('growth.delete')}
                  </button>
                </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Connections (per-agency provider keys) ----------
function ConnectionsTab({ data, reload, isAdmin }: { data: GrowthOverview; reload: () => Promise<void>; isAdmin: boolean }) {
  const { t } = useI18n();
  const { notice, busy, setBusy, flash } = useAction();
  const s = data.settings;
  const [stripeKey, setStripeKey] = useState('');
  const [socialUrl, setSocialUrl] = useState(s.social_publish_url);
  const [socialToken, setSocialToken] = useState('');
  const [workerToken, setWorkerToken] = useState('');
  const [aiKey, setAiKey] = useState('');
  const [aiModel, setAiModel] = useState(s.ai_model);
  const [aiBaseUrl, setAiBaseUrl] = useState(s.ai_base_url);
  const [clearStripe, setClearStripe] = useState(false);
  const [clearSocial, setClearSocial] = useState(false);
  const [clearWorker, setClearWorker] = useState(false);
  const [clearAi, setClearAi] = useState(false);

  useEffect(() => {
    setSocialUrl(s.social_publish_url);
    setAiModel(s.ai_model);
    setAiBaseUrl(s.ai_base_url);
  }, [s.social_publish_url, s.ai_model, s.ai_base_url]);

  async function save() {
    setBusy('save');
    try {
      const payload: Partial<GrowthSettings> = {
        social_publish_url: socialUrl.trim(),
        ai_model: aiModel.trim(),
        ai_base_url: aiBaseUrl.trim(),
      };
      if (stripeKey.trim()) payload.stripe_secret_key = stripeKey.trim();
      if (clearStripe) payload.clear_stripe_secret_key = true;
      if (socialToken.trim()) payload.social_publish_token = socialToken.trim();
      if (clearSocial) payload.clear_social_publish_token = true;
      if (workerToken.trim()) payload.social_worker_token = workerToken.trim();
      if (clearWorker) payload.clear_social_worker_token = true;
      if (aiKey.trim()) payload.ai_api_key = aiKey.trim();
      if (clearAi) payload.clear_ai_api_key = true;
      const res = await api.growthUpdateSettings(payload);
      setStripeKey(''); setSocialToken(''); setWorkerToken(''); setAiKey('');
      setClearStripe(false); setClearSocial(false); setClearWorker(false); setClearAi(false);
      setSocialUrl(res.settings.social_publish_url);
      setAiModel(res.settings.ai_model);
      setAiBaseUrl(res.settings.ai_base_url);
      flash(t('growth.connections.saved'));
      await reload();
    } catch (e) {
      flash(errText(e, t('growth.error')), true);
    } finally {
      setBusy(null);
    }
  }

  const badge = (on: boolean) => (
    <span className={`grow-pill ${on ? 'ok' : 'warn'}`}>{t(on ? 'growth.connections.secretSaved' : 'growth.connections.secretEmpty')}</span>
  );

  return (
    <div className="grow-grid">
      <SetupNote tone="info" title={t('growth.connections.title')} items={[t('growth.connections.sub'), t('growth.connections.hint'), t('growth.connections.receptionistNote')]} />
      {isAdmin ? (
        <section className="panel panelpad">
          <h3>{t('growth.connections.title')}</h3>
          <div className="sub">{t('growth.connections.sub')}</div>
          <Notice n={notice} />
          <div className="section-title">{t('growth.connections.stripeSet')}</div>
          <div className="grow-card-head"><b>{t('growth.connections.stripe')}</b>{badge(s.stripe_key_set)}</div>
          <div className="grow-form-row">
            <div className="field">
              <label htmlFor="cn-stripe">{t('growth.connections.stripe')}</label>
              <input id="cn-stripe" type="password" autoComplete="off" value={stripeKey} onChange={(e) => setStripeKey(e.target.value)} placeholder={s.stripe_key_set ? '••••••••' : 'sk_live_...'} maxLength={300} />
              <p className="helper">{t('growth.connections.stripeHint')}</p>
            </div>
            <div className="field" style={{ display: 'flex', alignItems: 'flex-end' }}>
              <label className="grow-checks" style={{ margin: 0 }}><input type="checkbox" checked={clearStripe} onChange={(e) => setClearStripe(e.target.checked)} /> {t('growth.connections.clear')}</label>
            </div>
          </div>

          <div className="section-title">{t('growth.connections.socialTitle')}</div>
          <div className="grow-msg" style={{ marginBottom: 12 }}>{t('growth.connections.socialSimple')}</div>
          <div className="field">
            <label htmlFor="cn-social-url">{t('growth.connections.socialUrl')}</label>
            <input id="cn-social-url" value={socialUrl} onChange={(e) => setSocialUrl(e.target.value)} placeholder="https://" maxLength={500} />
            <p className="helper">{t('growth.connections.socialUrlHint')}</p>
          </div>
          <div className="grow-form-row">
            <div className="field">
              <label htmlFor="cn-social-token">{t('growth.connections.socialToken')} {badge(s.social_token_set)}</label>
              <input id="cn-social-token" type="password" autoComplete="off" value={socialToken} onChange={(e) => setSocialToken(e.target.value)} maxLength={500} />
              <p className="helper">{t('growth.connections.socialTokenHint')}</p>
              <label className="grow-checks" style={{ marginTop: 6 }}><input type="checkbox" checked={clearSocial} onChange={(e) => setClearSocial(e.target.checked)} /> {t('growth.connections.clear')}</label>
            </div>
            <div className="field">
              <label htmlFor="cn-worker-token">{t('growth.connections.socialWorkerToken')} {badge(s.social_worker_token_set)}</label>
              <input id="cn-worker-token" type="password" autoComplete="off" value={workerToken} onChange={(e) => setWorkerToken(e.target.value)} maxLength={500} />
              <p className="helper">{t('growth.connections.socialWorkerTokenHint')}</p>
              <label className="grow-checks" style={{ marginTop: 6 }}><input type="checkbox" checked={clearWorker} onChange={(e) => setClearWorker(e.target.checked)} /> {t('growth.connections.clear')}</label>
            </div>
          </div>

          <div className="section-title">{t('growth.connections.aiTitle')}</div>
          <div className="grow-form-row">
            <div className="field">
              <label htmlFor="cn-ai-key">{t('growth.connections.aiKey')} {badge(s.ai_api_key_set)}</label>
              <input id="cn-ai-key" type="password" autoComplete="off" value={aiKey} onChange={(e) => setAiKey(e.target.value)} maxLength={500} />
              <p className="helper">{t('growth.connections.aiKeyHint')}</p>
              <label className="grow-checks" style={{ marginTop: 6 }}><input type="checkbox" checked={clearAi} onChange={(e) => setClearAi(e.target.checked)} /> {t('growth.connections.clear')}</label>
            </div>
            <div className="field">
              <label htmlFor="cn-ai-model">{t('growth.connections.aiModel')}</label>
              <input id="cn-ai-model" value={aiModel} onChange={(e) => setAiModel(e.target.value)} placeholder="gpt-4o-mini" maxLength={120} />
              <label htmlFor="cn-ai-url">{t('growth.connections.aiBaseUrl')}</label>
              <input id="cn-ai-url" value={aiBaseUrl} onChange={(e) => setAiBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" maxLength={500} />
              <p className="helper">{t('growth.connections.aiBaseUrlHint')}</p>
            </div>
          </div>
          <button type="button" className="btn primary" onClick={() => void save()} disabled={busy === 'save'}>
            {busy === 'save' ? t('growth.saving') : t('growth.save')}
          </button>
        </section>
      ) : (
        <div className="panel panelpad"><p className="helper" style={{ margin: 0 }}>{t('growth.adminOnly')}</p></div>
      )}
    </div>
  );
}

// ---------- Main page ----------
export function GrowthPage({ role, initialTab }: { role: string; initialTab?: string | null }) {
  const { t } = useI18n();
  const isAdmin = role === 'owner' || role === 'admin';
  const [tab, setTab] = useState<Tab>(() => (initialTab && TABS.includes(initialTab as Tab) ? (initialTab as Tab) : 'reviews'));
  const [data, setData] = useState<GrowthOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [billingBlock, setBillingBlock] = useState(false);

  useEffect(() => {
    if (initialTab && TABS.includes(initialTab as Tab)) setTab(initialTab as Tab);
  }, [initialTab]);

  const reload = useCallback(async () => {
    try {
      const res = await api.growthOverview();
      setData(res);
      setError(false);
      setBillingBlock(false);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : '';
      setBillingBlock(['subscription_required', 'trial_expired', 'subscription_past_due', 'subscription_canceled'].includes(code));
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const reviewed = data ? data.reviews.filter((r) => r.status === 'reviewed').length : 0;
  const ratingAvg = data && reviewed > 0
    ? (data.reviews.filter((r) => r.rating !== null).reduce((s, r) => s + (r.rating ?? 0), 0) / Math.max(1, data.reviews.filter((r) => r.rating !== null).length)).toFixed(1)
    : '—';
  const paidCents = data ? data.payments.filter((p) => p.status === 'paid').reduce((s, p) => s + p.amount_cents, 0) : 0;
  const tabCount: Record<Tab, number> = data
    ? {
        reviews: data.reviews.length,
        social: data.social.length,
        sites: data.pages.length,
        forms: data.forms.length,
        payments: data.payments.length,
        receptionist: data.inquiries.length,
        reports: data.schedules.length,
        workflows: data.workflows.length,
        connections: 0,
      }
    : { reviews: 0, social: 0, sites: 0, forms: 0, payments: 0, receptionist: 0, reports: 0, workflows: 0, connections: 0 };
  const socialReady = data ? data.status.social_webhook_configured || data.status.social_worker_configured : false;

  return (
    <>
      <div className="grow-hero">
        <div className="grow-hero-glow" aria-hidden="true" />
        <span className="grow-kicker">{t('growth.kicker')}</span>
        <h1>{t('growth.title')}</h1>
        <p>{t('growth.subtitle')}</p>
        {data && (
          <>
            <div className="grow-tiles">
              <div className="grow-tile">
                <span>{t('growth.tab.reviews')}</span>
                <b>{data.reviews.length}</b>
                <small>★ {ratingAvg}</small>
              </div>
              <div className="grow-tile">
                <span>{t('growth.tab.social')}</span>
                <b>{data.social.length}</b>
                <small>{t('growth.tiles.posts')}</small>
              </div>
              <div className="grow-tile">
                <span>{t('growth.tiles.pages')}</span>
                <b>{data.pages.length}</b>
                <small>{data.pages.reduce((s, p) => s + p.submissions, 0)} {t('growth.sites.submissions')}</small>
              </div>
              <div className="grow-tile">
                <span>{t('growth.tab.payments')}</span>
                <b>{money(paidCents, 'usd')}</b>
                <small>{t('growth.tiles.paid')}</small>
              </div>
              <div className="grow-tile">
                <span>{t('growth.tab.workflows')}</span>
                <b>{data.workflows.length}</b>
                <small>{data.workflows.filter((w) => w.enabled).length} {t('growth.tiles.active')}</small>
              </div>
            </div>
            <div className="grow-ready">
              <span className="grow-ready-label">{t('growth.readyLabel')}</span>
              <span className={`grow-ready-pill ${data.status.email_ready ? 'ok' : 'off'}`}><i aria-hidden="true" />{t('growth.ready.email')}: {t(data.status.email_ready ? 'growth.ready.on' : 'growth.ready.off')}</span>
              <span className={`grow-ready-pill ${data.status.stripe_configured ? 'ok' : 'off'}`}><i aria-hidden="true" />{t('growth.ready.stripe')}: {t(data.status.stripe_configured ? 'growth.ready.on' : 'growth.ready.off')}</span>
              <span className={`grow-ready-pill ${socialReady ? 'ok' : 'off'}`}><i aria-hidden="true" />{t('growth.ready.social')}: {t(socialReady ? 'growth.ready.on' : 'growth.ready.off')}</span>
              <span className="grow-ready-pill ok"><i aria-hidden="true" />{t('growth.ready.sites')}: {t('growth.ready.on')}</span>
              <span className={`grow-ready-pill ${data.billing.active ? 'ok' : 'off'}`}><i aria-hidden="true" />{t('growth.planPill')}: {data.billing.plan_name} · {t(`billing.status.${data.billing.status}`)}</span>
            </div>
            <div className="grow-reco">
              <b>{t('growth.reco.title')}</b>
              <span>{t('growth.reco.core')}</span>
              <span>{t('growth.reco.optional')}</span>
            </div>
          </>
        )}
      </div>

      <div className="grow-tabs" role="tablist" aria-label={t('growth.title')}>
        {TABS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {t(`growth.tab.${k}`)}
            {data && tabCount[k] > 0 && <span className="grow-tabcount">{tabCount[k]}</span>}
          </button>
        ))}
      </div>

      {error && !data ? (
        <div className="panel panelpad">
          {billingBlock ? (
            <>
              <div className="form-error" role="alert">{t('billing.expiredTitle')}</div>
              <p className="helper">{t('billing.paywall')}</p>
              <button type="button" className="btn primary" onClick={() => navigateTo('settings')}>{t('billing.manage')}</button>
            </>
          ) : (
            <>
              <div className="form-error" role="alert">{t('growth.loadError')}</div>
              <button type="button" className="btn" onClick={() => void reload()}>{t('growth.refresh')}</button>
            </>
          )}
        </div>
      ) : loading || !data ? (
        <div className="panel panelpad"><div className="state-box">{t('common.loading')}</div></div>
      ) : (
        <>
          {tab === 'reviews' && <ReviewsTab data={data} reload={reload} isAdmin={isAdmin} />}
          {tab === 'social' && <SocialTab data={data} reload={reload} isAdmin={isAdmin} />}
          {tab === 'sites' && <SitesTab data={data} reload={reload} isAdmin={isAdmin} />}
          {tab === 'forms' && <FormsTab data={data} reload={reload} isAdmin={isAdmin} />}
          {tab === 'payments' && <PaymentsTab data={data} reload={reload} isAdmin={isAdmin} />}
          {tab === 'receptionist' && <ReceptionistTab data={data} reload={reload} isAdmin={isAdmin} />}
          {tab === 'reports' && <ReportsTab data={data} reload={reload} isAdmin={isAdmin} />}
          {tab === 'workflows' && <WorkflowsTab data={data} reload={reload} isAdmin={isAdmin} />}
          {tab === 'connections' && <ConnectionsTab data={data} reload={reload} isAdmin={isAdmin} />}
        </>
      )}
    </>
  );
}
