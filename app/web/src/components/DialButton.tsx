import { useI18n } from '../i18nContext';
import { callWindowOpen, callWindowText, type CallWindowFields } from '../callWindow';
import { LEAD_DIALED_EVENT, dialHref, getDialProvider, prettyPhone, rememberPendingDial, type DialProvider } from '../dial';
import { startBridgeCall } from '../bridgeDial';

// One phone link for a lead. Handles DNC, the lead-local calling window, and
// all dial providers (Google Voice link, My iPhone through the CRM, tel: link).
export function DialButton({
  leadId,
  name,
  phone,
  dnc,
  windowLead,
  now,
  provider,
}: {
  leadId: string;
  name: string;
  phone: string;
  dnc: boolean;
  windowLead: CallWindowFields;
  now: Date;
  provider?: DialProvider;
}) {
  const { t } = useI18n();
  const prov = provider ?? getDialProvider();

  if (dnc) {
    return <span className="phonelink off" title={t('leads.dialBlocked')}>{prettyPhone(phone)}</span>;
  }
  if (!callWindowOpen(windowLead, now)) {
    return (
      <span className="phonelink off" title={t('leads.dialHours', { window: callWindowText(windowLead) })}>
        {prettyPhone(phone)}
      </span>
    );
  }
  if (prov === 'my_iphone') {
    return (
      <button
        type="button"
        className="phonelink asbtn"
        title={t('leads.dialIphone')}
        onClick={async (e) => {
          e.stopPropagation();
          if (!callWindowOpen(windowLead, new Date())) return;
          const ok = await startBridgeCall(leadId, name);
          if (ok) {
            window.dispatchEvent(new CustomEvent(LEAD_DIALED_EVENT, { detail: { leadId, phone, provider: prov } }));
          }
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {prettyPhone(phone)}
      </button>
    );
  }
  return (
    <a
      className="phonelink"
      href={dialHref(phone, prov)}
      target="_blank"
      rel="noopener noreferrer"
      title={t('leads.dial')}
      onClick={(e) => {
        e.stopPropagation();
        if (!callWindowOpen(windowLead, new Date())) {
          e.preventDefault();
          return;
        }
        if (prov === 'google_voice') rememberPendingDial(phone);
        window.dispatchEvent(new CustomEvent(LEAD_DIALED_EVENT, { detail: { leadId, phone, provider: prov } }));
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {prettyPhone(phone)}
    </a>
  );
}
