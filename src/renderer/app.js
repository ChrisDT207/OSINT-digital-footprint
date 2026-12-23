'use strict';
/* global U, ForceGraph, GRAPH_COLORS */

const { html, raw, icon, ext, siteBadge, flag, fmtDate, fmtTime, ago, plural, httpsOnly } = U;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const S = {
  view: 'home',
  mode: 'audit',
  snap: null,
  scanId: null,
  running: false,
  settings: null,
  checks: {},
  history: [],
  filters: { q: '', cat: 'all', sort: 'confidence', bands: { high: true, medium: true, low: true, verylow: false } },
  collapsed: { verylow: true, manual: true, errors: true, discarded: true },
  mentionsAll: false,
  drawer: null,
  seen: new Set(),
  graph: null,
  graphHideLow: true,
  detected: null,
};

const NAV = [
  { id: 'home', label: 'New scan', icon: 'scan' },
  { group: 'Results' },
  { id: 'overview', label: 'Overview', icon: 'overview', needs: true },
  { id: 'accounts', label: 'Accounts', icon: 'accounts', needs: true },
  { id: 'graph', label: 'Identity graph', icon: 'graph', needs: true },
  { id: 'intel', label: 'Intel', icon: 'intel', needs: true },
  { id: 'web', label: 'Web mentions', icon: 'web', needs: true },
  { id: 'signals', label: 'Signals', icon: 'signals', needs: true },
  { id: 'plan', label: 'Removal plan', icon: 'plan', needs: true },
  { group: 'App' },
  { id: 'history', label: 'History', icon: 'history' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

const TYPE_LABEL = { username: 'Username', email: 'Email', phone: 'Phone', name: 'Real name', discord: 'Discord ID', domain: 'Domain' };
const BAND_NAMES = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence — check before acting', verylow: 'Very low — likely false positives' };
const BAND_SHORT = { high: 'High', medium: 'Medium', low: 'Low', verylow: 'Very low' };
const LEVEL_ORDER = { red: 0, warn: 1, info: 2, good: 3 };
const LEVEL_ICON = { red: 'flagRed', warn: 'alert', good: 'good', info: 'info' };
const LEVEL_LABEL = { red: 'Red flag', warn: 'Caution', good: 'Positive', info: 'Info' };

// ------------------------------------------------------------------ helpers
const toneOf = (a) => (a.band ? a.band.tone : a.confidence >= 80 ? 'high' : a.confidence >= 55 ? 'medium' : a.confidence >= 35 ? 'low' : 'verylow');
const strongAccounts = (snap) => snap.accounts.filter((a) => a.confidence >= 55);
const relevantMentions = (snap) => snap.mentions.filter((m) => m.mentionsTerm || m.kind === 'profile');
const planItems = (snap) => (snap.plan ? snap.plan.groups.flatMap((g) => g.items) : []);

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

const methodChip = (m) => html`<span class="method ${m}">${{ username: 'same username', email: 'email match', linked: 'linked', search: 'web search', displayname: 'display name', id: 'ID lookup' }[m] || m}</span>`;
const methods = (a) => [...new Set(a.paths.map((p) => p.method))].map(methodChip);

function confBlock(a) {
  const tone = toneOf(a);
  return html`<div class="conf" title="Confidence that this account belongs to the person behind the seed">
    <div class="conf-top"><span class="conf-num tone-${tone}">${a.confidence}%</span><span class="conf-label">FP risk: ${a.band ? a.band.risk : '—'}</span></div>
    <div class="conf-bar"><span class="bg-${tone}" style="width:${a.confidence}%"></span></div>
  </div>`;
}

// ------------------------------------------------------------------ nav
function renderNav() {
  const snap = S.snap;
  const counts = {};
  if (snap) {
    counts.accounts = strongAccounts(snap).length;
    counts.signals = snap.signals.filter((s) => s.level === 'red').length;
    counts.web = relevantMentions(snap).length;
    const items = planItems(snap);
    counts.plan = items.filter((i) => !S.checks[i.id]).length || null;
  }
  $('#nav').innerHTML = NAV.map((n) => {
    if (n.group) return html`<div class="nav-label">${n.group}</div>`;
    const c = counts[n.id];
    const label = n.id === 'plan' && (snap ? snap.opts.mode : S.mode) === 'safety' ? 'Safety actions' : n.label;
    return html`<button class="nav-item ${S.view === n.id ? 'active' : ''}" data-nav="${n.id}" ${raw(n.needs && !snap ? 'disabled' : '')}>
      ${icon(n.icon)}<span>${label}</span>${c ? html`<span class="count ${n.id === 'signals' ? 'red' : ''}">${c}</span>` : ''}
    </button>`;
  }).join('');
}

function go(view) {
  if (S.graph && view !== 'graph') {
    S.graph.destroy();
    S.graph = null;
  }
  S.view = view;
  renderNav();
  render(true);
}

// ------------------------------------------------------------------ render
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderNav();
    renderProgress();
    render(false);
    if (S.drawer) renderDrawer();
  });
}

function render(fresh) {
  const view = $('#view');
  const static_ = ['settings', 'history', 'home'].includes(S.view);
  if (!fresh && static_) return;
  if (S.view === 'graph') return renderGraph(view, fresh);
  if (S.view === 'accounts' && !fresh && $('#acct-results')) return updateAccounts();
  const top = view.scrollTop;
  view.classList.remove('flush');
  const fn = { home: viewHome, overview: viewOverview, accounts: viewAccounts, intel: viewIntel, web: viewWeb, signals: viewSignals, plan: viewPlan, history: viewHistory, settings: viewSettings }[S.view];
  if (!fn) return;
  const out = fn();
  if (out instanceof Promise) return;
  view.innerHTML = String(out);
  if (!fresh) view.scrollTop = top;
  else view.scrollTop = 0;
  if (S.view === 'accounts') updateAccounts();
}

function renderProgress() {
  const bar = $('#progress');
  const snap = S.snap;
  if (!S.running || !snap) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const { total, done } = snap.progress;
  bar.classList.toggle('indeterminate', !total);
  $('#progress-fill').style.width = total ? `${Math.min(100, (done / total) * 100)}%` : '0';
  const last = [...snap.logs].reverse().find((l) => l.level !== 'found') || snap.logs[snap.logs.length - 1];
  $('#progress-text').textContent = `${snap.accounts.length} candidates · ${last ? last.msg : 'Starting…'}`;
}

// ------------------------------------------------------------------ home
function viewHome() {
  const safety = S.mode === 'safety';
  const recent = S.history.slice(0, 5);
  return html`<div class="home">
    <div class="hero">
      <h1>${safety ? 'Check whether a contact is who they say they are' : 'See what the internet knows about you'}</h1>
      <p>${safety
        ? 'Enter the username, email, phone number, name or Discord ID someone is contacting you from. The scan cross-checks it across the web and flags scam warning signs: brand-new accounts, VoIP or disposable details, scam reports and identity mismatches.'
        : 'Enter a username, email, phone number, real name or Discord ID, and add any others you use below it: the more you add, the more it finds. The scan finds linked accounts, cross-references them into a footprint, scores each match so you can spot false positives, and builds a step-by-step removal plan.'}</p>
      <div class="modes">
        <div class="mode-card ${!safety ? 'active' : ''}" data-mode="audit"><h3>${icon('user')}My footprint</h3><p>Audit your own exposure: accounts, breaches, people-search listings — and how to remove them.</p></div>
        <div class="mode-card ${safety ? 'active' : ''}" data-mode="safety"><h3>${icon('shield')}Check a contact</h3><p>Scam check for someone you're dealing with online: trust signals, red flags and verification steps.</p></div>
      </div>
    </div>
    <div class="seed-types">
      ${[
        ['Username', 'Checked on 80+ sites including Instagram, Facebook, TikTok, X and LinkedIn.', 'username'],
        ['Email', 'Gravatar links, breaches, mail server, disposable check, GitHub commits.', 'email'],
        ['Phone', 'Validity, line type, region, carrier, time zone, scam reports.', 'phone'],
        ['Real name', 'Web search, username guesses, people-search opt-outs.', 'name'],
        ['Discord ID', 'Exact creation date from the ID; profile with a bot token.', 'discord'],
      ].map(([t, d, k]) => html`<div class="seed-type" data-focus-type="${k}"><b>${t}</b>${d}</div>`)}
    </div>
    <div class="how">
      <div class="card"><span class="n">1</span><b>Correlate</b><p>Each discovery (a linked account, an email in a bio, a website) becomes a new lead, up to ${S.settings ? S.settings.options.maxDepth : 2} hops from your seed.</p></div>
      <div class="card"><span class="n">2</span><b>Cross-reference</b><p>Names, locations, photos and links are compared across accounts. Matches raise confidence; conflicts lower it.</p></div>
      <div class="card"><span class="n">3</span><b>Act</b><p>${safety ? 'Get a plain-language verdict and concrete verification steps.' : 'Work through deletion links, broker opt-outs and breach fixes, and tick them off.'}</p></div>
    </div>
    ${recent.length
      ? html`<div class="section"><div class="section-title">Recent scans</div>${recent.map(histRow)}</div>`
      : ''}
  </div>`;
}

