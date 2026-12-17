/* ============================================================
   PLAN EXPLAINER — "tell me why, and prove it is working"
   ============================================================
   The requirement:

     "I want a UI that speaks to the user outcome. If I add an exam, how do I
      know it's going to allocate space? Tell me. I want to understand how the
      code is working and why it's doing this and that it's actually working."

     "The exam example — why do we not have a way of looking just based on how
      many exams are happening in a certain amount of [time]? Why are we not
      checking that?"

   The second question had a surprising answer: it WAS checking. computeSchedule
   widened the planning horizon when three or more exams fell inside 28 days.
   But the rule lived as literals inside an `if`, so nothing could report it —
   the system acted and never said why. That is the defect, and it is a
   surfacing defect, not a missing feature.

   This module adds no scheduling behaviour. It re-reads the same inputs the
   scheduler used and produces an account of them:

     1. density    — how many exams in how many days, and whether that tripped
                     the wave threshold (via the scheduler's own function)
     2. horizon    — whether the horizon was widened, from what to what, why
     3. allocation — earliest-deadline-first projection of who gets the
                     available chunks, and who is short
     4. provenance — for every setting the plan used, which cascade tier
                     supplied it: this event, its course, a group, or default

     5. placements — for each upcoming block the engine wrote, the placer's
                     named score parts in words ("placed here because...")

   Honesty constraints, deliberately encoded:
     - The allocation is a PROJECTION from the capacity vector, not the
       scheduler's actual output. The vector already keeps the travel buffer
       around events and counts only gaps a chunk fits in (P5-4); the scheduler
       also honours the write window, sleep, break gaps, per-day caps and
       collision rules, so a projection can still be optimistic. Every payload
       carries `isProjection: true` and the caveat in words, and the caveat
       states the buffer from the policies it was given, not from memory.
     - Nothing here invents a number. Where an input is missing the field is
       null and the narrative says so, rather than defaulting to something
       that reads like a measurement.
   ============================================================ */

/**
 * Read a policy number with a fallback, refusing NaN/undefined.
 */
function _peNum(v, fallback) {
  return (typeof v === 'number' && isFinite(v)) ? v : fallback;
}

/**
 * Chunks a single day can contribute, using the same arithmetic the deficit
 * telemetry uses. Kept in one place so the explainer and the engine cannot
 * drift into two different definitions of "capacity".
 */
function _peDayChunks(day, policies) {
  // the engine's own definition when it is loaded (per-interval fit, F-30); the pooled figure only without it
  if (typeof _dayChunkCapacity === 'function') return _dayChunkCapacity(day, policies || {});
  var chunkMin = _peNum(policies && policies.CHUNK_DURATION_MIN, 50);
  var maxPerDay = _peNum(policies && policies.MAX_CHUNKS_PER_DAY, 4);
  var dayMin = (day.totalWhitespaceMin || 0) - (day.anchorDeductionMin || 0);
  var byTime = Math.floor(Math.max(0, dayMin) / chunkMin);
  return Math.max(0, Math.min(maxPerDay, byTime));
}

/**
 * explainExamAllocation — earliest-deadline-first projection.
 *
 * Walks the capacity vector once. Each day contributes its chunks to a shared
 * pool; tasks claim from that pool in deadline order. This is what makes the
 * answer honest about contention: with two exams due in the same week the
 * second one's grant is visibly reduced by the first, which a per-exam
 * "capacity before my deadline" calculation would hide.
 *
 * @returns {{isProjection:boolean, caveat:string, exams:Array, totals:Object}}
 */
