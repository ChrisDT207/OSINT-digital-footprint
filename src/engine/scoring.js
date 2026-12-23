'use strict';
// Confidence scoring and cross-referencing.
//
// Every account gets a 0-100 confidence that it really belongs to the person
// behind the seed, with a line-by-line breakdown. False-positive risk is the
// inverse. Scoring happens in two stages:
//   1. base: how the account was discovered (exact email match > linked from
//      a confirmed profile > same username) plus detection quality
//   2. cross-reference: compare profile details (name, location, avatar,
//      emails, websites) against the strongest other evidence ("anchors")

const { nameSimilarity, compareNames, locationSimilarity, looksLikeFullName, domainOf } = require('./extract');

function band(c) {
  if (c >= 80) return { label: 'High', risk: 'Low', tone: 'high' };
  if (c >= 55) return { label: 'Medium', risk: 'Moderate', tone: 'medium' };
  if (c >= 35) return { label: 'Low', risk: 'High', tone: 'low' };
  return { label: 'Very low', risk: 'Very high', tone: 'verylow' };
}

function basePath(path) {
  const viaC = path.viaConfidence == null ? 100 : path.viaConfidence;
  switch (path.method) {
    case 'id':
      return { pts: 95, text: 'Looked up directly from the seed ID' };
    case 'email':
      return { pts: Math.round(90 * Math.max(0.6, viaC / 100)), text: 'Tied to the email address itself (exact match)' };
    case 'linked':
      return path.verified
        ? { pts: Math.round(viaC * 0.95 + 8), text: `Cryptographically / officially verified link from ${path.viaLabel}` }
        : { pts: Math.round(viaC * 0.9 + 6), text: `Owner linked it from ${path.viaLabel}` };
    case 'search': {
      const pts = Math.round(28 * (viaC / 100));
      return { pts, text: `Found in web search results for ${path.viaLabel}` };
    }
    case 'displayname': {
      const r = path.rarity == null ? 0.5 : path.rarity;
      return { pts: Math.round((14 + r * 36) * (viaC / 100)), text: `Uses "${path.viaLabel}" as its display name (uniqueness ${Math.round(r * 100)}%)` };
    }
    case 'username':
    default: {
      const r = path.rarity == null ? 0.5 : path.rarity;
      const pts = Math.round((24 + r * 40) * (viaC / 100));
      return { pts, text: `Same username "${path.viaLabel}" (uniqueness ${Math.round(r * 100)}%${viaC < 95 ? `, lead confidence ${Math.round(viaC)}%` : ''})` };
    }
  }
}

/** Stage 1 — discovery-based score. Used live while the scan runs. */
function preliminary(acc, extra = []) {
  const scored = acc.paths.map((p) => ({ p, b: basePath(p) })).sort((a, b) => b.b.pts - a.b.pts);
  const best = scored[0];
  const lines = [{ pts: best.b.pts, text: best.b.text }];
  for (const e of best.p.evidence || []) if (e.pts) lines.push({ pts: e.pts, text: e.text });
  if (acc.gone) lines.push({ pts: -30, text: 'The profile no longer opens (deleted, renamed or private)' });
  if (best.p.extended) lines.push({ pts: -8, text: 'Detected by an extended (community) site rule — less reliable' });

  // Independent discovery paths corroborate each other.
  const distinct = new Set(scored.map(({ p }) => `${p.method}|${p.via}`));
  if (distinct.size > 1) {
    const extra = Math.min(24, (distinct.size - 1) * 12);
    lines.push({ pts: extra, text: `Found ${distinct.size} independent ways (${[...new Set(scored.map(({ p }) => p.method))].join(', ')})` });
  }
  lines.push(...extra);
  const total = lines.reduce((s, l) => s + l.pts, 0);
  return { score: clamp(total), lines };
}

const clamp = (n) => Math.max(2, Math.min(99, Math.round(n)));
const gravHash = (url) => {
  const m = String(url || '').match(/gravatar\.com\/avatar\/([a-f0-9]{32,64})/i);
  return m ? m[1].toLowerCase() : null;
};

