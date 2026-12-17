import { useCallback, useRef, useState } from 'react';
import type { DailyCapacityMode, Course } from '../types';

export interface RebalanceArgs {
  dailyCapacity?: DailyCapacityMode;
  catchUpMinutes?: number;
  courses?: Course[];
  /**
   * Ask the backend engine to forward-pack existing study blocks into earlier
   * whitespace. Run-scoped: the engine reads it from the call, never from the
   * stored policy bag, so a compaction is a decision about one run rather than a
   * mode the app enters.
   */
  compact?: boolean;
  /** Say "Plan updated." when it lands (a replan the student asked for); otherwise a success is silent. */
  announce?: boolean;
}

interface UseRebalanceQueueOptions {
  run: (args: RebalanceArgs) => Promise<void>;
}

/**
 * Queue-of-One (Trailing Edge) Runner:
 * - At most ONE backend rebalance call is in flight.
 * - Any trigger arriving while in-flight is saved into `pendingArgsRef`.
 * - When the in-flight call resolves, if a pending request exists, exactly ONE
 *   follow-up call executes with the latest consolidated arguments.
 *
 * WHY A QUEUE AND NOT A DEBOUNCE. A rebalance takes up to a minute on the
 * backend, and `App.tsx` triggers it from ~19 places — every course edit, every
 * capacity change, every sync. Several of those places fire in the same tick as
 * the save that precedes them, so the old plain call left stacked 60-second jobs
 * racing to hydrate the cockpit; the last to land won, which is not the same as
 * the newest winning. A debounce would still let the burst through after the
 * quiet period; this guarantees one at a time and collapses the burst into a
 * single trailing run carrying the newest arguments.
 *
 * WHAT IT DOES NOT DO. It does not merge `courses` element-wise — the trailing
 * call takes the newest list wholesale, which is what we want (a course added
 * then removed during the in-flight run must not be resurrected by a union).
 */
export function useRebalanceQueue({ run }: UseRebalanceQueueOptions) {
  const [isRebalancing, setIsRebalancing] = useState(false);
  const inFlightRef = useRef(false);
  const pendingArgsRef = useRef<RebalanceArgs | undefined>(undefined);

  const trigger = useCallback(
    async (args: RebalanceArgs = {}) => {
      if (inFlightRef.current) {
        pendingArgsRef.current = {
          ...pendingArgsRef.current,
          ...args,
          /* `compact` is the one argument that is NOT inherited by the trailing
             run. Every other field is a statement about the desired end state --
             the newest capacity, the newest course list -- so carrying it
             forward is what "consolidated arguments" means. `compact` is a
             request to perform an action, and a plain rebalance that arrives
             while a compaction is in flight is a different request, not a newer
             version of the same one. Without this line the plain trigger's `{}`
             would spread over the pending bag, leave `compact` untouched, and
             run the student's ordinary rebalance as a compaction. */
          compact: args.compact === true,
          // a replan someone asked to hear about stays announced when a silent one folds into it
          announce: !!(pendingArgsRef.current?.announce || args.announce),
        };
        return;
      }

      inFlightRef.current = true;
      setIsRebalancing(true);

      const runLoop = async (currentArgs: RebalanceArgs) => {
        try {
          await run(currentArgs);
        } finally {
          if (pendingArgsRef.current !== undefined) {
            const nextArgs = pendingArgsRef.current;
            pendingArgsRef.current = undefined;
            await runLoop(nextArgs);
          } else {
            inFlightRef.current = false;
            setIsRebalancing(false);
          }
        }
      };

      await runLoop(args);
    },
    [run]
  );

  return { trigger, isRebalancing };
}