function explainExamAllocation(input) {
  input = input || {};
  var policies = input.policies || {};
  var capacityVector = input.capacityVector || [];
  var tasks = input.tasks || [];
  var chunkMin = _peNum(policies.CHUNK_DURATION_MIN, 50);

  var exams = tasks.filter(function (t) {
    if (!t || !t.dueAtMs) return false;
    if (typeof isExamTask === 'function') return isExamTask(t);
    return (t.kind === 'exam' || t.isExam === true);
  }).slice().sort(function (a, b) { return a.dueAtMs - b.dueAtMs; });

  // Total supply, and supply available by each day boundary.
  var totalSupply = 0;
  var supplyByDay = [];
  for (var d = 0; d < capacityVector.length; d++) {
    var c = _peDayChunks(capacityVector[d], policies);
    totalSupply += c;
    supplyByDay.push({ dayMs: capacityVector[d].dayMs, cumulative: totalSupply });
  }

  function supplyBy(deadlineMs) {
    var n = 0;
    for (var i = 0; i < supplyByDay.length; i++) {
      if (supplyByDay[i].dayMs <= deadlineMs) n = supplyByDay[i].cumulative;
    }
    return n;
  }

  var claimed = 0;
  var out = [];
  var totalNeeded = 0;
  var totalGranted = 0;

  for (var e = 0; e < exams.length; e++) {
    var t = exams[e];
    var need = _peNum(t.remainingChunks, null);
    if (need === null && typeof t.estHours === 'number') {
      need = Math.ceil(t.estHours * 60 / chunkMin);
    }
    // The live task records carry hours rather than chunks, so without this the
    // demand was underivable for every real exam and the card answered "Not
    // enough information" for all of them — the single question this panel
    // exists to answer. Hours are converted here, in the one place that knows
    // `chunkMin`, rather than at the source, so the two can never disagree
    // about how long a chunk is.
    if (need === null) {
      var remHours = _peNum(t.remainingHours, null);
      if (remHours !== null) need = Math.ceil(remHours * 60 / chunkMin);
    }
    var needKnown = (need !== null);

    // Supply that exists before this deadline, minus what earlier deadlines
    // have already claimed. This is the contention the user cannot otherwise see.
    var supplyBefore = supplyBy(t.dueAtMs);
    var contestable = Math.max(0, supplyBefore - claimed);

    var granted, shortfall, verdict, limitingFactor;
    if (!needKnown) {
      granted = null; shortfall = null; verdict = 'unknown';
      limitingFactor = 'This exam has no chunk estimate or hour estimate, so its demand is unknown. Give it an estimate to have it projected.';
    } else {
      granted = Math.min(need, contestable);
      shortfall = Math.max(0, need - granted);
      if (shortfall === 0) {
        var slackRatio = contestable > 0 ? (contestable - need) / contestable : 0;
        verdict = slackRatio < 0.2 ? 'tight' : 'covered';
        limitingFactor = slackRatio < 0.2
          ? 'Fits, but consumes ' + Math.round((need / Math.max(1, contestable)) * 100) + '% of the whitespace left before its deadline.'
          : 'Comfortable — ' + Math.round(slackRatio * 100) + '% of the available whitespace before its deadline is still spare.';
      } else {
        verdict = 'at-risk';
        limitingFactor = 'Short by ' + shortfall + ' chunks (' + Math.round(shortfall * chunkMin / 60 * 10) / 10 + 'h)'
          + (claimed > 0 ? ' — earlier deadlines already claimed ' + claimed + ' chunks of the ' + supplyBefore + ' available before this date.' : ' — there is not enough whitespace before this date.');
      }
      claimed += granted;
      totalNeeded += need;
      totalGranted += granted;
    }

    out.push({
      id: t.id || null,
      title: t.title || '(untitled exam)',
      course: t.course || null,
      dueAtMs: t.dueAtMs,
      dueISO: new Date(t.dueAtMs).toISOString(),
      daysAway: Math.floor((t.dueAtMs - (input.nowMs || Date.now())) / 86400000),
      chunksNeeded: needKnown ? need : null,
      hoursNeeded: needKnown ? Math.round(need * chunkMin / 60 * 10) / 10 : null,
      chunksAvailable: contestable,
      hoursAvailable: Math.round(contestable * chunkMin / 60 * 10) / 10,
      chunksGranted: granted,
      shortfallChunks: shortfall,
      shortfallHours: shortfall === null ? null : Math.round(shortfall * chunkMin / 60 * 10) / 10,
      verdict: verdict,
      why: limitingFactor
    });
  }

  var surplus = totalSupply - totalGranted;
  return {
    isProjection: true,
    caveat: 'Projected from the free time in which a whole chunk fits, keeping '
          + _peNum(policies.TRAVEL_BUFFER_MIN, 15) + ' min of travel before and '
          + Math.max(_peNum(policies.TRAVEL_BUFFER_MIN, 15), _peNum(policies.POST_BUFFER_MIN, 0))
          + ' min after each event. The calendar writer also honours the '
          + _peNum(policies.MATERIALIZATION_HORIZON_HOURS, 72) + 'h write window, the sacred sleep '
          + 'window, break gaps, per-day caps and collision rules — so treat a comfortable verdict as "there is room", '
          + 'not "it is already booked".',
    exams: out,
    totals: {
      examsCounted: out.length,
      totalSupplyChunks: totalSupply,
      totalSupplyHours: Math.round(totalSupply * chunkMin / 60 * 10) / 10,
      totalNeededChunks: totalNeeded,
      totalGrantedChunks: totalGranted,
      surplusChunks: surplus,
      surplusHours: Math.round(surplus * chunkMin / 60 * 10) / 10,
      atRiskCount: out.filter(function (x) { return x.verdict === 'at-risk'; }).length,
      tightCount: out.filter(function (x) { return x.verdict === 'tight'; }).length
    }
  };
}

