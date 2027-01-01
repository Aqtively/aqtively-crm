import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { api, ApiError, type JdiSettings, type JdiStatus } from '../api';
import { useI18n } from '../i18nContext';
import { Hint } from '../components/Hint';

const STAGES = [
  'new', 'contact_attempted', 'contacted', 'appointment_scheduled', 'appointment_completed',
  'needs_analysis', 'presentation', 'application_submitted', 'underwriting', 'approved',
  'issued', 'paid', 'lost', 'nurture',
];
const TIMEZONES = [
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Phoenix',
  'America/Anchorage', 'Pacific/Honolulu', 'America/Puerto_Rico',
];
const DAYS = ['0', '1', '2', '3', '4', '5', '6'];

function fmtWhen(iso: string | null, locale: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);
}

export function JdiPage({ role }: { role: string }) {
  const { t, lang } = useI18n();
  const locale = lang === 'es' ? 'es-ES' : 'en-US';
  const isAdmin = role === 'owner' || role === 'admin';
  const [status, setStatus] = useState<JdiStatus | null>(null);
  const [draft, setDraft] = useState<JdiSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [msgErr, setMsgErr] = useState(false);
  const [busyAudio, setBusyAudio] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const s = await api.jdiStatus();
      setStatus(s);
      setDraft(s.settings);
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

  function flash(text: string, isErr = false) {
    setMsg(text);
    setMsgErr(isErr);
    window.setTimeout(() => setMsg(null), 6000);
  }

  function set<K extends keyof JdiSettings>(key: K, value: JdiSettings[K]) {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  function toggleDay(day: string) {
    if (!draft) return;
    const cur = draft.run_days.split(',').filter(Boolean);
    const next = cur.includes(day) ? cur.filter((d) => d !== day) : [...cur, day].sort();
    set('run_days', next.join(',') || '0');
  }

  async function save() {
    if (!draft) return;
    setSaving(true);
    try {
      const saved = await api.jdiUpdateSettings({
        enabled: draft.enabled,
        audio_source: draft.audio_source,
        audio_url_en: draft.audio_url_en || null,
        audio_url_es: draft.audio_url_es || null,
        tts_text_en: draft.tts_text_en || null,
        tts_text_es: draft.tts_text_es || null,
        tts_voice_en: draft.tts_voice_en || 'Rachel',
        tts_voice_es: draft.tts_voice_es || 'Rachel',
        caller_ids: draft.caller_ids || null,
        also_sms: draft.also_sms,
        sms_text_en: draft.sms_text_en || null,
        sms_text_es: draft.sms_text_es || null,
        timezone: draft.timezone,
        start_time: draft.start_time,
        stop_time: draft.stop_time,
        run_days: draft.run_days,
        start_date: draft.start_date || null,
        stop_date: draft.stop_date || null,
        throttle: Number(draft.throttle) || 600,
        lead_local_window: draft.lead_local_window,
        skip_dnc: draft.skip_dnc,
        skip_not_interested: draft.skip_not_interested,
        cooldown_days: Number(draft.cooldown_days) || 0,
        trigger_new_lead: draft.trigger_new_lead,
        trigger_new_lead_delay_minutes: Number(draft.trigger_new_lead_delay_minutes) || 0,
        trigger_stage_change: draft.trigger_stage_change,
        trigger_stage: draft.trigger_stage,
        trigger_stage_delay_minutes: Number(draft.trigger_stage_delay_minutes) || 0,
        trigger_appointment: draft.trigger_appointment,
        trigger_appointment_minutes_before: Number(draft.trigger_appointment_minutes_before) || 0,
        trigger_missed: draft.trigger_missed,
        trigger_missed_delay_minutes: Number(draft.trigger_missed_delay_minutes) || 0,
      });
      setDraft(saved);
      await load();
      flash(t('jdi.saved'));
    } catch (err) {
      flash(err instanceof ApiError ? err.message : t('jdi.saveError'), true);
    } finally {
      setSaving(false);
    }
  }

  async function onFile(language: 'en' | 'es', e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !draft) return;
    if (file.size > 9 * 1024 * 1024) {
      flash(t('jdi.audioTooBig'), true);
      return;
    }
    setBusyAudio(`upload-${language}`);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('read failed'));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.split(',')[1] ?? '';
      const r = await api.jdiUploadAudio({ language, filename: file.name, data_base64: base64 });
      set(language === 'es' ? 'audio_url_es' : 'audio_url_en', r.url);
      set('audio_source', 'own');
      await load();
      flash(t('jdi.audioSaved'));
    } catch (err) {
      flash(err instanceof ApiError ? err.message : t('jdi.audioFailed'), true);
    } finally {
      setBusyAudio(null);
    }
  }

  async function makeTts(language: 'en' | 'es') {
    if (!draft) return;
    const text = (language === 'es' ? draft.tts_text_es : draft.tts_text_en) || '';
    const voice = (language === 'es' ? draft.tts_voice_es : draft.tts_voice_en) || 'Rachel';
    if (text.trim().length < 10) {
      flash(t('jdi.ttsNeedText'), true);
      return;
    }
    setBusyAudio(`tts-${language}`);
    try {
      const r = await api.jdiTts({ language, text, voice });
      set(language === 'es' ? 'audio_url_es' : 'audio_url_en', r.url);
      set('audio_source', 'tts');
      await load();
      flash(t('jdi.audioSaved'));
    } catch (err) {
      flash(err instanceof ApiError ? err.message : t('jdi.audioFailed'), true);
    } finally {
      setBusyAudio(null);
    }
  }

  async function act(id: string, action: 'pause' | 'resume' | 'stop') {
    setActionBusy(id);
    try {
      await api.jdiSendAction(id, action);
      await load();
    } catch (err) {
      flash(err instanceof ApiError ? err.message : t('jdi.actionError'), true);
    } finally {
      setActionBusy(null);
    }
  }

  const tzList = draft && !TIMEZONES.includes(draft.timezone) ? [draft.timezone, ...TIMEZONES] : TIMEZONES;

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('jdi.title')}</h1>
          <p>
            {t('jdi.subtitle')}{' '}
            <Hint title={t('jdi.activateTitle')} text={t('jdi.activateHow')}>
              <span className="hint-q" aria-hidden="true">?</span>
              <span className="hint-link">{t('media.engine.howLink')}</span>
            </Hint>
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            {t('jdi.refresh')}
          </button>
        </div>
      </div>

      {msg && (
        <div className={msgErr ? 'errorbox' : 'dialnotice'} role="status" style={{ marginBottom: 10 }}>
          {msg}
        </div>
      )}

      {error ? (
        <div className="errorbox">{t('jdi.loadError')}</div>
      ) : loading && !status ? (
        <div className="state-box">{t('common.loading')}</div>
      ) : status && draft ? (
        <div className="jdi-grid">
          <div className="panel panelpad jdi-conn">
            <div className="section-title" style={{ marginTop: 0 }}>{t('jdi.connection')}</div>
            <div className="jdi-pills">
              <span className={status.connected ? 'badge b-issued' : 'badge b-lost'}>
                {status.connected ? t('jdi.connected') : t('jdi.notConnected')}
              </span>
              <span className={status.auth.email_set ? 'badge b-contact' : 'badge b-nurture'}>
                {status.auth.email_set ? t('jdi.authLogin') : t('jdi.authToken')}
              </span>
              <span className={status.sms.configured ? 'badge b-issued' : 'badge b-nurture'}>
                {status.sms.configured ? t('jdi.smsReady') : t('jdi.smsMissing')}
              </span>
            </div>
            {status.auth_error && <div className="errorbox" style={{ marginTop: 10 }}>{status.auth_error}</div>}
            <p className="helper" style={{ marginBottom: 0 }}>{status.sms.note}</p>
            {!isAdmin && <p className="helper">{t('jdi.adminOnly')}</p>}
          </div>

          <fieldset className="panel panelpad jdi-card" disabled={!isAdmin || saving}>
            <legend className="section-title">{t('jdi.section.automation')}</legend>
            <label className="jdi-check jdi-master">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => set('enabled', e.target.checked)} />
              <span><b>{t('jdi.enabled')}</b><br /><small>{t('jdi.enabledHint')}</small></span>
            </label>
          </fieldset>

          <fieldset className="panel panelpad jdi-card" disabled={!isAdmin || saving}>
            <legend className="section-title">{t('jdi.section.audio')}</legend>
            <label className="field">
              <span>{t('jdi.audioSource')}</span>
              <select value={draft.audio_source} onChange={(e) => set('audio_source', e.target.value as JdiSettings['audio_source'])}>
                <option value="own">{t('jdi.source.own')}</option>
                <option value="library">{t('jdi.source.library')}</option>
                <option value="tts">{t('jdi.source.tts')}</option>
              </select>
            </label>
            <p className="helper">{t('jdi.audioHint')}</p>

            {(['en', 'es'] as const).map((language) => {
              const urlKey = language === 'es' ? 'audio_url_es' : 'audio_url_en';
              const textKey = language === 'es' ? 'tts_text_es' : 'tts_text_en';
              const voiceKey = language === 'es' ? 'tts_voice_es' : 'tts_voice_en';
              const url = draft[urlKey] || '';
              return (
                <div className="jdi-langbox" key={language}>
                  <div className="jdi-langhead">
                    <b>{language === 'es' ? t('jdi.audioEs') : t('jdi.audioEn')}</b>
                    <span className={url ? 'badge b-issued' : 'badge b-nurture'}>{url ? t('jdi.audioSet') : t('jdi.audioNotSet')}</span>
                  </div>
                  {draft.audio_source === 'own' && isAdmin && (
                    <label className="field">
                      <span>{t('jdi.audioUpload')}</span>
                      <input
                        type="file"
                        accept=".wav,.mp3,.m4a,.ogg,audio/*"
                        disabled={busyAudio !== null}
                        onChange={(e) => void onFile(language, e)}
                      />
                      <small className="helper">
                        {busyAudio === `upload-${language}` ? t('jdi.audioUploading') : t('jdi.audioUploadHint')}
                      </small>
                    </label>
                  )}
                  {draft.audio_source === 'library' && (
                    <label className="field">
                      <span>{t('jdi.audioPick')}</span>
                      <select
                        value={status.audio_library.some((a) => a.url === url) ? url : ''}
                        onChange={(e) => set(urlKey, e.target.value || null)}
                      >
                        <option value="">{status.audio_library.length ? t('jdi.audioChoose') : t('jdi.audioNoLibrary')}</option>
                        {status.audio_library.map((a) => (
                          <option key={a.id} value={a.url}>{a.name}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  {draft.audio_source === 'tts' && (
                    <>
                      <label className="field">
                        <span>{t('jdi.ttsText')}</span>
                        <textarea
                          rows={3}
                          maxLength={5000}
                          value={draft[textKey] || ''}
                          onChange={(e) => set(textKey, e.target.value)}
                        />
                        <small className="helper">{t('jdi.ttsCredits')}</small>
                      </label>
                      <div className="jdi-inline">
                        <label className="field" style={{ flex: 1 }}>
                          <span>{t('jdi.ttsVoice')}</span>
                          <select value={draft[voiceKey] || 'Rachel'} onChange={(e) => set(voiceKey, e.target.value)}>
                            {status.voices.map((v) => (
                              <option key={v} value={v}>{v}</option>
                            ))}
                          </select>
                        </label>
                        {isAdmin && (
                          <button type="button" className="btn sm" disabled={busyAudio !== null} onClick={() => void makeTts(language)}>
                            {busyAudio === `tts-${language}` ? t('jdi.ttsGenerating') : t('jdi.ttsGenerate')}
                          </button>
                        )}
                      </div>
                    </>
                  )}
                  <label className="field">
                    <span>{t('jdi.audioUrl')}</span>
                    <input value={url} onChange={(e) => set(urlKey, e.target.value || null)} placeholder="https://…" />
                  </label>
                  {url && (
                    <audio controls preload="none" src={url} style={{ width: '100%', height: 32 }} />
                  )}
                </div>
              );
            })}
          </fieldset>

          <fieldset className="panel panelpad jdi-card" disabled={!isAdmin || saving}>
            <legend className="section-title">{t('jdi.section.callers')}</legend>
            <label className="field">
              <span>{t('jdi.callerIds')}</span>
              <input
                value={draft.caller_ids || ''}
                onChange={(e) => set('caller_ids', e.target.value)}
                placeholder="+15551234567, +15557654321"
              />
              <small className="helper">{t('jdi.callerHint')}</small>
            </label>
          </fieldset>

          <fieldset className="panel panelpad jdi-card" disabled={!isAdmin || saving}>
            <legend className="section-title">{t('jdi.section.sms')}</legend>
            <label className="jdi-check">
              <input type="checkbox" checked={draft.also_sms} onChange={(e) => set('also_sms', e.target.checked)} />
              <span>{t('jdi.alsoSms')}</span>
            </label>
            <p className="helper">{t('jdi.smsNote')}</p>
            <label className="field">
              <span>{t('jdi.smsEn')}</span>
              <textarea rows={3} maxLength={1600} value={draft.sms_text_en || ''} onChange={(e) => set('sms_text_en', e.target.value)} />
            </label>
            <label className="field">
              <span>{t('jdi.smsEs')}</span>
              <textarea rows={3} maxLength={1600} value={draft.sms_text_es || ''} onChange={(e) => set('sms_text_es', e.target.value)} />
            </label>
            <p className="helper">{t('jdi.smsVars')}</p>
          </fieldset>

          <fieldset className="panel panelpad jdi-card" disabled={!isAdmin || saving}>
            <legend className="section-title">{t('jdi.section.window')}</legend>
            <div className="jdi-inline">
              <label className="field">
                <span>{t('jdi.timezone')}</span>
                <select value={draft.timezone} onChange={(e) => set('timezone', e.target.value)}>
                  {tzList.map((z) => (
                    <option key={z} value={z}>{z}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{t('jdi.startTime')}</span>
                <input type="time" value={draft.start_time} onChange={(e) => set('start_time', e.target.value)} />
              </label>
              <label className="field">
                <span>{t('jdi.stopTime')}</span>
                <input type="time" value={draft.stop_time} onChange={(e) => set('stop_time', e.target.value)} />
              </label>
            </div>
            <div className="jdi-inline">
              <label className="field">
                <span>{t('jdi.startDate')}</span>
                <input type="date" value={draft.start_date || ''} onChange={(e) => set('start_date', e.target.value || null)} />
              </label>
              <label className="field">
                <span>{t('jdi.stopDate')}</span>
                <input type="date" value={draft.stop_date || ''} onChange={(e) => set('stop_date', e.target.value || null)} />
              </label>
              <label className="field">
                <span>{t('jdi.throttle')}</span>
                <input type="number" min={1} max={20000} value={draft.throttle} onChange={(e) => set('throttle', Number(e.target.value))} />
              </label>
            </div>
            <p className="helper">{t('jdi.throttleHint')}</p>
            <div className="jdi-days">
              <span>{t('jdi.runDays')}</span>
              {DAYS.map((d) => (
                <label key={d} className="jdi-day">
                  <input type="checkbox" checked={draft.run_days.split(',').includes(d)} onChange={() => toggleDay(d)} />
                  {t(`jdi.day.${d}`)}
                </label>
              ))}
            </div>
            <div className="jdi-inline jdi-checks">
              <label className="jdi-check">
                <input type="checkbox" checked={draft.lead_local_window} onChange={(e) => set('lead_local_window', e.target.checked)} />
                <span>{t('jdi.leadLocalWindow')}</span>
              </label>
              <label className="jdi-check">
                <input type="checkbox" checked={draft.skip_dnc} onChange={(e) => set('skip_dnc', e.target.checked)} />
                <span>{t('jdi.skipDnc')}</span>
              </label>
              <label className="jdi-check">
                <input type="checkbox" checked={draft.skip_not_interested} onChange={(e) => set('skip_not_interested', e.target.checked)} />
                <span>{t('jdi.skipNotInterested')}</span>
              </label>
              <label className="field jdi-small">
                <span>{t('jdi.cooldownDays')}</span>
                <input type="number" min={0} max={365} value={draft.cooldown_days} onChange={(e) => set('cooldown_days', Number(e.target.value))} />
              </label>
            </div>
          </fieldset>

          <fieldset className="panel panelpad jdi-card" disabled={!isAdmin || saving}>
            <legend className="section-title">{t('jdi.section.triggers')}</legend>
            <p className="helper" style={{ marginTop: 0 }}>{t('jdi.triggersHint')}</p>
            <div className="jdi-trigger">
              <label className="jdi-check">
                <input type="checkbox" checked={draft.trigger_new_lead} onChange={(e) => set('trigger_new_lead', e.target.checked)} />
                <span>{t('jdi.trigger.newLead')}</span>
              </label>
              <label className="field jdi-small">
                <span>{t('jdi.delayMin')}</span>
                <input type="number" min={0} max={43200} value={draft.trigger_new_lead_delay_minutes} onChange={(e) => set('trigger_new_lead_delay_minutes', Number(e.target.value))} />
              </label>
            </div>
            <div className="jdi-trigger">
              <label className="jdi-check">
                <input type="checkbox" checked={draft.trigger_stage_change} onChange={(e) => set('trigger_stage_change', e.target.checked)} />
                <span>{t('jdi.trigger.stage')}</span>
              </label>
              <select value={draft.trigger_stage} onChange={(e) => set('trigger_stage', e.target.value)}>
                {STAGES.map((s) => (
                  <option key={s} value={s}>{t(`stage.${s}`)}</option>
                ))}
              </select>
              <label className="field jdi-small">
                <span>{t('jdi.delayMin')}</span>
                <input type="number" min={0} max={43200} value={draft.trigger_stage_delay_minutes} onChange={(e) => set('trigger_stage_delay_minutes', Number(e.target.value))} />
              </label>
            </div>
            <div className="jdi-trigger">
              <label className="jdi-check">
                <input type="checkbox" checked={draft.trigger_appointment} onChange={(e) => set('trigger_appointment', e.target.checked)} />
                <span>{t('jdi.trigger.appointment')}</span>
              </label>
              <label className="field jdi-small">
                <span>{t('jdi.beforeMin')}</span>
                <input type="number" min={0} max={20160} value={draft.trigger_appointment_minutes_before} onChange={(e) => set('trigger_appointment_minutes_before', Number(e.target.value))} />
              </label>
            </div>
            <div className="jdi-trigger">
              <label className="jdi-check">
                <input type="checkbox" checked={draft.trigger_missed} onChange={(e) => set('trigger_missed', e.target.checked)} />
                <span>{t('jdi.trigger.missed')}</span>
              </label>
              <label className="field jdi-small">
                <span>{t('jdi.delayMin')}</span>
                <input type="number" min={0} max={43200} value={draft.trigger_missed_delay_minutes} onChange={(e) => set('trigger_missed_delay_minutes', Number(e.target.value))} />
              </label>
            </div>
          </fieldset>

          {isAdmin && (
            <div className="jdi-savebar">
              <button type="button" className="btn primary" disabled={saving} onClick={() => void save()}>
                {saving ? t('jdi.saving') : t('jdi.save')}
              </button>
            </div>
          )}

          <div className="panel jdi-sends">
            <div className="jdi-sendhead">
              <div className="section-title" style={{ margin: 0 }}>{t('jdi.section.sends')}</div>
              <button type="button" className="btn sm" onClick={() => void load()}>{t('jdi.refresh')}</button>
            </div>
            {status.sends.length === 0 ? (
              <div className="state-box">{t('jdi.sendsEmpty')}</div>
            ) : (
              <div className="jdi-tablewrap">
                <table className="jdi-table">
                  <thead>
                    <tr>
                      <th>{t('jdi.col.when')}</th>
                      <th>{t('jdi.col.lead')}</th>
                      <th>{t('jdi.col.send')}</th>
                      <th>{t('jdi.col.status')}</th>
                      <th>{t('jdi.col.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {status.sends.map((s) => (
                      <tr key={s.id}>
                        <td>{fmtWhen(s.scheduled_at, locale)}</td>
                        <td>
                          <b>{s.lead_name || '—'}</b>
                          <div className="helper">{s.phone || ''} · {s.language.toUpperCase()}</div>
                        </td>
                        <td>
                          {t(`jdi.channel.${s.channel}`)}
                          <div className="helper">{t(`jdi.triggerLabel.${s.trigger}`)}</div>
                        </td>
                        <td>
                          <span className={`badge jdi-st-${s.status}`}>{t(`jdi.status.${s.status}`)}</span>
                          {s.jdi_campaign_id && <div className="helper">JDI #{s.jdi_campaign_id}</div>}
                          {s.sms_status && <div className="helper">SMS: {s.sms_status}</div>}
                          {s.error && <div className="jdi-err">{s.error}</div>}
                        </td>
                        <td>
                          {s.jdi_campaign_id && ['started', 'paused'].includes(s.status) && (
                            <div className="jdi-actions">
                              {s.status === 'started' && (
                                <button type="button" className="btn sm" disabled={actionBusy === s.id} onClick={() => void act(s.id, 'pause')}>
                                  {t('jdi.pause')}
                                </button>
                              )}
                              {s.status === 'paused' && (
                                <button type="button" className="btn sm" disabled={actionBusy === s.id} onClick={() => void act(s.id, 'resume')}>
                                  {t('jdi.resume')}
                                </button>
                              )}
                              <button type="button" className="btn sm danger" disabled={actionBusy === s.id} onClick={() => void act(s.id, 'stop')}>
                                {t('jdi.stop')}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
