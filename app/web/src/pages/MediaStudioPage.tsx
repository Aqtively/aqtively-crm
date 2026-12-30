import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, ApiError, type MediaJob, type MediaStatus, type MediaVoice } from '../api';
import { useI18n } from '../i18nContext';

const MAX_SAMPLE_BYTES = 8 * 1024 * 1024;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const AVATAR_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

function fmtDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result);
    };
    reader.onerror = () => reject(new Error('read_failed'));
    reader.readAsDataURL(file);
  });
}

function errorKey(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'media_not_configured' || err.code === 'media_provider_unavailable') return 'media.error.notConfigured';
    if (err.code === 'sample_invalid') return 'media.error.sampleInvalid';
    if (err.code === 'sample_too_large') return 'media.error.sampleTooLarge';
    if (err.code === 'voice_not_ready') return 'media.error.voiceNotReady';
    if (err.code === 'image_invalid') return 'media.error.imageInvalid';
    if (err.code === 'image_too_large') return 'media.error.imageTooLarge';
    if (err.code === 'validation_error') return 'media.error.validation';
  }
  return 'media.error.generic';
}

export function MediaStudioPage() {
  const { t } = useI18n();
  const [status, setStatus] = useState<MediaStatus | null>(null);
  const [voices, setVoices] = useState<MediaVoice[]>([]);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [cloning, setCloning] = useState(false);

  const [voiceId, setVoiceId] = useState('');
  const [text, setText] = useState('');
  const [speaking, setSpeaking] = useState(false);

  const [avatarVoiceId, setAvatarVoiceId] = useState('');
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarText, setAvatarText] = useState('');
  const [avatarBusy, setAvatarBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [s, v, j] = await Promise.all([api.mediaStatus(), api.mediaVoices(), api.mediaJobs()]);
      setStatus(s);
      setVoices(v.voices);
      setJobs(j.jobs);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const busy =
    (status?.jobs.queued ?? 0) + (status?.jobs.running ?? 0) > 0 || voices.some((v) => v.status === 'pending');

  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 4000);
    return () => clearInterval(timer);
  }, [busy, refresh]);

  const readyVoices = voices.filter((v) => v.status === 'ready');

  useEffect(() => {
    if (voiceId && readyVoices.some((v) => v.id === voiceId)) return;
    setVoiceId(readyVoices[0]?.id ?? '');
  }, [readyVoices, voiceId]);

  useEffect(() => {
    if (avatarVoiceId && readyVoices.some((v) => v.id === avatarVoiceId)) return;
    setAvatarVoiceId(readyVoices[0]?.id ?? '');
  }, [readyVoices, avatarVoiceId]);

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    setError(null);
    const f = e.target.files?.[0] ?? null;
    if (!f) {
      setFile(null);
      return;
    }
    if (f.size > MAX_SAMPLE_BYTES) {
      setError(t('media.error.sampleTooLarge'));
      setFile(null);
      return;
    }
    setFile(f);
  }

  async function submitVoice(e: FormEvent) {
    e.preventDefault();
    if (!file || !name.trim() || !consent || cloning) return;
    setCloning(true);
    setError(null);
    try {
      const sample_audio = await readFileBase64(file);
      await api.createVoiceClone({
        name: name.trim(),
        consent: true,
        sample_mime: file.type || 'audio/mpeg',
        sample_audio,
      });
      setName('');
      setConsent(false);
      setFile(null);
      await refresh();
    } catch (err) {
      setError(t(errorKey(err)));
    } finally {
      setCloning(false);
    }
  }

  async function submitSpeech(e: FormEvent) {
    e.preventDefault();
    if (!voiceId || !text.trim() || speaking) return;
    setSpeaking(true);
    setError(null);
    try {
      await api.createSpeech({ voice_id: voiceId, text: text.trim() });
      setText('');
      await refresh();
    } catch (err) {
      setError(t(errorKey(err)));
    } finally {
      setSpeaking(false);
    }
  }

  function onAvatarFile(e: ChangeEvent<HTMLInputElement>) {
    setError(null);
    const f = e.target.files?.[0] ?? null;
    if (!f) {
      setAvatarFile(null);
      return;
    }
    if (!AVATAR_TYPES.includes(f.type)) {
      setError(t('media.error.imageInvalid'));
      setAvatarFile(null);
      return;
    }
    if (f.size > MAX_AVATAR_BYTES) {
      setError(t('media.error.imageTooLarge'));
      setAvatarFile(null);
      return;
    }
    setAvatarFile(f);
  }

  async function submitAvatar(e: FormEvent) {
    e.preventDefault();
    if (!avatarVoiceId || !avatarFile || !avatarText.trim() || avatarBusy) return;
    setAvatarBusy(true);
    setError(null);
    try {
      const avatar_image = await readFileBase64(avatarFile);
      await api.createAvatarVideo({
        voice_id: avatarVoiceId,
        text: avatarText.trim(),
        avatar_mime: avatarFile.type || 'image/jpeg',
        avatar_image,
      });
      setAvatarText('');
      setAvatarFile(null);
      await refresh();
    } catch (err) {
      setError(t(errorKey(err)));
    } finally {
      setAvatarBusy(false);
    }
  }

  if (!status && !loadError) {
    return <div className="panel"><div className="state-box">{t('common.loading')}</div></div>;
  }

  const worker = status?.providers.find((p) => p.key === 'self_hosted');

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('media.title')}</h1>
          <p>{t('media.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => void refresh()}>
            {t('media.refresh')}
          </button>
        </div>
      </div>

      {loadError && <div className="form-error">{t('media.error.loadError')}</div>}

      <div className="panel panelpad" style={{ maxWidth: 900, marginBottom: 14 }}>
        <h3>{t('media.workerTitle')}</h3>
        <p className="helper" style={{ marginTop: 6 }}>
          {worker?.configured ? t('media.workerOn') : t('media.workerOff')}
        </p>
        <p className="helper" style={{ marginTop: 6 }}>{t('media.lipsyncNote')}</p>
        {status && (
          <p className="helper" style={{ marginTop: 6 }}>
            {t('media.roadmap', { list: status.planned.map((p) => p.label).join(', ') })}
          </p>
        )}
        {error && <div className="form-error" style={{ marginTop: 10 }}>{error}</div>}
      </div>

      <div className="panel panelpad" style={{ maxWidth: 900, marginBottom: 14 }}>
        <h3>{t('media.voices')}</h3>
        <div className="sub">{t('media.voicesSub')}</div>
        <form onSubmit={submitVoice} className="stack" style={{ marginTop: 12 }}>
          <div className="grid2">
            <div className="field">
              <label htmlFor="media-voice-name">{t('media.voiceName')}</label>
              <input
                id="media-voice-name"
                value={name}
                maxLength={80}
                placeholder={t('media.voiceNamePlaceholder')}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="media-voice-sample">{t('media.sample')}</label>
              <input
                id="media-voice-sample"
                type="file"
                accept="audio/*"
                onChange={onFile}
              />
              <p className="helper" style={{ marginTop: 4 }}>{t('media.sampleHint')}</p>
            </div>
          </div>
          <label className="check" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>{t('media.consent')}</span>
          </label>
          <div className="row">
            <button type="submit" className="btn primary sm" disabled={cloning || !file || !name.trim() || !consent}>
              {cloning ? t('media.cloning') : t('media.cloneBtn')}
            </button>
          </div>
        </form>

        <div className="section-title">{t('media.voices')}</div>
        {voices.length === 0 ? (
          <p className="helper">{t('media.noVoices')}</p>
        ) : (
          <ul className="steps" style={{ listStyle: 'none', paddingLeft: 0 }}>
            {voices.map((v) => (
              <li key={v.id} style={{ marginBottom: 6 }}>
                <b>{v.name}</b>{' '}
                <span className="pill">{t(`media.voiceStatus.${v.status}`)}</span>{' '}
                <small className="muted">{fmtDateTime(v.created_at)}</small>
                {v.error && <div className="err" style={{ fontSize: 12 }}>{v.error}</div>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel panelpad" style={{ maxWidth: 900, marginBottom: 14 }}>
        <h3>{t('media.speech')}</h3>
        <div className="sub">{t('media.speechSub')}</div>
        <form onSubmit={submitSpeech} className="stack" style={{ marginTop: 12 }}>
          <div className="field">
            <label htmlFor="media-speech-voice">{t('media.voice')}</label>
            <select
              id="media-speech-voice"
              value={voiceId}
              onChange={(e) => setVoiceId(e.target.value)}
              disabled={readyVoices.length === 0}
            >
              {readyVoices.length === 0 && <option value="">{t('media.noReadyVoice')}</option>}
              {readyVoices.map((v) => (
                <option key={v.id} value={v.id}>{v.name}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="media-speech-text">{t('media.text')}</label>
            <textarea
              id="media-speech-text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('media.textPlaceholder')}
              maxLength={2000}
              style={{ minHeight: 90 }}
            />
          </div>
          <div className="row">
            <button type="submit" className="btn primary sm" disabled={speaking || !voiceId || !text.trim()}>
              {speaking ? t('media.speaking') : t('media.speakBtn')}
            </button>
          </div>
        </form>
      </div>

      <div className="panel panelpad" style={{ maxWidth: 900, marginBottom: 14 }}>
        <h3>{t('media.avatar')}</h3>
        <div className="sub">{t('media.avatarSub')}</div>
        <form onSubmit={submitAvatar} className="stack" style={{ marginTop: 12 }}>
          <div className="grid2">
            <div className="field">
              <label htmlFor="media-avatar-voice">{t('media.voice')}</label>
              <select
                id="media-avatar-voice"
                value={avatarVoiceId}
                onChange={(e) => setAvatarVoiceId(e.target.value)}
                disabled={readyVoices.length === 0}
              >
                {readyVoices.length === 0 && <option value="">{t('media.noReadyVoice')}</option>}
                {readyVoices.map((v) => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="media-avatar-image">{t('media.avatarImage')}</label>
              <input
                id="media-avatar-image"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={onAvatarFile}
              />
              <p className="helper" style={{ marginTop: 4 }}>{t('media.avatarImageHint')}</p>
            </div>
          </div>
          <div className="field">
            <label htmlFor="media-avatar-text">{t('media.avatarText')}</label>
            <textarea
              id="media-avatar-text"
              value={avatarText}
              onChange={(e) => setAvatarText(e.target.value)}
              placeholder={t('media.avatarTextPlaceholder')}
              maxLength={1500}
              style={{ minHeight: 90 }}
            />
          </div>
          <div className="row">
            <button type="submit" className="btn primary sm" disabled={avatarBusy || !avatarVoiceId || !avatarFile || !avatarText.trim()}>
              {avatarBusy ? t('media.avatarSending') : t('media.avatarBtn')}
            </button>
          </div>
        </form>
      </div>

      <div className="panel" style={{ maxWidth: 900 }}>
        <div className="tabs">
          <span className="tab on" style={{ cursor: 'default' }}>{t('media.jobs')}</span>
        </div>
        {jobs.length === 0 ? (
          <div className="panelpad"><p className="helper">{t('media.noJobs')}</p></div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>{t('media.col.job')}</th>
                  <th>{t('media.col.status')}</th>
                  <th>{t('media.col.created')}</th>
                  <th>{t('media.col.output')}</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td>
                      <b style={{ fontSize: 13 }}>{t(`media.kind.${j.kind}`)}</b>
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        {j.voice_name ?? ''}{j.input_text ? ` · ${j.input_text}` : ''}
                      </div>
                      {j.error && <div className="err" style={{ fontSize: 12 }}>{j.error}</div>}
                    </td>
                    <td>
                      <span className="pill">{t(`media.jobStatus.${j.status}`)}</span>
                      <div className="muted" style={{ fontSize: 11.5 }}>{j.provider}</div>
                    </td>
                    <td><small className="muted">{fmtDateTime(j.created_at)}</small></td>
                    <td>
                      {j.status === 'done' && j.has_output && j.kind === 'speech' ? (
                        <audio controls preload="none" src={api.mediaJobMediaUrl(j.id)} style={{ height: 32, maxWidth: 240 }} />
                      ) : j.status === 'done' && j.has_output && j.kind === 'avatar_video' ? (
                        <video
                          controls
                          preload="none"
                          src={api.mediaJobMediaUrl(j.id)}
                          style={{ maxWidth: 240, maxHeight: 150, borderRadius: 6 }}
                        />
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
