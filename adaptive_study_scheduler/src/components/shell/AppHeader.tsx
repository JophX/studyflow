import React, { useState, useCallback, useRef } from 'react';
import { useDismiss } from '../kit/useDismiss';
import { ChevronDown, MoreHorizontal, Plus, Inbox, RefreshCw, ArrowUpToLine, Settings, Sun, Moon, Timer, Hourglass, Zap, BarChart3, Sparkles, Maximize2, Loader2, Search, Keyboard, CloudOff } from 'lucide-react';
import { fmtMin } from '../../services/todayModel';
import { DEFAULT_ENERGY_CAP_HOURS, fmtHours, paceDayMinutes } from '../../services/pace';
import type { ServerPace } from '../../services/pace';
import type { DailyCapacityMode, NavigationTab } from '../../types';
import { NAV_ITEMS } from './navItems';
import { Button, IconButton } from '../kit/Button';
import { MOD } from './CommandPalette';

/* The one header (Era 3). Visible: where am I (tabs, from lg up), how hard am I going today (pace), how far behind
   am I (catch-up, only when there is some), Add, and More. The ids the browser smoke drives are kept:
   #header-tools-menu-btn, #header-triage-badge, #header-open-triage-btn. */

export const PACES: { mode: DailyCapacityMode; label: string; description: string }[] = [
  { mode: 'light', label: 'Light', description: 'Lighter days' },
  { mode: 'standard', label: 'Standard', description: 'Normal semester days' },
  { mode: 'deep', label: 'Push', description: 'Exam run-up or crunch: every day planned full' },
  { mode: 'off', label: 'Rest', description: 'No study today; your pace is back tomorrow' },
];

interface AppHeaderProps {
  tab: NavigationTab;
  onTab: (tab: NavigationTab) => void;
  pace: DailyCapacityMode;
  energyCaps?: Record<number, number>;
  /** The planner's daily limit in minutes (Maximum chunks per day): a pace never plans more than this. */
  dailyLimitMin?: number | null;
  /** The daily limit without All-in (Maximum chunks per day x the chunk, from settings). Since Q103 a pace is not capped
      by it (the pace IS the day's limit); kept for callers, not read. */
  usualLimitMin?: number | null;
  /** What the server says a day holds at each pace (get_cockpit_state.pace, Q103), on every day it is in force. */
  serverPace?: ServerPace | null;
  /** The usual chunk length and "Maximum chunks per day", for the fallback before the server has answered. */
  chunkMin?: number;
  maxChunks?: number;
  /** All-in mode (a setting): as much study as the days allow. */
  allIn?: boolean;
  onAllIn?: (on: boolean) => void;
  onPace: (mode: DailyCapacityMode) => void;
  catchUpMinutes: number;
  onOpenCatchUp: () => void;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
  onAdd: () => void;
  onReplan: () => void;
  onCompact: () => void;
  isRebalancing?: boolean;
  /** What the app is doing with the server right now (App derives it): one chip says it. */
  status?: 'replanning' | 'saving' | 'waiting' | 'syncing' | 'updating' | null;
  /** The chip's words when they say more than its kind ("Updating, showing 21:40"). */
  statusWords?: string | null;
  wide?: boolean;
  onOpenTriage: () => void;
  triageCount?: number;
  counts?: Partial<Record<NavigationTab, number>>;
  onFocus: () => void;
  /* The student's own tools, each opening its place in the one design (2026-09-26). */
  onSession?: () => void;
  onProgress?: () => void;
  onPastePlan?: () => void;
  /** Your AI (SF5): copy the app's state for the chat, paste its answer back. */
  onAi?: () => void;
  onGroups?: () => void;
  onTools?: () => void;
  /** Q128: Your focus (the report) */
  onFocusReport?: () => void;
  onToggleWide?: () => void;
  onNudgeCatchUp?: (minutes: number) => void;
  /** The command palette (Q60): find work, a day, or something to do. */
  onSearch?: () => void;
  /** The keyboard shortcuts list. */
  onKeys?: () => void;
}

