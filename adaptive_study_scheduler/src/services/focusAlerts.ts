/* How Focus gets the student's attention when a round ends, and how it keeps time in a background tab (FX2; D-21).

   Measured on the live app (D-21): Google's iframe allows autoplay, so a chime plays even when the tab is hidden --
   provided the AudioContext was started by a click, which `unlockAudio()` does on Start. System notifications are
   DENIED inside that iframe, so they are used only where the browser grants them (the dev server, a top-level page),
   and the app says which it can do. The tab title cannot be changed from inside Google's frame; the pop-out
   (focusPopout.ts) is the on-screen signal that always works. */

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  try {
    if (!ctx || ctx.state === 'closed') {
      const C = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!C) return null;
      ctx = new C();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  } catch { return null; }
}

/** Call from a click (Start, Break now): a context started by a gesture may play later from a hidden tab. */
export function unlockAudio(): void { audio(); }

/** 'round': a rising three-note bell, twice, loud enough to hear over music. 'nudge': one soft note. 'back': two notes. */
export function chime(kind: 'round' | 'nudge' | 'back'): void {
  const c = audio();
  if (!c) return;
  try {
    const t0 = c.currentTime + 0.02;
    const out = c.createGain();
    out.gain.value = kind === 'nudge' ? 0.12 : 0.3;
    out.connect(c.destination);
    const bell = (f: number, at: number, len: number) => {
      const o = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o2.type = 'sine';
      o.frequency.value = f; o2.frequency.value = f * 2.01;
      const g2 = c.createGain(); g2.gain.value = 0.25;
      o.connect(g); o2.connect(g2); g2.connect(g); g.connect(out);
      g.gain.setValueAtTime(0.0001, t0 + at);
      g.gain.exponentialRampToValueAtTime(1, t0 + at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
      o.start(t0 + at); o2.start(t0 + at); o.stop(t0 + at + len + 0.05); o2.stop(t0 + at + len + 0.05);
    };
    if (kind === 'round') {
      [0, 1.4].forEach((rep) => { bell(659.25, rep, 0.9); bell(830.61, rep + 0.18, 0.9); bell(987.77, rep + 0.36, 1.3); });
    } else if (kind === 'back') {
      bell(587.33, 0, 0.6); bell(880, 0.16, 0.9);
    } else {
      bell(523.25, 0, 1.2);
    }
  } catch { /* no audio: the pop-out still shows it */ }
}

export type NotifyState = 'granted' | 'denied' | 'default' | 'unsupported';

export function notifyState(): NotifyState {
  try {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission as NotifyState;
  } catch { return 'unsupported'; }
}

export async function askNotify(): Promise<NotifyState> {
  try {
    if (typeof Notification === 'undefined') return 'unsupported';
    const r = await Notification.requestPermission();
    return r as NotifyState;
  } catch { return notifyState(); }
}

/** A system notification when the browser allows one; otherwise nothing (the chime and the pop-out carry it). */
export function notify(title: string, body: string): boolean {
  try {
    if (notifyState() !== 'granted') return false;
    const n = new Notification(title, { body, tag: 'studyflow-focus', silent: true });
    n.onclick = () => { try { window.focus(); n.close(); } catch { /* ignore */ } };
    return true;
  } catch { return false; }
}

export function vibrate(): void {
  try { navigator.vibrate?.([200, 100, 200]); } catch { /* not a phone */ }
}

/* A ticker that keeps running in a background tab. A dedicated worker's timers are not subject to the intensive
   throttling of hidden pages, and a message from it is handled promptly; if a worker cannot be made (a strict
   sandbox), a plain interval is used and the wall-clock timer (focusSession.ts) still shows the right time, late. */
export function startTicker(onTick: () => void, everyMs = 500): () => void {
  try {
    const src = `setInterval(function(){postMessage(0)},${everyMs});`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = () => onTick();
    return () => { try { w.terminate(); URL.revokeObjectURL(url); } catch { /* ignore */ } };
  } catch {
    const id = setInterval(onTick, everyMs);
    return () => clearInterval(id);
  }
}
