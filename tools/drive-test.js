// Tests the Google Drive copy with Chrome and the Drive API faked. Run: node drive-test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const { JSDOM } = require('jsdom');
const EXT = path.join(__dirname, '..', 'extension');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };

// A fake Drive that only holds this extension's files (like the drive.file scope).
function fakeDrive() {
  const d = { files: [], calls: [], offline: false, expireNext: false, failStatus: 0, nextId: 1 };
  d.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.hostname === 'geocoding.geo.census.gov') {
      const a = u.searchParams.get('address');
      let h = 0; for (const c of a) h = (h * 31 + c.charCodeAt(0)) % 1000;
      return json({ result: { addressMatches: [{ coordinates: { y: 33.9 + h / 10000, x: -80.3 - h / 10000 } }] } });
    }
    if (u.hostname === 'router.project-osrm.org') {
      d.routes = (d.routes || 0) + 1;
      if (d.routeDown) throw new TypeError('Failed to fetch');
      const pts = u.pathname.split('/').pop().split(';').map((c) => c.split(',').map(Number));
      const meters = pts.map((a) => pts.map((b) => (d.roadMeters ? d.roadMeters(a, b) : 1.3 * 111000 * Math.hypot(a[0] - b[0], a[1] - b[1]))));
      return json({ code: 'Ok', distances: meters, durations: meters.map((row) => row.map((m) => m / 20)) });
    }
    if (u.hostname === 'oauth2.googleapis.com') { d.calls.push('REVOKE'); return json({}); }
    if (d.offline) throw new TypeError('Failed to fetch');
    if (d.expireNext) { d.expireNext = false; d.calls.push('401'); return json({ error: { message: 'Invalid Credentials' } }, 401); }
    if (d.failStatus) { d.calls.push(String(d.failStatus)); return json({ error: { message: 'Backend Error' } }, d.failStatus); }
    assert.strictEqual(opts.headers.Authorization, 'Bearer tok-1');
    const m = opts.method;
    if (m === 'GET' && u.pathname === '/drive/v3/files') {
      const name = /name = '(.*)' and trashed = false/.exec(u.searchParams.get('q'))[1].replace(/\\'/g, "'");
      d.calls.push('LIST');
      return json({ files: d.files.filter((f) => f.name === name).map(({ id, name }) => ({ id, name })) });
    }
    if (m === 'POST' && u.pathname === '/upload/drive/v3/files') {
      const body = Buffer.from(await opts.body.arrayBuffer()).toString('latin1');
      const meta = JSON.parse(/\r\n\r\n(\{.*?\})\r\n/.exec(body)[1]);
      const pdf = body.slice(body.indexOf('%PDF'), body.lastIndexOf('%%EOF') + 5);
      const f = { id: 'file-' + d.nextId++, name: meta.name, mimeType: meta.mimeType, bytes: Buffer.from(pdf, 'latin1') };
      d.files.push(f);
      d.calls.push('CREATE');
      return json({ id: f.id, name: f.name });
    }
    const up = /^\/upload\/drive\/v3\/files\/(.+)$/.exec(u.pathname);
    if (m === 'PATCH' && up && u.searchParams.get('uploadType') === 'media') {
      const f = d.files.find((x) => x.id === decodeURIComponent(up[1]));
      if (!f) return json({ error: { message: 'File not found' } }, 404);
      f.bytes = Buffer.from(opts.body);
      d.calls.push('UPDATE');
      return json({ id: f.id, name: f.name });
    }
    throw new Error(`unexpected ${m} ${url}`);
  };
  return d;
}
const json = (o, status = 200) => ({ ok: status < 400, status, json: async () => o, text: async () => JSON.stringify(o) });

