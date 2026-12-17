/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   CLASSIFIER: the one door for "what is this calendar item, and how sure are we?"  (P3-1)

   WHY. "What kind of thing is this?" was answered by ~40 regexes in six files, with no confidence, no runner-up
   and an ASCII/Swedish-only idea of a word boundary. What that produced: a title containing two types' words was
   silently the FIRST type in the table ("Midterm review lecture" was an exam and got a 20-hour study plan);
   "Re-exam", "Resit" and "Omprov" were not resits; decomposed accents (what macOS and some Canvas exports send)
   and full-width digits were invisible; and an unrecognised item quietly became whatever the fallback said.

   classifyItem never guesses silently. Every verdict carries:
       kindId, kindConf   'high' (one type, one of its words) | 'medium' (only a raw pattern, or a resit marker
                          with no type word) | 'low' (nothing matched, two types matched, or an exam word sits in
                          a title that is about PREPARING for the exam)
       runnerUp           the second type that also matched, or null
       isResit            a resit marker is present (the vocabulary is a user setting, not a fixed regex)
       courseId/Conf      the ENROLLED course the title explicitly names, or null. It can never name a course the
                          user is not enrolled in, so it can never mint one.
       evidence, flags    what decided it; 'unclassified', 'ambiguous_type', 'exam_mention_only',
                          'resit_marker_only'
   LOW means: do not act on it, queue it for triage (P3-3). The type table stays the user's; this wraps it, and
   returns ALL matching types where matchNamedEventType returns the first.

   Pure: it reads settings, it writes nothing. Unicode-aware: text is NFKC-normalised (decomposed accents,
   full-width digits, non-breaking spaces) and a word boundary is "not a letter or number in any script".
   Helper names carry the _cl prefix: scratch/test_declaration_scope.js is name-based (see FINDINGS B-16).
   Pinned by scratch/overhaul/probe_p3_corpus.js and its corpus.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */

/* User-editable vocabularies. A stored property REPLACES the shipped list (it is the user's list, shown
   pre-filled in settings), so a user can remove a word as well as add one. */
var CLASSIFIER_RESIT_MARKERS_PROP = 'CLASSIFIER_RESIT_MARKERS';
var CLASSIFIER_PREP_MARKERS_PROP = 'CLASSIFIER_PREP_MARKERS';
var CLASSIFIER_DEFAULT_RESIT_MARKERS = ['omtentamen', 'omtenta', 'omprov', 'komplettering', 're-exam', 're exam', 'reexam',
  'resit', 're-sit', 'retake', 're-take', 'nachklausur', 'wiederholungsklausur'];
/* Words that say a title is ABOUT an exam (preparing for it, reviewing it) rather than being it. */
var CLASSIFIER_DEFAULT_PREP_MARKERS = ['inför', 'genomgång', 'repetition', 'förberedelse', 'tentaplugg', 'prep',
  'preparation', 'review', 'revision', 'practice', 'mock', 'gamla tentor'];

var _clMarkerCache = null;

/** Drop the per-execution vocabulary cache (after a settings write, or in a probe). */
function invalidateClassifierCache() { _clMarkerCache = null; }

function _clReadList(prop, fallback) {
  try {
    var store = (typeof _readerProps === 'function') ? _readerProps()
      : ((typeof PropertiesService !== 'undefined') ? PropertiesService.getScriptProperties() : null);
    var raw = store ? store.getProperty(prop) : null;
    if (raw) {
      var parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        var clean = parsed.map(function (x) { return String(x == null ? '' : x).trim(); }).filter(Boolean);
        return clean;
      }
    }
  } catch (e) { /* an unreadable setting falls back to the shipped list */ }
  return fallback.slice();
}

function _clMarkers() {
  if (!_clMarkerCache) {
    _clMarkerCache = {
      resit: _clReadList(CLASSIFIER_RESIT_MARKERS_PROP, CLASSIFIER_DEFAULT_RESIT_MARKERS),
      prep: _clReadList(CLASSIFIER_PREP_MARKERS_PROP, CLASSIFIER_DEFAULT_PREP_MARKERS)
    };
  }
  return _clMarkerCache;
}

/** NFKC-normalise: composes decomposed accents, folds full-width forms, turns non-breaking spaces into spaces. */
function classifierNormalize(text) {
  var s = String(text == null ? '' : text);
  if (typeof s.normalize === 'function') s = s.normalize('NFKC');
  return s.replace(/[  -​ 　]/g, ' ');
}

