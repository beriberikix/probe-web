// Check the internal links of a built site: every <a href> on every page has to stay under the
// base path, name a file that was built, and, with a #fragment, name an id on that page.
//
//   node scripts/check-links.mjs <base> <dir> [dir…]
//
// Pages are read from the first directory. The others only add files that links may point to,
// for a docs build whose apps are in another directory. VitePress checks links between its own
// pages, but not links with a `target` or links to the apps.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const [base, ...dirs] = process.argv.slice(2);
if (!base?.startsWith('/') || !base.endsWith('/') || !dirs.length) {
  console.error('usage: check-links.mjs </base/> <dir> [dir…]');
  process.exit(2);
}

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const isFile = (path) => existsSync(path) && statSync(path).isFile();

/** The built file a site path is served from, the way GitHub Pages resolves it. */
function resolve(path) {
  for (const dir of dirs) {
    for (const file of [join(dir, path), join(dir, `${path}.html`), join(dir, path, 'index.html')]) {
      if (isFile(file)) return file;
    }
  }
  return null;
}

const idsOf = new Map();
function ids(file) {
  if (!idsOf.has(file)) {
    const html = readFileSync(file, 'utf8');
    idsOf.set(file, new Set([...html.matchAll(/\sid="([^"]*)"/g)].map((m) => decode(m[1]))));
  }
  return idsOf.get(file);
}

const pages = readdirSync(dirs[0], { recursive: true }).filter((f) => f.endsWith('.html'));
const problems = new Map();
let links = 0;
for (const page of pages) {
  const url = new URL(base + page.split(sep).join('/').replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, ''), 'http://site');
  const html = readFileSync(join(dirs[0], page), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  for (const [, raw] of html.matchAll(/<a\b[^>]*?\shref="([^"]*)"/g)) {
    const target = new URL(decode(raw), url);
    if (target.origin !== url.origin) continue;
    links++;
    let problem;
    if (!target.pathname.startsWith(base)) problem = `is outside ${base}`;
    else {
      const file = resolve(decodeURIComponent(target.pathname.slice(base.length)));
      const id = decodeURIComponent(target.hash.slice(1));
      if (!file) problem = 'does not exist';
      else if (id && file.endsWith('.html') && !ids(file).has(id)) problem = 'has no such heading';
    }
    if (!problem) continue;
    const key = `${target.pathname}${target.hash} ${problem}`;
    problems.set(key, (problems.get(key) ?? new Set()).add(relative('.', join(dirs[0], page))));
  }
}

for (const [problem, from] of problems) {
  console.error(`${problem}, linked from ${[...from].slice(0, 5).join(', ')}${from.size > 5 ? ` and ${from.size - 5} more` : ''}`);
}
if (!pages.length || problems.size) {
  console.error(pages.length ? `${problems.size} broken links` : `no pages in ${dirs[0]}`);
  process.exit(1);
}
console.log(`${links} internal links on ${pages.length} pages are good`);
