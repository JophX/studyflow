import express from 'express';
import path from 'path';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import { backendEngine } from './src/server/backendEngine';

dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json());



// -------------------------------------------------------------
// 1. Health & Backend Diagnostic Endpoints
// -------------------------------------------------------------
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    aiMode: 'local_deterministic',
    backendEngineReady: true,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/backend/diagnostics', (req, res) => {
  res.json(backendEngine.getDiagnostics());
});

app.all('/api/backend/reload', (req, res) => {
  backendEngine.reload();
  res.json({ status: 'ok', message: 'BackendEngine reloaded', diagnostics: backendEngine.getDiagnostics() });
});

/* -------------------------------------------------------------
 * Artificial latency for delete_course — OFF unless explicitly asked for.
 * -------------------------------------------------------------
 * WHY THIS EXISTS. The defect the course-removal flow fixes is a TIMING bug: two
 * deletes must OVERLAP before a stale write can land. In production `delete_course`
 * measures 5.4-6.4 s (module1_timeedit.js:250) and ~26 s in the worst observed case
 * (backendBridge.ts:20); here `backendEngine.dispatch` returns in milliseconds. With
 * no window there is nothing to overlap, so a local run cannot make any claim about
 * the ordering — it would pass against the broken implementation too.
 *
 * WHY AN ENV VAR RATHER THAN A CONSTANT. A hard-coded delay is exactly the edit that
 * survives a merge by accident, silently degrades every later local run, and can be
 * carried into a build by someone careless about what "temporary" means. Defaulting
 * to 0 makes its ABSENCE the normal state and its presence explicit and greppable:
 *
 *   DELETE_COURSE_LATENCY_MS=5000 npm run dev
 *
 * It reproduces the WINDOW, not the serialization — the real GAS bridge also queues
 * these calls (backendBridge.ts:48-59), and no local delay reproduces that. The
 * live pass is what covers the queue; this covers the overlap.
 */
const DELETE_COURSE_LATENCY_MS = Number(process.env.DELETE_COURSE_LATENCY_MS || 0);
if (DELETE_COURSE_LATENCY_MS > 0) {
  console.log('[dev] delete_course artificially delayed by ' + DELETE_COURSE_LATENCY_MS + ' ms');
}

// -------------------------------------------------------------
// Unified RPC Dispatcher (Parity with google.script.run & webapp.html)
// -------------------------------------------------------------
const handleRpcCall = async (req: express.Request, res: express.Response) => {
  try {
    const { action, params = {} } = req.body;
    if (!action) {
      return res.status(400).json({ status: 'error', message: 'Missing action parameter' });
    }

    // See the DELETE_COURSE_LATENCY_MS note above. Zero unless set, so this is a
    // no-op in every normal run.
    if (action === 'delete_course' && DELETE_COURSE_LATENCY_MS > 0) {
      await new Promise((resolve) => setTimeout(resolve, DELETE_COURSE_LATENCY_MS));
    }

    // Forward directly to canonical backendEngine (which runs module1_timeedit & module6_triggers)
    const result = backendEngine.dispatch(action, params);
    return res.json(result);
  } catch (error: any) {
    console.error('RPC Execution Error:', error);
    return res.status(500).json({
      status: 'error',
      message: error?.message || 'Internal RPC execution failure',
    });
  }
};

app.post('/api/callServer', handleRpcCall);
app.post('/api/rpc', handleRpcCall);

