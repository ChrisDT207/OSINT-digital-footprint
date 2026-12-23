'use strict';
// Offline unit tests: npm test

const test = require('node:test');
const assert = require('node:assert');
const { detectSeed, parseExtras } = require('../src/engine/detect');
const { splitName, parseProfileUrl } = require('../src/engine/extract');
const { permutations } = require('../src/engine/modules/name');
const { parse } = require('../src/engine/modules/phone');
const { hashPixels, samePhoto, W, H } = require('../src/engine/avatar');
const { connections, crossReference } = require('../src/engine/scoring');
const { buildPlan } = require('../src/engine/plan');

test('surnames with particles stay whole', () => {
  assert.deepEqual(splitName('Jan van der Merwe'), { first: 'jan', last: 'vandermerwe' });
  assert.deepEqual(splitName('Jane Mary Doe'), { first: 'jane', last: 'doe' });
  assert.ok(permutations('Pieter du Toit').includes('pieterdutoit'));
});

test('local phone numbers use the chosen region', () => {
  assert.equal(parse('082 123 4567', 'ZA').number, '+27821234567');
  assert.equal(parse('27 82 123 4567', 'ZA').number, '+27821234567');
  // must not be turned into a number in some other country
  const us = parse('082 123 4567', 'US');
  assert.ok(!us || !us.isValid());
});

test('extra identifiers are split and typed', () => {
  const { seeds, error } = parseExtras('jane_d99, jane@example.com; Jane Doe');
  assert.equal(error, null);
  assert.deepEqual(seeds.map((s) => s.type), ['username', 'email', 'name']);
  assert.ok(parseExtras('bad user/name').error);
  assert.equal(detectSeed('example.co.za').type, 'domain');
});

test('Facebook numeric profiles are recognised', () => {
  assert.equal(parseProfileUrl('https://www.facebook.com/profile.php?id=100012345678901').username, '100012345678901');
  assert.equal(parseProfileUrl('https://www.facebook.com/people/Jane-Doe/100012345678901/').username, '100012345678901');
  assert.equal(parseProfileUrl('https://www.facebook.com/jane.doe').username, 'jane.doe');
});

const image = (f) => {
  const px = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) f(x, y).forEach((v, c) => (px[(y * W + x) * 4 + c] = Math.max(0, Math.min(255, v))));
  return px;
};

test('photo comparison matches recompressed copies, not others or silhouettes', () => {
  const photo = (x, y) => [(x * 53 + y * 17) % 256, (x * 29 + y * 71) % 256, (x * 97 + y * 5) % 256];
  const a = hashPixels(image(photo));
  const copy = hashPixels(image((x, y) => photo(x, y).map((v) => v + ((x + y) % 3) - 1)));
  const other = hashPixels(image((x, y) => [(x * 11 + y * 83) % 256, (x * 67 + y * 31) % 256, (x * 7 + y * 41) % 256]));
  const silhouette = hashPixels(image((x, y) => (Math.hypot(x - 8, y - 8) < 5 ? [255, 255, 255] : [200, 200, 200])));
  assert.ok(samePhoto(a, copy));
  assert.ok(!samePhoto(a, other));
  assert.ok(silhouette.generic && !samePhoto(silhouette, silhouette));
});

function fakeInvestigation(accounts) {
  return { accounts: new Map(accounts.map((a) => [a.id, a])), entities: new Map(), mentions: [], breaches: [], opts: { mode: 'audit', defaultRegion: 'ZA' }, intel: { phone: {}, email: {}, domain: {} } };
}
const account = (site, username, profile, photoMatches = []) => ({
  id: `acct:${site}`, key: site, site, username, profile, photoMatches, confidence: 60, url: 'https://example.com',
  paths: [{ method: 'username', via: null, viaLabel: username, viaConfidence: 100, rarity: 0.7, evidence: [] }],
});

test('Facebook and Instagram are linked by photo, not by username alone', () => {
  const fb = account('Facebook', 'jane.doe', { name: 'Jane Doe' }, ['acct:Instagram']);
  const ig = account('Instagram', 'janedoe99', { name: 'Jane Doe' }, ['acct:Facebook']);
  const linked = connections(fakeInvestigation([fb, ig]));
  assert.equal(linked.length, 1);
  assert.ok(linked[0].meta);

  const namesake = connections(fakeInvestigation([account('Facebook', 'sky', { name: 'Ann Lee' }), account('Instagram', 'sky', { name: 'Bob Ray' })]));
  assert.equal(namesake.length, 0);

  const inv = fakeInvestigation([fb, ig]);
  crossReference(inv);
  assert.ok(fb.breakdown.some((l) => /same profile photo as Instagram/.test(l.text)));
});

test('local scam reporting comes first', () => {
  const inv = fakeInvestigation([]);
  inv.opts.mode = 'safety';
  const report = buildPlan(inv).groups.find((g) => g.id === 'report');
  assert.match(report.items[0].title, /South Africa/);
  assert.equal(new Set(report.items.map((i) => i.id)).size, report.items.length);
});
