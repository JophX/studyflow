/* Per-device conveniences that the planner never reads: the focus scratchpad (one pad per block) and the chosen focus
   sound and volume. They stay in this browser, as they always did, under the keys the old deep work room used, so
   notes written there are still here. Every access is guarded: storage can be off in a private window. */
const PREFIX = 'studyflow_';

export function readDeviceNote(key: string): string | null {
  try { return localStorage.getItem(PREFIX + key); } catch { return null; }
}

export function writeDeviceNote(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(PREFIX + key, value);
    else localStorage.removeItem(PREFIX + key);
  } catch { /* storage off */ }
}
