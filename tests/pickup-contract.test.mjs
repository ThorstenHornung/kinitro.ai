// Item 4.2.1-6744 (TC-6744-19, plugin half): the wire contract of the message pickup. The plugin test can import code only, so its fake server
// reads item6744-pickup-contract.ts; this guard keeps that copy byte for byte equal to the .json file, whose hash the plugin test pins.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const BASE = 'plugins/kinitro/tests/fixtures/item6744-pickup-contract';

test('the code copy of the pickup contract is the JSON file, byte for byte', () => {
  const copy = /export const CONTRACT_TEXT = String\.raw`([^`]*)`\n$/.exec(read(`${BASE}.ts`));
  assert.ok(copy, 'CONTRACT_TEXT not found');
  assert.equal(copy[1], read(`${BASE}.json`));
});

test('the pickup contract has the hash the plugin test pins', () => {
  const pinned = /CONTRACT_SHA256 = '([0-9a-f]{64})'/.exec(read('plugins/kinitro/tests/message-pickup.test.ts'));
  assert.ok(pinned, 'CONTRACT_SHA256 not found');
  assert.equal(createHash('sha256').update(read(`${BASE}.json`)).digest('hex'), pinned[1]);
});
