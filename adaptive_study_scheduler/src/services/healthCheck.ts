/* HEALTH CHECK: the view-model behind the Health tab of BackendDiagnosticsModal (P7-5).
 *
 * `integrity_scan` is a pure read of the whole store (entity_registry.js integrityScan): each finding has a stable
 * code, a severity, the store and key it is about, and the server's own detail. `repair_integrity` is a DRY RUN unless
 * told otherwise and returns the plan it would carry out; index drift is rebuilt (nothing is lost), dangling records
 * are deleted only when purge includes "dangling", and a task under an unknown course is never removed. This module
 * turns those replies into rows and a plan in words, and decides when the real repair may be offered: only after a
 * dry run of exactly the same choice, which has something to do. No React and no transport, so a probe can drive it
 * with the server's real replies. */

export type Severity = 'error' | 'warn' | 'info';

export interface HealthRow { code: string; severity: Severity; what: string; key: string; detail: string; fixable: 'rebuild' | 'purge' | 'no' }

export interface HealthReport {
  ok: boolean;
  clean: boolean;
  rows: HealthRow[];
  counts: { error: number; warn: number; info: number };
  message: string;
}

const CODE_WORDS: Record<string, string> = {
  index_dangling: 'An index lists a record that does not exist',
  record_unindexed: 'A record exists that its index does not list, so nothing can see it',
  index_corrupt: 'An index is not readable',
  session_unknown_course: 'A study or catch-up record belongs to a course that does not exist',
  session_missing_task: 'A study block points at a task that does not exist',
  task_unknown_course: 'A task is filed under a course that does not exist (it may be your own, so it is never removed)',
  uid_unknown_feed: 'A TimeEdit event row belongs to a feed that is no longer configured',
  block_map_orphan: 'A pre-read or review row has no study record behind it',
  oversize_value: 'A stored value is close to the 9 KB limit',
  policy_rejected: 'A stored setting is being ignored, so its default is used',
  policy_store_corrupt: 'The settings store is not readable',
};
const REBUILD = new Set(['index_dangling', 'record_unindexed']);
const PURGE = new Set(['session_unknown_course', 'session_missing_task', 'uid_unknown_feed', 'block_map_orphan']);
const ORDER: Record<Severity, number> = { error: 0, warn: 1, info: 2 };

const sev = (s: unknown): Severity => (s === 'error' || s === 'warn' || s === 'info' ? s : 'warn');

export function toHealthReport(reply: any): HealthReport {
  const result = reply && reply.result;
  if (!reply || reply.status !== 'success' || !result) {
    return { ok: false, clean: false, rows: [], counts: { error: 0, warn: 0, info: 0 },
      message: String((reply && (reply.message || reply.error)) || 'The health check did not run.') };
  }
  const findings: any[] = Array.isArray(result.findings) ? result.findings : [];
  const rows: HealthRow[] = findings.filter((f) => f && f.code).map((f): HealthRow => ({
    code: String(f.code),
    severity: sev(f.severity),
    what: CODE_WORDS[f.code] || String(f.code).replace(/_/g, ' '),
    key: String(f.key ?? ''),
    detail: String(f.detail ?? ''),
    fixable: REBUILD.has(f.code) ? 'rebuild' : PURGE.has(f.code) ? 'purge' : 'no',
  })).sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const counts = { error: 0, warn: 0, info: 0 };
  rows.forEach((r) => { counts[r.severity]++; });
  const clean = rows.length === 0;
  return { ok: true, clean, rows, counts, message: clean ? 'No problems found.' : `${rows.length} problem${rows.length === 1 ? '' : 's'} found.` };
}

export interface RepairChoice { purgeDangling: boolean }

export function dryRunParams(choice: RepairChoice): { dryRun: true; purge: string[] } {
  return { dryRun: true, purge: choice.purgeDangling ? ['dangling'] : [] };
}

