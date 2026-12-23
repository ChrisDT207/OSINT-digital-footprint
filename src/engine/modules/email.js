'use strict';
// Email intel: Gravatar profile (linked accounts!), breach exposure,
// mail-server checks, disposable-domain detection, GitHub commit authorship,
// and the local part as a username lead.

const crypto = require('crypto');
const dns = require('dns').promises;
const { getJson } = require('../http');
const { gravatarProfile } = require('./profiles');
const { parseProfileUrl } = require('../extract');
const { usernameRarity } = require('./username');
const { searchEntity } = require('./search');

const FREE_PROVIDERS = new Set(
  ('gmail.com googlemail.com yahoo.com yahoo.co.uk ymail.com outlook.com hotmail.com hotmail.co.uk live.com msn.com icloud.com me.com mac.com ' +
    'aol.com proton.me protonmail.com pm.me gmx.com gmx.de gmx.net mail.com zoho.com yandex.com yandex.ru mail.ru inbox.ru tutanota.com tuta.io ' +
    'fastmail.com hey.com qq.com 163.com 126.com web.de t-online.de orange.fr free.fr laposte.net libero.it naver.com daum.net rediffmail.com ' +
    'att.net comcast.net verizon.net sbcglobal.net bellsouth.net cox.net charter.net earthlink.net optonline.net rocketmail.com btinternet.com sky.com').split(' ')
);

const DISPOSABLE = new Set(
  ('mailinator.com guerrillamail.com guerrillamail.net guerrillamail.org guerrillamailblock.com sharklasers.com grr.la 10minutemail.com 10minutemail.net ' +
    'temp-mail.org tempmail.com tempmail.net tempmailo.com tempr.email temp-mail.io tmpmail.org tmpmail.net throwawaymail.com yopmail.com yopmail.net yopmail.fr ' +
    'trashmail.com trashmail.de trashmail.net mailnesia.com maildrop.cc getnada.com nada.email dispostable.com mintemail.com mohmal.com moakt.com ' +
    'emailondeck.com fakeinbox.com fakemail.net spamgourmet.com spambox.us mytemp.email mailcatch.com mailpoof.com burnermail.io inboxkitten.com ' +
    'emailfake.com email-fake.com fake-mail.net discard.email discardmail.com spam4.me getairmail.com tempinbox.com tempail.com 1secmail.com 1secmail.org ' +
    '1secmail.net mail.tm mail.gw byom.de harakirimail.com jetable.org mailexpire.com tempmailaddress.com emailtemporanea.net crazymailing.com ' +
    'tmail.ws tmails.net linshiyouxiang.net 33mail.com anonaddy.me simplelogin.co mvrht.net armyspy.com cuvox.de dayrep.com einrot.com fleckens.hu ' +
    'gustr.com jourrapide.com rhyta.com superrito.com teleworm.us spamex.com mailslurp.com tempmail.plus minuteinbox.com emailnax.com').split(' ')
);
// Relays/aliases: privacy-preserving, not necessarily suspicious.
const RELAYS = new Set('privaterelay.appleid.com duck.com simplelogin.com simplelogin.co anonaddy.com anonaddy.me addy.io 33mail.com firefox.relay.mozilla.com mozmail.com'.split(' '));

const GENERIC_LOCAL = new Set('info admin contact hello support sales office mail team help billing noreply no-reply webmaster postmaster hr jobs careers me business podcast press media booking bookings collab collabs enquiries inquiries'.split(' '));

function md5(s) {
  return crypto.createHash('md5').update(s).digest('hex');
}

