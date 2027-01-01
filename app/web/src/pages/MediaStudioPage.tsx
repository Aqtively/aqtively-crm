import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  api, ApiError, type MediaCatalog, type MediaCatalogAvatar, type MediaCatalogVoice, type MediaEngineInfo, type MediaJob, type MediaProject,
  type MediaStatus, type MediaVoice,
} from '../api';
import { useI18n } from '../i18nContext';
import { Icon } from '../components/Icon';
import { Hint } from '../components/Hint';

const MAX_SAMPLE_BYTES = 8 * 1024 * 1024;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const AVATAR_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const ELEVEN_MODEL_LABELS: Record<string, string> = {
  eleven_multilingual_v2: 'Eleven Multilingual v2',
  eleven_turbo_v2_5: 'Eleven Turbo v2.5',
  eleven_v3: 'Eleven v3',
};

type Tab = 'studio' | 'voices' | 'jobs';
type Format = 'voiceover' | 'avatar_video';
type AssistMode = 'polish' | 'shorten' | 'expand' | 'translate_es' | 'translate_en' | 'hook';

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

function providerName(key: string): string {
  return key === 'self_hosted' ? 'Self-hosted' : key === 'elevenlabs' ? 'ElevenLabs' : key === 'heygen' ? 'HeyGen' : key;
}

