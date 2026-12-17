/* "Advanced: AI copy-paste" (the user, 2026-11-05: "move away all these copy prompts, copy from AI ... something that is
   actually hidden, since it's not necessary anymore"). Every door that copies a prompt for a chat assistant or pastes its
   answer back (Your AI, Update with AI, the passport set-up steps, Paste a plan) is shown only when this one switch is on.
   Off by default; the flows themselves are unchanged. A per-device preference kept in this browser (deviceNotes). */
import { useEffect, useState } from 'react';
import { readDeviceNote, writeDeviceNote } from './deviceNotes';

const KEY = 'ai_advanced';
const EVT = 'sf-ai-advanced';

export function aiAdvancedOn(): boolean { return readDeviceNote(KEY) === 'on'; }

export function setAiAdvanced(on: boolean): void {
  writeDeviceNote(KEY, on ? 'on' : '');
  try { window.dispatchEvent(new Event(EVT)); } catch { /* no window */ }
}

/** The switch, kept in step across the screens that read it. */
export function useAiAdvanced(): boolean {
  const [on, setOn] = useState(aiAdvancedOn);
  useEffect(() => {
    const f = () => setOn(aiAdvancedOn());
    window.addEventListener(EVT, f);
    return () => window.removeEventListener(EVT, f);
  }, []);
  return on;
}
