import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, type DashboardResponse, type LeadContactPayload, type LeadDetailResponse, type LeadListItem } from '../api';
import { useI18n } from '../i18nContext';
import { NewLeadModal } from '../components/NewLeadModal';

const TABS = ['all', 'new', 'hot', 'followup', 'appointment'] as const;

function avatarClass(id: string): string {
  let sum = 0;
  for (let i = 0; i < id.length; i += 1) sum += id.charCodeAt(i);
  return `a${(sum % 5) + 1}`;
}

function initialsOf(first: string, last: string): string {
  return `${first[0] ?? ''}${last[0] ?? ''}`.toUpperCase();
}

function stageBadge(status: string): string {
  if (status === 'new') return 'b-new';
  if (status === 'contacted') return 'b-contact';
  if (status === 'appointment_scheduled' || status === 'appointment_completed') return 'b-appt';
  if (['approved', 'issued', 'paid'].includes(status)) return 'b-issued';
  if (['contact_attempted', 'nurture', 'needs_analysis', 'presentation'].includes(status)) return 'b-nurture';
  if (status === 'lost') return 'b-lost';
  return 'b-contact';
}

function scoreColor(score: number): string {
  if (score >= 75) return '#e0574a';
  if (score >= 60) return '#e59a1d';
  return '#2f9e6e';
}

