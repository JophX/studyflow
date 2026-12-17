/* SETTINGS REGISTRY: the view-model behind Settings (P7-2; the only settings screen since Era 3).
 *
 * The backend's parameter registry (rules.js PARAM_REGISTRY) is the one table of every knob the planner reads. The
 * `get_system_settings` reply carries it as groups of rows, each with its label, unit, range, default, the stored
 * value and the value the planner actually uses, whether the knob is in force at all, and why a stored value was
 * refused. This module turns that reply into rows a screen can draw and a `save_system_settings` reply into what
 * each row should say, with no React and no transport in it, so a probe can drive it with the server's real replies.
 *
 * The server is the only judge of a value. A save is atomic there: one refused value and nothing is written, so a
 * refusal marks its own row and leaves every draft in place for the user to fix. */

export type SettingControl = 'stepper' | 'chips' | 'select' | 'time' | 'toggle';
export type SettingValue = number | string | boolean;

export interface SettingRow {
  key: string;
  /** the name save_system_settings takes; null for a knob the screen may not write */
  store: string | null;
  label: string;
  unit: string | null;
  note: string | null;
  control: SettingControl;
  options: SettingValue[] | null;
  min: number | null;
  max: number | null;
  step: number;
  def: SettingValue;
  /** the stored value, or the default when nothing is stored */
  current: SettingValue;
  isSet: boolean;
  editable: boolean;
  /** false: the planner does not read this knob yet, so changing it changes nothing */
  inForce: boolean;
  /** While All-in is on, what the planner uses instead of this value (null when it is in force) */
  liftedBy: string | null;
  /** the server's reason a stored value is being ignored, or null */
  storedRejection: string | null;
  advanced: boolean;
  /** "15 to 180 min, default 50" */
  rangeLine: string;
}

export interface SettingGroup { id: string; title: string; note: string | null; rows: SettingRow[] }

function fmt(v: SettingValue | null | undefined, unit?: string | null): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  return unit ? `${v} ${unit}` : String(v);
}

function rangeLine(p: any): string {
  const parts: string[] = [];
  if (typeof p.min === 'number' && typeof p.max === 'number') parts.push(`${p.min} to ${fmt(p.max, p.unit)}`);
  else if (typeof p.min === 'number') parts.push(`at least ${fmt(p.min, p.unit)}`);
  else if (typeof p.max === 'number') parts.push(`at most ${fmt(p.max, p.unit)}`);
  if (p.def !== undefined && p.def !== null) parts.push(`default ${fmt(p.def, p.unit)}`);
  return parts.join(', ');
}

const CONTROLS = new Set<SettingControl>(['stepper', 'chips', 'select', 'time', 'toggle']);

export function toSettingGroups(reply: any): SettingGroup[] {
  const groups: any[] = (reply && reply.registry && Array.isArray(reply.registry.groups)) ? reply.registry.groups : [];
  return groups
    .filter((g) => g && g.id && Array.isArray(g.params))
    .map((g) => ({
      id: String(g.id),
      title: String(g.title || g.id),
      note: g.note ? String(g.note) : null,
      rows: g.params.filter((p: any) => p && p.key).map((p: any): SettingRow => ({
        key: String(p.key),
        store: p.store ? String(p.store) : null,
        label: String(p.label || p.key),
        unit: p.unit || null,
        note: p.note || null,
        control: CONTROLS.has(p.control) ? p.control : 'stepper',
        options: Array.isArray(p.options) ? p.options : null,
        min: typeof p.min === 'number' ? p.min : null,
        max: typeof p.max === 'number' ? p.max : null,
        step: typeof p.step === 'number' && p.step > 0 ? p.step : 1,
        def: p.def,
        current: p.current !== undefined && p.current !== null ? p.current : p.def,
        isSet: !!p.isSet,
        editable: !!p.editable && !!p.store,
        inForce: p.inForce !== false,
        liftedBy: typeof p.liftedBy === 'string' && p.liftedBy ? p.liftedBy : null,
        storedRejection: p.rejected ? String(p.rejected) : null,
        advanced: p.tier === 'advanced' || p.tier === 'internal',
        rangeLine: rangeLine(p),
      })),
    }));
}