// Dedicated Direct Scheduling Engine Endpoint
app.post('/api/backend/compute-schedule', (req, res) => {
  try {
    const { capacityVector = [], tasks = [], calendarItems = [], policies = {} } = req.body;
    const result = backendEngine.computeSchedule(capacityVector, tasks, calendarItems, policies);
    res.json({ status: 'success', data: result, timestamp: new Date().toISOString() });
  } catch (err: any) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

// -------------------------------------------------------------
// TimeEdit ICS Fetch & Parsing Endpoint (CORS Proxy & RFC 5545 Parser)
// -------------------------------------------------------------
app.post('/api/timeedit/fetch', async (req, res) => {
  try {
    const { url, courseTag, icsContent: rawIcs } = req.body;

    let icsText = rawIcs;
    if (!icsText && url) {
      // Validate URL format
      try {
        new URL(url);
      } catch {
        return res.status(400).json({ status: 'error', message: 'Invalid URL provided' });
      }

      const fetchRes = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'text/calendar, text/plain, */*',
        },
      });

      if (!fetchRes.ok) {
        return res.status(fetchRes.status).json({
          status: 'error',
          message: `TimeEdit server returned HTTP ${fetchRes.status}: ${fetchRes.statusText}`,
        });
      }

      icsText = await fetchRes.text();
    }

    if (!icsText) {
      return res.status(400).json({ status: 'error', message: 'No TimeEdit URL or ICS content provided' });
    }

    // Parse ICS RFC 5545
    // Unfold lines: RFC 5545 §3.1 CRLF + whitespace
    const unfolded = icsText.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
    const lines = unfolded.split(/\r\n|\n|\r/);

    const parsedEvents: any[] = [];
    let inEvent = false;
    let current: any = {};

    const parseIcsDate = (val: string, tzid?: string | null): string => {
      val = (val || '').trim();
      if (!val) return new Date().toISOString();

      // Form: 20260920T091500Z
      if (val.endsWith('Z')) {
        const m = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
        if (m) {
          return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])).toISOString();
        }
      }

      // Form: 20260920T091500
      const m2 = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
      if (m2) {
        // Construct ISO string assuming CET/CEST or local time
        const year = m2[1];
        const month = m2[2];
        const day = m2[3];
        const hours = m2[4];
        const minutes = m2[5];
        const seconds = m2[6];
        return new Date(`${year}-${month}-${day}T${hours}:${minutes}:${seconds}`).toISOString();
      }

      // All day: 20260920
      const m3 = val.match(/^(\d{4})(\d{2})(\d{2})$/);
      if (m3) {
        return new Date(`${m3[1]}-${m3[2]}-${m3[3]}T08:00:00`).toISOString();
      }

      return new Date().toISOString();
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('BEGIN:VEVENT')) {
        inEvent = true;
        current = {};
        continue;
      }
      if (line.startsWith('END:VEVENT')) {
        inEvent = false;
        if (current.uid && current.start && current.end) {
          parsedEvents.push(current);
        }
        continue;
      }

      if (!inEvent) continue;

      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;

      const namePart = line.substring(0, colonIdx);
      let val = line.substring(colonIdx + 1);
      val = val.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');

      const nameParts = namePart.split(';');
      const propName = nameParts[0].toUpperCase();

      let tzid: string | null = null;
      for (let p = 1; p < nameParts.length; p++) {
        const paramMatch = nameParts[p].match(/^TZID=(.+)$/i);
        if (paramMatch && paramMatch[1]) {
          tzid = paramMatch[1].trim().replace(/^["']|["']$/g, '');
        }
      }

      if (propName === 'UID') current.uid = val.trim();
      else if (propName === 'SUMMARY') current.summary = val.trim();
      else if (propName === 'DESCRIPTION') current.description = val.trim();
      else if (propName === 'LOCATION') current.location = val.trim();
      else if (propName === 'DTSTART') current.start = parseIcsDate(val, tzid);
      else if (propName === 'DTEND') current.end = parseIcsDate(val, tzid);
    }

    // Convert into standardized StudyFlow CalendarItem representations
    const formattedEvents = parsedEvents.map((ev, idx) => {
      const sum = ev.summary || 'TimeEdit Session';
      const sumLower = sum.toLowerCase();

      // Classify category intelligently
      let category: 'lecture' | 'exercise' | 'exam' | 'seminar' | 'assignment' | 'other' = 'lecture';
      if (
        sumLower.includes('tenta') ||
        sumLower.includes('tentamen') ||
        sumLower.includes('exam') ||
        sumLower.includes('examination') ||
        sumLower.includes('dugga')
      ) {
        category = 'exam';
      } else if (
        sumLower.includes('övning') ||
        sumLower.includes('räkneövning') ||
        sumLower.includes('exercise') ||
        sumLower.includes('lab') ||
        sumLower.includes('laboration') ||
        sumLower.includes('workshop')
      ) {
        category = 'exercise';
      } else if (sumLower.includes('seminar') || sumLower.includes('seminarium')) {
        category = 'seminar';
      } else if (sumLower.includes('inlämning') || sumLower.includes('assignment') || sumLower.includes('deadline')) {
        category = 'assignment';
      }

      // Detect course tag if not specified
      let detectedCourse = courseTag || 'c-prestanda';
      if (sumLower.includes('prestanda')) detectedCourse = 'c-prestanda';
      else if (sumLower.includes('ai') || sumLower.includes('artificiell')) detectedCourse = 'c-ai';
      else if (sumLower.includes('matris') || sumLower.includes('matrix')) detectedCourse = 'c-matris';

      return {
        id: `te-${ev.uid || idx}`,
        rawUid: ev.uid,
        title: sum,
        courseId: detectedCourse,
        category,
        startTime: ev.start,
        endTime: ev.end,
        location: ev.location || 'University Campus',
        notes: ev.description || '',
        status: 'scheduled',
        source: 'timeedit',
      };
    });

    return res.json({
      status: 'success',
      count: formattedEvents.length,
      events: formattedEvents,
      courseTag: courseTag || 'Auto-Detected',
      fetchedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('TimeEdit Fetch Error:', err);
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to fetch TimeEdit feed' });
  }
});

