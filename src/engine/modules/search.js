'use strict';
// Web-search scraper (DuckDuckGo Lite, Yahoo and Bing, with junk-page detection). Results are classified
// so we can pivot on profile links, flag data-broker listings and paste-site
// leaks, and spot scam-report mentions for the safety check.

const cheerio = require('cheerio');
const { request, sleep } = require('../http');
const { parseProfileUrl, domainOf, extractEmails } = require('../extract');
const { cleanTitle } = require('./profiles');
const { BROKER_DOMAINS } = require('./brokers');

// Sites that exist to publish scam reports about specific people/accounts.
const SCAM_DOMAINS = [
  'scamwarners.com', 'scam-detector.com', 'ripoffreport.com', 'complaintsboard.com', 'scammer.info', 'romancescam.com',
  'scamguard.com', 'scammerblacklist.com', 'scamalytics.com', 'stop-scammers.com', 'scamsurvivors.com', 'romancescams.org',
];
// Caller-ID / spam-lookup directories list practically every number, so a
// listing alone is NOT evidence of a scam - the user reports on the page are.
const CALLER_ID_DOMAINS = [
  '800notes.com', 'shouldianswer.com', 'shouldianswer.net', 'tellows.com', 'tellows.co.uk', 'whocallsme.com', 'spamcalls.net',
  'callercenter.com', 'whocalled.us', 'nomorobo.com', 'robokiller.com', 'callfilter.app', 'sync.me', 'hiya.com', 'numlooker.com',
  'whocalledme.com', 'reversephonecheck.com', 'unknownphone.com', 'okcaller.com', 'revealname.com',
];
const PASTE_DOMAINS = ['pastebin.com', 'ghostbin.com', 'paste.ee', 'justpaste.it', 'controlc.com', 'rentry.co', 'hastebin.com', 'pastelink.net', 'throwbin.io', 'doxbin.org', 'doxbin.com'];
const SCAM_WORDS = /\b(scam(?:mer|mers|ming|s)?|fraud(?:ster|ulent)?|phish(?:ing)?|catfish(?:ing)?|rip-?off|spam(?:mer)?|fake\s+(?:profile|account|seller)|blacklist(?:ed)?|do not (?:trust|pay|send)|extort(?:ion)?|sextortion|impersonat(?:or|ing|ion))\b/i;

const matchDomain = (d, list) => !!d && list.some((x) => d === x || d.endsWith('.' + x));

function decodeDdg(href) {
  if (!href) return null;
  if (href.startsWith('//')) href = 'https:' + href;
  try {
    const u = new URL(href);
    if (u.hostname.endsWith('duckduckgo.com') && u.searchParams.get('uddg')) return u.searchParams.get('uddg');
    return href;
  } catch {
    return null;
  }
}

