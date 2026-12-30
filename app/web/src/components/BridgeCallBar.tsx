import { useEffect, useState } from 'react';
import { useI18n } from '../i18nContext';
import { dismissBridgeState, getBridgeState, type BridgeState } from '../bridgeDial';

// Bottom bar that shows the state of a "My iPhone" bridge call started from the CRM.
export function BridgeCallBar() {
  const { t } = useI18n();
  const [state, setState] = useState<BridgeState | null>(() => getBridgeState());

  useEffect(() => {
    const sync = () => setState(getBridgeState());
    window.addEventListener('aqtively:bridge-call', sync);
    const timer = window.setInterval(sync, 5000);
    return () => {
      window.removeEventListener('aqtively:bridge-call', sync);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!state) return;
    if (state.kind === 'calling') return;
    if (state.kind === 'ok') {
      // Hide a started call message after 10 seconds.
      const timer = window.setTimeout(() => dismissBridgeState(), 10000);
      return () => window.clearTimeout(timer);
    }
    return;
  }, [state]);

  if (!state) return null;

  const text =
    state.kind === 'calling'
      ? t('dial.bridgeCalling', { name: state.leadName })
      : state.kind === 'ok'
        ? t('dial.bridgeOk', { name: state.leadName })
        : t(state.errorKey ?? 'dial.iphoneError');

  return (
    <div className={`dialbar${state.kind === 'error' ? ' errbar' : ''}`} role="status">
      <div className="dialbar-text">
        {state.kind === 'calling' ? <b>{text}</b> : <span>{text}</span>}
      </div>
      {state.kind !== 'calling' && (
        <button type="button" className="btn sm" onClick={() => dismissBridgeState()}>
          {t('dial.dismiss')}
        </button>
      )}
    </div>
  );
}
