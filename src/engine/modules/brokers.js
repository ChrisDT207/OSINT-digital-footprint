'use strict';
// People-search / data-broker sites. We never scrape these (they hold home
// addresses etc.) — we build "check your listing" links that open in your own
// browser, plus the official opt-out page for the removal plan.

const slug = (s, sep = '-') => String(s).trim().toLowerCase().replace(/[^a-z0-9]+/gi, sep).replace(new RegExp(`^${sep}|${sep}$`, 'g'), '');
const cap = (s) => String(s).trim().split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join('-');
const q = encodeURIComponent;

// phone helpers get { digits: '4155552671', dashed: '415-555-2671', paren: '(415) 555-2671' } (NANP only)
const BROKERS = [
  { name: 'Whitepages', optOut: 'https://www.whitepages.com/suppression-requests',
    byName: (n) => `https://www.whitepages.com/name/${cap(n)}`, byPhone: (p) => `https://www.whitepages.com/phone/1-${p.dashed}` },
  { name: 'Spokeo', optOut: 'https://www.spokeo.com/optout',
    byName: (n) => `https://www.spokeo.com/${cap(n)}`, byPhone: (p) => `https://www.spokeo.com/${p.dashed}`, byEmail: (e) => `https://www.spokeo.com/email-search/search?e=${q(e)}` },
  { name: 'TruePeopleSearch', optOut: 'https://www.truepeoplesearch.com/removal',
    byName: (n) => `https://www.truepeoplesearch.com/results?name=${q(n)}`, byPhone: (p) => `https://www.truepeoplesearch.com/resultphone?phoneno=${q(p.paren)}`, byEmail: (e) => `https://www.truepeoplesearch.com/resultemail?email=${q(e)}` },
  { name: 'FastPeopleSearch', optOut: 'https://www.fastpeoplesearch.com/removal',
    byName: (n) => `https://www.fastpeoplesearch.com/name/${slug(n)}`, byPhone: (p) => `https://www.fastpeoplesearch.com/${p.dashed}` },
  { name: 'BeenVerified', optOut: 'https://www.beenverified.com/app/optout/search',
    byName: (n) => `https://www.beenverified.com/people/${slug(n)}/` },
  { name: 'PeopleConnect (Intelius, Instant Checkmate, TruthFinder, US Search, ZabaSearch)', optOut: 'https://suppression.peopleconnect.us/login',
    byName: (n) => `https://www.intelius.com/people-search/${cap(n)}/` },
  { name: 'PeopleFinders', optOut: 'https://www.peoplefinders.com/opt-out',
    byName: (n) => `https://www.peoplefinders.com/name/${slug(n)}` },
  { name: 'Radaris', optOut: 'https://radaris.com/control/privacy',
    byName: (n) => `https://radaris.com/p/${n.trim().split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join('/')}/` },
  { name: 'Nuwber', optOut: 'https://nuwber.com/removal/link',
    byName: (n) => `https://nuwber.com/search?name=${q(n)}`, byPhone: (p) => `https://nuwber.com/search/phone?phone=${p.digits}` },
  { name: "That's Them", optOut: 'https://thatsthem.com/optout',
    byName: (n) => `https://thatsthem.com/name/${cap(n)}`, byPhone: (p) => `https://thatsthem.com/phone/${p.dashed}`, byEmail: (e) => `https://thatsthem.com/email/${q(e)}` },
  { name: 'USPhoneBook', optOut: 'https://www.usphonebook.com/opt-out',
    byName: (n) => `https://www.usphonebook.com/${slug(n)}`, byPhone: (p) => `https://www.usphonebook.com/${p.dashed}` },
  { name: 'ClustrMaps', optOut: 'https://clustrmaps.com/bl/opt-out',
    byName: (n) => `https://clustrmaps.com/persons/${cap(n)}` },
  { name: 'CyberBackgroundChecks', optOut: 'https://www.cyberbackgroundchecks.com/removal',
    byName: (n) => `https://www.cyberbackgroundchecks.com/people/${slug(n)}`, byPhone: (p) => `https://www.cyberbackgroundchecks.com/phone/${p.dashed}` },
  { name: 'SearchPeopleFree', optOut: 'https://www.searchpeoplefree.com/opt-out',
    byName: (n) => `https://www.searchpeoplefree.com/find/${slug(n)}`, byPhone: (p) => `https://www.searchpeoplefree.com/phone-lookup/${p.dashed}` },
  { name: 'MyLife', optOut: 'https://www.mylife.com/ccpa/index.pubview' },
  { name: 'PeopleLooker', optOut: 'https://www.peoplelooker.com/f/optout/search' },
  { name: 'Spy Dialer', optOut: 'https://spydialer.com/optout.aspx' },
  { name: 'Advanced Background Checks', optOut: 'https://www.advancedbackgroundchecks.com/removal' },
];

const BROKER_DOMAINS = [
  'whitepages.com', 'spokeo.com', 'truepeoplesearch.com', 'fastpeoplesearch.com', 'beenverified.com', 'intelius.com',
  'instantcheckmate.com', 'truthfinder.com', 'peoplefinders.com', 'radaris.com', 'nuwber.com', 'thatsthem.com',
  'usphonebook.com', 'clustrmaps.com', 'cyberbackgroundchecks.com', 'searchpeoplefree.com', 'mylife.com', 'peoplelooker.com',
  'spydialer.com', 'advancedbackgroundchecks.com', 'zabasearch.com', 'ussearch.com', 'addresses.com', 'anywho.com',
  'peoplesearchnow.com', 'smartbackgroundchecks.com', 'publicrecordsnow.com', 'familytreenow.com', 'idcrawl.com',
  'peekyou.com', 'pipl.com', 'zoominfo.com', 'rocketreach.co', 'contactout.com', 'officialusa.com', 'socialcatfish.com',
  'locatefamily.com', 'neighbor.report', 'quickpeopletrace.com', '192.com', 'infobel.com', 'yasni.com',
];

// Search-engine level removal tools (they hide results, not the source page).
const SEARCH_REMOVAL = [
  { name: 'Google — Results about you', url: 'https://myactivity.google.com/results-about-you', note: 'Request removal of results showing your phone, email or home address.' },
  { name: 'Google — Remove outdated content', url: 'https://search.google.com/search-console/remove-outdated-content', note: 'For pages you already got deleted that still show in results.' },
  { name: 'Bing — Content removal', url: 'https://www.bing.com/webmaster/tools/contentremoval', note: 'Remove dead or changed pages from Bing results.' },
];

function nanp(digits) {
  const d = String(digits).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  if (d.length !== 10) return null;
  return { digits: d, dashed: `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`, paren: `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` };
}

/** Build broker rows for whatever identifiers we have. */
function brokerLinks({ names = [], phones = [], emails = [] }) {
  const usPhones = phones.map((p) => (p.country === 'US' || p.country === 'CA' ? nanp(p.e164) : null)).filter(Boolean);
  return BROKERS.map((b) => {
    const checks = [];
    for (const n of names.slice(0, 2)) if (b.byName) checks.push({ label: `Name: ${n}`, url: b.byName(n) });
    for (const p of usPhones.slice(0, 2)) if (b.byPhone) checks.push({ label: `Phone: ${p.paren}`, url: b.byPhone(p) });
    for (const e of emails.slice(0, 2)) if (b.byEmail) checks.push({ label: `Email: ${e}`, url: b.byEmail(e) });
    return { name: b.name, optOut: b.optOut, checks };
  });
}

module.exports = { BROKERS, BROKER_DOMAINS, SEARCH_REMOVAL, brokerLinks, nanp };
