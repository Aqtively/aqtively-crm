import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type JdiSendResult, type JdiStatus } from '../api';
import { useI18n } from '../i18nContext';

/** Send a JDI ringless voicemail and/or text now or at a scheduled time for selected leads. */
export function JdiSendModal({
  leadIds,
  onClose,
  onDone,
}: {
  leadIds: string[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<JdiStatus | null>(null);
  const [channel, setChannel] = useState<'voicemail' | 'sms' | 'both'>('voicemail');
  const [mode, setMode] = useState<'now' | 'schedule'>('now');
  const [when, setWhen] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<JdiSendResult | null>(null);

  useEffect(() => {
    api
      .jdiStatus()
      .then((s) => {
        setStatus(s);
        setChannel(s.settings.also_sms ? 'both' : 'voicemail');
      })
      .catch(() => setError(t('jdi.loadError')));
  }, [t]);

  const audioForLeads = status
    ? Boolean(status.settings.audio_url_en && status.settings.audio_url_es)
    : false;
  const callersSet = Boolean(status?.settings.caller_ids?.trim());

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === 'schedule' && !when) {
      setError(t('jdi.send.needTime'));
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await api.jdiSend({
        lead_ids: leadIds,
        channel,
        scheduled_at: mode === 'schedule' ? new Date(when).toISOString() : null,
      });
      setResult(r);
      if (r.scheduled.length === 0) {
        const reasons = Array.from(new Set(r.skipped.map((s) => s.reason))).map((x) => t(`jdi.reason.${x}`)).join(', ');
        setError(`${t('jdi.send.none')} ${reasons}`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('jdi.send.error'));
    } finally {
      setBusy(false);
    }
  }

  function done() {
    if (result && result.scheduled.length > 0) {
      const text = t('jdi.send.done')
        .replace('{n}', String(result.scheduled.length))
        .replace('{skipped}', String(result.skipped.length));
      onDone(text);
    }
    onClose();
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={t('jdi.send.title')}>
      <div className="modal">
        <div className="modal-head">
          <b>{t('jdi.send.title')}</b>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('jdi.send.close')}>
            ×
          </button>
        </div>
        <form onSubmit={(e) => void submit(e)}>
          <div className="modal-body">
            <p className="helper" style={{ marginTop: 0 }}>
              {t('jdi.send.forLeads').replace('{n}', String(leadIds.length))}
            </p>
            {!status ? (
              <div className="state-box">{t('common.loading')}</div>
            ) : (
              <>
                {!status.connected && (
                  <div className="errorbox" style={{ marginBottom: 10 }}>
                    {status.auth_error || t('jdi.notConnected')}
                  </div>
                )}
                <label className="field">
                  <span>{t('jdi.send.channel')}</span>
                  <select value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}>
                    <option value="voicemail">{t('jdi.channel.voicemail')}</option>
                    <option value="sms">{t('jdi.channel.sms')}</option>
                    <option value="both">{t('jdi.channel.both')}</option>
                  </select>
                </label>
                {(channel === 'voicemail' || channel === 'both') && (!audioForLeads || !callersSet) && (
                  <div className="errorbox" style={{ marginBottom: 10 }}>
                    {!audioForLeads ? t('jdi.send.needAudio') : t('jdi.send.needCaller')}
                  </div>
                )}
                {channel !== 'voicemail' && status.sms.configured === false && (
                  <div className="dialnotice" style={{ marginBottom: 10 }}>
                    {t('jdi.smsMissing')}
                  </div>
                )}
                <div className="jdi-radio-row">
                  <label>
                    <input type="radio" name="jdi-when" checked={mode === 'now'} onChange={() => setMode('now')} />{' '}
                    {t('jdi.send.whenNow')}
                  </label>
                  <label>
                    <input type="radio" name="jdi-when" checked={mode === 'schedule'} onChange={() => setMode('schedule')} />{' '}
                    {t('jdi.send.whenSchedule')}
                  </label>
                </div>
                {mode === 'schedule' && (
                  <label className="field">
                    <span>{t('jdi.send.datetime')}</span>
                    <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} required />
                  </label>
                )}
                <p className="helper">{t('jdi.send.windowNote')}</p>
                {result && result.skipped.length > 0 && (
                  <div className="dialnotice" style={{ marginBottom: 10 }}>
                    {t('jdi.send.skipped').replace('{n}', String(result.skipped.length))}{' '}
                    {Array.from(new Set(result.skipped.map((s) => s.reason)))
                      .map((x) => t(`jdi.reason.${x}`))
                      .join(', ')}
                  </div>
                )}
                {error && <div className="errorbox">{error}</div>}
              </>
            )}
          </div>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={done}>
              {result && result.scheduled.length > 0 ? t('jdi.send.close') : t('jdi.send.cancel')}
            </button>
            <button
              type="submit"
              className="btn primary"
              disabled={busy || !status || (result !== null && result.scheduled.length > 0)}
            >
              {busy ? t('jdi.send.sending') : t('jdi.send.submit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
