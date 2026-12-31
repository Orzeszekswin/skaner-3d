// Test calej sciezki aktualizacji Skanera (jak w Muszce):
// manifest -> pobranie paczki -> walidacja+sha -> zapis IndexedDB ->
// restart (decideBoot shella) -> start paczki -> init kasuje flage ->
// nastepny restart dalej paczka. Plus: uszkodzona paczka, zla suma,
// padniety start (fallback), trwalosc mediow w IndexedDB (fake IDB).
const assert = require('assert');
const fs = require('fs');
const crypto = require('crypto');
const U = require('./app/assets/update-logic.js');

// --- minimalny fake IndexedDB (open/transaction/get/put/delete) ---
function fakeIdb() {
  const dbs = {};
  return {
    open(name, _v) {
      const req = {};
      setTimeout(() => {
        if (!dbs[name]) {
          dbs[name] = { stores: {} };
          req.result = {
            createObjectStore(s) { dbs[name].stores[s] = new Map(); },
            transaction: null, close() {}
          };
          if (req.onupgradeneeded) req.onupgradeneeded();
        }
        const db = dbs[name];
        req.result = {
          createObjectStore(s) { db.stores[s] = db.stores[s] || new Map(); },
          close() {},
          transaction(storeName, _mode) {
            const store = db.stores[storeName];
            const t = { oncomplete: null };
            const wrap = (fn) => {
              const r = {};
              setTimeout(() => { r.result = fn(); if (r.onsuccess) r.onsuccess();
                if (t.oncomplete) t.oncomplete(); }, 0);
              return r;
            };
            t.objectStore = () => ({
              get: k => wrap(() => store.get(k)),
              put: (v, k) => wrap(() => { store.set(k, v); return k; }),
              delete: k => wrap(() => { store.delete(k); })
            });
            return t;
          }
        };
        if (req.onsuccess) req.onsuccess();
      }, 0);
      return req;
    }
  };
}

