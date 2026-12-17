/* ============================================================
   AN OBJECT UNDER AN OBJECT
   ============================================================
   The requirement:

     "I want the ability to add an object to be under an object, or create a new
      object with its own behaviour."

   Two halves. "Create a new object with its own behaviour" is the event types,
   and it works — covered by test_event_type_numbers.js and
   test_event_type_registry.js. This file is the other half: putting one object
   UNDER another so it inherits what it does not restate, and overrides what it
   needs to.

   Containers are the objects that nest. Each carries a `parentId`, the chain is
   walked root → leaf, and `_mergeContainerRules` folds each node's rules in.

   The defect this file was written against: the leaf was chosen by sorting the
   matching containers on `priority` alone. Two containers at the same priority
   — which is what you get by default, since the form does not ask — fell back
   to the order `listAllContainers` happened to return: built-ins first, then
   creation order. A parent is created before its child, so the PARENT won, and
   the object underneath it was collected into `matching`, then discarded. Its
   rules never applied to anything. Nothing errored and no screen disagreed,
   because the chain it reported was the chain it used.

   Depth is now the primary sort key and priority the tie-breaker between
   siblings — which is what priority was always for. The two are tested
   separately below, because collapsing them back into one number is the
   regression this guards.
   ============================================================ */

const assert = require('assert');
const path = require('path');

let store = {};
global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); },
    deleteProperty: (k) => { delete store[k]; },
    getProperties: () => Object.assign({}, store)
  })
};
global.Logger = { log: () => {} };
global.Clock = { now: () => new Date('2026-10-05T07:00:00Z'), getState: () => ({}), isSimulation: () => false };

const INSPECT = path.join(__dirname, '..', 'scratch_inspect');
const rules = require(path.join(INSPECT, 'rules.js'));
const engine = require(path.join(INSPECT, 'scheduling_engine.js'));
const state = require(path.join(INSPECT, 'assignment_state.js'));
Object.assign(globalThis, rules, engine, state);

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed++; console.log(`  ok  ${label}`); }
  catch (e) { failed++; console.log(`  FAIL ${label}\n       ${e.message}`); }
}
function reset() {
  store = {};
  rules.invalidatePolicyCache();
  rules.invalidateEventTypeCache();
}

/**
 * Put an object under another object, the way the app's form does.
 *
 * `priority` is left at the form's own default (20) unless a test says
 * otherwise — the bug lived precisely in what happened when nobody chose one.
 */
function nest(id, name, parentId, opts) {
  opts = opts || {};
  const rec = state.saveContainerRecord(id, {
    name: name, parentId: parentId,
    priority: opts.priority === undefined ? 20 : opts.priority,
    matchTokens: opts.matchTokens || [],
    courseFilter: opts.courseFilter || null,
    rules: opts.rules || {}
  });
  assert.ok(rec, 'the container must save: ' + id);
  assert.strictEqual(rec.parentId, parentId, 'the parent was not recorded');
  return rec;
}

/** The rules that actually reach an event, folded exactly as the resolver does. */
function resolvedRulesFor(title, course) {
  const chain = state.resolveEventContainerChain(title, course);
  const base = {};
  chain.chain.forEach((node) => rules._mergeContainerRules(base, node.rules));
  return { base, chain, ids: chain.chain.map((c) => c.id) };
}

console.log('OBJECT UNDER AN OBJECT\n');

// ══════════════════════════════════════════════════════════════════════════
console.log('1. The object underneath is the one that wins');

