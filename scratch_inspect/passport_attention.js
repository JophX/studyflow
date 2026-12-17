/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   PASSPORT ATTENTION (Phase 4): what to ask, and when, without nagging. PURE: passports, the student's earlier
   answers and a clock in; signals out. No I/O; passport_state.js stores the answers (ATTN:<key>) and serves it.

   Every question has askAt (when it becomes relevant) and, for some, deadlineAt (when it is too late). With
   slack = askAt − now (rules.js PASSPORT_ATTENTION_DEFAULTS explains the tiers):
     ambient   slack > askWindow        nothing is said; the roadmap shows the row hollow
     queued    0 < slack ≤ askWindow    the "Needs info" inbox, walked by the weekly check-in
     next      slack ≤ 0                eligible for the ONE "What's next?" item, globally
     interrupt irreversible and now ≥ deadlineAt − criticalWindow: the only tier that may notify, capped per day

   Answers (planAnswer):
     later      snoozed, each time twice as long (snoozeBaseDays, doubling, ≤ snoozeMaxDays); NEVER past the time
                the question would move to its next tier, so ignoring something cannot hide a consequence
     dont_know  a real answer: asked again after dontKnowRecheckDays (same cap), and the backoff starts over

   The engine derives signals fresh on every call; only the answers are stored. Keys are stable across calls:
   <COURSE>:<nodeId>:<question>:<attempt>. Pinned by scratch/test_passport_attention.js.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

var _PA_DAY = 24 * 60 * 60 * 1000;

function _paM(name) {
  if (typeof globalThis !== 'undefined' && typeof globalThis[name] === 'function') return globalThis[name];
  return require('./passport_model.js')[name];
}
function _paRules() {
  if (typeof PASSPORT_ATTENTION_DEFAULTS !== 'undefined') return { d: PASSPORT_ATTENTION_DEFAULTS, q: PASSPORT_QUESTIONS, k: PASSPORT_KIND_TEMPLATES };
  var r = require('./rules.js');
  return { d: r.PASSPORT_ATTENTION_DEFAULTS, q: r.PASSPORT_QUESTIONS, k: r.PASSPORT_KIND_TEMPLATES };
}
/* The passport cascade (instance → per-kind → kind template → global setting), then the attention defaults. */
function _paKnob(key, kind, policies, node) {
  var v = _paM('_ppKnob')(key, kind, policies, node);
  return v !== null && v !== undefined ? v : _paRules().d[key];
}
function _paMs(v) {
  if (v === null || v === undefined || v === '' || v === true) return null;
  var ms = typeof v === 'number' ? v : Date.parse(v);
  return isNaN(ms) ? null : ms;
}
/* A question names its item so it can be found. A bare kind ("Exam", "Assignment") said nothing ("Break down Exam", 2026-10-02):
   it reads "the M-O-V exam", and then "(course)" after it would say the course twice. */
function _paNameVars(shownName, courseId) {
  var course = (typeof courseSpokenName === 'function') ? courseSpokenName(courseId) : courseId;
  var bare = /^(exam|assignment|lab|project|seminar|quiz|home exam|written exam|report)$/i.test(String(shownName || '').trim());
  return bare ? { name: 'the ' + course + ' ' + String(shownName).trim().toLowerCase(), course: null } : { name: shownName, course: course };
}
function _paText(question, vars) {
  var t = (_paRules().q[question] || {}).text || question;
  if (vars && vars.course == null) t = t.replace(/\s*\(\{course\}\)/g, '');
  return t.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; });
}

var _PA_ACT = { sat: 'sit it', submitted: 'hand it in', worked: 'do it' };
function _paWhen(ms) {
  var d = new Date(ms), p = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.toDateString().slice(0, 10) + (d.getHours() || d.getMinutes() ? ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) : '');
}

var _PA_CLOSED = { passed: 1, failed: 1, komplettering: 1, deferred: 1, missed: 1 };

