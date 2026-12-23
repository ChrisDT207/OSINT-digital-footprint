'use strict';
// Real-name seed: web search, username guesses, and data-broker listings.

const { searchEntity } = require('./search');
const { usernameRarity } = require('./username');
const { splitName } = require('../extract');

function permutations(name) {
  const { first, last } = splitName(name);
  if (!last) return first ? [first] : [];
  return [...new Set([`${first}${last}`, `${first}.${last}`, `${first}_${last}`, `${first[0]}${last}`, `${first}${last[0]}`, `${last}${first}`, `${first}-${last}`])];
}

async function run(entity, ctx) {
  const name = entity.value.trim();
  const perms = permutations(name);
  ctx.setIntel('name', name, { name, permutations: perms });

  // Only the seed name's top guesses get scanned; matches start with low
  // confidence and need corroboration (same name / location on the profile).
  if (entity.depth === 0 && ctx.opts.scanNamePermutations) {
    for (const u of perms.slice(0, ctx.opts.namePermutationScans || 3)) {
      ctx.addEntity('username', u, { from: entity, relation: 'name-based guess', confidence: 20 + usernameRarity(u) * 25, forcePivot: true });
    }
  }

  // Channels made with a Google account usually start out with its full name
  if (entity.depth === 0) await require('./youtube').searchChannels(entity, { errors: [], rarity: 0.4 }, ctx).catch((e) => ctx.log(`YouTube search failed: ${e.message}`, 'warn'));

  if (ctx.opts.webSearch && entity.confidence >= 80) {
    const queries = [`"${name}"${ctx.opts.context ? ' ' + ctx.opts.context : ''}`];
    if (ctx.opts.mode === 'safety') queries.push(`"${name}" (scam OR scammer OR fraud)`);
    else queries.push(`"${name}" (linkedin OR instagram OR facebook OR twitter OR tiktok)`);
    await searchEntity(entity, queries, [name], ctx);
  }
}

module.exports = { run, permutations };
