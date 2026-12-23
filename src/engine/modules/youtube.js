'use strict';
// YouTube: a channel's name and its @handle are often different, so besides
// the handle check this searches channels by name. The public About page gives
// the owner's links, join date, country and any email in the description.

const { request } = require('../http');

const MAX_NAMESAKES = 5;
const MAX_BYTES = 6_000_000;
const DELETE_URL = 'https://myaccount.google.com/delete-services-or-account';
const squash = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');

/** The JSON YouTube embeds in every page. */
function pageData(html) {
  const m = String(html || '').match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  try {
    return m ? JSON.parse(m[1]) : null;
  } catch {
    return null;
  }
}

/** Every value stored under `key`, at any depth. */
function findAll(node, key, out = []) {
  if (node && typeof node === 'object')
    for (const [k, v] of Object.entries(node)) {
      if (k === key) out.push(v);
      findAll(v, key, out);
    }
  return out;
}

/** Channel links go through youtube.com/redirect?q=<real address>. */
function realUrl(url) {
  try {
    const u = new URL(url);
    return u.hostname.endsWith('youtube.com') && u.pathname === '/redirect' ? u.searchParams.get('q') : url;
  } catch {
    return null;
  }
}

/** About page -> profile fields, or null when it isn't a channel page. */
function parseAbout(html) {
  const data = pageData(html);
  const meta = findAll(data, 'channelMetadataRenderer')[0];
  if (!meta) return null;
  const about = findAll(data, 'aboutChannelViewModel')[0] || {};
  const links = findAll(data, 'channelExternalLinkViewModel')
    .map((l) => realUrl((findAll(l, 'urlEndpoint')[0] || {}).url))
    .filter((u) => /^https?:\/\//i.test(u || ''));
  const joined = String((about.joinedDateText && about.joinedDateText.content) || '').replace(/^Joined\s+/i, '');
  const created = joined ? new Date(`${joined} UTC`) : null;
  const thumbs = (meta.avatar && meta.avatar.thumbnails) || [];
  return {
    displayName: meta.title,
    name: meta.title,
    bio: about.description || meta.description,
    location: about.country,
    links,
    avatar: thumbs.length ? thumbs[thumbs.length - 1].url : null,
    created: created && !isNaN(created) ? created.toISOString() : null,
    platformId: meta.externalId,
    hiddenEmail: about.signInForBusinessEmail ? true : null,
    stats: about.subscriberCountText ? { subscribers: String(about.subscriberCountText).replace(/\s*subscribers?/i, '') } : null,
  };
}

/** Search page -> channels whose name is exactly `name` (ignoring spaces). */
function parseSearch(html, name) {
  return findAll(pageData(html), 'channelRenderer')
    .map((r) => {
      const base = (r.navigationEndpoint && r.navigationEndpoint.browseEndpoint && r.navigationEndpoint.browseEndpoint.canonicalBaseUrl) || '';
      const handle = base.startsWith('/@') ? decodeURIComponent(base.slice(2)) : null;
      return { title: (r.title && r.title.simpleText) || '', handle, id: r.channelId };
    })
    .filter((c) => squash(c.title) === squash(name) && /^UC[\w-]{20,24}$/.test(c.id || ''))
    .map((c) => ({ ...c, url: c.handle ? `https://www.youtube.com/@${c.handle}` : `https://www.youtube.com/channel/${c.id}` }));
}

async function searchChannels(entity, { errors, rarity }, ctx) {
  const name = entity.value;
  const opts = { signal: ctx.signal, timeout: ctx.opts.timeout, maxBytes: MAX_BYTES };
  // sp=EgIQAg== is YouTube's own "channels only" filter
  const res = await request(`https://www.youtube.com/results?search_query=${encodeURIComponent(name)}&sp=EgIQAg%253D%253D`, opts);
  // the handle check already covers a channel with this exact handle
  const hits = parseSearch(res.text, name).filter((c) => squash(c.handle) !== squash(name));
  if (hits.length > MAX_NAMESAKES) {
    errors.push({ site: 'YouTube (channel name)', url: `https://www.youtube.com/results?search_query=${encodeURIComponent(name)}&sp=EgIQAg%253D%253D`, reason: `${hits.length}+ channels use this name, too many to tell apart` });
    return;
  }
  const { cleanProfile } = require('./profiles');
  await Promise.all(
    hits.map(async (c) => {
      const page = await request(`${c.url}/about`, opts);
      const p = parseAbout(page.text);
      const acc = ctx.addAccount({
        site: 'YouTube', cat: 'Video', url: c.url, username: c.handle || c.id, deleteUrl: DELETE_URL, via: entity, method: 'displayname', rarity,
        profile: p ? cleanProfile(p) : { displayName: c.title },
        evidence: hits.length === 1 ? [{ k: 'only', pts: 10, text: 'The only other match for this name in YouTube search' }] : [{ k: 'shared', pts: -8, text: `${hits.length} YouTube channels share this name` }],
      });
      if (acc && c.handle) ctx.addEntity('username', c.handle, { from: acc, relation: 'YouTube handle', confidence: acc.confidence * 0.9 });
    })
  );
}

module.exports = { searchChannels, parseSearch, parseAbout, realUrl };