/** A typed value from what a control produced; null when it is not a value at all (an empty number box). */
export function parseDraft(row: SettingRow, raw: unknown): SettingValue | null {
  if (row.control === 'toggle') return !!raw;
  if (row.control === 'time' || row.control === 'select') {
    const s = String(raw ?? '').trim();
    return s ? s : null;
  }
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Drafts that differ from what is stored: the only values a save sends. */
export function changedDrafts(rows: SettingRow[], drafts: Record<string, unknown>): Record<string, SettingValue> {
  const out: Record<string, SettingValue> = {};
  for (const row of rows) {
    if (!row.editable || !row.store || !(row.store in drafts)) continue;
    const v = parseDraft(row, drafts[row.store]);
    if (v === null || v === row.current) continue;
    out[row.store] = v;
  }
  return out;
}

export function saveParams(values: Record<string, SettingValue>): { policies: Record<string, SettingValue> } {
  return { policies: { ...values } };
}

/** Back to the default: the stored value is removed, not overwritten with a copy of the default. */
export function resetParams(row: SettingRow): { ok: true; params: { policies: {}; reset: string[] } } | { ok: false; message: string } {
  if (!row.editable || !row.store) return { ok: false, message: 'This setting cannot be changed here.' };
  if (!row.isSet) return { ok: false, message: 'This setting is already at its default.' };
  return { ok: true, params: { policies: {}, reset: [row.store] } };
}

export interface SaveOutcome {
  ok: boolean;
  /** the line the screen shows for the save as a whole */
  message: string;
  /** store key -> the server's reason, for each value it refused */
  rowErrors: Record<string, string>;
  savedKeys: string[];
  resetKeys: string[];
  /** names the server did not recognise, so it stored nothing for them */
  ignoredKeys: string[];
}

/** What a save_system_settings or update_system_settings reply means for the screen. */
export function readSaveReply(reply: any): SaveOutcome {
  const rowErrors: Record<string, string> = {};
  const rejected: any[] = (reply && Array.isArray(reply.rejected)) ? reply.rejected : [];
  for (const r of rejected) if (r && r.key) rowErrors[String(r.key)] = String(r.reason || 'Refused.');
  const ignoredKeys: string[] = (reply && Array.isArray(reply.ignoredKeys)) ? reply.ignoredKeys.map(String) : [];
  if (reply && reply.status === 'success') {
    const savedKeys = Array.isArray(reply.savedKeys) ? reply.savedKeys.map(String) : [];
    const resetKeys = Array.isArray(reply.resetKeys) ? reply.resetKeys.map(String) : [];
    const n = savedKeys.length + resetKeys.length;
    let message = n === 1 ? 'Saved 1 setting.' : `Saved ${n} settings.`;
    if (ignoredKeys.length) message += ` Not recognised, so not saved: ${ignoredKeys.join(', ')}.`;
    return { ok: ignoredKeys.length === 0, message, rowErrors, savedKeys, resetKeys, ignoredKeys };
  }
  const why = (reply && (reply.message || reply.error)) || 'The server did not save the settings.';
  const message = reply && reply.status === 'busy'
    ? String(why)
    : `Nothing was saved. ${String(why)}`;
  return { ok: false, message, rowErrors, savedKeys: [], resetKeys: [], ignoredKeys };
}

/** The opposite of a settings save, from the rows as they were before it: a value that was stored goes back to that
    value, a value that was the default is reset. Only the keys the save actually touched are included. */
export function inverseSave(rowsBefore: SettingRow[], touched: string[]): { policies: Record<string, unknown>; reset: string[] } {
  const policies: Record<string, unknown> = {};
  const reset: string[] = [];
  for (const k of touched) {
    const row = rowsBefore.find((r) => r.store === k || r.key === k);
    if (!row) continue;
    if (row.isSet) policies[row.store || row.key] = row.current;
    else reset.push(row.store || row.key);
  }
  return { policies, reset };
}
