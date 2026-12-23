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

test('handles written in a bio are picked up', () => {
  const { extractHandles } = require('../src/engine/extract');
  assert.deepEqual(extractHandles('Discord: some_name | Steam: other.name'), [{ site: 'Discord', username: 'some_name' }, { site: 'Steam', username: 'other.name' }]);
  assert.deepEqual(extractHandles('Join my discord: link below'), []);
  assert.deepEqual(extractHandles('discord: gaming community for everyone'), []);
  assert.deepEqual(extractHandles('I love steam trains'), []);
});

test('Steam search keeps exact display names only', () => {
  const { parseSearch, parseXml } = require('../src/engine/modules/steam');
  const row = (href, n) => `<div class="search_row"><a class="searchPersonaName" href="${href}">${n}</a></div>`;
  const hits = parseSearch(row('https://steamcommunity.com/id/other.name', 'Some_Name') + row('https://steamcommunity.com/id/x', 'some_name2') + row('https://evil.example/id/x', 'some_name'), 'some_name');
  assert.deepEqual(hits.map((h) => h.id), ['other.name']);
  const p = parseXml('<profile><steamID64>1</steamID64><steamID><![CDATA[A]]></steamID><tradeBanState>Banned</tradeBanState><vacBanned>0</vacBanned><isLimitedAccount>1</isLimitedAccount><privacyState>public</privacyState></profile>');
  assert.deepEqual(p.flags, { vacBanned: false, tradeBanned: true, limited: true, private: false });
});

test('a Steam display name leads to the differently named account', () => {
  const { Investigation } = require('../src/engine/correlator');
  const inv = new Investigation({ type: 'username', value: 'console_demo' }, { webSearch: false });
  const seed = inv.addEntity('username', 'console_demo');
  inv.addAccount({ site: 'Steam', url: 'https://steamcommunity.com/id/console_demo', username: 'console_demo', via: seed, method: 'username', rarity: 0.86, evidence: [], profile: { displayName: 'oblivion_demo' } });
  assert.ok(inv.entities.has('username:oblivion_demo'));
  clearTimeout(inv._emitTimer);
});

test('Steam join dates without a year are recent, not decades old', () => {
  const { joinDate } = require('../src/engine/modules/steam');
  const now = new Date('2026-12-23T00:00:00Z');
  assert.equal(joinDate('15 October', now), '2026-10-15T00:00:00.000Z');
  assert.equal(joinDate('October 15', now), '2026-10-15T00:00:00.000Z');
  assert.equal(joinDate('30 December', now), '2025-12-30T00:00:00.000Z');
  assert.equal(joinDate('January 22, 2015', now), '2015-01-22T00:00:00.000Z');
});

test('YouTube channels are matched by name and their links are read', () => {
  const { parseSearch, parseAbout } = require('../src/engine/modules/youtube');
  const page = (o) => `<script>var ytInitialData = ${JSON.stringify(o)};</script>`;
  const channel = (title, base, n) => ({ channelRenderer: { channelId: 'UC' + String(n).repeat(22), title: { simpleText: title }, navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: base } } } });
  const hits = parseSearch(page({ a: [channel('Some Name', '/@other_handle', 1), channel('Some Name Fans', '/@fans', 2)] }), 'somename');
  assert.deepEqual(hits.map((h) => h.url), ['https://www.youtube.com/@other_handle']);
  const p = parseAbout(page({
    metadata: { channelMetadataRenderer: { title: 'Some Name', description: 'hi', externalId: 'UC1' } },
    x: { aboutChannelViewModel: { country: 'South Africa', joinedDateText: { content: 'Joined Mar 21, 2008' } } },
    y: [{ channelExternalLinkViewModel: { link: { urlEndpoint: { url: 'https://www.youtube.com/redirect?q=https%3A%2F%2Ftwitter.com%2Fsome_name' } } } }],
  }));
  assert.deepEqual(p.links, ['https://twitter.com/some_name']);
  assert.equal(p.created, '2008-03-21T00:00:00.000Z');
  assert.equal(parseAbout('<html></html>'), null);
});

test('mailto buttons become emails, not websites', () => {
  const { cleanProfile } = require('../src/engine/modules/profiles');
  const p = cleanProfile({ links: ['mailto:jane.doe@gmail.com?subject=hi', 'https://jane.example'] });
  assert.deepEqual(p.emails, ['jane.doe@gmail.com']);
  assert.deepEqual(p.links, ['https://jane.example']);
});

test('emails are not glued to the next word', () => {
  const { extractEmails } = require('../src/engine/extract');
  assert.deepEqual(extractEmails('business@Example1.comNYC and jane@site.co.zaFollow'), ['business@example1.com', 'jane@site.co.za']);
  assert.deepEqual(extractEmails('jane@site.community'), ['jane@site.community']);
});

test('finishing a scan twice does not repeat signals', () => {
  const { Investigation } = require('../src/engine/correlator');
  const inv = new Investigation({ type: 'username', value: 'demo_user' }, { mode: 'safety', webSearch: false });
  const seed = inv.addEntity('username', 'demo_user');
  inv.finalize();
  assert.ok(inv.signals.some((s) => /thin online footprint/.test(s.title)));
  for (const site of ['GitHub', 'GitLab', 'Steam', 'Twitch', 'Xbox', 'npm'])
    inv.addAccount({ site, url: 'https://example.com', username: 'demo_user', via: seed, method: 'email', evidence: [], profile: {} });
  inv.finalize();
  assert.ok(!inv.signals.some((s) => /thin online footprint/.test(s.title)));
  assert.equal(inv.signals.filter((s) => /accounts tied to this identity/.test(s.title)).length, 1);
  clearTimeout(inv._emitTimer);
});