/** Live check while scanning: does the profile name match a confirmed name? */
function quickNameCheck(acc, inv) {
  const p = acc.profile || {};
  if (!p.name || !looksLikeFullName(p.name)) return [];
  // ignore names that only came from this same account (it can't vouch for itself)
  const refs = [...inv.entities.values()].filter((e) => e.type === 'name' && e.confidence >= 85 && !(e.sources.length && e.sources.every((s) => s.from === acc.id)));
  let best = null;
  for (const r of refs) {
    const c = compareNames(p.name, r.value);
    if (!best || c.score > best.score) best = { ...c, r };
  }
  if (!best) return [];
  if (best.kind === 'full') return [{ pts: 22, xref: true, text: `Name "${p.name}" matches the known name "${best.r.value}"` }];
  if (best.kind === 'firstonly') return [{ pts: -15, text: `Same first name but different surname ("${p.name}" vs "${best.r.value}")` }];
  if (best.kind === 'none') return [{ pts: -20, text: `Different real name ("${p.name}" vs "${best.r.value}")` }];
  return [];
}

/** Stage 2 — cross-reference every account against the others. */
function crossReference(inv) {
  const accounts = [...inv.accounts.values()];
  const byId = new Map(accounts.map((a) => [a.id, a]));
  // Re-read each discovery path's lead confidence (leads may have been
  // confirmed since the account was found).
  const refresh = () => {
    for (const a of accounts)
      for (const p of a.paths) {
        if (!p.via) continue;
        const src = inv.entities.get(p.via) || byId.get(p.via);
        if (src) p.viaConfidence = src.confidence;
      }
    for (const a of accounts) a._pre = preliminary(a);
  };
  refresh();

  const seedNames = [...inv.entities.values()].filter((e) => e.type === 'name' && e.confidence >= 85).map((e) => ({ v: e.value, src: e.depth === 0 ? 'the seed' : e.sourceLabel || 'a confirmed source', id: e.id }));
  const knownEmails = new Set([...inv.entities.values()].filter((e) => e.type === 'email' && e.confidence >= 75).map((e) => e.value.toLowerCase()));
  const knownDomains = new Set([...inv.entities.values()].filter((e) => e.type === 'domain' && e.confidence >= 65).map((e) => e.value.toLowerCase()));
  const knownUsernames = [...inv.entities.values()].filter((e) => e.type === 'username' && e.confidence >= 75 && e.value.length >= 5).map((e) => e.value.toLowerCase());

  let current = new Map(accounts.map((a) => [a.id, a._pre.score]));
  for (let round = 0; round < 3; round++) {
    const anchors = accounts.filter((a) => current.get(a.id) >= 75);
    const next = new Map();
    for (const a of accounts) {
      const lines = [...a._pre.lines];
      const p = a.profile || {};
      const others = anchors.filter((x) => x.id !== a.id);

      // --- real name
      if (p.name && looksLikeFullName(p.name)) {
        const refs = [...seedNames, ...others.filter((o) => o.profile && looksLikeFullName(o.profile.name)).map((o) => ({ v: o.profile.name, src: o.site, id: o.id }))];
        if (refs.length) {
          let best = { score: -1 };
          for (const r of refs) {
            const c = compareNames(p.name, r.v);
            if (c.score > best.score) best = { ...c, r };
          }
          if (best.kind === 'full') lines.push({ pts: 22, xref: true, text: `Name "${p.name}" matches ${best.r.src}` });
          else if (best.kind === 'surname' && best.score >= 0.8) lines.push({ pts: 14, xref: true, text: `Name "${p.name}" matches "${best.r.v}" (${best.r.src}) apart from the first name form` });
          else if (best.kind === 'surname') lines.push({ pts: 4, text: `Same surname as "${best.r.v}" but a different first name` });
          else if (best.kind === 'firstonly') lines.push({ pts: -15, text: `Same first name but different surname ("${p.name}" vs "${best.r.v}") — probably a different person` });
          else lines.push({ pts: -20, text: `Different real name ("${p.name}") than the other evidence ("${refs[0].v}")` });
        } else {
          // No confirmed anchor yet (e.g. a bare username seed): accounts that
          // independently show the same full name corroborate each other.
          const peers = accounts.filter((o) => o.id !== a.id && o.site !== a.site && (current.get(o.id) || 0) >= 35 && o.profile && looksLikeFullName(o.profile.name) && compareNames(p.name, o.profile.name).kind === 'full');
          if (peers.length) {
            const n = Math.min(3, peers.length);
            lines.push({ pts: 10 + (n - 1) * 4, xref: true, text: `Same name "${p.name}" also appears on ${peers.slice(0, 3).map((o) => o.site).join(', ')}${peers.length > 3 ? ` +${peers.length - 3} more` : ''}` });
          }
        }
      }
      // --- location
      if (p.location) {
        const ref = others.find((o) => o.profile && o.profile.location && locationSimilarity(p.location, o.profile.location) >= 0.5);
        if (ref) lines.push({ pts: 10, xref: true, text: `Location "${p.location}" matches ${ref.site}` });
      }
      // --- avatar (same Gravatar image hash)
      const gh = gravHash(p.avatar);
      if (gh) {
        const ref = others.find((o) => o.profile && gravHash(o.profile.avatar) === gh);
        if (ref) lines.push({ pts: 15, xref: true, text: `Same profile picture as ${ref.site}` });
      }
      // --- same photo, compared visually (works across platforms). Threads
      // copies its photo from Instagram, so that pair proves nothing.
      const twin = (a.photoMatches || []).map((id) => byId.get(id)).find((o) => o && (current.get(o.id) || 0) >= 30 && !sameMetaAccount(a, o));
      if (twin) lines.push({ pts: 22, xref: true, text: `Uses the same profile photo as ${twin.site}${twin.username ? ` (${twin.username})` : ''}` });
      // --- emails / websites on the profile
      const emails = (p.emails || []).map((e) => e.toLowerCase());
      const matchEmail = emails.find((e) => knownEmails.has(e));
      if (matchEmail && !a.paths.some((x) => x.method === 'email')) lines.push({ pts: 25, xref: true, text: `Profile lists the known email ${matchEmail}` });
      const linkDomain = (p.links || []).map(domainOf).find((d) => d && knownDomains.has(d));
      if (linkDomain) lines.push({ pts: 12, text: `Profile links to ${linkDomain}` });
      // --- bio mentions another known handle
      if (p.bio && knownUsernames.length) {
        const bio = p.bio.toLowerCase();
        const u = knownUsernames.find((k) => k !== String(a.username || '').toLowerCase() && bio.includes(k));
        if (u) lines.push({ pts: 8, text: `Bio mentions the known handle "${u}"` });
      }
      // --- outgoing links to other accounts we found (account "vouches" for others)
      const vouches = accounts.filter((o) => o.id !== a.id && o.paths.some((x) => x.method === 'linked' && x.via === a.id));
      if (vouches.length && (current.get(a.id) || 0) < 90) {
        const corroborated = vouches.filter((o) => o.paths.some((x) => x.method !== 'linked'));
        if (corroborated.length) lines.push({ pts: 10, text: `Links to ${corroborated.map((o) => o.site).slice(0, 3).join(', ')}, which were found independently` });
      }

      const score = clamp(lines.reduce((s, l) => s + l.pts, 0));
      next.set(a.id, score);
      a.confidence = score;
      a.breakdown = lines;
      a.band = band(score);
      a._xref = lines.some((l) => l.xref);
    }
    current = next;
    // A username lead is confirmed when one of its accounts independently
    // matches the identity (name, location, avatar, email).
    let bumped = false;
    for (const e of inv.entities.values()) {
      if (e.type !== 'username' || e.depth === 0) continue;
      const best = Math.max(0, ...accounts.filter((a) => a._xref && a.paths.some((p) => p.via === e.id)).map((a) => a.confidence));
      if (best - 5 > e.confidence) {
        e.confidence = Math.min(95, best - 5);
        e.confirmedBy = 'cross-reference';
        bumped = true;
      }
    }
    if (bumped && round < 2) {
      refresh();
      current = new Map(accounts.map((a) => [a.id, Math.max(current.get(a.id), a._pre.score)]));
    }
  }
  for (const a of accounts) delete a._xref;
  for (const a of accounts) delete a._pre;
}

