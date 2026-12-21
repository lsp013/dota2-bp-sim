import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeDraft, parseDraftHash } from '../src/share.mjs';

test('a draft round-trips through the URL hash', () => {
  const draft = { our: [1, 2], enemy: [3, 4], ban: [5, 6], mode: 'winrate' };
  const hash = encodeDraft(draft);
  assert.match(hash, /^#o=1\.2&e=3\.4&b=5\.6&m=winrate$/);
  assert.deepEqual(parseDraftHash(hash), draft);
});

test('an empty draft encodes to an empty hash', () => {
  assert.equal(encodeDraft({}), '');
  assert.equal(encodeDraft({ our: [], enemy: [], ban: [], mode: 'counter' }), '');
});

test('the default mode is omitted to keep links short', () => {
  const hash = encodeDraft({ our: [1], mode: 'counter' });
  assert.equal(hash, '#o=1');
  assert.equal(parseDraftHash(hash).mode, 'counter');
});

test('unknown modes fall back to the default', () => {
  assert.equal(parseDraftHash('#o=1&m=nonsense').mode, 'counter');
  assert.equal(parseDraftHash('#m=nonsense').mode, 'counter');
});

test('a hash without draft keys is ignored', () => {
  assert.equal(parseDraftHash(''), null);
  assert.equal(parseDraftHash('#'), null);
  assert.equal(parseDraftHash('#section-2'), null);
  assert.equal(parseDraftHash('#foo=bar'), null);
});

test('malformed tokens are dropped without losing the valid ones', () => {
  const parsed = parseDraftHash('#o=1.abc.2..-3&e=4&b=5');
  assert.deepEqual(parsed.our, [1, 2]);
  assert.deepEqual(parsed.enemy, [4]);
  assert.deepEqual(parsed.ban, [5]);
});

test('teams are capped at five and duplicates are removed', () => {
  const parsed = parseDraftHash('#o=1.1.2.3.4.5.6&e=7.7.8.9.10.11');
  assert.deepEqual(parsed.our, [1, 2, 3, 4, 5]);
  assert.deepEqual(parsed.enemy, [7, 8, 9, 10, 11]);
});

test('a hero cannot appear in two buckets', () => {
  const parsed = parseDraftHash('#o=1.2&e=2.3&b=3.4');
  assert.deepEqual(parsed.our, [1, 2]);
  assert.deepEqual(parsed.enemy, [3]);
  assert.deepEqual(parsed.ban, [4]);
});

test('the ban list is bounded against a hostile or corrupt link', () => {
  const ids = Array.from({ length: 250 }, (_, i) => i + 1).join('.');
  const parsed = parseDraftHash(`#b=${ids}`);
  assert.equal(parsed.ban.length, 200);
  assert.equal(parsed.ban[0], 1);
  assert.equal(parsed.ban.at(-1), 200);
});
