import { useEffect, useState } from 'react';
import { useI18n } from '../i18nContext';
import {
  clearPendingDial,
  dialHref,
  getDialProvider,
  getPendingDial,
  prettyPhone,
  rememberPendingDial,
  type PendingDial,
} from '../dial';

// Small bar at the bottom of the app after a Google Voice dial click.
// If Google Voice asked the user to sign in (and lost the number), the user
// clicks "Dial again" here to open the call link again in the same session.
export function DialRetryBar() {
  const { t } = useI18n();
  const [pending, setPending] = useState<PendingDial | null>(() => getPendingDial());
  const [provider, setProvider] = useState(() => getDialProvider());

  useEffect(() => {
    const sync = () => {
      setPending(getPendingDial());
      setProvider(getDialProvider());
    };
    window.addEventListener('aqtively:dial-pending', sync);
    window.addEventListener('focus', sync);
    const timer = window.setInterval(sync, 30000);
    return () => {
      window.removeEventListener('aqtively:dial-pending', sync);
      window.removeEventListener('focus', sync);
      window.clearInterval(timer);
    };
  }, []);

  if (!pending || provider !== 'google_voice') return null;

  return (
    <div className="dialbar" role="status">
      <div className="dialbar-text">
        <b>{t('dial.retryTitle', { phone: prettyPhone(pending.phone) })}</b>
        <span>{t('dial.retryHint')}</span>
      </div>
      <a
        className="btn primary sm"
        href={dialHref(pending.phone, 'google_voice')}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => rememberPendingDial(pending.phone)}
      >
        {t('dial.retryBtn')}
      </a>
      <button
        type="button"
        className="btn sm"
        onClick={() => {
          clearPendingDial();
          setPending(null);
        }}
      >
        {t('dial.dismiss')}
      </button>
    </div>
  );
}
