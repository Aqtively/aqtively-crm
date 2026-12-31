import { useEffect, useState } from 'react';
import { api, ApiError, type PushSettings } from '../api';
import { useI18n } from '../i18nContext';
import {
  currentPushSubscription, disablePushOnDevice, enablePushOnDevice, isInstalledApp, notificationPermission, pushSupported,
} from '../push';

type Notice = 'denied' | 'unsupported' | 'error' | 'testSent' | 'testFailed' | null;

/**
 * Phone / browser notifications for the signed-in user.
 * Alerts stay off until the user reads the confirm text and taps "Yes, turn on".
 */
export function PushNotifications() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<PushSettings | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [thisDevice, setThisDevice] = useState(false);
  const supported = pushSupported();
  const installed = isInstalledApp();
  const permission = notificationPermission();

  useEffect(() => {
    api
      .pushSettings()
      .then(async (s) => {
        setSettings(s);
        if (pushSupported()) setThisDevice(Boolean(await currentPushSubscription()));
      })
      .catch(() => setLoadError(true));
  }, []);

  async function turnOn() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await enablePushOnDevice();
      if (!res.ok) {
        setNotice(res.reason);
        setConfirming(false);
        return;
      }
      const next = await api.updatePushPreferences({ enabled: true, new_leads: true, new_messages: true });
      setSettings(next);
      setThisDevice(true);
      setConfirming(false);
    } catch {
      setNotice('error');
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    setNotice(null);
    try {
      await disablePushOnDevice();
      const next = await api.updatePushPreferences({ enabled: false });
      setSettings(next);
      setThisDevice(false);
    } catch {
      setNotice('error');
    } finally {
      setBusy(false);
    }
  }

  async function toggle(kind: 'new_leads' | 'new_messages', value: boolean) {
    if (!settings) return;
    setBusy(true);
    setNotice(null);
    try {
      const next = await api.updatePushPreferences({ [kind]: value });
      setSettings(next);
    } catch {
      setNotice('error');
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.pushTest();
      setNotice(res.sent > 0 ? 'testSent' : 'testFailed');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'no_subscription') setNotice('error');
      else setNotice('testFailed');
    } finally {
      setBusy(false);
    }
  }

  if (loadError) return <div className="form-error">{t('push.error')}</div>;
  if (!settings) return <p className="helper">{t('push.loading')}</p>;

  const on = settings.enabled && settings.subscriptions > 0;

  return (
    <div className="stack pushbox">
      <div className="pushstate">
        <span className={`pushdot ${on ? 'on' : ''}`} />
        <div>
          <b>{on ? t('push.on') : t('push.off')}</b>
          {on && (
            <span className="helper">
              {' '}
              {t('push.devices', { count: settings.subscriptions })}
            </span>
          )}
        </div>
      </div>

      {!supported && <p className="helper">{t('push.unsupported')}</p>}
      {supported && permission === 'denied' && <p className="helper">{t('push.denied')}</p>}
      {supported && !installed && (
        <p className="helper">{t('push.iphoneHint')}</p>
      )}

      {on && (
        <div className="pushopts">
          <label className="pushcheck">
            <input
              type="checkbox"
              checked={settings.new_leads}
              disabled={busy}
              onChange={(e) => void toggle('new_leads', e.target.checked)}
            />
            <span>{t('push.newLeads')}</span>
          </label>
          <label className="pushcheck">
            <input
              type="checkbox"
              checked={settings.new_messages}
              disabled={busy}
              onChange={(e) => void toggle('new_messages', e.target.checked)}
            />
            <span>{t('push.newMessages')}</span>
          </label>
          {!thisDevice && <p className="helper">{t('push.otherDevice')}</p>}
        </div>
      )}

      {notice === 'denied' && <div className="form-error" role="alert">{t('push.denied')}</div>}
      {notice === 'unsupported' && <div className="form-error" role="alert">{t('push.unsupported')}</div>}
      {notice === 'error' && <div className="form-error" role="alert">{t('push.error')}</div>}
      {notice === 'testSent' && <div className="savedmsg">{t('push.testSent')}</div>}
      {notice === 'testFailed' && <div className="form-error" role="alert">{t('push.testFailed')}</div>}

      {confirming ? (
        <div className="pushconfirm" role="dialog" aria-label={t('push.confirmTitle')}>
          <b>{t('push.confirmTitle')}</b>
          <p className="helper">{t('push.confirmBody')}</p>
          <div className="pushactions">
            <button type="button" className="btn primary" onClick={() => void turnOn()} disabled={busy}>
              {busy ? t('push.saving') : t('push.confirmYes')}
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(false)} disabled={busy}>
              {t('push.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="pushactions">
          {on ? (
            <>
              <button type="button" className="btn" onClick={() => void sendTest()} disabled={busy || settings.subscriptions === 0}>
                {t('push.test')}
              </button>
              <button type="button" className="btn" onClick={() => void turnOff()} disabled={busy}>
                {t('push.turnOff')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setNotice(null);
                setConfirming(true);
              }}
              disabled={busy || !supported}
            >
              {t('push.turnOn')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
