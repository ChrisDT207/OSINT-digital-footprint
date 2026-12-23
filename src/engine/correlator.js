'use strict';
// The correlation engine. Starts from one seed, runs the matching module,
// and every identifier a module discovers (usernames, emails, domains, names,
// linked accounts) becomes a new lead — breadth-first, up to `maxDepth` hops.
// Leads only get followed when we're reasonably sure they belong to the same
// person (confidence >= PIVOT_THRESHOLD), which keeps false positives from
// snowballing.

const { EventEmitter } = require('events');
const crypto = require('crypto');
const http = require('./http');
const { parseProfileUrl, looksLikeFullName, domainOf, PLATFORMS } = require('./extract');
const { SITES, MANUAL_SITES } = require('./modules/sites');
const { checkSite, fill } = require('./modules/sitecheck');
const { extractProfile } = require('./modules/profiles');
const { matchAvatars } = require('./avatar');
const scoring = require('./scoring');
const { buildPlan } = require('./plan');
const { PLATFORM_DOMAINS } = require('./modules/domain');
const { usernameRarity } = require('./modules/username');
const { nameTokens } = require('./extract');

const MODULES = {
  username: (e, ctx) => require('./modules/username').scanUsername(e, ctx),
  email: (e, ctx) => require('./modules/email').run(e, ctx),
  phone: (e, ctx) => require('./modules/phone').run(e, ctx),
  name: (e, ctx) => require('./modules/name').run(e, ctx),
  discord: (e, ctx) => require('./modules/discord').run(e, ctx),
  domain: (e, ctx) => require('./modules/domain').run(e, ctx),
};

const PIVOT_THRESHOLD = 50;
const TYPE_PRIORITY = { discord: 0, email: 1, phone: 1, domain: 2, username: 3, name: 4 };

const DEFAULTS = {
  mode: 'audit', // 'audit' (my footprint) | 'safety' (check a contact)
  maxDepth: 2,
  maxUsernames: 5,
  maxEmails: 6,
  maxDomains: 4,
  maxNames: 3,
  webSearch: true,
  maxSearchQueries: 10,
  extendedSites: false,
  includeNsfw: false,
  scanNamePermutations: true,
  namePermutationScans: 3,
  defaultRegion: 'US',
  context: '',
  extras: [], // more identifiers known to belong to the same person: [{ type, value }]
  timeout: 12000,
  concurrency: 12,
  keys: {},
};

// Discord has no public profile page for a username, so it only ever appears
// when another profile mentions it.
const DISCORD = { name: 'Discord', cat: 'Social', url: 'https://discord.com/app', deleteUrl: 'https://support.discord.com/hc/en-us/articles/212500837' };

function siteTemplate(siteName) {
  if (siteName === 'Discord') return DISCORD;
  const s = SITES.find((x) => x.name === siteName) || MANUAL_SITES.find((x) => x.name === siteName);
  if (s) return s;
  const p = PLATFORMS.find((x) => x.site === siteName);
  return p ? { name: p.site, cat: p.cat, url: p.url } : null;
}

const norm = (type, v) => {
  const s = String(v).trim();
  if (type === 'phone') return s.replace(/[^\d+]/g, '');
  return s.toLowerCase();
};

class Investigation extends EventEmitter {
  constructor(seed, opts = {}, { cache, saveCache } = {}) {
    super();
    this.id = crypto.randomUUID();
    this.seed = seed;
    this.opts = { ...DEFAULTS, ...opts, keys: { ...(opts.keys || {}) } };
    this.opts.maxSearchQueries += this.opts.maxSearchQueries ? this.opts.extras.length * 2 : 0;
    this.cache = cache || {};
    this.saveCache = saveCache;
    this.abort = new AbortController();
    this.status = 'idle';
    this.entities = new Map();
    this.accounts = new Map();
    this.edges = [];
    this.edgeKeys = new Set();
    this.signals = [];
    this.findings = [];
    this.breaches = [];
    this.mentions = [];
    this.mentionKeys = new Set();
    this.usernameScans = [];
    this.intel = { email: {}, phone: {}, discord: {}, domain: {}, name: {} };
    this.logs = [];
    this.queue = [];
    this.used = { username: 0, email: 0, domain: 0, name: 0, phone: 0, discord: 0 };
    this.searchCount = 0;
    this.progressState = { total: 0, done: 0 };
    this._emitTimer = null;
    http.limiter.setMax(this.opts.concurrency);
    this.ctx = this.makeContext();
  }

