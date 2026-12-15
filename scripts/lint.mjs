import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { transform } from 'esbuild';
import { CHECKOUT_URL_PREFIX } from '../src/core/actions.js';

const CSP = "default-src 'self'; script-src 'self'; object-src 'none'; connect-src 'none'; img-src 'self' data:; style-src 'self'";
const testOrigins = ['http://127.0.0.1/*', 'http://localhost/*', 'file:///*'];
const forbiddenApi = /\b(?:fetch|eval)\s*\(|\b(?:XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\b|\bnew\s+Function\b/;

async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const result = await Promise.all(entries.map(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : path;
  }));
  return result.flat();
}

async function checkDist(dir, paths, test) {
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage']);
  assert.deepEqual(manifest.optional_host_permissions, ['<all_urls>']);
  assert.equal(manifest.content_security_policy.extension_pages, CSP);
  assert.ok(!Object.hasOwn(manifest, 'content_scripts'));
  if (test) assert.deepEqual(manifest.host_permissions, testOrigins);
  else assert.ok(!Object.hasOwn(manifest, 'host_permissions'));

  for (const path of paths.filter(path => /\.(?:js|html|css)$/.test(path))) {
    const source = await readFile(path, 'utf8');
    // Let esbuild remove JS comments so that strings and regular expressions
    // containing comment markers still get checked.
    const code = path.endsWith('.js')
      ? (await transform(source, { minifyWhitespace: true, legalComments: 'none' })).code
      : source.replace(path.endsWith('.html') ? /<!--[\s\S]*?-->/g : /\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(code, forbiddenApi, `Forbidden API in ${path}`);
    let checked = test
      ? testOrigins.reduce((result, origin) => result.replaceAll(JSON.stringify(origin), ''), code)
      : code;
    if (path === join(dir, manifest.background.service_worker)) {
      checked = checked.replace(JSON.stringify(CHECKOUT_URL_PREFIX), '');
    }
    assert.doesNotMatch(checked, /https?:\/\//i, `Remote URL in ${path}`);
    if (!test) assert.doesNotMatch(code, /__ujTest/, `Test hook in ${path}`);
  }
}

const [source, scripts, tests, production, testBuild] = await Promise.all([
  files('src'), files('scripts'), files('test'), files('dist'),
  files('dist-test').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  }),
]);
for (const path of [...source, ...scripts, ...tests, ...production, ...(testBuild ?? [])]) {
  if (/\.[cm]?js$/.test(path)) execFileSync(process.execPath, ['--check', path], { stdio: 'inherit' });
}
await checkDist('dist', production, false);
if (testBuild) await checkDist('dist-test', testBuild, true);
console.log('Syntax and extension trust checks passed.');
