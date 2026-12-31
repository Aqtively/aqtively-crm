import { useEffect, useState } from 'react';
import {
  api,
  type AutomationRun,
  type AutomationSetting,
  type FollowupDue,
  type ReactivationLead,
  type TeamMember,
} from '../api';
import { useI18n } from '../i18nContext';

const STAGES = [
  'new', 'contact_attempted', 'contacted', 'nurture', 'appointment_scheduled',
  'appointment_completed', 'needs_analysis', 'presentation', 'application_submitted',
  'underwriting', 'approved', 'issued', 'paid', 'lost',
];

const PRODUCTS = [
  'key_person', 'buy_sell', 'business_protection', 'final_expense', 'term_life', 'iul',
  'whole_life', 'living_benefits', 'mortgage_protection', 'annuity', 'will_trust', 'other',
];

const KEYS = [
  'speed_to_lead', 'language_routing', 'followup_cadence', 'assessment_followup', 'prefill_match',
  'hot_lead', 'referral_engine', 'reactivation', 'weekly_digest',
];

function fmt(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export function AutomationsPage({ role }: { role: string }) {
  const { t } = useI18n();
  const isAdmin = role === 'owner' || role === 'admin';
  const [items, setItems] = useState<AutomationSetting[]>([]);
  const [drafts, setDrafts] = useState<Record<string, { enabled: boolean; config: Record<string, any> }>>({});
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [due, setDue] = useState<FollowupDue[]>([]);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Reactivation panel
  const [reactStage, setReactStage] = useState('');
  const [reactLang, setReactLang] = useState<'any' | 'en' | 'es'>('any');
  const [reactState, setReactState] = useState('');
  const [reactDays, setReactDays] = useState(30);
  const [reactLeads, setReactLeads] = useState<ReactivationLead[] | null>(null);
  const [reactScripts, setReactScripts] = useState<{ en: string; es: string }>({ en: '', es: '' });
  const [reactSelected, setReactSelected] = useState<Record<string, boolean>>({});
  const [digestText, setDigestText] = useState<string>('');

  async function load() {
    try {
      const [a, r, d] = await Promise.all([api.automations(), api.automationRuns(), api.automationFollowups()]);
      setItems(a.automations);
      setRuns(r.runs);
      setDue(d.due);
      const next: Record<string, { enabled: boolean; config: Record<string, any> }> = {};
      for (const it of a.automations) next[it.key] = { enabled: it.enabled, config: { ...it.config } };
      setDrafts(next);
      const rd = a.automations.find((x) => x.key === 'reactivation');
      if (rd && typeof rd.config.days === 'number') setReactDays(rd.config.days);
    } catch {
      setError(t('auto.error'));
    } finally {
      setLoading(false);
    }
    api.team().then((r) => setTeam(r.team.filter((m) => m.is_active))).catch(() => {});
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function patch(key: string, field: string, value: unknown) {
    setSavedKey(null);
    setDrafts((prev) => ({
      ...prev,
      [key]: { ...prev[key], config: { ...prev[key].config, [field]: value } },
    }));
  }

  function setEnabled(key: string, value: boolean) {
    setSavedKey(null);
    setDrafts((prev) => ({ ...prev, [key]: { ...prev[key], enabled: value } }));
  }

  async function save(key: string) {
    const draft = drafts[key];
    if (!draft) return;
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      await api.updateAutomation(key, { enabled: draft.enabled, config: draft.config });
      setSavedKey(key);
      await load();
    } catch {
      setError(t('auto.error'));
    } finally {
      setBusyKey(null);
    }
  }

  async function runNow(key: string) {
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      await api.runAutomation(key);
      await load();
      if (key === 'weekly_digest') {
        const prev = await api.digestPreview('en');
        setDigestText(prev.text);
      }
    } catch {
      setError(t('auto.error'));
    } finally {
      setBusyKey(null);
    }
  }

  function toggleStage(key: string, stage: string) {
    const cur = (drafts[key]?.config.stages as string[] | undefined) ?? [];
    const next = cur.includes(stage) ? cur.filter((s) => s !== stage) : [...cur, stage];
    patch(key, 'stages', next);
  }

  async function previewReactivation() {
    setBusyKey('reactivation');
    setError(null);
    try {
      const res = await api.reactivationPreview({
        stage: reactStage || undefined,
        language: reactLang,
        state: reactState.trim() || undefined,
        days: reactDays,
      });
      setReactLeads(res.leads);
      setReactScripts({ en: res.script_en, es: res.script_es });
      const sel: Record<string, boolean> = {};
      for (const l of res.leads) sel[l.id] = true;
      setReactSelected(sel);
    } catch {
      setError(t('auto.error'));
    } finally {
      setBusyKey(null);
    }
  }

  async function sendReactivation(channel: 'email' | 'voicemail') {
    const ids = Object.keys(reactSelected).filter((id) => reactSelected[id]);
    if (ids.length === 0) return;
    setBusyKey('reactivation');
    setError(null);
    try {
      const res = await api.reactivationSend({ lead_ids: ids, channel });
      setNotice(t('auto.react.ready', { sent: res.queued.length, skipped: res.skipped.length }));
      await load();
    } catch {
      setError(t('auto.error'));
    } finally {
      setBusyKey(null);
    }
  }

  async function previewDigest() {
    setBusyKey('weekly_digest');
    try {
      const res = await api.digestPreview('en');
      setDigestText(res.text);
    } catch {
      setError(t('auto.error'));
    } finally {
      setBusyKey(null);
    }
  }

  const textInput = (key: string, field: string, label: string, type: 'text' | 'number' | 'email' = 'text') => (
    <div className="field">
      <label htmlFor={`${key}-${field}`}>{label}</label>
      <input
        id={`${key}-${field}`}
        type={type}
        value={String(drafts[key]?.config[field] ?? '')}
        onChange={(e) => patch(key, field, type === 'number' ? Number(e.target.value) : e.target.value)}
      />
    </div>
  );

  const textArea = (key: string, field: string, label: string) => (
    <div className="field">
      <label htmlFor={`${key}-${field}`}>{label}</label>
      <textarea
        id={`${key}-${field}`}
        rows={3}
        value={String(drafts[key]?.config[field] ?? '')}
        onChange={(e) => patch(key, field, e.target.value)}
      />
    </div>
  );

  function configEditor(key: string) {
    const cfg = drafts[key]?.config ?? {};
    switch (key) {
      case 'speed_to_lead':
        return (
          <>
            <label className="row" style={{ gap: 8, alignItems: 'center' }}>
              <input
                type="checkbox"
                checked={Boolean(cfg.email_to_lead)}
                onChange={(e) => patch(key, 'email_to_lead', e.target.checked)}
              />
              {t('auto.cfg.email_to_lead')}
            </label>
            <div className="grid2">
              {textInput(key, 'task_due_hours', t('auto.cfg.task_due_hours'), 'number')}
            </div>
            <div className="grid2">
              {textInput(key, 'email_subject_en', t('auto.cfg.subjectEn'))}
              {textInput(key, 'email_subject_es', t('auto.cfg.subjectEs'))}
            </div>
            <div className="grid2">
              {textArea(key, 'email_body_en', t('auto.cfg.bodyEn'))}
              {textArea(key, 'email_body_es', t('auto.cfg.bodyEs'))}
            </div>
            <p className="helper">{t('auto.vars')}</p>
          </>
        );
      case 'language_routing': {
        const userSelect = (field: string, label: string) => (
          <div className="field">
            <label htmlFor={`language_routing-${field}`}>{label}</label>
            <select
              id={`language_routing-${field}`}
              value={String(cfg[field] ?? '')}
              onChange={(e) => patch(key, field, e.target.value || null)}
            >
              <option value="">{t('auto.cfg.none')}</option>
              {team.map((m) => (
                <option key={m.id} value={m.id}>{m.full_name}</option>
              ))}
            </select>
          </div>
        );
        return (
          <div className="grid2">
            {userSelect('spanish_user_id', t('auto.cfg.spanish_user'))}
            {userSelect('english_user_id', t('auto.cfg.english_user'))}
          </div>
        );
      }
      case 'followup_cadence':
        return (
          <>
            <div className="grid2">
              {textInput(key, 'days', t('auto.cfg.days'), 'number')}
              <div className="field">
                <label htmlFor="followup-action">{t('auto.cfg.action')}</label>
                <select
                  id="followup-action"
                  value={String(cfg.action ?? 'task')}
                  onChange={(e) => patch(key, 'action', e.target.value)}
                >
                  <option value="task">{t('auto.cfg.action.task')}</option>
                  <option value="email">{t('auto.cfg.action.email')}</option>
                  <option value="jdi">{t('auto.cfg.action.jdi')}</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label>{t('auto.cfg.stages')}</label>
              <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                {STAGES.map((s) => (
                  <label key={s} className="row" style={{ gap: 4, alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={((cfg.stages as string[]) ?? []).includes(s)}
                      onChange={() => toggleStage(key, s)}
                    />
                    {t(`stage.${s}`)}
                  </label>
                ))}
              </div>
            </div>
            <div className="grid2">
              {textInput(key, 'email_subject_en', t('auto.cfg.subjectEn'))}
              {textInput(key, 'email_subject_es', t('auto.cfg.subjectEs'))}
            </div>
            <div className="grid2">
              {textArea(key, 'email_body_en', t('auto.cfg.bodyEn'))}
              {textArea(key, 'email_body_es', t('auto.cfg.bodyEs'))}
            </div>
            <p className="helper">{t('auto.vars')}</p>
          </>
        );
      case 'assessment_followup':
        return (
          <div className="grid2">
            {textInput(key, 'booking_url', t('auto.cfg.booking_url'))}
            {textInput(key, 'notify_email', t('auto.cfg.notify_email'), 'email')}
          </div>
        );
      case 'prefill_match':
        return (
          <div className="field">
            <label htmlFor="prefill-product">{t('auto.cfg.product')}</label>
            <select
              id="prefill-product"
              value={String(cfg.product ?? 'key_person')}
              onChange={(e) => patch(key, 'product', e.target.value)}
            >
              {PRODUCTS.map((p) => (
                <option key={p} value={p}>{t(`product.${p}`)}</option>
              ))}
            </select>
          </div>
        );
      case 'hot_lead':
        return <div className="grid2">{textInput(key, 'threshold', t('auto.cfg.threshold'), 'number')}</div>;
      case 'referral_engine':
        return (
          <>
            <div className="grid2">
              {textInput(key, 'subject_en', t('auto.cfg.subjectEn'))}
              {textInput(key, 'subject_es', t('auto.cfg.subjectEs'))}
            </div>
            <div className="grid2">
              {textArea(key, 'body_en', t('auto.cfg.bodyEn'))}
              {textArea(key, 'body_es', t('auto.cfg.bodyEs'))}
            </div>
            <p className="helper">{t('auto.vars')}</p>
          </>
        );
      case 'reactivation':
        return (
          <>
            <div className="grid2">
              {textInput(key, 'days', t('auto.cfg.days'), 'number')}
              <div className="field">
                <label>{t('auto.cfg.stages')}</label>
                <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                  {['nurture', 'contact_attempted', 'contacted'].map((s) => (
                    <label key={s} className="row" style={{ gap: 4, alignItems: 'center' }}>
                      <input
                        type="checkbox"
                        checked={((cfg.stages as string[]) ?? []).includes(s)}
                        onChange={() => toggleStage(key, s)}
                      />
                      {t(`stage.${s}`)}
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <div className="grid2">
              {textArea(key, 'script_en', t('auto.react.scriptEn'))}
              {textArea(key, 'script_es', t('auto.react.scriptEs'))}
            </div>
          </>
        );
      case 'weekly_digest':
        return (
          <div className="field">
            <label htmlFor="digest-recipients">{t('auto.cfg.recipients')}</label>
            <select
              id="digest-recipients"
              value={String(cfg.recipients ?? 'admins')}
              onChange={(e) => patch(key, 'recipients', e.target.value)}
            >
              <option value="admins">{t('auto.cfg.recipients.admins')}</option>
              <option value="all">{t('auto.cfg.recipients.all')}</option>
            </select>
          </div>
        );
      default:
        return null;
    }
  }

  if (loading) return <div className="view"><p className="helper">…</p></div>;

  return (
    <div className="view">
      <div className="page-head">
        <div>
          <h1>{t('auto.title')}</h1>
          <p className="sub">{t('auto.sub')}</p>
        </div>
      </div>
      {!isAdmin && <div className="panel panelpad"><p className="helper">{t('auto.adminOnly')}</p></div>}
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <div className="savedmsg">{notice}</div>}

      <div className="auto-grid">
        {KEYS.map((key) => {
          const item = items.find((a) => a.key === key);
          if (!item) return null;
          const draft = drafts[key];
          const keyRuns = runs.filter((r) => r.key === key).slice(0, 3);
          return (
            <section key={key} className="panel panelpad" id={`auto-${key}`}>
              <div className="sec-head">
                <h3>{t(`auto.${key}.name`)}</h3>
                <label className="row" style={{ gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(draft?.enabled)}
                    disabled={!isAdmin}
                    onChange={(e) => setEnabled(key, e.target.checked)}
                  />
                  {t('auto.enabled')}
                </label>
              </div>
              <p className="sub">{t(`auto.${key}.desc`)}</p>
              {isAdmin && <div className="stack">{configEditor(key)}</div>}
              {isAdmin && (
                <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn primary sm" disabled={busyKey === key} onClick={() => save(key)}>
                    {busyKey === key ? t('auto.saving') : t('auto.save')}
                  </button>
                  {['followup_cadence', 'hot_lead', 'weekly_digest'].includes(key) && (
                    <button type="button" className="btn sm" disabled={busyKey === key || !draft?.enabled} onClick={() => runNow(key)}>
                      {busyKey === key ? t('auto.running') : t('auto.runNow')}
                    </button>
                  )}
                  {savedKey === key && <span className="savedmsg">{t('auto.saved')}</span>}
                </div>
              )}
              <p className="helper">
                {t('auto.lastRun')}: {item.last_run_at ? `${fmt(item.last_run_at)} (${item.last_status ?? ''})` : t('auto.never')}
              </p>

              {key === 'followup_cadence' && (
                <div className="auto-sub">
                  <strong>{t('auto.dueList')}</strong>
                  {due.length === 0 ? (
                    <p className="helper">{t('auto.dueListEmpty')}</p>
                  ) : (
                    <ul className="auto-list">
                      {due.slice(0, 10).map((l) => (
                        <li key={l.id}>
                          {l.first_name} {l.last_name} · {t(`stage.${l.status}`)} · {l.language === 'es' ? 'ES' : 'EN'} · {l.score}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {key === 'reactivation' && isAdmin && (
                <div className="auto-sub">
                  <strong>{t('auto.react.filters')}</strong>
                  <div className="grid2">
                    <div className="field">
                      <label htmlFor="react-stage">{t('auto.cfg.stages')}</label>
                      <select id="react-stage" value={reactStage} onChange={(e) => setReactStage(e.target.value)}>
                        <option value="">—</option>
                        {['nurture', 'contact_attempted', 'contacted', 'appointment_completed', 'lost'].map((s) => (
                          <option key={s} value={s}>{t(`stage.${s}`)}</option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="react-lang">Language</label>
                      <select id="react-lang" value={reactLang} onChange={(e) => setReactLang(e.target.value as 'any' | 'en' | 'es')}>
                        <option value="any">{t('auto.react.langAny')}</option>
                        <option value="en">EN</option>
                        <option value="es">ES</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="react-state">{t('auto.react.state')}</label>
                      <input id="react-state" value={reactState} maxLength={2} onChange={(e) => setReactState(e.target.value.toUpperCase())} />
                    </div>
                    <div className="field">
                      <label htmlFor="react-days">{t('auto.cfg.days')}</label>
                      <input id="react-days" type="number" min={1} value={reactDays} onChange={(e) => setReactDays(Number(e.target.value))} />
                    </div>
                  </div>
                  <button type="button" className="btn sm" disabled={busyKey === 'reactivation'} onClick={previewReactivation}>
                    {t('auto.react.preview')}
                  </button>
                  {reactLeads && (
                    <>
                      <p className="helper">{t('auto.react.scriptEn')}: {reactScripts.en}</p>
                      <p className="helper">{t('auto.react.scriptEs')}: {reactScripts.es}</p>
                      <p className="helper">
                        {t('auto.react.selected', { n: Object.values(reactSelected).filter(Boolean).length })} / {reactLeads.length}
                      </p>
                      <ul className="auto-list">
                        {reactLeads.map((l) => (
                          <li key={l.id}>
                            <label className="row" style={{ gap: 6, alignItems: 'center' }}>
                              <input
                                type="checkbox"
                                checked={Boolean(reactSelected[l.id])}
                                onChange={(e) => setReactSelected((p) => ({ ...p, [l.id]: e.target.checked }))}
                              />
                              {l.first_name} {l.last_name} · {l.language === 'es' ? 'ES' : 'EN'} · {l.state ?? ''} · {fmt(l.last_touch)}
                            </label>
                          </li>
                        ))}
                      </ul>
                      <div className="row" style={{ gap: 8 }}>
                        <button type="button" className="btn sm" disabled={busyKey === 'reactivation' || !draft?.enabled} onClick={() => sendReactivation('email')}>
                          {t('auto.react.sendEmail')}
                        </button>
                        <button type="button" className="btn sm" disabled={busyKey === 'reactivation' || !draft?.enabled} onClick={() => sendReactivation('voicemail')}>
                          {t('auto.react.sendVoicemail')}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {key === 'weekly_digest' && isAdmin && (
                <div className="auto-sub">
                  <div className="row" style={{ gap: 8 }}>
                    <button type="button" className="btn sm" disabled={busyKey === key} onClick={previewDigest}>
                      {t('auto.digest.preview')}
                    </button>
                  </div>
                  {digestText && <pre className="auto-pre">{digestText}</pre>}
                </div>
              )}

              <div className="auto-sub">
                <strong>{t('auto.runs')}</strong>
                {keyRuns.length === 0 ? (
                  <p className="helper">{t('auto.noRuns')}</p>
                ) : (
                  <ul className="auto-list">
                    {keyRuns.map((r) => (
                      <li key={r.id}>{fmt(r.created_at)} · {r.summary}</li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
