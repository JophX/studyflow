const fs = require('fs');

const realEvents = [
  {
    id: "fnm3ci5m1t73ajdnmk5qgajf78",
    title: "🎯 Exam (1/24) [Concept Synthesis] · AI: Examination",
    startMs: Date.parse("2026-09-21T06:00:00.000Z"),
    endMs: Date.parse("2026-09-21T06:50:00.000Z"),
  },
  {
    id: "ov6fjpqs9evrik7ojbfurfln3k",
    title: "AI · Handledning",
    startMs: Date.parse("2026-09-21T13:00:00.000Z"),
    endMs: Date.parse("2026-09-21T15:00:00.000Z"),
    room: "MIT.A.316",
  },
  {
    id: "n841c3t1r3h7teeecv8nhlkn54",
    title: "Matris · Laboration",
    startMs: Date.parse("2026-09-23T11:00:00.000Z"),
    endMs: Date.parse("2026-09-23T14:00:00.000Z"),
    room: "MIT.A.166",
  },
  {
    id: "pqk6s5g4egl7949b8f4l2fvvo0",
    title: "AI · Handledning",
    startMs: Date.parse("2026-09-24T13:00:00.000Z"),
    endMs: Date.parse("2026-09-24T15:00:00.000Z"),
    room: "MIT.A.316",
  },
  {
    id: "meoso3avt55b6gjd5k0ut2gl0k",
    title: "Prestanda · Handledning",
    startMs: Date.parse("2026-09-25T11:15:00.000Z"),
    endMs: Date.parse("2026-09-25T13:00:00.000Z"),
  }
];

global.CalendarApp = {
  getDefaultCalendar: () => ({
    getEvents: (s, e) => {
      return realEvents.filter(ev => ev.endMs >= s.getTime() && ev.startMs <= e.getTime()).map(ev => ({
        getId: () => ev.id,
        getTitle: () => ev.title,
        getStartTime: () => new Date(ev.startMs),
        getEndTime: () => new Date(ev.endMs),
        isAllDayEvent: () => false,
        getLocation: () => ev.room || "",
        getDescription: () => "",
      }));
    }
  })
};

global.Session = { getScriptTimeZone: () => "Europe/Stockholm" };
global.Utilities = {
  formatDate: (d, tz, fmt) => {
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  },
  newBlob: (s) => ({ getBytes: () => Buffer.from(s || '') })
};
global.Logger = { log: (msg) => console.log('LOGGER:', msg) };

const assignCode = fs.readFileSync('scratch_inspect/assignment_state.js', 'utf8');
eval(assignCode);

const rulesCode = fs.readFileSync('scratch_inspect/rules.js', 'utf8');
eval(rulesCode);

console.log('\n--- Testing Next Week Multi-Day Range ---');
const mondayMs = Date.parse('2026-09-21T00:00:00+02:00');
const fridayMs = Date.parse('2026-09-25T23:59:59+02:00');

const state = get_cockpit_state({
  startDateMs: mondayMs,
  endDateMs: fridayMs,
  days: 5
});

console.log('dayStream items count:', state.dayStream.length);
state.dayStream.forEach(i => {
  console.log(` - [${i.type}] ${i.title} (${i.timeFormatted}) startMs=${i.startMs} localDate=${new Date(i.startMs).getDate()} localHour=${new Date(i.startMs).getHours()}`);
});

// Now let's test how WeeklyTimetableView matches these items:
const toDateKey = (date) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

// Next week columns: Sep 21 - Sep 25
const weekDays = [21, 22, 23, 24, 25].map(d => new Date(2026, 8, d));
const hours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19];

console.log('\n--- Testing Timetable Grid Placement ---');
let placedCount = 0;
weekDays.forEach(day => {
  const dayKey = toDateKey(day);
  hours.forEach(hour => {
    const matching = state.dayStream.filter(item => {
      const itemDate = new Date(item.startMs);
      return toDateKey(itemDate) === dayKey && itemDate.getHours() === hour;
    });
    if (matching.length > 0) {
      placedCount += matching.length;
      console.log(`Placed at ${dayKey} ${hour}:00 ->`, matching.map(m => m.title).join(', '));
    }
  });
});

console.log(`\nTotal events placed in grid: ${placedCount} of ${state.dayStream.length}`);
