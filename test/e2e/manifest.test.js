import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { repoRoot } from './helpers.js';

test('production manifest has the specified permissions and CSP without test hooks', async () => {
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: repoRoot, stdio: 'inherit' });
  const dist = resolve(repoRoot, 'dist');
  const manifest = JSON.parse(await readFile(resolve(dist, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(await readFile(resolve(repoRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '0.1.3');
  assert.equal(pkg.version, '0.1.3');
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage']);
  assert.deepEqual(manifest.optional_host_permissions, ['<all_urls>']);
  assert.equal(Object.hasOwn(manifest, 'host_permissions'), false);
  assert.equal(Object.hasOwn(manifest, 'content_scripts'), false);
  assert.equal(manifest.content_security_policy.extension_pages,
    "default-src 'self'; script-src 'self'; object-src 'none'; connect-src 'none'; img-src 'self' data:; style-src 'self'");
  const background = await readFile(resolve(dist, manifest.background.service_worker), 'utf8');
  assert.doesNotMatch(background, /__ujTest/);
});

test('test manifest grants exactly the two HTTP fixture hosts and file URLs', async () => {
  execFileSync(process.execPath, ['scripts/build.mjs', '--test'], { cwd: repoRoot, stdio: 'inherit' });
  const manifest = JSON.parse(await readFile(resolve(repoRoot, 'dist-test/manifest.json'), 'utf8'));
  assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1/*', 'http://localhost/*', 'file:///*']);
});
