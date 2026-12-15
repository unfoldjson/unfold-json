import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import {
  getServiceWorker, launchExtension, paint, rawJson, recordRequests, repoRoot,
  robustAction as action, robustRole as role, robustTemp, viewerState,
} from './helpers.js';

const tryIt = page => page.getByRole('button', { name: 'Try it with a sample', exact: true });
const options = page => page.getByRole('link', { name: 'Options', exact: true });
const pinInstruction = page => page.getByText(
  /^(?=.*puzzle[\s\p{Dash_Punctuation}]piece)(?=.*toolbar)(?=.*\bpin\b)(?=.*Unfold JSON)/iu,
);
const formatLine = page => page.getByText(
  /^(?=.*JSON pages)(?=.*format)(?=.*click)(?=.*Unfold JSON)(?=.*\bicon\b)(?=.*automatic)(?=.*Options)/i,
);

async function monitorNetwork(t, context) {
  const recorder = recordRequests(context, { requests: [] }, { allowBrowserPages: true });
  await context.route(/^https?:\/\//i, route => route.abort());
  t.after(() => recorder.assertAllowed());
  return recorder;
}

async function openSession(t) {
  const context = await launchExtension(t);
  const network = await monitorNetwork(t, context);
  const worker = await getServiceWorker(context);
  const page = await context.newPage();
  const url = path => new URL(path, worker.url()).href;
  return { context, network, worker, page, url };
}

async function recordSampleRequests(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  const requests = [];
  // Playwright's page request event omits chrome-extension frame navigations.
  cdp.on('Network.requestWillBeSent', ({ request }) => {
    if (new URL(request.url).pathname === '/sample.json') requests.push([request.method, request.url]);
  });
  return requests;
}

test('welcome assets and unchanged permissions, CSP and version ship in the production build', async t => {
  const dist = join(await robustTemp(t), 'extension');
  execFileSync(process.execPath, ['scripts/build.mjs', '--outdir=' + dist],
    { cwd: repoRoot, stdio: 'inherit' });

  await t.test('manifest', async () => {
    const manifest = JSON.parse(await readFile(join(dist, 'manifest.json'), 'utf8'));
    assert.equal(manifest.version, '0.1.6');
    assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage']);
    assert.deepEqual(manifest.optional_host_permissions, ['<all_urls>']);
    assert.equal(Object.hasOwn(manifest, 'host_permissions'), false);
    assert.equal(Object.hasOwn(manifest, 'optional_permissions'), false);
    assert.equal(manifest.content_security_policy.extension_pages,
      "default-src 'self'; script-src 'self'; object-src 'none'; connect-src 'none'; img-src 'self' data:; style-src 'self'");
  });

  for (const name of ['welcome.html', 'welcome.js', 'sample.json']) {
    await t.test(name, async () => {
      const built = await readFile(join(dist, name));
      const source = await readFile(join(repoRoot, 'src', 'welcome', name));
      assert.ok(built.length > 0 && source.length > 0, 'expected a nonempty source and build output');
      // The script can be bundled, while HTML and the sample are copied verbatim.
      if (name !== 'welcome.js') assert.deepEqual(built, source);
      if (name === 'sample.json') {
        assert.ok(built.length < 20_000, 'sample.json should be under 20 KB');
        const sample = JSON.parse(built);
        const nested = sample && typeof sample === 'object'
          && Object.values(sample).some(value => value && typeof value === 'object');
        assert.ok(nested, 'sample.json should contain nested data');
      }
    });
  }
});

test('a fresh Chromium install opens exactly one welcome tab', async t => {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: ['--enable-unsafe-extension-debugging'],
    ignoreDefaultArgs: ['--disable-extensions'],
  });
  t.after(() => context.close());
  await monitorNetwork(t, context);
  const cdp = await context.browser().newBrowserCDPSession();
  const [page, { id }] = await Promise.all([
    context.waitForEvent('page', { timeout: 5000 }),
    cdp.send('Extensions.loadUnpacked', { path: join(repoRoot, 'dist-test') }),
  ]);
  const url = `chrome-extension://${id}/welcome.html`;
  await page.waitForURL(url, { timeout: 5000 });
  await paint(page);
  assert.equal(context.pages().filter(tab => tab.url() === url).length, 1);
});

