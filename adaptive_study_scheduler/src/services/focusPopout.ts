/* The Focus pop-out: a small window that stays on top of every other application (FX1; D-21).

   Two ways, chosen by what the browser allows HERE, not by guessing the OS:
   - Document Picture-in-Picture (Chrome, Edge, Brave, Opera on Windows, macOS, Linux): a real always-on-top window
     that shows our own buttons. The spec allows it only from a TOP-LEVEL page, and the live app runs inside Google's
     iframe, so there it is unavailable; it is used on the dev server and anywhere the app is top-level.
   - Video Picture-in-Picture (also Firefox and Safari, and inside Google's iframe, which allows it; measured): the
     timer is drawn on a canvas and shown as a video in the browser's own always-on-top window. Its buttons are the
     browser's media buttons: play/pause pauses or resumes, "next" takes a break or goes back to focus, "previous"
     adds five minutes. The window is display plus those buttons; that is what the platform offers. */

export interface PopoutView {
  phase: 'focus' | 'break';
  clock: string;
  title: string;
  line: string;
  /** 0..1 through the round (focus) or through the nudge (break). */
  progress: number;
  running: boolean;
  /** A round just ended: the window lights up until the student acts. */
  alert: boolean;
}

export interface PopoutControls {
  toggle: () => void;
  breakOrBack: () => void;
  plus5: () => void;
}

export function canDocumentPip(): boolean {
  try {
    return 'documentPictureInPicture' in window && window.top === window;
  } catch { return false; }
}

export function canVideoPip(): boolean {
  try { return !!document.pictureInPictureEnabled && typeof HTMLCanvasElement.prototype.captureStream === 'function'; }
  catch { return false; }
}

export function popoutMode(): 'document' | 'video' | null {
  return canDocumentPip() ? 'document' : canVideoPip() ? 'video' : null;
}

interface DocPipApi { requestWindow: (o: { width: number; height: number }) => Promise<Window> }

/** Opens a Document PiP window with the page's styles copied in; returns its mount node. */
export async function openDocumentPip(onClose: () => void): Promise<{ win: Window; mount: HTMLElement }> {
  const api = (window as unknown as { documentPictureInPicture: DocPipApi }).documentPictureInPicture;
  const win = await api.requestWindow({ width: 340, height: 220 });
  document.querySelectorAll('style, link[rel="stylesheet"]').forEach((n) => win.document.head.appendChild(n.cloneNode(true)));
  win.document.documentElement.className = document.documentElement.className;
  const theme = document.documentElement.getAttribute('data-theme');
  if (theme) win.document.documentElement.setAttribute('data-theme', theme);
  win.document.body.style.margin = '0';
  const mount = win.document.createElement('div');
  win.document.body.appendChild(mount);
  win.addEventListener('pagehide', onClose);
  return { win, mount };
}

const COLORS = {
  focus: { bg: '#1f1d1a', fg: '#f5f2ec', dim: '#a8a29a', bar: '#f5f2ec' },
  break: { bg: '#1e3a2f', fg: '#eef7f1', dim: '#9cc3ad', bar: '#7fd1a4' },
  alert: { bg: '#b45309', fg: '#fff8ed', dim: '#fde7c7', bar: '#fff8ed' },
};

/* The open video pop-out outlives the Focus screen (2026-09-30, the student: leaving Focus closed the pop-out and the
   timer). Whoever owns it (FocusView while open, LivePopoutKeeper while away) rebinds it with setHandlers. */
export const popoutHold: { video: VideoPopout | null } = { video: null };

export class VideoPopout {
  private canvas = document.createElement('canvas');
  private video = document.createElement('video');
  private flash = false;
  private open = false;
  private onClose: () => void;
  private controls: PopoutControls;