(async () => {
  const bundled = fs.readFileSync(__dirname + '/dist/skaner-v7.4.0.html', 'utf8');
  assert(U.validateUpdatePackage(bundled, '7.4.0').ok, 'paczka wbudowana nie przechodzi walidacji');

  // symulowana nastepna wersja 7.5.0 (tylko w tescie, nie publikowana)
  const pkg120 = bundled.replace('APP_VERSION="7.4.0"', 'APP_VERSION="7.5.0"');
  const man120 = {
    version: '7.5.0',
    url: 'https://orzeszekswin.github.io/skaner-3d/skaner-v7.5.0.html',
    sha256: crypto.createHash('sha256').update(pkg120).digest('hex'),
    size: Buffer.byteLength(pkg120)
  };
  const idb = fakeIdb();
  const store = U.skanerUpdateStore(idb);
  const storageData = {};
  const storage = {
    getItem: k => (k in storageData ? storageData[k] : null),
    setItem: (k, v) => { storageData[k] = String(v); },
    removeItem: k => { delete storageData[k]; }
  };
  let launched = null, saved = false;
  const toasts = [];
  const fetchStub = async (url) => {
    if (url.endsWith('manifest.json'))
      return { ok: true, json: async () => man120, text: async () => JSON.stringify(man120) };
    if (url === man120.url)
      return { ok: true, text: async () => pkg120 };
    return { ok: false, status: 404 };
  };
  const updater = U.createSkanerUpdater({
    fetch: fetchStub, store, storage,
    toast: t => toasts.push(t),
    saveState: () => { saved = true; },
    launch: pkg => { launched = pkg; },
    currentVersion: '7.4.0',
    manifestUrl: () => 'https://orzeszekswin.github.io/skaner-3d/manifest.json',
    subtle: crypto.webcrypto.subtle
  });

  // 1) pobranie + instalacja
  storage.setItem(U.SKANER_BOOTING_KEY, '7.5.0'); // stara flaga po padnietej probie
  const r1 = await updater.checkUpdate();
  assert.strictEqual(r1.status, 'updated', JSON.stringify(r1));
  assert.strictEqual(launched, pkg120, 'launch nie dostal paczki');
  assert(saved, 'saveState przed przelaczeniem wersji');
  assert.strictEqual(storage.getItem(U.SKANER_BOOTING_KEY), null,
    'aktualizator NIE moze zostawiac flagi booting (blad Muszki 5.8)');

  // 2) restart aplikacji: shell decyduje
  let record = await store.get();
  assert(record && record.version === '7.5.0', 'paczka zapisana w IndexedDB');
  let d = U.decideBoot(record, '7.4.0', storage.getItem(U.SKANER_BOOTING_KEY));
  assert.strictEqual(d.action, 'package', 'shell ma uruchomic paczke: ' + JSON.stringify(d));

  // 3) shell ustawia flage, init paczki ja kasuje -> kolejny restart dalej paczka
  storage.setItem(U.SKANER_BOOTING_KEY, record.version);
  storage.removeItem(U.SKANER_BOOTING_KEY); // init aplikacji
  d = U.decideBoot(record, '7.4.0', storage.getItem(U.SKANER_BOOTING_KEY));
  assert.strictEqual(d.action, 'package', 'po udanym starcie paczka zostaje');

  // 4) padniety start: flaga zostala -> fallback do wbudowanej + kasowanie
  d = U.decideBoot(record, '7.4.0', '7.5.0');
  assert.strictEqual(d.action, 'bundled'); assert(d.dropRecord);

  // 5) brak nowszej wersji
  const up2 = U.createSkanerUpdater({
    fetch: async () => ({ ok: true, json: async () => ({ version: '7.4.0', url: 'x' }) }),
    store, storage, toast: () => {}, saveState: () => {}, launch: () => {},
    currentVersion: '7.4.0', manifestUrl: () => 'https://x/manifest.json',
    subtle: crypto.webcrypto.subtle
  });
  assert.strictEqual((await up2.checkUpdate()).status, 'current');

  // 6) uszkodzona paczka / zla suma odrzucone, stara wersja zostaje
  for (const bad of [
    { pkg: pkg120.slice(0, 20000), sha: null, stage: 'validate' },
    { pkg: pkg120, sha: '0'.repeat(64), stage: 'sha256' }
  ]) {
    const man = { version: '7.5.0', url: 'https://x/p.html',
      sha256: bad.sha || crypto.createHash('sha256').update(bad.pkg).digest('hex'),
      size: Buffer.byteLength(bad.pkg) };
    const up = U.createSkanerUpdater({
      fetch: async u => u.endsWith('manifest.json')
        ? { ok: true, json: async () => man }
        : { ok: true, text: async () => bad.pkg },
      store, storage, toast: () => {}, saveState: () => {},
      launch: () => { throw new Error('nie wolno uruchamiac uszkodzonej paczki'); },
      currentVersion: '7.4.0', manifestUrl: () => 'https://x/manifest.json',
      subtle: crypto.webcrypto.subtle
    });
    const r = await up.checkUpdate();
    assert.strictEqual(r.status, 'error'); assert.strictEqual(r.stage, bad.stage, JSON.stringify(r));
  }
  record = await store.get();
  assert.strictEqual(record.version, '7.5.0', 'dobra paczka nie nadpisana uszkodzona');

  // 7) media trwale: zapis blobu pod id strefy, odczyt po "restarcie"
  const media = U.skanerMediaStore(idb);
  const blob = { fake: 'blob', size: 12345 };
  await media.put('z1', { blob, type: 'film', name: 'film.mp4' });
  const media2 = U.skanerMediaStore(idb); // nowy uchwyt = restart aplikacji
  const rec = await media2.get('z1');
  assert(rec && rec.type === 'film' && rec.blob.size === 12345, 'media przezywaja restart');
  await media2.del('z1');
  assert.strictEqual(await media2.get('z1'), undefined);


  // 8) automat po wlaczeniu: cicho gdy aktualna/brak sieci, sam pobiera
  //    nowsza, a paczke po padnietym starcie pomija (bez petli restartow)
  const autoToasts = [];
  const mkAuto = (fetchFn, ver) => U.createSkanerUpdater({
    fetch: fetchFn, store, storage, toast: t => autoToasts.push(t),
    saveState: () => {}, launch: () => {}, currentVersion: ver || '7.4.0',
    manifestUrl: () => 'https://x/manifest.json', subtle: crypto.webcrypto.subtle
  });
  let r = await mkAuto(async () => ({ ok: true, json: async () => ({ version: '7.4.0', url: 'x' }) }))
    .checkUpdate({ auto: true });
  assert.strictEqual(r.status, 'current');
  r = await mkAuto(async () => { throw new Error('offline'); }).checkUpdate({ auto: true });
  assert.strictEqual(r.status, 'error');
  assert.strictEqual(autoToasts.length, 0, 'automat ma byc cicho: ' + autoToasts);
  storage.setItem(U.SKANER_FAILED_KEY, '7.5.0');
  let pkgFetched = false;
  r = await mkAuto(async u => u.endsWith('manifest.json')
    ? { ok: true, json: async () => man120 }
    : (pkgFetched = true, { ok: true, text: async () => pkg120 }))
    .checkUpdate({ auto: true });
  assert.strictEqual(r.status, 'skipped-failed', JSON.stringify(r));
  assert.strictEqual(pkgFetched, false, 'padnieta paczka nie moze wracac');
  storage.removeItem(U.SKANER_FAILED_KEY);
  r = await mkAuto(fetchStub).checkUpdate({ auto: true });
  assert.strictEqual(r.status, 'updated', 'automat sam instaluje nowsza: ' + JSON.stringify(r));

  console.log('OK: cala sciezka aktualizacji 7.4.0 -> 7.5.0 (manifest, pobranie,');
  console.log('walidacja, sha256, IndexedDB, restart shella, init kasuje flage),');
  console.log('fallback po padnietym starcie, odrzucenie uszkodzonej paczki,');
  console.log('media trwale w IndexedDB, automat po wlaczeniu cichy i bez petli.');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