test('welcome shows the install instructions, a primary sample button and an Options link', async t => {
  const { page, url } = await openSession(t);
  await page.addInitScript(() => {
    if (location.pathname === '/welcome.html' && chrome.action) delete chrome.action.getUserSettings;
  });
  await page.goto(url('welcome.html'));
  const heading = page.locator('h1');
  assert.equal(await heading.count(), 1);
  await heading.waitFor();
  assert.match(await heading.innerText(), /^(?=.*Unfold JSON)(?=.*installed)/i);
  assert.match(await heading.evaluate(element => getComputedStyle(element).fontFamily), /(?:^|,\s*)serif$/);
  const stylesheets = await page.locator('link[rel="stylesheet"]').evaluateAll(links =>
    links.map(link => link.href));
  assert.ok(stylesheets.includes(url('extension-pages.css')), 'welcome should use the shared page styles');
  await pinInstruction(page).waitFor();
  await tryIt(page).waitFor();
  await formatLine(page).waitFor();
  await options(page).waitFor();
  assert.equal(await options(page).evaluate(link => link.href), url('options.html'));
  assert.ok(await tryIt(page).evaluate(button => button.classList.contains('uj-primary')));
  assert.equal(await page.getByRole('button').count(), 1);
  assert.equal(await page.getByRole('link').count(), 1);

  const text = await page.locator('body').innerText();
  const proMentions = text.match(/\bPro\b/gi) ?? [];
  assert.ok(proMentions.length <= 1, 'expected at most one Pro mention');
  if (proMentions.length) await page.getByText('Pro opens files over 20 MB.', { exact: true }).waitFor();
  assert.doesNotMatch(text, /[$€£¥]\s*\d|\b(?:buy now|upgrade|subscribe|advertisement)\b/i);
  assert.equal(await page.locator('script:not([src]), style, [style]').count(), 0);
  const scripts = await page.locator('script[src]').evaluateAll(elements =>
    elements.map(script => ({ src: script.src, inline: script.textContent.trim() })));
  assert.ok(scripts.some(({ src }) => src === url('welcome.js')), 'welcome should load the bundled script');
  assert.ok(scripts.every(({ inline }) => !inline), 'welcome scripts should have no inline code');
  assert.deepEqual(await page.locator('html').evaluate(root =>
    [root, ...root.querySelectorAll('*')].flatMap(element =>
      element.getAttributeNames().filter(name => /^on[a-z]/i.test(name)))), []);
});

test('Try it loads and renders only the bundled sample in the same tab without HTTP(S)', async t => {
  const { context, network, page, url } = await openSession(t);
  await page.goto(url('welcome.html'));
  network.assertAllowed();

  const newTabs = [];
  context.on('page', tab => newTabs.push(tab));
  const sampleRequests = await recordSampleRequests(context, page);
  await tryIt(page).click();
  await page.waitForURL(url('viewer.html?sample=welcome'));
  network.assertAllowed();

  await viewerState(page, 'ready');
  assert.deepEqual(sampleRequests, [['GET', url('sample.json')]]);
  assert.deepEqual(newTabs, [], 'Try it should navigate the existing tab');
  assert.equal(await page.locator('#source').evaluate(panel => panel.open), false);
  assert.equal(await page.locator('#paste').isVisible(), false);
  await action(page, 'toggle-raw').click();
  const raw = role(page, 'raw');
  await raw.waitFor();
  const sample = JSON.parse(await readFile(join(repoRoot, 'dist-test', 'sample.json'), 'utf8'));
  assert.deepEqual(JSON.parse(await raw.textContent()), sample);
  await paint(page);
  network.assertAllowed();
});

