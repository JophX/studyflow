/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   PLACEMENT: the one answer to "where does this chunk go, and why?"  (P5-1, Pillar V)

   WHY. Two scorers answered it: `_findBestSlot` (scheduling_engine.js), which tried ONE start per free interval
   (the interval start, slid past collisions) and scored it with three literals (+100 beside teaching, +40 beside
   the task's own block, a -10/day earliness tiebreak); and `scorePlacementCandidate` (slots.js) for satellites and
   recovery, with its own weights. Neither could say why it chose a slot, and neither applied the buffers the
   settings screen offers (TRAVEL_BUFFER_MIN placed nothing, F-31).

   placeChunk is PURE: it reads only its argument and writes nothing. The caller hands it the free intervals, the
   busy items (each with the buffers the caller's own resolvers sized for it: `preBufferMin`, `postBufferMin`) and
   the policies. It returns the winning slot with its score broken into named components, or null with the count
   of candidates each hard rule refused.

   HARD CONSTRAINTS (filters; no weight can override them):
     inside a free interval; not before now + lead time; not before earliestStartMs; not after maxStartMs; ends by
     deadlineMs; start and end outside the sleep window (the engine's one definition, `_isInSleepWindow`, which
     includes the wind-down); clear of every busy item plus that item's pre/post buffer; BREAK_DURATION_MIN from
     every study block (existing ones too); no leftover sliver shorter than MIN_LEFTOVER_MIN on either side inside
     the interval; the task's per-day cap; and CHUNK ORDER (a chunk never precedes a lower-numbered live block of
     its own task, nor follows a higher-numbered one).

   SOFT SCORE = Σ weight × feature, every feature in [0, 1], every weight a policy (defaults in PLACEMENT_DEFAULTS:
   the anchor, contiguity and earliness weights are `_findBestSlot`'s old 100 / 40 / 10):
     anchorAfterTeaching  starts right after teaching (1 flush with its buffered end, 0.5 at SLOT_ADJACENCY_WINDOW_MIN); not
                          for exams, whose preparation belongs to the runway, not beside the exam itself
     anchorBeforeEvent    ends right before teaching (within the window of its buffered start); not for exams
     contiguity           beside a block of the same task (1) or the same course (0.5), before or after it, past the break
     earliness            earlier in the day
     focusPeak            starts inside FOCUS_PEAK_START_HOUR..FOCUS_PEAK_END_HOUR
     preserveRemainder    the interval's larger leftover is still >= PRESERVE_REMAINDER_MIN (or nothing is left)
     orphan               free time left on either side, beyond the break or buffer required there, is shorter than
                          one chunk (weighted negatively). On by default: a grid of candidates would otherwise
                          start a block 5 min short of flush with its neighbour and strand the difference
   PLACEMENT_STYLE picks a bundle of weights: 'balanced' (the defaults), 'front_load', 'hug_lectures'. A SLOT_W_*
   policy moved off its default wins over the bundle; one left at its default takes the bundle's value.

   A caller with its own candidate set passes `candidateStarts` (tried in that order, `keepOrder` breaking ties by it)
   and its own named preferences as `extraScore(candidate) -> {name: points}`; the hard rules apply to them unchanged.

   Helper names carry the _pl prefix (scratch/test_declaration_scope.js is name-based, FINDINGS B-16).
   Pinned by scratch/overhaul/probe_p5_placechunk.js.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

var PLACEMENT_DEFAULTS = {
  SLOT_W_ANCHOR_AFTER_TEACHING: 100,
  SLOT_W_ANCHOR_BEFORE_EVENT: 100,
  SLOT_W_CONTIGUITY: 40,
  SLOT_W_EARLINESS: 10,
  SLOT_W_FOCUS_PEAK: 0,
  SLOT_W_PRESERVE_REMAINDER: 0,
  SLOT_W_ORPHAN_PENALTY: 20,
  SLOT_ADJACENCY_WINDOW_MIN: 15,
  SLOT_STEP_MIN: 15,
  FOCUS_PEAK_START_HOUR: 9,
  FOCUS_PEAK_END_HOUR: 12,
  PRESERVE_REMAINDER_MIN: 90,
  MIN_LEFTOVER_MIN: 0,
  BREAK_DURATION_MIN: 5,
  BLOCK_LEAD_TIME_MIN: 0,
  PLACEMENT_STYLE: 'balanced'
};

/* A style is a bundle of weights, applied under any weight the user set explicitly. */
var PLACEMENT_STYLES = {
  balanced: {},
  front_load: {
    SLOT_W_EARLINESS: 100,
    SLOT_W_ANCHOR_AFTER_TEACHING: 0,
    SLOT_W_ANCHOR_BEFORE_EVENT: 0
  },
  hug_lectures: {
    SLOT_W_ANCHOR_AFTER_TEACHING: 200,
    SLOT_W_ANCHOR_BEFORE_EVENT: 200,
    SLOT_W_CONTIGUITY: 20
  }
};

var PLACEMENT_COMPONENTS = ['anchorAfterTeaching', 'anchorBeforeEvent', 'contiguity', 'earliness', 'focusPeak',
  'preserveRemainder', 'orphan'];
var _PL_WEIGHT_KEY = {
  anchorAfterTeaching: 'SLOT_W_ANCHOR_AFTER_TEACHING', anchorBeforeEvent: 'SLOT_W_ANCHOR_BEFORE_EVENT',
  contiguity: 'SLOT_W_CONTIGUITY', earliness: 'SLOT_W_EARLINESS', focusPeak: 'SLOT_W_FOCUS_PEAK',
  preserveRemainder: 'SLOT_W_PRESERVE_REMAINDER', orphan: 'SLOT_W_ORPHAN_PENALTY'
};

/** The effective knobs: the defaults, then the style's bundle, then every value the caller's policies set. */
function resolvePlacementKnobs(policies) {
  policies = policies || {};
  var k = {};
  var key;
  for (key in PLACEMENT_DEFAULTS) k[key] = PLACEMENT_DEFAULTS[key];
  var style = PLACEMENT_STYLES[policies.PLACEMENT_STYLE] ? policies.PLACEMENT_STYLE : 'balanced';
  k.PLACEMENT_STYLE = style;
  /* The policy bag carries every registry key, defaults included, so "the user set it" cannot be read from
     presence. A weight still AT its default takes the style's value; one moved off its default is the user's
     and beats the style. */
  var bundle = PLACEMENT_STYLES[style];
  for (key in PLACEMENT_DEFAULTS) {
    if (key === 'PLACEMENT_STYLE') continue;
    var v = policies[key];
    var set = (typeof v === 'number' && isFinite(v));
    if (bundle.hasOwnProperty(key) && (!set || v === PLACEMENT_DEFAULTS[key])) k[key] = bundle[key];
    else if (set) k[key] = v;
  }
  return k;
}

function _plDayStart(ms) { var d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }

/* Adjacency is strongest when flush: 1 at no gap, falling linearly to 0.5 at the edge of the window, so a block 15 min
   short of its lecture still counts as beside it but never beats one that hugs it. */
function _plNearness(gapMs, windowMs) { return windowMs > 0 ? 1 - 0.5 * Math.min(1, gapMs / windowMs) : 1; }

function _plIsTeaching(b) { return !!b && !b.isStudyBlock && !b.taskId && b.kind !== 'personal'; }

/**
 * @param {Object} ctx
 *   freeIntervals  [{startMs, endMs}]
 *   busy           [{startMs, endMs, isStudyBlock?, taskId?, course?, chunkIndex?, kind?, preBufferMin?, postBufferMin?,
 *                    teachingHours?}]  calendar events AND study blocks (existing and already placed this run)
 *   durationMin    chunk length
 *   nowMs
 *   task           {id, course, isExam, chunkIndex?, maxPerDay?}
 *   policies       engine policies (sleep window, wind-down, BREAK_DURATION_MIN, SLOT_W_*, ...)
 *   earliestStartMs, maxStartMs, deadlineMs   optional bounds
 *   isInSleepWindow  optional (ms, policies) -> bool; defaults to the engine's `_isInSleepWindow`
 * @return {{startMs, endMs, score, components, weights, style, rejected} | {startMs:null, rejected}}
 */
function placeChunk(ctx) {
  ctx = ctx || {};
  var policies = ctx.policies || {};
  var knobs = resolvePlacementKnobs(policies);
  var durMs = Math.round((ctx.durationMin || 0) * 60000);
  var nowMs = ctx.nowMs || 0;
  var task = ctx.task || {};
  var busy = (ctx.busy || []).slice();
  var rejected = { lead: 0, window: 0, deadline: 0, sleep: 0, buffer: 0, break_gap: 0, sliver: 0, day_cap: 0, chunk_order: 0 };
  var inSleep = ctx.isInSleepWindow || ((typeof _isInSleepWindow === 'function') ? _isInSleepWindow : null);
  if (!inSleep) throw new Error('placeChunk: no sleep-window definition (load scheduling_engine.js or pass isInSleepWindow)');
  if (durMs <= 0) return { startMs: null, rejected: rejected };

  var floorMs = Math.max(nowMs + knobs.BLOCK_LEAD_TIME_MIN * 60000, ctx.earliestStartMs || 0);
  var stepMs = Math.max(1, knobs.SLOT_STEP_MIN) * 60000;
  var breakMs = Math.max(0, knobs.BREAK_DURATION_MIN) * 60000;
  var adjMs = Math.max(0, knobs.SLOT_ADJACENCY_WINDOW_MIN) * 60000;
  var minLeftMs = Math.max(0, knobs.MIN_LEFTOVER_MIN) * 60000;

  // the task's own live blocks, for chunk order and the per-day cap
  var own = busy.filter(function (b) { return task.id && b.taskId === task.id; });

  function clearOfBusy(s, e) {
    for (var i = 0; i < busy.length; i++) {
      var b = busy[i];
      var pad = b.isStudyBlock || b.taskId ? breakMs : 0;
      var pre = (b.preBufferMin || 0) * 60000, post = (b.postBufferMin || 0) * 60000;
      if (s < b.endMs && e > b.startMs) return 'buffer';
      if (pad && s < b.endMs + pad && e > b.startMs - pad) return 'break_gap';
      if ((pre && e > b.startMs - pre && s < b.startMs) || (post && s < b.endMs + post && e > b.endMs)) return 'buffer';
    }
    return null;
  }

  /* Free time between a candidate and whatever bounds it on one side, AFTER the gap the rules require there (the
     break beside a study block, the buffer beside an event). This is what a sliver is made of: time that is neither
     required nor usable. The interval edge bounds it when no busy item is nearer. */
  function slackOf(edge, ivEdge, dir) {
    var bound = ivEdge;
    for (var i = 0; i < busy.length; i++) {
      var b = busy[i];
      var pad = (b.isStudyBlock || b.taskId) ? breakMs : 0;
      if (dir < 0 && b.endMs <= edge) bound = Math.max(bound, b.endMs + Math.max(pad, (b.postBufferMin || 0) * 60000));
      if (dir > 0 && b.startMs >= edge) bound = Math.min(bound, b.startMs - Math.max(pad, (b.preBufferMin || 0) * 60000));
    }
    return Math.max(0, dir < 0 ? edge - bound : bound - edge);
  }

  var candidates = [];
  var seen = {};
  (ctx.freeIntervals || []).forEach(function (iv) {
    var ivS = iv.startMs, ivE = iv.endMs;
    if (ivE - ivS < durMs) return;
    var starts;
    if (ctx.candidateStarts) {
      // the caller's own candidate set (the satellite search's ideal time and its neighbours), in its order
      starts = ctx.candidateStarts.slice();
    } else {
      starts = [ivS, ivE - durMs];
      for (var g = Math.ceil(ivS / stepMs) * stepMs; g + durMs <= ivE; g += stepMs) starts.push(g);
      // a start just clear of each busy item's end (its buffer or break), and an end just clear of each start
      busy.forEach(function (b) {
        var pad = (b.isStudyBlock || b.taskId) ? breakMs : 0;
        starts.push(b.endMs + Math.max(pad, (b.postBufferMin || 0) * 60000));
        starts.push(b.startMs - Math.max(pad, (b.preBufferMin || 0) * 60000) - durMs);
      });
      if (floorMs > ivS) starts.push(floorMs);
    }
    starts.forEach(function (s) {
      var e = s + durMs;
      if (s < ivS || e > ivE) return;
      var sig = s + ':' + ivS;
      if (seen[sig]) return;
      seen[sig] = true;
      if (s < floorMs) { rejected.lead++; return; }
      if (ctx.maxStartMs != null && s > ctx.maxStartMs) { rejected.window++; return; }
      if (ctx.deadlineMs != null && e > ctx.deadlineMs) { rejected.deadline++; return; }
      if (inSleep(s, policies) || inSleep(e - 60000, policies)) { rejected.sleep++; return; }
      var clash = clearOfBusy(s, e);
      if (clash) { rejected[clash]++; return; }
      var left = s - ivS, right = ivE - e;
      if (minLeftMs && ((left > 0 && left < minLeftMs) || (right > 0 && right < minLeftMs))) { rejected.sliver++; return; }
      if (task.maxPerDay != null) {
        var dS = _plDayStart(s), dE = dS + 86400000;
        var today = own.filter(function (b) { return b.startMs >= dS && b.startMs < dE; }).length;
        if (today >= task.maxPerDay) { rejected.day_cap++; return; }
      }
      if (task.chunkIndex != null) {
        var outOfOrder = own.some(function (b) {
          if (b.chunkIndex == null) return false;
          return (b.chunkIndex < task.chunkIndex && b.startMs >= s) || (b.chunkIndex > task.chunkIndex && b.startMs <= s);
        });
        if (outOfOrder) { rejected.chunk_order++; return; }
      }
      candidates.push({ startMs: s, endMs: e, left: left, right: right, slackL: slackOf(s, ivS, -1), slackR: slackOf(e, ivE, 1), order: candidates.length });
    });
  });

  if (!candidates.length) return { startMs: null, rejected: rejected };

  var peakS = knobs.FOCUS_PEAK_START_HOUR, peakE = knobs.FOCUS_PEAK_END_HOUR;
  var best = null;
  candidates.forEach(function (c) {
    var f = {};
    var afterT = 0, beforeE = 0;
    if (!task.isExam) {
      busy.forEach(function (b) {
        if (!_plIsTeaching(b)) return;
        var gapAfter = c.startMs - (b.endMs + (b.postBufferMin || 0) * 60000);
        var gapBefore = (b.startMs - (b.preBufferMin || 0) * 60000) - c.endMs;
        var weight = (typeof b.teachingHours === 'number') ? Math.min(1, Math.max(0, b.teachingHours / 2)) : 1;
        if (gapAfter >= 0 && gapAfter <= adjMs) afterT = Math.max(afterT, weight * _plNearness(gapAfter, adjMs));
        if (gapBefore >= 0 && gapBefore <= adjMs) beforeE = Math.max(beforeE, weight * _plNearness(gapBefore, adjMs));
      });
    }
    f.anchorAfterTeaching = afterT;
    f.anchorBeforeEvent = beforeE;
    var cont = 0;
    busy.forEach(function (b) {
      if (!(b.isStudyBlock || b.taskId)) return;
      var same = task.id && b.taskId === task.id ? 1 : ((task.course && b.course === task.course) ? 0.5 : 0);
      if (!same) return;
      var d = Math.min(Math.abs(c.startMs - b.endMs), Math.abs(b.startMs - c.endMs));
      if (d <= breakMs + adjMs) cont = Math.max(cont, same * _plNearness(Math.max(0, d - breakMs), adjMs));
    });
    f.contiguity = cont;
    f.earliness = 1 - (c.startMs - _plDayStart(c.startMs)) / 86400000;
    var h = new Date(c.startMs).getHours() + new Date(c.startMs).getMinutes() / 60;
    f.focusPeak = (h >= peakS && h < peakE) ? 1 : 0;
    var bigger = Math.max(c.left, c.right);
    f.preserveRemainder = (bigger === 0 || bigger >= knobs.PRESERVE_REMAINDER_MIN * 60000) ? 1 : 0;
    f.orphan = ((c.slackL > 0 && c.slackL < durMs) || (c.slackR > 0 && c.slackR < durMs)) ? 1 : 0;

    var score = 0, components = {};
    PLACEMENT_COMPONENTS.forEach(function (name) {
      var w = knobs[_PL_WEIGHT_KEY[name]];
      var part = (name === 'orphan' ? -1 : 1) * w * f[name];
      components[name] = Math.round(part * 1000) / 1000;
      score += part;
    });
    // a caller's own preferences (the satellite search's distance to its ideal time), named like the rest
    if (typeof ctx.extraScore === 'function') {
      var extra = ctx.extraScore(c) || {};
      for (var xn in extra) {
        if (!extra.hasOwnProperty(xn) || typeof extra[xn] !== 'number') continue;
        components[xn] = Math.round(extra[xn] * 1000) / 1000;
        score += extra[xn];
      }
    }
    c.score = Math.round(score * 1000) / 1000;
    c.components = components;
    c.features = f;
    if (!best || c.score > best.score
        || (c.score === best.score && (ctx.keepOrder ? c.order < best.order : c.startMs < best.startMs))) best = c;
  });

  var weights = {};
  PLACEMENT_COMPONENTS.forEach(function (name) { weights[name] = knobs[_PL_WEIGHT_KEY[name]]; });
  return { startMs: best.startMs, endMs: best.endMs, score: best.score, components: best.components,
    features: best.features, weights: weights, style: knobs.PLACEMENT_STYLE, candidates: candidates.length, rejected: rejected };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { placeChunk: placeChunk, resolvePlacementKnobs: resolvePlacementKnobs, PLACEMENT_DEFAULTS: PLACEMENT_DEFAULTS,
    PLACEMENT_STYLES: PLACEMENT_STYLES, PLACEMENT_COMPONENTS: PLACEMENT_COMPONENTS };
}
