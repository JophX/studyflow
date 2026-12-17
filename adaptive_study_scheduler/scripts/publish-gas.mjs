/**
 * Publishes the single-file Vite build into the Google Apps Script push target.
 *
 * `scratch_inspect/webapp.html` is the file clasp uploads as the project's
 * `webapp` HtmlService file, so once pushed THIS FILE IS PRODUCTION.
 *
 * The checks below exist because both failure modes have already happened:
 *   - a build that still referenced /assets/* by absolute path (blank under GAS)
 *   - a file at this path that was not a build output at all (the @232 outage)
 */
import { copyFileSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '..', 'dist', 'index.html');
const dst = resolve(here, '..', '..', 'scratch_inspect', 'webapp.html');

const html = readFileSync(src, 'utf8');

// 1. No external asset references. Under Apps Script, /assets/* does not resolve.
const external = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/gi)]
  .map((m) => m[1])
  .filter((u) => !/^(https?:|data:)/i.test(u));
if (external.length) {
  console.error('Refusing to publish: build still references external assets:');
  for (const u of external.slice(0, 5)) console.error('  - ' + u);
  process.exit(1);
}

// 2. The React mount point must survive bundling.
if (!/id="root"/.test(html)) {
  console.error('Refusing to publish: no #root mount point in the build.');
  process.exit(1);
}

// 3. Must actually be a built bundle, not a stray hand-authored file.
if (html.length < 200_000) {
  console.error(
    `Refusing to publish: build is only ${html.length} bytes. ` +
      'A real single-file bundle is ~1.1 MB — this looks like an unbundled page, ' +
      'which is the shape that took production down at version 232.'
  );
  process.exit(1);
}

copyFileSync(src, dst);
console.log(`Published ${statSync(dst).size.toLocaleString()} bytes to ${dst}`);
console.log('Next: npx clasp push --force  (from the repo root; plain push silently skips), then deploy.');
