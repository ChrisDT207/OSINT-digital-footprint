'use strict';
// Profile extractors: pull public profile details (name, bio, location, links,
// emails, join date) from a found account. These fields drive the
// cross-referencing that raises or lowers each account's confidence.

const cheerio = require('cheerio');
const { getJson } = require('../http');
const { extractEmails, extractUrls, stripHtml } = require('../extract');

const iso = (v) => {
  if (v == null || v === '') return null;
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
  return isNaN(d) ? null : d.toISOString();
};

function clean(p) {
  const out = {};
  for (const [k, v] of Object.entries(p)) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
    out[k] = typeof v === 'string' ? v.trim().slice(0, 600) : v;
  }
  // links/emails that appear in the bio are pivots too
  if (out.bio) {
    out.links = [...new Set([...(out.links || []), ...extractUrls(out.bio)])];
    out.emails = [...new Set([...(out.emails || []), ...extractEmails(out.bio)])];
  }
  if (out.website && !/^https?:\/\//i.test(out.website)) out.website = 'https://' + out.website;
  if (out.website) out.links = [...new Set([out.website, ...(out.links || [])])];
  return out;
}

function og(html) {
  if (!html || typeof html !== 'string') return {};
  const $ = cheerio.load(html.slice(0, 400000));
  const meta = (k) => $(`meta[property="${k}"]`).attr('content') || $(`meta[name="${k}"]`).attr('content') || null;
  return {
    title: meta('og:title') || meta('twitter:title') || $('title').first().text() || null,
    description: meta('og:description') || meta('description') || meta('twitter:description') || null,
    image: meta('og:image') || meta('twitter:image') || null,
  };
}

