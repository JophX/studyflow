const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

console.log('--- Testing TimeEdit Clear & Connection Badges parity ---');

// 1. Test cockpitMapper.ts extractCourses logic
console.log('\n[1] Testing cockpitMapper extractCourses guard for cleared URLs');

// We can compile/run the extractCourses logic in a VM or simulate the exact function
const mapperCode = fs.readFileSync(
  path.join(__dirname, '../adaptive_study_scheduler/src/services/cockpitMapper.ts'),
  'utf8'
);

// Verify mapper code contains the guard
assert(
  mapperCode.includes('prev.timeEditFeedConnected === false && !prev.timeEditUrl'),
  'cockpitMapper must contain the guard for cleared timeEditUrl'
);
assert(
  mapperCode.includes('course.timeEditUrl = undefined;'),
  'cockpitMapper must clear timeEditUrl when guard fires'
);
assert(
  mapperCode.includes('course.timeEditFeedConnected = false;'),
  'cockpitMapper must set timeEditFeedConnected to false'
);
console.log('  ok   cockpitMapper contains cleared-URL hydration guard');

// 2. Era 3: the Courses screen (CoursesView) says whether a timetable is connected from the link itself
console.log('\n[2] Testing the Courses screen connection line');
const viewCode = fs.readFileSync(
  path.join(__dirname, '../adaptive_study_scheduler/src/components/courses/CoursesView.tsx'),
  'utf8'
);
assert(
  viewCode.includes("{c.timeEditUrl ? 'Timetable connected' : 'No timetable link'}"),
  'CoursesView must say "Timetable connected" only when the course has a link, and "No timetable link" otherwise'
);
assert(
  viewCode.includes('timeEditFeedConnected: !!next'),
  'clearing the link must mark the feed as disconnected locally'
);
console.log('  ok   CoursesView reads the connection from the link');

// 3. A course edit updates the list without a replan; only removal and rule changes replan
console.log('\n[3] Testing App.tsx and CoursesView onSaveCourseSettings');
const appCode = fs.readFileSync(
  path.join(__dirname, '../adaptive_study_scheduler/src/App.tsx'),
  'utf8'
);
assert(
  /onSaveCourseSettings=\{\(next\) => \{ setCourses\(next\); coursesRef\.current = next; \}\}/.test(appCode),
  'App.tsx must pass an onSaveCourseSettings that does not replan'
);
assert(
  viewCode.includes('onSaveCourseSettings: (courses: Course[]) => void;'),
  'CoursesView must declare onSaveCourseSettings'
);
assert(
  viewCode.includes("'Timetable link', false"),
  'saving a timetable link must not replan by itself'
);
console.log('  ok   App.tsx and CoursesView wired without premature rebalance');

// 4. Test backend update_course_policy case-insensitivity and COURSE_REGISTRY sync
console.log('\n[4] Testing backend update_course_policy with COURSE_REGISTRY');
const SHIPPED = path.join(__dirname, '../scratch_inspect');

function buildBackendContext() {
  const props = {
    CUSTOM_TIMEEDIT_FEEDS: JSON.stringify({
      "5dv118": "https://example.invalid/5dv118.ics"
    }),
    COURSE_REGISTRY: JSON.stringify({
      "5DV118": {
        name: "5DV118 Course",
        code: "5DV118",
        timeeditUrl: "https://example.invalid/5dv118.ics"
      }
    })
  };

  const ctx = vm.createContext({
    console: { log: () => {}, warn: () => {}, error: () => {} },
    JSON, Math, Date, Object, Array, String, Number, Boolean, RegExp,
    Error, TypeError, RangeError, isNaN, isFinite, parseFloat, parseInt,
    encodeURIComponent, decodeURIComponent, escape, unescape,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props[k] === undefined ? null : props[k]),
        setProperty: (k, v) => { props[k] = String(v); },
        deleteProperty: (k) => { delete props[k]; }
      })
    },
    Logger: { log: () => {} }
  });

  const files = ['rules.js', 'assignment_state.js', 'module1_timeedit.js'];
  for (const f of files) {
    const code = fs.readFileSync(path.join(SHIPPED, f), 'utf8');
    vm.runInContext(code, ctx, { filename: f });
  }

  return { ctx, props };
}

const { ctx, props } = buildBackendContext();

// Now call update_course_policy with uppercase courseCode and empty timeEditUrl
vm.runInContext(`
  var res = update_course_policy({
    courseCode: "5DV118",
    timeEditUrl: ""
  });
`, ctx);

const customFeeds = JSON.parse(props.CUSTOM_TIMEEDIT_FEEDS || '{}');
const registry = JSON.parse(props.COURSE_REGISTRY || '{}');

assert(
  !customFeeds['5dv118'] && !customFeeds['5DV118'],
  'CUSTOM_TIMEEDIT_FEEDS must have removed 5dv118 feed despite case differences'
);
console.log('  ok   CUSTOM_TIMEEDIT_FEEDS removed course feed case-insensitively');

assert(
  !registry['5DV118'].timeeditUrl,
  'COURSE_REGISTRY must have cleared timeeditUrl for 5DV118'
);
console.log('  ok   COURSE_REGISTRY cleared timeeditUrl');

console.log('\nAll tests passed successfully!');
