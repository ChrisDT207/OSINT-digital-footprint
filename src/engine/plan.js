'use strict';
// Turns the findings into an actionable checklist: removal steps for a
// self-audit, verification/reporting steps for a safety check. Item IDs are
// stable so ticked items stay ticked across re-scans.

const { brokerLinks, SEARCH_REMOVAL } = require('./modules/brokers');
const { looksLikeFullName } = require('./extract');

const ddg = (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`;

function reverseImage(url) {
  const u = encodeURIComponent(url);
  return [
    { label: 'Google Lens', url: `https://lens.google.com/uploadbyurl?url=${u}` },
    { label: 'TinEye', url: `https://tineye.com/search?url=${u}` },
    { label: 'Yandex', url: `https://yandex.com/images/search?rpt=imageview&url=${u}` },
  ];
}

// Where to report a scam, by country.
const REPORTING = {
  ZA: [
    { id: 'report:za-safps', title: 'South Africa: SAFPS fraud prevention (Yima scam reporting)', links: [{ label: 'safps.org.za', url: 'https://www.safps.org.za/' }, { label: 'yima.org.za', url: 'https://www.yima.org.za/' }] },
    { id: 'report:za-saps', title: 'South Africa: report to the police (SAPS)', links: [{ label: 'saps.gov.za', url: 'https://www.saps.gov.za/' }] },
  ],
  US: [
    { id: 'report:ftc', title: 'US: report to the FTC', links: [{ label: 'ReportFraud.ftc.gov', url: 'https://reportfraud.ftc.gov/' }] },
    { id: 'report:ic3', title: 'US: internet crime (FBI IC3)', links: [{ label: 'ic3.gov', url: 'https://www.ic3.gov/' }] },
  ],
  GB: [{ id: 'report:uk', title: 'UK: Action Fraud', links: [{ label: 'actionfraud.police.uk', url: 'https://www.actionfraud.police.uk/' }] }],
  AU: [{ id: 'report:scamwatch', title: 'Australia: Scamwatch', links: [{ label: 'scamwatch.gov.au', url: 'https://www.scamwatch.gov.au/report-a-scam' }] }],
};

// Public scans can't see private accounts. These pages can, because you are
// signed in to them yourself.
const INSIDE_CHECKS = [
  { id: 'inside:meta', title: 'Facebook + Instagram: see which accounts are linked', detail: 'Meta Accounts Center lists every Facebook, Instagram and Threads profile connected to you. Remove the ones you no longer want linked.', links: [{ label: 'Accounts Center', url: 'https://accountscenter.facebook.com/profiles' }] },
  { id: 'inside:meta-apps', title: 'Apps and websites you signed in to with Facebook', detail: 'Each one is an account somewhere else that you may have forgotten.', links: [{ label: 'Facebook apps and websites', url: 'https://www.facebook.com/settings/?tab=applications' }] },
  { id: 'inside:google', title: 'Apps and websites you signed in to with Google', detail: 'Usually the longest list of forgotten accounts.', links: [{ label: 'Google connections', url: 'https://myaccount.google.com/connections' }] },
  { id: 'inside:passwords', title: 'Logins saved in your browser', detail: 'Every saved password is an account that exists.', links: [{ label: 'Google Password Manager', url: 'https://passwords.google.com/' }] },
  { id: 'inside:inbox', title: 'Sign-up emails in your inbox', detail: 'Search your mail for "verify your email", "welcome to" and "confirm your account".', links: [{ label: 'Search Gmail', url: 'https://mail.google.com/mail/u/0/#search/' + encodeURIComponent('"verify your email" OR "welcome to" OR "confirm your account"') }] },
];