// ------------------------------------------------------------------ overview
function viewOverview() {
  const snap = S.snap;
  const safety = snap.opts.mode === 'safety';
  const strong = strongAccounts(snap);
  const byBand = { high: 0, medium: 0, low: 0, verylow: 0 };
  for (const a of snap.accounts) byBand[toneOf(a)]++;
  const ents = snap.entities.filter((e) => e.depth > 0 && e.status !== 'skipped');
  const signals = [...snap.signals].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  const identity = snap.identity || liveIdentity(snap);
  const done = snap.status !== 'running';

  const hero = safety ? trustCard(snap) : exposureCard(snap);

  return html`
    <div class="view-head">
      <div>
        <h1>${safety ? 'Safety check' : 'Footprint overview'} <span class="chip">${TYPE_LABEL[snap.seed.type]}</span></h1>
        <p class="mono">${snap.seed.value}</p>
      </div>
      <div class="toolbar">${exportButtons(snap)}</div>
    </div>
    <div class="grid hero-row">
      ${hero}
      <div class="grid cols-2">
        <div class="card stat"><span class="k">Accounts tied to this identity</span><span class="v">${strong.length}</span>
          <span class="sub"><span class="tone-high">${byBand.high} high</span><span class="tone-medium">${byBand.medium} medium</span><span class="tone-low">${byBand.low} low</span><span class="muted">${byBand.verylow} likely false</span></span></div>
        <div class="card stat"><span class="k">Identifiers discovered</span><span class="v">${ents.length}</span>
          <span class="sub">${Object.entries(countBy(ents, (e) => e.type)).map(([t, n]) => html`<span>${n} ${TYPE_LABEL[t].toLowerCase()}</span>`)}</span></div>
        <div class="card stat"><span class="k">Data breaches</span><span class="v ${snap.breaches.length ? 'tone-low' : ''}">${snap.breaches.length}</span>
          <span class="sub">${snap.breaches.length ? html`<span>${snap.breaches.slice(0, 3).map((b) => b.name).join(', ')}${snap.breaches.length > 3 ? '…' : ''}</span>` : html`<span class="muted">${Object.keys(snap.intel.email).length ? 'None found' : 'Scan an email to check'}</span>`}</span></div>
        <div class="card stat"><span class="k">Web mentions</span><span class="v">${relevantMentions(snap).length}</span>
          <span class="sub"><span>${snap.searchCount} searches</span><span>${snap.mentions.filter((m) => m.kind === 'broker').length} people-search</span></span></div>
      </div>
    </div>

    <div class="grid cols-2 section">
      <div class="card">
        <h2>Cross-referenced identity ${done ? '' : html`<span class="chip">live</span>`}</h2>
        ${identityBlock(identity)}
        ${publicEmails(snap, done)}
      </div>
      <div class="card">
        <h2>Top signals <a class="small" data-nav="signals" style="margin-left:auto;text-transform:none;letter-spacing:0">See all</a></h2>
        ${signals.length ? signals.slice(0, 5).map(signalRow) : html`<div class="empty">${done ? 'No signals.' : html`<span class="spinner"></span>`}</div>`}
      </div>
    </div>

    ${connectionsCard(snap)}

    <div class="section">
      <div class="section-title">Strongest matches <a class="small" data-nav="accounts" style="text-transform:none;letter-spacing:0">All ${snap.accounts.length} candidates</a></div>
      <div class="acct-list">${snap.accounts.slice(0, 6).map(acctRow)}</div>
      ${!snap.accounts.length ? html`<div class="card empty">${done ? 'No accounts found.' : html`<span class="spinner"></span> Looking…`}</div>` : ''}
    </div>

    <div class="section">
      <div class="section-title">Activity</div>
      <div class="log" id="log">${snap.logs.slice(-120).map((l) => html`<div class="${l.level}"><span class="t">${fmtTime(l.t)}</span>${l.msg}</div>`)}</div>
    </div>`;
}

// Accounts that evidence ties to each other (e.g. Facebook <-> Instagram).
function connectionsCard(snap) {
  const list = snap.connections || [];
  if (!list.length) return '';
  const side = (id) => {
    const a = snap.accounts.find((x) => x.id === id);
    return a ? html`<a class="pill" data-acct="${a.id}">${a.site}${a.username ? ` · ${a.username}` : ''}</a>` : '';
  };
  return html`<div class="card section"><h2>Connected accounts</h2>
    <p class="small muted" style="margin-top:0">Accounts that public evidence ties to each other. Click one for details.</p>
    ${list.slice(0, 10).map((c) => html`<div class="conn">${side(c.a)}<span class="muted">↔</span>${side(c.b)}<span class="small muted">${c.reasons.join(' · ')}</span></div>`)}
  </div>`;
}

function countBy(arr, f) {
  const m = {};
  for (const x of arr) m[f(x)] = (m[f(x)] || 0) + 1;
  return m;
}

function gauge(score, color) {
  const r = 54;
  const c = 2 * Math.PI * r;
  const off = c * (1 - score / 100);
  return raw(`<svg class="gauge" viewBox="0 0 132 132"><circle class="track" cx="66" cy="66" r="${r}" fill="none" stroke-width="11"/>
    <circle cx="66" cy="66" r="${r}" fill="none" stroke="${color}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${off}" transform="rotate(-90 66 66)"/>
    <text x="66" y="64" text-anchor="middle" font-size="30" font-weight="700">${score}</text><text x="66" y="84" text-anchor="middle" font-size="11" fill="#7f8ba0">/ 100</text></svg>`);
}

function exposureCard(snap) {
  const e = snap.exposure;
  if (!e) return html`<div class="card"><h2>Exposure score</h2><div class="empty"><span class="spinner"></span><div>Calculated when the scan finishes</div></div></div>`;
  const color = e.score >= 75 ? '#f87171' : e.score >= 50 ? '#fb923c' : e.score >= 25 ? '#fbbf24' : '#34d399';
  return html`<div class="card"><h2>Exposure score</h2>
    <div class="gauge-wrap">${gauge(e.score, color)}
      <div class="gauge-meta"><h3 style="color:${color}">${e.level} exposure</h3><p>How much of you is findable and linkable from this one seed.</p>
      <ul class="parts">${e.parts.map((p) => html`<li><span>${p.label}</span><b>+${p.pts}</b></li>`)}</ul></div>
    </div></div>`;
}

function trustCard(snap) {
  const t = snap.trust;
  if (!t) return html`<div class="card"><h2>Assessment</h2><div class="empty"><span class="spinner"></span><div>Verdict when the scan finishes</div></div></div>`;
  return html`<div class="verdict ${t.tone}">
    <div class="meter"><b>${t.risk}</b><span class="small muted">risk / 100</span></div>
    <div><div class="big">${t.label}</div><div>${t.text}</div>
      <div class="counts"><span style="color:var(--red)">${plural(t.red, 'red flag')}</span><span style="color:var(--warn)">${plural(t.warn, 'caution')}</span><span style="color:var(--good)">${plural(t.good, 'positive')}</span></div>
      <div class="small muted" style="margin-top:6px">Indicators, not proof. Always verify through a channel you trust.</div></div>
  </div>`;
}

function liveIdentity(snap) {
  const strong = strongAccounts(snap);
  const tally = (pick) => {
    const m = new Map();
    for (const a of strong) {
      const v = pick(a);
      if (!v) continue;
      const k = String(v).toLowerCase();
      if (!m.has(k)) m.set(k, { value: v, sources: [] });
      m.get(k).sources.push(a.site);
    }
    return [...m.values()].sort((x, y) => y.sources.length - x.sources.length);
  };
  return {
    names: tally((a) => a.profile && a.profile.name && /\s/.test(a.profile.name) && a.profile.name),
    locations: tally((a) => a.profile && a.profile.location),
    companies: tally((a) => a.profile && a.profile.company),
    websites: tally((a) => a.profile && a.profile.website),
  };
}

