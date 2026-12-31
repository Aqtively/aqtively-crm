import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type LeadListItem } from '../api';
import { useI18n } from '../i18nContext';
import { ALL_NAV_ITEMS, type Go } from '../nav';
import { Icon, type IconName } from './Icon';

interface Row {
  id: string;
  section: string;
  label: string;
  sub?: string;
  icon: IconName;
  run: () => void;
}

/** Command palette: search pages, quick actions and leads. Opens with Ctrl/Cmd+K. */
export function CommandPalette({
  open,
  role,
  onClose,
  go,
}: {
  open: boolean;
  role: string;
  onClose: () => void;
  go: Go;
}) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [leads, setLeads] = useState<LeadListItem[]>([]);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const term = q.trim();
  const isAdmin = role === 'owner' || role === 'admin';

  useEffect(() => {
    if (!open) return;
    setQ('');
    setLeads([]);
    setActive(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (term.length < 2) {
      setLeads([]);
      setSearching(false);
      return;
    }
    let cancel = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      api
        .leads({ q: term })
        .then((r) => {
          if (!cancel) setLeads(r.leads.slice(0, 6));
        })
        .catch(() => {
          if (!cancel) setLeads([]);
        })
        .finally(() => {
          if (!cancel) setSearching(false);
        });
    }, 220);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
  }, [term, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const rows = useMemo<Row[]>(() => {
    const needle = term.toLowerCase();
    const matches = (text: string) => !needle || text.toLowerCase().includes(needle);
    const close = (fn: () => void) => () => {
      onClose();
      fn();
    };

    const actionRows: Row[] = ([
      {
        id: 'action:new-lead',
        section: t('palette.actions'),
        label: t('palette.action.newLead'),
        sub: t('palette.action.newLeadSub'),
        icon: 'plus',
        run: close(() => go('leads', { new: '1' })),
      },
      {
        id: 'action:coach',
        section: t('palette.actions'),
        label: t('palette.action.coach'),
        sub: t('palette.action.coachSub'),
        icon: 'target',
        run: close(() => go('coach')),
      },
      ...(isAdmin
        ? [
            {
              id: 'action:team',
              section: t('palette.actions'),
              label: t('palette.action.team'),
              sub: t('palette.action.teamSub'),
              icon: 'users',
              run: close(() => go('coach', { tab: 'team' })),
            } as Row,
          ]
        : []),
      {
        id: 'action:inbox',
        section: t('palette.actions'),
        label: t('palette.action.inbox'),
        sub: t('palette.action.inboxSub'),
        icon: 'inbox',
        run: close(() => go('inbox')),
      },
    ] as Row[]).filter((r) => matches(r.label) || matches(r.sub ?? ''));

    const pageRows: Row[] = ALL_NAV_ITEMS.filter((item) => matches(t(item.key))).map((item) => ({
      id: `page:${item.id}`,
      section: t('palette.pages'),
      label: t(item.key),
      sub: item.later ? t('nav.later') : undefined,
      icon: item.icon,
      run: close(() => go(item.view, item.later ? { feature: item.id } : undefined)),
    }));

    const leadRows: Row[] = leads.map((l) => {
      const statusLabel = t(`stage.${l.status}`);
      const name = `${l.first_name} ${l.last_name}`.trim();
      const detail = [l.phone_e164 ?? l.email ?? '', statusLabel === `stage.${l.status}` ? '' : statusLabel]
        .filter(Boolean)
        .join(' · ');
      return {
        id: `lead:${l.id}`,
        section: t('palette.leads'),
        label: name,
        sub: detail,
        icon: 'user' as IconName,
        run: close(() => go('leads', { lead: l.id })),
      };
    });

    const showAll: Row[] =
      term.length >= 2
        ? [
            {
              id: 'lead:all',
              section: t('palette.leads'),
              label: t('palette.showAll').replace('{q}', term),
              icon: 'search',
              run: close(() => go('leads', { q: term })),
            },
          ]
        : [];

    if (term) return [...leadRows, ...showAll, ...actionRows, ...pageRows];
    return [...pageRows, ...actionRows];
  }, [term, leads, isAdmin, go, onClose, t]);

  useEffect(() => {
    setActive(0);
  }, [term]);

  useEffect(() => {
    if (active >= rows.length) setActive(0);
  }, [rows.length, active]);

  if (!open) return null;

  const sections: { name: string; rows: Row[] }[] = [];
  for (const row of rows) {
    const last = sections[sections.length - 1];
    if (last && last.name === row.section) last.rows.push(row);
    else sections.push({ name: row.section, rows: [row] });
  }

  function pick(row: Row | undefined) {
    if (!row) return;
    onClose();
    row.run();
  }

  return (
    <div
      className="palette-back"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label={t('palette.title')}>
        <div className="palette-top">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (rows.length) setActive((i) => (i + 1) % rows.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (rows.length) setActive((i) => (i - 1 + rows.length) % rows.length);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                pick(rows[active]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder={t('palette.placeholder')}
            aria-label={t('palette.placeholder')}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-list" role="listbox">
          {sections.length === 0 && (
            <div className="palette-empty">{searching ? t('palette.searching') : t('palette.noResults')}</div>
          )}
          {sections.map((sec) => (
            <div key={sec.name} className="palette-sec">
              <div className="palette-sechead">{sec.name}</div>
              {sec.rows.map((row) => {
                const idx = rows.indexOf(row);
                return (
                  <button
                    key={row.id}
                    type="button"
                    role="option"
                    aria-selected={idx === active}
                    className={`palette-row${idx === active ? ' on' : ''}`}
                    onMouseEnter={() => setActive(idx)}
                    onClick={() => pick(row)}
                  >
                    <span className="palette-ico">
                      <Icon name={row.icon} size={17} />
                    </span>
                    <span className="palette-txt">
                      <b>{row.label}</b>
                      {row.sub && <small>{row.sub}</small>}
                    </span>
                    {idx === active && <Icon name="arrowRight" size={15} />}
                  </button>
                );
              })}
            </div>
          ))}
          {searching && term.length >= 2 && <div className="palette-foot">{t('palette.searching')}</div>}
        </div>
        <div className="palette-hint">{t('palette.hintNav')}</div>
      </div>
    </div>
  );
}