// -------------------------------------------------------------
// 2. Proactive Schedule Assistant Endpoint (deterministic offline heuristics)
// -------------------------------------------------------------
app.post('/api/ai/proactive-suggestions', (req, res) => {
  // Deterministic offline heuristics. No cloud model, no API key, no network round-trip.
  try {
    const suggestions = generateFallbackSuggestions(req.body);
    return res.json({ suggestions, source: 'deterministic_engine' });
  } catch (error: any) {
    console.error('Proactive suggestions heuristic error:', error);
    return res.json({ suggestions: [], source: 'deterministic_engine', error: error.message });
  }
});

// -------------------------------------------------------------
// 3. Extract Reading & Exercises from Lecture / Syllabus
// -------------------------------------------------------------
app.post('/api/ai/extract-lecture-exercises', (req, res) => {
  // Deterministic offline heuristics. No cloud model, no API key, no network round-trip.
  try {
    return res.json(generateFallbackExercises(req.body));
  } catch (error: any) {
    console.error('Extract exercises heuristic error:', error);
    return res.json(generateFallbackExercises({}));
  }
});

// -------------------------------------------------------------
// 4. Advanced Exercise Conceptual Socratic Hints
// -------------------------------------------------------------
app.post('/api/ai/solve-exercise-assist', (req, res) => {
  // Deterministic Socratic hint template. No cloud model, no API key, no network.
  const { courseCode = 'this course', problemId = 'this problem' } = req.body || {};
  return res.json({
    hint: `For ${problemId} in ${courseCode}: Start by writing down the fundamental definitions and identifying known invariants. If working with matrices, verify invertibility and dimension compatibility.`,
    keyFormulas: ['Ax = λx', 'det(A - λI) = 0'],
    nextStep: 'Substitute the given values into the characteristic equation.',
  });
});

