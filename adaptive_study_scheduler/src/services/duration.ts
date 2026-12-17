/* ONE WAY TO SAY HOW LONG (Q63, 2026-10-02). Five formatters said durations five ways: "2h 40m" (Today), "3h 20m" rounded
   to five minutes (the pace), "3 h 20 min" (forecasts), "2.5 h" (the passport) and "2 h 40 min" (the verdict), so one
   quantity could read "2h 37m" in one place and "2 h 35 min" in the next. This is the one rule, and every old name now
   calls it:

     under an hour     "35 min"
     under ten hours   "2 h 40 min", "7 h"        (to the minute: sums on one screen add up)
     ten hours or more "12 h", "165 h"            (no false precision on a big number)

   Spaced, because it reads as words in a sentence ("Done for today: 2 h 40 min studied") and the timetable face sets
   the figures. Negative and missing are 0. */
export function fmtDuration(minutes: number): string {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  if (total < 60) return `${total} min`;
  if (total >= 600) return `${Math.round(total / 60)} h`;
  const h = Math.floor(total / 60), m = total % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