/* The raw questions of one course (no tiers yet). */
function _paCollect(courseId, root, policies, nowMs, out, shared) {
  var derived = _paM('deriveNode')(root);
  _paWalk(courseId, root, derived, null, policies, nowMs, out, shared);
  /* A STEP WITH NO TIME TO BE DONE IN (Q100): planned on its own, it cannot start before it is due (it comes after a
     session that ends at its date, or opens then): nothing can ever be planned for it. Its date is asked, once, in
     words, instead of the plan saying "short" with no reason (production 2026-10-08: the post-workshop survey). */
  var units = null;
  try { units = _paM('planUnits')(root, derived); } catch (eU) { units = null; }
  if (!units) return;
  var byId = {};
  (function idx(n, v) { byId[n.id] = { n: n, v: v }; (n.children || []).forEach(function (c, i) { idx(c, v && v.children ? v.children[i] : null); }); })(root, derived);
  Object.keys(units).forEach(function (id) {
    var u = units[id], hit = byId[id];
    if (!u || !u.owns || !u.step || !hit || !hit.v || hit.v.state === 'done' || !(hit.v.hours > 0)) return;
    if (!(u.opens && u.due && u.opens >= u.due - 15 * 60000)) return;
    var label = hit.n.name;
    out.push({ courseId: courseId, nodeId: id, name: hit.n.name, label: label, kind: hit.n.kind,
      key: courseId + ':' + id + ':window_empty:0', question: 'window_empty', attemptN: null, askAt: nowMs, deadlineAt: u.due,
      irreversible: false, text: _paText('window_empty', Object.assign(_paNameVars(label, courseId), { opens: 'after ' + _paWhen(u.opens) })) });
  });
}

/* ── LOAD: all the work at once ──────────────────────────────────────────────────────────────────
   A question asked per item ("is THIS big and close?") is blind to the others: three exams in one week are each asked
   about as if alone, which is exactly too late for the cluster. So every open piece of work (each passport item not
   yet done, the part of a breakdown not broken down yet, and the planner's own tasks the passport does not cover) is
   placed as LATE as possible into a normal study day, latest deadline first. Where deadlines crowd, earlier work is
   pushed earlier: its latest start moves, and its question comes sooner. Alone, an item keeps its own timing.
   Hours here are for timing only; nothing is booked from them. */
/* Work the student skipped (skip_task closes its task with the reason 'skipped'): nothing is asked about it and it
   adds no load. */
function _paSkipped(node) {
  if (!node || !node.linkedTaskId || typeof getTaskRecord !== 'function') return false;
  var t = getTaskRecord(node.linkedTaskId);
  return !!t && t.completed === true && t.completedReason === 'skipped';
}

function _paWorkItems(courseId, node, view, inherited, policies, out, stations) {
  if (view.state === 'done' || _paSkipped(node)) return;
  // the date the plan reads (Q110: the next station on its route, when it has none of its own)
  stations = stations || _paM('routeStations')(node);
  var dl = _paM('routeDeadline')(node, inherited, stations);
  var leaf = !node.children || node.children.length === 0;
  var hours = leaf ? (node.estimate && typeof node.estimate.hours === 'number' ? node.estimate.hours : 0) : (view.unbrokenHours || 0);
  if (node.kind !== 'course' && hours > 0 && dl && dl.at !== null && dl.at !== undefined) {
    out.push({ id: courseId + ':' + node.id, courseId: courseId, nodeId: node.id, name: node.name, kind: node.kind,
      hours: hours, deadlineAt: dl.at, node: node });
  }
  (node.children || []).forEach(function (c, i) { _paWorkItems(courseId, c, view.children[i], dl, policies, out, stations); });
}

function _paDayStart(ms) { var d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }

/* Latest-possible placement of every item into days of `normalStudyHoursPerDay`, each item at most its own
   dailyShareCapHours a day. Returns { starts: {id: ms}, late: {id: hours that do not fit even from today} }. */
function _paSharedSchedule(items, nowMs, policies) {
  var normal = _paKnob('normalStudyHoursPerDay', null, policies, null);
  var today = _paDayStart(nowMs);
  var used = {};
  var starts = {}, late = {};
  items.slice().sort(function (a, b) { return (b.deadlineAt - a.deadlineAt) || (a.id < b.id ? 1 : -1); }).forEach(function (it) {
    var cap = _paKnob('dailyShareCapHours', it.kind, policies, it.node || null) || normal;
    var lastDay = Math.ceil((it.deadlineAt - today) / _PA_DAY) - 1;   // days that start before the deadline
    var rem = it.hours, earliest = null;
    for (var d = lastDay; d >= 0 && rem > 1e-9; d--) {
      var take = Math.min(cap, normal - (used[d] || 0), rem);
      if (take > 1e-9) { used[d] = (used[d] || 0) + take; rem -= take; earliest = d; }
    }
    starts[it.id] = rem > 1e-9 ? nowMs : today + (earliest === null ? Math.max(0, lastDay) : earliest) * _PA_DAY;
    if (rem > 1e-9) late[it.id] = rem;
  });
  return { starts: starts, late: late };
}

