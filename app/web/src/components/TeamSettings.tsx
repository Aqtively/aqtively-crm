import { useEffect, useState, type FormEvent } from 'react';
import { api, type TeamMember } from '../api';
import { useI18n } from '../i18nContext';

// Team list and the per-agent "Can delete leads" switch. Owners and admins only.
export function TeamSettings() {
  const { t } = useI18n();
  const [team, setTeam] = useState<TeamMember[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'agent' | 'admin'>('agent');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [createdMsg, setCreatedMsg] = useState(false);

  function load() {
    setLoadError(false);
    api
      .team()
      .then((r) => setTeam(r.team))
      .catch(() => setLoadError(true));
  }

  useEffect(() => {
    load();
  }, []);

  async function update(id: string, patch: { can_delete_leads?: boolean; is_active?: boolean }) {
    setBusyId(id);
    setSaveError(false);
    try {
      const r = await api.updateTeamMember(id, patch);
      setTeam((list) => (list ? list.map((m) => (m.id === id ? r.member : m)) : list));
    } catch {
      setSaveError(true);
      load();
    } finally {
      setBusyId(null);
    }
  }

  async function addAgent(e: FormEvent) {
    e.preventDefault();
    setAdding(true);
    setAddError(null);
    setCreatedMsg(false);
    try {
      await api.createTeamMember({
        full_name: fullName.trim(),
        email: email.trim(),
        password,
        role,
        can_delete_leads: false,
      });
      setFullName('');
      setEmail('');
      setPassword('');
      setRole('agent');
      setCreatedMsg(true);
      load();
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'email_in_use') setAddError(t('team.emailInUse'));
      else if (code === 'validation_error') setAddError(t('team.invalid'));
      else setAddError(t('team.addError'));
    } finally {
      setAdding(false);
    }
  }

  if (loadError) return <div className="form-error" role="alert">{t('team.loadError')}</div>;
  if (!team) return <div className="helper">{t('team.loading')}</div>;

  return (
    <div className="teamwrap">
      {saveError && <div className="form-error" role="alert">{t('team.saveError')}</div>}
      <div className="teamlist">
        {team.map((m) => (
          <div className="teamrow" key={m.id}>
            <div className="teaminfo">
              <b>{m.full_name}</b>
              <span>{m.email}</span>
              <span className="badge">
                {t(`team.role.${m.role}`)}
              </span>
            </div>
            {m.role === 'owner' ? (
              <span className="helper">{t('team.ownerAlways')}</span>
            ) : (
              <div className="teamchecks">
                {m.role === 'agent' ? (
                  <label className="teamcheck" title={t('team.canDeleteHint')}>
                    <input
                      type="checkbox"
                      checked={m.can_delete_leads}
                      disabled={busyId === m.id}
                      onChange={(e) => void update(m.id, { can_delete_leads: e.target.checked })}
                    />
                    {t('team.canDelete')}
                  </label>
                ) : (
                  <span className="helper">{t('team.adminAlways')}</span>
                )}
                <label className="teamcheck">
                  <input
                    type="checkbox"
                    checked={m.is_active}
                    disabled={busyId === m.id}
                    onChange={(e) => void update(m.id, { is_active: e.target.checked })}
                  />
                  {t('team.active')}
                </label>
              </div>
            )}
          </div>
        ))}
      </div>

      <form className="teamform" onSubmit={addAgent}>
        <h4>{t('team.addTitle')}</h4>
        <div className="grid2">
          <div className="field">
            <label htmlFor="team-name">{t('team.name')}</label>
            <input id="team-name" value={fullName} maxLength={120} onChange={(e) => setFullName(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="team-email">{t('team.email')}</label>
            <input id="team-email" type="email" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} required />
          </div>
        </div>
        <div className="grid2">
          <div className="field">
            <label htmlFor="team-password">{t('team.password')}</label>
            <input
              id="team-password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <p className="helper">{t('team.passwordHint')}</p>
          </div>
          <div className="field">
            <label htmlFor="team-role">{t('team.roleLabel')}</label>
            <select id="team-role" value={role} onChange={(e) => setRole(e.target.value as 'agent' | 'admin')}>
              <option value="agent">{t('team.role.agent')}</option>
              <option value="admin">{t('team.role.admin')}</option>
            </select>
          </div>
        </div>
        {addError && <div className="form-error" role="alert">{addError}</div>}
        <div className="row" style={{ alignItems: 'center' }}>
          <button type="submit" className="btn primary sm" disabled={adding}>
            {adding ? t('team.adding') : t('team.add')}
          </button>
          {createdMsg && <span className="savedmsg">{t('team.created')}</span>}
        </div>
      </form>
    </div>
  );
}
