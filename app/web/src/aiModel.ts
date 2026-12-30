// Saved AI model choice shared by the AI pages and the inbox draft button.
// Empty string or null means "Auto": free models in turn.
const KEY = 'aqtively_ai_model';

export function getAiModel(): string | null {
  try {
    const v = localStorage.getItem(KEY);
    return v && v.trim() ? v : null;
  } catch {
    return null;
  }
}

export function setAiModel(id: string | null): void {
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {
    // ignore storage errors
  }
}