function identityBlock(id) {
  const rows = [
    ['Names', id.names],
    ['Locations', id.locations],
    ['Work', id.companies],
    ['Websites', id.websites],
  ];
  const any = rows.some(([, v]) => v && v.length);
  if (!any) return html`<div class="empty small">No profile details found yet. Names, locations and links appear here once accounts with public profiles are found.</div>`;
  return html`<div class="kv">${rows
    .filter(([, v]) => v && v.length)
    .map(
      ([k, v]) => html`<div class="k">${k}</div><div class="v"><ul class="id-list">${v.slice(0, 4).map(
        (x) => html`<li><span class="val">${k === 'Websites' ? ext(x.value, x.value) : x.value}</span><span class="agree" title="${x.sources.join(', ')}"><b>${x.sources.length}</b> source${x.sources.length > 1 ? 's' : ''} · ${x.sources.slice(0, 3).join(', ')}</span></li>`
      )}</ul></div>`
    )}</div>
    ${id.oldest ? html`<div class="small muted" style="margin-top:12px">Oldest account: ${id.oldest.site}, ${fmtDate(id.oldest.date)} (${ago(id.oldest.date)})</div>` : ''}`;
}

// Emails the scan found in public, and what to do when there are none.
function publicEmails(snap, done) {
  const given = new Set([snap.seed, ...(snap.opts.extras || [])].map((s) => String(s.value).toLowerCase()));
  const emails = snap.entities.filter((e) => e.type === 'email' && e.confidence >= 50 && !given.has(e.value.toLowerCase()));
  const hidden = snap.accounts.filter((a) => a.confidence >= 35 && a.profile && a.profile.hiddenEmail);
  if (!done && !emails.length) return '';
  const hasEmail = Object.keys(snap.intel.email).length > 0;
  return html`<div style="margin-top:14px"><div class="small muted" style="margin-bottom:4px">Public emails</div>
    ${emails.slice(0, 6).map((e) => html`<div class="conn"><span class="pill">${e.value}</span><span class="small muted">${(e.sources[0] || {}).relation} · ${e.confidence}%</span></div>`)}
    ${!emails.length ? html`<div class="small">None published on the accounts found.${hasEmail ? '' : snap.opts.mode === 'safety' ? ' If they gave you an email, add it under “Also theirs” to check it.' : ' That is good for your privacy. Add your email under “Also mine” to check it for breaches and linked accounts.'}</div>` : ''}
    ${hidden.slice(0, 3).map((a) => html`<div class="small muted" style="margin-top:4px">${a.site} (${a.username}) offers a contact email to signed-in visitors. <a data-url="${a.url}/about">Open the channel</a></div>`)}
  </div>`;
}

function exportButtons(snap) {
  return html`<button class="btn sm" data-export="html">${icon('download')}Report</button>
    <button class="btn sm" data-export="csv">CSV</button><button class="btn sm" data-export="json">JSON</button>`;
}

// ------------------------------------------------------------------ accounts
function acctRow(a) {
  const p = a.profile || {};
  const isNew = !S.seen.has(a.id);
  S.seen.add(a.id);
  const line1 = [p.name, p.location].filter(Boolean).join(' · ');
  const line2 = p.bio || (p.created ? `Joined ${fmtDate(p.created)}` : '');
  const avatar = p.avatar && a.confidence >= 35 ? p.avatar : null;
  return html`<div class="acct ${isNew && S.running ? 'new' : ''}" data-acct="${a.id}">
    ${siteBadge(a.site, avatar)}
    <div class="title"><div class="site">${a.site} ${methods(a)}</div><div class="user">${a.username || a.url}</div></div>
    ${confBlock(a)}
    <div class="info">${line1 ? html`<div class="line">${line1}</div>` : ''}${line2 ? html`<div class="line muted">${line2}</div>` : ''}${!line1 && !line2 ? html`<div class="line muted">${a.unverifiable ? 'Linked, not auto-verified — open to confirm' : 'No public profile details'}</div>` : ''}</div>
    <div class="actions">
      <button class="btn ghost sm" data-url="${a.url}" title="Open profile">${icon('external')}</button>
      ${a.deleteUrl ? html`<button class="btn ghost sm" data-url="${a.deleteUrl}" title="Delete / account settings">${icon('trash')}</button>` : ''}
    </div>
  </div>`;
}

function viewAccounts() {
  const snap = S.snap;
  const cats = [...new Set(snap.accounts.map((a) => a.cat))].sort();
  return html`<div class="view-head">
      <div><h1>Accounts</h1><p>Every candidate account with a confidence score — how likely it belongs to the person behind the seed. Click one to see exactly why it got its score.</p></div>
      <div class="toolbar">${exportButtons(snap)}</div>
    </div>
    <div class="filters">
      <input type="search" id="acct-q" placeholder="Filter by site, username, name…" value="${S.filters.q}">
      <span id="band-chips"></span>
      <select id="acct-cat"><option value="all">All categories</option>${cats.map((c) => html`<option value="${c}" ${raw(S.filters.cat === c ? 'selected' : '')}>${c}</option>`)}</select>
      <select id="acct-sort">
        <option value="confidence" ${raw(S.filters.sort === 'confidence' ? 'selected' : '')}>Sort: confidence</option>
        <option value="site" ${raw(S.filters.sort === 'site' ? 'selected' : '')}>Sort: site</option>
        <option value="recent" ${raw(S.filters.sort === 'recent' ? 'selected' : '')}>Sort: newest found</option>
      </select>
    </div>
    <div id="acct-results"></div>`;
}

function updateAccounts() {
  const snap = S.snap;
  const f = S.filters;
  const q = f.q.trim().toLowerCase();
  const counts = { high: 0, medium: 0, low: 0, verylow: 0 };
  for (const a of snap.accounts) counts[toneOf(a)]++;
  $('#band-chips').innerHTML = String(
    html`${Object.keys(counts).map(
      (b) => html`<button class="fchip ${f.bands[b] ? 'on' : ''}" data-band="${b}"><span class="dot bg-${b}"></span>${BAND_SHORT[b]} <span class="n">${counts[b]}</span></button>`
    )}`
  );
  let list = snap.accounts.filter((a) => (f.cat === 'all' || a.cat === f.cat) && (!q || [a.site, a.username, a.profile && a.profile.name, a.profile && a.profile.location, a.cat].filter(Boolean).join(' ').toLowerCase().includes(q)));
  if (f.sort === 'site') list = [...list].sort((a, b) => a.site.localeCompare(b.site));
  if (f.sort === 'recent') list = [...list].sort((a, b) => b.foundAt - a.foundAt);
  const groups = ['high', 'medium', 'low', 'verylow'].filter((b) => f.bands[b]).map((b) => ({ b, items: list.filter((a) => toneOf(a) === b) }));

  const scans = snap.usernameScans || [];
  const errors = scans.flatMap((s) => s.errors.map((e) => ({ ...e, username: s.username })));
  const discarded = scans.flatMap((s) => s.discarded.map((e) => ({ ...e, username: s.username })));
  const manual = scans.slice(0, 4);

  const top = $('#view').scrollTop;
  $('#acct-results').innerHTML = String(html`
    ${groups.map(({ b, items }) =>
      items.length
        ? html`<div class="group-head ${S.collapsed[b] ? 'collapsed' : ''}" data-collapse="${b}"><span class="caret">▾</span><span class="tone-${b}">${BAND_NAMES[b]}</span><span>${items.length}</span><span class="line"></span></div>
           ${S.collapsed[b] ? '' : html`<div class="acct-list">${items.map(acctRow)}</div>`}`
        : ''
    )}
    ${!list.length ? html`<div class="card empty">${snap.status === 'running' ? html`<span class="spinner"></span> Scanning…` : 'No accounts match these filters.'}</div>` : ''}

    ${manual.length
      ? html`<div class="group-head ${S.collapsed.manual ? 'collapsed' : ''}" data-collapse="manual"><span class="caret">▾</span>Check manually — sites that block automated checks<span class="line"></span></div>
      ${S.collapsed.manual ? '' : html`<div class="card"><p class="small muted" style="margin-top:0">These platforms hide profiles behind logins or bot protection, so they can't be verified automatically. Open each link to see if the account exists.</p>
        ${manual.map((s) => html`<div style="margin:8px 0"><span class="mono">${s.username}</span><div class="pill-row" style="margin-top:6px">${s.manual.map((m) => html`<a class="pill" data-url="${m.url}">${m.site}</a>`)}</div></div>`)}</div>`}`
      : ''}
    ${discarded.length
      ? html`<div class="group-head ${S.collapsed.discarded ? 'collapsed' : ''}" data-collapse="discarded"><span class="caret">▾</span>Discarded as false positives <span>${discarded.length}</span><span class="line"></span></div>
      ${S.collapsed.discarded ? '' : html`<div class="card"><p class="small muted" style="margin-top:0">These sites said the account exists — but they also said a random made-up username exists, so the result can't be trusted.</p>
        <table class="plain"><tr><th>Site</th><th>Username</th><th>Reason</th></tr>${discarded.map((d) => html`<tr><td>${ext(d.url, d.site)}</td><td class="mono">${d.username}</td><td class="muted">${d.reason}</td></tr>`)}</table></div>`}`
      : ''}
    ${errors.length
      ? html`<div class="group-head ${S.collapsed.errors ? 'collapsed' : ''}" data-collapse="errors"><span class="caret">▾</span>Couldn't check <span>${errors.length}</span><span class="line"></span></div>
      ${S.collapsed.errors ? '' : html`<div class="card"><table class="plain"><tr><th>Site</th><th>Username</th><th>Problem</th></tr>${errors.map((d) => html`<tr><td>${ext(d.url, d.site)}</td><td class="mono">${d.username}</td><td class="muted">${d.reason}</td></tr>`)}</table></div>`}`
      : ''}`);
  $('#view').scrollTop = top;
}

