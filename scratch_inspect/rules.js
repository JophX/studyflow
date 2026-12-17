/* ============================================================
   RULES.GS — SINGLE SOURCE OF TRUTH
   ============================================================ */

var EVENT_TYPE = {
  ACADEMIC: "ACADEMIC",
  STUDY_BLOCK: "STUDY_BLOCK",
  MANUAL: "MANUAL",
  EXAM: "EXAM"
};


/* COLOUR MEANS KIND (Era 3, E5). The Google Calendar slot of every kind of entry StudyFlow writes, the same slots
   the cockpit draws (adaptive_study_scheduler/src/services/kinds.ts googleColorId, probe_e2 and probe_e5 pin the
   two tables together). Eleven slots, eight kinds, no two kinds sharing one, so a block is the same colour on the
   laptop and on the lock screen. Course identity is the title's course prefix, never the colour.
   calendar_mirror.js projects it onto the calendar after each planner run. */
var KIND_CALENDAR_COLOR = {
  class: "8",     // Graphite: fixed teaching
  study: "7",     // Peacock: an ordinary study block
  prep: "1",      // Lavender: a pre-read or review tied to a class
  catchup: "5",   // Banana: owed time
  examprep: "3",  // Grape: an exam run-up block
  exam: "11",     // Tomato: an exam sitting or a hard deadline
  rest: "2",      // Sage: the rest before an exam
  done: "10"      // Basil: finished
};

/* The writers' names for those slots. Every name that is a kind reads the kind table, so a writer that still says
   SYSTEM_COLORS.EXAM writes the exam kind's colour. Stuck and the HUD cards are states, not kinds; they keep
   their own slots (the projection returns a stuck block to its kind's colour; the title keeps the marker). */
var SYSTEM_COLORS = {
  LECTURE: KIND_CALENDAR_COLOR.class,
  PRE_READ_REVIEW: KIND_CALENDAR_COLOR.prep,
  STUDY_PREREAD: KIND_CALENDAR_COLOR.prep,
  STUDY_REVIEW: KIND_CALENDAR_COLOR.prep,
  DEEP_WORK_DEFAULT: KIND_CALENDAR_COLOR.study,
  DEEP_WORK_FLOW: KIND_CALENDAR_COLOR.done,   // a block that went well is a block that happened
  DEEP_WORK_STUCK: "6",   // Tangerine (Orange)
  PLACEHOLDER: "4",       // Flamingo (Light Red/Pink)
  DEADLINE_URGENT: KIND_CALENDAR_COLOR.exam,
  EXAM: KIND_CALENDAR_COLOR.exam,
  EXAM_PREP: KIND_CALENDAR_COLOR.examprep,
  DEBT_CATCHUP: KIND_CALENDAR_COLOR.catchup,
  SYSTEM_BANNER: "1",     // Lavender (Pale Blue/Purple)
  DEBT_GAUGE: "5",        // Banana (Yellow)
  HUD_DAY_OFF: "1",       // Lavender (Day Off / Rest)
  HUD_ALL_CLEAR: "2",     // Sage (All Caught Up / Normal)
  HUD_DEBT_ACTIVE: "5",   // Banana (Active Backlog Debt)
  HUD_REFLECTIONS: "6",   // Tangerine (Pending Reflections)
  HUD_DEFICIT: "11"       // Tomato (Infeasible Schedule)
};

/**
 * PER-COURSE IDENTITY COLOURS — FOR THE APP, NOT FOR GOOGLE CALENDAR.
 *
 * The two colour tables above and below this comment answer two different
 * questions, and the split is forced rather than chosen.
 *
 * Google Calendar gives a script exactly eleven colour slots: `COLOR_1` through
 * `COLOR_11`, plus `default`. There is no twelfth. `SYSTEM_COLORS` spends all
 * eleven on meaning — an exam or a deadline is Tomato, a run-up block Grape, a stuck block is
 * Tangerine — so a calendar colour answers "what kind of thing is this" and
 * there is nothing left to answer "which course is this". That is the correct
 * allocation: a colour that meant "course" would have to displace a colour that
 * means "exam", and the calendar is where the semantics are worth more.
 *
 * The app has no such limit. Its course chips, headers and accents are React
 * elements and `Course.color` is an arbitrary CSS colour, so per-course identity
 * lives there instead — and this table is its single source of truth, served to
 * the UI in the cockpit state as `coursePalette`.
 *
 * Twelve hues, evenly spaced, at a weight that holds white text and stays
 * legible on both the light and the dark theme. Chosen to be distinguishable
 * from each other first: two courses whose colours are hard to tell apart are
 * worse than two courses that share one, because the user cannot tell a near
 * miss from a match. Assignment is `index % length`, so a thirteenth course
 * reuses the first colour deliberately rather than inventing an approximation.
 *
 * This is a seed table in the sense MASTER_INSTRUCTION §1 means: a table of
 * design constants the user may edit. It holds no example course, and nothing
 * branches on its contents.
 */
/* NO SIGNAL COLOURS (2026-09-28, the student: "we have 4 green-ish courses, but they can't use green because it is
   for indicating done ... only have colours that won't confuse the user"). Green means done and rest, red an exam
   or a hard deadline, yellow catch-up: a course may not wear them. Eight identity colours, far apart, and the app's
   picker offers exactly these (courseModel.CHIP_COLOURS; a probe keeps the two equal). A stored colour outside them
   is repainted at read time with the first one free (cockpitMapper.settleCourseColours); nothing is rewritten. */
/* DEFAULT LECTURE MODE (S06b, the user accepted the design default 2026-11-05): "Lectures are self-taught in every course
   (except mandatory sessions and any lecture you mark as attended)". A course with no lectureMode setting reads this.
   THE ONE CHANGE that moves every existing course to self-taught lectures (no pre-read or review, nothing owed): set it
   to 'attend' to put every course back to what it was before. A course's own setting (update_course_policy lectureMode)
   always wins. */
var LECTURE_MODE_DEFAULT = 'self';

var COURSE_APP_PALETTE = [
  "#2563EB", // Blue
  "#7C3AED", // Violet
  "#DB2777", // Pink
  "#EA580C", // Orange
  "#92400E", // Brown
  "#475569", // Slate
  "#C026D3", // Fuchsia
  "#1E3A8A"  // Navy
];

/* ── THE BRIDGE BETWEEN THE TWO TABLES ABOVE ────────────────────────────────
   `SYSTEM_COLORS` spends Google's eleven slots on MEANING and the palette
   spends twelve CSS hues on IDENTITY, and the block comment above says the two
   cannot be reconciled because there is no twelfth Google slot. That is true of
   a one-to-one mapping and it is why this function maps FAMILIES, not courses:
   a course does not get its own calendar colour, it gets the colour of the hue
   family its app colour belongs to. A student reading the calendar sees "this
   is the green course" rather than "this is course #7", which is the most the
   eleven slots can honestly carry.

   "8" AND "11" ARE EXCLUDED, deliberately and for different reasons.
   "8" is Graphite, and it is what every non-exam TimeEdit event used to get --
   the whole point of this function is that "un-classified grey" stops being the
   answer for a course we can name. "11" is Tomato, held by DEADLINE_URGENT, and
   an urgent deadline must stay the one thing on the calendar that shouts.

   Since Era 3 (E5) nothing on the calendar comes through here: colour means kind, and a class is Graphite. It is
   kept for the app's course swatches. The exam branch never came through here. Exams keep their kind colour, which is
   `SYSTEM_COLORS.EXAM` and which this function would otherwise overwrite with
   something course-coloured -- an exam's colour answers "what kind of thing is
   this", and that question outranks "which course". */
var COURSE_COLOR_IDS = {
  SAGE: "2",        // light green
  PEACOCK: "7",     // cyan / light blue
  GRAPE: "3",       // purple / violet
  FLAMINGO: "4",    // pink / rose / red
  BANANA: "5",      // yellow
  TANGERINE: "6",   // orange / amber
  BLUEBERRY: "9",   // deep blue
  BASIL: "10"       // dark green
};

/* The stable fallback set, used when a course has no hex at all. The order is
   fixed and every id in it is vibrant; a tag's position in it is decided by the
   hash below and never by insertion order, so adding a course never repaints an
   existing one. */
var COURSE_COLOR_FALLBACK_IDS = ["7", "10", "3", "6", "9", "2", "4"];

/** `#rgb` / `#rrggbb` → {h, s, l}, or null if it is not a colour at all. */
function _hexToHsl(hex) {
  if (!hex || typeof hex !== "string") return null;
  var m = hex.trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) {
    var m3 = hex.trim().match(/^#?([0-9a-f]{3})$/i);
    if (!m3) return null;
    var c = m3[1];
    m = [null, c[0] + c[0] + c[1] + c[1] + c[2] + c[2]];
  }
  var r = parseInt(m[1].slice(0, 2), 16) / 255;
  var g = parseInt(m[1].slice(2, 4), 16) / 255;
  var b = parseInt(m[1].slice(4, 6), 16) / 255;
  var max = Math.max(r, g, b), min = Math.min(r, g, b);
  var l = (max + min) / 2;
  var d = max - min;
  var h = 0, s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return { h: h, s: s, l: l };
}

/** The hue family's id, with the light/dark member chosen by lightness. */
function _googleColorIdForHsl(hsl) {
  if (!hsl) return null;
  var h = hsl.h, l = hsl.l;
  /* Below this saturation the hue is noise -- two greys a few degrees apart
     would land in different families and look arbitrary to the student. Read as
     "not a colour" and let the tag hash decide instead, which at least keeps the
     answer stable. */
  if (hsl.s < 0.12) return null;
  if (h < 15 || h >= 345) return COURSE_COLOR_IDS.FLAMINGO;
  if (h < 45)  return (l < 0.5) ? COURSE_COLOR_IDS.TANGERINE : COURSE_COLOR_IDS.BANANA;
  if (h < 70)  return COURSE_COLOR_IDS.BANANA;
  if (h < 165) return (l < 0.45) ? COURSE_COLOR_IDS.BASIL : COURSE_COLOR_IDS.SAGE;
  if (h < 200) return COURSE_COLOR_IDS.PEACOCK;
  if (h < 235) return (l < 0.5) ? COURSE_COLOR_IDS.BLUEBERRY : COURSE_COLOR_IDS.PEACOCK;
  if (h < 310) return COURSE_COLOR_IDS.GRAPE;
  return COURSE_COLOR_IDS.FLAMINGO;
}

/**
 * A stable Google Calendar colour id for a course.
 *
 * `hexColor` is the course's app palette colour when one is known. The backend
 * currently has none: `COURSE_APP_PALETTE` is indexed FRONTEND-side
 * (`cockpitMapper`), and the backend only ever serves the palette array, so
 * every backend caller takes the hash path. The parameter is here because the
 * mapping is the interesting half and a UI caller that does know the hex should
 * get the family answer rather than a hash.
 *
 * "STABLE" IS THE LOAD-BEARING WORD. The same tag must give the same colour on
 * every run and in every environment, so the hash is over the uppercased tag
 * with no salt and no dependence on map iteration order. A course that changed
 * colour between two syncs would read as two courses.
 */
function getGoogleColorForCourse(courseTag, hexColor) {
  var byHex = _googleColorIdForHsl(_hexToHsl(hexColor));
  if (byHex) return byHex;
  var tag = String(courseTag == null ? "" : courseTag).trim().toUpperCase();
  if (!tag) return COURSE_COLOR_FALLBACK_IDS[0];
  /* djb2. Chosen because it is four lines, has no dependencies, and gives a
     well-spread result on the short ASCII tags course codes actually are. */
  var h = 5381;
  for (var i = 0; i < tag.length; i++) {
    h = ((h * 33) + tag.charCodeAt(i)) >>> 0;
  }
  return COURSE_COLOR_FALLBACK_IDS[h % COURSE_COLOR_FALLBACK_IDS.length];
}

/* ── COURSE NICKNAMES ON THE CALENDAR ───────────────────────────────────────
   A course has two names: the TAG, which is the identity key everywhere in this
   tree (`course_<tag>` containers, `TIMEEDIT_UID_MAP` keys, policy records), and
   the NICKNAME the student typed, which is what they actually recognise on a
   calendar. Before this pair of functions the nickname existed only in the app's
   own chip, and every calendar title carried the tag.

   THE TWO DIRECTIONS ARE NOT SYMMETRIC, which is why there are two functions and
   not one. `getCourseDisplayTag` is the easy direction: tag to nickname, a single
   record lookup, and a miss is harmless because the tag is a perfectly good thing
   to show. `resolveCourseTagFromTitleToken` is the hard one: it goes BACKWARDS,
   from a word parsed out of a title to the canonical tag, and it has to exist
   because four matchers parse the token in front of the ` · ` separator and then
   test it against the configured feed tags -- a nickname-led title fails all four
   (delete_course's sweep, `isTimeEditLectureTitle`, `extractCourseTag` and
   everything downstream of it). Those matchers call this, so the display change
   does not cost them their identity logic. */

/**
 * The name to SHOW for a course: its nickname if it has one, else its tag.
 *
 * Never throws and never returns empty: a caller composing a calendar title has
 * no sensible alternative to a string, so every failure path answers with the tag
 * it was given.
 */
function getCourseDisplayTag(courseTag) {
  if (!courseTag) return "General";
  try {
    var policy = (typeof getCoursePolicyRecord === 'function') ? getCoursePolicyRecord(courseTag) : null;
    if (policy && policy.alias && policy.alias.trim()) {
      return policy.alias.trim();
    }
  } catch (e) {}
  return courseTag;
}

/* A course as a sentence names it (2026-10-02: "You sit MATRIS at that time", "When is Assignment (PRESTANDA) due?"): the
   student's nickname, else the registry's short name ("Matris", "Program Språk"), else the code. The app's chips say the
   same (courseName in Tags.tsx). For prose only: calendar titles keep getCourseDisplayTag, so no event is renamed. */
function courseSpokenName(courseTag) {
  if (!courseTag) return '';
  var alias = getCourseDisplayTag(courseTag);
  if (alias && alias !== courseTag) return alias;
  try {
    var reg = JSON.parse(_readerProps().getProperty('COURSE_REGISTRY') || '{}') || {};
    var up = String(courseTag).toUpperCase();
    for (var k in reg) {
      if (String(k).toUpperCase() !== up) continue;
      var nm = String((reg[k] && reg[k].name) || '').trim();
      if (nm && nm.length <= 18) return nm;
    }
  } catch (e) {}
  return courseTag;
}

/* Nickname(lowercased) -> canonical tag, built once and reset per sync.
   Memoised because the alternative is a PropertiesService read per event, and a
   satellite run walks every event of every lecture in the window. */
var _COURSE_TAG_BY_DISPLAY = null;

/** Drop the memo. Called at the top of a sync so a nickname edited in the app is
 *  picked up by the next run rather than by the next cold start. */
function resetCourseDisplayMemo() {
  _COURSE_TAG_BY_DISPLAY = null;
}

function _courseDisplayIndex() {
  if (_COURSE_TAG_BY_DISPLAY) return _COURSE_TAG_BY_DISPLAY;
  var idx = {};
  try {
    var feeds = (typeof getAllTimeEditFeeds === 'function') ? getAllTimeEditFeeds() : null;
    var feedKeys = {};
    if (feeds) {
      for (var fk in feeds) { if (Object.prototype.hasOwnProperty.call(feeds, fk)) feedKeys[String(fk).toLowerCase()] = true; }
    }
    if (typeof getAllCourseRhythms === 'function') {
      var all = getAllCourseRhythms() || {};
      for (var tag in all) {
        if (!Object.prototype.hasOwnProperty.call(all, tag)) continue;
        var al = all[tag] && all[tag].alias;
        if (typeof al !== 'string' || !al.trim()) continue;
        var key = al.trim().toLowerCase();
        /* A nickname that is ALSO a real feed tag does not get to shadow it --
           the configured tag wins, because it is the key the UID map and the
           policy record are actually filed under. Without this, nicknaming
           TMA044 "Matris" would silently re-point every matcher at a different
           course than the one the calendar event belongs to. */
        if (feedKeys[key]) continue;
        if (!idx[key]) idx[key] = tag;
      }
    }
  } catch (e) { /* an unreadable policy store yields an empty map, i.e. tags */ }
  _COURSE_TAG_BY_DISPLAY = idx;
  return idx;
}

/**
 * A token parsed out of a calendar title → the canonical course tag.
 *
 * Returns the token unchanged when nothing matches, so a caller can use the
 * result unconditionally: an unrecognised word behaves exactly as it did before
 * nicknames existed.
 */
function resolveCourseTagFromTitleToken(token) {
  var t = String(token == null ? '' : token).trim();
  if (!t) return t;
  var hit = _courseDisplayIndex()[t.toLowerCase()];
  return hit || t;
}

/**
 * The course a calendar title EXPLICITLY names, or null. Unlike extractCourseTag, this understands the
 * nickname-led form the sync writes ("Prestanda · Föreläsning 3"): the leading token before the separator is
 * resolved through the nickname index and accepted only if it is a course the user is actually enrolled in.
 * A word that merely precedes a dot ("Lunch · 12:00") is not a course and yields null. (F-10)
 */
function getTitleExplicitCourse(title) {
  var raw = String(title == null ? '' : title);
  var viaTag = (typeof resolveDomainCourse === 'function') ? resolveDomainCourse('', raw) : null;
  if (viaTag && viaTag !== 'General') return viaTag;
  var m = raw.match(/^\s*([^·\[\]]+?)\s*·/);
  if (!m) return null;
  var tag = resolveCourseTagFromTitleToken(m[1]);
  return (tag && typeof isEnrolledCourseTag === 'function' && isEnrolledCourseTag(tag)) ? tag : null;
}

/* ── REFLECTION TITLE MARKERS, IN ONE PLACE ─────────────────────────────────
   A reflected block carries a marker in front of its canonical title:
   `✓ Done: 📖 Pre-Read · Övning 3`. Two files need to agree on that vocabulary
   -- `_mutateCalendarEventReflection` writes it and `selfRepairTitle` has to
   see past it -- and they were about to state it twice. That is the defect this
   file keeps producing ("the same list in two places and only one live"), so
   the strings live here and both readers use them. */
var REFLECTION_TITLE_MARKERS = {
  done: "✓ Done",
  stuck: "🟡 Stuck",
  flow: "🟢 Flow"
};
/** Matches any marker and the separator after it, for stripping. */
var REFLECTION_TITLE_MARKER_RE = /^(?:✓\s*Done|🟡\s*Stuck|🟢\s*Flow)\s*:\s*/i;

/**
 * Deterministic Clock Abstraction for Production & Simulation Testing
 * All engine time lookups route through Clock.now().
 */
var Clock = {
  now: function() {
    try {
      if (typeof PropertiesService !== "undefined" && PropertiesService.getScriptProperties) {
        var simMs = PropertiesService.getScriptProperties().getProperty("SIMULATION_NOW_MS");
        if (simMs) {
          var ms = parseInt(simMs, 10);
          if (!isNaN(ms) && ms > 0) return new Date(ms);
        }
      }
    } catch(e) {}
    return new Date();
  },

  today: function() {
    var n = this.now();
    return new Date(n.getFullYear(), n.getMonth(), n.getDate(), 0, 0, 0);
  },

  set: function(isoOrDateOrMs) {
    var ms = (typeof isoOrDateOrMs === "number")
      ? isoOrDateOrMs
      : (isoOrDateOrMs instanceof Date ? isoOrDateOrMs.getTime() : new Date(isoOrDateOrMs).getTime());
    var props = PropertiesService.getScriptProperties();
    props.setProperty("SIMULATION_NOW_MS", String(ms));
    props.setProperty("SIMULATION_ENABLED", "true");
    return new Date(ms);
  },

  advanceMinutes: function(mins) {
    var cur = this.now().getTime();
    var next = cur + (mins * 60000);
    return this.set(next);
  },

  advanceHours: function(hours) {
    return this.advanceMinutes(hours * 60);
  },

  advanceToTime: function(hours, mins) {
    var cur = this.now();
    var next = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate(), hours, mins || 0, 0);
    if (next.getTime() <= cur.getTime()) {
      next.setDate(next.getDate() + 1);
    }
    return this.set(next.getTime());
  },

  reset: function() {
    var props = PropertiesService.getScriptProperties();
    props.deleteProperty("SIMULATION_NOW_MS");
    props.setProperty("SIMULATION_ENABLED", "false");
    return new Date();
  },

  isSimulation: function() {
    try {
      var p = PropertiesService.getScriptProperties().getProperty("SIMULATION_ENABLED");
      return p === "true";
    } catch(e) {
      return false;
    }
  },

  getState: function() {
    var sim = this.isSimulation();
    var n = this.now();
    return {
      simulationEnabled: sim,
      nowIso: n.toISOString(),
      nowMs: n.getTime(),
      formatted: Utilities.formatDate(n, Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm (EEE)")
    };
  }
};

/**
 * Resolves the active calendar surface:
 * Returns the dedicated air-gapped simulation calendar if simulation mode is active,
 * or the user's primary calendar in normal production operation.
 */
function getActiveCalendar() {
  if (typeof Clock !== "undefined" && Clock.isSimulation()) {
    if (typeof getOrCreateSimulationCalendar === "function") {
      return getOrCreateSimulationCalendar();
    }
  }
  return CalendarApp.getDefaultCalendar();
}


var DEBT_AND_TRIAGE_UI = {
  DEBT_BANNER_PREFIX: "🍌 Debt: ",
  DEBT_BANNER_SUFFIX: "h — catching up this week",
  COMPRESSION_PREFIX: "📉 ",
  INTERVENTION_BANNER_TITLE: "⚙️ System adjusted ",
  SPARKLINE_STUCK: "▁",
  SPARKLINE_FLOW: "▅"
};

var EVENT_RULES = {
  SEMESTER_HORIZON_DAYS: 120, // 120-day semester lookahead for exams, deadlines, and dedup

  EXAM: {
    titleMatch: /\[EXAM\]|^Exam\s*:|\b(?:salstentamen|salstenta|tentamen|tenta|digital tentamen|omtentamen|omtent(?:a)?|dugga|final exam|midterm|examination)\b/i,
    runwayDaysMin: 7,
    runwayDaysMax: 21,
    hoursPerRunwayDay: 1.0,
    preBufferMin: 60, // 60m mental decompression and travel buffer before exams
    postBufferMin: 30
  },

  ACADEMIC: {
    /* No titleMatch: "is this a class?" is answered by the type table and the course registry (classify(),
       below). The regex that stood here called ANY "word ·" or "[word]" title a class by shape ("Sleep · 8h",
       "[Gym] legs", F-14) and its keyword list used ASCII \b, so "övning" after a space never matched (F-15). */
    preBufferMin: 15,
    postBufferByHours: [
      { minHours: 4, bufferMin: 30 },
      { minHours: 2, bufferMin: 15 },
      { minHours: 0, bufferMin: 10 }
    ],
    preread: { fracOfDuration: 1 / 4, minMin: 20, maxMin: 30 },
    review: { fracOfDuration: 1 / 4, minMin: 20, maxMin: 30 }
  },

  STUDY_BLOCK: {
    titleMatch: /^🎯|\[STUDY\]|\[PRE-READ\]|\[REVIEW\]|\[DEEP[\s-]WORK\]|\[EXAM[\s-]STUDY\]|\[DEBT[\s-]CATCH-UP\]|\[CATCH-UP\]|📖\s*Pre-Read|🔁\s*Review|🎯\s*(?:Deep Work|Exam)|⚡\s*Deep Work|🫐\s*Catch-Up|🩹\s*Catch-Up|📤\s*Final Review|\bDeep Work\b/i,
    interBlockBufferMin: 5
  },

  MANUAL: {
    defaultBufferMin: 10,
    tagRules: [
      { pattern: /#?high-friction|\bpub\b|\bhangout\b|\bdinner\b/i, bufferMin: 25 },
      { pattern: /#?quick|\btalk\b|\bprof\b|\bcall\b/i, bufferMin: 5 }
    ]
  },

  /**
   * What this app wrote, and may therefore remove.
   *
   * The calendar holds two kinds of thing: what you put there, and what the app
   * put there. A delete control has to tell them apart, and it has to refuse
   * rather than guess — removing a real lecture is not recoverable, and the
   * standing rule is that one is never touched.
   *
   * The app writes exactly two forms: the study blocks the engine materialises
   * (matched by STUDY_BLOCK above, which is referenced rather than restated so
   * the two cannot drift), and the deadline/exam entries `add_task` creates,
   * which carry a bracketed tag. A plain title — "Föreläsning 3", "Tandläkare",
   * "Läsgrupp" — carries no tag and is yours.
   *
   * `#<n>h` is deliberately NOT sufficient on its own: `add_task` appends it,
   * but a user can type it too, and treating it as proof of ownership would
   * hand the delete control a lecture the moment someone wrote "#3h" in it.
   */
  APP_OWNED: {
    tagMatch: /^\s*(?:\[(?:EXAM|DEADLINE|ASSIGNMENT|STUDY|PRE-READ|REVIEW|CATCH-UP|DEEP[\s-]WORK|EXAM[\s-]STUDY|DEBT[\s-]CATCH-UP|FINAL REVIEW)\]|🎯|📖|🔁|⚡|🫐|🩹|📤)/i
  },

  ASSIGNMENT: {
    runwayDaysMin: 7,
    maxDailyChunks: 2, // Maximum 2 chunks (100m) per assignment per calendar day
    defaultEstHours: 5.0
  }
};

/* ============================================================
   EVENT TYPES — the classifier's table, as data
   ============================================================
   These five types used to be a hardcoded table of live RegExp objects, which
   cannot be serialised and therefore could never be edited from the app. That
   is why "Laboration" behaved the way it did whether or not it matched how you
   actually work, and why adding a type meant editing this file.

   They are now seed data. getEventTypes() reads the user's stored table and
   falls back to these, so the shipped types are editable and deletable and a
   new type is a record rather than a code change.

   Keywords are stored as plain strings and compiled here, preserving the
   boundary convention the originals used (a match must not sit inside a
   longer word, so "lab" does not fire on "laboration" — the explicit keyword
   does). `patterns` stays available for the few rules that genuinely need a
   raw expression.
   ============================================================ */

function _escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

/** Compile a keyword list into the boundary-anchored alternation the originals used.
 *
 *  The alternation is CAPTURING, which is the only change from the original
 *  non-capturing form and changes no match: `test()` behaves identically. It is
 *  what lets `classifyMatchReport` say which word matched, using the very same
 *  regex that did the matching rather than a second one that could disagree.
 *  Keywords are escaped by `_escapeRe`, so no alternative can contain a group of
 *  its own and group 1 is always the word. */
function _buildTypePattern(keywords) {
  var parts = [];
  for (var i = 0; i < keywords.length; i++) {
    var kw = String(keywords[i] || '').trim();
    if (kw) parts.push(_escapeRe(kw));
  }
  if (!parts.length) return null;
  /* UNICODE-AWARE BOUNDARY. This was `[^a-zåäö0-9_]`, which knows three non-ASCII letters: é, ü, ø, ł and every
     non-Latin script counted as a boundary, so a keyword matched inside a longer word wherever the neighbouring
     letter was not Swedish. A boundary is now "not a letter or number in any script" (lookarounds, so the match
     still consumes only the word and group 1 is still the word for classifyMatchReport). F-15. */
  return new RegExp("(?<![\\p{L}\\p{N}_])(" + parts.join("|") + ")(?![\\p{L}\\p{N}_])", "iu");
}

var DEFAULT_EVENT_TYPES = [
  {
    id: "exam",
    name: "Exam / Tentamen",
    order: 10,
    keywords: ["tentamen", "tenta", "salstenta", "salstentamen", "digital tentamen", "omtentamen",
               "omtenta", "dugga", "final exam", "midterm", "examination"],
    patterns: ["\\[EXAM\\]", "^Exam\\s*:", "\\bexam\\b"],
    rules: { hasPreread: false, hasReview: false, generatesMissedDebt: false, canCollide: false, isExam: true,
             createsWork: true, workRank: 1 }
  },
  {
    /* The type the user's complaint was about. Their model, in their words:
       "they are basically assignments, but less priority, they have a
       deadline, u specify time, same with making exercises". So a hand-in is
       the same OBJECT as an exam -- a date plus an estimate, turned into
       study blocks -- and the difference is priority, which is its own
       setting. What was missing was any way for the classifier to recognise
       one: the table had exam, lecture, handledning, lab, exercise and
       personal, and NO type for the thing the app's own containers call
       "All Assignments". An assignment could only be ingested if its title
       happened to contain one of three hardcoded words.

       The keywords are a starting point, not a definition. Boundary matching
       means `tenta` does not fire inside `hemtenta` and `lab` does not fire
       inside `labbrapport`, which is why the longer spellings are listed
       explicitly. `deadline` is deliberately absent: it is the word that
       admitted the admissions deadline, and the app's own convention for
       "this is due" is the [DEADLINE] tag below. A user whose hand-ins are
       titled "Deadline: Lab 3" adds that one word on the Event Types
       screen and the whole path follows -- which is the point of it being
       here instead of in a regex.

       It carries no pre-read and no review: a hand-in is not an occasion you
       attend and prepare for, it is work the scheduler places study time
       against, which is what createsWork asks for. */
    id: "handin",
    name: "Hand-in / Inlämning / Assignment",
    order: 15,
    keywords: ["inlämning", "inlämningar", "inlämningsuppgift", "inlämningsuppgifter",
               "inlämningsdatum", "hemtenta", "hemtentamen", "hand-in", "handin", "redovisning",
               "rapport", "labbrapport", "projektarbete", "projektrapport",
               "assignment", "submission",
               /* SWEDISH COMPOUNDS, listed rather than left to the pattern builder.
                  `_buildTypePattern` (above) requires a leading word boundary, so
                  `inlämning` cannot match inside `Projektinlämning` — the keyword
                  has to appear as a whole word. Loosening that boundary in the
                  BUILDER was the alternative and is worse: it is shared by every
                  type, so `lab` would match inside `labbrapport` and `exam` inside
                  `examination`, and lectures, labs and exams would compete for the
                  same titles. Enumerating them here confines the change to this
                  type, and this is the table the Event Types screen edits anyway —
                  which is the point of the table existing. `labbrapport` is already
                  listed above, so it is not repeated. */
               "projektinlämning", "modulinlämning", "delinlämning",
               "slutredovisning", "hemuppgift"],
    patterns: ["\\[DEADLINE\\]", "\\[ASSIGNMENT\\]"],
    /* `isHandin` is what lets the Canvas deduplicator ask the table "is this a
       hand-in?" instead of listing the three assignment titles that happened to
       be in the calendar the day it was written. Same mechanism as `isExam` on
       the exam type and `isPersonal` on personal time: the flag is data, so a
       hand-in type the user renames or retunes still answers correctly. */
    rules: { hasPreread: false, hasReview: false, generatesMissedDebt: false, canCollide: false,
             createsWork: true, workRank: 2, isHandin: true }
  },
  {
    id: "lecture",
    name: "Lecture / Föreläsning",
    order: 20,
    keywords: ["föreläsning", "lecture", "kursstart", "introduktion"],
    rules: { hasPreread: true, prereadMinMin: 20, prereadMaxMin: 30,
             hasReview: true,  reviewMinMin: 20,  reviewMaxMin: 30,
             generatesMissedDebt: true, canCollide: true }
  },
  {
    id: "handledning",
    name: "Tutor Help / Handledning / Supervision",
    order: 30,
    keywords: ["handledning", "tutor", "tutorial", "supervision", "helpdesk", "frågestund"],
    rules: { hasPreread: false, hasReview: false, generatesMissedDebt: false, canCollide: false }
  },
  {
    id: "lab",
    name: "Lab / Laboration / Workshop",
    order: 40,
    keywords: ["lab", "labb", "laboration", "workshop", "datorsal"],
    /* `hasPreread` was already true here; the BAND is what changed. 15-20 was
       sized for reading a lab handout, and a lab's real preparation is the
       protocol, the equipment list and the pre-lab calculations — the same
       order of work as the session itself, not a glance at a PDF.
       THE BAND'S `min` IS A FLOOR, NOT A HINT. `resolveBlockLengthMin` ends in
       `Math.min(band.max, Math.max(band.min, wanted))`, so declaring 60 makes
       the wanted value — `max(20, classMinutes/4 × fatigue)` — irrelevant for
       every lab: a 90-minute lab wants ~23 and gets 60. That is the intent
       here, but it is worth knowing that lowering only `prereadMaxMin` would
       change nothing at all. */
    rules: { hasPreread: true, prereadMinMin: 60, prereadMaxMin: 90,
             hasReview: false, generatesMissedDebt: false, canCollide: false }
  },
  {
    id: "exercise",
    name: "Exercise / Övning / Seminar",
    order: 50,
    keywords: ["övning", "exercise", "seminar", "seminarium", "räknestuga", "lektion"],
    /* Exercises now carry a pre-read, which is what makes the satellite placer
       put preparation before an övning instead of only after it. `hasReview`
       was already true; this closes the other half.
       Nothing else had to change for it to work, and that is worth stating so
       the next reader does not go looking for a second switch. The placer is
       type-agnostic by construction — `buildClusters` groups events by time
       proximity alone, and `processSatellites` walks every kind with no type
       filter — so the ONLY thing deciding whether an exercise gets a pre-read
       is this flag, read per event through `classifyAcademicEvent` at
       module2_generator.js:918. Flipping it is the whole feature.
       The 60/90 band is the same deliberate floor as the lab above: an övning
       is prepared for by working problems, not by skimming, and
       `resolveBlockLengthMin` will not go below `prereadMinMin`. */
    rules: { hasPreread: true, prereadMinMin: 60, prereadMaxMin: 90,
             hasReview: true, reviewMinMin: 15, reviewMaxMin: 25,
             generatesMissedDebt: false, canCollide: false }
  },
  {
    // Last, so every academic type outranks it: a "Föreläsning om tandläkare"
    // is a lecture, not a dentist appointment. It sits here because the
    // alternative was worse — the personal-event rule used to live on the
    // `cat_personal` container, whose `hasPreread`/`hasReview` are structural
    // keys the cascade discards, so a lunch, a gym session or a doctor's visit
    // was being given a pre-read and a review and nobody could see why.
    //
    // It is seed data like the rest: rename it, retune it, or delete it from
    // the app. Deleting it sends these titles back to whatever unrecognised
    // items become, which is itself a setting.
    id: "personal",
    name: "Personal / Private",
    order: 60,
    keywords: ["lunch", "träning", "fika", "läkarbesök", "möte", "personal", "privat", "gym", "tandläkare"],
    // `isPersonal` is what makes this type the one that is NOT academic, for
    // `isNamedAcademicTitle`. Seed data, exactly like `isExam` on the exam type:
    // rename it, retune it or delete it, and the predicate follows the table
    // rather than a name written into a branch.
    rules: { hasPreread: false, hasReview: false, generatesMissedDebt: false, canCollide: false, isPersonal: true }
  },
  {
    id: "other",
    name: "Unclassified / Other",
    order: 90,
    keywords: ["övrigt", "other", "unclassified", "information", "antagning", "registrering", "admin"],
    patterns: [],
    rules: { hasPreread: false, hasReview: false, generatesMissedDebt: false, canCollide: false, isOther: true, unclassified: true }
  }
];

// What an occasion gets when nothing identifies its type. An unclassifiable
// calendar item is not a reason to hand the scheduler an incomplete policy.
var DEFAULT_PREP_FLAGS = { hasPreread: true, hasReview: true, canCollide: false };

var EVENT_TYPES_PROP = "EVENT_TYPES";
// Which type an unrecognised calendar item becomes. Stored separately from the
// type table rather than as a reserved key inside it, so a user can never
// collide with it by naming a type "__unclassified__".
var EVENT_TYPES_DEFAULT_PROP = "EVENT_TYPES_DEFAULT";
var _eventTypeCache = null;

/* ============================================================
   WHAT AN EVENT TYPE IS ALLOWED TO SAY ABOUT ITSELF
   ============================================================
   A type describes the shape of one kind of occasion: whether it has a
   pre-read, how long that pre-read may run, whether it creates debt when
   missed. It does not get to move the sleep window or the planning horizon —
   those are properties of the week, not of a lecture.

   This table is the vocabulary, declared once. It replaces two worse
   arrangements: the ranges used to exist only as whatever a shipped type
   happened to write (`prereadMinMin: 20`), and the settings screen used to
   offer all 34 global knobs as "type rules", which invited a type to set
   SLEEP_START. Anything here is validated on write; anything not here is
   refused rather than stored and silently ignored.
   ============================================================ */
var EVENT_TYPE_RULE_GROUPS = [
  { id: 'preparation', title: 'Preparation', order: 10,
    note: 'What this kind of occasion asks for before and after it. Leaving a range unset means the system default applies.' },
  { id: 'exam', title: 'Exam behaviour', order: 20,
    note: 'Only meaningful when this type counts as an exam. Ignored otherwise.' },
  /* Priority is a different question from the exam group above, and it is the
     one the user named when he described his own model: an exam, a hand-in and
     an exercise are the same object -- a date plus an estimate -- and what
     separates them is what to work on first. The settings screen already
     carries three ranks under "What To Catch Up First", ordering the debt the
     app holds for a missed lecture or a missed block. Those decide what to
     catch up on; this decides which work gets placed first, and neither setting
     moves the other. Both are declared the same way -- a rank, lowest first --
     so the user learns one idea rather than two. */
  { id: 'priority', title: 'Priority', order: 30,
    note: 'Orders the work this kind creates against other work of its own kind. Only meaningful for a type that becomes work to study for.' }
];

var EVENT_TYPE_RULE_FIELDS = [
  // These four are lengths, and a length of zero is not how "this type gets no
  // pre-read" is said — the flag below is. Zero here was worse than useless:
  // the placer reads the length as `prereadMinMin || 20`, so a 0 was accepted
  // by the editor, stored, and then silently replaced by 20 minutes. A value
  // that appears to save and changes nothing is the failure this vocabulary
  // exists to prevent, so the range starts at one minute and the note says
  // where "none" actually lives. The three exam-group fields below are caps,
  // windows and buffers — a zero there is real and safe, and stays allowed.
  { key: 'prereadMinMin',      label: 'Pre-read — shortest',  unit: 'min', type: 'int',    min: 1, max: 180, group: 'preparation',
    note: 'The least preparation this occasion is given. For none at all, turn off “Gets a pre-read”.' },
  { key: 'prereadMaxMin',      label: 'Pre-read — longest',   unit: 'min', type: 'int',    min: 1, max: 240, group: 'preparation',
    note: 'The most. The engine picks inside this range based on how much the material looks like it needs.' },
  { key: 'reviewMinMin',       label: 'Review — shortest',    unit: 'min', type: 'int',    min: 1, max: 180, group: 'preparation',
    note: 'The least consolidation placed after this occasion. For none at all, turn off “Gets a review”.' },
  { key: 'reviewMaxMin',       label: 'Review — longest',     unit: 'min', type: 'int',    min: 1, max: 240, group: 'preparation',
    note: 'The most. A heavy course usually wants the top of this range.' },
  { key: 'examTaperHours',     label: 'Taper window',         unit: 'h',   type: 'number', min: 0, max: 168, group: 'exam',
    note: 'How long before this occasion new heavy material stops being started.' },
  { key: 'examTaperMaxChunks', label: 'Taper max per day',    unit: 'chunks', type: 'int', min: 0, max: 8,   group: 'exam',
    note: 'A stricter per-day limit inside the taper window.' },
  { key: 'quietBufferMin',     label: 'Quiet buffer before',  unit: 'min', type: 'int',    min: 0, max: 240, group: 'exam',
    note: 'A clear gap kept immediately before the occasion starts.' },
  /* A rank, not a score, and the same polarity as the three catch-up ranks on
     the settings screen: 1 goes first. It is stored as a number because that is
     the only shape the validator and the editor share, and the note carries the
     words -- "rank" in a 42px column beside the box is not an explanation.

     The range is 1..9 for the same reason the catch-up ranks are: a rank is an
     ORDER, and the numbers between the ones you use have to exist so that a
     later item can be placed between two earlier ones without renumbering. */
  { key: 'workRank',           label: 'Rank among work',      unit: 'rank', type: 'int',   min: 1, max: 9,   group: 'priority',
    note: '1 goes first. Rank 1 counts this kind as twice as urgent as its date alone says, and the effect is divided by the rank, so a 2 is half of that and a 3 a third. Left blank, the deadline alone decides. It cannot overturn an emergency: work due tomorrow still comes first.' },
  /* Q116 (moments.js): when two fixed things overlap, the higher rank goes. 5 an exam you sit, 4 required, 3 expected,
     2 an ordinary class, 1 optional. A class that is a step of a course plan takes that step's rank instead. */
  { key: 'attendRank',         label: 'Rank when it clashes', unit: 'rank', type: 'int',   min: 1, max: 5,   group: 'priority',
    note: 'When two things overlap, the higher goes and the other is skipped (you can always choose otherwise). 5 an exam you sit, 4 required, 3 expected, 2 an ordinary class, 1 optional.' }
];

/**
 * The booleans. Declared here so the editor and the validator agree.
 *
 * `EVENT_TYPE_FLAGS.length` is the one place their number is stated -- the
 * editor's toggles and the validator's accepted keys are both this array, so
 * adding a row here is the whole of adding a flag.
 *
 * A row may carry `inherits`: the key of another rule this one follows while it
 * is unset. That is what makes a flag TRI-STATE -- unset means "ask the other
 * rule", which is how a new policy ships without changing the behaviour of a
 * single type that already exists. The editor reads this field off the row to
 * draw the effective value and to label it as inherited, so the fallback is
 * declared once, here, rather than known a second time in the view. */
var EVENT_TYPE_FLAGS = [
  { key: 'hasPreread',          label: 'Gets a pre-read',              note: 'Preparation is placed before each occurrence.' },
  { key: 'hasReview',           label: 'Gets a review',                note: 'Consolidation is placed after each occurrence.' },
  { key: 'generatesMissedDebt', label: 'Missing it creates debt',      note: 'Skipping an occurrence leaves work owed rather than lost.' },
  // The only one of the five with no reader in the scheduler, so its note says
  // so. The editor prints this string directly under the toggle, and a toggle
  // that says "May be double-booked" while nothing consults it is the app
  // promising an effect it does not deliver. The flag is kept — the value is
  // real, it reaches the resolved policy, and deleting a declared vocabulary
  // item would hide the gap instead of stating it.
  //
  // Two things also make the flag unusable as written, and neither is guessed
  // at here. (1) The polarity is undocumented and the two available sources
  // disagree: this label reads `true` as permission, while the test that
  // introduced the flag says `canCollide: false` means "Personal events must
  // not collide" — the opposite. (2) Collision is symmetric, so a boolean on
  // one type cannot decide a pair. Under either polarity the shipped seed is
  // anomalous: `lecture` is the only `true`, yet lecture-against-lecture is the
  // one clash that provably must be arbitrated, while lab/handledning/exercise
  // — the clashes the engine tolerates — are all `false`.
  { key: 'canCollide',          label: 'May be double-booked',         note: 'Two of these may be scheduled against each other. Not yet in force — the scheduler does not read this flag yet, so toggling it changes nothing today.' },
  { key: 'isExam',              label: 'Counts as an exam',            note: 'Exam-wave rules, exam-style block titles and the exam block colour apply. The run-up to its date is a separate flag below, on for this type unless you turn it off.' },
  /* The run-up: the taper, the quiet buffer and the pacing of the days before
     a DATE. It was reachable only through "Counts as an exam", so a hand-in
     could not be given a clear final evening without also being counted as an
     exam -- wave, horizon widening, block style and colour included.

     TRI-STATE, and the note says so, because the middle state is the one that
     matters: unset means "whatever `isExam` says", which is why no type in this
     build carries a value and nothing changes for anyone who does not come
     here. Set it on for a hand-in; set it off for an exam that wants no taper. */
  { key: 'getsDeadlineRunup',   label: 'Gets a deadline run-up',        inherits: 'isExam',
    note: 'The days before its date are paced: gentle while it is far off, a taper and a quiet buffer as it nears. Follows “Counts as an exam” until you set it yourself — turn it on for a hand-in whose last evening should stay clear, or off for an exam you want planned right up to the start.' },
  /* The one flag that decides whether a calendar item becomes work at all,
     so its note says what it does rather than naming a mechanism. It is the
     replacement for a hardcoded word list: `syncCalendarExamsAndTasks` used
     to ingest an item when its title matched
     /\[DEADLINE\]|\[ASSIGNMENT\]|\b(?:deadline|inlämning|inlämningsuppgift)\b/i,
     which admitted "FINAL DEADLINE: Antagning.se: Spring 2027 Application"
     as a five-hour assignment and rejected "Assignment 2" outright. The
     words now live on the type, where the screen can change them. */
  { key: 'createsWork',         label: 'Becomes work to study for',    note: 'A calendar item of this kind gets a task and study blocks placed before its date. Leave it off for things you attend rather than prepare for.' }
];

/**
 * Judge a set of rules written against an event type.
 *
 * @returns {{ok:boolean, rules:Object, rejected:Array<{key:string,reason:string}>}}
 */
function validateEventTypeRules(raw) {
  var out = {}, rejected = [];
  if (raw === undefined || raw === null) return { ok: true, rules: out, rejected: rejected };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, rules: out, rejected: [{ key: '(rules)', reason: 'Rules must be a set of named values.' }] };
  }
  var byFlag = {};
  for (var f = 0; f < EVENT_TYPE_FLAGS.length; f++) byFlag[EVENT_TYPE_FLAGS[f].key] = EVENT_TYPE_FLAGS[f];

  for (var k in raw) {
    if (!Object.prototype.hasOwnProperty.call(raw, k)) continue;
    var v = raw[k];

    if (byFlag[k]) {
      // Boolean("false") is true, so a string from a form would turn "off"
      // into "on" — coerce explicitly instead of trusting truthiness.
      if (typeof v === 'boolean') out[k] = v;
      else if (v === 'true' || v === 'false') out[k] = (v === 'true');
      else rejected.push({ key: k, reason: byFlag[k].label + ' must be on or off.' });
      continue;
    }

    var spec = null;
    for (var i = 0; i < EVENT_TYPE_RULE_FIELDS.length; i++) {
      if (EVENT_TYPE_RULE_FIELDS[i].key === k) { spec = EVENT_TYPE_RULE_FIELDS[i]; break; }
    }
    if (!spec) {
      rejected.push({ key: k, reason: 'A ' + k + ' is not something an event type can set.' });
      continue;
    }
    // An explicit null/empty clears the rule and lets the system default apply
    // — that is a real intent, and different from a value we refused.
    if (v === null || v === '') continue;
    var n = (typeof v === 'number') ? v : parseFloat(String(v).trim());
    if (!isFinite(n)) {
      rejected.push({ key: k, reason: spec.label + ' must be a number.' });
      continue;
    }
    if (spec.type === 'int') n = Math.round(n);
    if (n < spec.min || n > spec.max) {
      rejected.push({ key: k, reason: spec.label + ' must be between ' + spec.min + ' and ' + spec.max + (spec.unit ? ' ' + spec.unit : '') + '.' });
      continue;
    }
    out[k] = n;
  }
  return { ok: rejected.length === 0, rules: out, rejected: rejected };
}

/**
 * Which stored rules a save asked to REMOVE.
 *
 * `saveEventType` merges the incoming rules into the stored set, and merging
 * means a value can never go back to its default by omission. The settings door
 * says exactly that above its own reset loop, and this is the same answer in the
 * same shape: a separate list of KEYS rather than a sentinel value, so a rule's
 * value vocabulary stays precisely what `EVENT_TYPE_FLAGS` and
 * `EVENT_TYPE_RULE_FIELDS` declare and no reader has to learn a third meaning
 * for `null`.
 *
 * WHY THIS EXISTS AT ALL. The editor has always offered the gesture — empty the
 * box, and the rule goes back to the system default. The client implements its
 * half faithfully: `setEventTypeDraftRule` deletes the draft's key and the save
 * loop omits an undefined one. But omission is not a removal here, so the merge
 * put the stored value straight back, and the user watched a box they had just
 * cleared come back after a save with nothing said. The gesture was real on
 * screen and absent from the wire.
 *
 * A key is reported only when the vocabulary recognises it AND the type
 * actually stores it. An unrecognised name is skipped rather than refused, for
 * the reason the settings door skips one: `resetKeys` names what happened, and a
 * name that removed nothing would be noise on every later read of the reply.
 *
 * @returns {Array<string>} the keys that were removed.
 */
function resetEventTypeRules(entry, raw) {
  var out = [];
  if (!entry || !entry.rules || !raw || typeof raw.length !== 'number' || !raw.length) return out;
  var known = {};
  for (var f = 0; f < EVENT_TYPE_FLAGS.length; f++) known[EVENT_TYPE_FLAGS[f].key] = true;
  for (var r = 0; r < EVENT_TYPE_RULE_FIELDS.length; r++) known[EVENT_TYPE_RULE_FIELDS[r].key] = true;
  for (var i = 0; i < raw.length; i++) {
    var k = String(raw[i]);
    if (!known[k]) continue;
    if (!Object.prototype.hasOwnProperty.call(entry.rules, k)) continue;
    delete entry.rules[k];
    out.push(k);
  }
  return out;
}

/**
 * The order a type gets when the user does not choose one.
 *
 * Behind every shipped type (10–60), because a starter type should keep working
 * the way it did until the user says otherwise. The consequence is that a type
 * the user creates cannot take a title a shipped type already claims — which is
 * why `findKeywordConflicts` exists and why the editor reports what it finds
 * rather than letting the type sit there matching nothing.
 */
var USER_EVENT_TYPE_DEFAULT_ORDER = 100;

/** Compile a stored type record into the shape the rest of the system reads. */
function _compileEventType(def) {
  var out = { id: def.id, name: def.name || def.id, order: (def.order === undefined ? USER_EVENT_TYPE_DEFAULT_ORDER : def.order) };
  var compiled = [];
  if (Array.isArray(def.keywords)) {
    var p = _buildTypePattern(def.keywords);
    if (p) compiled.push(p);
  }
  if (Array.isArray(def.patterns)) {
    for (var i = 0; i < def.patterns.length; i++) {
      try { compiled.push(new RegExp(def.patterns[i], "i")); } catch (e) {}
    }
  }
  out.patterns = compiled;
  out.keywords = def.keywords || [];
  var rules = def.rules || {};
  for (var rk in rules) if (Object.prototype.hasOwnProperty.call(rules, rk)) out[rk] = rules[rk];
  return out;
}

/**
 * The user's event-type table: shipped defaults, overridden by whatever is
 * stored. A stored entry with `removed: true` deletes a shipped default, so
 * "tes" can retire a starter type it never uses.
 */
function _readStoredEventTypes() {
  try {
    if (typeof PropertiesService !== "undefined" && PropertiesService.getScriptProperties) {
      var raw = PropertiesService.getScriptProperties().getProperty(EVENT_TYPES_PROP);
      if (raw) return JSON.parse(raw);
    }
  } catch (e) {}
  return null;
}

/**
 * The types carrying a tombstone: hidden from the table, but recoverable.
 *
 * A tombstone does not erase the definition. `saveEventType` sets
 * `entry.removed = true` ON the stored entry, leaving its name, order, keywords
 * and rules where they were, so clearing the flag brings the type back exactly
 * as it was -- measured, both for a shipped starter and for a type the user
 * created, in `scratch/_probe_type_restore.js`.
 *
 * It exists because `getEventTypes` does `delete byId[sid]` for a tombstone, so
 * a removed type is absent from the list the screen is given as well as from the
 * classifier. Nothing could tell the user what they had removed, and nothing
 * offered it back: the only route was to reconstruct it by hand, which is the
 * one thing requirement 4 says must never be necessary. `handleGetEventTypes`
 * returns this list so the screen can offer the reset that
 * `module6_triggers.js` already promised in a comment and never implemented.
 */
function getRemovedEventTypes() {
  var stored = _readStoredEventTypes();
  var out = [];
  if (!stored || typeof stored !== 'object') return out;
  for (var id in stored) {
    if (!Object.prototype.hasOwnProperty.call(stored, id)) continue;
    var s = stored[id];
    if (!s || s.removed !== true) continue;
    var shipped = null;
    for (var i = 0; i < DEFAULT_EVENT_TYPES.length; i++) {
      if (DEFAULT_EVENT_TYPES[i].id === id) shipped = DEFAULT_EVENT_TYPES[i];
    }
    out.push({
      id: id,
      name: s.name || (shipped ? shipped.name : id),
      // Whether clearing the tombstone restores a starter definition or the
      // user's own type. Both are recoverable; only the wording differs.
      isShipped: !!shipped,
      keywords: (s.keywords || (shipped ? shipped.keywords : []) || [])
    });
  }
  out.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
  return out;
}

function getEventTypes() {
  if (_eventTypeCache) return _eventTypeCache;

  var byId = {};
  var order = [];
  var i;
  for (i = 0; i < DEFAULT_EVENT_TYPES.length; i++) {
    var d = DEFAULT_EVENT_TYPES[i];
    byId[d.id] = _compileEventType(d);
    order.push(d.id);
  }

  var stored = _readStoredEventTypes();

  if (stored && typeof stored === "object") {
    for (var sid in stored) {
      if (!Object.prototype.hasOwnProperty.call(stored, sid)) continue;
      var sdef = stored[sid];
      if (!sdef) continue;
      if (sdef.removed === true) {
        delete byId[sid];
        var at = order.indexOf(sid);
        if (at !== -1) order.splice(at, 1);
        continue;
      }
      // A user type starts from nothing; an edit of a shipped type replaces it
      // wholesale, which is what "no review, longer prereads" has to mean.
      var merged = {};
      if (byId[sid]) {
        var baseDef = null;
        for (i = 0; i < DEFAULT_EVENT_TYPES.length; i++) if (DEFAULT_EVENT_TYPES[i].id === sid) baseDef = DEFAULT_EVENT_TYPES[i];
        merged = baseDef ? JSON.parse(JSON.stringify(baseDef)) : {};
        merged.rules = Object.assign({}, merged.rules || {}, sdef.rules || {});
      } else {
        merged = { id: sid, name: sdef.name || sid, order: sdef.order,
                   keywords: sdef.keywords || [], patterns: sdef.patterns || [], rules: sdef.rules || {} };
        order.push(sid);
      }
      if (sdef.name !== undefined) merged.name = sdef.name;
      if (sdef.order !== undefined) merged.order = sdef.order;
      if (sdef.keywords !== undefined) merged.keywords = sdef.keywords;
      if (sdef.patterns !== undefined) merged.patterns = sdef.patterns;
      byId[sid] = _compileEventType(merged);
    }
  }

  order.sort(function (a, b) {
    var ao = byId[a] ? byId[a].order : 0, bo = byId[b] ? byId[b].order : 0;
    return ao - bo;
  });

  var list = [];
  for (i = 0; i < order.length; i++) if (byId[order[i]]) list.push(byId[order[i]]);

  _eventTypeCache = { list: list, byId: byId, order: order };
  // Repopulate the legacy object in place so existing readers holding the
  // reference (ACADEMIC_EVENT_CATEGORIES.EXAM) keep working.
  for (var k in ACADEMIC_EVENT_CATEGORIES) if (Object.prototype.hasOwnProperty.call(ACADEMIC_EVENT_CATEGORIES, k)) delete ACADEMIC_EVENT_CATEGORIES[k];
  for (i = 0; i < list.length; i++) ACADEMIC_EVENT_CATEGORIES[list[i].id.toUpperCase()] = list[i];
  return _eventTypeCache;
}

function invalidateEventTypeCache() { _eventTypeCache = null; }

/**
 * Which of these keywords another type already claims, and which type takes the
 * events.
 *
 * A keyword is not exclusive. Two types may both list `laboration`, and only one
 * of them can classify any given title: the classifier walks the table in
 * `order` and returns the first match. The other type is then unreachable for
 * that word, silently — nothing in the app compares the two lists, and a type
 * that never matches looks exactly like a type with no events this term.
 *
 * `id` is the type being saved, excluded from its own report. `order` is the
 * order it will have after the save, so `mineWins` describes what the user will
 * actually experience rather than what is true right now. An equal order loses:
 * `order.sort` is stable and the shipped table is inserted first, so a tie goes
 * to the type that was already there.
 *
 * Both directions are reported, because both have a consequence worth knowing.
 * Losing means the user's type never matches. Winning means the other type stops
 * matching — creating a type on the word `laboration` and winning takes every
 * lab off the shipped lab type.
 */
function findKeywordConflicts(id, keywords, order) {
  var out = [];
  if (!Array.isArray(keywords) || !keywords.length) return out;
  var mine = (typeof order === 'number' && isFinite(order)) ? order : USER_EVENT_TYPE_DEFAULT_ORDER;

  var wanted = [];
  for (var a = 0; a < keywords.length; a++) {
    var w = String(keywords[a] || '').trim().toLowerCase();
    if (w && wanted.indexOf(w) === -1) wanted.push(w);
  }
  if (!wanted.length) return out;

  var types = getEventTypes();
  for (var i = 0; i < types.list.length; i++) {
    var other = types.list[i];
    if (other.id === id) continue;
    var theirs = other.keywords || [];
    for (var k = 0; k < wanted.length; k++) {
      var shared = false;
      for (var j = 0; j < theirs.length; j++) {
        if (String(theirs[j] || '').trim().toLowerCase() === wanted[k]) { shared = true; break; }
      }
      if (!shared) continue;
      var otherOrder = (typeof other.order === 'number') ? other.order : USER_EVENT_TYPE_DEFAULT_ORDER;
      out.push({
        keyword: wanted[k],
        byId: other.id,
        byName: other.name || other.id,
        byOrder: otherOrder,
        mineWins: mine < otherOrder
      });
    }
  }
  return out;
}

/**
 * The order that puts a type ahead of everything it collides with.
 *
 * Precedence is ordinal, so there is no way to win without a number — but the
 * user should not have to choose one. The only question they are answering is
 * "should my type take these events", and this is the order that makes the
 * answer yes without disturbing anything else on the table.
 */
function suggestedWinningOrder(conflicts) {
  if (!Array.isArray(conflicts) || !conflicts.length) return null;
  var lowest = null;
  for (var i = 0; i < conflicts.length; i++) {
    var o = conflicts[i].byOrder;
    if (typeof o !== 'number' || !isFinite(o)) continue;
    if (lowest === null || o < lowest) lowest = o;
  }
  if (lowest === null) return null;
  return Math.max(1, lowest - 1);
}

/** Persist a type definition (or a tombstone when removed is true). */
/* Under the script lock (F-40): the EVENT_TYPES table is read, modified and written back whole, so an unlocked write loses a concurrent
   one. Busy => nothing is written and the reply says so. Nothing inside takes the lock itself, so the whole function is
   locked. Body: _saveEventTypeUnlocked. */
function saveEventType(id, def) {
  if (typeof _runLocked !== 'function') return _saveEventTypeUnlocked(id, def);
  return _runLocked(15000, function () { return _saveEventTypeUnlocked(id, def); }, function () {
    return { status: 'busy', busy: true, error: 'Another operation is running, so nothing was saved. Try again in a moment.',
      message: 'Another operation is running, so nothing was saved. Try again in a moment.' };
  });
}

function _saveEventTypeUnlocked(id, def) {
  if (!id) return { status: "error", message: "Event type id is required." };
  var props = PropertiesService.getScriptProperties();
  var stored = {};
  try {
    var raw = props.getProperty(EVENT_TYPES_PROP);
    if (raw) stored = JSON.parse(raw);
  } catch (e) {}
  var entry = Object.assign({}, stored[id] || {});
  /* Named here rather than inside the branch below, because a save may carry
     rules, a reset, both, or neither — and the reply reports this either way. */
  var resetKeys = [];
  if (def && def.removed === true) {
    entry.removed = true;
    /* The user's stored default is deliberately NOT cleared here — a line doing
       exactly that stood in this branch (`if (props.getProperty(
       EVENT_TYPES_DEFAULT_PROP) === id) props.deleteProperty(...)`). Removing a
       type and discarding the preference for it are two different decisions, and
       doing the second as a side effect of the first is what made the app's own
       restore door lose the user's policy: `save_event_type {id, removed:false}`
       brings the type back, and with the choice deleted it came back to
       'first-remaining' — `types.order[0]`, a precedence rule that is not a
       policy — where the intent had been to return to what the user chose. Kept,
       `unclassifiedPolicyReport` reports 'chosen-removed' and names both types,
       which is what the screen needs to say what is in effect and why. See the
       note on that function for the full reasoning. */
  } else if (def) {
    if (def.name !== undefined) entry.name = def.name;
    if (def.order !== undefined) entry.order = def.order;
    if (def.keywords !== undefined) entry.keywords = def.keywords;
    if (def.patterns !== undefined) entry.patterns = def.patterns;
    if (def.rules !== undefined) {
      // Validated here rather than at the handler, because this is the only
      // door into storage: a rule written by any other path is judged the same
      // way. A rule the vocabulary does not recognise is refused outright —
      // storing it would look like it worked and change nothing.
      var judged = validateEventTypeRules(def.rules);
      if (!judged.ok) {
        return { status: "error", message: judged.rejected[0].reason, rejected: judged.rejected };
      }
      entry.rules = Object.assign({}, (stored[id] && stored[id].rules) || {}, judged.rules);
    }
    /* AFTER the merge, so this is the one place that can undo it — and after
       validation, so the keys reported are the ones actually removed rather than
       the ones the payload happened to list. Outside the `def.rules` branch
       because clearing a rule and setting one are separate decisions: a type
       whose only change is a cleared box sends no rules at all. */
    if (def.reset !== undefined) {
      resetKeys = resetEventTypeRules(entry, def.reset);
    }
    delete entry.removed;
  }
  stored[id] = entry;
  props.setProperty(EVENT_TYPES_PROP, JSON.stringify(stored));
  invalidateEventTypeCache();
  return { status: "success", id: id, resetKeys: resetKeys, eventTypes: getEventTypes().list.map(function (t) {
    return { id: t.id, name: t.name, order: t.order, keywords: t.keywords, builtIn: DEFAULT_EVENT_TYPE_IDS[t.id] === true };
  }) };
}

var DEFAULT_EVENT_TYPE_IDS = (function () {
  var m = {};
  for (var i = 0; i < DEFAULT_EVENT_TYPES.length; i++) m[DEFAULT_EVENT_TYPES[i].id] = true;
  return m;
})();

/**
 * The legacy table object. Kept as a live reference that getEventTypes()
 * repopulates, because a great deal of code and several tests address it by
 * name (ACADEMIC_EVENT_CATEGORIES.EXAM) and that contract is worth keeping.
 */
var ACADEMIC_EVENT_CATEGORIES = {};

/**
 * The category an unrecognised item gets when the type table is EMPTY.
 *
 * `classifyAcademicEvent` is dereferenced by its callers (`.id`,
 * `.generatesMissedDebt`) without a guard, and it could not return nothing for
 * its whole life: an unmatched title fell back to a type, and a type always
 * existed. Deleting the starters is a supported action — the type screen offers
 * a ✕ on every row and nothing imposes a floor of one — so the table can be
 * empty, and then every one of those dereferences threw. The throw landed inside
 * the single try/catch that wraps `get_cockpit_state`'s whole calendar scan,
 * whose catch only writes to the log, so the Day Stream came back EMPTY with no
 * error on any screen: the user's day disappeared and the app said nothing.
 *
 * The flags preserve what the engine did before the table could be empty rather
 * than inventing a policy for the new state:
 *
 *   generatesMissedDebt true  — an unrecognised item is real time. `false` would
 *     make `_isDropInOccasion` (module2_generator) confer its "you can skip this"
 *     exemption on an item nobody can classify, silently excusing material the
 *     user did put in the calendar. An empty table is not consent to that.
 *   hasPreread/hasReview false — no scaffolding is invented for an occasion the
 *     app cannot name, which is the reading the unclassified picker's own text
 *     gives ("Choose a type with no pre-read and no review to have it treated as
 *     just another item").
 *   id 'other'                — `get_cockpit_state` reads it as non-academic, so
 *     the item is shown as ordinary personal time rather than claimed as a
 *     lecture. `isStudy`/`unclassified` are marker fields, following the
 *     synthetic `study` category above.
 *
 * A fresh object per call, like that one: a shared singleton would let one
 * caller's mutation reach the next.
 */
function _unclassifiedCategory() {
  return {
    id: 'other', name: 'Unclassified / Other', patterns: [], keywords: [],
    hasPreread: false, hasReview: false,
    generatesMissedDebt: false, canCollide: false,
    isExam: false, isStudy: false, unclassified: true
  };
}

/**
 * The event type a title NAMES, or null when nothing names one.
 *
 * Strict on purpose, and the strictness is the whole point. `classifyAcademicEvent`
 * answers a different question -- "what should this item be TREATED as" -- and
 * so falls back to whatever type the user nominated for unrecognised items,
 * which ships as `lecture`. That fallback is right for a classifier and wrong
 * for a predicate: it makes `.id !== 'other'` true for "Dinner with mum".
 * Callers that were writing their own keyword regexes -- /Föreläsning|Lecture/i
 * and five more like it -- were asking THIS question, and had no way to ask it.
 *
 * The loop was already inside `classifyAcademicEvent`; it is extracted rather
 * than copied so there is still one implementation of "which type does this
 * title match" (see the PACE_VOCABULARY comment: two implementations of one
 * concept is this codebase's most common defect).
 */
function matchNamedEventType(title) {
  if (!title) return null;
  /* NFKC first: decomposed accents (what macOS and some Canvas exports send), full-width digits and
     non-breaking spaces are otherwise invisible to every keyword. */
  title = String(title);
  if (typeof title.normalize === 'function') title = title.normalize('NFKC');
  var types = getEventTypes();
  // the student's word on this title first (triage.js): what they said it is, it is
  var yours = (typeof userKindForTitle === 'function') ? userKindForTitle(title) : null;
  if (yours && types.byId[yours]) return types.byId[yours];
  for (var i = 0; i < types.list.length; i++) {
    var cat = types.list[i];
    if (cat.patterns && cat.patterns.some(function (p) { return p.test(title); })) return cat;
  }
  return null;
}

/**
 * Does this title name an academic occasion -- a lecture, lab, seminar, exam,
 * hand-in or tutorial -- rather than personal time or nothing at all?
 *
 * The answer comes from the type table, so a type the user invents is academic
 * the moment they create it, with no code change: a new type carries no
 * `isPersonal`, and that absence is the default. Only the shipped personal type
 * opts out, as seed data, the same way the exam type carries `isExam`.
 *
 * @param {string} title
 * @returns {boolean} false when nothing names the title at all -- an
 *   unrecognised item is NOT claimed as academic here, whatever the
 *   unrecognised-item policy says it should be treated as.
 */
function isNamedAcademicTitle(title) {
  var cat = matchNamedEventType(title);
  return !!(cat && !cat.isPersonal && !cat.isOther && !cat.unclassified && cat.id !== 'other');
}

/* The last-resort regex lives in `EVENT_RULES.EXAM.titleMatch` (this file,
   line ~142) and NOT in a second constant here. The first pass at this added
   `EXAM_TITLE_FALLBACK_RE` holding a byte-identical copy, which is the very
   duplication the pass existed to remove -- and the shape check in
   `test_exam_predicate_doors.js` section 5 caught it, which is how the two live
   readers of the original slot below were found at all.
   That slot already meant "the exam title matcher": it is read by
   `classify(calendarEvent)` (this file) and by the debt allocator's exam test
   (module5b_debt.js) -- both of which now call `isExamTitle` instead. */

/**
 * Is this title an exam? THE one place the question is answered.
 *
 * Order matters, and the order is the point:
 *
 *   1. The user's own table decides, and its answer is FINAL. If a type claims
 *      the title, that type's `isExam` flag is the answer -- INCLUDING when the
 *      answer is no, which is what keeps `hemtenta` a hand-in (the hand-in type
 *      claims that word) rather than falling through to the regex below.
 *   2. Only when NO type claims the title does the fallback regex run, so a
 *      title the table has never heard of does not silently stop being an exam.
 *
 * Before this, nine sites asked the question in four ways, and the one that
 * decides what the user actually gets -- whether the exam type's `isExam` flag
 * is set, which is what the Event Types screen's "Counts as an exam" toggle
 * writes -- was consulted at exactly one of them. A user who made their own exam
 * type got a planner that widened its horizon for it (`detectExamDensity`, via
 * `isExamTask`) and gave it no taper, no quiet buffer, no colour and no phase
 * labels (six sites reading `task.kind`, which `createTaskRecord` had stamped
 * 'assignment' because it tested the category's ID against the literal 'exam'
 * instead of reading the flag the toggle sets).
 *
 * @param {string} title
 * @returns {boolean}
 */
function isExamTitle(title) {
  if (!title) return false;
  var s = String(title);
  /* -1. THE STUDENT'S WORD on this title (triage.js userKindForTitle) outranks the stamp and every keyword. */
  var yoursKind = (typeof userKindForTitle === 'function') ? userKindForTitle(s) : null;
  if (yoursKind && getEventTypes().byId[yoursKind]) return getEventTypes().byId[yoursKind].isExam === true;
  /* 0. THE STAMP. `[EXAM]` / `Exam:` is what the app writes on an item the user added as an exam (Add Item,
        Canvas), so it is the user's answer and outranks every word in the title. */
  if (/\[EXAM\]|^\s*(?:\[(?:SIM|TEST-[^\]]+)\]\s*)?Exam\s*:/i.test(s)) return true;
  /* 1. THE CLASSIFIER (P3-2), which reads the same table and adds what a first match cannot see: a title that
        only MENTIONS an exam ("Genomgång inför tentamen", "Midterm review lecture") is not one. That title used
        to be coloured, described and counted as an exam everywhere this predicate is asked (F-13). When the
        classifier is unsure, the user's triage decision for that title is the answer, if they gave one. */
  if (typeof classifyItem === 'function') {
    var v = classifyItem(s);
    if (v.kindId !== 'study' && (v.flags || []).indexOf('unclassified') === -1) {
      if ((v.flags || []).indexOf('exam_mention_only') !== -1) {
        var decided = (typeof triageDecisionFor === 'function') ? triageDecisionFor(s) : null;
        if (decided && decided.status !== 'ignored' && decided.kindId) {
          var dk = getEventTypes().byId[decided.kindId];
          return !!(dk && dk.isExam === true);
        }
        return false;
      }
      var vc = getEventTypes().byId[v.kindId];
      return !!(vc && vc.isExam === true) || (v.flags || []).indexOf('resit_marker_only') !== -1;
    }
  }
  if (typeof matchNamedEventType === 'function') {
    var hit = matchNamedEventType(s);
    if (hit) return hit.isExam === true;
  }
  /* The table has never heard of this title. The regex is the last resort -- the
     SAME slot `classify` and the debt allocator used to test directly, so this
     is the one copy and not an eleventh. Guards because a `require`-based loader
     can have this file alone, in which case EVENT_RULES is undefined too. */
  var re = (typeof EVENT_RULES !== 'undefined' && EVENT_RULES.EXAM && EVENT_RULES.EXAM.titleMatch)
    ? EVENT_RULES.EXAM.titleMatch : null;
  return re ? re.test(s) : false;
}

/**
 * Is this title WORK -- something the student prepares for, so a task and study blocks belong to it? The one
 * place the question is answered (P3-2); the homework list and the calendar scan each kept their own word list
 * ("deadline", "uppgift"), which is how "FINAL DEADLINE: Antagning.se" became homework.
 *
 *   1. The [DEADLINE] / [ASSIGNMENT] stamps are the user's "this is work": yes.
 *   2. A resit is a date, not work (F-11), even stamped [EXAM] (the calendar scan refuses it the same way): no.
 *   3. An exam sitting (isExamTitle) is work.
 *   4. Otherwise the type table's `createsWork` flag, for the type the classifier picked -- and not when the
 *      title only mentions an exam (a review lecture is attended, not prepared for as a deliverable).
 */
function titleCreatesWork(title) {
  if (!title) return false;
  var s = String(title);
  if (/\[(?:DEADLINE|ASSIGNMENT)\]/i.test(s)) return true;
  if (typeof isResitTitle === 'function' && isResitTitle(s)) return false;
  if (/\[EXAM\]|^\s*(?:\[(?:SIM|TEST-[^\]]+)\]\s*)?Exam\s*:/i.test(s)) return true;
  if (isExamTitle(s)) return true;
  if (typeof classifyItem === 'function') {
    var v = classifyItem(s);
    if (v.kindId === 'study' || (v.flags || []).indexOf('exam_mention_only') !== -1) return false;
    var c = getEventTypes().byId[v.kindId];
    return !!(c && c.createsWork === true);
  }
  var cat = matchNamedEventType(s);
  return !!(cat && cat.createsWork === true);
}

/**
 * May this title mint an EXAM task? The one door the three creation paths (TimeEdit sync, calendar scan, Canvas)
 * ask. With triage.js loaded (production) it is triageGateExamTask: an unsure exam-ish title follows the user's
 * earlier decision, else UNKNOWN_POLICY. Without it (a harness that loads a subset) the classifier answers the
 * same question with nothing queued, and without the classifier the table does. Never a private word list.
 * @return {{mint:boolean, reason:string}} reason 'not_exam' means "not an exam question at all, carry on".
 */
function examTaskGate(title, ctx) {
  if (typeof triageGateExamTask === 'function') return triageGateExamTask(title, ctx);
  if (typeof classifyItem === 'function') {
    var v = classifyItem(title);
    if (v.isResit) return { mint: false, reason: 'resit', verdict: v };
    var types = getEventTypes();
    var prim = types.byId[v.kindId], run = v.runnerUp ? types.byId[v.runnerUp.kindId] : null;
    var examPrimary = !!(prim && prim.isExam === true), examRunner = !!(run && run.isExam === true);
    if (examPrimary && v.kindConf !== 'low') return { mint: true, reason: 'confident', verdict: v };
    if (!examPrimary && !examRunner && (v.flags || []).indexOf('exam_mention_only') === -1) return { mint: false, reason: 'not_exam', verdict: v };
    return { mint: false, reason: 'unsure', verdict: v };
  }
  var ex = isExamTitle(title);
  return { mint: ex, reason: ex ? 'table' : 'not_exam' };
}

function classifyAcademicEvent(title) {
  if (!title) {
    var t = getEventTypes();
    return t.byId[getUnclassifiedEventTypeId()] || t.byId[UNCLASSIFIED_EVENT_TYPE_FALLBACK] || t.list[0] || _unclassifiedCategory();
  }
  if (/^🎯|\[STUDY\]|\bDeep Work\b/i.test(title)) {
    return { id: "study", name: "Study Block", patterns: [], hasPreread: false, hasReview: false, generatesMissedDebt: false, canCollide: false, isStudy: true };
  }
  var hit = matchNamedEventType(title);
  if (hit) return hit;
  // Nothing matched. What an unrecognised item becomes is a user decision, not
  // a code decision — it is whatever the app has been told to use, which
  // defaults to the shipped lecture behaviour but can be set to "just another
  // item" (a type with no pre-read and no review).
  // The table is read HERE, not reused from matchNamedEventType: that function
  // returns a type or null and offers no way to hand back the table, and the
  // fallback chain needs the table even when the match found nothing. The
  // `var types = getEventTypes();` that used to sit above the loop went with
  // the loop, and this line kept reading `types` — so extracting the loop
  // silently broke every unrecognised item until the suites caught it.
  var types = getEventTypes();
  var fb = types.byId[getUnclassifiedEventTypeId()] || types.byId[UNCLASSIFIED_EVENT_TYPE_FALLBACK] || types.list[0];
  return fb || _unclassifiedCategory();
}

/**
 * The type an unrecognised calendar item gets.
 *
 * This is a policy value, not a constant: it lives in storage and is written
 * from the app, so "treat unknown items like just another item" is a choice
 * the user makes rather than something they ask a developer to change. The
 * fallback below is only what applies before the user has expressed a
 * preference — if it names a type that no longer exists (removed, or renamed),
 * resolution skips it rather than returning a type the classifier cannot
 * honour, and when NO type is left it returns `null`: there is no id to name,
 * and naming the removed starter anyway is how the fallback came to point at a
 * type that was not in the table.
 */
var UNCLASSIFIED_EVENT_TYPE_FALLBACK = "other";

/* THE PROPERTY STORE A READER SHOULD USE. While a request-scoped snapshot is open (get_cockpit_state opens
   one, see _beginScopedPropertiesCache in assignment_state.js) this is that snapshot, so a reader that runs
   once per event or per container costs a memory lookup instead of a network round trip. Otherwise it is the
   live service, exactly as before. Two readers went straight to PropertiesService and, run per container and
   per classification, made 360 of the 362 property reads it took to open the app (measured; F-43 / P2-2).
   Reader-side only: writers keep using the service, which the snapshot writes through to. */
function _readerProps() {
  if (typeof _props === 'function') { return _props(); }
  return (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties)
    ? PropertiesService.getScriptProperties() : null;
}

function getUnclassifiedEventTypeId() {
  var stored = null;
  try {
    var rdProps = _readerProps();
    if (rdProps) {
      stored = rdProps.getProperty(EVENT_TYPES_DEFAULT_PROP);
    }
  } catch (e) {}
  var wanted = (stored && String(stored)) || UNCLASSIFIED_EVENT_TYPE_FALLBACK;
  var types = getEventTypes();
  if (types.byId[wanted]) return wanted;
  if (types.byId[UNCLASSIFIED_EVENT_TYPE_FALLBACK]) return UNCLASSIFIED_EVENT_TYPE_FALLBACK;
  return types.order.length ? types.order[0] : null;
}

/**
 * How the unrecognised-item type was decided, and whether the user's own choice
 * survived.
 *
 * `getUnclassifiedEventTypeId` answers "what is in effect", which is the right
 * answer for the CLASSIFIER and a lossy one for the SCREEN. Measured 2026-09-16:
 * a user chooses Föreläsning, later removes Föreläsning as a starter they do not
 * use, and every unrecognised calendar item silently becomes Tentamen — no
 * pre-read, no review, no missed debt — while the picker displays "Exam /
 * Tentamen" as though that had been their choice. Nothing on any screen said
 * anything, and the stored preference kept naming a type that no longer exists.
 *
 * Two failures meet here and they need different repairs, which is why this
 * returns both halves rather than one id. `setUnclassifiedEventTypeId` validates
 * against the live table at the moment of the write, so a stored choice is
 * always a type that existed THEN; nothing ever revisits it, so a later removal
 * strands it. And the cascade's last step is `types.order[0]` — a deterministic
 * rule that is not a policy: it can land on ANY type, and the one it lands on
 * brings its own behaviour to material the user put in the calendar.
 *
 * `source` names which step answered, so the screen can say WHY rather than
 * presenting an inherited value as a decision:
 *   'chosen'          the stored choice, still present — use it as-is
 *   'chosen-removed'  the user chose a type that has since been removed
 *   'starter'         nothing stored; the shipped starter fallback answered
 *   'first-remaining' no stored choice and the starter is gone; precedence decided
 *   'none'            no types at all — the synthetic, see _unclassifiedCategory
 *
 * The stored choice is deliberately NOT cleared when its type is removed. The
 * app has a door that brings a removed type back (`save_event_type
 * {id, removed:false}`), so keeping the intent means restoring the type restores
 * the user's policy with it — where clearing it would silently discard a
 * decision the user made. The cost of keeping it is that the screen must say
 * what is in effect meanwhile, which is this function's other half.
 */
function unclassifiedPolicyReport() {
  var stored = null;
  try {
    if (typeof PropertiesService !== "undefined" && PropertiesService.getScriptProperties) {
      stored = PropertiesService.getScriptProperties().getProperty(EVENT_TYPES_DEFAULT_PROP);
    }
  } catch (e) {}
  stored = (stored && String(stored)) || null;

  var types = getEventTypes();
  var effectiveId = getUnclassifiedEventTypeId();
  var source, chosenName = null;

  if (stored && types.byId[stored]) {
    source = 'chosen';
  } else if (stored) {
    source = 'chosen-removed';
    var gone = (typeof getRemovedEventTypes === 'function') ? getRemovedEventTypes() : [];
    for (var i = 0; i < gone.length; i++) {
      if (gone[i] && gone[i].id === stored) { chosenName = gone[i].name || null; break; }
    }
  } else if (types.byId[UNCLASSIFIED_EVENT_TYPE_FALLBACK]) {
    source = 'starter';
  } else if (types.order.length) {
    source = 'first-remaining';
  } else {
    source = 'none';
  }

  var eff = effectiveId ? types.byId[effectiveId] : null;
  return {
    effectiveId: effectiveId,
    effectiveName: (eff && (eff.name || eff.id)) || null,
    chosenId: stored,
    chosenName: chosenName,
    starterId: types.byId[UNCLASSIFIED_EVENT_TYPE_FALLBACK] ? UNCLASSIFIED_EVENT_TYPE_FALLBACK : null,
    source: source
  };
}

/**
 * What the app decided this occasion is — and what decided it.
 *
 * `classifyAcademicEvent` returns the winning type and nothing about why it won.
 * Which of a type's words matched is not recoverable from the record afterwards,
 * and it is the part the user can act on: "recognised as Lab because the title
 * contains 'laboration'" tells them which word to change or which type to
 * reorder, where "recognised as Lab" alone tells them nothing.
 *
 * Three outcomes, and they are genuinely different:
 *   'keyword'  — one of the type's own words is in the title;
 *   'pattern'  — the type matched on a raw pattern it was created with, and no
 *                word did, so no word can be named;
 *   'fallback' — nothing matched any type, and this is what unrecognised items
 *                become, which is itself a setting.
 *
 * The distinction between 'pattern' and 'fallback' is the one worth keeping
 * honest: both arrive with a type attached, and calling a fallback "recognised"
 * would claim a decision the classifier never made.
 *
 * @returns {{type:Object, typeId:string, typeName:string, matchedKeyword:string|null, matchedBy:string}}
 */
function classifyMatchReport(title) {
  var cat = classifyAcademicEvent(title);
  var matchedKeyword = null;

  /* Group 1 of the keyword alternation is the word. Only patterns[0] can be it
     (`_compileEventType` pushes the keyword pattern first), and only when the
     type actually has keywords — a type built from raw patterns has no word to
     report, and reading a group out of someone's own regex would name whatever
     their first bracket happened to capture. */
  if (title && cat && Array.isArray(cat.keywords) && cat.keywords.length
      && Array.isArray(cat.patterns) && cat.patterns.length) {
    try {
      var m = cat.patterns[0].exec(title);
      if (m && m[1]) matchedKeyword = m[1];
    } catch (e) { matchedKeyword = null; }
  }

  var matchedBy;
  if (matchedKeyword) matchedBy = 'keyword';
  else if (cat && (cat.unclassified === true || cat.id === getUnclassifiedEventTypeId())) matchedBy = 'fallback';
  else matchedBy = 'pattern';

  return {
    type: cat,
    typeId: (cat && cat.id) || null,
    typeName: (cat && (cat.name || cat.id)) || null,
    matchedKeyword: matchedKeyword,
    matchedBy: matchedBy
  };
}

/** Set which type unknown items become. Returns the id actually in effect. */
function setUnclassifiedEventTypeId(id) {
  var props = PropertiesService.getScriptProperties();
  if (id === null || id === undefined || id === "") {
    props.deleteProperty(EVENT_TYPES_DEFAULT_PROP);
    return getUnclassifiedEventTypeId();
  }
  var wanted = String(id).trim().toLowerCase();
  var types = getEventTypes();
  if (!types.byId[wanted]) {
    return { status: "error", message: "There is no event type '" + wanted + "' to use as the default." };
  }
  props.setProperty(EVENT_TYPES_DEFAULT_PROP, wanted);
  return wanted;
}

// Populate the legacy table now rather than on first classification: callers
// address ACADEMIC_EVENT_CATEGORIES.EXAM directly and must not see an empty
// object just because nothing has been classified yet this execution.
try { getEventTypes(); } catch (e) {}

/**
 * Universal Course Tag Extractor
 * Extracts course code/name from titles across all supported syntaxes:
 * 1. Dot syntax: "Course · Details" (e.g. "Prestanda · Digital tentamen Inspera")
 * 2. Bracket syntax: "[Course] Details" (e.g. "[Matris] Föreläsning 1")
 * 3. Parenthetical course code: "Title (CourseCode)" (e.g. "Exam: Fundamentals of Computer Science (5DV037)")
 * 4. Swedish / university course codes: \b([1-5][A-Za-z]{2,4}\d{2,4})\b (e.g. 5DV037, 5DV086, 1MA012)
 * 5. Prefix syntax: "Course: Details" (e.g. "Matris: Lecture")
 */
/**
 * Shape check for a course tag inferred from unstructured text.
 *
 * Steps 1-4 of extractCourseTag() read explicit syntax the app or the user
 * deliberately wrote — "[Course] …", "Course · …", "(5DV037)", a bare course
 * code. Step 5 reads "anything before a colon", which means it fires on ordinary
 * prose. 'FINAL DEADLINE: Antagning.se: Spring 2027 Application' therefore
 * yielded the course tag 'Antagning.se', and because every caller passes that
 * straight to ensureCourseGroup(), the app persisted a junk "Antagning.se" course
 * container into the user's hierarchy — one of several such containers found in
 * the live property store.
 *
 * Rejects the shapes a course name never has: a domain or sentence dot, sentence
 * punctuation, and phrases that are simply too long to be a course label. Kept
 * deliberately narrow — it must not reject a real course tag, since a false
 * negative here loses course detection rather than gaining a junk container.
 *
 * @param {string} tag candidate tag
 * @returns {boolean} true when the tag is safe to treat as a course
 */
function _isPlausibleCourseTag(tag) {
  if (!tag || typeof tag !== 'string') return false;
  var t = tag.trim();
  if (t.length < 2 || t.length > 40) return false;
  if (/\.[A-Za-z]/.test(t)) return false;              // 'Antagning.se', 'e.g.', 'Ph.D'
  if (/[!?,;:]/.test(t)) return false;                 // sentence punctuation
  if (/antagning/i.test(t)) return false;
  if (/action\s*required/i.test(t)) return false;
  if (/\b(?:opens|öppnar|stänger|closes)\b/i.test(t)) return false;
  // Words that name a *kind* of work, never a course. The \b on both sides keeps
  // real compounds safe — 'Examensarbete' does not match \bexam\b.
  /* The hand-in words are here for the same reason as the exam ones, and they
     arrived with the `handin` type. Making hand-ins ingestible also made their
     titles reach `ensureCourseGroup()`, and step 5 above reads "anything
     before a colon": `extractCourseTag('Inlämning 3: Analys')` returns
     'Inlämning 3', so every hand-in persisted an "Inlämning 3 Course"
     container into the user's hierarchy — the same junk shape, from the same
     step, that left "ANTAGNING.SE Course" and "FINAL DEADLINE Course" in the
     live property store. Refusing returns 'General', which is the honest
     answer: a hand-in belongs to the course it is for, and that course is
     named elsewhere in the title. */
  if (/\b(?:exam|examination|tenta|salstentamen|omtentamen|deadline|assignment|lab|laboration|exercise|lecture|note|handledning|supervision|inlämning|inlämningar|inlämningsuppgift|inlämningsuppgifter|inlämningsdatum|hemtenta|hand-in|handin|redovisning|rapport|labbrapport|projektarbete|projektrapport|submission)\b/i.test(t)) return false;
  return true;
}

/**
 * The courses the user actually has, in one place.
 *
 * "📡 Active Courses & Feeds" in Settings is the list the user sees and edits.
 * This reads the same list back from the two stores behind it — the shipped
 * seeds in `TIMEEDIT_FEEDS` (module1) and whatever the user added through
 * `addTimeEditFeed` / the course registration action, which land in
 * `CUSTOM_TIMEEDIT_FEEDS` and `COURSE_REGISTRY`.
 *
 * WHY THIS EXISTS. Module 2 decided whether an event was academic with
 * `|| /^(?:AI|Matris|Prestanda)\b/i.test(tTitle)` — three course names spelled
 * into the code. Measured: a bare `Matris` lecture counted and a bare
 * `Algoritmer` lecture did not, so the daily card reported "Free Day" and the
 * day planned as empty for a course the user had registered in the app. The
 * three names worked because they were the developer's; any other course needed
 * a code edit. That is the thing requirement 3 names outright, and the list it
 * should have consulted already existed.
 *
 * Memoised on the raw property text so the per-event call site stays cheap, and
 * self-invalidating: adding a course changes the key, so the next read rebuilds.
 */
var _knownCourseCache = { key: null, names: [] };
function getKnownCourseNames() {
  var raw = "";
  try {
    if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
      var props = PropertiesService.getScriptProperties();
      raw = String(props.getProperty("COURSE_REGISTRY") || "") + "|" +
            String(props.getProperty("CUSTOM_TIMEEDIT_FEEDS") || "");
    }
  } catch (e) { raw = ""; }

  if (_knownCourseCache.key === raw && _knownCourseCache.names.length > 0) {
    return _knownCourseCache.names;
  }

  var seen = {};
  function add(n) {
    if (!n || typeof n !== 'string') return;
    var t = n.trim();
    if (t) seen[t.toLowerCase()] = t;
  }

  try {
    if (typeof getAllTimeEditFeeds === 'function') {
      var feeds = getAllTimeEditFeeds() || {};
      for (var k in feeds) add(k);
    } else if (typeof TIMEEDIT_FEEDS !== 'undefined' && TIMEEDIT_FEEDS) {
      // Module 1 not loaded in this context; fall back to the shipped seeds so a
      // caller outside the app still behaves the same way.
      for (var k2 in TIMEEDIT_FEEDS) add(k2);
    }
  } catch (e2) {}

  try {
    if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
      var regRaw = PropertiesService.getScriptProperties().getProperty("COURSE_REGISTRY");
      if (regRaw) {
        var reg = JSON.parse(regRaw) || {};
        for (var key in reg) {
          add(key);
          add((reg[key] || {}).code);
          add((reg[key] || {}).name);
        }
      }
    }
  } catch (e3) {}

  var out = [];
  for (var lc in seen) out.push(seen[lc]);
  _knownCourseCache = { key: raw, names: out };
  return out;
}

/**
 * Is this event one of the user's courses — the way "Done by HH:mm" needs to know?
 *
 * Matches the course as the whole title ("Matris") or as its head ("Matris 3",
 * "Matris · Laboration"). The lookahead is what keeps a short name honest: `AI`
 * must not swallow `AIRPORT`, and `Lab` must not swallow `Laboration`.
 */
function isKnownCourseTitle(title) {
  if (!title || typeof title !== 'string') return false;
  var clean = title.replace(/^\[(?:DEADLINE|EXAM|ASSIGNMENT|SIM|TEST-[^\]]+)\]\s*/i, '').trim();
  if (!clean) return false;

  /* Three places the course can sit, mirroring the forms `extractCourseTag`
     documents: the head of the title ("Matris 3", "Matris · Laboration"), inside
     a bracket ("[Matris] Lab 2"), or inside a short parenthesis ("Lab 1 (5DV243)").
     Anything else is not the course. */
  var candidates = [clean];
  var bracket = clean.match(/^\[([^\]]+)\]/);
  if (bracket) candidates.push(bracket[1].trim());
  var paren = clean.match(/\(([A-Za-z0-9_]{2,8})\)/);
  if (paren) candidates.push(paren[1].trim());

  var names = getKnownCourseNames();
  for (var c = 0; c < candidates.length; c++) {
    if (!candidates[c]) continue;
    for (var i = 0; i < names.length; i++) {
      /* The lookahead is what keeps a short name honest: `AI` must not swallow
         `AIRPORT`, and a course called `Lab` must not swallow `Laboration`. */
      if (new RegExp("^" + _escapeRe(names[i]) + "(?![A-Za-z0-9])", "i").test(candidates[c])) return true;
    }
  }
  return false;
}

/* A COURSE CODE LINKED TO A COURSE (link_course_code, 2026-09-26): "5DV243" in a deadline's title is the course
   "AI" once the student said so. Codes only (a token with a digit), read from the course containers' detection
   tokens once per execution. Guarded against re-entry: listAllContainers reads task records, whose factory resolves
   a course, which lands here again (the cycle resolveChunkDurationMin documents). */
var _aliasCodeMap = null, _aliasCodeBuilding = false;
function resetCourseAliasCodes() { _aliasCodeMap = null; }
function courseForLinkedCode(code) {
  var k = String(code || '').trim().toUpperCase();
  if (!k) return null;
  if (_aliasCodeMap === null) {
    if (_aliasCodeBuilding) return null;
    _aliasCodeBuilding = true;
    var built = {};
    try {
      var conts = (typeof listAllContainers === 'function') ? (listAllContainers() || []) : [];
      conts.forEach(function (c) {
        if (!c || !/^course_/.test(String(c.id || '')) || !c.rules || !Array.isArray(c.rules.courseDetectionTokens)) return;
        var name = c.courseCode || String(c.id).slice(7).toUpperCase();
        c.rules.courseDetectionTokens.forEach(function (tk) {
          var tu = String(tk || '').trim().toUpperCase();
          if (tu && /\d/.test(tu) && tu !== String(name).toUpperCase()) built[tu] = name;
        });
      });
    } catch (e) { /* no containers: no links */ }
    _aliasCodeBuilding = false;
    _aliasCodeMap = built;
  }
  return _aliasCodeMap[k] || null;
}

function extractCourseTag(title) {
  // Guard on type, not just falsiness: a truthy non-string (a numeric title from
  // a malformed ICS field, say) used to reach .replace() and throw, taking the
  // whole caller down. Everything downstream of this expects "General" as the
  // not-a-course answer.
  if (!title || typeof title !== 'string') return "General";
  var clean = title.replace(/^\[(?:DEADLINE|EXAM|ASSIGNMENT|SIM|TEST-[^\]]+)\]\s*/i, '').trim();
  
  // 1. Bracket syntax: "[Course] Details"
  var bracketMatch = clean.match(/^\[([^\]]+)\]/i);
  if (bracketMatch) {
    var bTag = bracketMatch[1].trim();
    /* MEMBERSHIP, NOT SHAPE, IN EVERY BRANCH (F-16). The dot and colon branches below were gated on enrolment after
       "Sleep · 8h" minted a phantom course; these two brackets and the parenthetical branch further down were
       missed, so "[Gym] Pass" was the course "Gym", "[Sleep] 8h" was "Sleep", "Nap (2h)" was "2h" and
       "Dinner (Anna)" was "Anna", and those strings landed in TASK.course. The same fix applied to two of four
       copies. A tag that is not an enrolled course falls through to the structural code recogniser (branch 4),
       so "[5MA123] Tenta" still resolves; free text reaches "General". A student with no TimeEdit feed declares a
       course with register_course (F-48), which is what makes this gate safe to apply. */
    var innerParen = bTag.match(/\(([A-Za-z0-9_]{2,8})\)/);
    if (innerParen && !/^(?:EXAM|TEST|RETAKE|NEW|OLD)$/i.test(innerParen[1]) && isEnrolledCourseTag(innerParen[1].trim())) {
      return innerParen[1].trim();
    }
    bTag = bTag.replace(/^Exam\s*:\s*/i, '').trim();
    if (bTag && !/^(?:DEADLINE|EXAM|ASSIGNMENT|SIM|TEST|S)$/i.test(bTag) && _isPlausibleCourseTag(bTag) && isEnrolledCourseTag(bTag)) return bTag;
    var bLinked = courseForLinkedCode(bTag);
    if (bLinked) return bLinked;
  }
  
  /* 2. Dot syntax: "Course · Details"
   *
   * MEMBERSHIP, NOT SHAPE. This branch used to accept any plausible-looking
   * prefix, so a personal calendar entry like `Sleep · 8h` yielded the tag
   * "Sleep" — and every caller downstream that groups by tag (containers, the
   * registry, the course list) minted a permanent course for it. Shape alone
   * cannot tell "Sleep" from "Prestanda"; only the enrolled-course check can.
   *
   * Falling through is safe, which is what makes this gate cheap: branch 4 below
   * is a STRUCTURAL code recogniser, so an unenrolled-but-real code still resolves
   * (`5MA123 · Tenta` -> branch 4 -> "5MA123"), while free text matches no code
   * pattern and reaches "General". Both cases verified. */
  var dotMatch = clean.match(/^([^·]+)\s*·/i);
  if (dotMatch) {
    var dTag = dotMatch[1].trim();
    if (dTag && !/^(?:DEADLINE|EXAM|ASSIGNMENT|SIM|TEST|S)$/i.test(dTag)
        && _isPlausibleCourseTag(dTag)
        && isEnrolledCourseTag(dTag)) return dTag;
  }
  
  // 3. Parenthetical course code: "(5DV037)", "(EDAN01)", or "(AI)"
  var parenMatch = clean.match(/\(([A-Za-z0-9_]{2,8})\)/);
  if (parenMatch && !/^(?:EXAM|TEST|RETAKE|NEW|OLD)$/i.test(parenMatch[1]) && isEnrolledCourseTag(parenMatch[1].trim())) {
    return parenMatch[1].trim();
  }
  
  // 4. University course code pattern (e.g. 5DV037, 5DV086, 1MA012, CS101, etc.)
  var codeMatch = clean.match(/\b([1-5][A-Za-z]{2,4}\d{2,4}|[A-Za-z]{2,4}\d{3,4}[A-Za-z]?)\b/);
  if (codeMatch && !/^(?:EXAM|TEST|DATE|TIME|ROOM)$/i.test(codeMatch[1])) return courseForLinkedCode(codeMatch[1]) || codeMatch[1].trim().toUpperCase();
  
  // 5. Prefix syntax: "Course: Details"
  var prefixClean = clean.replace(/^(?:FINAL\s+)?DEADLINE\s*:\s*/i, '').replace(/^Exam\s*:\s*/i, '');
  var colonMatch = prefixClean.match(/^([^:]+):\s*/i);
  if (colonMatch) {
    // The kind-of-work blocklist lives inside _isPlausibleCourseTag now, so this
    // step and ensureCourseGroup() cannot drift apart on what counts as a course.
    var cTag = colonMatch[1].trim();
    /* Gated on membership for the same reason as the dot branch above: shape alone
       let `Gym: Pass` become the course "Gym". Branch 4 has already run by now, so
       a real code in the title has been taken and this fall-through only affects
       free text. */
    if (_isPlausibleCourseTag(cTag) && isEnrolledCourseTag(cTag)) {
      return cTag;
    }
  }
  
  return "General";
}

var COGNITIVE_VIABILITY_THRESHOLDS = {
  HEAVY_LECTURE_HOURS_PER_DAY: 4.0,
  AFTERNOON_CUTOFF_HOUR: 14 // 14:00 (2 PM)
};

/**
 * Authoritative study block title identifier (Item 3.6).
 * Central single source of truth for detecting study blocks across the entire program.
 */
function isStudyBlockTitle(title) {
  if (!title || typeof title !== 'string') return false;
  var clean = title.replace(/^\[(?:SIM|TEST-[^\]]+)\]\s*/i, "").trim();
  return EVENT_RULES.STUDY_BLOCK.titleMatch.test(clean);
}

/* The forms the app writes on a catch-up block: "🫐 Catch-Up · <course> Recovery" (scheduling_engine.js), the
   legacy "[DEBT CATCH-UP] [<course>] Backlog Recovery", and the 🩹 variant, behind any reflection marker. */
var CATCH_UP_BLOCK_TITLE_RE = /(?:🫐|🩹)\s*(?:DEBT\s+)?Catch-Up\b|\[(?:DEBT[\s-])?CATCH-?UP\]/i;

/**
 * Is this a catch-up block the app wrote? THE one place the question is answered (P3-2b). About twenty sites
 * asked /Catch-Up|DEBT CATCH-UP/i or /Recovery/i of any title, so the user's own "Catch-Up with Anna" was renamed
 * "🫐 Catch-Up · General Recovery" by the refresh pass and "Recovery run" was deleted by the wipe and the repay
 * paths. A catch-up block is recognised by the form the app writes, never by a word.
 */
function isCatchUpBlockTitle(title) {
  if (!title || typeof title !== 'string') return false;
  var clean = title.replace(/^\[(?:SIM|TEST-[^\]]+)\]\s*/i, "").trim();
  return CATCH_UP_BLOCK_TITLE_RE.test(clean);
}

/**
 * Is this calendar title something the app wrote?
 *
 * The single question a delete control has to answer before it removes
 * anything. True for a generated study block and for a deadline/exam entry
 * `add_task` created; false for everything you put in the calendar yourself.
 *
 * A false here is not a "maybe" — it means the item is not the app's to remove,
 * and the caller must leave it alone and say so. `isStudyBlockTitle` is
 * consulted first and separately because block titles are the form the engine
 * writes most, and the two predicates have to agree about them.
 */
function isAppOwnedEventTitle(title) {
  if (!title || typeof title !== 'string') return false;
  var clean = title.replace(/^\[(?:SIM|TEST-[^\]]+)\]\s*/i, "").trim();
  if (isStudyBlockTitle(clean)) return true;
  return EVENT_RULES.APP_OWNED.tagMatch.test(clean);
}

/**
 * Universal Event Title Normalizer
 * Cleans event prefixes, duration hashtags (#15h, #hard), and redundant spaces.
 */
function cleanEventTitle(title, course) {
  if (!title || typeof title !== 'string') return '';
  var clean = title
    .replace(/^\[(?:SIM|TEST-[^\]]+)\]\s*/i, '')
    .replace(/^\[(?:DEADLINE|EXAM|ASSIGNMENT)\]\s*/i, '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .replace(/^(?:FINAL\s+)?DEADLINE\s*:\s*/i, '')
    .replace(/^Exam\s*:\s*/i, '')
    .replace(/#[\w\.-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  var resolvedCourse = (course && course !== 'General') ? course : (typeof resolveDomainCourse === 'function' ? resolveDomainCourse(course, title) : null);
  if (resolvedCourse && resolvedCourse !== 'General') {
    var cLower = resolvedCourse.toLowerCase();
    if (clean.toLowerCase().indexOf(cLower + ':') === 0) {
      clean = clean.substring(resolvedCourse.length + 1).trim();
    } else if (clean.toLowerCase().indexOf(cLower + ' ·') === 0) {
      clean = clean.substring(resolvedCourse.length + 2).trim();
    } else if (clean.toLowerCase().indexOf(cLower + ' -') === 0) {
      clean = clean.substring(resolvedCourse.length + 2).trim();
    }
  }
  // Generic cleanup of any leading "CourseName · " if still present
  clean = clean.replace(/^[A-Za-z0-9_]{2,20}\s*·\s*/i, '').trim();
  return clean;
}

/**
 * Resolves a reliable domain course name from an explicit course property or event title.
 * Prevents already-clean course names (e.g. "Programming languages") from degrading to "General"
 * through extractCourseTag, while stripping raw formatting, hashtags, brackets, and study block tags.
 */
function resolveDomainCourse(rawCourse, rawTitle) {
  var candidate = String(rawCourse || '').trim();
  var isGenericKeyword = /^(?:(?:FINAL\s+)?DEADLINE|EXAM|ASSIGNMENT|TASK|HOMEWORK|TENTA|TENTAMEN)$/i.test(candidate);
  if (candidate && !isGenericKeyword && !isStudyBlockTitle(candidate) && candidate !== 'General' && candidate !== 'Personal') {
    if (/[\[\]·:]/.test(candidate) && typeof extractCourseTag === 'function') {
      var tag = extractCourseTag(candidate);
      if (tag && tag !== 'General' && !/^(?:(?:FINAL\s+)?DEADLINE|EXAM|ASSIGNMENT|TASK|HOMEWORK|TENTA|TENTAMEN)$/i.test(tag)) return tag;
    } else {
      return candidate.replace(/^Exam\s*:\s*/i, '').trim();
    }
  }

  if (rawTitle && typeof extractCourseTag === 'function') {
    var fromTitle = extractCourseTag(rawTitle);
    if (fromTitle && fromTitle !== 'General') return fromTitle;
  }

  return (candidate && !isGenericKeyword && candidate !== 'General') ? candidate : (rawTitle && typeof extractCourseTag === 'function' ? extractCourseTag(rawTitle) : 'General');
}

/* ============================================================
   COURSE DETECTION — Single Source of Truth
   ============================================================
   Course detection is container-driven: a course container declares
   `rules.courseDetectionTokens`, and `matchCourseFromText` (course_matcher.js)
   walks containers, scores token hits, and returns the best course code.
   Adding a course is then a data edit, not a code edit.

   `getCourseDetectionTokens()` is the seed bank those containers are filled
   from, and the fail-safe reader for a store that has not been seeded yet. It
   holds NO course name of its own. Every token in it is derived from the user's
   own configuration:

     1. every configured TimeEdit feed tag (getAllTimeEditFeeds), and
     2. whatever `syncTimeEdit` captured for that feed (TIMEEDIT_FEED_META):
        the feed calendar's own name, and any course-code-shaped tokens seen in
        its summaries, and
     3. every course named in COURSE_REGISTRY.

   WHY DERIVED, NOT DECLARED. This table used to be a literal listing three
   courses by name, each with its real course code from the syllabus and its
   Swedish vocabulary spelled out. The effect was that the planner arrived
   already knowing those three courses and no others: on a fresh install it
   "recognised" them before anything was configured, and recognised nothing else
   until someone edited source. A seed bank is a fail-safe for having no
   configuration; a fail-safe that names the developer's own courses is a hard
   code wearing the fail-safe's clothes.

   With nothing configured the bank is empty, and detection falls through to
   structural parsing (`extractCourseTag`: the '·' prefix, a [bracket], a
   (paren), a code-shaped token) and then to 'General'. That is the correct
   answer for a system with no configured courses.

   Token forms
   -----------
     'matris'                          whole-word match (default)
     { t: 'prestanda', mode: 'sub' }   substring match anywhere

   Which mode to use is not a style choice — Swedish is a compounding language.
   'Matris' is the stem of 'Matrisberäkningar', 'Prestanda' of
   'Prestandaprogrammering', and inflections append suffixes ('matriser',
   'artificiella'). Whole-word matching against Swedish course vocabulary
   silently misses the real titles, so distinctive tokens use `mode: 'sub'`.

   The inverse rule matters just as much: a SHORT token must stay whole-word.
   Substring-matching 'ai' is how "AI" ends up matching "wait", "training" and
   "sail", which is why the legacy regex wrote /\bai\b/.

   Rule of thumb: >= 5 characters and specific -> 'sub'. Short or ambiguous ->
   whole word. Whitespace inside a whole-word token matches any run of
   whitespace, so 'machine learning' still matches 'machine  learning'.

   `_courseTokenMode` below is that rule written once, so a tag the user typed
   into the settings screen is treated exactly as a hand-written token was.
   ============================================================ */

/**
 * The mode rule above, as a function. Length decides; nothing else.
 * A token carrying whitespace or a digit is already specific whatever its
 * length ('ai 2' cannot collide with an English word), so it needs less room.
 */
function _courseTokenMode(token) {
  var t = String(token == null ? '' : token).trim();
  if (!t) return 'word';
  if (/\s/.test(t) || /[0-9]/.test(t)) return t.length >= 3 ? 'sub' : 'word';
  return t.length >= 5 ? 'sub' : 'word';
}

/** One candidate spelling -> a token entry, or null if it is not usable. */
function _courseTokenEntry(spelling) {
  var t = String(spelling == null ? '' : spelling).trim();
  // A one-character token matches nearly every event, which is not evidence.
  if (t.length < 2) return null;
  var lower = t.toLowerCase();
  return _courseTokenMode(t) === 'sub' ? { t: lower, mode: 'sub' } : lower;
}

/* ── FORMATTING A TIME WITHOUT CROSSING A SERVICE BOUNDARY ────────────────────
 *
 * WHY THIS EXISTS. `get_cockpit_state` formats every event's start and end, and it
 * did it like this — inside the per-event loop:
 *
 *   var timeFmt = Utilities.formatDate(ev.getStartTime(), Session.getScriptTimeZone(), "HH:mm")
 *               + " – " +
 *                 Utilities.formatDate(ev.getEndTime(), Session.getScriptTimeZone(), "HH:mm");
 *
 * In Apps Script every `Utilities.*` and `Session.*` call is a CROSS-SERVICE call,
 * not a local function. So that line costs FOUR of them per event, and
 * `Session.getScriptTimeZone()` — which returns a constant — was being re-fetched
 * twice per event to do it. A 60-day cockpit window held 130 items when this was
 * measured on 2026-09-22, and the call took 105.6 s; the same pattern in
 * module2_generator is what makes `rebalance` take 60-70 s.
 *
 * WHY `getHours()` IS THE SAME ANSWER. `Utilities.formatDate(d, tz, 'HH:mm')` and
 * `d.getHours() + ':' + d.getMinutes()` agree when `tz` is the script's own
 * timezone, because the Apps Script runtime expresses `Date` objects in exactly
 * that zone — that is what `Session.getScriptTimeZone()` names. So the manual form
 * is not an approximation of the API; it is the same computation with the service
 * hop removed.
 *
 * THIS EQUIVALENCE IS ASSERTED AGAINST REAL DATA, NOT ASSUMED. The dev sandbox
 * cannot check it — its `Utilities.formatDate` is a stub returning `toISOString()`
 * and ignores both the format and the timezone (backendEngine.ts:190) — so the
 * check is a before/after diff of the live cockpit's 130 `timeFormatted` strings,
 * which is a stronger test than a unit comparison would have been. A wrong
 * timezone would shift every block in the UI by hours, and this is the line that
 * would do it.
 *
 * USE THESE ONLY WHERE THE ZONE IS THE SCRIPT'S. A format in some OTHER timezone
 * still needs `Utilities.formatDate`, and this is not a replacement for it.
 */
var _scriptTzMemo = null;
function _scriptTz() {
  if (_scriptTzMemo === null) {
    try {
      _scriptTzMemo = (typeof Session !== 'undefined' && Session.getScriptTimeZone)
        ? Session.getScriptTimeZone() : '';
    } catch (e) { _scriptTzMemo = ''; }
  }
  return _scriptTzMemo;
}

function _pad2(n) { return (n < 10 ? '0' : '') + n; }

/** `HH:mm` in the script's timezone, without a cross-service call. */
function _fmtHHmm(date) {
  if (!date) return '';
  var d = (date instanceof Date) ? date : new Date(date);
  if (isNaN(d.getTime())) return '';
  return _pad2(d.getHours()) + ':' + _pad2(d.getMinutes());
}

/** `yyyy-MM-dd` in the script's timezone, without a cross-service call. */
function _fmtYmd(date) {
  if (!date) return '';
  var d = (date instanceof Date) ? date : new Date(date);
  if (isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + _pad2(d.getMonth() + 1) + '-' + _pad2(d.getDate());
}


/**
 * Course-code-shaped tokens in free text — '5DA003', 'TMA042', 'DV243'.
 *
 * The shape is the one `extractCourseTag` (module2_generator.js) already
 * accepts, kept here so the sync's capture and the title parser agree on it
 * rather than each carrying its own idea of what a course code looks like.
 */
function _courseCodesInText(text) {
  var out = [], seen = {};
  var m = String(text == null ? '' : text).match(/\b(?:[1-5][A-Za-z]{2,4}\d{2,4}|[A-Za-z]{2,4}\d{3,4}[A-Za-z]?)\b/g);
  if (!m) return out;
  for (var i = 0; i < m.length; i++) {
    var c = m[i].toUpperCase();
    if (!seen[c]) { seen[c] = true; out.push(c); }
  }
  return out;
}

/**
 * Spellings worth taking from a feed calendar's own X-WR-CALNAME.
 *
 * TimeEdit names a feed's calendar after the course, but adds its own prefix and
 * often a syllabus tail: 'TimeEdit-Matrisberäkningar', or 'Reglerteknik, 7.5 hp,
 * VT26'. The prefix goes; then the name is split on the separators a calendar
 * name uses, and each piece is kept only if it could BE a course name.
 *
 * Two things disqualify a piece, and both are about not adding a token that
 * cannot earn its keep. A long one would become a `sub` token that matches
 * nothing on any real title while costing a scan on every event. A piece
 * carrying a digit is a credit count, a period or a course code — not a name;
 * codes are collected separately, by `_courseCodesInText`, so nothing is lost
 * by refusing them here.
 */
function _courseCalNameSpellings(calName) {
  var raw = String(calName == null ? '' : calName).trim();
  if (!raw) return [];
  raw = raw.replace(/^TimeEdit\s*[-–—:]\s*/i, '').trim();
  if (!raw) return [];

  var out = [];
  var segs = raw.split(/[,;|]/);
  for (var i = 0; i < segs.length; i++) {
    var s = segs[i].trim();
    if (!s) continue;
    if (/[0-9]/.test(s)) continue;
    if (s.length > 48 || s.split(/\s+/).length > 6) continue;
    if (!/[A-Za-zÅÄÖåäö]{2}/.test(s)) continue;
    out.push(s);
  }
  return out;
}

var _courseTokenCache = { key: null, tokens: null };

/* ── WHAT COUNTS AS A CONFIGURED COURSE ───────────────────────────────────────
 *
 * ONE DEFINITION, AND EVERY PATH THAT MAY CREATE A COURSE ASKS IT.
 *
 * The app used to invent courses from text. `get_cockpit_state` — a READ — walked
 * the calendar, pulled a course tag out of each event title with
 * `extractCourseTag`, and called `ensureCourseGroup`, which PERSISTS a
 * `CONTAINER:course_<code>` row. So deleting a course could not stick: the next
 * app load re-created it from the lectures still on the calendar. Measured
 * 2026-09-22 from a live trace, the container for a just-deleted course was
 * written 28 seconds INTO a `get_cockpit_state` call.
 *
 * Four of the user's five courses existed only because of that. The rule now is
 * that a course exists because it was CONFIGURED, and nothing else may conjure
 * one: any path that scans data for a course-shaped string — calendar titles,
 * task records, an assignment target — either finds a course that is already
 * configured or it finds nothing.
 *
 * WHY THIS IS NOT `getCourseDetectionTokens()`. That bank is the natural place to
 * look, and it reads the same four stores, but it cannot answer this question:
 * its entries are built by `_courseTokenEntry`, which DISCARDS any spelling
 * shorter than two characters as non-evidence, and it then drops every code left
 * with an empty token list. A legitimately configured course whose only spelling
 * is one character would therefore report as NOT configured and could never get
 * a container. Detection and existence are different questions; keeping them in
 * one bank is how that bug would happen. The two functions read the same stores
 * and sit together so that a change to what "configured" means is visible to
 * both.
 *
 * `name` is deliberately NOT matched. A registry row's `name` is a display label
 * — "Programming Languages" — and treating a label as an identifier is exactly
 * the title-text-as-course fault this exists to close. The key and the `code`
 * are identifiers; only those count.
 *
 * @param {string} code
 * @returns {boolean}
 */
function isConfiguredCourse(code) {
  var want = String(code == null ? '' : code).trim().toLowerCase();
  if (!want) return false;

  var same = function (v) { return String(v == null ? '' : v).trim().toLowerCase() === want; };

  /* 1. The shipped seeds. Guarded with typeof because rules.js is loaded by
     harnesses that never load module1_timeedit.js, where TIMEEDIT_FEEDS lives. */
  try {
    if (typeof TIMEEDIT_FEEDS !== 'undefined' && TIMEEDIT_FEEDS) {
      for (var k in TIMEEDIT_FEEDS) { if (same(k)) return true; }
    }
  } catch (e) { /* a missing seed table is not a configured course */ }

  var props = null;
  try {
    props = _readerProps();
  } catch (e) { props = null; }
  if (!props) return false;

  /* 2. A TimeEdit feed the user set up. The key is the course tag. */
  try {
    var feeds = JSON.parse(props.getProperty("CUSTOM_TIMEEDIT_FEEDS") || "{}") || {};
    for (var f in feeds) { if (same(f)) return true; }
  } catch (e) { /* ignore */ }

  /* 3. `syncTimeEdit`'s own record of a feed it read. */
  try {
    var meta = JSON.parse(props.getProperty("TIMEEDIT_FEED_META") || "{}") || {};
    for (var m in meta) { if (same(m)) return true; }
  } catch (e) { /* ignore */ }

  /* 4. The course registry — what "add a course" in Settings writes. Key and
     `code` only; see the note on `name` above. */
  try {
    var reg = JSON.parse(props.getProperty("COURSE_REGISTRY") || "{}") || {};
    for (var rk in reg) {
      if (same(rk)) return true;
      var r = reg[rk] || {};
      if (r.code && same(r.code)) return true;
    }
  } catch (e) { /* ignore */ }

  /* 5. A COURSE policy row — the user set something on this course.
   *
   * Included because it is an explicit act: `update_course_policy` is only reached
   * from the settings screen, and every caller there is the user acting on a
   * specific course (adding it, setting its priority, its session length, its
   * feed links). Omitting it would make this function disagree with
   * `listAllContainers` step 3, which mints a display seat per policy — a course
   * would be shown by one path and refused by the other, and "no exceptions" would
   * already be broken. */
  try {
    var idx = (typeof _getCourseIndex === "function") ? _getCourseIndex() : (JSON.parse(props.getProperty("COURSE_INDEX") || "[]") || []);   // P2-4e
    for (var i = 0; i < idx.length; i++) { if (same(idx[i])) return true; }
  } catch (e) { /* ignore */ }

  return false;
}

/**
 * Is this tag a course the user is actually enrolled in?
 *
 * An alias, deliberately. `isConfiguredCourse` above is the implementation — it
 * already answers exactly this question against the shipped seeds, the user's
 * feeds, the feed metadata, the course registry (key and `code`) and the policy
 * index. The purpose of the name is that a caller can say what it means. A second
 * implementation would be a second answer to one question, which is the failure
 * this file has already paid for twice (see the kind-of-work blocklist note on
 * `_isPlausibleCourseTag`).
 *
 * `_isPlausibleCourseTag` answers "could this string BE a course tag" (shape).
 * This answers "IS it one" (membership). Both are needed: shape alone is what let
 * `Sleep · 8h` mint a `course_sleep`.
 */
function isEnrolledCourseTag(tag) {
  return isConfiguredCourse(tag);
}

/* ── A COURSE THE STUDENT REMOVED STAYS REMOVED (Q55) ──────────────────────────────────────────────────────────
   REMOVED_COURSES = { "<CODE>": { atMs } }, written by delete_course and lifted only by the student declaring the
   course again (register_course, a TimeEdit feed for it). Every importer asks isRemovedCourse before it writes
   anything for a course: the Canvas sync (no [DEADLINE] event, no task, no passport link) and the calendar scan (no
   task). Production 2026-10-02: 5DV227 was gone from the course list, but the student's Canvas feed still listed
   "Skrivuppgift [5DV227]" and each sync wrote "[DEADLINE] [5DV227] Skrivuppgift #6h #hard" into Google Calendar
   again, because nothing remembered "not my course". This key is that memory; it is not residue of the course
   (courseResidue skips it). */
var REMOVED_COURSES_KEY = 'REMOVED_COURSES';

function getRemovedCourses() {
  try {
    var props = _readerProps();
    var m = props ? JSON.parse(props.getProperty(REMOVED_COURSES_KEY) || '{}') : {};
    return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
  } catch (e) { return {}; }
}

function isRemovedCourse(code) {
  var want = String(code == null ? '' : code).trim().toUpperCase();
  if (!want || want === 'GENERAL') return false;
  return Object.prototype.hasOwnProperty.call(getRemovedCourses(), want);
}

/* Does any "[TAG]" in this title name a removed course? extractCourseTag only answers with an enrolled course, so a
   removed one's "[DEADLINE] [5DV227] ..." reads as General there and has to be asked by its bracket. */
function titleNamesRemovedCourse(title) {
  var m = getRemovedCourses();
  if (!Object.keys(m).length) return false;
  var re = /\[([^\]]+)\]/g, hit;
  while ((hit = re.exec(String(title || ''))) !== null) {
    if (Object.prototype.hasOwnProperty.call(m, hit[1].trim().toUpperCase())) return true;
  }
  return false;
}

/* removed = true marks the course removed, false lifts it. Returns whether the stored list changed. */
function setCourseRemoved(code, removed) {
  var key = String(code == null ? '' : code).trim().toUpperCase();
  if (!key || key === 'GENERAL' || typeof PropertiesService === 'undefined') return false;
  var props = PropertiesService.getScriptProperties();
  var m = getRemovedCourses();
  var has = Object.prototype.hasOwnProperty.call(m, key);
  if (removed ? has : !has) return false;
  if (removed) m[key] = { atMs: ((typeof Clock !== 'undefined') ? Clock.now() : new Date()).getTime() };
  else delete m[key];
  if (Object.keys(m).length) props.setProperty(REMOVED_COURSES_KEY, JSON.stringify(m));
  else props.deleteProperty(REMOVED_COURSES_KEY);
  return true;
}

/**
 * The detection bank, derived. See the block comment above for why it holds no
 * literal course names. Never returns null; returns {} when nothing is
 * configured, which every caller already treats as "no evidence".
 *
 * Memoised on the raw property text so the per-event call site stays cheap, and
 * self-invalidating: adding a feed or a course changes the key, so the next read
 * rebuilds. Same shape as `getKnownCourseNames` above.
 *
 * @returns {Object<string, Array<string|{t:string,mode:string}>>}
 */
function getCourseDetectionTokens() {
  var props = null, key = "";
  try {
    if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
      props = PropertiesService.getScriptProperties();
      key = String(props.getProperty("TIMEEDIT_FEED_META") || "") + "|" +
            String(props.getProperty("COURSE_REGISTRY") || "") + "|" +
            String(props.getProperty("CUSTOM_TIMEEDIT_FEEDS") || "");
    }
  } catch (e) { props = null; key = ""; }

  if (_courseTokenCache.key === key && _courseTokenCache.tokens) return _courseTokenCache.tokens;

  /* course -> { lowercased spelling: spelling }, so one course spelled two ways
     contributes one token rather than two entries competing over the same hit. */
  var bank = {};
  function bucket(code) {
    var c = String(code == null ? '' : code).trim();
    if (!c) return null;
    if (!bank[c]) bank[c] = {};
    return bank[c];
  }
  function addSpelling(code, spelling) {
    var b = bucket(code);
    if (!b) return;
    var s = String(spelling == null ? '' : spelling).trim();
    if (!s) return;
    b[s.toLowerCase()] = s;
  }
  function addAllSpellings(code, spellings) {
    for (var i = 0; i < spellings.length; i++) addSpelling(code, spellings[i]);
  }

  // ── 1. the configured feeds, by their tag ────────────────────────────────
  try {
    if (typeof getAllTimeEditFeeds === 'function') {
      var feeds = getAllTimeEditFeeds() || {};
      for (var k in feeds) addSpelling(k, k);
    } else if (typeof TIMEEDIT_FEEDS !== 'undefined' && TIMEEDIT_FEEDS) {
      // Module 1 not loaded in this context; fall back to the shipped seeds so a
      // caller outside the app still behaves the same way.
      for (var k2 in TIMEEDIT_FEEDS) addSpelling(k2, k2);
    }
  } catch (e2) {}

  if (props) {
    // ── 2. what syncTimeEdit saw in that feed's own calendar ───────────────
    var meta = {};
    try { meta = JSON.parse(props.getProperty("TIMEEDIT_FEED_META") || "{}") || {}; } catch (e3) { meta = {}; }
    for (var tag in meta) {
      var m = meta[tag] || {};
      addAllSpellings(tag, _courseCalNameSpellings(m.calName));
      addAllSpellings(tag, Array.isArray(m.codes) ? m.codes : []);
    }

    // ── 3. the course registry ─────────────────────────────────────────────
    var reg = {};
    try { reg = JSON.parse(props.getProperty("COURSE_REGISTRY") || "{}") || {}; } catch (e4) { reg = {}; }
    for (var rk in reg) {
      var r = reg[rk] || {};
      addSpelling(rk, rk);
      addSpelling(rk, r.code);
      addSpelling(rk, r.name);
      // A registry entry keyed by one name but carrying another code is two
      // spellings of one course, not two courses.
      if (r.code && r.code !== rk) { addSpelling(r.code, r.code); addSpelling(r.code, r.name); }
    }
  }

  var out = {};
  for (var code in bank) {
    var list = [];
    for (var lc in bank[code]) {
      var entry = _courseTokenEntry(bank[code][lc]);
      if (entry) list.push(entry);
    }
    // Deterministic: longest token first, so a reader that stops early still
    // sees the most specific evidence.
    list.sort(function (a, b) {
      var at = String((a && a.t) || a), bt = String((b && b.t) || b);
      if (bt.length !== at.length) return bt.length - at.length;
      return at.localeCompare(bt);
    });
    if (list.length) out[code] = list;
  }

  _courseTokenCache = { key: key, tokens: out };
  return out;
}

/**
 * Match one token against already-lowercased text.
 * Whole-word mode is Swedish-aware, mirroring the boundary convention used by
 * ACADEMIC_EVENT_CATEGORIES above.
 */
function _courseTokenHit(lowerText, token, mode) {
  if (!lowerText || !token) return false;
  if (mode === 'sub') return lowerText.indexOf(token) !== -1;
  var pattern = String(token)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+');
  return new RegExp('(?:^|[^a-zåäö0-9_])' + pattern + '(?:$|[^a-zåäö0-9_])').test(lowerText);
}

/**
 * Score a token list against text. Returns { score, hits }.
 * score is the summed length of matched tokens, so longer, more specific
 * evidence outweighs short generic tokens.
 */
function matchCourseTokens(lowerText, tokenList) {
  var hits = [];
  var score = 0;
  if (!lowerText || !Array.isArray(tokenList)) return { score: 0, hits: hits };

  for (var i = 0; i < tokenList.length; i++) {
    var entry = tokenList[i];
    var tok, mode;
    if (entry && typeof entry === 'object') {
      tok = entry.t;
      mode = entry.mode || 'word';
    } else {
      tok = entry;
      mode = 'word';
    }
    tok = String(tok == null ? '' : tok).trim().toLowerCase();
    if (!tok) continue;
    if (_courseTokenHit(lowerText, tok, mode)) {
      score += tok.length;
      hits.push(tok);
    }
  }
  return { score: score, hits: hits };
}

/**
 * Resolve a course from the detection bank alone — no container access.
 *
 * This is the fail-safe used by callers that must keep working even if the
 * container-driven path is unavailable (partially deployed, empty container
 * store, or a cold first run before `seedCourseDetectionTokens()` has run).
 *
 * The bank is derived from the user's configuration, so an unconfigured system
 * yields no candidates here and the answer is the bracket fallback or
 * 'General'. That is not a failure — it is what "no courses configured yet"
 * means, and it is the state the user asked to be able to watch.
 */
function resolveCourseFromSeedTokens(title, description) {
  var text = (String(title || '') + ' ' + String(description || '')).toLowerCase();
  var best = null;

  var bank = (typeof getCourseDetectionTokens === 'function') ? getCourseDetectionTokens() : {};
  var codes = Object.keys(bank);
  for (var i = 0; i < codes.length; i++) {
    var code = codes[i];
    var m = matchCourseTokens(text, bank[code]);
    if (m.score <= 0) continue;
    // Deterministic: highest score wins; ties broken by course code ascending.
    if (!best || m.score > best.score ||
       (m.score === best.score && code.localeCompare(best.code) < 0)) {
      best = { code: code, score: m.score, hits: m.hits, containerId: null };
    }
  }

  if (best) return best;

  // Bracket syntax [CourseName] is the final structured fallback.
  var bracket = String(title || '').match(/\[([^\]]+)\]/);
  if (bracket && bracket[1]) {
    return { code: bracket[1].trim(), score: 0, hits: [], containerId: null };
  }
  return { code: 'General', score: 0, hits: [], containerId: null };
}

/**
 * Canonical Academic Event Signature Engine
 * Generates an immutable, deterministic cross-source signature for any academic event:
 * Format: YYYY-MM-DD::COURSE::KIND::core_tokens
 * Example: "2026-10-27::PRESTANDA::EXAM::digital_inspera_tentamen"
 */
function getCanonicalAcademicSignature(title, startTime, courseHint) {
  if (!title || typeof title !== 'string') return null;
  var course = resolveDomainCourse(courseHint, title);
  var cat = (typeof classifyAcademicEvent === 'function') ? classifyAcademicEvent(title) : { id: 'other' };
  /* Was `cat.id === 'exam'` plus a private copy of the regex. The id test
     asked whether the category IS the shipped exam type -- the example --
     rather than whether it is an exam, which is the flag the Event Types
     screen's "Counts as an exam" toggle writes. One predicate now, and it
     carries the regex as its own last resort. */
  var isExam = isExamTitle(title);
  /* Narrowed to the tags alone, matching `syncCalendarExamsAndTasks`: the bare
     word `deadline` is what admitted a university-admissions deadline as
     coursework. This labels the KIND slot of a dedup key whose tokens are the
     cleaned title, so the label only breaks a tie between two events with
     identical tokens on the same date and course -- the same event. */
  var isDeadline = /\[DEADLINE\]|\[ASSIGNMENT\]/i.test(title);

  var kind = isExam ? 'EXAM' : (isDeadline ? 'DEADLINE' : (cat.id === 'lecture' ? 'LECTURE' : (cat.id === 'lab' ? 'LAB' : 'ACADEMIC')));

  var clean = cleanEventTitle(title, course).toLowerCase().trim();
  /* Core tokens, sorted for token-order invariance. Letters and digits in ANY script, and a number is a token
     at any length (P3-2): the old filter dropped one-character tokens, so "Inlämning 1" and "Inlämning 2" on the
     same day had ONE signature and the duplicate sweep deleted the second hand-in; and [^a-z0-9åäö] erased every
     non-Latin title, so two different Japanese lectures on one day were "the same event". */
  var coreTokens = clean
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(/\s+/)
    .filter(function(s) { return s.length > 1 || /[\p{N}]|[^\p{Script=Latin}]/u.test(s); })
    .sort()
    .join('_');

  var dateStr = "NODATE";
  if (startTime) {
    try {
      var d = (startTime instanceof Date) ? startTime : new Date(startTime);
      if (!isNaN(d.getTime())) {
        dateStr = (typeof Utilities !== 'undefined' && Utilities.formatDate && typeof Session !== 'undefined')
          ? Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd")
          : d.toISOString().slice(0, 10);
      }
    } catch(e) {
      dateStr = "NODATE";
    }
  }

  return dateStr + "::" + course.toUpperCase() + "::" + kind + "::" + coreTokens;
}

/**
 * Cross-Source Academic Calendar Event Matcher & Reconciler
 * Searches the calendar around startTime for any existing academic event with the same canonical signature.
 * Prevents twin duplicate creation across TimeEdit, Canvas, and Quick Tasks.
 *
 * @param {Calendar} calendar Google Calendar instance
 * @param {string} title Candidate event title
 * @param {Date|string|number} startTime Candidate event start or due time
 * @param {Object} [options] Optional { course, endTime, windowHours, isAllDay }
 * @returns {CalendarEvent|null} Matching existing event or null
 */
/**
 * The first matching academic event, or null.
 *
 * `options.exactOnly` drops the loose tier before the first is taken. The loose
 * tier (`exact: false`, see `findAllMatchingAcademicCalendarEvents`) matches on
 * same-day + same-course + same-KIND + token overlap, and its own docblock says
 * it "can legitimately describe a *different* event (a re-sit, or part 2 of the
 * same exam)". A caller that is about to RENAME and MOVE what it finds must not
 * be handed one of those -- which is exactly what the TimeEdit sync does -- so
 * it asks for the exact tier only.
 */
function findMatchingAcademicCalendarEvent(calendar, title, startTime, options) {
  var all = findAllMatchingAcademicCalendarEvents(calendar, title, startTime, options);
  if (options && options.exactOnly) {
    all = all.filter(function (m) { return m.exact === true; });
  }
  return all.length ? all[0].event : null;
}

/**
 * Every existing academic event that matches a candidate, in calendar order.
 *
 * findMatchingAcademicCalendarEvent() can only ever return one event, so on its
 * own it can never notice that an earlier run left three copies of the same exam
 * behind — it finds the first, updates it, and reports success. The reconciler
 * needs the whole set to be able to collapse it.
 *
 * Matches are tagged with how they matched:
 *   exact: true  — identical canonical signature (same day, course, kind and
 *                  token set). Two events this close are the same event.
 *   exact: false — the looser same-day/course/kind + token-overlap rule, which
 *                  can legitimately describe a *different* event (a re-sit, or
 *                  part 2 of the same exam), so callers must not delete these.
 *
 * The order is encounter order, unsorted, so that delegating callers that only
 * want the first match keep the exact behaviour they had before.
 *
 * @returns {Array<{event: CalendarEvent, exact: boolean}>} possibly empty
 */
function findAllMatchingAcademicCalendarEvents(calendar, title, startTime, options) {
  options = options || {};
  if (!calendar) {
    calendar = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : (typeof CalendarApp !== 'undefined' ? CalendarApp.getDefaultCalendar() : null);
  }
  var found = [];
  if (!calendar || !title || !startTime) return found;

  var candidateDate = (startTime instanceof Date) ? startTime : new Date(startTime);
  if (isNaN(candidateDate.getTime())) return found;

  var targetCourse = resolveDomainCourse(options.course, title);
  var targetSig = getCanonicalAcademicSignature(title, candidateDate, targetCourse);
  if (!targetSig) return found;

  // Search window: covers the full calendar day (+/- 14 hours around candidateDate)
  var windowMs = (options.windowHours || 14) * 3600000;
  var searchStart = new Date(candidateDate.getTime() - windowMs);
  var searchEnd = new Date(candidateDate.getTime() + windowMs);

  var candidateEvents = [];
  try {
    candidateEvents = calendar.getEvents(searchStart, searchEnd) || [];
  } catch(e) {
    candidateEvents = [];
  }

  var sigPartsTarget = targetSig.split('::');
  var tokensTarget = (sigPartsTarget[3] || '').split('_').filter(function(t) { return t.length > 1; });

  for (var i = 0; i < candidateEvents.length; i++) {
    var ev = candidateEvents[i];
    if (ev.isAllDayEvent && ev.isAllDayEvent() && !options.isAllDay) continue;

    var evTitle = ev.getTitle ? ev.getTitle() : (ev.title || "");
    if (!evTitle) continue;
    if (isStudyBlockTitle(evTitle)) continue;

    /* AN EVENT THAT NAMES ANOTHER COURSE IS NOT THIS COURSE'S EVENT. (F-10)
       The existing event's signature below is computed WITH THE TARGET'S COURSE (an untagged, hand-typed
       "Föreläsning 2" is read as belonging to the course that is looking for it). That made an event which
       explicitly carries a DIFFERENT course's tag -- "5DV200 · Föreläsning 2" -- indistinguishable from the
       target's "DD1310 · Föreläsning 2": same date, "same" course, same kind, same tokens, an EXACT match. The
       second course's sync then adopted the first course's event, renamed it, moved it and mapped two UIDs to
       one event id; every later sync moved it back (updated=2 forever). It happened in the ordinary case (same
       title, same day, different hours) because lecture titles are all "Föreläsning N".
       An untagged event keeps the old behaviour; only an event that names a DIFFERENT course is excluded.
       Pinned by scratch/overhaul/probe_f10_event_hijack.js. */
    var evOwnCourse = getTitleExplicitCourse(evTitle);
    if (evOwnCourse
        && String(resolveCourseTagFromTitleToken(evOwnCourse)).toUpperCase() !== String(resolveCourseTagFromTitleToken(targetCourse)).toUpperCase()) continue;

    var evStart = ev.getStartTime ? ev.getStartTime() : (ev.start ? new Date(ev.start) : candidateDate);
    var evSig = getCanonicalAcademicSignature(evTitle, evStart, targetCourse);

    if (evSig === targetSig) {
      found.push({ event: ev, exact: true });
      continue;
    }

    // Secondary match: exact same date + same course + same kind (exam/deadline/lecture) + token overlap
    var sigPartsEv = (evSig || '').split('::');
    if (sigPartsTarget[0] === sigPartsEv[0] && sigPartsTarget[1] === sigPartsEv[1] && sigPartsTarget[2] === sigPartsEv[2]) {
      var tokensEv = (sigPartsEv[3] || '').split('_').filter(function(t) { return t.length > 1; });
      var overlap = tokensTarget.filter(function(t) { return tokensEv.indexOf(t) !== -1; });
      var minLen = Math.min(tokensTarget.length, tokensEv.length);
      if (overlap.length >= 1 && (minLen === 0 || overlap.length >= Math.ceil(minLen / 2))) {
        found.push({ event: ev, exact: false });
      }
    }
  }

  return found;
}

/* The deadline assumed for work that has none: TASK_DEFAULT_DUE_DAYS from the app's clock (not the wall clock, so a
   simulation gets a date in its own future). The one home for this; a record carrying it is marked dueAtAssumed. */
/* AS SOON AS IT FITS (X3, D-20): with the chunk count known, the date is the days the work needs at the daily maximum
   (MAX_CHUNKS_PER_DAY), at least one, so the planner treats undated work as work to start now rather than pacing it
   across a week. TASK_DEFAULT_DUE_DAYS caps it, so a very large undated task is not crammed. Without a count it is
   the cap, as before. */
function assumedDueAtMs(totalChunks) {
  var cap = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('TASK_DEFAULT_DUE_DAYS', 7) : 7;
  var days = cap;
  var n = Number(totalChunks);
  if (isFinite(n) && n > 0) {
    var perDay = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('MAX_CHUNKS_PER_DAY', 4) : 4;
    // the day's maximum at the pace in force (Q103: a Push day holds more than the stored maximum)
    try { if (typeof resolvePlanPace === 'function' && resolveBoundaryParam('ALL_IN_MODE', false) !== true) perDay = resolvePlanPace(null).limitChunks; } catch (eP) {}
    days = Math.min(cap, Math.max(1, Math.ceil(n / Math.max(1, perDay))));
  }
  var now = (typeof Clock !== 'undefined' && Clock && Clock.now) ? Clock.now().getTime() : Date.now();
  return now + days * 86400000;
}

/**
 * Canonical TaskRecord Factory / Builder
 * Enforces mandatory fields, domain priors, invariant checks, and 100% schema completeness.
 * Rejects invalid study blocks at the gate.
 */
/* The Work filter a passport part's kind files its task under (Q110): a peer review is handed in, not exam prep. */
var PASSPORT_PART_WORK_KIND = { assignment: 'assignment', project: 'assignment', lab: 'assignment', quiz: 'assignment', presentation: 'assignment',
  peer_review: 'assignment', home_exam: 'exam', reading: 'reading', video: 'reading', exercise: 'exercise', revision: 'revision' };
var TASK_WORK_KINDS = { assignment: true, reading: true, exercise: true, revision: true, exam: true };
/* What a piece of work IS, from words in its name (data, any language; the row's "What it is" control overrides it).
   A whole word of the title, folded (å->a, ö->o), a plural ending allowed. First kind that matches wins, in this order;
   no match = assignment. */
var TASK_WORK_KIND_NAMES = [
  ['exam', ['exam', 'tenta', 'tentamen', 'examination', 'hemtenta']],
  ['reading', ['reading', 'read', 'lasning', 'litteratur', 'literature', 'pages', 'sidor']],
  ['exercise', ['exercise', 'ovning', 'ovningsuppgift', 'problems', 'problem', 'rakneovning', 'lab', 'labb', 'laboration']],
  ['revision', ['revision', 'review', 'repetition']],
];
function workKindFromTitle(title) {
  var fold = function (s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); };
  var words = fold(title).split(/[^a-z0-9]+/).filter(Boolean);
  for (var i = 0; i < TASK_WORK_KIND_NAMES.length; i++) {
    var names = TASK_WORK_KIND_NAMES[i][1];
    for (var j = 0; j < words.length; j++) {
      var w = words[j], stem = w.replace(/(ar|er|en|s)$/, '');
      if (names.indexOf(w) >= 0 || (stem !== w && names.indexOf(stem) >= 0)) return TASK_WORK_KIND_NAMES[i][0];
    }
  }
  return 'assignment';
}

function createTaskRecord(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('[createTaskRecord] Invalid input: raw task data must be an object');
  }
  var id = raw.id || raw.eventId;
  if (!id || typeof id !== 'string') {
    throw new Error('[createTaskRecord] TaskRecord requires a non-empty string id');
  }

  var rawTitle = String(raw.title || 'Task');
  if (isStudyBlockTitle(rawTitle)) {
    throw new Error('[createTaskRecord] Cannot create TaskRecord from a study block: ' + rawTitle);
  }

  var kind = raw.kind;
  if (isExamTitle(rawTitle)) {
    kind = 'exam';
  } else if (!kind || (kind !== 'exam' && kind !== 'assignment')) {
    kind = 'assignment';
  }

  var course = resolveDomainCourse(raw.course, rawTitle);

  var cleanTitle = cleanEventTitle(rawTitle, course) || 'Task';

  /* The same stale-map read `resolvePriorHours` used to do, on the one path
     with no `estHours` to short-circuit it: a record created by hand, or one
     converted from the legacy store, took the compiled-in prior. One home. */
  var defaultHours = (typeof resolvePriorHours === 'function')
    ? resolvePriorHours(kind, rawTitle)
    : ((kind === 'exam') ? 20.0 : 5.0);
  
  var hMatch = rawTitle.match(/#(\d+(?:\.\d+)?)h/i);
  var estHours = (typeof raw.estHours === 'number' && !isNaN(raw.estHours) && raw.estHours > 0)
    ? raw.estHours
    : (hMatch
        ? parseFloat(hMatch[1])
        : (typeof raw.totalHours === 'number' && !isNaN(raw.totalHours) && raw.totalHours > 0
            ? raw.totalHours
            : defaultHours));

  /* GLOBAL_DEFAULTS holds the registry DEFAULTS, not the settings: reading it
     here meant this conversion used the shipped 50 no matter what the user
     chose. `resolveChunkDurationMin` asks the course first, then the
     setting, then the registry default. */
  var ownChunk = parseInt(raw.chunkMin, 10);
  var chunkDuration = (ownChunk > 0) ? ownChunk : ((typeof resolveChunkDurationMin === 'function')
    ? resolveChunkDurationMin(raw.course)
    : 50);
  var totalChunks = (typeof raw.totalChunks === 'number' && raw.totalChunks > 0)
    ? raw.totalChunks
    : Math.ceil(estHours * 60 / chunkDuration);

  /* No deadline given: assume one, from the "Assumed deadline for undated work" setting and the app's clock, and SAY
     it is assumed. This used to be wall-clock Date.now() + a literal 7 days, stored as if the user had set it: the
     setting could not move it, a simulated clock got a date already in the past (so the task was overdue on
     creation), and nothing downstream could tell the invented date from a real one (P4-2). */
  var hasDue = (typeof raw.dueAtMs === 'number' && !isNaN(raw.dueAtMs)) || !!raw.dueAt;
  var dueAtMs;
  if (typeof raw.dueAtMs === 'number' && !isNaN(raw.dueAtMs)) dueAtMs = raw.dueAtMs;
  else if (raw.dueAt) dueAtMs = new Date(raw.dueAt).getTime();
  /* as soon as it fits (X3, D-20), counted in usual-size chunks: four 75-minute chunks are six of the day's limit (FX6) */
  else dueAtMs = assumedDueAtMs((ownChunk > 0 && typeof resolveChunkDurationMin === 'function')
    ? totalChunks * chunkDuration / resolveChunkDurationMin(raw.course) : totalChunks);
  var dueAtAssumed = !hasDue || raw.dueAtAssumed === true;

  return {
    id: String(id),
    title: cleanTitle,
    course: course,
    kind: kind,
    estHours: Number(estHours),
    totalChunks: Number(totalChunks),
    completedChunks: Math.max(0, Number(raw.completedChunks) || 0),
    completed: Boolean(raw.completed),
    completedAt: raw.completedAt || null,
    dueAtMs: Number(dueAtMs),
    dueAtAssumed: dueAtAssumed || undefined,
    priority: raw.priority || 'medium',
    urgent: Boolean(raw.urgent || raw.priority === 'urgent' || raw.priority === 'high'),
    source: raw.source || 'manual',
    consecutiveStuck: Math.max(0, Number(raw.consecutiveStuck) || 0),
    driftTier: Math.max(0, Number(raw.driftTier) || 0),
    driftLocked: Boolean(raw.driftLocked),
    /* The assignment facet (P2-4b): tracker-only fields that used to live in the ASSIGN: mirror. Passed through
       untouched; a field this factory does not know is otherwise dropped on every write. */
    assign: (raw.assign && typeof raw.assign === 'object') ? raw.assign : undefined,
    /* The quantity facet: pages or problems, how many are done, the student's rate and a daily log
       (update_task, _taskQuantityPatch). Passed through for the same reason. */
    qty: (raw.qty && typeof raw.qty === 'object' && raw.qty.unit) ? raw.qty : undefined,
    /* The passport facet (passport_state.js _psSyncLinkedTasks): which passport exam this task is the work for, and
       what the passport decided about it. `hold` keeps the planner off it while its resit has no date; `movedDue`
       says the passport set dueAtMs (the resit's date), so the TimeEdit sync does not put the old sitting back. */
    passport: (raw.passport && typeof raw.passport === 'object') ? raw.passport : undefined,
    /* The student's pace measured on this task (Q34, passport_state.js _psPaceStep): the last tick seen, the minutes of
       parts measured and what they took, and the pace the student took for it. Passed through like passport. */
    pace: (raw.pace && typeof raw.pace === 'object') ? raw.pace : undefined,
    /* This task's own chunk length (FX6); its chunk counts are in it. Absent = the course's focus chunk. */
    chunkMin: (ownChunk > 0) ? ownChunk : undefined,
    chunkMinSetAt: (typeof raw.chunkMinSetAt === 'number') ? raw.chunkMinSetAt : undefined,
    /* The exam plan (X6, exam_plan.js): why a closed task was closed, whose exam it is, the result, and the resit link.
       Passed through like qty; a null in a patch clears it. */
    completedReason: raw.completedReason || undefined,
    examRole: raw.examRole || undefined,
    examResult: raw.examResult || undefined,
    resitPending: raw.resitPending === true || undefined,
    /* the re-exam has no date yet (Q18): the exam's remaining portions are planned as undated study work, not as an exam */
    resitUndated: raw.resitUndated === true || undefined,
    resitOf: raw.resitOf || undefined,
    resitTaskId: raw.resitTaskId || undefined,
    /* The work graph (W1, work_graph.js): the task a duplicate was merged into (its progress was carried there). */
    mergedInto: raw.mergedInto || undefined,
    /* Q105 (work_graph.js _wgJoinTwins): the passport part a deadline from outside was found to be (closed into that
       part's task), and "Not the same": the student said it is its own work, so it joins no part again. */
    twinOf: (raw.twinOf && raw.twinOf.nodeId) ? { courseId: raw.twinOf.courseId || null, nodeId: raw.twinOf.nodeId } : undefined,
    notTwin: raw.notTwin === true || undefined,
    /* Q106: the page the work is on (the Canvas assignment), from its deadline event (module3_injector.js deadlineUrlOf) */
    url: (typeof raw.url === 'string' && /^https?:\/\/\S+$/i.test(raw.url)) ? raw.url : undefined,
    /* What kind of work this is, as the student or their AI said it (2026-09-27): assignment, reading, exercise,
       revision, exam. The planner's `kind` only knows exam vs assignment, so a reading and a hand-in were one list
       ("the assignments menu is full of readings"). Work's filters read this. */
    /* Work the passport made before 2026-09-27 was always filed "assignment"; unless the student chose (workKindByUser),
       it reads as what its name says (TASK_WORK_KIND_NAMES). Derived on read: nothing is rewritten. */
    // what its passport part IS comes before what its name sounds like (Q110: "Online report review" read as exam prep)
    workKind: (raw.source === 'passport' && !raw.workKindByUser && raw.passport && PASSPORT_PART_WORK_KIND[raw.passport.kind])
      ? PASSPORT_PART_WORK_KIND[raw.passport.kind]
      : (typeof raw.workKind === 'string' && TASK_WORK_KINDS[raw.workKind])
      ? ((raw.workKind === 'assignment' && raw.source === 'passport' && !raw.workKindByUser && typeof workKindFromTitle === 'function')
          ? workKindFromTitle(raw.title) : raw.workKind)
      : (function () {   // nobody said: a name that clearly says reading / exercise / revision is filed so; exams keep their kind
          if (raw.kind === 'exam' || typeof workKindFromTitle !== 'function') return undefined;
          var k = workKindFromTitle(raw.title);
          return (k === 'assignment' || k === 'exam') ? undefined : k;
        })(),
    workKindByUser: raw.workKindByUser === true ? true : undefined,
    /* What kind of work it is to focus on (Q128, focus_day.js taskLoadOf): hard, steady or light, as the student said;
       absent = read from what the work is. */
    load: (raw.load === 'hard' || raw.load === 'steady' || raw.load === 'light') ? raw.load : undefined,
    /* "Do today" (2026-09-27): when the student asked for this work today; that day it has the first claim on time. */
    doTodayMs: (typeof raw.doTodayMs === 'number' && isFinite(raw.doTodayMs)) ? raw.doTodayMs : undefined,
    /* "Lean in" (2026-09-30): the student chose to focus on this work until this time (scheduling_engine.js _leanOn). */
    focusOpen: raw.focusOpen === true ? true : undefined,
    /* Why an exam is as it is, in the student's words ("You sit Matris at the same time"): shown on the exam, never asked. */
    examNote: (typeof raw.examNote === 'string' && raw.examNote) ? raw.examNote.slice(0, 160) : undefined,
    focusUntilMs: (typeof raw.focusUntilMs === 'number' && isFinite(raw.focusUntilMs) && raw.focusUntilMs > 0) ? raw.focusUntilMs : undefined,
    /* Skipped by the student (skip_task): closed, planned no more, brought back with restore. */
    skippedAt: (typeof raw.skippedAt === 'number' && isFinite(raw.skippedAt)) ? raw.skippedAt : undefined,
    /* Minutes of ticked blocks not yet a whole block of this task (a squeezed block credits its real minutes). */
    minutesCarry: (typeof raw.minutesCarry === 'number' && isFinite(raw.minutesCarry) && raw.minutesCarry !== 0) ? raw.minutesCarry : undefined,
    /* The study ledger (SF1, assignment_state.js creditStudy): every minute credited to this work from any source, and
       the count of units done when the first minute was, so units per minute is the student's real pace. */
    studiedMin: (typeof raw.studiedMin === 'number' && isFinite(raw.studiedMin) && raw.studiedMin > 0) ? raw.studiedMin : undefined,
    studyQty0: (typeof raw.studyQty0 === 'number' && isFinite(raw.studyQty0)) ? raw.studyQty0 : undefined,
    sittingEndMs: (typeof raw.sittingEndMs === 'number') ? raw.sittingEndMs : undefined,
    /* Q97 (passport_state.js _psSyncLinkedTasks): the earliest it can be worked on (it opens later, or comes after a
       session), a step of a piece of work planned on its own, and optional work (not planned) */
    notBeforeMs: (typeof raw.notBeforeMs === 'number' && isFinite(raw.notBeforeMs) && raw.notBeforeMs > 0) ? raw.notBeforeMs : undefined,
    /* S04c (harness_sync.js): the study app's ref for work it created, so the same ref is never made twice */
    harnessRef: (typeof raw.harnessRef === 'string' && raw.harnessRef) ? raw.harnessRef.slice(0, 64) : undefined,
    passportStage: raw.passportStage === true ? true : undefined,
    optional: raw.optional === true ? true : undefined,
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

/**
 * Best available human spelling for a course whose container predates courseCode.
 *
 * Containers created before courseCode existed carry only the uppercase match
 * key, so 'Matris' would render as 'MATRIS' in calendar titles. The detection
 * bank is the authority for how a known course is spelled — and it is now
 * derived from the user's own feeds and registry, so a key it answers for is a
 * course they configured, spelled the way they spelled it. Then the container
 * name, which at least preserves whatever casing the creator used. Falls back to
 * the match key itself, which is always correct if inelegant.
 *
 * @param {string} courseFilter uppercase match key
 * @param {string} [name] container name, e.g. 'Matris Course'
 * @returns {string} display spelling
 */
function _canonicalCourseSpelling(courseFilter, name) {
  var code = String(courseFilter || '').trim();
  if (!code) return code;

  var bank = (typeof getCourseDetectionTokens === 'function') ? getCourseDetectionTokens() : null;
  if (bank) {
    var keys = Object.keys(bank);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toUpperCase() === code.toUpperCase()) return keys[i];
    }
  }

  var fromName = String(name || '').replace(/\s+Course$/i, '').trim();
  if (fromName && fromName.toUpperCase() === code.toUpperCase()) return fromName;

  return code;
}

/**
 * Canonical ContainerRecord Factory / Builder
 * Enforces strict hierarchy, deterministic priorities, and deep-merged default rules.
 */
/*
 * The names a GROUP cannot hold, and where each one does live.
 *
 * `CONTAINER_STRUCTURAL_RULE_KEYS` says which names a container record owns as
 * record fields; this says which names it must REFUSE because they belong to a
 * different tier. Four names, two of them the positive spelling and two the
 * negative: the on/off is stated as `hasPreread` by the type layer and as
 * `skipPreread` by the instance layer and the calendar tag, and a group is
 * neither, so all four are refused rather than stored under whichever spelling
 * the caller happened to use.
 *
 * The read path and the write path read this ONE table. The record used to
 * accept `skipPreread` and drop `hasPreread` — so the Inspector's group toggles
 * stored a name `_lookupParam` answers NULL for, which `_mergeContainerRules`
 * then passed through to the resolved policy as an unregistered domain rule
 * that no reader in the engine asks about. Measured before the fix: a container
 * with `skipPreread: true` kept it, and `resolvePolicy` never read it. A value
 * kept where nothing reads it is the same lie as one dropped in silence, from
 * the other side. `hasPreread: false`, the spelling the same screen sent on
 * Save, was dropped entirely — the two halves of one edit, both wrong.
 *
 * Every reason below names WHERE the setting does live, because a refusal with
 * no destination is the dead end this overhaul exists to remove.
 */
var CONTAINER_TIER_REFUSALS = {
  hasPreread: 'whether an occasion gets a pre-read is what an event TYPE says, not a group — set it on the type, or skip one occurrence with the #skip-preread tag',
  hasReview: 'whether an occasion gets a review is what an event TYPE says, not a group — set it on the type, or skip one occurrence with the #skip-review tag',
  skipPreread: 'a group has no pre-read switch to flip — the event type owns it, and one occurrence is skipped with the #skip-preread tag',
  skipReview: 'a group has no review switch to flip — the event type owns it, and one occurrence is skipped with the #skip-review tag'
};

/**
 * Why a container record cannot hold this rule, or null when it can.
 *
 * Called by `createContainerRecord` (so a stored record is corrected as it
 * loads, the way the default-dropping below already corrects old records) and
 * by the writer in assignment_state.js (so a refused rule comes back NAMED to
 * the screen that sent it instead of vanishing). One table, two readers.
 */
function containerRuleRefusal(key) {
  if (!key) return null;
  if (CONTAINER_TIER_REFUSALS[key]) return CONTAINER_TIER_REFUSALS[key];
  var spec = (typeof _lookupParam === 'function') ? _lookupParam(key) : null;
  if (!spec && !CONTAINER_STRUCTURAL_RULE_KEYS[key]) {
    return 'nothing in the engine reads a setting of that name';
  }
  return null;
}

function createContainerRecord(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('[createContainerRecord] Invalid input: raw container data must be an object');
  }
  var id = String(raw.id || '').trim().toLowerCase();
  if (!id) {
    throw new Error('[createContainerRecord] ContainerRecord requires a non-empty id');
  }
  if (isStudyBlockTitle(id) || /^course_🎯|^course_exam:/i.test(id)) {
    throw new Error('[createContainerRecord] Invalid container ID derived from study block or raw exam: ' + id);
  }

  var name = String(raw.name || id).trim();
  if (isStudyBlockTitle(name)) {
    throw new Error('[createContainerRecord] Invalid container name derived from study block: ' + name);
  }

  var parentId = (id === 'root') ? null : String(raw.parentId || 'root').trim().toLowerCase();
  var courseFilter = raw.courseFilter ? String(raw.courseFilter).trim().toUpperCase() : null;
  if (courseFilter && (isStudyBlockTitle(courseFilter) || /^Exam\s*:/i.test(courseFilter))) {
    courseFilter = null;
  }

  // `courseFilter` is deliberately uppercase — it is the matching key, and
  // assignEventToContainer()/matchesContainer() compare it case-insensitively
  // against uppercase event text. But it is also what gets printed into calendar
  // event titles as "[COURSE]", so storing only the uppercase form turns
  // '[Prestanda]' into '[PRESTANDA]' the moment a container starts driving
  // detection. courseCode carries the human spelling alongside it: whatever the
  // caller supplied, else recovered for containers that predate the field.
  var courseCode = null;
  if (courseFilter) {
    var supplied = raw.courseCode ? String(raw.courseCode).trim() : '';
    courseCode = supplied || _canonicalCourseSpelling(courseFilter, raw.name);
  }

  // ── The words that decide which events this container takes ─────────────
  //
  // This required an Array, and the New Container form sends one
  // comma-separated STRING (`matchTokens: "gäst, handledning, mikael"`), so
  // every container created through the app stored `matchTokens: []`.
  //
  // An empty token list is not "unscoped" — `safeMatchEventToContainer` reads
  // no tokens as no constraint, so the container matched EVERY event, and
  // being deeper than root it then became the leaf for all of them, merging
  // its rules last and winning. Measured before the fix: a container the user
  // scoped to three words resolved as the leaf container for "Tandläkare" and
  // applied its chunk length to a dentist appointment.
  //
  // `set_course_tokens` accepts "an array or comma-separated string" for the
  // same reason and this is the same acceptance, feeding the same
  // normalisation below (trim, lower-case, strip surrounding `*`). Only commas
  // separate: a seed token may itself contain a space ("digital tentamen").
  var rawMatchTokens = raw.matchTokens;
  if (typeof rawMatchTokens === 'string') rawMatchTokens = rawMatchTokens.split(',');
  var matchTokens = [];
  if (Array.isArray(rawMatchTokens)) {
    for (var i = 0; i < rawMatchTokens.length; i++) {
      var tok = String(rawMatchTokens[i]).trim().toLowerCase().replace(/^\*+|\*+$/g, '');
      if (tok && matchTokens.indexOf(tok) === -1) matchTokens.push(tok);
    }
  }

  // Course detection tokens: lowercase, de-duplicated, canonical form.
  // Accepts both plain strings ('matris') and explicit mode objects
  // ({ t: 'perf', mode: 'sub' }). Plain strings are stored as-is so the common
  // case stays compact in PropertiesService.
  var courseDetectionTokens = [];
  var rawTokens = (raw.rules && Array.isArray(raw.rules.courseDetectionTokens))
    ? raw.rules.courseDetectionTokens : [];
  for (var ct = 0; ct < rawTokens.length; ct++) {
    var entry = rawTokens[ct];
    var entryText, entryMode;
    if (entry && typeof entry === 'object') {
      entryText = String(entry.t == null ? '' : entry.t).trim().toLowerCase();
      entryMode = String(entry.mode || 'word').trim().toLowerCase();
    } else {
      entryText = String(entry == null ? '' : entry).trim().toLowerCase();
      entryMode = 'word';
    }
    if (!entryText) continue;

    var isDup = false;
    for (var dj = 0; dj < courseDetectionTokens.length; dj++) {
      var seen = courseDetectionTokens[dj];
      var seenText = (seen && typeof seen === 'object') ? seen.t : seen;
      if (String(seenText) === entryText) { isDup = true; break; }
    }
    if (isDup) continue;

    courseDetectionTokens.push(entryMode === 'sub' ? { t: entryText, mode: 'sub' } : entryText);
  }

  var priority = (typeof raw.priority === 'number')
    ? raw.priority
    : (id === 'root' ? 0 : (id.startsWith('cat_') ? 10 : (courseFilter ? 15 : 20)));

  // A container carries only what was chosen FOR it. Six values used to be
  // written here instead, and between them they silently defeated both layers
  // above the container:
  //
  //   hasPreread / hasReview — these are how an event KIND says what it gets,
  //     and the type layer is their home. The exam type declares
  //     hasPreread:false, hasReview:false; a lab declares hasReview:false. The
  //     root container is in EVERY chain, so with `hasPreread: true` pinned
  //     here every exam in the system was given a pre-read and a review that
  //     its own type had switched off — and a lab was given reviews. Asking
  //     for a type with "no review", which is exactly what the type editor
  //     exists to express, could not work while this was pinned.
  //
  //   prereadMins / reviewMins / pacingBaseline / pacingMax — the global
  //     defaults, frozen onto every container the day it was created. Because
  //     root is always in the chain, raising "Default pre-read" in the app
  //     changed nothing anywhere: the container's copy won. A setting the user
  //     can move that provably does not move anything is worse than no setting.
  //
  // A rule equal to the global default is dropped rather than stored: it is
  // indistinguishable from never having been set, and treating it as unset is
  // the only way a later change to the global can reach the container. This is
  // also the read path for stored containers, so records written under the old
  // behaviour are corrected as they load instead of needing a migration.
  //
  // The exception is the two `autoWhenUnset` rows, and it is not a special
  // case: for every other knob "unset" resolves to the registry default, so a
  // stored number equal to it is the same value by another route and dropping
  // it costs nothing. A preparation length's unset answer is not 30 or 25 — it
  // is AUTOMATIC, sized from the class and the day, which is why its registry
  // row carries `autoWhenUnset`. So a group whose pre-read was set to 30 had
  // that decision dropped here as "equal to the default" and its events went
  // back to automatic. Measured before the fix: a container's `prereadMins: 30`
  // stored no rule at all, and the group read as never configured.
  //
  // Which names a group CANNOT hold is asked of the one table above, so the
  // record cannot keep a name the resolver does not read.
  var baseRules = {};
  var suppliedRules = raw.rules || {};
  for (var rk in suppliedRules) {
    if (!Object.prototype.hasOwnProperty.call(suppliedRules, rk)) continue;
    if (containerRuleRefusal(rk)) continue;
    var rkSpec = _lookupParam(rk);
    if (rkSpec && !rkSpec.autoWhenUnset && String(suppliedRules[rk]) === String(rkSpec.def)) continue;
    baseRules[rk] = suppliedRules[rk];
  }
  var mergedRules = baseRules;

  // Only store normalized tokens when there are some, so unseeded containers
  // keep their property footprint minimal.
  if (courseDetectionTokens.length > 0) {
    mergedRules.courseDetectionTokens = courseDetectionTokens;
  } else {
    delete mergedRules.courseDetectionTokens;
  }

  return {
    id: id,
    name: name,
    parentId: parentId,
    courseFilter: courseFilter,
    courseCode: courseCode,
    matchTokens: matchTokens,
    priority: priority,
    rules: mergedRules,
    isCustom: (typeof raw.isCustom === 'boolean') ? raw.isCustom : (id !== 'root' && !id.startsWith('cat_')),
    isBuiltin: (typeof raw.isBuiltin === 'boolean') ? raw.isBuiltin : (id === 'root' || id.startsWith('cat_')),
    updatedAt: new Date().toISOString()
  };
}

/* ----------------------------------------------------------------------------
   THE PACE VOCABULARY — one ladder, one set of names, one set of colours.

   "How is this assignment going?" was answered FOUR times in this codebase, and
   the four answers disagreed:

     scheduling_engine.js   pacingStatus <- MAX_CHUNKS_PER_DAY / BASELINE_CHUNKS_PER_DAY
     assignment_state.js    pacingStatus <- literals 2.0 / 4.0
     assignment_state.js    status       <- literals 1.0 / 2.0
     rules.js (here)        default      <- literals 1.0 / 2.0

   The forward-pressure card reads `item.status` FIRST and falls back to
   `item.pacingStatus`, so the COLOUR came from the 1.0/2.0 ladder while the
   sentence printed inside that colour -- `pacingMessage`, built one line earlier
   from the other variable -- came from the 2.0/4.0 ladder. Measured sweep: of 12
   burn rates from 0.5 to 6.0, **10** had at least two ladders disagreeing. A burn
   rate of 3.0 rendered the words "3 chunks left · Crunch Pace" in red under the
   label "High Urgency" while the engine called it `crunch`.

   Two of those ladders are the DEFAULTS of two editable knobs (`baseline_chunks`
   = 2, `max_chunks` = 4), so the card also did not move when the user moved the
   knob: measured, `max_chunks: 8` coloured a burn rate of 5.0 exactly as
   `max_chunks: 4` did. That is the same defect as `POMODORO_BREAK_MIN` -- an
   editable knob and a stale literal answering one question in one execution.

   So there is one ladder, and it reads the knobs. `assignment_state.js` and
   `scheduling_engine.js` both call it, which is what makes it impossible for the
   colour and the sentence to disagree: they are now the same variable.

   The colours are the four the palette already declares (`--sky`, `--amber`,
   `--rose`, `--emerald`), and the tints are DERIVED from them rather than written
   out again -- the card used to paint "on track" with `rgba(16, 185, 129, …)`,
   which is `#10b981`, a green the palette does not contain.
   ---------------------------------------------------------------------------- */
var PACE_DEFAULT_BASELINE_CHUNKS = 2;
var PACE_DEFAULT_MAX_CHUNKS = 4;
var PACE_BG_ALPHA = 0.12;
var PACE_BORDER_ALPHA = 0.3;

var PACE_VOCABULARY = {
  on_track:   { color: '#38bdf8', label: 'On Track',     urgency: 'ON TRACK'  },
  crunch:     { color: '#fbbf24', label: 'Crunch',       urgency: 'CRUNCH'    },
  infeasible: { color: '#fb7185', label: 'High Urgency', urgency: 'OVERLOAD'  },
  completed:  { color: '#34d399', label: 'Completed',    urgency: 'COMPLETED' }
};

/* The one status that is not a pace: a colour for a state this vocabulary does
   not know. It is deliberately NEUTRAL and it NAMES ITSELF, because the old
   client fallback was `|| statusColors.on_track` -- an unrecognised status was
   answered in green with the words "On Track", so a state nobody understood was
   reported as good news. A vocabulary can always gain a member; when it does,
   the screen must say so rather than reassure. */
var PACE_UNKNOWN_COLOR = '#a1a1aa';   /* the palette's --text-muted */

function _hexToRgbTriple(hex) {
  var h = String(hex || '').replace('#', '');
  if (h.length === 3) {
    h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
  }
  if (h.length !== 6) return null;
  var n = parseInt(h, 16);
  if (!isFinite(n)) return null;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function _paceTint(hex, alpha) {
  var t = _hexToRgbTriple(hex);
  if (!t) return hex;
  return 'rgba(' + t[0] + ', ' + t[1] + ', ' + t[2] + ', ' + alpha + ')';
}

/**
 * The resolved pace thresholds. Both are editable knobs, and both carry a
 * fallback equal to the registry row's `def` -- `test_pace_vocabulary.js` asserts
 * that equality, so the fallback is not a second opinion, it is the shipped
 * number declared once in the registry and once here where a bare Node load can
 * still see it.
 */
function _paceKnob(key, policies) {
  var fallback = (key === 'MAX_CHUNKS_PER_DAY') ? PACE_DEFAULT_MAX_CHUNKS : PACE_DEFAULT_BASELINE_CHUNKS;
  if (policies && typeof policies[key] === 'number' && isFinite(policies[key])) return policies[key];
  return resolveBoundaryParam(key, fallback);
}

/**
 * The pace of a task, from its burn rate: the single ladder.
 *
 * @param {number} burnRate chunks per remaining legal day
 * @param {Object=} policies an already-resolved bag, if the caller has one
 * @returns {string} 'on_track' | 'crunch' | 'infeasible'
 */
function paceStatusFor(burnRate, policies) {
  /* `isFinite` here zeroed the one value that matters most. `_computeBurnRates`
     emits Infinity for a task with no legal days left -- a deadline that has
     already passed with work still outstanding -- and `isFinite(Infinity)` is
     false, so this guard turned the most urgent task on the board into
     `rate = 0` and returned 'on_track'. It sorted first, because rankScore
     stayed Infinity, while its card read "Ahead of schedule · Calm Flow".
     NaN is the value actually being defended against, so `isNaN` is the test
     that was meant: Infinity then falls through the ladder below and is
     correctly 'infeasible', and a genuine NaN still becomes 0. */
  var rate = (typeof burnRate === 'number' && !isNaN(burnRate)) ? burnRate : 0;
  var baseline = _paceKnob('BASELINE_CHUNKS_PER_DAY', policies);
  var ceiling = _paceKnob('MAX_CHUNKS_PER_DAY', policies);
  /* A ceiling below the baseline would make `crunch` unreachable rather than
     impossible; the user is allowed to want that, so widen rather than refuse. */
  if (ceiling < baseline) ceiling = baseline;
  if (rate > ceiling) return 'infeasible';
  if (rate > baseline) return 'crunch';
  return 'on_track';
}

/* ── PRIORITY: which of these first ────────────────────────────────────────

   `paceStatusFor` above answers "how is this going". This answers "what do I
   do next", and the two are deliberately different quantities: a task can be
   comfortably on track and still be the one that matters most. The four
   answers this file already had to "how is it going" disagreed with each other
   until they were collapsed into the ladder above; the point of putting this
   here is that the same collapse happens before there are four answers to
   collapse, not after.

   WHY A MULTIPLIER. Both rankers that order work -- `_computeBurnRates` in
   scheduling_engine.js and the urgency pass in module4_converter.js -- score a
   task in a currency of their own: chunks per legal day in one, a ratio of
   demanded to available time in the other. A priority that ADDS a fixed number
   would mean one thing in the first and nothing at all in the second, so the
   same setting would move the flight plan and not the calendar. `workRankScore`
   multiplies instead, which is the one operation that means the same thing in
   both currencies.

   The second of those two rankers is gone -- module4_converter.js was retired
   2026-09-21 -- so the engine is now the only caller, at the single site where
   it orders tasks (`scheduling_engine.js`, `workRankScore(effectiveBurnRate, task)`).
   The multiplier stays. An operator chosen because it was invariant across two
   currencies is not wrong when applied in one, and what the setting means on
   screen does not change with the number of readers it has.

   WHY IT IS BOUNDED. Rank 1 doubles. That is enough to lift a task over another
   whose deadline is up to twice as tight, which is what makes the setting
   visibly move a week's plan, and not enough to lift it over an emergency: a
   task due tomorrow carries a burn rate several times its neighbour's, and no
   rank reaches that. Priority reorders the neighbourhood; it does not overrule
   the deadline. */

/** One divided by the rank: rank 1 doubles, rank 2 is half of that, and so on. */
var WORK_RANK_STEP = 1;

/** The multiplier a rank contributes. Anything unusable -- blank, zero, text --
 *  is "no rank", which multiplies by one and leaves the deadline deciding. */
function _workRankWeight(rank) {
  var r = Number(rank);
  if (!isFinite(r) || r < 1) return 1;
  if (r > 9) r = 9;
  return 1 + (WORK_RANK_STEP / r);
}

/**
 * The rank in force for one piece of work, or null when nothing declares one.
 *
 * Two answers are possible and they are asked in order of how much they know.
 * The title is classified by the same table the ingest gate consults, so a
 * record made before this setting existed resolves exactly as a new one does.
 * The record's own `kind` is the coarser, always-present answer underneath it:
 * every task record carries 'exam' or 'assignment', so an item whose title no
 * longer identifies it -- the ingest strips the [DEADLINE] tag it matched on --
 * still finds its kind's rank rather than silently falling to no rank at all.
 *
 * The fallback asks whether ANYTHING DECLARED A RANK, not whether the
 * classifier was confused. The classifier is never confused: an unidentifiable
 * title falls through to the unclassified default, which is a real type and a
 * user setting (`unclassifiedPolicyReport` records a cascade whose last step is
 * `types.order[0]`, so the answer can be any type in the table). Asking
 * "is this 'other'" therefore answered no for a hand-in titled "Uppgift 3",
 * whose resolved type is the starter `lecture` -- which declares no rank, so a
 * real item fell out of the user's own ordering while every check on this
 * function still passed.
 *
 * Nothing is read off the record. A default copied onto each item at creation
 * would freeze the setting: the user would change the rank and their existing
 * work would not move, which is the failure this app keeps producing.
 *
 * @param {Object} task a task record, or a converter assignment record
 * @returns {?number} the rank, or null
 */
function workRankFor(task) {
  if (!task) return null;

  /* A task may declare its own rank, and it outranks everything below because
     it is the only answer that knows what this particular piece of work is.
     Catch-up debt uses it: `debtTasksForEngine` carries the rank the user gave
     each kind of debt, so the order that used to be the debt loop's iteration
     order is now the number this ranker sorts by -- one ordering, applied by
     the one allocator, instead of a second loop that had its own. */
  if (typeof task.workRank === 'number' && isFinite(task.workRank)) return task.workRank;

  var cat = null;
  if (typeof classifyAcademicEvent === 'function' && task.title) {
    cat = classifyAcademicEvent(String(task.title));
  }
  if (cat && typeof cat.workRank === 'number' && isFinite(cat.workRank)) return cat.workRank;

  var byId = (typeof getEventTypes === 'function') ? getEventTypes().byId : null;
  if (!byId) return null;
  if (task.kind === 'exam') cat = byId['exam'];
  else if (task.kind === 'assignment') cat = byId['handin'];
  else return null;
  return (cat && typeof cat.workRank === 'number' && isFinite(cat.workRank)) ? cat.workRank : null;
}

/**
 * A ranker's own score for a task, with priority applied.
 *
 * @param {number} base the ranker's currency -- chunks/day, or an urgency ratio
 * @param {Object} task the task the score belongs to
 * @returns {number} the score to ORDER by. Never the score to REPORT: the
 *   deadline's own answer stays what the card shows.
 */
function workRankScore(base, task) {
  return base * _workRankWeight(workRankFor(task));
}

/**
 * The presentation for a status: colour, tints, and the two label registers.
 * `known: false` is returned for a status this vocabulary does not carry, and the
 * label names the status so the screen cannot silently absorb it.
 */
function paceStyle(status) {
  var v = PACE_VOCABULARY[status];
  if (!v) {
    return {
      color: PACE_UNKNOWN_COLOR,
      bg: _paceTint(PACE_UNKNOWN_COLOR, PACE_BG_ALPHA),
      border: _paceTint(PACE_UNKNOWN_COLOR, PACE_BORDER_ALPHA * 0.8),
      label: 'Unrecognised pace (' + status + ')',
      urgency: 'UNRECOGNISED',
      known: false
    };
  }
  return {
    color: v.color,
    bg: _paceTint(v.color, PACE_BG_ALPHA),
    border: _paceTint(v.color, PACE_BORDER_ALPHA),
    label: v.label,
    urgency: v.urgency,
    known: true
  };
}

/**
 * Canonical FlightPlanItem Factory / Builder
 * Enforces status invariant (never undefined), normalized courses, and visual badges.
 *
 * The status invariant is now `paceStatusFor`, so the item cannot carry a pace
 * the engine would not have derived, and `statusColor`/`statusBg`/`statusBorder`/
 * `statusLabel` come from `paceStyle`, so the client has no table of its own to
 * disagree with. It used to keep one: `rules.js` said `on_track` was sky
 * (#38bdf8) and `webapp.html` said emerald (#34d399), and the client never read
 * the `statusColor` the item was already carrying.
 */
function createFlightPlanItem(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('[createFlightPlanItem] Invalid input: raw flight plan data must be an object');
  }
  var taskId = String(raw.taskId || raw.id || 'unknown');
  var rawTitle = String(raw.title || 'Task');
  var course = resolveDomainCourse(raw.course, rawTitle);
  var title = cleanEventTitle(rawTitle, course);

  var burnRate = (typeof raw.burnRate === 'number' && !isNaN(raw.burnRate)) ? raw.burnRate : 0.0;
  var status = raw.status;
  if (!status || status === 'undefined') {
    status = paceStatusFor(burnRate);
  }
  var pace = paceStyle(status);

  return {
    taskId: taskId,
    course: course,
    title: title,
    burnRate: Number(burnRate.toFixed(2)),
    status: status,
    statusColor: pace.color,
    statusBg: pace.bg,
    statusBorder: pace.border,
    statusLabel: pace.label,
    urgencyLabel: pace.urgency,
    isCompleted: (status === 'completed'),
    remainingChunks: Math.max(0, Number(raw.remainingChunks) || 0),
    remainingHours: Math.max(0, Number(raw.remainingHours) || 0),
    daysLeft: Math.max(0, Number(raw.daysLeft) || 0),
    dueDateFormatted: raw.dueDateFormatted || ''
  };
}

/* ----------------------------------------------------------
   UNIFIED FATIGUE PROFILES (OOP-style single source of truth)
   - blockMultiplier: scales individual block duration (Module 2)
   - dailyCapHours:   caps total study hours per day (Module 4/5)
   - cognitiveFilter: determines allowed task types at this energy level
   ---------------------------------------------------------- */
var FATIGUE_PROFILES = {
  1: { label: "Very Low",  blockMultiplier: 0.5, dailyCapHours: 2.5, cognitiveFilter: "low" },
  2: { label: "Low",       blockMultiplier: 0.5, dailyCapHours: 3.5, cognitiveFilter: "low" },
  3: { label: "Normal",    blockMultiplier: 1.0, dailyCapHours: 5.0, cognitiveFilter: "all" },
  4: { label: "High",      blockMultiplier: 1.1, dailyCapHours: 5.5, cognitiveFilter: "all" },
  5: { label: "Very High", blockMultiplier: 1.1, dailyCapHours: 6.0, cognitiveFilter: "all" }
};

var DEFAULT_FATIGUE = 3;

// Backward-compatible accessor: block-duration multiplier table (used by Module 2)
var FATIGUE_MULTIPLIERS = (function() {
  var m = {};
  for (var k in FATIGUE_PROFILES) m[k] = FATIGUE_PROFILES[k].blockMultiplier;
  return m;
})();

/**
 * The energy profile for a level, with the daily hour cap read the way the user
 * set it rather than the way it was compiled in.
 *
 * `dailyCapHours` is load-bearing and has two readers that MUST agree: Module 4
 * (via getFatigueDailyCapHours, ending in `Math.min(remainingCapFromFatigue,
 * physicalFreeMin)`) and the daily card Module 2 prints for the user ("⚡
 * Capacity: 5h max (Normal Load)"). They used to reach it two different ways —
 * the accessor and `profile.dailyCapHours` off this function — over one mutable
 * table that only the settings ingest ever wrote. In a fresh execution the
 * ingest has not run, so a saved cap was invisible to both.
 *
 * Resolving here rather than at the ingest makes this the single path: the
 * accessor, the card, and `isFatigueInfeasible` all come through this function,
 * so they cannot disagree, and the answer no longer depends on whether
 * something else happened to have called getSystemPolicies() first. The
 * fallback is the compiled literal above — the only place the shipped number
 * appears — so an untouched install reads exactly as before.
 *
 * The copy is made only when the user has actually changed something. Passing
 * the table through untouched otherwise keeps this off the allocation path in
 * the day loop and leaves the compiled objects as the shipped record.
 *
 * NOTHING is written back into `base`. A line doing exactly that stood inside
 * the body below — `base.dailyCapHours = cap;` — and it was the mirror this
 * function was rewritten to remove, surviving as one statement. It made the
 * compiled table mutable state, and because it ran BEFORE the comparison it made
 * that comparison always true, so the copy branch was unreachable and the
 * function returned the shipped object whatever the user had saved. Both halves
 * of the paragraph above were false with it in place.
 *
 * The body is kept exactly four statements long, and the two `scratch/` files
 * that stage this claim anchor on those four lines verbatim — a comment placed
 * between them silently turns their stagings into SKIPs, which is how the line
 * above survived unnoticed in the first place.
 */
function getFatigueProfile(score) {
  var level = FATIGUE_PROFILES[score] ? score : DEFAULT_FATIGUE;
  var base = FATIGUE_PROFILES[level];
  var cap = resolveBoundaryParam('FATIGUE_CAP_HOURS_' + level, base.dailyCapHours);
  if (cap === base.dailyCapHours) return base;
  return { label: base.label, blockMultiplier: base.blockMultiplier,
           dailyCapHours: cap, cognitiveFilter: base.cognitiveFilter };
}

function getFatigueBlockMultiplier(score) {
  return getFatigueProfile(score).blockMultiplier;
}

function getFatigueDailyCapHours(score) {
  return getFatigueProfile(score).dailyCapHours;
}

function getFatigueCognitiveFilter(score) {
  return getFatigueProfile(score).cognitiveFilter;
}

function isFatigueInfeasible(score, plannedHours) {
  var cap = getFatigueDailyCapHours(score);
  return plannedHours > cap;
}

/* ── THE PACE: HOW MUCH A DAY HOLDS, ON EVERY DAY (Q103, 2026-10-09) ─────────────────────────────────────────────────
   The student: "I want to use push day because all day is unsustainable for me but it is broken, fix it and all the
   other days as well". Measured on the 2026-10-09 snapshot: Light, Standard and Push all planned 3 h 20 min a day,
   because "Maximum chunks per day" (4 blocks) capped every pace below its own hours (3.5 / 5 / 6 h), so Push changed
   nothing; and a pace reached only TODAY (the engine's todayCapMin: "a statement about today") while the app's pill
   showed it on every day, so tomorrow was planned as no pace at all under a pill that said Push.
   Now a pace IS the day's limit on every day until the student picks another, in the planner's whole blocks:
     Standard  "Study hours on a Standard day", never past "Maximum chunks per day" (the usual day and the burnout
               guard: 2-3 blocks normally, 4 at most in a crunch, as before);
     Light     "Study hours on a Light day", always at least one block less than a Standard day (it was the same);
     Push      "Study hours on a Push day", PAST the maximum: the student's own lever for longer days short of All-in;
               every Push day is planned full, and its evening is open to "Absolute latest end".
   Rest is today only (the PAUSE: record, reversible.js): the pace comes back tomorrow. All-in lifts every limit as
   before (buildPlannerPolicyBag). One reader for the planner's bag, the cockpit (the pill and the menu's hours) and
   Settings. */
var PACE_LEVELS = { light: 2, standard: 3, push: 5 };

function paceModeOfLevel(level) {
  level = Number(level);
  if (level >= 5) return 'push';
  if (level === 2) return 'light';
  return 'standard';   // 3, 4 (no menu entry of its own) and anything unreadable
}

/** The pace the student chose and what a day holds at each pace, in whole blocks of the usual chunk:
    { mode, level, hours, chunkMin, limitChunks, limitMin, restToday, byMode: { light|standard|push: {level, hours,
    limitChunks, limitMin} } }. `policies` (optional) supplies CHUNK_DURATION_MIN. */
function resolvePlanPace(policies) {
  var stored = NaN;
  try { stored = parseInt(PropertiesService.getScriptProperties().getProperty('FATIGUE_SCORE'), 10); } catch (e) {}
  // a Rest picked before Q103 stored level 1, which was about that day only: later days read Standard
  var mode = (stored >= 2 && stored <= 5) ? paceModeOfLevel(stored) : 'standard';
  var chunkMin = Number(policies && policies.CHUNK_DURATION_MIN);
  if (!(chunkMin > 0)) chunkMin = Number(resolveBoundaryParam('CHUNK_DURATION_MIN', 50)) || 50;
  // the STORED maximum (the bag's own MAX_CHUNKS_PER_DAY is this function's answer once the pace is applied)
  var maxChunks = Math.max(1, Math.floor(Number(resolveBoundaryParam('MAX_CHUNKS_PER_DAY', 4)) || 4));
  var own = function (level) { return Math.max(1, Math.floor(getFatigueDailyCapHours(level) * 60 / chunkMin + 1e-9)); };
  var blocks = { standard: Math.min(own(PACE_LEVELS.standard), maxChunks) };
  blocks.light = Math.max(1, Math.min(own(PACE_LEVELS.light), blocks.standard - 1));
  blocks.push = Math.max(own(PACE_LEVELS.push), blocks.standard);
  var byMode = {};
  Object.keys(PACE_LEVELS).forEach(function (m) {
    byMode[m] = { level: PACE_LEVELS[m], hours: getFatigueDailyCapHours(PACE_LEVELS[m]), limitChunks: blocks[m], limitMin: blocks[m] * chunkMin };
  });
  var cur = byMode[mode];
  return { mode: mode, level: cur.level, hours: cur.hours, chunkMin: chunkMin, limitChunks: cur.limitChunks,
    limitMin: cur.limitMin, restToday: (typeof isPausedToday === 'function') ? isPausedToday() : false, byMode: byMode };
}

/* ----------------------------------------------------------
   THE ENERGY-LEVEL GUIDE — one renderer, four consumers
   ----------------------------------------------------------
   The cap and the multiplier below are read by the engine through
   getFatigueDailyCapHours / getFatigueBlockMultiplier, and FATIGUE_CAP_HOURS_1..5
   are tier:'primary' rows the settings screen invites the user to change. The
   user-visible TEXT quoting them was typed out by hand in eleven places across
   four files -- the daily card's footer (three copies), its one-line summary
   (two), the energy dropdown in module6_triggers.js (five rows) and the system
   manual in Module7_dashboard.js (one line). Set "Study hours at Normal energy"
   to 8.0 and the engine applied 8.0 while all three screens said 5.0h.

   The band line was wrong before anyone changed a setting, too: it printed
   LEVEL 1's cap (2.5h) as the whole 1-2 band's, so a user at energy 2 was told
   2.5h while the engine gave them 3.5h. Deriving the text makes that class of
   drift impossible rather than fixing the one instance of it. */
var FATIGUE_BANDS = [
  { name: 'Low Energy',       short: 'Low',    levels: [1, 2] },
  { name: 'Normal / Default', short: 'Normal', levels: [3] },
  { name: 'High Energy',      short: 'High',   levels: [4, 5] }
];

/* One decimal where that is lossless (5 -> "5.0h", matching the shipped text),
   the exact value where it is not (2.25 -> "2.25h"). Rounding a cap the user
   typed to a number they did not type would be the same lie in a smaller size. */
function _energyNumText(v, suffix) {
  var n = Math.round(Number(v) * 100) / 100;
  return ((n % 1 === 0) ? n.toFixed(1) : String(n)) + suffix;
}

function _energyHoursText(h) { return _energyNumText(h, 'h'); }
function _energyMultText(m)  { return _energyNumText(m, 'x'); }

/* "0.5x" when every member of the span agrees, "0.5x-1.0x" when they do not.
   The range form is what stops a band line from speaking for only its first
   member, which is exactly the bug this replaced. */
function _energySpanText(values, fmt) {
  var lo = Math.min.apply(null, values);
  var hi = Math.max.apply(null, values);
  return (lo === hi) ? fmt(lo) : (fmt(lo) + '\u2013' + fmt(hi));
}

function _energyLevelSpan(levels) {
  return (levels.length === 1) ? String(levels[0])
                               : (levels[0] + '\u2013' + levels[levels.length - 1]);
}

function getEnergyLevelFacts(level) {
  var base = FATIGUE_PROFILES[level] || FATIGUE_PROFILES[DEFAULT_FATIGUE];
  return {
    level: level,
    label: base.label,
    capHours: getFatigueDailyCapHours(level),
    multiplier: getFatigueBlockMultiplier(level)
  };
}

/**
 * Every user-visible statement about the five energy levels, derived from the
 * registry rather than typed. Four consumers, one source:
 *
 *   guide    the three band lines for the daily card's footer
 *   summary  the card's one-line "1-2 Low | 3 Normal | 4-5 High"
 *   menu     the five { value, label } options for the energy dropdown
 *   range    "2.5h to 6.0h", the overall span, for prose
 *
 * The band spans are padded to a common width so the footer still lines up;
 * the padding is computed from the spans, not typed as spaces.
 */
function describeEnergyLevels() {
  var levels = [];
  for (var i = 1; i <= 5; i++) levels.push(getEnergyLevelFacts(i));

  var spans = FATIGUE_BANDS.map(function(band) { return _energyLevelSpan(band.levels); });
  var width = 0;
  for (var w = 0; w < spans.length; w++) width = Math.max(width, spans[w].length);

  var guide = FATIGUE_BANDS.map(function(band, idx) {
    var facts = band.levels.map(getEnergyLevelFacts);
    var pad = spans[idx];
    while (pad.length < width) pad += ' ';
    return '\u2022 ' + pad + ' = ' + band.name + ' (' +
      _energySpanText(facts.map(function(f) { return f.multiplier; }), _energyMultText) +
      ' duration, ' +
      _energySpanText(facts.map(function(f) { return f.capHours; }), _energyHoursText) +
      ' daily cap)';
  });

  var summary = FATIGUE_BANDS.map(function(band, idx) {
    return spans[idx] + ' ' + band.short;
  }).join(' | ');

  var menu = levels.map(function(f) {
    return { value: String(f.level),
             label: f.level + ' - ' + f.label +
                    ' (' + _energyHoursText(f.capHours) + ' cap, ' +
                    _energyMultText(f.multiplier) + ' duration)' };
  });

  var caps = levels.map(function(f) { return f.capHours; });
  return {
    levels: levels,
    guide: guide,
    summary: summary,
    menu: menu,
    range: _energyHoursText(Math.min.apply(null, caps)) + ' to ' +
           _energyHoursText(Math.max.apply(null, caps))
  };
}

/* ----------------------------------------------------------
   SCHEDULING CONSTRAINTS
   ---------------------------------------------------------- */
var LOCK_WINDOW_MS = 2 * 3600000; // 2 hours — blocks within this window are frozen
var DAYTIME_START_HOUR = 8;        // 08:00 (weekday earliest slot)
var WEEKEND_START_HOUR = 12;       // 12:00 (weekend sleep protection)
var DAYTIME_END_HOUR = 17;         // 17:00 (preferred end)
var EVENING_END_HOUR = 22;         // 22:00 (absolute latest, only under triage pressure)
var SLEEP_START_HOUR = 23;         // 23:00 (never schedule past this)
var SLEEP_END_HOUR = 7;            // 07:00 (never schedule before this)
var EVENING_TRIAGE_START_HOUR = 21; // 21:00 - default for the EVENING_TRIAGE_START_HOUR registry row
var MAX_CATCHUP_BLOCKS_PER_DAY = 2; // 2 catch-up blocks per day - default for the MAX_CATCHUP_BLOCKS_PER_DAY row
/* EVENING_TRIAGE_END_HOUR stood here as the second half of the evening window,
   and it was a second NAME for a ceiling that already had one: EVENING_END_HOUR
   (22:00, store `evening_triage_cap`, "A hard ceiling on any block, including
   triage catch-up"). Both said 22, both described the same hour, and nothing
   read either of them -- so which one was in force was unknowable and the
   window's live end was the absence of a check. The name is retired rather than
   kept in step by hand. The window is [EVENING_TRIAGE_START_HOUR,
   EVENING_END_HOUR), and both halves are now registry rows. */
var MIN_VIABLE_CHUNK_MIN = 40;      // 40 min — absolute lower bound for compressed focus sessions
var MIN_USABLE_CHUNK_MIN = 40;      // 40 min — minimum usable whitespace or remaining budget for conversion
var DEBOUNCE_STUCK_WINDOW_MS = 5 * 60 * 1000; // 5 min debounce window for rapid mobile stuck taps
var SETTLING_WINDOW_MS = 60000; // 60s settling window for Handledning / stuck triggers
var POMODORO_WORK_MIN = 50;     // Authoritative 50-minute focus chunk duration

/* The most copies of one declared satellite a single teaching event may
   carry. A ceiling on a typo, not a ration: a satellite is bounded work,
   and four pre-reads is already a full day for one lecture. Read from
   module2_generator.js through the same `typeof` bridge
   MIN_VIABLE_CHUNK_MIN uses, so this file is the number's only home. */
var SATELLITE_MAX_COPIES = 4;

/* ============================================================
   THE PARAMETER REGISTRY — one declaration per tunable
   ============================================================
   Every knob this system has used to live in four places that could
   drift apart:

     1. GLOBAL_DEFAULTS              the in-code default value
     2. GLOBAL_POLICY_SCHEMA_KEYS    the names settings are allowed to write
     3. getSystemPolicies()          20 hand-written if-statements mapping
                                     snake_case storage keys onto the
                                     UPPER_SNAKE constant names
     4. module6_triggers.js / webapp.html — two more copies of list (2)

   Adding one knob meant editing all four, and forgetting one silently
   dropped the setting on the floor. That is why so many values stayed
   hardcoded: unmasking one was expensive enough that nobody did it.

   Now there is one table. GLOBAL_DEFAULTS and GLOBAL_POLICY_SCHEMA_KEYS are
   derived from it and getSystemPolicies() is a loop over it, so a knob is a
   single row — and because resolvePolicy() merges every rule key it finds
   while walking the container chain, that row is immediately settable
   globally, overridable per container, per course, and per event.

   Spec fields
     key      constant name written onto the resolved policy object
     store    SYSTEM_POLICIES key; null = code-only, not user-settable
     type     'int' | 'number' | 'bool' | 'hour' | 'clock'
     def      default value; for 'clock' an 'HH:MM' string
     group    settings-UI grouping (mirrors POLICY_SECTIONS in webapp.html)
     label    human label
     unit     optional suffix shown in the UI
     min/max  optional UI bounds; also the range the cascade enforces
     zeroOk   the cascade treats a numeric 0 as "unset" unless this is set —
              for rows where 0 is a real, safe intent (no break, no taper,
              withhold nothing). Without it, 0 is refused with a reason.
     zeroRefused  the opposite declaration, for a row that allows 0 in min/max
              but must not accept it: a 0 pre-read is a zero-length calendar
              event, and a 0 ceiling plans nothing. Every row with min:0
              declares exactly one of these two, so min:0 never silently
              contradicts what the validator will accept (enforced by
              test_exam_wave_tuning.js section 5).
     fields   for 'clock': the [HOUR, MIN] pair written into the policy
     priorKey for course priors: the COURSE_PRIORS entry kept in sync
     alias    other names this same knob is known by on container rules
   ============================================================ */

function _coerceBool(raw, def) {
  if (raw === undefined || raw === null || raw === '') return def;
  if (typeof raw === 'boolean') return raw;
  var s = String(raw).trim().toLowerCase();
  if (s === 'true'  || s === '1' || s === 'yes' || s === 'on')  return true;
  if (s === 'false' || s === '0' || s === 'no'  || s === 'off') return false;
  return def;
}

function _coerceNumber(raw, def) {
  if (raw === undefined || raw === null || raw === '') return def;
  var n = Number(raw);
  return isNaN(n) ? def : n;
}

/** Accepts a bare hour (14) or a clock string ("14:00"); keeps the hour. */
function _coerceHour(raw, def) {
  if (raw === undefined || raw === null || raw === '') return def;
  if (typeof raw === 'string' && raw.indexOf(':') !== -1) {
    var _hp = raw.split(':');
    var h = parseInt(_hp[0], 10);
    /* The minutes are NOT decoration: `_paramControl` gives an 'hour' row a
       `<input type="time">`, so the picker offers them and the door stores
       them. Dropping them here is what made "Weekday day starts = 09:30"
       save, echo back as Custom, and then be computed with as 09:00. */
    var _hm = parseInt(_hp[1], 10);
    if (isNaN(_hm)) _hm = 0;
    return isNaN(h) ? def : h + (_hm / 60);
  }
  var n = Number(raw);
  return isNaN(n) ? def : Math.round(n);
}

/** Accepts "23:20" or a fractional hour (23.33) and returns {h, m}. */
function _coerceClock(raw, def) {
  if (raw === undefined || raw === null || raw === '') return _coerceClock(def, { h: 0, m: 0 });
  var m = String(raw).trim().match(/^(\d{1,2})\s*:\s*(\d{1,2})$/);
  if (m) {
    var h = parseInt(m[1], 10);
    var mi = parseInt(m[2], 10);
    if (!isNaN(h) && !isNaN(mi)) return { h: h, m: mi };
  }
  var n = Number(raw);
  if (!isNaN(n) && String(raw).trim() !== '') {
    var whole = Math.floor(n);
    return { h: whole, m: Math.round((n - whole) * 60) };
  }
  return _coerceClock(def, { h: 0, m: 0 });
}

/**
 * Write one parameter into a policy object, coercing from its stored form.
 * `raw === undefined` means "no stored value" and yields the default.
 */
function _applyParam(target, spec, raw) {
  // The default must go through the same coercion as a stored value: 'hour'
  // and 'clock' defaults are written as "HH:MM" strings, and letting those
  // through uncoerced would put a string where every consumer expects a number.
  var val = (raw === undefined || raw === null || raw === '') ? spec.def : raw;

  /* A stored time outside a clock ("99:99", "25:00") takes the default, like an out-of-range number below. It
     used to reach the engine verbatim (_coerceClock guards no range): 99:99 became 6,039 minutes past midnight.
     The health scan reports the replacement (policy_rejected), so it is not silent (P4-4). */
  if ((spec.type === 'clock' || spec.type === 'hour') && val !== spec.def && typeof _validatePolicyValue === 'function'
      && spec.store && !_validatePolicyValue(spec.store, val).ok) {
    val = spec.def;
  }

  if (spec.type === 'bool') {
    target[spec.key] = _coerceBool(val, spec.def);
    return;
  }
  if (spec.type === 'clock') {
    var t = _coerceClock(val, spec.def);
    target[spec.fields[0]] = t.h;
    target[spec.fields[1]] = t.m;
    return;
  }
  if (spec.type === 'hour') {
    target[spec.key] = _coerceHour(val, spec.def);
    return;
  }

  // A stored number outside the range the registry declares is rejected rather
  // than honoured. This is the SAME contract _coerceParamValue applies to
  // container rules — previously the global settings path range-checked
  // nothing, so `default_chunk_duration: 9999` was ingested verbatim while the
  // identical rule on a course container was refused. Two answers to one
  // question is how a system stops being trustworthy.
  var c = _coerceParamValue(spec, val);
  if (c.ok) { target[spec.key] = c.value; }
  else { target[spec.key] = spec.def; }

  // Course priors live in two shapes for legacy reasons: the flat
  // PRIOR_*_HOURS policy key and COURSE_PRIORS[k].priorHours, which the
  // scheduler reads directly. Keep both in step so a settings write reaches
  // whichever one the caller happens to consult.
  if (spec.priorKey && typeof COURSE_PRIORS !== 'undefined' && COURSE_PRIORS && COURSE_PRIORS[spec.priorKey]) {
    COURSE_PRIORS[spec.priorKey].priorHours = target[spec.key];
  }

  // FATIGUE_CAP_HOURS_1..5 deliberately have NO mirror here, unlike the course
  // priors above. The obvious implementation — copy the value into
  // FATIGUE_PROFILES[level].dailyCapHours, which is where the engine used to
  // read it — was written first and measured wrong, and the measurement is the
  // reason this is a comment instead of three lines of code:
  //
  //   a saved 4.5h at level 1, in a fresh execution, still read as 2.5.
  //
  // Apps Script gives every execution a new global scope, so FATIGUE_PROFILES
  // starts at its compiled-in literal and the mirror has not run yet when a
  // reader asks. The mirror only ever had an effect in a process that happened
  // to ingest first — which the settings screen does and the scheduler need not.
  // Worse, it made the compiled table mutable state: a mirrored value became the
  // fallback that a later reset would fall back TO, so a number the user had
  // withdrawn could survive as the "default". Both of those are the defect this
  // whole file is about, so the value gets one resolving path instead —
  // `getFatigueProfile` consults the policy bag directly, and the compiled table
  // stays what it says it is: the shipped number.
}

var PARAM_REGISTRY = [
  // ── Boundaries: the shape of the day ────────────────────────────────────
  { key:'SLEEP_START',       store:'sleep_start',       type:'clock', def:'23:20', group:'boundaries', tier:'primary', label:'Sleep starts',   fields:['SLEEP_START_HOUR','SLEEP_START_MIN'],
    note:'The start of the sacred window. No study, catch-up or review block is ever scheduled at or after this time.' },
  { key:'SLEEP_END',         store:'sleep_end',         type:'clock', def:'07:20', group:'boundaries', tier:'primary', label:'Wake up',        fields:['SLEEP_END_HOUR','SLEEP_END_MIN'],
    note:'The end of the sacred window. Nothing is scheduled before this — the engine treats the gap as immovable.' },
  { key:'SLEEP_WINDOW_MAX_HOURS', store:'sleep_window_max_hours', type:'int', def:14, group:'boundaries', tier:'advanced', label:'Longest sleep window', unit:'h', min:4, max:24,
    note:'A sanity ceiling on the two times above. The engine reads a sleep start later than its end as wrapping past midnight, which is right for 23:20–07:20 — so 08:00–07:20 looked like a valid window while actually claiming 23 hours of sleep. A window longer than this is refused as a likely AM/PM mix-up rather than saved and acted on.' },
  { key:'DAYTIME_START_HOUR',store:'daytime_start',     type:'hour',  def:'08:00', group:'boundaries', tier:'primary', label:'Weekday day starts',
    note:'When a normal weekday is considered available. Earlier calendar gaps are ignored, not filled.' },
  { key:'DAYTIME_END_HOUR',  store:'daytime_end',       type:'hour',  def:'17:00', group:'boundaries', tier:'primary', label:'Preferred day ends',
    note:'The end of the preferred working day. Whitespace after this is only used under pressure.' },
  { key:'WEEKEND_START_HOUR',store:'weekend_start',     type:'hour',  def:'12:00', group:'boundaries', tier:'advanced', label:'Weekend starts',
    note:'Weekend mornings before this are protected — the engine will not schedule study into them.' },
  { key:'EVENING_END_HOUR',  store:'evening_triage_cap',type:'hour',  def:'22:00', group:'boundaries', tier:'advanced', label:'Absolute latest end',
    note:'A hard ceiling on any block, including triage catch-up. Nothing is ever placed later than this.' },
  { key:'EVENING_TRIAGE_START_HOUR', store:'evening_triage_start', type:'hour', def:'21:00', group:'boundaries', tier:'advanced', label:'Evening window starts',
    note:'When triage may start reaching into the evening. Capacity from this hour on counts as recoverable for an urgent task, and the hour it may reach to is "Absolute latest end" just above -- the two together are the window.' },

  // ── Focus rhythm: the Pomodoro shape ────────────────────────────────────
  // ── The two knobs a course may set for its own rhythm ───────────────────
  //
  // Both rows already carried a note promising this: "A course may override it
  // — that is the whole point of the per-course rhythm controls", and "raise it
  // for a heavier course". The promise was false. `container` gates
  // buildContainerFieldView, and only the two pacing rows were marked, so the
  // group creator offered a course its daily chunk COUNT and never its chunk
  // LENGTH or its break — while the engine had supported both since the
  // container cascade was written (`_mergeContainerRules` maps
  // `breakDurationMin` and `chunkDurationMin` onto BREAK_DURATION_MIN and
  // CHUNK_DURATION_MIN, and test_per_course_rhythm.js drives that end to end).
  // A working engine feature the user cannot reach is the same defect as a
  // control that changes nothing; it just fails on the other side.
  { key:'CHUNK_DURATION_MIN',   store:'default_chunk_duration', type:'int',  def:50, group:'rhythm', tier:'primary', label:'Focus chunk',           unit:'min', min:15, max:180, control:'chips', options:[25,45,50,90], alias:['chunkDurationMin'], container:true,
    note:'How long one study block lasts. Every task is divided into chunks of this size, so it sets the granularity of the whole plan. A course may override it — that is the whole point of the per-course rhythm controls.' },
  /* FX6 (D-21): chunk lengths per piece of work, chosen by the planner, an AI plan or the student, inside these bounds. */
  { key:'CHUNK_SIZING', store:'chunk_sizing', type:'enum', options:['planner','fixed'], def:'planner', group:'rhythm', tier:'primary', label:'Chunk length for new work',
    note:'"planner": work you add gets a chunk length that fits its size (heavier work, longer chunks: up to 3 h of work keeps the focus chunk, up to 8 h gets 1.5 times it, more gets 1.8 times it), within the shortest and longest chunk below. "fixed": every piece of work uses the focus chunk. You can always set one piece of work\'s chunk length yourself in Work, and a pasted AI plan can set it too.' },
  { key:'CHUNK_MIN_BOUND', store:'chunk_min_bound', type:'int', def:25, group:'rhythm', tier:'advanced', label:'Shortest chunk', unit:'min', min:15, max:120,
    note:'No piece of work is ever given chunks shorter than this, whoever chooses its length (the planner, an AI plan or you).' },
  { key:'CHUNK_MAX_BOUND', store:'chunk_max_bound', type:'int', def:90, group:'rhythm', tier:'advanced', label:'Longest chunk', unit:'min', min:25, max:180,
    note:'No piece of work is ever given chunks longer than this. A longer chunk also counts for more of the day\'s study limit, so long chunks never mean more hours in a day.' },
  { key:'BREAK_DURATION_MIN',   store:'default_break_duration', type:'int',  def:5,  group:'rhythm', tier:'primary', label:'Break between chunks',  unit:'min', min:0,  max:60, zeroOk:true, alias:['breakDurationMin'], container:true,
    note:'The gap left between two consecutive study blocks. Set 0 for back-to-back; raise it for a heavier course.' },
  { key:'TRAVEL_BUFFER_MIN',    store:'default_travel_buffer',  type:'int',  def:15, group:'rhythm', tier:'primary', label:'Travel buffer',         unit:'min', min:0,  max:60, zeroOk:true, alias:['travelBufferMin'],
    note:'Time kept free on both sides of a calendar event (a lecture, an appointment), so a study block is never placed flush against it. Per course where the course sets it. After teaching, the larger of this and the post-lecture buffer applies.' },
  // The gap a pre-read leaves before the lecture it prepares for. The
  // Inspector has offered this since it was written — "⏳ Lead Buffer Before
  // Lecture", 0/15/30, default 15 — and the placer computed the same gap from
  // `EVENT_RULES.ACADEMIC.preBufferMin`, also 15. The two agreed by
  // coincidence, which is why nobody noticed that changing the control moved
  // nothing. `computeChainGapMin` now reads this knob, so the number in the
  // control and the number the placer uses are the same number.
  { key:'LEAD_BUFFER_MIN',      store:'default_lead_buffer',    type:'int',  def:15, group:'rhythm', tier:'advanced', label:'Lead buffer before a lecture', unit:'min', min:0, max:60, zeroOk:true, alias:['leadBufferMin'],
    note:'How long before a lecture its pre-read finishes. Raise it for a course where you need to arrive already prepared; set 0 to have the pre-read run right up to the start.' },
  // ── The gap after teaching: a control that had no setting ───────────────
  // MEASURED, and reproduced by `scratch/_probe_post_buffer_setting.js`
  // (kept): the Inspector's "🌙 Post-Lecture Buffer" chip carries
  // `scopeKey: 'postBufferMin'`, and `containerRuleRefusal('postBufferMin')`
  // answered "nothing in the engine reads a setting of that name" at EVERY
  // tier that stores rules — while the concept is genuinely used, from
  // compiled band tables no setting reaches. `getEventProfile` answers 10
  // minutes after one class, 15 after two hours of teaching, 30 after four
  // (and 30 for an exam's decompression, 5 between study blocks). The chip's
  // own fallback was 15, so the review row printed "15m buffer" whatever the
  // day actually was: a control nothing can store, beside a number the engine
  // is not using.
  //
  // This row makes the chip mean the one thing a single number CAN mean for a
  // value the day sizes — a FLOOR. 0 is the honest "let the engine decide",
  // so left alone it is `Math.max(band, 0) === band` and the plan is exactly
  // what it was; set to 30 it says every teaching block keeps at least half an
  // hour clear after it, which is the one thing the band cannot be asked for
  // per course.
  //
  // Deliberately NOT `autoWhenUnset`, though 0 means "automatic". That flag
  // does not mean "unset is automatic" — it means "this knob has a bespoke
  // tier walk and the generic passes must not touch it" (the two prep lengths,
  // owned by `_markPrepLength`). Marking this row that way would make the
  // course pass skip a course's own value, and the control would store a
  // number the engine never saw: the very bug being fixed.
  { key:'POST_BUFFER_MIN',      store:'default_post_buffer',     type:'int',  def:0,  group:'rhythm', tier:'advanced', label:'Post-lecture buffer (minimum)', unit:'min', min:0, max:120, zeroOk:true, alias:['postBufferMin'],
    note:'The least gap kept clear after a teaching block. On 0 the engine sizes it from how much teaching precedes it — 10 minutes after one class, up to 30 after a long run of them — so leaving it alone changes nothing. Set 30 and every teaching block keeps at least half an hour after it, however short the run. It is a floor: a heavy back-to-back day can still want more.' },
  // These two are the only autoWhenUnset knobs: leaving them alone is not
  // "accept the shipped 30", it is "let the engine size each block from the
  // class and the day". The screen has to say which of the two is in force,
  // because a number sitting in the box is exactly what made the control look
  // like it was doing something while the calendar ignored it.
  { key:'DEFAULT_PREREAD_MIN',  store:'default_preread_min', type:'int', def:30, group:'rhythm', tier:'primary', label:'Pre-read length', unit:'min', min:1, max:120, alias:['prereadMins','defaultPrereadMins'], autoWhenUnset:true,
    note:'How long the preparation block before a class runs. On Automatic the engine sizes each one from the class length and the day’s energy, inside the range the event type allows — leaving it alone plans exactly what the system always planned. Set it, and every pre-read becomes this long until a course or a single event says otherwise.' },
  { key:'DEFAULT_REVIEW_MIN',   store:'default_review_min',  type:'int', def:25, group:'rhythm', tier:'primary', label:'Review length',   unit:'min', min:1, max:120, alias:['reviewMins','defaultReviewMins'], autoWhenUnset:true,
    note:'How long the consolidation block after a class runs. Automatic sizes it from the session length and the day’s energy. Set it, and every review becomes this long until a course or a single event says otherwise.' },

  // ── Pacing: how much work a day may hold ────────────────────────────────
  { key:'BASELINE_CHUNKS_PER_DAY',  store:'baseline_chunks',   type:'int', def:2, group:'pacing', tier:'primary', label:'Baseline chunks per day', unit:'chunks', min:0, max:12, zeroOk:true, alias:['pacingBaseline'], container:true,
    note:'The number of chunks the engine aims for on an ordinary day. It only exceeds this when a deadline demands it.' },
  { key:'MAX_CHUNKS_PER_DAY',       store:'max_chunks',        type:'int', def:4, group:'pacing', tier:'primary', label:'Maximum chunks per day',  unit:'chunks', min:1, max:16, alias:['pacingMax'], container:true,
    note:'The most blocks a Light or Standard day may hold, however close the deadline: the burnout guard. A Standard day holds its own hours up to this, a Light day always at least one block less. Push goes past it to its own hours (Study hours on a Push day), and All-in lifts it.' },
  { key:'MAX_CATCHUP_BLOCKS_PER_DAY', store:'max_catchup_blocks_per_day', type:'int', def:2, group:'pacing', tier:'advanced', label:'Catch-up blocks per day', unit:'blocks', min:1, max:8,
    note:'How many catch-up blocks a single day may absorb before the catch-up loop moves on to the next day. Deliberately separate from "Maximum chunks per day" above: that one caps the entire day, this one caps only the blocks that are making up missed work, so a day already full of ordinary work can still take fewer of them.' },

  // ── How far ahead the engine may look, and how old an unused block may get ──
  { key:'RUNWAY_CUTOFF_HOURS', store:'runway_cutoff_hours', type:'int', def:72, group:'horizons', tier:'advanced', label:'Deadline runway', unit:'hours', min:1, max:336, inForce:false,
    note:'NOT IN FORCE — the whole-block deferral that read this number was removed on 2026-10-03 (Q75): it moved planned blocks after the planner had placed them. The planner decides which work goes on which day, so changing this changes nothing today.' },
  { key:'DEBT_SEARCH_MAX_DAYS', store:'debt_search_max_days', type:'int', def:14, group:'horizons', tier:'advanced', label:'Furthest day debt may move to', unit:'days', min:1, max:90, inForce:false,
    note:'NOT IN FORCE — read only by the whole-block deferral removed on 2026-10-03 (Q75), so changing this changes nothing today.' },
  { key:'STALE_REVIEW_HOURS', store:'stale_review_hours', type:'int', def:48, group:'horizons', tier:'advanced', label:'Unused review expires after', unit:'hours', min:1, max:336,
    note:'A review block whose lecture is this far in the past and which was never attended is deleted, so the calendar does not accumulate ghosts. Raise it to keep old reviews.' },

  // ── The tolerance score's four weights. They sum to 1.0 at the defaults. ──
  // `zeroOk` on each: 0 is the meaningful way to switch a signal out, and
  // _coerceParamValue rejects 0 for every row that does not say so.
  { key:'TOLERANCE_W_FREQUENCY', store:'tolerance_w_frequency', type:'number', def:0.20, zeroOk:true, group:'pacing', tier:'advanced', label:'Tolerance weight: how often it recurs', min:0, max:1,
    note:'Weight of the repetition signal in the tolerance score. Set 0 to ignore how often an item has already been scheduled.' },
  { key:'TOLERANCE_W_KEYWORD', store:'tolerance_w_keyword', type:'number', def:0.40, zeroOk:true, group:'pacing', tier:'advanced', label:'Tolerance weight: wording', min:0, max:1,
    note:'Weight of the title-wording signal. The largest of the four by default, because the words a title uses are the strongest evidence of how hard a deadline is.' },
  { key:'TOLERANCE_W_WEIGHT', store:'tolerance_w_weight', type:'number', def:0.25, zeroOk:true, group:'pacing', tier:'advanced', label:'Tolerance weight: grade weight', min:0, max:1,
    note:'Weight of the grade-weight signal. An item with no stated weight contributes 0, which pulls tolerance down rather than leaving it neutral.' },
  { key:'TOLERANCE_W_RECOVERABILITY', store:'tolerance_w_recoverability', type:'number', def:0.15, zeroOk:true, group:'pacing', tier:'advanced', label:'Tolerance weight: recoverability', min:0, max:1,
    note:'Weight of how recoverable the item is if it slips.' },


  // ── The five numbers that cap a day, one per energy level ───────────────
  //
  // These were compiled in. `FATIGUE_PROFILES[score].dailyCapHours` is read by
  // `getFatigueDailyCapHours`, and from there by `getAvailableDailyCapacityMin`
  // — which ends `return Math.min(remainingCapFromFatigue, physicalFreeMin)`, so
  // this number IS the day's ceiling on study minutes, not a readout of one —
  // and by module5b_debt, which turns the shortfall against
  // DEFAULT_DAILY_CAP_HOURS into recorded debt. So five literals decided how
  // much a day could hold and how much debt a tired day generated, and the app
  // offered a control for none of them. That is the one thing the user said most
  // plainly: "I never want to go back ever and change any value."
  //
  // The row below them, MAX_DEEP_WORK_CAP_HOURS, promised an hours ceiling that
  // no engine code read. It is kept — removing a key from GLOBAL_DEFAULTS is
  // itself a settings change, and three suites guard that table — but its note
  // now says plainly that it is not in force. These five are the hours ceilings
  // that were real.
  //
  // The defaults are the literals, measured equal (see test_fatigue_caps.js
  // section 1), so an untouched install plans exactly as before.
  { key:'FATIGUE_CAP_HOURS_1', store:'daily_cap_hours_1', type:'number', def:2.5, group:'pacing', tier:'advanced', label:'Study hours at the lowest energy', unit:'h', min:0, max:16, zeroRefused:true, fatigueLevel:1,
    note:'The most study a day may hold when you wake up at energy 1. The gap between this and the level-3 cap is what module5b records as fatigue debt.' },
  { key:'FATIGUE_CAP_HOURS_2', store:'daily_cap_hours_2', type:'number', def:3.5, group:'pacing', tier:'primary', label:'Study hours on a Light day',     unit:'h', min:0, max:16, zeroRefused:true, fatigueLevel:2,
    note:'How much a Light day holds, on every day while Light is your pace (in whole blocks of your chunk length), always at least one block less than a Standard day. Light days aim for the baseline and rise to this when deadlines need it.' },
  { key:'FATIGUE_CAP_HOURS_3', store:'daily_cap_hours_3', type:'number', def:5.0, group:'pacing', tier:'primary', label:'Study hours on a Standard day',  unit:'h', min:0, max:16, zeroRefused:true, fatigueLevel:3,
    note:'How much a Standard day holds, on every day while Standard is your pace (in whole blocks of your chunk length), never more than Maximum chunks per day. Standard days aim for the baseline and rise to this when deadlines need it.' },
  { key:'FATIGUE_CAP_HOURS_4', store:'daily_cap_hours_4', type:'number', def:5.5, group:'pacing', tier:'advanced', label:'Study hours at high energy',     unit:'h', min:0, max:16, zeroRefused:true, fatigueLevel:4,
    note:'The most study a day may hold when you wake up at energy 4.' },
  { key:'FATIGUE_CAP_HOURS_5', store:'daily_cap_hours_5', type:'number', def:6.0, group:'pacing', tier:'primary', label:'Study hours on a Push day', unit:'h', min:0, max:16, zeroRefused:true, fatigueLevel:5,
    note:'How much a Push day holds, on every day while Push is your pace (in whole blocks of your chunk length), past Maximum chunks per day: every day is planned full to this, inside your day window, its evening open to Absolute latest end. The honest lever for longer days short of All-in.' },
  { key:'ASSIGNMENT_FREQUENCY_SCALE', store:'assignment_frequency_scale', type:'int', def:12, group:'pacing', tier:'advanced', label:'Assignments that count as a full load', unit:'per course', min:1, max:60,
    note:'The tolerance formula reads how often a course sets work and saturates at one assignment a month, which is what the 12 means: a course with twelve or more assignments scores the same as one with twelve. Raise it for a course that sets more than that and the signal stops saturating early.' },

  { key:'MAX_DEEP_WORK_CAP_HOURS',  store:'max_deep_work_cap', type:'number', def:6.0, group:'pacing', tier:'advanced', label:'Daily deep-work ceiling', unit:'h', min:0, max:16, zeroRefused:true, inForce:false,
    note:'NOT IN FORCE — no engine code reads this number, so changing it changes nothing today. The hours ceiling that IS applied comes from the energy level you set (see the five rows above).' },
  { key:'HEAVY_LECTURE_HOURS_PER_DAY', store:'heavy_lecture_cap', type:'number', def:4.0, group:'pacing', tier:'advanced', label:'Heavy-lecture day threshold', unit:'h', min:0, max:12, zeroRefused:true, inForce:false,
    note:'NOT IN FORCE — the gate that read this number lived in module4_converter.js, retired 2026-09-21, and the scheduling engine has no cognitive-viability check, so changing this changes nothing today. Kept because the policy it states is still the intent: on a day carrying at least this many lecture hours, a hard task should not be placed in the afternoon.' },
  { key:'AFTERNOON_CUTOFF_HOUR',       store:'afternoon_cutoff',  type:'hour',   def:'13:00', group:'pacing', tier:'advanced', label:'Afternoon cutoff', inForce:false,
    note:'NOT IN FORCE — read only by the same retired gate as the row above, which lived in module4_converter.js (retired 2026-09-21), and the engine reads neither. The 13:00 default is the literal that gate used. The two rows are one rule with two halves, so wiring either without the other applies half a policy.' },

  // ── Priority: which owed work is caught up first ─────────────────────────
  //
  // The order the catch-up planner works through what is owed, expressed as one
  // rank per KIND of debt. Lower rank goes first; equal ranks are allowed and
  // mean "these two are equally urgent", broken by the larger debt and then by
  // course name so the result is never accidental.
  //
  // This is the user's requirement stated 2026-09-16, in his words: "the review
  // I owe from the lecture I missed" outranks "an assignment with a hand-in
  // deadline generally", and "it depends on the pace that you're doing it and
  // how much the work is" — which is why the rank is only the first key and the
  // amount of work is the second.
  //
  // The ranks are settings rather than an array in the engine because a fixed
  // order in code is the thing this whole registry exists to replace: the user
  // must be able to say "no, my missed blocks matter more than that" without an
  // edit to the source. `debtPriorityEntries` (module5b_debt) is the single
  // reader, and it is the only place the order is applied.
  //
  // SCOPE, stated plainly so a screen does not promise more: this orders
  // CATCH-UP — work owed because an occasion was missed or skipped. It does not
  // order Canvas assignments against each other; that is a different subsystem
  // with its own ordering, and reconciling the two is still open work. Nothing
  // here changes what is scheduled today, only which course's owed work takes
  // the earliest days when more than one course is owed.
  { key:'DEBT_RANK_MISSED_LECTURE', store:'debt_rank_missed_lecture', type:'int', def:1, group:'priority', tier:'primary', label:'A lecture I missed', unit:'rank', min:1, max:9,
    note:'The highest rank by default. The lecture itself, and the review it owes — this is the material that is hardest to reconstruct later, and the course is about to move on.' },
  { key:'DEBT_RANK_MISSED_BLOCK',   store:'debt_rank_missed_block',   type:'int', def:2, group:'priority', tier:'primary', label:'Study blocks I missed', unit:'rank', min:1, max:9,
    note:'Blocks that were skipped, or moved out of the way by something else. Real material, but nothing is waiting on it at a fixed time.' },
  { key:'DEBT_RANK_DECLARED',       store:'debt_rank_declared',       type:'int', def:3, group:'priority', tier:'primary', label:'Debt I added by hand', unit:'rank', min:1, max:9,
    note:'Hours you entered yourself with a Debt Adjustment. Lowest by default because you can enter them any time and no occasion is waiting on them — raise it if that is wrong for you.' },

  // ── Horizons: how far ahead the engine looks and writes ─────────────────
  { key:'PLANNING_HORIZON_DAYS',        store:'planning_horizon',        type:'int',  def:35, group:'horizons', tier:'primary', label:'Planning horizon',        unit:'days', min:7,  max:120,
    note:'How far ahead work is reasoned about. A dense exam wave widens this automatically.' },
  { key:'NEAR_TERM_DAYS',               store:'near_term_days',          type:'int',  def:3,  group:'horizons', tier:'advanced', label:'Near-term recovery window', unit:'days', min:1, max:14,
    note:'The days capacity recovery may rearrange. Timeline compaction slides blocks only inside this window, a whole block counts as deferrable only if it starts inside it, and the evening window opens on these same days. Raise it to give recovery more room to work with; lower it to keep the next few days still.' },
  { key:'MATERIALIZATION_HORIZON_HOURS',store:'materialization_horizon', type:'int',  def:72, group:'horizons', tier:'primary', label:'Calendar write horizon',  unit:'h',    min:12, max:336,
    note:'How far ahead blocks are actually written into the calendar. Beyond this the plan is intent, not events.' },
  { key:'EXAM_RESULT_ASK_DAYS', store:'exam_result_ask_days', type:'int', def:14, group:'exam_policy', tier:'advanced', label:'Ask whether you passed after', unit:'days', min:1, max:120,
    note:'This many days after an exam, the Triage inbox asks whether you passed. "Failed" or "didn\'t sit" plans study for the resit; "passed" plans none. You can also answer on the exam in Work at any time.' },
  { key:'EXAM_FAR_HORIZON_DAYS',        store:'exam_far_horizon',        type:'int',  def:14, group:'horizons', tier:'advanced', label:'Deadline far horizon',    unit:'days', min:1,  max:90,
    note:'Beyond this many days from a date, preparation stays gentle (concept synthesis rather than drills). Read by every type with \“Gets a deadline run-up\”, and by the exam-wave calculation.' },
  { key:'EXAM_CRUNCH_HORIZON_DAYS',     store:'exam_crunch_horizon',     type:'int',  def:7,  group:'horizons', tier:'advanced', label:'Deadline crunch horizon', unit:'days', min:1,  max:60,
    note:'Inside this many days the date escalates: past-paper drills for an exam, and more chunks per day for any type with \“Gets a deadline run-up\”. Read by the exam-wave calculation too.' },
  { key:'EXAM_HORIZON_MIN_DAYS',        store:'exam_horizon_min',        type:'int',  def:45, group:'horizons', tier:'advanced', label:'Exam wave minimum horizon', unit:'days', min:7, max:120,
    note:'A detected exam wave widens the planning horizon to at least this many days.' },
  { key:'EXAM_HORIZON_MAX_DAYS',        store:'exam_horizon_max',        type:'int',  def:60, group:'horizons', tier:'advanced', label:'Exam wave horizon ceiling', unit:'days', min:7, max:180,
    note:'The furthest a wave may widen the horizon, regardless of how many exams it holds. The widening stops here.' },
  { key:'EXAM_HORIZON_EXPAND_DAYS',     store:'exam_horizon_expand',     type:'int',  def:15, group:'horizons', tier:'advanced', label:'Widening at the threshold', unit:'days', min:0, max:60, zeroOk:true,
    note:'How many extra days a wave at exactly the threshold adds. Exam count above the threshold adds more.' },
  { key:'EXAM_HORIZON_PER_EXAM_DAYS',   store:'exam_horizon_per_exam',   type:'int',  def:5,  group:'horizons', tier:'advanced', label:'Widening per extra exam',   unit:'days', min:0, max:30, zeroOk:true,
    note:'Extra widening for each exam beyond the wave threshold, up to the ceiling.' },
  { key:'DYNAMIC_HORIZON_SCALING',      store:'dynamic_horizon_scaling', type:'bool', def:true, group:'horizons', tier:'advanced', label:'Scale horizon under exam load',
    note:'When on, a dense exam wave widens the planning horizon so smoothing starts on Day 1 instead of late.' },

  // ── Exam policy ─────────────────────────────────────────────────────────
  // The wave definition comes first, because every other exam rule is
  // conditional on it: the taper only applies near an exam, and the horizon
  // only widens when a wave is detected. These two numbers ARE the answer to
  // "how many exams are happening in a certain amount of time" — they define
  // the question the scheduler asks before it changes anything.
  { key:'EXAM_DENSITY_WINDOW_DAYS', store:'exam_density_window',    type:'int',    def:28, group:'exam_policy', tier:'primary', label:'Exam wave window',        unit:'days', min:3,  max:120,
    note:'How far ahead the engine counts exams when deciding whether a wave is happening.' },
  { key:'EXAM_DENSITY_THRESHOLD',   store:'exam_density_threshold', type:'int',    def:3,  group:'exam_policy', tier:'primary', label:'Exams that count as a wave', unit:'exams', min:1, max:20,
    note:'This many exams inside the window is a wave. A wave widens the horizon and starts smoothing early. Raising it makes the engine react less often.' },
  // How far ahead of an exam the engine is willing to start preparing for it.
  // `EVENT_RULES.EXAM.runwayDaysMin/Max` (7 and 21) used to be the only source,
  // so the Inspector's "🗓️ Runway Window" — 7/14/21 days, default 21 — saved
  // into a container rule and a per-event override that no engine file read,
  // while the summary line went on printing "14d runway". The ceiling now comes
  // from here; the floor is this value bounded by the shipped 7, so asking for
  // a 7-day window really does give every exam one week rather than seven days
  // minimum and up to three weeks.
  { key:'EXAM_RUNWAY_DAYS',        store:'exam_runway_days',        type:'int',    def:21, group:'exam_policy', tier:'primary', label:'Exam runway window',      unit:'days', min:7, max:60, alias:['examRunwayDays'],
    note:'The most lead time an exam is given. A larger estimate still only starts this many days out, so this is the ceiling on how early exam preparation can push into your calendar.' },
  // The other two numbers in the same question, which were compiled in
  // `EVENT_RULES.EXAM` and therefore editable only by editing the source:
  // `runwayDaysMin` (7) is the floor an exam never goes below, and
  // `hoursPerRunwayDay` (1.0) is how many hours of preparation one runway day is
  // assumed to hold — the divisor that turns an estimate into days. Registering
  // them closes the last of requirement 4's "I never want to go back and change
  // any value" for the exam path: with a 15h estimate the runway is
  // `min(window, max(floor, 15h / hoursPerDay))`, and all three terms are now the
  // user's. Their defaults are asserted equal to the compiled literals.
  { key:'EXAM_RUNWAY_FLOOR_DAYS',  store:'exam_runway_floor_days',  type:'int',    def:7,  group:'exam_policy', tier:'advanced', label:'Exam runway floor',       unit:'days', min:0, max:60, zeroOk:true, alias:['examRunwayFloorDays'],
    note:'The least lead time an exam is given, however small the estimate. Set it to 0 to let a small exam sit close to its date.' },
  { key:'EXAM_RUNWAY_HOURS_PER_DAY', store:'exam_runway_hours_per_day', type:'number', def:1.0, group:'exam_policy', tier:'advanced', label:'Prep assumed per runway day', unit:'h/day', min:0.25, max:8,
    note:'How many hours of exam preparation one runway day is assumed to hold. It is the divisor: a 15h estimate at 1h/day wants 15 days, and at 3h/day it wants 5. Raising it makes every exam runway shorter.' },
  { key:'EXAM_TAPER_HOURS',        store:'exam_taper_hours',        type:'number', def:24, group:'exam_policy', tier:'primary', label:'Deadline taper window',   unit:'h', min:0, max:168, zeroOk:true,
    note:'The final run-up to a date, during which new heavy material is no longer started. It applies to every type with \“Gets a deadline run-up\” on \— exams, and any hand-in you turn it on for.' },
  { key:'EXAM_QUIET_BUFFER_MIN',   store:'default_exam_quiet_buffer',type:'int',    def:60, group:'exam_policy', tier:'primary', label:'Grace before an exam',   unit:'min', min:0, max:240, zeroOk:true, alias:['quietBufferMin'],
    note:'A clear gap kept immediately before a date, so nothing is scheduled right up to it. Applying it to a hand-in is how its last evening is kept clear \— see \“Gets a deadline run-up\” on the Event Types screen.' },
  { key:'EXAM_TAPER_MAX_CHUNKS',   store:'exam_taper_max_chunks',   type:'int',    def:1,  group:'exam_policy', tier:'advanced', label:'Taper max chunks/day',    unit:'chunks', min:0, max:8, zeroOk:true, alias:['taperMaxChunks'],
    note:'How little work is allowed per day inside the taper window. Lower means more genuine rest.' },
  { key:'EXAM_TAPER_MAX_MIN',      store:'exam_taper_max_min',      type:'int',    def:50, group:'exam_policy', tier:'advanced', label:'Taper max minutes/day',   unit:'min', min:0, max:300, zeroOk:true,
    note:'A minutes-based taper limit, applied alongside the chunk limit — whichever binds first wins. Counted in whole chunks of the course\'s own length, so a limit shorter than one chunk means no work in the taper window.' },
  { key:'ANCHOR_DEDUCTION_MIN_PER_LECTURE', store:'anchor_deduction', type:'int', def:30, group:'exam_policy', tier:'advanced', label:'Anchor reservation per lecture', unit:'min', min:0, max:180, zeroOk:true,
    note:'Capacity withheld on days with lectures, because the surrounding time is rarely usable in practice.' },

  // ── Course priors (hours of work assumed before a deadline) ─────────────
  { key:'PRIOR_INLAMNING_HOURS',  store:'prior_inlamning_hours', type:'number', def:5.0,  group:'priors', tier:'primary',  label:'Assignment prior',  unit:'h', min:0, max:200, priorKey:'INLAMNING', zeroRefused:true,
    note:'Hours assumed for a Canvas assignment before anyone has estimated it. Refined once you record real effort.' },
  { key:'PRIOR_LAB_HOURS',        store:'prior_lab_hours',       type:'number', def:8.0,  group:'priors', tier:'primary',  label:'Lab prior',         unit:'h', min:0, max:200, priorKey:'LAB', zeroRefused:true,
    note:'Hours assumed for a lab report or lab preparation.' },
  { key:'PRIOR_TENTAMEN_HOURS',   store:'prior_tenta_hours',     type:'number', def:20.0, group:'priors', tier:'primary',  label:'Exam prior',        unit:'h', min:0, max:400, priorKey:'TENTAMEN', zeroRefused:true,
    note:'Total preparation hours assumed for an exam. This is what decides whether an exam fits — see the Plan Explanation.' },
  { key:'PRIOR_SEMINARIUM_HOURS', store:'prior_seminar_hours',   type:'number', def:3.0,  group:'priors', tier:'advanced', label:'Seminar prior',     unit:'h', min:0, max:200, priorKey:'SEMINARIUM', zeroRefused:true,
    note:'Hours assumed for a seminar or presentation.' },
  { key:'PRIOR_DEFAULT_HOURS',    store:'prior_general_hours',   type:'number', def:4.0,  group:'priors', tier:'advanced', label:'General prior',     unit:'h', min:0, max:200, priorKey:'DEFAULT', zeroRefused:true,
    note:'The fallback for a task whose title matches none of the types above (not a lab, seminar, hand-in or exam).' },

  // ── Code-only floors and windows (store:null = not user-settable) ───────
  // These are safety invariants rather than preferences: the 60s settling
  // window is what keeps a momentary "stuck" tap from triggering a
  // Handledning recommendation, and the chunk floor is what stops the
  // compactor producing unusable slivers. Readable so the Plan Explanation can
  // cite them; not exposed for editing because they are invariants, not taste.
  { key:'SETTLING_WINDOW_MS',     store:null, type:'int', def:60000, group:'internal', tier:'advanced', label:'Reflection settling window', unit:'ms',
    note:'How long a task must stay stuck before it counts as genuinely stuck. Prevents a momentary tap becoming a recommendation.' },
  { key:'MIN_VIABLE_CHUNK_MIN',   store:null, type:'int', def:40,    group:'internal', tier:'advanced', label:'Minimum viable chunk',       unit:'min',
    note:'A gap smaller than this is never treated as schedulable study time.' },
  /* Routed from literals that were sitting in the engine. Each default is the
     literal it replaced, so nobody who changed nothing gets a different plan. */
  { key:'BLOCK_LEAD_TIME_MIN', store:'block_lead_time_min', type:'int', def:10, group:'boundaries', tier:'advanced', label:'Lead time before a block', unit:'min', min:0, max:120, zeroOk:true,
    note:'How far ahead of now a block may start today. Without it a plan can put a block in the minute you are reading it.' },
  { key:'DEADLINE_BUFFER_MIN', store:'deadline_buffer_min', type:'int', def:10, group:'boundaries', tier:'advanced', label:'Buffer before a deadline', unit:'min', min:0, max:240, zeroOk:true, inForce:false,
    note:'How long before a submission deadline a pre-deadline review has to finish. NOT IN FORCE — the reviews it spaced were written by module4_converter.js, retired 2026-09-21, and the engine does not hold work back from an assignment deadline. Exams are the exception and are covered: EXAM_QUIET_BUFFER_MIN is applied on the exam runway. So changing this changes nothing today.' },
  /* P4-1/P4-2 (2026-09-25): four more engine literals that decided the plan with no row behind them. Same rule:
     each default IS the literal it replaced, and each is proven to move the plan in probe_p4_knobs.js. */
  { key:'PREP_LATEST_END_HOUR', store:'prep_latest_end', type:'hour', def:'20:00', group:'boundaries', tier:'advanced', label:'Latest end for pre-reads and reviews',
    note:'A pre-read or review never ends later than this, whatever day it lands on: one for an 08:00 lecture is placed earlier the evening before, or not at all, instead of at 21:10. Study blocks follow "Preferred day ends" instead.' },
  { key:'WIND_DOWN_BUFFER_MIN', store:'wind_down_buffer_min', type:'int', def:60, group:'boundaries', tier:'advanced', label:'Wind-down before sleep', unit:'min', min:0, max:180, zeroOk:true,
    note:'No study block, pre-read or review ends inside this stretch before your bed time, so the last thing before sleep is not work. The engine and the pre-read/review placer both read it.' },
  { key:'TASK_DEFAULT_DUE_DAYS', store:'task_default_due_days', type:'int', def:7, group:'horizons', tier:'advanced', label:'Longest run-up for undated work', unit:'days', min:1, max:60,
    note:'Work with no deadline starts as soon as there is room: it is paced to fit in the days it needs at your daily maximum, and never spread over more than this many days. The app shows it as "no deadline set", not as a date you chose.' },
  { key:'ANCHOR_DEDUCTION_START_DAY', store:'anchor_deduction_start_day', type:'int', def:3, group:'exam_policy', tier:'advanced', label:'Anchor reservation starts on day', unit:'days', min:0, max:60, zeroOk:true,
    note:'The per-lecture reservation above is only withheld from this many days ahead onwards; nearer days are counted at face value because the calendar for them is already known. 0 applies it from today.' },
  { key:'YIELD_MIN_GAP_DAYS', store:'yield_min_gap_days', type:'int', def:7, group:'priority', tier:'advanced', label:'Urgent work can take time from work due this much later', unit:'days', min:1, max:60, inForce:false,
    note:'NOT IN FORCE since 2026-09-27: every run now re-plans the untouched future by priority (exams and deadlines within "Exams and deadlines this close come first", then overdue work), so no block has to yield. Was: when work would miss its deadline and the next days are full, planned (not started, not moved by you) study blocks of work due at least this many days LATER give way to it. Blocks you dragged or started never move, and a block only gives way if its own work still fits before its deadline. Raise it to make the planner move blocks less often.' },
  { key:'EXAM_CLUSTER_DAYS', store:'exam_cluster_days', type:'int', def:2, group:'priority', tier:'advanced', label:'Exams this close share the days equally', unit:'days', min:0, max:14, zeroOk:true,
    note:'Exams whose sittings are at most this many days apart are prepared as one run: the days before them are shared by the work each has left, instead of the first one taking most of them. 0 means the earlier exam always goes first.' },
  { key:'OUTLOOK_MIN_GAIN_MIN', store:'outlook_min_gain_min', type:'int', def:30, group:'priority', tier:'advanced', label:'Offer a higher daily limit only if it adds', unit:'min', min:5, max:240,
    note:'The "Plan N a day" choices stop at the first limit that makes less than this much more work ready in time: past it, your free time, not the limit, is what binds, and higher numbers would only look like help.' },
  { key:'EXAM_SITTING_MATCH_HOURS', store:'exam_sitting_match_hours', type:'int', def:20, group:'exam_policy', tier:'advanced', label:'A passport exam date matches a timetable sitting within', unit:'h', min:1, max:72,
    note:'When a course has several exam sittings, the passport exam joins the one whose time is at most this far from the date on its attempt. Widen it if your passport dates are only rough.' },
  { key:'DELETED_SLOT_SCOPE', store:'deleted_slot_scope', type:'enum', options:['work','all'], def:'work', group:'priority', tier:'primary', label:'A study block you delete keeps its time free',
    note:'"work": from that work only. Deleting a block says "not this, not now": other work may be planned there, and the deleted work goes elsewhere. To keep the time free of all study, put your own event there. "all": the time stays empty of any study until it has passed.' },
  { key:'ALL_IN_MODE', store:'all_in_mode', type:'bool', def:false, group:'pacing', tier:'primary', label:'All-in mode',
    note:'As much study as your days allow: the day runs from waking to "Absolute latest end" (weekends too), the daily limit is the most "Maximum chunks per day" allows, and evenings count as normal time. Sleep, the wind-down and breaks still hold. Turn it off and your usual limits come back.' },
  { key:'BLOCK_SQUEEZE_PCT', store:'block_squeeze_pct', type:'int', def:60, group:'rhythm', tier:'advanced', label:'A long block may shrink to', unit:'%', min:50, max:100,
    note:'When a study block is longer than every free gap in a day (a 90-minute exam block and 50-minute gaps), it may be placed shorter, down to this share of its length and never below "Shortest chunk". The minutes it is short are planned again later, and ticking it done credits its real length. 100 means blocks never shrink.' },
  { key:'DAY_RUNS', store:'day_runs', type:'bool', def:false, group:'rhythm', tier:'primary', label:'One or two things a day',
    note:'Each day goes to as few pieces of work as it can: the one due soonest gets the day, as long as it needs, and the next one starts only when it has what it needs, so most days hold one or two things instead of five short ones. A piece of work is one block for as long as the free time runs ("Longest sitting" does not split it; Focus keeps the breaks). Deadlines still come first, and the plan still tells you when something will not fit. Off: every piece of work gets a little of each day.' },
  { key:'RED_FIRST', store:'red_first', type:'enum', options:['pace','plan','off'], def:'pace', group:'rhythm', tier:'primary', label:'Red work first',
    note:'With "One or two things a day": work that will not be ready by its date goes first, and work that is on track waits for it as long as it can still be finished a day before its own date ("Days to spare"). "pace" (default): it must still fit at the pace you actually keep (the last 7 days of Focus and logged study), so waiting never makes it late when you study less than the plan. "plan": it must fit in the plan\'s hours (All-in: every free hour), so red work starts sooner, and work that waited is late if you study less than planned. "off": everything strictly by date.' },
  { key:'RED_FIRST_SPARE_DAYS', store:'red_first_spare_days', type:'int', def:1, group:'rhythm', tier:'advanced', label:'Days to spare', unit:'days', min:0, max:7, zeroOk:true,
    note:'Work that waits for red work (see "Red work first") is still planned to be finished this many days before its date: 1 means the day before its due day (an exam: the day before its light last day). 0 lets it use its due day.' },
  /* THE MIDDAY RESET (Q128, focus_day.js; the research and its sources: docs/overhaul/FOCUS_DAY.md). Off by default; on for
     the student. The rest of Q128's settings (hard / light time, the last caffeine, a reset switch of its own, the
     load-fit weight) were taken out on 2026-10-18 with what they drove; focus_day.js keeps its own defaults. */
  { key:'FOCUS_DAY', store:'focus_day', type:'bool', def:false, group:'focus_day', tier:'primary', label:'Keep a midday reset',
    note:'One stretch in the middle of the day kept free of study: lunch, then coffee and at most 20 minutes lying down (a coffee nap), then a brisk 15 to 20 minute walk outside. Today and Week show it. Only on days that start at least two hours before it. One nap a day: a second one, or one in the evening, costs night sleep.' },
  { key:'FOCUS_RESET_AT', store:'focus_reset_at', type:'hour', def:'11:45', group:'focus_day', tier:'primary', label:'Reset starts around',
    note:'The reset goes as close to this time as your classes allow (up to an hour earlier or two and a half hours later), and shorter when only a shorter gap is free, never under 45 minutes.' },
  { key:'FOCUS_RESET_MIN', store:'focus_reset_min', type:'int', def:90, group:'focus_day', tier:'primary', label:'Reset length', unit:'min', min:45, max:150,
    note:'Lunch (about 30 minutes), a coffee nap (20 to 25 minutes) and a walk (15 to 20 minutes).' },
  { key:'MAX_SITTING_MIN', store:'max_sitting_min', type:'int', def:210, group:'rhythm', tier:'primary', label:'Longest sitting', unit:'min', min:50, max:360,
    note:'A day\'s study of one piece of work is booked as one sitting (its chunks back to back, Focus splits it into rounds) up to this length; more than that becomes a second sitting. How much of a piece of work goes on a day is decided before this, fairly across your work.' },
  { key:'URGENT_WINDOW_DAYS', store:'urgent_window_days', type:'int', def:10, group:'priority', tier:'advanced', label:'Exams and deadlines this close come first', unit:'days', min:1, max:60,
    note:'Each day, an exam or a deadline within this many days is planned first, as much as it needs to stay on pace; then overdue work and work with no deadline (as soon as possible); then everything else shares what is left. An exam inside this window is planned now even if its run-up has not started.' },
  { key:'SEQUENCE_BEHIND_WEIGHT', store:'sequence_behind_weight', type:'number', def:0.33, group:'priority', tier:'advanced', label:'A later hand-in waits for the earlier one', unit:'×', min:0.05, max:1,
    note:'Two hand-ins of one course (the passport lists them in order: assignment 1, then 2) that are due about the same time: while the earlier is not done, the later one bids for a day\'s study with this share of its weight, so the earlier one is done first when time is short. 1 turns the rule off. Your own "Focus on this" always lifts it.' },
  { key:'SEQUENCE_WINDOW_DAYS', store:'sequence_window_days', type:'int', def:2, group:'priority', tier:'advanced', label:'"Earlier first" applies when it is due within', unit:'days', min:1, max:30,
    note:'The earlier hand-in only holds the later one back when it is due no more than this many days after it (1: only when it is due within a day of it). A later one whose date is much sooner is never held back.' },
  { key:'URGENCY_MULT_HIGH', store:'urgency_mult_high', type:'number', def:1.5, group:'priority', tier:'advanced', label:'Pace boost for high priority', unit:'×', min:1, max:5,
    note:'A task (or course) marked high or urgent is paced as if its workload were this many times larger, so it claims days earlier. 1 means priority does not change pacing.' },
  { key:'URGENCY_MULT_LOW', store:'urgency_mult_low', type:'number', def:0.75, group:'priority', tier:'advanced', label:'Pace relief for low priority', unit:'×', min:0.1, max:1,
    note:'A task (or course) marked low is paced as if its workload were this fraction of its size, so it yields days to others. 1 means priority does not change pacing.' },
  { key:'TERM_LENGTH_WEEKS',   store:'term_length_weeks',   type:'int', def:16, group:'horizons',   tier:'advanced', label:'Term length', unit:'weeks', min:1, max:60,
    note:'The denominator of the recoverability signal: weeks left in the term over its length. A ten-week quarter and a sixteen-week semester do not tolerate the same amount of unfinished work.' },
  { key:'MIN_CATCHUP_NEED_MIN',   store:null, type:'int', def:30,    group:'internal', tier:'advanced', label:'Minimum catch-up need',      unit:'min',
    note:'How much unfinished work a course must still have before a catch-up block is worth trying at all. It sits BELOW MIN_VIABLE_CHUNK_MIN (40) on purpose: a course with 30-39 minutes left is one the engine wants to help but cannot compact into a legal block, and the two numbers answer different questions.' },
  { key:'MIN_USABLE_CHUNK_MIN',   store:'min_usable_chunk', type:'int', def:40, group:'internal', tier:'advanced', label:'Minimum usable whitespace', unit:'min', min:10, max:120,
    note:'Whitespace below this is discarded rather than compacted, so the plan never fills the day with slivers.' },
  { key:'UNKNOWN_POLICY', store:'unknown_policy', type:'enum', options:['queue','act','ignore'], def:'ignore', group:'classification', tier:'primary',
    label:'When the app is not sure what an item is',
    note:'Some titles are ambiguous: they name two kinds of event, or mention an exam without being one ("Genomgång inför tentamen"). "ignore" (default) never acts on them and never asks: the app decides from the calendar evidence (a re-exam of the same name, the description, your passport) and you can correct an item in one tap. "queue" holds them in the Triage inbox and creates nothing until you decide, and remembers your answer so it never asks twice. "act" trusts the first matching type and carries on, as older versions did.' },
  { key:'CONTAINER_TOKEN_MODE', store:'container_token_mode', type:'enum', options:['substring','word'], def:'substring', group:'classification', tier:'advanced',
    label:'How group match words match a title',
    note:'"substring" (default, the long-standing behaviour) finds a match word anywhere inside a title, so "tenta" matches "Tentamensanmälan" but "lab" also matches "Available". "word" only matches whole words; put * on a word to choose substring for that word alone ("*labb*" anywhere, "tenta*" a word that starts with it).' },
  { key:'SATELLITE_MAX_COPIES',   store:null, type:'int', def:4, group:'internal', tier:'advanced', label:'Most copies of one satellite', unit:'',
    note:'How many copies of the same declared satellite one teaching event may carry. A ceiling on a typo rather than a ration: a pre-read is bounded work, and four of them is already a full day for one lecture. Not user-settable because it bounds a malformed request, not a preference the student has an opinion about.' },
  /* ── PLACEMENT (P5-3): where a chunk goes inside the free time. Read by placement.js `placeChunk`, the one placer the
     engine uses (`_findBestSlot` is its adapter). Every weight scales a feature in [0, 1]; the anchor, contiguity and
     earliness defaults are the engine's old +100 / +40 / -10-per-day, so the balanced style keeps its old ordering. */
  { key:'PLACEMENT_STYLE', store:'placement_style', type:'enum', options:['balanced','front_load','hug_lectures'], def:'balanced', group:'placement', tier:'primary',
    label:'Placement style',
    note:'A bundle of the weights below. "balanced": beside teaching first, then earlier in the day. "front_load": as early in the day as possible. "hug_lectures": right before or after teaching whenever it fits. A weight you set yourself overrides the bundle.' },
  { key:'SLOT_W_ANCHOR_AFTER_TEACHING', store:'slot_w_anchor_after', type:'number', def:100, zeroOk:true, group:'placement', tier:'advanced', label:'Weight: right after teaching', min:0, max:500,
    note:'Preference for a block that starts as soon as a lecture (and its buffer) ends. Never applied to exam preparation, which belongs to its runway.' },
  { key:'SLOT_W_ANCHOR_BEFORE_EVENT', store:'slot_w_anchor_before', type:'number', def:100, zeroOk:true, group:'placement', tier:'advanced', label:'Weight: right before an event', min:0, max:500,
    note:'Preference for a block that ends just before an event (less its travel buffer). Never applied to exam preparation.' },
  { key:'SLOT_W_CONTIGUITY', store:'slot_w_contiguity', type:'number', def:40, zeroOk:true, group:'placement', tier:'advanced', label:'Weight: beside the same work', min:0, max:500,
    note:'Preference for a block next to another block of the same task (full weight) or course (half), so one subject is not scattered across the day.' },
  { key:'SLOT_W_EARLINESS', store:'slot_w_earliness', type:'number', def:10, zeroOk:true, group:'placement', tier:'advanced', label:'Weight: earlier in the day', min:0, max:500,
    note:'Preference for an earlier start, scaled over the whole day: at 10 it is a tiebreak, at 100 it outweighs sitting beside a lecture.' },
  { key:'SLOT_W_FOCUS_PEAK', store:'slot_w_focus_peak', type:'number', def:0, zeroOk:true, group:'placement', tier:'advanced', label:'Weight: your focus peak', min:0, max:500,
    note:'Preference for a start inside the focus-peak hours below. Off (0) by default.' },
  { key:'SLOT_W_PRESERVE_REMAINDER', store:'slot_w_preserve', type:'number', def:0, zeroOk:true, group:'placement', tier:'advanced', label:'Weight: keep a long stretch free', min:0, max:500,
    note:'Preference for a slot that leaves the rest of its free stretch either used up or at least the "long stretch" length below, so a long free afternoon is not cut into pieces. Off (0) by default.' },
  { key:'SLOT_W_ORPHAN_PENALTY', store:'slot_w_orphan', type:'number', def:20, zeroOk:true, group:'placement', tier:'advanced', label:'Penalty: stranded minutes', min:0, max:500,
    note:'Penalty for a slot that leaves free time on one side, beyond the break or buffer needed there, too short for another block.' },
  { key:'SLOT_ADJACENCY_WINDOW_MIN', store:'slot_adjacency_window', type:'int', def:15, zeroOk:true, group:'placement', tier:'advanced', label:'"Beside" means within', unit:'min', min:0, max:120,
    note:'How far past a lecture or block (after its buffer) a slot still counts as beside it. Full weight when flush, half at this distance.' },
  { key:'SLOT_STEP_MIN', store:'slot_step', type:'int', def:15, group:'placement', tier:'advanced', label:'Start-time step', unit:'min', min:5, max:60,
    note:'Blocks may start on this grid, as well as flush against whatever bounds a free stretch.' },
  { key:'FOCUS_PEAK_START_HOUR', store:'focus_peak_start', type:'int', def:9, zeroOk:true, group:'placement', tier:'advanced', label:'Focus peak from', unit:'h', min:0, max:23,
    note:'Start of the hours you focus best, used only when the focus-peak weight is above 0.' },
  { key:'FOCUS_PEAK_END_HOUR', store:'focus_peak_end', type:'int', def:12, group:'placement', tier:'advanced', label:'Focus peak until', unit:'h', min:1, max:24,
    note:'End of the hours you focus best, used only when the focus-peak weight is above 0.' },
  { key:'PRESERVE_REMAINDER_MIN', store:'preserve_remainder_min', type:'int', def:90, zeroOk:true, group:'placement', tier:'advanced', label:'A "long stretch" is at least', unit:'min', min:0, max:480,
    note:'Used only when the keep-a-long-stretch weight is above 0.' },
  { key:'MIN_LEFTOVER_MIN', store:'min_leftover_min', type:'int', def:0, zeroOk:true, group:'placement', tier:'advanced', label:'Never leave a gap shorter than', unit:'min', min:0, max:120,
    note:'A hard rule: a block is never placed where it would leave free time shorter than this beside it inside its free stretch. 0 turns the rule off.' }
];

/**
 * PARAM_GROUPS — the sections the generated settings screen renders, in order.
 * A group with no registered members simply does not render, so adding a row
 * to PARAM_REGISTRY with a new group id is the only edit needed.
 */
var PARAM_GROUPS = [
  { id:'boundaries',  order:10, title:'Sleep and day',
    note:'The shape of your day. No study, catch-up or review block is ever scheduled outside these limits.' },
  { id:'focus_day',   order:15, title:'Your focus day',
    note:'Hard work first and after a midday reset, steady work in the afternoon, light work last, and the last coffee early enough for the night. What the research says, and what it does not: Focus, Your focus.' },
  { id:'rhythm',      order:20, title:'Study blocks and breaks',
    note:'How long each study block is and how long you rest between blocks. Tune this per course from the course settings.' },
  { id:'placement',   order:25, title:'Where blocks go',
    note:'How a block picks its spot inside your free time: beside teaching, early in the day, next to the same subject. The rules above (sleep, breaks, buffers) always win over these preferences.' },
  { id:'pacing',      order:30, title:'Daily load',
    note:'Caps that protect you from burnout by limiting how much any single day can hold.' },
  { id:'priority',    order:35, title:'What to catch up first',
    note:'When more than one course is owed work, this decides which one gets the earliest days. Lower rank goes first; a tie goes to the larger amount of work.' },
  { id:'horizons',    order:40, title:'Planning ahead',
    note:'How far ahead the engine plans, and how far ahead it writes real events into your calendar.' },
  { id:'classification', order:45, title:'Unsure items',
    note:'What the app does with an item it cannot classify with confidence: hold it for you, trust its best guess, or leave it alone.' },
  { id:'exam_policy', order:50, title:'Exams',
    note:'How the run-up to an exam is structured, including the taper and the quiet buffer before it starts.' },
  { id:'priors',      order:60, title:'Hours assumed for new work',
    note:'Hours assumed for a task before you have estimated it yourself. These decide whether a deadline fits.' },
  { id:'internal',    order:90, title:'Safety floors',
    note:'Safety floors. Shown so the explanations can cite exact numbers; not intended for routine editing.' }
];


var _PARAM_BY_KEY = {};
var _PARAM_BY_STORE = {};
var _PARAM_BY_NORM = {};
function _normParamName(k) { return String(k).toLowerCase().replace(/_/g, ''); }
for (var _pi = 0; _pi < PARAM_REGISTRY.length; _pi++) {
  var _spec = PARAM_REGISTRY[_pi];
  _PARAM_BY_KEY[_spec.key] = _spec;
  if (_spec.store) _PARAM_BY_STORE[_spec.store] = _spec;
  _PARAM_BY_NORM[_normParamName(_spec.key)] = _spec;
  // The storage key is a third spelling of the same knob (`max_chunks` →
  // `maxChunks`), and rules written by older versions use it.
  if (_spec.store) _PARAM_BY_NORM[_normParamName(_spec.store)] = _spec;
  // Aliases are the names container rules already use for the same knob.
  // The hierarchy was written in camelCase domain vocabulary (prereadMins,
  // pacingMax) while the policy object is UPPER_SNAKE, so several knobs have
  // two legitimate spellings and neither is wrong.
  if (_spec.alias) {
    for (var _ai = 0; _ai < _spec.alias.length; _ai++) _PARAM_BY_NORM[_normParamName(_spec.alias[_ai])] = _spec;
  }
}

/**
 * Resolve a rule name written on a container to the knob it refers to,
 * accepting either spelling of a knob's own name plus its declared aliases.
 */
function _lookupParam(ruleKey) {
  return _PARAM_BY_KEY[ruleKey] || _PARAM_BY_NORM[_normParamName(ruleKey)] || null;
}

/**
 * Read a boundary or pacing knob the way the user set it, not the way it was
 * compiled in.
 *
 * The registry made every one of these editable — the settings screen offers
 * "Preferred day ends", "Weekday day starts", "Minimum usable whitespace",
 * "Maximum chunks per day" — and `getSystemPolicies` stores the answer in the
 * policy bag. But part of the codebase still reads the *bare globals* declared
 * at the top of this file (`var DAYTIME_END_HOUR = 17`), which nothing ever
 * writes back to. Those reads were frozen at the compiled-in literal forever:
 * a setting the app accepted, stored, and echoed back on screen changed
 * nothing about the plan. On the screen it looked applied.
 *
 * So a reader that has no resolved policy to hand asks here instead. The
 * `fallback` is the caller's own global, which keeps the literal in exactly one
 * place; this function adds no table of its own and cannot drift, because it
 * does not name a value. Measured before the change: all seven knobs below had
 * registry default === global literal (0/7 drift), so a reader that consults
 * the policy bag behaves identically until the user actually changes something.
 *
 * Callers that *do* hold a resolved policy (anything passed `policies`) should
 * keep reading `policies.KEY` directly — that is the better path, and it is the
 * one that carries a per-course override. This is for the rest.
 */
function resolveBoundaryParam(key, fallback) {
  try {
    var p = getSystemPolicies();
    if (p && typeof p[key] === 'number' && isFinite(p[key])) return p[key];
  } catch (e) {}
  return fallback;
}

/**
 * How long one chunk is, for a given course, as the user set it.
 *
 * "Focus chunk" is the Pomodoro work length, and it is the granularity of the
 * whole plan: every task is divided into chunks of this size. The placer already
 * reads it per course (`pomodoroRhythmFor` -> `_rhythmFor` -> the course's own
 * record, then the global setting, then SE_DEFAULTS).
 *
 * What did not read it was every place that converts between CHUNKS and HOURS.
 * Eleven of them carried the literal `50` -- the shipped default -- so the
 * arithmetic was right for a 50-minute chunk and wrong for every other value.
 * Setting 90 placed 90-minute blocks while the cockpit card reported
 * `chunks * 50 / 60` hours, so the screen and the calendar disagreed about the
 * same plan by four hours in six. Both halves looked correct in isolation; that
 * is why it survived, and it is the same shape as `POMODORO_BREAK_MIN` and
 * `max_chunks: 4` before it.
 *
 * The resolution is deliberately NOT reimplemented here -- it delegates to the
 * one resolver, so there is one answer. `def` comes from the registry row, so
 * the fallback is the shipped default and not a second opinion about it.
 *
 * This is called from `createTaskRecord`, which `getTaskRecord` calls for every
 * record a task list reads. So it must not do anything that walks the container
 * chain -- see the note in the body for the cycle that was, and what it cost.
 *
 * @param {string=} course the task's course, for a per-course override
 * @returns {number} minutes, always > 0
 */
function resolveChunkDurationMin(course) {
  var spec = _PARAM_BY_KEY['CHUNK_DURATION_MIN'];
  var def = (spec && typeof spec.def === 'number' && spec.def > 0) ? spec.def : 50;
  var globalMin = resolveBoundaryParam('CHUNK_DURATION_MIN', def);
  /* THE BAG HERE IS DELIBERATELY NARROW. The obvious spelling is
     `_rhythmFor(buildPlannerPolicyBag(), course)`, and it is what the placer
     does. It is also a cycle when called from `createTaskRecord`, and every
     link in that cycle looks reasonable on its own:

       createTaskRecord -> resolveChunkDurationMin -> buildPlannerPolicyBag
         -> resolvePolicy -> resolveEventContainerChain -> listAllContainers
         -> listAllTaskRecords -> getTaskRecord -> createTaskRecord

     `getTaskRecord` normalises a stored record through `createTaskRecord` on
     every read, so reading a task list creates task records. Measured before
     this was narrowed: 1609 re-entries of `createTaskRecord` for a two-event
     ingest, depth bounded only by the stack. Each level re-enters the bag
     build and each build scans every property, so it did not fail loudly --
     it stopped responding.

     `_rhythmFor` is still the one resolver, so the precedence is unchanged:
     the course's own record, then the global setting, then the registry
     default. The container tier reaches it through `getPlannerCourseRhythms`,
     which is the same one home for these rhythms that `buildPlannerPolicyBag`
     uses -- so a group's chunk length now reaches this conversion as well as
     the placer, and the two cannot disagree. That map carries the re-entrancy
     guard described on it, which is what makes asking for it safe from here:
     a call made from inside task creation gets the stored course records and
     stops, instead of re-entering. */
  var bag = { CHUNK_DURATION_MIN: globalMin };
  if (typeof getPlannerCourseRhythms === 'function') {
    try { bag.coursePolicies = getPlannerCourseRhythms(); } catch (e) {}
  }
  try {
    if (typeof _rhythmFor === 'function') {
      var r = _rhythmFor(bag, course);
      if (r && typeof r.chunkMin === 'number' && r.chunkMin > 0) return r.chunkMin;
    }
  } catch (e) {}
  return globalMin;
}

/** Chunks -> hours, at the chunk length actually in force for `course` -- or, given a task record, for that task
    (its own chunk length when it has one, FX6). */
/* A TASK'S MINUTES, THE SAME ON EVERY SCREEN (Q107, 2026-10-10: a 6 h part said "6 h 42 min" on its Work row and "6 h" in
   its checklist). Its chunks are the planner's slicing, rounded UP (6 h in 50-minute chunks is 8 chunks, 6 h 40 min); what
   it needs is its estimate. Done is what its chunks and carried minutes say, never more than it needs. */
function taskNeedMinutes(t) {
  t = t || {};
  var unit = Math.max(1, (typeof taskChunkUnitMin === 'function') ? taskChunkUnitMin(t) : 50);
  var est = Number(t.estHours);
  var need = (t.estHours != null && isFinite(est) && est >= 0) ? est * 60 : (Number(t.totalChunks) || 0) * unit;
  var done = Math.max(0, (Number(t.completedChunks) || 0) * unit + (Number(t.minutesCarry) || 0));
  // done past what it needs (studied longer than estimated) makes it need that much, as before
  return { needMin: Math.round(Math.max(need, done)), doneMin: Math.round(done), unitMin: unit };
}

function chunksToHours(chunks, courseOrTask) {
  var n = Number(chunks);
  if (!isFinite(n)) return 0;
  if (courseOrTask && typeof courseOrTask === 'object') return n * taskChunkUnitMin(courseOrTask) / 60;
  return n * resolveChunkDurationMin(courseOrTask) / 60;
}

/** Hours -> whole chunks, at the chunk length actually in force for `course`. */
/* ── CHUNK LENGTH PER PIECE OF WORK (FX6, D-21) ──────────────────────────────────────────────────────────────
   A task may carry its own `chunkMin`. Its chunk COUNTS (totalChunks, completedChunks) are always in that length, so
   the unit a task is counted in is taskChunkUnitMin(record). Bounds come from the registry; the planner's choice
   scales the course's focus chunk by the work's size. */
function chunkBounds() {
  var lo = resolveBoundaryParam('CHUNK_MIN_BOUND', 25), hi = resolveBoundaryParam('CHUNK_MAX_BOUND', 90);
  return { min: lo, max: Math.max(lo, hi) };
}
function chunkSizingMode() {
  try { var p = getSystemPolicies(); if (p && p.CHUNK_SIZING === 'fixed') return 'fixed'; } catch (e) {}
  return 'planner';
}
/** The planner's chunk length for work of this size, or null when it is simply the course's focus chunk. The planner
    only ever LENGTHENS heavy work, up to "Longest chunk": ordinary work keeps the student's own focus chunk, even one
    shorter than "Shortest chunk" (that bound limits what is chosen, it does not overrule the focus chunk). */
function plannerChunkMin(estHours, course) {
  if (chunkSizingMode() !== 'planner') return null;
  var base = resolveChunkDurationMin(course);
  var h = Number(estHours) || 0;
  var factor = h <= 3 ? 1 : (h <= 8 ? 1.5 : 1.8);
  if (factor === 1) return null;
  var b = chunkBounds();
  var m = Math.max(b.min, Math.min(b.max, Math.round(base * factor / 5) * 5));
  return m > base ? m : null;
}
/** The length a task's chunks are counted in: its own, else its course's focus chunk. */
function taskChunkUnitMin(rec) {
  var own = rec ? parseInt(rec.chunkMin, 10) : NaN;
  return (own > 0) ? own : resolveChunkDurationMin(rec && rec.course);
}

function hoursToChunks(hours, course) {
  var n = Number(hours);
  if (!isFinite(n) || n <= 0) return 0;
  return Math.ceil(n * 60 / resolveChunkDurationMin(course));
}

/* The prior row each classified type prices a non-exam item with (see resolvePriorHours below). */
var _PRIOR_KEY_BY_TYPE = { lab: 'PRIOR_LAB_HOURS', exercise: 'PRIOR_SEMINARIUM_HOURS', handin: 'PRIOR_INLAMNING_HOURS' };
function _priorKeyForTitle(title) {
  if (typeof classifyItem !== 'function') return 'PRIOR_INLAMNING_HOURS';
  var v;
  try { v = classifyItem(String(title)); } catch (e) { return 'PRIOR_INLAMNING_HOURS'; }
  var ids = [v.kindId, v.runnerUp && v.runnerUp.kindId];
  for (var t in _PRIOR_KEY_BY_TYPE) if (ids.indexOf(t) !== -1) return _PRIOR_KEY_BY_TYPE[t];
  return 'PRIOR_DEFAULT_HOURS';
}

/**
 * The hours the app assumes for a calendar item that carries no estimate.
 *
 * `PRIOR_TENTAMEN_HOURS` / `PRIOR_INLAMNING_HOURS` are editable rows in the
 * settings screen ("Exam prior", "Assignment prior"). `syncCalendarExamsAndTasks`
 * used to write `isExam ? 20.0 : 5.0`, its own copy of those two numbers, so the
 * two settings were inert on the path that creates the records in the first
 * place. That path and `createTaskRecord` both ask here now, so there is one
 * home and nothing left to keep in sync.
 *
 * WITH A TITLE, a non-exam item takes the prior of the type the classifier gives it: a lab the "Lab prior", a
 * seminar or exercise the "Seminar prior", a hand-in the "Assignment prior", and anything that is none of those
 * the "General prior". Those three rows were stored, shown and read by nothing (P4-3), because every caller said
 * only 'exam' or 'assignment'. A runner-up type counts ("Lab 3 rapport" is a lab report), since the question is
 * how much work the item is, not which single word won. Without a title the answer is the Assignment prior, as
 * before.
 *
 * @param {string} kind 'exam' or 'assignment'
 * @param {string} [title] the item's title, when the caller has one
 * @returns {number} hours, always > 0
 */
function resolvePriorHours(kind, title) {
  var isExam = (kind === 'exam');
  var key = isExam ? 'PRIOR_TENTAMEN_HOURS'
    : ((title !== undefined && title !== null && String(title).trim()) ? _priorKeyForTitle(title) : 'PRIOR_INLAMNING_HOURS');
  var spec = _PARAM_BY_KEY[key];
  var def = (spec && typeof spec.def === 'number' && spec.def > 0) ? spec.def : (isExam ? 20 : 5);
  /* Not `COURSE_PRIORS[key].priorHours`, which is what this read first.
     `_applyParam` writes that map as a SIDE EFFECT of loading the policy
     store, so on a cold execution it still holds the compiled-in literal:
     the setting is stored, echoed back on the settings screen, and ignored
     by the path that creates the records. Measured -- with
     `prior_tenta_hours = 30` stored, an ingest that had not yet read the
     policies produced an exam worth 20 hours. `resolveBoundaryParam` loads
     the store itself, so it cannot be stale and cannot be a second home. */
  return resolveBoundaryParam(key, def);
}

/**
 * buildContainerFieldView — the knobs a course or group may override.
 *
 * Rows marked `container: true` are the ones that describe how much work a
 * particular course asks for, as opposed to how the week is shaped (sleep,
 * horizons) or how the day is shaped globally. The container spelling is the
 * row's first alias, which is the vocabulary containers already use — reading
 * it from the row rather than restating it here is what keeps this from
 * becoming yet another table that drifts.
 *
 * @param {Object=} storedContainerRules rules already on the container, if any
 * @returns {{fields:Array, groups:Array}}
 */
function buildContainerFieldView(storedContainerRules) {
  var stored = storedContainerRules || {};
  var fields = [], groupIds = [];
  for (var i = 0; i < PARAM_REGISTRY.length; i++) {
    var s = PARAM_REGISTRY[i];
    if (s.container !== true) continue;
    var containerKey = (s.alias && s.alias.length) ? s.alias[0] : s.key;
    // A container may have written either spelling; show whichever it has.
    var current = (stored[containerKey] !== undefined) ? stored[containerKey]
                : (stored[s.key] !== undefined ? stored[s.key] : s.def);
    fields.push({
      key: s.key,
      containerKey: containerKey,
      label: s.label,
      unit: s.unit || null,
      type: s.type,
      min: (s.min !== undefined ? s.min : null),
      max: (s.max !== undefined ? s.max : null),
      def: s.def,
      note: s.note,
      group: s.group,
      current: current,
      isSet: (stored[containerKey] !== undefined || stored[s.key] !== undefined)
    });
    if (groupIds.indexOf(s.group) === -1) groupIds.push(s.group);
  }
  var groups = [];
  for (var g = 0; g < PARAM_GROUPS.length; g++) {
    if (groupIds.indexOf(PARAM_GROUPS[g].id) === -1) continue;
    groups.push({ id: PARAM_GROUPS[g].id, title: PARAM_GROUPS[g].title, note: PARAM_GROUPS[g].note,
                  fields: fields.filter(function (f) { return f.group === PARAM_GROUPS[g].id; }) });
  }
  return { fields: fields, groups: groups };
}

/**
 * validatePolicyWrite — may this value be stored under this settings key?
 *
 * Lives here, beside the registry, so there is exactly one definition of what a
 * knob will accept. The write handler calls it rather than re-deriving bounds;
 * an earlier version reached for the private store index across a file
 * boundary, which silently degraded to "accept anything" when that index was
 * not in scope — the worst possible failure for a validator.
 *
 * @returns {{ok:boolean, spec:Object|null, reason:string|null, value:*}}
 */
function validatePolicyWrite(storeKey, rawValue, currentPolicies) {
  var verdict = _validatePolicyValue(storeKey, rawValue);

  /* A boundary key is not judged on its own. Whether it is legal depends on the
     sleep window, which is a different row — so a single-key validator cannot
     see the conflict that matters. `currentPolicies` is the SYSTEM_POLICIES bag
     with this write projected onto it; when the caller supplies it, the two are
     checked together. Optional, so every existing single-key caller keeps
     working, but the settings screen passes it (see handleSaveSystemSettings).

     Both directions, because both are reachable: a day window can be moved into
     the sleep window, and the sleep window can be moved onto a day window that
     is already stored. The second is the one a per-key check can never see. */
  var boundaryRelated = DAY_WINDOW_STORE_KEYS.indexOf(storeKey) !== -1
    || (typeof SLEEP_WINDOW_STORE_KEYS !== 'undefined' && SLEEP_WINDOW_STORE_KEYS.indexOf(storeKey) !== -1);
  if (verdict.ok && currentPolicies
      && boundaryRelated
      && typeof validateWakeWindowConsistency === 'function') {
    var projected = {};
    for (var pk in currentPolicies) {
      if (Object.prototype.hasOwnProperty.call(currentPolicies, pk)) projected[pk] = currentPolicies[pk];
    }
    projected[storeKey] = verdict.value;
    var cross = validateWakeWindowConsistency(projected);
    if (!cross.ok) {
      return { ok: false, spec: verdict.spec, reason: cross.reason, value: rawValue,
               conflicts: cross.keys };
    }
  }
  return verdict;
}

/** One key, one value: the shape and range check this always was. */
function _validatePolicyValue(storeKey, rawValue) {
  var spec = _PARAM_BY_STORE[storeKey] || null;
  if (!spec) {
    // Unknown to the registry. That is the caller's problem to accept or
    // reject; this function only judges values it knows the contract for.
    return { ok: true, spec: null, reason: null, value: rawValue };
  }
  if (spec.type === 'bool') {
    return { ok: true, spec: spec, reason: null, value: _coerceBool(rawValue, spec.def) };
  }
  if (spec.type === 'enum') {
    // refused, not defaulted: the user is told their value was not one of the choices
    var choice = _coerceParamValue(spec, rawValue);
    if (choice.ok) return { ok: true, spec: spec, reason: null, value: choice.value };
    return { ok: false, spec: spec, value: rawValue,
      reason: (spec.label || storeKey) + ' must be one of: ' + (spec.options || []).join(', ') + '.' };
  }
  if (spec.type === 'clock' || spec.type === 'hour') {
    // Time inputs submit 'HH:MM'; anything unparseable is refused rather than
    // quietly becoming the default, so the user is told their value was bad.
    //
    // The shape was the only thing checked, and "99:99" has the shape. It was
    // accepted, and `_coerceClock` — which guards no range either — stored it
    // as h:99, m:99, i.e. 6039 minutes past midnight. Every later comparison
    // against that number is arithmetic on a time that does not exist, and no
    // screen could tell it apart from a real one. Hour and minute are now
    // range-checked and the value is returned canonically zero-padded, so what
    // is stored is what a clock would show.
    var str = String(rawValue === undefined || rawValue === null ? '' : rawValue).trim();
    var tm = str.match(/^(\d{1,2})(?::(\d{1,2}))?$/);
    var hh = tm ? parseInt(tm[1], 10) : NaN;
    var mm = (tm && tm[2] !== undefined) ? parseInt(tm[2], 10) : 0;
    if (!tm || isNaN(hh) || isNaN(mm) || hh > 23 || mm > 59) {
      return { ok: false, spec: spec, value: rawValue,
        reason: (spec.label || storeKey) + ' must be a time such as 23:20 (hour 00–23, minutes 00–59).' };
    }
    return { ok: true, spec: spec, reason: null,
      value: ('0' + hh).slice(-2) + ':' + ('0' + mm).slice(-2) };
  }
  if (spec.type === 'int' || spec.type === 'number') {
    var n = Number(rawValue);
    if (rawValue === '' || rawValue === null || rawValue === undefined
        || isNaN(n) || !isFinite(n)) {
      return { ok: false, spec: spec, value: rawValue,
        reason: (spec.label || storeKey) + ' must be a number.' };
    }
    if (n === 0 && !spec.zeroOk) {
      return { ok: false, spec: spec, value: rawValue,
        reason: (spec.label || storeKey) + ' cannot be zero — leave it unset to use the default.' };
    }
    if ((spec.min !== undefined && n < spec.min) || (spec.max !== undefined && n > spec.max)) {
      var range = (spec.min !== undefined && spec.max !== undefined)
        ? (spec.min + ' and ' + spec.max)
        : (spec.min !== undefined ? ('at least ' + spec.min) : ('at most ' + spec.max));
      return { ok: false, spec: spec, value: rawValue,
        reason: (spec.label || storeKey) + ' must be between ' + range
              + (spec.unit ? ' ' + spec.unit : '') + '.' };
    }
    return { ok: true, spec: spec, reason: null, value: rawValue };
  }
  return { ok: true, spec: spec, reason: null, value: rawValue };
}

/** Turn a stored clock value into minutes past midnight, or null if it is not a time. */
function _clockToMin(raw) {
  var m = String(raw === undefined || raw === null ? '' : raw).trim().match(/^(\d{1,2})(?::(\d{1,2}))?$/);
  if (!m) return null;
  var h = parseInt(m[1], 10);
  var mi = (m[2] === undefined) ? 0 : parseInt(m[2], 10);
  if (isNaN(h) || isNaN(mi) || h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

/**
 * Is the sleep window a window?
 *
 * `validatePolicyWrite` judges one key at a time, and a span of time is not
 * visible in one key. The engine reads a sleep start later than its end as a
 * wrap past midnight — correct for the shipped 23:20–07:20 — so 08:00–07:20 was
 * accepted as a valid window claiming 23 hours 20 minutes of sleep, and the
 * save reported success. Nothing on the settings screen could show the user
 * what they had actually asked for.
 *
 * Two refusals live here. A zero-length window protects nothing. A window
 * longer than SLEEP_WINDOW_MAX_HOURS is nearly always a swapped bed time and
 * wake time rather than an intention, and acting on it silently would protect
 * a stretch of the day the user does not sleep through.
 *
 * @param {Object} policies - policy map keyed by STORE name — the object about
 *                            to be written, so a partial write is judged
 *                            against the values it will actually sit beside
 * @returns {{ok: boolean, reason: (string|null), startMin: (number|null),
 *            endMin: (number|null), lengthMin: (number|null)}}
 */
function validateSleepWindow(policies) {
  var src = policies || {};
  var startSpec = _lookupParam('SLEEP_START');
  var endSpec = _lookupParam('SLEEP_END');
  var startDef = (startSpec && startSpec.def) ? startSpec.def : '23:20';
  var endDef = (endSpec && endSpec.def) ? endSpec.def : '07:20';

  var startMin = _clockToMin(src.sleep_start !== undefined ? src.sleep_start : startDef);
  var endMin = _clockToMin(src.sleep_end !== undefined ? src.sleep_end : endDef);

  if (startMin === null || endMin === null) {
    return { ok: false, startMin: startMin, endMin: endMin, lengthMin: null,
      reason: 'The sleep window needs both a bed time and a wake time, such as 23:20 and 07:20.' };
  }
  if (startMin === endMin) {
    return { ok: false, startMin: startMin, endMin: endMin, lengthMin: 0,
      reason: 'Sleep cannot start and end at the same time — that window protects nothing. '
            + 'Set a different wake time.' };
  }

  // A start after the end wraps past midnight; a start before it does not.
  var lengthMin = (startMin > endMin)
    ? (24 * 60 - startMin) + endMin
    : endMin - startMin;

  // The registry row is the authority; this stands in only when the registry is
  // out of scope, the same way _examWaveNum falls back to EXAM_WAVE_DEFAULTS.
  var maxHours = 14;
  var maxSpec = _lookupParam('SLEEP_WINDOW_MAX_HOURS');
  if (maxSpec && typeof maxSpec.def === 'number' && isFinite(maxSpec.def)) maxHours = maxSpec.def;
  /* ...and the user's own ceiling where they set one. This read only the row's DEFAULT, so the setting saved,
     showed, and changed nothing: a 15-hour window stayed refused at any stored ceiling (P4-3). */
  var maxStored = (maxSpec && src[maxSpec.store] !== undefined && src[maxSpec.store] !== null && src[maxSpec.store] !== '')
    ? Number(src[maxSpec.store]) : NaN;
  if (isFinite(maxStored) && maxStored >= (maxSpec.min || 1) && maxStored <= (maxSpec.max || 24)) maxHours = maxStored;

  if (lengthMin > maxHours * 60) {
    return { ok: false, startMin: startMin, endMin: endMin, lengthMin: lengthMin,
      reason: 'A sleep window of ' + (lengthMin / 60).toFixed(1) + ' hours is longer than the '
            + maxHours + '-hour ceiling, so it was not saved. Check whether the bed time and the '
            + 'wake time were swapped, or whether one was meant to be AM rather than PM.' };
  }
  return { ok: true, reason: null, startMin: startMin, endMin: endMin, lengthMin: lengthMin };
}

/** 'HH:MM' from an hour-type default, which is stored as a string. */
function _hourToClock(v, def) {
  if (v === undefined || v === null || v === '') v = def;
  /* An 'hour' row is a NUMBER of hours and may now carry a fraction -- 9.5 is
     09:30 -- while a 'clock' row is the string "HH:MM". String(9.5) is "9.5",
     which the pattern below reads as the hour 9 and formats "09:00": the same
     dropped-minutes failure as `_coerceHour`, one layer out, on the formatter
     the settings screen and the debt message both bind to. A number is
     therefore converted from minutes rather than matched as text. */
  if (typeof v === 'number' && isFinite(v)) {
    var _tot = Math.round(v * 60);
    var _hh = Math.floor(_tot / 60) % 24;
    var _mm = _tot % 60;
    if (_hh < 0) _hh += 24;
    if (_mm < 0) _mm += 60;
    return ('0' + _hh).slice(-2) + ':' + ('0' + _mm).slice(-2);
  }
  var s = String(v);
  var m = s.match(/^(\d{1,2})(?::(\d{2}))?/);
  if (!m) return String(def);
  return ('0' + (parseInt(m[1], 10) % 24)).slice(-2) + ':' + (m[2] || '00');
}

/**
 * The waking window, derived from the sleep settings.
 *
 * The day window (`DAYTIME_START_HOUR` … `EVENING_END_HOUR`) says when study
 * *may* go; the sleep window says when it never may. They are separate settings
 * that nothing compared, so "Weekday day starts" set to 05:00 — a valid clock
 * time, and the only thing `validatePolicyWrite` checked — moved the start of
 * the day inside the sleep window, and `getFreeIntervalsForDay` offered its
 * first study slot at 05:00. Exactly one sleep check existed in the codebase,
 * on the engine's materialization path, so the module4 converter and the slot
 * picker had none. A boundary setting could hand the user study at 5am.
 *
 * Deliberately derived from the same two settings `_isInSleepWindow` reads, and
 * returning minutes-since-midnight so the two agree by construction rather than
 * by both happening to be right. `contiguous` is false when the waking window
 * itself wraps midnight (sleep 01:00–06:00 leaves two waking stretches), because
 * a single day-window clamp cannot express that — callers must not pretend it
 * can.
 */
function resolveWakeBounds(policies) {
  var p = policies;
  if (!p) { try { p = getSystemPolicies(); } catch (e) { p = {}; } }
  p = p || {};

  var startSpec = _lookupParam('SLEEP_START');
  var endSpec = _lookupParam('SLEEP_END');
  // The registry row is the authority on the default, the same way _examWaveNum
  // treats EXAM_WAVE_DEFAULTS; 23:20/07:20 stand in only when it is out of scope.
  var bedDefault = _clockMinFromStored(startSpec ? startSpec.def : null);
  if (bedDefault === null) bedDefault = 23 * 60 + 20;
  var wakeDefault = _clockMinFromStored(endSpec ? endSpec.def : null);
  if (wakeDefault === null) wakeDefault = 7 * 60 + 20;

  var wakeMin = (_numOr(p.SLEEP_END_HOUR, Math.floor(wakeDefault / 60)) * 60)
              + _numOr(p.SLEEP_END_MIN, wakeDefault % 60);
  var bedMin = (_numOr(p.SLEEP_START_HOUR, Math.floor(bedDefault / 60)) * 60)
             + _numOr(p.SLEEP_START_MIN, bedDefault % 60);

  // start === end protects nothing; read as "no sleep window", the same way
  // _isInSleepWindow reads it, rather than as a window covering the whole day.
  if (wakeMin === bedMin) return { wakeMin: 0, bedMin: 24 * 60, contiguous: true, enforced: false };

  return { wakeMin: wakeMin, bedMin: bedMin, contiguous: wakeMin < bedMin, enforced: true };
}

/** A finite number from a policy bag, or the fallback. */
function _numOr(v, fallback) {
  return (typeof v === 'number' && isFinite(v)) ? v : fallback;
}

/** The store keys that describe the day window, and the sleep window. */
var DAY_WINDOW_STORE_KEYS = ['daytime_start', 'daytime_end', 'weekend_start', 'evening_triage_cap'];
var SLEEP_WINDOW_STORE_KEYS = ['sleep_start', 'sleep_end'];

/** Minutes since midnight for a stored 'HH:MM' (or an hour type's number). */
function _clockMinFromStored(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number' && isFinite(v)) return Math.round(v * 60);
  var m = String(v).match(/^(\d{1,2})(?::(\d{2}))?/);
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + (m[2] === undefined ? 0 : parseInt(m[2], 10));
}

/**
 * Does this set of boundary settings leave the sleep window intact?
 *
 * The rule is one sentence: the day window may narrow the waking hours, never
 * widen them. Both endpoints of every day-window key must fall outside the
 * sleep window, so neither "day starts at 05:00" nor "nothing later than 23:59"
 * can be stored. Checked as a *set*, because the value being written and the
 * ones already stored decide it together — lowering the wake time can put an
 * untouched day start inside the sleep window.
 *
 * Only the endpoints are compared, not the span, because a day window that
 * straddles the sleep window (sleep 01:00–06:00, day 00:00–23:00) is a shape
 * this codebase has no way to honour, and refusing it as "your day range
 * contains your sleep range" is a clearer answer than silently clamping.
 *
 * @param {Object} stored - a SYSTEM_POLICIES-shaped bag (storage keys)
 */
function validateWakeWindowConsistency(stored) {
  var src = stored || {};
  var wake = resolveWakeBounds({
    SLEEP_START_HOUR: Math.floor(_numOr(_clockMinFromStored(src.sleep_start), 1400) / 60),
    SLEEP_START_MIN: _numOr(_clockMinFromStored(src.sleep_start), 1400) % 60,
    SLEEP_END_HOUR: Math.floor(_numOr(_clockMinFromStored(src.sleep_end), 440) / 60),
    SLEEP_END_MIN: _numOr(_clockMinFromStored(src.sleep_end), 440) % 60
  });
  if (!wake.enforced) return { ok: true, reason: null, keys: [] };

  var sleepStart = wake.bedMin, sleepEnd = wake.wakeMin;
  var inSleep = function (min) {
    if (min === null) return false;
    return (sleepStart > sleepEnd)
      ? (min >= sleepStart || min < sleepEnd)      // wraps midnight, the normal case
      : (min >= sleepStart && min < sleepEnd);     // a same-day window such as 01:00-06:00
  };

  var bad = [];
  for (var i = 0; i < DAY_WINDOW_STORE_KEYS.length; i++) {
    var k = DAY_WINDOW_STORE_KEYS[i];
    if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
    var min = _clockMinFromStored(src[k]);
    if (inSleep(min)) bad.push({ store: k, value: src[k], min: min });
  }
  if (!bad.length) return { ok: true, reason: null, keys: [] };

  var label = function (storeKey) {
    var spec = _PARAM_BY_STORE[storeKey];
    return (spec && spec.label) ? spec.label : storeKey;
  };
  var clock = function (min) {
    return ('0' + Math.floor(min / 60)).slice(-2) + ':' + ('0' + (min % 60)).slice(-2);
  };
  var reason = bad.map(function (b) {
    return '"' + label(b.store) + '" was set to ' + clock(b.min)
         + ', which is inside your sleep window (' + clock(sleepStart) + '–' + clock(sleepEnd) + ').';
  }).join(' ')
  + ' Study is never placed while you are asleep, so this would either be ignored or break that '
  + 'promise. Either move it outside the sleep window, or change your sleep window first.';

  return { ok: false, reason: reason, keys: bad.map(function (b) { return b.store; }) };
}

/** The control a param renders as, derived so no row has to declare it twice. */
function _paramControl(spec) {
  if (spec.control) return spec.control;
  if (spec.type === 'bool') return 'toggle';
  if (spec.type === 'clock' || spec.type === 'hour') return 'time';
  if (spec.type === 'enum') return 'select';   // a fixed set of choices (row.options); NOT a numeric stepper
  return 'stepper';
}
function _paramStep(spec) {
  if (spec.type === 'int') return 1;
  if (spec.type === 'number') return (spec.def % 1 !== 0) ? 0.5 : 1;
  return 1;
}

/**
 * buildParamRegistryView — everything the settings screen needs to render
 * itself, derived from PARAM_REGISTRY.
 *
 * This exists because the screen used to keep its own hand-written copy of the
 * registry (webapp.html's GLOBAL_POLICY_SCHEMA: labels, ranges, defaults and
 * section ids, duplicated). Copies drift: three knobs — default_preread_min,
 * default_review_min and exam_taper_max_min — were registered and honoured by
 * the engine but absent from that copy, so they could never be edited from the
 * app. Generating the screen from the table makes that class of bug impossible
 * rather than merely fixed.
 *
 * @param {Object} stored   - the raw SYSTEM_POLICIES map (storage-keyed)
 * @param {Object} effective- optional; getSystemPolicies() output
 */
function buildParamRegistryView(stored, effective) {
  stored = stored || {};
  /* WHAT ALL-IN REPLACES (2026-10-01): Settings said "Maximum chunks per day 4: the hard limit no day may exceed" and
     "Weekday day starts 08:00: earlier gaps are ignored" while All-in planned 13.5 h days from 07:35. While All-in is on,
     these rows say what the planner uses instead (resolvePolicy's ALL-IN MODE block is the one source of the list). */
  var _allInOn = stored.all_in_mode === true || stored.all_in_mode === 'true';
  var _allInLifts = {
    MAX_CHUNKS_PER_DAY: 'All-in is on: a day holds as many blocks as its free time allows (up to 16).',
    BASELINE_CHUNKS_PER_DAY: 'All-in is on: every day aims for as much as its free time allows.',
    DAYTIME_START_HOUR: 'All-in is on: the day starts when you wake up.',
    WEEKEND_START_HOUR: 'All-in is on: weekends start when you wake up too.',
    DAYTIME_END_HOUR: 'All-in is on: the day runs to "Absolute latest end", evenings are normal time.',
    EXAM_TAPER_HOURS: 'All-in is on: the day before an exam is study time (the grace before the sitting still holds).',
    FATIGUE_CAP_HOURS_1: 'All-in is on: the pace you pick does not cap the day.',
    FATIGUE_CAP_HOURS_2: 'All-in is on: the pace you pick does not cap the day.',
    FATIGUE_CAP_HOURS_3: 'All-in is on: the pace you pick does not cap the day.',
    FATIGUE_CAP_HOURS_4: 'All-in is on: the pace you pick does not cap the day.',
    FATIGUE_CAP_HOURS_5: 'All-in is on: the pace you pick does not cap the day.'
  };
  /* WHAT THE PACE REPLACES (Q103): with All-in off, the pace's own hours are the day's limit, so "Maximum chunks per
     day" is set aside while Push is the pace (a Push day goes past it, and is always full); Light and Standard keep it.
     Said on the row, like All-in's. */
  var _paceLifts = {};
  try {
    if (!_allInOn && typeof resolvePlanPace === 'function' && resolvePlanPace(effective || null).mode === 'push') {
      var _pn = resolvePlanPace(effective || null);
      var _pName = { light: 'Light', standard: 'Standard', push: 'Push' }[_pn.mode] || 'Standard';
      var _pH = Math.floor(_pn.limitMin / 60), _pM = _pn.limitMin % 60;
      var _pWords = (_pH ? _pH + ' h' : '') + (_pH && _pM ? ' ' : '') + (_pM ? _pM + ' min' : '');
      _paceLifts.MAX_CHUNKS_PER_DAY = 'Your pace sets the day: ' + _pName + ', ' + _pn.limitChunks + ' blocks a day (' + _pWords
        + '), from "Study hours on a ' + _pName + ' day", past this limit. Light and Standard keep it.';
      if (_pn.mode === 'push') _paceLifts.BASELINE_CHUNKS_PER_DAY = 'Your pace sets the day: Push, every day aims for its full hours.';
    }
  } catch (ePaceView) {}
  var eff = effective || null;

  var groups = {};
  for (var g = 0; g < PARAM_GROUPS.length; g++) {
    var grp = PARAM_GROUPS[g];
    groups[grp.id] = { id: grp.id, order: grp.order, title: grp.title, note: grp.note, params: [] };
  }

  for (var i = 0; i < PARAM_REGISTRY.length; i++) {
    var spec = PARAM_REGISTRY[i];
    var target = groups[spec.group];
    if (!target) continue; // no group declared: nothing to render it into

    // The value the control binds to. Clock/hour knobs surface as 'HH:MM' so
    // they can bind straight to <input type="time">; everything else is raw.
    var current;
    if (spec.type === 'clock') {
      current = _hourToClock(stored[spec.store], spec.def);
    } else if (spec.type === 'hour') {
      current = _hourToClock(stored[spec.store], spec.def);
    } else {
      var raw = stored[spec.store];
      current = (raw === undefined || raw === null || raw === '') ? spec.def : raw;
    }

    target.params.push({
      key: spec.key,
      store: spec.store,
      type: spec.type,
      control: _paramControl(spec),
      options: spec.options || null,
      step: _paramStep(spec),
      label: spec.label,
      unit: spec.unit || null,
      min: (spec.min !== undefined) ? spec.min : null,
      max: (spec.max !== undefined) ? spec.max : null,
      def: spec.def,
      zeroOk: !!spec.zeroOk,
      // True when leaving the knob alone does not mean "use this number" but
      // "let the engine decide per event". The screen must say which, because
      // a value shown in the box is otherwise indistinguishable from one in
      // force — the confusion this whole knob was rebuilt to remove.
      autoWhenUnset: !!spec.autoWhenUnset,
      tier: spec.tier || 'primary',
      note: spec.note || null,
      // False on a row nothing reads (P4-3). The screen says so beside the control, rather than letting a saved
      // value look like one in force; probe_p4_knobs.js fails any editable row that is neither proven nor declared.
      inForce: spec.inForce !== false,
      // replaced while All-in is on (and in force again when it is off): why, in words; else null
      liftedBy: (_allInOn && _allInLifts[spec.key]) || _paceLifts[spec.key] || null,
      // The validator's reason when the STORED value is one the engine replaces with its default (P4-4), else null:
      // the same judge as the save door, so the screen can say "not used" instead of showing it as if in force.
      rejected: (function () {
        var sv = spec.store ? stored[spec.store] : undefined;
        if (sv === undefined || sv === null || sv === '' || typeof _validatePolicyValue !== 'function') return null;
        var verdict = _validatePolicyValue(spec.store, sv);
        return (verdict && verdict.ok === false) ? (verdict.reason || 'not a valid value') : null;
      })(),
      editable: !!spec.store,
      aliases: spec.alias || [],
      current: current,
      isSet: (spec.store && stored[spec.store] !== undefined && stored[spec.store] !== null && stored[spec.store] !== ''),
      // What the engine actually resolved, which differs from `current` when a
      // stored string was rejected as out of range or unparseable. Surfacing
      // both is the difference between "your setting saved" and "your setting
      // was ignored" — previously indistinguishable from the UI.
      effectiveValue: (eff && eff[spec.key] !== undefined) ? eff[spec.key] : null
    });
  }

  var list = [];
  for (var id in groups) {
    if (!Object.prototype.hasOwnProperty.call(groups, id)) continue;
    if (groups[id].params.length === 0) continue; // empty group renders nothing
    groups[id].params.sort(function (a, b) { return (a.tier === 'primary' ? 0 : 1) - (b.tier === 'primary' ? 0 : 1); });
    list.push(groups[id]);
  }
  list.sort(function (a, b) { return a.order - b.order; });

  return {
    groups: list,
    // ── What a GROUP cannot hold, published with the registry ─────────────
    // The Inspector's group scope has controls whose value no group can keep,
    // and it must refuse them in the tier's own words rather than a second copy
    // of them kept in the client. The settings reply already carries this view,
    // so the table travels with it — the same way the event-type vocabulary
    // travels with `get_event_types` for the type tier.
    containerRefusals: CONTAINER_TIER_REFUSALS,
    paramCount: PARAM_REGISTRY.length,
    editableCount: PARAM_REGISTRY.filter(function (s) { return !!s.store; }).length,
    setCount: list.reduce(function (n, g) {
      return n + g.params.filter(function (p) { return p.isSet; }).length;
    }, 0)
  };
}

/** Every default, derived from the registry — cannot drift from it. */
var GLOBAL_DEFAULTS = (function () {
  var d = {};
  for (var i = 0; i < PARAM_REGISTRY.length; i++) _applyParam(d, PARAM_REGISTRY[i], undefined);
  return d;
})();

/** Storage keys the settings UI may persist, derived from the registry. */
var GLOBAL_POLICY_SCHEMA_KEYS = (function () {
  var keys = [];
  for (var i = 0; i < PARAM_REGISTRY.length; i++) {
    if (PARAM_REGISTRY[i].store) keys.push(PARAM_REGISTRY[i].store);
  }
  return keys;
})();

/**
 * Rule keys on a container that describe *structure* rather than behaviour.
 * The cascade merges every other rule key generically; these are matching
 * metadata that must not leak into a resolved policy.
 */
// Keys a container may not decide. The first three describe the container
// itself. The last two describe the event KIND, and the type layer is their
// only home: a lecture gets a pre-read and a lab does not because of what they
// ARE, not because of which course container happened to match. They are
// listed here as well as dropped in createContainerRecord because containers
// also arrive straight from SYSTEM_BUILTIN_CONTAINERS, and because the exam
// type's `hasPreread: false` has to survive every door a rules bag can come
// through — including records written before this rule existed.
var CONTAINER_STRUCTURAL_RULE_KEYS = {
  courseDetectionTokens: true, matchTokens: true, priority: true,
  hasPreread: true, hasReview: true
};

/**
 * Coerce and range-check one incoming value against a registry spec.
 * Returns { ok: false } when the value is not a usable setting, so callers
 * can leave the existing value alone rather than write junk.
 *
 * This is the single validation implementation for every tier of the
 * hierarchy — system policies, containers, courses, and instance overrides
 * all funnel through it, because four copies of this logic is how the
 * original four-sources-of-defaults problem started.
 */
function _coerceParamValue(spec, v) {
  if (spec.type === 'bool') return { ok: true, value: _coerceBool(v, spec.def) };
  if (spec.type === 'enum') {
    var ev = String(v == null ? '' : v).trim().toLowerCase();
    return (Array.isArray(spec.options) && spec.options.indexOf(ev) !== -1) ? { ok: true, value: ev } : { ok: false };
  }
  if (spec.type !== 'int' && spec.type !== 'number') return { ok: false };

  var n = Number(v);
  if (isNaN(n) || !isFinite(n)) return { ok: false };
  if (n === 0 && !spec.zeroOk) return { ok: false };
  if (spec.min !== undefined && n < spec.min) return { ok: false };
  if (spec.max !== undefined && n > spec.max) return { ok: false };
  return { ok: true, value: (spec.type === 'int') ? Math.round(n) : n };
}

/**
 * Merge one container's rule bag into a policy under construction.
 *
 * This is the cascade's only write path, and it is deliberately generic: the
 * old version hardcoded four field names, so a container could only ever
 * influence pre-read and review — every other knob in the registry was
 * unreachable per-container no matter what the UI offered. Merging by lookup
 * makes every registered parameter settable at every tier for free.
 *
 * Unregistered keys (`maxDailyChunks`, `hardness`, `cognitiveLoad`, …) are
 * domain rules that live outside the registry and pass through untouched, so
 * the extension point that already existed keeps working.
 */
function _mergeContainerRules(target, rules) {
  if (!rules) return;
  for (var k in rules) {
    if (!Object.prototype.hasOwnProperty.call(rules, k)) continue;
    if (CONTAINER_STRUCTURAL_RULE_KEYS[k]) continue;
    var v = rules[k];
    if (v === undefined || v === null) continue;

    var spec = _lookupParam(k);
    if (!spec) {
      target[k] = v;   // unregistered domain rule — pass through
      continue;
    }
    var c = _coerceParamValue(spec, v);
    if (!c.ok) continue;

    // Write both spellings. A container saying `prereadMins` and the policy
    // object saying `DEFAULT_PREREAD_MIN` are the same knob, and letting them
    // hold different values is the exact drift this registry exists to stop.
    target[spec.key] = c.value;
    if (k !== spec.key) target[k] = c.value;
  }
}

var _policyCache = null;
function invalidatePolicyCache() { _policyCache = null; }

function getSystemPolicies() {
  if (_policyCache) return _policyCache;
  var stored = {};
  try {
    if (typeof PropertiesService !== "undefined" && PropertiesService.getScriptProperties) {
      var raw = PropertiesService.getScriptProperties().getProperty("SYSTEM_POLICIES");
      if (raw) stored = JSON.parse(raw);
    }
  } catch(e) {}

  var merged = Object.assign({}, GLOBAL_DEFAULTS);

  // One pass over the registry replaces what used to be twenty hand-written
  // if-statements plus five COURSE_PRIORS assignments. Anything added to
  // PARAM_REGISTRY is ingested here for free, and coercion is centralised in
  // _applyParam — which also closes two holes this block used to have:
  // Boolean("false") is true, and Number("abc") is NaN.
  for (var _i = 0; _i < PARAM_REGISTRY.length; _i++) {
    var spec = PARAM_REGISTRY[_i];
    if (!spec.store) continue;
    _applyParam(merged, spec, stored[spec.store]);
  }

  _policyCache = merged;
  return _policyCache;
}

var COURSE_RULES = {
  // Course-specific overrides (extensible map)
  // "AI": { maxDailyChunks: 2 },
  // "Matris": { maxDailyChunks: 2 },
  // "Prestanda": { maxDailyChunks: 2 }
};

/* THE CUTOVER FLAG IS RETIRED (2026-09-21, one-engine consolidation, Phase 1).
 *
 * `USE_NEW_SCHEDULING_ENGINE` chose between `runNewSchedulingEngine()` and the
 * legacy generator/converter across twelve call sites. It was compiled `true`
 * here and nothing ever wrote it, so every `else` arm behind it was
 * unreachable -- which made "dead code" a claim about a constant rather than a
 * fact about the program. Retiring the constant is what turned that claim into
 * structure: the legacy arms were deleted along with it, so there is no second
 * path left for a reader to believe in.
 *
 * It is deliberately NOT kept as a `false` constant or a stub. A flag whose only
 * writer is a source edit is not a rollback mechanism, and leaving it in place
 * would invite exactly the re-gating this removed. `runNewSchedulingEngine()` is
 * the single production path.
 *
 * Looking for the old path? It is archived under scratch/retired_backend/,
 * outside the Apps Script push path (rootDir is scratch_inspect).
 */

/**
 * Pragmatic Policy Cascade (Zero SaaS Bloat):
 * Direct single-level fallback lookup:
 * eventOverride ?? courseRule[course] ?? categoryDefaults[type] ?? GLOBAL_DEFAULTS
 */
/**
 * Keys that make an override bag self-identifying without being registered
 * parameters: the on/off switches and the domain rules that live outside the
 * registry.
 */
var OVERRIDE_CONTROL_KEYS = {
  type: true, title: true, notes: true, locked: true,
  hasPreread: true, hasReview: true, skipPreread: true, skipReview: true,
  hardness: true, cognitiveLoad: true, maxDailyChunks: true
};

/**
 * Distinguish "a rule bag for this event" from "a map keyed by event id".
 *
 * This used to be a hardcoded list of seven key names, so an override that
 * set anything else — a chunk length, a break, a taper window — was silently
 * discarded and the per-event controls in the inspector appeared to do
 * nothing outside pre-read and review. Deriving the test from the registry
 * means every knob added to PARAM_REGISTRY is instantly overridable, and the
 * list of accepted names can no longer fall behind the code.
 */
function _looksLikeRuleBag(o) {
  for (var k in o) {
    if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
    if (OVERRIDE_CONTROL_KEYS[k]) return true;
    if (_lookupParam(k)) return true;
  }
  return false;
}

/**
 * Merge a resolved container chain into a policy bag, root first so the leaf
 * wins. Extracted from `resolvePolicy` so that the resolver and the planner's
 * per-course rhythm map merge a chain with the same code: two copies of this
 * would be two answers to what a group asked for, which is the defect the map
 * exists to remove.
 *
 * @param {Object} base        bag already holding the system and course tiers
 * @param {Object} chainResult what `resolveEventContainerChain` returned
 */
function _mergeContainerChainInto(base, chainResult) {
  if (chainResult && Array.isArray(chainResult.chain) && chainResult.chain.length > 0) {
    for (var cIdx = 0; cIdx < chainResult.chain.length; cIdx++) {
      var cNode = chainResult.chain[cIdx];
      if (cNode) _mergeContainerRules(base, cNode.rules);
    }
    base.chain = chainResult.chain;
    base.leafContainer = chainResult.leafContainer;
    if (chainResult.leafContainer && chainResult.leafContainer.rules) {
      base.containerDefaultPrereadMins = chainResult.leafContainer.rules.prereadMins;
      base.containerDefaultReviewMins = chainResult.leafContainer.rules.reviewMins;
      base.courseDefaultPrereadMins = base.containerDefaultPrereadMins;
    }
  }
}

function resolvePolicy(eventId, course, type, eventOverrides, eventSummary) {
  // Support flexible argument signatures: resolvePolicy(title, course, overrides)
  if (typeof type === 'object' && type !== null && !eventOverrides) {
    eventOverrides = type;
    type = null;
  }

  var override = null;
  if (eventOverrides && typeof eventOverrides === "object") {
    if (eventId && eventOverrides[eventId]) {
      override = eventOverrides[eventId];
    } else if (_looksLikeRuleBag(eventOverrides)) {
      override = eventOverrides;
    }
  }
  if (!override && eventId && typeof getOverrideRecord === "function") {
    try { override = getOverrideRecord(eventId); } catch(e) {}
  }
  
  // Academic category lookup
  var cat = null;
  var typeKey = type || (override && override.type) || eventSummary || "";
  if (typeKey && typeof classifyAcademicEvent === "function") {
    cat = classifyAcademicEvent(typeKey);
  }
  var catRule = (type && typeof EVENT_RULES !== "undefined" && EVENT_RULES[type]) ? EVENT_RULES[type] : null;

  var base = Object.assign({}, getSystemPolicies(), catRule || {});
  
  // Academic cluster defaults from category
  if (cat) {
    // Only behaviour flags come from the event type. Its declared range is a
    // BOUND on the length, never the length itself: assigning prereadMins from
    // prereadMinMin here made the global "Default pre-read" unreachable for
    // every event whose type declares a band — which is every shipped type —
    // and made the resolved number disagree with what the placer actually used.
    base.hasPreread = cat.hasPreread !== false;
    base.hasReview = cat.hasReview !== false;
    base.generatesMissedDebt = cat.generatesMissedDebt === true;
    // `canCollide` was declared by all six shipped types and offered by the
    // type editor ("May be double-booked") while this block copied only the
    // other three — so the setting was stored, shown, and then dropped here.
    // It now reaches the resolved policy. Nothing in the scheduler reads it
    // yet: that is a separate, still-open gap, and it is written down rather
    // than implied. What is fixed here is that the answer exists at all.
    base.canCollide = cat.canCollide === true;

    // ── The type's own numbers, through the one registry lookup ───────────
    // The block above copies five booleans by name and nothing else, so every
    // numeric field an event type declares — the taper window, the taper cap,
    // the quiet buffer before an occasion — was stored, validated, echoed back
    // to the type editor, and read by nobody. A user who creates "Laboration"
    // with a two-day taper got a type that saved the number and behaved as if
    // it had not. Same shape as the CoursePolicy bug: two tiers for one
    // concept, where the tier the app writes is the one that discards.
    //
    // `_lookupParam` normalises case and underscores away, so a type's
    // `examTaperHours` and the registry's `EXAM_TAPER_HOURS` are recognised as
    // one knob, and `_coerceParamValue` stays the single validator. Only the
    // `exam` group is mapped: the `preparation` fields are the RANGE a
    // pre-read is chosen inside, not the length itself, and writing them onto
    // the policy is the bug the comment above records.
    if (typeof EVENT_TYPE_RULE_FIELDS !== 'undefined' && EVENT_TYPE_RULE_FIELDS) {
      for (var tfi = 0; tfi < EVENT_TYPE_RULE_FIELDS.length; tfi++) {
        var tField = EVENT_TYPE_RULE_FIELDS[tfi];
        if (!tField || tField.group !== 'exam') continue;
        var tSpec = (typeof _lookupParam === 'function') ? _lookupParam(tField.key) : null;
        if (!tSpec || tSpec.key === tField.key || tSpec.autoWhenUnset) continue;
        var tRaw = cat[tField.key];
        if (tRaw === undefined || tRaw === null || tRaw === '') continue;
        var tCoerced = _coerceParamValue(tSpec, tRaw);
        if (!tCoerced.ok) continue;
        base[tSpec.key] = tCoerced.value;
      }
    }
  }
  // An event nobody could classify still gets a complete answer rather than an
  // undefined one: it takes a pre-read and a review, which is what the
  // unclassified default type says. Named here so the fallback is visible.
  else {
    base.hasPreread = DEFAULT_PREP_FLAGS.hasPreread;
    base.hasReview = DEFAULT_PREP_FLAGS.hasReview;
    base.canCollide = DEFAULT_PREP_FLAGS.canCollide;
  }

  // Sharded course record from assignment_state.js (COURSE:<courseId>) or in-memory COURSE_RULES
  var courseRule = null;
  var courseKey = course ? String(course).trim().toUpperCase() : null;
  if (courseKey && typeof getCoursePolicyRecord === "function") {
    try { courseRule = getCoursePolicyRecord(courseKey); } catch(e) {}
  }
  if (!courseRule && courseKey && typeof COURSE_RULES !== "undefined" && COURSE_RULES[courseKey]) {
    courseRule = COURSE_RULES[courseKey];
  }
  if (courseRule) {
    Object.assign(base, courseRule);

    // ── The CoursePolicy tier now speaks the registry's vocabulary ──────
    // This `Object.assign` used to be the whole story, and that was the bug:
    // it copies whatever the course record holds onto `base` verbatim, so a
    // CoursePolicy field spelled the way a course writes it (`chunkDurationMin`)
    // sat BESIDE the key the engine reads (`CHUNK_DURATION_MIN`) instead of on
    // it. The setting was stored, echoed back to the Inspector, and inert.
    //
    // The container tier never had this problem. `_mergeContainerRules` runs
    // every rule through `_lookupParam` and `_coerceParamValue`, so a container
    // rule spelled `chunkDurationMin` resolved correctly. Two tiers for one
    // concept, two behaviours — and the Inspector's course scope writes the
    // CoursePolicy, which was the broken one. This pass gives the course tier
    // the same lookup, through the same validator, so there is one answer.
    //
    // `autoWhenUnset` rows are skipped deliberately. Those are the two
    // preparation lengths, whose tier walk is owned by `_markPrepLength` /
    // `_firstChosenPrepValue` a few lines below — it reads the stored global
    // out of `base[spec.key]` on purpose, so writing a course value there would
    // make a course's pre-read look like a global setting somebody stored.
    for (var ck in courseRule) {
      if (!Object.prototype.hasOwnProperty.call(courseRule, ck)) continue;
      var ckSpec = _lookupParam(ck);
      if (!ckSpec || ckSpec.key === ck || ckSpec.autoWhenUnset) continue;
      var ckRaw = courseRule[ck];
      if (ckRaw === undefined || ckRaw === null) continue;
      var ckCoerced = _coerceParamValue(ckSpec, ckRaw);
      if (!ckCoerced.ok) {
        // A value the registry refuses must not be left sitting on the resolved
        // policy under its course spelling either, or a screen can read it back
        // and present a number the engine is not using.
        if (ck !== ckSpec.key) delete base[ck];
        continue;
      }
      base[ckSpec.key] = ckCoerced.value;
    }

    if (courseRule.hasPreread !== undefined) base.hasPreread = courseRule.hasPreread;
    if (courseRule.defaultPrereadMins !== undefined) base.prereadMins = courseRule.defaultPrereadMins;
    if (courseRule.hasReview !== undefined) base.hasReview = courseRule.hasReview;
    if (courseRule.defaultReviewMins !== undefined) base.reviewMins = courseRule.defaultReviewMins;
    base.courseDefaultPrereadMins = courseRule.defaultPrereadMins;
    base.courseDefaultReviewMins = courseRule.defaultReviewMins;
  }

  // ════════════════════════════════════════════════════════════════
  // SINGLE-PARENT PROTOTYPE CONTAINER CASCADE
  // Walk prototype chain from root to leaf and deep-merge rules
  // ════════════════════════════════════════════════════════════════
  //
  // WHAT THE CONTAINER CHAIN IS SEARCHED WITH, AND WHY IT IS REPORTED
  //
  // The chain is matched on ONE string, and the fallback order is
  // `eventSummary || type || eventId`. That order is deliberate — the event's
  // own name is the only thing that can match a group the user defined with
  // words, the type id is a code-shaped word (`lab`, `study_block`) that only a
  // group written against it will match, and a calendar id matches nothing at
  // all.
  //
  // The hazard is that leaving the summary out is SILENT. Three callers in this
  // codebase passed the type and no title, so the chain was searched for the
  // literal string "exam" or "study_block" while the planner — which does pass
  // the title — searched for the event. A group matched by `matchTokens`, which
  // is how a group is normally defined, applied to the blocks that were built
  // and not to what the screens said about them. Nothing errored, and both
  // answers looked reasonable on their own.
  //
  // Reporting the basis does not fix a caller that forgets; it makes forgetting
  // visible. A screen or a test can now tell "no group matched this event" from
  // "the chain was never asked about this event".
  var chainResult = null;
  var searchTitle = eventSummary || type || eventId;
  var searchedWith = eventSummary ? 'title' : (type ? 'type' : 'id');
  if (typeof resolveEventContainerChain === "function") {
    try {
      chainResult = resolveEventContainerChain(searchTitle, courseKey);
    } catch(e) {}
  }
  _mergeContainerChainInto(base, chainResult);
  // Always present, matched or not, so a reader can ask the question without
  // first having to know whether a chain was returned.
  //
  // `matched` counts USER objects only. A built-in category is a seat, not a
  // decision — `cat_lab` carries `matchTokens: ['lab', …]` precisely so that an
  // event typed as a lab lands somewhere, and it carries no rules at all. A
  // search by kind therefore always "matches" its own category and never
  // matches a group the user defined with words, which is exactly the
  // distinction worth reporting: `searchedBy: 'type'` means no group of yours
  // was consulted, however many objects the chain came back with.
  var _leaf = base.leafContainer || null;
  base.containerMatch = {
    searchedWith: searchTitle || null,
    searchedBy: searchedWith,
    leafId: (_leaf && _leaf.id) || null,
    leafIsBuiltin: !!(_leaf && _leaf.isBuiltin),
    matched: !!(_leaf && _leaf.id !== 'root' && !_leaf.isBuiltin)
  };

  // Instance override overlay (highest precedence)
  var isOverridden = false;
  var overriddenFields = [];
  if (override) {
    Object.assign(base, override);

    // An override arrives from the inspector UI, which writes the same
    // camelCase vocabulary as container rules. Without this pass a knob set
    // per-event landed on a camelCase key nothing reads — which is why only
    // pre-read and review ever appeared to be overridable.
    for (var oKey in override) {
      if (!Object.prototype.hasOwnProperty.call(override, oKey)) continue;
      var oVal = override[oKey];
      if (oVal === undefined || oVal === null) continue;
      var oSpec = _lookupParam(oKey);
      if (!oSpec || !oSpec.key) continue;
      var oCanon = oSpec.key;
      if (oCanon !== oKey) {
        var oCoerced = _coerceParamValue(oSpec, oVal);
        if (!oCoerced.ok) continue;
        base[oCanon] = oCoerced.value;
      }
      // ── PROVENANCE, WHICH THIS PASS NEVER RECORDED ──────────────────────
      //
      // `overriddenFields` is how the cascade is attributed on screen:
      // plan_explainer.js walks the container chain, then credits every name in
      // this list to "This event", and calls whatever is left a System default
      // (plan_explainer.js:253). Only the four by-name rows BELOW appended to
      // it, so no registry knob ever got credited — a chunk or break set at
      // This Event was explained as "System default": the user's own decision
      // attributed to the tier underneath it, while the value really was in
      // force. The screen did not just omit the reason; it named the wrong one,
      // which is worse than saying nothing.
      //
      // The two `autoWhenUnset` rows are skipped on purpose. Their canonical key
      // is one nothing reads — the engine reads `prereadMins` / `reviewMins`,
      // which the by-name rows below mark — so crediting it here would be the
      // same lie pointing the other way: claiming a decision that changes
      // nothing.
      if (oCanon === 'DEFAULT_PREREAD_MIN' || oCanon === 'DEFAULT_REVIEW_MIN') continue;
      isOverridden = true;
      if (overriddenFields.indexOf(oCanon) === -1) overriddenFields.push(oCanon);
    }

    if (override.skipPreread !== undefined) {
      base.hasPreread = !(override.skipPreread === true || override.skipPreread === "true");
      isOverridden = true;
      overriddenFields.push("hasPreread");
    }
    if (override.prereadMins !== undefined && override.prereadMins > 0) {
      base.prereadMins = parseInt(override.prereadMins, 10);
      isOverridden = true;
      overriddenFields.push("prereadMins");
    }
    if (override.skipReview !== undefined) {
      base.hasReview = !(override.skipReview === true || override.skipReview === "true");
      isOverridden = true;
      overriddenFields.push("hasReview");
    }
    if (override.reviewMins !== undefined && override.reviewMins > 0) {
      base.reviewMins = parseInt(override.reviewMins, 10);
      isOverridden = true;
      overriddenFields.push("reviewMins");
    }
  }
  base.isInstanceOverridden = isOverridden;
  base.overriddenFields = overriddenFields;

  // ════════════════════════════════════════════════════════════════
  // WAS A PREPARATION LENGTH ACTUALLY CHOSEN, OR IS IT AUTOMATIC?
  // ════════════════════════════════════════════════════════════════
  // This distinction is the whole reason the "Default pre-read" control used to
  // lie. Every tier writes a number into the same key, so a length the user
  // never touched was indistinguishable from one they set — and the settings
  // screen showed a value that had no effect on anything.
  //
  // A length is the user's when it came from a specific choice: a stored global
  // setting, a course policy, a container rule, or a per-event override. When
  // it came from nowhere, the block is automatic and the placer sizes it from
  // the class and the day. resolveBlockLengthMin() is the one reader.
  _markPrepLength(base, 'preread', {
    store: 'default_preread_min',
    course: courseRule, courseKey: 'defaultPrereadMins',
    override: override, overrideKey: 'prereadMins',
    chain: chainResult
  }, cat);
  _markPrepLength(base, 'review', {
    store: 'default_review_min',
    course: courseRule, courseKey: 'defaultReviewMins',
    override: override, overrideKey: 'reviewMins',
    chain: chainResult
  }, cat);

  return base;
}

/* ════════════════════════════════════════════════════════════════
   THE PLANNER'S PER-COURSE RHYTHMS, RESOLVED THE ONE WAY
   ════════════════════════════════════════════════════════════════
   `computeSchedule` is a pure function -- plain data in, plain data out --
   so the per-course rhythms it packs with arrive in a bag, and this is
   where that bag's `coursePolicies` map is built. There are two consumers:
   `buildPlannerPolicyBag` for the placer, and the narrow bag in
   `resolveChunkDurationMin` for the hours-to-chunks conversions. They are
   built here, once, because two call sites assembling a bag by hand is how
   they end up disagreeing about what the planner knows.

   `getAllCourseRhythms` reads the stored per-course records. That is the
   course tier and only the course tier: a GROUP's rhythm -- a container the
   user made and gave a chunk length to -- is not in any course record, so it
   reached every screen that asks `resolvePolicy` and no block that was ever
   placed. Measured: a group scoped to MATRIS at 25 minutes resolved as 25
   through `resolvePolicy` while the packer packed 50, and adding a course
   record of 40 produced a third answer.

   So each course is put back through `resolvePolicy` -- the one resolver, not
   a second implementation of the cascade -- with the course's own name as the
   text to match containers against. A group defined by `matchTokens` matches
   on that text and one defined by `courseFilter` matches on the course code,
   which are the two ways a group is scoped, so both reach the planner.

   THE RE-ENTRANCY GUARD, and the cycle it breaks:
   `listAllContainers()` discovers a course container per known course, and
   finds those courses by listing TASK records. Reading a task record runs it
   through `createTaskRecord`, which calls `resolveChunkDurationMin`, which
   needs this map. So the chain closes:

     createTaskRecord -> resolveChunkDurationMin -> getPlannerCourseRhythms
       -> resolvePolicy -> resolveEventContainerChain -> listAllContainers
       -> listAllTaskRecords -> getTaskRecord -> createTaskRecord

   The previous answer was to give `resolveChunkDurationMin` a bag that never
   walks the chain, which removed the blind spot from the conversion by giving
   up on the group tier everywhere. The guard is the better trade: a re-entrant
   call gets the flat stored map, which is what every call got before, and a
   call from anywhere else gets the full cascade. Depth is a counter rather
   than a boolean because the outer call has to keep its full answer while the
   inner one degrades.

   @returns {Object} courseId -> {chunkDurationMin?, breakDurationMin?, travelBufferMin?}
*/
var _PLANNER_RHYTHM_KEYS = [
  ['CHUNK_DURATION_MIN', 'chunkDurationMin'],
  ['BREAK_DURATION_MIN', 'breakDurationMin'],
  ['TRAVEL_BUFFER_MIN', 'travelBufferMin']
];
var _plannerRhythmDepth = 0;

function getPlannerCourseRhythms() {
  var flat = {};
  try {
    if (typeof getAllCourseRhythms === 'function') flat = getAllCourseRhythms() || {};
  } catch (e) { flat = {}; }

  /* INSURANCE, AND IT DOES NOT FIRE TODAY — staged and measured rather than
     assumed. Re-entry is what this stops: `resolveChunkDurationMin` is called
     from `createTaskRecord`, so if anything this function reaches lists task
     records, the walk closes a loop through record creation that no depth of
     stack ends. It did fire, before the listing below was narrowed to
     rules-bearing containers; with the narrowing in place, removing this line
     leaves the record path at exactly the same cost (N per record, measured on
     a staged copy), so nothing here depends on it.

     It stays because what it guards against is unbounded rather than slow, and
     because the functions it calls live in another file: `listAllContainers`
     already deletes records inline, so 'this walk cannot start touching task
     records' is a property of `assignment_state.js` that this file does not
     control. Three lines and an integer is the right price for turning a hang
     into a wrong number. */
  if (_plannerRhythmDepth > 0) return flat;
  if (typeof resolveEventContainerChain !== 'function') return flat;

  var out = {};
  /* Raised BEFORE anything that reads a task record, not after: listing
     containers lists task records, and reading one runs it through
     `createTaskRecord`, which asks for this map again. */
  _plannerRhythmDepth++;
  try {
    /* Listed ONCE for every course. This function is reached from
       `hoursToChunks`, which `listAllTaskRecords` calls per task, so a
       listing per course would be a listing per task per course -- and this
       is the listing that walks the task records. */
    var containers = null;
    try {
      /* RULES ONLY. The seats steps 3 and 4 auto-discover carry no rhythm
         rules, so they cannot change an answer here -- and step 4 reads every
         task record, which normalises each one through `createTaskRecord`,
         which is where this map is being asked from. Listing them would make
         storing one record O(N) instead of O(1). */
      if (typeof listAllContainers === 'function') {
        containers = listAllContainers({ skipDiscovered: true }) || [];
      }
    } catch (e) { containers = null; }
    if (!containers) return flat;

    var ids = Object.keys(flat);
    function addCourse(id) {
      if (id === undefined || id === null) return;
      var s = String(id).trim();
      if (s && ids.indexOf(s) === -1) ids.push(s);
    }
    /* The candidates. `listAllContainers` synthesises a container for every
       stored course policy AND for every course a task record names, so its
       `courseFilter` values are exactly the courses the app can schedule for.
       That second half matters: a course whose only rhythm comes from a group
       has no stored rhythm for the flat read to find, and no task record of
       its own was ever asked -- so without it the group would be invisible.
       No separate task listing is needed for this: step 4 of the listing
       already derives `courseFilter` from the task records it reads, and a
       second listing here would double the cost of the hot path. */
    for (var c = 0; c < containers.length; c++) {
      addCourse(containers[c] && containers[c].courseFilter);
    }

    for (var j = 0; j < ids.length; j++) {
      var course = ids[j];
      /* The course tier, which is what the resolver starts these keys from
         too: the course's own stored record. */
      var merged = Object.assign({}, flat[course]);
      /* Then the container cascade, merged by the SAME function the resolver
         uses -- so a group's rhythm cannot mean one thing to a screen and
         another to the placer. */
      var chainResult = null;
      try {
        chainResult = resolveEventContainerChain(course, course, null, containers);
      } catch (e) { chainResult = null; }
      if (chainResult) {
        try { _mergeContainerChainInto(merged, chainResult); } catch (e) {}
      }
      /* Read back ONLY the three rhythm keys, and only where something
         actually set them. The resolver's whole bag is NOT used: it always
         merges the system tier, so reading it would give every course an
         entry claiming the global as its own -- values nobody chose, on a
         record that is an identity, outranking the global from then on.
         Measured: both of the first two versions of this did exactly that and
         two suites caught it. A chain declares a key or it does not. */
      var rhythm = {};
      for (var k = 0; k < _PLANNER_RHYTHM_KEYS.length; k++) {
        var v = merged[_PLANNER_RHYTHM_KEYS[k][0]];
        if (v === undefined) v = merged[_PLANNER_RHYTHM_KEYS[k][1]];
        if (typeof v === 'number' && isFinite(v)) rhythm[_PLANNER_RHYTHM_KEYS[k][1]] = v;
      }
      if (merged.priority) rhythm.priority = String(merged.priority).trim().toLowerCase();

      if (Object.keys(rhythm).length > 0) out[course] = rhythm;
    }
  } finally {
    _plannerRhythmDepth--;
  }
  return out;
}

/**
 * The policy bag handed to the planner — assembled in exactly one place.
 *
 * `computeSchedule` is a pure function: it places blocks from the data it is
 * given and touches no storage, which is what makes it testable against a
 * virtual clock. So the per-course rhythms have to arrive in the bag, and for a
 * long time nothing put them there. The engine read `policies.coursePolicies`,
 * guarded the read, found the bag empty every single run, and took the global
 * path — a per-course break that had never once been applied to a block.
 *
 * Assembling it here rather than inline at each call site is the point: two
 * call sites building a bag by hand is how they end up disagreeing about what
 * the planner knows.
 */
function buildPlannerPolicyBag() {
  var bag = {};
  try {
    var resolved = (typeof resolvePolicy === 'function') ? resolvePolicy() : null;
    if (resolved) bag = Object.assign({}, resolved);
  } catch (e) {}
  try {
    if (typeof getPlannerCourseRhythms === 'function') bag.coursePolicies = getPlannerCourseRhythms();
  } catch (e) {}
  /* ALL-IN MODE (2026-09-27, the student: "a hell mode that just does the max"). One switch, applied here so every
     reader of the planner's bag agrees -- the day window, the daily cap, the forecast: the day runs from waking to the
     absolute latest end, weekends included; the daily cap is the setting's own maximum; the ceiling is always it.
     Sleep, the wind-down and breaks are untouched (they are read elsewhere and still bind). */
  try {
    var allIn = (typeof resolveBoundaryParam === 'function') ? resolveBoundaryParam('ALL_IN_MODE', false) : false;
    if (bag.ALL_IN_MODE === true || allIn === true || allIn === 'true') {
      var maxRow = PARAM_REGISTRY.filter(function (r) { return r.key === 'MAX_CHUNKS_PER_DAY'; })[0];
      var top = (maxRow && maxRow.max) || 16;
      var wakeB = (typeof resolveWakeBounds === 'function') ? resolveWakeBounds(bag) : null;
      var wakeHour = wakeB && wakeB.enforced ? wakeB.wakeMin / 60 : resolveBoundaryParam('DAYTIME_START_HOUR', 8);
      bag.ALL_IN_MODE = true;
      bag.MAX_CHUNKS_PER_DAY = top;
      bag.BASELINE_CHUNKS_PER_DAY = top;
      bag.DAYTIME_START_HOUR = wakeHour;
      bag.WEEKEND_START_HOUR = wakeHour;
      bag.DAYTIME_END_HOUR = resolveBoundaryParam('EVENING_END_HOUR', 22);
      bag.EXAM_TAPER_HOURS = 0;   // no rest day: the day before is study time; the grace before the sitting still holds
    }
  } catch (eAll) {}
  /* THE PACE IS THE DAY'S LIMIT, ON EVERY DAY (Q103, resolvePlanPace): applied here like All-in, so the placer, the
     outlook, red first and the screens read one limit. A Push day is always full (its baseline is its limit) and goes
     past "Maximum chunks per day"; Light and Standard stay within it, keep the baseline and rise to their hours when
     deadlines need it. All-in sets every limit aside. */
  try {
    if (bag.ALL_IN_MODE !== true && typeof resolvePlanPace === 'function') {
      var pace = resolvePlanPace(bag);
      var baseline = Number(bag.BASELINE_CHUNKS_PER_DAY);
      if (!(baseline >= 0)) baseline = resolveBoundaryParam('BASELINE_CHUNKS_PER_DAY', 2);
      bag.PACE = pace.mode;
      bag.MAX_CHUNKS_PER_DAY = pace.limitChunks;
      bag.BASELINE_CHUNKS_PER_DAY = pace.mode === 'push' ? pace.limitChunks : Math.min(baseline, pace.limitChunks);
    }
  } catch (ePace) {}
  return bag;
}

/**
 * Record whether a preparation length was chosen, and expose the band the event
 * type declares so a screen can explain what happens when it was not.
 *
 * `base.prereadMins` is left holding the chosen length, or null when automatic.
 * Null rather than a default is the point: a number sitting there is what made
 * the display and the calendar disagree.
 */
function _markPrepLength(base, kind, src, typeRules) {
  var isPre = (kind === 'preread');
  var spec = _lookupParam(isPre ? 'prereadMins' : 'reviewMins');
  var band = _prepBand(typeRules, kind);

  var value = _firstChosenPrepValue(base, spec, src);

  if (isPre) {
    base.prereadExplicit = (value !== null);
    base.prereadMins = value;
    base.prereadBand = band;
  } else {
    base.reviewExplicit = (value !== null);
    base.reviewMins = value;
    base.reviewBand = band;
  }
}

/**
 * The preparation length somebody actually chose, or null.
 *
 * Tiers are consulted most-specific-first — a per-event override, then the
 * container chain, then the course, then a stored global setting — and the
 * first one carrying a value that survives validation wins.
 *
 * The value is read from the tier, never from `base`. `base` has already been
 * through the registry's defaulting, so a value read from there is always
 * present and every length would look chosen — which is how a control nobody
 * touched came to look like a decision.
 */
function _firstChosenPrepValue(base, spec, src) {
  var candidates = [];
  if (src.override) {
    candidates.push(src.override[src.overrideKey]);
    candidates.push(src.override[spec.key]);
  }
  candidates.push(_chainValueFor(src.chain, spec));
  if (src.course) {
    candidates.push(src.course[src.courseKey]);
    candidates.push(src.course[spec.key]);
  }
  if (_policyWasStored(src.store)) candidates.push(base[spec.key]);

  for (var i = 0; i < candidates.length; i++) {
    if (candidates[i] === undefined || candidates[i] === null) continue;
    // A zero-minute pre-read is not a length, and neither is an out-of-range
    // number. Treating either as an instruction would place a block nobody
    // asked for, so a value that fails validation falls through to the next
    // tier instead of becoming the answer.
    var v = _coerceParamValue(spec, candidates[i]);
    if (v.ok && v.value > 0) return v.value;
  }
  return null;
}

/** Was this registry store key ever actually written by the user? */
function _policyWasStored(storeKey) {
  if (!storeKey || typeof PropertiesService === 'undefined' || !PropertiesService.getScriptProperties) return false;
  try {
    var raw = PropertiesService.getScriptProperties().getProperty("SYSTEM_POLICIES");
    if (!raw) return false;
    var stored = JSON.parse(raw);
    return Object.prototype.hasOwnProperty.call(stored, storeKey);
  } catch (e) { return false; }
}

/** The value a container chain carries for a parameter; the leaf wins. */
function _chainValueFor(chainResult, spec) {
  if (!chainResult || !Array.isArray(chainResult.chain) || !spec) return undefined;
  var keys = [spec.key].concat(spec.alias || []);
  var found;
  for (var i = 0; i < chainResult.chain.length; i++) {   // root -> leaf, so leaf wins
    var node = chainResult.chain[i];
    if (!node || !node.rules) continue;
    for (var k = 0; k < keys.length; k++) {
      if (!keys[k]) continue;
      if (Object.prototype.hasOwnProperty.call(node.rules, keys[k])) { found = node.rules[keys[k]]; break; }
    }
  }
  return found;
}

var SCHEDULE_STATUS = {
  FEASIBLE: "FEASIBLE",
  AT_RISK: "AT_RISK",
  INFEASIBLE: "INFEASIBLE"
};

/* ----------------------------------------------------------
   RADICAL ABSTRACTION & AUTOPILOT ENGINE CONSTANTS (v72+)
   ---------------------------------------------------------- */
var RUNWAY_HEALTH = {
  HEALTHY: "HEALTHY",   // SafeCapacity / RequiredWork >= 1.3 (Abundant buffer)
  TIGHT: "TIGHT",       // 1.0 <= Ratio < 1.3 (Compaction preserves daytime study)
  AT_RISK: "AT_RISK",   // 0.8 <= Ratio < 1.0 (Whole-block deferral active)
  CRITICAL: "CRITICAL"  // Ratio < 0.8 (Evening buffer & bounded compression active)
};

var COMMITMENT_STATE = {
  INTENDED: "INTENDED",   // Generated by autopilot planner
  COMMITTED: "COMMITTED", // Present on Google Calendar
  OBSERVED: "OBSERVED"    // Confirmed outcome (Completed, Extended, or Deferred)
};

var USER_OVERRIDE_WINDOW_MS = 24 * 3600 * 1000; // 24-hour Temporary Trust Contract for direct calendar edits

var COURSE_PRIORS = {
  "INLAMNING": { label: "Inlämningsuppgift", priorHours: 5.0 },
  "LAB": { label: "Laboration / Lab", priorHours: 8.0 },
  "TENTAMEN": { label: "Salstentamen / Exam", priorHours: 20.0 },
  "SEMINARIUM": { label: "Seminarium", priorHours: 3.0 },
  "DEFAULT": { label: "General Assignment", priorHours: 4.0 }
};

var MAX_DEEP_WORK_CHUNK_MIN = 150; // 2.5 hours max per chunk (spec Section 5)
var FAIRNESS_FLOOR_CHUNKS_PER_ASSIGNMENT_PER_DAY = 1;
var FAIRNESS_COMFORTABLE_URGENCY_THRESHOLD = 0.5;

/* ----------------------------------------------------------
   TOLERANCE SCORE — keyword-to-tolerance lookup (Section 6.1)
   ---------------------------------------------------------- */
var TOLERANCE_KEYWORDS = {
  "exam": 0.0, "final": 0.0, "midterm": 0.1,
  "project": 0.3, "problem set": 0.6,
  "quiz": 0.7, "weekly": 0.8, "lab": 0.5
};

/* ----------------------------------------------------------
   COGNITIVE LOAD per session type
   ---------------------------------------------------------- */
var COGNITIVE_LOAD_MAP = {
  "preread": "high",
  "review": "medium",
  "deepwork": "high",
  "exam": "high",
  "debt_catchup": "medium",
  "manual_debt": "low"
};

function getCognitiveLoad(sessionType) {
  return COGNITIVE_LOAD_MAP[sessionType] || "medium";
}

// Matches natural blocking keywords (away, vacation, trip, off, holiday, conference, travel, busy, flight, day off, etc.) or emojis
var BLOCKING_ALLDAY_TITLE_PATTERN = /(?:🚫|🔒|✈️|🏖️|🌴|\b(?:away|busy|vacation|trip|off|holiday|conference|travel|ooo|flight|day\s*off)\b)/i;

// Matches +5h, -2h, +3.5h, debt +5h, missed 4h, or legacy ⏰ Debt Adjustment: +5h
var DEBT_ADJUSTMENT_TITLE_PATTERN = /(?:⏰\s*Debt Adjustment:\s*|(?:\b(?:debt|missed|adjust)\b[:\s]*)?)([+-]?\d+(?:\.\d+)?)\s*h\b/i;

/* ----------------------------------------------------------
   PROPERTIES SERVICE SAFETY
   ---------------------------------------------------------- */
function checkPropertySize(key, value) {
  var bytes = Utilities.newBlob(value).getBytes().length;
  if (bytes > 8000) {
    Logger.log("⚠️ PROPERTY SIZE WARNING: " + key + " is " + bytes + " bytes (limit: 9216). Consider sharding or pruning.");
  }
  if (bytes > 9000) {
    Logger.log("🚨 CRITICAL: " + key + " is " + bytes + " bytes — approaching hard 9KB limit!");
  }
  return bytes;
}

function classify(calendarEvent) {
  var title = calendarEvent.getTitle() || "";
  var cleanTitle = title.replace(/^\[TEST-[^\]]+\]\s*/i, "");

  /* A STUDY BLOCK THE APP WROTE IS ASKED FIRST (2026-10-14, the student: "I see 'Which lecture did I go to?' but it's
     telling me 'General Deep Work' ... Deep work should never be considered lectures"). It was asked last, so a block
     titled for the work it holds took the type of a WORD in that title: "🎯 Deep Work · AI: Before the workshop: ..." was
     an ACADEMIC class (the word "workshop"), "🎯 Deep Work · PRESTANDA: Tentamen prep" was an EXAM, and two such blocks at
     one hour were asked about as two lectures, with debt to "General" once the question went unanswered. A block is
     what the app wrote, whatever its title says it is for. */
  if (EVENT_RULES.STUDY_BLOCK.titleMatch.test(cleanTitle)) {
    return EVENT_TYPE.STUDY_BLOCK;
  }

  /* The one predicate. This read the regex straight out of the rules table,
     so a user type with "Counts as an exam" set -- which the table answers,
     not the regex -- was classified as something else here. */
  if (isExamTitle(cleanTitle)) {
    return EVENT_TYPE.EXAM;
  }
  /* A class is a title the type table names as an academic occasion, or one that explicitly names a course the
     user is ENROLLED in ("5DV200 · …", "[AI] …"). Not a shape: "Sleep · 8h" names no course (F-14). */
  if ((typeof isNamedAcademicTitle === 'function' && isNamedAcademicTitle(cleanTitle)) ||
      (typeof classifyItem === 'function' && !!classifyItem(cleanTitle).courseId)) {
    return EVENT_TYPE.ACADEMIC;
  }
  return EVENT_TYPE.MANUAL;
}

function getEventProfile(calendarEvent, context) {
  context = context || {};
  var type = classify(calendarEvent);

  if (type === EVENT_TYPE.EXAM) {
    return {
      type: type,
      preBufferMin: (EVENT_RULES.EXAM && EVENT_RULES.EXAM.preBufferMin) ? EVENT_RULES.EXAM.preBufferMin : 60,
      postBufferMin: (EVENT_RULES.EXAM && EVENT_RULES.EXAM.postBufferMin) ? EVENT_RULES.EXAM.postBufferMin : 30
    };
  }

  if (type === EVENT_TYPE.ACADEMIC) {
    var precedingHours = context.precedingClusterHours || 0;
    var band = EVENT_RULES.ACADEMIC.postBufferByHours.filter(function (b) {
      return precedingHours >= b.minHours;
    })[0];
    /* The band is what the day says and `POST_BUFFER_MIN` is what the user
       says; the user asked for a MINIMUM, so the larger of the two wins.
       Left alone the floor is 0 and this is `Math.max(band, 0) === band`:
       every event that existed before the row did plans as it always did.

       The value arrives on `context` because the caller has already resolved
       the policy for this event (`module2_generator.js` passes the review
       event's own `rPolicy.POST_BUFFER_MIN`). A caller with no policy — the
       busy-window builder in `slots.js` — gets the band and is not asked to
       invent one: how long an event BLOCKS the calendar and how much gap is
       KEPT FREE after it are two questions, and only the second is this
       setting. */
    var bandMin = band ? band.bufferMin : 10;
    var floorMin = (context && typeof context.postBufferMin === 'number'
      && isFinite(context.postBufferMin) && context.postBufferMin > 0)
      ? Math.round(context.postBufferMin) : 0;
    return {
      type: type,
      preBufferMin: EVENT_RULES.ACADEMIC.preBufferMin,
      postBufferMin: Math.max(bandMin, floorMin)
    };
  }

  if (type === EVENT_TYPE.STUDY_BLOCK) {
    var buf = EVENT_RULES.STUDY_BLOCK.interBlockBufferMin;
    return { type: type, preBufferMin: buf, postBufferMin: buf };
  }

  var title = calendarEvent.getTitle() || "";
  var description = calendarEvent.getDescription() || "";
  var searchText = title + " " + description;
  var matchedRule = EVENT_RULES.MANUAL.tagRules.filter(function (r) {
    return r.pattern.test(searchText);
  })[0];
  var manualBuffer = matchedRule ? matchedRule.bufferMin : EVENT_RULES.MANUAL.defaultBufferMin;
  return { type: type, preBufferMin: manualBuffer, postBufferMin: manualBuffer };
}

/**
 * What the engine would size a preparation block at, before the type's band.
 *
 * `computeBlockDurationMin` above clamps into the SHIPPED band as its last
 * step. That made the type's own band unable to lengthen anything: the want was
 * already crushed to the shipped 30, and the band was then applied on top, so
 * "Pre-read — longest: 60" in the type editor could only ever lower a length.
 * Measured on a 240m lecture: wanted 30, durationMin 30, clamped false — the
 * one control that exists to make a pre-read longer was inert, and the account
 * said "which the range allows" about a length that had in fact been clamped.
 *
 * So the want is computed here and the type's band is applied exactly once, by
 * `resolveBlockLengthMin`. This function is `computeBlockDurationMin` above with
 * ONE clamp removed: the `Math.min(spec.maxMin, ...)` on the fraction of the
 * class. The shipped min stays, in both places — a preparation block below it is
 * not worth placing, whatever a type says.
 *
 * Removing the ceiling is not free, and it is not claimed to be. Swept over
 * every class length from 15 to 300 minutes in 5-minute steps at all five
 * fatigue scores, for both kinds, so 580 cells: the shipped band agrees with the
 * old answer in 468 of them and 112 move. Above 120 minutes the fraction of the
 * class (class x 0.25) has crossed the shipped 30, so the old formula saturated
 * there and then scaled by the fatigue multiplier. At fatigue 1 or 2 (0.5) that
 * halved 30 to 15, the 20-minute floor caught it, and the block was placed at 20
 * — so the movement is confined to those two fatigues, and within them to the
 * classes whose new answer clears that floor, which is 165 minutes and up. At
 * fatigue 3 and above both answers are the band's own 30 and nothing moves.
 * The inversion that names the defect: a 300-minute class at fatigue 1 got a
 * SHORTER pre-read (20) than a 45-minute class at fatigue 5 (22). That is a
 * non-monotonicity, not a plan: more class, more preparation. The new answer for
 * those cells is 21 to 30, inside the same band, and still bounded by it.
 *
 * On the durations a real timetable produces (45, 60, 75, 90, 120) nothing moves
 * at any fatigue. Of the seven timetabled lengths times five fatigues times two
 * kinds, eight cells differ: 180m at fatigue 1-2 (20 -> 23) and 240m at fatigue
 * 1-2 (20 -> 30), each for both kinds. The guard in test_prep_length_policy.js
 * states the old formula, so it was updated to state this one rather than deleted
 * — the sweep it performs is the thing that would catch an accidental replan.
 * Every number in this comment is re-derived from the shipped constants by
 * `scratch/_probe_prep_clamp_sweep.js`, which reports HOLDS or WRONG per claim.
 */
function _prepWantedMin(classDurationMin, kind, fatigueScore) {
  var spec = EVENT_RULES.ACADEMIC[kind];
  var baseMin = Math.max(spec.minMin, Math.round(classDurationMin * spec.fracOfDuration));
  var mult = FATIGUE_MULTIPLIERS[fatigueScore] || FATIGUE_MULTIPLIERS[DEFAULT_FATIGUE];
  return Math.max(spec.minMin, Math.round(baseMin * mult));
}

function computeBlockDurationMin(classDurationMin, kind, fatigueScore) {
  var spec = EVENT_RULES.ACADEMIC[kind];
  var baseMin = Math.max(spec.minMin, Math.min(spec.maxMin, Math.round(classDurationMin * spec.fracOfDuration)));
  var mult = FATIGUE_MULTIPLIERS[fatigueScore] || FATIGUE_MULTIPLIERS[DEFAULT_FATIGUE];
  return Math.max(spec.minMin, Math.round(baseMin * mult));
}

function _numOr(v, fallback) {
  return (typeof v === 'number' && isFinite(v)) ? v : fallback;
}

/**
 * The band an event type declares for a preparation block.
 *
 * A type says "pre-reads for this kind of occasion run between 15 and 20
 * minutes". That is a bound on the length, not the length. Reading it as the
 * length is what made the global default unreachable.
 */
function _prepBand(typeRules, kind) {
  var spec = EVENT_RULES.ACADEMIC[kind];
  var isPre = (kind === 'preread');
  var lo = _numOr(typeRules && (isPre ? typeRules.prereadMinMin : typeRules.reviewMinMin), spec.minMin);
  var hi = _numOr(typeRules && (isPre ? typeRules.prereadMaxMin : typeRules.reviewMaxMin), spec.maxMin);
  if (hi < lo) hi = lo;
  return { min: lo, max: hi };
}

/**
 * THE LENGTH OF A PRE-READ OR REVIEW BLOCK — decided here, once.
 *
 * This number used to be decided in three places that disagreed:
 *   - the placer sized it from the class length and the day's fatigue,
 *   - the event type clamped that into its own declared band,
 *   - DEFAULT_PREREAD_MIN / DEFAULT_REVIEW_MIN were presented in the settings
 *     screen as "the" length while being read by nothing at all.
 * So the Inspector displayed 20 minutes and the calendar placed 23, and moving
 * the control changed only the display.
 *
 * The rule now, in two halves:
 *
 *   SET   — the user chose a length. That length is used, as chosen. The event
 *           type's band does not overrule it: the band is the engine's own
 *           discretion, which is what "the engine picks inside this range"
 *           means in the type editor. A person who says 60 minutes gets 60.
 *
 *   AUTO  — nobody chose. The engine sizes the block from the class and the
 *           day, inside the band the type declares. This is exactly what an
 *           untouched install did before, so nothing moves until asked.
 *
 * A length is "chosen" when it came from a stored global setting, a course
 * policy, a container rule, or a per-event override — see _markPrepLength.
 *
 * @returns {{durationMin:number, source:string, wanted:number, band:Object, clamped:boolean}}
 */
function resolveBlockLengthMin(policies, kind, classDurationMin, fatigueScore, typeRules) {
  var isPre = (kind === 'preread');
  var band = _prepBand(typeRules, kind);

  var configured = policies ? (isPre ? policies.prereadMins : policies.reviewMins) : undefined;
  var explicit = !!(policies && (isPre ? policies.prereadExplicit : policies.reviewExplicit));
  var usable = explicit && typeof configured === 'number' && isFinite(configured) && configured > 0;

  if (usable) {
    return { durationMin: configured, source: 'set', wanted: configured, band: band, clamped: false };
  }

  var wanted = _prepWantedMin(classDurationMin, kind, fatigueScore);
  var value = Math.min(band.max, Math.max(band.min, wanted));
  return { durationMin: value, source: 'auto', wanted: wanted, band: band, clamped: value !== wanted };
}

/**
 * The gap between two blocks that belong to one teaching chain.
 *
 * Two different gaps live here and they are not the same knob:
 *
 *   lecture ↔ study block — the lead buffer, the time a pre-read finishes
 *     before the lecture starts. This one is a setting (LEAD_BUFFER_MIN,
 *     "Lead buffer before a lecture"), because how early you want to be ready
 *     is a judgement about the course, not a fact about the calendar. It falls
 *     back to the shipped `EVENT_RULES.ACADEMIC.preBufferMin` when no policy is
 *     supplied, which is what isolated tools and the older callers pass.
 *
 *   study block ↔ study block — the inter-block breath inside one chain. That
 *     is fixed rhythm, not a preference, and stays a rule.
 *
 * @param {Object} [policies] - resolved policy bag; omit to use the shipped rules
 */
function computeChainGapMin(leftKind, rightKind, policies) {
  return computeChainGapMinDetailed(leftKind, rightKind, policies).gapMin;
}

/**
 * The same gap, and which of the two buffers it came from.
 *
 * "Left 15m before the lecture" is only half a fact: 15 is the shipped
 * `preBufferMin` AND the default of the "Lead buffer before a lecture" setting,
 * so the number alone cannot tell the user whether their own setting is in
 * effect. That is the coincidence that hid the dead `LEAD_BUFFER_MIN` control
 * for as long as it was dead. The source is what makes the account checkable,
 * and it is computed here rather than re-derived at the call site so the two
 * cannot disagree.
 *
 * @returns {{gapMin:number, source:string}} source is 'lead_buffer_setting',
 *   'inter_block_rule' or 'shipped_teaching_buffer'
 */
function computeChainGapMinDetailed(leftKind, rightKind, policies) {
  var studyBuffer = EVENT_RULES.STUDY_BLOCK.interBlockBufferMin;
  if (leftKind === "lecture" || rightKind === "lecture") {
    if (policies && typeof policies.LEAD_BUFFER_MIN === 'number' && isFinite(policies.LEAD_BUFFER_MIN)) {
      return { gapMin: policies.LEAD_BUFFER_MIN, source: 'lead_buffer_setting' };
    }
    return { gapMin: EVENT_RULES.ACADEMIC.preBufferMin, source: 'shipped_teaching_buffer' };
  }
  return { gapMin: studyBuffer, source: 'inter_block_rule' };
}

/**
 * The three numbers the exam runway is computed from, resolved together.
 *
 * `resolveExamRunwayDays` and the client-facing `explainExamRunway` both need
 * these, and so does the default estimate in `parseDeadlineEvent` — three readers
 * of one question, which is how the runways came to disagree before. Each falls
 * back to the compiled `EVENT_RULES.EXAM` literal, and those literals are
 * asserted equal to the registry defaults, so the fallback is not a second
 * opinion about what the app uses.
 *
 * @returns {{floor:number, ceiling:number, hoursPerDay:number, source:string}}
 */
function examRunwayKnobs(policies) {
  var ex = (typeof EVENT_RULES !== 'undefined' && EVENT_RULES.EXAM) ? EVENT_RULES.EXAM : {};
  var shippedMin = (typeof ex.runwayDaysMin === 'number') ? ex.runwayDaysMin : 7;
  var shippedMax = (typeof ex.runwayDaysMax === 'number') ? ex.runwayDaysMax : 21;
  var shippedPerDay = (typeof ex.hoursPerRunwayDay === 'number' && ex.hoursPerRunwayDay > 0) ? ex.hoursPerRunwayDay : 1;

  /* Named, not `num`: `assignment_state.js` has its own local `num` for the
     day-window arithmetic, and a nested function of the same name is exactly the
     kind of collision `test_declaration_scope.js` exists to surface. */
  function _examRunwayNum(key, fallback, allowZero) {
    if (!policies || typeof policies[key] !== 'number' || !isFinite(policies[key])) return fallback;
    if (policies[key] < 0) return fallback;
    if (policies[key] === 0 && !allowZero) return fallback;
    return policies[key];
  }

  var ceiling = _examRunwayNum('EXAM_RUNWAY_DAYS', shippedMax, false);
  // A floor of 0 is a real choice — "a small exam may sit close to its date" —
  // so it is accepted, and the ceiling still bounds it below.
  var floor = _examRunwayNum('EXAM_RUNWAY_FLOOR_DAYS', shippedMin, true);
  var hoursPerDay = _examRunwayNum('EXAM_RUNWAY_HOURS_PER_DAY', shippedPerDay, false);

  /* `source` answers "did the user change this?", and the first version of it
     asked `typeof policies.EXAM_RUNWAY_DAYS === 'number'` — which is true of the
     resolved bag at shipped settings, because the registry fills every key. So it
     answered 'setting' always and the badge could never say "shipped defaults";
     measured, and it is why the Add Exam panel had to be told a number rather
     than deriving one. The comparison is against `GLOBAL_DEFAULTS`, the bag the
     registry produces with nothing stored: equal means nothing was changed. If a
     user stores the default value back, this says "shipped" — and it is right to,
     because the number on screen is the shipped number either way. */
  var usesDefaultWindow = (typeof GLOBAL_DEFAULTS === 'undefined')
    ? true
    : (policies ? (policies.EXAM_RUNWAY_DAYS === GLOBAL_DEFAULTS.EXAM_RUNWAY_DAYS
                   && policies.EXAM_RUNWAY_FLOOR_DAYS === GLOBAL_DEFAULTS.EXAM_RUNWAY_FLOOR_DAYS
                   && policies.EXAM_RUNWAY_HOURS_PER_DAY === GLOBAL_DEFAULTS.EXAM_RUNWAY_HOURS_PER_DAY)
                 : true);

  return {
    floor: floor,
    ceiling: ceiling,
    hoursPerDay: hoursPerDay,
    source: usesDefaultWindow ? 'shipped' : 'setting'
  };
}

/**
 * How many days of lead time an exam is given, from settings the user can edit.
 *
 * Three numbers want a say and only one of them is a preference:
 *
 *   the estimate — a 40-hour exam genuinely needs more runway than a 4-hour
 *     one, and that is arithmetic, not taste;
 *   the floor — below about a week, preparation is not preparation;
 *   the window — how far ahead the user is willing to see this exam in their
 *     calendar. This is the preference, and it is a CEILING: someone who sets
 *     14 days has said they do not want to be thinking about this exam three
 *     weeks out, and an estimate is not a reason to overrule them.
 *
 * All three are registry knobs; the compiled `EVENT_RULES.EXAM` values are the
 * fallback and are asserted equal to the defaults. They are read in one place —
 * `examRunwayKnobs` — so the callers cannot drift.
 *
 * @returns {{days:number, floor:number, ceiling:number, neededByEstimate:number, source:string}}
 */
function resolveExamRunwayDays(policies, estHours, floorOverride) {
  var k = examRunwayKnobs(policies);

  var floor = (typeof floorOverride === 'number' && floorOverride > 0) ? floorOverride : k.floor;
  var ceiling = k.ceiling;

  // A window narrower than the floor is not a contradiction to resolve — it is
  // the floor. Someone asking for a 3-day exam window means "three days", and
  // silently giving them seven would be the same defect in a new place.
  if (ceiling < floor) floor = ceiling;

  var needed = Math.ceil((typeof estHours === 'number' && isFinite(estHours) ? estHours : 0) / k.hoursPerDay);
  if (!isFinite(needed) || needed < 1) needed = 1;

  return {
    days: Math.min(ceiling, Math.max(floor, needed)),
    floor: floor,
    ceiling: ceiling,
    neededByEstimate: needed,
    source: k.source
  };
}

/**
 * The hours estimate carried in an event's own text, or `fallback`.
 *
 * Extracted so the preview the Add Item form shows and the estimate the injector
 * actually stores are the SAME read. They were two reads of one regex: the
 * injector pulled `#20h` out of a title, and a preview that only knew the
 * form's numeric field would have answered a 20-hour exam with 15 days of
 * runway and then watched the planner book 20.
 *
 * @param {string} text  title + description
 * @param {number} fallback
 * @returns {{hours:number, fromText:boolean}}
 */
/* THE ONE HOURS-MARKER PATTERN. (F-17)
   It was /(?:#|\()?\s*(\d+(?:\.\d+)?)\s*h\)?/ with no boundary, copied into three places (this estimator and the
   injector's read AND strip). It matched the "h" that starts the next word, so "5DV243 hemtenta" was a 243-hour
   estimate, "MVE045 hemuppgift 2" was 45, "Lab 3 hemuppgift" was 3 and "Assignment 2 handin" was 2; and the strip
   ate the number and the h out of the TITLE ("Labemuppgift", "Assignmentandin").
   Now a number needs a real boundary on both sides: it may not be glued to a letter, digit or separator before it
   (so it cannot be the tail of a course code), a letter or digit may not follow the unit (so "hemtenta",
   "hörnor" and "5h4" are not hours), it is at most three digits, a comma is a decimal ("3,5h"), "2h30" is two and
   a half hours, and the units are h, hr(s), hour(s) and the Swedish tim/timmar. Unicode-aware. */
var HOURS_MARKER_SRC = '(?<![\\p{L}\\p{N}_.,])(?:#|\\()?\\s*(\\d{1,3}(?:[.,]\\d+)?)\\s*(?:hours?|hrs?|timmar|tim|h)(?:(\\d{2}))?(?![\\p{L}\\p{N}_])\\)?';

function estimateHoursFromText(text, fallback) {
  var m = String(text || '').match(new RegExp(HOURS_MARKER_SRC, 'iu'));
  if (m) {
    var h = parseFloat(String(m[1]).replace(',', '.'));
    if (m[2] !== undefined) h += parseInt(m[2], 10) / 60;
    if (isFinite(h) && h > 0) return { hours: h, fromText: true };
  }
  return { hours: fallback, fromText: false };
}

/** The text with exactly the hours markers estimateHoursFromText reads removed, and nothing else touched. */
function stripHoursMarker(text) {
  var s = String(text == null ? '' : text);
  var re = new RegExp(HOURS_MARKER_SRC, 'giu');
  if (!re.test(s)) return s;
  return s.replace(new RegExp(HOURS_MARKER_SRC, 'giu'), '').replace(/[ \t]{2,}/g, ' ');
}

/**
 * "If I add an exam, how do I know it's going to allocate space? Tell me."
 *
 * This is the answer, computed from the same resolvers the planner uses and
 * returned as both numbers and a plain-language sentence, so that no screen has
 * to re-derive it and no two screens can disagree. The Add Item form asks this
 * before the exam exists, so it takes the same inputs the form has.
 *
 * What it reports, in the order the user meets it:
 *
 *   the estimate     — hours of preparation, taken from `#20h` in the title if
 *                      the user wrote one (the injector reads the served title
 *                      for exactly that), otherwise the form's number;
 *   the runway       — `min(window, max(floor, estimate / prepPerDay))`, with
 *                      `resolveExamRunwayDays` doing the arithmetic so there is
 *                      one implementation of it in the codebase;
 *   the days actually booked — the runway can promise more days than are left
 *                      before the exam, and the injector books one placeholder
 *                      per remaining day, so the preview counts them the same way
 *                      it does (same start, same daily step, same `cursor < due`);
 *   the taper        — the window in which no new heavy material is started, the
 *                      per-day chunk ceiling inside it, and the quiet buffer
 *                      held immediately before the exam.
 *
 * @param {{course:string, title:string, hours:number|string, dueTime:string|Date}} params
 * @returns {Object} numbers plus a `sentence`, or `{available:false, reason}` when
 *                   there is not yet enough to answer honestly.
 */
function explainExamRunway(params) {
  params = params || {};
  var course = params.course || 'General';
  var rawTitle = String(params.title || '');

  var hoursParam = parseFloat(params.hours);
  if (!isFinite(hoursParam) || hoursParam <= 0) hoursParam = 15.0;

  // The injector reads the estimate out of the SERVED title, which
  // `createQuickUniversityTask` builds as `[EXAM] [COURSE] <typed> #<hours>h`.
  // So a `#20h` the user typed is the first match and wins, and the form's
  // 15h lands second and is ignored — reproduce that ordering here rather than
  // reading `params.hours` alone, or an exam whose title says 20h is previewed
  // at 15 days and then planned at 20.
  var typed = estimateHoursFromText(rawTitle, null);
  var estHours = typed.fromText ? typed.hours : hoursParam;
  var estSource = typed.fromText ? 'title' : 'default';

  var policies = (typeof resolvePolicyForEvent === 'function')
    ? resolvePolicyForEvent(params.eventId || null, course, 'exam', rawTitle || '[EXAM]')
    : ((typeof getSystemPolicies === 'function') ? getSystemPolicies() : null);

  var runway = resolveExamRunwayDays(policies, estHours);
  var knobs = examRunwayKnobs(policies);

  var due = params.dueTime ? new Date(params.dueTime) : null;
  if (due && isNaN(due.getTime())) due = null;

  var now = (typeof Clock !== 'undefined' && Clock.now) ? Clock.now() : new Date();
  var bookedDays = null;
  if (due) {
    // The injector's own loop: start at the later of the runway start and today,
    // step one day at a time, stop at the due date or after `runway.days` days.
    var runwayStart = new Date(due.getFullYear(), due.getMonth(), due.getDate() - runway.days);
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var cursor = (runwayStart < today) ? new Date(today) : new Date(runwayStart);
    bookedDays = 0;
    while (cursor < due && bookedDays < runway.days) {
      cursor.setDate(cursor.getDate() + 1);
      bookedDays++;
    }
  }

  var taperHours = (policies && typeof policies.EXAM_TAPER_HOURS === 'number') ? policies.EXAM_TAPER_HOURS : 24;
  var taperChunks = (policies && typeof policies.EXAM_TAPER_MAX_CHUNKS === 'number') ? policies.EXAM_TAPER_MAX_CHUNKS : 1;
  var quietMin = (policies && typeof policies.EXAM_QUIET_BUFFER_MIN === 'number') ? policies.EXAM_QUIET_BUFFER_MIN : 60;

  var out = {
    available: !!due,
    course: course,
    estHours: estHours,
    estSource: estSource,
    prepPerDay: knobs.hoursPerDay,
    runwayDays: runway.days,
    floorDays: runway.floor,
    windowDays: runway.ceiling,
    neededByEstimate: runway.neededByEstimate,
    // Which of the three terms decided it, so the sentence can say why rather
    // than leaving the user to reverse-engineer min/max.
    governedBy: (runway.days >= runway.ceiling && runway.neededByEstimate > runway.ceiling) ? 'window'
              : (runway.days <= runway.floor && runway.neededByEstimate < runway.floor) ? 'floor'
              : 'estimate',
    dueTime: due ? due.toISOString() : null,
    bookedDays: bookedDays,
    daysUntilDue: due ? Math.round((due.getTime() - now.getTime()) / 86400000) : null,
    taperHours: taperHours,
    taperMaxChunks: taperChunks,
    quietBufferMin: quietMin,
    source: runway.source
  };
  out.sentence = examAllocationSentence(out);
  return out;
}

/**
 * The same numbers as one paragraph of English.
 *
 * Kept beside the arithmetic so a caller cannot print a sentence and a number
 * that disagree — the defect this whole path was rewritten for. Built from the
 * keys of `explainExamRunway`'s result, so anything added there is available
 * here without a second read.
 */
function examAllocationSentence(x) {
  if (!x || x.available === false) {
    return 'Pick the exam date and the planner can tell you exactly how much space it will hold.';
  }
  var days = x.bookedDays;
  var est = x.estHours + 'h';
  var estNote = (x.estSource === 'title')
    ? 'the ' + est + ' estimate in your title'
    : 'the ' + est + ' estimate this form sends (add #20h to the title to change it)';

  var s = 'This exam holds ' + days + ' day' + (days === 1 ? '' : 's') + ' of protected runway';
  if (days !== x.runwayDays) {
    s += ' — the runway is ' + x.runwayDays + ' days, shortened to what is left before the exam';
  }
  s += '. ';

  if (x.governedBy === 'window') {
    s += 'Your ' + x.windowDays + '-day window is the cap: at ' + x.prepPerDay + 'h of preparation a day, ' + estNote + ' would want ' + x.neededByEstimate + ' days. ';
  } else if (x.governedBy === 'floor') {
    s += 'Your ' + x.floorDays + '-day floor applies: ' + estNote + ' would only want ' + x.neededByEstimate + ' days, and an exam is never given less than the floor. ';
  } else {
    s += 'That comes from ' + estNote + ' at ' + x.prepPerDay + 'h of preparation a day, inside your ' + x.windowDays + '-day window. ';
  }

  if (x.taperHours > 0) {
    s += 'Inside it, no new heavy material is started in the last ' + x.taperHours + 'h';
    s += (x.taperMaxChunks > 0)
      ? ', at most ' + x.taperMaxChunks + ' prep chunk' + (x.taperMaxChunks === 1 ? '' : 's') + ' a day.'
      : ', with no prep scheduled in that window at all.';
  } else {
    s += 'There is no taper before it, so preparation runs right up to the start.';
  }
  if (x.quietBufferMin > 0) {
    s += ' A ' + x.quietBufferMin + '-minute quiet buffer is kept clear immediately before it.';
  }
  return s;
}

/**
 * The resolved policy for one specific event, or the global bag if there is
 * nothing to resolve against.
 *
 * The engine's own readers used to call `getSystemPolicies()` directly, which
 * is only the ROOT tier. That is fine for a value nobody sets per course, and
 * wrong for one the Inspector offers at course and container scope: the Save
 * button would name the course, the write would land on the course policy, and
 * the reader would keep looking at the global bag. Resolving for the event is
 * what makes the scope the button promises real.
 *
 * @param {string} eventId
 * @param {string} course
 * @param {string} type
 * @param {string} [title] - the fifth argument: the text the container chain is
 *        searched with. Omitting it searches for the type id instead.
 */
function resolvePolicyForEvent(eventId, course, type, title) {
  try {
    if (typeof resolvePolicy === 'function') {
      var r = resolvePolicy(eventId, course, type, null, title || null);
      if (r) return r;
    }
  } catch (eResolve) { /* fall through to the global bag */ }
  try { return (typeof getSystemPolicies === 'function') ? getSystemPolicies() : null; }
  catch (eGlobal) { return null; }
}

function minimumIndependentGapMin() {
  var smallestBlock = EVENT_RULES.ACADEMIC.preread.minMin;
  return 2 * (smallestBlock + EVENT_RULES.ACADEMIC.preBufferMin);
}

/**
 * Extracts [READ] and [EX] annotations from a lecture description,
 * including optional custom duration tags (#45m, #1.5h).
 * 
 * @param {string} description - Raw calendar event description
 * @returns {{ readings: Array<{text: string, durationMin: number|null}>,
 *             exercises: Array<{text: string, durationMin: number|null}> }}
 */
function parseLectureAnnotations(description) {
  if (!description) return { readings: [], exercises: [] };

  var lines = description.split('\n');
  var readings = [];
  var exercises = [];

  lines.forEach(function (line) {
    var trimmed = line.trim();
    
    // Match [READ] Task text #60m or #1.5h
    var readMatch = trimmed.match(/^\[READ\]\s*(.+)$/i);
    if (readMatch) {
      var content = readMatch[1].trim();
      var duration = _extractDurationFromTag(content);
      var cleanContent = _stripDurationTags(content);
      readings.push({ text: cleanContent, durationMin: duration });
    }

    // Match [EX] Task text #2h or #90m
    var exMatch = trimmed.match(/^\[EX\]\s*(.+)$/i);
    if (exMatch) {
      var content = exMatch[1].trim();
      var duration = _extractDurationFromTag(content);
      var cleanContent = _stripDurationTags(content);
      exercises.push({ text: cleanContent, durationMin: duration });
    }
  });

  return { readings: readings, exercises: exercises };
}

function _extractDurationFromTag(text) {
  var minMatch = text.match(/#(\d+(?:\.\d+)?)m\b/i);
  if (minMatch) return Math.round(parseFloat(minMatch[1]));

  var hourMatch = text.match(/#(\d+(?:\.\d+)?)h\b/i);
  if (hourMatch) return Math.round(parseFloat(hourMatch[1]) * 60);

  return null;
}

function _stripDurationTags(text) {
  return text.replace(/#\d+(?:\.\d+)?(m|h)\b/gi, '').trim();
}

/* Card separators — named once, because they were two literals that disagreed.
 *
 * The daily HUD card is ruled with 28 characters; the lecture envelope with 14.
 * That was invisible while each file kept its own copy, and it broke the daily
 * card's user zone: `_extractUserZoneText` split the 28-character card on the
 * 14-character run, which yields two empty strings, so the user's notes came
 * back as "" and the next regeneration wrote the zone out blank. The note the
 * user typed on their own card was erased, every morning, silently.
 *
 * Naming them does not make the widths agree — they are different cards and the
 * 28-character rule is the one the user sees — it makes the disagreement
 * something a reader can see and a test can assert on. */
var DAILY_CARD_SEPARATOR = "────────────────────────────";
var LECTURE_CARD_SEPARATOR = "──────────────";
/* Reading a card must not depend on which width wrote it, so the reader matches
   a RUN of the character rather than a fixed length. This is what makes the
   zone findable no matter which constant a caller used. */
var CARD_SEPARATOR_RE = /─{4,}/;

/**
 * Extracts strictly the middle user zone between the ────────────── lines.
 *
 * Only correct for the LECTURE envelope (module1_timeedit), which has exactly
 * two rules and puts the user zone between them. It is not correct for the
 * daily card, which has four or five rules and whose ✍️ zone MOVES between
 * branches — see `_extractDailyCardUserZone`, which is what the daily card must
 * use. Kept as-is because the lecture merge path and module5a/module5b call it
 * and depend on the zone including its ✍️ prompt line.
 */
function _extractUserZoneText(description) {
  if (!description) return "";
  var parts = description.split(LECTURE_CARD_SEPARATOR);
  if (parts.length >= 3) {
    return parts[1];
  }
  return "";
}

/**
 * The zone a user types into on the daily HUD card, found by its ✍️ marker
 * rather than by position.
 *
 * The daily card's user zone is not at a fixed index: the branches that build
 * it emit four or five separator runs depending on the day's state (day off,
 * deficit, backlog, reflections, all clear), so the ✍️ block sits at parts[3]
 * on some days and parts[4] on others. Position cannot find it; the marker can.
 *
 * Returns the text between the prompt line and the next rule, which is exactly
 * what the user typed. Returns "" when the marker is absent or the zone is
 * empty — the caller decides whether "" means "no note" or "not this card".
 */
function _extractDailyCardUserZone(description) {
  if (!description) return "";
  var lines = description.split("\n");
  var start = -1;
  for (var i = 0; i < lines.length; i++) {
    if (/✍️\s*Adjust Energy Level/i.test(lines[i])) { start = i + 1; break; }
  }
  if (start === -1) return "";
  var out = [];
  for (var j = start; j < lines.length; j++) {
    if (CARD_SEPARATOR_RE.test(lines[j])) break;
    out.push(lines[j]);
  }
  return out.join("\n").trim();
}

/**
 * The energy level the user typed into the ✍️ zone, or null if there is none.
 *
 * The zone holds free text AND the level — the card's prompt asks for a level
 * and the same box accumulates notes. So the parse has to know where a level is
 * allowed to be, or a note becomes a level: a loose `\b([1-5])\b` reads
 * "slept 3 hours" as level 3 and "did 5 practice problems" as level 5, silently
 * re-planning the day around a sentence. (The reader this replaces used exactly
 * that loose match, but never reached it — it read the zone through the lecture
 * extractor, which returns "" for the daily card. Making the zone readable is
 * what newly exposes the ambiguity, so it is settled here.)
 *
 * A level is recognised in two positions, in this order:
 *   1. a line that is nothing but the level        — what the app's button writes
 *   2. the first token of the zone's first non-empty line, optionally behind the
 *      legacy `#` / `fatigue:` markers           — "4", "4 - exhausted", "#4"
 *
 * A number anywhere else is part of the sentence, and the day falls back to the
 * default rather than silently re-planning on a misreading.
 */
function parseEnergyLevelFromZone(zone) {
  if (!zone) return null;
  var lines = String(zone).split("\n");

  for (var i = 0; i < lines.length; i++) {
    var standalone = lines[i].trim();
    if (/^[1-5]$/.test(standalone)) return parseInt(standalone, 10);
  }

  for (var j = 0; j < lines.length; j++) {
    var line = lines[j].trim();
    if (line === "") continue;
    var m = line.match(/^(?:#\s*fatigue\s*|fatigue\s*:?\s*|#\s*)?([1-5])(?:[\s\-–—:.,!?]|$)/i);
    if (m) return parseInt(m[1], 10);
    break; /* only the first non-empty line can open with a level */
  }
  return null;
}

/**
 * Writes `score` into the daily card's ✍️ zone, preserving the user's own words.
 *
 * The zone is the one surface the user can edit from two places — Google
 * Calendar by hand, and the app's energy buttons — so both have to write it the
 * same way. The branch that used to do this (an unreachable duplicate of
 * `set_energy` in module6_triggers.js) replaced the whole zone with the bare
 * number, silently deleting any note typed under it. This replaces only the
 * existing level, and when there is no level yet it PREPENDS the score, so a
 * note that was already there survives.
 *
 * Returns the description unchanged when the card has no ✍️ prompt, so a caller
 * cannot corrupt a card that is not the daily HUD.
 */
function _writeDailyCardEnergy(description, score) {
  if (!description) return description;
  var n = parseInt(score, 10);
  if (isNaN(n) || n < 1) n = 1;
  if (n > 5) n = 5;
  var lines = String(description).split("\n");
  var start = -1;
  for (var i = 0; i < lines.length; i++) {
    if (/✍️\s*Adjust Energy Level/i.test(lines[i])) { start = i + 1; break; }
  }
  if (start === -1) return description;
  var end = lines.length;
  for (var j = start; j < lines.length; j++) {
    if (CARD_SEPARATOR_RE.test(lines[j])) { end = j; break; }
  }
  var zone = lines.slice(start, end);
  /* Replace the level where the reader looks for it, in the same order it looks:
     a line that is only the level, else a level opening the first non-empty
     line. Replacing in place keeps "4 - exhausted" as "5 - exhausted" instead of
     stacking a second number above it and letting the reader pick the stale one. */
  var replaced = false;
  for (var k = 0; k < zone.length; k++) {
    if (/^\s*[1-5]\s*$/.test(zone[k])) { zone[k] = String(n); replaced = true; break; }
  }
  if (!replaced) {
    for (var q = 0; q < zone.length; q++) {
      if (zone[q].trim() === "") continue;
      if (/^\s*(?:#\s*fatigue\s*|fatigue\s*:?\s*|#\s*)?[1-5](?=[\s\-–—:.,!?]|$)/i.test(zone[q])) {
        zone[q] = zone[q].replace(/(^\s*(?:#\s*fatigue\s*|fatigue\s*:?\s*|#\s*)?)[1-5](?=[\s\-–—:.,!?]|$)/i, '$1' + n);
        replaced = true;
      }
      break; /* only the first non-empty line can open with a level */
    }
  }
  if (!replaced) {
    /* No level anywhere yet. Drop the leading blank lines the template emits so
       the number lands where the prompt points, then keep the note underneath. */
    while (zone.length && zone[0].trim() === "") zone.shift();
    zone.unshift(String(n));
  }
  return lines.slice(0, start).concat(zone).concat(lines.slice(end)).join("\n");
}

/**
 * The title markers this app stamps on its own all-day cards.
 *
 * WHICH MARKERS, AND WHY THESE. The set is derived from the sites that EMIT a
 * card, not from the union of the three copies it replaces -- that union was
 * the bug's own shape, and it omitted the state a normal day is in:
 *
 *     🏖️  "Day Off · Rest & Recharge"                    isDayOff
 *     🚨  "Critical Runway · …"                          deficitHours > 0
 *     📋  "Tight Runway · Schedule Compacted · …"        totalDebt > 0
 *     📋  "On Track · Session Verification · …"          pendingReflections > 0
 *     🟢  "Healthy · On Track · …"                       otherwise (all clear)
 *     🔋 / fatigue                                       other flows' cards
 *
 * `scratch/test_daily_card_title.js` is where those five emit sites are proved
 * to be the five the generator writes; `scratch/test_hud_card_finder.js` is
 * where this pattern is required to match all of them and to still refuse a
 * user's own all-day event.
 *
 * NOT ANCHORED to `^`, deliberately: `tagTitle` prepends `TEST_PREFIX` in
 * testing mode, so a card's title need not begin with its emoji.
 *
 * Three call sites used to spell this set out inline while binding a banner ID
 * to the day's card, and one of the three had drifted: it had no `🚨`, so on a
 * deficit day it matched nothing and left the previous day's banner active. One
 * question, one answer, so the set lives here.
 */
var HUD_CARD_TITLE_PATTERN = /📋|🏖️|🔋|🚨|🟢|fatigue/i;

/**
 * Is this event the daily HUD card?
 *
 * The card stamps `SYSTEM:DAILY_HUD` into its own description, and that is the
 * only identifier that survives every branch: the TITLE's leading emoji encodes
 * the day's state (🟢 all clear, 🚨 deficit, 🏖️ day off, 🍌 backlog, 📋 on
 * track), so a title test silently recognises only the states its author thought
 * of. The title test is kept as a fallback for cards written before the marker
 * existed and for the 🔋/fatigue cards other flows still emit.
 */
function _isDailyHudCard(ev) {
  if (!ev) return false;
  /* The description is read defensively. This predicate runs inside bulk
     sweeps over whatever `getEvents()` returned, and a sweep that throws on one
     event aborts the whole pass — the nuke handler's loop had exactly that
     failure: a single event without `getDescription` turned a full reset into
     `status: "error"` and left the calendar half-cleaned. A description that
     cannot be read is a card that cannot claim to be a HUD card, which is what
     `false` means here. */
  var desc = "";
  try { desc = (typeof ev.getDescription === "function") ? (ev.getDescription() || "") : ""; } catch (e) { desc = ""; }
  if (desc.indexOf("SYSTEM:DAILY_HUD") !== -1) return true;
  var title = "";
  try { title = (typeof ev.getTitle === "function") ? (ev.getTitle() || "") : ""; } catch (e) { title = ""; }
  return HUD_CARD_TITLE_PATTERN.test(title);
}

/**
 * WHY THIS BLOCK EXISTS — the words, in one place.
 *
 * The card that shows a study block used to answer this question with a
 * constant. "Pacing: Uniform Deep Work" was printed under every generated block
 * whatever had actually put it there — an exam wave, a lecture one hour away, a
 * missed session being repaid. Nothing computed that sentence; the engine did
 * not even write the field it lived in, so `whyThisBlockExists` was `undefined`
 * on every real block and the card fell through to the constant every time.
 *
 * The engine does know. Each placement path arrives with the gap it left before
 * a lecture, or the chunk number out of how many, or the deadline it is working
 * back from. What was missing was somewhere for it to put that down in a form
 * the screen could read, and one place for the phrasing to live so the two
 * cannot describe the same block differently.
 *
 * So: a path records `{code, params}`, this turns it into a sentence, and the
 * screen prints the sentence. Adding a reason means adding a row here, not
 * editing a string in a screen.
 *
 * Every entry is a function of the numbers the placement actually used. None of
 * them may state anything the params do not carry — a reason invented at the
 * point of display is the defect this table exists to remove.
 */
var PLACEMENT_REASONS = {
  // Preparation placed against something that is coming up.
  preread_chain: {
    label: 'Pre-read',
    text: function (p) {
      var anchor = p.anchorKind === 'preread' ? 'the next pre-read in the chain' : 'the lecture';
      return 'Placed ' + p.gapMin + 'm before ' + anchor + ' starts'
        + (p.anchorTitle ? ' (' + p.anchorTitle + ')' : '');
    }
  },
  review_chain: {
    label: 'Review',
    text: function (p) {
      // A review is placed AFTER the teaching it recalls, not before it, and the
      // gap is the decompression buffer that lecture cluster earned — a longer
      // cluster earns a longer buffer. Writing this as a "before" sentence would
      // have described a placement the engine does not make.
      if (p.anchorKind === 'review') {
        return 'Placed ' + p.gapMin + 'm after the next review in the chain';
      }
      var out = 'Placed ' + p.gapMin + 'm after the lecture cluster';
      if (p.clusterHours) {
        out += ' — decompression buffer for a ' + Math.round(p.clusterHours * 10) / 10 + 'h teaching block';
      }
      return out;
    }
  },

  // Work allocated to a task that has a deadline.
  task_chunk: {
    label: 'Deadline work',
    text: function (p) {
      var out = 'Chunk ' + p.part + ' of about ' + p.parts + ' for ' + (p.title || 'this task');
      if (p.course) out += ' (' + p.course + ')';
      if (p.daysUntilDue !== null && p.daysUntilDue !== undefined) {
        out += ' — due in ' + (p.daysUntilDue < 1 ? 'under a day' : p.daysUntilDue + (p.daysUntilDue === 1 ? ' day' : ' days'));
      }
      if (p.estHours) out += ', against a ' + p.estHours + 'h estimate';
      return out;
    }
  },

  // A block repaying time that was missed, from the debt ledger.
  catchup_debt: {
    label: 'Catch-up',
    text: function (p) {
      var out = 'Repaying ' + (p.debtMin ? p.debtMin + 'm of ' : '') + 'study time missed';
      if (p.forCourse) out += ' in ' + p.forCourse;
      if (p.forDate) out += ' on ' + p.forDate;
      if (p.originTitle) out += ' (' + p.originTitle + ')';
      return out;
    }
  }
};

/**
 * Record a placement as the reason code plus the numbers behind it.
 *
 * Returns `{code, params, text}` or `null` when the code is not one this app
 * knows — an unknown code is dropped rather than rendered as a code-shaped
 * word, and the caller is left with no reason, which the screen says plainly.
 */
function buildPlacementAccount(code, params) {
  var spec = PLACEMENT_REASONS[code];
  if (!spec) return null;
  if (!params || typeof params !== 'object') return null;
  var text;
  try { text = spec.text(params); } catch (e) { return null; }
  if (!text || typeof text !== 'string') return null;
  // A template fed a missing number renders "undefined" or "NaN" and the result
  // still looks like a sentence — the exact failure mode this table exists to
  // remove, one layer down. Better to record nothing than to record that.
  if (/undefined|NaN|null/.test(text)) return null;
  return { code: code, label: spec.label, params: params, text: text };
}

/**
 * The sentence for a recorded placement, or null if there is not one.
 *
 * Accepts what `buildPlacementAccount` wrote, and a bare string as well — the
 * pre-read and review paths have carried their reason as prose since before
 * this table existed, and a block written then must keep reading correctly.
 * A missing reason returns null and NOT a substitute sentence: a block whose
 * placement was never recorded has no reason to show, and saying so is the
 * only honest answer. The caller decides how to say it.
 */
function describePlacement(placement) {
  if (!placement) return null;
  if (typeof placement === 'string') return placement || null;
  if (placement.text) return placement.text;
  if (placement.code) {
    var rebuilt = buildPlacementAccount(placement.code, placement.params);
    if (rebuilt) return rebuilt.text;
  }
  return null;
}

/* ============================================================
   HOW THIS BLOCK GOT ITS SHAPE — the decisions behind one block
   ============================================================
   `PLACEMENT_REASONS` above answers "why is this block here at all": which
   lecture it precedes, which deadline it works back from, what debt it repays.
   It is one sentence, and it is not the whole answer to what the user asked:

     "If I add an exam, how do I know it's going to allocate space? Tell me. I
      want to understand how the code is working and why it's doing this and
      that it's actually working."

   "Why it exists" is the first half. The second is the shape: which kind the
   app decided this occasion is, which of the user's own groups took it, who
   chose the length, where the gap came from, and whether the slot search found
   room. Every one of those was already computed at placement time and thrown
   away before it could be written down:

     resolveBlockLengthMin()  returns {durationMin, source, wanted, band,
                              clamped}; module2 took `.durationMin` and dropped
                              the other four at the only call site in the
                              codebase, so a block could not say whether the
                              user had set its length or the engine had sized
                              it, nor whether it had been clamped.
     containerMatch           has been built on EVERY resolvePolicy() call
                              (rules.js, "Always present, matched or not")
                              since it was written, and read by nothing at all.
                              It has never reached a session record.
     computeChainGapMin()     returns a number; whether that number was the
                              user's lead-buffer setting or a shipped rule is
                              not recoverable afterwards.
     findBestFreeSlot()       returns a Date or null. Every constraint it
                              tested — the day window, working hours, the sleep
                              window, the events in the way — is local and
                              discarded, so nothing could report why a time was
                              chosen or why none was.

   So this is the same shape as the bug `PLACEMENT_REASONS` was written to fix,
   one layer down: the engine knows, computes the answer, and then drops it.
   None of the functions above is rewritten here — each gains a `...Detailed`
   sibling that the original delegates to, so there is one implementation and
   no behaviour change.

   Rules for this table, inherited from `PLACEMENT_REASONS` and enforced the
   same way:
     - every entry is a function of the numbers the placement actually used;
     - none may state anything its params do not carry;
     - a template that would render "undefined" or "NaN" is dropped rather than
       shown, because a sentence with a hole in it still reads like a finding.

   The record stores `{key, params}`, never the prose: a session record is one
   script property sharing a 9KB limit, and phrasing rebuilt at display time
   cannot drift away from the numbers the way a stored sentence can.
   ============================================================ */
var BLOCK_DECISIONS = {
  // What the app decided this occasion IS. This is the decision everything else
  // follows from — the flags that produce a pre-read at all, the band the length
  // is chosen inside, whether a review is placed after it.
  type: {
    label: 'Recognised as',
    text: function (p) {
      if (p.matchedBy === 'keyword' && p.matchedKeyword) {
        return 'Recognised as “' + p.typeName + '” because the title contains “' + p.matchedKeyword + '”.';
      }
      if (p.matchedBy === 'pattern') {
        return 'Recognised as “' + p.typeName + '” by one of its own match patterns rather than by a word,'
          + ' so no single word can be named.';
      }
      return 'Nothing in the title matched a type you have, so it became “' + p.typeName
        + '”, which is what unrecognised items are set to become.';
    }
  },

  // Which of the user's own objects took it. `containerMatch` distinguishes a
  // built-in seat from a group the user defined, and that distinction is the
  // whole point: a search by kind always "matches" its own category, so saying
  // only "a group matched" would claim a decision the user never made.
  container: {
    label: 'Settings from',
    text: function (p) {
      if (p.searchedBy === 'type') {
        return 'Looked for settings under the kind “' + p.searchedWith
          + '”. None of your own objects was consulted, so nothing you scoped by words applied.';
      }
      if (p.matched) {
        return 'Your object “' + (p.leafName || p.leafId) + '” took it — found by searching for “'
          + p.searchedWith + '”.';
      }
      return 'Searched for “' + p.searchedWith + '”, and none of your objects took it, so the defaults applied.';
    }
  },

  // Who chose the length. The distinction between "you set this" and "the engine
  // sized it inside a range you declared" is the one the Inspector used to get
  // wrong, and it is not recoverable from the number alone.
  length: {
    label: 'Length',
    text: function (p) {
      var range = (p.band && typeof p.band.min === 'number' && typeof p.band.max === 'number')
        ? (p.band.min + '–' + p.band.max + 'm') : null;
      if (p.source === 'set') {
        return 'You set this to ' + p.durationMin + 'm, so that is the length — a length you chose is used as'
          + ' chosen and is not clamped' + (range ? ' to the ' + range + ' a type declares' : '') + '.';
      }
      var out = 'The engine sized it: a ' + p.classDurationMin + 'm class at energy ' + p.fatigue
        + ' asked for ' + p.wanted + 'm';
      if (range) out += ', and the type allows ' + range;
      out += p.clamped
        ? ', so it was clamped to ' + p.durationMin + 'm'
        : ', which the range allows, so ' + p.durationMin + 'm stands';
      return out + '.';
    }
  },

  // Where the space around this block came from. The placement reason above
  // already says HOW MUCH space and what it is against; what it cannot say is
  // which of two buffers produced the number, and that is the part worth
  // recording: 15 is both the shipped buffer and the default of the "Lead
  // buffer before a lecture" setting, so the number alone cannot tell the user
  // whether their own setting is in effect. That coincidence is what hid the
  // dead `LEAD_BUFFER_MIN` control for as long as it was dead. This states
  // provenance only — never the gap again, which would be two sentences for one
  // fact and a chance for them to disagree.
  gap: {
    label: 'The gap',
    text: function (p) {
      if (p.source === 'lead_buffer_setting') {
        return 'The ' + p.gapMin + 'm gap is the lead buffer you set.';
      }
      if (p.source === 'cluster_buffer') {
        return 'The ' + p.gapMin + 'm gap is the decompression buffer this teaching block earned'
          + (p.clusterHours ? ', at ' + p.clusterHours + 'h long' : '') + '.';
      }
      if (p.source === 'inter_block_rule') {
        return 'The ' + p.gapMin + 'm gap is the fixed rhythm between two study blocks, not a setting.';
      }
      return 'The ' + p.gapMin + 'm gap is the shipped buffer for this kind of teaching —'
        + ' no lead buffer of yours applies here.';
    }
  },

  // Why this time. The slot search tests the day window, working hours, the
  // sleep window and the events already in the way, and returns the winner with
  // no account of any of it — so a block could not say whether it was placed
  // where the engine wanted or somewhere it settled for.
  slot: {
    label: 'Time',
    text: function (p) {
      if (p.found === false) {
        return 'No free ' + p.durationMin + 'm could be found in the days this was allowed to use'
          + (p.blockedBy ? ' — ' + p.blockedBy : '') + '.';
      }
      if (p.firstChoice) {
        return 'The time the engine wanted was free, so nothing had to be moved.';
      }
      return 'The time the engine wanted was taken. The nearest free ' + p.durationMin
        + 'm inside your day was used instead' + (p.blockedBy ? ' — ' + p.blockedBy : '') + '.';
    }
  },

  // Space an exam was given. The plan-level sheet projects this from whitespace
  // and says so; this is what the placement actually did, which is a different
  // claim and must be worded as one.
  exam_allocation: {
    label: 'Exam space',
    text: function (p) {
      var out = 'Exam in ' + p.daysUntilDue + (p.daysUntilDue === 1 ? ' day' : ' days')
        + ' needs about ' + p.estHours + 'h. This is chunk ' + p.part + ' of about ' + p.parts;
      if (p.runwayDays) out += ', inside the ' + p.runwayDays + '-day runway it was given';
      return out + '.';
    }
  },

  // Why a catch-up block landed on this day and in this shape, which the batch
  // placer already decides and reports — and which the caller discards.
  //
  // `batchSize` is a COUNT of blocks, not a length; the length of each is
  // `blockMin`. The two are separate numbers because the placer packs N chunks
  // of a fixed size, and a sentence that ran them together would read as if the
  // batch were a single block of N minutes.
  batch: {
    label: 'Fitted in',
    text: function (p) {
      var out = 'Fitted ' + p.blocks + ' block' + (p.blocks === 1 ? '' : 's')
        + ' of ' + p.blockMin + 'm into this day';
      if (p.orphanMinutes) out += ', leaving ' + p.orphanMinutes + 'm unusable';
      if (typeof p.score === 'number') out += ' (fit score ' + Math.round(p.score * 10) / 10 + ')';
      return out + '.';
    }
  }
};

/**
 * The decisions behind a block's shape, assembled from what the placement holds.
 *
 * Both preparation paths in module2 need the same four, and a path that
 * assembled them itself would be free to disagree with its sibling about what
 * `length` means. So the params are gathered here, once, and validated by
 * `buildBlockDecisions`. Nothing is recomputed: every field comes from an object
 * the caller already had.
 *
 * @param {Object} opts
 * @param {Object} [opts.matchReport]   classifyMatchReport(title) result
 * @param {Object} [opts.containerMatch] policy.containerMatch
 * @param {string} [opts.leafName]       the winning container's own name
 * @param {Object} [opts.lengthInfo]     resolveBlockLengthMin(...) result, whole
 * @param {number} [opts.classDurationMin]
 * @param {number} [opts.fatigue]
 * @param {Object} [opts.gapInfo]        computeChainGapMinDetailed(...) result
 * @param {number} [opts.clusterHours]
 * @param {Array}  [opts.extra]          further {key, params} entries
 * @returns {Array<{key:string, params:Object}>}
 */
function buildShapeDecisions(opts) {
  opts = opts || {};
  var out = [];

  var mr = opts.matchReport;
  if (mr && mr.typeName) {
    out.push({ key: 'type', params: {
      typeName: mr.typeName, typeId: mr.typeId,
      matchedKeyword: mr.matchedKeyword, matchedBy: mr.matchedBy
    } });
  }

  var cm = opts.containerMatch;
  if (cm) {
    out.push({ key: 'container', params: {
      searchedWith: cm.searchedWith, searchedBy: cm.searchedBy, matched: !!cm.matched,
      leafId: cm.leafId, leafName: opts.leafName || null
    } });
  }

  var li = opts.lengthInfo;
  if (li && typeof li.durationMin === 'number') {
    out.push({ key: 'length', params: {
      source: li.source, durationMin: li.durationMin, wanted: li.wanted,
      band: li.band || null, clamped: !!li.clamped,
      classDurationMin: opts.classDurationMin, fatigue: opts.fatigue
    } });
  }

  var gi = opts.gapInfo;
  if (gi && typeof gi.gapMin === 'number') {
    out.push({ key: 'gap', params: {
      gapMin: gi.gapMin, source: gi.source, clusterHours: opts.clusterHours
    } });
  }

  var extra = opts.extra;
  if (Array.isArray(extra)) {
    for (var i = 0; i < extra.length; i++) if (extra[i] && extra[i].key) out.push(extra[i]);
  }
  return out;
}

/**
 * The decisions a record should carry, validated, with the slot search's own
 * result folded in.
 *
 * The slot decision is built here rather than at the call site so that every
 * placement path — the two preparation paths, deep work, catch-up — words "why
 * this time" the same way, from the one object `findBestFreeSlotDetailed`
 * returns.
 *
 * @param {Array} decisions  from `buildShapeDecisions`, possibly null
 * @param {Object} [opts]    {slot: detailed result, idealStart: Date}
 * @returns {Array|null} null when there is nothing to record, never an empty array
 */
function buildBlockDecisions(decisions, opts) {
  opts = opts || {};
  var out = [];
  if (Array.isArray(decisions)) {
    for (var i = 0; i < decisions.length; i++) {
      var d = decisions[i];
      if (!d || !d.key) continue;
      var built = buildBlockDecision(d.key, d.params);
      if (built) out.push(built);
    }
  }

  var slot = opts.slot;
  if (slot && typeof slot === 'object' && typeof slot.durationMin === 'number') {
    var firstChoice = (typeof slot.firstChoice === 'boolean')
      ? slot.firstChoice
      : (!!slot.start && !!opts.idealStart
         && slot.start.getTime() === new Date(opts.idealStart).getTime());
    var s = buildBlockDecision('slot', {
      found: !!slot.start,
      firstChoice: firstChoice,
      blockedBy: slot.blockedBy || null,
      durationMin: slot.durationMin
    });
    if (s) out.push(s);
  }

  /* null rather than [], so a record from before this existed and a record whose
     every decision was malformed look the same to a reader — and both are
     distinguishable from "the engine recorded nothing about this block". */
  return out.length ? out : null;
}

/**
 * One decision, validated the way a placement reason is.
 *
 * Returns `{key, label, params}` or null. The prose is deliberately NOT stored:
 * it is rebuilt from the params by `describeBlockDecisions` so that a wording
 * change cannot leave records describing the engine in last year's terms.
 */
function buildBlockDecision(key, params) {
  var spec = BLOCK_DECISIONS[key];
  if (!spec) return null;
  if (!params || typeof params !== 'object') return null;
  var text;
  try { text = spec.text(params); } catch (e) { return null; }
  if (!text || typeof text !== 'string') return null;
  /* A template fed a missing number renders "undefined" and still looks like a
     sentence. Recording it would put a hole in the account that reads as a
     finding, which is the failure this whole table exists to remove. */
  if (/undefined|NaN|null/.test(text)) return null;
  return { key: key, label: spec.label, params: params };
}

/**
 * The decisions a placement recorded, with anything malformed dropped.
 *
 * Accepts what `buildBlockDecision` wrote. A record from before this table
 * existed has no `decisions` at all, and returns an empty list — the screen
 * says it has no account rather than being handed an empty-looking one.
 */
function describeBlockDecisions(decisions) {
  var out = [];
  if (!Array.isArray(decisions)) return out;
  for (var i = 0; i < decisions.length; i++) {
    var d = decisions[i];
    if (!d || !d.key) continue;
    var spec = BLOCK_DECISIONS[d.key];
    if (!spec) continue;
    var text;
    try { text = spec.text(d.params || {}); } catch (e) { continue; }
    if (!text || typeof text !== 'string') continue;
    if (/undefined|NaN|null/.test(text)) continue;
    out.push({ key: d.key, label: spec.label, text: text });
  }
  return out;
}

/**
 * Does the block still match the account of how it was placed?
 *
 * The third half of what the user asked for is "and that it's actually
 * working" — and the honest answer is a comparison, not a claim. A session
 * record says where the engine put the block and how long it made it; the
 * calendar says where it is now. When those disagree the account is not wrong,
 * it is *stale*, and saying so is the whole value: a card that prints "placed
 * 15m before the lecture" under a block the user has since dragged to Thursday
 * is describing a placement that no longer exists.
 *
 * A mismatch is not an error. Dragging a block is supported (it is what the
 * lock window exists for), so this reports the difference and never accuses.
 */
function verifyBlockAgainstAccount(record, live) {
  var out = { checked: 0, mismatches: [] };
  if (!record || typeof record !== 'object' || !live || typeof live !== 'object') return out;

  var pStart = record.plannedStart ? new Date(record.plannedStart).getTime() : null;
  var pEnd = record.plannedEnd ? new Date(record.plannedEnd).getTime() : null;
  var aStart = (typeof live.startMs === 'number') ? live.startMs : null;
  var aEnd = (typeof live.endMs === 'number') ? live.endMs : null;
  var MIN = 60000;

  if (pStart !== null && isFinite(pStart) && aStart !== null) {
    out.checked++;
    if (Math.abs(pStart - aStart) > MIN) {
      out.mismatches.push({
        key: 'start', expected: pStart, actual: aStart,
        text: 'This block has moved since it was planned. The account below describes where the engine'
          + ' put it, not where it is now.'
      });
    }
  }

  /* The length the account claims, against the length the block actually has.
     Read from the recorded decision rather than from plannedEnd - plannedStart,
     because the claim being checked is the one the card makes. */
  var claimed = null;
  if (Array.isArray(record.decisions)) {
    for (var i = 0; i < record.decisions.length; i++) {
      var d = record.decisions[i];
      if (d && d.key === 'length' && d.params && typeof d.params.durationMin === 'number') {
        claimed = d.params.durationMin;
        break;
      }
    }
  }
  if (claimed !== null && aStart !== null && aEnd !== null) {
    out.checked++;
    var actualMin = Math.round((aEnd - aStart) / MIN);
    if (Math.abs(actualMin - claimed) > 1) {
      out.mismatches.push({
        key: 'length', expected: claimed, actual: actualMin,
        text: 'This block is ' + actualMin + ' minutes long, but the account below says it was placed at '
          + claimed + ' — its length has been changed since.'
      });
    }
  }

  out.ok = (out.checked > 0 && out.mismatches.length === 0);
  return out;
}

/**
 * Builds or updates a study block description using the unified 3-zone Envelope Pattern.
 * Includes optional explainability reasoning (🧭).
 */
function buildStudyBlockDescription(kind, courseName, tasks, existingDescription, placementReason, context) {
  context = context || {};
  var headerIcon = (kind === "preread") ? "📘 PRE-READ" : "📝 REVIEW";
  var taskLines = (tasks || []).map(function(t) {
    return "• [ ] " + t.text + (t.durationMin ? " (~" + t.durationMin + "m)" : "");
  });

  var headerLines = [headerIcon + " · " + (courseName || "Course")];
  
  if (context.lectureTitle) {
    headerLines.push("🎯 Target Lecture: " + context.lectureTitle);
  }
  if (context.lectureTime) {
    headerLines.push((kind === "preread" ? "⏰ Upcoming Class: " : "⏰ Class Held: ") + context.lectureTime);
  }
  if (context.location) {
    headerLines.push("📍 Campus/Room: " + context.location);
  }
  if (context.links && context.links.length > 0) {
    var uniqueLinks = context.links.filter(function(v, i, a) { return a.indexOf(v) === i; });
    headerLines.push("🔗 Course & Lecture Links:\n" + uniqueLinks.map(function(l) { return "  ↳ " + l; }).join('\n'));
  }

  var taskSection = "";
  if (taskLines.length > 0) {
    taskSection = "\n📋 Tagged Lecture Tasks:\n" + taskLines.join('\n');
  } else if (kind === "preread") {
    taskSection = 
      "\n📋 Recommended 20m Preparation Routine:\n" +
      "• [ ] 5m: Skim upcoming slide deck on Canvas (theorems, definitions, bold terms)\n" +
      "• [ ] 10m: Review chapter introduction and key formulas\n" +
      "• [ ] 5m: Note 1 core question to listen for during class";
  } else {
    taskSection = 
      "\n📋 Recommended Active Recall Routine:\n" +
      "• [ ] 15m: Write a 1-page concept summary purely from memory (no notes)\n" +
      "• [ ] 20m: Work through 1-2 lecture exercises / problem set drills\n" +
      "• [ ] 10m: Verify solution steps, tag any confusion for handledning";
  }

  var systemHeader = headerLines.join('\n') + "\n" + taskSection;
  if (placementReason) {
    systemHeader += "\n🧭 " + placementReason;
  }

  var separator = "──────────────";
  var defaultUserZone = "\n✍️ Notes & Reflection (Type below if any):\n\n\n";

  var userZone = defaultUserZone;
  if (existingDescription && existingDescription.indexOf(separator) !== -1) {
    var parts = existingDescription.split(separator);
    if (parts.length >= 3) {
      var rawUserText = parts[1].trim();
      
      var isLegacyBoilerplate = /^✍️?\s*#flow\s+#stuck$/i.test(rawUserText) || 
                                rawUserText === "✍️ #flow  #stuck" || 
                                rawUserText === "#flow  #stuck";
      
      if (isLegacyBoilerplate || rawUserText === "") {
        userZone = defaultUserZone;
      } else {
        userZone = "\n" + rawUserText + "\n\n";
      }
    }
  }

  var footerHelp = 
    "💡 Feedback Commands:\n" +
    "• Type #flow if smooth (turns Dark Green)\n" +
    "• Type #stuck if behind (turns Orange & adds to Schedule Debt)\n" +
    "• Type #resolved when caught up (clears Debt & turns Green)\n" +
    "• Optional: Specify time like #stuck #30m or #stuck #1.5h";

  return systemHeader + "\n\n" + separator + userZone + separator + "\n" + footerHelp;
}


/**
 * Parses fatigue score (1-5) from the daily card's energy zone, or its title.
 *
 * THE DEFECT THIS REPLACES — the engine could not read the value the app wrote,
 * and could not read the value it wrote itself.
 *
 * It found the card by testing the TITLE for /🔋|fatigue|📋/. The card's title
 * leads with the day's state emoji — 🟢 Healthy, 🚨 Critical Runway, 🏖️ Day Off
 * — so on those days the test failed, the loop body never ran, and this returned
 * null. Every caller writes `|| DEFAULT_FATIGUE`, so energy was 3.
 *
 * On the days the test DID pass it read the description through
 * `_extractUserZoneText`, which is the LECTURE extractor: it splits on the
 * 14-character rule and returns parts[1]. The daily card is ruled at 28
 * characters, so the split yields two empty strings and it returned "" on every
 * card. The title fallback could not save it either: it looks for the
 * `(N/5)` form, and none of the five titles module2 now emits contains one —
 * the doc comment that promises "📋 Today: Normal Load (3/5)" is describing a
 * format the generator no longer writes. Verified: a card titled
 * `📋 Today: Tight Runway · … · Done by 17:00` yields null from the title regex.
 *
 * So both paths were dead and the answer was DEFAULT_FATIGUE every single day,
 * while `set_energy` wrote FATIGUE_SCORE — a property this function never read,
 * and which only `get_cockpit_state` displays. The user could set 1 or 5, watch
 * the cockpit echo it back, and get identically scheduled days.
 */
function getFatigueScoreForDay(calendar, day) {
  var dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, 0, 0);
  var dayEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59, 59);
  var events = calendar.getEvents(dayStart, dayEnd);

  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    if (!_isDailyHudCard(ev)) continue;

    /* 1. The ✍️ zone — the live surface, written by both the app and the user. */
    var zoneLevel = parseEnergyLevelFromZone(_extractDailyCardUserZone(ev.getDescription() || ""));
    if (zoneLevel !== null) return zoneLevel;

    /* 2. The title, for the legacy `(N/5)` form and the 🔋/Fatigue cards that
          predate the zone. */
    var title = ev.getTitle() || "";
    var titleMatch = title.match(/(?:\((\d)\/5\)|(?:🔋|📋|Fatigue)[^(1-5)]*(?:Fatigue:?\s*)?([1-5])\b)/i);
    if (titleMatch) return parseInt(titleMatch[1] || titleMatch[2], 10);

    /* 3. The card exists but carries no level the user chose. The app's energy
          button stores a level tagged with the day it was chosen for, so honour
          it here — but only on that day. "I am tired today" is not a statement
          about next Thursday, and the property is global while days are not. */
    if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
      var props = PropertiesService.getScriptProperties();
      var pScore = props.getProperty("FATIGUE_SCORE");
      var pDate = props.getProperty("FATIGUE_SCORE_DATE");
      if (pScore && pDate && Utilities.formatDate(day, Session.getScriptTimeZone(), "yyyy-MM-dd") === pDate) {
        var parsed = parseInt(pScore, 10);
        if (!isNaN(parsed) && parsed >= 1 && parsed <= 5) return parsed;
      }
    }

    return DEFAULT_FATIGUE;
  }
  return null;
}


/**
 * Shared cluster builders and cluster-hours calculator
 */
function buildClusters(eventCache, sortedUids, horizonCutoff, stats) {
  var clusters = [];
  var current = [];
  var thresholdMin = minimumIndependentGapMin();

  for (var i = 0; i < sortedUids.length; i++) {
    var uid = sortedUids[i];
    var ev = eventCache[uid];
    if (horizonCutoff && ev.getStartTime() > horizonCutoff) continue;

    if (current.length === 0) {
      current.push(uid);
      continue;
    }
    var prevEv = eventCache[current[current.length - 1]];
    var gapMin = (ev.getStartTime().getTime() - prevEv.getEndTime().getTime()) / 60000;
    if (gapMin < thresholdMin) {
      current.push(uid);
    } else {
      clusters.push(current);
      current = [uid];
    }
  }
  if (current.length > 0) clusters.push(current);

  if (horizonCutoff) {
    return clusters.filter(function (cluster) {
      if (eventCache[cluster[0]].getStartTime() > horizonCutoff) {
        if (stats) stats.skippedOutOfHorizon += cluster.length;
        return false;
      }
      return true;
    });
  }
  return clusters;
}

function computeClusterHoursByEventId(clusters, eventCache) {
  var clusterHoursByEventId = {};
  clusters.forEach(function (cluster) {
    var totalMs = cluster.reduce(function (sum, uid) {
      var ev = eventCache[uid];
      return sum + (ev.getEndTime().getTime() - ev.getStartTime().getTime());
    }, 0);
    var totalHours = totalMs / 3600000;
    cluster.forEach(function (uid) {
      clusterHoursByEventId[eventCache[uid].getId()] = totalHours;
    });
  });
  return clusterHoursByEventId;
}

function getAcademicClusterHoursForDay(calendar, targetDay) {
  var dayStart = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 0, 0, 0);
  var dayEnd = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), 23, 59, 59);
  var rawEvents = calendar.getEvents(dayStart, dayEnd).filter(function(e) {
    return !e.isAllDayEvent() && classify(e) === EVENT_TYPE.ACADEMIC;
  }).sort(function(a, b) {
    return a.getStartTime().getTime() - b.getStartTime().getTime();
  });

  var eventCache = {};
  var uids = [];
  rawEvents.forEach(function(ev, idx) {
    var key = "AC_EV_" + idx;
    eventCache[key] = ev;
    uids.push(key);
  });

  var clusters = buildClusters(eventCache, uids);
  return computeClusterHoursByEventId(clusters, eventCache);
}

/**
 * safeCreateOrUpdateCalendarEvent — Single Authoritative Gateway for all Calendar Event Writes.
 *
 * Implements the Single Authoritative Creator pattern:
 * 1. Scans the target date window (+/- 12 hours) on the calendar.
 * 2. Matches on normalized title keywords and course tag.
 * 3. If matching event(s) already exist:
 *    - Keeps the first match and updates title/description/color if needed.
 *    - PRUNES any duplicate events immediately!
 * 4. If no match exists:
 *    - Creates the event via calendar.createEvent(...) and sets color.
 *
 * Guarantees 100% idempotent creation: zero duplicate calendar events.
 */
function safeCreateOrUpdateCalendarEvent(calendar, title, startTime, endTime, options) {
  options = options || {};
  if (!calendar) {
    calendar = (typeof getActiveCalendar === 'function') ? getActiveCalendar() : (typeof CalendarApp !== 'undefined' ? CalendarApp.getDefaultCalendar() : null);
  }
  if (!calendar) return null;

  var matches = findAllMatchingAcademicCalendarEvents(calendar, title, startTime, options);
  var matchingEvent = matches.length ? matches[0].event : null;

  var authoritativeEvent = null;
  if (matchingEvent) {
    authoritativeEvent = matchingEvent;
    if (authoritativeEvent.setTitle && authoritativeEvent.getTitle() !== title) {
      authoritativeEvent.setTitle(title);
    }
    if (options.description && authoritativeEvent.setDescription && authoritativeEvent.getDescription() !== options.description) {
      authoritativeEvent.setDescription(options.description);
    }
    if (options.location && authoritativeEvent.setLocation && authoritativeEvent.getLocation() !== options.location) {
      authoritativeEvent.setLocation(options.location);
    }
    if (options.color && authoritativeEvent.setColor) {
      try { authoritativeEvent.setColor(options.color); } catch(e) {}
    }
  } else {
    var createOpts = {};
    if (options.description) createOpts.description = options.description;
    if (options.location) createOpts.location = options.location;

    authoritativeEvent = calendar.createEvent(title, startTime, endTime, createOpts);
    if (options.color && authoritativeEvent && authoritativeEvent.setColor) {
      try { authoritativeEvent.setColor(options.color); } catch(e) {}
    }
  }

  // Collapse duplicates left behind by earlier runs. This is the only place the
  // app deletes a calendar event, so the bar is deliberately high. A candidate
  // must clear three independent gates:
  //   1. exact canonical signature — not the looser fuzzy tier, which can
  //      describe a genuinely different event (a re-sit, "Tenta del 2");
  //   2. exact start instant — the signature only pins the *day*, so two
  //      assignments sharing a generic title ("Inlämning 3") and due at
  //      different hours on the same day are distinct events, not duplicates;
  //   3. not the event just reconciled.
  // Failures are swallowed: a surviving duplicate is cosmetic, whereas an
  // exception here would abort the caller's create/update entirely.
  var authoritativeStart = _eventStartMs(authoritativeEvent);
  for (var d = 1; d < matches.length; d++) {
    var dup = matches[d];
    if (!dup.exact) continue;
    if (dup.event === authoritativeEvent) continue;
    if (authoritativeStart !== null) {
      var dupStart = _eventStartMs(dup.event);
      if (dupStart === null || Math.abs(dupStart - authoritativeStart) > 60000) continue;
    }
    try {
      if (dup.event && typeof dup.event.deleteEvent === 'function') {
        dup.event.deleteEvent();
        if (typeof Logger !== 'undefined') Logger.log('🧹 [DEDUPE] Removed duplicate of "' + title + '"');
      }
    } catch (e) {}
  }

  return authoritativeEvent;
}

/**
 * Start time of a calendar event as epoch ms, or null when unavailable.
 * Kept as a helper so the duplicate check reads as one condition.
 */
function _eventStartMs(ev) {
  if (!ev || typeof ev.getStartTime !== 'function') return null;
  try {
    var t = ev.getStartTime();
    if (!t) return null;
    var ms = (t instanceof Date) ? t.getTime() : new Date(t).getTime();
    return isNaN(ms) ? null : ms;
  } catch (e) {
    return null;
  }
}

/* ============================================================
   COURSE PASSPORT: KIND TEMPLATES AND DEFAULTS (Phase 0)
   ============================================================
   The passport (passport_model.js) is a tree of nodes: course → requirement → however deep the requirement breaks
   down. Everything that behaves differently by kind lives HERE as data, never as an if/else in the model:

     attempts                  the kind can be failed and retried, so it carries an attempt track
     checkpoints               the ticks one attempt goes through (an exam is registered, sat, then has a result)
     refinementThresholdHours  a childless node bigger than this is "too big to swallow whole" (the size half of
                               shouldRefine). A seminar's coarse estimate sits under it, so it never asks
     infoLeadTimeDays          how long getting the spec / refining usually takes (needBy = latestStart − this)
     dailyShareCapHours        how many hours a day this node can take (latestStart = deadline − hours / this)
     coarseHours               the placeholder estimate when neither the slide, the lecturer nor HP give one
     refineImmediately         "too soon" holds at once, deadline or not (a course with no skeleton asks right away)
     sitting                   attended at a fixed time: two sittings that overlap by a minute cannot both be taken
     feedExam                  a TimeEdit exam event (or its resit) links to it: the sync dates its attempt
     noun, rank                its word on every screen ("Quiz 2") and its place in THE order (requirementIdentity)
     ownTask                   work handed in or done for a result: a task in Work of its own, at any depth (work_graph)
     topTask                   plain work: a task of its own when it stands straight under the course
     attended                  something to be at (a seminar, a workshop, a meeting): a task only when it has
                               preparation of its own (Q97); its time is its session, never study time
     asksDue                   with no date anywhere, "When is it due?" is asked (passport_attention.js)
     aliases                   the words an AI uses for the kind ("hand-in", "dugga", "opposition"): read as it (Q95)

   checkpoints are ORDERED, and every one before "result" is a prerequisite of a pass. Every chain starts from being
   admitted to the course (a TimeEdit link was given), which is the course's, not the kind's:
     exam        admitted → registered → sat → passed
     home_exam   admitted → registered → did the work → handed in → passed
     assignment  admitted → did the work → handed in → passed
     lab         admitted → did the work → passed
   "worked" also holds on its own once the node has been broken down and every required child is done, so the
   student never ticks the same thing twice. passChain in passport_model.js reads the chain from here; a kind
   with a different chain is a data change, not a code change.

   The cascade, most specific first, is instance → policies.kinds[kind] → this table → policies (flat, global) →
   PASSPORT_POLICY_DEFAULTS, read by _ppKnob in passport_model.js. A kind missing here takes PASSPORT_POLICY_DEFAULTS whole. */
/* names: the words that name a kind in an item's or a deadline's title ("Obligatorisk uppgift 2" is assignment 2), in
   any language, beside the kind's own name and the matching event type's keywords (Settings > Event types). They
   are only used together with a number, so a broad word here cannot make a calendar event into homework. */
var PASSPORT_KIND_TEMPLATES = {
  exam:       { noun: "Exam", rank: 0, aliases: ["exam", "written exam", "tentamen", "tenta", "examination", "final exam", "salstentamen", "oral exam", "muntlig tentamen"],
                names: ["tenta", "tentamen", "examination"], attempts: true,  sitting: true, feedExam: true, askWindowDays: 14, checkpoints: ["registered", "sat", "result"], refinementThresholdHours: 6,
                /* Q112: its work is preparation for a sitting (you can pass without every chapter): expected, not required */
                workNeed: "expected",
                infoLeadTimeDays: 14, dailyShareCapHours: 3, coarseHours: 40 },
  home_exam:  { noun: "Home exam", rank: 1, ownTask: true, asksDue: true, aliases: ["home exam", "take-home exam", "take home exam", "hemtenta", "hemtentamen"],
                attempts: true,  feedExam: true, checkpoints: ["registered", "worked", "submitted", "result"], refinementThresholdHours: 6,
                workNeed: "expected",
                infoLeadTimeDays: 10, dailyShareCapHours: 3, coarseHours: 30 },
  assignment: { noun: "Assignment", rank: 2, ownTask: true, asksDue: true, aliases: ["assignment", "hand-in", "handin", "hand in", "homework", "inlämning", "inlamningsuppgift", "uppgift", "report", "rapport", "essay", "written assignment", "mandatory assignment"],
                names: ["uppgift", "homework", "handin", "hand in"], attempts: true,  checkpoints: ["worked", "submitted", "result"], refinementThresholdHours: 4,
                infoLeadTimeDays: 5, dailyShareCapHours: 2, coarseHours: 12 },
  project:    { noun: "Project", rank: 3, ownTask: true, asksDue: true, aliases: ["project", "projekt", "projektarbete", "group project", "course project"],
                names: ["projekt", "project"], attempts: true, checkpoints: ["worked", "submitted", "result"], refinementThresholdHours: 6,
                infoLeadTimeDays: 7, dailyShareCapHours: 3, coarseHours: 30 },
  lab:        { noun: "Lab", rank: 4, ownTask: true, asksDue: true, aliases: ["lab", "labb", "laboration", "lab report", "labbrapport", "practical"],
                names: ["labb", "laboration"], attempts: true,  checkpoints: ["worked", "result"], refinementThresholdHours: 4,
                infoLeadTimeDays: 4, dailyShareCapHours: 2, coarseHours: 8 },
  quiz:       { noun: "Quiz", rank: 5, ownTask: true, asksDue: true, aliases: ["quiz", "test", "dugga", "online test", "online quiz", "kontrollskrivning", "duggor"],
                names: ["quiz", "dugga"], attempts: true, checkpoints: ["worked", "submitted", "result"], refinementThresholdHours: 4,
                infoLeadTimeDays: 2, dailyShareCapHours: 2, coarseHours: 2 },
  presentation: { noun: "Presentation", rank: 6, ownTask: true, aliases: ["presentation", "redovisning", "talk", "demo", "demonstration", "pitch", "poster"],
                names: ["presentation", "redovisning"], attempts: true, checkpoints: ["worked", "presented", "result"], refinementThresholdHours: 4,
                infoLeadTimeDays: 4, dailyShareCapHours: 2, coarseHours: 4 },
  peer_review: { noun: "Peer review", rank: 7, ownTask: true, asksDue: true, aliases: ["peer review", "peer-review", "peer assessment", "opposition", "opponering", "kamratgranskning", "review of another group"],
                attempts: true, checkpoints: ["worked", "submitted", "result"], refinementThresholdHours: 4,
                infoLeadTimeDays: 2, dailyShareCapHours: 2, coarseHours: 3 },
  seminar:    { noun: "Seminar", rank: 8, attended: true, aliases: ["seminar", "seminarium", "discussion seminar", "literature seminar"],
                attempts: false, checkpoints: ["attended"], refinementThresholdHours: 4,
                infoLeadTimeDays: 2, dailyShareCapHours: 2, coarseHours: 2 },
  workshop:   { noun: "Workshop", rank: 9, attended: true, aliases: ["workshop", "ethics workshop", "studio", "hackathon"],
                attempts: false, checkpoints: ["attended"], refinementThresholdHours: 4,
                infoLeadTimeDays: 2, dailyShareCapHours: 2, coarseHours: 2 },
  attendance: { noun: "Attendance", rank: 10, attended: true, aliases: ["attendance", "närvaro", "mandatory attendance", "obligatorisk närvaro"],
                attempts: false, checkpoints: ["attended"], refinementThresholdHours: 4,
                infoLeadTimeDays: 2, dailyShareCapHours: 2, coarseHours: 2 },
  meeting:    { noun: "Meeting", rank: 11, attended: true, aliases: ["meeting", "möte", "supervision", "handledning", "supervision meeting", "group meeting", "tutoring", "consultation", "office hours"],
                attempts: false, checkpoints: ["attended"], refinementThresholdHours: 4,
                infoLeadTimeDays: 2, dailyShareCapHours: 2, coarseHours: 1 },
  reading:    { noun: "Reading", rank: 12, topTask: true, aliases: ["reading", "read", "literature", "kurslitteratur", "läsning", "chapter", "article", "paper", "book"],
                attempts: false, checkpoints: [], refinementThresholdHours: 3,
                infoLeadTimeDays: 2, dailyShareCapHours: 2, coarseHours: 2 },
  video:      { noun: "Video", rank: 13, topTask: true, aliases: ["video", "watch", "recording", "lecture recording", "recorded lecture", "film", "inspelning"],
                attempts: false, checkpoints: [], refinementThresholdHours: 3,
                infoLeadTimeDays: 2, dailyShareCapHours: 2, coarseHours: 1 },
  exercise:   { noun: "Exercises", rank: 14, topTask: true, aliases: ["exercise", "exercises", "problem set", "problems", "övning", "övningar", "övningsuppgifter", "practice", "worksheet"],
                attempts: false, checkpoints: [], refinementThresholdHours: 3,
                infoLeadTimeDays: 2, dailyShareCapHours: 2, coarseHours: 3 },
  part:       { noun: "Part", rank: 15, topTask: true, aliases: ["part", "step", "task", "todo", "to-do", "subtask", "activity", "survey", "form", "questionnaire", "enkät"],
                attempts: false, checkpoints: [], refinementThresholdHours: 3,
                infoLeadTimeDays: 2, dailyShareCapHours: 2, coarseHours: 3 },
  /* The course root is a node like any other: a course with no skeleton yet is simply a coarse node, and asking
     for its overview is refining it. refineImmediately makes "too soon" hold from the day the course exists. */
  course:     { attempts: false, checkpoints: [], refinementThresholdHours: 0, refineImmediately: true,
                infoLeadTimeDays: 0, dailyShareCapHours: 8, coarseHours: 100 }
};

/* THE CHAIN AS STEPS (Q113, docs/overhaul/DESIGN_STEPS.md). A kind's `checkpoints` are the steps every chance of it goes
   through; each is shown in the requirement's checklist as a step of its own: what it does (act), where it goes (place:
   first, before the requirement's own steps; last, after them; end, the result), its name (a {noun} is the requirement's
   word, lower case) and the words that tick it. "worked" is not a step: the requirement's own steps ARE the work. A
   requirement can rename, rank or turn off any of them (chainSteps). Data, not code: a new kind's chain needs no code. */
var CHAIN_STEP_DEFS = {
  registered: { name: "Sign up", act: "confirm", place: "first", check: "Signed up" },
  worked:     null,
  sat:        { name: "Sit the {noun}", act: "attend", place: "last", check: "Sat" },
  submitted:  { name: "Hand it in", act: "confirm", place: "last", check: "Handed in" },
  presented:  { name: "Present it", act: "attend", place: "last", check: "Presented" },
  result:     { name: "Result", act: "result", place: "end", check: "Passed" }
};

/* Global tier of the passport cascade. HOURS_PER_HP is the Bologna nominal: 60 hp is one full-time year of about
   1600 h. It includes scheduled teaching, so it is a policy target, not a measurement (plan §4).
   COARSE_PAD_FACTOR inflates ONLY a childless placeholder with no real source; refining a node discards it. */
var PASSPORT_POLICY_DEFAULTS = {
  HOURS_PER_HP: 1600 / 60,
  COARSE_PAD_FACTOR: 1.25,
  refinementThresholdHours: 4,
  infoLeadTimeDays: 3,
  dailyShareCapHours: 2,
  coarseHours: 4
};

/* ── Attention (Phase 4): how the passport asks without nagging ──────────────────────────────────
   Every question has a moment it becomes relevant (askAt) and, for some, a moment after which it is too late
   (deadlineAt). slack = askAt − now places it in a tier:
     ambient    slack > askWindowDays          nothing is said
     queued     0 < slack ≤ askWindowDays      the "Needs info" inbox and the weekly check-in
     next-up    slack ≤ 0                      eligible for the ONE "What's next?" item
     interrupt  irreversible AND now ≥ deadlineAt − criticalWindowDays   the only tier that may notify
   These are the global tier of the cascade; a kind (PASSPORT_KIND_TEMPLATES) or the student can override them. */
var PASSPORT_ATTENTION_DEFAULTS = {
  askWindowDays: 7,
  criticalWindowDays: 3,
  snoozeBaseDays: 1,          // a first "Later" hides it this long; each further one doubles it
  snoozeMaxDays: 7,
  dontKnowRecheckDays: 3,     // "I don't know yet" asks again after this, and resets the backoff
  registrationBufferDays: 1,  // ask to register this long before registration closes
  registrationAskLeadDays: 21,// with no known closing date: start asking this long before the sitting
  clashLeadDays: 28,          // a clash between two sittings is asked about this long before the earlier one
  outcomeAskDays: 10,         // after a sitting or hand-in, ask how it went this long later
  interruptsPerDay: 1,
  checkinEveryDays: 7,
  /* LOAD (the passport sees all courses at once). Every open piece of work, passport and planner alike, is placed as
     LATE as its deadline allows into a normal study day, latest deadline first; where deadlines crowd, earlier work is
     pushed earlier, and its questions come sooner. A stretch that needs more than a normal day is said once. */
  normalStudyHoursPerDay: 3,
  maxStudyHoursPerDay: 5
};

/* The questions the passport can ask, as data. `irreversible` is what may escalate to an interrupt: missing it
   closes a door (registration closes; an exam clash left unresolved means turning up to neither prepared). */
var PASSPORT_QUESTIONS = {
  overview:  { irreversible: false, text: 'What does {name} require? Add its exams and assignments, or paste the slide.' },
  refine:    { irreversible: false, text: 'Break down {name}: it is big and coming up.' },
  resit_date:{ irreversible: false, text: 'When is the resit of {name}? Its work waits for the date.' },
  /* A required hand-in with no date anywhere (SF2): undated work only gets time nothing dated needs. */
  due_unknown:{ irreversible: false, text: 'When is {name} ({course}) due? Until it has a date, it only gets the time that dated work does not need.' },
  /* A step that cannot start before it is due (Q100, 2026-10-08, production: a post-workshop survey that opens when the
     workshop ends at 17:00, inheriting its assignment's 17:00): no time can ever be planned for it, so its date is asked. */
  window_empty:{ irreversible: false, text: '{name} ({course}) can only start {opens}, but it is due then. When is it really due?' },
  register:  { irreversible: true,  text: 'Sign up for {name}.' },
  register_unknown: { irreversible: false, text: 'Have you signed up for {name}? (When does registration close?)' },
  clash:     { irreversible: true,  text: '{name} clashes with {other}. Which will you sit?' },
  outcome:   { irreversible: false, text: 'How did {name} go?' },
  /* The date passed and the step that hands it in (sat, submitted, done) was never ticked: asked at once, since the
     next chance (and a word to the teacher) is sooner the earlier it is known. */
  missed:    { irreversible: false, text: '{name} was due {due}. Did you {act}?' },
  heavy:     { irreversible: false, text: 'Until {until}, your courses need about {pace} h of study a day (a normal day is {normal} h). {start}' }
};

/* Internal state → the three states the student sees (plan §2). An attempt state and a plain leaf's state share
   this one table. `komplettering` displays as failed but is flagged distinctly ("needs completion"). */
var PASSPORT_DISPLAY_STATE = {
  not_started: "unknown", in_progress: "unknown", blocked: "unknown", submitted: "unknown",
  awaiting_result: "unknown", unknown: "unknown",
  done: "done", passed: "done",
  failed: "failed", komplettering: "failed",
  /* "I'll take the resit instead" (two exams at the same time, say): the sitting is closed without a result,
     neither a fail nor a pass, and the next attempt is the one that counts. */
  deferred: "unknown",
  /* The deadline passed without a hand-in (or the exam was not sat): not a fail, the next chance is what counts. */
  missed: "unknown"
};

/* What a due date can be anchored to, so it keeps meaning what the student chose ("before lecture 5", "tonight",
   "end of the week") instead of being a bare date. `event` ties it to a calendar event by id, so the date can follow
   the event if the timetable moves it. The resolved date (dueBy) is still what planning reads. */
var PASSPORT_DUE_ANCHORS = ["event", "end_of_day", "end_of_week", "date"];

/* Where an estimate came from, strongest first (plan §4). A weaker source never overrides a stronger one. */
var PASSPORT_ESTIMATE_SOURCES = ["user", "lecturer", "ai", "harness", "hpNominal", "coarse"];

/* What an AI progress report may say about a leaf. Pass/fail is the student's alone, so neither "failed" nor
   "passed" is here. */
var PASSPORT_REPORT_STATES = ["not_started", "in_progress", "blocked", "done"];

var PASSPORT_AI_POLICIES = ["full", "describe_only", "off"];

// ── Module exports for Node.js testing ──
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    EVENT_TYPE: EVENT_TYPE,
    PASSPORT_KIND_TEMPLATES: PASSPORT_KIND_TEMPLATES,
    CHAIN_STEP_DEFS: CHAIN_STEP_DEFS,
    PASSPORT_POLICY_DEFAULTS: PASSPORT_POLICY_DEFAULTS,
    PASSPORT_DISPLAY_STATE: PASSPORT_DISPLAY_STATE,
    PASSPORT_ESTIMATE_SOURCES: PASSPORT_ESTIMATE_SOURCES,
    PASSPORT_REPORT_STATES: PASSPORT_REPORT_STATES,
    PASSPORT_AI_POLICIES: PASSPORT_AI_POLICIES,
    PASSPORT_DUE_ANCHORS: PASSPORT_DUE_ANCHORS,
    PASSPORT_ATTENTION_DEFAULTS: PASSPORT_ATTENTION_DEFAULTS,
    PASSPORT_QUESTIONS: PASSPORT_QUESTIONS,
    SYSTEM_COLORS: SYSTEM_COLORS,
    /* Both readers of the reflection vocabulary live in other files; exporting
       it here is what lets a Node-side test see the same strings GAS sees. */
    REFLECTION_TITLE_MARKERS: REFLECTION_TITLE_MARKERS,
    REFLECTION_TITLE_MARKER_RE: REFLECTION_TITLE_MARKER_RE,
    COURSE_COLOR_IDS: COURSE_COLOR_IDS,
    COURSE_COLOR_FALLBACK_IDS: COURSE_COLOR_FALLBACK_IDS,
    getGoogleColorForCourse: getGoogleColorForCourse,
    getCourseDisplayTag: getCourseDisplayTag,
    resolveCourseTagFromTitleToken: resolveCourseTagFromTitleToken,
    resetCourseDisplayMemo: resetCourseDisplayMemo,
    Clock: Clock,
    EVENT_RULES: EVENT_RULES,
    ACADEMIC_EVENT_CATEGORIES: ACADEMIC_EVENT_CATEGORIES,
    classifyAcademicEvent: classifyAcademicEvent,
    matchNamedEventType: matchNamedEventType,
    isNamedAcademicTitle: isNamedAcademicTitle,
    /* The one predicate for "is this title an exam?". Exported for the same
       reason its neighbour above is: `isExamTask` (scheduling_engine.js) guards
       its call with a typeof test and falls back to `false` -- and a boolean
       predicate that falls back to `false` has not defaulted, it has ANSWERED.
       Left out of this map, every require-based suite read "not an exam" for
       every title, which is how the two assertions in
       test_example_names_removed.js section 2 failed. */
    isExamTitle: isExamTitle,
    isCatchUpBlockTitle: isCatchUpBlockTitle,
    titleCreatesWork: titleCreatesWork,
    examTaskGate: examTaskGate,
    classifyMatchReport: classifyMatchReport,
    _unclassifiedCategory: _unclassifiedCategory,
    extractCourseTag: extractCourseTag,
    getKnownCourseNames: getKnownCourseNames,
    isKnownCourseTitle: isKnownCourseTitle,
    _isPlausibleCourseTag: _isPlausibleCourseTag,
    /* The detection bank and its readers. Exported for the same reason as
       `isExamTitle` above: `resolveCourseFromSeedTokens` and `matchCourseTokens`
       are guarded at their call sites with `typeof ... === 'function'`, and a
       guard that falls back to 'General' has not defaulted — it has answered
       "no course". A suite that could not reach these read "General" for every
       title while the engine, in its one global scope, read the real bank. */
    getCourseDetectionTokens: getCourseDetectionTokens,
    resolveCourseFromSeedTokens: resolveCourseFromSeedTokens,
    matchCourseTokens: matchCourseTokens,
    _courseTokenMode: _courseTokenMode,
    _courseTokenEntry: _courseTokenEntry,
    _courseCodesInText: _courseCodesInText,
    _courseCalNameSpellings: _courseCalNameSpellings,
    _canonicalCourseSpelling: _canonicalCourseSpelling,
    isStudyBlockTitle: isStudyBlockTitle,
    isAppOwnedEventTitle: isAppOwnedEventTitle,
    buildStudyBlockDescription: buildStudyBlockDescription,
    PLACEMENT_REASONS: PLACEMENT_REASONS,
    buildPlacementAccount: buildPlacementAccount,
    describePlacement: describePlacement,
    BLOCK_DECISIONS: BLOCK_DECISIONS,
    buildBlockDecision: buildBlockDecision,
    buildShapeDecisions: buildShapeDecisions,
    buildBlockDecisions: buildBlockDecisions,
    describeBlockDecisions: describeBlockDecisions,
    verifyBlockAgainstAccount: verifyBlockAgainstAccount,
    computeChainGapMin: computeChainGapMin,
    computeChainGapMinDetailed: computeChainGapMinDetailed,
    resolveExamRunwayDays: resolveExamRunwayDays,
    resolvePolicyForEvent: resolvePolicyForEvent,
    _lookupParam: _lookupParam,
    GLOBAL_DEFAULTS: GLOBAL_DEFAULTS,
    GLOBAL_POLICY_SCHEMA_KEYS: GLOBAL_POLICY_SCHEMA_KEYS,
    invalidatePolicyCache: invalidatePolicyCache,
    getSystemPolicies: getSystemPolicies,
    COURSE_RULES: COURSE_RULES,
    resolvePolicy: resolvePolicy,
    buildPlannerPolicyBag: buildPlannerPolicyBag,
    getPlannerCourseRhythms: getPlannerCourseRhythms,
    resolveBlockLengthMin: resolveBlockLengthMin,
    computeBlockDurationMin: computeBlockDurationMin,
    SETTLING_WINDOW_MS: SETTLING_WINDOW_MS,
    POMODORO_WORK_MIN: POMODORO_WORK_MIN,
    MIN_USABLE_CHUNK_MIN: MIN_USABLE_CHUNK_MIN,
    MIN_VIABLE_CHUNK_MIN: MIN_VIABLE_CHUNK_MIN,
    SATELLITE_MAX_COPIES: SATELLITE_MAX_COPIES,
    getFatigueProfile: getFatigueProfile,
    getFatigueDailyCapHours: getFatigueDailyCapHours,
    getFatigueBlockMultiplier: getFatigueBlockMultiplier,
  getEnergyLevelFacts: getEnergyLevelFacts,
  describeEnergyLevels: describeEnergyLevels,
  FATIGUE_BANDS: FATIGUE_BANDS,
    safeCreateOrUpdateCalendarEvent: safeCreateOrUpdateCalendarEvent,
    cleanEventTitle: cleanEventTitle,
    createTaskRecord: createTaskRecord,
    createContainerRecord: createContainerRecord,
    createFlightPlanItem: createFlightPlanItem,
    paceStatusFor: paceStatusFor,
    workRankFor: workRankFor,
    workRankScore: workRankScore,
    paceStyle: paceStyle,
    PACE_VOCABULARY: PACE_VOCABULARY,
    resolveDomainCourse: resolveDomainCourse,
    getCanonicalAcademicSignature: getCanonicalAcademicSignature,
    findMatchingAcademicCalendarEvent: findMatchingAcademicCalendarEvent,
    findAllMatchingAcademicCalendarEvents: findAllMatchingAcademicCalendarEvents,
    PARAM_REGISTRY: PARAM_REGISTRY,
    PARAM_GROUPS: PARAM_GROUPS,
    buildParamRegistryView: buildParamRegistryView,
    buildContainerFieldView: buildContainerFieldView,
    validatePolicyWrite: validatePolicyWrite,
    validateSleepWindow: validateSleepWindow,
    resolveWakeBounds: resolveWakeBounds,
    validateWakeWindowConsistency: validateWakeWindowConsistency,
    DAY_WINDOW_STORE_KEYS: DAY_WINDOW_STORE_KEYS,
    _coerceParamValue: _coerceParamValue,
    resolveBoundaryParam: resolveBoundaryParam,
    resolveChunkDurationMin: resolveChunkDurationMin,
    chunksToHours: chunksToHours,
    hoursToChunks: hoursToChunks,
    resolvePriorHours: resolvePriorHours,
    _mergeContainerRules: _mergeContainerRules,
    getEventTypes: getEventTypes,
    getRemovedEventTypes: getRemovedEventTypes,
    saveEventType: saveEventType,
    invalidateEventTypeCache: invalidateEventTypeCache,
    findKeywordConflicts: findKeywordConflicts,
    suggestedWinningOrder: suggestedWinningOrder,
    USER_EVENT_TYPE_DEFAULT_ORDER: USER_EVENT_TYPE_DEFAULT_ORDER,
    DEFAULT_EVENT_TYPES: DEFAULT_EVENT_TYPES,
    // Anything a caller needs to reason about "which types ship" or "what does
    // an unknown item become" has to be addressable by name. These were global
    // in Apps Script and invisible to require(), which is exactly the kind of
    // asymmetry that lets a wiring test pass while the app is broken.
    DEFAULT_EVENT_TYPE_IDS: DEFAULT_EVENT_TYPE_IDS,
    UNCLASSIFIED_EVENT_TYPE_FALLBACK: UNCLASSIFIED_EVENT_TYPE_FALLBACK,
    getUnclassifiedEventTypeId: getUnclassifiedEventTypeId,
    unclassifiedPolicyReport: unclassifiedPolicyReport,
    setUnclassifiedEventTypeId: setUnclassifiedEventTypeId,
    EVENT_TYPE_RULE_FIELDS: EVENT_TYPE_RULE_FIELDS,
    EVENT_TYPE_RULE_GROUPS: EVENT_TYPE_RULE_GROUPS,
    EVENT_TYPE_FLAGS: EVENT_TYPE_FLAGS,
    validateEventTypeRules: validateEventTypeRules,
    /* Beside the validator because it is the other half of the same door: what
       the validator judges as a write, this removes. */
    resetEventTypeRules: resetEventTypeRules,
    // ── The GROUP vocabulary, addressable by name ─────────────────────────
    // `CONTAINER_TIER_REFUSALS` and `containerRuleRefusal` are read by this
    // file's own container read path, and by the writer in assignment_state.js.
    // The writer guards the call with `typeof containerRuleRefusal ===
    // 'function'`, which is TRUE in Apps Script — one global scope across all
    // files — and FALSE under `require` alone. So without these three in the
    // list the writer silently takes its degraded path: it accepts every rule,
    // and a rule no reader in the engine asks about is reported as "still
    // following the default" instead of refused. Measured with
    // scratch/_probe_tier_save_reports.js, which is why this list exists at all
    // — the comment above it says the same thing about the event-type names.
    CONTAINER_TIER_REFUSALS: CONTAINER_TIER_REFUSALS,
    CONTAINER_STRUCTURAL_RULE_KEYS: CONTAINER_STRUCTURAL_RULE_KEYS,
    containerRuleRefusal: containerRuleRefusal,
    /* Read by assignment_state.js:2441 through a guard that falls back to
       `false`, and by module2_generator.js:1340 through one that falls back
       to `false`. An answer, not a default -- see the note above
       `containerRuleRefusal`, which is the same defect and the reason this
       list is maintained by hand. */
    _isDailyHudCard: _isDailyHudCard,
    classify: classify
  };
}