/* The pace the coming weeks need: for each deadline, the work due by it over the days left to it; the highest. */
function _paRequiredPace(items, nowMs) {
  var cum = 0, best = { pace: 0, until: null };
  items.slice().sort(function (a, b) { return a.deadlineAt - b.deadlineAt; }).forEach(function (it) {
    cum += it.hours;
    var days = Math.max(1, (it.deadlineAt - nowMs) / _PA_DAY);
    if (cum / days > best.pace) best = { pace: cum / days, until: it.deadlineAt };
  });
  return best;
}

function _paWalk(courseId, node, view, inherited, policies, nowMs, out, shared) {
  var ownDeadline = _paM('ownDeadline');
  var tpl = _paRules().k[node.kind] || {};
  var dl = ownDeadline(node) || inherited;
  // a course requirement is named by its identity ("Assignment 2"), as on every screen (passport_model.js requirementIdentity)
  var shownName = (view && view.label) || node.name;
  var base = { courseId: courseId, nodeId: node.id, name: node.name, label: shownName, kind: node.kind };
  var push = function (question, attemptN, askAt, deadlineAt, extra) {
    var q = _paRules().q[question] || {};
    var s = Object.assign({}, base, {
      key: courseId + ':' + node.id + ':' + question + ':' + (attemptN == null ? 0 : attemptN),
      question: question, attemptN: attemptN, askAt: askAt, deadlineAt: deadlineAt,
      irreversible: !!q.irreversible, text: _paText(question, _paNameVars(shownName, courseId))
    }, extra || {});
    out.push(s);
  };

  if (view.state !== 'done' && !_paSkipped(node)) {
    var leaf = !node.children || node.children.length === 0;
    var latest = node.attempts && node.attempts.length ? node.attempts[node.attempts.length - 1] : null;
    var chain = tpl.checkpoints || [];
    // the step that hands it in (sat, submitted, done): the last one before the result
    var hand = chain.indexOf('result') > 0 ? chain[chain.indexOf('result') - 1] : null;
    var over = latest && !_PA_CLOSED[latest.state] ? (_paMs(latest.dateEnd) || _paMs(latest.date)) : null;
    var passed = over !== null && nowMs > over;
    var handed = !hand || !latest || (latest.checkpoints && latest.checkpoints[hand] != null);
    // A date gone by with nothing handed in is ONE question: was it missed? Breaking it down "before it comes up" is moot.
    var missedNow = passed && !handed;
    // the course, or any node, whose kind says its skeleton is needed at once (the course overview)
    if (leaf && _paKnob('refineImmediately', node.kind, policies, node) === true) {
      push(node.kind === 'course' ? 'overview' : 'refine', null, nowMs, null);
    } else if (leaf && node.kind !== 'course' && !missedNow && !_paSizedPart(node)) {
      var hours = node.estimate && typeof node.estimate.hours === 'number' ? node.estimate.hours : 0;
      if (hours > _paKnob('refinementThresholdHours', node.kind, policies, node)) {
        var nb = _paM('needBy')(node, inherited, policies);
        if (nb.needBy !== null) {
          // with the other work counted, its latest start may be earlier than it would be alone
          var sharedStart = shared && shared.starts[courseId + ':' + node.id];
          var lead = _paKnob('infoLeadTimeDays', node.kind, policies, node) * _PA_DAY;
          var crowded = typeof sharedStart === 'number' && sharedStart < nb.latestStart;
          push('refine', null, crowded ? Math.min(nb.needBy, sharedStart - lead) : nb.needBy,
            crowded ? sharedStart : nb.latestStart, crowded ? { crowded: true } : null);
        }
      }
    }

    /* A REQUIRED HAND-IN WITH NO DATE (SF2): straight under the course, not done, not handed in, and no date on it or
       above it. Undated work only gets the time nothing dated needs, which in a full term is none, so the date is
       asked at once. A resit waiting for its date has its own question (resit_date). */
    if (_paAsksDue(node.kind) && node.required !== false && node.parentId && !dl && !view.awaitingDate
        && !(latest && (_PA_CLOSED[latest.state] || (latest.checkpoints && (latest.checkpoints.submitted != null || latest.checkpoints.result != null))))) {
      push('due_unknown', latest ? latest.n : null, nowMs, null);
    }

    if (latest) {
      var a = latest;
      // a resit with no date yet: its work waits for the date
      if (view.awaitingDate) {
        var prev = node.attempts[node.attempts.length - 2];
        push('resit_date', a.n, _paMs(prev && (prev.checkpoints && prev.checkpoints.result)) || _paMs(prev && prev.date) || nowMs, null);
      }
      if (!_PA_CLOSED[a.state]) {
        var date = _paMs(a.date);
        // registration, for kinds that are registered for (moot once the date has passed: "missed" asks instead)
        // not asked when this requirement turned its sign-up off (Q113: no registration for this one)
        if (!passed && chain.indexOf('registered') >= 0 && a.checkpoints && a.checkpoints.registered == null && !(node.chainSteps && node.chainSteps.registered && node.chainSteps.registered.off)) {
          var closes = a.checkpointDue ? _paMs(a.checkpointDue.registered) : null;
          if (closes !== null) {
            push('register', a.n, closes - _paKnob('registrationBufferDays', node.kind, policies, node) * _PA_DAY, closes);
          } else if (date !== null) {
            push('register_unknown', a.n, date - _paKnob('registrationAskLeadDays', node.kind, policies, node) * _PA_DAY, null);
          }
        }
        if (missedNow) {
          // the date went by with nothing handed in: asked at once, since the next chance is sooner the earlier it is known
          push('missed', a.n, over, null, { hand: hand, dueAt: date,
            text: _paText('missed', { name: node.name, due: _paWhen(date), act: _PA_ACT[hand] || 'finish it' }) });
        } else if (passed) {
          // how it went, once the sitting (or hand-in) is over
          push('outcome', a.n, over + _paKnob('outcomeAskDays', node.kind, policies, node) * _PA_DAY, null);
        }
      }
    }
  }
  (node.children || []).forEach(function (c, i) {
    _paWalk(courseId, c, view.children[i], dl, policies, nowMs, out, shared);
  });
}

