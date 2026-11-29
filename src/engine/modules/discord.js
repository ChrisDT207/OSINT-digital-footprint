'use strict';
// Discord ID: decode the snowflake (creation time is baked into the ID) and,
// with a bot token, fetch the public profile.

const { getJson } = require('../http');
const { searchEntity } = require('./search');

const DISCORD_EPOCH = 1420070400000n;

const FLAGS = {
  0: 'Discord Staff', 1: 'Partnered Server Owner', 2: 'HypeSquad Events', 3: 'Bug Hunter Level 1', 6: 'HypeSquad Bravery',
  7: 'HypeSquad Brilliance', 8: 'HypeSquad Balance', 9: 'Early Supporter', 14: 'Bug Hunter Level 2', 16: 'Verified Bot',
  17: 'Early Verified Bot Developer', 18: 'Moderator Programs Alumni', 22: 'Active Developer', 20: 'Spammer (flagged by Discord)',
};

function decodeSnowflake(id) {
  const n = BigInt(id);
  const ms = Number((n >> 22n) + DISCORD_EPOCH);
  return {
    created: new Date(ms).toISOString(),
    workerId: Number((n & 0x3e0000n) >> 17n),
    processId: Number((n & 0x1f000n) >> 12n),
    increment: Number(n & 0xfffn),
  };
}

function ageDays(isoDate) {
  return Math.floor((Date.now() - new Date(isoDate).getTime()) / 86400000);
}

async function run(entity, ctx) {
  const id = entity.value.trim();
  const snow = decodeSnowflake(id);
  const days = ageDays(snow.created);
  const intel = { id, ...snow, ageDays: days, profile: null };

  if (snow.created > new Date().toISOString() || new Date(snow.created).getFullYear() < 2015) {
    ctx.addSignal({ level: 'red', title: 'Invalid Discord ID', detail: 'The ID decodes to an impossible creation date, so it is not a real Discord snowflake.', source: id });
  } else if (days < 30) {
    ctx.addSignal({ level: 'red', title: `Discord account is only ${days} days old`, detail: 'Brand-new accounts are a common sign of scam, ban-evasion or throwaway accounts.', source: id });
  } else if (days < 180) {
    ctx.addSignal({ level: 'warn', title: `Discord account is ${Math.round(days / 30)} months old`, detail: 'Fairly new account — be careful with trades, payments or links.', source: id });
  } else if (days > 730) {
    ctx.addSignal({ level: 'good', title: `Discord account is ${(days / 365).toFixed(1)} years old`, detail: 'Older accounts are less likely to be throwaways (but accounts can be bought or stolen).', source: id });
  }

  const token = ctx.opts.keys.discordBot;
  if (token) {
    const res = await getJson(`https://discord.com/api/v10/users/${id}`, { headers: { Authorization: `Bot ${token}` }, signal: ctx.signal, timeout: ctx.opts.timeout });
    const u = res.json;
    if (u && u.id) {
      const flags = Number(u.public_flags || 0);
      const badges = Object.entries(FLAGS).filter(([bit]) => flags & (1 << Number(bit))).map(([, label]) => label);
      intel.profile = {
        username: u.username,
        globalName: u.global_name,
        discriminator: u.discriminator && u.discriminator !== '0' ? u.discriminator : null,
        bot: !!u.bot,
        avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${id}/${u.avatar}.${u.avatar.startsWith('a_') ? 'gif' : 'png'}?size=256` : null,
        banner: u.banner ? `https://cdn.discordapp.com/banners/${id}/${u.banner}.png?size=600` : null,
        accentColor: u.accent_color != null ? '#' + Number(u.accent_color).toString(16).padStart(6, '0') : null,
        badges,
      };
      ctx.log(`Discord profile: ${u.username}${u.global_name ? ` (${u.global_name})` : ''}`, 'success');
      if (flags & (1 << 20)) ctx.addSignal({ level: 'red', title: 'Discord flagged this account as a spammer', detail: 'Discord itself marked this account as likely spam.', source: id });
      if (u.bot) ctx.addSignal({ level: 'info', title: 'This is a bot account', detail: 'Bot accounts are run by software, not a person.', source: id });
      if (!u.avatar && ctx.opts.mode === 'safety') ctx.addSignal({ level: 'info', title: 'No profile picture', detail: 'Default-avatar accounts are often throwaways.', source: id });

      ctx.addAccount({
        site: 'Discord', cat: 'Social', url: `https://discord.com/users/${id}`, username: u.username, via: entity, method: 'id',
        profile: { name: u.global_name, avatar: intel.profile.avatar, created: snow.created },
        deleteUrl: 'https://support.discord.com/hc/en-us/articles/212500837',
        evidence: [{ k: 'id', pts: 0, text: 'Looked up directly by Discord user ID' }],
      });
      ctx.addEntity('username', u.username, { from: entity, relation: 'Discord username', confidence: 80, forcePivot: true });
    } else if (res.status === 401) {
      ctx.log('Discord bot token was rejected — check it in Settings', 'warn');
    } else if (res.status === 404) {
      ctx.addSignal({ level: 'red', title: 'Discord user not found', detail: 'Discord says no user has this ID (deleted, or never existed).', source: id });
    }
  } else {
    ctx.log('Tip: add a Discord bot token in Settings to resolve the ID to a username and pivot from it.', 'info');
  }

  ctx.setIntel('discord', id, intel);
  ctx.addFinding({ category: 'Discord', label: 'Account created', value: new Date(snow.created).toUTCString(), source: 'Snowflake decode' });

  if (ctx.opts.webSearch) {
    const queries = [`"${id}"`];
    if (ctx.opts.mode === 'safety') queries.push(`"${id}" discord (scam OR scammer)`);
    await searchEntity(entity, queries, [id], ctx);
  }
}

module.exports = { run, decodeSnowflake };