const sameMetaAccount = (a, b) => [a.site, b.site].sort().join() === 'Instagram,Threads' && String(a.username).toLowerCase() === String(b.username).toLowerCase();

const META = new Set(['Facebook', 'Instagram', 'Threads']);

/**
 * Pairs of accounts with concrete evidence that the same person runs both.
 * Sharing only a username is not enough. Facebook <-> Instagram pairs first:
 * Meta doesn't publish that link, so it has to be inferred.
 */
function connections(inv) {
  const accounts = [...inv.accounts.values()].filter((a) => a.confidence >= 35 && !a.gone);
  const out = [];
  for (let i = 0; i < accounts.length; i++)
    for (let j = i + 1; j < accounts.length; j++) {
      const [a, b] = [accounts[i], accounts[j]];
      if (a.site === b.site) continue;
      const reasons = [];
      let strength = 0;
      if (sameMetaAccount(a, b)) {
        reasons.push('Threads profiles belong to the Instagram account with the same handle');
        strength = 3;
      }
      for (const [x, y] of [[a, b], [b, a]])
        if (y.paths.some((p) => p.method === 'linked' && p.via === x.id && !sameMetaAccount(a, b))) {
          reasons.push(`${x.site} profile links to ${y.site}`);
          strength += 3;
        }
      if ((a.photoMatches || []).includes(b.id) && !sameMetaAccount(a, b)) {
        reasons.push('Same profile photo');
        strength += 2;
      }
      const names = a.profile.name && b.profile.name && looksLikeFullName(a.profile.name) && looksLikeFullName(b.profile.name) ? compareNames(a.profile.name, b.profile.name) : null;
      const sameHandle = a.username && String(a.username).toLowerCase() === String(b.username || '').toLowerCase();
      if (names && names.kind === 'full') {
        reasons.push(`Same name ("${a.profile.name}")${sameHandle ? ' and username' : ''}`);
        strength += sameHandle ? 2 : 1;
      }
      if (names && (names.kind === 'none' || names.kind === 'firstonly') && !sameMetaAccount(a, b)) strength -= 2;
      if (strength < 2) continue;
      out.push({ a: a.id, b: b.id, meta: META.has(a.site) && META.has(b.site), strength, reasons });
    }
  return out.sort((x, y) => y.meta - x.meta || y.strength - x.strength).slice(0, 30);
}

