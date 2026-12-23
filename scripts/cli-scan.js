'use strict';
// Headless run of the engine, handy for testing.
//   node scripts/cli-scan.js <seed> [--mode safety] [--type email] [--no-search] [--json out.json]
//   npx electron scripts/cli-scan.js <seed> ...   (uses Chromium networking like the app)

const path = require('path');
const fs = require('fs');
const root = path.join(__dirname, '..');
const { Investigation } = require(path.join(root, 'src', 'engine', 'correlator'));
const { detectSeed, parseExtras } = require(path.join(root, 'src', 'engine', 'detect'));
const http = require(path.join(root, 'src', 'engine', 'http'));

function args() {
  const a = process.argv.slice(2).filter((x) => !x.startsWith('--inspect') && x !== '.');
  const o = { seed: null, mode: 'audit', type: null, webSearch: true, json: null };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--mode') o.mode = a[++i];
    else if (a[i] === '--also') o.also = a[++i];
    else if (a[i] === '--region') o.region = a[++i];
    else if (a[i] === '--type') o.type = a[++i];
    else if (a[i] === '--no-search') o.webSearch = false;
    else if (a[i] === '--json') o.json = a[++i];
    else if (!o.seed && !a[i].endsWith('cli-scan.js')) o.seed = a[i];
  }
  return o;
}

async function main() {
  const o = args();
  if (!o.seed) {
    console.log('usage: cli-scan.js <seed> [--mode audit|safety] [--type username|email|phone|name|discord] [--also "id1, id2"] [--region ZA] [--no-search]');
    return;
  }
  const seed = o.type ? { type: o.type, value: o.seed } : detectSeed(o.seed);
  const inv = new Investigation(seed, { mode: o.mode, webSearch: o.webSearch, extras: parseExtras(o.also).seeds, ...(o.region ? { defaultRegion: o.region } : {}) });
  let lastLog = 0;
  inv.on('update', (s) => {
    for (const l of s.logs.slice(lastLog)) if (l.level !== 'found') console.log(`  [${l.level}] ${l.msg}`);
    lastLog = s.logs.length;
  });
  const snap = await inv.start();
  console.log(`\n=== ${snap.accounts.length} accounts`);
  for (const a of snap.accounts) {
    console.log(`${String(a.confidence).padStart(3)}%  ${a.site.padEnd(26)} ${String(a.username || '').padEnd(20)} ${a.paths.map((p) => p.method).join('+')}`);
    for (const l of a.breakdown) console.log(`        ${l.pts > 0 ? '+' : ''}${l.pts}  ${l.text}`);
  }
  console.log(`\n=== entities`);
  for (const e of snap.entities) console.log(`  ${e.type.padEnd(9)} ${String(e.value).padEnd(32)} conf ${e.confidence} depth ${e.depth} ${e.status}${e.skipReason ? ' (' + e.skipReason + ')' : ''}`);
  console.log(`\n=== connections`);
  const site = (id) => (snap.accounts.find((a) => a.id === id) || {}).site;
  for (const c of snap.connections) console.log(`  ${site(c.a)} <-> ${site(c.b)}: ${c.reasons.join('; ')}`);
  console.log(`\n=== signals`);
  for (const s of snap.signals) console.log(`  [${s.level}] ${s.title} — ${s.detail}`);
  console.log(`\nbreaches: ${snap.breaches.length}  mentions: ${snap.mentions.length}  searches: ${snap.searchCount}`);
  console.log('exposure:', snap.exposure && snap.exposure.score, snap.exposure && snap.exposure.level, ' trust:', snap.trust && snap.trust.label, snap.trust && snap.trust.risk);
  console.log('identity:', JSON.stringify(snap.identity));
  if (Object.keys(snap.intel.phone).length) console.log('phone:', JSON.stringify(snap.intel.phone, null, 1));
  if (o.json) fs.writeFileSync(o.json, JSON.stringify(snap, null, 1));
}

if (process.versions.electron) {
  const { app, session, nativeImage } = require('electron');
  const avatar = require(path.join(root, 'src', 'engine', 'avatar'));
  app.whenReady().then(async () => {
    const ses = session.fromPartition('cli');
    ses.setUserAgent(http.UA);
    avatar.setDecoder(avatar.electronDecoder(nativeImage));
    http.setFetch((url, opts) => ses.fetch(url, opts));
    try {
      await main();
    } finally {
      app.quit();
    }
  });
} else {
  main();
}
