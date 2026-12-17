/* ============================================================
   _harness_scan.js — mask JavaScript source, soundly.
   ============================================================
   Several suites in this repo answer questions of the form "does this file
   still contain X?" where X must be found in CODE only (a knob read, a literal
   typed into a string) and not in a COMMENT (the docblock that explains the
   fix). The obvious tool is a pair of regexes. The obvious tool is wrong.

   MEASURED 2026-09-17, on this tree:

     scratch/test_settings_reach_readers.js:442 stripCommentsAndStrings
       module2_generator.js   1980 raw lines ->  417 stripped  (79% deleted)
       module5b_debt.js       1775 raw lines -> 1238 stripped
       test_utils.js          aligned, but NEAR_TERM_DAYS at line 2929 is gone
       MAX_CATCHUP_BLOCKS_PER_DAY: 0 of its 2 raw occurrences survive

   The cause is one construct, repeated across those files:

       pDesc.match(/https?:\/\/[^\s\)\"\>]+/g)

   A regex literal containing an escaped quote. A regex-based string-masker
   sees the `//` inside it and deletes to end of line INCLUDING the closing
   quote, so the next quote opens a string that never closes and the rest of
   the file is consumed. Two of the three suites that use such a masker align
   raw against masked BY LINE INDEX, so after the collapse they were comparing
   line 40 of the real file against line 40 of a file that had lost 1,500
   lines. They passed. A scanner that cannot fail certifies everything.

   THIS FILE
   ---------
   One single-pass scanner, shared. It tracks state -- in string, in template,
   in line comment, in block comment, in regex literal, in regex character
   class -- so it cannot be fooled by a quote-shaped character in the wrong
   context. Masking is a SUBSTITUTION: the output is exactly as long as the
   input and has exactly as many newlines, so masked and raw can be indexed by
   the same line number. `audit()` below asserts both, plus the invariant that
   no code identifier is lost, which is the check that would have caught the
   collapse above the moment it happened.

   Distinguishing `/` division from `/` regex-start needs the previous token,
   which a regex cannot see. The heuristic used is the standard one: a `/`
   starts a regex unless the last significant character is one that can end an
   expression (`)`, `]`, an identifier, a digit, a closing quote) -- with the
   keyword exception, since `return /x/` is a regex and `a / b` is not. It is
   applied only when a regex terminator is actually found before the end of the
   line, so a misjudged division degrades to "treat as division", never to a
   runaway.
   ============================================================ */
'use strict';

const WORD = /[A-Za-z0-9_$]/;

/* Keywords whose `/` operand is a regex, not a division. Deliberately short:
   `this`, `true`, `null`, `undefined` are VALUES and take division. */
const REGEX_AFTER_KEYWORD = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'case', 'do', 'else', 'yield', 'await', 'throw'
]);

/* A `/` may start a regex when the previous significant character cannot end
   an expression. */
const DIVISION_TAIL = new Set([')', ']', '}', '"', "'", '`', '_', '$']);

/**
 * If a regex literal starts at `i` (where src[i] === '/'), return the index
 * just past it and its flags, or -1 when this is not a regex after all.
 * A newline inside a regex literal is a syntax error in JavaScript, so hitting
 * one is the reliable signal that this `/` was a division.
 */
function regexEnd(src, i) {
  let j = i + 1;
  let inClass = false;
  while (j < src.length) {
    const c = src[j];
    if (c === '\n' || c === '\r') return -1;
    if (c === '\\') { j += 2; continue; }
    if (c === '[') { inClass = true; j++; continue; }
    if (c === ']') { inClass = false; j++; continue; }
    if (c === '/' && !inClass) {
      j++;
      while (j < src.length && /[a-z]/i.test(src[j])) j++;
      return j;
    }
    j++;
  }
  return -1;
}

/**
 * Mask `src`, replacing the parts you asked to hide with spaces of the SAME
 * LENGTH. Newlines are never replaced, so line N of the result is line N of
 * the input and the two can be indexed together.
 *
 * @param {string} src
 * @param {{keepStrings?: boolean, keepTemplates?: boolean}} [opts]
 *        keepStrings:   true masks comments only (the mode for finding a
 *                       literal that lives inside a string); false (default)
 *                       masks strings too.
 *        keepTemplates: leave the INSIDES of `template literals` visible even
 *                       when keepStrings is false. A knob interpolated into a
 *                       template is a genuine read of that knob, not a literal,
 *                       so the scan that looks for bare reads wants to see it --
 *                       test_settings_reach_readers.js depends on this, and it
 *                       is why the option exists rather than being folded into
 *                       keepStrings.
 * @returns {string} same length as src, same newline count
 */
