import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { useI18n } from '../i18nContext';

const SOURCE_KEYS = ['website_main', 'meta_lead_ads', 'referral', 'vendor_a', 'manual', 'other'];
const KNOWN_ERRORS = ['contact_required', 'invalid_phone', 'invalid_email', 'invalid_state', 'unknown_source'];

function fieldErrorKey(code: string): string {
  return KNOWN_ERRORS.includes(code) ? `new.error.${code}` : 'new.error.generic';
}

export function NewLeadModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (leadId: string) => void;
}) {
  const { t, lang } = useI18n();
  const [states, setStates] = useState<{ code: string; name: string }[]>([]);
  const [products, setProducts] = useState<string[]>([]);
  const [contactType, setContactType] = useState<'residential' | 'business'>('residential');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneType, setPhoneType] = useState<'mobile' | 'home' | 'work'>('mobile');
  const [email, setEmail] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [zip, setZip] = useState('');
  const [dnc, setDnc] = useState(false);
  const [product, setProduct] = useState('');
  const [leadLanguage, setLeadLanguage] = useState<'en' | 'es'>('en');
  const [source, setSource] = useState('manual');
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    api
      .meta()
      .then((m) => {
        setStates(m.states);
        setProducts(m.products);
      })
      .catch(() => {});
  }, [open]);

  if (!open) return null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!firstName.trim() || !lastName.trim() || (!phone.trim() && !email.trim())) {
      setError(t('new.required'));
      return;
    }
    if (contactType === 'business' && !companyName.trim()) {
      setError(t('contact.companyRequired'));
      return;
    }
    setBusy(true);
    try {
      const consentText = lang === 'es' ? t('new.consentTextEs') : t('new.consentText');
      const payload: Record<string, unknown> = {
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        phone: phone.trim() || null,
        email: email.trim() || null,
        contact_type: contactType,
        company_name: contactType === 'business' ? companyName.trim() : null,
        job_title: contactType === 'business' ? jobTitle.trim() || null : null,
        address_line1: addressLine.trim() || null,
        city: city.trim() || null,
        state: state || null,
        zip: zip.trim() || null,
        phone_type: phoneType,
        dnc,
        product_interest: product || null,
        language: leadLanguage,
        source_key: source,
        attribution: { campaign_key: 'manual-entry' },
        metadata: { entered_by: 'owner', entry_language: lang },
      };
      if (consent) {
        payload.consent = [
          { channel: 'call', purpose: 'marketing', status: 'granted', text: consentText, source: 'manual_entry' },
          { channel: 'sms', purpose: 'marketing', status: 'granted', text: consentText, source: 'manual_entry' },
        ];
      }
      const res = await api.createLead(payload);
      setContactType('residential');
      setFirstName('');
      setLastName('');
      setPhone('');
      setPhoneType('mobile');
      setEmail('');
      setCompanyName('');
      setJobTitle('');
      setAddressLine('');
      setCity('');
      setState('');
      setZip('');
      setDnc(false);
      setProduct('');
      setLeadLanguage('en');
      setSource('manual');
      setConsent(false);
      onCreated(res.lead_id);
    } catch (err) {
      if (err instanceof ApiError) setError(t(fieldErrorKey(err.code)));
      else setError(t('new.error.generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={t('new.title')}>
      <div className="modal">
        <div className="modal-head">
          <h2>{t('new.title')}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('new.cancel')}>
            ×
          </button>
        </div>
        <form onSubmit={submit}>
          <div className="modal-body">
            {error && <div className="form-error" role="alert">{error}</div>}
            <div className="grid2">
              <div className="field">
                <label htmlFor="nl-first">{t('new.firstName')} *</label>
                <input id="nl-first" value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="nl-last">{t('new.lastName')} *</label>
                <input id="nl-last" value={lastName} onChange={(e) => setLastName(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="nl-phone">{t('new.phone')}</label>
                <input id="nl-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(813) 555-0100" />
              </div>
              <div className="field">
                <label htmlFor="nl-phone-type">{t('contact.phoneType')}</label>
                <select id="nl-phone-type" value={phoneType} onChange={(e) => setPhoneType(e.target.value as 'mobile' | 'home' | 'work')}>
                  <option value="mobile">{t('contact.mobile')}</option>
                  <option value="home">{t('contact.home')}</option>
                  <option value="work">{t('contact.work')}</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="nl-email">{t('new.email')}</label>
                <input id="nl-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="nl-type">{t('contact.type')}</label>
                <select id="nl-type" value={contactType} onChange={(e) => setContactType(e.target.value as 'residential' | 'business')}>
                  <option value="residential">{t('contact.residential')}</option>
                  <option value="business">{t('contact.business')}</option>
                </select>
              </div>
              {contactType === 'business' && (
                <>
                  <div className="field">
                    <label htmlFor="nl-company">{t('contact.company')} *</label>
                    <input id="nl-company" value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder={t('contact.companyPh')} required />
                  </div>
                  <div className="field">
                    <label htmlFor="nl-job">{t('contact.jobTitle')}</label>
                    <input id="nl-job" value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder={t('contact.jobTitlePh')} />
                  </div>
                </>
              )}
            </div>
            <div className="field">
              <label htmlFor="nl-address">
                {contactType === 'business' ? t('contact.companyAddress') : t('contact.homeAddress')}
              </label>
              <input id="nl-address" value={addressLine} onChange={(e) => setAddressLine(e.target.value)} placeholder={t('contact.addressPh')} />
            </div>
            <div className="grid2">
              <div className="field">
                <label htmlFor="nl-city">{t('new.city')}</label>
                <input id="nl-city" value={city} onChange={(e) => setCity(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="nl-state">{t('new.state')}</label>
                <select id="nl-state" value={state} onChange={(e) => setState(e.target.value)}>
                  <option value="">{t('new.stateSelect')}</option>
                  {states.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="nl-zip">{t('new.zip')}</label>
                <input id="nl-zip" value={zip} onChange={(e) => setZip(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="nl-product">{t('new.product')}</label>
                <select id="nl-product" value={product} onChange={(e) => setProduct(e.target.value)}>
                  <option value="">{t('new.productSelect')}</option>
                  {products.map((p) => (
                    <option key={p} value={p}>
                      {t(`product.${p}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="nl-source">{t('new.source')}</label>
                <select id="nl-source" value={source} onChange={(e) => setSource(e.target.value)}>
                  {SOURCE_KEYS.map((k) => (
                    <option key={k} value={k}>
                      {t(`source.${k}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="nl-language">{t('detail.callLanguage')}</label>
                <select
                  id="nl-language"
                  value={leadLanguage}
                  onChange={(e) => setLeadLanguage(e.target.value as 'en' | 'es')}
                >
                  <option value="en">{t('language.en')}</option>
                  <option value="es">{t('language.es')}</option>
                </select>
              </div>
            </div>
            <label className="check">
              <input type="checkbox" checked={dnc} onChange={(e) => setDnc(e.target.checked)} />
              <span>
                {t('contact.dnc')}
                <small>{t('contact.dncNote')}</small>
              </span>
            </label>
            <label className="check">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              <span>
                {t('new.consent')}
                <small>{t('new.consentNote')}</small>
              </span>
            </label>
          </div>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              {t('new.cancel')}
            </button>
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? t('new.creating') : t('new.create')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