// MX lookup via DNS-over-HTTPS (works behind restrictive resolvers), with the
// system resolver as fallback. Returns { records, exists, error }.
async function resolveMx(domain, ctx) {
  const res = await getJson(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`, {
    headers: { Accept: 'application/dns-json' },
    signal: ctx.signal,
    timeout: 8000,
  });
  const j = res.json;
  if (j && typeof j.Status === 'number') {
    if (j.Status === 3) return { records: [], exists: false };
    if (j.Status === 0) {
      const records = (j.Answer || []).filter((a) => a.type === 15).map((a) => {
        const [prio, host] = String(a.data).split(/\s+/);
        return { priority: Number(prio), exchange: String(host || '').replace(/\.$/, '') };
      });
      return { records, exists: true };
    }
  }
  try {
    return { records: await dns.resolveMx(domain), exists: true };
  } catch (err) {
    if (err.code === 'ENODATA') return { records: [], exists: true };
    if (err.code === 'ENOTFOUND') return { records: [], exists: false };
    return { records: [], exists: null, error: err.code || err.message };
  }
}

async function gravatar(email, entity, ctx) {
  const res = await getJson(`https://en.gravatar.com/${md5(email)}.json`, { signal: ctx.signal, timeout: ctx.opts.timeout });
  const e = res.json && res.json.entry && res.json.entry[0];
  if (!e) return null;
  const profile = gravatarProfile(e);
  ctx.log(`Gravatar profile found for ${email}`, 'success');
  const acct = ctx.addAccount({
    site: 'Gravatar',
    cat: 'Social',
    url: e.profileUrl || `https://gravatar.com/${e.preferredUsername}`,
    username: e.preferredUsername,
    via: entity,
    method: 'email',
    profile,
    deleteUrl: 'https://wordpress.com/me/account/close',
    evidence: [{ k: 'emailhash', pts: 0, text: 'Gravatar profile registered to this exact email (hash match)' }],
  });
  return { profile, account: acct };
}

async function breaches(email, entity, ctx) {
  const out = { source: 'XposedOrNot', breaches: [], pastes: 0 };
  const res = await getJson(`https://api.xposedornot.com/v1/breach-analytics?email=${encodeURIComponent(email)}`, { signal: ctx.signal, timeout: 20000 });
  const j = res.json;
  const details = j && j.ExposedBreaches && j.ExposedBreaches.breaches_details;
  if (Array.isArray(details)) {
    for (const b of details) {
      out.breaches.push({
        name: b.breach,
        domain: b.domain,
        date: b.xposed_date,
        data: String(b.xposed_data || '').split(';').filter(Boolean),
        description: b.details,
        passwordRisk: b.password_risk,
        records: b.xposed_records,
      });
    }
  } else if (res.status === 0) {
    ctx.log(`Breach lookup unavailable (${res.error})`, 'warn');
    out.error = res.error;
  }
  if (j && j.PastesSummary && j.PastesSummary.cnt) out.pastes = Number(j.PastesSummary.cnt) || 0;

  // Optional: Have I Been Pwned (needs a paid API key).
  if (ctx.opts.keys.hibp) {
    const h = await getJson(`https://haveibeenpwned.com/api/v3/breachedaccount/${encodeURIComponent(email)}?truncateResponse=false`, {
      headers: { 'hibp-api-key': ctx.opts.keys.hibp },
      signal: ctx.signal,
    });
    if (Array.isArray(h.json)) {
      const have = new Set(out.breaches.map((b) => b.name.toLowerCase()));
      for (const b of h.json) {
        if (have.has(String(b.Name).toLowerCase())) continue;
        out.breaches.push({ name: b.Title || b.Name, domain: b.Domain, date: b.BreachDate, data: b.DataClasses || [], description: String(b.Description || '').replace(/<[^>]+>/g, '') });
      }
      out.source = 'XposedOrNot + Have I Been Pwned';
    } else if (h.status === 401) ctx.log('HIBP API key rejected', 'warn');
  }

  for (const b of out.breaches) ctx.addBreach({ ...b, email });
  return out;
}

async function githubByEmail(email, entity, ctx) {
  const headers = ctx.opts.keys.github ? { Authorization: `Bearer ${ctx.opts.keys.github}` } : {};
  const res = await getJson(`https://api.github.com/search/commits?q=author-email:${encodeURIComponent(email)}&per_page=10`, { headers, signal: ctx.signal, timeout: ctx.opts.timeout });
  const logins = new Map();
  for (const it of (res.json && res.json.items) || []) {
    const login = it.author && it.author.login;
    if (login) logins.set(login, it.commit && it.commit.author && it.commit.author.name);
  }
  for (const [login, commitName] of logins) {
    ctx.log(`GitHub account "${login}" authored commits as ${email}`, 'success');
    ctx.addAccount({
      site: 'GitHub',
      cat: 'Developer',
      url: `https://github.com/${login}`,
      username: login,
      via: entity,
      method: 'email',
      profile: commitName ? { name: commitName } : {},
      deleteUrl: 'https://github.com/settings/admin',
      evidence: [{ k: 'commits', pts: 0, text: 'Public commits are authored with this exact email' }],
    });
  }
  return [...logins.keys()];
}

async function run(entity, ctx) {
  const email = entity.value.toLowerCase().trim();
  const [local, domain] = email.split('@');
  const intel = { email, local, domain, provider: 'custom', mx: [], gravatar: null, breaches: null, github: [] };

  if (DISPOSABLE.has(domain)) intel.provider = 'disposable';
  else if (RELAYS.has(domain)) intel.provider = 'relay';
  else if (FREE_PROVIDERS.has(domain)) intel.provider = 'free';

  ctx.progress.add(4);
  const [mx, grav, br, gh] = await Promise.all([
    resolveMx(domain, ctx).catch((e) => ({ records: [], exists: null, error: e.message })).finally(() => ctx.progress.tick()),
    gravatar(email, entity, ctx).finally(() => ctx.progress.tick()),
    breaches(email, entity, ctx).finally(() => ctx.progress.tick()),
    githubByEmail(email, entity, ctx).catch(() => []).finally(() => ctx.progress.tick()),
  ]);
  intel.mx = mx.records.sort((a, b) => a.priority - b.priority).map((m) => m.exchange);
  intel.mxLookup = mx.error ? `failed (${mx.error})` : 'ok';
  intel.gravatar = grav ? grav.profile : null;
  intel.breaches = br;
  intel.github = gh;

  // ---------- signals
  if (intel.provider === 'disposable') ctx.addSignal({ level: 'red', title: 'Disposable email address', detail: `${domain} hands out throwaway inboxes. Scammers and fake accounts use these to avoid being traced.`, source: email });
  if (intel.provider === 'relay') ctx.addSignal({ level: 'info', title: 'Email relay / alias', detail: `${domain} forwards to a hidden real address. Common for privacy, but it also hides who is behind it.`, source: email });
  if (mx.exists === false) ctx.addSignal({ level: 'red', title: 'Email domain does not exist', detail: `${domain} is not a registered domain, so this address cannot be real.`, source: email });
  else if (mx.exists && !intel.mx.length && intel.provider !== 'free')
    ctx.addSignal({ level: 'warn', title: 'Domain has no mail server records', detail: `${domain} publishes no MX records, so mail to this address may not be delivered.`, source: email });
  if (br.breaches.length) {
    const years = br.breaches.map((b) => parseInt(b.date, 10)).filter((y) => y > 1990);
    const oldest = years.length ? Math.min(...years) : null;
    ctx.addSignal({
      level: ctx.opts.mode === 'audit' ? 'warn' : 'good',
      title: `Found in ${br.breaches.length} data breach${br.breaches.length > 1 ? 'es' : ''}`,
      detail:
        ctx.opts.mode === 'audit'
          ? 'Change any reused passwords and turn on two-factor authentication for these services.'
          : `Means the address is real and has been used for years${oldest ? ` (since at least ${oldest})` : ''}. Brand-new throwaway addresses rarely show up in breaches.`,
      source: email,
    });
  } else if (!br.error && ctx.opts.mode === 'safety') {
    ctx.addSignal({ level: 'info', title: 'No breach history', detail: 'Addresses used for years usually appear in at least one breach. No history can mean a new or rarely used address.', source: email });
  }
  if (grav)
    ctx.addSignal(
      ctx.opts.mode === 'audit'
        ? { level: 'warn', title: 'Public Gravatar profile', detail: 'Anyone with your email can see your Gravatar name, photo and linked accounts.', source: email }
        : { level: 'good', title: 'Has a public Gravatar profile', detail: 'A long-lived, publicly linked identity.', source: email }
    );

  // ---------- pivots
  if (intel.provider === 'custom') ctx.addEntity('domain', domain, { from: entity, relation: 'email domain', confidence: entity.confidence * 0.85 });
  if (grav) {
    const p = grav.profile;
    if (p.name) ctx.addEntity('name', p.name, { from: entity, relation: 'Gravatar display name', confidence: 90 });
    if (p.username) ctx.addEntity('username', p.username, { from: entity, relation: 'Gravatar username', confidence: 85 });
    for (const e of p.emails || []) if (e.toLowerCase() !== email) ctx.addEntity('email', e, { from: entity, relation: 'listed on Gravatar', confidence: 90 });
  }
  for (const login of gh) ctx.addEntity('username', login, { from: entity, relation: 'GitHub commit author', confidence: 90 });

  if (!GENERIC_LOCAL.has(local)) {
    const base = local.replace(/\+.*$/, '');
    const variants = new Set([base]);
    if (/[._-]/.test(base)) variants.add(base.replace(/[._-]/g, ''));
    for (const v of variants) {
      if (v.length < 3) continue;
      const r = usernameRarity(v);
      ctx.addEntity('username', v, { from: entity, relation: 'email local part', confidence: 35 + r * 40, forcePivot: v === base });
    }
    // "janedoe1990@" is often just "janedoe" elsewhere (but less certainly)
    const plain = base.replace(/\d+$/, '');
    if (plain !== base && plain.length >= 6) ctx.addEntity('username', plain, { from: entity, relation: 'email local part without the number', confidence: 25 + usernameRarity(plain) * 38 });
  }

  // ---------- web
  if (ctx.opts.webSearch && entity.confidence >= 80) {
    const queries = [`"${email}"`];
    if (ctx.opts.mode === 'safety') queries.push(`"${email}" (scam OR fraud OR scammer)`);
    await searchEntity(entity, queries, [email], ctx);
  }

  ctx.setIntel('email', email, intel);
}

module.exports = { run, DISPOSABLE, FREE_PROVIDERS };
