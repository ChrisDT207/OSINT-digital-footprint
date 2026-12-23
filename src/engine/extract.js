'use strict';
// Helpers that turn free text and URLs into identifiers we can pivot on.

// host regex -> how to read a username from the path. `site` must match a
// name in sites.js / MANUAL_SITES so results merge with scan hits.
const PLATFORMS = [
  { site: 'X (Twitter)', cat: 'Social', host: /^(?:www\.|mobile\.)?(?:twitter|x)\.com$/, path: /^\/@?([A-Za-z0-9_]{1,15})\/?$/, url: 'https://x.com/{}' },
  { site: 'Instagram', cat: 'Social', host: /^(?:www\.)?instagram\.com$/, path: /^\/([A-Za-z0-9_.]{1,30})\/?$/, url: 'https://www.instagram.com/{}/' },
  { site: 'Facebook', cat: 'Social', host: /^(?:www\.|m\.|web\.|[a-z]{2}-[a-z]{2}\.)?facebook\.com$/, path: /^\/([A-Za-z0-9.]{5,50})\/?$/, url: 'https://www.facebook.com/{}' },
  { site: 'TikTok', cat: 'Social', host: /^(?:www\.)?tiktok\.com$/, path: /^\/@([A-Za-z0-9_.]{2,24})\/?$/, url: 'https://www.tiktok.com/@{}' },
  { site: 'Threads', cat: 'Social', host: /^(?:www\.)?threads\.(?:net|com)$/, path: /^\/@([A-Za-z0-9_.]{1,30})\/?$/, url: 'https://www.threads.net/@{}' },
  { site: 'LinkedIn', cat: 'Professional', host: /^(?:[a-z]{2,3}\.)?linkedin\.com$/, path: /^\/in\/([A-Za-z0-9_-]{3,100})\/?$/, url: 'https://www.linkedin.com/in/{}' },
  { site: 'GitHub', cat: 'Developer', host: /^(?:www\.)?github\.com$/, path: /^\/([A-Za-z0-9-]{1,39})\/?$/, url: 'https://github.com/{}' },
  { site: 'GitLab', cat: 'Developer', host: /^(?:www\.)?gitlab\.com$/, path: /^\/([A-Za-z0-9_.-]{2,255})\/?$/, url: 'https://gitlab.com/{}' },
  { site: 'Reddit', cat: 'Social', host: /^(?:www\.|old\.|new\.)?reddit\.com$/, path: /^\/(?:user|u)\/([A-Za-z0-9_-]{3,20})\/?/, url: 'https://www.reddit.com/user/{}' },
  { site: 'YouTube', cat: 'Video', host: /^(?:www\.|m\.)?youtube\.com$/, path: /^\/@([A-Za-z0-9_.-]{3,30})\/?/, url: 'https://www.youtube.com/@{}' },
  { site: 'Twitch', cat: 'Video', host: /^(?:www\.)?twitch\.tv$/, path: /^\/([A-Za-z0-9_]{4,25})\/?$/, url: 'https://www.twitch.tv/{}' },
  { site: 'Medium', cat: 'Blogging', host: /^(?:www\.)?medium\.com$/, path: /^\/@([A-Za-z0-9_.]{1,30})\/?/, url: 'https://medium.com/@{}' },
  { site: 'Telegram', cat: 'Social', host: /^(?:www\.)?(?:t\.me|telegram\.me)$/, path: /^\/([A-Za-z][A-Za-z0-9_]{4,31})\/?$/, url: 'https://t.me/{}' },
  { site: 'Keybase', cat: 'Developer', host: /^(?:www\.)?keybase\.io$/, path: /^\/([A-Za-z0-9_]{2,16})\/?$/, url: 'https://keybase.io/{}' },
  { site: 'Pinterest', cat: 'Social', host: /^(?:[a-z]{2}\.|www\.)?pinterest\.[a-z.]+$/, path: /^\/([A-Za-z0-9_]{3,30})\/?$/, url: 'https://www.pinterest.com/{}/' },
  { site: 'SoundCloud', cat: 'Music', host: /^(?:www\.|m\.)?soundcloud\.com$/, path: /^\/([A-Za-z0-9_-]{3,25})\/?$/, url: 'https://soundcloud.com/{}' },
  { site: 'Steam', cat: 'Gaming', host: /^steamcommunity\.com$/, path: /^\/id\/([A-Za-z0-9_-]{2,32})\/?$/, url: 'https://steamcommunity.com/id/{}' },
  { site: 'Linktree', cat: 'Social', host: /^(?:www\.)?linktr\.ee$/, path: /^\/([A-Za-z0-9_.]{2,30})\/?$/, url: 'https://linktr.ee/{}' },
  { site: 'Snapchat', cat: 'Social', host: /^(?:www\.)?snapchat\.com$/, path: /^\/add\/([A-Za-z0-9._-]{3,15})\/?$/, url: 'https://www.snapchat.com/add/{}' },
  { site: 'About.me', cat: 'Social', host: /^(?:www\.)?about\.me$/, path: /^\/([A-Za-z0-9_-]{2,40})\/?$/, url: 'https://about.me/{}' },
  { site: 'DEV Community', cat: 'Developer', host: /^(?:www\.)?dev\.to$/, path: /^\/([A-Za-z0-9_]{2,30})\/?$/, url: 'https://dev.to/{}' },
  { site: 'npm', cat: 'Developer', host: /^(?:www\.)?npmjs\.com$/, path: /^\/~([A-Za-z0-9_.-]{1,214})\/?$/, url: 'https://www.npmjs.com/~{}' },
  { site: 'Hacker News', cat: 'Developer', host: /^news\.ycombinator\.com$/, path: /^\/user$/, query: 'id', url: 'https://news.ycombinator.com/user?id={}' },
  { site: 'Patreon', cat: 'Creator', host: /^(?:www\.)?patreon\.com$/, path: /^\/([A-Za-z0-9_]{2,64})\/?$/, url: 'https://www.patreon.com/{}' },
  { site: 'Mastodon (mastodon.social)', cat: 'Social', host: /^mastodon\.social$/, path: /^\/@([A-Za-z0-9_]{1,30})\/?$/, url: 'https://mastodon.social/@{}' },
  { site: 'Bluesky', cat: 'Social', host: /^bsky\.app$/, path: /^\/profile\/([A-Za-z0-9-]{3,18})\.bsky\.social\/?$/, url: 'https://bsky.app/profile/{}.bsky.social' },
  { site: 'Tumblr', cat: 'Social', host: /^([a-z0-9-]{1,32})\.tumblr\.com$/, fromHost: true, url: 'https://www.tumblr.com/{}' },
  { site: 'Substack', cat: 'Blogging', host: /^([a-z0-9-]{1,63})\.substack\.com$/, fromHost: true, url: 'https://{}.substack.com' },
  { site: 'itch.io', cat: 'Gaming', host: /^([a-z0-9_-]{2,40})\.itch\.io$/, fromHost: true, url: 'https://{}.itch.io' },
  { site: 'Vimeo', cat: 'Video', host: /^(?:www\.)?vimeo\.com$/, path: /^\/([A-Za-z][A-Za-z0-9_]{2,40})\/?$/, url: 'https://vimeo.com/{}' },
  { site: 'Flickr', cat: 'Photo', host: /^(?:www\.)?flickr\.com$/, path: /^\/(?:people|photos)\/([A-Za-z0-9_@-]{2,40})\/?$/, url: 'https://www.flickr.com/people/{}' },
  { site: 'Dribbble', cat: 'Art', host: /^(?:www\.)?dribbble\.com$/, path: /^\/([A-Za-z0-9_-]{2,40})\/?$/, url: 'https://dribbble.com/{}' },
  { site: 'Behance', cat: 'Art', host: /^(?:www\.)?behance\.net$/, path: /^\/([A-Za-z0-9_-]{2,40})\/?$/, url: 'https://www.behance.net/{}' },
  { site: 'Spotify', cat: 'Music', host: /^open\.spotify\.com$/, path: /^\/user\/([A-Za-z0-9_.-]{2,40})\/?$/, url: 'https://open.spotify.com/user/{}' },
  { site: 'Gravatar', cat: 'Social', host: /^(?:[a-z]{2}\.)?gravatar\.com$/, path: /^\/([A-Za-z0-9_.-]{2,40})\/?$/, url: 'https://gravatar.com/{}' },
  { site: 'Chess.com', cat: 'Gaming', host: /^(?:www\.)?chess\.com$/, path: /^\/member\/([A-Za-z0-9_-]{3,25})\/?$/, url: 'https://www.chess.com/member/{}' },
  { site: 'Lichess', cat: 'Gaming', host: /^lichess\.org$/, path: /^\/@\/([A-Za-z0-9_-]{2,30})\/?$/, url: 'https://lichess.org/@/{}' },
  { site: 'Cash App', cat: 'Payments', host: /^cash\.app$/, path: /^\/\$([A-Za-z0-9_-]{1,20})\/?$/, url: 'https://cash.app/${}' },
  { site: 'Venmo', cat: 'Payments', host: /^(?:account\.)?venmo\.com$/, path: /^\/(?:u\/)?([A-Za-z0-9_-]{5,30})\/?$/, url: 'https://account.venmo.com/u/{}' },
  { site: 'Ko-fi', cat: 'Creator', host: /^(?:www\.)?ko-fi\.com$/, path: /^\/([A-Za-z0-9_]{2,40})\/?$/, url: 'https://ko-fi.com/{}' },
];