/* The tier a question is in now, and boundaryAt: the EARLIEST future moment its tier changes, by any route (null:
   it never will). The earliest, not "the next tier up": for registration the critical window (3 days before it
   closes) opens before the question turns next-up (1 day before), and a snooze capped at the latter slept through
   two days of the interrupt. Measured by test_passport_attention.js. */
function _paTier(sig, policies, nowMs) {
  var askWindow = _paKnob('askWindowDays', sig.kind, policies, null) * _PA_DAY;
  var critical = _paKnob('criticalWindowDays', sig.kind, policies, null) * _PA_DAY;
  var criticalFrom = (sig.irreversible && sig.deadlineAt !== null) ? sig.deadlineAt - critical : null;
  var tier;
  // An interrupt only while it can still be acted on: once the deadline has passed the consequence has happened,
  // and the question drops to next-up (a late registration is sometimes still possible) instead of alarming.
  if (criticalFrom !== null && nowMs >= criticalFrom && nowMs < sig.deadlineAt) tier = 'interrupt';
  else if (sig.askAt - nowMs <= 0) tier = 'next';
  else if (sig.askAt - nowMs <= askWindow) tier = 'queued';
  else tier = 'ambient';
  var changes = [sig.askAt - askWindow, sig.askAt, criticalFrom, criticalFrom !== null ? sig.deadlineAt : null]
    .filter(function (t) { return t !== null && t > nowMs; });
  return { tier: tier, boundaryAt: changes.length ? Math.min.apply(null, changes) : null };
}

var _PA_RANK = { interrupt: 0, next: 1, queued: 2, ambient: 3 };

/* WHAT MATTERS MOST, FIRST (SF2). Inside a tier, a question is ordered by what not answering it costs: a clash or a
   registration closes a door, a missed deadline or a missing date decides whether work gets time at all, a breakdown
   only sharpens a plan that already exists. The student's snapshot showed "Break down A written exam" as the one
   thing to do next while a re-exam eight days away had no registration confirmed. */
var _PA_WEIGHT = { clash: 0, register: 1, missed: 2, register_unknown: 3, due_unknown: 4, resit_date: 5, outcome: 6, overview: 7, heavy: 8, refine: 9 };

/* The kinds that are handed in by a date: asked "when is it due?" when they have none. */
var DUE_UNKNOWN_KINDS = { assignment: true, lab: true, home_exam: true };
/* Every kind handed in for a result asks for its date (rules.js asksDue: a project, a quiz, a peer review too, Q95); the
   table above is the fallback where the templates cannot be read. */
