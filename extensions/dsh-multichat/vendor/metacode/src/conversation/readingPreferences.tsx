import { useEffect, useSyncExternalStore } from 'react';
export type ReadingPreferences = { density: 'compact' | 'comfortable'; font: number; width: 'standard' | 'narrow' | 'wide' };
const key = 'metacode:conversation-reading:v1';
const defaults: ReadingPreferences = { density: 'compact', font: 14, width: 'standard' };
export function parseReadingPreferences(value: string | null): ReadingPreferences {
  try { const saved = JSON.parse(value || '{}'); return { density: saved.density === 'comfortable' ? 'comfortable' : 'compact', font: typeof saved.font === 'number' && Number.isFinite(saved.font) ? Math.min(20, Math.max(13, Math.round(saved.font))) : 14, width: ['narrow', 'wide'].includes(saved.width) ? saved.width : 'standard' }; }
  catch { return defaults; }
}
let cached: ReadingPreferences | undefined;
const listeners = new Set<() => void>();
function snapshot() { if (!cached) { try { cached = parseReadingPreferences(localStorage.getItem(key)); } catch { cached = defaults; } } return cached; }
function subscribe(listener: () => void) {
  listeners.add(listener);
  const storage = (event: StorageEvent) => { if (event.key === key || event.key === null) { cached = undefined; for (const changed of listeners) changed(); } };
  window.addEventListener('storage', storage);
  return () => { listeners.delete(listener); window.removeEventListener('storage', storage); };
}
export function useReadingPreferences() {
  const value = useSyncExternalStore(subscribe, snapshot, () => defaults);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.readingDensity = value.density; root.dataset.readingWidth = value.width;
    root.style.setProperty('--reading-font', `${value.font}px`);
  }, [value]);
  const update = (patch: Partial<ReadingPreferences>) => {
    cached = parseReadingPreferences(JSON.stringify({ ...snapshot(), ...patch }));
    try { localStorage.setItem(key, JSON.stringify(cached)); } catch { /* Preference persistence is optional. */ }
    for (const changed of listeners) changed();
  };
  return { value, update };
}
export function ReadingPreferencesControls() {
  const { value, update } = useReadingPreferences();
  return <details className="reading-preferences"><summary>阅读设置</summary><div>
    <fieldset><legend>密度</legend>{(['compact', 'comfortable'] as const).map(density => <button type="button" key={density} aria-pressed={value.density === density} onClick={() => update({ density })}>{density === 'compact' ? '紧凑' : '舒适'}</button>)}</fieldset>
    <fieldset><legend>字号</legend><button type="button" aria-label="减小正文字号" disabled={value.font <= 13} onClick={() => update({ font: value.font - 1 })}>−</button><output aria-label="正文字号">{value.font}px</output><button type="button" aria-label="增大正文字号" disabled={value.font >= 20} onClick={() => update({ font: value.font + 1 })}>＋</button></fieldset>
    <fieldset><legend>宽度</legend>{(['narrow', 'standard', 'wide'] as const).map(width => <button type="button" key={width} aria-pressed={value.width === width} onClick={() => update({ width })}>{{ narrow: '窄', standard: '标准', wide: '宽' }[width]}</button>)}</fieldset>
    <button type="button" onClick={() => update(defaults)}>恢复默认</button>
  </div></details>;
}
