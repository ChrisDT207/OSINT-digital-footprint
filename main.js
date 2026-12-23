'use strict';
// Electron main process: window, secure IPC bridge to the engine, storage.

const { app, BrowserWindow, ipcMain, shell, dialog, session, safeStorage, nativeTheme, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('./src/engine/http');
const avatar = require('./src/engine/avatar');
const { Investigation, DEFAULTS } = require('./src/engine/correlator');
const { detectSeed, validateSeed, parseExtras } = require('./src/engine/detect');
const { renderHtmlReport, renderCsv } = require('./src/engine/report');

let win = null;
const running = new Map(); // id -> Investigation

// ------------------------------------------------------------------ storage
const dataDir = () => app.getPath('userData');
const file = (...p) => path.join(dataDir(), ...p);

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}
function writeJson(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, p);
}

const KEY_NAMES = ['github', 'discordBot', 'veriphone', 'hibp'];
const OPTION_NAMES = ['maxDepth', 'maxUsernames', 'webSearch', 'maxSearchQueries', 'extendedSites', 'includeNsfw', 'scanNamePermutations', 'defaultRegion', 'timeout', 'concurrency'];

function loadSettings() {
  const s = readJson(file('settings.json'), {});
  const keys = {};
  for (const k of KEY_NAMES) {
    const v = s.keys && s.keys[k];
    if (!v) continue;
    try {
      keys[k] = v.enc && safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(v.enc, 'base64')) : v.plain || '';
    } catch {
      keys[k] = '';
    }
  }
  const options = {};
  for (const k of OPTION_NAMES) options[k] = s.options && k in s.options ? s.options[k] : DEFAULTS[k];
  // Until a region is picked, use this computer's country, so local numbers
  // like 082 123 4567 aren't read as US ones.
  if (!s.regionChosen && options.defaultRegion === DEFAULTS.defaultRegion) options.defaultRegion = app.getLocaleCountryCode() || DEFAULTS.defaultRegion;
  return { keys, options, consent: !!s.consent, regionChosen: !!s.regionChosen };
}

function saveSettings({ keys, options, consent, regionChosen }) {
  const stored = { keys: {}, options: {}, consent: !!consent, regionChosen: !!regionChosen };
  for (const k of KEY_NAMES) {
    const v = keys[k];
    if (!v) continue;
    stored.keys[k] = safeStorage.isEncryptionAvailable() ? { enc: safeStorage.encryptString(v).toString('base64') } : { plain: v };
  }
  for (const k of OPTION_NAMES) if (k in options) stored.options[k] = options[k];
  writeJson(file('settings.json'), stored);
}

const historyIndexPath = () => file('history', 'index.json');
function saveToHistory(snap) {
  writeJson(file('history', `${snap.id}.json`), snap);
  const idx = readJson(historyIndexPath(), []).filter((h) => h.id !== snap.id);
  idx.unshift({
    id: snap.id,
    seed: snap.seed,
    mode: snap.opts.mode,
    startedAt: snap.startedAt,
    finishedAt: snap.finishedAt,
    status: snap.status,
    accounts: snap.accounts.filter((a) => a.confidence >= 55).length,
    totalAccounts: snap.accounts.length,
    breaches: snap.breaches.length,
    exposure: snap.exposure && snap.exposure.score,
    trust: snap.trust && snap.trust.label,
  });
  writeJson(historyIndexPath(), idx.slice(0, 200));
}

// Extended site list cache (7 days)
function loadCache() {
  const c = readJson(file('cache', 'sherlock.json'), null);
  if (c && c.savedAt && Date.now() - c.savedAt < 7 * 86400000) return { sherlock: c.data };
  return {};
}
function saveCache(name, data) {
  if (name === 'sherlock') writeJson(file('cache', 'sherlock.json'), { savedAt: Date.now(), data });
}

// ------------------------------------------------------------------ window
// --headless-test renders offscreen (no visible window) for automated UI tests.
const HEADLESS = process.argv.includes('--headless-test');

function createWindow() {
  nativeTheme.themeSource = 'dark';
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#0b0f17',
    title: 'OSINT Digital Footprint Detector',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    skipTaskbar: HEADLESS,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      offscreen: HEADLESS,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'src', 'renderer', 'index.html'));
  if (!HEADLESS) win.once('ready-to-show', () => win.show());

  // Never navigate the app window away or open new windows; links go to the system browser.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  if (process.argv.includes('--devtools')) win.webContents.openDevTools({ mode: 'detach' });
}

function openExternal(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'http:') shell.openExternal(u.toString());
  } catch {
    /* ignore malformed */
  }
}

