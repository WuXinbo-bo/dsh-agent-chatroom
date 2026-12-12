import { useEffect, useMemo, useState } from "react";

type Disclosures = Record<string, Record<string, boolean>>;

function readDisclosures(key: string): Disclosures {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(key) || "{}");
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => v && typeof v === "object" && Object.values(v).every(item => typeof item === "boolean")));
  } catch { return {}; }
}

/** Only UI preferences are saved. Event bodies and command output stay in the native history. */
export function useActivityDisclosures(taskId: string, root: string) {
  const storageKey = `metacode.group.disclosures:${JSON.stringify([taskId, root])}`;
  const stored = useMemo(() => readDisclosures(storageKey), [storageKey]);
  const [saved, setSaved] = useState(() => ({ key: storageKey, values: stored }));
  const values = saved.key === storageKey ? saved.values : stored;
  useEffect(() => {
    // A reused task panel must load the new task before persisting anything.
    if (saved.key !== storageKey) { setSaved({ key: storageKey, values: stored }); return; }
    try { sessionStorage.setItem(storageKey, JSON.stringify(values)); } catch { /* In-memory disclosure still works. */ }
  }, [storageKey, saved, stored, values]);
  function change(id: string, key: string, open: boolean) {
    setSaved(prior => {
      const current = prior.key === storageKey ? prior.values : stored;
      return current[id]?.[key] === open && prior.key === storageKey ? prior : { key: storageKey, values: { ...current, [id]: { ...current[id], [key]: open } } };
    });
  }
  return { values, change };
}