  // ----------------------------------------------------------- context
  makeContext() {
    const inv = this;
    const ctx = {
      opts: this.opts,
      signal: this.abort.signal,
      cache: this.cache,
      saveCache: this.saveCache,
      log: (msg, level = 'info') => inv.log(msg, level),
      isRelated: (s) => inv.isRelated(s),
      addEntity: (...a) => inv.addEntity(...a),
      addAccount: (a) => inv.addAccount(a),
      addSignal: (s) => inv.addSignal(s),
      addFinding: (f) => inv.findings.push(f),
      addBreach: (b) => inv.addBreach(b),
      addMention: (m) => inv.addMention(m),
      addUsernameSummary: (s) => inv.usernameScans.push(s),
      setIntel: (type, key, data) => {
        inv.intel[type][key] = data;
        inv.changed();
      },
      progress: {
        add: (n) => {
          inv.progressState.total += n;
          inv.changed();
        },
        tick: () => {
          inv.progressState.done++;
          inv.changed();
        },
      },
    };
    Object.defineProperty(ctx, 'searchCount', { get: () => inv.searchCount, set: (v) => (inv.searchCount = v) });
    return ctx;
  }

  log(msg, level = 'info') {
    if (level === 'debug') return;
    this.logs.push({ t: Date.now(), level, msg });
    if (this.logs.length > 600) this.logs.shift();
    this.changed();
  }

  changed() {
    if (this._emitTimer) return;
    this._emitTimer = setTimeout(() => {
      this._emitTimer = null;
      this.emit('update', this.snapshot());
    }, 350);
  }

  edge(from, to, label) {
    if (!from || !to || from === to) return;
    const k = `${from}>${to}`;
    if (this.edgeKeys.has(k)) return;
    this.edgeKeys.add(k);
    this.edges.push({ from, to, label });
  }

  // ----------------------------------------------------------- entities
  addEntity(type, value, { from = null, relation = '', confidence = 50, forcePivot = false } = {}) {
    if (!value || !MODULES[type]) return null;
    value = String(value).trim().replace(/^@/, '');
    if (!value || value.length > 120) return null;
    if (type === 'domain' && PLATFORM_DOMAINS.test(value)) return null;
    if (type === 'username' && from && /^\d{5,}$/.test(value)) return null; // numeric profile ID, not a handle
    const id = `${type}:${norm(type, value)}`;
    confidence = Math.max(1, Math.min(100, Math.round(confidence)));
    const fromId = from ? from.id : null;
    let e = this.entities.get(id);
    if (e) {
      if (fromId && !e.sources.some((s) => s.from === fromId)) {
        e.sources.push({ from: fromId, relation, label: from.label || from.site || from.value, factor: confidence / Math.max(1, from.confidence || 100) });
        // a second independent source nudges confidence up
        e.confidence = Math.min(100, Math.max(e.confidence, confidence) + (e.sources.length > 1 ? 5 : 0));
      } else e.confidence = Math.max(e.confidence, confidence);
      this.edge(fromId, id, relation);
      if (forcePivot && e.status === 'skipped') this.enqueue(e, true);
      this.changed();
      return e;
    }
    const depth = from ? (from.depth || 0) + 1 : 0;
    e = {
      id,
      type,
      value,
      label: value,
      depth,
      confidence: from ? confidence : 100,
      sources: fromId ? [{ from: fromId, relation, label: from.label || from.site || from.value, factor: confidence / Math.max(1, from.confidence || 100) }] : [],
      sourceLabel: from ? from.site || from.value : 'seed',
      status: 'new',
      forcePivot,
    };
    this.entities.set(id, e);
    this.edge(fromId, id, relation);
    this.enqueue(e, forcePivot);
    this.changed();
    return e;
  }