/**
 * explainPolicyProvenance — which tier supplied each value the plan used.
 *
 * resolvePolicy already walks Instance → Course×Type → Course → GlobalType →
 * Root and exposes `chain` (root→leaf) and `leafContainer`. This turns that
 * into a per-key answer to "why is my break 10 minutes?", which is the
 * question the settings UI could never answer.
 *
 * Attribution is by NAME MATCH, not by registry lookup: a container rule named
 * `breakDurationMin` is matched to the resolved `BREAK_DURATION_MIN` through a
 * normalised index of the resolved object's own keys. That keeps this function
 * working when rules.js is not loaded (tests, isolated tools) instead of
 * silently attributing nothing.
 *
 * @param {Object} resolved - the object returned by resolvePolicy()
 * @returns {{keys:Object, order:Array}}
 */
var _PROV_NON_POLICY_KEYS = {
  chain: true, leafContainer: true, overriddenFields: true,
  isInstanceOverridden: true, HORIZON_SCALING: true
};
function _provNorm(k) { return String(k).toLowerCase().replace(/_/g, ''); }

function explainPolicyProvenance(resolved) {
  var chain = (resolved && resolved.chain) || [];
  var keys = {};
  var order = [];

  function note(key, tierLabel, tierId, value) {
    if (!keys[key]) order.push(key);
    keys[key] = { key: key, value: value, source: tierLabel, tierId: tierId };
  }

  // An index of what the resolver actually returned, so a rule key can be
  // matched to it whatever spelling either side chose.
  var byNorm = {};
  if (resolved) {
    for (var rk in resolved) {
      if (!Object.prototype.hasOwnProperty.call(resolved, rk)) continue;
      if (_PROV_NON_POLICY_KEYS[rk]) continue;
      var nk = _provNorm(rk);
      if (byNorm[nk]) {
        // ── ONE KNOB ARRIVING UNDER TWO SPELLINGS ─────────────────────────
        //
        // An override record is written in the registry's alias spelling
        // (`examRunwayDays`) and the resolver answers under the canonical key
        // (`EXAM_RUNWAY_DAYS`) — and BOTH end up on the resolved object: the
        // record's own keys are copied verbatim by `Object.assign(base, override)`
        // in resolvePolicy, and the alias pass then writes the canonical one
        // beside it. Measured: after a per-event `examRunwayDays`, resolvePolicy
        // returns both keys, and this index takes whichever it saw last.
        //
        // That is the alias, so the pass below credited "This event" to a
        // spelling the container walk does not know, and the canonical key — the
        // one every reader uses — fell through to the default block and was
        // reported as a System default. The user's own per-event decision, in
        // force, explained as somebody else's: the same wrong-reason shape this
        // file was just fixed for, one line further down.
        //
        // The canonical spelling wins the index whichever order the two arrive
        // in. Where the registry is not loaded (`_lookupParam` undefined, in an
        // isolated tool) the first spelling seen wins, which is deterministic and
        // no worse than the last-wins it replaces.
        var heldSpec = (typeof _lookupParam === 'function') ? _lookupParam(rk) : null;
        if (!heldSpec || heldSpec.key !== rk) continue;
      }
      byNorm[nk] = rk;
    }
  }

  // Root → leaf, so a deeper container overwrites its ancestors, exactly as
  // the cascade itself resolves (leaf wins).
  for (var c = 0; c < chain.length; c++) {
    var node = chain[c];
    if (!node) continue;
    var rules = node.rules || {};
    for (var ruleKey in rules) {
      if (!Object.prototype.hasOwnProperty.call(rules, ruleKey)) continue;
      if (rules[ruleKey] === undefined || rules[ruleKey] === null) continue;
      var canonical = byNorm[_provNorm(ruleKey)];
      if (!canonical || resolved[canonical] === undefined) continue;
      note(canonical, node.name || node.id || 'group', node.id || 'group', resolved[canonical]);
    }
  }

  if (resolved && resolved.isInstanceOverridden && resolved.overriddenFields) {
    for (var f = 0; f < resolved.overriddenFields.length; f++) {
      var fk = resolved.overriddenFields[f];
      var canonicalFk = byNorm[_provNorm(fk)] || fk;
      if (resolved[canonicalFk] === undefined) continue;
      note(canonicalFk, 'This event', 'instance', resolved[canonicalFk]);
    }
  }

  // Anything the walk did not attribute is, by construction of the cascade, at
  // its root default — no chain rule set it and no instance override set it, so
  // nothing else could have. Where the registry is loaded we enumerate exactly
  // the registered knobs; where it is not (isolated tools, tests) we fall back
  // to every remaining value rather than silently reporting nothing, which is
  // the failure mode that makes a "why" panel quietly lie by omission.
  if (typeof PARAM_REGISTRY !== 'undefined' && PARAM_REGISTRY) {
    for (var i = 0; i < PARAM_REGISTRY.length; i++) {
      var spec = PARAM_REGISTRY[i];
      if (resolved && resolved[spec.key] !== undefined && !keys[spec.key]) {
        note(spec.key, 'System default', 'root', resolved[spec.key]);
      }
    }
  } else {
    for (var fn in byNorm) {
      if (!Object.prototype.hasOwnProperty.call(byNorm, fn)) continue;
      var k2 = byNorm[fn];
      if (!keys[k2] && resolved[k2] !== undefined && resolved[k2] !== null) {
        note(k2, 'System default', 'root', resolved[k2]);
      }
    }
  }

  return { keys: keys, order: order };
}