check('a narrower object under a broader one is the leaf, at equal priority', () => {
  // The exact shape the form produces: make a group, put a narrower group under
  // it, choose no priority because nothing asked. Before the fix the leaf was
  // the PARENT and the child was discarded.
  reset();
  nest('grp_heavy', 'Heavy courses', 'root', { rules: { chunkDurationMin: 90 } });
  nest('grp_lab', 'Laboration', 'grp_heavy', { matchTokens: ['laboration'], rules: { chunkDurationMin: 25 } });

  const { base, chain } = resolvedRulesFor('Laboration i Matris', 'MATRIS');
  assert.strictEqual(chain.leafContainer.id, 'grp_lab',
    'the object underneath must be the leaf, got ' + chain.leafContainer.id);
  assert.deepStrictEqual(chain.chain.map((c) => c.id), ['root', 'grp_heavy', 'grp_lab'],
    'the chain must contain both objects, root first');
  assert.strictEqual(base.CHUNK_DURATION_MIN, 25,
    'the narrower object asked for 25 and the broader one for 90 — the narrower must win');
});

check('the broader object still supplies what the narrower one does not restate', () => {
  reset();
  nest('grp_heavy', 'Heavy courses', 'root',
    { rules: { chunkDurationMin: 90, breakDurationMin: 20, travelBufferMin: 30 } });
  nest('grp_lab', 'Laboration', 'grp_heavy',
    { matchTokens: ['laboration'], rules: { chunkDurationMin: 25 } });

  const { base } = resolvedRulesFor('Laboration i Matris', 'MATRIS');
  assert.strictEqual(base.CHUNK_DURATION_MIN, 25, 'the narrower object must win on the one thing it states');
  assert.strictEqual(base.BREAK_DURATION_MIN, 20,
    'overriding one rule must not drop the inherited ones');
  assert.strictEqual(base.TRAVEL_BUFFER_MIN, 30, 'the inherited travel buffer was lost');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n2. Three deep');

check('a rule set three levels up reaches the bottom', () => {
  reset();
  nest('lvl1', 'Level one', 'root', { rules: { chunkDurationMin: 25 } });
  nest('lvl2', 'Level two', 'lvl1', { matchTokens: ['föreläsning'], rules: { breakDurationMin: 15 } });
  nest('lvl3', 'Level three', 'lvl2', { matchTokens: ['föreläsning'], rules: { travelBufferMin: 25 } });

  const { base, chain } = resolvedRulesFor('Föreläsning 3', 'MATRIS');
  assert.deepStrictEqual(chain.map ? chain.map((c) => c.id) : chain.chain.map((c) => c.id),
    ['root', 'lvl1', 'lvl2', 'lvl3'], 'the chain must be complete and root-first');
  assert.strictEqual(base.CHUNK_DURATION_MIN, 25, 'two hops up was lost');
  assert.strictEqual(base.BREAK_DURATION_MIN, 15, 'one hop up was lost');
  assert.strictEqual(base.TRAVEL_BUFFER_MIN, 25, 'the deepest object itself was lost');
});

check('the deepest matching object is the leaf, not the first one created', () => {
  reset();
  nest('lvl1', 'Level one', 'root', { matchTokens: ['matris'], rules: { chunkDurationMin: 90 } });
  nest('lvl2', 'Level two', 'lvl1', { matchTokens: ['matris'], rules: { chunkDurationMin: 50 } });
  nest('lvl3', 'Level three', 'lvl2', { matchTokens: ['matris'], rules: { chunkDurationMin: 25 } });

  const { base, chain } = resolvedRulesFor('Föreläsning i Matris', 'MATRIS');
  assert.strictEqual(chain.leafContainer.id, 'lvl3',
    'all three match, so the deepest must be the leaf — got ' + chain.leafContainer.id);
  assert.strictEqual(base.CHUNK_DURATION_MIN, 25,
    'the deepest object asked for 25; the outer two asked for 90 and 50');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n3. Priority still means what it meant — between equals');

check('priority decides between two objects at the same depth', () => {
  // Neither is an ancestor of the other, so nothing but the user's own number
  // can say which wins. Depth must not override a stated preference here.
  reset();
  nest('sib_low', 'Low', 'root', { matchTokens: ['matris'], priority: 10, rules: { chunkDurationMin: 90 } });
  nest('sib_high', 'High', 'root', { matchTokens: ['matris'], priority: 30, rules: { chunkDurationMin: 25 } });

  const { base, chain } = resolvedRulesFor('Föreläsning i Matris', 'MATRIS');
  assert.strictEqual(chain.leafContainer.id, 'sib_high',
    'the higher-priority sibling must be the leaf, got ' + chain.leafContainer.id);
  assert.strictEqual(base.CHUNK_DURATION_MIN, 25);
});

check('priority does not let a shallower object jump its own descendant', () => {
  // The regression. A parent with a high number and a child with a low one: the
  // child is still narrower, and the parent's number is a preference between
  // siblings, not a claim over its own descendants.
  reset();
  nest('parent', 'Parent', 'root', { matchTokens: ['matris'], priority: 99, rules: { chunkDurationMin: 90 } });
  nest('child', 'Child', 'parent', { matchTokens: ['matris'], priority: 1, rules: { chunkDurationMin: 25 } });

  const { base, chain } = resolvedRulesFor('Föreläsning i Matris', 'MATRIS');
  assert.strictEqual(chain.leafContainer.id, 'child',
    'a child object outranks its own parent whatever the priority numbers say — got '
    + chain.leafContainer.id);
  assert.strictEqual(base.CHUNK_DURATION_MIN, 25,
    'the parent\'s priority number let it override its own child');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n4. Making and moving objects');

check('the app can name a parent, and it survives storage', () => {
  reset();
  nest('grp_a', 'Group A', 'root', {});
  state.saveContainerRecord('grp_b', { name: 'Group B', parentId: 'grp_a', priority: 20, matchTokens: [], rules: {} });
  assert.strictEqual(state.getContainerRecord('grp_b').parentId, 'grp_a',
    'the parent did not survive the round trip through storage');
});

check('an object with no parent sits at the root, not nowhere', () => {
  reset();
  const rec = state.saveContainerRecord('grp_orphan', { name: 'Orphan', priority: 20, matchTokens: [], rules: {} });
  assert.strictEqual(rec.parentId, 'root',
    'a container with no parent must default to root, got ' + rec.parentId);
});

check('moving an object takes its children with it', () => {
  // The chain is computed from `parentId` at read time and never cached into
  // the children, so re-parenting the middle object must move the leaf too.
  reset();
  nest('old_home', 'Old home', 'root', { rules: { chunkDurationMin: 90 } });
  nest('new_home', 'New home', 'root', { rules: { chunkDurationMin: 25 } });
  nest('middle', 'Middle', 'old_home', { matchTokens: ['matris'], rules: {} });
  nest('leaf', 'Leaf', 'middle', { matchTokens: ['matris'], rules: {} });

  assert.strictEqual(resolvedRulesFor('Föreläsning i Matris', 'MATRIS').base.CHUNK_DURATION_MIN, 90,
    'the fixture must start under old_home');

  state.saveContainerRecord('middle', {
    name: 'Middle', parentId: 'new_home', priority: 20, matchTokens: ['matris'], rules: {}
  });

  assert.strictEqual(resolvedRulesFor('Föreläsning i Matris', 'MATRIS').base.CHUNK_DURATION_MIN, 25,
    're-parenting the middle object left the leaf reading its old ancestor — '
    + 'something cached the chain instead of computing it');
});

check('a parent link that loops back does not hang the resolver', () => {
  // The one shape that can hang a naive upward walk.
  reset();
  nest('a', 'A', 'root', { rules: { chunkDurationMin: 25 } });
  nest('b', 'B', 'a', {});
  state.saveContainerRecord('a', { name: 'A', parentId: 'b', priority: 20, matchTokens: [], rules: { chunkDurationMin: 25 } });

  const chain = state.resolveEventContainerChain('Föreläsning 3', 'MATRIS');
  assert.ok(chain && Array.isArray(chain.chain), 'the resolver returned nothing');
  assert.ok(chain.chain.length <= 3, 'a cycle produced an unbounded chain: ' + chain.chain.length);
  assert.strictEqual(chain.chain[0].id, 'root', 'root must still be first');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n5. It reaches a real resolve, not only the chain helper');

check('the resolved policy for an event reads the nested object', () => {
  reset();
  nest('grp_heavy', 'Heavy courses', 'root', { courseFilter: 'MATRIS', rules: { chunkDurationMin: 90 } });
  nest('grp_lab', 'Laboration', 'grp_heavy',
    { courseFilter: 'MATRIS', matchTokens: ['laboration'], rules: { chunkDurationMin: 25 } });

  // The production shape: event id, course, kind, overrides, and the event's
  // name last. The name is the fifth argument, not the first — the first is the
  // id the per-event override is looked up under.
  const p = rules.resolvePolicy('cal123@google.com', 'MATRIS', 'lab', null, 'Laboration i Matris');
  assert.strictEqual(p.CHUNK_DURATION_MIN, 25,
    'the resolved policy for the event ignored the object underneath — got ' + p.CHUNK_DURATION_MIN);
  assert.strictEqual(p.leafContainer && p.leafContainer.id, 'grp_lab',
    'the resolved policy does not report which object it took its rules from');
});

check('a policy says what its object chain was searched with', () => {
  // The arity mistake this suite was written against was silent: omit the fifth
  // argument and the chain is searched for the event's KIND ("lab") instead of
  // its name, so a group defined by `matchTokens` — the normal way — matches
  // nothing and the answer looks reasonable. Neither caller errored. Reporting
  // the basis makes the two cases distinguishable without knowing which one you
  // are looking at.
  reset();
  nest('grp_lab', 'Laboration', 'root',
    { courseFilter: 'MATRIS', matchTokens: ['laboration'], rules: { chunkDurationMin: 25 } });

  const named = rules.resolvePolicy('cal123@google.com', 'MATRIS', 'lab', null, 'Laboration i Matris');
  assert.strictEqual(named.containerMatch.searchedBy, 'title',
    'a policy resolved with the event name must say so, got ' + named.containerMatch.searchedBy);
  assert.strictEqual(named.containerMatch.matched, true,
    'a group matched by the event name must be reported as matched');
  assert.strictEqual(named.CHUNK_DURATION_MIN, 25);

  const byKind = rules.resolvePolicy('cal123@google.com', 'MATRIS', 'lab', null, null);
  assert.strictEqual(byKind.containerMatch.searchedBy, 'type',
    'a policy resolved without the event name must admit it searched by kind, got '
    + byKind.containerMatch.searchedBy);
  assert.strictEqual(byKind.containerMatch.matched, false,
    'searching by kind reaches the built-in "All Labs" seat and no group of the user\'s — '
    + 'the policy must not report that as a group having applied. leaf was '
    + byKind.containerMatch.leafId);
  assert.strictEqual(byKind.containerMatch.leafIsBuiltin, true,
    'the leaf of a kind-only search is the built-in category, and the policy should say so');
  assert.notStrictEqual(byKind.CHUNK_DURATION_MIN, 25,
    'the counterfactual is not a counterfactual: the kind-only search found the group anyway');
});

check('every screen searches the chain with the event\'s name, not its kind', () => {
  // The defect this pins: `resolvePolicy(eventId, course, type, overrides,
  // eventSummary)` searches with `eventSummary || type || eventId`. Only module2
  // passed the fifth argument, so the why-panel and the day stream searched
  // their groups for the literal string "exam" or "study_block" instead of for
  // the event, and reported a rhythm no block was built from.
  const fs = require('fs');
  const read = (f) => fs.readFileSync(path.join(INSPECT, f), 'utf8');
  const callArity = (src, needle) => {
    const i = src.indexOf(needle);
    assert.ok(i !== -1, 'call site not found: ' + needle);
    const call = src.slice(i, src.indexOf(')', i));
    // Count top-level commas.
    let depth = 0, commas = 0;
    for (const ch of call.slice(call.indexOf('(') + 1)) {
      if (ch === '(') depth++;
      else if (ch === ')') { if (depth === 0) break; depth--; }
      else if (ch === ',' && depth === 0) commas++;
    }
    return commas + 1;
  };

  const g6 = read('module6_triggers.js');
  assert.ok(callArity(g6, 'resolvePolicy(subject.title') >= 5,
    'the why-panel resolves containers without the event name');

  const st = read('assignment_state.js');
  assert.ok(callArity(st, 'resolvePolicy(t, course, "study_block"') >= 5,
    'the day stream resolves the study-block rhythm without the event name');
  assert.ok(callArity(st, 'resolvePolicy(t, course, "handledning"') >= 5,
    'the day stream resolves the travel buffer without the event name');
});

// ══════════════════════════════════════════════════════════════════════════
console.log('\n6. What a group can hold, and what it says it did');

/* A group carries the numbers of the plan. Whether an occasion gets a pre-read
   at all is what its event TYPE says — `createContainerRecord` drops the flag —
   and `validateContainerRules` is the writer's half of that same vocabulary.

   Both halves were measured with scratch/_probe_tier_save_reports.js, and the
   measurement is why this section exists: the writer's guard read
   `typeof containerRuleRefusal === 'function'`, which is TRUE in Apps Script
   (one global scope across all files) and FALSE under `require` — the loader
   this suite uses. So the guard took its degraded path, and a rule the engine
   refuses came back described as a rule in force:

     {rules: {skipPreread: true, hasPreread: false, nonsense: 7, travelBufferMin: 'lång'}}
       -> storedSettings    ["chunkDurationMin"]
          refusedSettings   {}                       <- everything above, accepted
          unchangedSettings {skipPreread, hasPreread, nonsense: "equals the default"}

   The refusal reasons and the vocabulary are NOT restated here: they live in
   rules.js beside the container merging that reads them. Two names were missing
   from `module.exports` for that to work at all, which is the same trap the
   export lists in those files already carry a comment about. */
const TRIGGERS_READY = (() => {
  try {
    global.Session = global.Session || { getScriptTimeZone: () => 'Europe/Stockholm' };
    global.Utilities = global.Utilities || {
      formatDate: (d) => String(d),
      newBlob: (v) => ({ getBytes: () => Buffer.from(String(v), 'utf8') })
    };
    global.CacheService = global.CacheService
      || { getScriptCache: () => ({ get: () => null, put: () => {}, remove: () => {} }) };
    global.CalendarApp = global.CalendarApp || {
      getDefaultCalendar: () => ({ getEvents: () => [], getEventById: () => null, getEventsForDay: () => [] }),
      getEventById: () => null
    };
    global.getActiveCalendar = global.getActiveCalendar || (() => global.CalendarApp.getDefaultCalendar());
    const triggers = require(path.join(INSPECT, 'module6_triggers.js'));
    Object.assign(globalThis, triggers);
    return { ok: true };
  } catch (e) {
    return { ok: false, why: e && e.message };
  }
})();

check('the vocabulary the writer refuses with resolves under this loader', () => {
  // Not decoration: a guarded cross-file call whose name is missing from the
  // declaring file's `module.exports` is silently false here and true in Apps
  // Script, which is how the report above came to be wrong in a way no reading
  // of the source showed.
  assert.ok(TRIGGERS_READY.ok, 'module6_triggers.js did not load: ' + TRIGGERS_READY.why);
  assert.strictEqual(typeof globalThis.validateContainerRules, 'function',
    'validateContainerRules is not reachable — assignment_state.js does not export it, so save_container '
    + 'accepts every rule and reports the refused ones as following the default');
  assert.strictEqual(typeof globalThis.containerRuleRefusal, 'function',
    'containerRuleRefusal is not reachable — rules.js does not export it, so the writer cannot name a refusal');
  assert.strictEqual(globalThis.CONTAINER_TIER_REFUSALS, rules.CONTAINER_TIER_REFUSALS,
    'the refusal table is not the one rules.js uses, so the client would render other words than the server refuses with');
});

check('a rule a group cannot hold is refused by name, not reported as following the default', () => {
  reset();
  const res = globalThis.apiCall('save_container', {
    id: 'grp_vocab', name: 'Laboration',
    rules: { chunkDurationMin: 60, skipPreread: true, hasPreread: false, nonsense: 7 }
  });
  assert.strictEqual(res.status, 'success');
  assert.deepStrictEqual(Array.from(res.storedSettings), ['chunkDurationMin'],
    'only the rule the group can hold may be stored: ' + JSON.stringify(res.storedSettings));
  ['skipPreread', 'hasPreread', 'nonsense'].forEach((k) => {
    assert.ok(res.refusedSettings[k],
      k + ' was accepted: a group has no pre-read switch and nothing reads that name, so a rule kept under it '
      + 'is a rule the user was told they had set');
    assert.ok(!res.unchangedSettings[k],
      k + ' was reported as "still following the default", which is the one thing it is not');
  });
  assert.strictEqual(res.refusedSettings.skipPreread, rules.CONTAINER_TIER_REFUSALS.skipPreread,
    'the refusal must come in the tier\'s own words, not a second copy of them');
  assert.ok(!res.container.rules.skipPreread && !res.container.rules.nonsense,
    'and the record must not hold what was refused: ' + JSON.stringify(res.container.rules));
});

check('a rule equal to the default is neither stored nor refused, and says which it is', () => {
  reset();
  const res = globalThis.apiCall('save_container', {
    id: 'grp_default', name: 'Defaulty', rules: { chunkDurationMin: 50 }
  });
  // 50 is the registry default. A group holding it must stay indistinguishable
  // from a group holding nothing, or a later change to Global Settings could
  // never reach it — so it is not stored. Saying "saved" for it would be false
  // in the way this whole change is about.
  assert.deepStrictEqual(Array.from(res.storedSettings), [],
    'a default-equal rule was stored, pinning the group to today\'s default');
  assert.strictEqual(Object.keys(res.refusedSettings).length, 0, 'and it is not a refusal');
  assert.ok(res.unchangedSettings.chunkDurationMin,
    'nor is it silently dropped: ' + JSON.stringify(res.unchangedSettings));
  assert.ok(!res.container.rules.chunkDurationMin, 'the record must not hold it');
});

check('the refusal table the client renders is the one the server refuses with', () => {
  // The Inspector's group scope refuses a pre-read switch in the SERVER's words
  // (`paramRegistryView.containerRefusals`, published with the settings reply)
  // and keeps no copy of them, so the reply must carry this exact object.
  const view = rules.buildParamRegistryView({}, null);
  assert.strictEqual(view.containerRefusals, rules.CONTAINER_TIER_REFUSALS,
    'the settings reply carries a different table than the read path uses');
  ['hasPreread', 'hasReview', 'skipPreread', 'skipReview'].forEach((k) => {
    assert.ok(view.containerRefusals[k], k + ' has no refusal reason for the client to show');
  });
});

check('and the read path drops those names from a record that already holds them', () => {
  // The same vocabulary on the way IN: a record written by an older build (or
  // by a name nothing reads) must not resolve a value into the plan.
  const rec = rules.createContainerRecord({
    id: 'grp_old', name: 'Old', rules: { chunkDurationMin: 60, skipPreread: true, nonsense: 7 }
  });
  assert.strictEqual(rec.rules.chunkDurationMin, 60);
  assert.ok(!('skipPreread' in rec.rules), 'a group still holds a pre-read switch: ' + JSON.stringify(rec.rules));
  assert.ok(!('nonsense' in rec.rules), 'a group still holds a name nothing reads');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);