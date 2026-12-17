export type PriorityLevel = 'urgent' | 'high' | 'medium' | 'low';

export type EventCategory = 'lecture' | 'exam' | 'assignment' | 'seminar' | 'exercise' | 'other';

export type EventStatus = 'scheduled' | 'attended' | 'missed' | 'completed' | 'skipped';

export type DailyCapacityMode = 'light' | 'standard' | 'deep' | 'off';

export type NavigationTab = 'today' | 'week' | 'work' | 'courses' | 'settings';

export interface Course {
  id: string;
  code: string;
  name: string;
  alias?: string; // Friendly alias / nickname (e.g. 'AI', 'LinAlg', 'Prestanda')
  color: string;
  /** The colour is the student's (saved or just picked), not the automatic one (cockpitMapper.settleCourseColours). */
  colorPicked?: boolean;
  credits: number;
  professor?: string;
  difficultyMultiplier: number;
  examDate?: string;
  targetHoursWeekly: number;
  timeEditFeedConnected?: boolean;
  canvasFeedConnected?: boolean;
  customPreReadMinutes?: number;
  customChunkMinutes?: number; // Added: Per-course custom focus chunk duration (e.g. 25m vs 90m)
  priority?: 'low' | 'medium' | 'high' | number;
  timeEditUrl?: string;
  canvasUrl?: string;
  /** The course's own rules, as stored on its policy record (update_course_policy). Unset means the global setting. */
  rules?: CourseRules;
}

export interface CourseRules {
  chunkMin?: number;
  breakMin?: number;
  preread?: boolean;
  review?: boolean;
  prereadMin?: number;
  reviewMin?: number;
}

/** Q116 (moments.js): what the ladder decided where two fixed things overlap. */
export interface MomentClash { decision: 'go' | 'skip' | 'ask'; with: string; withTitle: string; reason: string; cost: string; personal?: string; chosen?: boolean }

/** Q117: the course-plan step a class is (moments.js), and what the student said about it */
export interface MomentStep { courseId: string; nodeId: string; name: string; need: string | null; mandatory: boolean; attendance: string | null; substitute: string | null; substituteId: string | null }

export interface CalendarItem {
  id: string;
  step?: MomentStep;
  /** Q116: its rank on the ladder (5 an exam you sit ... 1 optional) and in words; the clash decided for it */
  rank?: number;
  rankWord?: string;
  clash?: MomentClash;
  /** This event's own preparation, as last saved from the event sheet (customize_lecture). */
  instanceOverride?: InstanceOverride;
  title: string;
  courseId: string;
  category: EventCategory;
  eventTypeId?: string; // id of AcademicEventType
  isUnclassified?: boolean; // flags unknown/unclassified events
  startTime: string; // ISO string
  endTime: string; // ISO string
  location?: string;
  status: EventStatus;
  /** S06: a lecture of a self-taught course not yet marked attended (optional; one tap marks it attended). */
  selfTaught?: boolean;
  customContainerId?: string;
  notes?: string;
  readingPages?: number;
  readingTopic?: string;
  isPersonal?: boolean;
  rawUid?: string;
  source?: 'manual' | 'timeedit' | 'google' | 'canvas';
  /** A deadline drawn from a piece of work that has no calendar event of its own (its task id): not an event the
      app can remove or classify (deadlineItemsFromTasks, 2026-10-02). */
  deadlineFor?: string;
}

export type StudyBlockType =
  | 'pre_read'
  | 'post_review'
  | 'exam_prep'
  | 'assignment_milestone'
  | 'catch_up'
  | 'quick_drill'
  | 'deep_work';