// The background service worker with fake chrome.* APIs.
function boot({ clientId = '1234-test.apps.googleusercontent.com', data = {}, drive = fakeDrive(), clock = { t: Date.parse('2026-11-17T15:00:00Z') } } = {}) {
  const store = JSON.parse(JSON.stringify(data));
  const listeners = { changed: [], alarm: [], startup: [], installed: [], message: [] };
  const alarms = {}, periods = {};
  const identity = { signedIn: true, removed: [], asked: [] };
  const ev = (list) => ({ addListener: (f) => list.push(f) });
  const chrome = {
    storage: {
      local: {
        get: async (keys) => {
          const ks = keys == null ? Object.keys(store) : [].concat(keys);
          const out = {};
          for (const k of ks) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
          return out;
        },
        set: async (o) => {
          const ch = {};
          for (const [k, v] of Object.entries(o)) { ch[k] = { oldValue: store[k], newValue: v }; store[k] = JSON.parse(JSON.stringify(v)); }
          setImmediate(() => listeners.changed.forEach((f) => f(ch, 'local')));
        },
      },
      session: { get: async () => ({}), set: async () => {} },
      onChanged: ev(listeners.changed),
    },
    alarms: {
      create: async (name, info) => { alarms[name] = info.when ?? clock.t + info.periodInMinutes * 60000; periods[name] = info.periodInMinutes; },
      clear: async (name) => { const had = name in alarms; delete alarms[name]; return had; },
      get: async (name) => (name in alarms ? { name, scheduledTime: alarms[name] } : undefined),
      onAlarm: ev(listeners.alarm),
    },
    identity: {
      getAuthToken: async ({ interactive, scopes }) => {
        identity.asked.push({ interactive, scopes });
        if (!identity.signedIn && !interactive) throw new Error('OAuth2 not granted or revoked.');
        identity.signedIn = true;
        return { token: 'tok-1' };
      },
      removeCachedAuthToken: async ({ token }) => { identity.removed.push(token); },
    },
    runtime: {
      getManifest: () => ({ ...MANIFEST, oauth2: { ...MANIFEST.oauth2, client_id: clientId } }),
      getURL: (p) => 'chrome-extension://x/' + p,
      onMessage: ev(listeners.message), onStartup: ev(listeners.startup), onInstalled: ev(listeners.installed),
    },
    action: { onClicked: ev([]) },
    tabs: { create: async () => ({}) },
  };
  let chain = Promise.resolve();
  const ctx = {
    chrome, console, URL, Blob, TextEncoder, Intl, setTimeout, clearTimeout, AbortController,
    fetch: (...a) => drive.fetch(...a),
    navigator: { locks: { request: (n, fn) => (chain = chain.then(fn, fn)) } },
  };
  ctx.self = ctx;
  const RealDate = Date;
  ctx.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [clock.t])); } static now() { return clock.t; } };
  vm.createContext(ctx);
  ctx.importScripts = (...files) => files.forEach((f) => vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), ctx, { filename: f }));
  vm.runInContext(fs.readFileSync(path.join(EXT, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });
  const send = (msg) => new Promise((reply) => listeners.message.forEach((f) => f(msg, {}, reply)));
  // Moves the clock on and fires any alarm that has come due.
  const advance = async (ms) => {
    await settle();
    clock.t += ms;
    for (const [name, when] of Object.entries(alarms)) {
      if (when <= clock.t) {
        if (periods[name]) alarms[name] = when + periods[name] * 60000; else delete alarms[name];
        listeners.alarm.forEach((f) => f({ name }));
      }
    }
    await settle();
  };
  return { ctx, store, alarms, identity, drive, clock, listeners, send, advance, set: (o) => chrome.storage.local.set(o) };
}

async function pdfText(bytes) {
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0 }).promise;
  let out = '';
  for (let i = 1; i <= doc.numPages; i++) out += (await (await doc.getPage(i)).getTextContent()).items.map((x) => x.str + (x.hasEOL ? '\n' : ' ')).join('') + '\n';
  return out;
}

