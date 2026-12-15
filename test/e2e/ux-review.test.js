import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  getServiceWorker, inject, rawJson, recordRequests, repoRoot, robustAction as action,
  robustLaunch, robustRole as role, robustSession, robustTemp, viewerState,
} from './helpers.js';

const MiB = 1024 * 1024;
const checkout = 'https://buy.stripe.com/unfold-json-e2e';
const serifStack = ['Iowan Old Style', 'Palatino Linotype', 'Palatino', 'Georgia', 'serif'];
const howToText = "To format a JSON page, open it and click the Unfold JSON icon in the Chrome toolbar (if you can't see it, click the puzzle-piece icon and pin Unfold JSON). To format every JSON page without clicking, turn on the first option below.";

async function openExtension(t, dist) {
  const context = await robustLaunch(t, { dist });
  const network = recordRequests(context, { requests: [] });
  t.after(() => network.assertAllowed());
  const worker = await getServiceWorker(context);
  return { page: await context.newPage(), worker };
}

function styleOf(locator, properties) {
  return locator.evaluate((element, properties) => {
    const style = getComputedStyle(element);
    return Object.fromEntries(properties.map(property => [property, style.getPropertyValue(property)]));
  }, properties);
}

async function assertSerif(locator) {
  const style = await styleOf(locator, ['font-family']);
  assert.deepEqual(style['font-family'].replace(/["']/g, '').split(/,\s*/), serifStack);
}

async function assertAccentStyle(button, property) {
  const { painted, accent } = await button.evaluate((element, property) => {
    const probe = element.ownerDocument.createElement('span');
    probe.style.color = 'var(--accent)';
    element.append(probe);
    const painted = getComputedStyle(element).getPropertyValue(property);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    return { painted, accent };
  }, property);
  assert.equal(painted, accent, property + ' should use the accent');
}

async function assertPrimary(button) {
  assert.ok(await button.evaluate(element => element.classList.contains('uj-primary')),
    'expected the uj-primary class');
  await assertAccentStyle(button, 'background-color');
}

async function assertControlStyle(control) {
  const style = await styleOf(control, ['border-top-width', 'border-top-style', 'border-radius', 'font-size']);
  assert.equal(style['border-top-width'], '1px');
  assert.equal(style['border-top-style'], 'solid');
  assert.equal(style['border-radius'], '6px');
  const fontSize = Number.parseFloat(style['font-size']);
  assert.ok(fontSize >= 13 && fontSize <= 14, 'expected a 13–14 px control font');
}

function counterSpace(counter) {
  return counter.evaluate(element => {
    const previous = element.closest('.uj-toolbar').querySelector('[data-action="search-prev"]');
    const before = previous.getBoundingClientRect().left;
    const width = element.getBoundingClientRect().width;
    const inlineStyle = element.style.cssText;
    element.style.setProperty('display', 'none', 'important');
    const withoutCounter = previous.getBoundingClientRect().left;
    element.style.cssText = inlineStyle;
    return { width, shift: Math.abs(before - withoutCounter) };
  });
}

test('0.1.6 browser UX with the fake Pro build', async t => {
  const dist = join(await robustTemp(t), 'extension');
  execFileSync(process.execPath, ['scripts/build.mjs', '--test', '--pro=test/fixtures/fake-pro', '--outdir=' + dist],
    { cwd: repoRoot, stdio: 'inherit' });

  await t.test('viewer toolbar', async t => {
    const { page, worker, visit } = await robustSession(t, {}, { dist });
    await worker.evaluate(() => chrome.storage.local.set({ fakePro: { tools: true } }));
    await visit('/data.json');
    await inject(worker, page);
    await viewerState(page, 'ready');

    const search = role(page, 'search');
    const counter = role(page, 'match-count');
    await t.test('groups search, counter and both arrows together', async () => {
      const grouped = await search.evaluate(input => {
        const toolbar = input.closest('.uj-toolbar');
        const parts = ['[data-role="match-count"]', '[data-action="search-prev"]', '[data-action="search-next"]']
          .map(selector => toolbar.querySelector(selector));
        let group = input.parentElement;
        while (group !== toolbar && !parts.every(part => group.contains(part))) group = group.parentElement;
        return group !== toolbar && !group.querySelector('[data-action="copy-path"]');
      });
      assert.equal(grouped, true);
    });
    await t.test('the counter only takes space while showing results', async () => {
      assert.equal(await counter.textContent(), '');
      const initial = await counterSpace(counter);

      await search.fill('Ada');
      await counter.filter({ hasText: /^1 \/ 1$/ }).waitFor();
      const filled = await counter.evaluate(element => element.getBoundingClientRect().width);
      assert.ok(filled > 0, 'the populated counter should be visible');

      await search.fill('');
      await counter.filter({ hasText: /^$/ }).waitFor({ state: 'attached' });
      const cleared = await counterSpace(counter);
      const noSpace = { width: 0, shift: 0 };
      assert.deepEqual({ initial, cleared }, { initial: noSpace, cleared: noSpace },
        'an empty counter should add neither width nor a gap');
    });
    await t.test('copy, theme and tool buttons expose their titles', async () => {
      const expected = {
        'copy-path': 'Copy the path of the selected row, for example data.items[2].name',
        'copy-value': 'Copy the value of the selected row',
        theme: 'Switch between system, light and dark theme',
        'fake-export': 'Export the selected array as JSON',
        'fake-inspect': null,
      };
      const titles = await Promise.all(Object.keys(expected).map(async name =>
        [name, await action(page, name).getAttribute('title')]));
      assert.deepEqual(Object.fromEntries(titles), expected);
    });
  });

  await t.test('over-cap screen', async t => {
    const { page, worker } = await openExtension(t, dist);
    const file = join(await robustTemp(t), 'over-cap.json');
    const start = '{"payload":"preview starts here ';
    const last = ' last preview bytes';
    const beyond = ' beyond preview';
    const end = '"}';
    await writeFile(file, start + 'x'.repeat(MiB - start.length - last.length) + last
      + beyond + 'x'.repeat(21 * MiB - beyond.length - end.length) + end);

    async function openFile(fakePro) {
      await worker.evaluate(config => chrome.storage.local.set({ fakePro: config }), fakePro);
      await page.goto(new URL('/viewer.html', worker.url()).href);
      await page.locator('#file').setInputFiles(file);
      await viewerState(page, 'raw-too-large');
    }
    await openFile({ checkout, tools: true });

    await t.test('retains the unusable controls and their hooks with the hidden attribute', async () => {
      const actions = ['toggle-raw', 'expand-all', 'collapse-all', 'copy-path', 'copy-value',
        'fake-export', 'fake-inspect', 'fake-throw', 'fake-reject', 'search-prev', 'search-next'];
      const controls = [...actions.map(name => [name, action(page, name)]),
        ...['search', 'match-count'].map(name => [name, role(page, name)])];
      const missingOrVisible = await Promise.all(controls.map(async ([name, control]) => {
        if (await control.count() !== 1) return name + ' missing or duplicated';
        if (await control.getAttribute('hidden') === null || await control.isVisible()) return name + ' not hidden';
        return null;
      }));
      assert.deepEqual(missingOrVisible.filter(Boolean), []);
      const theme = action(page, 'theme');
      assert.equal(await theme.isVisible(), true);
      assert.equal(await theme.isEnabled(), true);
    });

    await t.test('uses the primary style only for Get Pro', async () => {
      const primary = action(page, 'get-pro').and(page.getByRole('button', { name: 'Get Pro', exact: true }));
      const key = action(page, 'enter-key').and(page.getByRole('button', { name: 'I have a key', exact: true }));
      const preview = action(page, 'show-preview')
        .and(page.getByRole('button', { name: 'Show first 1 MB as text', exact: true }));
      for (const button of [key, preview]) {
        assert.equal(await button.isVisible(), true);
        assert.equal(await button.evaluate(element => element.classList.contains('uj-primary')), false);
      }
      await assertPrimary(primary);
    });

    await t.test('keeps the free limit wording and bounded text preview', async () => {
      assert.equal(await role(page, 'limit-message').textContent(),
        'This file is 22.0 MB. Free opens files up to 20 MB; Unfold JSON Pro opens larger files.');
      const raw = role(page, 'raw');
      assert.equal(await raw.isHidden(), true);
      await action(page, 'show-preview').click();
      await raw.filter({ hasText: 'preview starts here' }).waitFor();
      await raw.evaluate(element => { element.scrollTop = element.scrollHeight; });
      await raw.filter({ hasText: last.trim() }).waitFor();
      const preview = await raw.textContent();
      assert.ok(preview.includes(last), 'preview should include the end of the first MiB');
      assert.ok(!preview.includes(beyond), 'preview should exclude bytes beyond the first MiB');
    });

    await t.test('keeps the Pro limit wording', async () => {
      await openFile({ maxBytes: 21 * MiB });
      assert.equal(await role(page, 'limit-message').textContent(),
        'This file is 22.0 MB. Unfold JSON Pro opens files up to 21 MB here.');
    });
  });

  await t.test('Options and local viewer pages', async t => {
    const { page, worker } = await openExtension(t, dist);
    await page.goto(new URL('/options.html', worker.url()).href);
    const settings = page.locator('#pro-settings');
    await settings.waitFor();

    await t.test('Options puts the exact how-to paragraph immediately after the heading', async () => {
      const howTo = page.locator('h1 + p#how-to');
      assert.equal(await howTo.count(), 1);
      assert.equal(await howTo.isVisible(), true);
      assert.equal((await howTo.textContent()).replace(/\s+/g, ' ').trim(), howToText);
    });

    await t.test('the Pro message responds to error, success and absent data-kind', async () => {
      const message = settings.locator('#pro-message');
      const readStyle = kind => message.evaluate((element, kind) => {
        if (kind) element.dataset.kind = kind;
        else delete element.dataset.kind;
        const style = getComputedStyle(element);
        return {
          color: style.color,
          border: Number.parseFloat(style.borderLeftWidth),
        };
      }, kind);
      const neutral = await readStyle();
      const error = await readStyle('error');
      const success = await readStyle('success');
      const reset = await readStyle();
      const muted = await styleOf(page.locator('label.uj-setting + p').first(), ['color']);
      assert.equal(neutral.color, muted.color);
      assert.deepEqual(reset, neutral);
      assert.equal(error.border, 3);
      assert.ok(success.border > 0, 'success should have a visible left border');
      assert.equal(new Set([neutral.color, error.color, success.color]).size, 3);
      const [errorRed, errorGreen] = error.color.match(/\d+/g).map(Number);
      const [successRed, successGreen] = success.color.match(/\d+/g).map(Number);
      assert.ok(errorRed > errorGreen && successGreen > successRed, 'expected red error text and green success text');
    });

    await t.test('Options headings and prose use the serif stack and Pro has a top rule', async () => {
      await assertSerif(page.locator('h1'));
      await assertSerif(page.locator('#how-to'));
      await assertSerif(settings.locator('h2'));
      const style = await styleOf(settings, ['border-top-width', 'padding-top', 'margin-top']);
      assert.ok(Number.parseFloat(style['border-top-width']) > 0, 'expected a visible top rule');
      assert.ok(Number.parseFloat(style['padding-top']) + Number.parseFloat(style['margin-top']) > 0,
        'expected spacing around Pro settings');
    });

    await t.test('Options uses the shared button style and supports the Activate hook', async () => {
      const addSite = page.getByRole('button', { name: 'Add site', exact: true });
      for (const control of [addSite, page.locator('#site-input'), page.locator('#theme')]) {
        await assertControlStyle(control);
      }
      await assertPrimary(settings.getByRole('button', { name: 'Activate', exact: true }));
    });

    await page.goto(new URL('/viewer.html', worker.url()).href);
    const viewJson = page.getByRole('button', { name: 'View JSON', exact: true });
    await t.test('the local View JSON button uses the primary style', async () => {
      await assertAccentStyle(viewJson, 'background-color');
    });

    await t.test('the local header uses the serif stack', async () => {
      await assertSerif(page.locator('header h1'));
    });

    await page.locator('#paste').fill(rawJson);
    await viewJson.click();
    await viewerState(page, 'ready');
    await t.test('the JSON tree stays monospace and shows null in italics', async () => {
      const tree = await styleOf(role(page, 'viewport'), ['font-family']);
      assert.match(tree['font-family'], /(?:^|,\s*)monospace$/);
      const nullToken = await styleOf(page.locator('#unfold-json-root .uj-null'), ['font-style']);
      assert.equal(nullToken['font-style'], 'italic');
    });

    await t.test('viewer toolbar buttons share the control style and show a focus ring', async () => {
      const theme = action(page, 'theme');
      await assertControlStyle(theme);
      await page.keyboard.press('Tab');
      await theme.focus();
      const style = await styleOf(theme, ['outline-style', 'outline-width', 'outline-offset']);
      assert.equal(style['outline-style'], 'solid');
      assert.equal(style['outline-width'], '2px');
      assert.notEqual(style['outline-offset'], '0px');
      await assertAccentStyle(theme, 'outline-color');
    });
  });
});
