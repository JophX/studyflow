import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';

function resolveRuntimeDir(): string {
  // CommonJS bundle fallback. In the esbuild CJS output `import.meta` is
  // emptied, so fileURLToPath(import.meta.url) throws ERR_INVALID_ARG_TYPE
  // before the module finishes loading -- the bundled server could not boot.
  if (typeof __dirname !== 'undefined' && __dirname) {
    return __dirname;
  }
  // ESM / tsx runtime fallback
  try {
    if (typeof import.meta !== 'undefined' && import.meta.url) {
      return path.dirname(fileURLToPath(import.meta.url));
    }
  } catch {
    // ignore
  }
  return process.cwd();
}

const RUNTIME_DIR = resolveRuntimeDir();

export interface BackendEngineResult {
  status: 'success' | 'error' | 'forbidden';
  data?: any;
  message?: string;
  timestamp: string;
  [key: string]: any;
}

class BackendEngine {
  private sandbox: any = null;
  private initialized = false;
  private propertiesStore: Record<string, string> = {};
  private inMemoryEvents: any[] = [];
  private logBuffer: string[] = [];

  constructor() {
    this.init();
  }

  private init() {
    if (this.initialized) return;

    // Seed default properties with daytime study windows (09:00 - 17:00)
    this.propertiesStore['FATIGUE_SCORE'] = '3';
    this.propertiesStore['SYSTEM_POLICIES'] = JSON.stringify({
      sleep_start: '23:20',
      sleep_end: '07:20',
      daytime_start: '09:00',
      daytime_end: '17:00',
      weekend_start: '10:00',
      weekend_end: '17:00',
      default_chunk_duration: 50,
      default_break_duration: 10,
      default_preread_min: 35,
      default_review_min: 45,
      baseline_chunks: 4,
      max_chunks: 6,
      exam_taper_hours: 48,
      exam_quiet_buffer_min: 60,
      runway_cutoff_hours: 336,
    });

    const store = this.propertiesStore;
    const events = this.inMemoryEvents;
    const logs = this.logBuffer;

    const mockCalendar = {
      getId: () => 'sim-cal-primary',
      getName: () => 'Study Flow Academic Calendar',
      getTimeZone: () => 'Europe/Stockholm',
      createEvent: (title: string, start: Date, end: Date, options?: any) => {
        const id = 'ev-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
        /* `getLastUpdated()` must be STABLE between real mutations.
         *
         * It used to be `() => new Date()`, a fresh timestamp on every read.
         * `runNewSchedulingEngine` snapshots it into `lastKnownUpdated`, then the
         * write-side drag guard re-reads it before deleting -- with a
         * self-refreshing value the two never match, so EVERY deletion was
         * reinterpreted as "the student dragged this on their phone", marked
         * locked and skipped. The scheduler could not relocate a single block:
         * study blocks stayed on top of newly ingested lectures, and the parts
         * it re-planned anyway pushed numbering past totalChunks ((9/8), (10/8)).
         * Real CalendarEvent semantics: the stamp advances only on a real edit. */
        let lastUpdated = new Date();
        let description = options?.description || '';
        let location = options?.location || '';
        /* Live colour, read back through getColor(). Held in a closure rather than on
           the literal itself: `const ev = { getColor: () => ev.color }` is a circular
           initializer and TS rejects it (TS7022). */
        let color = '8';
        const bump = () => { lastUpdated = new Date(); };
        const ev = {
          id,
          title,
          start: new Date(start),
          end: new Date(end),
          description,
          location,
          isAllDay: false,
          color,
          getId: () => id,
          getTitle: () => title,
          setTitle: (t: string) => { title = t; bump(); },
          getStartTime: () => new Date(start),
          setStartTime: (s: Date) => { start = new Date(s); bump(); },
          getEndTime: () => new Date(end),
          setEndTime: (e: Date) => { end = new Date(e); bump(); },
          isAllDayEvent: () => false,
          getDescription: () => description,
          setDescription: (d: string) => { description = d; bump(); },
          getLocation: () => location,
          setLocation: (l: string) => { location = l; bump(); },
          getLastUpdated: () => new Date(lastUpdated),
          getTag: (k: string) => null,
          setTag: (k: string, v: string) => { bump(); },
          getColor: () => color,
          setColor: (c: string) => { color = String(c); bump(); },
          deleteEvent: () => {
            const idx = events.findIndex((item) => item.getId() === id);
            if (idx >= 0) events.splice(idx, 1);
          },
        };
        events.push(ev);
        return ev;
      },
      getEvents: (start: Date, end: Date) => {
        const sTime = new Date(start).getTime();
        const eTime = new Date(end).getTime();
        return events.filter((ev) => {
          const evS = ev.getStartTime().getTime();
          const evE = ev.getEndTime().getTime();
          return evS < eTime && evE > sTime;
        });
      },
      getEventById: (id: string) => {
        return events.find((ev) => ev.getId() === id) || null;
      },
      deleteCalendar: () => {},
    };

    const mockCalendarApp = {
      getDefaultCalendar: () => mockCalendar,
      getCalendarById: (id: string) => mockCalendar,
      getCalendarsByName: (name: string) => [mockCalendar],
      createCalendar: (name: string) => mockCalendar,
      Color: {
        PALE_BLUE: '1',
        PALE_GREEN: '2',
        MAUVE: '3',
        PALE_RED: '4',
        YELLOW: '5',
        ORANGE: '6',
        CYAN: '7',
        GRAY: '8',
        BLUE: '9',
        GREEN: '10',
        RED: '11',
      },
    };

    const mockPropertiesService = {
      getScriptProperties: () => ({
        getProperty: (key: string) => store[key] || null,
        setProperty: (key: string, val: string) => { store[key] = String(val); },
        deleteProperty: (key: string) => { delete store[key]; },
        getProperties: () => ({ ...store }),
        setProperties: (newProps: Record<string, string>) => { Object.assign(store, newProps); },
      }),
      getUserProperties: () => mockPropertiesService.getScriptProperties(),
    };

    const mockLock = {
      tryLock: () => true,
      waitLock: () => true,
      releaseLock: () => {},
    };

    const mockLockService = {
      getScriptLock: () => mockLock,
      getUserLock: () => mockLock,
    };

    const mockUtilities = {
      formatDate: (date: Date, tz: string, format: string) => {
        try {
          return new Date(date).toISOString();
        } catch {
          return new Date().toISOString();
        }
      },
      base64Encode: (str: string) => Buffer.from(str).toString('base64'),
      base64Decode: (str: string) => Buffer.from(str, 'base64').toString('utf8'),
      // rules.js measures serialized payload sizes with
      // `Utilities.newBlob(value).getBytes().length` and does NOT guard for the
      // API missing (assignment_state.js:3217 does guard; rules.js:4625 does
      // not). Without this the scheduling engine's write and delete paths threw
      // "Utilities.newBlob is not a function" and silently skipped every block.
      newBlob: (data: any) => {
        const s = typeof data === 'string' ? data : String(data);
        return {
          getBytes: () => Buffer.from(s, 'utf8'),
          getDataAsString: () => s,
        };
      },
      computeDigest: (algo: any, value: string) => Buffer.from(value),
      DigestAlgorithm: { MD5: 'MD5', SHA_256: 'SHA-256' },
      sleep: (ms: number) => {},
    };

    const mockSession = {
      getScriptTimeZone: () => 'Europe/Stockholm',
      getActiveUser: () => ({ getEmail: () => 'student@university.edu' }),
    };

    const mockClock = {
      now: () => new Date(),
    };

    this.sandbox = {
      console,
      Date,
      Math,
      parseInt,
      parseFloat,
      isFinite,
      isNaN,
      Array,
      Object,
      String,
      Number,
      Boolean,
      RegExp,
      JSON,
      Error,
      Buffer,
      Logger: {
        log: (...args: any[]) => {
          const line = args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ');
          logs.push(`[${new Date().toISOString()}] ${line}`);
          if (logs.length > 500) logs.shift();
        },
      },
      Session: mockSession,
      Utilities: mockUtilities,
      PropertiesService: mockPropertiesService,
      CalendarApp: mockCalendarApp,
      LockService: mockLockService,
      UrlFetchApp: {
        fetch: (url: string) => {
          try {
            // execFileSync with an argv array: no shell, so a URL from a
            // user-configured .ics feed can never be interpreted as commands.
            // -w appends the real HTTP status, so callers that branch on
            // getResponseCode() (e.g. "HTTP 404") are not silently misled --
            // without it every response, including error pages, looks like 200.
            const out = execFileSync('curl', ['-s', '-L', '-w', '\n%{http_code}', String(url)], {
              encoding: 'utf8',
              maxBuffer: 15 * 1024 * 1024,
            });
            const nl = out.lastIndexOf('\n');
            const codeStr = nl >= 0 ? out.slice(nl + 1).trim() : '';
            const body = nl >= 0 ? out.slice(0, nl) : out;
            const parsed = parseInt(codeStr, 10);
            return {
              getResponseCode: () => (isFinite(parsed) ? parsed : 200),
              getContentText: () => body,
            };
          } catch (e: any) {
            return {
              getResponseCode: () => 500,
              getContentText: () => '',
            };
          }
        },
      },
      Clock: mockClock,
      HtmlService: {
        createHtmlOutput: (content: string) => ({ getContent: () => content, setMimeType: () => {} }),
      },
      ContentService: {
        MimeType: { JSON: 'application/json' },
        createTextOutput: (s: string) => ({ setMimeType: () => ({ s }) }),
      },
      global: {} as any,
    };

    this.sandbox.global = this.sandbox;
    vm.createContext(this.sandbox);

    // Load backend files sequentially into the VM context
    const filesToLoad = [
      'rules.js',
      // The generated catalog describe_actions serves (scratch/gen_action_catalog.js); unloaded, params come back empty.
      'action_catalog_data.js',
      // The lifecycle contract: integrityScan / repairIntegrity / Tx / withLock. The integrity_scan and
      // repair_integrity actions reach these; unloaded, the actions answer "integrityScan is not defined".
      'entity_registry.js',
      // classifyItem: kind + confidence + runner-up + resit + explicit course. Unloaded, callers that check
      // typeof classifyItem fall back to the old first-match behaviour without saying so.
      'classifier.js',
      // The Triage inbox and UNKNOWN_POLICY gate. Unloaded, the sync's exam gate falls back to the classifier alone.
      'triage.js',
      // The migration framework (run_migrations / migration_status). Unloaded, those actions are unknown.
      'migrations.js',
      // Course Passport pure core (normalizeIngest / deriveNode / needBy / shouldRefine / applyRefine /
      // applyReport). No I/O and no action reaches it yet; it reads its policy tables from rules.js.
      'passport_model.js',
      // Its store and actions (get_passports, passport_*). Unloaded, those actions answer "handleGetPassports is not
      // defined" and delete_course leaves the passport behind as residue.
      'passport_state.js',
      // The passport's questions (get_attention and friends read it through passport_state.js).
      'passport_attention.js',
      // The exam plan (X6): which exam is yours, clashes, results, resit prep (exam_answer, refresh_exam_questions).
      // Unloaded, the sync skips the questions and those actions answer "The exam plan is not loaded".
      'exam_plan.js',
      // The work graph (W1): every passport item that is work is exactly one planner task (reconcileWorkGraph).
      'work_graph.js',
      // The ladder (Q116): every fixed thing ranked, overlaps decided (resolveDayMoments, moment_choose).
      'moments.js',
      // Defines matchCourseFromText / resolveCourseFromRawText /
      // seedCourseDetectionTokens, which assignment_state.js reaches for when it
      // resolves a task's course from raw calendar text. Unloaded, those calls
      // are typeof-guarded and quietly return null, so a task lands with a blank
      // course and takes the global rhythm instead of its course's.
      'course_matcher.js',
      // Defines syncTimeEdit / getLecturesList / annotateLecture and the ICS
      // parser. Without it every TimeEdit and lecture action silently no-ops
      // while still reporting status:"success" to the client.
      'module1_timeedit.js',
      // Defines syncCanvasFeed. Unloaded, sync_canvas returned a bare
      // { error: "syncCanvasFeed not available" } and the morning pipeline
      // skipped its Canvas pass without saying so.
      'module1b_canvas.js',
      // Defines getFreeIntervalsForDay, which slots.js calls unguarded, and the
      // whitespace scans. Its MIN_USABLE_CHUNK_MIN is self-preserving
      // (`typeof ... !== 'undefined' ? ... : 40`) so it cannot shadow rules.js.
      'module4_whitespace.js',
      // Defines pomodoroRhythmFor and planPomodoroChunksForDay. Also the only
      // definition of POMODORO_BREAK_MIN -- every consumer currently guards it
      // with a literal 5, which matches, so this pins the value rather than
      // changing it.
      'module4_chunker.js',
      'slots.js',
      'module4_capacity.js',
      // Defines pruneGhostCatchupRecords, which module5b_debt.js calls on every
      // debt write. Apps Script gives every file one global scope, so in
      // production the function is always present; the sandbox only has what
      // this list loads, and without it add_debt dies with
      // "ReferenceError: pruneGhostCatchupRecords is not defined" while
      // repay_debt -- which never reaches that call -- keeps working.
      'module5a_reflections.js',
      'module5b_debt.js',
      'scheduling_engine.js',
      'quick_task.js',
      'assignment_state.js',
      'plan_explainer.js',
      'study_now.js', 'harness_sync.js', 'routines.js',
      'module6_triggers.js',
      // Era 3 E4: the opposite actions (move_block, resume_today, restore_task, delete_event), the pause store the
      // planner reads, and the tombstones delete_task writes. Unloaded, every Undo that needs them fails.
      'reversible.js',
      // Era 3 E5: colour means kind on the calendar (sfKindForBlock, the projection after each planner run).
      'calendar_mirror.js',
      // Student-first SF1: get_progress (what each course needs to be passed, how far the work is, what the plan
      // will have done by each date). Unloaded, the action answers "getProgress not available".
      'progress.js',
      // Q128: the focus day (each day's reset and its hard, steady and light time, the load of a piece of work, the
      // focus log, get_focus_report, focus_experiment). Unloaded, the day has no shape and those actions are unknown.
      'focus_day.js',
    ];

    for (const fileName of filesToLoad) {
      const candidates = [
        path.join(process.cwd(), fileName),
        path.join(process.cwd(), 'scratch_inspect', fileName),
        path.join(process.cwd(), 'adaptive_study_scheduler', fileName),
        path.resolve(RUNTIME_DIR, '../../..', 'scratch_inspect', fileName),
        path.resolve(RUNTIME_DIR, '..', '..', fileName),
      ];
      const filePath = candidates.find((p) => fs.existsSync(p));
      if (filePath) {
        try {
          const code = fs.readFileSync(filePath, 'utf8');
          vm.runInContext(code, this.sandbox, { filename: fileName });
        } catch (err: any) {
          console.error(`Error loading ${fileName} into BackendEngine sandbox:`, err.message);
        }
      } else {
        console.warn(`Could not locate backend file ${fileName} in search paths`);
      }
    }

    this.initialized = true;
  }

