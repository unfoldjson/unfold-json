import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

function parseRules(css) {
  // Read declarations from individual rules, including those nested inside @media.
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
    selectors: selectors.trim().split(/\s*,\s*/),
    declarations: Object.fromEntries([...body.matchAll(/([\w-]+)\s*:\s*([^;]+);?/g)]
      .map(([, name, value]) => [name, value.trim()])),
  }));
}

function declarations(rules, matches) {
  return Object.assign({}, ...rules.filter(rule => rule.selectors.some(matches))
    .map(rule => rule.declarations));
}

function luminance(value, tokens, seen = new Set()) {
  const [, reference, name] = /^(?:var\(\s*(--[\w-]+)\s*\)|(--[\w-]+))$/.exec(value) ?? [];
  const variable = reference ?? name;
  if (variable) {
    assert.ok(!seen.has(variable), 'circular colour token ' + variable);
    seen.add(variable);
    assert.ok(Object.hasOwn(tokens, variable), 'missing colour token ' + variable);
    return luminance(tokens[variable], tokens, seen);
  }
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value)?.[1];
  assert.ok(hex, 'expected an opaque hex colour or token alias, got ' + value);
  const channels = hex.length === 3 ? [...hex].map(digit => digit.repeat(2)) : hex.match(/../g);
  const [red, green, blue] = channels.map(channel => {
    const srgb = Number.parseInt(channel, 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function checkContrast(tokens, foregrounds, backgrounds, minimum) {
  const failures = [];
  for (const [label, foreground] of Object.entries(foregrounds)) {
    for (const [surface, background] of Object.entries(backgrounds)) {
      const a = luminance(foreground, tokens);
      const b = luminance(background, tokens);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < minimum) failures.push(label + ' on ' + surface + ' = ' + ratio.toFixed(3) + ':1');
    }
  }
  assert.deepEqual(failures, [], 'each colour pair must reach ' + minimum + ':1');
}

for (const [file, root, page, border] of [
  ['viewer.css', '#unfold-json-root', '--bg', '--border'],
  ['extension-pages.css', ':root', '--page', '--line'],
]) {
  test(file + ' meets WCAG AA in light and dark', async t => {
    const css = (await readFile(new URL('../../src/' + file, import.meta.url), 'utf8'))
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = parseRules(css);
    const light = declarations(rules, selector => selector === root);
    const dark = declarations(rules, selector => selector.startsWith(root)
      && /\[data-theme\s*=\s*["']?dark["']?\]/.test(selector));
    const viewer = file === 'viewer.css';
    const currentMatch = declarations(rules, selector => selector.endsWith('.uj-current-match'));
    const primary = declarations(rules, selector => selector.endsWith('.uj-primary'));

    await t.test('uses the new accent palette', () => {
      assert.deepEqual([...new Set(css.match(/#(?:2058be|a3c5ff)\b/gi))], []);
    });

    for (const [theme, tokens] of Object.entries({ light, dark: { ...light, ...dark } })) {
      const backgrounds = viewer ? {
        page, panel: '--panel', hover: '--hover', selected: '--selection',
        'current match': currentMatch['background-color'] ?? currentMatch.background,
      } : { page };
      const text = viewer ? ['ink', 'muted', 'key', 'string', 'number', 'boolean', 'null', 'error']
        : ['ink', 'muted', 'accent'];
      await t.test(theme + ' text colours reach 4.5:1', () => {
        if (theme === 'dark') assert.ok(dark[page], 'missing the dark page colour');
        checkContrast(tokens, Object.fromEntries(text.map(name => [name, '--' + name])), backgrounds, 4.5);
      });
      await t.test(theme + ' control borders reach 3:1', () => {
        const surroundings = viewer ? { page, panel: '--panel' } : { page };
        checkContrast(tokens, { border }, surroundings, 3);
      });
      await t.test(theme + ' primary button text reaches 4.5:1 on the accent', () => {
        assert.ok(primary.color, 'missing the primary button text colour');
        checkContrast(tokens, { 'primary button text': primary.color }, { accent: '--accent' }, 4.5);
      });
    }
  });
}