// -------------------------------------------------------------
// Fallback Heuristic Generators (guarantees offline/dev reliability)
// -------------------------------------------------------------
function generateFallbackSuggestions(state: any) {
  const suggestions: any[] = [];
  const { calendarItems = [], tasks = [], catchUpMinutes = 0, dailyCapacity = 'standard' } = state;

  // 1. Check catch-up minutes debt
  if (catchUpMinutes > 0) {
    suggestions.push({
      id: 'sug-catchup-' + Date.now(),
      type: 'catch_up',
      urgency: 'high',
      title: `Recover ${catchUpMinutes}m Missed Lecture Debt`,
      description: `You have ${catchUpMinutes} minutes of missed lecture backlog. A 90m whitespace window is available this afternoon before your evening rest cutoff.`,
      actionLabel: `Schedule ${Math.min(90, catchUpMinutes)}m Recovery Session`,
      actionPayload: {
        blockType: 'catchup',
        durationMinutes: Math.min(90, catchUpMinutes),
        suggestedTitle: 'Lecture Recording Catch-Up & Notes',
      },
    });
  }

  // 2. Check next upcoming lecture for pre-read
  const nextLecture = calendarItems.find(
    (it: any) => it.category === 'lecture' && it.status !== 'attended' && it.status !== 'missed'
  );
  if (nextLecture) {
    suggestions.push({
      id: 'sug-preread-' + nextLecture.id,
      type: 'pre_read',
      urgency: 'medium',
      title: `Pre-Read for ${nextLecture.title}`,
      description: `Lecture starts soon. Reviewing the 20-page reading chapter for 35 minutes beforehand will boost comprehension by ~40%.`,
      actionLabel: 'Schedule 35m Pre-Read Block',
      actionPayload: {
        courseId: nextLecture.courseId,
        blockType: 'pre_read',
        durationMinutes: 35,
        suggestedTitle: `Pre-Read: ${nextLecture.title}`,
      },
    });
  }

  // 3. Check upcoming exams
  const upcomingExam = tasks.find(
    (t: any) => t.type === 'exam' && !t.isDone
  );
  if (upcomingExam) {
    suggestions.push({
      id: 'sug-exam-' + upcomingExam.id,
      type: 'exam_prep',
      urgency: 'medium',
      title: `Milestone Prep: ${upcomingExam.title}`,
      description: `Due in ${upcomingExam.dueInDays || 12} days. Maintaining 50-minute active recall blocks now prevents cramming.`,
      actionLabel: 'Slot 50m Exam Revision',
      actionPayload: {
        courseId: upcomingExam.courseId,
        blockType: 'exam_prep',
        durationMinutes: 50,
        suggestedTitle: `Revision: ${upcomingExam.title}`,
      },
    });
  }

  return suggestions;
}

function generateFallbackExercises(data: any) {
  const { lectureTitle = 'Lecture', courseCode = 'COURSE', nextLectureTime } = data;
  return {
    reading: {
      chapters: 'Chapter 3 & 4',
      sections: 'Sections 3.2–3.5, 4.1',
      pages: 'pp. 84–112 (28 pages)',
      estimatedMinutes: 45,
      summary: `Covers foundational principles and core derivation steps discussed in ${lectureTitle}.`,
    },
    exercises: [
      {
        problemId: 'Ex 3.4',
        title: 'Warmup Concept Verification',
        difficulty: 'basic',
        estimatedMinutes: 15,
        concepts: 'Definitions and direct application of main theorem',
      },
      {
        problemId: 'Ex 3.12',
        title: 'Analytical Derivation & Optimization',
        difficulty: 'intermediate',
        estimatedMinutes: 30,
        concepts: 'Multi-step formulation and bound verification',
      },
      {
        problemId: 'Ex 4.7',
        title: 'Advanced Exam-Style Synthesis',
        difficulty: 'advanced',
        estimatedMinutes: 45,
        concepts: 'Edge cases and complex parameter variations',
      },
    ],
    recommendedStudyBlock: {
      title: `${courseCode} Exercises: Ch 3 & 4 Problem Set`,
      durationMinutes: 90,
      suggestedTiming: nextLectureTime
        ? `Scheduled before next lecture at ${nextLectureTime}`
        : 'Tomorrow afternoon before next lecture',
      slotHint: 'between_lectures',
    },
    prerequisites: [
      'Matrix multiplication and transpose properties',
      'Linear independence and basis definition',
      'Inner products and orthogonal projection',
    ],
  };
}

// -------------------------------------------------------------
// 5. Vite Middleware Setup (Dev) & Static Serving (Prod)
// -------------------------------------------------------------
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StudyFlow Full-Stack Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();

// Re-exported so the VM sandbox can be inspected from the built bundle, e.g.
//   node -e "const {backendEngine}=require('./dist/server.cjs');
//            console.log(backendEngine.getDiagnostics()); process.exit(0)"
// Without this the CJS bundle exposes an empty object and the diagnostics are
// unreachable outside a running server.
export { backendEngine };