export function MediaStudioPage() {
  const { t } = useI18n();
  const [status, setStatus] = useState<MediaStatus | null>(null);
  const [voices, setVoices] = useState<MediaVoice[]>([]);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [projects, setProjects] = useState<MediaProject[]>([]);
  const [catalog, setCatalog] = useState<MediaCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('studio');
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Studio state
  const [format, setFormat] = useState<Format>('voiceover');
  const [title, setTitle] = useState('');
  const [script, setScript] = useState('');
  const [language, setLanguage] = useState<'en' | 'es'>('en');
  const [tone, setTone] = useState('warm');
  const [template, setTemplate] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const [voiceEngine, setVoiceEngine] = useState('auto');
  const [avatarEngine, setAvatarEngine] = useState('auto');
  const [model, setModel] = useState('eleven_multilingual_v2');
  const [stability, setStability] = useState(0.5);
  const [similarity, setSimilarity] = useState(0.75);
  const [styleEnergy, setStyleEnergy] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [speakerBoost, setSpeakerBoost] = useState(true);
  const [avatarId, setAvatarId] = useState('');
  const [avatarPhoto, setAvatarPhoto] = useState<File | null>(null);
  const [generating, setGenerating] = useState(false);
  const [aiBusy, setAiBusy] = useState<AssistMode | null>(null);
  const scriptRef = useRef<HTMLTextAreaElement | null>(null);

  // Voices & avatars state
  const [cloneName, setCloneName] = useState('');
  const [cloneDesc, setCloneDesc] = useState('');
  const [cloneProvider, setCloneProvider] = useState('auto');
  const [consent, setConsent] = useState(false);
  const [sampleFile, setSampleFile] = useState<File | null>(null);
  const [cloning, setCloning] = useState(false);
  const [photoName, setPhotoName] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [s, v, j, p] = await Promise.all([api.mediaStatus(), api.mediaVoices(), api.mediaJobs(), api.mediaProjects()]);
      setStatus(s);
      setVoices(v.voices);
      setJobs(j.jobs);
      setProjects(p.projects);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      setCatalog(await api.mediaCatalog());
    } catch {
      setCatalogError(t('media.libraryError'));
    } finally {
      setCatalogLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refresh();
    void loadCatalog();
  }, [refresh, loadCatalog]);

  const busy =
    (status?.jobs.queued ?? 0) + (status?.jobs.running ?? 0) > 0 || voices.some((v) => v.status === 'pending');
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 4000);
    return () => clearInterval(timer);
  }, [busy, refresh]);

  const readyVoices = useMemo(() => voices.filter((v) => v.status === 'ready'), [voices]);
  const availableVoices = useMemo(
    () => (format === 'voiceover' ? readyVoices.filter((v) => v.provider !== 'heygen') : readyVoices),
    [readyVoices, format],
  );
  useEffect(() => {
    if (voiceId && availableVoices.some((v) => v.id === voiceId)) return;
    setVoiceId(availableVoices[0]?.id ?? '');
  }, [availableVoices, voiceId]);

  const elevenConfigured = Boolean(status?.providers.find((p) => p.key === 'elevenlabs')?.configured);
  const heygenConfigured = Boolean(status?.providers.find((p) => p.key === 'heygen')?.configured);
  const workerConfigured = Boolean(status?.providers.find((p) => p.key === 'self_hosted')?.configured);

  // Engine lists from the server: highest quality open source first, paid cloud last.
  const allEngines = useMemo<MediaEngineInfo[]>(() => status?.engines ?? [], [status]);
  const voiceEngines = useMemo(() => allEngines.filter((e) => e.kind === 'voice'), [allEngines]);
  const avatarEngines = useMemo(() => allEngines.filter((e) => e.kind === 'avatar'), [allEngines]);
  const cloneEngines = useMemo(() => voiceEngines.filter((e) => e.clone), [voiceEngines]);

  function engineLabel(e: MediaEngineInfo): string {
    const key = `media.engine.${e.key}`;
    const label = t(key);
    const name = label === key ? e.key : label;
    return e.configured ? name : `${name} · ${t('media.engine.notSetUp')}`;
  }

  function engineHow(engineKey: string): string {
    const key = `media.engine.${engineKey}.how`;
    const text = t(key);
    return text === key ? t('media.engine.how.auto') : text;
  }

  function engineProvider(engineKey: string): string {
    return allEngines.find((e) => e.key === engineKey)?.provider ?? '';
  }

  const selectedVoice = availableVoices.find((v) => v.id === voiceId);
  const heygenVoices = readyVoices.filter((v) => v.provider === 'heygen');
  const elevenVoices = readyVoices.filter((v) => v.provider === 'elevenlabs');
  const selfVoices = readyVoices.filter((v) => v.provider === 'self_hosted');
  const voiceIsEleven = selectedVoice?.provider === 'elevenlabs';
  const chosenVoiceEngine = format === 'voiceover' ? voiceEngine : avatarEngine;
  const voiceEngineMismatch =
    format === 'voiceover' && voiceEngine !== 'auto' && selectedVoice && engineProvider(voiceEngine)
      ? selectedVoice.provider !== engineProvider(voiceEngine)
      : false;
  const effectiveAvatarProvider =
    avatarEngine !== 'auto'
      ? engineProvider(avatarEngine)
      : avatarId && heygenConfigured
        ? 'heygen'
        : avatarPhoto && workerConfigured
          ? 'self_hosted'
          : heygenConfigured
            ? 'heygen'
            : workerConfigured
              ? 'self_hosted'
              : '';
  const avatarVoiceCompatible =
    effectiveAvatarProvider === 'heygen'
      ? selectedVoice?.provider === 'heygen' || selectedVoice?.provider === 'elevenlabs'
      : Boolean(selectedVoice);

  function humanError(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.code === 'media_provider_error' && err.detail) return err.detail;
      if (err.code === 'ai_not_configured') return t('media.studio.aiNoKey');
      if (err.code === 'media_engine_no_clone' && err.detail) return err.detail;
      if (err.code === 'media_provider_unknown' && err.detail) return err.detail;
      if (err.code === 'media_not_configured' || err.code === 'media_provider_unavailable') return err.detail || t('media.error.notConfigured');
      if (err.code === 'sample_invalid') return t('media.error.sampleInvalid');
      if (err.code === 'sample_too_large') return t('media.error.sampleTooLarge');
      if (err.code === 'voice_not_ready') return t('media.error.voiceNotReady');
      if (err.code === 'image_invalid') return t('media.error.imageInvalid');
      if (err.code === 'image_too_large') return t('media.error.imageTooLarge');
      if (err.code === 'avatar_required') return t('media.error.avatarRequired');
      if (err.code === 'avatar_voice_unsupported') return t('media.error.avatarVoiceUnsupported');
      if (err.code === 'validation_error' || err.code === 'validation') return t('media.error.validation');
    }
    return t('media.error.generic');
  }

  async function runGenerate(e: FormEvent) {
    e.preventDefault();
    if (!selectedVoice || !script.trim() || generating) return;
    setGenerating(true);
    setError(null);
    setNotice(null);
    try {
      const voice_settings = { stability, similarity_boost: similarity, style: styleEnergy, speed, use_speaker_boost: speakerBoost };
      if (format === 'voiceover') {
        await api.createSpeech({
          voice_id: voiceId,
          text: script.trim(),
          title: title.trim() || null,
          engine: voiceEngine === 'auto' ? null : voiceEngine,
          model,
          tone,
          language,
          voice_settings,
        });
      } else {
        if (!avatarVoiceCompatible) {
          setError(t('media.studio.incompatibleVoice'));
          return;
        }
        let avatar_mime: string | null = null;
        let avatar_image: string | null = null;
        if (effectiveAvatarProvider === 'self_hosted') {
          if (!avatarPhoto) {
            setError(t('media.error.avatarRequired'));
            return;
          }
          avatar_mime = avatarPhoto.type || 'image/jpeg';
          avatar_image = await readFileBase64(avatarPhoto);
        } else if (!avatarId) {
          setError(t('media.error.avatarRequired'));
          return;
        }
        await api.createAvatarVideo({
          voice_id: voiceId,
          text: script.trim(),
          title: title.trim() || null,
          engine: avatarEngine === 'auto' ? null : avatarEngine,
          avatar_id: effectiveAvatarProvider === 'heygen' ? avatarId : null,
          avatar_mime,
          avatar_image,
          model,
          tone,
          language,
          voice_settings,
        });
      }
      await refresh();
    } catch (err) {
      setError(humanError(err));
    } finally {
      setGenerating(false);
    }
  }

  async function runAssist(mode: AssistMode) {
    if (!script.trim() || aiBusy) return;
    setAiBusy(mode);
    setError(null);
    setNotice(null);
    try {
      const res = await api.mediaScriptAssist({ mode, format, tone, language, text: script.trim() });
      setScript(res.text);
      if (mode === 'translate_es') setLanguage('es');
      if (mode === 'translate_en') setLanguage('en');
      setNotice(t('media.studio.aiDone', { model: res.model }));
    } catch (err) {
      setError(humanError(err));
    } finally {
      setAiBusy(null);
    }
  }

  function insertVariable() {
    const variable = '{{first_name}}';
    const el = scriptRef.current;
    if (!el) {
      setScript((s) => `${s}${s && !s.endsWith(' ') ? ' ' : ''}${variable}`);
      return;
    }
    const start = el.selectionStart ?? script.length;
    const end = el.selectionEnd ?? script.length;
    const next = `${script.slice(0, start)}${variable}${script.slice(end)}`;
    setScript(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + variable.length, start + variable.length);
    });
  }

  function pickTemplate(key: string) {
    setTemplate(key);
    if (!key) return;
    setScript(t(`media.tpl.${key}`));
    if (key === 'esVoicemail') setLanguage('es');
    setError(null);
  }

  function onSampleFile(e: ChangeEvent<HTMLInputElement>) {
    setError(null);
    const f = e.target.files?.[0] ?? null;
    if (!f) return setSampleFile(null);
    if (f.size > MAX_SAMPLE_BYTES) {
      setError(t('media.error.sampleTooLarge'));
      return setSampleFile(null);
    }
    setSampleFile(f);
  }

  function onAvatarFile(e: ChangeEvent<HTMLInputElement>, setter: (f: File | null) => void) {
    setError(null);
    const f = e.target.files?.[0] ?? null;
    if (!f) return setter(null);
    if (!AVATAR_TYPES.includes(f.type)) {
      setError(t('media.error.imageInvalid'));
      return setter(null);
    }
    if (f.size > MAX_AVATAR_BYTES) {
      setError(t('media.error.imageTooLarge'));
      return setter(null);
    }
    setter(f);
  }

  async function submitClone(e: FormEvent) {
    e.preventDefault();
    if (!sampleFile || !cloneName.trim() || !consent || cloning) return;
    setCloning(true);
    setError(null);
    try {
      const sample_audio = await readFileBase64(sampleFile);
      await api.createVoiceClone({
        name: cloneName.trim(),
        consent: true,
        sample_mime: sampleFile.type || 'audio/mpeg',
        sample_audio,
        description: cloneDesc.trim() || null,
        engine: cloneProvider === 'auto' ? null : cloneProvider,
      });
      setCloneName('');
      setCloneDesc('');
      setConsent(false);
      setSampleFile(null);
      await refresh();
    } catch (err) {
      setError(humanError(err));
    } finally {
      setCloning(false);
    }
  }

  async function addCatalogVoice(provider: 'elevenlabs' | 'heygen', v: MediaCatalogVoice) {
    setImportingId(`${provider}:${v.id}`);
    setError(null);
    try {
      await api.importVoice({ provider, model_voice_id: v.id, name: v.name, language: v.language, gender: v.gender, preview_url: v.preview_url });
      await refresh();
    } catch (err) {
      setError(humanError(err));
    } finally {
      setImportingId(null);
    }
  }

  async function submitPhotoAvatar(e: FormEvent) {
    e.preventDefault();
    if (!photoFile || !photoName.trim() || photoBusy) return;
    setPhotoBusy(true);
    setError(null);
    try {
      const image_base64 = await readFileBase64(photoFile);
      await api.createPhotoAvatar({ name: photoName.trim(), image_mime: photoFile.type || 'image/jpeg', image_base64 });
      setPhotoName('');
      setPhotoFile(null);
      await Promise.all([refresh(), loadCatalog()]);
    } catch (err) {
      setError(humanError(err));
    } finally {
      setPhotoBusy(false);
    }
  }

  async function saveDraft() {
    if (!title.trim()) {
      setError(t('media.studio.draftTitleNeeded'));
      return;
    }
    setError(null);
    try {
      await api.createMediaProject({
        title: title.trim(),
        format,
        script,
        voice_id: voiceId || null,
        avatar_id: effectiveAvatarProvider === 'heygen' ? avatarId || null : null,
        language,
        tone,
        options: {
          voice_engine: voiceEngine,
          avatar_engine: avatarEngine,
          model,
          voice_settings: { stability, similarity_boost: similarity, style: styleEnergy, speed, use_speaker_boost: speakerBoost },
        },
      });
      setNotice(t('media.studio.draftSaved'));
      await refresh();
    } catch (err) {
      setError(humanError(err));
    }
  }

  function loadDraft(p: MediaProject) {
    setFormat(p.format);
    setTitle(p.title);
    setScript(p.script);
    setLanguage(p.language);
    const opts = (p.options ?? {}) as Record<string, any>;
    if (p.tone) setTone(p.tone);
    if (p.voice_id) setVoiceId(p.voice_id);
    if (p.avatar_id) setAvatarId(p.avatar_id);
    if (typeof opts.voice_engine === 'string') setVoiceEngine(opts.voice_engine);
    if (typeof opts.avatar_engine === 'string') setAvatarEngine(opts.avatar_engine);
    if (typeof opts.model === 'string') setModel(opts.model);
    const vs = opts.voice_settings as Record<string, any> | undefined;
    if (vs) {
      if (typeof vs.stability === 'number') setStability(vs.stability);
      if (typeof vs.similarity_boost === 'number') setSimilarity(vs.similarity_boost);
      if (typeof vs.style === 'number') setStyleEnergy(vs.style);
      if (typeof vs.speed === 'number') setSpeed(vs.speed);
      if (typeof vs.use_speaker_boost === 'boolean') setSpeakerBoost(vs.use_speaker_boost);
    }
    setTab('studio');
    setNotice(null);
    setError(null);
  }

  async function removeDraft(id: string) {
    setError(null);
    try {
      await api.deleteMediaProject(id);
      await refresh();
    } catch (err) {
      setError(humanError(err));
    }
  }

  const scriptWords = script.trim() ? script.trim().split(/\s+/).length : 0;
  const estimatedSeconds = scriptWords ? Math.max(1, Math.round((scriptWords / 150) * 60)) : 0;
  const recentJobs = useMemo(() => jobs.slice(0, 4), [jobs]);

  function voiceOptions() {
    const groups: { label: string; list: MediaVoice[] }[] = [
      { label: 'ElevenLabs', list: elevenVoices },
      { label: 'HeyGen', list: heygenVoices },
      { label: t('media.provider.self_hosted'), list: selfVoices },
    ];
    const allowed = new Set(availableVoices.map((v) => v.id));
    if (availableVoices.length === 0) return <option value="">{t('media.studio.noVoice')}</option>;
    return groups.map((g) => ({ ...g, list: g.list.filter((v) => allowed.has(v.id)) })).filter((g) => g.list.length > 0).map((g) => (
      <optgroup key={g.label} label={g.label}>
        {g.list.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
      </optgroup>
    ));
  }

  function renderJobOutput(j: MediaJob) {
    if (j.status !== 'done' || !j.has_output) return <span className="muted">—</span>;
    if (j.kind === 'speech') {
      return (
        <div className="media-output">
          <audio controls preload="none" src={api.mediaJobMediaUrl(j.id)} />
          <a className="media-dl" href={api.mediaJobMediaUrl(j.id)} download={`aqtively-${j.id}.mp3`}>{t('media.download')}</a>
        </div>
      );
    }
    if (j.kind === 'avatar_video') {
      return (
        <div className="media-output">
          <video controls preload="none" src={api.mediaJobMediaUrl(j.id)} />
          <a className="media-dl" href={api.mediaJobMediaUrl(j.id)} download={`aqtively-${j.id}.mp4`}>{t('media.download')}</a>
        </div>
      );
    }
    return <span className="pill">{t('media.jobStatus.done')}</span>;
  }

  if (!status && !loadError) {
    return <div className="panel"><div className="state-box">{t('common.loading')}</div></div>;
  }

  const allAvatars: { id: string; name: string; preview_url: string | null; saved?: boolean }[] = [
    ...(catalog?.saved_avatars ?? []).map((a) => ({ id: a.avatar_id, name: a.name, preview_url: a.preview_url, saved: true })),
    ...(catalog?.heygen.avatars ?? []).map((a: MediaCatalogAvatar) => ({ id: a.id, name: a.name, preview_url: a.preview_url })),
  ].filter((a, i, arr) => arr.findIndex((x) => x.id === a.id) === i);

  const importedKeys = new Set(voices.filter((v) => v.model_voice_id).map((v) => `${v.provider}:${v.model_voice_id}`));

  return (
    <div className="aistudio mediapage">
      <div className="aihero">
        <div className="aihero-main">
          <span className="aihero-ico"><Icon name="film" size={26} /></span>
          <div className="aihero-txt">
            <span className="aihero-tag">{t('media.heroTag')}</span>
            <h1>{t('media.title')}</h1>
            <p>{t('media.subtitle')}</p>
          </div>
          <div className="aihero-actions">
            <button type="button" className="btn" onClick={() => { void refresh(); void loadCatalog(); }}>
              {t('media.refresh')}
            </button>
          </div>
        </div>
        {(status?.providers ?? []).length > 0 && (
          <div className="aihero-stats">
            {(status?.providers ?? []).map((p) => (
              <Hint key={p.key} title={t('media.engine.hintTitle')} text={t(`media.provider.${p.key}.how`)}>
                <span className={`aihero-stat${p.configured ? ' on' : ''}`}>
                  <span className="aihero-dot" />
                  <span>
                    <b>{t(`media.provider.${p.key}`) || p.label}</b>
                    <small>{p.configured ? t('media.providerOn') : t('media.providerOff')}</small>
                  </span>
                  <span className={`aihero-tier ${p.tier === 'paid' ? 'paid' : 'free'}`}>
                    {t(p.tier === 'paid' ? 'media.tier.paid' : 'media.tier.free')}
                  </span>
                </span>
              </Hint>
            ))}
          </div>
        )}
      </div>

      {loadError && <div className="form-error">{t('media.error.loadError')}</div>}

      <div className="media-stack">
        <div className="media-stack-item">
          <b><Icon name="bolt" size={14} /> {t('media.stack.freeTitle')}</b>
          <span>{t('media.stack.freeBody')}</span>
        </div>
        <div className="media-stack-item">
          <b><Icon name="dollar" size={14} /> {t('media.stack.paidTitle')}</b>
          <span>{t('media.stack.paidBody')}</span>
        </div>
      </div>

      <div className="tabs ai-tabs">
        {(['studio', 'voices', 'jobs'] as Tab[]).map((x) => (
          <button key={x} type="button" className={`tab ${tab === x ? 'on' : ''}`} onClick={() => { setTab(x); setError(null); }}>
            {t(`media.tab.${x}`)}
          </button>
        ))}
      </div>

      {error && <div className="form-error media-alert">{error}</div>}
      {notice && <div className="okbox media-alert">{notice}</div>}

      {tab === 'studio' && (
        <div className="media-studio-grid">
          <form className="panel panelpad media-main" onSubmit={runGenerate}>
            <div className="media-format-row">
              <button type="button" className={`media-format ${format === 'voiceover' ? 'on' : ''}`} onClick={() => setFormat('voiceover')}>
                <span className="media-format-ico"><Icon name="mic" size={20} /></span>
                <span className="media-format-txt">
                  <b>{t('media.studio.voiceover')}</b>
                  <small>{t('media.studio.voiceoverDesc')}</small>
                </span>
              </button>
              <button type="button" className={`media-format ${format === 'avatar_video' ? 'on' : ''}`} onClick={() => setFormat('avatar_video')}>
                <span className="media-format-ico"><Icon name="film" size={20} /></span>
                <span className="media-format-txt">
                  <b>{t('media.studio.avatar')}</b>
                  <small>{t('media.studio.avatarDesc')}</small>
                </span>
              </button>
            </div>

            <div className="grid2" style={{ marginTop: 12 }}>
              <div className="field">
                <label htmlFor="media-title">{t('media.studio.title')}</label>
                <input id="media-title" value={title} maxLength={120} placeholder={t('media.studio.titlePh')} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="media-template">{t('media.studio.templates')}</label>
                <select id="media-template" value={template} onChange={(e) => pickTemplate(e.target.value)}>
                  <option value="">{t('media.studio.template.placeholder')}</option>
                  <option value="voicemail">{t('media.studio.template.voicemail')}</option>
                  <option value="followup">{t('media.studio.template.followup')}</option>
                  <option value="appointment">{t('media.studio.template.appointment')}</option>
                  <option value="intro">{t('media.studio.template.intro')}</option>
                  <option value="esVoicemail">{t('media.studio.template.esVoicemail')}</option>
                </select>
              </div>
            </div>

            <div className="field" style={{ marginTop: 10 }}>
              <div className="media-label-row">
                <label htmlFor="media-script">{t('media.studio.script')}</label>
                <span className="muted">{t('media.studio.chars', { n: script.length })} · {t('media.studio.seconds', { n: estimatedSeconds })}</span>
              </div>
              <textarea
                id="media-script"
                ref={scriptRef}
                value={script}
                onChange={(e) => setScript(e.target.value)}
                placeholder={t('media.studio.scriptPh')}
                maxLength={5000}
                style={{ minHeight: 150 }}
              />
              <div className="media-chips">
                <button type="button" className="media-chip" onClick={insertVariable}>{t('media.studio.variables')}: {'{{first_name}}'}</button>
                <button type="button" className="media-chip" onClick={() => { setScript((s) => `${s}${s && !s.endsWith(' ') ? ' ' : ''}{{last_name}}`); }}>{'{{last_name}}'}</button>
              </div>
            </div>

            <div className="media-ai-row">
              <span className="media-ai-label">{t('media.studio.aiTools')}</span>
              {([
                ['polish', 'media.studio.polish'],
                ['shorten', 'media.studio.shorten'],
                ['expand', 'media.studio.expand'],
                ['translate_es', 'media.studio.translateEs'],
                ['translate_en', 'media.studio.translateEn'],
                ['hook', 'media.studio.hook'],
              ] as [AssistMode, string][]).map(([mode, key]) => (
                <button key={mode} type="button" className="btn sm" disabled={Boolean(aiBusy) || !script.trim()} onClick={() => void runAssist(mode)}>
                  {aiBusy === mode ? t('media.studio.aiBusy') : t(key)}
                </button>
              ))}
            </div>

            <div className="grid2" style={{ marginTop: 12 }}>
              <div className="field">
                <label htmlFor="media-language">{t('media.studio.language')}</label>
                <select id="media-language" value={language} onChange={(e) => setLanguage(e.target.value as 'en' | 'es')}>
                  <option value="en">{t('media.studio.lang.en')}</option>
                  <option value="es">{t('media.studio.lang.es')}</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="media-tone">{t('media.studio.tone')}</label>
                <select id="media-tone" value={tone} onChange={(e) => setTone(e.target.value)}>
                  {['warm', 'confident', 'urgent', 'empathetic', 'professional'].map((x) => (
                    <option key={x} value={x}>{t(`media.tone.${x}`)}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid2" style={{ marginTop: 10 }}>
              <div className="field">
                <label htmlFor="media-voice">{t('media.studio.voice')}</label>
                <select id="media-voice" value={voiceId} onChange={(e) => setVoiceId(e.target.value)} disabled={availableVoices.length === 0}>
                  {voiceOptions()}
                </select>
              </div>
              <div className="field">
                <div className="media-label-row">
                  <label htmlFor="media-engine">{format === 'voiceover' ? t('media.studio.engine') : t('media.studio.avatarSource')}</label>
                  <Hint title={t('media.engine.hintTitle')} text={engineHow(chosenVoiceEngine)} align="right">
                    <span className="hint-q" aria-hidden="true">?</span>
                    <span className="hint-link">{t('media.engine.howLink')}</span>
                  </Hint>
                </div>
                <select
                  id="media-engine"
                  value={format === 'voiceover' ? voiceEngine : avatarEngine}
                  onChange={(e) => (format === 'voiceover' ? setVoiceEngine(e.target.value) : setAvatarEngine(e.target.value))}
                >
                  <option value="auto">{t('media.studio.auto')}</option>
                  {(format === 'voiceover' ? voiceEngines : avatarEngines).map((e) => (
                    <option key={e.key} value={e.key}>{engineLabel(e)}</option>
                  ))}
                </select>
                {voiceEngineMismatch && <p className="helper media-warn">{t('media.engine.mismatch')}</p>}
              </div>
            </div>

            {(voiceIsEleven || (format === 'avatar_video' && effectiveAvatarProvider === 'heygen')) && (
              <div className="media-direction">
                <div className="section-title">{t('media.studio.voiceStyle')}</div>
                <div className="grid2">
                  <div className="field">
                    <label htmlFor="media-model">{t('media.studio.model')}</label>
                    <select id="media-model" value={model} onChange={(e) => setModel(e.target.value)}>
                      {(status?.eleven_models ?? ['eleven_multilingual_v2']).map((m) => (
                        <option key={m} value={m}>{ELEVEN_MODEL_LABELS[m] ?? m}</option>
                      ))}
                    </select>
                  </div>
                  <label className="check media-boost">
                    <input type="checkbox" checked={speakerBoost} onChange={(e) => setSpeakerBoost(e.target.checked)} />
                    <span>{t('media.studio.speakerBoost')}</span>
                  </label>
                </div>
                <div className="media-sliders">
                  <label><span>{t('media.studio.stability')} <b>{stability.toFixed(2)}</b></span><input type="range" min="0" max="1" step="0.05" value={stability} onChange={(e) => setStability(Number(e.target.value))} /></label>
                  <label><span>{t('media.studio.similarity')} <b>{similarity.toFixed(2)}</b></span><input type="range" min="0" max="1" step="0.05" value={similarity} onChange={(e) => setSimilarity(Number(e.target.value))} /></label>
                  <label><span>{t('media.studio.style')} <b>{styleEnergy.toFixed(2)}</b></span><input type="range" min="0" max="1" step="0.05" value={styleEnergy} onChange={(e) => setStyleEnergy(Number(e.target.value))} /></label>
                  <label><span>{t('media.studio.speed')} <b>{speed.toFixed(2)}×</b></span><input type="range" min="0.7" max="1.2" step="0.05" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} /></label>
                </div>
              </div>
            )}

            {format === 'avatar_video' && (
              <div className="media-avatar-box">
                {effectiveAvatarProvider === 'heygen' ? (
                  <>
                    <div className="field">
                      <label htmlFor="media-avatar-select">{t('media.studio.avatarCatalog')}</label>
                      {allAvatars.length === 0 ? (
                        <p className="helper">{t('media.studio.noAvatars')}</p>
                      ) : (
                        <div className="media-avatar-grid">
                          {allAvatars.map((a) => (
                            <button key={a.id} type="button" className={`media-avatar-card ${avatarId === a.id ? 'on' : ''}`} onClick={() => setAvatarId(a.id)}>
                              {a.preview_url ? <img src={a.preview_url} alt={a.name} loading="lazy" /> : <span className="media-avatar-ph">🎭</span>}
                              <span>{a.name}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {!avatarVoiceCompatible && <p className="helper media-warn">{t('media.studio.avatarVoiceHint')}</p>}
                  </>
                ) : effectiveAvatarProvider === 'self_hosted' ? (
                  <div className="field">
                    <label htmlFor="media-avatar-photo">{t('media.studio.avatarPhoto')}</label>
                    <input id="media-avatar-photo" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => onAvatarFile(e, setAvatarPhoto)} />
                    <p className="helper">{t('media.studio.avatarPhotoHint')}</p>
                    {!avatarVoiceCompatible && <p className="helper media-warn">{t('media.studio.voice')}: {t('media.studio.noVoice')}</p>}
                    {!heygenConfigured && <p className="helper">{t('media.studio.noAvatars')}</p>}
                  </div>
                ) : (
                  <p className="helper">{t('media.error.notConfigured')}</p>
                )}
              </div>
            )}

            <div className="row" style={{ marginTop: 14 }}>
              <button
                type="submit"
                className="btn primary"
                disabled={generating || !selectedVoice || !script.trim() || (format === 'avatar_video' && !avatarVoiceCompatible)}
              >
                {generating ? t('media.studio.generating') : format === 'voiceover' ? t('media.studio.generateVoice') : t('media.studio.generateAvatar')}
              </button>
              <button type="button" className="btn" onClick={() => void saveDraft()}>{t('media.studio.saveDraft')}</button>
            </div>
          </form>

          <aside className="media-side">
            <div className="panel panelpad">
              <h3>{t('media.studio.recent')}</h3>
              {recentJobs.length === 0 ? (
                <p className="helper">{t('media.studio.noRenders')}</p>
              ) : (
                <div className="media-render-list">
                  {recentJobs.map((j) => (
                    <div key={j.id} className="media-render">
                      <div className="media-render-head">
                        <b>{j.title || t(`media.kind.${j.kind}`)}</b>
                        <span className={`pill media-pill-${j.status}`}>{t(`media.jobStatus.${j.status}`)}</span>
                      </div>
                      <small className="muted">{providerName(j.provider)} · {fmtDateTime(j.created_at)}</small>
                      {j.error && <div className="err">{j.error}</div>}
                      {renderJobOutput(j)}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="panel panelpad">
              <h3>{t('media.studio.drafts')}</h3>
              {projects.length === 0 ? (
                <p className="helper">{t('media.studio.noDrafts')}</p>
              ) : (
                <div className="media-draft-list">
                  {projects.map((p) => (
                    <div key={p.id} className="media-draft">
                      <div className="media-draft-info">
                        <b>{p.title}</b>
                        <small className="muted">{t(`media.kind.${p.format === 'voiceover' ? 'speech' : 'avatar_video'}`)} · {fmtDateTime(p.updated_at)}</small>
                      </div>
                      <div className="media-draft-actions">
                        <button type="button" className="btn sm" onClick={() => loadDraft(p)}>{t('media.studio.load')}</button>
                        <button type="button" className="btn sm" onClick={() => void removeDraft(p.id)}>{t('media.studio.deleteDraft')}</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {tab === 'voices' && (
        <div className="media-voices-grid">
          <div className="panel panelpad">
            <h3>{t('media.cloneTitle')}</h3>
            <p className="helper">{t('media.voicesSub')}</p>
            <form onSubmit={submitClone} className="stack" style={{ marginTop: 10 }}>
              <div className="grid2">
                <div className="field">
                  <label htmlFor="media-voice-name">{t('media.voiceName')}</label>
                  <input id="media-voice-name" value={cloneName} maxLength={80} placeholder={t('media.voiceNamePlaceholder')} onChange={(e) => setCloneName(e.target.value)} />
                </div>
                <div className="field">
                  <div className="media-label-row">
                    <label htmlFor="media-clone-provider">{t('media.cloneProvider')}</label>
                    <Hint title={t('media.engine.hintTitle')} text={engineHow(cloneProvider === 'auto' ? 'auto' : cloneProvider)} align="right">
                      <span className="hint-q" aria-hidden="true">?</span>
                      <span className="hint-link">{t('media.engine.howLink')}</span>
                    </Hint>
                  </div>
                  <select id="media-clone-provider" value={cloneProvider} onChange={(e) => setCloneProvider(e.target.value)}>
                    <option value="auto">{t('media.cloneAuto')}</option>
                    {cloneEngines.map((e) => (
                      <option key={e.key} value={e.key}>{engineLabel(e)}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="media-voice-desc">{t('media.voiceDesc')}</label>
                <input id="media-voice-desc" value={cloneDesc} maxLength={300} placeholder={t('media.voiceDescPh')} onChange={(e) => setCloneDesc(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="media-voice-sample">{t('media.sample')}</label>
                <input id="media-voice-sample" type="file" accept="audio/*" onChange={onSampleFile} />
                <p className="helper" style={{ marginTop: 4 }}>{t('media.sampleHint')}</p>
              </div>
              <label className="check media-check">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span>{t('media.consent')}</span>
              </label>
              <div className="row">
                <button type="submit" className="btn primary sm" disabled={cloning || !sampleFile || !cloneName.trim() || !consent}>
                  {cloning ? t('media.cloning') : t('media.cloneBtn')}
                </button>
              </div>
            </form>

            <div className="section-title">{t('media.myVoices')}</div>
            {voices.length === 0 ? (
              <p className="helper">{t('media.noVoices')}</p>
            ) : (
              <ul className="media-voice-list">
                {voices.map((v) => (
                  <li key={v.id}>
                    <div>
                      <b>{v.name}</b>{' '}
                      <span className="pill">{providerName(v.provider)}</span>{' '}
                      <span className={`pill media-pill-${v.status}`}>{t(`media.voiceStatus.${v.status}`)}</span>
                      <div className="muted" style={{ fontSize: 11.5 }}>{fmtDateTime(v.created_at)}</div>
                      {v.error && <div className="err" style={{ fontSize: 12 }}>{v.error}</div>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="panel panelpad">
            <div className="media-card-head">
              <div>
                <h3>{t('media.libraryTitle')}</h3>
                <p className="helper">{t('media.librarySub')}</p>
              </div>
              <button type="button" className="btn sm" onClick={() => void loadCatalog()} disabled={catalogLoading}>
                {catalogLoading ? t('common.loading') : t('media.libraryRefresh')}
              </button>
            </div>
            {catalogError && <div className="form-error" style={{ marginTop: 8 }}>{catalogError}</div>}
            {!catalog?.elevenlabs.configured && !catalog?.heygen.configured && (
              <p className="helper" style={{ marginTop: 8 }}>{t('media.libraryNotConfigured')}</p>
            )}
            {catalog?.elevenlabs.error && <div className="form-error" style={{ marginTop: 8 }}>ElevenLabs: {catalog.elevenlabs.error}</div>}
            {catalog?.heygen.error && <div className="form-error" style={{ marginTop: 8 }}>HeyGen: {catalog.heygen.error}</div>}

            {catalog?.elevenlabs.configured && (
              <>
                <div className="section-title">{t('media.libraryEleven')}</div>
                {catalog.elevenlabs.voices.length === 0 ? <p className="helper">{t('media.libraryEmpty')}</p> : (
                  <div className="media-catalog-list">
                    {catalog.elevenlabs.voices.map((v) => {
                      const added = importedKeys.has(`elevenlabs:${v.id}`);
                      return (
                        <div key={v.id} className="media-catalog-row">
                          <div>
                            <b>{v.name}</b>
                            <small className="muted">{[v.language, v.gender].filter(Boolean).join(' · ')}</small>
                            {v.preview_url && <audio controls preload="none" src={v.preview_url} />}
                          </div>
                          <button type="button" className="btn sm" disabled={added || importingId === `elevenlabs:${v.id}`} onClick={() => void addCatalogVoice('elevenlabs', v)}>
                            {added ? t('media.libraryAdded') : t('media.libraryAdd')}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {catalog?.heygen.configured && (
              <>
                <div className="section-title">{t('media.libraryHeygenVoices')}</div>
                {catalog.heygen.voices.length === 0 ? <p className="helper">{t('media.libraryEmpty')}</p> : (
                  <div className="media-catalog-list">
                    {catalog.heygen.voices.map((v) => {
                      const added = importedKeys.has(`heygen:${v.id}`);
                      return (
                        <div key={v.id} className="media-catalog-row">
                          <div>
                            <b>{v.name}</b>
                            <small className="muted">{[v.language, v.gender].filter(Boolean).join(' · ')}</small>
                            {v.preview_url && <audio controls preload="none" src={v.preview_url} />}
                          </div>
                          <button type="button" className="btn sm" disabled={added || importingId === `heygen:${v.id}`} onClick={() => void addCatalogVoice('heygen', v)}>
                            {added ? t('media.libraryAdded') : t('media.libraryAdd')}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="section-title">{t('media.photoTitle')}</div>
                <p className="helper">{t('media.photoSub')}</p>
                <form onSubmit={submitPhotoAvatar} className="stack" style={{ marginTop: 8 }}>
                  <div className="grid2">
                    <div className="field">
                      <label htmlFor="media-photo-name">{t('media.photoName')}</label>
                      <input id="media-photo-name" value={photoName} maxLength={80} placeholder={t('media.photoNamePh')} onChange={(e) => setPhotoName(e.target.value)} />
                    </div>
                    <div className="field">
                      <label htmlFor="media-photo-file">{t('media.avatarImage')}</label>
                      <input id="media-photo-file" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => onAvatarFile(e, setPhotoFile)} />
                      <p className="helper">{t('media.avatarImageHint')}</p>
                    </div>
                  </div>
                  {catalog.saved_avatars.length > 0 && (
                    <div className="media-saved-avatars">
                      {catalog.saved_avatars.map((a) => (
                        <span key={a.id} className="pill">🎭 {a.name}</span>
                      ))}
                    </div>
                  )}
                  <div className="row">
                    <button type="submit" className="btn primary sm" disabled={photoBusy || !photoFile || !photoName.trim()}>
                      {photoBusy ? t('media.photoBusy') : t('media.photoBtn')}
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        </div>
      )}

      {tab === 'jobs' && (
        <div className="panel">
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
                        <b style={{ fontSize: 13 }}>{j.title || t(`media.kind.${j.kind}`)}</b>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {t(`media.kind.${j.kind}`)}{j.voice_name ? ` · ${j.voice_name}` : ''}{j.input_text ? ` · ${j.input_text}` : ''}
                        </div>
                        {j.error && <div className="err" style={{ fontSize: 12 }}>{j.error}</div>}
                      </td>
                      <td>
                        <span className={`pill media-pill-${j.status}`}>{t(`media.jobStatus.${j.status}`)}</span>
                        <div className="muted" style={{ fontSize: 11.5 }}>{providerName(j.provider)}</div>
                      </td>
                      <td><small className="muted">{fmtDateTime(j.created_at)}</small></td>
                      <td>{renderJobOutput(j)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