  public dispatch(action: string, params: any = {}): any {
    if (!this.initialized) this.init();

    try {
      if (typeof this.sandbox.apiCall === 'function') {
        const result = this.sandbox.apiCall(action, params);
        if (result && typeof result === 'object') {
          // Multi-day horizon projection from in-memory calendar
          const horizonEvents = this.inMemoryEvents.map((ev) => ({
            id: typeof ev.getId === 'function' ? ev.getId() : ev.id,
            title: typeof ev.getTitle === 'function' ? ev.getTitle() : ev.title,
            startMs: typeof ev.getStartTime === 'function' ? ev.getStartTime().getTime() : new Date(ev.start).getTime(),
            endMs: typeof ev.getEndTime === 'function' ? ev.getEndTime().getTime() : new Date(ev.end).getTime(),
            start: typeof ev.getStartTime === 'function' ? ev.getStartTime().toISOString() : new Date(ev.start).toISOString(),
            end: typeof ev.getEndTime === 'function' ? ev.getEndTime().toISOString() : new Date(ev.end).toISOString(),
            location: typeof ev.getLocation === 'function' ? ev.getLocation() : (ev.location || ''),
            /* Classified by title, since the sandbox only carries a title.
             *
             * The old rule was binary -- study block or "lecture" -- so every
             * [DEADLINE] and [EXAM] event the scheduler itself wrote fell into
             * the lecture bucket, and `categoryOf()` in cockpitMapper handed it
             * the lecture colour. The values returned here index straight into
             * that mapper's CATEGORY_BY_TYPE table, so each one must be a key it
             * knows: study_block / exam / assignment / exercise / lecture all
             * are, and an unrecognised value would degrade to 'other'.
             *
             * Order matters: the study-block test runs first so a block titled
             * "🎯 Exam Prep (3/8)" stays a study block rather than an exam. */
            type: (() => {
              const rawTitle = typeof ev.getTitle === 'function' ? ev.getTitle() : ev.title || '';
              if (/🎯|\[DEEP WORK\]|\[STUDY\]|\[PRE-READ\]|\[REVIEW\]|Catch-Up/i.test(rawTitle)) return 'study_block';
              if (/\[EXAM\]|\bexam\b|\btenta/i.test(rawTitle)) return 'exam';
              if (/\[DEADLINE\]|\[ASSIGNMENT\]/i.test(rawTitle)) return 'assignment';
              if (/exercise|lab|seminar/i.test(rawTitle)) return 'exercise';
              return 'lecture';
            })(),
            isSatellite: /📖|🔁|Pre-Read|Review/i.test(
              typeof ev.getTitle === 'function' ? ev.getTitle() : ev.title
            ),
          }));

          // Assign at TOP LEVEL (for flat actions like get_cockpit_state)
          result.calendarEvents = horizonEvents;
          // Assign inside .state (for actions like rebalance)
          if (result.state && typeof result.state === 'object') {
            result.state.calendarEvents = horizonEvents;
          }

          if (result.plan) {
            if (!result.schedResult) {
              result.schedResult = Object.assign({}, result.plan, {
                capacityVector: result.plan.capacityVector || result.capacityVector,
              });
            }
            if (result.newBlocks === undefined) {
              result.newBlocks = result.plan.newBlocks;
            }
            if (result.capacityVector === undefined) {
              result.capacityVector = result.plan.capacityVector || result.schedResult?.capacityVector;
            }
          }
        }
        return result;
      }
      return {
        status: 'error',
        message: 'apiCall not defined in backend runtime',
        timestamp: new Date().toISOString(),
      };
    } catch (err: any) {
      console.error(`BackendEngine dispatch error for [${action}]:`, err);
      return {
        status: 'error',
        message: err?.message || String(err),
        timestamp: new Date().toISOString(),
      };
    }
  }

