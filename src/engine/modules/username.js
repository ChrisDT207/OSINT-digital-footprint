'use strict';
// Username correlation: checks every site for the username, re-checks hits
// against a random control username to drop false positives, then pulls
// profile details from each confirmed hit.

const { SITES, MANUAL_SITES } = require('./sites');
const { checkSite, controlUsername, fill } = require('./sitecheck');
const { extractProfile } = require('./profiles');
const { request } = require('../http');

const SHERLOCK_URL = 'https://raw.githubusercontent.com/sherlock-project/sherlock/master/sherlock_project/resources/data.json';

// Convert Sherlock's data.json format into our rule format.
function fromSherlock(data, { includeNsfw = false } = {}) {
  const known = new Set(SITES.map((s) => s.name.toLowerCase()));
  const hostOf = (u) => String(u).replace(/^https?:\/\/(?:www\.)?/, '').split('/')[0].toLowerCase();
  const knownHosts = new Set([...SITES.map((s) => hostOf(s.url)), 'twitter.com', 'threads.net']);
  const out = [];
  for (const [name, d] of Object.entries(data || {})) {
    if (!d || typeof d !== 'object' || !d.url || name.startsWith('$')) continue;
    if (known.has(name.toLowerCase()) || knownHosts.has(hostOf(d.url))) continue;
    if (d.isNSFW && !includeNsfw) continue;
    if (d.request_payload || (d.request_method && d.request_method !== 'GET' && d.request_method !== 'HEAD')) continue;
    let regex;
    try {
      regex = d.regexCheck ? new RegExp(d.regexCheck) : undefined;
    } catch {
      regex = undefined;
    }
    const rule = { name, cat: d.isNSFW ? 'Adult' : 'Extended', url: d.url, probe: d.urlProbe, regex, headers: d.headers, extended: true };
    if (d.errorType === 'message') {
      rule.check = 'message';
      rule.absent = [].concat(d.errorMsg || []).filter(Boolean);
      if (!rule.absent.length) continue;
    } else if (d.errorType === 'response_url') {
      rule.check = 'redirect';
    } else if (d.errorType === 'status_code') {
      rule.check = 'status';
    } else continue;
    out.push(rule);
  }
  return out;
}

let sherlockCache = null;
async function loadExtendedSites(ctx) {
  if (sherlockCache) return sherlockCache;
  if (ctx.cache && ctx.cache.sherlock) {
    sherlockCache = fromSherlock(ctx.cache.sherlock, { includeNsfw: ctx.opts.includeNsfw });
    return sherlockCache;
  }
  const res = await request(SHERLOCK_URL, { json: true, timeout: 20000, signal: ctx.signal });
  if (!res.json) {
    ctx.log('Could not download the extended site list; using the built-in list only.', 'warn');
    return [];
  }
  if (ctx.saveCache) ctx.saveCache('sherlock', res.json);
  sherlockCache = fromSherlock(res.json, { includeNsfw: ctx.opts.includeNsfw });
  return sherlockCache;
}

// ------------------------------------------------------------ rarity
const COMMON = new Set(
  ('admin user test info contact mail hello support me blue red green black white john mike david chris alex sam max ' +
    'james robert michael william richard joseph thomas charles daniel matthew anthony mark paul steven andrew joshua kevin brian ' +
    'mary patricia jennifer linda elizabeth barbara susan jessica sarah karen lisa nancy betty sandra ashley emily emma olivia ' +
    'smith johnson williams brown jones garcia miller davis wilson moore taylor anderson jackson martin lee thompson ' +
    'dragon shadow ninja gamer master king queen angel star love music happy cool dark night fire ice wolf tiger lion bear ' +
    'pro official real the best boss legend ghost phoenix storm hunter killer player').split(' ')
);

/** 0..1 — how likely a username is unique to one person. */
function usernameRarity(u) {
  const s = String(u || '').toLowerCase();
  if (!s) return 0;
  let r;
  if (s.length <= 4) r = 0.1;
  else if (s.length <= 6) r = 0.3;
  else if (s.length <= 8) r = 0.5;
  else if (s.length <= 11) r = 0.68;
  else r = 0.82;
  if (/[a-z]/.test(s) && /\d/.test(s)) r += 0.08;
  if (/[._-]/.test(s)) r += 0.04;
  if (COMMON.has(s) || COMMON.has(s.replace(/\d+$/, ''))) r *= 0.35;
  if (/^(.)\1+$/.test(s) || /^\d+$/.test(s)) r *= 0.5;
  return Math.max(0.02, Math.min(0.95, r));
}

// Controls are cached per site for the whole investigation.
async function controlPasses(site, ctx) {
  ctx.controlCache = ctx.controlCache || new Map();
  if (!ctx.controlCache.has(site.name)) {
    ctx.controlCache.set(
      site.name,
      checkSite(site, controlUsername(), { signal: ctx.signal, timeout: ctx.opts.timeout }).then((r) => r.state !== 'found')
    );
  }
  return ctx.controlCache.get(site.name);
}

