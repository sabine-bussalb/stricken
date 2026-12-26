// Probelauf durch alle Bildschirme: öffnet die App im Browser (wie auf einem iPhone),
// legt ein Beispielprojekt an, tippt die wichtigsten Knöpfe an und meldet jeden Fehler.
// Aufruf: node tests/bildschirme.test.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const server = createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, p.endsWith('/') ? `${p}index.html` : p);
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

let bad = 0;
const check = (ok, what, got) => { if (ok) console.log(`✓ ${what}`); else { bad++; console.log(`FALSCH: ${what}${got !== undefined ? `\n  bekommen: ${String(got).slice(0, 300)}` : ''}`); } };

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'block', locale: 'de-DE' });
const pg = await ctx.newPage();
pg.setDefaultTimeout(5000);
const errors = [];
pg.on('pageerror', (e) => errors.push(e.message));
pg.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const text = (sel) => pg.$eval(sel, (e) => e.innerText).catch(() => '');
const step = async (what, fn) => { try { await fn(); } catch (e) { check(false, what, e.message.split('\n')[0]); } };

try {
  await pg.goto(BASE);
  await pg.waitForTimeout(800);
  const loaded = !(await text('body')).includes('Wird geladen') && !errors.length;
  check(loaded, 'Startseite lädt', errors.join(' | '));
  if (!loaded) throw new Error('App lädt nicht – weitere Prüfungen übersprungen');

  // Beispielprojekt: Ärmel mit Zunahmen für mehrere Größen
  await pg.evaluate(async () => {
    const ARM = 'Für die Ärmelschräge beids. in jeder 8. R 16x 1 M (in jeder 8. R 10x 1 M, in jeder 6. R 8x 1 M - in jeder 6. R 20x 1 M) zun. = 117 M.';
    const st = (title, extra = {}) => ({ id: Math.random().toString(36).slice(2), title, desc: '', done: false, reminder: null, ...extra });
    const arm = { id: 'a', name: 'Linker Ärmel', mode: 'rows', rounds: false, rows: 0, cm: 0, repeat: { name: 'Wiederholung', current: 0, total: 0 }, log: [], stitchStart: null,
      steps: [st('81 M mit Nd. Nr. 4,5 anschlagen und im Bundmuster str.', { done: true }), st('Nach 7 cm Bundmuster zu Nd. Nr. 5 wechseln und im Strukturmuster str.', { done: true }),
        st(ARM, { desc: ARM, src: { ins: null, page: 5, raw: ARM } }), st('Für die Armkugel in 38 cm Strukturmuster beids. 1x 4 M abk.')] };
    const rueck = { id: 'r', name: 'Rückenteil', mode: 'cm', rounds: false, rows: 0, cm: 0, repeat: { name: 'Wiederholung', current: 0, total: 0 }, log: [], stitchStart: null,
      steps: [st('161 M anschlagen und 7 cm im Bundmuster str.', { done: true }), st('Für die Schulterschräge in 59 cm Strukturmuster beids. in jeder 2. R 1x 8 M und 3x 9 M abk.')] };
    const p = { id: 'test', name: 'Probepullover', status: 'aktiv', patternSize: 1, parts: [arm, rueck], currentPartId: 'a', instructions: [], view: { tab: 'pdf', sel: {} }, createdAt: Date.now(), updatedAt: Date.now(), gaugeRows: '36' };
    await new Promise((res, rej) => { const r = indexedDB.open('stricken'); r.onerror = rej; r.onsuccess = () => { const t = r.result.transaction('projects', 'readwrite'); t.objectStore('projects').put(p); t.oncomplete = res; }; });
  });

  await pg.reload();
  await pg.waitForTimeout(800);
  check((await text('body')).includes('Probepullover'), 'Beispielprojekt erscheint in der Liste');

  for (const [h, what] of [['#/', 'Projektliste'], ['#/neu', 'Neues Projekt'], ['#/projekt/test/fahrplan', 'Fahrplan & Notizen'], ['#/projekt/test/bearbeiten', 'Projekt bearbeiten'], ['#/projekt/test', 'Stricken']]) {
    await pg.goto(BASE + h);
    await pg.waitForTimeout(700);
    const t = await text('body');
    const inProject = h.startsWith('#/projekt');
    check(t.length > 50 && !t.includes('Wird geladen') && (!inProject || t.includes('Probepullover') || t.includes('Projekt bearbeiten')), `Bildschirm „${what}“ öffnet`, t.slice(0, 120));
  }

  // Stricken: Maschen zählen
  await step('Maschen zählen', async () => {
    await pg.click('[data-c="tally"]');
    await pg.click('[data-t="+10"]'); await pg.click('[data-t="+1"]');
    check((await text('.tally-sum')).includes('11'), 'Maschen zählen: +10 und +1 ergibt 11');
    await pg.click('.modal-actions .btn.primary');
    await pg.waitForTimeout(300);
  });

  // Ablauf prüfen und erste Zunahme abhaken
  await step('Ablauf prüfen', async () => {
    check((await text('.kp-size')).includes('10x'), 'Text für die gewählte Größe wird gezeigt', await text('.kp-size'));
    await pg.click('.kp-do [data-c="shape-all"]');
    await pg.waitForTimeout(300);
    await pg.click('.modal-actions .btn.primary');
    await pg.waitForTimeout(400);
    const card = await text('.shape-card');
    check(card.includes('7 Reihen ohne') || card.includes('8. Reihe') || card.includes('Reihe 8'), 'Erste Zunahme in der 8. Reihe', card);
    await pg.click('[data-side="L"]'); await pg.waitForTimeout(150);
    await pg.click('[data-side="R"]'); await pg.waitForTimeout(300);
    check((await text('.shape-card')).includes('1/18'), 'Zunahme links und rechts abgehakt', await text('.shape-card'));
  });

  // Späteren Schritt im Fahrplan öffnen und korrigieren
  await step('Schritt korrigieren', async () => {
    const views = await pg.$$('.kplan [data-c="kp-view"]');
    await views[views.length - 1].click();
    await pg.click('[data-v="fix"]');
    await pg.fill('#fx-text', 'Für die Armkugel in 38 cm Strukturmuster beids. 1x 5 M abk.');
    await pg.click('.modal-actions .btn.primary');
    await pg.waitForTimeout(400);
    check((await text('#toast')).includes('korrigiert'), 'Späteren Schritt korrigieren', await text('#toast'));
  });

  // Teil wechseln, Fahrplan-Bildschirm mit Protokoll
  await step('Fahrplan', async () => {
    await pg.goto(BASE + '#/projekt/test/fahrplan');
    await pg.waitForTimeout(600);
    const t = await text('body');
    check(t.includes('Protokoll') && /hier bist du/i.test(t), 'Fahrplan zeigt aktuellen Schritt und Protokoll', t.slice(0, 200));
  });
} catch (e) {
  check(false, 'Probelauf abgebrochen', e.message);
} finally {
  check(!errors.length, 'Keine Fehlermeldungen im Browser', errors.join(' | '));
  await browser.close();
  server.close();
}
console.log(bad ? `${bad} Prüfungen falsch` : 'Alle Bildschirme in Ordnung');
process.exit(bad ? 1 : 0);
