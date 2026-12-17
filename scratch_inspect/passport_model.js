/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   COURSE PASSPORT MODEL: the pure core (Phase 0). No I/O, no clock, no globals written.

   A course is a tree of NODES, all one shape, nested as deep as the requirement actually breaks down:

       course (root) → exam → "Read chapter 4" → "Section 4.1" → "Exercises 4.1–4.9"
                     → assignment 2 (still coarse: no children yet)
                     → seminar attendance (a leaf by nature)

   node = { id, parentId, name, kind, origin, required, children: [node…], attempts: null | [attempt…],
            estimate: { hours, source, confidence } | null, state, dueBy, dueBySource, linkedTaskId,
            aiPolicy, source, refinedFrom }

   THREE SOURCES, ONE TREE. The slide ingestion, the AI's refine and the student all grow the same tree through
   the same node shape; `origin` ("ingest" | "ai" | "user") only records who. The student may add, edit, remove
   and tick anything, at any depth, at any time, and may enter dates. The AI may add children and tick plain
   leaves, never set a date or a result. Nothing is special-cased by where a node came from beyond that.

   THE RULES THIS FILE HOLDS
   - A childless node is coarse. Its estimate and (if it has no attempts) its state are AUTHORED.
   - A node with children is a container. Its estimate is the SUM of its children and its state is ROLLED UP from
     the required ones; whatever it held before refinement is kept only as `refinedFrom`, for "scope grew" (§7).
     This is what stops padding compounding down a branch: a padded guess never coexists with a child sum.
   - A node that is sat or submitted (exam, assignment, lab: its kind template says `attempts`) is passed ONLY by an
     attempt the student marked passed. That is what passing means, not a design choice: reading every chapter under
     an exam is preparation, never a pass. Its children feed its hours and progress and nothing else. With no
     attempt recorded (an empty or missing track) it is not started — it never falls back to its children.
   - A pass has prerequisites, in order: on the course (enrolment, which a TimeEdit link establishes) → every
     checkpoint before "result" in the kind's list (exam: registered, sat; assignment: worked, submitted) → the
     result. "worked" also holds when the node is broken down and every required child is done. A "passed"
     attempt with an earlier link missing is NOT counted as done; it is shown with `missingSteps` so the gap is
     visible rather than silently believed. passChain / nextStep expose the same chain for asking the next question.
   - Dates are never invented. A null deadline stays null; the course period end propagates down flagged
     "implied" (a real upper bound, not a date anyone set).
   - Kind behaviour is data (PASSPORT_KIND_TEMPLATES in rules.js), read through one cascade, _ppKnob.
   - Every function returns new data. Nothing passed in is mutated.

   Names: the plan's `refine(node, policies, now)` is `shouldRefine` here, so the predicate is not confused with the
   AI's refine operation, which is `applyRefine`. Helpers carry the _pp prefix (one global scope under Apps Script).
   Pinned by scratch/test_passport.js.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

var _PP_DAY_MS = 24 * 60 * 60 * 1000;

/* The policy tables live in rules.js. Under Apps Script they are globals of the shared scope; under Node they are
   that module's exports. */
function _ppTables() {
  if (typeof PASSPORT_KIND_TEMPLATES !== 'undefined') {
    return { kinds: PASSPORT_KIND_TEMPLATES, defaults: PASSPORT_POLICY_DEFAULTS, display: PASSPORT_DISPLAY_STATE,
      sources: PASSPORT_ESTIMATE_SOURCES, reportStates: PASSPORT_REPORT_STATES, aiPolicies: PASSPORT_AI_POLICIES,
      dueAnchors: PASSPORT_DUE_ANCHORS, chainSteps: (typeof CHAIN_STEP_DEFS !== 'undefined' ? CHAIN_STEP_DEFS : {}) };
  }
  var r = require('./rules.js');
  return { kinds: r.PASSPORT_KIND_TEMPLATES, defaults: r.PASSPORT_POLICY_DEFAULTS, display: r.PASSPORT_DISPLAY_STATE,
    sources: r.PASSPORT_ESTIMATE_SOURCES, reportStates: r.PASSPORT_REPORT_STATES, aiPolicies: r.PASSPORT_AI_POLICIES,
    dueAnchors: r.PASSPORT_DUE_ANCHORS, chainSteps: r.CHAIN_STEP_DEFS || {} };
}

/* The cascade, most specific first (plan §5: Global → kind → … → instance, the later tier winning):
   instance (node.policy) → policies.kinds[kind] → the kind template → policies (flat, the global tier) → global
   default. The first tier that defines the key wins, so a kind's shipped value outranks a global setting and a
   user's per-kind setting outranks both. */
function _ppKnob(key, kind, policies, node) {
  var t = _ppTables();
  var p = policies || {};
  var tiers = [node && node.policy, p.kinds && p.kinds[kind], t.kinds[kind], p, t.defaults];
  for (var i = 0; i < tiers.length; i++) {
    if (tiers[i] && tiers[i][key] !== undefined && tiers[i][key] !== null) return tiers[i][key];
  }
  return null;
}

function _ppTemplate(kind) {
  return _ppTables().kinds[kind] || null;
}

function _ppClone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }

function _ppToMs(v) {
  if (v === null || v === undefined || v === '') return null;
  var ms = (typeof v === 'number') ? v : (v instanceof Date ? v.getTime() : Date.parse(v));
  return isNaN(ms) ? null : ms;
}

function _ppSlug(s) {
  var out = String(s || '').toLowerCase()
    .replace(/[åä]/g, 'a').replace(/ö/g, 'o')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return out || 'node';
}

/* A fresh id under `base` that no node in `taken` already uses. */
function _ppUniqueId(base, taken) {
  var id = base, n = 2;
  while (taken[id]) id = base + '_' + (n++);
  taken[id] = true;
  return id;
}

function _ppIndexIds(node, into) {
  into = into || {};
  if (!node) return into;
  into[node.id] = true;
  (node.children || []).forEach(function (c) { _ppIndexIds(c, into); });
  return into;
}

function _ppFind(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  var kids = node.children || [];
  for (var i = 0; i < kids.length; i++) {
    var hit = _ppFind(kids[i], id);
    if (hit) return hit;
  }
  return null;
}

/* The first attempt, scaffolded from the kind's checkpoint list. No date: dates come from TimeEdit or the student. */
function _ppNewAttempt(kind, n) {
  var cps = {};
  ((_ppTemplate(kind) || {}).checkpoints || []).forEach(function (c) { cps[c] = null; });
  return { n: n, state: 'not_started', date: null, dateSource: null, calendarEventId: null, checkpoints: cps };
}

function _ppBlankNode(id, parentId, name, kind, origin) {
  var tpl = _ppTemplate(kind);
  return {
    id: id, parentId: parentId, name: name, kind: kind, origin: origin || null, required: true, children: [],
    attempts: (tpl && tpl.attempts) ? [_ppNewAttempt(kind, 1)] : null,
    estimate: null, state: 'not_started', dueBy: null, dueBySource: null, linkedTaskId: null,
    aiPolicy: null, source: null, refinedFrom: null
  };
}

function isLeaf(node) { return !node.children || node.children.length === 0; }

/* ─────────────────────────────────────────────────────────────────────────────────────────────────
   INGESTION (§9): a flat list of top-level requirements → a course root with its requirements.

   item = { name, kind, hp?, count?, estimate?: { hours, source }, required? (or optional), gradeInfo?, aiPolicy?, source?,
            date?, dateText?, registrationDeadline?, registrationDeadlineText?, chances?, sittingHours?,
            ...and the one item shape (Q95): description?, links?, session?, opens?, after?, due? + dueFrom?, parts / children }
   courseMeta = { id, name, hp?, periodEnd?, timeEditUrl?, enrolled? }
     Admission has a source: a TimeEdit link, or the student saying so (`enrolled: true`, e.g. a course added by
     hand for a re-exam). An empty list is valid: a course with no skeleton yet, which then asks for its overview.
   DATES ARE NEVER GUESSED (Phase 2). An item may carry a date as `date` (YYYY-MM-DD, optionally with a time) together
   with `dateText`, the words the slide itself uses, quoted verbatim inside the item's `source`; the date's day number
   must appear in that text and a weekday it names must be the date's. The same holds for `registrationDeadline`
   (+ `...Text`), on kinds that are registered for, and for each of its `chances`. An accepted date is kept with source
   "slide": an attempt's date for a kind with attempts, the node's dueBy otherwise.
   A NEW COURSE LANDS (Q94): what cannot be placed is left out and SAID (`notes`), never a reason to refuse the whole
   answer: an unknown kind is a part, a date or a number its words do not state is not used, chances out of time order are
   put in order. Only a list that is not a list is refused. The rest of what an item says in the one item shape (its parts
   at any depth, description, links, session, opens, after) is read by the one item reader (applyUpdate), as an update of
   the new item. Returns { ok, root, errors, notes }.
   ───────────────────────────────────────────────────────────────────────────────────────────────── */
var _PP_INGEST_REST = ['description', 'links', 'session', 'sessionFrom', 'opens', 'opensFrom', 'after', 'registerBy', 'registerByFrom',
  'due', 'dueFrom', 'laterChances', 'parts', 'children', 'notes', 'link', 'url', 'urls', 'deadline', 'deadlineText', 'dueText',
  'instructions', 'details', 'resources', 'when', 'sessions', 'opensAt', 'dependsOn', 'requires', 'subtasks', 'steps', 'why', 'learn', 'done', 'ref', 'progressBy', 'fraction'];
function normalizeIngest(flatList, courseMeta, policies) {
  var t = _ppTables();
  var errors = [];
  var notes = [];
  var meta = courseMeta || {};
  if (!meta.id) errors.push('courseMeta.id is required');
  if (!Array.isArray(flatList)) errors.push('the requirement list must be an array');
  if (errors.length) return { ok: false, root: null, errors: errors, notes: [] };

  var periodEndMs = _ppToMs(meta.periodEnd);
  var root = _ppBlankNode(String(meta.id), null, meta.name || String(meta.id), 'course', 'user');
  root.hp = (typeof meta.hp === 'number') ? meta.hp : null;
  root.passedAt = null;
  root.enrollment = (typeof meta.timeEditUrl === 'string' && meta.timeEditUrl.trim())
    ? { source: 'timeedit', url: meta.timeEditUrl.trim() }
    : (meta.enrolled === true ? { source: 'user' } : null);
  var rootEst = _ppIngestEstimate({ hp: meta.hp }, 'course', 1, policies);
  root.estimate = { hours: rootEst.hours, source: rootEst.source, confidence: rootEst.confidence };
  root.dueBy = periodEndMs;
  root.dueBySource = periodEndMs === null ? null : 'implied';
  root.state = 'unknown';
  root.unknowns = _ppUnknowns(meta.unknowns);
  var levelIn = _ppLevel(meta.level);
  if (levelIn.length) root.levelNotes = levelIn;

  var taken = {};
  taken[root.id] = true;
  var rest = [];

  flatList.forEach(function (item, i) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) { notes.push('Item ' + (i + 1) + ': not an item, left out'); return; }
    var name = (typeof item.name === 'string') ? item.name.trim() : '';
    if (!name) { notes.push('Item ' + (i + 1) + ': an item without a name, left out'); return; }
    var said = item.kind != null ? item.kind : item.type;
    var kind = (typeof said === 'string' && t.kinds[said] && said !== 'course') ? said : _ppKindOf(said);
    if (!kind) { notes.push(name + ': ' + (said == null ? 'no kind given' : 'kind "' + String(said).slice(0, 30) + '" is not one the app has') + ': kept as a part'); kind = 'part'; }
    var count = (item.count === undefined || item.count === null) ? 1 : item.count;
    if (typeof count !== 'number' || count < 1 || Math.floor(count) !== count || count > 30) { notes.push(name + ': count "' + String(item.count).slice(0, 10) + '" is not a number of items: one is kept'); count = 1; }
    var aiPolicy = item.aiPolicy != null && t.aiPolicies.indexOf(item.aiPolicy) >= 0 ? item.aiPolicy : null;
    if (item.aiPolicy != null && !aiPolicy) notes.push(name + ': aiPolicy must be one of ' + t.aiPolicies.join(', ') + ': left out');
    // each fact proven by its quote; one that is not is left out and said
    var qf = _ppQuotedFacts(item, kind);
    qf.notes.forEach(function (e) { notes.push(name + ': ' + e); });
    var est = _ppIngestEstimate({ estimate: item.estimate, hp: qf.hp, hours: item.hours, hoursFrom: item.hoursFrom, source: item.source }, kind, count, policies);
    if (est.error) { notes.push(name + ': ' + est.error + ': a rough placeholder until it is known'); est = _ppIngestEstimate({ hp: qf.hp }, kind, count, policies); }
    var forDates = {};
    Object.keys(item).forEach(function (k) { if (k !== 'chances' && _PP_INGEST_REST.indexOf(k) < 0) forDates[k] = item[k]; });
    var dateNotes = [];
    var dates = _ppItemDates(forDates, kind, count, dateNotes);
    dateNotes.forEach(function (e) { notes.push(name + ': ' + e + ' (not used)'); });
    var chNotes = [];
    var chances = _ppIngestChances(item, kind, count, dates, chNotes);
    chNotes.forEach(function (e) { notes.push(name + ': ' + e); });
    if (chances && chances.length) dates.date = null;   // its chances say its dates
    var restSpec = {};
    var anyRest = false;
    _PP_INGEST_REST.forEach(function (k) { if (item[k] !== undefined) { restSpec[k] = item[k]; anyRest = true; } });
    if (count > 1 && (restSpec.parts || restSpec.children)) { notes.push(name + ': parts on an item with count ' + count + ' are ambiguous: list the items one by one (parts left out)'); delete restSpec.parts; delete restSpec.children; }

    // `count: 4` is four SIBLINGS under the course, never one node holding four children.
    for (var k = 1; k <= count; k++) {
      var nodeName = count > 1 ? name + ' ' + k : name;
      var node = _ppBlankNode(_ppUniqueId(_ppSlug(nodeName), taken), root.id, nodeName, kind, 'ingest');
      node.required = item.required !== false && item.optional !== true;
      node.estimate = { hours: est.hours, source: est.source, confidence: est.confidence };
      node.aiPolicy = aiPolicy;
      node.gradeInfo = (typeof item.gradeInfo === 'string') ? _ppCut(item.gradeInfo, 300) : null;
      node.source = (typeof item.source === 'string') ? _ppCut(item.source, 1200) : null;
      if (qf.sittingHours) node.sittingMinutes = Math.round(qf.sittingHours * 60);
      if (dates.date !== null) {
        if (node.attempts) { node.attempts[0].date = dates.date; node.attempts[0].dateSource = 'slide'; }
        else { node.dueBy = dates.date; node.dueBySource = 'slide'; }
      }
      if (dates.registrationDeadline !== null && node.attempts) node.attempts[0].checkpointDue = { registered: dates.registrationDeadline };
      if (chances && chances.length) _ppApplyChances(node, chances);
      root.children.push(node);
      if (anyRest) rest.push({ id: node.id, spec: restSpec });
    }
  });

  if (root.children.length) root.estimate = null;   // a course with requirements is their sum
  /* the rest of what each item says, read by the one item reader as an update of the new item: its parts at any depth,
     description, links, session, opens, after, its date in the update's words (due + dueFrom) when it had none */
  rest.forEach(function (x) {
    var n0 = _ppFind(root, x.id);
    var spec = { id: x.id, name: n0.name };
    Object.keys(x.spec).forEach(function (kk) { spec[kk] = x.spec[kk]; });
    var u = applyUpdate(root, { type: 'passport_update', nodeId: x.id, tree: spec }, null);
    if (!u.ok) { u.errors.forEach(function (e) { notes.push(n0.name + ': ' + e); }); return; }
    root = u.root;
    var nn = _ppFind(root, x.id);
    if (nn && nn.children && nn.children.length) { nn.refinedFrom = null; nn.estimate = null; }   // a new course: nothing before its parts
    (u.notes || []).forEach(function (s) { notes.push(s); });
    (u.kept || []).forEach(function (kp) { notes.push(kp.name + ': ' + _ppDayWords(kp.aiMs) + ' was not used: ' + (kp.problem || 'a date you already have says otherwise')); });
  });
  return { ok: true, root: root, errors: [], notes: notes };
}

var _PP_DATE_FIELDS = { date: 'dateText', registrationDeadline: 'registrationDeadlineText' };

/* THE WEEKDAY A QUOTE NAMES (Q73), or null. Full names anywhere (English, Swedish); a short one ("Wed", "ons") only as a
   date's own word, followed by its day number, so "the exam is sat on 14 May" names no Saturday. Two different weekdays
   in one quote name none (a range: "Monday to Friday"). */
var _PP_WEEKDAY_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
var _PP_WEEKDAY_NAMES = [
  ['sunday', 'söndag', 'sun', 'sön'], ['monday', 'måndag', 'mon', 'mån'], ['tuesday', 'tisdag', 'tue', 'tues', 'tis'],
  ['wednesday', 'onsdag', 'wed', 'ons'], ['thursday', 'torsdag', 'thu', 'thur', 'thurs', 'tor', 'tors'],
  ['friday', 'fredag', 'fri', 'fre'], ['saturday', 'lördag', 'sat', 'lör']];
function _ppWeekdayIn(text) {
  var t = ' ' + String(text || '').toLowerCase() + ' ';
  var L = 'a-zåäöé';
  var hit = null, many = false;
  _PP_WEEKDAY_NAMES.forEach(function (names, wd) {
    var full = new RegExp('(^|[^' + L + '])(' + names[0] + '|' + names[1] + ')(?![' + L + '])');
    var short = new RegExp('(^|[^' + L + '])(' + names.slice(2).join('|') + ')\\.?,?\\s+\\d');
    if (full.test(t) || short.test(t)) { if (hit !== null && hit !== wd) many = true; hit = wd; }
  });
  return many ? null : hit;
}
var _PP_DATEISH = /(date|datum|due|deadline|when|time|day|tid|sista)/i;

function _ppNorm(s) { return String(s).toLowerCase().replace(/\s+/g, ' ').trim(); }

/* The dates an ingested item may carry, each proven by a quote (see normalizeIngest). Errors go to `errors`. */
function _ppItemDates(item, kind, count, errors) {
  var out = { date: null, registrationDeadline: null };
  Object.keys(item).forEach(function (f) {
    if (_PP_DATE_FIELDS[f] || f === 'dateText' || f === 'registrationDeadlineText') return;
    if (_PP_DATEISH.test(f)) errors.push('"' + f + '" is not accepted: a date comes only as date + dateText, quoted from the slide');
  });
  Object.keys(_PP_DATE_FIELDS).forEach(function (f) {
    var v = item[f];
    if (v === undefined || v === null || v === '') return;
    var textField = _PP_DATE_FIELDS[f];
    var text = item[textField];
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(String(v));
    if (!m) { errors.push(f + ' "' + v + '" must be YYYY-MM-DD (optionally with a time)'); return; }
    var ms = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0).getTime();
    if (isNaN(ms)) { errors.push(f + ' "' + v + '" is not a date'); return; }
    if (typeof text !== 'string' || !text.trim()) {
      errors.push(f + ' "' + v + '" has no ' + textField + ': a date is kept only when the slide states it'); return;
    }
    if (typeof item.source !== 'string' || _ppNorm(item.source).indexOf(_ppNorm(text)) < 0) {
      errors.push(textField + ' "' + text + '" is not quoted in source: dates are never guessed'); return;
    }
    if (!new RegExp('(^|\\D)0?' + (+m[3]) + '(\\D|$)').test(text)) {
      errors.push(f + ' "' + v + '" does not match its quote "' + text + '" (the day ' + (+m[3]) + ' is not in it)'); return;
    }
    // a quote that names a weekday names the date's own (Q73: "Wednesday 7 October" read as 2026-10-08 is refused)
    var wdSaid = _ppWeekdayIn(text);
    if (wdSaid !== null && wdSaid !== new Date(ms).getDay()) {
      errors.push(f + ' "' + v + '" is a ' + _PP_WEEKDAY_EN[new Date(ms).getDay()] + ', but its quote "' + text + '" says ' + _PP_WEEKDAY_EN[wdSaid]); return;
    }
    if (count > 1) { errors.push(f + ' on an item with count ' + count + ' is ambiguous: list them one by one'); return; }
    if (f === 'registrationDeadline' && ((_ppTemplate(kind) || {}).checkpoints || []).indexOf('registered') < 0) {
      errors.push('a "' + kind + '" is not registered for, so it has no registration deadline'); return;
    }
    out[f] = ms;
  });
  return out;
}

/* Read what the student pasted from the AI: a JSON object { type: "passport_ingest", requirements: [...], hp? } or a
   bare array of requirements, forgiving of code fences and chatter around it. Never guesses: text that is not
   JSON is refused with the parser's reason. A field the answer may not set is left out and said (notes, Q94): the course
   period comes from TimeEdit or the student. Returns { ok, requirements, hp, unknowns, level, notes, errors }. */