export interface StudyBlock {
  id: string;
  /** its work's requirement label ("Assignment 2") when it is a course requirement's work (the server's one definition) */
  reqLabel?: string;
  calendarItemId?: string;
  courseId: string;
  title: string;
  type: StudyBlockType;
  startTime: string; // ISO string
  endTime: string; // ISO string
  durationMinutes: number;
  priority: PriorityLevel;
  isCompleted: boolean;
  isOverdue: boolean;
  sourceRuleSummary: string;
  notes?: string;
  chunkNumber?: number;
  totalChunks?: number;
  targetAssignmentTitle?: string;
  rationale?: string;
  /** A catch-up block: what it is needed before, in words ("needed before X on Thu 15 Oct"). */
  neededBy?: string;
  /** How the block went, as the student said: flow, stuck (or done). Separate from isCompleted. */
  reflection?: string | null;
  /** The work this block is for, when the planner placed it for one. */
  taskId?: string;
  /** The block's kind as the server decided it (calendar_mirror.js sfKindForBlock), the same answer the calendar
      colour comes from. */
  sfKind?: string | null;
}

/* `'tracker'` is work that fits no other kind; the screens call it "Other". */
export type DeliverableCategory =
  | 'assignment'
  | 'exam'
  | 'revision'
  | 'reading'
  | 'exercise'
  | 'tracker';

export interface TaskQuantity {
  unit: 'pages' | 'problems' | 'exercises' | 'slides' | 'questions';
  total: number;
  done: number;
  perHour?: number | null;
  since?: number;
  log?: { t: number; done: number }[];
}

export interface TaskItem {
  id: string;
  /** Its passport item has a checklist: ticked parts are its progress, time studied counts only for unbroken hours. */
  byChecklist?: boolean;
  title: string;
  courseId: string;
  dueDate: string;
  /** The server ASSUMED this date (the task was created without one, F-56); it is not the student's deadline. */
  dueAssumed?: boolean;
  priority: PriorityLevel;
  isUrgent?: boolean;
  estimatedMinutes: number;
  isDone: boolean;
  category: DeliverableCategory;
  studyBlockId?: string;
  progressPercent?: number;
  notes?: string;
  totalChunks?: number;
  completedChunks?: number;
  linkedEventId?: string;
  linkedEventTitle?: string;
  /** The planner's pace verdict for this item (cockpit flightPlan): on_track, crunch, infeasible or completed. */
  pacingStatus?: string;
  /** Hours of work left, as the planner counts them. */
  remainingHours?: number;
  /** Days until the due time, to one decimal. */
  daysLeft?: number;
  /** Chunks per day needed to finish on time. */
  burnRate?: number;
  /** The backend kind (exam, assignment, lab, reading, ...). */
  kind?: string;
  /** Pages, problems and so on, when the task is counted as well as timed (the record's `qty` facet). */
  quantity?: TaskQuantity;
  /** This work's own chunk length in minutes (FX6); absent = its course's focus chunk. Its chunk counts are in it. */
  chunkMin?: number;
  /** Why a closed task was closed (the exam plan, X6): not_mine, deferred, passed, failed, absent, passed_already... */
  completedReason?: string;
  /** Exam plan (X6): 'mine' | 'not_mine' | 'deferred' | 'resit_prep', and the result the student gave. */
  examRole?: string;
  examResult?: string;
  /** "Lean in": the student chose to focus on this until this time (ms), so it has the first claim on the days up to it. */
  focusUntilMs?: number;
  /** "Lean in" with no end but the student's: it stays until they stop it (or the work is done). */
  focusOpen?: boolean;
  /** A re-exam / retake, from the server's one definition (isResitWork), so every screen labels it the same way. */
  isResit?: boolean;
  /** Why an exam is as it is, in plain words ("You sit Matris at the same time"): shown on it, never asked. */
  examNote?: string;
  /** How ready it will be by its date at this pace: the server's one definition (progress.js _pgVerdict), shared with Progress. */
  readiness?: { verdict: string; readyFraction: number | null; readyOnMs: number | null;
    /** the same forecast at the pace the student has kept lately, when it says something else (server _withTaskFacts) */
    atPace?: { verdict: string; readyFraction: number | null; readyOnMs: number | null; dailyMin: number; days: number } };
  /** Its requirement's identity when it is a course requirement's work ("Assignment 2", "Exam"), and its own title under it
      when that says more: the server's one definition (passport_model.js requirementIdentity). */
  reqLabel?: string;
  reqDetail?: string | null;
  /** Q97: the earliest it can be worked on (it opens later, or comes after a session); optional work (not planned); a
      step of a piece of work planned on its own (passport facet step), and the requirement it belongs to */
  notBeforeMs?: number;
  /** Q106: the page the work is on (its Canvas assignment), from its deadline event */
  url?: string;
  /** Q107: all its work is in its steps; what is left is handing it in (nothing is planned for it) */
  handIn?: boolean;
  /** Q118: what it waits for that is not checked yet ("Declare and post your option") */
  waitsFor?: string[];
  /** Q110: due when this station of its route begins ("Assignment Workshop"): it has no date of its own */
  dueFor?: string;
  optional?: boolean;
  isStep?: boolean;
  passportRef?: { courseId: string; nodeId: string };
  /** Q101: the requirement it belongs to when it is a step or a part of one (passport facet item), for its card in Work */
  reqNodeId?: string;
  /** Q128: what kind of work it is to focus on (hard, steady, light), the student's word or read from what it is, and
      whether the student said it (focus_day.js taskLoadOf) */
  load?: FocusLoad;
  loadByUser?: boolean;
}

