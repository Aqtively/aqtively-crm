import { useCallback, useEffect, useState } from 'react';
import {
  api, ApiError, type CoachConfigDetail, type CoachConfigItemSummary, type CoachConfigKind, type CoachConfigTestResult,
  type CoachScriptItem, type CoachConfigVersion,
} from '../api';
import { useI18n } from '../i18nContext';

const KINDS: CoachConfigKind[] = ['prompt', 'scenario', 'objection', 'objection_category', 'script', 'rubric', 'compliance_rule', 'setting'];
const NEW_KINDS: CoachConfigKind[] = ['scenario', 'script', 'compliance_rule', 'objection', 'objection_category'];
const DUPLICABLE: CoachConfigKind[] = ['scenario', 'script', 'compliance_rule', 'objection', 'objection_category'];
const ARCHIVABLE: CoachConfigKind[] = ['scenario', 'script', 'compliance_rule', 'objection', 'objection_category'];
const SCENARIO_PERSONA_FIELDS = [
  'prospect_name', 'age', 'occupation', 'family_situation', 'business_ownership', 'financial_situation',
  'insurance_knowledge', 'personality', 'communication_style', 'emotional_state', 'initial_interest',
  'budget_sensitivity', 'objection_frequency', 'willingness_to_engage', 'buying_signals', 'objectives',
  'expected_agent_behavior', 'evaluation_criteria',
];
const OBJECTION_FIELDS = ['meaning', 'avoid', 'response', 'alternative', 'follow_up', 'principle', 'next_step', 'compliance'];
const SCENARIO_CATEGORIES = ['sales', 'objections', 'service'];
const SCRIPT_CATEGORIES = [
  'opening', 'introduction', 'discovery', 'fact_finding', 'needs_analysis', 'presentation',
  'transition', 'objection', 'closing', 'follow_up', 'voicemail', 'text', 'email', 'appointment',
];
const PRODUCT_VALUES = [
  'final_expense', 'term_life', 'iul', 'whole_life', 'living_benefits', 'mortgage_protection',
  'business_protection', 'key_person', 'buy_sell', 'annuity', 'will_trust', 'other',
];

interface RubricCat {
  key: string;
  name: string;
  description: string;
  weight: number;
}

function errText(e: unknown, fallback: string): string {
  if (e instanceof ApiError) return e.detail || e.code || fallback;
  return fallback;
}

function friendly(value: string): string {
  const s = value.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString() : iso;
}

function statusLabel(v: CoachConfigVersion, t: (k: string, vars?: Record<string, string | number>) => string): string {
  if (v.status === 'published') return `v${v.version} ${t('cc.status.published', { v: '' }).trim()}`;
  if (v.status === 'draft') return t('cc.status.draft', { v: v.version });
  return `v${v.version} ${t('cc.status.archived', { v: '' }).trim()}`;
}

// ---------- Scripts tab (all agents): published scripts, read and copy ----------