// Real scored houses from the saved Zillow pages, all marked KEEP with notes.
function sampleData() {
  const S = require('../extension/scorer.js');
  const dir = path.join(__dirname, '..', 'samples', 'html');
  const scores = {}, marks = {};
  fs.readdirSync(dir).forEach((f, i) => {
    const r = S.scoreDocument(new JSDOM(fs.readFileSync(path.join(dir, f), 'utf8')).window.document, `https://www.zillow.com/homedetails/${i}_zpid/`);
    r.zpid = String(1000 + i);
    if (!r.address) r.address = f.replace(/\.html$/, '').replace(/-/g, ' ') + ', Sumter, SC 29150';
    if (r.facts) { delete r.facts.lat; delete r.facts.lng; }
    scores[r.zpid] = r;
    marks[r.zpid] = { mark: i % 3 === 2 ? 'no' : 'keep', comment: i === 0 ? 'Big oak (front) & "nice" porch \\ check roof' : '', updatedAt: 1 };
  });
  return { scores, marks };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const MIN = 60 * 1000;

test('file name uses the date in America/New_York', () => {
  const D = require('../extension/drive.js');
  assert.strictEqual(D.fileName(new Date('2026-11-18T03:30:00Z')), 'KEEP houses - All towns - 2026-11-17.pdf'); // 10:30pm Eastern
  assert.strictEqual(D.fileName(new Date('2026-11-18T05:30:00Z')), 'KEEP houses - All towns - 2026-11-18.pdf');
  assert.strictEqual(D.fileName(new Date('2026-07-04T03:59:00Z')), 'KEEP houses - All towns - 2026-07-03.pdf'); // daylight time
  assert.deepStrictEqual(MANIFEST.oauth2.scopes, ['https://www.googleapis.com/auth/drive.file']);
});

test('debounce: a burst of changes gives one upload, 60 s after the last change', async () => {
  const b = boot({ data: sampleData() });
  await settle();
  for (let i = 0; i < 5; i++) {
    await b.set({ marks: { ...b.store.marks, 1000: { ...b.store.marks[1000], comment: 'edit ' + i } } });
    await b.advance(10 * 1000);
  }
  assert.deepStrictEqual(b.drive.calls, [], 'nothing uploaded during the burst');
  assert.strictEqual(b.alarms.driveSave, b.clock.t - 10 * 1000 + MIN, 'alarm is 60 s after the last change');
  assert.ok(b.store.driveSync.dirty);
  await b.advance(40 * 1000);
  assert.deepStrictEqual(b.drive.calls, [], 'still waiting at 50 s');
  await b.advance(10 * 1000);
  assert.deepStrictEqual(b.drive.calls, ['LIST', 'CREATE']);
  assert.strictEqual(b.drive.files.length, 1);
  assert.match(await pdfText(b.drive.files[0].bytes), /Your note: edit 4/);
  const s = b.store.driveSync;
  assert.ok(!s.dirty && !s.saving && !s.error && s.lastOkAt === b.clock.t);
  assert.strictEqual(s.lastName, 'KEEP houses - All towns - 2026-11-17.pdf');
  await b.advance(10 * MIN);
  assert.strictEqual(b.drive.calls.length, 2, 'no more uploads without changes');
});

test('every report change schedules a save: KEEP/NO, scoring, notes, clearing, filter', async () => {
  const b = boot({ data: sampleData() });
  await settle();
  const changes = [{ marks: {} }, { scores: {} }, { activeFilter: 'Other' }, { filterSets: {} }];
  for (const c of changes) {
    await b.ctx.chrome.alarms.clear('driveSave');
    await b.set(c);
    await settle();
    assert.ok(b.alarms.driveSave, 'scheduled after ' + Object.keys(c));
  }
  await b.ctx.chrome.alarms.clear('driveSave');
  await b.set({ geo: {}, searches: {}, scanQueue: [] });
  await settle();
  assert.ok(!b.alarms.driveSave, 'map lookups and scan bookkeeping do not schedule a save');
});

test('create vs update: one file per day, updated in place', async () => {
  const b = boot({ data: sampleData() });
  await settle();
  await b.send({ type: 'driveSaveNow' });
  assert.deepStrictEqual(b.drive.calls, ['LIST', 'CREATE']);
  const id = b.drive.files[0].id;

  await b.set({ marks: { ...b.store.marks, 1000: { ...b.store.marks[1000], comment: 'second visit' } } });
  await b.advance(MIN);
  assert.deepStrictEqual(b.drive.calls.slice(2), ['LIST', 'UPDATE']);
  assert.strictEqual(b.drive.files.length, 1);
  assert.strictEqual(b.store.driveSync.fileId, id);
  assert.match(await pdfText(b.drive.files[0].bytes), /Your note: second visit/);

  // The extension forgot the file (new PC, cleared data): it still finds today's file by name and updates it.
  await b.set({ driveSync: {} });
  await b.send({ type: 'driveSaveNow' });
  assert.deepStrictEqual(b.drive.calls.slice(4), ['LIST', 'UPDATE']);
  assert.strictEqual(b.drive.files.length, 1);

  // An automatic save with nothing new in the report doesn't upload again.
  await b.set({ scores: b.store.scores });
  await b.advance(MIN);
  assert.strictEqual(b.drive.calls.length, 6);

  // Next day (Eastern): a new file.
  b.clock.t = Date.parse('2026-11-18T12:00:00Z');
  await b.set({ marks: { ...b.store.marks, 1001: { mark: 'keep', comment: 'day two', updatedAt: 2 } } });
  await b.advance(MIN);
  assert.deepStrictEqual(b.drive.calls.slice(6), ['LIST', 'CREATE']);
  assert.deepStrictEqual(b.drive.files.map((f) => f.name), ['KEEP houses - All towns - 2026-11-17.pdf', 'KEEP houses - All towns - 2026-11-18.pdf']);
});

test('failure and retry: offline, then the next change catches up; local data is untouched', async () => {
  const b = boot({ data: sampleData() });
  await settle();
  await b.send({ type: 'driveSaveNow' });
  b.drive.offline = true;
  const marks = { ...b.store.marks, 1000: { ...b.store.marks[1000], comment: 'offline edit' } };
  await b.set({ marks });
  await b.advance(MIN);
  let s = b.store.driveSync;
  assert.ok(s.dirty && !s.saving);
  assert.match(s.error, /Couldn't reach Google Drive/);
  assert.strictEqual(s.errorAt, b.clock.t);
  assert.strictEqual(b.store.marks[1000].comment, 'offline edit', 'the saved note is still there');
  assert.ok(!b.alarms.driveSave, 'no retry loop while offline');

  // Scoring keeps working while offline.
  const scores = { ...b.store.scores, 9999: { ...b.store.scores[1000], zpid: '9999', address: '1 New Rd, Sumter, SC' } };
  await b.set({ scores, marks: { ...b.store.marks, 9999: { mark: 'keep', comment: 'new one', updatedAt: 3 } } });
  b.drive.offline = false;
  await b.advance(MIN);
  s = b.store.driveSync;
  assert.ok(!s.dirty && !s.error && s.lastOkAt === b.clock.t);
  assert.deepStrictEqual(b.drive.calls.filter((c) => c === 'CREATE').length, 1, 'still one file');
  const text = await pdfText(b.drive.files[0].bytes);
  assert.match(text, /Your note: offline edit/);
  assert.match(text, /1 New Rd, Sumter, SC/);
});

test('failure and retry: a queued save runs again when Chrome starts', async () => {
  const b = boot({ data: sampleData() });
  await settle();
  b.drive.failStatus = 503;
  await b.send({ type: 'driveSaveNow' });
  assert.match(b.store.driveSync.error, /Google Drive said no \(503: Backend Error\)/);

  // Chrome restarts: a new service worker with the same storage.
  b.drive.failStatus = 0;
  const b2 = boot({ data: b.store, drive: b.drive, clock: b.clock });
  b2.listeners.startup.forEach((f) => f());
  await settle();
  assert.ok(b2.alarms.driveSave <= b.clock.t + 5000, 'retry scheduled at start-up');
  await b2.advance(5000);
  assert.ok(!b2.store.driveSync.error && !b2.store.driveSync.dirty);
  assert.strictEqual(b.drive.files.length, 1);
});

test('expired token: drops it, gets a fresh one, and finishes the save', async () => {
  const b = boot({ data: sampleData() });
  await settle();
  b.drive.expireNext = true;
  await b.send({ type: 'driveSaveNow' });
  assert.deepStrictEqual(b.identity.removed, ['tok-1']);
  assert.deepStrictEqual(b.drive.calls, ['401', 'LIST', 'CREATE']);
  assert.ok(!b.store.driveSync.error);
});

test('sign-in: automatic saves never pop up sign-in; the button does', async () => {
  const b = boot({ data: sampleData() });
  b.identity.signedIn = false;
  await settle();
  await b.set({ marks: {} });
  await b.advance(MIN);
  assert.match(b.store.driveSync.error, /Not signed in to Google Drive/);
  assert.ok(b.identity.asked.every((a) => !a.interactive));
  assert.strictEqual(JSON.stringify(b.identity.asked[0].scopes), '["https://www.googleapis.com/auth/drive.file"]');
  await b.send({ type: 'driveSaveNow' });
  assert.ok(b.identity.asked.at(-1).interactive);
  assert.ok(!b.store.driveSync.error && b.drive.files.length === 1);
});

test('disconnect: stops automatic saves until "Save to Drive now"', async () => {
  const b = boot({ data: sampleData() });
  await settle();
  await b.send({ type: 'driveSaveNow' });
  await b.send({ type: 'driveDisconnect' });
  assert.ok(b.store.driveSync.disconnected);
  assert.deepStrictEqual(b.identity.removed, ['tok-1']);
  assert.ok(b.drive.calls.includes('REVOKE'));
  const before = b.drive.calls.length;
  await b.set({ marks: {} });
  await b.advance(MIN);
  assert.strictEqual(b.drive.calls.length, before, 'no upload while disconnected');
  assert.match(b.store.driveSync.error, /disconnected/);
  await b.send({ type: 'driveSaveNow' });
  assert.ok(!b.store.driveSync.disconnected && !b.store.driveSync.error);
  assert.deepStrictEqual(b.drive.calls.slice(-2), ['LIST', 'UPDATE']);
});

test('disconnect while a save is uploading: stays disconnected', async () => {
  const b = boot({ data: sampleData() });
  await settle();
  await b.send({ type: 'driveSaveNow' });
  await b.set({ marks: {} });
  let release;
  const realFetch = b.drive.fetch;
  b.drive.fetch = async (...a) => { await new Promise((r) => { release = r; }); b.drive.fetch = realFetch; return realFetch(...a); };
  await b.advance(MIN); // the automatic save starts and waits on Drive
  const off = b.send({ type: 'driveDisconnect' });
  await settle();
  release();
  await off;
  await settle();
  assert.ok(b.store.driveSync.disconnected, 'still disconnected after the save finished');
  const before = b.drive.calls.length;
  await b.set({ marks: { 1000: { mark: 'keep', updatedAt: 9 } } });
  await b.advance(MIN);
  assert.strictEqual(b.drive.calls.length, before);
});

test('a new day gets its own file without any change (Chrome left open overnight)', async () => {
  const b = boot({ data: sampleData(), clock: { t: Date.parse('2026-11-18T04:00:00Z') } }); // 11pm Eastern
  await settle();
  assert.ok(b.alarms.driveDay, 'hourly day check is set');
  await b.send({ type: 'driveSaveNow' });
  await b.advance(30 * MIN);
  assert.deepStrictEqual(b.drive.calls, ['LIST', 'CREATE'], 'same day: no new upload');
  await b.advance(30 * MIN); // midnight Eastern
  assert.deepStrictEqual(b.drive.calls, ['LIST', 'CREATE', 'LIST', 'CREATE']);
  assert.deepStrictEqual(b.drive.files.map((f) => f.name), ['KEEP houses - All towns - 2026-11-17.pdf', 'KEEP houses - All towns - 2026-11-18.pdf']);
  await b.advance(3 * 60 * MIN);
  assert.strictEqual(b.drive.calls.length, 4, 'one upload per new day');
});

test('not set up: the placeholder client ID gives a clear message and no upload', async () => {
  const b = boot({ data: sampleData(), clientId: MANIFEST.oauth2.client_id });
  await settle();
  await b.send({ type: 'driveSaveNow' });
  assert.match(b.store.driveSync.error, /not set up yet/);
  assert.deepStrictEqual(b.drive.calls, []);
  assert.deepStrictEqual(b.identity.asked, []);
});

// Start S with houses A, B, C in a straight line north of it. By road, A is a long way round from S (a river), so the drive is S, B, C, A.
function routeCase(b) {
  const pt = { S: [-80.3, 33.9], A: [-80.3, 33.91], B: [-80.3, 33.92], C: [-80.3, 33.93] };
  const name = ([lng, lat]) => Object.keys(pt).find((k) => Math.abs(pt[k][0] - lng) < 1e-6 && Math.abs(pt[k][1] - lat) < 1e-6);
  const road = { AS: 10000, BS: 1000, CS: 2000, AB: 5000, AC: 500, BC: 1000 };
  b.drive.roadMeters = (p, q) => { const [x, y] = [name(p), name(q)].sort(); return x === y ? 0 : road[x + y]; };
  const rs = ['A', 'B', 'C'].map((k) => ({ zpid: k, address: k }));
  const found = Object.fromEntries(rs.map((r) => [r.zpid, { lat: pt[r.zpid][1], lng: pt[r.zpid][0] }]));
  return { rs, found, start: { lat: pt.S[1], lng: pt.S[0], address: 'S' } };
}

test('driving order uses road miles from the route service', async () => {
  const b = boot();
  const { rs, found, start } = routeCase(b);
  const K = b.ctx.HouseKeepList;
  const res = await K.routeByRoad(rs, found, start);
  assert.strictEqual(res.road, true);
  assert.strictEqual(res.stops.map((s) => s.r.zpid).join(), 'B,C,A');
  assert.strictEqual(res.total.toFixed(2), (2500 / 1609.344).toFixed(2));
  assert.strictEqual(K.legText(res.stops[0], 'the start'), '0.6 mi, 1 min by road from the start');
  assert.match(K.distanceText(res), /^About 1\.6 miles and 2 min of driving between stops, by road/);
  assert.strictEqual(K.mapsUrls(start, res.stops).map((m) => m.label).join(), 'Start to stop 3');
  assert.match(K.mapsUrls(start, res.stops)[0].url, /origin=S&destination=A&waypoints=B%7CC$/);
});

test('route service down: falls back to straight-line order, and says so', async () => {
  const b = boot();
  const { rs, found, start } = routeCase(b);
  b.drive.routeDown = true;
  const K = b.ctx.HouseKeepList;
  const res = await K.routeByRoad(rs, found, start);
  assert.strictEqual(res.road, false);
  assert.strictEqual(res.stops.map((s) => s.r.zpid).join(), 'A,B,C');
  assert.match(K.legText(res.stops[0], 'the start'), /mi from the start \(straight line\)$/);
  assert.match(K.distanceText(res), /straight lines .*road distances weren't available/);
});

test('the PDF has the printed list as real text, in driving order from 2911 Waverly Rd', async () => {
  const data = sampleData();
  const b = boot({ data });
  await settle();
  await b.send({ type: 'driveSaveNow' });
  const f = b.drive.files[0];
  assert.strictEqual(f.mimeType, 'application/pdf');
  const text = await pdfText(f.bytes);
  const S = require('../extension/scorer.js');
  const kept = Object.values(data.scores).filter((r) => data.marks[r.zpid].mark === 'keep');
  assert.match(text, new RegExp(`KEEP houses: All towns \\(${kept.length} houses\\)`));
  assert.match(text, /Starting from 2911 Waverly Rd, Sumter, SC\./);
  assert.match(text, /Made Nov 17, 2026, 10:00 AM \(Eastern time\)/);
  assert.match(text, /Your note: Big oak \(front\) & "nice" porch \\ check roof/);
  for (const r of kept) {
    const h = S.houseInfo(r);
    assert.ok(text.includes(r.address), r.address);
    if (h.price != null) assert.ok(text.includes('$' + Math.round(h.price).toLocaleString('en-US')), 'price ' + r.address);
    if (h.yearBuilt != null) assert.ok(text.includes('Built ' + h.yearBuilt), 'year ' + r.address);
  }
  for (const r of Object.values(data.scores).filter((r) => data.marks[r.zpid].mark === 'no')) assert.ok(!text.includes(r.address), 'NO house left out');
  assert.strictEqual((text.match(/^Score -?\d+ \w+/gm) || []).length, kept.length, 'a score for every house');
  assert.match(text, /Has: /);
  assert.match(text, /mi, \d+ min by road from the start/);
  assert.match(text.replace(/\s+/g, " "), /by road \(time at each house not included\)/);
  assert.match(text, /Directions in Google Maps\s*\nStart to stop \d+:/);
  const doc = await require('pdfjs-dist/legacy/build/pdf.js').getDocument({ data: new Uint8Array(f.bytes), disableFontFace: true, verbosity: 0 }).promise;
  const urls = (await (await doc.getPage(1)).getAnnotations()).map((a) => a.url);
  assert.ok(urls.some((u) => u && u.startsWith('https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=2911%20Waverly%20Rd')), 'tap-to-drive Google Maps link');
  assert.ok(urls.some((u) => u && u.startsWith('https://www.zillow.com/')), 'listing links are clickable');
  // Same order as the print view: HouseKeepList.order from the same start.
  const nums = [...text.matchAll(/^(\d+)\. (.+)$/gm)].map((m) => m[1]);
  assert.deepStrictEqual(nums, kept.map((_, i) => String(i + 1)));
});

test('Drive PDF uses selected town (or lastScoredTown) and includes only that town', async () => {
  const data = sampleData();
  const ids = Object.keys(data.scores);
  // Put first kept house in Sumter and another kept house in Manning.
  const keepIds = ids.filter((id) => data.marks[id].mark === 'keep');
  data.scores[keepIds[0]].address = '100 Main St, Sumter, SC 29150';
  data.scores[keepIds[0]].town = 'Sumter';
  data.scores[keepIds[1]].address = '200 Lake Dr, Manning, SC 29102';
  data.scores[keepIds[1]].town = 'Manning';
  const b = boot({ data: { ...data, townView: 'Sumter' } });
  await settle();
  await b.send({ type: 'driveSaveNow' });
  assert.strictEqual(b.drive.files[0].name, 'KEEP houses - Sumter - 2026-11-17.pdf');
  const sumterPdf = await pdfText(b.drive.files[0].bytes);
  assert.match(sumterPdf, /KEEP houses: Sumter/);
  assert.ok(sumterPdf.includes('100 Main St, Sumter, SC 29150'));
  assert.ok(!sumterPdf.includes('200 Lake Dr, Manning, SC 29102'));

  // Without townView, defaults to lastScoredTown.
  const b2 = boot({ data: { ...data, lastScoredTown: 'Manning' } });
  await settle();
  await b2.send({ type: 'driveSaveNow' });
  assert.strictEqual(b2.drive.files[0].name, 'KEEP houses - Manning - 2026-11-17.pdf');
  const manningPdf = await pdfText(b2.drive.files[0].bytes);
  assert.match(manningPdf, /KEEP houses: Manning/);
  assert.ok(manningPdf.includes('200 Lake Dr, Manning, SC 29102'));
  assert.ok(!manningPdf.includes('100 Main St, Sumter, SC 29150'));

  // Stale townView no longer in scores falls back to lastScoredTown (not an empty PDF).
  const onlyManning = { [keepIds[1]]: data.scores[keepIds[1]] };
  const b3 = boot({ data: { scores: onlyManning, marks: data.marks, townView: 'Sumter', lastScoredTown: 'Manning' } });
  await settle();
  await b3.send({ type: 'driveSaveNow' });
  assert.strictEqual(b3.drive.files[0].name, 'KEEP houses - Manning - 2026-11-17.pdf');
  assert.ok((await pdfText(b3.drive.files[0].bytes)).includes('200 Lake Dr, Manning, SC 29102'));
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); console.log('ok   ' + t.name); } catch (e) { failed++; console.log('FAIL ' + t.name + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
  }
  console.log(failed ? `${failed} failed` : `all ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