// ------------------------------------------------------------------ drawer
function openDrawer(id) {
  S.drawer = id;
  renderDrawer();
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  $('#drawer-backdrop').hidden = false;
}
function closeDrawer() {
  S.drawer = null;
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#drawer-backdrop').hidden = true;
}

function renderDrawer() {
  const snap = S.snap;
  const a = snap && snap.accounts.find((x) => x.id === S.drawer);
  if (!a) return closeDrawer();
  const p = a.profile || {};
  const tone = toneOf(a);
  const lines = a.breakdown || [];
  const total = lines.reduce((s, l) => s + l.pts, 0);
  const avatar = httpsOnly(p.avatar);
  const entity = (id) => snap.entities.find((e) => e.id === id) || snap.accounts.find((x) => x.id === id);
  const checkId = `acct:${a.key}`;
  const rows = [
    ['Display name', p.displayName],
    ['Past names', p.aliases && p.aliases.length ? p.aliases.join(', ') : null],
    ['Name', p.name],
    ['Location', p.location],
    ['Work', p.company],
    ['Joined', p.created ? `${fmtDate(p.created)} (${ago(p.created)})` : null],
    ['Website', p.website ? ext(p.website, p.website) : null],
    ['Emails', p.emails && p.emails.length ? p.emails.join(', ') : null],
    ['Contact email', p.hiddenEmail ? 'Shown on YouTube to signed-in visitors (channel description, “more info”)' : null],
    ['Account ID', p.platformId],
    ['Status', p.flags ? [p.flags.tradeBanned && 'trade-banned', p.flags.vacBanned && 'VAC ban', p.flags.limited && 'limited account', p.flags.private && 'private profile'].filter(Boolean).join(', ') : null],
    ['Stats', p.stats ? Object.entries(p.stats).filter(([, v]) => v != null).map(([k, v]) => `${v} ${k}`).join(' · ') : null],
  ].filter(([, v]) => v);

  const prevBody = $('#drawer .drawer-body');
  const keepTop = prevBody && prevBody.dataset.acct === a.id ? prevBody.scrollTop : 0;
  $('#drawer').innerHTML = String(html`
    <div class="drawer-head">
      ${avatar ? html`<img class="avatar-lg" src="${avatar}" alt="" referrerpolicy="no-referrer">` : siteBadge(a.site)}
      <div style="flex:1;min-width:0"><h2>${a.site}</h2><div class="mono muted">${a.username || ''}</div><div style="margin-top:4px">${methods(a)} <span class="chip">${a.cat}</span></div></div>
      <button class="btn ghost" data-close-drawer>${icon('x')}</button>
    </div>
    <div class="drawer-body" data-acct="${a.id}">
      <div class="card" style="display:flex;gap:18px;align-items:center">
        <div style="text-align:center;min-width:90px"><div class="conf-num tone-${tone}" style="font-size:32px">${a.confidence}%</div><div class="small muted">confidence</div></div>
        <div style="flex:1"><div><b class="tone-${tone}">${a.band ? a.band.label : ''} confidence</b> · False-positive risk <b>${a.band ? a.band.risk.toLowerCase() : ''}</b></div>
          <div class="small muted" style="margin-top:4px">${tone === 'high' ? 'Strong, independent evidence ties this account to the identity.' : tone === 'medium' ? 'Probably the same person, but the link is mostly the username. Open it to confirm.' : 'Weak evidence — this may well be a different person who uses the same name or handle.'}</div>
          <div class="conf-bar" style="margin-top:8px"><span class="bg-${tone}" style="width:${a.confidence}%"></span></div></div>
      </div>
      <div class="links-row" style="margin-top:12px">
        <button class="btn sm" data-url="${a.url}">${icon('external')}Open profile</button>
        ${a.deleteUrl ? html`<button class="btn sm" data-url="${a.deleteUrl}">${icon('trash')}Delete / settings</button>` : html`<button class="btn sm" data-url="https://duckduckgo.com/?q=${encodeURIComponent('how to delete ' + a.site + ' account')}">How to delete</button>`}
        ${S.snap.opts.mode === 'audit' ? html`<button class="btn sm" data-check="${checkId}">${S.checks[checkId] ? '✓ Handled' : 'Mark as handled'}</button>` : ''}
      </div>

      ${linkedInfo(a, snap)}

      <h3 style="margin-top:22px">Why this score</h3>
      <ul class="why-list">${lines.map((l) => html`<li><span class="pts ${l.pts > 0 ? 'pos' : l.pts < 0 ? 'neg' : ''}">${l.pts > 0 ? '+' : ''}${l.pts}</span><span>${l.text}</span></li>`)}</ul>
      <div class="why-total"><span>Total (capped 2–99)</span><span>${total} → ${a.confidence}%</span></div>

      ${rows.length ? html`<h3>Public profile</h3><div class="kv">${rows.map(([k, v]) => html`<div class="k">${k}</div><div class="v">${v}</div>`)}</div>` : ''}
      ${p.bio ? html`<h3>Bio</h3><div class="small" style="white-space:pre-wrap;color:var(--text-2)">${p.bio}</div>` : ''}
      ${p.links && p.links.length ? html`<h3>Links on profile</h3><div class="pill-row">${p.links.slice(0, 20).map((l) => html`<a class="pill" data-url="${l}">${l.replace(/^https?:\/\//, '').slice(0, 50)}</a>`)}</div>` : ''}

      <h3>How it was found</h3>
      <ul class="why-list paths">${a.paths.map((pth) => {
        const src = pth.via && entity(pth.via);
        return html`<li><span class="pts">${methodChip(pth.method)}</span><span>${pth.method === 'username' ? 'Username scan of ' : pth.method === 'linked' ? 'Linked from ' : pth.method === 'search' ? 'Web search for ' : pth.method === 'email' ? 'Email lookup of ' : 'Lookup of '}<b>${src ? src.site || src.value : pth.viaLabel}</b>${src && src.confidence != null ? html` <span class="muted">(lead ${Math.round(src.confidence)}%)</span>` : ''}</span></li>`;
      })}</ul>

      ${avatar ? html`<h3>Profile photo check</h3><p class="small muted" style="margin-top:0">Reverse-image search shows where else this photo appears — the fastest way to catch a stolen or stock photo.</p>
        <div class="links-row">${reverseImageLinks(avatar).map((l) => html`<button class="btn sm" data-url="${l.url}">${icon('image')}${l.label}</button>`)}</div>` : ''}
    </div>`);
  $('#drawer .drawer-body').scrollTop = keepTop;
}

// What else this account leads to: other accounts, emails, names, breaches.
function linkedInfo(a, snap) {
  const chip = (x) => html`<a class="pill" data-acct="${x.id}">${x.site}${x.username ? ` · ${x.username}` : ''} <span class="muted">${x.confidence}%</span></a>`;
  const conns = (snap.connections || []).filter((c) => c.a === a.id || c.b === a.id);
  const leads = snap.entities.filter((e) => e.sources.some((s) => s.from === a.id));
  const emails = [...new Set([...((a.profile || {}).emails || []), ...leads.filter((e) => e.type === 'email').map((e) => e.value)].map((e) => e.toLowerCase()))];
  const breaches = snap.breaches.filter((b) => emails.includes(String(b.email).toLowerCase()));
  const known = new Set([snap.seed, ...(snap.opts.extras || [])].map((s) => String(s.value).toLowerCase()));
  const canAdd = !S.running && a.username && !/^\d+$/.test(a.username) && !known.has(a.username.toLowerCase());
  const none = !conns.length && !leads.length && !emails.length;
  return html`<h3 style="margin-top:22px">Connected to this account</h3>
    ${conns.slice(0, 12).map((c) => {
      const o = snap.accounts.find((x) => x.id === (c.a === a.id ? c.b : c.a));
      return o ? html`<div class="conn">${chip(o)}<span class="small muted">${c.reasons.join(' · ')}</span></div>` : '';
    })}
    ${emails.length ? html`<div class="conn"><span class="small muted">Public email</span>${emails.map((e) => html`<span class="pill">${e}</span>`)}${breaches.length ? html`<span class="small">in ${plural(breaches.length, 'breach', 'breaches')}</span>` : ''}</div>` : ''}
    ${leads.filter((e) => e.type !== 'email').slice(0, 10).map((e) => html`<div class="conn"><span class="pill">${e.value}</span><span class="small muted">${(e.sources.find((s) => s.from === a.id) || {}).relation}${e.status === 'skipped' ? ' · not followed' : ''}</span></div>`)}
    ${none ? html`<p class="small muted" style="margin:0">This profile doesn't publish an email or any other account.</p>` : ''}
    ${canAdd ? html`<div class="links-row" style="margin-top:8px"><button class="btn sm" data-same-person="${a.username}">${icon('scan')}Same person: rescan with this name</button></div>` : ''}`;
}

function reverseImageLinks(url) {
  const u = encodeURIComponent(url);
  return [
    { label: 'Google Lens', url: `https://lens.google.com/uploadbyurl?url=${u}` },
    { label: 'TinEye', url: `https://tineye.com/search?url=${u}` },
    { label: 'Yandex', url: `https://yandex.com/images/search?rpt=imageview&url=${u}` },
  ];
}