test('other sample query values leave the standalone paste viewer available without loading a sample', async t => {
  const { context, page, url } = await openSession(t);
  const samples = await recordSampleRequests(context, page);
  await page.goto(url('viewer.html?sample=other'));
  await page.locator('#paste').fill(rawJson);
  await page.getByRole('button', { name: 'View JSON', exact: true }).click();
  await viewerState(page, 'ready');
  assert.deepEqual(samples, []);
});

test('welcome reads action pin state on load and refreshes it on focus and visibility', async t => {
  const { page, url } = await openSession(t);
  await page.addInitScript(() => {
    if (location.pathname !== '/welcome.html') return;
    const pin = { isOnToolbar: true, calls: 0 };
    window.ujTestPin = pin;
    chrome.action.getUserSettings = callback => {
      pin.calls++;
      const settings = { isOnToolbar: pin.isOnToolbar };
      if (callback) queueMicrotask(() => callback(settings));
      else return Promise.resolve(settings);
    };
  });
  await page.goto(url('welcome.html'));
  const pinned = page.getByText('Pinned', { exact: true });
  await pinned.waitFor();
  assert.equal(await pinInstruction(page).isVisible(), false);
  assert.ok(await page.evaluate(() => window.ujTestPin.calls > 0));

  await page.evaluate(() => {
    window.ujTestPin.isOnToolbar = false;
    window.dispatchEvent(new Event('focus'));
  });
  await pinInstruction(page).waitFor();
  assert.equal(await pinned.isVisible(), false);

  await page.evaluate(() => {
    window.ujTestPin.isOnToolbar = true;
    // Headless Chromium may keep multiple tabs visible. Exercise the visible event directly.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  });
  await pinned.waitFor();
  assert.equal(await pinInstruction(page).isVisible(), false);
});

function luminance(color) {
  const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color)?.slice(1);
  assert.ok(channels, 'expected an opaque computed RGB colour, got ' + color);
  const [red, green, blue] = channels.map(channel => {
    const srgb = Number(channel) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function assertContrast(foreground, background, minimum, label) {
  const a = luminance(foreground);
  const b = luminance(background);
  const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  assert.ok(ratio >= minimum, `${label} contrast is ${ratio.toFixed(3)}:1, expected ${minimum}:1`);
}

async function checkWelcomeContrast(page, theme) {
  await page.waitForFunction(theme => getComputedStyle(document.documentElement).colorScheme === theme, theme);
  const pro = page.getByText('Pro opens files over 20 MB.', { exact: true });
  const text = [
    ['heading', page.getByRole('heading', { level: 1 })],
    ['pin instruction', pinInstruction(page)],
    ['format instruction', formatLine(page)],
    ['Options link', options(page)],
    ['sample button label', tryIt(page)],
  ];
  if (await pro.isVisible()) text.push(['Pro text', pro]);
  for (const [label, locator] of text) {
    const { foreground, background, surrounding, large } = await locator.evaluate(element => {
      function surface(node) {
        for (; node; node = node.parentElement) {
          const color = getComputedStyle(node).backgroundColor;
          if (color !== 'rgba(0, 0, 0, 0)') return color;
        }
      }
      const { color, fontSize, fontWeight } = getComputedStyle(element);
      const size = Number.parseFloat(fontSize);
      return {
        foreground: color,
        background: surface(element),
        surrounding: surface(element.parentElement),
        large: size >= 24 || (size >= 56 / 3 && Number(fontWeight) >= 700),
      };
    });
    assertContrast(foreground, background, large ? 3 : 4.5, label);
    if (label === 'sample button label') assertContrast(background, surrounding, 3, 'sample button');
  }
}

for (const theme of ['light', 'dark']) {
  test(`welcome colours meet WCAG AA in ${theme} mode`, async t => {
    const { page, worker, url } = await openSession(t);
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(url('welcome.html'));
    await checkWelcomeContrast(page, theme);

    await worker.evaluate(value => chrome.storage.local.set({ theme: value }), theme);
    await page.emulateMedia({ colorScheme: theme === 'light' ? 'dark' : 'light' });
    await page.reload();
    await checkWelcomeContrast(page, theme);
  });
}
