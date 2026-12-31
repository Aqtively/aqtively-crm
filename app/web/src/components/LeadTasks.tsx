import { useEffect, useState } from 'react';
import { api, type LeadTask } from '../api';
import { useI18n } from '../i18nContext';

/** Open follow-up tasks that automations created for this lead. */
export function LeadTasks({ leadId }: { leadId: string }) {
  const { t } = useI18n();
  const [tasks, setTasks] = useState<LeadTask[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  function load() {
    api.leadTasks(leadId).then((r) => setTasks(r.tasks)).catch(() => {});
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId]);

  async function setStatus(id: string, status: 'done' | 'dismissed') {
    setBusy(id);
    try {
      await api.updateLeadTask(leadId, id, status);
      load();
    } finally {
      setBusy(null);
    }
  }

  const open = tasks.filter((x) => x.status === 'open');
  if (open.length === 0) return null;

  return (
    <div className="lead-tasks">
      <strong>{t('auto.tasksTitle')}</strong>
      <ul className="auto-list">
        {open.map((task) => (
          <li key={task.id}>
            <div>{task.title}{task.due_at ? ` · ${new Date(task.due_at).toLocaleDateString()}` : ''}</div>
            {task.notes && <div className="muted" style={{ whiteSpace: 'pre-wrap', fontWeight: 400 }}>{task.notes}</div>}
            <div className="row" style={{ gap: 6, marginTop: 4 }}>
              <button type="button" className="btn sm" disabled={busy === task.id} onClick={() => setStatus(task.id, 'done')}>
                {t('auto.taskDone')}
              </button>
              <button type="button" className="btn sm" disabled={busy === task.id} onClick={() => setStatus(task.id, 'dismissed')}>
                {t('auto.taskDismiss')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