function _paAsksDue(kind) {
  var tpl = (typeof PASSPORT_KIND_TEMPLATES !== 'undefined') ? PASSPORT_KIND_TEMPLATES[kind] : null;
  return tpl ? tpl.asksDue === true : DUE_UNKNOWN_KINDS[kind] === true;
}

/* An item whose hours are a real estimate (the AI's breakdown, the lecturer's or the student's number) does not need
   a breakdown for the plan to work: asking was 11 of the student's 18 questions, all about parts the AI had already
   sized, and four more about exams the student had given hours for. A placeholder (coarse, nominal, none) is still
   asked about, because then the plan is built on a guess. Splitting a sized item stays one tap away in its passport. */
function _paSizedPart(node) {
  var src = node.estimate && node.estimate.source;
  return !!src && src !== 'coarse' && src !== 'hpNominal';
}

/**
 * passports: [{ courseId, root }]; attn: { <key>: { snoozedUntil, timesSnoozed, lastAnswer, answeredAt },
 * __lastInterruptAt?, __lastCheckinAt? }. Returns { signals, strip, inbox, interrupt, checkinDue }.
 *   signals  every question not ambient, with tier, slackMs, hidden (snoozed), boundaryAt
 *   strip    AT MOST ONE: the single thing worth doing next (an interrupt first, else the most overdue)
 *   inbox    the rest that is visible (queued and next-up), soonest first: what the weekly check-in walks
 *   interrupt the strip item when it is an interrupt the daily cap still allows to notify, else null
 */
function computeAttention(passports, attn, nowMs, policies, otherWork) {
  var raw = [];
  var state = attn || {};
  // all the work at once, passport items and the planner's other tasks alike
  var items = [];
  (passports || []).forEach(function (p) {
    if (p && p.root) _paWorkItems(p.courseId, p.root, _paM('deriveNode')(p.root), null, policies, items);
  });
  (otherWork || []).forEach(function (w) {
    if (w && w.hours > 0 && typeof w.deadlineAt === 'number') items.push({ id: 'task:' + w.id, courseId: w.courseId || null, nodeId: null,
      name: w.name, kind: w.kind || 'part', hours: w.hours, deadlineAt: w.deadlineAt });
  });
  var shared = _paSharedSchedule(items, nowMs, policies);
  (passports || []).forEach(function (p) { if (p && p.root) _paCollect(p.courseId, p.root, policies, nowMs, raw, shared); });

  // a stretch that needs more than a normal study day is said once, with what to start now
  var need = _paRequiredPace(items, nowMs);
  var normal = _paKnob('normalStudyHoursPerDay', null, policies, null);
  if (need.pace > normal + 1e-9) {
    var first = items.filter(function (it) { return it.nodeId; })
      .sort(function (a, b) { return (shared.starts[a.id] - shared.starts[b.id]) || (a.deadlineAt - b.deadlineAt); })[0] || null;
    var overMax = need.pace > _paKnob('maxStudyHoursPerDay', null, policies, null);
    raw.push({
      key: 'load:heavy', question: 'heavy', courseId: first ? first.courseId : null, nodeId: first ? first.nodeId : null,
      name: first ? first.name : 'your courses', kind: 'part', attemptN: null,
      // over the maximum it is the next thing to act on; above normal only, it waits for the inbox and the check-in
      askAt: overMax ? nowMs : nowMs + _PA_DAY, deadlineAt: null, irreversible: false,
      pace: Math.round(need.pace * 2) / 2, until: need.until, firstStart: first ? shared.starts[first.id] : null,
      text: _paText('heavy', { until: new Date(need.until).toDateString().slice(4, 10), pace: Math.round(need.pace * 2) / 2, normal: normal,
        start: first ? 'Start “' + first.name + '” (' + first.courseId + ') now to spread it.' : '' })
    });
  }

  // exam clashes, across courses
  _paM('examClashes')(passports || []).forEach(function (c) {
    var first = c.a.start <= c.b.start ? c.a : c.b, other = first === c.a ? c.b : c.a;
    var key = [c.a, c.b].map(function (x) { return x.courseId + ':' + x.nodeId + ':' + x.attempt; }).sort().join('|');
    raw.push({
      key: 'clash:' + key, question: 'clash', courseId: first.courseId, nodeId: first.nodeId, name: first.name, kind: 'exam',
      attemptN: first.attempt, other: other, courses: [c.a.courseId, c.b.courseId], certain: c.certain,
      askAt: first.start - _paKnob('clashLeadDays', 'exam', policies, null) * _PA_DAY, deadlineAt: first.start,
      irreversible: c.certain, text: _paText('clash', { name: first.name + ' (' + first.courseId + ')', other: other.name + ' (' + other.courseId + ')' })
    });
  });

  var signals = [];
  raw.forEach(function (sig) {
    var t = _paTier(sig, policies, nowMs);
    if (t.tier === 'ambient') return;
    var rec = state[sig.key] || null;
    var until = rec && rec.snoozedUntil != null ? rec.snoozedUntil : null;
    // a snooze never reaches past the next tier boundary, however it was stored
    if (until !== null && t.boundaryAt !== null) until = Math.min(until, t.boundaryAt);
    if (until !== null && t.tier === 'interrupt') until = Math.min(until, (rec.snoozedAt || nowMs) + _PA_DAY);
    sig.tier = t.tier;
    sig.boundaryAt = t.boundaryAt;
    sig.slackMs = sig.askAt - nowMs;
    sig.hidden = until !== null && until > nowMs;
    sig.snoozedUntil = sig.hidden ? until : null;
    sig.timesSnoozed = rec ? rec.timesSnoozed || 0 : 0;
    sig.lastAnswer = rec ? rec.lastAnswer || null : null;
    signals.push(sig);
  });
  signals.sort(function (x, y) {
    var wx = _PA_WEIGHT[x.question] === undefined ? 7 : _PA_WEIGHT[x.question];
    var wy = _PA_WEIGHT[y.question] === undefined ? 7 : _PA_WEIGHT[y.question];
    return (_PA_RANK[x.tier] - _PA_RANK[y.tier]) || ((y.irreversible ? 1 : 0) - (x.irreversible ? 1 : 0)) || (wx - wy) || (x.slackMs - y.slackMs)
      || (x.key < y.key ? -1 : 1);
  });
  var visible = signals.filter(function (s) { return !s.hidden; });
  var strip = visible.filter(function (s) { return s.tier === 'interrupt' || s.tier === 'next'; })[0] || null;
  var inbox = visible.filter(function (s) { return s !== strip; });
  var perDay = _paKnob('interruptsPerDay', null, policies, null);
  var last = _paMs(state.__lastInterruptAt);
  var allowed = perDay > 0 && (last === null || nowMs - last >= _PA_DAY / perDay);
  var lastCheckin = _paMs(state.__lastCheckinAt);
  return {
    load: { pace: need.pace, until: need.until, normal: normal, late: shared.late },
    signals: signals, strip: strip, inbox: inbox,
    interrupt: strip && strip.tier === 'interrupt' && allowed ? strip : null,
    lastCheckinAt: lastCheckin,
    checkinDue: lastCheckin === null || nowMs - lastCheckin >= _paKnob('checkinEveryDays', null, policies, null) * _PA_DAY
  };
}

