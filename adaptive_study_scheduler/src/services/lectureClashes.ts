/* Lecture clashes waiting for an answer (get_pending_overlaps), and the reply the app sends back (choose_lecture).
   The generator records a clash when two lectures overlap and, two hours after it ends, defaults it to catch-up on
   one course if nobody answered. The only way to answer used to be a link in the morning email. */

export interface LectureClash {
  key: string;
  date: string;
  time: string;
  courses: string[];
  titles: string[];
  overlapMin: number;
  chosen: string | null;
  answered: boolean;
}

export function toClashes(res: any): { clashes: LectureClash[]; error: string | null } {
  if (!res || typeof res !== 'object') return { clashes: [], error: 'No answer from the server.' };
  if (res.status && res.status !== 'success') return { clashes: [], error: res.message || 'Could not read lecture clashes.' };
  const list: any[] = Array.isArray(res.conflicts) ? res.conflicts : [];
  return {
    clashes: list
      .filter((c) => c && c.key)
      .map((c) => ({
        key: String(c.key),
        date: String(c.date || ''),
        time: String(c.time || ''),
        courses: Array.isArray(c.courses) ? c.courses.map(String) : [],
        titles: Array.isArray(c.titles) ? c.titles.map(String) : [],
        overlapMin: Number(c.overlapMin) || 0,
        chosen: c.chosen ? String(c.chosen) : null,
        answered: !!c.answered,
      })),
    error: null,
  };
}

/** The parameters for choose_lecture. `format: 'json'` and `confirm: 'true'` keep the server from answering with
    the email's HTML confirmation page. `choice` is a course name, or "none" when both were missed. */
export function chooseParams(key: string, choice: string) {
  return { key, choice, confirm: 'true', format: 'json' };
}

export function pendingClashes(list: LectureClash[]): LectureClash[] {
  return list.filter((c) => !c.answered);
}