// Positive control: if even a famous account looks missing, the site is hiding
// profiles from us right now and "not found" means nothing.
async function siteAnswers(site, ctx) {
  ctx.positiveCache = ctx.positiveCache || new Map();
  if (!ctx.positiveCache.has(site.name))
    ctx.positiveCache.set(site.name, checkSite(site, site.claimed, { signal: ctx.signal, timeout: ctx.opts.timeout }).then((r) => r.state === 'found'));
  return ctx.positiveCache.get(site.name);
}

/**
 * Scan one username entity across all sites.
 * Calls ctx.addAccount for each verified hit.
 */
async function scanUsername(entity, ctx) {
  const username = entity.value;
  let sites = SITES;
  if (ctx.opts.extendedSites) sites = sites.concat(await loadExtendedSites(ctx));
  const rarity = usernameRarity(username);
  ctx.log(`Scanning ${sites.length} sites for "${username}" (uniqueness ${(rarity * 100) | 0}%)`);

  const summary = { username, checked: 0, found: 0, errors: [], discarded: [], rarity };
  ctx.progress.add(sites.length);
  let threads = null;

  await Promise.all(
    sites.map(async (site) => {
      try {
        if (ctx.signal.aborted) return;
        const r = await checkSite(site, username, { signal: ctx.signal, timeout: ctx.opts.timeout });
        summary.checked++;
        if (r.state === 'error') {
          summary.errors.push({ site: site.name, url: r.url, reason: r.reason });
          return;
        }
        if (r.state === 'missing' && site.check === 'og' && !(await siteAnswers(site, ctx))) {
          summary.errors.push({ site: site.name, url: r.url, reason: 'site is hiding profiles from automated checks right now' });
          return;
        }
        if (r.state !== 'found') return;

        const evidence = [];
        // Negative control: a site that "finds" random gibberish is giving a false positive.
        if (!site.api) {
          const passed = await controlPasses(site, ctx);
          if (!passed) {
            summary.discarded.push({ site: site.name, url: r.url, reason: 'site also reports a random username as existing' });
            return;
          }
          evidence.push({ k: 'control', pts: 5, text: 'Passed negative control (random username not found)' });
          const mentions = r.text && r.text.toLowerCase().includes(username.toLowerCase());
          if (mentions) evidence.push({ k: 'mentions', pts: 3, text: 'Profile page contains the username' });
          else evidence.push({ k: 'nomention', pts: -12, text: 'Profile page does not mention the username' });
        } else {
          evidence.push({ k: 'api', pts: 8, text: `Confirmed by ${site.name} API (exact username match)` });
        }

        const profile = await extractProfile(site, username, r, ctx);
        summary.found++;
        const acc = ctx.addAccount({
          site: site.name,
          cat: site.cat,
          url: r.url,
          username,
          deleteUrl: site.deleteUrl ? fill(site.deleteUrl, username) : null,
          profile,
          via: entity,
          method: 'username',
          extended: !!site.extended,
          rarity,
          evidence,
        });
        if (site.name === 'Threads') threads = acc;
      } finally {
        ctx.progress.tick();
      }
    })
  );

  if (!ctx.signal.aborted)
    await Promise.all([
      require('./steam').searchPlayers(entity, summary, rarity, ctx).catch((e) => ctx.log(`Steam search failed: ${e.message}`, 'warn')),
      require('./youtube').searchChannels(entity, { errors: summary.errors, rarity }, ctx).catch((e) => ctx.log(`YouTube search failed: ${e.message}`, 'warn')),
    ]);

  // A Threads profile always belongs to the Instagram account with the same
  // handle, so it confirms Instagram even when that check was blocked.
  if (threads && summary.errors.some((e) => e.site === 'Instagram'))
    ctx.addAccount({ site: 'Instagram', url: `https://www.instagram.com/${username}/`, username, via: { id: threads.id, site: 'Threads', depth: entity.depth, confidence: threads.confidence }, method: 'linked', verified: true });

  // Web search for the seed username (and strongly confirmed ones).
  if (ctx.opts.webSearch && (entity.depth === 0 || entity.confidence >= 90) && !ctx.signal.aborted) {
    const { searchEntity } = require('./search');
    const queries = [`"${username}"`];
    queries.push(`"${username}" (steam OR discord OR twitch OR xbox OR "epic games")`);
    if (ctx.opts.mode !== 'safety') queries.push(`"${username}" (instagram OR facebook OR tiktok OR linkedin)`);
    // Your own footprint: is your address posted next to your username?
    if (ctx.opts.mode === 'audit') queries.push(`"${username}" ("@gmail.com" OR "@outlook.com" OR "@icloud.com")`);
    if (ctx.opts.mode === 'safety') queries.push(`"${username}" (scam OR scammer OR fraud OR fake)`);
    await searchEntity(entity, queries, [username], ctx);
  }

  summary.manual = MANUAL_SITES.map((m) => ({ site: m.name, cat: m.cat, url: fill(m.url, username), deleteUrl: m.deleteUrl }));
  ctx.addUsernameSummary(summary);
  ctx.log(
    `"${username}": ${summary.found} accounts found, ${summary.discarded.length} false positives discarded, ${summary.errors.length} sites unreachable`,
    'success'
  );
}

module.exports = { scanUsername, usernameRarity, fromSherlock, loadExtendedSites };
