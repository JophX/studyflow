# StudyFlow

**A personal study planner that turns my university timetable, deadlines and exams into a schedule of study blocks in Google Calendar, and replans as the week changes.**

StudyFlow reads the course timetable (TimeEdit iCal feeds) and the course pages (Canvas feeds). It keeps a model of what each course requires (assignments, labs, exams and their re-sits), and places study blocks around lectures and other events in Google Calendar, respecting sleep, energy and a chosen pace. A React web app is the cockpit: today's plan, focus sessions, progress per course, and an undo for every change. I have used it every day since September 2026 to run my own studies.

| | |
|---|---|
| Development | 15 Sep 2026 onwards: 388 commits in the working repository by 13 Nov (published here as one snapshot) and about 490 versioned production deployments |
| Backend | Google Apps Script (V8), about 54,000 lines of JavaScript in 42 modules ([`scratch_inspect/`](scratch_inspect)) |
| Web app | React 19, TypeScript, Vite, Tailwind, built into a single HTML file served by Apps Script ([`adaptive_study_scheduler/`](adaptive_study_scheduler)) |
| Tests | 46 Node test scripts and a scheduling harness that run the real backend in-process with Apps Script stubs ([`scratch/`](scratch)) |


## How it works

```mermaid
flowchart LR
  TE["TimeEdit iCal feeds"] --> SYNC["Timetable sync (module1_timeedit)"]
  CV["Canvas calendar feed"] --> ING["Deadline ingest (module1b_canvas)"]
  SYNC --> STORE[("Script Properties store: courses, passports, tasks, decisions")]
  ING --> STORE
  STORE --> ENG["Scheduling engine: capacity vector, placer, invariants"]
  ENG --> CAL["Google Calendar: study blocks"]
  UI["React web app (single HTML)"] -- "google.script.run apiCall" --> API["Action registry + admin gate (module6_triggers)"]
  API --> STORE
  API --> ENG
  APP["Study app (LearnHarness fork)"] -- "HTTP GET /exec, outbox" --> API
```

- **One action API.** Every operation is a named action in one registry, with its scope (read, write or admin). The public HTTP surface refuses admin and destructive actions unless the request carries a key. The catalog describes itself (`describe_actions`), so the study app finds the actions without a hand-written client.
- **The scheduler** builds a capacity vector from the calendar and places blocks with a single allocator. A harness ([`scratch/_plan_kit.js`](scratch/_plan_kit.js), [`scratch/plan.js`](scratch/plan.js)) runs the real `computeSchedule` in-process over a seven-step story in which the state carries forward. It checks ten invariants, such as no overlap with lectures, the sleep window and the daily caps, plus idempotence: replanning the planner's own output changes nothing. I checked that the harness is not vacuous by sabotaging it: removing the placer's collision guard turned every later step red.
- **The data model is generic.** A course is a set of requirements, and each requirement has steps and attempts. Nothing is hard-coded for "assignment" or "exam". Every step has an act (do, attend, confirm, result) and a rank (required, expected, optional), and a "ladder" ranks clashing events when two things compete for the same time.

## Problems worth talking about

- **Latency outside my control.** Every Apps Script call costs about 3 s of start-up, whatever it does. Speeding up the server could not help, so I measured where the time went and changed the design:
  - **Client.** Reads run in parallel (at most 6) while writes stay strictly ordered. A browser read cache draws each screen at once and refreshes it in the background. It is invalidated by a server data epoch and by a write-generation counter, so a read that overlapped a write never caches stale data.
  - **Server.** Each request does one store read (a read snapshot) instead of dozens. One progress read had made 66 full store reads.
  - **N+1 calendar reads.** A replan made 33 calendar reads, now 8. A task list was rebuilt 101 times per replan, and is now memoised per snapshot.
  - **Result.** The heaviest screen went from 21 s to about 2 s on first open, and is instant after that.
- **Optimistic UI that never flips back.** A late reply used to redraw a ticked item as unticked. Now every visible change is held as an absolute patch until the server confirms it, and every read carries the time it was asked. A small outbox keeps offline actions on the device, but only actions that are safe to send twice (idempotent). Every write can be undone.
- **Decisions that stick.** The timetable sync gives events new ids, so an answer such as "this is my exam, not that one" used to be lost. The answers are now stored per exam sitting (course and start time), not per event id. A reconcile step runs after every sync and re-applies them.
- **Deploys that fail closed.** The publish script refuses three output shapes that each once caused an outage.

## Run it

Requirements: Node.js 22 or newer, a Google account, and [`clasp`](https://github.com/google/clasp) for deploying.

```bash
cd adaptive_study_scheduler
npm install
npm run dev          # local dev server: runs the Apps Script backend in Node with stubs (src/server/backendEngine.ts)
npm run build:gas    # builds the single-file web app into scratch_inspect/webapp.html (some tests read it)
# deploy (needs your own Apps Script project; .clasp.json is not included):
#   clasp push --force   (from the repository root, rootDir scratch_inspect)
#   clasp deploy --deploymentId <your deployment id>

cd ..
node scratch/plan.js all          # the scheduling story and its ten invariants
node scratch/test_exam_stress.js  # any of the scratch/test_*.js scripts runs on its own
```

## Scope and honest notes

- StudyFlow is built for one user, me. The timetable sources are set up for my university, but they go through a course matcher and are not hard-coded.
- This repository is a cleaned copy of my working repository. It contains the backend, the web app, and the tests that pass on the current code without my personal data. Two groups of tests were left out: older tests that went stale after two redesigns, and the newer probe suite, which replays snapshots of my real calendar. My working notes, the test fixtures built from my real calendar, `.clasp.json` and every deployment id, feed URL and secret were removed.
- `scratch_inspect/` is the Apps Script root that `clasp` pushes, and the folder kept that name for that reason.

## License

Copyright (c) 2026 Josephat Mugisha. All rights reserved. The source is public to read and evaluate; see [`LICENSE`](LICENSE).