  /**
   * Does a handle / email local part plausibly belong to this identity?
   * True if it contains a known surname, a known username, or a known email
   * local part. Used to stop a website's outbound links (blogrolls, employer
   * pages) from being treated as the subject's own accounts.
   */
  isRelated(s) {
    const v = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (v.length < 3) return false;
    const tokens = new Set();
    for (const e of this.entities.values()) {
      if (e.confidence < 80) continue;
      if (e.type === 'name') {
        const t = nameTokens(e.value);
        if (t.length >= 2 && t[t.length - 1].length >= 3) tokens.add(t[t.length - 1]);
      } else if (e.type === 'username') {
        const u = e.value.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (u.length >= 4) tokens.add(u);
      } else if (e.type === 'email') {
        const u = e.value.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
        if (u.length >= 4) tokens.add(u);
      }
    }
    for (const t of tokens) if (v.includes(t) || (t.length >= 6 && v.length >= 5 && t.includes(v))) return true;
    return false;
  }

  enqueue(e, force) {
    if (e.type === 'username' && e.depth > 0 && usernameRarity(e.value) < 0.25) {
      e.status = 'skipped';
      e.skipReason = 'too common to search reliably (would produce false positives)';
      return;
    }
    const ok = e.depth === 0 || ((force || e.confidence >= PIVOT_THRESHOLD) && e.depth <= this.opts.maxDepth);
    if (!ok) {
      e.status = 'skipped';
      e.skipReason = e.depth > this.opts.maxDepth ? 'beyond max depth' : 'confidence too low to follow';
      return;
    }
    e.status = 'queued';
    this.queue.push(e);
  }

  nextEntity() {
    if (!this.queue.length) return null;
    this.queue.sort((a, b) => a.depth - b.depth || TYPE_PRIORITY[a.type] - TYPE_PRIORITY[b.type] || b.confidence - a.confidence);
    return this.queue.shift();
  }

  budgetFor(type) {
    return { username: this.opts.maxUsernames, email: this.opts.maxEmails, domain: this.opts.maxDomains, name: this.opts.maxNames, phone: 2, discord: 2 }[type] ?? 3;
  }

  // ----------------------------------------------------------- accounts
  addAccount(a) {
    if (!a || !a.site) return null;
    const username = a.username ? String(a.username).replace(/^@/, '') : null;
    const key = `${a.site.toLowerCase()}|${(username || a.url || '').toLowerCase()}`;
    const via = a.via || null;
    const path = {
      method: a.method || 'username',
      via: via ? via.id : null,
      viaLabel: via ? (via.site ? via.site : via.value) : 'seed',
      viaConfidence: via ? via.confidence : 100,
      evidence: a.evidence || [],
      extended: !!a.extended,
      rarity: a.rarity,
      verified: !!a.verified,
    };
    let acc = this.accounts.get(key);
    const profile = a.profile || {};
    if (!acc) {
      acc = {
        id: `acct:${key}`,
        key,
        site: a.site,
        cat: a.cat || (siteTemplate(a.site) || {}).cat || 'Other',
        url: a.url,
        username,
        deleteUrl: a.deleteUrl || (siteTemplate(a.site) || {}).deleteUrl || null,
        profile: {},
        paths: [],
        depth: via ? via.depth || 0 : 0,
        unverifiable: !SITES.some((s) => s.name === a.site) && !['Discord', 'Gravatar'].includes(a.site),
        foundAt: Date.now(),
      };
      this.accounts.set(key, acc);
      this.log(`Found ${a.site}${username ? ` — ${username}` : ''} (${path.method})`, 'found');
    } else {
      if (!acc.deleteUrl && a.deleteUrl) acc.deleteUrl = a.deleteUrl;
      if (a.method === 'username' && a.url) acc.url = a.url; // prefer a verified URL
      if (a.method === 'username') acc.unverifiable = false;
    }
    // Details read from the profile itself beat text from a search result.
    if (acc.paths.length && acc.paths.every((p) => p.method === 'search') && path.method !== 'search' && Object.keys(profile).length) acc.profile = {};
    if (!acc.paths.some((p) => p.method === path.method && p.via === path.via)) acc.paths.push(path);
    mergeProfile(acc.profile, profile);
    if (via) this.edge(via.id, acc.id, methodLabel(path.method));
    const pre = scoring.preliminary(acc, scoring.quickNameCheck(acc, this));
    acc.confidence = pre.score;
    acc.breakdown = pre.lines;
    acc.band = scoring.band(pre.score);
    this.pivotFromProfile(acc, profile);
    this.changed();
    return acc;
  }