// "Beau Lebens on Snapchat", "beau | DeviantArt", "Steam Community :: Gabe" -> a
// real display name, or null when what's left is just the username.
function cleanTitle(title, site, username) {
  if (!title) return null;
  let t = String(title).replace(/\s+/g, ' ').trim();
  t = t.replace(/^steam community\s*::\s*/i, '');
  t = t.replace(/\s*\((?:@|u\/)?[^)]*\)\s*/g, ' ');
  t = t.replace(/\s+(?:on|in|at|from)\s+[\w.\s!-]{2,30}$/i, '');
  t = t.split(/\s+[|•·–—-]\s+|\s+::\s+/)[0];
  t = t.replace(/['’]s\s+(?:profile|page|channel|blog|links?|account|portfolio)$/i, '');
  t = t.replace(/^(?:profile|user|member)\s*[:\-]?\s*/i, '').replace(/@\w+/g, '').trim();
  if (!t || t.length > 60) return null;
  const site0 = String(site || '').toLowerCase().split(/[\s(.]/)[0];
  const tl = t.toLowerCase().replace(/\s+/g, '');
  if (tl === String(username || '').toLowerCase().replace(/\s+/g, '') || (site0 && tl.includes(site0))) return null;
  return t;
}

const EXTRACTORS = {
  async github({ res }, ctx) {
    const j = res.json || {};
    return clean({
      name: j.name, bio: j.bio, location: j.location, avatar: j.avatar_url, created: iso(j.created_at),
      website: j.blog, company: j.company, emails: j.email ? [j.email] : [],
      linked: j.twitter_username ? [{ site: 'X (Twitter)', username: j.twitter_username }] : [],
      stats: { followers: j.followers, repos: j.public_repos },
    });
  },
  async gitlab({ res }, ctx) {
    const u = Array.isArray(res.json) && res.json[0];
    if (!u) return {};
    const d = (await getJson(`https://gitlab.com/api/v4/users/${u.id}`, { signal: ctx.signal, timeout: ctx.opts.timeout })).json || {};
    const linked = [];
    if (d.twitter) linked.push({ site: 'X (Twitter)', username: d.twitter });
    if (d.linkedin) linked.push({ site: 'LinkedIn', username: d.linkedin });
    if (d.discord) linked.push({ site: 'Discord', id: d.discord });
    return clean({
      name: u.name, avatar: u.avatar_url, bio: d.bio, location: d.location, website: d.website_url,
      created: iso(d.created_at), emails: d.public_email ? [d.public_email] : [], company: d.organization, linked,
    });
  },
  async gitea({ res }) {
    const j = res.json || {};
    return clean({ name: j.full_name, bio: j.description, location: j.location, website: j.website, avatar: j.avatar_url, created: iso(j.created) });
  },
  async dockerhub({ res }) {
    const j = res.json || {};
    return clean({ name: j.full_name, location: j.location, company: j.company, website: j.profile_url, avatar: j.gravatar_url, created: iso(j.date_joined) });
  },
  async devto({ res }) {
    const j = res.json || {};
    const linked = [];
    if (j.twitter_username) linked.push({ site: 'X (Twitter)', username: j.twitter_username });
    if (j.github_username) linked.push({ site: 'GitHub', username: j.github_username });
    return clean({ name: j.name, bio: j.summary, location: j.location, website: j.website_url, avatar: j.profile_image, created: iso(j.joined_at), linked });
  },
  async codeforces({ res }) {
    const u = (res.json && res.json.result && res.json.result[0]) || {};
    const name = [u.firstName, u.lastName].filter(Boolean).join(' ');
    return clean({ name, location: [u.city, u.country].filter(Boolean).join(', '), company: u.organization, avatar: u.titlePhoto, created: iso(u.registrationTimeSeconds) });
  },
  async keybase({ res }) {
    const t = (res.json && res.json.them && res.json.them[0]) || {};
    const p = t.profile || {};
    const linked = [];
    const links = [];
    for (const pr of (t.proofs_summary && t.proofs_summary.all) || []) {
      const map = { twitter: 'X (Twitter)', github: 'GitHub', reddit: 'Reddit', hackernews: 'Hacker News', facebook: 'Facebook', mastodon: null };
      if (pr.proof_type in map && map[pr.proof_type]) linked.push({ site: map[pr.proof_type], username: pr.nametag, verified: true });
      else if (pr.proof_type === 'generic_web_site' || pr.proof_type === 'dns') links.push(`https://${pr.nametag}`);
    }
    return clean({ name: p.full_name, location: p.location, bio: p.bio, created: iso(t.basics && t.basics.ctime), links, linked, proofs: linked.length });
  },
  async hackernews({ res }) {
    const j = res.json || {};
    return clean({ bio: stripHtml(j.about), created: iso(j.created), stats: { karma: j.karma } });
  },
  async wikipedia({ res }) {
    const u = (res.json && res.json.query && res.json.query.users && res.json.query.users[0]) || {};
    return clean({ created: iso(u.registration), stats: { edits: u.editcount } });
  },
  async reddit({ res }) {
    const d = (res.json && res.json.data) || {};
    return clean({ name: d.subreddit && d.subreddit.title, bio: d.subreddit && d.subreddit.public_description, avatar: d.icon_img && d.icon_img.split('?')[0], created: iso(d.created_utc) });
  },
  async mastodon({ res }) {
    const j = res.json || {};
    const fieldText = (j.fields || []).map((f) => `${f.name}: ${stripHtml(f.value)}`).join('\n');
    return clean({ name: j.display_name, bio: [stripHtml(j.note), fieldText].filter(Boolean).join('\n'), avatar: j.avatar, created: iso(j.created_at) });
  },
  async bluesky({ res }) {
    const j = res.json || {};
    return clean({ name: j.displayName, bio: j.description, avatar: j.avatar, created: iso(j.createdAt), stats: { followers: j.followersCount } });
  },
  async gravatar({ res }) {
    const e = (res.json && res.json.entry && res.json.entry[0]) || {};
    return gravatarProfile(e);
  },
  async chesscom({ res }) {
    const j = res.json || {};
    const country = j.country ? j.country.split('/').pop() : null;
    return clean({ name: j.name, location: [j.location, country].filter(Boolean).join(', '), avatar: j.avatar, created: iso(j.joined) });
  },
  async lichess({ res }) {
    const j = res.json || {};
    const p = j.profile || {};
    const name = p.realName || [p.firstName, p.lastName].filter(Boolean).join(' ');
    return clean({ name, bio: p.bio, location: p.location, links: p.links ? p.links.split(/\s+/).filter((l) => /^https?:/.test(l)) : [], created: iso(j.createdAt) });
  },
  async roblox({ res }, ctx) {
    const u = (res.json && res.json.data && res.json.data[0]) || {};
    if (!u.id) return {};
    const d = (await getJson(`https://users.roblox.com/v1/users/${u.id}`, { signal: ctx.signal, timeout: ctx.opts.timeout })).json || {};
    return clean({ name: u.displayName !== u.name ? u.displayName : null, bio: d.description, created: iso(d.created) });
  },
  async speedrun({ res }) {
    const d = (res.json && res.json.data) || {};
    const links = ['twitch', 'youtube', 'twitter', 'speedrunslive', 'hitbox'].map((k) => d[k] && d[k].uri).filter(Boolean);
    const loc = d.location && d.location.country && d.location.country.names && d.location.country.names.international;
    return clean({ location: loc, created: iso(d.signup), links });
  },
  async duolingo({ res }) {
    const u = (res.json && res.json.users && res.json.users[0]) || {};
    return clean({ name: u.name, bio: u.bio, created: iso(u.creationDate) });
  },
  async linktree({ res, username }) {
    const html = res.text || '';
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    let links = [];
    let name;
    let bio;
    if (m) {
      try {
        const data = JSON.parse(m[1]);
        const pp = (data.props && data.props.pageProps) || {};
        const acct = pp.account || {};
        links = [...(pp.links || acct.links || []).map((l) => l.url), ...(acct.socialLinks || pp.socialLinks || []).map((l) => l.url)].filter(Boolean);
        name = acct.pageTitle || acct.username;
        bio = acct.description;
      } catch {
        /* fall back to og */
      }
    }
    const o = og(html);
    return clean({ name: cleanTitle(name || o.title, 'Linktree', username), bio: bio || o.description, avatar: o.image, links });
  },
  async steam({ res }) {
    const html = res.text || '';
    const $ = cheerio.load(html.slice(0, 400000));
    const realName = $('.header_real_name bdi').first().text();
    const loc = $('.header_real_name').first().text().replace(realName, '').trim();
    const o = og(html);
    return clean({ name: realName || null, location: loc || null, bio: o.description, avatar: o.image });
  },
  async og({ res, site, username }) {
    const o = og(res.text);
    return clean({ name: cleanTitle(o.title, site.name, username), bio: o.description, avatar: o.image });
  },
};

function gravatarProfile(e) {
  const linked = [];
  for (const a of e.accounts || []) {
    linked.push({ url: a.url, username: a.username, site: a.name, verified: !!a.verified });
  }
  const links = (e.urls || []).map((u) => u.value).filter(Boolean);
  const emails = (e.emails || []).map((x) => x.value).filter(Boolean);
  return clean({
    name: (e.name && e.name.formatted) || e.displayName,
    bio: e.aboutMe,
    location: e.currentLocation,
    avatar: e.thumbnailUrl,
    company: e.company,
    username: e.preferredUsername,
    links,
    emails,
    linked,
  });
}

async function extractProfile(site, username, res, ctx) {
  const fn = EXTRACTORS[site.extract] || (res.text && !site.probe ? EXTRACTORS.og : null);
  if (!fn) return {};
  try {
    return (await fn({ site, username, res }, ctx)) || {};
  } catch (err) {
    ctx.log(`Profile extraction failed for ${site.name}: ${err.message}`, 'debug');
    return {};
  }
}

module.exports = { extractProfile, gravatarProfile, og, iso, clean, cleanTitle };