  public computeSchedule(capacityVector: any[], tasks: any[], calendarItems: any[], policies: any = {}): any {
    if (!this.initialized) this.init();

    try {
      const input = {
        nowMs: Date.now(),
        capacityVector: capacityVector || [],
        tasks: tasks || [],
        calendarEvents: calendarItems || [],
        policies: policies || {},
      };

      if (typeof this.sandbox.computeSchedule === 'function') {
        return this.sandbox.computeSchedule(input);
      }
      // If computeSchedule is not exposed directly, run via apiCall
      return this.dispatch('schedule_dry_run', input);
    } catch (err: any) {
      console.error('computeSchedule error in BackendEngine:', err);
      return { error: err.message };
    }
  }

  public addCalendarEvent(title: string, start: Date, end: Date, options?: any) {
    if (!this.initialized) this.init();
    const id = 'ev-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
    let t = title;
    let s = new Date(start);
    let e = new Date(end);
    let desc = options?.description || '';
    let loc = options?.location || '';
    // Live colour -- see the note in mockCalendar.createEvent for why it lives in a
    // closure rather than on the event literal.
    let color = '8';
    // Stable last-updated stamp -- see the note in mockCalendar.createEvent for
    // why a self-refreshing value disables the scheduler's drag guard.
    let lastUpdated = new Date();
    const bump = () => { lastUpdated = new Date(); };
    const ev = {
      id,
      title: t,
      start: s,
      end: e,
      description: desc,
      location: loc,
      isAllDay: false,
      color,
      getId: () => id,
      getTitle: () => t,
      setTitle: (newT: string) => { t = newT; bump(); },
      getStartTime: () => new Date(s),
      setStartTime: (newS: Date) => { s = new Date(newS); bump(); },
      getEndTime: () => new Date(e),
      setEndTime: (newE: Date) => { e = new Date(newE); bump(); },
      isAllDayEvent: () => false,
      getDescription: () => desc,
      setDescription: (d: string) => { desc = d; bump(); },
      getLocation: () => loc,
      setLocation: (l: string) => { loc = l; bump(); },
      getLastUpdated: () => new Date(lastUpdated),
      getTag: (k: string) => null,
      setTag: (k: string, v: string) => { bump(); },
      getColor: () => color,
      setColor: (c: string) => { color = String(c); bump(); },
      deleteEvent: () => {
        const idx = this.inMemoryEvents.findIndex((item) => item.getId() === id);
        if (idx >= 0) this.inMemoryEvents.splice(idx, 1);
      },
    };
    this.inMemoryEvents.push(ev);
    return ev;
  }