function buildPlan(inv) {
  const groups = [];
  const accounts = [...inv.accounts.values()].filter((a) => a.confidence >= 35).sort((a, b) => b.confidence - a.confidence);
  const ents = [...inv.entities.values()];
  const names = [...new Set([...ents.filter((e) => e.type === 'name' && e.confidence >= 80).map((e) => e.value), ...((inv.identity && inv.identity.names) || []).slice(0, 1).map((n) => n.value)])].filter(looksLikeFullName);
  const emails = ents.filter((e) => e.type === 'email' && e.confidence >= 80).map((e) => e.value);
  const phones = Object.values(inv.intel.phone).filter((p) => p && p.e164);
  const region = inv.opts.defaultRegion;

  if (inv.opts.mode === 'safety') {
    const steps = [];
    const avatars = accounts.filter((a) => a.profile && a.profile.avatar && /^https?:/.test(a.profile.avatar)).slice(0, 4);
    for (const a of avatars)
      steps.push({ id: `safety:revimg:${a.key}`, title: `Reverse-image search the ${a.site} profile photo`, detail: 'Stolen photos are the #1 sign of a catfish/romance scam. If the picture belongs to someone else, walk away.', links: reverseImage(a.profile.avatar), image: a.profile.avatar });
    steps.push({ id: 'safety:video', title: 'Ask for a live video call', detail: 'Scammers avoid live video or make excuses (broken camera, bad connection). A short call settles most doubts.' });
    steps.push({ id: 'safety:money', title: 'Never send gift cards, crypto, wire transfers or verification codes', detail: 'These payments can’t be reversed — that is exactly why scammers ask for them. Nobody legitimate needs your 2FA/login codes.' });
    steps.push({ id: 'safety:channel', title: 'Verify through a channel you find yourself', detail: 'If they claim to be a company, bank or official, contact that organisation using the number on its official website — not one they gave you.' });
    groups.push({ id: 'verify', title: 'Verify before you trust', items: steps });
    groups.push({
      id: 'report',
      title: 'Report a scam',
      items: [
        ...(REPORTING[region] || []),
        { id: 'report:discord', title: 'Discord Trust & Safety', links: [{ label: 'Report to Discord', url: 'https://dis.gd/request' }] },
        ...Object.keys(REPORTING).filter((r) => r !== region).flatMap((r) => REPORTING[r]),
      ],
    });
    return { mode: 'safety', groups, total: groups.reduce((s, g) => s + g.items.length, 0) };
  }

  // ----------------------------------------------------------- audit mode
  groups.push({
    id: 'accounts',
    title: 'Delete or lock down accounts',
    hint: 'Start with high-confidence accounts. Low-confidence ones may belong to someone else — open them first to check.',
    items: accounts.map((a) => ({
      id: `acct:${a.key}`,
      title: `${a.site}${a.username ? ` — ${a.username}` : ''}`,
      detail: a.band ? `${a.confidence}% confidence it’s yours (${a.band.risk.toLowerCase()} false-positive risk). Delete it if unused; otherwise remove your real name, location, photo and links.` : '',
      confidence: a.confidence,
      links: [
        { label: 'Open profile', url: a.url },
        a.deleteUrl ? { label: 'Delete / settings', url: a.deleteUrl } : { label: 'How to delete', url: ddg(`how to delete ${a.site} account`) },
      ],
    })),
  });

  groups.push({ id: 'inside', title: 'Find the accounts only you can see', hint: 'A public scan can’t see private or unlinked accounts. These pages can, because you sign in to them yourself.', items: INSIDE_CHECKS });

  if (inv.breaches.length) {
    groups.push({
      id: 'breaches',
      title: 'Secure breached accounts',
      hint: 'Change the password anywhere you reused it, then turn on two-factor authentication.',
      items: inv.breaches.map((b) => ({
        id: `breach:${String(b.name).toLowerCase()}`,
        title: `${b.name}${b.date ? ` (${b.date})` : ''}`,
        detail: `${b.email} — exposed: ${(b.data || []).slice(0, 6).join(', ') || 'unknown data'}`,
        links: b.domain ? [{ label: b.domain, url: `https://${b.domain}` }] : [],
      })),
    });
  }

  const brokers = brokerLinks({ names, phones, emails });
  const seenBrokers = new Set(inv.mentions.filter((m) => m.kind === 'broker').map((m) => m.domain));
  groups.push({
    id: 'brokers',
    title: 'Opt out of people-search sites',
    hint: (['US', 'CA'].includes(region) ? '' : 'These sites mostly list people who have lived in the US, so you may not be on them. ') + (names.length || phones.length ? 'Open each check link to see if you are listed, then use the opt-out page. Listings often come back — re-check every few months.' : 'Run a scan on your real name or phone number to get direct check links.'),
    items: brokers.map((b) => ({
      id: `broker:${b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      title: b.name,
      flagged: [...seenBrokers].some((d) => b.name.toLowerCase().replace(/[^a-z]/g, '').includes(d.split('.')[0].replace(/[^a-z]/g, ''))),
      links: [...b.checks.map((c) => ({ label: `Check — ${c.label}`, url: c.url })), { label: 'Opt-out page', url: b.optOut }],
    })),
  });

  groups.push({
    id: 'search',
    title: 'Clean up search results',
    items: SEARCH_REMOVAL.map((s) => ({ id: `search:${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, title: s.name, detail: s.note, links: [{ label: 'Open tool', url: s.url }] })),
  });

  const other = [];
  for (const m of inv.mentions.filter((x) => x.kind === 'paste').slice(0, 10))
    other.push({ id: `paste:${m.url}`, title: `Paste page: ${m.title || m.domain}`, detail: 'Paste sites remove leaked personal data on request.', links: [{ label: 'Open page', url: m.url }, { label: 'Pastebin removal', url: 'https://pastebin.com/doc_contact' }] });
  for (const [domain, d] of Object.entries(inv.intel.domain))
    if (d.rdap && d.rdap.registrant) other.push({ id: `domain:${domain}:privacy`, title: `Turn on WHOIS privacy for ${domain}`, detail: `Your registrar (${d.rdap.registrar || 'registrar'}) can hide the registrant name.` });
  if (Object.keys(inv.intel.email).some((e) => inv.intel.email[e].gravatar))
    other.push({ id: 'gravatar:hide', title: 'Review your Gravatar profile', detail: 'Gravatar publicly links your email to your name, photo and other accounts. Hide fields or delete the profile.', links: [{ label: 'Gravatar profile editor', url: 'https://gravatar.com/profile' }] });
  if (phones.some((p) => p.country === 'US'))
    other.push({ id: 'phone:dnc', title: 'Add your number to the Do Not Call Registry', detail: 'Cuts down legitimate telemarketing so scam calls stand out.', links: [{ label: 'donotcall.gov', url: 'https://www.donotcall.gov/' }] });
  if (phones.length)
    other.push({ id: 'phone:truecaller', title: 'Unlist your number from Truecaller', detail: 'Truecaller shows a name for your number, taken from other people’s contact lists, even if you never signed up.', links: [{ label: 'Unlist number', url: 'https://www.truecaller.com/unlisting' }] });
  if (phones.length)
    other.push({ id: 'phone:profiles', title: 'Remove your phone number from public profiles', detail: 'Search results and broker sites copy numbers from social profiles, resumes and listings.' });
  if (other.length) groups.push({ id: 'other', title: 'Other exposures', items: other });

  return { mode: 'audit', groups, total: groups.reduce((s, g) => s + g.items.length, 0) };
}

module.exports = { buildPlan, reverseImage };
