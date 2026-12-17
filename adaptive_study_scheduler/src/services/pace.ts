/* The pace menu and the engine's energy level, in one table.

   The engine's FATIGUE_SCORE runs 1 (Very Low energy: 2.5h cap, half-length blocks, low-effort work only) to
   5 (Very High: 6h cap) -- rules.js FATIGUE_PROFILES and the FATIGUE_CAP_HOURS_1..5 settings. The app used to send
   it the other way round (Push = 1, Rest day = 5), so choosing Push throttled the day and Rest day opened it up.
   Both directions of the bridge live here now, and the hours the menu shows are the engine's own caps, read from
   the settings registry rather than typed out. Pure. */
import type { DailyCapacityMode } from '../types';
import { fmtDuration } from './duration';

/** The energy level each pace sets. Rest day also clears today's remaining blocks (pause_today). */
export const PACE_ENERGY: Record<DailyCapacityMode, number> = { off: 1, light: 2, standard: 3, deep: 5 };

/** The pace a stored energy level reads back as. 4 has no menu entry of its own and reads as Standard. */
export function paceFromEnergy(score: number | undefined): DailyCapacityMode {
  if (typeof score !== 'number' || !isFinite(score)) return 'standard';
  if (score <= 1) return 'off';
  if (score <= 2) return 'light';
  if (score >= 5) return 'deep';
  return 'standard';
}

/** The engine's shipped caps (FATIGUE_CAP_HOURS_1..5 defaults), used until the settings read answers. */
export const DEFAULT_ENERGY_CAP_HOURS: Record<number, number> = { 1: 2.5, 2: 3.5, 3: 5.0, 4: 5.5, 5: 6.0 };

/** The daily study cap per energy level, from a get_system_settings reply (effective values). */
export function energyCapsFromSettings(res: any): Record<number, number> {
  const out = { ...DEFAULT_ENERGY_CAP_HOURS };
  const groups: any[] = res?.registry?.groups || [];
  for (const g of groups) {
    for (const p of g.params || []) {
      const m = /^FATIGUE_CAP_HOURS_([1-5])$/.exec(String(p.key || ''));
      const v = p.effectiveValue ?? p.current ?? p.def;
      if (m && typeof v === 'number' && isFinite(v) && v > 0) out[Number(m[1])] = v;
    }
  }
  return out;
}

/** Study minutes a pace allows today: the engine's cap for its energy level, and none on a rest day. */
export function paceCapMinutes(mode: DailyCapacityMode, caps: Record<number, number>): number {
  if (mode === 'off') return 0;
  return Math.round((caps[PACE_ENERGY[mode]] ?? DEFAULT_ENERGY_CAP_HOURS[PACE_ENERGY[mode]]) * 60);
}

/* THE PACE HOLDS EVERY DAY (Q103, 2026-10-09, the student: "I want to use push day ... but it is broken, fix it and all
   the other days as well"). The server applies the pace to every day, as the day's limit in whole blocks
   (rules.js resolvePlanPace), and sends what a day holds at each pace on the cockpit (get_cockpit_state.pace). Every
   screen says those figures. Standard: its hours within "Maximum chunks per day"; Light: at least a block less; Push:
   its own hours, past the maximum (all three read 3 h 20 min). */
export type ServerPaceMode = 'light' | 'standard' | 'push';
export interface ServerPace {
  mode: ServerPaceMode;
  level: number;
  limitMin: number;
  limitChunks: number;
  chunkMin: number;
  restToday?: boolean;
  allIn?: boolean;
  byMode?: Partial<Record<ServerPaceMode, { level: number; hours: number; limitChunks: number; limitMin: number }>>;
}

const SERVER_MODE: Record<DailyCapacityMode, ServerPaceMode | null> = { off: null, light: 'light', standard: 'standard', deep: 'push' };

/** Minutes a day holds at a pace, on every day it is in force: the server's figure when it has sent one, else the same
    rule here (the server's resolvePlanPace): Standard its hours within the maximum, Light at least a block less, Push its
    own hours past it. Rest: none. */
export function paceDayMinutes(mode: DailyCapacityMode, caps: Record<number, number>, server?: ServerPace | null, chunkMin = 50, maxChunks = 4): number {
  if (mode === 'off') return 0;
  const k = SERVER_MODE[mode];
  const s = k && server && server.byMode ? server.byMode[k] : null;
  if (s && s.limitMin > 0) return s.limitMin;
  const unit = server && server.chunkMin > 0 ? server.chunkMin : chunkMin > 0 ? chunkMin : 50;
  const own = (level: number) => Math.max(1, Math.floor(((caps[level] ?? DEFAULT_ENERGY_CAP_HOURS[level]) * 60) / unit + 1e-9));
  const std = Math.min(own(PACE_ENERGY.standard), Math.max(1, Math.floor(maxChunks)));
  const blocks = mode === 'standard' ? std : mode === 'light' ? Math.max(1, Math.min(own(PACE_ENERGY.light), std - 1)) : Math.max(own(PACE_ENERGY.deep), std);
  return blocks * unit;
}

/** Blocks a day holds at a pace (its minutes in whole chunks), and the baseline it aims for: a Push day is always full. */
export function paceDayChunks(mode: DailyCapacityMode, caps: Record<number, number>, server?: ServerPace | null, chunkMin = 50, maxChunks = 4): number {
  const unit = server && server.chunkMin > 0 ? server.chunkMin : chunkMin > 0 ? chunkMin : 50;
  return Math.round(paceDayMinutes(mode, caps, server, unit, maxChunks) / unit);
}

/** "5h", "3h 30m", "0m". */
/** A duration in the app's one way (duration.ts, Q63). */
export function fmtHours(minutes: number): string {
  return fmtDuration(minutes);
}