// ------------------------------------------------------------------ graph
function renderGraph(view, fresh) {
  if (fresh || !S.graph || !$('#graph')) {
    if (S.graph) S.graph.destroy();
    view.classList.add('flush');
    const T = GRAPH_COLORS.TYPE_COLOR;
    const C = GRAPH_COLORS.TONE_COLOR;
    view.innerHTML = String(html`<div class="graph-wrap">
      <canvas id="graph"></canvas>
      <div class="graph-legend">
        <div class="small muted">Identifiers</div>
        ${Object.entries(T).map(([k, c]) => html`<div class="row"><span class="sw" style="background:${c}"></span>${TYPE_LABEL[k]}</div>`)}
        <div class="small muted" style="margin-top:4px">Accounts (by confidence)</div>
        ${Object.entries(C).map(([k, c]) => html`<div class="row"><span class="sq" style="background:${c}"></span>${BAND_SHORT[k]}</div>`)}
      </div>
      <div class="graph-controls">
        <button class="btn sm" id="graph-low">${S.graphHideLow ? 'Show' : 'Hide'} low-confidence</button>
        <button class="btn sm" id="graph-fit">Fit</button>
      </div>
      <div class="graph-tip" id="graph-tip" hidden></div>
      <div class="graph-hint">Drag to pan · scroll to zoom · click an account for details</div>
    </div>`);
    S.graph = new ForceGraph($('#graph'), {
      onSelect: (n) => {
        if (n && n.kind === 'account') openDrawer(n.id);
      },
    });
    S.graph.tip = $('#graph-tip');
    S.graph.minConfidence = S.graphHideLow ? 35 : 0;
    $('#graph-fit').onclick = () => S.graph.fit();
    $('#graph-low').onclick = () => {
      S.graphHideLow = !S.graphHideLow;
      S.graph.minConfidence = S.graphHideLow ? 35 : 0;
      $('#graph-low').textContent = `${S.graphHideLow ? 'Show' : 'Hide'} low-confidence`;
      S.graph.setData(S.snap);
    };
    S.graph.setData(S.snap);
    setTimeout(() => S.graph && S.graph.fit(), 1600);
    return;
  }
  S.graph.setData(S.snap);
}

// ------------------------------------------------------------------ intel
function viewIntel() {
  const snap = S.snap;
  const phones = Object.values(snap.intel.phone);
  const emails = Object.values(snap.intel.email);
  const discords = Object.values(snap.intel.discord);
  const domains = Object.values(snap.intel.domain);
  const names = Object.values(snap.intel.name);
  const any = phones.length + emails.length + discords.length + domains.length + names.length;
  return html`<div class="view-head"><div><h1>Intel</h1><p>Details pulled for each phone number, email, Discord ID, domain and name in the investigation.</p></div></div>
    ${!any ? html`<div class="card empty">${snap.status === 'running' ? html`<span class="spinner"></span>` : 'No phone, email, Discord or domain details for this seed.'}</div>` : ''}
    ${phones.map(phoneCard)}
    ${emails.map((e) => emailCard(e, snap))}
    ${discords.map(discordCard)}
    ${domains.map(domainCard)}
    ${names.map((n) => html`<div class="card section"><h2>Name · ${n.name}</h2><div class="small muted">Username guesses built from this name</div><div class="pill-row" style="margin-top:8px">${(n.permutations || []).map((p) => html`<span class="pill">${p}</span>`)}</div></div>`)}`;
}

function phoneCard(p) {
  if (!p.e164) return html`<div class="card section"><h2>Phone</h2><div>Could not parse “${p.input}”.</div></div>`;
  const carrier = (p.live && p.live.carrier) || p.carrier;
  const type = (p.live && p.live.type) || p.typeLabel;
  return html`<div class="card section">
    <h2>Phone number ${p.valid ? html`<span class="chip" style="color:var(--good)">valid</span>` : html`<span class="chip" style="color:var(--red)">invalid</span>`}</h2>
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px"><span class="flag">${flag(p.country)}</span><span class="big-number">${p.international}</span><span class="muted">${p.national}</span></div>
    <div class="grid cols-2">
      <div class="kv">
        <div class="k">Country</div><div class="v">${p.countryName || '—'} (${p.country || '?'}) · ${p.callingCode}</div>
        <div class="k">Region</div><div class="v">${p.location || html`<span class="muted">Not region-specific (mobile/VoIP/non-geographic)</span>`}</div>
        <div class="k">Line type</div><div class="v">${type}</div>
        <div class="k">Carrier</div><div class="v">${carrier || html`<span class="muted">Unknown</span>`}${p.live ? html` <span class="chip">live</span>` : ''}<div class="small muted">${p.carrierNote}</div></div>
      </div>
      <div class="kv">
        <div class="k">Time zone</div><div class="v">${(p.timezones || []).join(', ') || '—'}</div>
        ${p.nanp ? html`<div class="k">Area code</div><div class="v">${p.nanp.areaCode}${p.location ? html` <span class="muted">(${p.location})</span>` : ''}</div><div class="k">Exchange / line</div><div class="v mono">${p.nanp.exchange}-${p.nanp.line}</div>` : ''}
        <div class="k">E.164</div><div class="v mono">${p.e164}</div>
        <div class="k">Possible length</div><div class="v">${p.possible ? 'Yes' : 'No'}</div>
      </div>
    </div>
    <h2 style="margin-top:16px">Formats searched</h2><div class="pill-row">${p.formats.map((f) => html`<span class="pill">${f}</span>`)}</div>
    <h2 style="margin-top:16px">Scam & caller lookups</h2>
    <div class="links-row">${p.scamLinks.map((l) => html`<button class="btn sm" data-url="${l.url}">${icon('external')}${l.name}</button>`)}</div>
  </div>`;
}

function emailCard(e, snap) {
  const breaches = snap.breaches.filter((b) => b.email === e.email);
  const providerTone = { disposable: 'var(--red)', relay: 'var(--warn)', free: 'var(--text-2)', custom: 'var(--accent)' }[e.provider];
  const g = e.gravatar;
  return html`<div class="card section">
    <h2>Email · <span class="mono" style="text-transform:none;letter-spacing:0;color:var(--text)">${e.email}</span> <span class="chip" style="color:${providerTone}">${e.provider} provider</span></h2>
    <div class="grid cols-2">
      <div class="kv">
        <div class="k">Domain</div><div class="v">${e.domain}</div>
        <div class="k">Mail servers</div><div class="v">${e.mx && e.mx.length ? e.mx.slice(0, 3).join(', ') : html`<span class="muted">${e.mxLookup && e.mxLookup !== 'ok' ? 'Lookup ' + e.mxLookup : 'None published'}</span>`}</div>
        <div class="k">GitHub commits</div><div class="v">${e.github && e.github.length ? e.github.join(', ') : html`<span class="muted">None found</span>`}</div>
      </div>
      <div class="kv">
        <div class="k">Gravatar</div><div class="v">${g ? html`${g.name || 'Profile'}${g.location ? ' · ' + g.location : ''}<div class="small muted">${plural((g.linked || []).length, 'linked account')} · ${plural((g.emails || []).length, 'extra email')}</div>` : html`<span class="muted">No public profile</span>`}</div>
        <div class="k">Breaches</div><div class="v">${breaches.length ? html`<b style="color:var(--warn)">${breaches.length}</b> <span class="muted">via ${e.breaches && e.breaches.source}</span>` : html`<span class="muted">${e.breaches && e.breaches.error ? 'Lookup failed' : 'None found'}</span>`}${e.breaches && e.breaches.pastes ? html`<div class="small muted">${plural(e.breaches.pastes, 'paste')} also reference it</div>` : ''}</div>
      </div>
    </div>
    ${breaches.length ? html`<h2 style="margin-top:16px">Breaches</h2>${breaches.map((b) => html`<div class="breach"><div class="n">${b.name}<span class="muted small">${b.date || ''}</span>${b.domain ? html`<span class="small">${ext('https://' + b.domain, b.domain)}</span>` : ''}</div>
      <div class="pill-row" style="margin:5px 0">${(b.data || []).slice(0, 10).map((d) => html`<span class="pill" style="font-family:var(--sans)">${d}</span>`)}</div>
      ${b.description ? html`<div class="d">${b.description.slice(0, 260)}${b.description.length > 260 ? '…' : ''}</div>` : ''}</div>`)}` : ''}
  </div>`;
}