  // Profiles carry links, emails, names → new leads.
  pivotFromProfile(acc, profile) {
    if (!profile || !Object.keys(profile).length) return;
    const conf = acc.confidence;
    const self = { id: acc.id, site: acc.site, depth: acc.depth, confidence: conf, label: acc.site };
    for (const l of profile.linked || []) {
      if (l.site === 'Discord' && l.id && /^\d{17,20}$/.test(l.id)) {
        this.addEntity('discord', l.id, { from: self, relation: `Discord ID on ${acc.site}`, confidence: conf * 0.9 });
        continue;
      }
      let target = l.url ? parseProfileUrl(l.url) : null;
      if (!target && l.site && l.username) {
        const t = siteTemplate(l.site);
        if (t) target = { site: t.name, cat: t.cat, username: l.username, url: fill(t.url, l.username) };
      }
      if (!target && l.url) target = { site: l.site || domainOf(l.url), cat: 'Other', username: l.username, url: l.url };
      if (!target || (target.site === acc.site && String(target.username).toLowerCase() === String(acc.username).toLowerCase())) continue;
      this.addAccount({ ...target, via: self, method: 'linked', verified: !!l.verified, profile: {}, evidence: [] });
      if (target.username) this.addEntity('username', target.username, { from: self, relation: `${target.site} handle linked from ${acc.site}`, confidence: conf * (l.verified ? 0.95 : 0.9) });
    }
    for (const u of profile.links || []) {
      const p = parseProfileUrl(u);
      if (p) {
        if (p.site === acc.site && p.username.toLowerCase() === String(acc.username).toLowerCase()) continue;
        this.addAccount({ ...p, via: self, method: 'linked', profile: {}, evidence: [] });
        this.addEntity('username', p.username, { from: self, relation: `${p.site} link on ${acc.site}`, confidence: conf * 0.85 });
      } else {
        const d = domainOf(u);
        if (d) this.addEntity('domain', d, { from: self, relation: `website on ${acc.site}`, confidence: conf * 0.8 });
      }
    }
    // Other names this profile goes by (Steam display name and past names)
    const handle = (n) => /^[a-z0-9_.-]{4,32}$/i.test(n || '') && String(n).toLowerCase() !== String(acc.username).toLowerCase();
    if (handle(profile.displayName)) this.addEntity('username', profile.displayName, { from: self, relation: `display name on ${acc.site}`, confidence: conf * 0.85 });
    for (const n of (profile.aliases || []).filter(handle).slice(0, 3)) this.addEntity('username', n, { from: self, relation: `past name on ${acc.site}`, confidence: conf * 0.7 });
    for (const e of profile.emails || []) this.addEntity('email', e, { from: self, relation: `email on ${acc.site}`, confidence: conf * 0.9 });
    if (profile.name && looksLikeFullName(profile.name)) this.addEntity('name', profile.name, { from: self, relation: `name on ${acc.site}`, confidence: conf * 0.85 });
  }

  addSignal(s) {
    const k = `${s.title}|${s.source || ''}`;
    if (this.signals.some((x) => `${x.title}|${x.source || ''}` === k)) return;
    this.signals.push(s);
    this.changed();
  }