/** Q128 (focus_day.js): the three kinds of work, and of a day's time. */
export type FocusLoad = 'hard' | 'steady' | 'light';

/** A day's shape for focus (the cockpit's focusDays): its midday reset, its hard, steady and light time, the last caffeine. */
export interface FocusDayShape {
  dayMs: number;
  windowStartMs: number;
  windowEndMs: number;
  eveningEndMs: number;
  reset: { startMs: number; endMs: number } | null;
  bands: { startMs: number; endMs: number; band: FocusLoad }[];
  caffeineByMs: number;
  minutes: Record<FocusLoad, number>;
}

export interface EventTypeAttributes {
  // 3.1 Preparation Group
  hasPreread: boolean;
  prereadMinMin?: number; // 1-180 min
  prereadMaxMin?: number; // 1-240 min
  hasReview: boolean;
  reviewMinMin?: number; // 1-180 min
  reviewMaxMin?: number; // 1-240 min

  // 3.2 Scheduling Behaviour Group
  generatesMissedDebt: boolean;
  createsWork: boolean;
  canCollide?: boolean;

  // 3.3 Exam / Deadline Behaviour Group
  examTaperHours?: number; // 0-168 hours
  examTaperMaxChunks?: number; // 0-8 daily chunks
  quietBufferMin?: number; // 0-240 minutes

  // 3.4 Priority Group
  workRank: number; // 1-9 (1 = highest urgency)

  // 3.5 Identity Flags
  isExam?: boolean;
  getsDeadlineRunup?: boolean | 'unset';
  isHandin?: boolean;
  isPersonal?: boolean;
  isOther?: boolean;
  isStudy?: boolean;
}

export interface AcademicEventType extends EventTypeAttributes {
  id: string; // e.g. 'exam', 'lecture', or 'custom_groupwork'
  name: string; // e.g. "Exam / Tentamen"
  matchTokens: string[]; // whole-word match tokens
  isBuiltIn?: boolean;
  description?: string;
  color?: string;
  // Backwards compatibility aliases
  matches?: string[];
  getsPreRead?: boolean;
  getsReview?: boolean;
  createsDebtIfMissed?: boolean;
  rankAmongWork?: number;
  minMinutes?: number;
  maxMinutes?: number;
}

export type EventTypeDefinition = AcademicEventType;


/** The instance tier the event sheet writes (INSTANCE_KNOB_NAMES in assignment_state.js). */
export interface InstanceOverride {
  skipPreread?: boolean;
  skipReview?: boolean;
  customPreReadMin?: number;
  customReviewMin?: number;
}