function discordCard(d) {
  const p = d.profile;
  return html`<div class="card section"><h2>Discord ID · <span class="mono" style="text-transform:none;letter-spacing:0;color:var(--text)">${d.id}</span></h2>
    <div class="grid cols-2">
      <div class="kv">
        <div class="k">Created</div><div class="v">${new Date(d.created).toLocaleString()}</div>
        <div class="k">Account age</div><div class="v">${d.ageDays >= 365 ? (d.ageDays / 365).toFixed(1) + ' years' : d.ageDays + ' days'}</div>
        <div class="k">Snowflake</div><div class="v small muted">worker ${d.workerId} · process ${d.processId} · increment ${d.increment}</div>
      </div>
      <div>${p
        ? html`<div style="display:flex;gap:12px;align-items:center">${httpsOnly(p.avatar) ? html`<img class="avatar-lg" src="${p.avatar}" alt="" referrerpolicy="no-referrer">` : ''}
            <div><div style="font-weight:600;font-size:15px">${p.globalName || p.username}</div><div class="mono muted">@${p.username}${p.discriminator ? '#' + p.discriminator : ''}</div>
            <div class="pill-row" style="margin-top:6px">${p.bot ? html`<span class="pill">BOT</span>` : ''}${(p.badges || []).map((b) => html`<span class="pill">${b}</span>`)}</div></div></div>`
        : html`<div class="small muted">Add a Discord bot token in Settings to resolve this ID into a username, display name, avatar and badges — and to pivot from the username.</div>`}</div>
    </div></div>`;
}

function domainCard(d) {
  const r = d.rdap;
  return html`<div class="card section"><h2>Domain · <span class="mono" style="text-transform:none;letter-spacing:0;color:var(--text)">${d.domain}</span></h2>
    <div class="grid cols-2">
      <div class="kv">
        <div class="k">Registered</div><div class="v">${r && r.registered ? html`${fmtDate(r.registered)} <span class="muted">(${ago(r.registered)})</span>` : html`<span class="muted">Unknown</span>`}</div>
        <div class="k">Expires</div><div class="v">${r && r.expires ? fmtDate(r.expires) : '—'}</div>
        <div class="k">Registrar</div><div class="v">${(r && r.registrar) || '—'}</div>
        <div class="k">Registrant</div><div class="v">${(r && r.registrant) || html`<span class="muted">Redacted / private</span>`}</div>
      </div>
      <div class="kv">
        <div class="k">Website</div><div class="v">${d.site ? html`${ext('https://' + d.domain, d.site.title || d.domain)}<div class="small muted">${d.site.description || ''}</div>` : html`<span class="muted">Not reachable</span>`}</div>
        <div class="k">Linked profiles</div><div class="v">${d.site ? html`${d.site.profiles.length - (d.site.ignoredLinks || 0)} matching the identity${d.site.ignoredLinks ? html` <span class="muted">(${d.site.ignoredLinks} unrelated ignored)</span>` : ''}` : '—'}</div>
        <div class="k">Nameservers</div><div class="v small mono">${r && r.nameservers ? r.nameservers.slice(0, 3).join(', ') : '—'}</div>
      </div>
    </div></div>`;
}

// ------------------------------------------------------------------ web
function viewWeb() {
  const snap = S.snap;
  const list = S.mentionsAll ? snap.mentions : relevantMentions(snap);
  const order = ['scam-report', 'paste', 'caller-id', 'broker', 'profile', 'web'];
  const names = { 'scam-report': 'Scam / fraud reports', paste: 'Paste sites', 'caller-id': 'Caller-ID & spam-lookup listings', broker: 'People-search listings', profile: 'Profiles', web: 'Other pages' };
  const groups = order.map((k) => ({ k, items: list.filter((m) => m.kind === k) })).filter((g) => g.items.length);
  return html`<div class="view-head"><div><h1>Web mentions</h1><p>Search-engine results for the seed and confirmed identifiers, sorted by type. Results are scraped live from Bing / DuckDuckGo.</p></div>
      <label class="toolbar small"><span class="switch"><input type="checkbox" id="mentions-all" ${raw(S.mentionsAll ? 'checked' : '')}><span></span></span>Show results that don't mention the seed (${snap.mentions.length - relevantMentions(snap).length})</label></div>
    ${!groups.length ? html`<div class="card empty">${snap.status === 'running' ? html`<span class="spinner"></span>` : snap.searchCount ? 'No relevant results.' : 'Web search is off or was not run for this seed.'}</div>` : ''}
    ${groups.map((g) => html`<div class="section"><div class="section-title">${names[g.k]} <span class="chip">${g.items.length}</span></div><div class="card" style="padding:0">
      ${g.items.map((m) => html`<div class="mention"><div style="min-width:0"><div class="mt">${m.title || m.url}</div><a class="mu" data-url="${m.url}">${m.url}</a></div><span class="kind ${m.kind}">${m.kind.replace('-', ' ')}</span>
        ${m.snippet ? html`<div class="ms">${m.snippet}</div>` : ''}<div class="ms small muted">query: ${m.query}</div></div>`)}
    </div></div>`)}`;
}

// ------------------------------------------------------------------ signals
function signalRow(s) {
  return html`<div class="signal ${s.level}"><div class="ico">${icon(LEVEL_ICON[s.level])}</div><div>
    <div class="t">${s.title}</div><div class="d">${s.detail}</div>
    ${s.links && s.links.length ? html`<div class="sig-links">${s.links.map((l) => html`<a data-url="${l.url}">${l.title || l.url}</a>`)}</div>` : ''}
    ${s.source ? html`<div class="src">${LEVEL_LABEL[s.level]} · ${s.source}</div>` : ''}
  </div></div>`;
}

function viewSignals() {
  const snap = S.snap;
  const signals = [...snap.signals].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  const safety = snap.opts.mode === 'safety';
  return html`<div class="view-head"><div><h1>${safety ? 'Trust & scam signals' : 'Signals'}</h1><p>${safety ? 'Warning signs and reassuring signs found while cross-checking this contact.' : 'Things worth knowing about your exposure, found while correlating your accounts.'}</p></div></div>
    ${safety ? html`<div style="margin-bottom:16px">${trustCard(snap)}</div>` : ''}
    ${signals.length ? signals.map(signalRow) : html`<div class="card empty">${snap.status === 'running' ? html`<span class="spinner"></span>` : 'No signals.'}</div>`}`;
}

// ------------------------------------------------------------------ plan
function viewPlan() {
  const snap = S.snap;
  if (!snap.plan) return html`<div class="card empty"><span class="spinner"></span><div>The ${snap.opts.mode === 'safety' ? 'safety checklist' : 'removal plan'} is built when the scan finishes.</div></div>`;
  const items = planItems(snap);
  const done = items.filter((i) => S.checks[i.id]).length;
  const safety = snap.plan.mode === 'safety';
  return html`<div class="view-head"><div><h1>${safety ? 'Safety actions' : 'Removal plan'}</h1><p>${safety ? 'Verify before you trust — and where to report it if it is a scam.' : 'Work through these to shrink your footprint. Ticks are saved and carry over to future scans.'}</p></div>
      <div class="toolbar">${exportButtons(snap)}</div></div>
    <div class="card plan-progress"><b>${done} / ${items.length}</b><div class="progress-bar"><span style="width:${items.length ? (done / items.length) * 100 : 0}%"></span></div><span class="muted small">${items.length ? Math.round((done / items.length) * 100) : 0}% done</span></div>
    ${snap.plan.groups.map((g) => html`<div class="plan-group"><div class="section-title">${g.title} <span class="chip">${g.items.filter((i) => S.checks[i.id]).length}/${g.items.length}</span></div>
      ${g.hint ? html`<p class="small muted" style="margin:-4px 0 10px">${g.hint}</p>` : ''}
      ${g.items.length ? g.items.map(planItem) : html`<div class="card small muted">Nothing here.</div>`}</div>`)}`;
}