function decodeBing(href) {
  try {
    const u = new URL(href);
    const enc = u.searchParams.get('u');
    if (u.hostname.endsWith('bing.com') && enc && enc.startsWith('a1')) {
      return Buffer.from(enc.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    }
    return href;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- engines
// Each returns { blocked, results: [{ title, url, snippet }] }.

async function ddgLite(query, signal, timeout) {
  const res = await request(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}&kl=us-en`, { timeout, signal, headers: { Referer: 'https://lite.duckduckgo.com/' } });
  if (!res.ok || res.status === 202) return { blocked: true, results: [] };
  const $ = cheerio.load(res.text);
  const results = [];
  $('a.result-link').each((_, el) => {
    const a = $(el);
    const url = decodeDdg(a.attr('href'));
    if (!url || !/^https?:/.test(url) || /duckduckgo\.com\/y\.js/.test(url)) return;
    const snippet = a.closest('tr').nextAll('tr').first().find('td.result-snippet').text().trim();
    results.push({ title: a.text().trim(), url, snippet });
  });
  return { blocked: !results.length && /anomaly|captcha|challenge/i.test(res.text), results };
}

function decodeYahoo(href) {
  const m = String(href || '').match(/\/RU=([^/]+)\//);
  if (m) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return null;
    }
  }
  return href;
}

async function yahoo(query, signal, timeout) {
  const res = await request(`https://search.yahoo.com/search?p=${encodeURIComponent(query)}&ei=UTF-8`, { timeout, signal });
  if (!res.ok) return { blocked: true, results: [] };
  const $ = cheerio.load(res.text);
  const results = [];
  $('div.algo').each((_, el) => {
    const r = $(el);
    const a = r.find('.compTitle a').first();
    const url = decodeYahoo(a.attr('href'));
    if (!url || !/^https?:/.test(url) || /\.yahoo\.com\//.test(url)) return;
    const title = r.find('.compTitle h3 span').last().text().trim() || r.find('.compTitle h3').text().trim();
    const snippet = r.find('.compText p').first().text().replace(/^\w{3} \d{1,2}, \d{4}\s*·\s*/, '').trim();
    results.push({ title, url, snippet });
  });
  return { blocked: !results.length && /captcha|unusual traffic/i.test(res.text), results };
}

async function bing(query, signal, timeout) {
  const res = await request(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en-US&cc=US`, { timeout, signal });
  if (!res.ok) return { blocked: true, results: [] };
  const $ = cheerio.load(res.text);
  const results = [];
  $('li.b_algo').each((_, el) => {
    const r = $(el);
    const a = r.find('h2 a').first();
    const url = decodeBing(a.attr('href'));
    if (!url || !/^https?:/.test(url)) return;
    results.push({ title: a.text().trim(), url, snippet: r.find('.b_caption p, p').first().text().trim() });
  });
  return { blocked: !results.length, results };
}

const ENGINES = [
  { name: 'DuckDuckGo', fn: ddgLite },
  { name: 'Yahoo', fn: yahoo },
  { name: 'Bing', fn: bing },
];

// Quoted phrases in the query; a result page is only trusted if at least one
// result actually contains one of them (engines sometimes serve unrelated
// "junk" results to suspected bots).
function phrases(query) {
  return [...String(query).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}
const digits = (s) => String(s).replace(/\D/g, '');
function textMentions(text, terms) {
  const t = String(text || '').toLowerCase();
  const td = digits(t);
  return terms.some((p) => {
    if (!p) return false;
    const pl = String(p).toLowerCase();
    if (t.includes(pl)) return true;
    const pd = digits(pl);
    return pd.length >= 7 && pd.length >= pl.replace(/[\s()+.-]/g, '').length && td.includes(pd);
  });
}
function relevantCount(results, terms) {
  if (!terms.length) return results.length;
  return results.filter((r) => textMentions(`${r.title} ${r.snippet} ${safeDecode(r.url)}`, terms)).length;
}
function safeDecode(u) {
  try {
    return decodeURIComponent(u);
  } catch {
    return u;
  }
}

/** Throttled search: one query at a time, ~1.5s apart, tries engines in turn. */
async function webSearch(query, ctx) {
  ctx._searchChain = (ctx._searchChain || Promise.resolve()).then(async () => {
    if (ctx.signal.aborted) return [];
    if ((ctx.searchCount || 0) >= ctx.opts.maxSearchQueries) return [];
    ctx.searchCount = (ctx.searchCount || 0) + 1;
    const terms = phrases(query);
    let best = { results: [], relevant: -1, engine: null };
    const tried = [];
    for (const eng of ENGINES) {
      if (ctx.signal.aborted) break;
      const out = await eng.fn(query, ctx.signal, ctx.opts.timeout).catch(() => ({ blocked: true, results: [] }));
      tried.push(`${eng.name}${out.blocked ? ' (blocked)' : ''}`);
      if (out.blocked) continue;
      const rel = relevantCount(out.results, terms);
      if (rel > best.relevant) best = { results: out.results, relevant: rel, engine: eng.name };
      // good enough: some results really mention the query, or nothing is quoted
      if (rel > 0 || !terms.length) break;
    }
    ctx.log(
      best.engine
        ? `Web search (${best.engine}): ${query} — ${best.relevant} relevant of ${best.results.length}`
        : `Web search skipped, engines throttled (${tried.join(', ')}): ${query}`,
      best.engine ? 'info' : 'warn'
    );
    await sleep(1500, ctx.signal);
    return best.results.slice(0, 20);
  });
  return ctx._searchChain;
}

function classify(result, terms = []) {
  const d = domainOf(result.url);
  const text = `${result.title} ${result.snippet}`;
  const profile = parseProfileUrl(result.url);
  let kind = 'web';
  if (matchDomain(d, BROKER_DOMAINS)) kind = 'broker';
  else if (matchDomain(d, PASTE_DOMAINS)) kind = 'paste';
  else if (matchDomain(d, SCAM_DOMAINS) || (/reddit\.com$/.test(d || '') && /\/r\/(scams?|scambait\w*|scammers)\b/i.test(result.url))) kind = 'scam-report';
  else if (matchDomain(d, CALLER_ID_DOMAINS)) kind = 'caller-id';
  else if (profile) kind = 'profile';
  const scamWords = SCAM_WORDS.test(text);
  const mentionsTerm = textMentions(`${text} ${safeDecode(result.url)}`, terms);
  return { ...result, domain: d, kind, profile, scamWords, mentionsTerm };
}

/**
 * Run a search for an entity and feed results back into the investigation.
 * terms: strings that must appear for a result to count as "about" the seed.
 */
async function searchEntity(entity, queries, terms, ctx) {
  for (const query of queries) {
    const results = await webSearch(query, ctx);
    for (const raw of results) {
      const r = classify(raw, terms);
      ctx.addMention({ ...r, query, entityId: entity.id });
      // Your own address published next to your name or handle
      if (ctx.opts.mode === 'audit' && r.mentionsTerm && r.kind !== 'broker')
        for (const e of extractEmails(`${r.title} ${r.snippet}`).filter((x) => ctx.isRelated(x.split('@')[0])).slice(0, 2))
          ctx.addEntity('email', e, { from: entity, relation: `published on ${r.domain}`, confidence: entity.confidence * 0.6 });

      // A profile link in results only counts if the result is actually about
      // the seed (its text mentions it) or the handle matches the identity.
      if (r.kind === 'profile' && r.profile && (r.mentionsTerm || ctx.isRelated(r.profile.username))) {
        ctx.addAccount({
          site: r.profile.site,
          cat: r.profile.cat,
          url: r.profile.url,
          username: r.profile.username,
          via: entity,
          method: 'search',
          profile: { name: cleanTitle(r.title, r.profile.site, r.profile.username), bio: r.snippet ? r.snippet.slice(0, 300) : null },
          evidence: [
            { k: 'search', pts: r.mentionsTerm ? 6 : 0, text: `Appeared in web results for ${query}${r.mentionsTerm ? ' (result text mentions the seed)' : ''}` },
          ],
        });
      }
    }
  }
}

module.exports = { webSearch, searchEntity, classify, SCAM_DOMAINS, CALLER_ID_DOMAINS, PASTE_DOMAINS, SCAM_WORDS };
