// Guard for item 4.2.1-6166 (TC-6166-11 DocsNameTheMoments): the docs describe the three moment texts and none of the removed sections, and the manifests read 0.27.28.
// Run from the repository root: node --test tests/moment-docs.test.mjs
// It sits outside plugins/kinitro, like publisher.test.mjs, because the plugin kit's tests cannot read the repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const docs = ['docs/plugin-reference.md', 'README.md', 'plugins/kinitro/skills/kinitro-attached/SKILL.md'];
// what the plugin composed before 0.27.25 and no document may describe as current
const gone = ['Context nearly full', 'Compaction instruction', 'Every turn', 'RULE_LINE_MAX', 'arm-test', 'invalidate-context'];

test('the docs name the three moments of get-briefing', () => {
  for (const f of docs) {
    const t = read(f);
    for (const m of ['start', 'compacted', 'turn']) assert.ok(new RegExp('`?' + m + '`? (?:text|moment)|moment `' + m + '`|\\| `' + m + '` \\|', 'i').test(t), `${f} names the ${m} moment`);
  }
});

test('no document describes a section the plugin no longer composes', () => {
  for (const f of [...docs, 'docs/how-it-works.md', 'docs/for-partners.md', 'plugins/kinitro/README.md', 'plugins/kinitro/commands/kinitro.md']) {
    const t = read(f);
    for (const g of gone) {
      // the one place that names what is gone: the "Gone in 0.27.25" bullet and the changelog, which do not use the old heading names (the check is on the names)
      assert.ok(!t.includes(g), `${f} still mentions "${g}"`);
    }
  }
});

test('the manifests and the readme read 0.27.28', () => {
  assert.equal(JSON.parse(read('plugins/kinitro/.claude-plugin/plugin.json')).version, '0.27.28');
  const mp = JSON.parse(read('.claude-plugin/marketplace.json'));
  assert.ok(JSON.stringify(mp).includes('"version":"0.27.28"'));
  assert.ok(read('CHANGELOG.md').includes('## 0.27.28 ('));
});
