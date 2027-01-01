import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type DialSettings } from '../api';
import { useI18n } from '../i18nContext';
import { prettyPhone } from '../dial';

// Settings panel for calling from the CRM with an iPhone (Telnyx or Twilio bridge).
export function CallSettings() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<DialSettings | null>(null);
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .dialSettings()
      .then((s) => {
        setSettings(s);
        setPhone(s.phone ?? '');
      })
      .catch(() => setError(t('dial.settingsLoadError')))
      .finally(() => setLoading(false));
  }, [t]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      const res = await api.updateDialSettings(phone.trim() || null);
      setSettings(res);
      setPhone(res.phone ?? '');
      setSaved(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_phone') setError(t('dial.invalidPhone'));
      else setError(t('dial.iphoneSaveError'));
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <p className="helper">{t('dial.settingsLoading')}</p>;

  return (
    <div className="scriptlib">
      {settings && !settings.configured && (
        <p className="helper dialwarn">{t('dial.notConfigured')}</p>
      )}
      {settings?.configured && settings.caller_id && (
        <p className="helper">{t('dial.callerId', { number: prettyPhone(settings.caller_id) })}</p>
      )}
      {error && <div className="form-error" role="alert">{error}</div>}
      <form onSubmit={save} className="scriptform">
        <div className="field">
          <label htmlFor="set-iphone">{t('dial.iphoneLabel')}</label>
          <input
            id="set-iphone"
            type="tel"
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value);
              setSaved(false);
            }}
            placeholder="(941) 555-0100"
            maxLength={40}
          />
        </div>
        <div className="scriptactions">
          <button type="submit" className="btn primary sm" disabled={busy}>
            {busy ? t('settings.saving') : t('dial.iphoneSave')}
          </button>
          {saved && <span className="savedmsg">{t('dial.iphoneSaved')}</span>}
        </div>
      </form>
    </div>
  );
}