function maskJs(src, opts) {
  const keepStrings = !!(opts && opts.keepStrings);
  const keepTemplates = !!(opts && opts.keepTemplates);
  const out = [];
  let mode = null;        // null|"'"|'"'|'`'|'line'|'block'|'regex'
  let prevSig = '';       // last significant char emitted outside comments/strings
  let ident = '';         // the identifier run ending at prevSig, for the keyword test
  let inClass = false;    // inside a [character class] of a regex literal

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const d = src[i + 1];

    if (mode === null) {
      if (c === '/' && d === '/') { mode = 'line'; out.push('  '); i++; continue; }
      if (c === '/' && d === '*') { mode = 'block'; out.push('  '); i++; continue; }
      if (c === '/') {
        const endsExpression = prevSig !== '' &&
          (WORD.test(prevSig) || DIVISION_TAIL.has(prevSig) || prevSig === '.');
        const isRegex = !endsExpression || REGEX_AFTER_KEYWORD.has(ident);
        if (isRegex) {
          const end = regexEnd(src, i);
          if (end !== -1) {
            mode = 'regex'; inClass = false; out.push('/'); ident = '';
            continue;
          }
        }
        out.push(c);
        if (!/\s/.test(c)) { prevSig = c; ident = ''; }
        continue;
      }
      if (c === "'" || c === '"' || c === '`') { mode = c; out.push(c); continue; }
      out.push(c);
      if (!/\s/.test(c)) {
        prevSig = c;
        ident = WORD.test(c) ? ident + c : '';
      } else if (c === '\n') {
        ident = '';
      }
      continue;
    }

    if (mode === 'line') {
      if (c === '\n') { mode = null; out.push(c); ident = ''; }
      else out.push(' ');
      continue;
    }
    if (mode === 'block') {
      if (c === '*' && d === '/') { mode = null; out.push('  '); i++; continue; }
      out.push(c === '\n' ? '\n' : ' ');
      continue;
    }
    if (mode === 'regex') {
      if (c === '\\') { out.push('  '); i++; continue; }
      /* A class has to be tracked here as well as in regexEnd, and forgetting
         that was a real bug: `/[/"]/g` terminated at the slash INSIDE the
         class, leaving `"]/g;` to be read as code -- the `"` then opened a
         string that ran to the next quote in the file. Found by the
         adversarial cases in _probe_stripper_cause.js. */
      if (c === '[') { inClass = true; out.push(' '); continue; }
      if (c === ']') { inClass = false; out.push(' '); continue; }
      if (c === '/' && !inClass) { mode = null; out.push('/'); prevSig = '/'; ident = ''; continue; }
      out.push(c === '\n' ? '\n' : ' ');
      continue;
    }
    /* inside a string or template literal */
    const keep = (mode === '`') ? keepTemplates : keepStrings;
    if (c === '\\') { out.push(keep ? src.substr(i, 2) : '  '); i++; continue; }
    if (c === mode) { mode = null; out.push(c); prevSig = c; ident = ''; continue; }
    out.push(keep || c === '\n' ? c : ' ');
    if (keep && !/\s/.test(c)) prevSig = c;
  }
  return out.join('');
}

/** Comments masked, strings intact. Use to find a literal inside a string. */
function maskComments(src) { return maskJs(src, { keepStrings: true }); }
/** Both masked. Use to find code and only code. */
function maskCode(src) { return maskJs(src, { keepStrings: false }); }
/** Split a masked string into lines, index-aligned with src.split('\n'). */
function maskLines(src, opts) { return maskJs(src, opts).split('\n'); }

/* Identifiers that are grammar, not names. Excluded from the audit. */
const JS_KEYWORDS = new Set(('var let const function return if else for while do break continue new ' +
  'typeof instanceof delete void in of this null true false undefined try catch finally throw ' +
  'switch case default class extends super yield await async static get set import export from ' +
  'as with debugger').split(' '));

/**
 * Would this masker hide something it should not have? Three invariants, all of
 * which the regex masker this replaces violated on real files:
 *
 *   length     masking substitutes characters, it never removes them
 *   lines      newlines are never masked, so raw and masked align by index
 *   identifiers  nothing visible in the fully-masked text is missing from the
 *              comments-only mask, on the same line
 *
 * The two runaways are caught by different halves, which is why both are here.
 * A `maskCode` that swallows a span takes the newlines with it and fails the
 * line check (that is the 1980 -> 417 collapse above). A `maskComments` that
 * swallows a span keeps its newlines if the span ends on one, so the line check
 * can miss it -- the identifier check is what sees that one, because the code
 * visible in `maskCode` at line N has to still be visible at line N.
 * The reverse containment is NOT asserted and must not be: identifiers that
 * live inside string literals are legitimately absent from `maskCode`.
 *
 * @returns {{ok:boolean, problems:string[]}}
 */