export function LeadsPage({ query }: { query: string }) {
  const { t, lang } = useI18n();
  const [leads, setLeads] = useState<LeadListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<string>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<LeadDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [dash, setDash] = useState<DashboardResponse | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [note, setNote] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement | null>(null);

  const locale = lang === 'es' ? 'es-US' : 'en-US';
  const fmtDate = (iso: string | null) =>
    iso ? new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(new Date(iso)) : '';
  const fmtDateTime = (iso: string | null) =>
    iso
      ? new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(
          new Date(iso),
        )
      : '';
  const fmtTime = (iso: string | null) =>
    iso ? new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : '';

  // List + cards
  useEffect(() => {
    let cancel = false;
    setLoading(true);
    api
      .leads({ tab, q: query })
      .then((r) => {
        if (cancel) return;
        setLeads(r.leads);
        setError(false);
        setSelectedId((prev) => (prev && r.leads.some((l) => l.id === prev) ? prev : (r.leads[0]?.id ?? null)));
      })
      .catch(() => {
        if (!cancel) setError(true);
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [tab, query, refresh]);

  useEffect(() => {
    let cancel = false;
    api
      .dashboard()
      .then((d) => {
        if (!cancel) setDash(d);
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [refresh]);

  // Detail
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancel = false;
    setDetailLoading(true);
    api
      .leadDetail(selectedId)
      .then((d) => {
        if (!cancel) {
          setDetail(d);
          setNoteError(false);
        }
      })
      .catch(() => {
        if (!cancel) setDetail(null);
      })
      .finally(() => {
        if (!cancel) setDetailLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [selectedId, refresh]);

  const productLabel = (key: string | null) => (key ? t(`product.${key}`) : '—');
  const sourceLabel = (key: string, fallback: string) => {
    const translated = t(`source.${key}`);
    return translated === `source.${key}` ? fallback : translated;
  };
  const nextStepText = (l: LeadListItem) => {
    if (l.next_step_label) return l.next_step_label;
    if (l.status === 'new' && !l.last_contacted_at) return t('leads.uncontacted');
    return t('leads.noNextStep');
  };

  const cards = useMemo(
    () => [
      { k: t('leads.card.total'), v: dash?.cards.total, d: t('leads.card.totalSub') },
      { k: t('leads.card.newToday'), v: dash?.cards.new_today, d: t('leads.card.newTodaySub') },
      { k: t('leads.card.notContacted'), v: dash?.cards.not_contacted, d: t('leads.card.notContactedSub') },
      { k: t('leads.card.appointments'), v: dash?.cards.appointments, d: t('leads.card.appointmentsSub') },
    ],
    [dash, t],
  );

  async function saveNote(e: FormEvent) {
    e.preventDefault();
    if (!selectedId || !note.trim()) return;
    setNoteBusy(true);
    setNoteError(false);
    try {
      await api.addNote(selectedId, note.trim());
      setNote('');
      setRefresh((r) => r + 1);
    } catch {
      setNoteError(true);
    } finally {
      setNoteBusy(false);
    }
  }

  const lead = detail?.lead;
  const firstAttr = detail?.attributions?.[0];

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('leads.title')}</h1>
          <p>{t('leads.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" disabled title={t('leads.laterTitle')}>
            {t('leads.importCsv')}
          </button>
          <button type="button" className="btn primary" onClick={() => setModalOpen(true)}>
            + {t('leads.new')}
          </button>
        </div>
      </div>

      <div className="cards">
        {cards.map((c) => (
          <div className="card" key={c.k}>
            <div className="k">{c.k}</div>
            <div className="v">{c.v ?? '–'}</div>
            <div className="d">{c.d}</div>
          </div>
        ))}
      </div>

      <div className="leads">
        <div className="panel">
          <div className="tabs">
            {TABS.map((tb) => (
              <button
                key={tb}
                type="button"
                className={`tab${tab === tb ? ' on' : ''}`}
                onClick={() => setTab(tb)}
              >
                {t(`leads.tabs.${tb}`)}
              </button>
            ))}
            <span style={{ marginLeft: 'auto', color: 'var(--muted)', fontSize: 11.5 }}>{t('leads.sorted')}</span>
          </div>

          {error ? (
            <div className="errorbox">{t('leads.loadError')}</div>
          ) : loading ? (
            <div className="state-box">{t('leads.loading')}</div>
          ) : leads.length === 0 ? (
            <div className="state-box">
              <b>{tab === 'all' && !query.trim() ? t('leads.emptyTitle') : t('leads.emptyFiltered')}</b>
              {tab === 'all' && !query.trim() && <span>{t('leads.emptyBody')}</span>}
            </div>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('leads.table.prospect')}</th>
                    <th>{t('leads.table.source')}</th>
                    <th>{t('leads.table.interest')}</th>
                    <th>{t('leads.table.stage')}</th>
                    <th>{t('leads.table.score')}</th>
                    <th>{t('leads.table.nextStep')}</th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map((l) => (
                    <tr
                      key={l.id}
                      className={`row${selectedId === l.id ? ' sel' : ''}`}
                      onClick={() => setSelectedId(l.id)}
                    >
                      <td>
                        <div className="who">
                          <div className={`ava ${avatarClass(l.person_id)}`}>{initialsOf(l.first_name, l.last_name)}</div>
                          <div>
                            <b>{l.first_name} {l.last_name}</b>
                            <span>
                              {[l.city, l.state].filter(Boolean).join(', ') || l.email || l.phone_e164 || '—'}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td>
                        {sourceLabel(l.source_key, l.source_label)}
                        <br />
                        <small className="muted">{fmtDate(l.first_seen_at)}</small>
                      </td>
                      <td>{productLabel(l.product_interest)}</td>
                      <td>
                        <span className={`badge ${stageBadge(l.status)}`}>{t(`stage.${l.status}`)}</span>
                        {l.do_not_contact && (
                          <span className="badge b-hot" style={{ marginLeft: 5 }}>{t('detail.dnc')}</span>
                        )}
                      </td>
                      <td>
                        <span className="score">
                          <span className="sdot" style={{ background: scoreColor(l.score) }} />
                          {l.score}
                        </span>
                      </td>
                      <td>
                        {nextStepText(l)}
                        {l.next_step_at ? <div className="muted" style={{ fontSize: 11 }}>{fmtTime(l.next_step_at)}</div> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <aside className="panel detail">
          {!lead ? (
            <div className="state-box">
              <b>{detailLoading ? t('detail.loading') : t('detail.selectLead')}</b>
            </div>
          ) : (
            <>
              <div className="dhead">
                <div className={`ava ${avatarClass(lead.person_id)}`}>
                  {initialsOf(lead.first_name, lead.last_name)}
                </div>
                <div style={{ minWidth: 0 }}>
                  <h2>{lead.first_name} {lead.last_name}</h2>
                  <p>
                    {[lead.city, lead.state].filter(Boolean).join(', ')}
                    {lead.product_interest ? ` · ${productLabel(lead.product_interest)}` : ''}
                  </p>
                </div>
                <span className="score" style={{ marginLeft: 'auto' }}>
                  <span className="sdot" style={{ background: scoreColor(lead.score) }} />
                  {lead.score}
                </span>
              </div>

              <div className="actions">
                <button type="button" className="btn amber" disabled title={t('detail.phase2Title')}>{t('detail.call')}</button>
                <button type="button" className="btn" disabled title={t('detail.phase2Title')}>{t('detail.text')}</button>
                <button type="button" className="btn" disabled title={t('detail.phase2Title')}>{t('detail.emailBtn')}</button>
                <button type="button" className="btn" onClick={() => noteRef.current?.focus()}>{t('detail.note')}</button>
              </div>

              <div className="sec">
                <h3>{t('detail.contact')}</h3>
                <dl className="kv">
                  <dt>{t('detail.phone')}</dt>
                  <dd>{lead.phone_e164 ?? <span className="muted">{t('leads.noPhone')}</span>}</dd>
                  <dt>{t('detail.email')}</dt>
                  <dd>{lead.email ?? <span className="muted">{t('leads.noEmail')}</span>}</dd>
                  <dt>{t('detail.stage')}</dt>
                  <dd><span className={`badge ${stageBadge(lead.status)}`}>{t(`stage.${lead.status}`)}</span></dd>
                  <dt>{t('detail.nextStep')}</dt>
                  <dd>
                    {lead.next_step_label ?? t('leads.noNextStep')}
                    {lead.next_step_at ? <div className="muted" style={{ fontWeight: 400 }}>{fmtDateTime(lead.next_step_at)}</div> : null}
                  </dd>
                  {lead.owner_name && (
                    <>
                      <dt>{t('detail.owner')}</dt>
                      <dd>{lead.owner_name}</dd>
                    </>
                  )}
                  <dt>{t('contact.type')}</dt>
                  <dd>{t(`contact.${lead.contact_type === 'business' ? 'business' : 'residential'}`)}</dd>
                  {detail?.company && (
                    <>
                      <dt>{t('contact.company')}</dt>
                      <dd>{detail.company.name}{lead.job_title ? ` · ${lead.job_title}` : ''}</dd>
                    </>
                  )}
                  {(detail?.household?.address_line1 || detail?.company?.address_line1) && (
                    <>
                      <dt>{t('contact.address')}</dt>
                      <dd>
                        {[detail?.household?.address_line1 ?? detail?.company?.address_line1, detail?.household?.city ?? detail?.company?.city, detail?.household?.state ?? detail?.company?.state, detail?.household?.zip ?? detail?.company?.zip]
                          .filter(Boolean)
                          .join(', ')}
                      </dd>
                    </>
                  )}
                  <dt>{t('contact.phoneType')}</dt>
                  <dd>{t(`contact.${lead.phone_type === 'home' ? 'home' : lead.phone_type === 'work' ? 'work' : 'mobile'}`)}</dd>
                  {lead.dnc && (
                    <>
                      <dt>{t('contact.dnc')}</dt>
                      <dd><span className="badge b-cancelled">{t('contact.dncOn')}</span></dd>
                    </>
                  )}
                </dl>
                <ContactEditor
                  key={lead.id}
                  detail={detail}
                  onSaved={() => setRefresh((r) => r + 1)}
                />
              </div>

              <div className="sec">
                <h3>{t('detail.sourceLocked')}</h3>
                <div className="src">
                  <b>{sourceLabel(lead.source_key, lead.source_label)}</b>
                  {firstAttr && <span className="seed">{fmtDateTime(firstAttr.occurred_at)}</span>}
                </div>
                {firstAttr?.utm_source && (
                  <div className="src"><span>{t('detail.utm_source')}</span><b>{firstAttr.utm_source}</b></div>
                )}
                {firstAttr?.utm_medium && (
                  <div className="src"><span>{t('detail.utm_medium')}</span><b>{firstAttr.utm_medium}</b></div>
                )}
                {firstAttr?.utm_campaign && (
                  <div className="src"><span>{t('detail.utm_campaign')}</span><b>{firstAttr.utm_campaign}</b></div>
                )}
                {firstAttr?.referrer && (
                  <div className="src"><span>{t('detail.referrer')}</span><b>{firstAttr.referrer}</b></div>
                )}
                {firstAttr?.landing_page_url && (
                  <div className="src"><span>{t('detail.landingPage')}</span><b>{firstAttr.landing_page_url}</b></div>
                )}
              </div>

              <div className="sec">
                <h3>{t('detail.consent')}</h3>
                {!detail?.consents?.length ? (
                  <div className="muted" style={{ fontSize: 12.5 }}>{t('detail.consentNone')}</div>
                ) : (
                  detail.consents.map((c) => (
                    <div key={c.id} className={`consent-item${c.status === 'revoked' ? ' revoked' : ''}`}>
                      <b>
                        {c.status === 'granted' ? `✓ ${t('detail.consentGranted')}` : t('detail.consentRevoked')} ·{' '}
                        {t(`detail.channel.${c.channel}`)} · {t(`detail.purpose.${c.purpose}`)}
                      </b>
                      <small>“{c.consent_text}”</small>
                      <small>{fmtDateTime(c.granted_at)}</small>
                    </div>
                  ))
                )}
              </div>

              {detail?.bookings && detail.bookings.length > 0 && (
                <div className="sec">
                  <h3>{t('detail.bookings')}</h3>
                  {detail.bookings.map((b) => (
                    <div className="src" key={b.id}>
                      <b>{b.event_title ?? b.provider}</b>
                      <span className="seed">{fmtDateTime(b.start_time)}</span>
                      <span className={`status-badge ${b.status === 'cancelled' ? 'sb-cancelled' : b.status === 'completed' ? 'sb-completed' : b.status === 'rescheduled' ? 'sb-rescheduled' : 'sb-booked'}`}>
                        {t(`bookings.status.${b.status}`)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="sec">
                <h3>{t('detail.timeline')}</h3>
                <div className="tl">
                  {detail?.activities?.map((a) => (
                    <div key={a.id} className={`tlitem ${a.type}`}>
                      <b>{t(`activity.${a.type}`)}</b>
                      {a.body && <p className="body">{a.body}</p>}
                      <span>{fmtDateTime(a.occurred_at)}{a.actor_name ? ` · ${a.actor_name}` : ''}</span>
                    </div>
                  ))}
                </div>
              </div>

              <form className="noteform" onSubmit={saveNote}>
                <textarea
                  ref={noteRef}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={t('detail.notePlaceholder')}
                  aria-label={t('detail.notePlaceholder')}
                />
                <div className="row">
                  <button type="submit" className="btn primary sm" disabled={noteBusy || !note.trim()}>
                    {noteBusy ? t('detail.savingNote') : t('detail.saveNote')}
                  </button>
                  {noteError && <span className="err">{t('detail.noteError')}</span>}
                </div>
              </form>
            </>
          )}
        </aside>
      </div>

      <NewLeadModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={(leadId) => {
          setModalOpen(false);
          setTab('all');
          setSelectedId(leadId);
          setRefresh((r) => r + 1);
        }}
      />
    </>
  );
}

// Residential vs business contact editor: household address for residential,
// company + job title for business, phone type and the do-not-call (DNC) flag.
function ContactEditor({ detail, onSaved }: { detail: LeadDetailResponse | null; onSaved: () => void }) {
  const { t } = useI18n();
  const lead = detail?.lead;
  const company = detail?.company ?? null;
  const household = detail?.household ?? null;
  const initialType = lead?.contact_type === 'business' ? 'business' : 'residential';
  const initialAddr = initialType === 'business' ? company : household;

  const [open, setOpen] = useState(false);
  const [contactType, setContactType] = useState<'residential' | 'business'>(initialType);
  const [companyName, setCompanyName] = useState(company?.name ?? '');
  const [jobTitle, setJobTitle] = useState(lead?.job_title ?? '');
  const [addressLine, setAddressLine] = useState(initialAddr?.address_line1 ?? '');
  const [city, setCity] = useState(initialAddr?.city ?? lead?.city ?? '');
  const [stateCode, setStateCode] = useState(initialAddr?.state ?? lead?.state ?? '');
  const [zip, setZip] = useState(initialAddr?.zip ?? lead?.zip ?? '');
  const [phoneType, setPhoneType] = useState<'mobile' | 'home' | 'work'>(lead?.phone_type ?? 'mobile');
  const [dnc, setDnc] = useState(Boolean(lead?.dnc));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!lead) return null;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!lead) return;
    setBusy(true);
    setError(null);
    try {
      const payload: LeadContactPayload = {
        contact_type: contactType,
        company_name: contactType === 'business' ? companyName.trim() : null,
        job_title: jobTitle.trim() || null,
        address_line1: addressLine.trim() || null,
        city: city.trim() || null,
        state: stateCode.trim().toUpperCase() || null,
        zip: zip.trim() || null,
        phone_type: phoneType,
        dnc,
      };
      await api.updateLeadContact(lead.id, payload);
      setOpen(false);
      onSaved();
    } catch (err) {
      const code = (err as { code?: string }).code;
      setError(code === 'company_required' ? t('contact.companyRequired') : t('contact.error'));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div className="contact-edit">
        <button type="button" className="btn sm" onClick={() => setOpen(true)}>{t('contact.edit')}</button>
      </div>
    );
  }

  return (
    <form className="contact-edit" onSubmit={save}>
      <div className="field">
        <span>{t('contact.type')}</span>
        <select value={contactType} onChange={(e) => setContactType(e.target.value as 'residential' | 'business')}>
          <option value="residential">{t('contact.residential')}</option>
          <option value="business">{t('contact.business')}</option>
        </select>
      </div>
      {contactType === 'business' && (
        <>
          <div className="field">
            <span>{t('contact.company')}</span>
            <input value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder={t('contact.companyPh')} />
          </div>
          <div className="field">
            <span>{t('contact.jobTitle')}</span>
            <input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder={t('contact.jobTitlePh')} />
          </div>
        </>
      )}
      <div className="field">
        <span>{contactType === 'business' ? t('contact.companyAddress') : t('contact.homeAddress')}</span>
        <input value={addressLine} onChange={(e) => setAddressLine(e.target.value)} placeholder={t('contact.addressPh')} />
      </div>
      <div className="grid2">
        <div className="field">
          <span>{t('contact.city')}</span>
          <input value={city} onChange={(e) => setCity(e.target.value)} />
        </div>
        <div className="field">
          <span>{t('contact.state')}</span>
          <input value={stateCode} onChange={(e) => setStateCode(e.target.value)} placeholder="FL" maxLength={2} />
        </div>
      </div>
      <div className="field">
        <span>{t('contact.zip')}</span>
        <input value={zip} onChange={(e) => setZip(e.target.value)} />
      </div>
      <div className="field">
        <span>{t('contact.phoneType')}</span>
        <select value={phoneType} onChange={(e) => setPhoneType(e.target.value as 'mobile' | 'home' | 'work')}>
          <option value="mobile">{t('contact.mobile')}</option>
          <option value="home">{t('contact.home')}</option>
          <option value="work">{t('contact.work')}</option>
        </select>
      </div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, marginBottom: 12 }}>
        <input type="checkbox" checked={dnc} onChange={(e) => setDnc(e.target.checked)} />
        {t('contact.dnc')}
      </label>
      {error && <div className="err" style={{ marginBottom: 8 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="submit" className="btn primary sm" disabled={busy || (contactType === 'business' && !companyName.trim())}>
          {busy ? t('contact.saving') : t('contact.save')}
        </button>
        <button type="button" className="btn sm" disabled={busy} onClick={() => setOpen(false)}>{t('contact.cancel')}</button>
      </div>
    </form>
  );
}
