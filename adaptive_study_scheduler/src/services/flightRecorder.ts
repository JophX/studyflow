/**
 * FlightRecorder — a rolling in-memory trace of what the app actually did.
 *
 * WHY A RING BUFFER AND NOT A LOG. The failures this exists for are the ones
 * that leave no trace: a day that renders empty while the cockpit holds items,
 * a filter that matches nothing because two date keys disagree by a day. In
 * those cases nothing throws and nothing is logged — the screen is simply
 * blank — so the question afterwards is "what was in hand when it rendered",
 * and the answer has to have been captured BEFORE it was known to matter.
 *
 * 100 events is deliberate and small. This is a diagnostic aid, not telemetry:
 * it holds the recent past in memory, is never persisted, never sent anywhere,
 * and is gone on reload. A bigger buffer would only make `dump()` harder to
 * read at exactly the moment someone is looking at it.
 *
 * EVERY METHOD IS TOTAL. `record` may be called from a render path, so it must
 * not throw on a payload it cannot serialise (a cyclic object, a DOM node, an
 * Event). A recorder that breaks the thing it is recording is worse than none.
 */

export interface FlightEvent {
  timestamp: string;
  type: string;
  payload: any;
}

const MAX_EVENTS = 100;

/** A payload reduced to something `console` can print without exploding. */
function summarise(payload: any): any {
  if (payload === null || payload === undefined) return payload;
  const t = typeof payload;
  if (t === 'string' || t === 'number' || t === 'boolean') return payload;
  if (t === 'function') return '[function]';
  try {
    const asArray = Array.isArray(payload) ? payload : null;
    if (asArray) return `[Array(${asArray.length})]`;
    if (typeof payload === 'object') {
      const keys = Object.keys(payload);
      const out: Record<string, any> = {};
      for (const k of keys.slice(0, 12)) {
        const v = payload[k];
        out[k] = (v === null || typeof v !== 'object') ? v : Array.isArray(v) ? `[Array(${v.length})]` : '[object]';
      }
      if (keys.length > 12) out['…'] = `${keys.length - 12} more`;
      return out;
    }
  } catch {
    /* A getter that throws, a proxy that refuses — print the type and move on. */
  }
  return `[${t}]`;
}

export class FlightRecorder {
  private buffer: FlightEvent[] = [];
  private readonly maxEvents: number;

  constructor(maxEvents: number = MAX_EVENTS) {
    this.maxEvents = maxEvents > 0 ? maxEvents : MAX_EVENTS;
  }

  /**
   * Append one event and echo it. The echo is `console.debug` rather than
   * `log` on purpose: a recorder that shouts during normal operation is a
   * recorder people turn off, and the buffer is the part that matters.
   */
  record(type: string, payload: any): FlightEvent {
    const event: FlightEvent = {
      timestamp: new Date().toISOString(),
      type: String(type),
      payload,
    };
    this.buffer.push(event);
    if (this.buffer.length > this.maxEvents) {
      this.buffer.splice(0, this.buffer.length - this.maxEvents);
    }
    try {
      console.debug('[FlightRecorder]', type, summarise(payload));
    } catch {
      /* console itself can be unavailable or overridden; the buffer stands. */
    }
    return event;
  }

  /**
   * The most serious thing this module does: a day rendered with nothing on it.
   *
   * `totalItems` is the count the cockpit actually held and `availableKeys` the
   * day keys those items carried, so the warning distinguishes the two causes
   * that look identical on screen — an empty cockpit, and a cockpit full of
   * items keyed to days the view is not asking for. Without the second list the
   * warning would only say "empty", which is the symptom and not the finding.
   */
  warnEmptyDay(selectedKey: string, totalItems: number, availableKeys: string[]): void {
    const keys = Array.isArray(availableKeys) ? availableKeys : [];
    const unique = Array.from(new Set(keys)).sort();
    /* Into the buffer as well as the console. The warning is the part a human
       sees live; the BUFFER is the part that survives to the next `dump()`,
       which is what makes an empty day reported at 09:00 still answerable at
       11:00 when someone finally looks. `record` echoes it as a debug line too,
       so the trace and the console do not disagree about what happened. */
    this.record('EMPTY_DAY_RENDER', {
      selectedKey,
      totalItems,
      availableKeys: unique,
    });
    try {
      console.warn(
        '[FlightRecorder ⚠️ EMPTY DAY RENDER]',
        `selected=${selectedKey}`,
        `totalItems=${totalItems}`,
        `availableKeys=${unique.length ? unique.slice(0, 12).join(', ') : '(none)'}`,
        totalItems > 0
          ? '→ the data is present but keyed to other days: check the date-key derivation'
          : '→ nothing was loaded: check the cockpit fetch and hydration'
      );
    } catch {
      /* see record() */
    }
  }

  /** Print the buffer as a table and hand it back. */
  dump(): FlightEvent[] {
    try {
      console.table(
        this.buffer.map((e) => ({ timestamp: e.timestamp, type: e.type, payload: summarise(e.payload) }))
      );
    } catch {
      /* A console without `table` — the return value is the contract. */
    }
    return this.buffer.slice();
  }

  /** The buffer without printing. */
  events(): FlightEvent[] {
    return this.buffer.slice();
  }

  size(): number {
    return this.buffer.length;
  }

  clear(): void {
    this.buffer = [];
  }
}

/** The singleton. One trace per page, shared by every caller. */
export const flightRecorder = new FlightRecorder();

/* Global handle, so a terminal or a browser console can reach the trace without
   importing anything. Guarded because this module is also loaded under Node by
   the probe, where `window` does not exist. */
declare const window: any;
if (typeof window !== 'undefined') {
  try {
    window.__STUDYFLOW_RECORDER__ = flightRecorder;
  } catch {
    /* a frozen or absent window is not a reason to fail the import */
  }
}
