import type { AiModelInfo } from './api';
import { useI18n } from './i18nContext';

/** Model picker: Auto (free models in turn) or one chosen model. */
export function ModelSelect({
  models,
  value,
  onChange,
}: {
  models: AiModelInfo[];
  value: string;
  onChange: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="field" style={{ marginBottom: 0, minWidth: 240, maxWidth: 420 }}>
      <label htmlFor="ai-model-select">{t('ai.model')}</label>
      <select id="ai-model-select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('ai.auto')}</option>
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </div>
  );
}
