'use strict';
// Low-level "does <username> exist on <site>?" check, shared by the scanner
// and scripts/verify-sites.js.

const { request, sleep } = require('../http');
const { og } = require('./profiles');

function fill(template, username) {
  return template.replace(/\{\}/g, encodeURIComponent(username));
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function urlMentions(url, username) {
  return safeDecode(String(url || '')).toLowerCase().includes(username.toLowerCase());
}

const BLOCKED = new Set([202, 401, 403, 406, 429, 451, 999, 503, 520, 521, 522, 523, 524, 525, 526]);

/**
 * Returns { state, status, url, finalUrl, reason, text, json }
 * state: 'found' | 'missing' | 'error' | 'skipped'
 */
async function checkSite(site, username, { signal, timeout = 12000, retried = false } = {}) {
  if (site.regex && !site.regex.test(username)) {
    return { state: 'skipped', reason: 'username not valid on this site' };
  }
  const profileUrl = fill(site.url, username);
  const probeUrl = site.probe ? fill(site.probe, username) : profileUrl;
  const res = await request(probeUrl, {
    method: site.method || 'GET',
    body: typeof site.body === 'function' ? site.body(username) : site.body,
    headers: site.headers || {},
    json: site.check === 'json',
    maxBytes: site.maxBytes,
    timeout,
    signal,
  });
  const base = { status: res.status, url: profileUrl, finalUrl: res.url, text: res.text };

  if (res.status === 0) return { ...base, state: 'error', reason: (/refused/.test(res.error) && site.unsure) || res.error || 'network error' };
  if (BLOCKED.has(res.status)) return { ...base, state: 'error', reason: `blocked (HTTP ${res.status})` };

  const ok = res.status >= 200 && res.status < 300;
  const gone = res.status === 404 || res.status === 410 || res.status === 204;

  switch (site.check) {
    case 'json': {
      if (gone) return { ...base, state: 'missing' };
      const j = res.json;
      if (j == null && ok && (res.text || '').trim() === 'null') return { ...base, state: 'missing' };
      if (j == null) {
        return ok ? { ...base, state: 'error', reason: 'unexpected (non-JSON) response' } : { ...base, state: 'error', reason: `HTTP ${res.status}` };
      }
      let exists = false;
      try {
        exists = !!site.exists(j, username);
      } catch {
        exists = false;
      }
      if (exists) return { ...base, json: j, state: 'found' };
      if (ok || res.status === 400) return { ...base, state: 'missing' };
      return { ...base, state: 'error', reason: `HTTP ${res.status}` };
    }
    case 'message': {
      if (gone) return { ...base, state: 'missing' };
      if (!ok) return { ...base, state: 'error', reason: `HTTP ${res.status}` };
      const body = res.text || '';
      const absent = (site.absent || []).some((s) => body.includes(s));
      // A temporary error page says nothing about the account: try once more.
      if (!absent && (site.busy || []).some((s) => body.includes(s))) {
        if (retried) return { ...base, state: 'error', reason: 'site returned a temporary error' };
        await sleep(2500, signal);
        return checkSite(site, username, { signal, timeout, retried: true });
      }
      const present = !site.present || site.present.some((s) => body.toLowerCase().includes(fill(s, username).toLowerCase()));
      return { ...base, state: !absent && present ? 'found' : 'missing' };
    }
    // Single-page apps that answer 200 for everything but only put the
    // profile's own title in the page metadata when it is publicly visible.
    case 'og': {
      if (gone) return { ...base, state: 'missing' };
      if (!ok) return { ...base, state: 'error', reason: `HTTP ${res.status}` };
      if (/\/(?:accounts\/)?(?:login|checkpoint|challenge)\b/i.test(new URL(res.url).pathname)) return { ...base, state: 'error', reason: 'login wall' };
      const title = og(res.text).ogTitle || '';
      const found = site.handleInTitle ? title.toLowerCase().includes(`(@${username.toLowerCase()})`) : !!title && !(site.notTitle && site.notTitle.test(title));
      if (found) return { ...base, state: 'found' };
      return site.unsure ? { ...base, state: 'error', reason: site.unsure } : { ...base, state: 'missing' };
    }
    case 'redirect': {
      if (gone) return { ...base, state: 'missing' };
      if (!ok) return { ...base, state: 'error', reason: `HTTP ${res.status}` };
      return { ...base, state: urlMentions(res.url, username) ? 'found' : 'missing' };
    }
    case 'status':
    default: {
      if (gone) return { ...base, state: 'missing' };
      if (!ok) return { ...base, state: 'error', reason: `HTTP ${res.status}` };
      // A 200 after being bounced to a login/home page is a soft 404.
      if (res.redirected && !urlMentions(res.url, username)) return { ...base, state: 'missing' };
      return { ...base, state: 'found' };
    }
  }
}

// Random username that should never exist; used as a negative control.
function controlUsername() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = 'q';
  for (let i = 0; i < 11; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

module.exports = { checkSite, controlUsername, fill, urlMentions };
