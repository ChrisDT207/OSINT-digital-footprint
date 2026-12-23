'use strict';
// Phone intel: validation, line type, country/region, original carrier and
// time zones (offline, from Google's libphonenumber data), optional live
// carrier lookup, search formats, scam-report links and broker listings.

const { parsePhoneNumberFromString } = require('libphonenumber-js/max');
const geo = require('libphonenumber-geo-carrier');
const { getJson } = require('../http');
const { searchEntity } = require('./search');
const { nanp } = require('./brokers');

const TYPE_LABEL = {
  MOBILE: 'Mobile',
  FIXED_LINE: 'Landline',
  FIXED_LINE_OR_MOBILE: 'Landline or mobile',
  VOIP: 'VoIP (internet phone)',
  TOLL_FREE: 'Toll-free',
  PREMIUM_RATE: 'Premium-rate',
  SHARED_COST: 'Shared-cost',
  PERSONAL_NUMBER: 'Personal number (forwarding)',
  PAGER: 'Pager',
  UAN: 'Universal access (company) number',
  VOICEMAIL: 'Voicemail access',
};

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return { of: (c) => c };
  }
})();

function parse(input, defaultRegion = 'US') {
  const raw = String(input).trim();
  let p = parsePhoneNumberFromString(raw, defaultRegion);
  // Maybe the + was left off ("27 82...", "0044 20..."). A single leading 0
  // is a national number, so guessing a country from it would be wrong.
  if ((!p || !p.isValid()) && !raw.startsWith('+') && !/^\(?0(?!0)/.test(raw)) {
    const alt = parsePhoneNumberFromString('+' + raw.replace(/^00/, ''));
    if (alt && alt.isValid()) p = alt;
  }
  return p || null;
}

function searchFormats(p) {
  const n = String(p.nationalNumber);
  const set = new Set([p.number, p.formatInternational(), p.formatNational()]);
  if (p.countryCallingCode === '1' && n.length === 10) {
    const f = nanp(n);
    set.add(f.dashed);
    set.add(f.paren);
    set.add(n);
    set.add(`${n.slice(0, 3)}.${n.slice(3, 6)}.${n.slice(6)}`);
  } else {
    set.add(n);
  }
  return [...set];
}

function scamLinks(p) {
  const e164 = p.number;
  const digits = e164.replace(/\D/g, '');
  const nat = String(p.nationalNumber);
  const links = [
    { name: 'Tellows', url: `https://www.tellows.com/num/${encodeURIComponent(e164)}` },
    { name: 'Should I Answer?', url: `https://www.shouldianswer.com/phone-number/${nat}` },
    { name: 'Spamcalls.net', url: `https://spamcalls.net/en/number/${digits}` },
  ];
  if (p.countryCallingCode === '1' && nat.length === 10) {
    const f = nanp(nat);
    links.unshift({ name: '800notes', url: `https://800notes.com/Phone.aspx/1-${f.dashed}` });
    links.push({ name: 'WhoCallsMe', url: `https://whocallsme.com/Phone-Number.aspx/${nat}` });
    links.push({ name: 'FTC — report a scam call', url: 'https://reportfraud.ftc.gov/' });
  }
  links.push({ name: 'WhatsApp (does it have an account?)', url: `https://wa.me/${digits}` });
  return links;
}

async function liveLookup(p, ctx) {
  const key = ctx.opts.keys.veriphone;
  if (!key) return null;
  const res = await getJson(`https://api.veriphone.io/v2/verify?phone=${encodeURIComponent(p.number)}&key=${encodeURIComponent(key)}`, { signal: ctx.signal, timeout: ctx.opts.timeout });
  const j = res.json;
  if (!j || j.status !== 'success') {
    ctx.log(`Live carrier lookup failed (${res.status}${j && j.message ? ': ' + j.message : ''})`, 'warn');
    return null;
  }
  return { carrier: j.carrier || null, type: j.phone_type || null, region: j.phone_region || null, valid: j.phone_valid };
}

async function run(entity, ctx) {
  const p = parse(entity.value, ctx.opts.defaultRegion || 'US');
  if (!p) {
    ctx.addSignal({ level: 'red', title: 'Not a recognisable phone number', detail: `"${entity.value}" could not be parsed as a phone number.`, source: entity.value });
    ctx.setIntel('phone', entity.value, { input: entity.value, valid: false });
    return;
  }

  const type = p.getType() || null;
  const [location, carrier, timezones, live] = await Promise.all([
    geo.geocoder(p).catch(() => null),
    geo.carrier(p).catch(() => null),
    geo.timezones(p).catch(() => null),
    liveLookup(p, ctx).catch(() => null),
  ]);

  const nat = String(p.nationalNumber);
  const intel = {
    input: entity.value,
    e164: p.number,
    international: p.formatInternational(),
    national: p.formatNational(),
    uri: p.getURI(),
    country: p.country || null,
    countryName: p.country ? regionNames.of(p.country) : null,
    callingCode: '+' + p.countryCallingCode,
    valid: p.isValid(),
    possible: p.isPossible(),
    type,
    typeLabel: TYPE_LABEL[type] || (type ? type : 'Unknown'),
    location: location || null,
    carrier: carrier || null,
    carrierNote: carrier
      ? 'Carrier that originally owned this number block. The number may have been ported to another carrier since.'
      : p.countryCallingCode === '1'
        ? 'US/Canada numbers can be moved between carriers, so the offline data has no carrier. Add a Veriphone API key in Settings for a live lookup.'
        : 'No carrier data for this number range.',
    timezones: timezones && timezones.length <= 6 ? timezones : timezones ? [`${timezones.length} time zones (non-geographic number)`] : [],
    live,
    formats: searchFormats(p),
    scamLinks: scamLinks(p),
  };
  if (p.countryCallingCode === '1' && nat.length === 10) {
    intel.nanp = { areaCode: nat.slice(0, 3), exchange: nat.slice(3, 6), line: nat.slice(6) };
    if (nat.slice(3, 6) === '555' && /^01\d\d$/.test(nat.slice(6))) intel.fictional = true;
  }

  // ---------- signals
  const effType = (live && live.type && String(live.type).toUpperCase()) || type;
  if (!intel.valid) ctx.addSignal({ level: 'red', title: 'Invalid phone number', detail: 'The number is not valid for its country — it may be mistyped, spoofed or made up.', source: intel.international });
  if (intel.fictional) ctx.addSignal({ level: 'red', title: 'Fictional number range', detail: '555-01XX numbers are reserved for films and examples and never belong to a real person.', source: intel.national });
  if (effType === 'VOIP')
    ctx.addSignal({ level: 'warn', title: 'VoIP / internet number', detail: 'VoIP numbers (Google Voice, TextNow, etc.) can be created anonymously in seconds and are common in scams. Many honest people use them too.', source: intel.international });
  if (effType === 'PREMIUM_RATE')
    ctx.addSignal({ level: 'red', title: 'Premium-rate number', detail: 'Calling back costs money per minute. Missed calls from these are a classic "one-ring" scam.', source: intel.international });
  if (effType === 'TOLL_FREE')
    ctx.addSignal({ level: 'info', title: 'Toll-free number', detail: 'Used by businesses — but scammers often spoof or rent toll-free numbers to look official. Call the company back on a number from its official site.', source: intel.international });
  if (effType === 'PERSONAL_NUMBER' || effType === 'UAN')
    ctx.addSignal({ level: 'warn', title: 'Forwarding / non-geographic number', detail: 'These numbers redirect elsewhere and hide where the caller actually is.', source: intel.international });
  if (ctx.opts.mode === 'safety' && ctx.opts.context && location) {
    const claimed = ctx.opts.context.toLowerCase();
    const parts = location.toLowerCase().split(/[^a-z]+/).filter((t) => t.length > 2);
    if (!parts.some((t) => claimed.includes(t)))
      ctx.addSignal({ level: 'info', title: 'Number region differs from claimed location', detail: `The number is registered to ${location}, but the contact says "${ctx.opts.context}". Numbers can move with people, so treat this as a hint only.`, source: intel.international });
  }
  if (ctx.opts.mode === 'audit' && entity.depth === 0)
    ctx.addSignal({ level: 'info', title: 'Phone numbers fuel people-search sites', detail: 'Data brokers use phone numbers to link your name, addresses and relatives. Check the broker list in the Removal Plan.', source: intel.international });

  ctx.setIntel('phone', p.number, intel);
  ctx.addFinding({ category: 'Phone', label: 'Registered region', value: [location, intel.countryName].filter(Boolean).join(', ') || intel.countryName, source: 'libphonenumber' });
  if (carrier) ctx.addFinding({ category: 'Phone', label: 'Original carrier', value: carrier, source: 'libphonenumber' });

  // ---------- web
  if (ctx.opts.webSearch) {
    const f = intel.formats;
    const quoted = f.slice(0, 4).map((x) => `"${x}"`);
    const queries = [`(${quoted.slice(0, 3).join(' OR ')})`];
    if (ctx.opts.mode === 'safety') queries.push(`${quoted[intel.nanp ? 3 : 0] || quoted[0]} (scam OR spam OR fraud)`);
    await searchEntity(entity, queries, f, ctx);
  }
}

module.exports = { run, parse };