function planItem(i) {
  const on = !!S.checks[i.id];
  return html`<div class="plan-item ${on ? 'done' : ''}">
    <button class="check ${on ? 'on' : ''}" data-check="${i.id}" title="${on ? 'Mark as not done' : 'Mark as done'}">${icon('check')}</button>
    <div><div class="pt">${i.title}${i.flagged ? html`<span class="flagged">seen in search results</span>` : ''}</div>${i.detail ? html`<div class="pd">${i.detail}</div>` : ''}
      ${i.links && i.links.length ? html`<div class="plan-links">${i.links.map((l) => html`<a data-url="${l.url}">${l.label}</a>`)}</div>` : ''}</div>
    ${httpsOnly(i.image) ? html`<img class="plan-img" src="${i.image}" alt="" referrerpolicy="no-referrer">` : i.confidence != null ? html`<span class="small tone-${i.confidence >= 80 ? 'high' : i.confidence >= 55 ? 'medium' : 'low'}">${i.confidence}%</span>` : html`<span></span>`}
  </div>`;
}

// ------------------------------------------------------------------ history
function histRow(h) {
  return html`<div class="hist-row" data-hist-open="${h.id}">
    <div style="min-width:0"><div style="font-weight:600" class="mono">${h.seed.value}</div><div class="small muted">${TYPE_LABEL[h.seed.type]} · ${h.mode === 'safety' ? 'Safety check' : 'Footprint audit'} · ${fmtDate(h.startedAt)} ${new Date(h.startedAt).toLocaleTimeString()}</div></div>
    <span class="small">${plural(h.accounts, 'account')}</span>
    <span class="small muted">${plural(h.breaches || 0, 'breach', 'breaches')}</span>
    <span class="small">${h.mode === 'safety' ? h.trust || '' : h.exposure != null ? `Exposure ${h.exposure}` : ''}</span>
    <button class="btn ghost sm" data-hist-del="${h.id}" title="Delete">${icon('trash')}</button>
  </div>`;
}

function viewHistory() {
  return html`<div class="view-head"><div><h1>History</h1><p>Past scans are saved on this computer only. Open one to review it again.</p></div>
    ${S.history.length ? html`<button class="btn sm danger" id="hist-clear">Clear all</button>` : ''}</div>
    ${S.history.length ? S.history.map(histRow) : html`<div class="card empty">No saved scans yet.</div>`}`;
}

// ------------------------------------------------------------------ settings
const REGIONS = ['US', 'CA', 'GB', 'AU', 'NZ', 'IE', 'IN', 'DE', 'FR', 'ES', 'IT', 'NL', 'BE', 'SE', 'NO', 'DK', 'FI', 'PL', 'PT', 'BR', 'MX', 'AR', 'ZA', 'NG', 'KE', 'PH', 'SG', 'MY', 'ID', 'JP', 'KR', 'CN', 'HK', 'TW', 'AE', 'SA', 'TR', 'RU', 'UA', 'IL'];

function viewSettings() {
  const s = S.settings;
  const o = s.options;
  const names = (() => {
    try {
      return new Intl.DisplayNames(['en'], { type: 'region' });
    } catch {
      return { of: (c) => c };
    }
  })();
  const key = (id, label, help, url) => html`<div class="form-row"><label><b>${label}</b><span>${help} ${ext(url, 'Get one')}</span></label>
    <div class="key-row"><input type="password" id="key-${id}" placeholder="${s.keys[id] ? 'Saved (' + s.keys[id] + ')' : 'Not set'}" autocomplete="off">
      <button class="btn sm" data-key-save="${id}">Save</button>${s.keys[id] ? html`<button class="btn sm ghost" data-key-clear="${id}">Clear</button>` : ''}</div></div>`;
  const num = (id, label, help, min, max) => html`<div class="form-row"><label><b>${label}</b><span>${help}</span></label><input type="number" data-opt="${id}" min="${min}" max="${max}" value="${o[id]}" style="max-width:120px"></div>`;
  const tog = (id, label, help) => html`<div class="form-row"><label><b>${label}</b><span>${help}</span></label><label class="switch"><input type="checkbox" data-opt="${id}" ${raw(o[id] ? 'checked' : '')}><span></span></label></div>`;
  return html`<div class="view-head"><div><h1>Settings</h1><p>Everything is stored locally. API keys are encrypted with your Windows account${s.encryption ? '' : ' (encryption unavailable — stored in plain text)'}.</p></div></div>
    <div class="card"><h2>Optional API keys</h2>
      ${key('discordBot', 'Discord bot token', 'Turns a Discord ID into a username, avatar and badges.', 'https://discord.com/developers/applications')}
      ${key('veriphone', 'Veriphone API key', 'Live carrier and line-type lookup (free tier: 1,000/month).', 'https://veriphone.io/')}
      ${key('github', 'GitHub token', 'Higher rate limits for the email → commit author lookup. No scopes needed.', 'https://github.com/settings/tokens')}
      ${key('hibp', 'Have I Been Pwned key', 'Adds HIBP to the free XposedOrNot breach lookup.', 'https://haveibeenpwned.com/API/Key')}
    </div>
    <div class="card section"><h2>Scan</h2>
      ${num('maxDepth', 'Pivot depth', 'How many hops from the seed to follow new leads (1–3).', 1, 3)}
      ${num('maxUsernames', 'Usernames to scan', 'Maximum extra usernames scanned per investigation.', 1, 12)}
      ${tog('webSearch', 'Web search', 'Scrape search engines for mentions, profiles and scam reports.')}
      ${num('maxSearchQueries', 'Search queries', 'Maximum searches per investigation (keeps you under rate limits).', 0, 20)}
      ${tog('scanNamePermutations', 'Guess usernames from a real name', 'e.g. "Jane Doe" → janedoe, jane.doe. Matches start with low confidence.')}
      ${tog('extendedSites', 'Extended site list', 'Adds ~400 community-maintained site rules (Sherlock project). Slower and less precise — each hit is still checked against a random control username.')}
      ${tog('includeNsfw', 'Include adult sites', 'Only applies to the extended site list.')}
      <div class="form-row"><label><b>Default phone region</b><span>Used when a number has no +country code.</span></label>
        <select data-opt="defaultRegion" style="max-width:260px">${[...new Set([o.defaultRegion, ...REGIONS])].map((r) => html`<option value="${r}" ${raw(o.defaultRegion === r ? 'selected' : '')}>${flag(r)} ${names.of(r)} (${r})</option>`)}</select></div>
      ${num('timeout', 'Request timeout (ms)', 'How long to wait for each site.', 4000, 30000)}
      ${num('concurrency', 'Parallel requests', 'Higher is faster but more likely to get rate-limited.', 2, 24)}
    </div>
    <div class="card section"><h2>Data</h2>
      <div class="form-row"><label><b>Scan history</b><span>${plural(S.history.length, 'saved scan')}</span></label><div><button class="btn sm danger" id="set-clear-hist">Delete all history</button></div></div>
      <div class="form-row"><label><b>Checklist progress</b><span>${plural(Object.keys(S.checks).length, 'ticked item')}</span></label><div><button class="btn sm" id="set-clear-checks">Reset checklist</button></div></div>
      <div class="form-row"><label><b>Data folder</b><span id="data-dir" class="mono"></span></label><div><button class="btn sm" id="show-rules">Acceptable use</button></div></div>
    </div>`;
}

// ------------------------------------------------------------------ consent
function showConsent(force) {
  const m = $('#modal');
  m.innerHTML = String(html`<div class="modal">
    <h2>Before you start</h2>
    <p>This tool gathers <b>publicly available</b> information to help you:</p>
    <ul>
      <li><b>Audit your own footprint</b> so you can delete accounts, opt out of data brokers and fix breaches, or</li>
      <li><b>Check a contact</b> who reached out to you, to spot scams and fake identities.</li>
    </ul>
    <p>Don't use it to stalk, harass, dox or track anyone — that is harmful and illegal in many places. Respect each site's terms and your local laws.</p>
    <p>Results are automated guesses from public data. A confidence score is evidence, not proof: open and confirm accounts before acting on them.</p>
    <div class="actions">${force ? html`<button class="btn" data-close-modal>Close</button>` : html`<button class="btn primary" id="consent-ok">I understand</button>`}</div>
  </div>`);
  m.hidden = false;
  const ok = $('#consent-ok');
  if (ok)
    ok.onclick = async () => {
      await api.setSettings({ consent: true });
      S.settings.consent = true;
      m.hidden = true;
      $('#seed').focus();
    };
}

