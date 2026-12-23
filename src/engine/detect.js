'use strict';
// Guess what kind of seed the user typed.

const { parseProfileUrl, safeUrl } = require('./extract');

const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[a-z]{2,24}$/i;

function detectSeed(input) {
  const v = String(input || '').trim();
  if (!v) return null;
  if (EMAIL.test(v)) return { type: 'email', value: v.toLowerCase() };
  if (/^\d{17,20}$/.test(v)) return { type: 'discord', value: v };
  const digits = v.replace(/\D/g, '');
  if (/^[+()\d\s.\-]{7,24}$/.test(v) && digits.length >= 7 && digits.length <= 15) return { type: 'phone', value: v };
  if (/^https?:\/\//i.test(v)) {
    const p = parseProfileUrl(v);
    if (p) return { type: 'username', value: p.username, note: `from ${p.site} URL` };
    const u = safeUrl(v);
    if (u) return { type: 'domain', value: u.hostname.replace(/^www\./, '') };
  }
  if (/^[\p{L}'.-]+(\s+[\p{L}'.-]+){1,3}$/u.test(v)) return { type: 'name', value: v.replace(/\s+/g, ' ') };
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(v) && !/^@/.test(v) && /\.(com|net|org|io|dev|me|co|uk|de|blog|xyz|app|info|site|online|shop|store|za|(?:co|com|org|net|ac|gov)\.[a-z]{2})$/i.test(v))
    return { type: 'domain', value: v.toLowerCase() };
  return { type: 'username', value: v.replace(/^@/, '') };
}

function validateSeed(type, value) {
  const v = String(value || '').trim();
  switch (type) {
    case 'email':
      return EMAIL.test(v) ? null : 'That does not look like an email address.';
    case 'discord':
      return /^\d{17,20}$/.test(v) ? null : 'Discord IDs are 17–20 digits (enable Developer Mode in Discord, then right-click a user → Copy User ID).';
    case 'phone':
      return v.replace(/\D/g, '').length >= 7 ? null : 'Enter a phone number with area code (add +country code for non-US numbers).';
    case 'name':
      return v.split(/\s+/).length >= 2 ? null : 'Enter a first and last name.';
    case 'username':
      return /^[^\s/]{2,64}$/.test(v.replace(/^@/, '')) ? null : 'Usernames cannot contain spaces.';
    case 'domain':
      return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v) ? null : 'Enter a domain like example.com.';
    default:
      return 'Unknown seed type.';
  }
}

/**
 * "jane_d, jane@example.com" -> { seeds: [{ type, value }], error }
 * Extra identifiers the user already knows belong to the same person.
 */
function parseExtras(input, max = 8) {
  const seeds = [];
  for (const part of String(input || '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)) {
    const seed = detectSeed(part);
    const err = validateSeed(seed.type, seed.value);
    if (err) return { seeds: [], error: `"${part}": ${err}` };
    seeds.push({ type: seed.type, value: seed.value });
  }
  if (seeds.length > max) return { seeds: [], error: `Add at most ${max} extra identifiers.` };
  return { seeds, error: null };
}

module.exports = { detectSeed, validateSeed, parseExtras };