// First path segments that are site pages, not usernames.
const RESERVED = new Set(
  'about account accounts api app apps blog browse business careers category channel channels collections community company contact developers docs download events explore features feed games groups hashtag hashtags help home i intent jobs join legal login logout marketplace messages new news notifications oauth p pages people photos policies policy pricing privacy pro products r register reel reels search security settings share shop signin signup sitemap status store support tag tags terms topics trending upload user users watch www'.split(' ')
);

function safeUrl(u) {
  try {
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return new URL(u);
  } catch {
    return null;
  }
}

/** URL -> { site, cat, username, url } for known platforms, else null. */
function parseProfileUrl(raw) {
  const u = safeUrl(String(raw || '').trim());
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  // Facebook profiles without a custom username are addressed by numeric ID.
  if (/^(?:[a-z-]+\.)?facebook\.com$/.test(host)) {
    const m = u.pathname.match(/^\/people\/[^/]+\/(\d{5,20})\/?$/);
    const id = m ? m[1] : u.pathname === '/profile.php' && /^\d{5,20}$/.test(u.searchParams.get('id') || '') ? u.searchParams.get('id') : null;
    if (id) return { site: 'Facebook', cat: 'Social', username: id, url: `https://www.facebook.com/profile.php?id=${id}` };
  }
  const steamId = host === 'steamcommunity.com' && u.pathname.match(/^\/profiles\/(\d{17})\/?$/);
  if (steamId) return { site: 'Steam', cat: 'Gaming', username: steamId[1], url: `https://steamcommunity.com/profiles/${steamId[1]}` };
  for (const p of PLATFORMS) {
    const hm = host.match(p.host);
    if (!hm) continue;
    let username = null;
    if (p.fromHost) username = hm[1];
    else if (p.query) username = p.path.test(u.pathname) ? u.searchParams.get(p.query) : null;
    else {
      const m = u.pathname.match(p.path);
      username = m ? m[1] : null;
    }
    if (!username || RESERVED.has(username.toLowerCase()) || username.toLowerCase() === 'www') return null;
    return { site: p.site, cat: p.cat, username, url: p.url.replace('{}', username) };
  }
  return null;
}