/**
 * explainPlan — the whole account, in one payload.
 *
 * Every section degrades to an explicit "unknown" rather than a fabricated
 * value, because a confident wrong explanation is worse than no explanation.
 */
/* What each placement score part means, in the student's words. Positive parts are reasons the slot won; a
   negative part is a cost it paid anyway. The names are placeChunk's (placement.js PLACEMENT_COMPONENTS) and the
   satellite search's extra parts; a part not listed here is shown by its name rather than dropped. */
var PLACEMENT_REASON_TEXT = {
  anchorAfterTeaching: 'right after a lecture, while it is fresh',
  anchorBeforeEvent: 'just before your next event',
  contiguity: 'next to other work on the same task or course',
  earliness: 'earlier in the day',
  focusPeak: 'inside your focus hours',
  preserveRemainder: 'keeps the rest of the free stretch usable',
  orphan: 'leaves a gap too short for another chunk',
  nearIdeal: 'close to the ideal time for this session',
  stability: 'where it already was',
  clockMinute: 'on a round clock time',
  circadian: 'at a time of day that suits this kind of work'
};

/**
 * explainPlacement — "placed here because...", from the score the placer recorded on the block.
 * Nothing is recomputed: a block with no recorded parts says so rather than guessing.
 */
function explainPlacement(block) {
  block = block || {};
  var comps = block.scoreComponents || null;
  var out = {
    blockId: block.id || block.eventId || null,
    title: block.title || null,
    startMs: (typeof block.startMs === 'number') ? block.startMs : null,
    score: (typeof block.placementScore === 'number') ? block.placementScore
         : ((typeof block.score === 'number') ? block.score : null),
    reasons: [],
    sentence: ''
  };
  if (!comps) {
    out.sentence = 'No placement score was recorded for this block (it was written before scores were kept, or by another path).';
    return out;
  }
  Object.keys(comps).forEach(function (name) {
    var pts = comps[name];
    if (typeof pts !== 'number' || !isFinite(pts) || Math.abs(pts) < 0.05) return;
    out.reasons.push({ component: name, points: Math.round(pts * 10) / 10, text: PLACEMENT_REASON_TEXT[name] || name });
  });
  out.reasons.sort(function (a, b) { return Math.abs(b.points) - Math.abs(a.points); });
  var pros = out.reasons.filter(function (r) { return r.points > 0; });
  var cons = out.reasons.filter(function (r) { return r.points < 0; });
  if (!pros.length && !cons.length) {
    out.sentence = 'Placed in the first slot that met every rule; no preference separated it from the others.';
  } else {
    out.sentence = (pros.length ? 'Placed here because it is ' + pros.slice(0, 3).map(function (r) {
      return r.text + ' (+' + r.points + ')';
    }).join(', ') : 'Placed here')
      + (cons.length ? (pros.length ? ', even though it ' : ' even though it ') + cons.map(function (r) {
        return r.text + ' (' + r.points + ')';
      }).join(', ') : '') + '.';
  }
  return out;
}

