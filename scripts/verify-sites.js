'use strict';
// Checks every site rule against a known-existing username and a random one.
// A rule passes only if it reports found/missing correctly for both.
// Run: npm run verify-sites            (plain Node fetch)
//      npx electron scripts/verify-sites.js   (Electron/Chromium network stack)

const path = require('path');
const { SITES } = require(path.join(__dirname, '..', 'src', 'engine', 'modules', 'sites'));
const { checkSite, controlUsername } = require(path.join(__dirname, '..', 'src', 'engine', 'modules', 'sitecheck'));
const http = require(path.join(__dirname, '..', 'src', 'engine', 'http'));

async function main() {
  const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const list = only.length ? SITES.filter((s) => only.some((o) => s.name.toLowerCase().includes(o.toLowerCase()))) : SITES;
  const results = await Promise.all(
    list.map(async (site) => {
      const fake = controlUsername();
      const [a, b] = await Promise.all([checkSite(site, site.claimed), checkSite(site, fake)]);
      const pass = a.state === 'found' && b.state === 'missing';
      return { site: site.name, pass, claimed: `${a.state}${a.reason ? ' (' + a.reason + ')' : ''} ${a.status ?? ''}`, control: `${b.state}${b.reason ? ' (' + b.reason + ')' : ''} ${b.status ?? ''}` };
    })
  );
  let passed = 0;
  for (const r of results) {
    if (r.pass) passed++;
    console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.site.padEnd(28)} claimed=${r.claimed.padEnd(34)} control=${r.control}`);
  }
  console.log(`\n${passed}/${results.length} rules passed`);
}

if (process.versions.electron) {
  const { app, session } = require('electron');
  app.whenReady().then(async () => {
    const ses = session.fromPartition('verify');
    http.setFetch((url, opts) => ses.fetch(url, opts));
    await main();
    app.quit();
  });
} else {
  main();
}