const EMAIL_RE = /[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24}/g;
const URL_RE = /https?:\/\/[^\s"'<>()\[\]{}]+/g;

function extractEmails(text) {
  const out = new Set();
  // Page text often runs into the next word: "jane@example.comFollow me"
  const spaced = String(text || '').replace(/(@[A-Za-z0-9.-]+\.(?:com|net|org|co\.[a-z]{2}))(?=[A-Z][A-Za-z])/g, '$1 ');
  for (const m of spaced.matchAll(EMAIL_RE)) {
    const e = m[0].replace(/\.+$/, '').toLowerCase();
    if (/\.(png|jpe?g|gif|webp|svg|css|js)$/i.test(e)) continue;
    if (/^(noreply|no-reply|donotreply|example|user|name|email)@/.test(e)) continue;
    if (/@(example\.(com|org)|sentry\.io|wixpress\.com|domain\.com|email\.com)$/.test(e)) continue;
    out.add(e);
  }
  return [...out];
}

function extractUrls(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(URL_RE)) out.add(m[0].replace(/[.,;:!?]+$/, ''));
  return [...out];
}

// "Discord: some_name | Steam - other" -> [{ site, username }]. People often
// write their other handles in a bio as plain text instead of a link.
const HANDLE_LABELS = {
  discord: 'Discord', disc: 'Discord', dc: 'Discord', steam: 'Steam', epic: 'Epic Games', 'epic games': 'Epic Games', fortnite: 'Epic Games',
  xbox: 'Xbox', xbl: 'Xbox', gamertag: 'Xbox', psn: 'PlayStation', playstation: 'PlayStation', twitch: 'Twitch', youtube: 'YouTube', yt: 'YouTube',
  instagram: 'Instagram', insta: 'Instagram', ig: 'Instagram', twitter: 'X (Twitter)', tiktok: 'TikTok', snapchat: 'Snapchat', telegram: 'Telegram', roblox: 'Roblox', facebook: 'Facebook',
};
const NOT_HANDLES = new Set('link links below above here none ask add dm dms join server soon offline online name user username same private bio http https www yes no the and account profile channel stream'.split(' '));
const HANDLE_RE = new RegExp(`(?:^|[^a-z0-9])(${Object.keys(HANDLE_LABELS).sort((a, b) => b.length - a.length).join('|')})\\s*(?:[:=|]|\\s-\\s|@)\\s*@?([a-z0-9_.-]{3,32})(?:#\\d{4})?(?=\\s*(?:$|[\\n,;|/()•·]|\\s{2}))`, 'gi');