/* The stored record an answer leaves. `signal` is the one computeAttention returned for this key now. */
function planAnswer(signal, rec, answer, nowMs, policies) {
  var r = Object.assign({}, rec || {});
  var cap = function (until) {
    if (signal.boundaryAt !== null && signal.boundaryAt !== undefined) until = Math.min(until, signal.boundaryAt);
    if (signal.tier === 'interrupt') until = Math.min(until, nowMs + _PA_DAY);
    return Math.max(nowMs, until);
  };
  r.courseId = signal.courseId;
  if (signal.courses) r.courses = signal.courses;
  if (answer === 'later') {
    var n = r.timesSnoozed || 0;
    var days = Math.min(_paKnob('snoozeBaseDays', signal.kind, policies, null) * Math.pow(2, n), _paKnob('snoozeMaxDays', signal.kind, policies, null));
    r.snoozedUntil = cap(nowMs + days * _PA_DAY);
    r.snoozedAt = nowMs;
    r.timesSnoozed = n + 1;
    r.lastAnswer = 'later';
    return { ok: true, rec: r };
  }
  if (answer === 'dont_know') {
    r.snoozedUntil = cap(nowMs + _paKnob('dontKnowRecheckDays', signal.kind, policies, null) * _PA_DAY);
    r.snoozedAt = nowMs;
    r.timesSnoozed = 0;
    r.lastAnswer = 'dont_know';
    r.answeredAt = nowMs;
    return { ok: true, rec: r };
  }
  return { ok: false, error: 'answer must be "later" or "dont_know" (anything else is done on the passport itself)' };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { computeAttention: computeAttention, planAnswer: planAnswer };
}