function _clEscape(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/**
 * Does `phrase` occur in `text` as a whole word/phrase? Case-insensitive, Unicode-aware: a boundary is anything
 * that is not a letter, number or underscore in ANY script, so "Tentaméns" does not contain "tenta", while
 * "「lab」" and an emoji next to a word do. Spaces inside a phrase match any run of whitespace.
 */
/* The shortest keyword that may be the head of a compound word (X2). 5 lets "tenta" head "Hemtenta" and keeps
   three- and four-letter keywords ("lab", "lunch" is 5 but is a personal type, where "Frukostlunch" is still lunch)
   from matching inside unrelated words. */
var CLASSIFIER_COMPOUND_HEAD_MIN = 5;

function classifierBoundaryMatch(text, phrase, allowCompound) {
  var t = classifierNormalize(text);
  var p = classifierNormalize(phrase).trim();
  if (!p) return false;
  var cacheKey = (allowCompound ? 'c|' : 's|') + p;
  var re = _clPhraseRe[cacheKey];
  if (re === undefined) {
    var body = p.split(/\s+/).map(_clEscape).join('\\s+');
    /* A phrase that ENDS IN A LETTER may be followed directly by digits: "lab" matches "Lab3" and "講義" matches
       "講義3", titles that write the number without a space (common in CJK, Cyrillic and short Latin forms). Without
       this no keyword could ever recognise them, and a Triage answer about "講義3" could not stick (B-26). A phrase
       ending in a digit keeps the strict boundary, so "lab 1" still does not match "lab 10"; the left boundary is
       unchanged, so "dv" does not match inside "5DV200". */
    var tail = /\p{L}$/u.test(p) ? '(?![\\p{L}_])' : '(?![\\p{L}\\p{N}_])';
    /* A COMPOUND IS RECOGNISED BY ITS HEAD (X2). Swedish, German, Dutch and Finnish write compounds as one word, and
       the LAST part is what the thing is: a "Papperstentamen" is a tentamen, a "Räkneövning" an övning. Whole-word
       matching (F-15) missed them all; the production Matris exam sat unrecognised. So a single-word keyword of at
       least CLASSIFIER_COMPOUND_HEAD_MIN letters may also END a longer word. The tail is unchanged, so the keyword
       must still end the word ("Tentamensanmälan", exam registration, is not an exam), and a short keyword stays
       whole-word ("lab" does not match "Kollab"). */
    var head = (allowCompound && /^\p{L}+$/u.test(p) && Array.from(p).length >= CLASSIFIER_COMPOUND_HEAD_MIN) ? '(?<![\\p{N}_])' : '(?<![\\p{L}\\p{N}_])';
    try { re = new RegExp(head + body + tail, 'iu'); } catch (e) { re = null; }
    _clPhraseRe[cacheKey] = re;
  }
  return re ? re.test(t) : false;
}

/* Compiled phrase patterns. Every call site now asks the classifier (P3-2), several of them inside loops over a
   calendar, so a phrase is compiled once per execution rather than once per title per keyword. The patterns
   carry no g flag, so reusing one is stateless. */
var _clPhraseRe = {};

function _clFirstWord(text, list, allowCompound) {
  for (var i = 0; i < list.length; i++) if (classifierBoundaryMatch(text, list[i], allowCompound)) return list[i];
  return null;
}

/**
 * Classify one calendar item.
 * @param {string} title
 * @param {Object} [opts] reserved (description, source, startMs) so call sites do not change when they are used
 * @return {{kindId:string, kindConf:string, runnerUp:(Object|null), isResit:boolean, resitMarker:(string|null),
 *           courseId:(string|null), courseConf:string, evidence:Array, flags:Array, text:string}}
 */
function classifyItem(title, opts) {
  var text = classifierNormalize(title).trim();
  var flags = [];
  var evidence = [];
  var verdict = { kindId: null, kindConf: 'low', runnerUp: null, isResit: false, resitMarker: null,
    courseId: null, courseConf: 'none', evidence: evidence, flags: flags, text: text };

  // a study block the app wrote is not a calendar item to classify
  if (/^🎯|\[STUDY\]|\bDeep Work\b/i.test(text)) {
    verdict.kindId = 'study'; verdict.kindConf = 'high';
    evidence.push({ rule: 'study_block' });
    return verdict;
  }

  var markers = _clMarkers();
  var resitWord = text ? _clFirstWord(text, markers.resit) : null;
  if (resitWord) { verdict.isResit = true; verdict.resitMarker = resitWord; }

  /* THE STUDENT'S WORD FIRST (triage.js userKindForTitle): "this item is a seminar" outranks every keyword. The old
     rule let an answer fill only a title no type matched, so a title saying "Examination" was an exam for good. */
  var yours = (typeof userKindForTitle === 'function') ? userKindForTitle(title) : null;
  if (yours && getEventTypes().byId[yours]) {
    /* ...including over the resit marker: a re-exam the student says is an exam is the one they prepare for (a course
       taken only for its re-examination), so it is work like a first sitting. */
    verdict.isResit = false; verdict.resitMarker = null;
    verdict.kindId = yours; verdict.kindConf = 'high';
    flags.push('user_decision');
    evidence.push({ rule: 'user_decision', via: 'you' });
    return verdict;
  }

  // every type that claims the title, in table order
  var matches = [];
  if (text) {
    var types = getEventTypes();
    for (var i = 0; i < types.list.length; i++) {
      var cat = types.list[i];
      var kw = _clFirstWord(text, cat.keywords || []);
      var pat = null;
      if (!kw && Array.isArray(cat.patterns)) {
        var rawPatterns = cat.patterns.slice((cat.keywords && cat.keywords.length) ? 1 : 0);
        for (var pi = 0; pi < rawPatterns.length && !pat; pi++) {
          try { if (rawPatterns[pi].test(text)) pat = String(rawPatterns[pi].source).slice(0, 40); } catch (e) { /* a bad user pattern matches nothing */ }
        }
      }
      if (kw || pat) matches.push({ kindId: cat.id, order: cat.order, isExam: cat.isExam === true, by: kw ? 'keyword' : 'pattern', via: kw || pat });
    }
    /* Only when no type names a word of the title itself: the head of a compound word (X2). Whole words first, so a
       type that lists the whole compound ("hemtenta", a hand-in) is never outvoted by one that only matches its
       head ("tenta", an exam). */
    if (matches.length === 0) {
      for (var ci = 0; ci < types.list.length; ci++) {
        var ccat = types.list[ci];
        var ckw = _clFirstWord(text, ccat.keywords || [], true);
        if (ckw) matches.push({ kindId: ccat.id, order: ccat.order, isExam: ccat.isExam === true, by: 'compound', via: ckw });
      }
    }
  }
  matches.forEach(function (m) { evidence.push({ rule: m.by, type: m.kindId, via: m.via }); });

  if (matches.length === 0) {
    if (verdict.isResit) {
      // a resit marker with no type word: it is an exam sitting, but only a marker says so
      verdict.kindId = 'exam'; verdict.kindConf = 'medium';
      flags.push('resit_marker_only');
      evidence.push({ rule: 'resit_marker', via: verdict.resitMarker });
    } else {
      /* No type matched: the user may already have said what this title group is, in the Triage inbox (B-26). That
         answer covers titles no keyword can express ("第3回"), and never overrides a type that DID match. An
         "ignored" answer leaves the title unclassified, which is what ignoring means. */
      var feedDecision = (typeof triageFeedKindDecision === 'function') ? triageFeedKindDecision(text) : null;
      var decidedType = feedDecision && feedDecision.kindId ? getEventTypes().byId[feedDecision.kindId] : null;
      if (decidedType) {
        verdict.kindId = feedDecision.kindId;
        verdict.kindConf = 'high';
        evidence.push({ rule: 'user_decision', via: 'triage' });
      } else {
        verdict.kindId = getUnclassifiedEventTypeId();
        verdict.kindConf = 'low';
        flags.push('unclassified');
        evidence.push({ rule: 'no_type_matched' });
      }
    }
  } else {
    var primary = matches[0];
    verdict.kindId = primary.kindId;
    verdict.kindConf = (primary.by === 'keyword') ? 'high' : 'medium';
    if (matches.length > 1) {
      verdict.runnerUp = { kindId: matches[1].kindId, by: matches[1].by, via: matches[1].via };
      verdict.kindConf = 'low';
      flags.push('ambiguous_type');
    }
    // an exam word in a title that is about PREPARING for the exam is not the exam
    var mentionsExam = matches.some(function (m) { return m.isExam; });
    var prepWord = mentionsExam ? _clFirstWord(text, markers.prep) : null;
    if (prepWord) {
      verdict.kindConf = 'low';
      flags.push('exam_mention_only');
      evidence.push({ rule: 'prep_marker', via: prepWord });
    }
  }

  // the course the title EXPLICITLY names, and only if the user is enrolled in it (so this can never mint one)
  var named = (typeof getTitleExplicitCourse === 'function') ? getTitleExplicitCourse(text) : null;
  if (named) {
    var tag = (typeof resolveCourseTagFromTitleToken === 'function') ? resolveCourseTagFromTitleToken(named) : named;
    if (tag && typeof isEnrolledCourseTag === 'function' && isEnrolledCourseTag(tag)) {
      verdict.courseId = tag;
      verdict.courseConf = 'high';
      evidence.push({ rule: 'explicit_course', via: tag });
    }
  }
  return verdict;
}

/**
 * Is this title a resit (a second attempt at an exam that already happened)? THE one place the question is
 * answered, over the user's own vocabulary. It replaces /\bomtent(?:a|amen)\b/, copied into seven places, which
 * knew one Swedish word: "Re-exam", "Resit", "Retake", "Omprov" and "Nachklausur" were first sittings to it.
 * (F-11)
 */
function isResitTitle(title) {
  // the student said what it is ("What is this?"): their word, not the marker, decides
  if (typeof userKindForTitle === 'function' && userKindForTitle(title)) return false;
  var text = classifierNormalize(title);
  return !!text && _clFirstWord(text, _clMarkers().resit) !== null;
}

/**
 * Is this piece of work a re-sit (a re-exam, a retake)? One definition for every screen that labels it: the planner's own
 * mark (examRole "resit_prep") or the student's resit vocabulary in its name (isResitTitle). A first sitting is not.
 */
function isResitWork(item) {
  if (!item) return false;
  return item.examRole === 'resit_prep' || isResitTitle(item.title || item.name || '');
}

/**
 * May an EXAM task (the 20-hour preparation runway) be minted for this title? Only when the classifier is sure
 * it IS an exam sitting: an exam-type title, at least medium confidence, not a resit. A title that merely
 * mentions an exam ("Genomgång inför tentamen", "Midterm review lecture") is withheld, not guessed at: the event
 * stays on the calendar and the work is left for the user to confirm. (F-13)
 */
function classifierAllowsExamTask(title) {
  var v = classifyItem(title);
  if (v.isResit || v.kindConf === 'low') return false;
  var types = getEventTypes();
  var cat = types.byId[v.kindId];
  return !!(cat && cat.isExam === true);
}

/**
 * THE DESCRIPTION SAYS WHAT AN OCCASION REALLY IS (2026-09-30, the student: "I have had so much pain when a seminar is
 * getting recognised as an exam"). TimeEdit files an occasion under an ACTIVITY TYPE and names it after that type: AI's
 * "Examination" on 19 Oct is a workshop, its description reads "Assignment 3: Ethics of AI workshop [mandatory]". The
 * classifier read the title only, so the type label made it an exam, with 20 hours of exam preparation.
 *
 * A title the classifier calls an exam (not a resit) is overruled ONLY when a line of the description names an occasion
 * of another, non-exam kind by the student's own Event Types keywords, and no line of it says exam. Returns that line
 * (the occasion's real name), else null. No word is listed here: the kinds and their keywords are the Event Types table.
 * A real sitting's description is a room, a course and a teacher, which are no occasion, so it stays an exam.
 */
function descriptionNamesOtherKind(title, description) {
  if (!title || !description) return null;
  var tv = classifyItem(title);
  var types = getEventTypes();
  var tcat = types.byId[tv.kindId];
  if (tv.isResit || !tcat || tcat.isExam !== true) return null;
  var lines = String(description).split(/\\n|\r?\n/);
  var found = null;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].replace(/\s+/g, ' ').trim();
    if (!line || /^https?:/i.test(line)) continue;
    var v = classifyItem(line);
    var cat = types.byId[v.kindId];
    if (cat && cat.isExam === true) return null;                 // something in it says exam: leave the exam alone
    var rn = v.runnerUp && types.byId[v.runnerUp.kindId];
    if (rn && rn.isExam === true) return null;
    var byKeyword = (v.evidence || []).some(function (e) { return e && e.rule === 'keyword'; });
    /* only a kind that is something you attend or hand in (the type table says: it makes work, can collide, has
       preparation, or is missed lecture material); a teacher's name ("Personal: ...") or a room is no occasion */
    var occasion = !!cat && (cat.createsWork === true || cat.canCollide === true || cat.hasPreread === true || cat.generatesMissedDebt === true);
    if (!found && occasion && byKeyword) found = line.length > 80 ? line.slice(0, 79) + '\u2026' : line;
  }
  return found;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { classifyItem: classifyItem, isResitTitle: isResitTitle, isResitWork: isResitWork, classifierAllowsExamTask: classifierAllowsExamTask, classifierBoundaryMatch: classifierBoundaryMatch,
    classifierNormalize: classifierNormalize, descriptionNamesOtherKind: descriptionNamesOtherKind, invalidateClassifierCache: invalidateClassifierCache };
}
