/* strip-backend (speed S5, 2026-09-26): a push folder with the backend's comments and whitespace removed.

   Google parses every backend file on every call. scratch_inspect/*.js is 2.0 MB, about half of it comments; this
   writes the same code without them (esbuild minifyWhitespace, names untouched, no bundling, one file in = one file
   out) to scratch/gas_push/, with webapp.html and appsscript.json copied as they are and a .clasp.json pointing at
   the same script. The source keeps its comments; probes and the dev loader keep reading scratch_inspect/.

   node scripts/strip-backend.mjs            (from adaptive_study_scheduler/)
   then: cd ../scratch/gas_push && npx clasp push --force */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { execFileSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, '..', '..');
const SRC = path.join(REPO, 'scratch_inspect');
const OUT = path.join(REPO, 'scratch', 'gas_push');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let before = 0, after = 0;
for (const f of fs.readdirSync(SRC)) {
  const from = path.join(SRC, f);
  if (!fs.statSync(from).isFile()) continue;
  if (f.endsWith('.js')) {
    const src = fs.readFileSync(from, 'utf8');
    const out = esbuild.transformSync(src, { loader: 'js', minifyWhitespace: true, legalComments: 'none', charset: 'utf8' }).code;
    // the transform must keep every top-level name: Apps Script calls them by name
    const names = (s) => new Set((s.match(/^(?:function\s+([A-Za-z_$][\w$]*)|var\s+([A-Za-z_$][\w$]*))/gm) || []).map((x) => x.replace(/^(function|var)\s+/, '')));
    const want = names(src);
    for (const n of want) {
      if (!new RegExp('(?:^|[;}\\s])(?:function ' + n.replace(/\$/g, '\\$') + '\\(|var ' + n.replace(/\$/g, '\\$') + '\\b)').test(out)) {
        throw new Error(f + ': top-level "' + n + '" is missing after stripping; not writing a push folder.');
      }
    }
    fs.writeFileSync(path.join(OUT, f), out);
    before += src.length; after += out.length;
  } else if (f.endsWith('.html') || f === 'appsscript.json') {
    fs.copyFileSync(from, path.join(OUT, f));
  }
}
/* THE BUILD STAMP (2026-10-01): which commit this push is, so the live app and every scheduled run can say which code
   they ran (opsRecordRun, get_ops_health). A week of triggers bound to an old version went unseen without it. */
{
  const git = (args) => { try { return execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' }).trim(); } catch (e) { return ''; } };
  const sha = git(['rev-parse', '--short', 'HEAD']) || 'unknown';
  const dirty = git(['status', '--porcelain', '--', 'scratch_inspect', 'adaptive_study_scheduler/src']).length > 0;
  const stamp = { sha, dirty, at: new Date().toISOString() };
  fs.writeFileSync(path.join(OUT, 'build_info.js'), 'var STUDYFLOW_BUILD = ' + JSON.stringify(stamp) + ';' + String.fromCharCode(10));
  console.log('build stamp: ' + JSON.stringify(stamp));
}
const clasp = JSON.parse(fs.readFileSync(path.join(REPO, '.clasp.json'), 'utf8'));
clasp.rootDir = '.';
fs.writeFileSync(path.join(OUT, '.clasp.json'), JSON.stringify(clasp, null, 2));
console.log('stripped backend: ' + before + ' -> ' + after + ' bytes (' + Math.round((1 - after / before) * 100) + '% smaller) in ' + OUT);