const menuItem = 'flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left text-small font-medium text-ink hover:bg-sunk cursor-pointer disabled:opacity-50';
const popover = 'absolute right-0 top-full z-50 mt-2 max-h-[80vh] w-72 overflow-y-auto rounded-surface border border-rule bg-surface p-1.5 shadow-overlay';
/* The pace menu on a phone (Q93, measured 2026-10-07): the pill sits near the LEFT of a phone's header, and a menu hung
   from its right edge ran off the screen (half of every row cut, "All-in is on" too). Under the header across the width
   on a phone; hung from the pill from sm up, where the pill sits on the right. */
const pacePopover = 'fixed inset-x-4 top-14 z-50 max-h-[80vh] overflow-y-auto rounded-surface border border-rule bg-surface p-1.5 shadow-overlay sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-72';
const groupLabel = 'px-2.5 pb-1 pt-2 text-caption font-medium text-faint';

export const AppHeader: React.FC<AppHeaderProps> = (p) => {
  const [open, setOpen] = useState<'none' | 'pace' | 'more'>('none');
  const close = useCallback(() => setOpen('none'), []);
  // each menu closes on a press anywhere outside it, and on Escape (useDismiss; the old backdrop was confined to the bar)
  const paceRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  useDismiss(open === 'pace', close, paceRef);
  useDismiss(open === 'more', close, moreRef);
  const cur = PACES.find((o) => o.mode === p.pace) || PACES[1];
  /* What a pace really plans, on every day it is in force (Q103): the day's limit the server applies, its own hours in
     whole blocks. "Maximum chunks per day" capped every pace to 3 h 20 min, so Light, Standard and Push were one pace. */
  const capOf = (mode: DailyCapacityMode) => paceDayMinutes(mode, p.energyCaps || DEFAULT_ENERGY_CAP_HOURS, p.serverPace, p.chunkMin || 50, p.maxChunks || 4);
  // today off (Rest keeps All-in, Q93; Rest is today only, Q103): the pill says Rest, not "no limit"
  const restToday = p.pace === 'off';
  const hoursOf = (mode: DailyCapacityMode) => fmtHours(capOf(mode));
  const triage = p.triageCount || 0;
  const run = (fn: () => void) => () => { close(); fn(); };

  return (
    <header className="sticky top-0 z-40 border-b border-rule bg-ground/90 backdrop-blur-md">
      <div className={`mx-auto flex h-14 items-center gap-2 px-4 sm:px-6 ${p.wide ? 'max-w-none' : 'max-w-6xl'}`}>
        <button type="button" onClick={() => p.onTab('today')} className="flex shrink-0 items-center gap-2 cursor-pointer" aria-label="StudyFlow, go to Today">
          <span className="flex h-8 w-8 items-center justify-center rounded-control bg-ink text-on-ink"><Hourglass className="h-4 w-4" /></span>
          <span className="hidden text-body font-semibold tracking-tight text-ink sm:block">StudyFlow</span>
        </button>

        <nav className="ml-4 hidden items-center gap-0.5 lg:flex" aria-label="Main">
          {NAV_ITEMS.map((n) => {
            const on = p.tab === n.tab;
            const count = p.counts?.[n.tab];
            return (
              <button
                key={n.tab}
                id={n.navId}
                type="button"
                onClick={() => p.onTab(n.tab)}
                aria-current={on ? 'page' : undefined}
                className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-small font-medium cursor-pointer ${on ? 'bg-sunk text-ink' : 'text-muted hover:text-ink'}`}
              >
                <n.icon className="h-3.5 w-3.5" />
                {n.label}
                {!!count && <span className="rounded-full bg-ink/10 px-1.5 text-micro font-semibold leading-4 tabular text-muted">{count}</span>}
              </button>
            );
          })}
        </nav>

        <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-1.5">
          {/* A replan is visible while it runs, whoever started it (a tick, a date, the menu): it used to show only
              inside the closed "..." menu, so the student could not tell whether anything was happening. */}
          {/* ONE STATUS (2026-10-02): replanning, saving a change, or updating a plan drawn from an earlier copy. A tap's
              write takes seconds to come back, and nothing said so; a replan was the only state shown. */}
          {(p.status || (p.isRebalancing ? 'replanning' : null)) && (() => {
            const st = p.status || 'replanning';
            const words = st === 'replanning' ? 'Replanning…' : st === 'saving' ? 'Saving…' : st === 'syncing' ? 'Reading timetables…' : (p.statusWords ? p.statusWords + '…' : 'Updating…');
            // kept on this device (Q65): not a spinner, nothing is happening until the connection is back
            if (st === 'waiting') return (
              <span id="header-status" data-status="waiting" role="status" aria-live="polite" title={p.statusWords || 'Waiting to be sent'}
                className="flex h-8 min-w-0 items-center gap-1.5 rounded-control px-2 text-caption font-medium text-attention">
                <CloudOff className="h-3.5 w-3.5 shrink-0" /><span className="hidden truncate sm:inline">{p.statusWords || 'Waiting to be sent'}</span>
              </span>
            );
            return (
              <span id={st === 'replanning' ? 'header-replanning' : 'header-status'} data-status={st} role="status" aria-live="polite" title={words}
                className="flex h-8 min-w-0 items-center gap-1.5 rounded-control px-2 text-caption font-medium text-muted">
                {st === 'saving' ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />}
                <span className="hidden truncate sm:inline">{words}</span>
              </span>
            );
          })()}
          <div className="relative" ref={paceRef}>
            <button
              id="header-pace-btn"
              type="button"
              onClick={() => setOpen(open === 'pace' ? 'none' : 'pace')}
              aria-haspopup="menu"
              aria-expanded={open === 'pace'}
              className="flex h-8 items-center gap-1.5 rounded-full border border-rule px-3 text-small font-medium text-ink hover:bg-sunk cursor-pointer"
              title="How much you plan to study today"
            >
              <span>{restToday ? 'Rest' : p.allIn ? 'All-in' : cur.label}</span>
              {/* All-in has no daily limit: its pill never shows the Standard pace's hours (2026-10-01: "All-in 5h") */}
              <span className="hidden text-caption sm:inline text-muted tabular">{restToday ? 'today' : p.allIn ? 'no limit' : cur.mode === 'off' ? '0h' : hoursOf(cur.mode)}</span>
              <ChevronDown className="h-3 w-3 text-faint" />
            </button>
            {open === 'pace' && (
              <div role="menu" className={pacePopover} data-pace-menu>
                <p className="px-2.5 pb-2 pt-1.5 text-caption font-medium text-faint">Your pace, every day until you change it</p>
                {p.allIn && (
                  <p className="px-2.5 pb-2 text-caption text-muted" data-pace-allin-note>
                    All-in is on. Light, Standard or Push turns it off, and then every day holds that pace’s hours. Rest takes today off and keeps All-in.
                  </p>
                )}
                {PACES.map((o) => {
                  // what is in effect: with All-in on, no pace is (only Rest, when today is off); the saved pace is not shown as chosen
                  const on = p.allIn ? (o.mode === 'off' && restToday) : o.mode === p.pace;
                  return (
                  <button
                    key={o.mode}
                    type="button"
                    role="menuitemradio"
                    aria-checked={on}
                    data-pace={o.mode}
                    onClick={run(() => p.onPace(o.mode))}
                    className={`${menuItem} ${on ? 'bg-sunk' : ''}`}
                  >
                    <span className="grid">
                      <span>{o.label} · {o.mode === 'off' ? 'today only' : hoursOf(o.mode) + ' a day'}</span>
                      <span className="text-caption font-normal text-muted">{o.description}</span>
                    </span>
                  </button>
                  );
                })}
                {p.onAllIn && (
                  <button type="button" role="menuitemcheckbox" aria-checked={!!p.allIn} data-all-in onClick={run(() => p.onAllIn!(!p.allIn))}
                    className={`${menuItem} ${p.allIn ? 'bg-sunk' : ''}`}>
                    <span className="grid">
                      <span>{p.allIn ? '✓ All-in is on' : 'All-in'} · as much as your days allow</span>
                      <span className="text-caption font-normal text-muted">From waking to your latest end, weekends too, up to your maximum blocks a day. Sleep and breaks still hold.</span>
                    </span>
                  </button>
                )}
                {!p.allIn ? (
                  <p className="px-2.5 pb-1.5 pt-2 text-caption text-muted" data-pace-limit>
                    A pace holds on every day, inside your day window, until you pick another. Its hours are in Settings (Study hours on a Light, Standard or Push day).
                  </p>
                ) : null}
              </div>
            )}
          </div>

          {p.catchUpMinutes > 0 && (
            <button
              id="header-catchup-btn"
              type="button"
              onClick={p.onOpenCatchUp}
              className="hidden h-8 items-center gap-1 rounded-full bg-sunk px-2.5 text-caption font-medium text-ink cursor-pointer sm:flex"
              title="Catch-up you booked, by course"
            >
              <Hourglass className="h-3.5 w-3.5 text-muted" />
              <span className="tabular">{fmtMin(p.catchUpMinutes)}</span>
            </button>
          )}

          {/* the command palette (Q60): a quiet search field from a laptop up (it teaches the shortcut), an icon below */}
          {p.onSearch && (
            <>
              <button type="button" id="header-search-btn" onClick={p.onSearch} title={`Find work, a day, or something to do (${MOD} K)`}
                className="hidden h-8 items-center gap-2 rounded-full border border-rule bg-surface pl-2.5 pr-1.5 text-caption text-muted hover:text-ink cursor-pointer xl:flex">
                <Search className="h-3.5 w-3.5" />Search<kbd className="ml-3 rounded-chip border border-rule px-1 text-micro">{MOD} K</kbd>
              </button>
              <IconButton id="header-search-icon" label={`Find work, a day, or something to do (${MOD} K)`} onClick={p.onSearch} className="xl:hidden"><Search className="h-4 w-4" /></IconButton>
            </>
          )}
          {/* AI and Focus: quiet icon buttons from a tablet up (on a phone they are in the menu); Add is the one primary */}
          {p.onAi && <IconButton id="header-ai-btn" label="Your AI: copy for your chat, paste its answer back" onClick={p.onAi} className="hidden sm:inline-flex"><Sparkles className="h-4 w-4" /></IconButton>}
          {/* Focus and Add are seen at every width (Q82, 2026-10-06, the student: "I needed to look for the button to add
              work ... I want things to be obvious"): on a phone Add was a bare "+" and Focus was inside the menu */}
          <IconButton id="header-focus-btn" label="Focus" onClick={p.onFocus}><Timer className="h-4 w-4" /></IconButton>
          <Button id="header-btn-quick-add" size="sm" variant="primary" className="h-8 !rounded-full px-3" icon={<Plus className="h-4 w-4" />} onClick={p.onAdd} title="Add work, an exam or an event">
            Add
          </Button>

          <div className="relative" ref={moreRef}>
            <IconButton
              id="header-tools-menu-btn"
              label="More"
              onClick={() => setOpen(open === 'more' ? 'none' : 'more')}
              className="relative w-auto min-w-8 gap-1 px-1.5"
            >
              <MoreHorizontal className="h-4 w-4" />
              {triage > 0 && (
                <span id="header-triage-badge" title={`${triage} item${triage === 1 ? '' : 's'} waiting for you to sort`} className="rounded-full bg-ink px-1.5 text-micro font-bold leading-4 text-on-ink tabular">
                  {triage}
                </span>
              )}
            </IconButton>
            {/* THE MENU IN THREE GROUPS (Q16): the plan, the tools, the app. The old "Focus room: pomodoro and lofi" (the
                music is gone) is Focus; Catch-up opens its panel (booking and logging live there, not ±45 buttons). */}
            {open === 'more' && (
              <div role="menu" className={popover}>
                <p className={groupLabel}>Plan</p>
                <button id="header-open-triage-btn" type="button" onClick={run(p.onOpenTriage)} className={menuItem}>
                  <Inbox className="h-4 w-4 text-muted" />
                  <span className="flex-1">Items to sort</span>
                  {triage > 0 && <span className="rounded-full bg-ink px-1.5 text-micro font-bold leading-4 text-on-ink">{triage}</span>}
                </button>
                <button type="button" onClick={run(p.onReplan)} disabled={p.isRebalancing} className={menuItem}>
                  <RefreshCw className={`h-4 w-4 text-muted ${p.isRebalancing ? 'animate-spin' : ''}`} />
                  {p.isRebalancing ? 'Replanning…' : 'Replan now'}
                </button>
                <button type="button" onClick={run(p.onCompact)} className={menuItem}>
                  <ArrowUpToLine className="h-4 w-4 text-muted" />
                  Pull study blocks earlier
                </button>
                <div className="my-1 h-px bg-rule" />
                <p className={groupLabel}>Tools</p>
                <button id="header-deep-work-btn" type="button" onClick={run(p.onFocus)} className={menuItem}><Timer className="h-4 w-4 text-muted" />Focus</button>
                {p.onFocusReport && <button id="header-focus-report-btn" type="button" onClick={run(p.onFocusReport)} className={menuItem}><BarChart3 className="h-4 w-4 text-muted" />Your focus</button>}
                {p.onSession && <button id="header-quick-add-all-btn" type="button" onClick={run(p.onSession)} className={menuItem}><Zap className="h-4 w-4 text-muted" />Add a session at a set time</button>}
                {p.onProgress && <button id="header-stats-btn" type="button" onClick={run(p.onProgress)} className={menuItem}><BarChart3 className="h-4 w-4 text-muted" />Progress</button>}
                {(p.onAi || p.onPastePlan) && <button id="header-batch-import-btn" type="button" onClick={run((p.onAi || p.onPastePlan)!)} className={menuItem}><Sparkles className="h-4 w-4 text-muted" />Your AI</button>}
                {p.onKeys && <button id="header-keys-btn" type="button" onClick={run(p.onKeys)} className={menuItem}><Keyboard className="h-4 w-4 text-muted" />Keyboard shortcuts</button>}
                {p.onNudgeCatchUp && (
                  <button id="header-catchup-menu-btn" type="button" onClick={run(p.onOpenCatchUp)} className={menuItem}>
                    <Hourglass className="h-4 w-4 text-muted" /><span className="flex-1">Catch-up</span>
                    {p.catchUpMinutes > 0 && <span className="text-caption text-muted tabular">{fmtMin(p.catchUpMinutes)} booked</span>}
                  </button>
                )}
                <div className="my-1 h-px bg-rule" />
                <button id="header-settings-btn" type="button" onClick={run(() => p.onTab('settings'))} className={menuItem}>
                  <Settings className="h-4 w-4 text-muted" />
                  Settings
                </button>
                <button id="header-toggle-darkmode-btn" type="button" onClick={run(p.onToggleDarkMode)} className={menuItem}>
                  {p.isDarkMode ? <Sun className="h-4 w-4 text-muted" /> : <Moon className="h-4 w-4 text-muted" />}
                  {p.isDarkMode ? 'Light theme' : 'Dark theme'}
                </button>
                {p.onToggleWide && <button id="header-toggle-wide-btn" type="button" onClick={run(p.onToggleWide)} className={menuItem}><Maximize2 className="h-4 w-4 text-muted" />{p.wide ? 'Centred layout' : 'Full width'}</button>}
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
