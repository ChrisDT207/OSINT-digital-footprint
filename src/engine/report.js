'use strict';
// Self-contained HTML report and CSV export.

const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
const safeHref = (u) => (/^https?:\/\//i.test(String(u || '')) ? esc(u) : '#');
const link = (u, t) => `<a href="${safeHref(u)}" rel="noopener noreferrer">${esc(t || u)}</a>`;
const date = (d) => (d ? new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

function renderHtmlReport(snap, checks = {}) {
  const safety = snap.opts.mode === 'safety';
  const accounts = snap.accounts;
  const strong = accounts.filter((a) => a.confidence >= 55);
  const signals = snap.signals;
  const lvl = { red: 'Red flag', warn: 'Caution', good: 'Positive', info: 'Info' };
  const phone = Object.values(snap.intel.phone || {})[0];
  const email = Object.values(snap.intel.email || {});

  const accountRows = accounts
    .map(
      (a) => `<tr class="t-${a.band ? a.band.tone : ''}">
        <td><strong>${esc(a.site)}</strong><div class="muted">${esc(a.cat)}</div></td>
        <td>${a.username ? esc(a.username) : ''}</td>
        <td><div class="bar"><span style="width:${a.confidence}%"></span></div>${a.confidence}%</td>
        <td>${a.band ? esc(a.band.risk) : ''}</td>
        <td>${(a.profile && [a.profile.name, a.profile.location].filter(Boolean).map(esc).join(' · ')) || ''}</td>
        <td class="why">${(a.breakdown || []).map((l) => `<div>${l.pts > 0 ? '+' : ''}${l.pts} ${esc(l.text)}</div>`).join('')}</td>
        <td>${link(a.url, 'Profile')}${a.deleteUrl ? '<br>' + link(a.deleteUrl, 'Delete') : ''}</td>
      </tr>`
    )
    .join('');

  const idList = (arr) => (arr && arr.length ? arr.map((x) => `<li>${esc(x.value)} <span class="muted">— ${esc(x.sources.join(', '))}</span></li>`).join('') : '<li class="muted">None found</li>');

  const acct = (id) => accounts.find((a) => a.id === id) || {};
  const label = (id) => `${esc(acct(id).site)}${acct(id).username ? ` (${esc(acct(id).username)})` : ''}`;
  const connections = (snap.connections || []).map((c) => `<li>${label(c.a)} ↔ ${label(c.b)} <span class="muted">— ${esc(c.reasons.join('; '))}</span></li>`).join('');

  const plan = snap.plan
    ? snap.plan.groups
        .map(
          (g) => `<h3>${esc(g.title)}</h3>${g.hint ? `<p class="muted">${esc(g.hint)}</p>` : ''}<ul class="plan">${g.items
            .map((i) => `<li class="${checks[i.id] ? 'done' : ''}"><span class="box">${checks[i.id] ? '✓' : ''}</span><div><strong>${esc(i.title)}</strong>${i.detail ? `<div class="muted">${esc(i.detail)}</div>` : ''}<div>${(i.links || []).map((l) => link(l.url, l.label)).join(' · ')}</div></div></li>`)
            .join('')}</ul>`
        )
        .join('')
    : '';

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Footprint report — ${esc(snap.seed.value)}</title>
<style>
:root{--bg:#fff;--fg:#141a24;--muted:#5b6678;--line:#e3e7ee;--accent:#0e9f8a;--red:#d64545;--warn:#c98a12;--good:#1f9d55}
@media (prefers-color-scheme:dark){:root{--bg:#0d121b;--fg:#e8edf5;--muted:#93a0b5;--line:#263043}}
body{background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;max-width:1200px;margin:0 auto;padding:32px 20px}
h1{margin:0 0 4px}h2{margin-top:36px;border-bottom:1px solid var(--line);padding-bottom:6px}
.muted{color:var(--muted);font-size:12.5px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:20px 0}
.card{border:1px solid var(--line);border-radius:10px;padding:14px}.card b{font-size:26px;display:block}
table{width:100%;border-collapse:collapse;font-size:13px}td,th{border-bottom:1px solid var(--line);padding:8px 6px;text-align:left;vertical-align:top}
.bar{height:6px;width:80px;background:var(--line);border-radius:3px;overflow:hidden;margin-bottom:3px}.bar span{display:block;height:100%;background:var(--accent)}
.t-low .bar span,.t-verylow .bar span{background:var(--warn)}.why{font-size:12px;color:var(--muted);max-width:340px}
.sig{border-left:4px solid var(--line);padding:6px 12px;margin:8px 0}.sig.red{border-color:var(--red)}.sig.warn{border-color:var(--warn)}.sig.good{border-color:var(--good)}
ul.plan{list-style:none;padding:0}ul.plan li{display:flex;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)}.box{width:18px;height:18px;border:1.5px solid var(--muted);border-radius:4px;flex:none;text-align:center;line-height:16px;font-size:12px}
li.done strong{text-decoration:line-through;color:var(--muted)}a{color:var(--accent)}
@media print{a{color:inherit}}
</style></head><body>
<h1>${safety ? 'Contact safety check' : 'Digital footprint report'}</h1>
<div class="muted">Seed: <strong>${esc(snap.seed.type)}</strong> “${esc(snap.seed.value)}” · ${esc(new Date(snap.startedAt).toLocaleString())} · ${esc(snap.status)}</div>
<div class="cards">
  ${safety && snap.trust ? `<div class="card"><span class="muted">Assessment</span><b>${esc(snap.trust.label)}</b><span class="muted">${esc(snap.trust.text)}</span></div>` : ''}
  ${!safety && snap.exposure ? `<div class="card"><span class="muted">Exposure score</span><b>${snap.exposure.score}/100</b><span class="muted">${esc(snap.exposure.level)}</span></div>` : ''}
  <div class="card"><span class="muted">Accounts (≥55% confidence)</span><b>${strong.length}</b><span class="muted">${accounts.length} candidates total</span></div>
  <div class="card"><span class="muted">Data breaches</span><b>${snap.breaches.length}</b></div>
  <div class="card"><span class="muted">Web mentions</span><b>${snap.mentions.filter((m) => m.mentionsTerm).length}</b></div>
</div>

<h2>Signals</h2>
${signals.map((s) => `<div class="sig ${esc(s.level)}"><strong>${esc(lvl[s.level] || s.level)}: ${esc(s.title)}</strong><div class="muted">${esc(s.detail)}</div></div>`).join('') || '<p class="muted">No signals.</p>'}

<h2>Cross-referenced identity</h2>
<div class="cards">
 <div class="card"><span class="muted">Names</span><ul>${idList(snap.identity && snap.identity.names)}</ul></div>
 <div class="card"><span class="muted">Locations</span><ul>${idList(snap.identity && snap.identity.locations)}</ul></div>
 <div class="card"><span class="muted">Websites</span><ul>${idList(snap.identity && snap.identity.websites)}</ul></div>
</div>

${connections ? `<h2>Connected accounts</h2><ul>${connections}</ul>` : ''}

${phone && phone.e164 ? `<h2>Phone</h2><table>
<tr><th>Number</th><td>${esc(phone.international)} (${esc(phone.national)})</td></tr>
<tr><th>Valid</th><td>${phone.valid ? 'Yes' : 'No'}</td></tr><tr><th>Type</th><td>${esc(phone.typeLabel)}</td></tr>
<tr><th>Country</th><td>${esc(phone.countryName || '')} ${esc(phone.callingCode)}</td></tr><tr><th>Region</th><td>${esc(phone.location || '—')}</td></tr>
<tr><th>Carrier</th><td>${esc((phone.live && phone.live.carrier) || phone.carrier || '—')}<div class="muted">${esc(phone.carrierNote)}</div></td></tr>
<tr><th>Time zones</th><td>${esc((phone.timezones || []).join(', '))}</td></tr></table>` : ''}

${email.length ? `<h2>Email</h2>${email.map((e) => `<p><strong>${esc(e.email)}</strong> — ${esc(e.provider)} provider · MX: ${esc((e.mx || []).slice(0, 2).join(', ') || 'none')}</p>`).join('')}` : ''}

${snap.breaches.length ? `<h2>Breaches</h2><table><tr><th>Breach</th><th>Date</th><th>Email</th><th>Data exposed</th></tr>${snap.breaches.map((b) => `<tr><td>${esc(b.name)}</td><td>${esc(b.date || '')}</td><td>${esc(b.email)}</td><td>${esc((b.data || []).join(', '))}</td></tr>`).join('')}</table>` : ''}

<h2>Accounts</h2>
<p class="muted">Confidence = how likely the account belongs to the person behind the seed. False-positive risk is the inverse. “Why” lists every point added or removed.</p>
<table><tr><th>Site</th><th>Username</th><th>Confidence</th><th>False-positive risk</th><th>Profile</th><th>Why</th><th>Links</th></tr>${accountRows}</table>

<h2>${safety ? 'Safety actions' : 'Removal plan'}</h2>
${plan}

<p class="muted" style="margin-top:40px">Generated ${esc(date(Date.now()))} by OSINT Digital Footprint Detector. Results come from public sources and automated checks; confirm before acting on them.</p>
</body></html>`;
}

function renderCsv(snap) {
  const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const rows = [['site', 'category', 'username', 'url', 'confidence', 'false_positive_risk', 'found_via', 'name', 'location', 'created', 'delete_url']];
  for (const a of snap.accounts) {
    rows.push([a.site, a.cat, a.username, a.url, a.confidence, a.band && a.band.risk, a.paths.map((p) => p.method).join('+'), a.profile && a.profile.name, a.profile && a.profile.location, a.profile && a.profile.created, a.deleteUrl]);
  }
  return rows.map((r) => r.map(q).join(',')).join('\r\n');
}

module.exports = { renderHtmlReport, renderCsv };