// ------------------------------------------------------------------ IPC
function registerIpc() {
  ipcMain.handle('settings:get', () => {
    const s = loadSettings();
    const keys = {};
    for (const k of KEY_NAMES) keys[k] = s.keys[k] ? `••••${s.keys[k].slice(-4)}` : '';
    return { keys, options: s.options, consent: s.consent, encryption: safeStorage.isEncryptionAvailable() };
  });

  ipcMain.handle('settings:set', (_e, patch = {}) => {
    const s = loadSettings();
    if (patch.keys) for (const k of KEY_NAMES) if (k in patch.keys) s.keys[k] = String(patch.keys[k] || '').trim();
    if (patch.options) for (const k of OPTION_NAMES) if (k in patch.options) s.options[k] = patch.options[k];
    if (patch.options && 'defaultRegion' in patch.options) s.regionChosen = true;
    if ('consent' in patch) s.consent = !!patch.consent;
    saveSettings(s);
    return true;
  });

  ipcMain.handle('seed:detect', (_e, input) => detectSeed(input));
  ipcMain.handle('seed:validate', (_e, type, value) => validateSeed(type, value));

  ipcMain.handle('scan:start', (_e, { seed, mode, context, extras }) => {
    const err = validateSeed(seed.type, seed.value);
    if (err) return { error: err };
    const more = parseExtras(extras);
    if (more.error) return { error: more.error };
    const s = loadSettings();
    const inv = new Investigation(
      { type: seed.type, value: String(seed.value).trim() },
      { ...s.options, mode: mode === 'safety' ? 'safety' : 'audit', context: String(context || '').slice(0, 120), extras: more.seeds, keys: s.keys },
      { cache: loadCache(), saveCache }
    );
    running.set(inv.id, inv);
    inv.on('update', (snap) => {
      if (win && !win.isDestroyed()) win.webContents.send('scan:update', snap);
    });
    inv.on('done', (snap) => {
      running.delete(inv.id);
      try {
        saveToHistory(snap);
      } catch (e) {
        console.error('history save failed', e);
      }
      if (win && !win.isDestroyed()) win.webContents.send('scan:done', snap);
    });
    inv.start();
    return { id: inv.id };
  });

  ipcMain.handle('scan:stop', (_e, id) => {
    const inv = running.get(id);
    if (inv) inv.stop();
    return !!inv;
  });

  ipcMain.handle('history:list', () => readJson(historyIndexPath(), []));
  ipcMain.handle('history:get', (_e, id) => (/^[a-f0-9-]{36}$/.test(id) ? readJson(file('history', `${id}.json`), null) : null));
  ipcMain.handle('history:delete', (_e, id) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) return false;
    try {
      fs.unlinkSync(file('history', `${id}.json`));
    } catch {
      /* already gone */
    }
    writeJson(historyIndexPath(), readJson(historyIndexPath(), []).filter((h) => h.id !== id));
    return true;
  });
  ipcMain.handle('history:clear', () => {
    fs.rmSync(file('history'), { recursive: true, force: true });
    return true;
  });

  ipcMain.handle('checks:get', () => readJson(file('checklist.json'), {}));
  ipcMain.handle('checks:set', (_e, id, done) => {
    const c = readJson(file('checklist.json'), {});
    if (done) c[id] = Date.now();
    else delete c[id];
    writeJson(file('checklist.json'), c);
    return c;
  });
  ipcMain.handle('checks:clear', () => {
    writeJson(file('checklist.json'), {});
    return {};
  });

  ipcMain.handle('export', async (_e, { id, format }) => {
    const snap = (running.get(id) && running.get(id).snapshot()) || readJson(file('history', `${id}.json`), null);
    if (!snap) return { error: 'Scan not found' };
    const checks = readJson(file('checklist.json'), {});
    const base = `footprint-${String(snap.seed.value).replace(/[^a-z0-9]+/gi, '_').slice(0, 40)}-${new Date(snap.startedAt).toISOString().slice(0, 10)}`;
    const ext = { html: 'html', json: 'json', csv: 'csv' }[format] || 'html';
    const res = await dialog.showSaveDialog(win, {
      title: 'Export report',
      defaultPath: path.join(app.getPath('documents'), `${base}.${ext}`),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const content = format === 'json' ? JSON.stringify(snap, null, 2) : format === 'csv' ? renderCsv(snap) : renderHtmlReport(snap, checks);
    fs.writeFileSync(res.filePath, content, 'utf8');
    return { path: res.filePath };
  });

  ipcMain.handle('open-external', (_e, url) => openExternal(url));
  ipcMain.handle('reveal', (_e, p) => {
    if (typeof p === 'string' && fs.existsSync(p)) shell.showItemInFolder(p);
  });
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), userData: dataDir(), electron: process.versions.electron }));
}

// ------------------------------------------------------------------ boot
app.whenReady().then(() => {
  // Lookups use their own in-memory session (Chromium network stack, no
  // cookies shared with anything else, nothing persisted).
  const scanSession = session.fromPartition('scanner');
  scanSession.setUserAgent(http.UA);
  http.setFetch((url, opts) => scanSession.fetch(url, opts));

  avatar.setDecoder(avatar.electronDecoder(nativeImage));

  registerIpc();
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => {
  for (const inv of running.values()) inv.stop();
  if (process.platform !== 'darwin') app.quit();
});