function explainPlan(input) {
  input = input || {};
  var nowMs = input.nowMs || Date.now();
  var tasks = input.tasks || [];
  var policies = input.policies || {};

  var narrative = [];

  // ── 1. Density ────────────────────────────────────────────────────────────
  var density = null;
  if (typeof detectExamDensity === 'function') {
    density = detectExamDensity(nowMs, tasks, policies);
    narrative.push(density.summary);
  } else {
    narrative.push('Exam density could not be computed — the scheduling engine is not loaded.');
  }

  // ── 2. Horizon ────────────────────────────────────────────────────────────
  var horizon = policies.HORIZON_SCALING || null;
  if (horizon) {
    narrative.push(horizon.reason);
  } else if (typeof applyDynamicHorizon === 'function' && density) {
    // The engine was not run, but the rule can still be evaluated for display.
    horizon = applyDynamicHorizon(policies, density).HORIZON_SCALING;
    narrative.push(horizon.reason);
  } else {
    narrative.push('Horizon scaling was not evaluated on this run.');
  }

  // ── 3. Allocation ─────────────────────────────────────────────────────────
  var allocation = explainExamAllocation({
    nowMs: nowMs, tasks: tasks, capacityVector: input.capacityVector || [], policies: policies
  });

  if (allocation.totals.examsCounted === 0) {
    narrative.push('No upcoming exams, so no exam allocation was projected.');
  } else {
    var t = allocation.totals;
    narrative.push('Whitespace in the window holds about ' + t.totalSupplyChunks + ' chunks ('
      + t.totalSupplyHours + 'h). The ' + t.examsCounted + ' upcoming exam'
      + (t.examsCounted === 1 ? '' : 's') + ' need ' + t.totalNeededChunks + ' chunks ('
      + Math.round(t.totalNeededChunks * _peNum(policies.CHUNK_DURATION_MIN, 50) / 60 * 10) / 10 + 'h), leaving '
      + t.surplusChunks + ' chunks spare.');
    if (t.atRiskCount > 0) {
      narrative.push('⚠️ ' + t.atRiskCount + ' exam' + (t.atRiskCount === 1 ? ' is' : 's are')
        + ' projected short. Each one below names the specific constraint.');
    }
  }
  narrative.push(allocation.caveat);

  // ── 4. Provenance ─────────────────────────────────────────────────────────
  var provenance = null;
  if (input.resolvedPolicy) {
    provenance = explainPolicyProvenance(input.resolvedPolicy);
    var custom = provenance.order.filter(function (k) {
      return provenance.keys[k].tierId !== 'root';
    });
    if (custom.length === 0) {
      narrative.push('Every setting in this plan is at its system default — nothing is overridden by a course, group or event.');
    } else {
      // Name them. "3 settings are overridden" tells the user nothing they can
      // act on; "Matris sets the break to 10 minutes" is the actual answer to
      // "why is my break 10 minutes?".
      var described = custom.slice(0, 6).map(function (k) {
        var entry = provenance.keys[k];
        return entry.source + ' sets ' + k + ' to ' + entry.value;
      });
      narrative.push(custom.length + ' setting' + (custom.length === 1 ? ' is' : 's are')
        + ' overridden below the system default: ' + described.join('; ')
        + (custom.length > described.length ? '; and ' + (custom.length - described.length) + ' more.' : '.'));
    }
  }

  // ── 5. Placements ────────────────────────────────────────────────────────
  var placements = (input.blocks || []).map(explainPlacement);
  if (placements.length) {
    var scored = placements.filter(function (p) { return p.reasons.length > 0; }).length;
    narrative.push(placements.length + ' upcoming block' + (placements.length === 1 ? '' : 's')
      + ' below say' + (placements.length === 1 ? 's' : '') + ' why each slot was chosen'
      + (scored < placements.length ? ' (' + (placements.length - scored) + ' carry no recorded score)' : '') + '.');
  }

  return {
    generatedAtISO: new Date(nowMs).toISOString(),
    density: density,
    horizonScaling: horizon,
    allocation: allocation,
    provenance: provenance,
    placements: placements,
    narrative: narrative,
    isProjection: true
  };
}

// ── Module exports for Node.js testing ──
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    explainPlan: explainPlan,
    explainExamAllocation: explainExamAllocation,
    explainPolicyProvenance: explainPolicyProvenance,
    explainPlacement: explainPlacement,
    PLACEMENT_REASON_TEXT: PLACEMENT_REASON_TEXT,
    _peDayChunks: _peDayChunks
  };
}
