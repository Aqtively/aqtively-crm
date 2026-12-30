import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type ConversationDetail, type ConversationListItem } from '../api';
import { useI18n } from '../i18nContext';
import { getAiModel } from '../aiModel';

function fmtDateTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function InboxPage() {
  const { t } = useI18n();
  const [list, setList] = useState<ConversationListItem[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [detailError, setDetailError] = useState(false);
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [aiOn, setAiOn] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState(false);
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api.aiStatus().then((s) => setAiOn(s.configured)).catch(() => setAiOn(false));
  }, []);

  const loadList = useCallback(async () => {
    try {
      const res = await api.inboxConversations();
      setList(res.conversations);
      setListError(false);
    } catch {
      setListError(true);
    } finally {
      setListLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const res = await api.inboxConversation(id);
      setDetail(res);
      setDetailError(false);
    } catch {
      setDetailError(true);
    }
  }, []);

  useEffect(() => {
    void loadList();
    const timer = setInterval(() => {
      if (!document.hidden) void loadList();
    }, 6000);
    return () => clearInterval(timer);
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) return;
    setDetail(null);
    setSendError(null);
    void loadDetail(selectedId);
    const timer = setInterval(() => {
      if (!document.hidden) void loadDetail(selectedId);
    }, 5000);
    return () => clearInterval(timer);
  }, [selectedId, loadDetail]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [detail?.messages.length]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!selectedId || !reply.trim() || sending) return;
    setSending(true);
    setSendError(null);
    try {
      await api.inboxReply(selectedId, reply.trim());
      setReply('');
      await loadDetail(selectedId);
      await loadList();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'conversation_closed') setSendError(t('inbox.closed'));
      else setSendError(t('inbox.sendError'));
    } finally {
      setSending(false);
    }
  }

  async function draftReply() {
    if (!selectedId || drafting) return;
    setDrafting(true);
    setDraftError(false);
    setDraftModel(null);
    try {
      const res = await api.inboxSuggest(selectedId, getAiModel());
      setReply(res.draft);
      setDraftModel(res.model);
    } catch {
      setDraftError(true);
    } finally {
      setDrafting(false);
    }
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const embed = `<script src="${origin}/aqtively-chat.js" async></script>`;

  async function copyEmbed() {
    try {
      await navigator.clipboard.writeText(embed);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // The value is still selectable when the clipboard is blocked.
    }
  }

  const conv = detail?.conversation;

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>{t('inbox.title')}</h1>
          <p>{t('inbox.subtitle')}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" onClick={() => { void loadList(); if (selectedId) void loadDetail(selectedId); }}>
            {t('bookings.refresh')}
          </button>
        </div>
      </div>

      {!listLoading && !listError && list.length === 0 && (
        <div className="panel panelpad" style={{ maxWidth: 760 }}>
          <h3>{t('inbox.setupTitle')}</h3>
          <div className="sub">{t('inbox.setupSub')}</div>
          <div className="section-title" style={{ marginTop: 0 }}>{t('inbox.embedTitle')}</div>
          <div className="copyrow">
            <div className="mono">{embed}</div>
            <button type="button" className="btn sm" onClick={copyEmbed}>
              {copied ? t('settings.copied') : t('settings.copy')}
            </button>
          </div>
          <p className="helper" style={{ marginTop: 10 }}>{t('inbox.setupStep')}</p>
        </div>
      )}

      {listError && <div className="form-error">{t('inbox.loadError')}</div>}

      {list.length > 0 && (
        <div className="leads">
          <div className="panel">
            <div className="tabs">
              <span className="tab on" style={{ cursor: 'default' }}>{t('inbox.all')} <span className="n">{list.length}</span></span>
            </div>
            <div className="tablewrap">
              <table style={{ minWidth: 0 }}>
                <thead>
                  <tr>
                    <th>{t('inbox.col.visitor')}</th>
                    <th>{t('inbox.col.channel')}</th>
                    <th>{t('inbox.col.last')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((c) => (
                    <tr
                      key={c.id}
                      className={`row${selectedId === c.id ? ' sel' : ''}`}
                      onClick={() => setSelectedId(c.id)}
                    >
                      <td>
                        <b style={{ fontSize: 13 }}>{c.first_name} {c.last_name}</b>
                        {c.unread > 0 && <span className="pill" style={{ marginLeft: 7 }}>{c.unread}</span>}
                        <div className="muted" style={{ fontSize: 11.5 }}>{c.subject ?? c.channel}</div>
                      </td>
                      <td><span className="badge b-new">{t('inbox.channel.web_chat')}</span></td>
                      <td>
                        <div style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {c.last_direction === 'outbound' ? `${t('inbox.you')}: ` : ''}{c.last_body ?? ''}
                        </div>
                        <small className="muted">{fmtDateTime(c.last_message_at)}</small>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <aside className="panel detail">
            {!selectedId && (
              <div className="state-box">
                <b>{t('inbox.selectConversation')}</b>
              </div>
            )}
            {selectedId && detailError && !detail && (
              <div className="state-box"><b>{t('inbox.loadError')}</b></div>
            )}
            {selectedId && !detail && !detailError && (
              <div className="state-box"><b>{t('detail.loading')}</b></div>
            )}
            {detail && conv && (
              <>
                <div className="dhead">
                  <div className="ava a1">{`${conv.first_name[0] ?? ''}${conv.last_name[0] ?? ''}`.toUpperCase()}</div>
                  <div style={{ minWidth: 0 }}>
                    <h2>{conv.first_name} {conv.last_name}</h2>
                    <p>
                      {[conv.email, conv.phone_e164].filter(Boolean).join(' · ') || t('inbox.noContact')}
                    </p>
                  </div>
                </div>
                <div className="sec" style={{ paddingBottom: 0 }}>
                  <div className="chatlog">
                    {detail.messages.map((m) => (
                      <div key={m.id} className={`chatmsg ${m.direction === 'inbound' ? 'in' : 'out'}`}>
                        <div className="bubble">{m.body}</div>
                        <small>
                          {m.direction === 'inbound' ? (m.sender_name ?? t('inbox.visitor')) : (m.actor_name ?? t('inbox.you'))}
                          {' · '}{fmtTime(m.created_at)}
                        </small>
                      </div>
                    ))}
                    <div ref={endRef} />
                  </div>
                </div>
                <form className="noteform" onSubmit={send}>
                  <textarea
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    placeholder={t('inbox.replyPlaceholder')}
                    aria-label={t('inbox.replyPlaceholder')}
                  />
                  <div className="row">
                    <button type="submit" className="btn primary sm" disabled={sending || !reply.trim() || conv.status !== 'open'}>
                      {sending ? t('inbox.sending') : t('inbox.send')}
                    </button>
                    {aiOn && conv.status === 'open' && (
                      <button type="button" className="btn sm" onClick={draftReply} disabled={drafting || sending}>
                        {drafting ? t('inbox.aiDrafting') : t('inbox.aiDraft')}
                      </button>
                    )}
                    {conv.status !== 'open' && <span className="err">{t('inbox.closed')}</span>}
                    {draftError && <span className="err">{t('inbox.aiDraftError')}</span>}
                    {draftModel && !draftError && <span className="helper">{t('ai.via', { model: draftModel })}</span>}
                    {sendError && <span className="err">{sendError}</span>}
                  </div>
                </form>
              </>
            )}
          </aside>
        </div>
      )}
    </>
  );
}