  constructor(controls: PopoutControls, onClose: () => void) {
    this.controls = controls;
    this.onClose = onClose;
    this.canvas.width = 480; this.canvas.height = 270;
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('aria-hidden', 'true');
    // Kept in the DOM (some browsers refuse PiP for a detached video) but invisible.
    Object.assign(this.video.style, { position: 'fixed', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none', bottom: '0', left: '0' });
  }

  get isOpen(): boolean { return this.open; }

  /** Hands the open window to another owner (Focus to the app-level keeper and back) without closing it. */
  setHandlers(controls: PopoutControls, onClose: () => void): void {
    this.controls = controls;
    this.onClose = onClose;
  }

  async show(view: PopoutView): Promise<void> {
    this.draw(view);
    document.body.appendChild(this.video);
    this.video.srcObject = this.canvas.captureStream(4);
    await this.video.play();
    this.video.addEventListener('leavepictureinpicture', () => this.closed(), { once: true });
    await this.video.requestPictureInPicture();
    this.open = true;
    this.bindMedia();
  }

  close(): void {
    try { if (document.pictureInPictureElement === this.video) document.exitPictureInPicture().catch(() => {}); } catch { /* ignore */ }
    this.closed();
  }

  private closed(): void {
    if (!this.open && !this.video.isConnected) return;
    this.open = false;
    this.unbindMedia();
    try { (this.video.srcObject as MediaStream | null)?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    this.video.srcObject = null;
    this.video.remove();
    this.onClose();
  }

  private bindMedia(): void {
    const ms = navigator.mediaSession;
    if (!ms) return;
    try {
      ms.setActionHandler('play', () => this.controls.toggle());
      ms.setActionHandler('pause', () => this.controls.toggle());
      ms.setActionHandler('nexttrack', () => this.controls.breakOrBack());
      ms.setActionHandler('previoustrack', () => this.controls.plus5());
    } catch { /* an action this browser lacks */ }
  }

  private unbindMedia(): void {
    const ms = navigator.mediaSession;
    if (!ms) return;
    (['play', 'pause', 'nexttrack', 'previoustrack'] as MediaSessionAction[]).forEach((a) => { try { ms.setActionHandler(a, null); } catch { /* ignore */ } });
  }

  draw(view: PopoutView): void {
    const g = this.canvas.getContext('2d');
    if (!g) return;
    /* A steady change, never a blink (2026-09-28: "still flashes me the pomodoro"): the colours alternated on every
       redraw while the alert lasted. Now the alert colour holds for its few seconds, then the calm phase colour. */
    this.flash = false;
    const c = view.alert ? COLORS.alert : COLORS[view.phase];
    const W = this.canvas.width, H = this.canvas.height;
    g.fillStyle = c.bg; g.fillRect(0, 0, W, H);
    g.textAlign = 'center';
    g.fillStyle = c.dim;
    g.font = '600 22px system-ui, -apple-system, Segoe UI, sans-serif';
    g.fillText(view.line + (view.running ? '' : ' · paused'), W / 2, 44);
    g.fillStyle = c.fg;
    g.font = '700 104px ui-monospace, SFMono-Regular, Consolas, monospace';
    g.fillText(view.clock, W / 2, 158);
    g.fillStyle = c.dim;
    g.font = '500 22px system-ui, -apple-system, Segoe UI, sans-serif';
    g.fillText(trim(g, view.title, W - 48), W / 2, 206);
    g.fillStyle = 'rgba(255,255,255,0.15)'; g.fillRect(24, 236, W - 48, 8);
    g.fillStyle = c.bar; g.fillRect(24, 236, Math.round((W - 48) * Math.max(0, Math.min(1, view.progress))), 8);
    if (navigator.mediaSession) {
      try { navigator.mediaSession.playbackState = view.running ? 'playing' : 'paused'; } catch { /* ignore */ }
    }
  }
}

function trim(g: CanvasRenderingContext2D, s: string, max: number): string {
  if (g.measureText(s).width <= max) return s;
  let t = s;
  while (t.length > 1 && g.measureText(t + '…').width > max) t = t.slice(0, -1);
  return t + '…';
}
