import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, ApiError, type ImportLeadsResult } from '../api';
import { useI18n } from '../i18nContext';

const SOURCE_KEYS = ['website_main', 'meta_lead_ads', 'referral', 'vendor_a', 'manual', 'other'];
const MAX_FILE_BYTES = 1.5 * 1024 * 1024;
const KNOWN_ERRORS = ['empty_file', 'missing_columns', 'too_many_rows', 'validation_error'];
const KNOWN_CODES = [
  'duplicate', 'names_required', 'contact_required', 'invalid_email', 'invalid_phone',
  'invalid_state', 'company_required', 'invalid_row', 'unknown_source',
];

export function ImportLeadsModal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const { t } = useI18n();
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [source, setSource] = useState('manual');
  const [language, setLanguage] = useState<'en' | 'es'>('en');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportLeadsResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setCsv('');
    setFileName('');
    setSource('manual');
    setLanguage('en');
    setBusy(false);
    setError(null);
    setResult(null);
  }, [open]);

  if (!open) return null;

  async function readFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setResult(null);
    if (file.size > MAX_FILE_BYTES) {
      setFileName(file.name);
      setCsv('');
      setError(t('import.fileTooBig'));
      return;
    }
    try {
      const text = await file.text();
      setFileName(file.name);
      setCsv(text);
    } catch {
      setError(t('import.fileTooBig'));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!csv.trim()) {
      setError(t('import.empty'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.importLeads(csv, source, language);
      setResult(res);
      if (res.imported > 0) onImported();
    } catch (err) {
      if (err instanceof ApiError && KNOWN_ERRORS.includes(err.code)) setError(t(`import.error.${err.code}`));
      else setError(t('import.error.generic'));
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setCsv('');
    setFileName('');
    setResult(null);
    setError(null);
  }

  const problems = result?.results.filter((r) => r.status !== 'imported') ?? [];

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={t('import.title')}>
      <div className="modal">
        <div className="modal-head">
          <h2>{t('import.title')}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('import.close')}>
            ×
          </button>
        </div>
        <form onSubmit={submit}>
          <div className="modal-body">
            {!result && (
              <>
                <p className="helper" style={{ marginBottom: 10 }}>{t('import.intro')}</p>
                {error && <div className="form-error" role="alert">{error}</div>}
                <div className="field">
                  <span>{t('import.file')}</span>
                  <label className="btn sm import-file">
                    {t('import.chooseFile')}
                    <input type="file" accept=".csv,text/csv,text/plain" onChange={readFile} />
                  </label>
                  {fileName && <small className="muted"> {fileName}</small>}
                </div>
                <div className="field">
                  <span>{t('import.orPaste')}</span>
                  <textarea
                    rows={6}
                    value={csv}
                    onChange={(e) => setCsv(e.target.value)}
                    placeholder={'First Name,Last Name,Email,Phone,Address,City,State,ZIP\nMaria,Lopez,maria@example.com,(813) 555-0142,120 Oak Street,Tampa,FL,33602'}
                  />
                </div>
                <div className="field">
                  <span>{t('import.source')}</span>
                  <select value={source} onChange={(e) => setSource(e.target.value)}>
                    {SOURCE_KEYS.map((k) => (
                      <option key={k} value={k}>
                        {t(`source.${k}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <span>{t('import.language')}</span>
                  <select
                    value={language}
                    aria-label={t('import.language')}
                    onChange={(e) => setLanguage(e.target.value as 'en' | 'es')}
                  >
                    <option value="en">{t('language.en')}</option>
                    <option value="es">{t('language.es')}</option>
                  </select>
                  <p className="helper" style={{ marginTop: 6 }}>{t('import.languageHint')}</p>
                </div>
                <p className="helper" style={{ marginBottom: 6 }}>{t('import.columns')}</p>
                <p className="helper">{t('import.notes')}</p>
              </>
            )}
            {result && (
              <>
                <div className="import-summary">
                  <b>{t('import.done')}</b>
                  <span>
                    {t('import.summary')
                      .replace('{imported}', String(result.imported))
                      .replace('{skipped}', String(result.skipped))
                      .replace('{failed}', String(result.failed))}
                  </span>
                </div>
                {problems.length > 0 && (
                  <div className="import-problems">
                    {problems.map((p) => (
                      <div key={`${p.row}-${p.name}`} className="import-problem">
                        <span className="ip-row">{t('import.row').replace('{row}', String(p.row))}</span>
                        <b>{p.name}</b>
                        <span className={`ip-status ${p.status}`}>
                          {p.status === 'skipped' ? t('import.skipped') : t('import.failed')}
                        </span>
                        <span className="ip-reason">
                          {p.code && KNOWN_CODES.includes(p.code) ? t(`import.code.${p.code}`) : t('import.code.invalid_row')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="modal-foot">
            {!result ? (
              <>
                <button type="button" className="btn" onClick={onClose} disabled={busy}>
                  {t('import.close')}
                </button>
                <button type="submit" className="btn primary" disabled={busy || !csv.trim()}>
                  {busy ? t('import.importing') : t('import.submit')}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn" onClick={reset}>
                  {t('import.another')}
                </button>
                <button type="button" className="btn primary" onClick={onClose}>
                  {t('import.close')}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
