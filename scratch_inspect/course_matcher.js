/* ============================================================
   COURSE MATCHER — container-driven course detection
   ============================================================
   Before: a hardcoded regex bank inside module1b_canvas.js.
           Adding a course meant editing that function.

   Now:    every course container may declare `rules.courseDetectionTokens`.
           matchCourseFromText walks the containers, scores token hits, and
           returns the best course code.

           Adding a course is a data edit — write a container with its tokens
           (or use the WebApp settings / set_course_tokens RPC). No code change.

   Resolution order in resolveCourseFromRawText:
     1. Container tokens      — user-editable, the intended path
     2. Detection bank        — getCourseDetectionTokens() in rules.js (fail-safe)
     3. Bracket syntax        — [CourseName]
     4. 'General'

   Step 2 is what keeps detection from degrading to 'General' when the container
   store is empty or not yet seeded. The bank is DERIVED — from the configured
   TimeEdit feed tags, the calendar name and course codes `syncTimeEdit`
   captured for each feed, and COURSE_REGISTRY — so it names only the user's own
   courses, and is empty until they configure one.
   ============================================================ */

/* Scoring, tie-breaks and token normalisation live in rules.js (the SSOT). */

/**
 * Walk course containers and return the best-scoring course.
 *
 * @param {string} text       Raw text to classify (title + description).
 * @param {Array}  containers listAllContainers() output.
 * @returns {{code:string, score:number, hits:string[], containerId:string}}
 *          code === 'General' and score === 0 when nothing matched.
 */
function matchCourseFromText(text, containers) {
  var none = { code: 'General', score: 0, hits: [], containerId: 'root' };
  if (!text || !Array.isArray(containers)) return none;

  var lower = String(text).toLowerCase();
  var candidates = [];

  for (var i = 0; i < containers.length; i++) {
    var c = containers[i];
    if (!c || !c.courseFilter) continue;                 // only course containers participate
    var cid = String(c.id || '');
    if (cid === 'root' || cid.indexOf('cat_') === 0) continue;

    var rules = c.rules || {};
    var toks = Array.isArray(rules.courseDetectionTokens) ? rules.courseDetectionTokens : [];
    if (toks.length === 0) continue;                     // unseeded containers do not participate

    var m = matchCourseTokens(lower, toks);
    if (m.score <= 0) continue;

    candidates.push({
      // courseFilter is the uppercase matching key; courseCode is the human
      // spelling that goes into calendar titles. Prefer the latter.
      code: c.courseCode || c.courseFilter,
      score: m.score,
      hits: m.hits,
      containerId: cid,
      priority: (typeof c.priority === 'number') ? c.priority : 999
    });
  }

  if (candidates.length === 0) return none;

  // Fully deterministic ordering: most evidence wins, then the more specific
  // container (lower priority number), then container id for a stable last word.
  candidates.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return String(a.containerId).localeCompare(String(b.containerId));
  });

  var best = candidates[0];
  return { code: best.code, score: best.score, hits: best.hits, containerId: best.containerId };
}

/**
 * Resolve a course code from raw event text.
 *
 * Container tokens win when declared; otherwise the SSOT seed bank and bracket
 * syntax keep legacy behaviour intact. Never throws, never returns null.
 *
 * @param {string} title
 * @param {string} [description]
 * @returns {{code:string, score:number, hits:string[], containerId:string|null}}
 */
function resolveCourseFromRawText(title, description) {
  var text = String(title || '') + ' ' + String(description || '');

  var containers = (typeof listAllContainers === 'function') ? listAllContainers() : [];
  var byContainer = matchCourseFromText(text, containers);
  if (byContainer.score > 0 && byContainer.code && byContainer.code !== 'General') {
    return byContainer;
  }

  // Fail-safe: the seed bank in rules.js, so an unseeded or empty container
  // store degrades to legacy behaviour rather than to 'General'.
  if (typeof resolveCourseFromSeedTokens === 'function') {
    return resolveCourseFromSeedTokens(title, description);
  }

  return { code: 'General', score: 0, hits: [], containerId: null };
}

/**
 * Seed the known course containers with their detection tokens.
 *
 * Idempotent: a container that already declares tokens is skipped unless
 * `{ force: true }` is passed. The tokens come from the derived bank, so this
 * seeds the courses the user has actually configured and nothing else.
 *
 * @param {{force?:boolean, dryRun?:boolean}} [opts]
 * @returns {{seeded:string[], created:string[], skipped:Array}}
 */
function seedCourseDetectionTokens(opts) {
  var options = opts || {};
  var force = options.force === true;
  var dryRun = options.dryRun === true;
  var results = { seeded: [], created: [], skipped: [] };

  if (typeof getCourseDetectionTokens !== 'function') {
    results.skipped.push({ code: '*', reason: 'getCourseDetectionTokens not loaded' });
    return results;
  }
  if (typeof getContainerRecord !== 'function' || typeof saveContainerRecord !== 'function' ||
      typeof createContainerRecord !== 'function') {
    results.skipped.push({ code: '*', reason: 'container engine not loaded' });
    return results;
  }

  var bank = getCourseDetectionTokens();
  var codes = Object.keys(bank);
  if (codes.length === 0) {
    results.skipped.push({ code: '*', reason: 'no courses configured — nothing to seed' });
    return results;
  }
  for (var i = 0; i < codes.length; i++) {
    var code = codes[i];
    var cid = 'course_' + code.toLowerCase();
    var tokens = bank[code];

    var existing = null;
    try { existing = getContainerRecord(cid); } catch (e) { existing = null; }

    if (!existing) {
      if (dryRun) { results.created.push(code); continue; }
      try {
        var created = createContainerRecord({
          id: cid,
          name: code + ' Course',
          parentId: 'root',
          courseFilter: code,
          courseCode: code,     // the bank key, spelled as the user spelled it
          priority: 15,
          rules: {
            // Only the detection tokens. This used to also pin
            // `hasPreread/prereadMins/hasReview/reviewMins`, which meant a
            // course discovered by the seeder arrived pre-configured with a
            // 20-minute pre-read that outranked the settings screen — and,
            // since a container is a lower tier than the global default, one
            // the user could not see. Whether a Föreläsning takes a pre-read is
            // the lecture type's business, not the seeder's.
            courseDetectionTokens: tokens
          }
        });
        saveContainerRecord(cid, created);
        results.created.push(code);
      } catch (e) {
        results.skipped.push({ code: code, reason: 'create failed: ' + e.message });
      }
      continue;
    }

    var have = (existing.rules && Array.isArray(existing.rules.courseDetectionTokens))
      ? existing.rules.courseDetectionTokens : [];
    if (have.length > 0 && !force) {
      results.skipped.push({ code: code, reason: 'tokens already set' });
      continue;
    }
    if (dryRun) { results.seeded.push(code); continue; }

    existing.rules = existing.rules || {};
    existing.rules.courseDetectionTokens = tokens;
    try {
      saveContainerRecord(cid, existing);
      results.seeded.push(code);
    } catch (e) {
      results.skipped.push({ code: code, reason: 'save failed: ' + e.message });
    }
  }

  return results;
}
