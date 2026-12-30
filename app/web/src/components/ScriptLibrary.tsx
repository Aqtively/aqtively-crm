import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, ApiError, type LeadScript } from '../api';
import { MAX_SCRIPT_FILE_BYTES, SCRIPT_ACCEPT, readScriptFile } from '../scriptFile';
import { useI18n } from '../i18nContext';

// Team call script library, shown in Settings. Owners and admins add scripts by
// typing, pasting, or uploading a .txt, .md, .csv or .docx file, then rename,
// view or delete them. Each contact picks scripts from this library.
export function ScriptLibrary() {
  const { t } = useI18n();
  const [scripts, setScripts] = useState<LeadScript[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [text, setText] = useState('');
  const [sourceFile, setSourceFile] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    api
      .scripts()
      .then((r) => setScripts(r.scripts))
      .catch(() => setError(t('scripts.error')))
      .finally(() => setLoading(false));
  }, [t]);

  const defaultName = useMemo(() => {
    let max = scripts.length;
    for (const s of scripts) {
      const m = /^Script\s+(\d+)$/i.exec(s.name.trim());
      if (m) max = Math.max(max, Number(m[1]));
    }
    return t('scripts.defaultName').replace('{n}', String(max + 1));
  }, [scripts, t]);

  function errorText(err: unknown): string {
    if (err instanceof ApiError && err.status === 403) return t('scripts.adminOnly');
    return t('scripts.error');
  }

  function startAdd() {
    setError(null);
    setNotice(null);
    setName(defaultName);
    setNameTouched(false);
    setText('');
    setSourceFile(null);
    setAdding(true);
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (fileRef.current) fileRef.current.value = '';
    if (!f) return;
    setError(null);
    setNotice(null);
    if (f.size > MAX_SCRIPT_FILE_BYTES) {
      setError(t('scripts.tooBig'));
      return;
    }
    try {
      const content = await readScriptFile(f);
      if (!content.trim()) {
        setError(t('scripts.fileError'));
        return;
      }
      setText(content);
      setSourceFile(f.name);
      if (!nameTouched) setName(f.name.replace(/\.[^.]+$/, ''));
      setNotice(t('scripts.loadedFile'));
    } catch (err) {
      setError((err as Error).message === 'unsupported' ? t('scripts.fileUnsupported') : t('scripts.fileError'));
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    if (!text.trim()) {
      setError(t('scripts.errorText'));
      return;
    }
    setBusy(true);
    try {
      const res = await api.createScript({
        name: name.trim() || defaultName,
        text,
        source_filename: sourceFile,
      });
      setScripts((list) => [...list, res.script]);
      setAdding(false);
      setName('');
      setText('');
      setSourceFile(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveRename(id: string) {
    const value = renameValue.trim();
    if (!value) {
      setError(t('scripts.error'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.renameScript(id, value);
      setScripts((list) => list.map((s) => (s.id === id ? res.script : s)));
      setRenameId(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!window.confirm(t('scripts.deleteConfirm'))) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteScript(id);
      setScripts((list) => list.filter((s) => s.id !== id));
      if (openId === id) setOpenId(null);
      if (renameId === id) setRenameId(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="scriptlib">
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <p className="savedmsg">{notice}</p>}
      {loading ? (
        <p className="helper">{t('scripts.saving')}</p>
      ) : scripts.length === 0 && !adding ? (
        <p className="helper">{t('scripts.libraryEmpty')}</p>
      ) : (
        scripts.length > 0 && (
          <div className="scriptlist">
            {scripts.map((s) => (
              <div key={s.id} className="scriptitem">
                {renameId === s.id ? (
                  <form
                    className="scriptrename"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void saveRename(s.id);
                    }}
                  >
                    <input
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      maxLength={120}
                      autoFocus
                      aria-label={t('scripts.name')}
                    />
                    <button type="submit" className="btn primary sm" disabled={busy}>{t('scripts.saveName')}</button>
                    <button type="button" className="btn sm" onClick={() => setRenameId(null)} disabled={busy}>
                      {t('contact.cancel')}
                    </button>
                  </form>
                ) : (
                  <div className="scripthead">
                    <button
                      type="button"
                      className="scriptname"
                      onClick={() => setOpenId(openId === s.id ? null : s.id)}
                      aria-expanded={openId === s.id}
                    >
                      {openId === s.id ? '▾' : '▸'} {s.name}
                    </button>
                    <div className="scripttools">
                      <button
                        type="button"
                        className="linkbtn"
                        onClick={() => {
                          setError(null);
                          setRenameId(s.id);
                          setRenameValue(s.name);
                        }}
                      >
                        {t('scripts.rename')}
                      </button>
                      <button type="button" className="linkbtn dangerlink" onClick={() => void remove(s.id)}>
                        {t('scripts.delete')}
                      </button>
                    </div>
                  </div>
                )}
                {openId === s.id && renameId !== s.id && <pre className="scripttext">{s.text}</pre>}
                {s.source_filename && (
                  <small className="scriptsrc">{t('scripts.fileLabel')}: {s.source_filename}</small>
                )}
              </div>
            ))}
          </div>
        )
      )}
      {!adding ? (
        <div>
          <button type="button" className="btn amber sm" onClick={startAdd}>
            + {t('scripts.add')}
          </button>
        </div>
      ) : (
        <form className="scriptform" onSubmit={save}>
          <div className="field">
            <span>{t('scripts.name')}</span>
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameTouched(true);
              }}
              maxLength={120}
              placeholder={defaultName}
            />
          </div>
          <div className="field">
            <span>{t('scripts.text')}</span>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={8}
              placeholder={t('scripts.textPh')}
            />
          </div>
          <label className="import-file scriptupload">
            <span className="btn sm">{t('scripts.upload')}</span>
            <input ref={fileRef} type="file" accept={SCRIPT_ACCEPT} onChange={onFile} />
          </label>
          <div className="scriptactions">
            <button type="submit" className="btn primary sm" disabled={busy || !text.trim()}>
              {busy ? t('scripts.saving') : t('scripts.save')}
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setAdding(false);
                setError(null);
                setNotice(null);
              }}
              disabled={busy}
            >
              {t('contact.cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