  addBreach(b) {
    if (this.breaches.some((x) => x.name === b.name && x.email === b.email)) return;
    this.breaches.push(b);
    this.changed();
  }

  addMention(m) {
    const k = `${m.url}|${m.entityId}`;
    if (this.mentionKeys.has(k)) return;
    this.mentionKeys.add(k);
    this.mentions.push(m);
    this.changed();
  }

  // ----------------------------------------------------------- run
  async start() {
    this.status = 'running';
    this.startedAt = Date.now();
    const s = this.seed;
    this.log(`Starting ${this.opts.mode === 'safety' ? 'safety check' : 'footprint audit'} for ${s.type} "${s.value}"`);
    this.addEntity(s.type, s.value, {});
    for (const x of this.opts.extras) this.addEntity(x.type, x.value, {});
    try {
      const running = new Set();
      const pump = async () => {
        while (!this.abort.signal.aborted) {
          const e = this.nextEntity();
          if (!e) break;
          if (e.depth > 0 && this.used[e.type] >= this.budgetFor(e.type)) {
            e.status = 'skipped';
            e.skipReason = `limit of ${this.budgetFor(e.type)} ${e.type} lookups reached`;
            continue;
          }
          if (e.depth > 0) this.used[e.type]++;
          e.status = 'running';
          this.changed();
          try {
            await MODULES[e.type](e, this.ctx);
            e.status = 'done';
          } catch (err) {
            e.status = 'error';
            this.log(`${e.type} lookup for "${e.value}" failed: ${err.message}`, 'error');
          }
          this.changed();
        }
      };
      // two workers: a username scan can run while an email lookup runs
      for (let i = 0; i < 2; i++) running.add(pump());
      await Promise.all(running);
      // a worker can finish while the other is still adding leads; drain again
      while (this.queue.length && !this.abort.signal.aborted) await Promise.all([pump(), pump()]);
      await this.enrich();
      while (this.queue.length && !this.abort.signal.aborted) await Promise.all([pump(), pump()]);
      await this.comparePhotos();
      this.finalize();
      // Second wave: leads that looked too weak mid-scan but whose source got
      // confirmed by cross-referencing are now worth following.
      if (!this.abort.signal.aborted && this.requeueConfirmed()) {
        this.log('Following leads confirmed by cross-referencing…');
        while (this.queue.length && !this.abort.signal.aborted) await Promise.all([pump(), pump()]);
        await this.enrich();
        await this.comparePhotos();
        this.finalize();
      }
      this.status = this.abort.signal.aborted ? 'stopped' : 'done';
      this.log(this.status === 'stopped' ? 'Scan stopped — partial results kept.' : `Done in ${((Date.now() - this.startedAt) / 1000).toFixed(1)}s`, 'success');
    } catch (err) {
      this.status = 'error';
      this.log(`Investigation failed: ${err.stack || err.message}`, 'error');
      try {
        this.finalize();
      } catch {
        /* keep partial */
      }
    }
    this.finishedAt = Date.now();
    clearTimeout(this._emitTimer);
    this._emitTimer = null;
    const snap = this.snapshot();
    this.emit('update', snap);
    this.emit('done', snap);
    return snap;
  }

  stop() {
    this.abort.abort();
  }

