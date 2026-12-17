/* The one path a change takes (Era 3, universal undo). Every command the app sends goes through `send`, and every
   command that changes the plan names its opposite, which the toast's Undo runs. There is no second write path:
   a screen that changes something asks App for a command, App runs it here, and the reply decides what is said.

   INVERSES is the table of opposites, kept as data so a probe can check that every inverse the app relies on is an
   action the server actually serves (probe_e4_store.js). A command missing from it has no Undo, on purpose: a
   deletion that previews first (course removal), a sync, a question for handledning. */

import { callServer, callServerDurable, serverError } from './backendBridge';

export const INVERSES: Record<string, string> = {
  reflect_session: 'reflect_session', // done <-> undone, flow/stuck <-> the note before (or clear)
  update_task: 'update_task', // completed true <-> false, estimate +h <-> -h, count set <-> previous
  mark_lecture: 'mark_lecture', // missed <-> attended (only what the app itself recorded)
  set_energy: 'set_energy', // today's pace <-> the previous pace
  defer_session: 'move_block', // pushed to tomorrow <-> back to where it was
  pause_today: 'resume_today', // rest of today off <-> today's plan back
  add_task: 'delete_task', // added <-> removed
  delete_task: 'restore_task', // removed <-> restored from its tombstone
  create_event: 'delete_event', // an event StudyFlow created <-> removed
  delete_event: 'create_event', // an event removed from the inspector <-> the same event again
  customize_lecture: 'customize_lecture', // this event's preparation <-> what it was
  update_course_policy: 'update_course_policy', // a rule <-> its previous value
  repay_debt: 'add_debt', // catch-up logged <-> owed again
  dismiss_debt: 'restore_debt', // a debt removed <-> that exact record back
  do_today: 'do_today', // asked for today <-> the request taken back (clear)
  lean_in: 'lean_in', // focus on this for some days <-> the focus taken back (clear)
  skip_task: 'skip_task', // work skipped <-> brought back (restore)
  set_item_kind: 'set_item_kind', // "not an exam" <-> the previous answer and the preparation back (restore)
  /* resolve_triage has none on purpose: an answer can delete a task and teaches the classifier a keyword, which is
     not one opposite action. */
};

export interface Outcome {
  ok: boolean;
  message: string;
  res?: any;
  /** kept on this device, to be sent when the connection is back (Q65): drawn, held, not yet the server's */
  queued?: boolean;
  /** Runs the opposite command; resolves to what to say, rejects with the reason. */
  undo?: () => Promise<string>;
}

/** The error in a reply, including the ones nested in `result` by the older day-control actions. */
export function replyError(res: any): string | null {
  const top = serverError(res);
  if (top) return top;
  const inner = res && res.result;
  if (inner && typeof inner === 'object' && (inner.status === 'error' || inner.status === 'busy')) return String(inner.message || 'The action failed.');
  if (inner && inner.status === 'warning') return String(inner.message || 'Nothing to do.');
  return null;
}

/**
 * Send one command. `ok` words the success from the reply; `inverse`, when given, builds the opposite command from
 * the reply (the reply carries what the inverse needs, e.g. where a moved block was).
 */
export async function send(
  action: string,
  params: Record<string, unknown>,
  ok: (res: any) => string,
  inverse?: (res: any) => { action: string; params: Record<string, unknown>; said: string } | null,
): Promise<Outcome> {
  let res: any;
  try {
    res = await callServerDurable(action, params);
  } catch (e: any) {
    return { ok: false, message: 'Not saved: ' + (e?.message || 'check the connection.') };
  }
  if (res && res.queued) return { ok: true, queued: true, message: res.reason === 'busy' ? 'The planner is busy: not saved yet, sent again shortly.' : 'No connection: kept on this device and sent when it is back.', res };
  const err = replyError(res);
  if (err) return { ok: false, message: 'Not saved: ' + err, res };
  const inv = inverse ? inverse(res) : null;
  return {
    ok: true,
    message: ok(res),
    res,
    undo: inv
      ? async () => {
          const back = await callServer(inv.action, inv.params);
          const e2 = replyError(back);
          if (e2) throw new Error(e2);
          return inv.said;
        }
      : undefined,
  };
}
