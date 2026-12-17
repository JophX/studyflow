/* The order Settings draws the registry's groups in (rules.js PARAM_GROUPS ids), grouped the way a student reaches for
   them. Anything the registry adds under a group listed here appears without a UI change; a new group that is listed
   nowhere is drawn under Advanced, so no knob can be unreachable. Pure. */

export interface SettingsSection { id: string; title: string; note?: string; groups: string[] }

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: 'day', title: 'Sleep boundaries and your day', groups: ['boundaries'] },
  { id: 'focusday', title: 'Your midday reset', note: 'Lunch, a coffee nap and a walk, kept free of study. Why: Your focus, What the research says.', groups: ['focus_day'] },
  { id: 'pace', title: 'Daily load', note: 'What each pace in the header means, and the limits no day may pass. Light, Standard and Push use the Light, Standard and Push hours below.', groups: ['pacing'] },
  { id: 'rhythm', title: 'Study blocks and breaks', note: 'How long the planner makes each study block, the break it leaves between blocks, and the buffers around classes. The breaks inside a block are set on the Focus timer.', groups: ['rhythm'] },
  { id: 'exams', title: 'Exams', groups: ['exam_policy'] },
  { id: 'catchup', title: 'What to catch up first', groups: ['priority'] },
  { id: 'ahead', title: 'Planning horizons', groups: ['horizons'] },
];

/** Technical groups, drawn under Advanced with every row showing. */
export const ADVANCED_GROUPS = ['placement', 'classification', 'priors', 'internal'];

/** Every group id Settings draws somewhere, in order: the sections, then Advanced, then any group nobody listed. */
export function sectionOrder(groupIds: string[]): { main: string[]; advanced: string[] } {
  const main = SETTINGS_SECTIONS.flatMap((s) => s.groups).filter((g) => groupIds.includes(g));
  const listed = new Set([...main, ...ADVANCED_GROUPS]);
  const advanced = [...ADVANCED_GROUPS.filter((g) => groupIds.includes(g)), ...groupIds.filter((g) => !listed.has(g))];
  return { main, advanced };
}