// ------------------------------------------------------------------ actions
async function startScan() {
  const value = $('#seed').value.trim();
  const err = $('#seed-error');
  err.hidden = true;
  if (!value) return $('#seed').focus();
  if (!S.settings.consent) return showConsent();
  let type = $('#seed-type').value;
  if (type === 'auto') {
    const d = await api.detectSeed(value);
    type = d ? d.type : 'username';
  }
  const seedValue = type === 'username' ? value.replace(/^@/, '') : value;
  const res = await api.startScan({ seed: { type, value: seedValue }, mode: S.mode, context: $('#context').value, extras: $('#extras').value });
  if (res.error) {
    err.textContent = res.error;
    err.hidden = false;
    return;
  }
  S.scanId = res.id;
  S.running = true;
  S.seen = new Set();
  S.snap = { id: res.id, seed: { type, value: seedValue }, opts: { mode: S.mode }, status: 'running', progress: { total: 0, done: 0 }, entities: [], accounts: [], edges: [], signals: [], findings: [], breaches: [], mentions: [], usernameScans: [], intel: { email: {}, phone: {}, discord: {}, domain: {}, name: {} }, logs: [], searchCount: 0 };
  closeDrawer();
  setRunning(true);
  go('overview');
}

function setRunning(on) {
  $('#start').hidden = on;
  $('#stop').hidden = !on;
  $('#seed').disabled = on;
  $('#seed-type').disabled = on;
  $('#context').disabled = on;
  $('#extras').disabled = on;
  renderProgress();
}

function setMode(mode) {
  S.mode = mode;
  $$('#mode-seg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('#extras-label').textContent = mode === 'safety' ? 'Also theirs' : 'Also mine';
  $('#context').placeholder = mode === 'safety' ? 'Where they claim to be (optional)' : 'Location hint (optional)';
  $('#seed').placeholder = mode === 'safety' ? "Their username, email, phone, name or Discord ID" : 'Your username, email, phone, full name or Discord ID';
  renderNav();
  if (S.view === 'home') render(true);
}

async function refreshHistory() {
  S.history = await api.listHistory();
}

async function detectLive() {
  const chip = $('#detected');
  const v = $('#seed').value.trim();
  if (!v || $('#seed-type').value !== 'auto') {
    chip.hidden = true;
    return;
  }
  const d = await api.detectSeed(v);
  if (!d) return (chip.hidden = true);
  chip.hidden = false;
  chip.textContent = TYPE_LABEL[d.type];
}

// ------------------------------------------------------------------ events
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-url],[data-nav],[data-acct],[data-check],[data-band],[data-collapse],[data-mode],[data-export],[data-hist-open],[data-hist-del],[data-close-drawer],[data-close-modal],[data-key-save],[data-key-clear],[data-focus-type],[data-same-person]');
  if (!t) return;
  const d = t.dataset;
  if (d.url) {
    e.preventDefault();
    e.stopPropagation();
    return api.openExternal(d.url);
  }
  if (d.nav) return go(d.nav);
  if (d.samePerson) {
    // "@" marks it as a username even if it looks like a website (name.me)
    $('#extras').value = [$('#extras').value.trim(), '@' + d.samePerson].filter(Boolean).join(', ');
    return startScan();
  }
  if (d.acct) return openDrawer(d.acct);
  if (d.check) {
    S.checks = await api.setCheck(d.check, !S.checks[d.check]);
    renderNav();
    render(S.view !== 'accounts');
    if (S.drawer) renderDrawer();
    return;
  }
  if (d.band) {
    S.filters.bands[d.band] = !S.filters.bands[d.band];
    S.collapsed[d.band] = false;
    return updateAccounts();
  }
  if (d.collapse) {
    S.collapsed[d.collapse] = !S.collapsed[d.collapse];
    return S.view === 'accounts' ? updateAccounts() : render(false);
  }
  if (d.mode && !S.running) return setMode(d.mode);
  if (d.export) {
    if (!S.snap) return;
    const r = await api.exportReport(S.snap.id, d.export);
    if (r && r.path) {
      toast(`Saved ${r.path}`);
      api.reveal(r.path);
    } else if (r && r.error) toast(r.error);
    return;
  }
  if (d.histDel) {
    e.stopPropagation();
    await api.deleteHistory(d.histDel);
    await refreshHistory();
    return render(true);
  }
  if (d.histOpen) {
    const snap = await api.getHistory(d.histOpen);
    if (!snap) return toast('That scan could not be loaded.');
    if (S.running) return toast('Stop the current scan first.');
    S.snap = snap;
    S.scanId = snap.id;
    S.seen = new Set(snap.accounts.map((a) => a.id));
    setMode(snap.opts.mode || 'audit');
    $('#seed').value = snap.seed.value;
    $('#extras').value = (snap.opts.extras || []).map((x) => x.value).join(', ');
    return go('overview');
  }
  if ('closeDrawer' in d) return closeDrawer();
  if ('closeModal' in d) return ($('#modal').hidden = true);
  if (d.keySave) {
    const input = $(`#key-${d.keySave}`);
    if (!input.value.trim()) return toast('Paste a key first');
    await api.setSettings({ keys: { [d.keySave]: input.value.trim() } });
    S.settings = await api.getSettings();
    toast('Key saved');
    return render(true);
  }
  if (d.keyClear) {
    await api.setSettings({ keys: { [d.keyClear]: '' } });
    S.settings = await api.getSettings();
    toast('Key removed');
    return render(true);
  }
  if (d.focusType) {
    $('#seed-type').value = d.focusType;
    detectLive();
    return $('#seed').focus();
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'acct-q') {
    S.filters.q = e.target.value;
    updateAccounts();
  }
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'acct-cat') {
    S.filters.cat = t.value;
    return updateAccounts();
  }
  if (t.id === 'acct-sort') {
    S.filters.sort = t.value;
    return updateAccounts();
  }
  if (t.id === 'mentions-all') {
    S.mentionsAll = t.checked;
    return render(false);
  }
  if (t.dataset.opt) {
    const k = t.dataset.opt;
    let v = t.type === 'checkbox' ? t.checked : t.type === 'number' ? Number(t.value) : t.value;
    if (t.type === 'number') {
      const min = Number(t.min);
      const max = Number(t.max);
      if (!Number.isFinite(v)) v = min;
      v = Math.max(min, Math.min(max, Math.round(v)));
      t.value = v;
    }
    S.settings.options[k] = v;
    await api.setSettings({ options: { [k]: v } });
    toast('Saved');
  }
});

// broken remote images just disappear (inline onerror is blocked by CSP)
document.addEventListener('error', (e) => e.target && e.target.tagName === 'IMG' && e.target.remove(), true);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('#modal').hidden && S.settings.consent) $('#modal').hidden = true;
    else closeDrawer();
  }
});

// ------------------------------------------------------------------ boot
async function boot() {
  S.settings = await api.getSettings();
  S.checks = await api.getChecks();
  await refreshHistory();
  const info = await api.appInfo();
  $('#sidebar-foot').textContent = `v${info.version} · local only`;

  $('#start').onclick = startScan;
  $('#stop').onclick = () => S.scanId && api.stopScan(S.scanId);
  for (const id of ['#seed', '#extras', '#context']) $(id).addEventListener('keydown', (e) => e.key === 'Enter' && startScan());
  let dt;
  $('#seed').addEventListener('input', () => {
    clearTimeout(dt);
    dt = setTimeout(detectLive, 120);
  });
  $('#seed-type').addEventListener('change', detectLive);
  $$('#mode-seg button').forEach((b) => (b.onclick = () => !S.running && setMode(b.dataset.mode)));
  $('#drawer-backdrop').onclick = closeDrawer;

  api.onUpdate((snap) => {
    if (snap.id !== S.scanId) return;
    S.snap = snap;
    scheduleRender();
  });
  api.onDone(async (snap) => {
    if (snap.id !== S.scanId) return;
    S.snap = snap;
    S.running = false;
    setRunning(false);
    await refreshHistory();
    renderNav();
    render(S.view !== 'accounts' && S.view !== 'graph');
    if (S.view === 'accounts') updateAccounts();
    if (S.drawer) renderDrawer();
    const strong = strongAccounts(snap).length;
    toast(snap.status === 'stopped' ? 'Scan stopped — partial results kept' : `Scan complete: ${plural(strong, 'account')} tied to this identity`);
  });

  setMode('audit');
  go('home');
  if (!S.settings.consent) showConsent();
  else $('#seed').focus();

  // settings page bits that need the main process
  new MutationObserver(() => {
    const el = $('#data-dir');
    if (el && !el.textContent) el.textContent = info.userData;
    const rules = $('#show-rules');
    if (rules && !rules.onclick) rules.onclick = () => showConsent(true);
    const ch = $('#set-clear-hist') || $('#hist-clear');
    if (ch && !ch.onclick)
      ch.onclick = async () => {
        if (!confirm('Delete all saved scans? This cannot be undone.')) return;
        await api.clearHistory();
        await refreshHistory();
        render(true);
        toast('History deleted');
      };
    const cc = $('#set-clear-checks');
    if (cc && !cc.onclick)
      cc.onclick = async () => {
        S.checks = await api.clearChecks();
        render(true);
        toast('Checklist reset');
      };
  }).observe($('#view'), { childList: true });
}

boot();
