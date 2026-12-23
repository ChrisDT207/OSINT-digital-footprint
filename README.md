# OSINT Digital Footprint Detector

An Electron desktop app that takes **one seed** — a username, email, phone number, real name, Discord ID (or domain) — and correlates it into a digital footprint: linked accounts, profile details, breaches, web mentions and people-search exposure.

Two modes:

- **My footprint**: audit your own exposure, then work through a removal plan (account deletion links, data-broker opt-outs, breach fixes, search-engine removal tools).
- **Check a contact**: scam check for someone contacting you. You get trust signals, red flags, a risk verdict and verification steps (reverse-image search of profile photos, reporting links).

## Run it

```powershell
npm install
```

```powershell
npm start
```

Requires Node.js 18+. Data (history, checklist, settings) stays on this computer, in `%APPDATA%\OSINT Digital Footprint Detector`.

To build a single portable Windows exe (output: `dist\OSINT Footprint Detector.exe`):

```powershell
npm run dist
```

## Getting more results

- **Add everything you know.** The *Also mine* box takes more usernames, emails, phone numbers and your name, separated by commas. They are treated as the same person, so one scan covers all of them.
- **Turn on the extended site list** in Settings for ~400 more sites.
- **Use the "Find the accounts only you can see" steps** in the removal plan. A public scan can't see private accounts; Meta Accounts Center, Google connections and your saved passwords can.

## How Facebook, Instagram and Threads are linked

Meta doesn't publish which accounts belong together, so the link is inferred from public evidence and listed under *Connected accounts* with the reason:

- the same profile photo (an image fingerprint that survives resizing; not face recognition)
- one profile linking to the other, or both appearing on the same Linktree or website
- the same full name together with the same username
- Threads and Instagram accounts with the same handle, which always belong together

A shared username alone is never enough. Personal Facebook profiles are often hidden from logged-out visitors; those are listed under *Couldn't check*, not reported as missing.

## Accounts with different names

If someone is `name_a` on Discord and `name_b` on Steam, the scan connects them when something public does:

- Steam's player search is checked by **display name**, not only by profile URL, and Steam display names and past names become new leads
- YouTube channels are also searched by **channel name**, and the links and email on a channel's About page are followed
- handles written in a bio ("Discord: name_a") are followed
- matching photos, names or links tie the accounts together

If nothing public connects them, no tool can find the link legitimately. Open their Discord profile, look under *Connections*, and add what you see to the *Also theirs* box. Private emails are never looked up. Discord, Epic Games and PlayStation have no open username lookup.

## How correlation works

1. The seed runs through its module (username, email, phone, name, Discord, domain).
2. Everything a module finds becomes a new **lead**: usernames from Gravatar, linked accounts on GitHub/Keybase/DEV, emails and websites in bios, a custom email domain. Leads are followed breadth-first, up to 2 hops by default.
3. A lead is only followed if it's at least 50% likely to belong to the same person. That stops a false positive from spreading into more false positives.
4. Once everything is collected, accounts are **cross-referenced**: names, locations, profile photos, emails and websites are compared. Leads confirmed this way get a second pass.

| Seed | What it does |
| --- | --- |
| Username | 80 site rules, including Instagram, Threads, Facebook, TikTok, X, LinkedIn and Pinterest (APIs where possible), profile extraction, web search. Optional ~400 extra community rules (Sherlock project). |
| Email | Gravatar profile and linked accounts, breaches (XposedOrNot, optional HIBP), MX/disposable/relay check, GitHub commit authorship, local part as a username lead. |
| Phone | Validity, line type (mobile/landline/VoIP/toll-free/premium), country, region/city, original carrier, time zones (offline, Google libphonenumber data). Optional live carrier via Veriphone. Caller-ID/scam lookups, people-search links. |
| Real name | Web search, username guesses, people-search check and opt-out links. |
| Discord ID | Exact account creation date decoded from the ID. With a bot token: username, avatar, badges, then pivots on the username. |
| Domain | RDAP registration age/registrar, homepage emails and social links. |

## Confidence scores and false positives

Every account gets a **0–100 confidence** that it belongs to the person behind the seed. False-positive risk is the inverse:

| Confidence | Label | False-positive risk |
| --- | --- | --- |
| 80–99 | High | Low |
| 55–79 | Medium | Moderate |
| 35–54 | Low | High |
| < 35 | Very low | Very high (hidden by default) |

Click any account to see each point added or removed. False positives are cut at several layers:

- **Negative control**: every site that reports a hit is re-checked with a random made-up username. If that also "exists", the hit is discarded and listed under *Discarded as false positives*.
- **Positive control**: if a major network hides even a famous account, "not found" is reported as *couldn't check* instead.
- **Username uniqueness**: short or common handles (`john`, `blue`) start low. Common secondary leads aren't scanned at all.
- **Cross-reference**: a matching real name/location/photo adds points. A different surname subtracts them ("Beau Smith" vs "Beau Lebens" → probably a different person).
- **Website links**: outbound links on a personal site (blogrolls, employer pages) only count if the handle matches the identity.
- **Search junk detection**: engines sometimes serve unrelated results to bots. A result page is only used if results actually contain the searched phrase.
- **Caller-ID directories** list nearly every phone number, so a listing is shown as *info*, not a red flag.

## Optional API keys (Settings)

Everything works without keys. Keys are encrypted with your Windows account (Electron `safeStorage`).

- **Discord bot token**: resolves Discord IDs to profiles.
- **Veriphone**: live carrier and line type, which matters for US numbers (they can be ported between carriers).
- **GitHub token**: higher rate limits for the email → commit lookup.
- **Have I Been Pwned**: adds HIBP breach data.

## Developer scripts

These run without opening a window:

```powershell
npm run scan -- someusername --mode audit
```

```powershell
npm run verify-sites
```

```powershell
npm test
```

`verify-sites` checks every site rule against a known-existing and a random username. Run it occasionally, because sites change.

## Project layout

```
main.js, preload.js        Electron main process + secure IPC bridge
src/engine/correlator.js   lead queue, account merging, pivots
src/engine/scoring.js      confidence, cross-referencing, exposure & trust scores
src/engine/avatar.js       profile-photo comparison
src/engine/plan.js         removal plan / safety checklist
src/engine/modules/        username, email, phone, name, discord, domain, search, brokers
src/renderer/              UI (no framework, no remote code; CSP-locked)
```

## Acceptable use

Use it on yourself, or on someone who contacted you, to check whether they're genuine. Don't use it to stalk, harass, dox or track people. Results are automated inferences from public data, so confirm before acting on them. People-search sites are never scraped: you get links to check your own listing and their opt-out pages.
