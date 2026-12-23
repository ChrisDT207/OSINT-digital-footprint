'use strict';
// Steam: people rarely use the same text for their profile URL and their
// display name, so a URL check alone misses most accounts. This searches
// Steam's public player search by display name and reads the public profile.

const cheerio = require('cheerio');
const { request, getJson } = require('../http');

const MAX_NAMESAKES = 5;
const DELETE_URL = 'https://help.steampowered.com/en/wizard/HelpDeleteAccount';
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/** Search result HTML -> [{ url, id, persona }] whose name is exactly `name`. */
function parseSearch(html, name) {
  const $ = cheerio.load(html || '');
  const out = [];
  $('.search_row').each((_, el) => {
    const a = $(el).find('a.searchPersonaName').first();
    const m = String(a.attr('href') || '').match(/^https:\/\/steamcommunity\.com\/(id|profiles)\/([^/?#]+)/);
    if (!m) return;
    const persona = a.text().trim();
    if (same(persona, name)) out.push({ url: m[0], id: m[2], persona });
  });
  return out;
}

/**
 * "15 October, 2015" -> ISO date. Steam leaves the year out for accounts made
 * this year, and guessing it wrong would make a new account look old.
 */
function joinDate(text, now = new Date()) {
  if (!text) return null;
  const hasYear = /\b\d{4}\b/.test(text);
  let d = new Date(`${text}${hasYear ? '' : ` ${now.getUTCFullYear()}`} UTC`);
  if (isNaN(d)) return null;
  if (!hasYear && d > now) d = new Date(Date.UTC(d.getUTCFullYear() - 1, d.getUTCMonth(), d.getUTCDate()));
  return d.toISOString();
}

/** Public profile XML -> profile fields. */
function parseXml(xml) {
  const $ = cheerio.load(xml || '', { xmlMode: true });
  const get = (k) => $(`profile > ${k}`).first().text().trim() || null;
  if (!get('steamID64')) return null;
  const since = joinDate(get('memberSince'));
  return {
    displayName: get('steamID'),
    name: get('realname'),
    location: get('location'),
    summary: get('summary'),
    avatar: get('avatarFull'),
    created: since,
    platformId: get('steamID64'),
    flags: {
      vacBanned: get('vacBanned') === '1',
      tradeBanned: !!get('tradeBanState') && get('tradeBanState') !== 'None',
      limited: get('isLimitedAccount') === '1',
      private: get('privacyState') !== 'public',
    },
  };
}

/** Load a public profile plus the past display names Steam lists on it. */
async function steamProfile(url, ctx) {
  const base = url.replace(/\/$/, '');
  const o = { signal: ctx.signal, timeout: ctx.opts.timeout };
  const [xml, names] = await Promise.all([request(`${base}/?xml=1`, o), getJson(`${base}/ajaxaliases`, o)]);
  const p = parseXml(xml.text);
  if (!p) return null;
  p.aliases = (Array.isArray(names.json) ? names.json : []).map((x) => String(x.newname || '').trim()).filter((n) => n && !same(n, p.displayName)).slice(0, 10);
  return p;
}

async function searchPlayers(entity, summary, rarity, ctx) {
  const name = entity.value;
  const page = await request('https://steamcommunity.com/search/users/', { signal: ctx.signal, timeout: ctx.opts.timeout });
  const sid = (page.text || '').match(/g_sessionID\s*=\s*"([^"]+)"/);
  if (!sid) return;
  const res = await getJson(`https://steamcommunity.com/search/SearchCommunityAjax?text=${encodeURIComponent(name)}&filter=users&steamid_user=false&page=1&sessionid=${sid[1]}`, {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    signal: ctx.signal,
    timeout: ctx.opts.timeout,
  });
  if (!res.json || res.json.success !== 1) return;
  const hits = parseSearch(res.json.html, name);
  if (!hits.length) return;
  if (hits.length > MAX_NAMESAKES) {
    summary.errors.push({ site: 'Steam (display name)', url: `https://steamcommunity.com/search/users/#text=${encodeURIComponent(name)}`, reason: `${hits.length}+ players use this display name, too many to tell apart` });
    return;
  }
  const { cleanSteam } = require('./profiles');
  await Promise.all(
    hits.map(async (h) => {
      const p = await steamProfile(h.url, ctx);
      const vanity = !/^\d{17}$/.test(h.id);
      const acc = ctx.addAccount({
        site: 'Steam', cat: 'Gaming', url: h.url, username: h.id, deleteUrl: DELETE_URL, via: entity, method: 'displayname', rarity,
        profile: p ? cleanSteam(p) : { displayName: h.persona },
        evidence: hits.length === 1 ? [{ k: 'only', pts: 10, text: 'The only match for this display name in Steam search' }] : [{ k: 'shared', pts: -8, text: `${hits.length} Steam players share this display name` }],
      });
      if (acc && vanity && !same(h.id, name)) ctx.addEntity('username', h.id, { from: acc, relation: 'Steam profile URL', confidence: acc.confidence * 0.9 });
    })
  );
}

module.exports = { searchPlayers, steamProfile, parseSearch, parseXml, joinDate };
