import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import {
  collectThemeIssues,
  collectThemeWarningIssues,
} from '../../packages/data-provider/src/theme.ts';

const require = createRequire(import.meta.url);
const { load } = require('js-yaml');
const { resolveTheme, deploymentThemeSchema, defaultTheme, darkTheme } = require(
  'librechat-data-provider',
);
const {
  interface: { theme },
} = load(await readFile(new URL('./theme.yaml', import.meta.url), 'utf8'));
const {
  interface: { theme: standard },
} = load(await readFile(new URL('./theme-standard.yaml', import.meta.url), 'utf8'));

function luminance(rgb) {
  const channels = rgb.split(' ').map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrast(foreground, background) {
  const values = [luminance(foreground), luminance(background)].sort((first, second) => second - first);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test('proposed theme uses supported LibreChat tokens', () => {
  assert.deepEqual(collectThemeIssues(theme), []);
  assert.deepEqual(collectThemeWarningIssues(theme), []);
});

test('light-panel theme passes the deployment schema without dropping colors', () => {
  assert.deepEqual(collectThemeIssues(standard), []);
  assert.deepEqual(collectThemeWarningIssues(standard), []);
  assert.ok(deploymentThemeSchema.safeParse(standard).success);
});

for (const mode of ['light', 'dark']) {
  test(`${mode} light-panel theme paints menus, user messages and send actions`, () => {
    const { colors } = resolveTheme(standard, mode);
    const base = mode === 'light' ? defaultTheme : darkTheme;
    for (const token of [
      'rgb-surface-hover',
      'rgb-surface-active-alt',
      'rgb-surface-user-message',
      'rgb-button-primary',
      'rgb-surface-submit',
    ]) {
      assert.equal(colors[token], standard.modes[mode].colors[token]);
      assert.notEqual(colors[token], base[token]);
    }
    for (const background of [
      'rgb-surface-hover',
      'rgb-surface-active-alt',
      'rgb-surface-user-message',
    ]) {
      assert.ok(contrast(colors['rgb-text-primary'], colors[background]) >= 4.5, background);
    }
    for (const background of [
      'rgb-button-primary',
      'rgb-button-primary-hover',
      'rgb-surface-submit',
      'rgb-surface-submit-hover',
    ]) {
      assert.ok(contrast(colors['rgb-text-inverted'], colors[background]) >= 4.5, background);
    }
  });
}

for (const mode of ['light', 'dark']) {
  test(`${mode} primary controls and text meet 4.5:1 contrast`, () => {
    const colors = theme.modes[mode].colors;
    for (const background of [
      'rgb-button-primary',
      'rgb-button-primary-hover',
      'rgb-surface-submit',
      'rgb-surface-submit-hover',
    ]) {
      assert.ok(contrast(colors['rgb-text-inverted'], colors[background]) >= 4.5, background);
    }
    for (const background of [
      'rgb-surface-primary',
      'rgb-surface-primary-alt',
      'rgb-surface-secondary',
      'rgb-surface-tertiary',
      'rgb-surface-nav-selected',
      'rgb-surface-tab-selected',
    ]) {
      for (const foreground of [
        'rgb-text-primary',
        'rgb-text-secondary',
        'rgb-text-tertiary',
        'rgb-link',
        'rgb-link-prose',
        'rgb-link-inline',
      ]) {
        assert.ok(
          contrast(colors[foreground], colors[background]) >= 4.5,
          `${foreground} on ${background}`,
        );
      }
    }
  });
  test(`${mode} green sidebar keeps scoped text readable without changing chat text`, () => {
    const colors = theme.modes[mode].colors;
    assert.equal(colors['rgb-surface-sidebar'], '0 99 91');
    for (const background of ['rgb-surface-sidebar', 'rgb-surface-inverted-hover']) {
      assert.ok(contrast(colors['rgb-text-inverted'], colors[background]) >= 4.5, background);
    }
    assert.notEqual(colors['rgb-text-primary'], colors['rgb-text-inverted']);
  });
}

test('sidebar contrast overrides stay scoped to the forest theme and sidebar containers', async () => {
  const stylesheet = await readFile(new URL('./sidebar.css', import.meta.url), 'utf8');
  assert.match(stylesheet, /^:root\[data-theme='searchbot-forest'\] \[data-icon-motion-scope='sidebar'\]/);
  for (const role of ['text-primary', 'text-secondary', 'text-tertiary', 'focus-control']) {
    assert.ok(stylesheet.includes(`--${role}: var(--text-inverted);`));
  }
  for (const role of ['surface-nav-hover', 'surface-nav-selected', 'surface-search']) {
    assert.ok(stylesheet.includes(`--${role}: var(--surface-inverted-hover);`));
  }
});

test('yellow sidebar actions keep readable labels in every interaction state', async () => {
  const stylesheet = await readFile(new URL('./sidebar.css', import.meta.url), 'utf8');
  const role = (name) => {
    const value = stylesheet.match(new RegExp(`--searchbot-action-${name}: ([\\d ]+);`));
    assert.ok(value, `Missing action color: ${name}`);
    return value[1];
  };
  for (const state of ['fill', 'hover', 'pressed']) {
    assert.ok(contrast(role('text'), role(state)) >= 4.5, `Action text on ${state}`);
  }
  for (const mode of ['light', 'dark']) {
    assert.ok(
      contrast(role('fill'), theme.modes[mode].colors['rgb-surface-sidebar']) >= 3,
      `${mode} action boundary on the sidebar`,
    );
  }
});