// ------------------------------------------------------------ summaries
function identityProfile(inv) {
  const strong = [...inv.accounts.values()].filter((a) => a.confidence >= 55);
  const tally = (pick) => {
    const m = new Map();
    for (const a of strong) {
      const v = pick(a);
      if (!v) continue;
      const k = String(v).toLowerCase().trim();
      if (!m.has(k)) m.set(k, { value: String(v).trim(), sources: [] });
      m.get(k).sources.push(a.site);
    }
    return [...m.values()].sort((x, y) => y.sources.length - x.sources.length);
  };
  const created = strong.map((a) => a.profile && a.profile.created && { site: a.site, date: a.profile.created }).filter(Boolean).sort((x, y) => x.date.localeCompare(y.date));
  return {
    names: tally((a) => a.profile && looksLikeFullName(a.profile.name) && a.profile.name),
    locations: tally((a) => a.profile && a.profile.location),
    companies: tally((a) => a.profile && a.profile.company),
    websites: tally((a) => a.profile && a.profile.website),
    oldest: created[0] || null,
    newest: created[created.length - 1] || null,
  };
}

function timeAgoYears(iso) {
  return (Date.now() - new Date(iso).getTime()) / (365.25 * 86400000);
}

/** Signals that need the whole picture (run after cross-referencing). */
function globalSignals(inv) {
  const out = [];
  const strong = [...inv.accounts.values()].filter((a) => a.confidence >= 55);
  // Trust-related signals only count corroborated accounts, so a namesake's
  // old account can't make a scammer look established.
  const solid = [...inv.accounts.values()].filter((a) => a.confidence >= 70);
  const id = inv.identity;
  const safety = inv.opts.mode === 'safety';
  const dated = solid.filter((a) => a.profile && a.profile.created).sort((x, y) => x.profile.created.localeCompare(y.profile.created));
  const oldest = dated.length ? { site: dated[0].site, date: dated[0].profile.created } : null;

  if (oldest) {
    const yrs = timeAgoYears(oldest.date);
    if (yrs < 0.25) out.push({ level: 'red', title: 'Every linked account is brand new', detail: `The oldest confirmed account (${oldest.site}) was created ${Math.round(yrs * 365)} days ago. Fresh accounts are typical of scam personas.` });
    else if (yrs < 1) out.push({ level: 'warn', title: 'Online history is less than a year old', detail: `Oldest confirmed account: ${oldest.site}, created ${new Date(oldest.date).toDateString()}.` });
    else if (yrs >= 3) out.push({ level: safety ? 'good' : 'info', title: `Online history goes back ${Math.floor(yrs)} years`, detail: `Oldest confirmed account: ${oldest.site} (${new Date(oldest.date).getFullYear()}). Long histories are hard to fake.` });
  }
  if (safety && solid.length <= 1 && ['username', 'email', 'name'].includes(inv.seed.type)) {
    out.push({ level: 'warn', title: 'Very thin online footprint', detail: 'Almost nothing could be tied to this identity. Fake personas often have little history — though privacy-conscious people do too.' });
  } else if ((safety ? solid : strong).length >= 5) {
    const n = (safety ? solid : strong).length;
    out.push({ level: safety ? 'good' : 'info', title: `${n} ${safety ? 'corroborated ' : ''}accounts tied to this identity`, detail: safety ? 'An established, consistent presence across many sites is hard to fabricate.' : 'Each account is another place your details are exposed. See the Removal Plan.' });
  }
  if (id.names.length >= 2) {
    const [a, b] = id.names;
    if (compareNames(a.value, b.value).score < 0.3)
      out.push({ level: safety ? 'warn' : 'info', title: 'Different real names across accounts', detail: `"${a.value}" (${a.sources.join(', ')}) vs "${b.value}" (${b.sources.join(', ')}). Could be a shared username — or someone using several identities.` });
  }
  // Same photo under different names: the classic stolen-picture persona.
  const photoClash = [...inv.accounts.values()].flatMap((a) =>
    (a.photoMatches || [])
      .map((pid) => [...inv.accounts.values()].find((o) => o.id === pid))
      .filter((o) => o && a.id < o.id && looksLikeFullName(a.profile.name) && looksLikeFullName(o.profile.name) && compareNames(a.profile.name, o.profile.name).kind === 'none')
      .map((o) => [a, o])
  );
  if (photoClash.length) {
    const [a, b] = photoClash[0];
    out.push({ level: safety ? 'red' : 'warn', title: 'Same photo used under different names', detail: `${a.site} shows "${a.profile.name}" and ${b.site} shows "${b.profile.name}" with the same picture. ${safety ? 'Scammers often reuse stolen photos.' : 'Someone may be impersonating you. Open both to check.'}` });
  }
  // Steam's own trust markers
  const steam = [...inv.accounts.values()].filter((a) => a.confidence >= 55 && a.profile.flags);
  for (const a of steam) {
    const f = a.profile.flags;
    const who = a.profile.displayName || a.username;
    if (f.tradeBanned) out.push({ level: 'red', title: 'Steam account is trade-banned', detail: `Steam restricts trading for "${who}", usually after scam reports. Don't trade with it.` });
    if (f.vacBanned) out.push({ level: safety ? 'warn' : 'info', title: 'Steam account has a cheating ban (VAC)', detail: `"${who}" was banned for cheating in at least one game.` });
    if (f.limited && safety) out.push({ level: 'warn', title: 'Limited Steam account', detail: `"${who}" has never spent money on Steam. That is normal for new players, and also for throwaway scam accounts.` });
  }
  // The name they gave you vs the names on the accounts tied to them.
  const claimed = [...inv.entities.values()].find((e) => e.type === 'name' && e.depth === 0);
  if (safety && claimed && id.names.length && id.names.every((n) => ['none', 'firstonly'].includes(compareNames(n.value, claimed.value).kind)))
    out.push({ level: 'warn', title: 'Accounts show a different name', detail: `You entered "${claimed.value}", but the accounts found show "${id.names[0].value}" (${id.names[0].sources.slice(0, 3).join(', ')}).` });
  const mentions = inv.mentions;
  const reports = mentions.filter((m) => m.kind === 'scam-report' && m.mentionsTerm);
  const keyword = mentions.filter((m) => !['scam-report', 'caller-id', 'broker'].includes(m.kind) && m.scamWords && m.mentionsTerm);
  const callerId = mentions.filter((m) => m.kind === 'caller-id' && m.mentionsTerm);
  if (reports.length) {
    const domains = [...new Set(reports.map((m) => m.domain))].slice(0, 5);
    out.push({ level: 'red', title: `Appears on ${reports.length} scam-report page${reports.length > 1 ? 's' : ''}`, detail: `Found on ${domains.join(', ')}. Read them — one report is not proof, but several independent reports are a strong warning.`, links: reports.slice(0, 8).map((m) => ({ title: m.title, url: m.url })) });
  }
  if (keyword.length) {
    out.push({ level: 'warn', title: `${keyword.length} web result${keyword.length > 1 ? 's' : ''} mention it alongside scam/fraud words`, detail: 'Could be a warning about this person — or about someone with the same name or handle. Open them and check they are about the same identity.', links: keyword.slice(0, 8).map((m) => ({ title: m.title, url: m.url })) });
  }
  if (callerId.length) {
    out.push({ level: 'info', title: `Listed on ${new Set(callerId.map((m) => m.domain)).size} caller-ID / spam-lookup site(s)`, detail: 'These directories list almost every number, so a listing by itself is normal. Open them to read what other people reported about calls from it.', links: callerId.slice(0, 6).map((m) => ({ title: m.title, url: m.url })) });
  }
  if (!reports.length && !keyword.length && safety && inv.searchCount > 0) {
    out.push({ level: 'good', title: 'No scam reports found in web search', detail: 'Nothing obvious turned up — this lowers but does not remove the risk.' });
  }
  const pastes = mentions.filter((m) => m.kind === 'paste');
  if (pastes.length) out.push({ level: 'warn', title: `Appears on ${pastes.length} paste site page${pastes.length > 1 ? 's' : ''}`, detail: 'Paste sites are where leaked data and doxes are posted. Review these pages.', links: pastes.slice(0, 5).map((m) => ({ title: m.title, url: m.url })) });
  const brokers = mentions.filter((m) => m.kind === 'broker');
  if (brokers.length && !safety) out.push({ level: 'warn', title: `Listed on ${new Set(brokers.map((b) => b.domain)).size} people-search site(s)`, detail: `${[...new Set(brokers.map((b) => b.domain))].join(', ')} — use the opt-out links in the Removal Plan.` });
  return out;
}