function parseIngestPayload(raw) {
  var v = raw;
  if (typeof raw === 'string') {
    var text = raw.replace(/```[a-zA-Z]*/g, ' ').trim();
    var open = text.search(/[\[{]/);
    if (open < 0) return { ok: false, requirements: null, hp: null, errors: ['No JSON in what was pasted. The answer should be one JSON object.'] };
    var close = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    try { v = JSON.parse(text.substring(open, close + 1)); }
    catch (e) { return { ok: false, requirements: null, hp: null, errors: ['Not valid JSON: ' + (e && e.message || e)] }; }
  }
  if (Array.isArray(v)) return { ok: true, requirements: v, hp: null, unknowns: [], level: [], notes: [], errors: [] };
  if (!v || typeof v !== 'object') return { ok: false, requirements: null, hp: null, errors: ['Expected a JSON object with a "requirements" list.'] };
  var errors = [], notes = [];
  if (v.type !== undefined && v.type !== 'passport_ingest') errors.push('type must be "passport_ingest", not "' + v.type + '"');
  // the list under another name, or a course tree in the update's shape (its children are the requirements)
  var reqs = Array.isArray(v.requirements) ? v.requirements : Array.isArray(v.items) ? v.items : Array.isArray(v.children) ? v.children
    : (v.tree && Array.isArray(v.tree.children)) ? v.tree.children : null;
  if (!reqs) errors.push('"requirements" must be a list');
  var hp = typeof v.hp === 'number' && v.hp > 0 ? v.hp : null;
  if (v.hp !== undefined && v.hp !== null && hp === null) notes.push('hp "' + String(v.hp).slice(0, 10) + '" is not a number of credits: left out');
  Object.keys(v).forEach(function (f) {
    if (['type', 'requirements', 'items', 'children', 'tree', 'hp', 'name', 'unknowns', 'level', 'courseId', 'course', 'nodeId'].indexOf(f) >= 0) return;
    if (_PP_DATEISH.test(f) || /period|start|end/i.test(f)) notes.push('"' + f + '" was not used: the course period comes from TimeEdit or from you');
    else notes.push('"' + f + '" was left out: the app does not keep it');
  });
  if (errors.length) return { ok: false, requirements: null, hp: null, errors: errors };
  return { ok: true, requirements: reqs, hp: hp, unknowns: _ppUnknowns(v.unknowns), level: _ppLevel(v.level), notes: notes, errors: [] };
}

/* What the AI could not find out, kept as a visible checklist instead of silent placeholders: [{ item, question }].
   Tolerant of shape (strings, or objects), bounded in count and length, never a reason to refuse the answer. */
function _ppUnknowns(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 30).map(function (u) {
    if (typeof u === 'string') return { item: null, question: u.slice(0, 200) };
    if (!u || typeof u !== 'object' || typeof u.question !== 'string' || !u.question.trim()) return null;
    return { item: typeof u.item === 'string' ? u.item.slice(0, 80) : null, question: u.question.trim().slice(0, 200) };
  }).filter(function (u) { return u !== null; });
}

/* ── RESEARCH ANSWERS (Q73): every chance, parts sized to the student, their level ─────────────────────────────── */

/* EVERY CHANCE OF AN ITEM, EACH PROVEN BY ITS QUOTE: "chances": [{ label, date, dateText, source?,
   registrationDeadline?, registrationDeadlineText? }] in time order, the first deadline or sitting first. Deadlines
   come in chains (a deadline, a re-submission, a final one; an exam and its re-exams): the first is the item's date,
   the later ones are kept on it (laterSittings) and become the next chance's date when one closes. LANDS (Q94): a chance
   its words do not prove is not used and said, the others are kept, in time order. Returns the list
   ({ label, date, dateText, registrationDeadline }) or null; what was not used goes to `notes`, in words. */
function _ppIngestChances(item, kind, count, dates, notes) {
  if (item.chances === undefined || item.chances === null) return null;
  if (!Array.isArray(item.chances) || !item.chances.length) { notes.push('its chances are not a list: left out'); return null; }
  if (count > 1) { notes.push('chances on an item with count ' + count + ' are ambiguous: list the items one by one (chances left out)'); return null; }
  if (dates.date !== null) notes.push('its date was given both as date and as chances: the chances are used');
  var tpl = _ppTemplate(kind) || {};
  var out = [];
  item.chances.slice(0, 8).forEach(function (c, i) {
    if (!c || typeof c !== 'object') { notes.push('chance ' + (i + 1) + ': not a chance, left out'); return; }
    var label = typeof c.label === 'string' && c.label.trim() ? c.label.trim().slice(0, 40) : (i === 0 ? 'Deadline' : 'Chance ' + (i + 1));
    var ce = [];
    var src = typeof c.source === 'string' && c.source.trim() ? c.source : item.source;
    var d = _ppItemDates({ date: c.date, dateText: c.dateText, registrationDeadline: c.registrationDeadline,
      registrationDeadlineText: c.registrationDeadlineText, source: src }, kind, 1, ce);
    ce.forEach(function (e) { notes.push('chance ' + (i + 1) + ' (' + label + '): ' + e + ' (not used)'); });
    if (d.date === null) { if (!ce.length) notes.push('chance ' + (i + 1) + ' (' + label + '): no date (not used)'); return; }
    out.push({ label: label, date: d.date, dateText: String(c.dateText), registrationDeadline: d.registrationDeadline });
  });
  out.sort(function (a, b) { return a.date - b.date; });
  out = out.filter(function (c, i) { return i === 0 || c.date !== out[i - 1].date; });
  if (out.length > 1 && !tpl.attempts) { notes.push('a ' + String(tpl.noun || kind).toLowerCase() + ' has one date: its first chance is used, the later ones left out'); out = out.slice(0, 1); }
  return out.length ? out : null;
}
function _ppApplyChances(node, chances) {
  var c0 = chances[0];
  if (node.attempts && node.attempts.length) {
    node.attempts[0].date = c0.date; node.attempts[0].dateSource = 'slide';
    if (c0.registrationDeadline !== null) node.attempts[0].checkpointDue = { registered: c0.registrationDeadline };
  } else { node.dueBy = c0.date; node.dueBySource = 'slide'; }
  if (chances.length > 1) {
    node.laterSittings = chances.slice(1).map(function (c, k) {
      return { uid: 'page:' + node.id + ':' + (k + 2), dateMs: c.date, endMs: null, title: c.label, source: 'slide', dateText: c.dateText };
    });
  }
}

/* PARTS SIZED TO THE STUDENT (Q73): "parts": [{ name, hours, why, learn? }], each with its reason (what in the student's
   level or the material makes it that long); "learn": true marks what the student lacks and must learn first. Since Q95 a
   part is the one item shape (parts of parts, description, links, session ...), read by the one item reader as an update
   of the new item (normalizeIngest). */

/* WHAT THE STUDENT ALREADY KNOWS, as their AI judged it with them: [{ skill, verdict: knows | rusty | new, evidence }].
   Kept on the course, and given back to the AI next time, so it does not ask again. */
function _ppLevel(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 16).map(function (x) {
    if (!x || typeof x !== 'object' || typeof x.skill !== 'string' || !x.skill.trim()) return null;
    var v = String(x.verdict || '').toLowerCase();
    var verdict = /new|never|not at all/.test(v) ? 'new' : /rusty|a bit|some|partly/.test(v) ? 'rusty' : /know|sure|good|fluent/.test(v) ? 'knows' : null;
    return { skill: x.skill.trim().slice(0, 60), verdict: verdict, evidence: typeof x.evidence === 'string' ? x.evidence.trim().slice(0, 160) : null };
  }).filter(function (x) { return x !== null; });
}
/** The course's level notes with these merged in (by skill, the newer wins). */
function mergeLevelNotes(old, add) {
  var out = (old || []).slice();
  (add || []).forEach(function (x) {
    var i = out.map(function (o) { return o.skill.toLowerCase(); }).indexOf(x.skill.toLowerCase());
    if (i >= 0) out[i] = x; else out.push(x);
  });
  return out.slice(-24);
}

function _ppNumberInText(n, text) {
  if (typeof text !== 'string') return false;
  var str = String(n);
  var alts = [str, str.replace('.', ',')];
  return alts.some(function (a) { return new RegExp('(^|[^0-9.,])' + a.replace(/[.,]/g, '[.,]') + '([^0-9]|$)').test(text); });
}

/* EVERY FACT CARRIES ITS QUOTE, not only dates. Measured in use: an AI split 7.5 hp into 4.5 + 3 that no slide said,
   and read "The exam is an individual 4 hour written exam" as 4 hours of study "from the lecturer", which then set
   the exam's planner task to 4 h. So: an item's hp is kept only when that number is in its source; a "lecturer"
   estimate only with a quote from the source that holds its hours and does not describe a sitting; a sitting's length
   is its own fact (sittingHours), never study time. Anything else the AI claims is its guess (source "ai"). */
function _ppQuotedFacts(item, kind) {
  var out = { notes: [], hp: null, sittingHours: null };
  var src = typeof item.source === 'string' ? item.source : '';
  if (item.hp !== undefined && item.hp !== null) {
    if (typeof item.hp !== 'number' || !(item.hp > 0)) out.notes.push('hp "' + String(item.hp).slice(0, 10) + '" is not a number of credits: left out');
    else if (!_ppNumberInText(item.hp, src)) out.notes.push('hp ' + item.hp + ' is not stated in its source: left out');
    else out.hp = item.hp;
  }
  if (item.sittingHours !== undefined && item.sittingHours !== null) {
    if (!(_ppTemplate(kind) || {}).sitting) out.notes.push('sittingHours is for something sat at a fixed time (an exam), not a ' + kind + ': left out (give it a session instead)');
    else if (typeof item.sittingHours !== 'number' || !(item.sittingHours > 0)) out.notes.push('sittingHours must be a number of hours: left out');
    else if (!_ppNumberInText(item.sittingHours, src)) out.notes.push('sittingHours ' + item.sittingHours + ' is not stated in its source: left out');
    else out.sittingHours = item.sittingHours;
  }
  return out;
}

var _PP_SITTING_WORDS = /(written|exam|tenta|examination|sitting|skrivning|salstentamen|duration|lasts)/i;

/* THE SITTING IS NOT THE STUDY (2026-10-01, production: MATRIS's written exam carried 4 h "from the lecturer"; its paper
   exam runs 13:00-17:00, so the planner prepared 4 h for a 7.5 hp exam). For a sitting kind (an exam), hours that fit
   inside the sitting's own length are that length, never its study time. The length is the longest dated attempt. */
function _ppSittingLengthHours(n) {
  var len = 0;
  ((n && n.attempts) || []).forEach(function (a) {
    var s = _ppToMs(a && a.date), e = _ppToMs(a && a.dateEnd);
    if (s && e && e > s) len = Math.max(len, (e - s) / 3600000);
  });
  return len || null;
}
function _ppIsSittingLength(n, hours) {
  var tpl = _ppTemplate(n && n.kind);
  if (!tpl || !tpl.sitting || !(hours > 0)) return false;
  var len = _ppSittingLengthHours(n);
  return !!len && hours <= len + 0.25;
}
/* What an exam's estimate falls back to when the one it had was its sitting's length: the hours the planner gives an exam
   it knows nothing about (the student's "Exam prior" setting, resolvePriorHours), so the passport, Progress, Work and the
   plan say one number; the kind's padded default only where that setting cannot be read. Not a real estimate (coarse). */
function _ppSittingFallbackEstimate(n, policies) {
  var prior = (typeof resolvePriorHours === 'function') ? Number(resolvePriorHours('exam')) : NaN;
  var hours = prior > 0 ? prior : _ppKnob('coarseHours', n.kind, policies) * _ppKnob('COARSE_PAD_FACTOR', n.kind, policies);
  return { hours: hours, source: 'coarse', confidence: 'padded', replacedSittingHours: n.estimate && n.estimate.hours };
}

/* A top-level estimate, strongest source first: an explicit one on the item, else HP nominal hours, else the
   kind's padded placeholder. A `count` splits an item's hours between its siblings. */
function _ppIngestEstimate(item, kind, count, policies) {
  var t = _ppTables();
  var e = item.estimate;
  // the one item shape's own hours (Q95): an AI's guess, or the student's when it says so
  if (e == null && typeof item.hours === 'number' && item.hours > 0 && isFinite(item.hours)) e = { hours: item.hours, source: item.hoursFrom === 'user' ? 'user' : item.hoursFrom === 'harness' ? 'harness' : 'ai' };
  if (e != null) {
    if (typeof e !== 'object' || typeof e.hours !== 'number' || !(e.hours > 0) || !isFinite(e.hours)) {
      return { error: 'estimate.hours must be a positive number' };
    }
    var src = e.source || 'ai';
    if (t.sources.indexOf(src) < 0 || src === 'coarse' || src === 'hpNominal') {
      return { error: 'estimate.source must be one of user, lecturer, ai' };
    }
    // "lecturer" only with its words: a quote from the item's source holding the hours, not a sitting's length
    if (src === 'lecturer' || src === 'user') {
      var q = typeof e.quote === 'string' ? e.quote : '';
      var inSource = q && typeof item.source === 'string' && _ppNorm(item.source).indexOf(_ppNorm(q)) >= 0;
      if (!inSource || !_ppNumberInText(e.hours * (e.perItem ? 1 : 1), q)) src = 'ai';
      else if (_PP_SITTING_WORDS.test(q) && !/(work|study|studie|arbete|effort|expected|förväntas)/i.test(q)) {
        return { error: 'estimate quote "' + q + '" describes how long a sitting lasts: put it in sittingHours, not as study hours' };
      }
    }
    return { hours: e.hours / count, source: src, confidence: e.confidence || (src === 'ai' ? 'low' : 'stated') };
  }
  if (typeof item.hp === 'number' && item.hp > 0) {
    return { hours: item.hp * _ppKnob('HOURS_PER_HP', kind, policies) / count, source: 'hpNominal',
      confidence: 'nominal' };
  }
  return { hours: _ppKnob('coarseHours', kind, policies) * _ppKnob('COARSE_PAD_FACTOR', kind, policies),
    source: 'coarse', confidence: 'padded' };
}

/* ─────────────────────────────────────────────────────────────────────────────────────────────────
   STATE (§2) AND ROLL-UP
   ───────────────────────────────────────────────────────────────────────────────────────────────── */

/* Whether a node is passed by sitting / submitting it. The kind template decides, so a node whose attempt track was
   lost or never written is still judged by attempts, never by its children. */
function _ppHasAttempts(node) {
  if (Array.isArray(node.attempts)) return true;
  var tpl = _ppTemplate(node.kind);
  return !!(tpl && tpl.attempts);
}

/* The internal state a node holds on its own account: the latest attempt's for a node that is sat or submitted
   ('not_started' when no attempt exists), the authored one for a plain leaf, null for a container without attempts
   (its state is derived). */
function _ppOwnInternalState(node) {
  if (_ppHasAttempts(node)) {
    var a = node.attempts || [];
    return a.length ? a[a.length - 1].state : 'not_started';
  }
  if (isLeaf(node)) return node.state || 'unknown';
  return null;
}

function displayState(internal) {
  return _ppTables().display[internal] || 'unknown';
}

/* The ordered steps to passing a node that is sat or submitted, each with whether it holds:
     enrolled (the course has an enrollment) → each checkpoint before "result", in template order → passed.
   `enrolled` is the course's enrollment (truthy / falsy). Returns null for a node that is not passed by attempts.
   A checkpoint holds when the latest attempt has any non-null value for it (a timestamp, true). "worked" also holds
   when the node has children and every required one is done: the work IS the subtree, once there is one. */
function passChain(node, enrolled) {
  if (!_ppHasAttempts(node)) return null;
  var a = node.attempts || [];
  var latest = a.length ? a[a.length - 1] : null;
  // a step this requirement turned off (Q113: no sign-up for this exam) is not part of its chain
  var cps = ((_ppTemplate(node.kind) || {}).checkpoints || []).filter(function (c) { return c !== 'result' && !_ppChainOff(node, c); });
  var steps = [{ step: 'enrolled', done: !!enrolled }];
  var workDone = _ppSubtreeDone(node, enrolled);
  cps.forEach(function (c) {
    var ticked = !!(latest && latest.checkpoints && latest.checkpoints[c] != null);
    steps.push({ step: c, done: ticked || (c === 'worked' && workDone) });
  });
  steps.push({ step: 'passed', done: !!(latest && latest.state === 'passed') });
  return steps;
}

/* The first step of the chain that does not hold yet: the one question worth asking about this node. */
function nextStep(node, enrolled) {
  var chain = passChain(node, enrolled);
  if (!chain) return null;
  for (var i = 0; i < chain.length; i++) if (!chain[i].done) return chain[i].step;
  return null;
}

/* Hours a partial breakdown has not reached yet: its earlier estimate minus its parts, until it is complete. */
function _ppUnbroken(node, partsHours) {
  if (!node.refinedFrom || typeof node.refinedFrom.hours !== 'number' || node.breakdownComplete === true) return 0;
  return Math.max(0, node.refinedFrom.hours - partsHours);
}

/* Every required child done (all children, if none is required), and nothing left unbroken. False for a leaf. */
function _ppSubtreeDone(node, enrolled) {
  var kids = (node.children || []).map(function (c) { return deriveNode(c, enrolled); });
  if (!kids.length) return false;
  var parts = kids.reduce(function (a, k) { return a + k.hours; }, 0);
  if (_ppUnbroken(node, parts) > 1e-9) return false;
  var req = kids.filter(function (k) { return k.required; });
  return (req.length ? req : kids).every(function (k) { return k.state === 'done'; });
}

function _ppMissingBeforePass(node, enrolled) {
  var chain = passChain(node, enrolled) || [];
  return chain.slice(0, -1).filter(function (s) { return !s.done; }).map(function (s) { return s.step; });
}

/* Derive a node and its whole subtree, any depth. Returns a parallel tree:
     { id, name, kind, required, leaf, state, needsCompletion, hours, doneHours, estimateSource, scopeGrewBy,
       children: [derived…] }
   state      done | failed | unknown (§2). With attempts: the latest attempt. A plain leaf: authored. A container:
              every required child done → done; any required child failed → failed; else unknown. A container with
              no required child is done only when every child is.
   hours      a leaf's own estimate; a container's sum of children (its own old estimate is ignored).
   doneHours  the hours of the done leaves below (a done leaf's whole estimate), for a progress ratio that only
              moves when a leaf is ticked, never when scope changes.
   scopeGrewBy  hours minus what the node's pre-refinement estimate said (null if never refined), so the UI can say
              "scope grew" instead of letting a larger total read as lost progress. */
/* REVISE (Q17, 2026-09-29, the student: "a new revise/restudy, minimised somewhere"): after an exam is failed, the parts
   that were studied stay ticked (the knowledge is still there) but are marked `revise`. A revise part still counts as
   done, and carries this share of its hours as work to do again: the plan books a lighter second pass, and the progress
   bar does not drop to zero. Tick it revised (revise: false) and its full hours count as done. */
var _PP_REVISE_SHARE = 0.25;

/* ── REQUIREMENT IDENTITY (2026-10-01, the student: "why are tasks not sorted in order ... AI says assignment 3 first while
   the others say assignment 1 first ... Prestanda calls it just 'Assignment' while the others 'Mandatory assignments' ...
   easy to identify what is what, what is exam, what is assignment").
   The KIND of every requirement was always known (exam, assignment, lab, seminar ...); what every screen showed was the
   NAME, as the AI copied it from the course page ("Mandatory assignments 1", "A written exam", "5DV037 ... re-exam2"),
   and Progress sorted by date. So one course read Assignment 3, 2, 1 and another 1, 2, 3, and "what is this" depended on
   how a page happened to word it.
   One identity per requirement, derived here and nowhere else, from data the passport already holds:
     label   its kind's word and its number: "Assignment 2", "Exam", "Re-exam 2", "Seminar 1" (a re-exam is the student's
             own resit vocabulary, classifier.js isResitTitle). The number is the one in its name when every item of that
             kind has a distinct one; otherwise its place among them in the passport; a lone item has none.
     order   exams first, then hand-ins, labs, seminars, attendance, parts; within a kind by number; ties by passport order.
     detail  the course's own name for it, kept as a subtitle, when it says more than the label.
   The names are never rewritten: the course's words stay the source (dates, Canvas and AI matching read them). */
var _PP_KIND_NOUN = { exam: 'Exam', home_exam: 'Home exam', assignment: 'Assignment', lab: 'Lab', seminar: 'Seminar', attendance: 'Attendance', part: 'Part' };
var _PP_KIND_RANK = { exam: 0, home_exam: 1, assignment: 2, lab: 3, seminar: 4, attendance: 5, part: 6 };
/* A kind's word and place: its template's (rules.js noun, rank: every kind the passport has, Q95), else the table above. */
function _ppKindNoun(kind) { var tpl = _ppTemplate(kind); return (tpl && tpl.noun) || _PP_KIND_NOUN[kind] || 'Item'; }
function _ppKindRank(kind) { var tpl = _ppTemplate(kind); return tpl && typeof tpl.rank === 'number' ? tpl.rank : (_PP_KIND_RANK.hasOwnProperty(kind) ? _PP_KIND_RANK[kind] : 99); }

/* The number a name carries: a standalone 1-2 digit number ("Lab 2", "Assignment 3 - ...") or one glued to a word
   ("re-exam2"); never the digits of a course code ("5DV037" starts with a digit and is longer). */
function _ppNumberIn(name) {
  var toks = String(name == null ? '' : name).split(/[^\p{L}\p{N}]+/u);
  for (var i = 0; i < toks.length; i++) {
    var t = toks[i];
    if (/^\d{1,2}$/.test(t)) return Number(t);
    var m = t.match(/^\p{L}+(\d{1,2})$/u);
    if (m) return Number(m[1]);
  }
  return null;
}

function _ppNormWords(s) {
  return String(s == null ? '' : s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');
}

/* The course's own name, as a subtitle, only when it says more than the label: a word of 3+ letters that the label does
   not already say (a plural counts as said; numbers and words glued to a number are the label's; so are the words its
   kind is called by, rules.js PASSPORT_KIND_TEMPLATES aliases: "written", "tentamen", "mandatory", "hand-in"). "Mandatory
   assignments 1" under "Assignment 1" and "Written exam" under "Exam" say nothing new; "Assignment 1: Sorting" and "Code
   review seminar" do (2026-11-02: one topic word was dropped, and the student lost the AI's names on every screen). */
function _ppDetailOf(name, label, kind) {
  var said = {};
  // compared without diacritics, so the aliases' "inlamningsuppgift" says "inlämningsuppgift" too
  var fold = function (w) { return String(w).replace(/[åä]/g, 'a').replace(/ö/g, 'o').replace(/é/g, 'e'); };
  var mark = function (w) { if (w) { w = fold(w); said[w] = true; said[w + 's']  = true; } };
  _ppNormWords(label).split(' ').forEach(mark);
  var tpl = kind ? _ppTemplate(kind) : null;
  var isResit = /^re[\s-]/i.test(String(label || '')) || /^home re[\s-]/i.test(String(label || ''));
  if (!tpl) {
    // the kind from its label's noun ("Assignment 2", "Re-exam 1", "Home exam")
    var head = _ppNormWords(label).replace(/\s*\d+$/, '').replace(/^(home )?re /, '$1');
    var t = _ppTables();
    Object.keys(t.kinds || {}).some(function (k) { var tp = _ppTemplate(k); if (tp && tp.noun && _ppNormWords(tp.noun) === head) { tpl = tp; return true; } return false; });
  }
  ((tpl && tpl.aliases) || []).forEach(function (a) { _ppNormWords(a).split(' ').forEach(mark); });
  // a resit's own words ("omtentamen", "re-exam") are its label's
  if (isResit && typeof CLASSIFIER_DEFAULT_RESIT_MARKERS !== 'undefined') CLASSIFIER_DEFAULT_RESIT_MARKERS.forEach(function (a) { _ppNormWords(a).split(' ').forEach(mark); });
  var extra = _ppNormWords(name).split(' ').filter(function (w) {
    return w.length > 2 && !said[fold(w)] && !/^\d+$/.test(w) && !/^\p{L}+\d{1,2}$/u.test(w);
  });
  return extra.length >= 1 ? String(name) : null;
}

/* Its public name (a global in Apps Script, where _psM finds functions by name). */
function requirementDetailOf(name, label, kind) { return _ppDetailOf(name, label, kind); }

/** {nodeId: {label, number, order, detail}} for the requirements directly under a course. Pure. */
function requirementIdentity(root) {
  var out = {};
  var kids = (root && root.children) || [];
  var nounOf = function (n) {
    var noun = _ppKindNoun(n.kind);
    var resit = (n.kind === 'exam' || n.kind === 'home_exam') && typeof isResitTitle === 'function' && isResitTitle(n.name);
    return resit ? (n.kind === 'exam' ? 'Re-exam' : 'Home re-exam') : noun;
  };
  var groups = {};
  kids.forEach(function (n, i) { var noun = nounOf(n); (groups[noun] = groups[noun] || []).push({ n: n, i: i }); });
  Object.keys(groups).forEach(function (noun) {
    var list = groups[noun];
    var nums = list.map(function (x) { return _ppNumberIn(x.n.name); });
    var seen = {};
    var distinct = nums.every(function (v) { if (v === null || seen[v]) return false; seen[v] = true; return true; });
    list.forEach(function (x, k) {
      var num = distinct ? nums[k] : (list.length > 1 ? k + 1 : nums[k]);
      var label = noun + (num !== null && num !== undefined ? ' ' + num : '');
      var rank = _ppKindRank(x.n.kind);
      out[x.n.id] = {
        label: label, number: num === undefined ? null : num,
        order: rank * 1e6 + (num !== null && num !== undefined ? num : 999) * 1e3 + x.i,
        detail: _ppDetailOf(x.n.name, label, x.n.kind)
      };
    });
  });
  return out;
}

/* A LEAF'S STUDY HOURS (Q95): its estimate, except the time it IS a session. Hours that fit in its own session (a 2-hour
   workshop given "2 h") are the session itself, on the calendar, never study time; a placeholder on something ATTENDED
   (a seminar, a workshop, a meeting) with a session is its session too, while on a presentation or a lab it is the
   preparation nobody sized yet. More than the session is preparation (3 h for a 15-minute presentation slot). */
function _ppStudyHours(node) {
  var h = node.estimate && typeof node.estimate.hours === 'number' ? node.estimate.hours : 0;
  var s = node.session;
  if (h > 0 && s && s.startMs && s.endMs > s.startMs) {
    var len = (s.endMs - s.startMs) / 3600000;
    // a placeholder on something you attend is not study time (Q112: by what it does, not by its kind)
    if (h <= len + 0.1 || (node.estimate.source === 'coarse' && stepAct(node) === 'attend')) return 0;
  }
  return h;
}

/* ═══ STEPS: WHAT EACH THING DOES, AND HOW MUCH IT MATTERS (Q112) ═══════════════════════════════════════════════════
   The student, 2026-10-10: "i dont want just hard coded assignment and exam, it could be mandatory seminars or mandatory
   dance or whatever ... i just want a highly modular system that makes sense for any situation" (DESIGN_STEPS.md).
   Every step does ONE of four things, the only behaviour the rest of the system reads (stepAct):
     do       work with hours: planned into study blocks, checked "Done" (or by its ticked parts);
     attend   be somewhere at a time: holds the calendar, "Were you there?";
     confirm  a check-off by a date with little or no work, in its own words ("Signed up", "Declared and posted");
     result   an outcome recorded: passed, failed, needs completion.
   And has a rank (needOf): required (passing needs it), expected (you really should: planned and kept like required,
   it gives way only to something ranked higher), optional (extra: on the checklist, not planned). Both are stored when
   the student or the AI says them (act, need), else derived here; never above the group a step is in. The words of a
   step's check (stepCheck) are its own (`check`), else its act's. The view (deriveNode, from the course) carries all
   three, so every screen reads one definition. */
var STEP_ACTS = ['do', 'attend', 'confirm', 'result'];
var STEP_NEEDS = ['required', 'expected', 'optional'];
var _PP_NEED_ORDER = { optional: 0, expected: 1, required: 2 };
// the chain a kind's template carries (Q113 makes them steps): what each link does, and its check
var _PP_CHAIN_ACT = { registered: 'confirm', submitted: 'confirm', presented: 'attend', sat: 'attend', attended: 'attend', worked: 'do', result: 'result' };
var _PP_CHAIN_CHECK = { registered: 'Signed up', submitted: 'Handed in', presented: 'Presented', sat: 'Sat', attended: 'Attended', worked: 'Done', result: 'Passed' };
var _PP_ACT_CHECK = { do: 'Done', attend: 'Attended', confirm: 'Done', result: 'Passed' };
var _PP_NEED_ALIASES = { required: 'required', must: 'required', mandatory: 'required', obligatory: 'required', compulsory: 'required', needed: 'required', yes: 'required', true: 'required',
  expected: 'expected', should: 'expected', recommended: 'expected', strongly_recommended: 'expected', important: 'expected',
  optional: 'optional', could: 'optional', extra: 'optional', voluntary: 'optional', bonus: 'optional', no: 'optional', false: 'optional' };
var _PP_ACT_ALIASES = { do: 'do', work: 'do', study: 'do', task: 'do', read: 'do', write: 'do',
  attend: 'attend', attendance: 'attend', session: 'attend', be_there: 'attend', go: 'attend',
  confirm: 'confirm', check: 'confirm', submit: 'confirm', hand_in: 'confirm', handin: 'confirm', sign_up: 'confirm', signup: 'confirm', register: 'confirm', declare: 'confirm', post: 'confirm',
  result: 'result', outcome: 'result', grade: 'result', pass: 'result' };
function _ppWordKey(v) { return String(v == null ? '' : v).trim().toLowerCase().replace(/[\s-]+/g, '_'); }
/* A group's count rule (Q114): { atLeast: N } (N >= 1), or null. Said as pass: { atLeast }, a number, or "4 of 5". */
function countRuleOf(n) {
  var p = n && n.pass;
  var k = p && typeof p === 'object' ? Number(p.atLeast) : NaN;
  return isFinite(k) && k >= 1 ? { atLeast: Math.floor(k) } : null;
}
function normalizePassRule(v) {
  if (v === null || v === undefined || v === '') return null;
  var n = NaN;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string') { var m = /^\s*(?:at\s*least\s*)?(\d+)(?:\s*(?:of|\/|out\s+of)\s*\d+)?\s*$/i.exec(v); n = m ? Number(m[1]) : NaN; }
  else if (typeof v === 'object') n = Number(v.atLeast != null ? v.atLeast : (v.minimum != null ? v.minimum : v.min));
  return isFinite(n) && n >= 1 ? { atLeast: Math.floor(n) } : undefined;   // undefined: said, but not a rule
}
function normalizeNeed(v) { return v === true ? 'required' : v === false ? 'optional' : (_PP_NEED_ALIASES[_ppWordKey(v)] || null); }
function normalizeAct(v) { return _PP_ACT_ALIASES[_ppWordKey(v)] || null; }

function stepAct(n) {
  if (!n || n.kind === 'course') return null;
  if (STEP_ACTS.indexOf(n.act) >= 0) return n.act;
  if (n.chain && _PP_CHAIN_ACT[n.chain]) return _PP_CHAIN_ACT[n.chain];
  if (isMoment(n)) return 'attend';
  return 'do';
}
function stepCheck(n, top) {
  if (!n || n.kind === 'course') return null;
  if (typeof n.check === 'string' && n.check.trim()) return n.check.trim();
  if (n.chain && _PP_CHAIN_CHECK[n.chain]) return _PP_CHAIN_CHECK[n.chain];
  var act = stepAct(n);
  // a hand-in inside a piece of work (a peer review, a lab report) is handed in
  if (!top && act === 'do' && (_ppTemplate(n.kind) || {}).ownTask && (_ppTemplate(n.kind) || {}).asksDue) return 'Handed in';
  return _PP_ACT_CHECK[act] || 'Done';
}
/* The rank a step has, given where it is. `ctx` = { parentNeed, top (a requirement of the course), workNeed (what work
   in this requirement defaults to: a template's workNeed; work that prepares for a sitting is expected, work that makes
   what is handed in is required) }. */
function needOf(n, ctx) {
  ctx = ctx || {};
  var want = normalizeNeed(n.need);
  if (!want) {
    var act = stepAct(n);
    if (n.required === false) want = 'optional';
    else if (n.mandatory === true) want = 'required';
    else if (ctx.top) want = 'required';
    else if (act === 'confirm' || act === 'result') want = 'required';
    // what a group counts to pass is required (Q114: a count rule's parts; a requirement made only of sessions)
    else if (ctx.counts) want = 'required';
    else if (act === 'attend') want = n.chain === 'sat' || n.chain === 'presented' ? 'required' : 'expected';
    else want = ctx.workNeed || 'required';
  }
  var cap = ctx.parentNeed || 'required';
  return _PP_NEED_ORDER[want] > _PP_NEED_ORDER[cap] ? cap : want;
}
/* Sets what was SAID about a step (the student's edit, the AI's answer): `facts` = { need, act, check, noun }, each
   undefined (not said), null (taken back: derived again) or a value already validated. A rank keeps `required` in step,
   the field the planner has always read: optional is required:false, anything else is required. Returns the words of
   what changed, for the history line. */
function _ppSetStepFacts(n, facts) {
  var said = [];
  if (facts.need !== undefined) {
    var nd = facts.need === null ? null : normalizeNeed(facts.need);
    if ((n.need || null) !== nd) { said.push(nd ? nd : 'rank as it comes'); if (nd) n.need = nd; else delete n.need; }
    if (nd === 'optional') n.required = false;
    else if (nd) delete n.required;
  }
  if (facts.act !== undefined) {
    var ac = facts.act === null ? null : normalizeAct(facts.act);
    if ((n.act || null) !== ac) { said.push(ac ? 'does: ' + ac : 'does: as it comes'); if (ac) n.act = ac; else delete n.act; }
  }
  if (facts.check !== undefined) {
    var ck = facts.check === null ? null : String(facts.check).trim() || null;
    if ((n.check || null) !== ck) { said.push(ck ? 'checked as "' + ck + '"' : 'check words as they come'); if (ck) n.check = ck; else delete n.check; }
  }
  if (facts.noun !== undefined) {
    var nn = facts.noun === null ? null : String(facts.noun).trim() || null;
    if ((n.noun || null) !== nn) { said.push(nn ? 'is a ' + nn : 'its own word removed'); if (nn) n.noun = nn; else delete n.noun; }
  }
  return said;
}

/* ═══ THE CHAIN AS STEPS, AND ONE PASS RULE (Q113) ══════════════════════════════════════════════════════════════════
   The student, 2026-10-10: "we need a way to separate these things or just have sign up, sitting and so on as
   checklists too, things should make sense". A requirement is ONE ordered list of steps: the chain's steps placed
   first (sign up), its own steps in their order, the chain's last steps (sit, hand in, present), its result. The
   chain's steps are read from the chance they belong to (attempts stay the one record of chances; resits, exam choices
   and the planner keep reading them), named and placed by rules.js CHAIN_STEP_DEFS, renamed, ranked or turned off per
   requirement (chainSteps: { key: { name, need, check, off } }). A requirement with no parts is its own step. */
function _ppChainOff(node, key) { return !!(node && node.chainSteps && node.chainSteps[key] && node.chainSteps[key].off === true); }
/* A requirement's chain keys that are shown as steps: its kind's checkpoints that have a definition and are not off. */
function chainKeysOf(node) {
  if (!node || !_ppHasAttempts(node)) return [];
  var defs = _ppTables().chainSteps || {};
  return (((_ppTemplate(node.kind) || {}).checkpoints) || []).filter(function (k) { return defs[k] && !_ppChainOff(node, k); });
}
function _ppCapNeed(want, cap) { return _PP_NEED_ORDER[want] > _PP_NEED_ORDER[cap || 'required'] ? cap : want; }
function _ppChainSteps(req, reqNeed) {
  var defs = _ppTables().chainSteps || {};
  var tpl = _ppTemplate(req.kind) || {};
  var a = req.attempts && req.attempts.length ? req.attempts[req.attempts.length - 1] : null;
  var noun = String(req.noun || tpl.noun || 'it').toLowerCase();
  return chainKeysOf(req).map(function (k) {
    var d = defs[k], ov = (req.chainSteps || {})[k] || {};
    var done, outcome = null;
    if (k === 'result') {
      outcome = !a ? null : a.state === 'passed' ? 'passed' : a.state === 'failed' ? 'failed' : a.state === 'komplettering' ? 'completion' : null;
      done = outcome === 'passed';
    } else done = !!(a && a.checkpoints && a.checkpoints[k] != null);
    var timing;
    if (k === 'registered') {
      var rb = a && a.checkpointDue && a.checkpointDue.registered ? _ppToMs(a.checkpointDue.registered) : null;
      timing = rb ? { kind: 'by', by: rb } : { kind: 'none' };
    } else if (k === 'result') timing = { kind: 'after' };
    else {
      var dt = a && a.date ? _ppToMs(a.date) : null;
      timing = !dt ? { kind: 'none' } : d.act === 'attend'
        ? { kind: 'at', at: dt, end: a.dateEnd ? _ppToMs(a.dateEnd) : null, where: a.where || null } : { kind: 'by', by: dt };
    }
    return { id: req.id + '#' + k, nodeId: req.id, source: 'chain', chain: k, place: d.place,
      name: ov.name || String(d.name).replace('{noun}', noun), act: d.act,
      need: _ppCapNeed(normalizeNeed(ov.need) || 'required', reqNeed), check: ov.check || d.check,
      done: done, outcome: outcome, timing: timing, perChance: true, attempt: a ? a.n : null };
  });
}
/* When a step happens or is due, as the plan reads it: at a time (a session), by a date (its own; the next station on
   its route, Q110; or what it inherits, before the requirement's sitting when it has one), or none. */
function _ppStepTiming(n, unit, station, sittingName) {
  var opens = unit && unit.opens ? unit.opens : null;
  if (n.session && n.session.startMs) return { kind: 'at', at: Number(n.session.startMs), end: Number(n.session.endMs) || null, where: n.session.where || null };
  var own = ownDeadline(n);
  if (own && own.at != null && !own.implied) return { kind: 'by', by: _ppToMs(own.at), opens: opens };
  if (station) return { kind: 'by', by: station.at, station: station.name, opens: opens };
  if (unit && unit.due) return { kind: 'by', by: unit.due, inherited: true, before: sittingName || null, opens: opens };
  return { kind: 'none', opens: opens };
}
function _ppLeafCount(v) {
  var t = 0, d = 0;
  var walk = function (x) { if (!x.children || !x.children.length) { t++; if (x.state === 'done') d++; } else x.children.forEach(walk); };
  (v.children || []).forEach(walk);
  return { done: d, total: t };
}
function _ppNodeStep(n, v, ctx) {
  var f = ctx.facts[n.id] || {};
  var out = { id: n.id, nodeId: n.id, source: 'node', name: n.name, act: f.act || stepAct(n), need: f.need || 'required', check: f.check || stepCheck(n),
    done: !!v && v.state === 'done', state: v ? v.state : (n.state || null), timing: _ppStepTiming(n, ctx.units[n.id], ctx.stations[n.id], ctx.sittingName),
    hours: v ? Math.round((v.hours || 0) * 100) / 100 : 0, doneHours: v ? Math.round((v.doneHours || 0) * 100) / 100 : 0 };
  if (out.act === 'result') out.outcome = !v ? null : v.state === 'done' ? 'passed' : v.state === 'failed' ? 'failed' : null;
  if (n.attendance) out.attendance = n.attendance;
  if (n.substitute) out.substitute = n.substitute;
  if (n.linkedTaskId) out.taskId = n.linkedTaskId;
  if (n.afterIds && n.afterIds.length) out.after = n.afterIds.slice();
  if (n.children && n.children.length && v) {
    var rule = countRuleOf(n);
    // a count rule counts its own parts, "2 of 3, 2 needed" (Q114); otherwise the ticks at every depth
    out.parts = rule ? { done: v.children.filter(function (k) { return k.state === 'done'; }).length, total: v.children.length, atLeast: rule.atLeast } : _ppLeafCount(v);
    out.children = n.children.map(function (c, i) { return _ppNodeStep(c, v.children[i], ctx); });
  }
  return out;
}
/* One requirement's steps, in order. `ctx` = { facts (stepFacts of the course), units (planUnits), stations
   (routeStations) }. */
function requirementSteps(req, v, ctx) {
  var f = ctx.facts[req.id] || {};
  var reqNeed = f.need || 'required';
  var chain = _ppChainSteps(req, reqNeed);
  var sitting = chain.filter(function (s) { return s.chain === 'sat'; })[0];
  var c2 = { facts: ctx.facts, units: ctx.units, stations: ctx.stations, sittingName: sitting ? sitting.name.replace(/^Sit /, '') : null };
  var own;
  if (req.children && req.children.length) {
    own = req.children.map(function (c, i) { return _ppNodeStep(c, v ? v.children[i] : null, c2); });
  } else {
    var act = f.act || stepAct(req);
    var self = _ppNodeStep(req, v, c2);
    self.id = req.id + '#self'; self.source = 'self';
    if (act === 'do') {
      // a requirement with no parts yet: its own work is its step (an exam's study, an assignment's work)
      self.name = sitting ? 'Study for it' : 'Do the work';
      self.need = _ppCapNeed(sitting ? ((_ppTemplate(req.kind) || {}).workNeed || 'required') : 'required', reqNeed);
      self.check = 'Done';
      var aW = req.attempts && req.attempts.length ? req.attempts[req.attempts.length - 1] : null;
      self.done = !!(v && v.state === 'done') || !!(aW && aW.checkpoints && aW.checkpoints.worked != null);
      if (self.outcome !== undefined) delete self.outcome;
    }
    own = act === 'do' && !(v && v.hours > 0) && chain.length ? [] : [self];
  }
  var at = function (p) { return chain.filter(function (s) { return s.place === p; }); };
  return at('first').concat(own, at('last'), at('end'));
}
/* PASSING, ONE RULE FOR ANYTHING. `stage`, in Progress's words: done, failed, completion, waiting_result, next_chance,
   resit, worked, or null (decided by the work behind it). A chance's recorded state comes first (what the student
   recorded about it); then the chain (the last step before the result done: handed over, waiting); a requirement with
   no chances by its steps: a Result step decides; without one, its required steps done is a pass. Also how many of its
   required steps are done and the next one, for every screen. */
function passStateOf(req, v, steps) {
  steps = steps || [];
  var a = req.attempts && req.attempts.length ? req.attempts[req.attempts.length - 1] : null;
  var prev = req.attempts && req.attempts.length > 1 ? req.attempts[req.attempts.length - 2] : null;
  var stage = null;
  if (v && v.state === 'done') stage = 'done';
  else if (v && v.state === 'failed') stage = 'failed';
  else if (a) {
    var cp = a.checkpoints || {};
    if (a.state === 'passed') stage = 'done';
    else if (a.state === 'failed' || a.state === 'komplettering') stage = a.state === 'komplettering' ? 'completion' : 'failed';
    else if (cp.submitted || cp.sat || a.state === 'submitted' || a.state === 'awaiting_result') stage = 'waiting_result';
    else if (prev && (prev.state === 'deferred' || prev.state === 'missed')) stage = 'next_chance';
    else if (prev && prev.state === 'failed') stage = 'resit';   // failed once, the next sitting is open (Q17)
    else if (a.state === 'deferred' || a.state === 'missed') stage = 'next_chance';
    else if (cp.worked && req.kind === 'lab') stage = 'waiting_result';
    else {
      // the kind's last step before its result (a presentation presented, Q95): handed over, waiting for the result
      var chainP = ((_ppTemplate(req.kind) || {}).checkpoints || []);
      var lastP = chainP.filter(function (c) { return c !== 'result'; }).slice(-1)[0];
      if (lastP && lastP !== 'registered' && cp[lastP]) stage = 'waiting_result';
      else if (cp.worked) stage = 'worked';
    }
  }
  var counted = steps.filter(function (s) { return s.need === 'required' && s.act !== 'result'; });
  var doneN = counted.filter(function (s) { return s.done; }).length;
  // a count rule (Q114): N of its required steps is enough
  var rule = !a ? countRuleOf(req) : null;
  var needN = rule ? Math.min(rule.atLeast, counted.length) : counted.length;
  if (!a && stage === null) {
    var res = steps.filter(function (s) { return s.act === 'result'; });
    if (res.some(function (s) { return s.outcome === 'passed'; })) stage = 'done';
    else if (res.some(function (s) { return s.outcome === 'failed'; })) stage = 'failed';
    else if (counted.length && doneN >= needN) stage = res.length ? 'waiting_result' : 'done';
  }
  var nx = stage === 'done' || stage === 'waiting_result' ? null : counted.filter(function (s) { return !s.done; })[0] || null;
  var out = { stage: stage, requiredDone: Math.min(doneN, needN), requiredTotal: needN,
    next: nx ? { id: nx.id, name: nx.name, act: nx.act, timing: nx.timing } : null };
  if (rule) out.rule = { atLeast: rule.atLeast, of: counted.length };
  return out;
}
/* The course's pass map: every requirement with its steps and where it stands, for the Courses screen, the passport
   sheet, Work and Today. `view` is deriveNode(root) (computed here when not given). */
function passMap(root, view) {
  if (!root) return null;
  view = view || deriveNode(root);
  var ctx = { facts: stepFacts(root), units: planUnits(root, view), stations: routeStations(root) };
  var reqs = (root.children || []).map(function (req, i) {
    var v = view.children ? view.children[i] : null;
    var steps = requirementSteps(req, v, ctx);
    var f = ctx.facts[req.id] || {};
    return { id: req.id, name: req.name, label: (v && v.label) || req.name, detail: (v && v.detail) || null, noun: req.noun || null, kind: req.kind, need: f.need || 'required',
      pass: passStateOf(req, v, steps), steps: steps };
  });
  var must = reqs.filter(function (r) { return r.need === 'required'; });
  return { courseId: root.id, requirements: reqs,
    toPass: { total: must.length, done: must.filter(function (r) { return r.pass.stage === 'done'; }).length } };
}

/* Every node's act, rank and check words, from the course root: { nodeId: { act, need, check } }. */
function stepFacts(root) {
  var out = {};
  var walk = function (n, ctx) {
    var kids = n.children || [];
    // its parts are what it is passed by: a count rule over them, or a group of nothing but sessions (Q114)
    var counts = n.kind !== 'course' && kids.length > 0 && (!!countRuleOf(n) || kids.every(function (c) { return stepAct(c) === 'attend'; }));
    kids.forEach(function (c) {
      var top = n.kind === 'course';
      var tpl = top ? (_ppTemplate(c.kind) || {}) : null;
      var need = needOf(c, { parentNeed: top ? null : ctx.parentNeed, top: top, workNeed: top ? null : ctx.workNeed, counts: counts });
      out[c.id] = { act: stepAct(c), need: need, check: stepCheck(c, top) };
      walk(c, { parentNeed: need, workNeed: top ? (tpl.workNeed || 'required') : ctx.workNeed });
    });
  };
  if (root) walk(root, {});
  return out;
}

function deriveNode(node, enrolled) {
  // Enrolment is the course's. Derived from the root, it is read there and carried down; derived from a subtree,
  // the caller passes it (the root's `enrollment`), and without it a pass below cannot be confirmed.
  if (node.kind === 'course') enrolled = !!node.enrollment;
  var kids = (node.children || []).map(function (c) { return deriveNode(c, enrolled); });
  var leaf = kids.length === 0;
  var unbroken = 0;
  var own = _ppOwnInternalState(node);
  var hours, doneHours, state;
  var reviseNow = false, reviseCount = 0, reviseHours = 0;

  var optionalHours = 0, optionalDoneHours = 0;
  if (leaf) {
    hours = _ppStudyHours(node);
    state = displayState(own);
    reviseNow = state === 'done' && node.revise === true && hours > 0;
    doneHours = state === 'done' ? hours * (reviseNow ? 1 - _PP_REVISE_SHARE : 1) : 0;
    // S03: a harness-managed leaf's fraction (0-1) counts as fraction x hours done
    if (state !== 'done' && typeof node.fraction === 'number' && node.fraction > 0) doneHours = hours * Math.min(1, node.fraction);
    if (reviseNow) { reviseCount = 1; reviseHours = hours * _PP_REVISE_SHARE; }
  } else {
    hours = 0; doneHours = 0;
    /* OPTIONAL WORK IS NOT THE WORK (Q95, the student: "mandatory and non mandatory ones"): a part that is not required
       (recommended reading, a bonus exercise) is shown and can be ticked, but its hours are not what the item takes:
       they are its optionalHours. A container with no required part at all is what its parts are. */
    var anyReq = kids.some(function (k) { return k.required; });
    kids.forEach(function (k) {
      if (k.required || !anyReq) {
        hours += k.hours; doneHours += k.doneHours; reviseCount += k.reviseCount || 0; reviseHours += k.reviseHours || 0;
        optionalHours += k.optionalHours || 0; optionalDoneHours += k.optionalDoneHours || 0;
      } else {
        optionalHours += k.hours + (k.optionalHours || 0); optionalDoneHours += k.doneHours + (k.optionalDoneHours || 0);
      }
    });
    /* A PARTIAL breakdown keeps its earlier estimate as a floor. Adding the first chapter of a book by hand is not a
       claim that the book is one chapter: until the breakdown is complete (the AI's refine is a full breakdown by
       purpose; the student can say "that's everything"), the node's hours are the larger of its parts and what it
       was estimated at before, and the difference is work not broken down yet. */
    unbroken = _ppUnbroken(node, hours);
    hours += unbroken;
    var req = kids.filter(function (k) { return k.required; });
    /* A COUNT RULE (Q114: "attend at least 8 of 10", "solve 2 of 3"): done when that many of its parts are; failed only
       when too few are left that could still be done. */
    var rule = countRuleOf(node);
    var pool = req.length ? req : kids;
    if (rule) {
      var doneN = pool.filter(function (k) { return k.state === 'done'; }).length;
      var failedN = pool.filter(function (k) { return k.state === 'failed'; }).length;
      state = doneN >= Math.min(rule.atLeast, pool.length) ? 'done' : (pool.length - failedN < rule.atLeast ? 'failed' : 'unknown');
    }
    else if (req.length && req.some(function (k) { return k.state === 'failed'; })) state = 'failed';
    else if ((req.length ? req : kids).every(function (k) { return k.state === 'done'; })) state = 'done';
    else state = 'unknown';
    // the parts listed so far are not all of it (a count rule says what its parts are: they are the whole set)
    if (state === 'done' && unbroken > 1e-9 && !rule) state = 'unknown';
    if (own !== null) state = displayState(own);   // attempts decide pass/fail, not the reading below them
  }
  // A pass counts only when every earlier link of the chain holds (enrolled, registered, sat…).
  var missingSteps = own === 'passed' ? _ppMissingBeforePass(node, enrolled) : [];
  if (missingSteps.length) state = 'unknown';
  if (node.kind === 'course' && node.passedAt) {
    if (enrolled) state = 'done'; else missingSteps = ['enrolled'];
  }

  var refinedFrom = node.refinedFrom && typeof node.refinedFrom.hours === 'number' ? node.refinedFrom.hours : null;
  var viewOut = {
    id: node.id, name: node.name, kind: node.kind, required: node.required !== false, leaf: leaf,
    state: state, needsCompletion: own === 'komplettering', missingSteps: missingSteps,
    hours: hours, doneHours: doneHours,
    estimateSource: leaf ? (node.estimate ? node.estimate.source : null) : 'derived',
    scopeGrewBy: (!leaf && refinedFrom !== null) ? hours - refinedFrom : null,
    unbrokenHours: unbroken,
    revise: reviseNow, reviseCount: reviseCount, reviseHours: Math.round(reviseHours * 100) / 100,
    optionalHours: Math.round(optionalHours * 100) / 100, optionalDoneHours: Math.round(optionalDoneHours * 100) / 100,
    awaitingDate: !!(ownDeadline(node) || {}).awaitingDate,
    children: kids
  };
  if (node.kind === 'course') {
    var ids = requirementIdentity(node);
    kids.forEach(function (k) { var r = ids[k.id]; if (r) { k.label = r.label; k.number = r.number; k.order = r.order; k.detail = r.detail; } });
    // what each step does, its rank and its check words (Q112): one definition, for every screen
    var sf = stepFacts(node);
    var mark = function (v) { var f = sf[v.id]; if (f) { v.act = f.act; v.need = f.need; v.check = f.check; } (v.children || []).forEach(mark); };
    kids.forEach(mark);
  }
  return viewOut;
}

/* ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
   WHO PLANS WHAT (Q97, 2026-10-08, the student: "allow sequencial things"). A piece of work is planned as ONE task in
   Work by its date; a STEP inside it with a time of its own is a task of its own, so the planner can keep it:
     - a step with its own date that is not its item's (a survey due before the workshop, a peer review due after the
       hand-in), or that cannot start before its item can (it "opens" later, or comes "after" a session or a dated step),
       and has work in it, is planned by its own date and not before it opens;
     - every hour is counted in ONE task: a part with a task of its own is carved out of its item's (_psSyncLinkedTasks);
     - optional work (it, or an item it is in, is not required) is not planned: it stays on the checklist.
   planUnits(root) answers, for every node: { owns (planned as a task of its own), step (a step inside a piece of work),
   due (its date, own or inherited), opens (the earliest it can start: its own "opens", the end of a session it comes
   after, the date of a dated item it comes after, or what it inherits), optional, owner (the node whose task its hours
   are counted in) }. Who has a task of their own at all is decided by kind as before (template ownTask / topTask); an
   attended kind (a seminar, a workshop) has one only when it has preparation of its own. Pure.
   ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════ */
function planUnits(root, view) {
  var stations = routeStations(root);
  var v = view || deriveNode(root);
  var vById = {};
  (function idx(x) { vById[x.id] = x; (x.children || []).forEach(idx); })(v);
  var byId = {};
  _ppEach(root, function (n) { byId[n.id] = n; });
  var out = {};
  // the moment a node someone comes "after" lets them start: the end of its session, else its own date
  var gateOf = function (ref) {
    if (!ref) return null;
    // a gate holds work back only until it is checked (Q112: attended early, declared early, the work is free)
    if (vById[ref.id] && vById[ref.id].state === 'done') return null;
    if (ref.session && ref.session.endMs) return Number(ref.session.endMs);
    var dl = ownDeadline(ref);
    return dl && dl.at && !dl.implied ? dl.at : null;
  };
  var hasPrep = function (n, vn) {
    if (!vn || !(vn.hours > 0)) return false;
    if (n.children && n.children.length) return true;
    return !!(n.estimate && ['ai', 'user', 'lecturer'].indexOf(n.estimate.source) >= 0);
  };
  var walk = function (n, c) {
    var tpl = _ppTemplate(n.kind) || {};
    var vn = vById[n.id];
    var dl = ownDeadline(n);
    var ownDue = dl && dl.at && !dl.implied ? dl.at : null;
    // no date of its own: the next station on its route (Q110), never later than what it inherits
    var st = ownDue === null && !(dl && dl.awaitingDate) ? stations[n.id] : null;
    if (st && !(c.due != null && c.due < st.at)) ownDue = st.at;
    var ownOpens = n.opensAt ? Number(n.opensAt) : null;
    (n.afterIds || []).forEach(function (aid) { var g = gateOf(byId[aid]); if (g && (ownOpens === null || g > ownOpens)) ownOpens = g; });
    var due = ownDue !== null ? ownDue : c.due;
    var opens = Math.max(ownOpens || 0, c.opens || 0) || null;
    var optional = c.optional || n.required === false;
    var top = n.parentId === root.id;
    var owns = false;
    var hasWork = !!vn && vn.state !== 'done' && vn.hours > 0;
    /* A STEP KEEPS ITS TASK (Q119): it owns one while it has hours, done or not. "Nothing left to do" made a finished step
       not a step: its task was merged into the item's, and a part unticked made a NEW task (its blocks and time on the
       old one). Done, its task is closed by its checklist; unticked, the same task opens again. */
    var hadWork = !!vn && vn.hours > 0;
    if (n.kind === 'course') owns = false;
    else if (tpl.sitting) owns = true;
    // work handed in for a result: its own task at the top; inside another item only when it has work (a demo slot with
    // nothing to prepare is the item's session, not a task)
    else if (tpl.ownTask) owns = top || hadWork;
    else if (top) owns = tpl.attended ? hasPrep(n, vn) : (tpl.topTask !== false);
    else {
      // a step: a time of its own that its item's task cannot keep
      var differs = (ownDue !== null && !_ppSameMinute(ownDue, c.ownerDue)) || (ownOpens !== null && ownOpens > (c.ownerOpens || 0) + 60000);
      owns = differs && hadWork;
    }
    if (optional && !tpl.sitting) owns = false;   // optional work is not planned
    out[n.id] = { owns: owns, step: owns && !top && !tpl.sitting && !tpl.ownTask, due: due, opens: opens, optional: optional,
      owner: owns ? n.id : c.owner };
    var cc = { due: due, opens: opens, optional: optional, owner: owns ? n.id : c.owner,
      ownerDue: owns ? due : c.ownerDue, ownerOpens: owns ? opens : c.ownerOpens };
    (n.children || []).forEach(function (k) { walk(k, cc); });
  };
  var rootDl = ownDeadline(root);
  walk(root, { due: rootDl && rootDl.at && !rootDl.implied ? rootDl.at : null, opens: null, optional: false, owner: null, ownerDue: null, ownerOpens: null });
  return out;
}

/* ─────────────────────────────────────────────────────────────────────────────────────────────────
   needBy (§5): the last moment a node must be refined (or, for a leaf, answered) for planning to still work.

     deadline    = the node's own (its open attempt's date, else its dueBy), else the nearest ancestor's
     latestStart = deadline − ceil(hours / dailyShareCapHours) days
     needBy      = latestStart − infoLeadTimeDays

   ancestorDeadline = { at: ms|ISO, implied: bool } | null. Returns { needBy, latestStart, deadline, implied };
   every date null when no deadline is known anywhere up the branch. Nothing is guessed.
   ───────────────────────────────────────────────────────────────────────────────────────────────── */
/* A resit (any attempt after the first) with no date yet has an UNKNOWN deadline, not the course's end: the resit is
   usually after the course is over, and inheriting the period end would cram the work before a date that no longer
   applies. `{ at: null, awaitingDate: true }` stops the inheritance; asking for the date is the answer. */
function ownDeadline(node) {
  if (node.attempts && node.attempts.length) {
    var latest = node.attempts[node.attempts.length - 1];
    var at = _ppToMs(latest.date);
    if (at !== null) return { at: at, implied: false };
    /* A CLOSED chance needs no date (S11, 2026-11-11: PRESTANDA's re-exam was PASSED and still said "Date needed"). */
    if (node.attempts.length > 1 && !_PP_CLOSED_STATES[latest.state]) return { at: null, implied: false, awaitingDate: true };
  }
  var due = _ppToMs(node.dueBy);
  if (due !== null && node.dueBySource !== 'implied') return { at: due, implied: false };
  // a session (Q95): what it needs is ready when it starts
  if (node.session && node.session.startMs) return { at: Number(node.session.startMs), implied: false, session: true };
  if (due !== null) return { at: due, implied: true };
  return null;
}

function needBy(node, ancestorDeadline, policies) {
  var dl = ownDeadline(node);
  if (!dl && ancestorDeadline) {
    var a = _ppToMs(ancestorDeadline.at);
    if (a !== null) dl = { at: a, implied: !!ancestorDeadline.implied };
    else if (ancestorDeadline.awaitingDate) dl = { at: null, awaitingDate: true };
  }
  if (!dl || dl.at === null) {
    return { needBy: null, latestStart: null, deadline: null, implied: null, awaitingDate: !!(dl && dl.awaitingDate) };
  }
  var hours = deriveNode(node).hours;
  var cap = _ppKnob('dailyShareCapHours', node.kind, policies, node);
  var lead = _ppKnob('infoLeadTimeDays', node.kind, policies, node);
  var latestStart = dl.at - Math.ceil(hours / Math.max(cap, 1e-9)) * _PP_DAY_MS;
  return { needBy: latestStart - lead * _PP_DAY_MS, latestStart: latestStart, deadline: dl.at, implied: dl.implied };
}

/* ─────────────────────────────────────────────────────────────────────────────────────────────────
   shouldRefine (§3): ask for detail only when a node is BOTH too big to swallow whole AND too close to stay vague.
   Big-but-far does not ask (the detail would go stale); small-but-near does not ask (nothing to break down).
   No deadline anywhere up the branch means "too soon" cannot be established, so it does not ask.
   ───────────────────────────────────────────────────────────────────────────────────────────────── */
function shouldRefine(node, policies, now, ancestorDeadline) {
  if (!isLeaf(node)) return false;
  if (displayState(_ppOwnInternalState(node)) === 'done') return false;
  var hours = (node.estimate && typeof node.estimate.hours === 'number') ? node.estimate.hours : 0;
  if (!(hours > _ppKnob('refinementThresholdHours', node.kind, policies, node))) return false;
  if (_ppKnob('refineImmediately', node.kind, policies, node) === true) return true;
  var nb = needBy(node, ancestorDeadline, policies).needBy;
  var nowMs = _ppToMs(now);
  return nb !== null && nowMs !== null && nowMs >= nb;
}

/* Walk the whole tree, carrying each branch's nearest deadline down, and list every node shouldRefine fires for. */
function refineCandidates(root, policies, now) {
  var out = [];
  _ppRefineWalk(root, null, policies, now, out);
  return out;
}

function _ppRefineWalk(node, inherited, policies, now, out) {
  var dl = ownDeadline(node) || inherited;
  if (shouldRefine(node, policies, now, inherited)) out.push(node.id);
  (node.children || []).forEach(function (c) { _ppRefineWalk(c, dl, policies, now, out); });
}

/* ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
   THE AI'S ITEM (Q94, Q95, 2026-10-08). The student, after Update with AI refused Mandatory assignments 3 ("there is no
   attempt 2 (dates of existing attempts only)", "an item with parts is done when its parts are"): "why do i feel like
   passport is restricting what the ai imports in ... support diffrent kinds of tasks, mandatory and non mandatory ones,
   allow to add some things to the calender ... allow sequencial things ... allow descriptions of a task, allow links".

   ONE SHAPE for what an AI says about an item, in every answer (an update's tree, a breakdown's children, a new course's
   parts), read by ONE function (_ppNormSpec):
     id, name, kind, required, description, links [{label,url}], hours, hoursFrom, why, learn, done,
     due + dueFrom, session {start,end,where} + sessionFrom, opens + opensFrom, after [names], registerBy + registerByFrom,
     laterChances [{label,date,dateFrom}], attempts (the item's chances, as given), children [same shape]
   An answer is refused only when it is ambiguous (the wrong item, an id twice, an id from elsewhere: applyUpdate). The rest
   lands, and what was not taken is SAID (notes), never silently dropped and never a reason to refuse the whole answer:
     - a field the app does not keep is left out; another name for one is read as it ("notes" is the description,
       "deadline" the due date, "optional": true is "required": false, "parts" the children);
     - an unknown kind is a part ("milestone"); a kind's other words are read as it ("hand-in", "dugga", "opposition");
     - a result ("state": "passed") is never recorded: results are the student's;
     - a date is used only when its words state its day, and its weekday if they name one (_ppWordsProblem); otherwise it
       is set aside (kept, reason "unquoted") for the student to take with one tap.
   ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════ */
var _PP_ITEM_FIELDS = ['id', 'name', 'kind', 'required', 'mandatory', 'substitute', 'act', 'need', 'check', 'noun', 'pass', 'description', 'links', 'hours', 'hoursFrom', 'why', 'learn', 'done',
  'due', 'dueFrom', 'session', 'sessionFrom', 'opens', 'opensFrom', 'after', 'registerBy', 'registerByFrom', 'laterChances',
  'attempts', 'attempt', 'children', 'ref', 'progressBy', 'fraction'];
/* Other names an AI uses for a field. A leading "_" is read by _ppNormSpec itself (it has a shape of its own). */
var _PP_FIELD_ALIASES = {
  notes: 'description', note: 'description', about: 'description', instructions: 'description', details: 'description',
  summary: 'description', what: 'description', task: 'description', info: 'description',
  link: 'links', url: 'links', urls: 'links', resources: 'links', materials: 'links', sources: 'links',
  /* Q111: "mandatory" is its own fact (a moment you must attend; on work it still means required to pass, _ppSetFacts) */
  obligatory: 'mandatory', compulsory: 'mandatory', attendanceRequired: 'mandatory', mandatoryAttendance: 'mandatory',
  makeUp: 'substitute', makeup: 'substitute', ifMissed: 'substitute', alternative: 'substitute', substituteTask: 'substitute',
  /* Q112: what a step does, its rank, its check words, a requirement's own word */
  action: 'act', does: 'act', stepType: 'act', step_type: 'act',
  // ("priority": "high" and "level" are not ranks: an AI's own scale; they are said as not taken, Q94)
  rank: 'need', importance: 'need', necessity: 'need',
  checkWords: 'check', checkLabel: 'check', doneWhen: 'check', done_words: 'check',
  kindWord: 'noun', called: 'noun', typeName: 'noun',
  /* Q114: a count rule ("attend at least 8 of 10") */
  atLeast: '_atLeast', minimum: '_atLeast', min: '_atLeast', requiredCount: '_atLeast', passRule: 'pass', rule: 'pass',
  deadline: 'due', dueDate: 'due', dueAt: 'due', date: 'due', dueBy: 'due',
  deadlineFrom: 'dueFrom', deadlineText: 'dueFrom', dueText: 'dueFrom', dateText: 'dueFrom', dateFrom: 'dueFrom', dueQuote: 'dueFrom',
  parts: 'children', subtasks: 'children', steps: 'children', items: 'children', tasks: 'children', subparts: 'children',
  type: 'kind', category: 'kind',
  estimatedHours: 'hours', hoursEstimate: 'hours', studyHours: 'hours', hoursNeeded: 'hours',
  when: 'session', time: 'session', slot: 'session', meetingTime: 'session', occasion: 'session',
  sessionText: 'sessionFrom', sessionQuote: 'sessionFrom', whenFrom: 'sessionFrom', timeFrom: 'sessionFrom',
  opensAt: 'opens', availableFrom: 'opens', startsAt: 'opens', unlocks: 'opens', unlockAt: 'opens', notBefore: 'opens', startAfter: 'opens',
  opensText: 'opensFrom', opensQuote: 'opensFrom', availableFromText: 'opensFrom',
  dependsOn: 'after', requires: 'after', prerequisites: 'after', afterParts: 'after', blockedBy: 'after', comesAfter: 'after',
  registrationDeadline: 'registerBy', registrationDeadlineText: 'registerByFrom', registerByText: 'registerByFrom',
  chances: '_chances', estimate: '_estimate', optional: '_optional', sessions: '_sessions',
  status: '_result', state: '_result', result: '_result', passed: '_result', grade: '_result', mark: '_result'
};
var _PP_DESC_MAX = 700;
var _PP_LINKS_MAX = 8;
var _PP_TEXT_MAX = 160;

/* The kind an AI named, as one of the passport's: its own name, a kind's other words (PASSPORT_KIND_TEMPLATES aliases), or
   null when none fits (the caller makes it a part and says so). */
function _ppKindOf(raw) {
  var t = _ppTables();
  if (raw == null || raw === '') return null;
  var s = String(raw).trim().toLowerCase();
  var slug = s.replace(/[\s-]+/g, '_');
  if (t.kinds[slug] && slug !== 'course') return slug;
  var hit = null;
  Object.keys(t.kinds).forEach(function (k) {
    if (hit || k === 'course') return;
    var al = (t.kinds[k].aliases || []).map(function (a) { return String(a).toLowerCase(); });
    if (al.indexOf(s) >= 0 || al.indexOf(s.replace(/_/g, ' ')) >= 0) hit = k;
  });
  return hit;
}

function _ppOrdinal(n) { var s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
function _ppDayWords(ms) { var d = new Date(ms); return _PP_WEEKDAY_EN[d.getDay()] + ' ' + d.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]; }

/* DO THESE WORDS STATE THIS DATE? (one rule for every date an AI gives, Q73 in a new course, Q94 everywhere) Its day number
   must be in them, and a weekday they name must be its own. Returns the problem in words, or null. */
function _ppWordsProblem(ms, words) {
  var w = typeof words === 'string' ? words.trim() : '';
  if (!w) return 'no words were given for it';
  var d = new Date(ms);
  if (!new RegExp('(^|\\D)0?' + d.getDate() + '(\\D|$)').test(w)) return 'its words "' + w.slice(0, 80) + '" do not say the ' + _ppOrdinal(d.getDate());
  var wd = _ppWeekdayIn(w);
  if (wd !== null && wd !== d.getDay()) return 'its words "' + w.slice(0, 80) + '" say ' + _PP_WEEKDAY_EN[wd] + ', but ' + _ppDayWords(ms) + ' is a ' + _PP_WEEKDAY_EN[d.getDay()];
  return null;
}

/* A date as an AI writes it: "YYYY-MM-DD", "YYYY-MM-DD HH:MM", "YYYY-MM-DDTHH:MM(:SS)(zone)" (the wall time is read; a
   date with no time is the end of that day). Null when it is not one. */
function _ppAiDate(v) {
  var m = /^\s*(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\s*$/.exec(String(v == null ? '' : v));
  if (!m) return null;
  var ms = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 23, m[5] ? +m[5] : (m[4] ? 0 : 59)).getTime();
  return isNaN(ms) ? null : ms;
}

function _ppCut(s, max) {
  var x = String(s).replace(/\s+\n/g, '\n').trim();
  if (x.length <= max) return x;
  var cut = x.slice(0, max - 1);
  var sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut) + '…';
}

/* Links as an AI gives them: a URL, a list of URLs, or [{label, url}] (title/name/text, href/link): http(s) only, at most
   _PP_LINKS_MAX, each once. Returns the list (empty: none) and says what was left out. */
function _ppNormLinks(v, where, ctx) {
  var raw = Array.isArray(v) ? v : (v == null ? [] : [v]);
  var out = [], seen = {}, bad = 0;
  raw.forEach(function (x) {
    var url = null, label = null;
    if (typeof x === 'string') url = x;
    else if (x && typeof x === 'object') {
      url = x.url || x.href || x.link || x.uri || null;
      label = x.label || x.title || x.name || x.text || null;
    }
    url = typeof url === 'string' ? url.trim() : '';
    if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length > 600) { bad++; return; }
    if (seen[url]) return;
    seen[url] = true;
    if (typeof label !== 'string' || !label.trim()) {
      var host = /^https?:\/\/([^\/?#]+)/i.exec(url);
      label = host ? host[1].replace(/^www\./, '') : 'Link';
    }
    out.push({ label: _ppCut(label, 80), url: url });
  });
  if (bad) ctx.notes.push(where + ': ' + bad + ' link' + (bad === 1 ? '' : 's') + ' left out (only http and https addresses are kept)');
  if (out.length > _PP_LINKS_MAX) { ctx.notes.push(where + ': ' + (out.length - _PP_LINKS_MAX) + ' more links left out (at most ' + _PP_LINKS_MAX + ' per item: put the rest on its parts)'); out = out.slice(0, _PP_LINKS_MAX); }
  return out;
}

/* A session as an AI gives it: { start, end, where } (from/to, location/room/place; the words may sit inside as
   from/quote/words when they are not a time), or one string "YYYY-MM-DD HH:MM-HH:MM". */
function _ppNormSession(v, where, ctx) {
  if (v == null || v === '') return null;
  if (typeof v === 'string') {
    var m = /^\s*(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})\s*(?:[-–]|to)\s*(?:(\d{4}-\d{2}-\d{2})[T ])?(\d{1,2}:\d{2})\s*$/.exec(v);
    if (m) return { start: m[1] + ' ' + m[2], end: (m[3] || m[1]) + ' ' + m[4] };
    return { start: v };
  }
  if (typeof v !== 'object' || Array.isArray(v)) { ctx.notes.push(where + ': its session is not one (start, end, where): left out'); return null; }
  var timeLike = function (x) { return typeof x === 'string' && /^\s*(\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2})/.test(x); };
  var s = { start: v.start || v.begin || v.startsAt || (timeLike(v.from) ? v.from : null) || v.date || null,
    end: v.end || v.ends || v.endsAt || v.until || (timeLike(v.to) ? v.to : null) || null,
    where: v.where || v.location || v.room || v.place || v.venue || null,
    words: (!timeLike(v.from) && typeof v.from === 'string' ? v.from : null) || v.quote || v.words || v.sessionFrom || v.text || null };
  // "end" as a time of the start's day ("15:00")
  if (typeof s.end === 'string' && /^\s*\d{1,2}:\d{2}\s*$/.test(s.end) && typeof s.start === 'string' && /^\s*\d{4}-\d{2}-\d{2}/.test(s.start)) s.end = s.start.trim().slice(0, 10) + ' ' + s.end.trim();
  return s;
}

/* What an AI said about one item, in the one shape (see above). `ctx` = { notes: [], unknown: {} } collects what was not
   taken. Returns the item in the canonical fields, or null when it is not an item at all. Pure. */
function _ppNormSpec(spec, where, ctx, depth) {
  depth = depth || 0;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) { ctx.notes.push(where + ': not an item, left out'); return null; }
  var out = {};
  Object.keys(spec).forEach(function (k) { if (_PP_ITEM_FIELDS.indexOf(k) >= 0 && spec[k] !== undefined) out[k] = spec[k]; });
  Object.keys(spec).forEach(function (k) {
    if (_PP_ITEM_FIELDS.indexOf(k) >= 0 || spec[k] === undefined) return;
    var to = _PP_FIELD_ALIASES[k];
    var v = spec[k];
    if (!to) { ctx.unknown[k] = (ctx.unknown[k] || 0) + 1; return; }
    if (to.charAt(0) !== '_') { if (out[to] === undefined) out[to] = v; return; }
    if (to === '_optional') { if (out.required === undefined && (v === true || v === false)) out.required = !v; return; }
    if (to === '_atLeast') { if (out.pass === undefined) out.pass = v; return; }
    if (to === '_estimate') {
      if (v && typeof v === 'object') {
        if (out.hours === undefined && v.hours !== undefined) out.hours = v.hours;
        if (out.hoursFrom === undefined && typeof v.source === 'string') out.hoursFrom = v.source;
        if (out.why === undefined && typeof v.why === 'string') out.why = v.why;
      }
      return;
    }
    if (to === '_sessions') {
      if (Array.isArray(v) && v.length) {
        if (out.session === undefined) out.session = v[0];
        if (v.length > 1) ctx.notes.push(where + ': ' + (v.length - 1) + ' more session' + (v.length === 2 ? '' : 's') + ' left out (one session per item: list each as an item of its own)');
      }
      return;
    }
    if (to === '_chances') {
      // a new course's chain of chances, inside an update: the first is its date, the later ones its later chances
      if (Array.isArray(v) && v.length) {
        var c0 = v[0] || {};
        if (out.due === undefined && c0.date) { out.due = c0.date; out.dueFrom = c0.dateText || c0.dateFrom || null; }
        if (out.laterChances === undefined && v.length > 1) out.laterChances = v.slice(1).map(function (c) { return { label: c && c.label, date: c && c.date, dateFrom: c && (c.dateText || c.dateFrom) }; });
      }
      return;
    }
    if (to === '_result') {
      var sv = String(v).trim().toLowerCase();
      if (/^(done|complete|completed|finished|true)$/.test(sv) && out.done === undefined) { out.done = true; return; }
      // a result is the student's to record: said, never taken
      if (/pass|fail|grade|godk|underk|komplettering|^[a-fu]$|^vg$|^\d+(\.\d+)?\s*(%|p|points|poäng)?$/.test(sv)) ctx.result = true;
      return;
    }
  });
  var nameIn = typeof out.name === 'string' ? out.name.trim() : (typeof out.name === 'number' ? String(out.name) : '');
  out.name = nameIn ? _ppCut(nameIn, _PP_TEXT_MAX) : null;
  var label = where;
  if (typeof out.kind === 'string' && out.kind.trim().toLowerCase() === 'course') out.kind = 'course';   // the root's own, echoed
  else if (out.kind !== undefined && out.kind !== null && out.kind !== '') {
    var kk = _ppKindOf(out.kind);
    if (!kk) {
      // Q112: its word is kept as what it is called ("dance"); what it does comes from its steps, not its kind
      if (out.noun === undefined && typeof out.kind === 'string' && out.kind.trim()) out.noun = _ppCut(out.kind.trim(), 40);
      ctx.notes.push(label + ': kind "' + String(out.kind).slice(0, 30) + '" is not one the app has: kept as a part called "' + String(out.kind).slice(0, 30) + '"');
      kk = 'part';
    }
    out.kind = kk;
  } else delete out.kind;
  // Q112: what a step does and its rank, in the app's words (must/should/could, attend/hand in/sign up...)
  if (out.need !== undefined) {
    var nd0 = normalizeNeed(out.need);
    if (nd0) out.need = nd0; else { ctx.notes.push(label + ': rank "' + String(out.need).slice(0, 20) + '" is not required, expected or optional: left out'); delete out.need; }
  }
  if (out.act !== undefined) {
    var ac0 = normalizeAct(out.act);
    if (ac0) out.act = ac0; else { ctx.notes.push(label + ': "' + String(out.act).slice(0, 20) + '" is not do, attend, confirm or result: left out'); delete out.act; }
  }
  if (out.check !== undefined) { if (typeof out.check === 'string' && out.check.trim()) out.check = _ppCut(out.check.trim(), 40); else delete out.check; }
  if (out.pass !== undefined) {
    var pr0 = normalizePassRule(out.pass);
    if (pr0 === undefined) { ctx.notes.push(label + ': "' + String(typeof out.pass === 'object' ? JSON.stringify(out.pass) : out.pass).slice(0, 30) + '" is not a count (at least N): left out'); delete out.pass; }
    else out.pass = pr0;
  }
  if (out.noun !== undefined) { if (typeof out.noun === 'string' && out.noun.trim()) out.noun = _ppCut(out.noun.trim(), 40); else delete out.noun; }
  if (out.required !== undefined) {
    var rq = out.required;
    if (typeof rq === 'string') rq = /^(true|yes|ja|required|mandatory|obligatorisk)$/i.test(rq.trim()) ? true : /^(false|no|nej|optional|frivillig|voluntary)$/i.test(rq.trim()) ? false : null;
    if (rq === true || rq === false) out.required = rq; else delete out.required;
  }
  if (out.mandatory !== undefined) {
    var md = out.mandatory;
    if (typeof md === 'string') md = /^(true|yes|ja|mandatory|obligatorisk|required|compulsory)$/i.test(md.trim()) ? true : /^(false|no|nej|optional|voluntary|frivillig)$/i.test(md.trim()) ? false : null;
    if (md === true || md === false) out.mandatory = md; else delete out.mandatory;
  }
  if (out.substitute !== undefined) {
    if (typeof out.substitute === 'string' && out.substitute.trim()) out.substitute = _ppCut(out.substitute.trim(), 200); else delete out.substitute;
  }
  if (out.description !== undefined) {
    var dsc = Array.isArray(out.description) ? out.description.filter(function (x) { return typeof x === 'string'; }).join('\n') : out.description;
    if (dsc === null || dsc === '') out.description = '';
    else if (typeof dsc === 'string') out.description = _ppCut(dsc, _PP_DESC_MAX);
    else delete out.description;
  }
  if (out.links !== undefined) out.links = _ppNormLinks(out.links, label, ctx);
  /* S02: an opaque tie to another app's module (a study app's "hx:<course>:m4"): kept through renames and updates, at most 64 characters */
  if (out.ref !== undefined) {
    if (out.ref === null || out.ref === '') out.ref = null;
    else if (typeof out.ref === 'string' && out.ref.trim().length <= 64) out.ref = out.ref.trim();
    else { ctx.notes.push(label + ': ref must be a text of at most 64 characters: left out'); delete out.ref; }
  }
  if (out.hours !== undefined) {
    var h = typeof out.hours === 'string' ? Number(out.hours.replace(',', '.')) : out.hours;
    if (h === null) delete out.hours;
    else if (typeof h !== 'number' || !isFinite(h) || !(h > 0) || h > 500) { ctx.notes.push(label + ': hours "' + String(out.hours).slice(0, 20) + '" is not a number of hours: left out'); delete out.hours; }
    else out.hours = Math.round(h * 100) / 100;
  }
  if (out.hoursFrom !== undefined && ['ai', 'user', 'lecturer', 'harness', 'placeholder'].indexOf(out.hoursFrom) < 0) out.hoursFrom = 'ai';
  /* S03: who manages the progress ("harness": the study app; null gives it back) and a leaf's fraction done (0-1) */
  if (out.progressBy !== undefined) {
    if (out.progressBy === null || out.progressBy === '' || out.progressBy === 'studyflow') out.progressBy = null;
    else if (out.progressBy !== 'harness') { ctx.notes.push(label + ': progressBy "' + String(out.progressBy).slice(0, 20) + '" is not harness: left out'); delete out.progressBy; }
  }
  if (out.fraction !== undefined) {
    var fr = out.fraction === null ? null : (typeof out.fraction === 'string' ? Number(out.fraction.replace(',', '.')) : out.fraction);
    if (fr === null) out.fraction = null;
    else if (typeof fr !== 'number' || !isFinite(fr) || fr < 0 || fr > 1) { ctx.notes.push(label + ': fraction "' + String(out.fraction).slice(0, 20) + '" is not a number from 0 to 1: left out'); delete out.fraction; }
    else out.fraction = Math.round(fr * 1000) / 1000;
  }
  if (out.why !== undefined) { if (typeof out.why === 'string' && out.why.trim()) out.why = _ppCut(out.why, 200); else delete out.why; }
  ['learn', 'done'].forEach(function (b) {
    if (out[b] === undefined) return;
    var bv = out[b];
    if (typeof bv === 'string') bv = /^(true|yes)$/i.test(bv.trim()) ? true : /^(false|no)$/i.test(bv.trim()) ? false : null;
    if (bv === true || bv === false) out[b] = bv; else delete out[b];
  });
  if (out.session !== undefined) {
    var ss = _ppNormSession(out.session, label, ctx);
    if (ss && ss.words && out.sessionFrom === undefined) out.sessionFrom = ss.words;
    if (ss) delete ss.words;
    out.session = ss;
  }
  if (out.after !== undefined) {
    var af = Array.isArray(out.after) ? out.after : [out.after];
    out.after = af.filter(function (x) { return typeof x === 'string' && x.trim(); }).map(function (x) { return x.trim().slice(0, _PP_TEXT_MAX); }).slice(0, 8);
  }
  ['dueFrom', 'sessionFrom', 'opensFrom', 'registerByFrom'].forEach(function (f) { if (out[f] !== undefined && out[f] !== null && typeof out[f] !== 'string') out[f] = String(out[f]); });
  if (out.laterChances !== undefined && !Array.isArray(out.laterChances)) { ctx.notes.push(label + ': laterChances is not a list: left out'); delete out.laterChances; }
  if (out.laterChances) out.laterChances = out.laterChances.filter(function (c) { return c && typeof c === 'object'; }).map(function (c) {
    return { label: c.label || c.name || c.title, date: c.date || c.due, dateFrom: c.dateFrom || c.dateText || c.from || c.quote };
  });
  if (out.attempts !== undefined && !Array.isArray(out.attempts)) delete out.attempts;
  if (out.children !== undefined) {
    if (!Array.isArray(out.children)) { ctx.notes.push(label + ': its parts are not a list: left out'); delete out.children; }
    else if (depth >= 10) { ctx.notes.push(label + ': parts deeper than ten levels left out'); out.children = []; }
    else {
      out.children = out.children.map(function (c, i) {
        var nm = c && typeof c === 'object' && typeof c.name === 'string' ? c.name : 'part ' + (i + 1);
        return _ppNormSpec(c, where + ' › ' + nm, ctx, depth + 1);
      }).filter(function (c) { return c !== null; });
    }
  }
  /* DONE ON AN ITEM WITH PARTS (the refusal from use): "done": true says the item is finished, so every part under it is
     ticked (its parts' own "done": false is the snapshot's echo, which every part carries); "done": false is the parts'
     word (an AI that broke a part down echoes the part's old flag). */
  if (out.done !== undefined && out.children && out.children.length) {
    if (out.done === true) {
      var ticked = 0;
      var tick = function (c) { if (c.children && c.children.length) c.children.forEach(tick); else { if (c.done !== true) ticked++; c.done = true; } };
      out.children.forEach(tick);
      if (ticked) ctx.notes.push(label + ': done, so ' + (ticked === 1 ? 'its part is' : 'its ' + ticked + ' parts are') + ' ticked');
    }
    delete out.done;
  }
  return out;
}

/* What _ppNormSpec set aside, as the notes of one answer (unknown fields once each, results once). */
function _ppCtxNotes(ctx) {
  var out = (ctx.notes || []).slice();
  var keys = Object.keys(ctx.unknown || {});
  var dateish = keys.filter(function (k) { return _PP_DATEISH.test(k); });
  var other = keys.filter(function (k) { return !_PP_DATEISH.test(k); });
  if (dateish.length) out.push('Not used: ' + dateish.map(function (k) { return '"' + k + '"'; }).join(', ') + ' (a date goes in due, session or opens, with the words it came from)');
  if (other.length) out.push('Left out, the app does not keep: ' + other.map(function (k) { return '"' + k + '"'; }).join(', '));
  if (ctx.result) out.push('Results (passed, failed, grades) are yours to record: none was recorded from the answer');
  return out;
}
function _ppNormCtx() { return { notes: [], unknown: {}, result: false }; }

/* ─────────────────────────────────────────────────────────────────────────────────────────────────
   WHAT AN ITEM KEEPS (Q95), set from one normalized spec. `how` = { by: 'ai' | 'user', fresh, now, kept: [], notes: [],
   what: [] (the diff's words for an item that existed) }. Dates go through the one rule (_ppWordsProblem); a known date
   (the student's, Canvas's, the timetable's) is never replaced by the AI's (Q73, Q74): both set aside in `kept`.
   ───────────────────────────────────────────────────────────────────────────────────────────────── */
function _ppSetFacts(n, spec, how) {
  var by = how.by || 'ai';
  var said = function (w) { if (!how.fresh && how.what) how.what.push(w); };
  if (spec.description !== undefined) {
    var d = spec.description || null;
    if ((n.description || null) !== d) { said(d ? 'description' : 'description removed'); if (d) n.description = d; else delete n.description; }
  }
  if (spec.ref !== undefined) {
    var rf = spec.ref || null;
    if ((n.ref || null) !== rf) { said(rf ? 'ref' : 'ref removed'); if (rf) n.ref = rf; else delete n.ref; }
  }
  if (spec.progressBy !== undefined) {
    var pb = spec.progressBy || null;
    if ((n.progressBy || null) !== pb) { said(pb ? 'progress managed by the study app' : 'progress managed here'); if (pb) n.progressBy = pb; else delete n.progressBy; }
  }
  if (spec.fraction !== undefined) {
    var fv = spec.fraction === null ? null : spec.fraction;
    if ((typeof n.fraction === 'number' ? n.fraction : null) !== fv) { said(fv === null ? 'fraction removed' : 'fraction ' + Math.round(fv * 100) + '%'); if (fv === null) delete n.fraction; else n.fraction = fv; }
  }
  if (spec.links !== undefined) {
    var before = JSON.stringify(n.links || []);
    if (before !== JSON.stringify(spec.links)) {
      said(spec.links.length ? spec.links.length + ' link' + (spec.links.length === 1 ? '' : 's') : 'links removed');
      if (spec.links.length) n.links = spec.links; else delete n.links;
    }
  }
  /* Q111: a moment the course says you must attend; on work, mandatory still means required to pass */
  if (spec.mandatory !== undefined && n.mandatory !== spec.mandatory) {
    said(spec.mandatory ? 'mandatory' : 'not mandatory');
    n.mandatory = spec.mandatory;
    if (spec.mandatory === true && spec.required === undefined && n.required === false) n.required = true;
  }
  if (spec.substitute !== undefined && n.substitute !== spec.substitute) { said('what makes it up if missed'); n.substitute = spec.substitute; }
  // Q112: what it does, its rank, its check words, its own word
  _ppSetStepFacts(n, { need: spec.need, act: spec.act, check: spec.check, noun: spec.noun }).forEach(said);
  // Q114: a count rule ("at least 2 of 3"); null takes it back
  if (spec.pass !== undefined) {
    var pr1 = spec.pass === null ? null : normalizePassRule(spec.pass);
    if (JSON.stringify(n.pass || null) !== JSON.stringify(pr1 || null)) { said(pr1 ? 'at least ' + pr1.atLeast : 'all of its parts'); if (pr1) n.pass = pr1; else delete n.pass; }
  }
  if (spec.after !== undefined) {
    // names resolved once the whole answer is built (_ppResolveAfter); kept as the words until then
    n.afterNames = spec.after;
  }
  if (spec.session !== undefined) _ppSetSession(n, spec.session, spec.sessionFrom, how);
  if (spec.opens !== undefined) {
    if (spec.opens === null || spec.opens === '') { if (n.opensAt) { said('opens: none'); delete n.opensAt; delete n.opensFrom; } }
    else {
      var om = _ppAiDate(spec.opens);
      if (om === null) how.notes.push(n.name + ': opens "' + String(spec.opens).slice(0, 30) + '" is not a date (YYYY-MM-DD HH:MM): left out');
      else if (!_ppSameMinute(om, n.opensAt)) {
        var op = by === 'user' ? null : _ppWordsProblem(om, spec.opensFrom);
        if (op) how.kept.push({ id: n.id, name: n.name, field: 'opensAt', keptMs: n.opensAt || null, keptFrom: n.opensAt ? 'ai' : null, aiMs: om, reason: 'unquoted', problem: op });
        else { said('opens ' + _ppDayWords(om)); n.opensAt = om; n.opensFrom = by === 'user' ? 'user' : _ppCut(spec.opensFrom, 160); }
      }
    }
  }
  if (spec.registerBy !== undefined && spec.registerBy !== null && n.attempts && n.attempts.length) {
    var tplR = _ppTemplate(n.kind) || {};
    var rm = _ppAiDate(spec.registerBy);
    var la = n.attempts[n.attempts.length - 1];
    if ((tplR.checkpoints || []).indexOf('registered') < 0) how.notes.push(n.name + ': a ' + (tplR.noun || n.kind).toLowerCase() + ' is not registered for: its registration date left out');
    else if (rm === null) how.notes.push(n.name + ': registerBy "' + String(spec.registerBy).slice(0, 30) + '" is not a date: left out');
    else if (!(la.checkpointDue && _ppSameMinute(la.checkpointDue.registered, rm))) {
      var rp = by === 'user' ? null : _ppWordsProblem(rm, spec.registerByFrom);
      if (rp) how.notes.push(n.name + ': registration by ' + _ppDayWords(rm) + ' not used: ' + rp);
      else { la.checkpointDue = la.checkpointDue || {}; la.checkpointDue.registered = rm; said('sign up by ' + _ppDayWords(rm)); }
    }
  }
}

/* A session: a fixed time the item happens (a seminar, a workshop, a lab session, a presentation slot, a meeting). On an
   exam it is the sitting, so it dates the open attempt (the timetable's date wins, Q74). Elsewhere it is the item's own
   { startMs, endMs, endAssumed?, where?, from, source }, on the calendar as an event (calendar_mirror.js, Q96). */
function _ppSetSession(n, s, words, how) {
  var said = function (w) { if (!how.fresh && how.what) how.what.push(w); };
  if (s === null || s === '') { if (n.session) { said('session removed'); delete n.session; } return; }
  var startMs = _ppAiDate(s.start);
  if (startMs === null) { how.notes.push(n.name + ': its session start "' + String(s.start || '').slice(0, 30) + '" is not a date and time (YYYY-MM-DD HH:MM): left out'); return; }
  var endMs = s.end ? _ppAiDate(s.end) : null;
  var endAssumed = false;
  if (endMs === null || !(endMs > startMs) || endMs - startMs > 16 * 3600000) {
    if (s.end) how.notes.push(n.name + ': its session end "' + String(s.end).slice(0, 30) + '" is not a later time that day: shown as one hour');
    else how.notes.push(n.name + ': its session has no end time: shown as one hour until you know');
    endMs = startMs + 3600000; endAssumed = true;
  }
  var where = typeof s.where === 'string' && s.where.trim() ? _ppCut(s.where, 120) : null;
  var tpl = _ppTemplate(n.kind) || {};
  if (tpl.sitting && n.attempts && n.attempts.length) {
    // an exam's session is its sitting: the open attempt's date and end
    var a = n.attempts[n.attempts.length - 1];
    if (a.state !== 'not_started' && a.state !== 'in_progress') { how.notes.push(n.name + ': its sitting is over; the session left out'); return; }
    if (a.date && _PP_KNOWN_DATE[a.dateSource] && !_ppSameMinute(a.date, startMs)) {
      how.kept.push({ id: n.id, name: n.name, field: 'attemptDate', keptMs: a.date, keptFrom: a.dateSource, aiMs: startMs, reason: 'known' });
      return;
    }
    if (_ppSameMinute(a.date, startMs) && (!a.dateEnd || _ppSameMinute(a.dateEnd, endMs) || endAssumed)) { if (where && a.where !== where) { a.where = where; said('room ' + where); } return; }
    var pa = how.by === 'user' ? null : _ppWordsProblem(startMs, words);
    if (pa) { how.kept.push({ id: n.id, name: n.name, field: 'attemptDate', keptMs: a.date || null, keptFrom: a.dateSource || null, aiMs: startMs, reason: 'unquoted', problem: pa }); return; }
    said('sitting ' + _ppDayWords(startMs));
    a.date = startMs; a.dateSource = how.by === 'user' ? 'user' : 'ai'; if (!endAssumed) a.dateEnd = endMs; if (where) a.where = where;
    if (how.by !== 'user') a.dateFrom = _ppCut(words, 160);
    return;
  }
  var cur = n.session || null;
  if (cur && _ppSameMinute(cur.startMs, startMs) && (_ppSameMinute(cur.endMs, endMs) || endAssumed) && (cur.where || null) === (where || cur.where || null)) {
    if (where && cur.where !== where) { cur.where = where; said('where ' + where); }
    return;
  }
  if (cur && cur.source === 'user' && how.by !== 'user' && !_ppSameMinute(cur.startMs, startMs)) {
    how.kept.push({ id: n.id, name: n.name, field: 'session', keptMs: cur.startMs, keptFrom: 'user', aiMs: startMs, aiEndMs: endAssumed ? null : endMs, reason: 'known' });
    return;
  }
  var p = how.by === 'user' ? null : _ppWordsProblem(startMs, words);
  if (p) { how.kept.push({ id: n.id, name: n.name, field: 'session', keptMs: cur ? cur.startMs : null, keptFrom: cur ? cur.source : null, aiMs: startMs, aiEndMs: endAssumed ? null : endMs, reason: 'unquoted', problem: p }); return; }
  said('session ' + _ppDayWords(startMs) + ' ' + new Date(startMs).toTimeString().slice(0, 5) + '-' + new Date(endMs).toTimeString().slice(0, 5));
  n.session = { startMs: startMs, endMs: endMs, source: how.by === 'user' ? 'user' : 'ai' };
  if (endAssumed) n.session.endAssumed = true;
  if (where) n.session.where = where;
  if (how.by !== 'user') n.session.from = _ppCut(words, 160);
}

/* "after" names, resolved once the whole answer is built: an item in the same requirement (the nearest one under the
   course) whose name (or id) is given, else a part elsewhere in the course (a sibling module). One that names nothing is said and left out. Mutates the tree. */
function _ppResolveAfter(top, notes) {
  var reqOf = {};
  var walk = function (x, req) { reqOf[x.id] = req; (x.children || []).forEach(function (c) { walk(c, req || (x.kind === 'course' ? c : req)); }); };
  if (top.kind === 'course') (top.children || []).forEach(function (c) { walk(c, c); });
  else walk(top, top);
  var norm = function (s) { return String(s).toLowerCase().replace(/\s+/g, ' ').trim(); };
  _ppEach(top, function (n) {
    if (!n.afterNames) return;
    var req = reqOf[n.id] || top;
    var ids = [];
    n.afterNames.forEach(function (nm) {
      var hit = null;
      _ppEach(req, function (c) { if (!hit && c.id !== n.id && (c.id === nm || norm(c.name) === norm(nm))) hit = c; });
      if (!hit) _ppEach(req, function (c) { if (!hit && c.id !== n.id && norm(c.name).indexOf(norm(nm)) >= 0 && norm(nm).length >= 4) hit = c; });
      // not in its own requirement: a sibling part of the course is a valid thing to come after (a plan's modules are
      // each a part of their own, in order); an exact name or id first, the course-wide substring only as a last resort
      if (!hit && req !== top) {
        _ppEach(top, function (c) { if (!hit && c.id !== n.id && (c.id === nm || norm(c.name) === norm(nm))) hit = c; });
        if (!hit) _ppEach(top, function (c) { if (!hit && c.id !== n.id && norm(c.name).indexOf(norm(nm)) >= 0 && norm(nm).length >= 4) hit = c; });
      }
      if (hit && ids.indexOf(hit.id) < 0) ids.push(hit.id);
      else if (!hit) notes.push(n.name + ': "after ' + nm.slice(0, 60) + '" names nothing in ' + (req.name || 'it') + ': left out');
    });
    delete n.afterNames;
    if (ids.length) n.afterIds = ids; else delete n.afterIds;
  });
}
function _ppEach(n, fn) { fn(n); (n.children || []).forEach(function (c) { _ppEach(c, fn); }); }

/* ─────────────────────────────────────────────────────────────────────────────────────────────────
   PATCHES (§8). The AI's JSON is a patch applied by code, never trusted whole. An answer that is ambiguous is refused
   with every reason listed and the tree comes back unchanged; anything else lands with what was not taken said (Q94).
   ───────────────────────────────────────────────────────────────────────────────────────────────── */

var _PP_PATCH_FORBIDDEN = ['state', 'dueBy', 'dueBySource', 'attempts', 'children', 'passedAt', 'result', 'date'];

/* refine: add children under a parent the AI has not refined before (children the student added by hand do not
   block it: "here is what I think the exam covers" can still become a blueprint beside them). A parent getting
   its first children sets its own estimate aside as `refinedFrom`; from then on its hours are the children's
   sum, so padding does not compound. The course root refines like any node: that is the course overview.
   patch = { type: "passport_refine", parentNodeId, children: [ the one item shape (_ppNormSpec): name, kind?, hours or
             estimate: { hours, source? }, why?, learn?, required?, description?, links?, due?, session?, opens?, after?,
             children? ], source?, parentFacts?: { chances | deadline + deadlineText, source }, level?, unknowns? }
   ONE READER (Q94, Q95): a breakdown is an update of its parent that adds parts, so it is read exactly as an update is
   (applyUpdate): the same item shape (parts of parts, descriptions, links, sessions), the same date rule (a date is used
   only with words that state it; the student's, Canvas's and the timetable's stay: kept), the same notes for what was not
   taken. A part without hours gets the kind's placeholder until it is known. parentFacts' chances are the parent's own
   date and later chances. Refused only when ambiguous: a parent that already has the AI's parts (ask for an update of
   it instead), or a breakdown with no parts.
   Returns { ok, root, errors, addedIds, kept, notes, diff }. */
function applyRefine(root, patch, now) {
  var errors = [];
  if (!patch || patch.type !== 'passport_refine') errors.push('patch.type must be "passport_refine"');
  var parentIn = patch && _ppFind(root, patch.parentNodeId);
  if (!parentIn) errors.push('no node "' + (patch && patch.parentNodeId) + '"');
  else if (parentIn.children.some(function (c) { return c.origin === 'ai' || c.origin === 'ingest'; })) {
    errors.push('"' + parentIn.name + '" already has an AI blueprint (parts from your AI): ask your AI for an update of it instead (Update with AI), which keeps them');
  }
  else if (parentIn.attempts && _ppOwnInternalState(parentIn) === 'passed') errors.push('"' + parentIn.name + '" is already passed');
  var kids = patch && patch.children;
  if (!Array.isArray(kids) || kids.length === 0) errors.push('children must be a non-empty array (the parts it breaks into)');
  if (errors.length) return { ok: false, root: root, errors: errors, addedIds: [] };

  // the parent as it is (its own parts kept, by id), its date from parentFacts, and the new parts after them
  var tree = { id: parentIn.id, name: parentIn.name };
  var pf = patch.parentFacts && typeof patch.parentFacts === 'object' ? patch.parentFacts : null;
  if (pf && Array.isArray(pf.chances) && pf.chances.length) {
    var ch = pf.chances.filter(function (c) { return c && typeof c === 'object'; });
    if (ch.length) {
      tree.due = ch[0].date; tree.dueFrom = ch[0].dateText || ch[0].dateFrom || null;
      if (ch[0].registrationDeadline) { tree.registerBy = ch[0].registrationDeadline; tree.registerByFrom = ch[0].registrationDeadlineText || null; }
      if (ch.length > 1) tree.laterChances = ch.slice(1).map(function (c) { return { label: c.label, date: c.date, dateFrom: c.dateText || c.dateFrom }; });
    }
  } else if (pf && pf.deadline) { tree.due = pf.deadline; tree.dueFrom = pf.deadlineText || null; }
  var fresh = kids.map(function (c) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return c;
    var o = {};
    Object.keys(c).forEach(function (k) { if (k !== 'id') o[k] = c[k]; });   // a breakdown's parts are new by definition
    return o;
  });
  tree.children = (parentIn.children || []).map(updateSnapshot).concat(fresh);
  var u = applyUpdate(root, { type: 'passport_update', nodeId: parentIn.id, tree: tree, level: patch.level, unknowns: patch.unknowns }, now);
  if (!u.ok) return { ok: false, root: root, errors: u.errors, addedIds: [] };
  var out = u.root;
  var added = u.diff.added.map(function (a) { return a.id; });
  var parent = _ppFind(out, parentIn.id);
  if (parent && added.length) parent.breakdownComplete = true;   // a refine is the whole breakdown, by purpose
  // where its parts came from (the text pasted with it), kept short: one copy per part
  if (typeof patch.source === 'string' && patch.source.trim()) added.forEach(function (id) { var x = _ppFind(out, id); if (x) x.source = _ppCut(patch.source, 400); });
  var direct = added.filter(function (id) { var x = _ppFind(out, id); return x && x.parentId === parentIn.id; });
  return { ok: true, root: out, errors: [], addedIds: direct.length ? direct : added, kept: u.kept, notes: u.notes, diff: u.diff };
}

/* A leaf about to get its first child becomes a container: its own estimate is set aside (never kept beside the
   sum) and, if it has no attempts, its own state gives way to the roll-up. A node that already has children is
   left alone. */
function _ppBecomeContainer(parent, now) {
  if (!isLeaf(parent)) return;
  parent.refinedFrom = parent.estimate
    ? { hours: parent.estimate.hours, source: parent.estimate.source, at: _ppToMs(now) }
    : null;
  parent.estimate = null;
  if (!_ppHasAttempts(parent)) parent.state = null;
}

/* ─────────────────────────────────────────────────────────────────────────────────────────────────
   THE STUDENT'S OPERATIONS. Same tree, same node shape, fewer restrictions than the AI's patches: the student
   may add anywhere, enter dates, and record results. Each returns { ok, root, errors, … } and never mutates.
   ───────────────────────────────────────────────────────────────────────────────────────────────── */

function _ppDateField(v, label, errors) {
  if (v === undefined) return undefined;
  if (v === null) return null;
  var ms = _ppToMs(v);
  if (ms === null) errors.push(label + ' is not a date');
  return ms;
}

function _ppBadHours(h) { return typeof h !== 'number' || !(h > 0) || !isFinite(h); }

/* Add a node under any node, at any depth: an exam under a course, a book under the exam, a chapter under the
   book. spec = { name, kind?, estimateHours?, required?, dueBy?, dueAnchor?, attemptDate? }. No estimate → the kind's padded
   placeholder, exactly as at ingestion. Dates are the student's and are kept (source "user"). */
function passportAddNode(root, parentId, spec, now) {
  var t = _ppTables();
  var errors = [];
  var sp = spec || {};
  if (!_ppFind(root, parentId)) errors.push('no node "' + parentId + '"');
  var name = (typeof sp.name === 'string') ? sp.name.trim() : '';
  if (!name) errors.push('name is required');
  var kind = sp.kind || 'part';
  if (!t.kinds[kind] || kind === 'course') errors.push('unknown kind "' + kind + '"');
  if (sp.estimateHours !== undefined && _ppBadHours(sp.estimateHours)) errors.push('estimateHours must be a positive number');
  var due = _ppDateField(sp.dueBy, 'dueBy', errors);
  var attemptDate = _ppDateField(sp.attemptDate, 'attemptDate', errors);
  if (attemptDate != null && !(_ppTemplate(kind) || {}).attempts) errors.push('a "' + kind + '" has no attempts to date');
  var anchorErr = _ppAnchorError(sp.dueAnchor, due);
  if (anchorErr) errors.push(anchorErr);
  if (errors.length) return { ok: false, root: root, errors: errors, id: null };

  var out = _ppClone(root);
  var parent = _ppFind(out, parentId);
  _ppBecomeContainer(parent, now);
  var node = _ppBlankNode(_ppUniqueId(parent.id + '_' + _ppSlug(name), _ppIndexIds(out)), parent.id, name, kind, 'user');
  node.required = sp.required !== false;
  if (sp.estimateHours !== undefined) {
    node.estimate = { hours: sp.estimateHours, source: 'user', confidence: 'stated' };
  } else {
    var e = _ppIngestEstimate({}, kind, 1, null);
    node.estimate = { hours: e.hours, source: e.source, confidence: e.confidence };
  }
  node.aiPolicy = parent.aiPolicy || null;
  if (due != null) { node.dueBy = due; node.dueBySource = 'user'; }
  if (sp.dueAnchor) node.dueAnchor = _ppClone(sp.dueAnchor);
  if (attemptDate != null) { node.attempts[0].date = attemptDate; node.attempts[0].dateSource = 'user'; }
  parent.children.push(node);
  return { ok: true, root: out, errors: [], id: node.id };
}

/* Edit what the student knows better: name, required, a leaf's estimate (a container's is its children's sum),
   dueBy, the latest attempt's date, aiPolicy, per-node policy overrides, and admission (on the course). */
var _PP_EDITABLE = ['name', 'required', 'estimateHours', 'dueBy', 'dueAnchor', 'attemptDate', 'attemptEnd', 'aiPolicy', 'policy', 'enrolled',
  'breakdownComplete', 'sittingMinutes', 'kind', 'unknowns', 'parentId', 'revise', 'attemptMark', 'attemptN', 'useOfficialDate',
  // Q95: what it is, its pages, when it happens, when it can start (the student's word, and "Use it" on what the AI said)
  'description', 'links', 'session', 'opensAt',
  // Q112: what a step does, its rank, the words of its check, a requirement's own word
  'act', 'need', 'check', 'noun',
  // Q113: one of its chain's steps renamed, ranked, given other check words, or turned off: { key, name?, need?, check?, off? }
  'chainStep',
  // Q114: a count rule over its parts, { atLeast: N } (null takes it back)
  'pass'];

/* THE STUDENT'S DATE WINS (Q74, 2026-10-03, the student: "it would be a bug if i do insist on a document or the teacher
   saying it is this day and i say that and the program just overrides my choices from the one from canvas"). A chance
   the timetable or Canvas dated keeps its link (sourceUid) when the student sets another date, and the official date
   is kept beside it as officialDate { source, ms, endMs? }: the syncs record theirs there and never touch the
   student's (passport_state.js), the screens say "Canvas says ...", and useOfficialDate puts the official one back. */
var _PP_OFFICIAL = { canvas: 1, timeedit: 1 };
function _ppKeepOfficial(a) {
  if (!a || !a.date || !_PP_OFFICIAL[a.dateSource]) return;
  a.officialDate = { source: a.dateSource, ms: a.date };
  if (a.dateEnd) a.officialDate.endMs = a.dateEnd;
}

/* A due anchor: { kind: one of PASSPORT_DUE_ANCHORS, label, eventId? }. It rides with a dueBy (the resolved date). */
function _ppAnchorError(a, dueBy) {
  if (a === null || a === undefined) return null;
  var kinds = _ppTables().dueAnchors;
  if (typeof a !== 'object' || kinds.indexOf(a.kind) < 0) return 'dueAnchor.kind must be one of ' + kinds.join(', ');
  if (typeof a.label !== 'string' || !a.label.trim() || a.label.length > 80) return 'dueAnchor.label must be a short text';
  if (a.kind === 'event' && (typeof a.eventId !== 'string' || !a.eventId)) return 'an event anchor needs the eventId';
  if (dueBy == null) return 'a dueAnchor needs its dueBy (the date it resolves to)';
  return null;
}
function passportEditNode(root, nodeId, fields, now) {
  var t = _ppTables();
  var errors = [];
  var f = fields || {};
  var n0 = _ppFind(root, nodeId);
  if (!n0) return { ok: false, root: root, errors: ['no node "' + nodeId + '"'] };
  Object.keys(f).forEach(function (k) { if (_PP_EDITABLE.indexOf(k) < 0) errors.push('"' + k + '" cannot be edited here'); });
  if (f.name !== undefined && (typeof f.name !== 'string' || !f.name.trim())) errors.push('name must be non-empty');
  if (f.estimateHours !== undefined) {
    if (!isLeaf(n0)) errors.push('"' + nodeId + '" has children; its estimate is their sum');
    else if (_ppBadHours(f.estimateHours)) errors.push('estimateHours must be a positive number');
  }
  var due = _ppDateField(f.dueBy, 'dueBy', errors);
  var attemptDate = _ppDateField(f.attemptDate, 'attemptDate', errors);
  var attemptEnd = _ppDateField(f.attemptEnd, 'attemptEnd', errors);
  if ((f.attemptDate !== undefined || f.attemptEnd !== undefined) && !_ppHasAttempts(n0)) errors.push('"' + nodeId + '" has no attempts to date');
  if (f.dueAnchor !== undefined) {
    var anchorErr = _ppAnchorError(f.dueAnchor, due !== undefined ? due : n0.dueBy);
    if (anchorErr) errors.push(anchorErr);
  }
  if (f.aiPolicy != null && t.aiPolicies.indexOf(f.aiPolicy) < 0) errors.push('aiPolicy must be one of ' + t.aiPolicies.join(', '));
  if (f.enrolled !== undefined && n0.kind !== 'course') errors.push('admission belongs to the course');
  if (f.breakdownComplete !== undefined && isLeaf(n0)) errors.push('"' + nodeId + '" has no parts yet to be complete');
  if (f.revise !== undefined && (!isLeaf(n0) || _ppHasAttempts(n0))) errors.push('only a plain part can be marked to revise');
  if (f.attemptMark !== undefined) {
    if (!_ppHasAttempts(n0) || !(n0.attempts || []).length) errors.push('"' + nodeId + '" has no attempts to mark');
    else if (f.attemptMark !== null && (typeof f.attemptMark !== 'string' || f.attemptMark.trim().length > 16)) errors.push('a mark is at most 16 characters (a grade like VG, or 72%)');
    else if (f.attemptN != null && !(n0.attempts || []).some(function (x) { return x.n === Number(f.attemptN); })) errors.push('there is no attempt ' + f.attemptN);
  }
  if (f.kind !== undefined) {
    if (n0.kind === 'course') errors.push('the course itself keeps its kind');
    else if (!t.kinds[f.kind] || f.kind === 'course') errors.push('unknown kind "' + f.kind + '"');
  }
  if (f.unknowns !== undefined && n0.kind !== 'course') errors.push('the open questions belong to the course');
  if (f.parentId !== undefined && f.parentId !== n0.parentId) { var me = _ppMoveError(root, nodeId, f.parentId); if (me) errors.push(me); }
  if (f.sittingMinutes !== undefined && f.sittingMinutes !== null && !(typeof f.sittingMinutes === 'number' && f.sittingMinutes > 0)) errors.push('sittingMinutes must be a positive number');
  if (f.description !== undefined && f.description !== null && typeof f.description !== 'string') errors.push('description is a text');
  var linksIn = null;
  if (f.links !== undefined && f.links !== null) {
    if (!Array.isArray(f.links)) errors.push('links is a list of { label, url }');
    else {
      var lctx = _ppNormCtx();
      linksIn = _ppNormLinks(f.links, 'links', lctx);
      if (lctx.notes.length) errors.push('a link must be an http or https address');
    }
  }
  if (f.session !== undefined && f.session !== null) {
    var fs0 = f.session;
    if (typeof fs0 !== 'object' || !(Number(fs0.startMs) > 0)) errors.push('a session needs its start (startMs)');
    else if (fs0.endMs != null && !(Number(fs0.endMs) > Number(fs0.startMs))) errors.push('a session ends after it starts');
  }
  if (f.opensAt !== undefined && f.opensAt !== null && !(Number(f.opensAt) > 0)) errors.push('opensAt is not a date');
  // Q112: a step's act and rank in the app's words; null takes a stated one back (it is derived again)
  if (f.need !== undefined && f.need !== null && !normalizeNeed(f.need)) errors.push('a rank is one of required, expected, optional');
  if (f.act !== undefined && f.act !== null && !normalizeAct(f.act)) errors.push('what a step does is one of do, attend, confirm, result');
  if ((f.need !== undefined || f.act !== undefined) && n0.kind === 'course') errors.push('the course itself has no rank or act');
  if (f.check !== undefined && f.check !== null && (typeof f.check !== 'string' || f.check.trim().length > 40)) errors.push('the words of a check are a short text (at most 40 characters)');
  if (f.noun !== undefined && f.noun !== null && (typeof f.noun !== 'string' || f.noun.trim().length > 40)) errors.push('a word for what it is is a short text (at most 40 characters)');
  if (f.pass !== undefined && f.pass !== null) {
    var prE = normalizePassRule(f.pass);
    var kidsN = (n0.children || []).length;
    if (!prE) errors.push('a count rule is at least 1 of its parts');
    else if (!kidsN) errors.push('a count rule is over its parts, and it has none yet');
    else if (prE.atLeast > kidsN) errors.push('it has ' + kidsN + ' parts: a count rule asks for at most ' + kidsN);
  }
  if (f.chainStep !== undefined) {
    var cs = f.chainStep, keysAll = ((_ppTemplate(n0.kind) || {}).checkpoints || []).filter(function (k) { return (_ppTables().chainSteps || {})[k]; });
    if (!cs || typeof cs !== 'object' || keysAll.indexOf(cs.key) < 0) errors.push('a chain step is one of ' + (keysAll.join(', ') || '(none: this item has no chain)'));
    else {
      if (cs.name !== undefined && cs.name !== null && (typeof cs.name !== 'string' || !cs.name.trim() || cs.name.trim().length > 60)) errors.push('a step\'s name is a short text');
      if (cs.need !== undefined && cs.need !== null && !normalizeNeed(cs.need)) errors.push('a rank is one of required, expected, optional');
      if (cs.check !== undefined && cs.check !== null && (typeof cs.check !== 'string' || cs.check.trim().length > 40)) errors.push('the words of a check are a short text (at most 40 characters)');
      if (cs.off !== undefined && cs.off !== true && cs.off !== false) errors.push('off is true or false');
    }
  }
  if (errors.length) return { ok: false, root: root, errors: errors };

  var out = _ppClone(root);
  var n = _ppFind(out, nodeId);
  if (f.name !== undefined) n.name = f.name.trim();
  if (f.required !== undefined) n.required = f.required !== false;
  if (f.estimateHours !== undefined) n.estimate = { hours: f.estimateHours, source: 'user', confidence: 'stated' };
  if (due !== undefined) {
    n.dueBy = due; n.dueBySource = due === null ? null : 'user';
    if (f.dueAnchor === undefined) n.dueAnchor = null;   // a new bare date no longer means "before lecture 5"
  }
  if (f.dueAnchor !== undefined) n.dueAnchor = f.dueAnchor ? _ppClone(f.dueAnchor) : null;
  if (attemptEnd !== undefined) {
    if (!n.attempts || !n.attempts.length) n.attempts = [_ppNewAttempt(n.kind, 1)];
    n.attempts[n.attempts.length - 1].dateEnd = attemptEnd;
  }
  if (attemptDate !== undefined) {
    if (!n.attempts || !n.attempts.length) n.attempts = [_ppNewAttempt(n.kind, 1)];
    var a = n.attempts[n.attempts.length - 1];
    // the official date it replaces is kept beside it (Q74); the same date as the official one is simply that one
    if (attemptDate !== null && a.date !== attemptDate) _ppKeepOfficial(a);
    if (a.officialDate && a.officialDate.ms === attemptDate) {
      a.date = attemptDate; a.dateSource = a.officialDate.source; delete a.officialDate;
    } else {
      a.date = attemptDate; a.dateSource = attemptDate === null ? null : 'user';
    }
  }
  if (f.useOfficialDate === true) {
    var ao = n.attempts && n.attempts.length ? n.attempts[n.attempts.length - 1] : null;
    if (ao && ao.officialDate) {
      ao.date = ao.officialDate.ms; ao.dateSource = ao.officialDate.source;
      if (ao.officialDate.endMs) ao.dateEnd = ao.officialDate.endMs;
      delete ao.officialDate;
    }
  }
  if (f.aiPolicy !== undefined) n.aiPolicy = f.aiPolicy;
  if (f.policy !== undefined) n.policy = f.policy ? _ppClone(f.policy) : null;
  if (f.enrolled !== undefined) n.enrollment = f.enrolled ? (n.enrollment || { source: 'user' }) : null;
  if (f.breakdownComplete !== undefined) n.breakdownComplete = f.breakdownComplete === true;
  if (f.revise !== undefined) { if (f.revise === true) n.revise = true; else delete n.revise; }
  if (f.attemptMark !== undefined) {
    var markAt = f.attemptN != null ? n.attempts.filter(function (x) { return x.n === Number(f.attemptN); })[0] : n.attempts[n.attempts.length - 1];
    var markText = f.attemptMark === null ? '' : f.attemptMark.trim();
    if (markText) markAt.mark = markText; else delete markAt.mark;
  }
  if (f.unknowns !== undefined) n.unknowns = _ppUnknowns(f.unknowns);
  if (f.sittingMinutes !== undefined) n.sittingMinutes = f.sittingMinutes;
  if (f.description !== undefined) { var dIn = f.description ? _ppCut(f.description, _PP_DESC_MAX) : ''; if (dIn) n.description = dIn; else delete n.description; }
  if (f.links !== undefined) { if (linksIn && linksIn.length) n.links = linksIn; else delete n.links; }
  if (f.session !== undefined) {
    if (f.session === null) delete n.session;
    else {
      var st = Number(f.session.startMs);
      var en = f.session.endMs != null ? Number(f.session.endMs) : st + 3600000;
      var keepWhere = f.session.where === undefined && n.session && n.session.where ? n.session.where : null;
      var wh = typeof f.session.where === 'string' && f.session.where.trim() ? _ppCut(f.session.where, 120) : keepWhere;
      n.session = { startMs: st, endMs: en, source: 'user' };
      if (f.session.endMs == null) n.session.endAssumed = true;
      if (wh) n.session.where = wh;
    }
  }
  if (f.opensAt !== undefined) { if (f.opensAt === null) { delete n.opensAt; delete n.opensFrom; } else { n.opensAt = Number(f.opensAt); n.opensFrom = 'user'; } }
  _ppSetStepFacts(n, { need: f.need, act: f.act, check: f.check, noun: f.noun });
  if (f.pass !== undefined) { var prS = f.pass === null ? null : normalizePassRule(f.pass); if (prS) n.pass = prS; else delete n.pass; }
  if (f.chainStep !== undefined) {
    var cs1 = f.chainStep, ov = Object.assign({}, (n.chainSteps || {})[cs1.key] || {});
    if (cs1.name !== undefined) { if (cs1.name) ov.name = cs1.name.trim(); else delete ov.name; }
    if (cs1.need !== undefined) { if (cs1.need) ov.need = normalizeNeed(cs1.need); else delete ov.need; }
    if (cs1.check !== undefined) { if (cs1.check) ov.check = cs1.check.trim(); else delete ov.check; }
    if (cs1.off !== undefined) { if (cs1.off) ov.off = true; else delete ov.off; }
    n.chainSteps = Object.assign({}, n.chainSteps || {});
    if (Object.keys(ov).length) n.chainSteps[cs1.key] = ov; else delete n.chainSteps[cs1.key];
    if (!Object.keys(n.chainSteps).length) delete n.chainSteps;
  }
  /* CHANGING WHAT AN ITEM IS (the student's call, always): an exam that is really a seminar, a part that is really a
     lab. To a kind with attempts: its first attempt is scaffolded (and a history kept from before comes back). Away
     from one: the attempts are kept aside as `formerAttempts`, never destroyed, and a passed one leaves it done. */
  if (f.kind !== undefined && f.kind !== n.kind) _ppChangeKind(n, f.kind);
  if (f.parentId !== undefined && f.parentId !== n.parentId) out = _ppMove(out, nodeId, f.parentId, now);
  return { ok: true, root: out, errors: [] };
}

/* CHANGING WHAT AN ITEM IS (the student's call, always): an exam that is really a seminar, a part that is really a
   lab. To a kind with attempts: its first attempt is scaffolded (and a history kept from before comes back). Away
   from one: the attempts are kept aside as `formerAttempts`, never destroyed, and a passed one leaves it done.
   Mutates `n`. */
function _ppChangeKind(n, kind) {
  var toAttempts = !!(_ppTemplate(kind) || {}).attempts;
  if (toAttempts && !n.attempts) {
    n.attempts = (n.formerAttempts && n.formerAttempts.length) ? n.formerAttempts : [_ppNewAttempt(kind, 1)];
    n.formerAttempts = null;
  } else if (!toAttempts && n.attempts) {
    var passed = n.attempts.some(function (a) { return a.state === 'passed'; });
    n.formerAttempts = n.attempts;
    n.attempts = null;
    if (isLeaf(n)) n.state = passed ? 'done' : 'not_started';
  }
  if (toAttempts && n.attempts) {
    // the checkpoint list follows the kind (an exam is sat; a seminar is attended)
    n.attempts.forEach(function (a) {
      var cps = {};
      ((_ppTemplate(kind) || {}).checkpoints || []).forEach(function (c) { cps[c] = a.checkpoints && a.checkpoints[c] != null ? a.checkpoints[c] : null; });
      a.checkpoints = cps;
    });
  }
  // a rough placeholder was the OLD kind's guess (an exam's 50 h on a seminar): it becomes the new kind's
  if (n.estimate && n.estimate.source === 'coarse') n.estimate = _ppIngestEstimate({}, kind, 1, null);
  n.kind = kind;
}

/* Why a node cannot move under `parentId`, or null. Not the course; not under itself or its own parts. */
function _ppMoveError(root, nodeId, parentId) {
  var n = _ppFind(root, nodeId);
  if (!n) return 'no node "' + nodeId + '"';
  if (n.parentId === null) return 'the course itself does not move';
  if (!_ppFind(root, parentId)) return 'no node "' + parentId + '" to move under';
  if (_ppFind(n, parentId)) return '"' + n.name + '" cannot move under itself or one of its own parts';
  return null;
}

/* Move a node (with everything under it) to the end of another parent's parts. The old parent left empty takes back
   its earlier estimate (as a remove does); the new one becomes a container. Returns the new tree (a clone). */
function _ppMove(root, nodeId, parentId, now) {
  var out = _ppClone(root);
  var n = _ppFind(out, nodeId);
  var from = _ppFind(out, n.parentId);
  from.children = from.children.filter(function (c) { return c.id !== nodeId; });
  _ppLeftEmpty(from);
  var to = _ppFind(out, parentId);
  _ppBecomeContainer(to, now);
  n.parentId = parentId;
  to.children.push(n);
  return out;
}

/* A parent whose last part went: its estimate from before the breakdown comes back. */
function _ppLeftEmpty(parent) {
  if (parent.children.length) return;
  parent.estimate = parent.refinedFrom
    ? { hours: parent.refinedFrom.hours, source: parent.refinedFrom.source, confidence: 'restored' }
    : (parent.kind === 'course' ? null : _ppIngestEstimate({}, parent.kind, 1, null));
  parent.refinedFrom = null;
  parent.breakdownComplete = null;
  if (!_ppHasAttempts(parent)) parent.state = 'not_started';
}

/* Remove a node and everything under it (a duplicate, a chapter that is not examined). Not the course itself.
   A parent left with no children takes back the estimate it had before it was broken down. */
function passportRemoveNode(root, nodeId) {
  var n0 = _ppFind(root, nodeId);
  if (!n0) return { ok: false, root: root, errors: ['no node "' + nodeId + '"'] };
  if (n0.parentId === null) return { ok: false, root: root, errors: ['the course itself is not removed here'] };
  var out = _ppClone(root);
  var parent = _ppFind(out, n0.parentId);
  parent.children = parent.children.filter(function (c) { return c.id !== nodeId; });
  _ppLeftEmpty(parent);
  return { ok: true, root: out, errors: [] };
}

/* Record where the student is: one entry point for every node that has a state of its own.
     With attempts: a step of its chain ("registered", "sat", "worked", "submitted"…) or a result ("passed",
       "failed", "komplettering"). A later step implies the earlier ones of the SAME attempt, which are filled in
       rather than asked for: saying "passed" means you registered and sat it. A fail opens the next attempt,
       empty and undated, so the system knows a new date is needed. "deferred" ("I'll take the resit instead",
       e.g. two exams at the same time) closes the sitting WITHOUT implying it was sat, and opens the next attempt
       the same way: the work is unchanged, its deadline becomes the resit's. "missed" (the deadline passed and it
       was not handed in, or the exam was not sat) closes the attempt the same way; work already done ("worked")
       carries into the next attempt, since missing a hand-in does not undo the work.
     A plain leaf: "not_started" | "in_progress" | "blocked" | "done" | "failed".
     The course: "passed" records passedAt (its pass still needs admission, see deriveNode).
   A container without attempts has no state of its own; it rolls up. Admission is passportEditNode's.

   IDEMPOTENT. `attemptN` names the attempt the student was looking at. Sent twice, a step is a no-op the second
   time (`changed: false`): a result already on that attempt is not written again, and a double-tapped "failed"
   does not fail the resit it just opened. A step for an attempt that is no longer the latest is refused. A
   checkpoint or a result time, once written, is never overwritten. */
/* WHAT WAS DONE WHEN AN ATTEMPT CLOSED (Q19, 2026-09-29: "be able to check past work"): the parts ticked at that moment
   and the hours, kept on the attempt. Later ticks do not rewrite it. Every done part, by name: the ids (path-long slugs
   of those same names) only doubled the exam's record (2026-10-16). A record of any size is stored (passport_state.js
   _psStoreNode), so nothing here is cut to fit. */
function _ppSnapshot(node, at) {
  var leaves = [];
  (function walk(x) { (x.children || []).forEach(function (c) { if (c.children && c.children.length) walk(c); else leaves.push(c); }); })(node);
  if (!leaves.length) return null;
  var done = leaves.filter(function (l) { return !_ppHasAttempts(l) && displayState(_ppOwnInternalState(l)) === 'done'; });
  var v = deriveNode(node);
  return { at: at, parts: leaves.length, doneParts: done.length, hours: Math.round(v.hours * 10) / 10, doneHours: Math.round(v.doneHours * 10) / 10,
    done: done.map(function (l) { return { name: l.name }; }) };
}

var _PP_RESULTS = ['passed', 'failed', 'komplettering', 'deferred', 'missed'];
var _PP_NO_RESULT = { deferred: 1, missed: 1 };   // close an attempt without implying it was sat or handed in
var _PP_LEAF_STATES = ['not_started', 'in_progress', 'blocked', 'done', 'failed'];
var _PP_CLOSED_STATES = { passed: 1, failed: 1, komplettering: 1, deferred: 1, missed: 1 };   // a chance that is over
function passportRecordStep(root, nodeId, step, at, attemptN, opts) {
  var n0 = _ppFind(root, nodeId);
  if (!n0) return { ok: false, root: root, errors: ['no node "' + nodeId + '"'] };
  var when = _ppToMs(at);
  var stamp = when !== null ? when : true;
  var out = _ppClone(root);
  var n = _ppFind(out, nodeId);
  var same = function () { return { ok: true, root: root, errors: [], changed: false }; };

  if (n.kind === 'course') {
    if (step !== 'passed') return { ok: false, root: root, errors: ['a course records only "passed"; the rest rolls up'] };
    if (n.passedAt) return same();
    n.passedAt = stamp;
    return { ok: true, root: out, errors: [], changed: true };
  }

  if (_ppHasAttempts(n)) {
    var chain = ((_ppTemplate(n.kind) || {}).checkpoints || []).filter(function (c) { return c !== 'result'; });
    var isResult = _PP_RESULTS.indexOf(step) >= 0;
    /* UNTICKED (Q113): a step of the chain shown in the checklist is cleared like any tick. A result is not: it closes a
       chance (and may have opened the next); the passport's Undo and the attempts sheet take it back. */
    if (opts && opts.clear) {
      if (isResult || step === 'result') return { ok: false, root: root, errors: ['a result is the chance\'s record: take it back with Undo or in its attempts'] };
      if (chain.indexOf(step) < 0) return { ok: false, root: root, errors: ['"' + step + '" is not a step of a ' + n.kind + ': ' + chain.join(', ')] };
      var ac = n.attempts && n.attempts.length ? n.attempts[n.attempts.length - 1] : null;
      if (attemptN != null && ac && attemptN !== ac.n) return { ok: false, root: root, errors: ['attempt ' + attemptN + ' is not the latest (attempt ' + ac.n + ' is); nothing was changed'] };
      if (!ac || !ac.checkpoints || ac.checkpoints[step] == null) return same();
      if (_PP_CLOSED_STATES[ac.state]) return { ok: false, root: root, errors: ['that chance is closed (' + ac.state + '): its steps stay as they were'] };
      ac.checkpoints[step] = null;
      return { ok: true, root: out, errors: [], changed: true };
    }
    var idx = isResult ? chain.length - 1 : chain.indexOf(step);
    if (!isResult && idx < 0) {
      return { ok: false, root: root, errors: ['"' + step + '" is not a step of a ' + n.kind + ': ' + chain.concat(_PP_RESULTS).join(', ')] };
    }
    if (!n.attempts || !n.attempts.length) n.attempts = [_ppNewAttempt(n.kind, 1)];
    var a = n.attempts[n.attempts.length - 1];
    if (attemptN != null && attemptN !== a.n) {
      var named = n.attempts.filter(function (x) { return x.n === attemptN; })[0];
      var already = named && (isResult ? named.state === step : named.checkpoints[step] != null);
      if (already) return same();
      return { ok: false, root: root, errors: ['attempt ' + attemptN + ' is not the latest (attempt ' + a.n + ' is); nothing was changed'] };
    }
    if (isResult ? a.state === step : a.checkpoints[step] != null) return same();
    if (!_PP_NO_RESULT[step]) for (var i = 0; i <= idx; i++) if (a.checkpoints[chain[i]] == null) a.checkpoints[chain[i]] = stamp;
    if (isResult) {
      a.state = step;
      a.closedAt = when !== null ? when : null;
      var snap = _ppSnapshot(n, a.closedAt);
      if (snap) a.snapshot = snap;
      if (!_PP_NO_RESULT[step] && 'result' in a.checkpoints && a.checkpoints.result == null) a.checkpoints.result = stamp;
      /* A FAILED SITTING: what was studied is marked to revise (a hand-in is not: its work is the answer, not knowledge) */
      if (step === 'failed' && (_ppTemplate(n.kind) || {}).sitting) {
        var markRevise = function (x) {
          (x.children || []).forEach(function (c) {
            if (c.children && c.children.length) markRevise(c);
            else if (!_ppHasAttempts(c) && c.state === 'done') c.revise = true;
          });
        };
        markRevise(n);
      }
      if (step === 'failed' || _PP_NO_RESULT[step]) {
        var next = _ppNewAttempt(n.kind, a.n + 1);
        if (step === 'missed' && a.checkpoints.worked != null && 'worked' in next.checkpoints) next.checkpoints.worked = a.checkpoints.worked;
        /* THE NEXT LINK OF THE CHAIN (Q73): a later chance the course page named (a re-submission, a re-exam; laterSittings
           from the page or the AI's quoted answer) is the new chance's date. A re-sitting the TIMETABLE listed counts too
           (S11, 2026-11-11: PRESTANDA's 11 Dec re-exam sat in laterSittings while attempt 2 said "Date needed"; the sync's
           own path, passportLinkExamSitting, dates a waiting attempt only on its next run). It keeps the feed's uid, so
           that path recognises it and keeps it in step when the timetable moves it. */
        var afterMs = Number(a.date) || (when !== null ? when : 0);
        var fromPage = (n.laterSittings || []).filter(function (x) { return x && Number(x.dateMs) > afterMs; })
          .sort(function (x, y) { return x.dateMs - y.dateMs; })[0];
        if (fromPage) {
          next.date = Number(fromPage.dateMs);
          if (/^page:/.test(String(fromPage.uid || ''))) {
            next.dateSource = fromPage.source === 'ai' ? 'ai' : 'slide';
          } else {
            next.dateSource = 'timeedit';
            if (fromPage.uid) next.sourceUid = fromPage.uid;
            if (fromPage.endMs) next.dateEnd = Number(fromPage.endMs);
          }
          if (fromPage.dateText) next.dateFrom = fromPage.dateText;
          n.laterSittings = n.laterSittings.filter(function (x) { return x !== fromPage; });
        }
        n.attempts.push(next);
      }
    } else if (a.state === 'not_started') {
      a.state = 'in_progress';
    }
    return { ok: true, root: out, errors: [], changed: true };
  }

  if (!isLeaf(n)) return { ok: false, root: root, errors: ['"' + nodeId + '" has children; its state is theirs'] };
  if (_PP_LEAF_STATES.indexOf(step) < 0) {
    return { ok: false, root: root, errors: ['"' + step + '" is not a state of a plain task: ' + _PP_LEAF_STATES.join(', ')] };
  }
  if (n.state === step) return same();
  n.state = step;
  if (step !== 'done') delete n.revise;   // un-ticked, it is not "revise" any more
  // a moment ticked is a moment attended; un-ticked, nothing is said about it (Q109: one meaning for every tick)
  if (isMoment(n)) { if (step === 'done') { if (!n.attendance) n.attendance = 'attended'; } else delete n.attendance; }
  return { ok: true, root: out, errors: [], changed: true };
}

/* SKIP THIS CHANCE (Q19, 2026-09-29: "I could choose to skip an attempt and free up space today"): the open attempt is
   closed as "deferred" (chosen, not missed) and the next one opens, dated `toDate` when the student or the calendar
   names one, else undated. The work is unchanged; only its date moves. One step, so one Undo. */
function passportSkipAttempt(root, nodeId, attemptN, toDate, at) {
  var r = passportRecordStep(root, nodeId, 'deferred', at, attemptN);
  if (!r.ok || r.changed === false) return r;
  if (toDate == null) return r;
  var e = passportEditNode(r.root, nodeId, { attemptDate: toDate }, at);
  if (e.ok) e.changed = true;
  return e;
}

/* ─────────────────────────────────────────────────────────────────────────────────────────────────
   EXAM CLASHES. Two sittings (kinds whose template says `sitting`) that overlap by even a minute cannot both be
   taken; the student chooses one and records "deferred" on the other, whose deadline then becomes its resit's.
   Only the latest, still open attempt of each node counts. With both end times known, an overlap is `certain`;
   with an end missing, two sittings on the same calendar day are a POSSIBLE clash (certain: false), never a guess.
   roots: [{ courseId, root }]. Returns [{ a, b, certain }], each side { courseId, nodeId, name, attempt, start, end }.
   ───────────────────────────────────────────────────────────────────────────────────────────────── */
function examClashes(roots) {
  var sittings = [];
  (roots || []).forEach(function (r) { _ppCollectSittings(r.root, r.courseId, sittings); });
  var out = [];
  for (var i = 0; i < sittings.length; i++) {
    for (var j = i + 1; j < sittings.length; j++) {
      var a = sittings[i], b = sittings[j];
      if (a.end !== null && b.end !== null) {
        if (a.start < b.end && b.start < a.end) out.push({ a: a, b: b, certain: true });
      } else if (new Date(a.start).toDateString() === new Date(b.start).toDateString()) {
        out.push({ a: a, b: b, certain: false });
      }
    }
  }
  return out;
}

function _ppCollectSittings(node, courseId, into) {
  if (!node) return;
  var tpl = _ppTemplate(node.kind);
  if (tpl && tpl.sitting && node.attempts && node.attempts.length) {
    var a = node.attempts[node.attempts.length - 1];
    var start = _ppToMs(a.date);
    if (start !== null && (a.state === 'not_started' || a.state === 'in_progress')) {
      var end = _ppToMs(a.dateEnd);
      if (end === null && node.sittingMinutes > 0) end = start + node.sittingMinutes * 60000;   // its stated length
      into.push({ courseId: courseId, nodeId: node.id, name: node.name, attempt: a.n, start: start, end: end });
    }
  }
  (node.children || []).forEach(function (c) { _ppCollectSittings(c, courseId, into); });
}

/* Focused minutes spent on an item (Focus): added to the item, never to its parents (a parent's time is its parts').
   What was really spent is what estimates can later be calibrated from. */
function passportLogFocus(root, nodeId, minutes) {
  if (!(typeof minutes === 'number' && minutes > 0 && minutes < 24 * 60)) return { ok: false, root: root, errors: ['minutes must be between 0 and a day'] };
  if (!_ppFind(root, nodeId)) return { ok: false, root: root, errors: ['no node "' + nodeId + '"'] };
  var out = _ppClone(root);
  var n = _ppFind(out, nodeId);
  n.focusMinutes = Math.round(((n.focusMinutes || 0) + minutes) * 10) / 10;
  return { ok: true, root: out, errors: [], changed: true };
}

/* report: tick existing leaves. It may only touch `state` on a node that exists, is a leaf, and has no attempts
   (pass/fail is the student's). It may not create nodes or ship a percentage.
   patch = { type: "passport_report", reportedAt?, leafUpdates: [{ nodeId, observedState, note? }], confidence? }
   Returns { ok, root, errors }. */
function applyReport(root, patch) {
  var t = _ppTables();
  var errors = [];
  if (!patch || patch.type !== 'passport_report') errors.push('patch.type must be "passport_report"');
  var ups = patch && patch.leafUpdates;
  if (!Array.isArray(ups) || ups.length === 0) errors.push('leafUpdates must be a non-empty array');
  if (errors.length) return { ok: false, root: root, errors: errors };

  var seen = {};
  ups.forEach(function (u, i) {
    var where = 'update ' + i;
    if (!u || typeof u !== 'object') { errors.push(where + ': not an object'); return; }
    var n = _ppFind(root, u.nodeId);
    if (!n) { errors.push(where + ': no node "' + u.nodeId + '"'); return; }
    if (seen[u.nodeId]) errors.push(where + ': "' + u.nodeId + '" appears twice');
    seen[u.nodeId] = true;
    if (!isLeaf(n)) errors.push(where + ': "' + u.nodeId + '" is not a leaf');
    if (_ppHasAttempts(n)) errors.push(where + ': "' + u.nodeId + '" has attempts; its result is the student\'s to set');
    if (t.reportStates.indexOf(u.observedState) < 0) {
      errors.push(where + ': observedState must be one of ' + t.reportStates.join(', '));
    }
  });
  if (errors.length) return { ok: false, root: root, errors: errors };

  var out = _ppClone(root);
  var at = _ppToMs(patch.reportedAt);
  ups.forEach(function (u) {
    var n = _ppFind(out, u.nodeId);
    n.state = u.observedState;
    n.lastReport = { at: at, note: (typeof u.note === 'string') ? u.note : null,
      confidence: patch.confidence || null };
  });
  return { ok: true, root: out, errors: [] };
}

/* ─────────────────────────────────────────────────────────────────────────────────────────────────
   THE AI'S UPDATE OF THE WHOLE STATE (or of one item and everything under it). The student gives their AI the
   passport as it is (updateSnapshot) and says what is wrong or what changed: "the AI Examination is a seminar",
   "chapter 3 has four topics", "represent the exercises per chapter instead", "the workshop is on the 14th, here is the
   page". The AI answers with the SAME tree, corrected, every item in the one item shape (_ppNormSpec):
     patch = { type: "passport_update", nodeId, tree: { id, name, kind?, required?, description?, links?, hours?, hoursFrom?,
               why?, learn?, done?, due?, dueFrom?, session?, sessionFrom?, opens?, opensFrom?, after?, registerBy?,
               registerByFrom?, laterChances?, attempts?, children?: [ … same shape … ] }, level?, unknowns? }
   Reading it: an item WITH the id of one in that part is that item (renamed, retyped, moved, re-estimated); an item
   without an id, or with an id not seen, is new; an item of that part left out is removed. Children follow the
   order given. Whatever the AI leaves unsaid about an item stays as it was.
   What the AI may NOT do, as everywhere: pass or fail anything (attempts and results are the student's, and are kept
   whole on every item that stays), or invent dates: a date is used only with the words that state it (_ppWordsProblem),
   and a date from the student, the timetable or Canvas is kept over the AI's. Both are set aside in `kept`, for the
   preview to say and offer ("Use it").
   REFUSED ONLY WHEN AMBIGUOUS (Q94): a tree that starts at another item, an id listed twice, an id from another part.
   Everything else lands; what was not taken is in `notes` (the chances an AI lists as attempts beyond the item's own are
   its later chances; "done" on an item with parts is its parts'; an unknown kind is a part; an unknown field is left out).
   Returns { ok, root, errors, diff, kept, notes } where diff lists added, removed (with `progress` when something was
   recorded on it), renamed, moved, changed (each with the words of what changed). Nothing is applied on an error.
   ───────────────────────────────────────────────────────────────────────────────────────────────── */
var _PP_UPDATE_FIELDS = _PP_ITEM_FIELDS;
var _PP_FEED_DATES = { timeedit: 1, canvas: 1 };
/* dates the AI never replaces (Q73, Q74): the student's own, and the official ones. Q100 (production, 2026-10-08): a date
   an item took from its task in Work ("task": a Canvas deadline on the calendar, the student's own entry) is one of them;
   it was replaceable, and the AI's 17:00 took Assignment 3's 14:30 from Canvas. Since Q100 the passport's own tasks never
   write their dates back (work_graph step 3b), so a "task" date always came from outside the AI. Kept, and offered. */
var _PP_KNOWN_DATE = { user: 1, timeedit: 1, canvas: 1, task: 1 };
function _ppKnownWords(src) { return src === 'user' ? 'your date' : src === 'canvas' ? 'Canvas' : src === 'task' ? 'the date in Work' : 'the timetable'; }

/* A moment as the snapshot gives it: "YYYY-MM-DD HH:MM". */
function _ppFmtMinute(ms) {
  var d = new Date(ms), p = function (x) { return (x < 10 ? '0' : '') + x; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/* The part of the tree an AI is given to update: what it may change, and ids to keep. Every fact an item keeps is given
   back, so an answer that echoes the snapshot changes nothing, and one that leaves a fact out keeps it. */
function updateSnapshot(node) {
  var o = { id: node.id, name: node.name, kind: node.kind };
  if (isLeaf(node)) {
    if (node.estimate && typeof node.estimate.hours === 'number') {
      o.hours = Math.round(node.estimate.hours * 10) / 10;
      o.hoursFrom = node.estimate.source === 'coarse' || node.estimate.source === 'hpNominal' ? 'placeholder' : node.estimate.source;
    }
    if (!node.attempts) o.done = node.state === 'done';
  }
  if (node.required === false) o.required = false;
  // Q111: a moment you must attend, and what makes it up (the app's updateSnapshotOf mirrors this)
  if (node.mandatory === true || node.mandatory === false) o.mandatory = node.mandatory;
  if (node.substitute) o.substitute = node.substitute;
  // Q112: what was said about what it does, its rank, its check words, its own word (what is derived is not echoed:
  // an AI repeating it back would turn a derived rank into a stated one)
  if (node.act) o.act = node.act;
  if (node.need) o.need = node.need;
  if (node.check) o.check = node.check;
  if (node.noun) o.noun = node.noun;
  if (countRuleOf(node)) o.pass = { atLeast: countRuleOf(node).atLeast };
  // Q95: what it is and where its pages are
  if (node.description) o.description = node.description;
  if (node.ref) o.ref = node.ref;
  if (node.progressBy === 'harness') o.progressBy = 'harness';
  if (typeof node.fraction === 'number' && isLeaf(node)) o.fraction = node.fraction;
  if (node.links && node.links.length) o.links = node.links.map(function (l) { return { label: l.label, url: l.url }; });
  var a = node.attempts && node.attempts.length ? node.attempts[node.attempts.length - 1] : null;
  var due = a ? a.date : (node.dueBySource && node.dueBySource !== 'implied' ? node.dueBy : null);
  if (due) {
    o.due = _ppFmtMinute(due);
    o.dueFrom = (a ? a.dateSource : node.dueBySource) || 'known';
  }
  // Q95: when it happens, when it can start, what it comes after
  if (node.session && node.session.startMs) {
    o.session = { start: _ppFmtMinute(node.session.startMs), end: _ppFmtMinute(node.session.endMs) };
    if (node.session.where) o.session.where = node.session.where;
    o.sessionFrom = node.session.source === 'user' ? 'user' : (node.session.from || 'known');
  }
  if (node.opensAt) { o.opens = _ppFmtMinute(node.opensAt); o.opensFrom = node.opensFrom || 'known'; }
  if (node.afterIds && node.afterIds.length) o.after = node.afterIds.slice();
  if (a && a.checkpointDue && a.checkpointDue.registered) { o.registerBy = _ppFmtMinute(a.checkpointDue.registered); o.registerByFrom = 'known'; }
  if (a) o.attempt = { n: a.n, state: a.state, steps: Object.keys(a.checkpoints || {}).filter(function (k) { return a.checkpoints[k] != null; }) };
  if (node.attempts && node.attempts.length) o.attempts = node.attempts.map(_ppSnapAttempt);
  // Q73: the reason for its hours, a part to learn first, and the later chances the page named
  if (isLeaf(node) && node.estimate && typeof node.estimate.why === 'string' && node.estimate.why) o.why = node.estimate.why;
  if (node.learn === true) o.learn = true;
  var lcs = (node.laterSittings || []).filter(function (x) { return x && /^page:/.test(String(x.uid || '')); });
  if (lcs.length) o.laterChances = lcs.map(function (x) {
    return { label: String(x.title || ''), date: _ppFmtMinute(x.dateMs), dateFrom: x.dateText || x.source || 'known' };
  });
  if (node.children && node.children.length) o.children = node.children.map(updateSnapshot);
  return o;
}

/* Every chance, so the AI sees how many there are and when each is (date/dateFrom are the only fields it may change). */
function _ppSnapAttempt(a) {
  var r = { n: a.n, state: a.state };
  if (a.date) { r.date = _ppFmtMinute(a.date); r.dateFrom = a.dateSource || 'known'; }
  if (a.mark) r.mark = a.mark;
  return r;
}

function _ppUpdateDate(v, errors, where) {
  var ms = _ppAiDate(v);
  if (ms === null) errors.push(where + ': due "' + v + '" must be YYYY-MM-DD or YYYY-MM-DD HH:MM');
  return ms;
}

/* The snapshot gives dates to the minute, so a date echoed back unchanged must compare equal to the minute. */
function _ppSameMinute(a, b) { return a != null && b != null && Math.floor(a / 60000) === Math.floor(b / 60000); }

function _ppHasProgress(n) {
  var any = false;
  var walk = function (x) {
    if (x.state === 'done' || x.state === 'in_progress' || x.passedAt || (x.focusMinutes || 0) > 0) any = true;
    (x.attempts || []).forEach(function (a) {
      if (a.state !== 'not_started') any = true;
      Object.keys(a.checkpoints || {}).forEach(function (k) { if (a.checkpoints[k] != null) any = true; });
    });
    (x.children || []).forEach(walk);
  };
  walk(n);
  return any;
}

/* The words a later chance gets when the AI gave none: an exam's is a re-exam, a hand-in's a re-submission. */
function _ppLaterLabel(kind, k) {
  var base = (_ppTemplate(kind) || {}).sitting || kind === 'home_exam' ? 'Re-exam' : 'Re-submission';
  return k > 0 ? base + ' ' + (k + 1) : base;
}

function applyUpdate(root, patch, now) {
  var errors = [];
  if (!patch || patch.type !== 'passport_update') return { ok: false, root: root, errors: ['patch.type must be "passport_update"'], diff: null };
  var target = _ppFind(root, patch.nodeId || root.id);
  if (!target) return { ok: false, root: root, errors: ['no node "' + patch.nodeId + '"'], diff: null };
  var raw = patch.tree;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, root: root, errors: ['tree must be one object: the item and its parts'], diff: null };
  var ctx = _ppNormCtx();
  var tree = _ppNormSpec(raw, (typeof raw.name === 'string' && raw.name.trim()) || target.name, ctx, 0);
  var notes = ctx.notes;
  // the item that was given: its id may be left out (the answer is about it), never another one
  if (tree.id == null || tree.id === '') tree.id = target.id;
  tree.id = String(tree.id);
  if (tree.id !== target.id) errors.push('the tree must start at "' + target.id + '" (the item that was given), not "' + tree.id + '"');

  var inPart = _ppIndexIds(target);          // ids the AI may keep, move or drop
  var elsewhere = {};
  Object.keys(_ppIndexIds(root)).forEach(function (id) { if (!inPart[id]) elsewhere[id] = true; });
  var seen = {};
  var check = function (spec, where, isTop) {
    if (spec.id != null) {
      spec.id = String(spec.id);
      if (elsewhere[spec.id]) errors.push(where + ': "' + spec.id + '" belongs to another part of the passport; update that part instead');
      if (seen[spec.id]) errors.push(where + ': "' + spec.id + '" is listed twice');
      seen[spec.id] = true;
    }
    var old = spec.id != null && inPart[spec.id] ? _ppFind(target, spec.id) : null;
    if (!spec.name && old) spec.name = old.name;
    if (spec.kind === 'course' && !(isTop && target.kind === 'course')) { notes.push(where + ': only the course itself is a course: its kind left as it was'); delete spec.kind; }
    if (isTop && target.kind === 'course' && spec.kind !== undefined && spec.kind !== 'course') { notes.push('The course keeps its kind'); delete spec.kind; }
    if (Array.isArray(spec.children)) {
      spec.children = spec.children.filter(function (c, i) {
        var keep = !!c.name || (c.id != null && !!inPart[String(c.id)]);
        if (!keep) notes.push(where + ' › part ' + (i + 1) + ': an item without a name, left out');
        return keep;
      });
      spec.children.forEach(function (c) { check(c, where + ' › ' + (c.name || c.id), false); });
    }
  };
  check(tree, tree.name || target.name, true);
  if (!tree.name) tree.name = target.name;
  if (errors.length) return { ok: false, root: root, errors: errors, diff: null };

  var out = _ppClone(root);
  var oldPart = _ppFind(out, target.id);
  var oldIndex = {};
  var parentOf = {};
  var index = function (n) { oldIndex[n.id] = n; (n.children || []).forEach(function (c) { parentOf[c.id] = n.id; index(c); }); };
  index(oldPart);
  var taken = _ppIndexIds(out);
  var diff = { added: [], removed: [], renamed: [], moved: [], changed: [] };
  var kept = [];
  var nameOf = function (id) { return oldIndex[id] ? oldIndex[id].name : id; };
  var builtName = {};

  /* A DATE FOR AN ITEM (its open chance's, or its due date): the one rule. An echo changes nothing; a chance that is
     over keeps its date; a known date (the student's, Canvas's, the timetable's) stays and the AI's is offered (kept,
     known); a date whose words do not state it is offered and not used (kept, unquoted). */
  var setDue = function (n, ms, words, what, fresh, attemptN) {
    var latest = n.attempts && n.attempts.length ? n.attempts[n.attempts.length - 1] : null;
    var la = latest ? (attemptN != null ? n.attempts.filter(function (x) { return x.n === attemptN; })[0] : latest) : null;
    var field = latest ? 'attemptDate' : 'dueBy';
    var curMs = la ? la.date : (n.dueBySource === 'implied' ? null : n.dueBy);
    var curSrc = la ? la.dateSource : n.dueBySource;
    var which = la && la !== latest ? 'attempt ' + la.n + ': ' : '';
    if (_ppSameMinute(curMs, ms)) return;
    if (la && la.state !== 'not_started' && la.state !== 'in_progress') { notes.push(n.name + ': ' + (la !== latest ? 'attempt ' + la.n : 'its latest chance') + ' is over; its date stays'); return; }
    if (curMs && _PP_KNOWN_DATE[curSrc]) {
      kept.push({ id: n.id, name: n.name, field: field, attempt: la ? la.n : null, keptMs: curMs, keptFrom: curSrc, aiMs: ms, reason: 'known' });
      what.push(which + 'kept ' + new Date(curMs).toDateString().slice(4, 10) + ' (' + _ppKnownWords(curSrc) + '); your AI said ' + new Date(ms).toDateString().slice(4, 10));
      return;
    }
    var prob = _ppWordsProblem(ms, words);
    if (prob) { kept.push({ id: n.id, name: n.name, field: field, attempt: la ? la.n : null, keptMs: curMs || null, keptFrom: curSrc || null, aiMs: ms, reason: 'unquoted', problem: prob }); return; }
    var from = _ppCut(words, 120);
    if (la) {
      // a date set through the list of chances names its chance; the item's own "due" is its date
      if (!fresh) what.push((attemptN != null ? 'attempt ' + la.n + ' ' : '') + 'date ' + (la.date ? new Date(la.date).toDateString().slice(4, 10) : 'none') + ' → ' + _ppFmtMinute(ms));
      la.date = ms; la.dateSource = 'ai'; la.dateFrom = from;
    } else {
      if (!fresh) what.push('due ' + _ppFmtMinute(ms));
      n.dueBy = ms; n.dueBySource = 'ai'; n.dueFrom = from; n.dueAnchor = null;
    }
  };

  var build = function (spec, parentId, path) {
    var name = spec.name;
    var existing = spec.id != null && oldIndex[spec.id] ? oldIndex[spec.id] : null;
    var n, what = [];
    if (existing) {
      n = existing;
      if (n.name !== name) { diff.renamed.push({ id: n.id, from: n.name, to: name }); n.name = name; }
      if (parentId !== null && n.id !== target.id && parentOf[n.id] !== parentId) diff.moved.push({ id: n.id, name: name, from: nameOf(parentOf[n.id]), to: builtName[parentId] || nameOf(parentId) });
    } else {
      var kind0 = spec.kind || 'part';
      n = _ppBlankNode(_ppUniqueId(parentId + '_' + _ppSlug(name), taken), parentId, name, kind0, 'ai');
      var e0 = _ppIngestEstimate({}, kind0, 1, null);
      n.estimate = { hours: e0.hours, source: e0.source, confidence: e0.confidence };
      diff.added.push({ id: n.id, name: name, path: path.join(' › ') });
    }
    var fresh = !existing;
    builtName[n.id] = name;
    var wasLeaf = isLeaf(n);
    var wasDone = wasLeaf && !n.attempts && n.state === 'done';
    var here = n.kind === 'course' ? path : path.concat([name]);   // where its parts sit, course left out
    if (parentId !== null) n.parentId = parentId;
    if (spec.kind !== undefined && spec.kind !== n.kind && n.kind !== 'course') {
      if (!fresh) what.push('type ' + n.kind.replace('_', ' ') + ' → ' + spec.kind.replace('_', ' '));
      _ppChangeKind(n, spec.kind);
    }
    if (spec.required !== undefined && (n.required !== false) !== (spec.required !== false)) {
      n.required = spec.required !== false;
      if (!fresh) what.push(n.required ? 'required' : 'optional');
    }
    // children, in the order given
    var specKids = Array.isArray(spec.children) ? spec.children : null;
    if (specKids) {
      /* A DONE PART BROKEN DOWN KEEPS ITS PROGRESS (Q94): a part the student ticked, which the AI splits into parts none of
         which says whether it is done, is done in those parts (the tick is not lost to a breakdown) */
      if (wasDone && !fresh && specKids.length) {
        var anySays = false;
        var look = function (c) { if (c.done !== undefined) anySays = true; (c.children || []).forEach(look); };
        specKids.forEach(look);
        if (!anySays) {
          var tickAll = function (c) { if (c.children && c.children.length) c.children.forEach(tickAll); else c.done = true; };
          specKids.forEach(tickAll);
          notes.push(name + ': it was done, so its new parts are done');
        }
      }
      var oldIds = (n.children || []).map(function (c) { return c.id; }).sort().join('|');
      var kids = specKids.map(function (c) { return build(c, n.id, here); });
      if (kids.length && wasLeaf && !fresh) { n.children = []; _ppBecomeContainer(n, now); }
      n.children = kids;
      // parts added or dropped: the AI listed the whole of it (an echo of the same parts says nothing new)
      if (kids.length && kids.map(function (c) { return c.id; }).sort().join('|') !== oldIds) n.breakdownComplete = true;
    } else if (fresh) {
      n.children = [];
    } else {
      // the AI said nothing about its parts: they stay as they are
      n.children = (n.children || []).map(function (c) { return build(_ppNormSpec(updateSnapshot(c), c.name, _ppNormCtx(), 1), n.id, here); });
    }
    if (!n.children.length && !wasLeaf) _ppLeftEmpty(n);
    // a leaf's own facts
    if (!n.children.length) {
      if (spec.hours != null && spec.hoursFrom !== 'placeholder' && spec.hoursFrom !== 'user' && _ppIsSittingLength(n, spec.hours)) {
        // an exam's sitting length offered as its study hours (see _ppIsSittingLength): said, not taken
        what.push(spec.hours + ' h is how long the sitting lasts, not study time: estimate kept');
      } else if (spec.hours != null && spec.hoursFrom !== 'placeholder') {
        var src = spec.hoursFrom === 'user' || spec.hoursFrom === 'lecturer' || spec.hoursFrom === 'harness' ? spec.hoursFrom : 'ai';
        var before = n.estimate && typeof n.estimate.hours === 'number' ? n.estimate.hours : null;
        if (before === null || Math.abs(before - spec.hours) > 0.05 || (n.estimate.source !== src && !(src === 'ai' && n.estimate.source !== 'coarse'))) {
          if (!fresh && before !== null && Math.abs(before - spec.hours) > 0.05) what.push(Math.round(before * 10) / 10 + ' h → ' + spec.hours + ' h');
          n.estimate = { hours: spec.hours, source: src, confidence: src === 'ai' ? 'low' : 'stated' };
        }
      }
      if (spec.done !== undefined && !n.attempts) {
        var nowDone = n.state === 'done';
        if (spec.done !== nowDone) { n.state = spec.done ? 'done' : 'not_started'; if (!fresh) what.push(spec.done ? 'done' : 'not done'); else if (spec.done) n.state = 'done'; }
      } else if (spec.done === true && n.attempts && !fresh) {
        notes.push(name + ': handing in or passing is yours to record in the app; "done" was not used');
      }
    }
    // its reason and whether it is something to learn first (Q73)
    if (typeof spec.why === 'string' && spec.why.trim() && n.estimate && !n.children.length) n.estimate.why = spec.why.trim().slice(0, 200);
    if (spec.learn === true) n.learn = true; else if (spec.learn === false) delete n.learn;
    /* ITS LATER CHANCES: the ones the answer names (laterChances), and the chances it lists as attempts beyond the item's
       own (Q94, the answer from use: the re-submissions were attempts 2 and 3, refused as "there is no attempt 2"). A
       chance is OPENED by a result (passportRecordStep), never by an answer; until then a later chance is a date kept on
       the item (laterSittings, uid page:), and the next chance takes it when this one closes. */
    var givenLater = Array.isArray(spec.laterChances) ? spec.laterChances : null;
    var beyond = [];
    if (Array.isArray(spec.attempts) && n.attempts) {
      var haveN = {};
      n.attempts.forEach(function (x) { haveN[x.n] = true; });
      spec.attempts.forEach(function (sa) {
        if (!sa || typeof sa !== 'object' || haveN[Number(sa.n)]) return;
        var d0 = sa.date || sa.due || null;
        if (!d0) return;   // a chance with no date adds nothing
        beyond.push({ label: sa.label || null, date: d0, dateFrom: sa.dateFrom || sa.dateText || sa.quote || null });
      });
    }
    if (givenLater || beyond.length) {
      if (!n.attempts) {
        notes.push(name + ': a ' + ((_ppTemplate(n.kind) || {}).noun || n.kind).toLowerCase() + ' has one date: its later chances were left out');
      } else {
        var cands = (givenLater || []).concat(beyond);
        var lcsNew = [];
        var pageHad = (n.laterSittings || []).filter(function (x) { return x && /^page:/.test(String(x.uid || '')); });
        cands.forEach(function (lc) {
          var lms = _ppAiDate(lc.date);
          if (lms === null) { notes.push(name + ': a later chance "' + String(lc.date).slice(0, 30) + '" is not a date: left out'); return; }
          if (lcsNew.some(function (x) { return _ppSameMinute(x.dateMs, lms); })) return;
          // one the item already has (an echo of the snapshot) stays as it was, its words included
          var had = pageHad.filter(function (x) { return _ppSameMinute(x.dateMs, lms); })[0];
          if (had) { lcsNew.push({ dateMs: had.dateMs, endMs: had.endMs || null, title: had.title || null, source: had.source || 'ai', dateText: had.dateText || null }); return; }
          var lp = _ppWordsProblem(lms, lc.dateFrom);
          if (lp) { notes.push(name + ': its later chance on ' + _ppDayWords(lms) + ' was not used: ' + lp); return; }
          lcsNew.push({ dateMs: lms, endMs: null, title: typeof lc.label === 'string' && lc.label.trim() ? lc.label.trim().slice(0, 40) : null, source: 'ai', dateText: String(lc.dateFrom).trim().slice(0, 120) });
        });
        lcsNew.sort(function (x, y) { return x.dateMs - y.dateMs; });
        lcsNew.forEach(function (x, k) { x.uid = 'page:' + n.id + ':' + (k + 2); if (!x.title) x.title = _ppLaterLabel(n.kind, k); });
        var keepTe = (n.laterSittings || []).filter(function (x) { return x && !/^page:/.test(String(x.uid || '')); });
        var pageNow = (n.laterSittings || []).filter(function (x) { return x && /^page:/.test(String(x.uid || '')); });
        // an answer that names fewer than the item keeps the ones it did not mention only when it gave no laterChances list
        var lcs = givenLater ? lcsNew : pageNow.filter(function (x) { return !lcsNew.some(function (y) { return _ppSameMinute(x.dateMs, y.dateMs); }); }).concat(lcsNew)
          .sort(function (x, y) { return x.dateMs - y.dateMs; });
        var beforeL = JSON.stringify(pageNow.map(function (x) { return Math.floor(x.dateMs / 60000); }));
        if (beforeL !== JSON.stringify(lcs.map(function (x) { return Math.floor(x.dateMs / 60000); }))) {
          n.laterSittings = keepTe.concat(lcs);
          if (!n.laterSittings.length) delete n.laterSittings;
          if (!fresh) what.push('later chances: ' + (lcs.length ? lcs.map(function (x) { return x.title + ' ' + new Date(x.dateMs).toDateString().slice(4, 10); }).join(', ') : 'none'));
        }
      }
    }
    // its own date
    if (spec.due != null && spec.due !== '' && !(typeof spec.dueFrom === 'string' && _PP_FEED_DATES[spec.dueFrom])) {
      var ms = _ppAiDate(spec.due);
      if (ms === null) notes.push(name + ': due "' + String(spec.due).slice(0, 30) + '" is not a date (YYYY-MM-DD HH:MM): left out');
      else setDue(n, ms, spec.dueFrom, what, fresh, null);
    }
    // the dates of its own chances, as given: only open ones change
    if (Array.isArray(spec.attempts) && n.attempts) spec.attempts.forEach(function (sa) {
      if (!sa || typeof sa !== 'object' || sa.date == null) return;
      var a = n.attempts.filter(function (x) { return x.n === Number(sa.n); })[0];
      if (!a) return;   // beyond the item's own: a later chance (above)
      if (typeof sa.dateFrom === 'string' && _PP_FEED_DATES[sa.dateFrom]) return;
      var ms2 = _ppAiDate(sa.date);
      if (ms2 === null) { notes.push(name + ': attempt ' + a.n + ' date "' + String(sa.date).slice(0, 30) + '" is not a date: left out'); return; }
      setDue(n, ms2, sa.dateFrom, what, fresh, a.n);
    });
    // Q95: what it is, its links, when it happens, when it opens, what it comes after, when to sign up
    _ppSetFacts(n, spec, { by: 'ai', fresh: fresh, now: now, kept: kept, notes: notes, what: what });
    if (what.length) diff.changed.push({ id: n.id, name: name, what: what });
    return n;
  };
  var top = build(tree, oldPart.parentId === undefined ? null : oldPart.parentId, []);
  if (target.parentId === null || target.parentId === undefined) out = top;
  else {
    var parent = _ppFind(out, target.parentId);
    parent.children = parent.children.map(function (c) { return c.id === target.id ? top : c; });
  }
  _ppResolveAfter(out, notes);
  var keptIds = _ppIndexIds(top);
  Object.keys(oldIndex).forEach(function (id) {
    if (keptIds[id]) return;
    // report the highest removed item only (its parts go with it)
    if (parentOf[id] && !keptIds[parentOf[id]] && oldIndex[parentOf[id]]) return;
    diff.removed.push({ id: id, name: oldIndex[id].name, progress: _ppHasProgress(oldIndex[id]) });
  });
  // an "after" that pointed at a removed item goes with it
  _ppEach(out, function (x) { if (x.afterIds) { x.afterIds = x.afterIds.filter(function (id) { return !!_ppFind(out, id); }); if (!x.afterIds.length) delete x.afterIds; } });
  diff.moved = diff.moved.filter(function (m) { return !diff.removed.some(function (r) { return r.id === m.id; }); });
  diff.count = diff.added.length + diff.removed.length + diff.renamed.length + diff.moved.length + diff.changed.length;
  var lvU = _ppLevel(patch.level);
  if (lvU.length) { out.levelNotes = mergeLevelNotes(out.levelNotes, lvU); diff.count++; }
  if (patch.unknowns !== undefined && out.kind === 'course') {
    var unk = _ppUnknowns(patch.unknowns);
    if (target.kind === 'course') out.unknowns = unk;
    else {
      // one item's open questions replace that item's, never the rest of the course's
      var mine = function (u) { return u.item && (u.item === target.name || u.item === top.name); };
      out.unknowns = (out.unknowns || []).filter(function (u) { return !mine(u); }).concat(unk.map(function (u) { return { item: u.item || top.name, question: u.question }; })).slice(0, 30);
    }
  }
  return { ok: true, root: out, errors: [], diff: diff, kept: kept, notes: _ppCtxNotes(ctx) };
}

/* ─────────────────────────────────────────────────────────────────────────────────────────────────
   WHICH PASSPORT ITEM A DEADLINE FROM ELSEWHERE IS FOR (Canvas). The item's name, word by word, must appear in the
   deadline's title as a run of whole words ("Lab 1" in "Lab 1: Sortering", never in "Lab 10"), with the usual
   Swedish forms folded in (laboration → lab). Only items handed in are candidates (assignments, labs, home exams:
   a sit-down exam is dated by the timetable). The longest name wins ("Lab 1 part 2" over "Lab 1"); a tie between
   different items is no answer. Returns the node id or null: nothing is guessed.
   ───────────────────────────────────────────────────────────────────────────────────────────────── */
var _PP_WORD_FOLD = { laboration: 'lab', labb: 'lab', labs: 'lab', laborationer: 'lab', inlamning: 'inlamningsuppgift',
  assignment: 'assignment', uppg: 'uppgift' };
function _ppWords(s) {
  return _ppSlug(s).split('_').filter(Boolean).map(function (w) { return _PP_WORD_FOLD[w] || w; });
}
function deadlineMatch(root, title) {
  return _ppNameMatch(root, title, function (n, tpl) { return !!(n.attempts && tpl.attempts && !tpl.sitting); });
}

/* WHICH PASSPORT ITEM A WORK TASK IS (the planner's "Lab 1", "Läs kapitel 3", "Tentamen"). The same whole-word rule,
   over every item not already standing for a task: an exam task only ever an exam, any other task anything but an
   exam. Returns the node id or null. */
function taskMatch(root, title, taskKind, relinkable) {
  var examTask = taskKind === 'exam';
  var accept = function (n, tpl) {
    // a linked item is taken, except one whose link may be replaced (the work graph's own placeholder task, W1)
    if (n.linkedTaskId && !(relinkable && relinkable[n.id])) return false;
    return examTask ? !!tpl.sitting : !tpl.sitting;
  };
  return _ppNameMatch(root, title, accept) || _ppNumberedMatch(root, title, accept);
}

/* SAME KIND OF WORK, SAME NUMBER (W1, 2026-09-27). The whole-word rule needs every word of the item's name in the
   title, so the passport's "Mandatory assignments 2" never met Canvas's "Assignment 2 - Machine Learning" and the two
   stayed separate pieces of work with different hours. Asked only when no whole-word match exists: the item and the
   title must name the same family of work (assignment / uppgift / inlämning; lab / laboration; exam / tentamen) with
   the same number right after it, and exactly one item may fit. A tie is no answer: nothing is guessed. */
/* THE WORDS ARE DATA (2026-09-27): each family's words are the passport kind's own name and its `names`
   (PASSPORT_KIND_TEMPLATES) plus the matching event type's keywords (Settings > Event types, editable, any language):
   the hand-in type's for assignments, the lab type's for labs, the exam type's for exams. Only one-word entries count
   (a title is matched word by word), and a plural ending is allowed. Built once per run. */
var _ppFamilyWords = null;
function _ppWorkFamilies() {
  if (_ppFamilyWords) return _ppFamilyWords;
  var fam = { assignment: { assignment: 1 }, lab: { lab: 1 }, exam: { exam: 1 } };
  var addWord = function (f, k) { var w = _ppWords(k); if (w.length === 1) fam[f][w[0]] = 1; };
  var tplAll = (typeof PASSPORT_KIND_TEMPLATES !== 'undefined') ? PASSPORT_KIND_TEMPLATES : {};
  Object.keys(tplAll).forEach(function (f) {
    if (!fam[f] && !(tplAll[f].names && tplAll[f].names.length)) return;
    fam[f] = fam[f] || {};
    fam[f][f] = 1;
    (tplAll[f].names || []).forEach(function (k) { addWord(f, k); });
  });
  try {
    var types = (typeof getEventTypes === 'function') ? getEventTypes() : null;
    (types ? types.list : []).forEach(function (t) {
      var f = t.isExam ? 'exam' : (t.isHandin || t.id === 'handin') ? 'assignment' : t.id === 'lab' ? 'lab' : null;
      if (!f) return;
      (t.keywords || []).forEach(function (k) { addWord(f, k); });
    });
  } catch (e) { /* the kind names alone still match */ }
  _ppFamilyWords = fam;
  return fam;
}
function _ppFamilyOf(word) {
  var fam = _ppWorkFamilies();
  for (var f in fam) {
    if (fam[f][word]) return f;
    var stem = word.replace(/(er|ar|en|s)$/, '');
    if (stem !== word && fam[f][stem]) return f;
  }
  return null;
}
function _ppNumberedKey(words) {
  for (var i = 0; i < words.length; i++) {
    var fam = _ppFamilyOf(words[i]);
    if (!fam) continue;
    for (var j = i + 1; j <= i + 2 && j < words.length; j++) if (/^\d+$/.test(words[j])) return fam + ':' + String(parseInt(words[j], 10));
  }
  return null;
}
function _ppNumberedMatch(root, title, accept) {
  var want = _ppNumberedKey(_ppWords(title));
  if (!want) return null;
  var hits = [];
  var walk = function (n) {
    var tpl = _ppTemplate(n.kind) || {};
    if (n.kind !== 'course' && n.kind !== 'part' && accept(n, tpl) && _ppNumberedKey(_ppWords(n.name)) === want) hits.push(n.id);
    (n.children || []).forEach(walk);
  };
  walk(root);
  return hits.length === 1 ? hits[0] : null;
}

function _ppNameMatch(root, title, accept) {
  var hay = _ppWords(title);
  var best = null, bestLen = 0, tie = false;
  var walk = function (n) {
    var tpl = _ppTemplate(n.kind) || {};
    if (n.kind !== 'course' && accept(n, tpl)) {
      var w = _ppWords(n.name);
      var hit = false;
      for (var i = 0; w.length && i + w.length <= hay.length && !hit; i++) {
        hit = w.every(function (x, j) { return hay[i + j] === x; });
      }
      if (hit) {
        if (w.length > bestLen) { best = n.id; bestLen = w.length; tie = false; }
        else if (w.length === bestLen && best !== n.id) tie = true;
      }
    }
    (n.children || []).forEach(walk);
  };
  walk(root);
  return tie ? null : best;
}

/* ═══ THE ROUTE: WORK IS DUE AT THE NEXT STATION (Q110) ═══════════════════════════════════════════════════════════
   The student, 2026-10-10: "the assignment in prestanda programming is just a mess". Its parts had no dates of their
   own, so every one inherited the assignment's Oct 30 ("Read referenced articles, due Fri Oct 30") while the course runs
   on stations: the articles are for the kick-off seminar (Oct 13), the hash tables for the workshop (Oct 16), the test
   program for the code review (Oct 20). The order a course lists its parts in is its route. A part with no date of its
   own is due when the next STATION after it on that route begins: a moment at a time (a seminar, a workshop) or a
   hand-in with its own date (an assignment, a lab, a peer review, a quiz...), among the parts beside it. A dated plain
   part (a survey) is not a station: it is work with a date. Never later than what it would inherit; the student's,
   Canvas's and the page's dates are its own and come first. routeStations(root) -> { nodeId: { at, name, kind } }. */
var _PP_HANDIN_KINDS = { assignment: 1, project: 1, lab: 1, quiz: 1, presentation: 1, peer_review: 1, home_exam: 1 };
function _ppStationAt(x) {
  if (x.session && x.session.startMs) return Number(x.session.startMs);
  if (!_PP_HANDIN_KINDS[x.kind]) return null;
  var dl = ownDeadline(x);
  return dl && dl.at != null && !dl.implied ? _ppToMs(dl.at) : null;
}
function routeStations(root) {
  var out = {};
  var byId = {};
  _ppEach(root, function (x) { byId[x.id] = x; });
  /* A list is a route only where it runs forward in time: a station counts for a part only if it begins after the part can
     start (its own "opens", the end of what it comes "after", the station listed before it). Q97's test lists a demo on
     Oct 9 after a workshop on Oct 14: the essay and the reflection listed between them are not due on Oct 9. */
  var startOf = function (n, prevAt) {
    var s = prevAt || 0;
    if (n.opensAt && Number(n.opensAt) > s) s = Number(n.opensAt);
    (n.afterIds || []).forEach(function (aid) {
      var r = byId[aid];
      if (!r) return;
      var g = r.session && r.session.endMs ? Number(r.session.endMs) : (function () { var d = ownDeadline(r); return d && d.at != null && !d.implied ? _ppToMs(d.at) : 0; })();
      if (g > s) s = g;
    });
    return s;
  };
  var walk = function (p) {
    var kids = p.children || [];
    if ((_ppTemplate(p.kind) || {}).sitting) return;   // an exam's chapters have no route: the sitting is the date
    var prevAt = 0;
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i];
      var own = ownDeadline(n);
      if (!(own && own.at != null && !own.implied) && !(own && own.awaitingDate) && p.kind !== 'course') {
        var from = startOf(n, prevAt);
        for (var j = i + 1; j < kids.length; j++) {
          var at = _ppStationAt(kids[j]);
          if (at !== null && at > from) { out[n.id] = { at: at, name: kids[j].name, kind: kids[j].kind }; break; }
        }
      }
      var here = _ppStationAt(n);
      if (here !== null && here > prevAt) prevAt = here;
      walk(n);
    }
  };
  walk(root);
  return out;
}
/* A node's deadline as the plan reads it: its own, else its station, else what it inherits (`inherited`), the earlier of
   station and inherited. `stations` is routeStations(root). */
function routeDeadline(n, inherited, stations) {
  var own = ownDeadline(n);
  if (own && ((own.at != null && !own.implied) || own.awaitingDate)) return own;
  var st = stations && stations[n.id];
  var inh = own || inherited || null;
  if (st && !(inh && inh.at != null && !inh.implied && _ppToMs(inh.at) < st.at)) return { at: st.at, implied: false, station: st.name };
  return inh;
}

/* ═══ MOMENTS: WERE YOU THERE? (Q109) ═════════════════════════════════════════════════════════════════════════════
   The student, 2026-10-10: "these dated events don't make such sense, are they mandatory, should they have a check mark
   for having attended them?". A moment (a seminar, a workshop, a lecture you were told to attend, a meeting: a kind the
   templates call `attended`, or anything with a session) is attended, not studied. Whether it is MANDATORY is a fact
   the course states (the timetable's "[mandatory]", the page's "1 mandatory code review seminar", the AI's
   "mandatory": true); isMandatoryMoment reads them, the student's own answer (mandatory: false) first. */
function isMoment(n) {
  if (!n || (n.children && n.children.length)) return false;
  var tpl = _ppTemplate(n.kind) || {};
  return !!tpl.attended || !!(n.session && n.session.startMs);
}
function isMandatoryMoment(n) {
  if (!n) return false;
  if (n.mandatory === true || n.mandatory === false) return n.mandatory;
  var said = [n.session && n.session.from, n.pageSource, n.source, n.name].filter(Boolean).join(' ');
  return /\[mandatory\]|\bmandatory\b|\bobligatorisk|\bcompulsory\b/i.test(said);
}
/* ...and what its item's description says (Assignment 3: "Participation in both surveys and the workshop is
   mandatory"): a sentence that says mandatory and names this moment, by a word of its own name or, when the item has
   no other moment of that kind, by its kind ("the workshop"). Prestanda's "Mandatory parts: code review seminar, ..."
   names the code review seminar, not the kick-off seminar beside it. */
function mandatoryByItem(root, n) {
  if (!root || !n || !isMoment(n)) return false;
  var tpl = _ppTemplate(n.kind) || {};
  var noun = String(tpl.noun || n.kind || '').toLowerCase();
  var generic = { seminar: 1, workshop: 1, lecture: 1, meeting: 1, session: 1, assignment: 1, attendance: 1, mandatory: 1, introduction: 1 };
  var own = String(n.name || '').toLowerCase().split(/[^a-z0-9åäö]+/).filter(function (w) { return w.length >= 4 && !generic[w] && w !== noun; });
  for (var p = n.parentId ? _ppFind(root, n.parentId) : null; p; p = p.parentId ? _ppFind(root, p.parentId) : null) {
    if (!p.description) continue;
    var sameKind = 0;
    _ppEach(p, function (x) { if (x !== p && isMoment(x) && x.kind === n.kind) sameKind++; });
    var sentences = String(p.description).split(/(?<=[.!?;:])\s+/);
    for (var i = 0; i < sentences.length; i++) {
      var s = sentences[i].toLowerCase();
      if (!/\bmandatory\b|\bobligatorisk|\bcompulsory\b|\brequired\b/.test(s)) continue;
      if (own.some(function (w) { return s.indexOf(w) >= 0; })) return true;
      if (sameKind === 1 && noun && new RegExp('\\b' + noun + 's?\\b').test(s)) return true;
    }
  }
  return false;
}

/* passportAttendance(root, nodeId, answer, opts): what the student says about a moment once it has started.
     attended    it is done (✓);
     missed      not mandatory: settled, nothing owed; mandatory: open, the course's way to make it up is asked;
     substitute  missed and made up: the course's substitute (a written one, usually) becomes a part right after it,
                 with hours (opts.hours, 2 by default) that are planned like any work, and the moment is settled;
     excused     missed, and the course let it go: settled;
     unknown     back to not answered (the Undo of a wrong tap is the passport's own). */
var _PP_ATTENDANCE = { attended: 1, missed: 1, substitute: 1, excused: 1, unknown: 1 };
function passportAttendance(root, nodeId, answer, opts) {
  opts = opts || {};
  if (!_PP_ATTENDANCE[answer]) return { ok: false, root: root, errors: ['"' + answer + '" is not an answer: attended, missed, substitute, excused, unknown'] };
  var n0 = _ppFind(root, nodeId);
  if (!n0) return { ok: false, root: root, errors: ['no node "' + nodeId + '"'] };
  if (!isMoment(n0)) return { ok: false, root: root, errors: ['"' + n0.name + '" is not a moment you attend'] };
  var out = _ppClone(root);
  var n = _ppFind(out, nodeId);
  var mandatory = isMandatoryMoment(n);
  if (answer === 'unknown') {
    if (!n.attendance && n.state === 'not_started') return { ok: true, root: root, errors: [], changed: false };
    delete n.attendance; n.state = 'not_started';
    return { ok: true, root: out, errors: [], changed: true };
  }
  if (answer === 'attended') { n.attendance = 'attended'; n.state = 'done'; return { ok: true, root: out, errors: [], changed: true }; }
  if (answer === 'excused') { n.attendance = 'excused'; n.state = 'done'; return { ok: true, root: out, errors: [], changed: true }; }
  n.attendance = 'missed';
  if (answer === 'missed') { n.state = mandatory ? 'not_started' : 'done'; return { ok: true, root: out, errors: [], changed: true }; }
  // substitute: a part right after it, the moment settled
  var parent = n.parentId ? _ppFind(out, n.parentId) : null;
  if (!parent) return { ok: false, root: root, errors: ['"' + n.name + '" has no item to put its substitute in'] };
  if (n.substituteId && _ppFind(out, n.substituteId)) return { ok: true, root: root, errors: [], changed: false };
  var hours = Number(opts.hours) > 0 ? Number(opts.hours) : 2;
  var what = n.substitute ? String(n.substitute).replace(/\s+for\s+non-attendance.*$/i, '') : 'a substitute';
  var added = passportAddNode(out, parent.id, { name: 'Make up ' + n.name + ': ' + what, kind: 'part', estimateHours: hours }, opts.nowMs);
  if (!added.ok) return { ok: false, root: root, errors: added.errors };
  out = added.root;
  var p2 = _ppFind(out, parent.id), n2 = _ppFind(out, nodeId), sub = _ppFind(out, added.id);
  // right after the moment it makes up, in the route's order
  p2.children = p2.children.filter(function (c) { return c.id !== sub.id; });
  var at = p2.children.map(function (c) { return c.id; }).indexOf(nodeId);
  p2.children.splice(at + 1, 0, sub);
  sub.substituteFor = nodeId;
  if (n2.description) sub.description = 'Instead of attending: ' + what + '.';
  n2.attendance = 'missed'; n2.substituteId = sub.id; n2.state = 'done';
  return { ok: true, root: out, errors: [], changed: true, id: sub.id };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    isMoment: isMoment, isMandatoryMoment: isMandatoryMoment, mandatoryByItem: mandatoryByItem, passportAttendance: passportAttendance,
    routeStations: routeStations, routeDeadline: routeDeadline,
    stepAct: stepAct, needOf: needOf, stepCheck: stepCheck, stepFacts: stepFacts, normalizeNeed: normalizeNeed, normalizeAct: normalizeAct,
    chainKeysOf: chainKeysOf, requirementSteps: requirementSteps, passStateOf: passStateOf, passMap: passMap,
    _ppIsSittingLength: _ppIsSittingLength, _ppSittingFallbackEstimate: _ppSittingFallbackEstimate,
    normalizeIngest: normalizeIngest, deriveNode: deriveNode, displayState: displayState, isLeaf: isLeaf,
    passChain: passChain, nextStep: nextStep, ownDeadline: ownDeadline, requirementIdentity: requirementIdentity, requirementDetailOf: requirementDetailOf, needBy: needBy, shouldRefine: shouldRefine, refineCandidates: refineCandidates,
    applyRefine: applyRefine, applyReport: applyReport, _ppKnob: _ppKnob, parseIngestPayload: parseIngestPayload,
    examClashes: examClashes, passportLogFocus: passportLogFocus,
    passportAddNode: passportAddNode, passportEditNode: passportEditNode, passportRemoveNode: passportRemoveNode,
    passportRecordStep: passportRecordStep, passportSkipAttempt: passportSkipAttempt, deadlineMatch: deadlineMatch, taskMatch: taskMatch,
    applyUpdate: applyUpdate, updateSnapshot: updateSnapshot,
    // Q94, Q95: the one item reader, the one date rule, the kinds an AI names
    _ppNormSpec: _ppNormSpec, _ppNormCtx: _ppNormCtx, _ppWordsProblem: _ppWordsProblem, _ppKindOf: _ppKindOf, _ppStudyHours: _ppStudyHours,
    // Q97: who plans what
    planUnits: planUnits
  };
}
