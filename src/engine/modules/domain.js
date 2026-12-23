'use strict';
// Personal domain (e.g. from a custom email address or a profile's website):
// registration age via RDAP, and the homepage's emails / social links.

const cheerio = require('cheerio');
const { request, getJson } = require('../http');
const { parseProfileUrl, extractEmails } = require('../extract');

// Big platforms are never "someone's personal domain".
const PLATFORM_DOMAINS = /(^|\.)(google|youtube|facebook|instagram|twitter|x|linkedin|github|gitlab|reddit|tiktok|medium|substack|tumblr|wordpress|blogspot|wix|squarespace|linktr|about|gravatar|keybase|t|discord|twitch|apple|microsoft|amazon|yahoo|outlook|bit|tinyurl|carrd|notion|patreon|ko-fi|buymeacoffee|spotify|soundcloud|stitcher|overcast|iheart|tunein|castbox|community|threads|pinterest|snapchat|whatsapp|telegram|wa|beacons|vimeo|etsy|ebay|amzn|paypal|bandcamp)\.[a-z.]+$/i;

function vcardName(entity) {
  const v = entity && entity.vcardArray && entity.vcardArray[1];
  const fn = v && v.find((x) => x[0] === 'fn');
  return fn ? fn[3] : null;
}

async function rdap(domain, ctx) {
  const res = await getJson(`https://rdap.org/domain/${encodeURIComponent(domain)}`, { signal: ctx.signal, timeout: ctx.opts.timeout });
  const j = res.json;
  if (!j || !j.events) return null;
  const ev = (a) => (j.events.find((e) => e.eventAction === a) || {}).eventDate || null;
  const registrar = (j.entities || []).find((e) => (e.roles || []).includes('registrar'));
  const registrant = (j.entities || []).find((e) => (e.roles || []).includes('registrant'));
  return {
    registered: ev('registration'),
    expires: ev('expiration'),
    updated: ev('last changed'),
    registrar: vcardName(registrar),
    registrant: vcardName(registrant) || null,
    status: j.status || [],
    nameservers: (j.nameservers || []).map((n) => String(n.ldhName || '').toLowerCase()).filter(Boolean),
  };
}

async function homepage(domain, ctx) {
  const res = await request(`https://${domain}`, { signal: ctx.signal, timeout: ctx.opts.timeout });
  if (!res.ok || !res.text) return null;
  const $ = cheerio.load(res.text.slice(0, 600000));
  const links = new Set();
  $('a[href]').each((_, a) => {
    const h = $(a).attr('href');
    if (/^https?:\/\//i.test(h)) links.add(h);
  });
  const mailtos = $('a[href^="mailto:"]').map((_, a) => $(a).attr('href').slice(7).split('?')[0]).get();
  return {
    title: $('title').first().text().trim().slice(0, 200) || null,
    description: ($('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '').slice(0, 300) || null,
    emails: [...new Set([...mailtos.map((m) => m.toLowerCase()), ...extractEmails($('body').text())])].filter((e) => e.endsWith('@' + domain) || mailtos.includes(e)).slice(0, 10),
    profiles: [...links].map(parseProfileUrl).filter(Boolean),
  };
}

async function run(entity, ctx) {
  const domain = entity.value.toLowerCase().replace(/^www\./, '');
  if (PLATFORM_DOMAINS.test(domain)) return;
  ctx.progress.add(2);
  const [reg, site] = await Promise.all([
    rdap(domain, ctx).catch(() => null).finally(() => ctx.progress.tick()),
    homepage(domain, ctx).catch(() => null).finally(() => ctx.progress.tick()),
  ]);
  const intel = { domain, rdap: reg, site };
  ctx.setIntel('domain', domain, intel);

  if (reg && reg.registered) {
    const days = Math.floor((Date.now() - new Date(reg.registered).getTime()) / 86400000);
    intel.ageDays = days;
    ctx.addFinding({ category: 'Domain', label: `${domain} registered`, value: new Date(reg.registered).toDateString(), source: 'RDAP' });
    const safety = ctx.opts.mode === 'safety';
    if (days < 90) ctx.addSignal({ level: 'red', title: `${domain} was registered ${days} days ago`, detail: 'Very new domains are a strong scam indicator (fake shops, phishing, fake companies).', source: domain });
    else if (days < 365 && safety) ctx.addSignal({ level: 'warn', title: `${domain} is less than a year old`, detail: 'Young domain — check that the business or person is who they claim.', source: domain });
    else if (days > 365 * 5 && safety) ctx.addSignal({ level: 'good', title: `${domain} has existed for ${Math.floor(days / 365)} years`, detail: 'Long-lived domains are rarely throwaway scam sites.', source: domain });
    if (reg.registrant && ctx.opts.mode === 'audit')
      ctx.addSignal({ level: 'warn', title: 'Domain registration shows a name', detail: `RDAP lists the registrant as "${reg.registrant}". Turn on WHOIS privacy at your registrar.`, source: domain });
  }

  if (site) {
    // A homepage links to lots of things (friends' blogs, employer accounts).
    // Only keep links whose handle resembles this identity.
    const conf = entity.confidence * 0.9;
    const emails = site.emails.filter((e) => ctx.isRelated(e.split('@')[0]));
    const profiles = site.profiles.filter((p) => ctx.isRelated(p.username));
    site.ignoredLinks = site.profiles.length - profiles.length;
    for (const e of emails) ctx.addEntity('email', e, { from: entity, relation: `listed on ${domain}`, confidence: conf });
    for (const p of profiles.slice(0, 15)) {
      ctx.addAccount({
        site: p.site, cat: p.cat, url: p.url, username: p.username, via: entity, method: 'linked', profile: {},
        evidence: [{ k: 'linked', pts: 0, text: `Linked from the website ${domain} (handle matches the identity)` }],
      });
    }
    if (site.ignoredLinks) ctx.log(`${domain}: ignored ${site.ignoredLinks} outbound profile links that don't match this identity`);
  }
}

module.exports = { run, PLATFORM_DOMAINS };