  public clearCourseEvents(courseCode?: string) {
    if (!courseCode) {
      this.inMemoryEvents.length = 0;
      return;
    }
    const clean = courseCode.toLowerCase().trim();
    this.inMemoryEvents = this.inMemoryEvents.filter((ev) => {
      const t = (typeof ev.getTitle === 'function' ? ev.getTitle() : ev.title || '').toLowerCase();
      return !t.includes(clean);
    });
  }

  public reload() {
    this.initialized = false;
    this.init();
  }

  public getDiagnostics() {
    return {
      initialized: this.initialized,
      availableFunctions: {
        apiCall: typeof this.sandbox?.apiCall === 'function',
        computeSchedule: typeof this.sandbox?.computeSchedule === 'function',
        findBestFreeSlot: typeof this.sandbox?.findBestFreeSlot === 'function',
        classify: typeof this.sandbox?.classify === 'function',
        get_cockpit_state: typeof this.sandbox?.get_cockpit_state === 'function',
        // module1_timeedit.js -- the TimeEdit/lecture family. These were all
        // `false` while the file was missing from filesToLoad, which is what
        // made the failure invisible: the dispatcher guards every call with
        // `typeof fn === "function"`, so absence degraded to a no-op instead
        // of an error.
        syncTimeEdit: typeof this.sandbox?.syncTimeEdit === 'function',
        getLecturesList: typeof this.sandbox?.getLecturesList === 'function',
        annotateLecture: typeof this.sandbox?.annotateLecture === 'function',
        scheduleLectureExercise: typeof this.sandbox?.scheduleLectureExercise === 'function',
        // module6_triggers.js -- post-sync rebalance target.
        runNewSchedulingEngine: typeof this.sandbox?.runNewSchedulingEngine === 'function',
        // Added with the four files above. These are the entry points whose
        // absence was previously invisible: the dispatcher typeof-guards every
        // call, so a missing file degraded to a silent no-op (or, for
        // sync_canvas, a bare { error: "syncCanvasFeed not available" }).
        matchCourseFromText: typeof this.sandbox?.matchCourseFromText === 'function',
        syncCanvasFeed: typeof this.sandbox?.syncCanvasFeed === 'function',
        pomodoroRhythmFor: typeof this.sandbox?.pomodoroRhythmFor === 'function',
      },
      storedPolicyKeys: Object.keys(this.propertiesStore),
      eventsInMemoryCount: this.inMemoryEvents.length,
      // 20 lines is less than a single scheduling run: the engine logs its
      // calendar scan, plan summary, per-block writes and the drag guard, so a
      // 20-line window can hide the very branch you are trying to inspect.
      // The buffer caps at 500, so this window is always available.
      recentLogs: this.logBuffer.slice(-200),
      totalLogLines: this.logBuffer.length,
    };
  }
}

export const backendEngine = new BackendEngine();