function exposureScore(inv) {
  const strong = [...inv.accounts.values()].filter((a) => a.confidence >= 55);
  const parts = [];
  const add = (label, pts) => pts > 0 && parts.push({ label, pts: Math.round(pts) });
  add(`${strong.length} accounts tied to you`, Math.min(30, strong.length * 3));
  const has = (f) => strong.some((a) => a.profile && a.profile[f] && (f !== 'emails' || a.profile.emails.length));
  if (has('name')) add('Real name visible on profiles', 8);
  if (has('location')) add('Location visible on profiles', 8);
  if (has('emails')) add('Email address visible on profiles', 8);
  add(`${inv.breaches.length} data breaches`, Math.min(25, inv.breaches.length * 2.5));
  const brokers = new Set(inv.mentions.filter((m) => m.kind === 'broker').map((m) => m.domain));
  add(`${brokers.size} people-search listings in results`, Math.min(12, brokers.size * 4));
  const pastes = inv.mentions.filter((m) => m.kind === 'paste').length;
  add('Paste-site mentions', Math.min(6, pastes * 3));
  const web = inv.mentions.filter((m) => m.mentionsTerm && m.kind === 'web').length;
  add('Other web mentions', Math.min(7, web));
  if (inv.mentions.some((m) => m.mentionsTerm && String(m.entityId).startsWith('phone:'))) add('Phone number appears on the web', 6);
  const score = Math.min(100, parts.reduce((s, p) => s + p.pts, 0));
  const level = score >= 75 ? 'Severe' : score >= 50 ? 'High' : score >= 25 ? 'Moderate' : 'Low';
  return { score, level, parts };
}

function trustAssessment(signals) {
  const n = (l) => signals.filter((s) => s.level === l).length;
  const red = n('red');
  const warn = n('warn');
  const good = n('good');
  const risk = Math.max(0, Math.min(100, 20 + red * 22 + warn * 9 - good * 7));
  let verdict;
  if (risk >= 60) verdict = { label: 'High risk', tone: 'red', text: 'Several red flags. Do not send money, codes or personal details until you can verify this person another way.' };
  else if (risk >= 35) verdict = { label: 'Use caution', tone: 'warn', text: 'Some warning signs. Verify identity through a separate, trusted channel before trusting them.' };
  else verdict = { label: 'No major red flags', tone: 'good', text: 'Nothing alarming was found. This lowers the risk but cannot prove someone is genuine.' };
  return { risk, red, warn, good, ...verdict };
}

module.exports = { crossReference, connections, quickNameCheck, preliminary, identityProfile, globalSignals, exposureScore, trustAssessment, band };
