import { CalendarDays, CalendarRange, ListChecks, TrendingUp, type LucideIcon } from 'lucide-react';
import { NavigationTab } from '../../types';

/* Four places, named for what a student is asking when they open them. Settings is reached from the header, not a
   tab: it is visited rarely and its contents are one page. */
export interface NavItem {
  tab: Exclude<NavigationTab, 'settings'>;
  label: string;
  icon: LucideIcon;
  navId: string;
}

export const NAV_ITEMS: NavItem[] = [
  { tab: 'today', label: 'Today', icon: CalendarDays, navId: 'nav-tab-today' },
  { tab: 'week', label: 'Week', icon: CalendarRange, navId: 'nav-tab-week' },
  { tab: 'work', label: 'Work', icon: ListChecks, navId: 'nav-tab-work' },
  // student-first SF6: what each course needs to pass and how far you are; the course settings are below it on the same tab
  // Q115: the course screen is each course's pass map (what passes it, its checklists), the week and the pace below
  { tab: 'courses', label: 'Courses', icon: TrendingUp, navId: 'nav-tab-courses' },
];