export function ScriptsPanel() {
  const { t } = useI18n();
  const [scripts, setScripts] = useState<CoachScriptItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    api
      .coachScripts()
      .then((r) => setScripts(r.scripts))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  async function copy(s: CoachScriptItem) {
    try {
      await navigator.clipboard.writeText(s.body);
      setCopied(s.key);
      window.setTimeout(() => setCopied((cur) => (cur === s.key ? null : cur)), 1600);
    } catch {
      // Clipboard can be blocked by the browser. The text stays visible to select by hand.
    }
  }

  return (
    <div className="panelpad">
      <h3>{t('coachScripts.title')}</h3>
      <p className="sub">{t('coachScripts.sub')}</p>
      {error && <div className="form-error">{t('cc.errorLoad')}</div>}
      {loading ? (
        <p className="helper">{t('common.loading')}</p>
      ) : scripts.length === 0 ? (
        <p className="helper">{t('coachScripts.empty')}</p>
      ) : (
        <div className="cc-scripts">
          {scripts.map((s) => (
            <div key={s.key} className="coach-card cc-script">
              <div className="cc-script-head">
                <div>
                  <b>{s.title}</b>{' '}
                  <small className="muted">{t(`coachScripts.cat.${s.category}`)}</small>
                  {s.language === 'es' && <span className="badge mid" style={{ marginLeft: 6 }}>ES</span>}
                </div>
                <button type="button" className="btn sm" onClick={() => void copy(s)}>
                  {copied === s.key ? t('coachScripts.copied') : t('coachScripts.copy')}
                </button>
              </div>
              <p className="cc-script-body">{s.body}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Control center (admin): edit, draft, test, publish, rollback, history ----------

export function ControlCenterPanel() {
  const { t } = useI18n();
  const [items, setItems] = useState<CoachConfigItemSummary[]>([]);
  const [kind, setKind] = useState<CoachConfigKind>('prompt');
  const [selected, setSelected] = useState<{ kind: CoachConfigKind; key: string } | null>(null);
  const [detail, setDetail] = useState<CoachConfigDetail | null>(null);
  const [creating, setCreating] = useState<CoachConfigKind | null>(null);
  const [draftKey, setDraftKey] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [meta, setMeta] = useState<Record<string, unknown>>({});
  const [note, setNote] = useState('');
  const [sample, setSample] = useState('');
  const [test, setTest] = useState<CoachConfigTestResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dupKey, setDupKey] = useState('');
  const [viewVersion, setViewVersion] = useState<number | null>(null);

  const loadItems = useCallback(async () => {
    try {
      const res = await api.coachConfigItems();
      setItems(res.items);
    } catch (e) {
      setError(errText(e, t('cc.errorLoad')));
    }
  }, [t]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  function fillFrom(d: CoachConfigDetail) {
    const src = d.draft ?? d.published;
    const m = src?.meta ?? {};
    setTitle(src?.title ?? '');
    setBody(src?.body ?? '');
    setMeta(m && typeof m === 'object' ? { ...(m as Record<string, unknown>) } : {});
    setNote('');
    setTest(null);
    setDupKey('');
    setViewVersion(null);
  }

  async function openItem(itemKind: CoachConfigKind, key: string) {
    setCreating(null);
    setSelected({ kind: itemKind, key });
    setBusy('load');
    setError(null);
    setNotice(null);
    try {
      const d = await api.coachConfigItem(itemKind, key);
      setDetail(d);
      fillFrom(d);
    } catch (e) {
      setDetail(null);
      setError(errText(e, t('cc.errorLoad')));
    } finally {
      setBusy(null);
    }
  }

  function pickKind(next: CoachConfigKind) {
    setKind(next);
    setCreating(null);
    setSelected(null);
    setDetail(null);
    setError(null);
    setNotice(null);
    setTest(null);
  }

  function startNew() {
    const k = kind;
    if (!NEW_KINDS.includes(k)) return;
    setCreating(k);
    setSelected(null);
    setDetail(null);
    setDraftKey('');
    setTitle('');
    setBody('');
    setNote('');
    setMeta(
      k === 'scenario'
        ? { category: 'sales', product: null }
        : k === 'script'
          ? { category: 'opening', product: null, language: 'en' }
          : { issue: '', fix: '', severity: 'high' },
    );
    setTest(null);
    setError(null);
    setNotice(null);
    setViewVersion(null);
  }

  function editMeta(key: string, value: unknown) {
    setMeta((cur) => ({ ...cur, [key]: value }));
  }

  async function saveDraft() {
    const targetKind = creating ?? selected?.kind;
    const key = creating ? draftKey.trim() : selected?.key;
    if (!targetKind || !key) return;
    setBusy('save');
    setError(null);
    setNotice(null);
    try {
      const d = await api.saveCoachConfigDraft(targetKind, key, { title, body, meta, note: note || null });
      setDetail(d);
      setSelected({ kind: targetKind, key });
      setCreating(null);
      fillFrom(d);
      setNotice(t('cc.saved'));
      await loadItems();
    } catch (e) {
      setError(errText(e, t('cc.errorLoad')));
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    const targetKind = creating ?? selected?.kind;
    const key = creating ? draftKey.trim() : selected?.key;
    if (!targetKind || !key) {
      setError(t('cc.key'));
      return;
    }
    setBusy('test');
    setError(null);
    setTest(null);
    try {
      const r = await api.testCoachConfig({
        kind: targetKind,
        item_key: key,
        title,
        body,
        meta,
        sample: sample.trim() || null,
      });
      setTest(r);
    } catch (e) {
      setError(errText(e, t('cc.errorLoad')));
    } finally {
      setBusy(null);
    }
  }

  async function publish() {
    if (!selected) return;
    setBusy('publish');
    setError(null);
    setNotice(null);
    try {
      const d = await api.publishCoachConfig(selected.kind, selected.key);
      setDetail(d);
      fillFrom(d);
      setNotice(t('cc.published'));
      await loadItems();
    } catch (e) {
      setError(errText(e, t('cc.errorLoad')));
    } finally {
      setBusy(null);
    }
  }

  async function discardDraft() {
    if (!selected || !detail?.draft) return;
    setBusy('discard');
    setError(null);
    setNotice(null);
    try {
      const res = await api.discardCoachConfigDraft(selected.kind, selected.key);
      await loadItems();
      if ('deleted' in res) {
        setSelected(null);
        setDetail(null);
        setNotice(t('cc.noDraft'));
      } else {
        setDetail(res);
        fillFrom(res);
        setNotice(t('cc.noDraft'));
      }
    } catch (e) {
      setError(errText(e, t('cc.errorLoad')));
    } finally {
      setBusy(null);
    }
  }

  async function rollback(version: number) {
    if (!selected) return;
    if (!window.confirm(t('cc.rollbackConfirm', { v: version }))) return;
    setBusy('rollback');
    setError(null);
    setNotice(null);
    try {
      const d = await api.rollbackCoachConfig(selected.kind, selected.key, version);
      setDetail(d);
      fillFrom(d);
      await loadItems();
    } catch (e) {
      setError(errText(e, t('cc.errorLoad')));
    } finally {
      setBusy(null);
    }
  }

  async function duplicate() {
    if (!selected) return;
    const newKey = dupKey.trim();
    if (!newKey) return;
    setBusy('duplicate');
    setError(null);
    setNotice(null);
    try {
      const d = await api.duplicateCoachConfig(selected.kind, selected.key, newKey, null);
      await loadItems();
      setSelected({ kind: selected.kind, key: newKey });
      setDetail(d);
      fillFrom(d);
      setNotice(t('cc.saved'));
    } catch (e) {
      setError(errText(e, t('cc.errorLoad')));
    } finally {
      setBusy(null);
    }
  }

  async function archive(archived: boolean) {
    if (!selected) return;
    setBusy('archive');
    setError(null);
    setNotice(null);
    try {
      const d = await api.archiveCoachConfig(selected.kind, selected.key, archived);
      setDetail(d);
      await loadItems();
    } catch (e) {
      setError(errText(e, t('cc.errorLoad')));
    } finally {
      setBusy(null);
    }
  }

  async function removeItem() {
    if (!selected) return;
    if (!window.confirm(t('cc.deleteConfirm'))) return;
    setBusy('delete');
    setError(null);
    setNotice(null);
    try {
      await api.deleteCoachConfigItem(selected.kind, selected.key);
      setSelected(null);
      setDetail(null);
      await loadItems();
    } catch (e) {
      setError(errText(e, t('cc.errorLoad')));
    } finally {
      setBusy(null);
    }
  }

  function viewOld(v: CoachConfigVersion) {
    setTitle(v.title);
    setBody(v.body);
    setMeta(v.meta && typeof v.meta === 'object' ? { ...v.meta } : {});
    setViewVersion(v.version);
    setTest(null);
    setNotice(null);
  }

  const editing = creating ?? selected?.kind ?? kind;
  const list = items.filter((i) => i.kind === kind);
  const rubricCats: RubricCat[] = Array.isArray(meta.categories) ? (meta.categories as RubricCat[]) : [];
  const placeholders = Array.isArray(meta.placeholders) ? (meta.placeholders as string[]) : [];
  const isPrompt = editing === 'prompt';
  const canSave = !busy && (!creating || draftKey.trim().length >= 2);

  function statusBadge(i: CoachConfigItemSummary) {
    return (
      <>
        {i.published_version > 0 && !i.is_active && <span className="badge low">{t('cc.status.archived')}</span>}
        {i.published_version > 0 && i.is_active && (
          <span className="badge good">{t('cc.status.published', { v: i.published_version })}</span>
        )}
        {i.published_version === 0 && <span className="badge mid">{t('cc.status.unpublished')}</span>}
        {i.has_draft && <span className="badge mid">{t('cc.status.draft', { v: i.draft_version ?? '' })}</span>}
      </>
    );
  }

  return (
    <div className="panelpad">
      <h3>{t('cc.title')}</h3>
      <p className="sub">{t('cc.sub')}</p>
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <p className="savedmsg" style={{ marginBottom: 8 }}>{notice}</p>}

      <div className="coach-cats">
        {KINDS.map((k) => (
          <button key={k} type="button" className={`coach-cat${kind === k ? ' on' : ''}`} onClick={() => pickKind(k)}>
            {t(`cc.kind.${k}`)}
          </button>
        ))}
      </div>

      <div className="cc-grid">
        <div className="cc-list">
          {NEW_KINDS.includes(kind) && (
            <button type="button" className="btn sm primary cc-new" onClick={startNew} disabled={Boolean(busy)}>
              + {t('cc.new')}
            </button>
          )}
          {list.length === 0 && <p className="helper">{t('cc.select')}</p>}
          {list.map((i) => (
            <button
              key={`${i.kind}:${i.item_key}`}
              type="button"
              className={`cc-item${selected && selected.kind === i.kind && selected.key === i.item_key ? ' on' : ''}`}
              onClick={() => void openItem(i.kind, i.item_key)}
            >
              <b>{i.title}</b>
              <small>{i.item_key}</small>
              <span className="cc-badges">{statusBadge(i)}</span>
            </button>
          ))}
        </div>

        <div className="cc-editor">
          {!selected && !creating && <p className="helper">{t('cc.select')}</p>}
          {(selected || creating) && (
            <>
              {creating ? (
                <div className="field">
                  <label htmlFor="cc-key">{t('cc.key')}</label>
                  <input
                    id="cc-key"
                    value={draftKey}
                    onChange={(e) => setDraftKey(e.target.value.toLowerCase())}
                    placeholder="price_objection_v2"
                    maxLength={80}
                  />
                  <p className="helper" style={{ marginTop: 4 }}>{t('cc.keyHint')}</p>
                </div>
              ) : (
                <div className="cc-itemhead">
                  <div>
                    <b>{detail?.published?.title ?? detail?.draft?.title ?? selected?.key}</b>
                    <small className="muted">{selected?.key}</small>
                  </div>
                  <div className="cc-badges">
                    {detail?.published && !detail.published.is_active && (
                      <span className="badge low">{t('cc.status.archived')}</span>
                    )}
                    {detail?.published && detail.published.is_active && (
                      <span className="badge good">{t('cc.status.published', { v: detail.published.version })}</span>
                    )}
                    {detail && !detail.published && <span className="badge mid">{t('cc.status.unpublished')}</span>}
                    {detail?.draft && (
                      <span className="badge mid">{t('cc.status.draft', { v: detail.draft.version })}</span>
                    )}
                    {viewVersion !== null && <span className="badge mid">v{viewVersion}</span>}
                  </div>
                </div>
              )}

              {(editing === 'scenario' || editing === 'script' || editing === 'compliance_rule' || editing === 'objection' || editing === 'objection_category' || isPrompt) && (
                <div className="field">
                  <label htmlFor="cc-title">{t('cc.titleField')}</label>
                  <input id="cc-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} />
                </div>
              )}

              {isPrompt && (
                <>
                  {placeholders.length > 0 && (
                    <p className="helper" style={{ marginBottom: 8 }}>
                      {t('cc.placeholders')}{' '}
                      {placeholders.map((p) => (
                        <code key={p} className="cc-code" style={{ marginRight: 4 }}>{`{{${p}}}`}</code>
                      ))}
                    </p>
                  )}
                  <div className="field">
                    <label htmlFor="cc-prompt">{t('cc.promptBody')}</label>
                    <textarea
                      id="cc-prompt"
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      style={{ minHeight: 300, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5 }}
                      maxLength={12000}
                    />
                  </div>
                </>
              )}

              {editing === 'scenario' && (
                <>
                  <div className="grid2">
                    <div className="field">
                      <label htmlFor="cc-cat">{t('cc.category')}</label>
                      <select
                        id="cc-cat"
                        value={String(meta.category ?? 'sales')}
                        onChange={(e) => editMeta('category', e.target.value)}
                      >
                        {SCENARIO_CATEGORIES.map((c) => (
                          <option key={c} value={c}>{t(`coach.category.${c}`)}</option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="cc-prod">{t('cc.product')}</label>
                      <select
                        id="cc-prod"
                        value={String(meta.product ?? '')}
                        onChange={(e) => editMeta('product', e.target.value || null)}
                      >
                        <option value="">—</option>
                        {PRODUCT_VALUES.map((p) => (
                          <option key={p} value={p}>{friendly(p)}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor="cc-scenario">{t('cc.scenarioText')}</label>
                    <textarea
                      id="cc-scenario"
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      style={{ minHeight: 140 }}
                      maxLength={2000}
                    />
                  </div>
                  <h4 style={{ marginTop: 12 }}>{t('cc.persona.title')}</h4>
                  <div className="grid2">
                    {SCENARIO_PERSONA_FIELDS.map((f) => (
                      <div className="field" key={f}>
                        <label htmlFor={`cc-p-${f}`}>{t(`cc.persona.${f}`)}</label>
                        <input
                          id={`cc-p-${f}`}
                          value={String(meta[f] ?? '')}
                          onChange={(e) => editMeta(f, e.target.value || null)}
                          maxLength={600}
                        />
                      </div>
                    ))}
                  </div>
                </>
              )}

              {editing === 'objection_category' && (
                <div className="field">
                  <label htmlFor="cc-objcat-desc">{t('cc.objection.statement')}</label>
                  <textarea
                    id="cc-objcat-desc"
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder="The prospect says coverage costs too much."
                    style={{ minHeight: 70 }}
                    maxLength={300}
                  />
                </div>
              )}

              {editing === 'objection' && (
                <>
                  <div className="field">
                    <label htmlFor="cc-objcat">{t('cc.objection.category')}</label>
                    <select
                      id="cc-objcat"
                      value={String(meta.category ?? 'price')}
                      onChange={(e) => editMeta('category', e.target.value)}
                    >
                      {(items.filter((i) => i.kind === 'objection_category') as CoachConfigItemSummary[]).map((c) => (
                        <option key={c.item_key} value={c.item_key}>{c.title}</option>
                      ))}
                      {items.filter((i) => i.kind === 'objection_category').length === 0 && (
                        <option value="price">Price</option>
                      )}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="cc-objection">{t('cc.objection.statement')}</label>
                    <textarea
                      id="cc-objection"
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      style={{ minHeight: 80 }}
                      maxLength={800}
                    />
                  </div>
                  {OBJECTION_FIELDS.map((f) => (
                    <div className="field" key={f}>
                      <label htmlFor={`cc-o-${f}`}>{t(`obj.${f === 'follow_up' ? 'followUp' : f === 'next_step' ? 'nextStep' : f}`)}</label>
                      <textarea
                        id={`cc-o-${f}`}
                        value={String(meta[f] ?? '')}
                        onChange={(e) => editMeta(f, e.target.value)}
                        style={{ minHeight: f === 'response' || f === 'alternative' ? 70 : 50 }}
                        maxLength={800}
                      />
                    </div>
                  ))}
                </>
              )}

              {editing === 'script' && (
                <>
                  <div className="grid2">
                    <div className="field">
                      <label htmlFor="cc-cat">{t('cc.category')}</label>
                      <select
                        id="cc-cat"
                        value={String(meta.category ?? 'opening')}
                        onChange={(e) => editMeta('category', e.target.value)}
                      >
                        {SCRIPT_CATEGORIES.map((c) => (
                          <option key={c} value={c}>{t(`coachScripts.cat.${c}`)}</option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="cc-lang">{t('cc.language')}</label>
                      <select
                        id="cc-lang"
                        value={String(meta.language ?? 'en')}
                        onChange={(e) => editMeta('language', e.target.value)}
                      >
                        <option value="en">English</option>
                        <option value="es">Espanol</option>
                      </select>
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor="cc-prod">{t('cc.product')}</label>
                    <select
                      id="cc-prod"
                      value={String(meta.product ?? '')}
                      onChange={(e) => editMeta('product', e.target.value || null)}
                    >
                      <option value="">—</option>
                      {PRODUCT_VALUES.map((p) => (
                        <option key={p} value={p}>{friendly(p)}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="cc-script">{t('cc.scriptText')}</label>
                    <textarea
                      id="cc-script"
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      style={{ minHeight: 160 }}
                      maxLength={4000}
                    />
                  </div>
                </>
              )}

              {editing === 'compliance_rule' && (
                <>
                  <div className="grid2">
                    <div className="field">
                      <label htmlFor="cc-rule-type">{t('cc.rule.type')}</label>
                      <select
                        id="cc-rule-type"
                        value={String(meta.rule_type ?? 'pattern')}
                        onChange={(e) => editMeta('rule_type', e.target.value)}
                      >
                        <option value="pattern">{t('cc.rule.typePattern')}</option>
                        <option value="ai">{t('cc.rule.typeAi')}</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="cc-rule-source">{t('cc.rule.source')}</label>
                      <input
                        id="cc-rule-source"
                        value={String(meta.source ?? '')}
                        onChange={(e) => editMeta('source', e.target.value)}
                        placeholder="Agency compliance policy"
                        maxLength={200}
                      />
                    </div>
                  </div>
                  {meta.rule_type === 'ai' ? (
                    <div className="field">
                      <label htmlFor="cc-pattern">{t('cc.rule.aiInstructions')}</label>
                      <textarea
                        id="cc-pattern"
                        value={body}
                        onChange={(e) => setBody(e.target.value)}
                        style={{ minHeight: 70 }}
                        maxLength={1000}
                      />
                      <p className="helper" style={{ marginTop: 4 }}>{t('cc.rule.aiHint')}</p>
                    </div>
                  ) : (
                    <div className="field">
                      <label htmlFor="cc-pattern">{t('cc.pattern')}</label>
                      <textarea
                        id="cc-pattern"
                        value={body}
                        onChange={(e) => setBody(e.target.value)}
                        style={{ minHeight: 70, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5 }}
                        maxLength={500}
                      />
                      <p className="helper" style={{ marginTop: 4 }}>{t('cc.patternHint')}</p>
                    </div>
                  )}
                  <div className="field">
                    <label htmlFor="cc-issue">{t('cc.issue')}</label>
                    <input
                      id="cc-issue"
                      value={String(meta.issue ?? '')}
                      onChange={(e) => editMeta('issue', e.target.value)}
                      maxLength={300}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="cc-fix">{t('cc.fix')}</label>
                    <input
                      id="cc-fix"
                      value={String(meta.fix ?? '')}
                      onChange={(e) => editMeta('fix', e.target.value)}
                      maxLength={300}
                    />
                  </div>
                  <div className="field" style={{ maxWidth: 220 }}>
                    <label htmlFor="cc-sev">{t('cc.severity')}</label>
                    <select
                      id="cc-sev"
                      value={String(meta.severity ?? 'high')}
                      onChange={(e) => editMeta('severity', e.target.value)}
                    >
                      <option value="high">{t('cc.severity.high')}</option>
                      <option value="medium">{t('cc.severity.medium')}</option>
                    </select>
                  </div>
                  <label className="cc-check" htmlFor="cc-human-review">
                    <input
                      id="cc-human-review"
                      type="checkbox"
                      checked={Boolean(meta.human_review)}
                      onChange={(e) => editMeta('human_review', e.target.checked)}
                    />
                    {t('cc.rule.humanReview')}
                  </label>
                </>
              )}

              {editing === 'rubric' && (
                <>
                  <div className="grid2">
                    {([
                      ['pass_score', 'cc.rubric.pass'],
                      ['ready_score', 'cc.rubric.ready'],
                      ['developing_score', 'cc.rubric.developing'],
                      ['cert_target_overall', 'cc.rubric.certOverall'],
                      ['cert_target_skill', 'cc.rubric.certSkill'],
                    ] as const).map(([key, label]) => (
                      <div className="field" key={key}>
                        <label htmlFor={`cc-${key}`}>{t(label)}</label>
                        <input
                          id={`cc-${key}`}
                          type="number"
                          min={0}
                          max={100}
                          value={Number(meta[key] ?? 0)}
                          onChange={(e) => editMeta(key, Number(e.target.value))}
                        />
                      </div>
                    ))}
                  </div>
                  <div className="cc-rubric">
                    {rubricCats.map((c, idx) => (
                      <div key={idx} className="cc-rubric-row">
                        <input
                          aria-label={t('cc.rubric.key')}
                          className="cc-rk"
                          value={c.key}
                          placeholder="key"
                          onChange={(e) => {
                            const next = rubricCats.map((x, i) => (i === idx ? { ...x, key: e.target.value.toLowerCase() } : x));
                            editMeta('categories', next);
                          }}
                        />
                        <input
                          aria-label={t('cc.rubric.name')}
                          className="cc-rn"
                          value={c.name}
                          placeholder={t('cc.rubric.name')}
                          onChange={(e) => {
                            const next = rubricCats.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x));
                            editMeta('categories', next);
                          }}
                        />
                        <textarea
                          aria-label={t('cc.rubric.desc')}
                          className="cc-rd"
                          value={c.description}
                          placeholder={t('cc.rubric.desc')}
                          onChange={(e) => {
                            const next = rubricCats.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x));
                            editMeta('categories', next);
                          }}
                        />
                        <input
                          aria-label={t('cc.rubric.weight')}
                          className="cc-rw"
                          type="number"
                          step="0.1"
                          min="0.1"
                          max="5"
                          value={c.weight}
                          onChange={(e) => {
                            const next = rubricCats.map((x, i) => (i === idx ? { ...x, weight: Number(e.target.value) } : x));
                            editMeta('categories', next);
                          }}
                        />
                        <button
                          type="button"
                          className="btn sm"
                          disabled={rubricCats.length <= 1}
                          onClick={() => editMeta('categories', rubricCats.filter((_, i) => i !== idx))}
                        >
                          {t('cc.rubric.remove')}
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      className="btn sm"
                      disabled={rubricCats.length >= 12}
                      onClick={() =>
                        editMeta('categories', [
                          ...rubricCats,
                          { key: `skill_${rubricCats.length + 1}`, name: '', description: '', weight: 1 },
                        ])
                      }
                    >
                      + {t('cc.rubric.add')}
                    </button>
                    <p className="helper" style={{ marginTop: 6 }}>{t('cc.rubric.weightHint')}</p>
                  </div>
                </>
              )}

              {editing === 'setting' && selected?.key === 'objection' && (
                <div className="field">
                  <label htmlFor="cc-pass">{t('cc.setting.pass')}</label>
                  <input
                    id="cc-pass"
                    type="number"
                    min={0}
                    max={10}
                    value={Number(meta.pass_score ?? 8)}
                    onChange={(e) => editMeta('pass_score', Number(e.target.value))}
                  />
                </div>
              )}

              {editing === 'setting' && selected?.key !== 'objection' && (
                <div className="field">
                  <label htmlFor="cc-model">{t('cc.setting.model')}</label>
                  <input
                    id="cc-model"
                    value={String(meta.default_model ?? '')}
                    onChange={(e) => editMeta('default_model', e.target.value)}
                    maxLength={200}
                  />
                  <p className="helper" style={{ marginTop: 4 }}>{t('cc.setting.modelHint')}</p>
                </div>
              )}

              <div className="field">
                <label htmlFor="cc-note">{t('cc.note')}</label>
                <input id="cc-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
              </div>

              {editing !== 'setting' && (
                <div className="cc-sandbox">
                  <div className="field" style={{ marginBottom: 8 }}>
                    <label htmlFor="cc-sample">{t('cc.sample')}</label>
                    <textarea
                      id="cc-sample"
                      value={sample}
                      onChange={(e) => setSample(e.target.value)}
                      placeholder={t('cc.sampleHint')}
                      style={{ minHeight: 54 }}
                      maxLength={3000}
                    />
                  </div>
                  <div className="row">
                    <button type="button" className="btn sm" onClick={() => void runTest()} disabled={Boolean(busy) || (Boolean(creating) && draftKey.trim().length < 2)}>
                      {busy === 'test' ? t('cc.testing') : t('cc.test')}
                    </button>
                    <span className="helper">{t('cc.testNote')}</span>
                  </div>
                  {test && (
                    <div className="cc-testout">
                      <b>{test.note}</b>{test.model ? <small className="muted"> · {test.model}</small> : null}
                      <pre className="cc-pre">{JSON.stringify(test.result, null, 2)}</pre>
                    </div>
                  )}
                </div>
              )}

              <div className="row cc-actions">
                <button type="button" className="btn primary sm" onClick={() => void saveDraft()} disabled={!canSave}>
                  {busy === 'save' ? t('cc.saving') : t('cc.saveDraft')}
                </button>
                {selected && (
                  <button type="button" className="btn sm" onClick={() => void publish()} disabled={Boolean(busy) || !detail?.draft}>
                    {busy === 'publish' ? t('cc.publishing') : t('cc.publish')}
                  </button>
                )}
                {selected && detail?.draft && (
                  <button type="button" className="btn sm" onClick={() => void discardDraft()} disabled={Boolean(busy)}>
                    {t('cc.discard')}
                  </button>
                )}
                {selected && detail?.published && ARCHIVABLE.includes(selected.kind) && (
                  <button type="button" className="btn sm" onClick={() => void archive(detail.published?.is_active ?? true)} disabled={Boolean(busy)}>
                    {detail.published.is_active ? t('cc.archive') : t('cc.unarchive')}
                  </button>
                )}
                {selected && !detail?.published && (
                  <button type="button" className="btn sm danger" onClick={() => void removeItem()} disabled={Boolean(busy)}>
                    {t('cc.delete')}
                  </button>
                )}
              </div>

              {selected && DUPLICABLE.includes(selected.kind) && detail && (
                <div className="cc-dup">
                  <label htmlFor="cc-dupkey" className="helper">{t('cc.duplicateKey')}</label>
                  <div className="row">
                    <input
                      id="cc-dupkey"
                      value={dupKey}
                      onChange={(e) => setDupKey(e.target.value.toLowerCase())}
                      placeholder={`${selected.key}_copy`}
                      maxLength={80}
                    />
                    <button type="button" className="btn sm" onClick={() => void duplicate()} disabled={Boolean(busy) || dupKey.trim().length < 2}>
                      {t('cc.duplicate')}
                    </button>
                  </div>
                </div>
              )}

              {selected && detail && (
                <div className="cc-history">
                  <div className="section-title">{t('cc.history')}</div>
                  {detail.versions.length === 0 && <p className="helper">{t('cc.noVersions')}</p>}
                  <ul className="cc-versions">
                    {detail.versions.map((v) => (
                      <li key={v.version} className={v.status === 'draft' ? 'draft' : ''}>
                        <div className="cc-vmain">
                          <b>{statusLabel(v, t)}</b>{' '}
                          <small className="muted">
                            {formatDate(v.status === 'published' ? v.published_at : v.created_at)}
                            {v.created_by_name ? ` · ${t('cc.by', { name: v.created_by_name })}` : ''}
                          </small>
                          {v.note && <div className="helper">{v.note}</div>}
                        </div>
                        <div className="row">
                          <button type="button" className="btn sm" onClick={() => viewOld(v)}>
                            {t('cc.view')}
                          </button>
                          {v.status !== 'draft' && v.version !== detail.published?.version && (
                            <button type="button" className="btn sm" onClick={() => void rollback(v.version)} disabled={Boolean(busy)}>
                              {t('cc.rollback')}
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
