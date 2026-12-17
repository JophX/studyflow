import { serverReplyVerdict } from './backendBridge';
import type { Course } from '../types';

/* DELETING A COURSE FROM THE SETTINGS SCREEN, AS A PURE FLOW.
 *
 * WHY THIS IS NOT A METHOD ON THE COMPONENT. The rollback decision here is the
 * whole subject of the fix that produced `delete_course`'s current reply
 * semantics, and it could not be tested where it lived: a closure inside a React
 * component, reachable only by rendering, asserting on source text. The suite that
 * did cover it (`scratch/test_trash_course_is_a_server_write.js`) greps the
 * handler's source for `const snapshot =` and for two `(snapshot)` restores —
 * implementation shape, not behaviour. That was adequate for its actual subject
 * ("does the delete reach the server at all?" — a wiring question) and silently
 * inadequate for this one ("does the committed state survive two overlapping
 * deletes?" — an async-ordering question). Those are different classes of bug and
 * they need different tools.
 *
 * THE BUG THIS EXISTS TO PREVENT. Every write below is computed from
 * `getCourses()` AT WRITE TIME. The previous version computed each write from the
 * `courses` prop captured when the handler was created, so a handler that started
 * before another removal and finished after it would write back an array that
 * still contained the other course. `delete_course` measures 4-26 s in production
 * (see the note in backendBridge.ts), so two deletes a second apart overlap for
 * tens of seconds and the later-finishing one wins with the older array. The
 * serialized GAS queue does NOT save you here: it orders the requests, not the
 * writes, and it serializes them precisely so the first response lands first —
 * which is the ordering that resurrects.
 *
 * WHAT IS INJECTED AND WHAT IS NOT. `callServer` is the only faked boundary —
 * it is the network. The verdict is NOT injectable: this flow calls the real
 * `serverReplyVerdict` (and through it the real `serverError`), so a test cannot
 * hand it a pre-decided "did it work" boolean. That matters because the entire
 * point of the current `delete_course` contract is that `status: "error"` means
 * "the course is still reachable and rolling back is the truth", and a faked
 * verdict would test the fake instead of that contract. `notify` carries only
 * side effects — toasts — and decides nothing. */
export interface RemoveCourseFlowDeps {
  /** Live read of the committed course list — a ref read, never a captured array. */
  getCourses: () => Course[];
  /** The network boundary. The only thing a test should fake. */
  callServer: (action: string, params: any) => Promise<any>;
  /** Marks this course as having a delete in flight, so a hydrate running before it
   *  settles cannot rebuild it from the backend's still-present container. See the
   *  note on `extractCourses`'s `excludeIds` for the wire trace behind this. */
  markRemoving: (courseId: string) => void;
  /** Clears that mark. Called BEFORE every terminal commit: a rollback must not then
   *  be filtered out of the next hydrate, and a confirmed removal is genuinely gone
   *  from the backend so it no longer needs suppressing. */
  clearRemoving: (courseId: string) => void;
  /** Commit WITHOUT firing a rebalance. Used for both the optimistic removal and
   *  the rollback: firing a rebalance mid-flight re-hydrates a cockpit that still
   *  contains the course. */
  commitOptimistic: (next: Course[]) => void;
  /** Commit AND fire the rebalance. Only correct once the server has confirmed. */
  commitFinal: (next: Course[]) => void;
  notify: {
    failure: (message: string) => void;
    saved: (message: string) => void;
  };
}

export async function removeCourseFlow(
  courseId: string,
  deps: RemoveCourseFlowDeps,
): Promise<void> {
  const target = deps.getCourses().find((c) => c.id === courseId);
  if (!target) return;

  /* Where the course was, so a rollback can put it back THERE rather than at the
   * end. An index is safe to remember in a way a whole array is not: it can be
   * stale (courses ahead of it may have been removed since), but it can never
   * resurrect anything — the splice goes into the CURRENT list.
   *
   * This was caught by the probe, not by review: restoring by appending put the
   * card back at the bottom of the settings grid, where the old snapshot-restore
   * had preserved its position. Correct content, visibly wrong order. */
  const originalIndex = deps.getCourses().findIndex((c) => c.id === courseId);

  /* Restores THIS course only, and only if it is not already present. The previous
   * version replaced the whole array with a remembered snapshot, which undid any
   * OTHER course that had been removed in the meantime — one more route back to
   * the same resurrection. Splicing one course in cannot do that. */
  const restoreThisCourse = () => {
    const current = deps.getCourses();
    if (current.some((c) => c.id === target.id)) return;
    const at = Math.min(originalIndex < 0 ? current.length : originalIndex, current.length);
    const next = current.slice();
    next.splice(at, 0, target);
    deps.commitOptimistic(next);
  };

  /* Marked BEFORE the round trip and cleared before EVERY terminal commit. The mark
   * is what stops a hydrate landing mid-delete from rebuilding the card out of the
   * container the backend has not removed yet — the failure this flow's own
   * write-time computation cannot reach, because it does not travel through the
   * list this flow writes. */
  deps.markRemoving(courseId);

  // 1. Optimistic removal: the card leaves the screen before the round trip.
  deps.commitOptimistic(deps.getCourses().filter((c) => c.id !== courseId));

  let res: any;
  try {
    res = await deps.callServer('delete_course', { courseCode: target.code });
  } catch (err: any) {
    deps.clearRemoving(courseId);
    /* A thrown call means the request did not complete, not that the delete did
     * not happen — `google.script.run` surfaces a lost response through the
     * failure handler, and a timeout is indistinguishable from a refusal here.
     * Restoring is the conservative choice: showing a course that is already gone
     * is recoverable by deleting again, whereas hiding one that is still there
     * leaves the screen lying about the backend. Bounded and known, not solved. */
    restoreThisCourse();
    deps.notify.failure('Course not removed: ' + (err?.message || 'network error'));
    return;
  }

  // 2. The real verdict — imported, never injected.
  const verdict = serverReplyVerdict(res);

  /* Cleared first in every branch. On a rollback the mark MUST be gone before the
     course is restored, or the next hydrate would filter out the very card this
     branch is putting back. */
  deps.clearRemoving(courseId);

  if (!verdict.ok) {
    /* "error" from `delete_course` now means specifically that the course is still
     * reachable from the backend's authoritative sources (a container, a feed or a
     * policy survived), so putting the card back is telling the truth rather than
     * papering over a failure. A partial failure — orphaned lectures — arrives as
     * `status: "success"` with warnings, and deliberately does NOT roll back: the
     * course really is gone, and a card for a course with no schedule is worse than
     * the orphan it would be hiding. */
    restoreThisCourse();
    deps.notify.failure(verdict.message);
    return;
  }

  deps.notify.saved(verdict.message);

  // 3. Confirmed: commit for real and fire the rebalance, from CURRENT state.
  deps.commitFinal(deps.getCourses().filter((c) => c.id !== courseId));
}
