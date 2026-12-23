'use strict';
// HTTP layer used by every lookup module. Runs in the Electron main process
// (no CORS limits). In Electron we swap in session.fetch (Chromium network
// stack, closer to a real browser); in plain Node it falls back to fetch().

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

let fetchImpl = (...args) => globalThis.fetch(...args);

function setFetch(fn) {
  fetchImpl = fn;
}

// Simple counting semaphore so we never flood the network.
function createLimiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || queue.length === 0) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        active--;
        next();
      });
  };
  const run = (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
  run.setMax = (n) => {
    max = Math.max(1, n | 0);
    next();
  };
  return run;
}

const limiter = createLimiter(12);

/**
 * request(url, opts) -> { ok, status, url, redirected, headers, text, json, error }
 * Never throws: network failures come back as { status: 0, error }.
 */
async function request(url, opts = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    timeout = 15000,
    signal,
    maxBytes = 1_500_000,
    json: wantJson = false,
    binary = false, // return the raw bytes as `buffer` instead of text
  } = opts;

  return limiter(async () => {
    if (signal && signal.aborted) return { ok: false, status: 0, url, error: 'aborted', text: '' };
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetchImpl(url, {
        method,
        body,
        redirect: 'follow',
        signal: ctrl.signal,
        headers: {
          'User-Agent': UA,
          Accept: wantJson
            ? 'application/json, text/plain, */*'
            : 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
          'Accept-Language': 'en-US,en;q=0.9',
          ...headers,
        },
      });
      let text = '';
      let buffer = null;
      try {
        const buf = await res.arrayBuffer();
        if (binary) buffer = buf.byteLength > maxBytes ? null : Buffer.from(buf);
        else text = Buffer.from(buf.byteLength > maxBytes ? buf.slice(0, maxBytes) : buf).toString('utf8');
      } catch {
        text = '';
      }
      let parsed;
      const out = {
        ok: res.ok,
        status: res.status,
        url: res.url || url,
        redirected: !!res.redirected || (res.url && res.url !== url),
        headers: res.headers,
        text,
        buffer,
      };
      Object.defineProperty(out, 'json', {
        get() {
          if (parsed === undefined) {
            try {
              parsed = JSON.parse(text);
            } catch {
              parsed = null;
            }
          }
          return parsed;
        },
      });
      return out;
    } catch (err) {
      const aborted = signal && signal.aborted;
      return {
        ok: false,
        status: 0,
        url,
        text: '',
        json: null,
        error: aborted ? 'aborted' : err && err.name === 'AbortError' ? 'timeout' : /init\["status"\]/.test(err && err.message) ? 'site refused the request' : String((err && err.message) || err),
      };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  });
}

const getJson = (url, opts = {}) => request(url, { ...opts, json: true });

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

module.exports = { request, getJson, setFetch, limiter, createLimiter, sleep, UA };