function extractHandles(text) {
  const out = new Map();
  for (const m of String(text || '').matchAll(HANDLE_RE)) {
    const site = HANDLE_LABELS[m[1].toLowerCase()];
    const username = m[2].replace(/^[.-]+|[.-]+$/g, '');
    if (username.length < 3 || NOT_HANDLES.has(username.toLowerCase()) || HANDLE_LABELS[username.toLowerCase()]) continue;
    out.set(`${site}|${username.toLowerCase()}`, { site, username });
  }
  return [...out.values()];
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#x2F;/g, '/')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

// ----------------------------------------------------------- name matching
function nameTokens(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .split(/[\s'-]+/)
    .filter((t) => t.length >= 2);
}

// Words that belong to the surname: "du Toit", "van der Merwe", "de la Cruz".
const PARTICLES = new Set('van der den ter ten von zu du de del della di da dos das la le al el bin ibn mac st'.split(' '));

/** "Jan van der Merwe" -> { first: 'jan', last: 'vandermerwe' } */
function splitName(name) {
  const t = nameTokens(name);
  if (t.length < 2) return { first: t[0] || '', last: '' };
  let i = t.length - 1;
  while (i > 1 && PARTICLES.has(t[i - 1])) i--;
  return { first: t[0], last: t.slice(i).join('') };
}

// Looks like a person's name (2-4 alphabetic words)?
function looksLikeFullName(s) {
  const t = String(s || '').trim();
  if (!t || t.length > 60) return false;
  const parts = t.split(/\s+/);
  return parts.length >= 2 && parts.length <= 5 && parts.every((p) => /^[\p{L}][\p{L}'.-]*$/u.test(p));
}

/** 0..1 similarity between two person names (token overlap, handles initials). */
function nameSimilarity(a, b) {
  const A = nameTokens(a);
  const B = nameTokens(b);
  if (!A.length || !B.length) return 0;
  let hits = 0;
  for (const x of A) {
    if (B.some((y) => y === x || (x.length > 3 && y.length > 3 && (y.startsWith(x) || x.startsWith(y))))) hits++;
  }
  return hits / Math.max(A.length, B.length);
}

/**
 * Compare two person names. Returns { score, kind }:
 *   kind 'full'      every token of the shorter name matches
 *   kind 'surname'   last names match (first may be a nickname/initial)
 *   kind 'firstonly' only the first name matches (different surname -> likely different person)
 *   kind 'none'
 */
function compareNames(a, b) {
  const A = nameTokens(a);
  const B = nameTokens(b);
  if (!A.length || !B.length) return { score: 0, kind: 'none' };
  const eq = (x, y) => x === y || (x.length > 3 && y.length > 3 && (y.startsWith(x) || x.startsWith(y)));
  const [S, L] = A.length <= B.length ? [A, B] : [B, A];
  const hits = S.filter((x) => L.some((y) => eq(x, y))).length;
  if (hits === S.length && S.length >= 2) return { score: 1, kind: 'full' };
  const lastA = A[A.length - 1];
  const lastB = B[B.length - 1];
  if (A.length >= 2 && B.length >= 2 && eq(lastA, lastB)) {
    const fa = A[0];
    const fb = B[0];
    if (fa[0] === fb[0]) return { score: 0.8, kind: 'surname' };
    return { score: 0.4, kind: 'surname' };
  }
  if (A.length >= 2 && B.length >= 2 && eq(A[0], B[0])) return { score: 0.1, kind: 'firstonly' };
  if (S.length === 1 && hits === 1) return { score: 0.3, kind: 'partial' };
  return { score: 0, kind: 'none' };
}

/** Loose location match: shared meaningful token ("Golden, CO" vs "Golden Colorado"). */
function locationSimilarity(a, b) {
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((t) => t.length >= 3 && !['the', 'and', 'usa', 'united', 'states', 'city', 'area', 'greater', 'metro'].includes(t));
  const A = norm(a);
  const B = norm(b);
  if (!A.length || !B.length) return 0;
  const hits = A.filter((x) => B.includes(x)).length;
  return hits / Math.min(A.length, B.length);
}

function domainOf(url) {
  const u = safeUrl(url);
  return u ? u.hostname.replace(/^www\./, '').toLowerCase() : null;
}

module.exports = {
  PLATFORMS,
  parseProfileUrl,
  extractEmails,
  extractUrls,
  extractHandles,
  stripHtml,
  nameTokens,
  splitName,
  nameSimilarity,
  compareNames,
  locationSimilarity,
  looksLikeFullName,
  domainOf,
  safeUrl,
};