  // Accounts that were linked or found by search haven't been opened yet:
  // load them to confirm they exist and pick up the name and photo.
  async enrich() {
    const todo = [...this.accounts.values()]
      .filter((a) => !a.checked && a.username && a.confidence >= 20 && !a.paths.some((p) => p.method === 'username' || p.method === 'displayname'))
      .map((a) => {
        const site = SITES.find((s) => s.name === a.site);
        // Steam accounts without a custom URL live under /profiles/<number>
        return { a, site: site && a.site === 'Steam' && /^\d{17}$/.test(a.username) ? { ...site, url: 'https://steamcommunity.com/profiles/{}' } : site };
      })
      .filter((x) => x.site)
      .slice(0, 20);
    if (!todo.length || this.abort.signal.aborted) return;
    this.log(`Opening ${todo.length} linked account${todo.length > 1 ? 's' : ''} to confirm them…`);
    await Promise.all(
      todo.map(async ({ a, site }) => {
        a.checked = true;
        const r = await checkSite(site, a.username, { signal: this.abort.signal, timeout: this.opts.timeout });
        if (r.state === 'missing') a.gone = true;
        if (r.state !== 'found') return;
        a.unverifiable = false;
        const profile = await extractProfile(site, a.username, r, this.ctx);
        if (a.paths.every((p) => p.method === 'search')) a.profile = { ...a.profile, ...profile };
        else mergeProfile(a.profile, profile);
        this.pivotFromProfile(a, profile);
      })
    );
  }

  async comparePhotos() {
    if (this.abort.signal.aborted) return;
    const n = await matchAvatars([...this.accounts.values()], { signal: this.abort.signal, timeout: this.opts.timeout });
    if (n) this.log(`Same profile photo found on ${n} pair${n > 1 ? 's' : ''} of accounts`, 'success');
  }

  requeueConfirmed() {
    let n = 0;
    for (const e of this.entities.values()) {
      if (e.status !== 'skipped' || e.skipReason !== 'confidence too low to follow' || e.depth > this.opts.maxDepth) continue;
      let best = e.confidence;
      for (const s of e.sources) {
        const src = this.entities.get(s.from) || [...this.accounts.values()].find((a) => a.id === s.from);
        if (src && s.factor) best = Math.max(best, Math.round(src.confidence * s.factor));
      }
      if (best >= PIVOT_THRESHOLD) {
        e.confidence = best;
        delete e.skipReason;
        this.enqueue(e, false);
        if (e.status === 'queued') n++;
      }
    }
    return n;
  }

  finalize() {
    scoring.crossReference(this);
    this.identity = scoring.identityProfile(this);
    this.connections = scoring.connections(this);
    // finalize() can run twice per scan; replace the first round's conclusions
    this.signals = this.signals.filter((s) => s.source !== 'cross-reference');
    for (const s of scoring.globalSignals(this)) this.addSignal({ ...s, source: 'cross-reference' });
    this.exposure = scoring.exposureScore(this);
    this.trust = this.opts.mode === 'safety' ? scoring.trustAssessment(this.signals) : null;
    this.plan = buildPlan(this);
  }

  snapshot() {
    const accounts = [...this.accounts.values()].sort((a, b) => b.confidence - a.confidence);
    return {
      id: this.id,
      seed: this.seed,
      opts: { ...this.opts, keys: undefined },
      status: this.status,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      progress: { ...this.progressState },
      entities: [...this.entities.values()],
      accounts,
      edges: this.edges,
      signals: this.signals,
      findings: this.findings,
      breaches: this.breaches,
      mentions: this.mentions,
      usernameScans: this.usernameScans,
      intel: this.intel,
      identity: this.identity || null,
      connections: this.connections || [],
      exposure: this.exposure || null,
      trust: this.trust || null,
      plan: this.plan || null,
      logs: this.logs.slice(-300),
      searchCount: this.searchCount,
    };
  }
}

function methodLabel(m) {
  return { username: 'same username', email: 'email match', linked: 'linked', search: 'web search', displayname: 'display name', id: 'ID lookup' }[m] || m;
}

function mergeProfile(into, p) {
  for (const [k, v] of Object.entries(p || {})) {
    if (v == null || v === '') continue;
    if (Array.isArray(v)) {
      const cur = into[k] || [];
      const seen = new Set(cur.map((x) => JSON.stringify(x)));
      into[k] = cur.concat(v.filter((x) => !seen.has(JSON.stringify(x))));
    } else if (into[k] == null || into[k] === '') into[k] = v;
  }
}

module.exports = { Investigation, DEFAULTS, PIVOT_THRESHOLD };