export interface RepairPlan {
  ok: boolean;
  dryRun: boolean;
  steps: string[];
  /** residue of older bugs the repair also clears (leaked blocks, duplicate tasks, junk groups) */
  residue: string[];
  /** the choice this plan was made for; the real repair must use the same one */
  choice: RepairChoice;
  message: string;
}

const ACTION_WORDS: Record<string, string> = {
  unindex: 'Remove from its index',
  reindex: 'Add back to its index',
  delete_session: 'Delete the study or catch-up record',
  delete_uid_row: 'Delete the TimeEdit event row',
  delete_block_map_row: 'Delete the pre-read or review row',
};

function residueLines(res: any): string[] {
  if (!res) return [];
  const len = (x: any) => (Array.isArray(x) ? x.length : 0);
  const out: string[] = [];
  const t = res.tasks || {}, c = res.containers || {}, p = res.policies || {};
  if (len(t.delete)) out.push(`Delete ${len(t.delete)} leftover task record${len(t.delete) === 1 ? '' : 's'}`);
  if (len(t.merge)) out.push(`Merge ${len(t.merge)} duplicate task${len(t.merge) === 1 ? '' : 's'}`);
  if (len(t.fixCourse)) out.push(`Correct the course on ${len(t.fixCourse)} task${len(t.fixCourse) === 1 ? '' : 's'}`);
  if (len(c.delete)) out.push(`Delete ${len(c.delete)} junk group${len(c.delete) === 1 ? '' : 's'}`);
  if (len(p.delete)) out.push(`Delete ${len(p.delete)} leftover course polic${len(p.delete) === 1 ? 'y' : 'ies'}`);
  return out;
}

export function toRepairPlan(reply: any, choice: RepairChoice): RepairPlan {
  const rep = reply && reply.report;
  if (!reply || reply.status !== 'success' || !rep) {
    return { ok: false, dryRun: false, steps: [], residue: [], choice,
      message: String((reply && (reply.message || reply.error || (rep && rep.message))) || 'The repair plan did not load.') };
  }
  const actions: any[] = Array.isArray(rep.actions) ? rep.actions : [];
  const steps = actions.map((a) => `${ACTION_WORDS[a.action] || a.action}: ${a.key}`);
  const residue = residueLines(rep.residue);
  const n = steps.length + residue.length;
  return {
    ok: true,
    dryRun: rep.dryRun === true,
    steps,
    residue,
    choice,
    message: n === 0 ? 'The repair has nothing to do.' + (choice.purgeDangling ? '' : ' Records that point at nothing are only removed when you include them.')
      : `The repair would make ${n} change${n === 1 ? '' : 's'}. Nothing has been changed yet.`,
  };
}

/** The real repair, offered only for a dry run of the same choice that had something to do. */
export function applyParams(plan: RepairPlan | null, choice: RepairChoice):
  { ok: true; params: { dryRun: false; purge: string[] } } | { ok: false; message: string } {
  if (!plan || !plan.ok || !plan.dryRun) return { ok: false, message: 'Run the dry run first.' };
  if (plan.choice.purgeDangling !== choice.purgeDangling) return { ok: false, message: 'The choice changed since the dry run. Run it again.' };
  if (plan.steps.length + plan.residue.length === 0) return { ok: false, message: 'The repair has nothing to do.' };
  return { ok: true, params: { dryRun: false, purge: choice.purgeDangling ? ['dangling'] : [] } };
}

export function toRepairResult(reply: any): { ok: boolean; message: string } {
  const rep = reply && reply.report;
  if (reply && reply.status === 'success' && rep && rep.dryRun === false && rep.status === 'ok') {
    const n = (Array.isArray(rep.actions) ? rep.actions.length : 0) + residueLines(rep.residue).length;
    return { ok: true, message: `Repaired: ${n} change${n === 1 ? '' : 's'} made. Run the check again to confirm.` };
  }
  const why = (rep && (rep.message || rep.error)) || (reply && (reply.message || reply.error)) || 'The repair did not run.';
  return { ok: false, message: (reply && reply.status === 'busy') || (rep && rep.status === 'busy') ? String(why) : `Nothing was repaired. ${String(why)}` };
}