function audit(src, name) {
  const problems = [];
  const tag = name || 'source';

  const code = maskCode(src);
  const comments = maskComments(src);

  if (code.length !== src.length) {
    problems.push(tag + ': maskCode returned ' + code.length + ' chars for a '
      + src.length + '-char file');
  }
  if (comments.length !== src.length) {
    problems.push(tag + ': maskComments returned ' + comments.length + ' chars for a '
      + src.length + '-char file');
  }
  const rawLines = src.split('\n');
  const codeLines = code.split('\n');
  const commentLines = comments.split('\n');
  if (codeLines.length !== rawLines.length) {
    problems.push(tag + ': maskCode returned ' + codeLines.length + ' lines for a '
      + rawLines.length + '-line file');
  }
  if (commentLines.length !== rawLines.length) {
    problems.push(tag + ': maskComments returned ' + commentLines.length + ' lines for a '
      + rawLines.length + '-line file');
  }
  if (problems.length) return { ok: false, problems };   // alignment is gone; stop

  /* The boundary is on extraction as well as on lookup. Without it this reads
     the `x80` out of the hex literal `0x80` (assignment_state.js:3065) and then
     cannot find a standalone `x80` to match it against -- a false report of a
     lost identifier, which is worse than no report at all. */
  const IDENT = /(?<![\w$])[A-Za-z_$][A-Za-z0-9_$]*/g;
  const seen = new Set();
  const lost = [];
  for (let n = 0; n < codeLines.length; n++) {
    let m;
    IDENT.lastIndex = 0;
    while ((m = IDENT.exec(codeLines[n])) !== null) {
      const id = m[0];
      if (JS_KEYWORDS.has(id)) continue;
      const key = n + ':' + id;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!new RegExp('(?<![\\w$])' + id.replace(/\$/g, '\\$') + '(?![\\w$])').test(commentLines[n])) {
        lost.push((n + 1) + ':' + id);
      }
    }
  }
  if (lost.length) {
    problems.push(tag + ': ' + lost.length + ' identifier(s) gone from the masked '
      + 'text at the same line -- the masker ran away. First: ' + lost.slice(0, 5).join(', '));
  }
  return { ok: problems.length === 0, problems };
}

/**
 * The line ranges of every FUNCTION BODY in masked source, innermost last.
 *
 * Why this exists: a scan that flags "the bare name KNOB appears on this line"
 * cannot tell a compiled-in global from a local that was correctly resolved a
 * few lines above. module5b_debt.js does exactly that --
 *
 *     var NEAR_TERM_DAYS = (typeof resolveBoundaryParam === 'function')
 *       ? resolveBoundaryParam('NEAR_TERM_DAYS', ...) : 3;      // line 1392
 *     ...
 *     for (var d = 0; d < NEAR_TERM_DAYS; d++) {                 // line 1464
 *
 * -- and the resolver call is on the NEXT line from the declaration, so a
 * line-local exemption list cannot see it either. Reads of a name that the
 * enclosing function declares are reads of that local, whatever the local was
 * assigned. That is the language's rule, so it is a general rule here rather
 * than a per-file exemption; see test_settings_reach_readers.js §4.
 *
 * A plain block (`if`, `for`, a bare `{`) is NOT a function body and does not
 * bound a scope: the read above is inside two for-loops and is still governed
 * by the function that declares it.
 *
 * @param {string} masked  comments and strings masked (maskCode), so every
 *                         brace in it is real
 * @returns {Array<{startLine:number, endLine:number, start:number, end:number}>}
 *          1-based inclusive line ranges
 */
function functionBodies(masked) {
  /* A `{` opens a function body when the text since the last statement
     boundary before it names `function` or ends in an arrow. ES5 throughout
     this codebase, so `function name(args) {` and `function (args) {` are the
     shapes that matter; a method shorthand would be missed, and missing one
     falls back to the enclosing function's scope, which is the permissive
     direction -- it can hide an offence, never invent one. */
  const bodies = [];
  const stack = [];
  let line = 1;
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i];
    if (c === '\n') { line++; continue; }
    if (c === '{') {
      let k = i - 1;
      while (k >= 0 && /\s/.test(masked[k])) k--;
      /* Start BELOW k: for `function foo(a) {` the character before the brace
         is the `)` of the parameter list, and starting the scan there stops it
         immediately on a character that is in the stop set -- head would be
         empty and every function in the file would be classified as a plain
         block. */
      let j = k - 1;
      while (j >= 0 && ';{})'.indexOf(masked[j]) === -1) j--;
      const head = masked.slice(j + 1, k + 1);
      const isFn = /\bfunction\b/.test(head) || /=>\s*$/.test(head);
      stack.push({ line: line, isFn: isFn, start: i });
      continue;
    }
    if (c === '}') {
      const open = stack.pop();
      if (open && open.isFn) {
        bodies.push({ startLine: open.line, endLine: line,
                      start: open.start, end: i + 1 });
      }
    }
  }
  bodies.sort((a, b) => (a.startLine - b.startLine) || (b.endLine - a.endLine));
  return bodies;
}

/**
 * The innermost function body containing `line`, or null when the line is at
 * file scope. Returns the range object from functionBodies.
 */
function enclosingFunction(bodies, line) {
  let best = null;
  for (const b of bodies) {
    if (line < b.startLine || line > b.endLine) continue;
    if (!best || (b.endLine - b.startLine) < (best.endLine - best.startLine)) best = b;
  }
  return best;
}

module.exports = { maskJs, maskComments, maskCode, maskLines, audit,
                   regexEnd, functionBodies, enclosingFunction };
