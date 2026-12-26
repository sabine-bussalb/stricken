import { db } from './db.js';
import { icon } from './icons.js';
import { keepAwake } from './wakelock.js';
import { Viewer, forgetPdf, getDoc } from './viewer.js';
import { pdfLines, textLines, suggestSteps, stepFromText, detectSizes, stepForSize } from './extract.js';
import { buildBackup, readBackup, restoreBackup } from './backup.js';
import { parseShaping, stepText, logDelta, stitchChain, stepHeight, findRef, refShapingText, sizedText } from './shaping.js';
import {
  uid, esc, num, fmt, fmtDate, clamp, cmFromRows, rowsFromCm, rowsPerCm, reminderLabel, nextReminder,
  stepProgress, storeFile, fileUrl, deleteFile, pickFiles, shrinkImage, modal, confirmBox, promptBox,
  toast, chime, unlockAudio,
} from './util.js';

const app = document.getElementById('app');
const STATUS = { aktiv: 'In Arbeit', geplant: 'Geplant', fertig: 'Fertig' };
const TYPE_ICON = { pdf: 'pdf', photo: 'photo', text: 'text' };
const TYPE_LABEL = { pdf: 'PDF', photo: 'Foto', text: 'Text' };
const PART_SUGGESTIONS = ['Rückenteil', 'Vorderteil', 'Linker Ärmel', 'Rechter Ärmel', 'Halsblende', 'Fertigstellen'];

const S = {
  projects: [],
  filter: 'aktiv',
  lastBackup: null,
  cleanup: null,
  returnTo: '#/',
};

// ---------- Daten ----------
function blankProject() {
  return {
    id: uid(), name: '', status: 'geplant', size: '', yarn: '', color: '', amount: '', needles: '',
    gaugeSts: '', gaugeRows: '', edge: '', notes: '', photoId: null, parts: [], currentPartId: null,
    instructions: [], view: { tab: 'pdf', sel: {} }, createdAt: Date.now(), updatedAt: Date.now(),
  };
}
function newPart(name) {
  return { id: uid(), name, mode: 'rows', rounds: false, rows: 0, cm: 0, repeat: { name: 'Wiederholung', current: 0, total: 0 }, steps: [], log: [], stitchStart: null };
}
const getProject = (id) => S.projects.find((p) => p.id === id);
function currentPart(p) {
  return p.parts.find((x) => x.id === p.currentPartId) || p.parts[0] || null;
}
async function save(p) {
  p.updatedAt = Date.now();
  try { await db.put('projects', p); } catch (e) { toast('Speichern hat nicht geklappt. Ist der Speicher voll?'); }
}
const fileRefs = (p) => [p.photoId, ...p.instructions.map((i) => i.fileId)].filter(Boolean);
const rowWord = (part, plural) => (part.rounds ? (plural ? 'Runden' : 'Runde') : (plural ? 'Reihen' : 'Reihe'));

function posLabel(p, part) {
  if (part.mode === 'cm') return `${fmt(part.cm || 0)} cm`;
  return `${rowWord(part)} ${part.rows || 0}`;
}

function go(hash) {
  if (location.hash === hash) route(); else location.hash = hash;
}

// ---------- Start ----------
async function start() {
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('pointerdown', unlockAudio, { once: true });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator) {
    // Neue Version heruntergeladen → einmal neu laden, damit sie sofort gilt (alle Daten sind gespeichert)
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      location.reload();
    });
    navigator.serviceWorker.register('./sw.js').then((r) => r.update && r.update()).catch(() => {});
  }

  try {
    S.projects = await db.getAll('projects');
    S.lastBackup = await db.getMeta('lastBackup');
    const seeded = await db.getMeta('seeded');
    if (!seeded && !S.projects.length) {
      const p = blankProject();
      p.name = 'Socken';
      p.parts = ['Bündchen', 'Schaft', 'Ferse', 'Fuß', 'Spitze'].map((n) => { const x = newPart(n); x.rounds = true; return x; });
      p.currentPartId = p.parts[0].id;
      await save(p);
      S.projects.push(p);
    }
    if (!seeded) await db.setMeta('seeded', true);
    if (!S.projects.some((p) => p.status === 'aktiv')) {
      S.filter = S.projects.some((p) => p.status === 'geplant') ? 'geplant' : S.projects.length ? 'fertig' : 'aktiv';
    }
  } catch (e) {
    app.innerHTML = '<div class="fatal"><h1>Die Daten konnten nicht geladen werden.</h1><p>Bitte schließe die App und öffne sie neu. Im privaten Surfmodus funktioniert die App nicht.</p></div>';
    return;
  }
  window.addEventListener('hashchange', route);
  route();
}

function route() {
  if (S.cleanup) { S.cleanup(); S.cleanup = null; }
  keepAwake(false);
  app.onclick = null; app.oninput = null; app.onchange = null;
  document.querySelectorAll('.overlay').forEach((o) => o.remove());
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  window.scrollTo(0, 0);
  if (parts[0] === 'neu') return renderForm(null);
  if (parts[0] === 'projekt' && parts[1]) {
    const p = getProject(parts[1]);
    if (!p) return go('#/');
    if (parts[2] === 'bearbeiten') return renderForm(p);
    if (parts[2] === 'fahrplan') return renderPlan(p);
    return renderKnit(p);
  }
  return renderList();
}

// =====================================================================
// BILDSCHIRM 1: MEINE PROJEKTE
// =====================================================================
function backupLine() {
  return S.lastBackup ? `Letzte Sicherung: ${fmtDate(S.lastBackup)}` : 'Noch keine Sicherung erstellt';
}

// Versionsnummer der App (aus dem Offline-Speicher), damit man sieht, ob ein Update angekommen ist
async function showVersion() {
  try {
    const keys = await caches.keys();
    const v = keys.map((k) => (k.match(/^stricken-v(\d+)$/) || [])[1]).filter(Boolean).map(Number).sort((a, b) => b - a)[0];
    const el = document.getElementById('app-version');
    if (el && v) el.textContent = ` · Version ${v}`;
  } catch (e) { /* ohne Offline-Speicher keine Anzeige */ }
}

function renderList() {
  const counts = { aktiv: 0, geplant: 0, fertig: 0 };
  S.projects.forEach((p) => { counts[p.status] = (counts[p.status] || 0) + 1; });
  const list = S.projects.filter((p) => p.status === S.filter).sort((a, b) => b.updatedAt - a.updatedAt);
  const days = S.lastBackup ? Math.floor((Date.now() - S.lastBackup) / 864e5) : null;
  const hint = S.projects.length && (days === null || days >= 14)
    ? `<div class="hint-bar">${icon('shield')}<span>${days === null ? 'Du hast noch keine Sicherung erstellt.' : `Deine letzte Sicherung ist ${days} Tage her.`} Eine Sicherung schützt deine Projekte, falls mit deinem Gerät etwas passiert.</span><button class="btn small" data-act="backup">Jetzt sichern</button></div>`
    : '';

  app.innerHTML = `
  <div class="screen">
    <header class="topbar list-top">
      <div class="topbar-title"><h1>Meine Projekte</h1><div class="sub">${backupLine()}<span class="app-version" id="app-version"></span></div></div>
      <button class="btn" data-act="share">${icon('share')}<span>Weitergeben</span></button>
      <button class="btn" data-act="backup">${icon('shield')}<span>Sicherung</span></button>
      <button class="btn primary" data-act="new">${icon('plus')}<span>Neues Projekt</span></button>
    </header>
    <main class="scroll list-main">
      ${hint}
      <div class="segmented filter">${Object.keys(STATUS).map((s) => `<button class="${S.filter === s ? 'on' : ''}" data-filter="${s}">${STATUS[s]}<span class="count">${counts[s] || 0}</span></button>`).join('')}</div>
      ${list.length ? `<div class="cards">${list.map(cardHtml).join('')}</div>` : `
        <div class="empty">${icon('yarn', 'big')}<p>Hier ist noch nichts. ${S.filter === 'fertig' ? 'Fertige Projekte erscheinen hier.' : 'Lege ein neues Projekt an.'}</p>
        ${S.filter !== 'fertig' ? `<button class="btn primary" data-act="new">${icon('plus')}<span>Neues Projekt</span></button>` : ''}</div>`}
    </main>
  </div>`;

  showVersion();
  app.querySelectorAll('[data-thumb]').forEach(async (el) => {
    const url = await fileUrl(el.dataset.thumb);
    if (url) el.innerHTML = `<img src="${url}" alt="">`;
  });

  app.onclick = async (e) => {
    const t = e.target;
    const f = t.closest('[data-filter]');
    if (f) { S.filter = f.dataset.filter; return renderList(); }
    const act = t.closest('[data-act]');
    if (act) {
      if (act.dataset.act === 'new') { S.returnTo = '#/'; return go('#/neu'); }
      if (act.dataset.act === 'backup') return backupDialog();
      if (act.dataset.act === 'share') return shareDialog();
    }
    const ed = t.closest('[data-edit]');
    if (ed) { S.returnTo = '#/'; return go(`#/projekt/${ed.dataset.edit}/bearbeiten`); }
    const du = t.closest('[data-dup]');
    if (du) return duplicateProject(getProject(du.dataset.dup));
    const de = t.closest('[data-del]');
    if (de) return deleteProject(getProject(de.dataset.del));
    const op = t.closest('[data-open]');
    if (op) return go(`#/projekt/${op.dataset.open}`);
  };
}

function cardHtml(p) {
  const part = currentPart(p);
  const { done, total } = stepProgress(p);
  const pct = total ? Math.round((done / total) * 100) : 0;
  const meta = [p.yarn, p.size && `Größe ${p.size}`].filter(Boolean).join(' · ');
  return `<article class="card project-card" data-open="${p.id}">
    <div class="thumb" ${p.photoId ? `data-thumb="${p.photoId}"` : ''}>${icon('yarn')}</div>
    <div class="card-body">
      <span class="status-pill s-${p.status}">${STATUS[p.status]}</span>
      <h2>${esc(p.name || 'Ohne Namen')}</h2>
      <div class="meta">${esc(meta) || '&nbsp;'}</div>
      <div class="part-line">${icon('layers')}<span>${part ? `${esc(part.name)} · ${posLabel(p, part)}` : 'Noch keine Teile'}</span></div>
      <div class="progress"><div class="bar"><span style="width:${pct}%"></span></div><span>${total ? `${done}/${total} Schritte` : 'Noch kein Fahrplan'}</span></div>
    </div>
    <div class="card-actions">
      <button class="btn small" data-edit="${p.id}">${icon('edit')}<span>Bearbeiten</span></button>
      <button class="btn small" data-dup="${p.id}">${icon('copy')}<span>Duplizieren</span></button>
      <button class="btn small danger-text" data-del="${p.id}">${icon('trash')}<span>Löschen</span></button>
    </div>
  </article>`;
}

async function duplicateProject(p) {
  const c = structuredClone(p);
  c.id = uid();
  c.name = `${p.name} (Kopie)`;
  c.status = 'geplant';
  c.createdAt = Date.now();
  // Dateien mitkopieren, damit beide Projekte unabhängig bleiben
  const map = {};
  for (const fid of fileRefs(p)) {
    const rec = await db.get('files', fid);
    if (rec) { const nid = uid(); await db.put('files', { ...rec, id: nid }); map[fid] = nid; }
  }
  if (c.photoId) c.photoId = map[c.photoId] || null;
  c.instructions = c.instructions.filter((i) => !i.fileId || map[i.fileId]).map((i) => ({ ...i, id: uid(), fileId: i.fileId ? map[i.fileId] : undefined, page: 1, markers: {}, marker: 0.02 }));
  c.view = { tab: c.view?.tab || 'pdf', sel: {} };
  const partMap = {};
  c.parts = c.parts.map((x) => {
    const nid = uid();
    partMap[x.id] = nid;
    return { ...x, id: nid, rows: 0, cm: 0, log: [], stitchCheck: null, repeat: { ...x.repeat, current: 0 }, steps: x.steps.map((s) => ({ ...s, id: uid(), done: false })) };
  });
  c.currentPartId = c.parts[0] ? c.parts[0].id : null;
  await save(c);
  S.projects.push(c);
  S.filter = 'geplant';
  toast('Projekt dupliziert. Die Zähler der Kopie stehen auf 0.');
  renderList();
}

async function deleteProject(p) {
  const ok = await confirmBox('Projekt löschen?', `„${esc(p.name)}“ wird mit allen Anleitungen, Fotos und Zählerständen gelöscht. Das kann nicht rückgängig gemacht werden.`, 'Endgültig löschen', true);
  if (!ok) return;
  for (const fid of fileRefs(p)) { forgetPdf(fid); await deleteFile(fid); }
  await db.del('projects', p.id);
  S.projects = S.projects.filter((x) => x.id !== p.id);
  toast('Projekt gelöscht');
  renderList();
}

// ---------- Sicherung ----------
// ---------- App weitergeben (Adresse + QR-Code) ----------
function qrSvg(text) {
  // qrcode-generator (vendor/qrcode/qrcode.js, MIT) liegt als globale Funktion vor
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const q = 4; // Ruhezone
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + q} ${y + q}h1v1h-1z`;
  return `<svg viewBox="0 0 ${n + 2 * q} ${n + 2 * q}" shape-rendering="crispEdges" role="img" aria-label="QR-Code mit der Adresse der App"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#2A1F22"/></svg>`;
}

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) { /* Ersatzweg unten */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = t; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, t.length);
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch (e) { return false; }
}

function shareDialog() {
  const url = new URL('./', location.href.split('#')[0]).href;
  const canShare = !!navigator.share;
  modal({
    title: 'App weitergeben',
    body: `
      <p>Zeig diesen Code deiner Schülerin. Sie öffnet die Kamera ihres Handys, richtet sie auf den Code und tippt auf den Link, der erscheint.</p>
      <div class="qr-box">${window.qrcode ? qrSvg(url) : '<p class="muted">Der QR-Code konnte nicht erzeugt werden.</p>'}</div>
      <div class="share-url">${esc(url)}</div>
      <div class="stack">
        <button class="btn big" data-s="copy">${icon('copy')}<span>Adresse kopieren</span></button>
        ${canShare ? `<button class="btn big" data-s="send">${icon('share')}<span>Adresse senden …</span></button>` : ''}
      </div>
      <details class="share-help"><summary>So kommt die App auf den Startbildschirm</summary>
        <p><strong>iPhone / iPad:</strong> Adresse in <strong>Safari</strong> öffnen → <strong>Teilen</strong> (Quadrat mit Pfeil) → <strong>Zum Home-Bildschirm</strong> → Hinzufügen.</p>
        <p><strong>Android:</strong> Adresse in <strong>Chrome</strong> öffnen, kurz warten → oben rechts <strong>⋮</strong> → <strong>App installieren</strong> (oder „Zum Startbildschirm hinzufügen“).</p>
      </details>
      <p class="muted">Deine Projekte werden nicht mitgegeben. Jede hat ihre eigenen Projekte auf ihrem eigenen Gerät.</p>`,
    actions: [{ label: 'Fertig', kind: 'primary', value: null }],
    onMount: (el) => el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-s]');
      if (!b) return;
      if (b.dataset.s === 'copy') toast((await copyText(url)) ? 'Adresse kopiert' : 'Kopieren hat nicht geklappt. Bitte die Adresse antippen und markieren.');
      if (b.dataset.s === 'send') {
        try { await navigator.share({ title: 'Stricken', text: 'Meine Strick-App:', url }); } catch (err) { /* abgebrochen */ }
      }
    }),
  });
}

async function backupDialog() {
  let usage = '';
  try {
    const est = await navigator.storage.estimate();
    if (est && est.usage) usage = `<p class="muted">Belegter Speicher: etwa ${fmt(est.usage / 1048576, 0)} MB</p>`;
  } catch (e) { /* egal */ }
  modal({
    title: 'Sicherung',
    body: `
      <p>Eine Sicherung speichert <strong>alle Projekte samt PDFs, Fotos, Zählerständen und Strickprotokollen</strong> in einer einzigen Datei. Lege sie in der Dateien-App ab (am besten in iCloud Drive) oder schick sie per AirDrop an deinen Mac.</p>
      <p class="backup-date">${icon('shield')}<span>${backupLine()}</span></p>
      ${usage}
      <div class="stack">
        <button class="btn primary big" data-b="create">${icon('save')}<span>Sicherung erstellen</span></button>
        <button class="btn big" data-b="load">${icon('load')}<span>Sicherung laden</span></button>
      </div>`,
    onMount: (el, close) => {
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-b]');
        if (!b) return;
        if (b.dataset.b === 'create') { close(); createBackupFlow(); }
        if (b.dataset.b === 'load') { const files = await pickFiles('pick-backup'); close(); if (files[0]) loadBackupFlow(files[0]); }
      });
    },
  });
}

async function createBackupFlow() {
  toast('Sicherung wird erstellt …');
  let res;
  try { res = await buildBackup(); } catch (e) { toast('Die Sicherung konnte nicht erstellt werden.'); return; }
  const mb = fmt(res.file.size / 1048576, 1);
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [res.file] }));
  const markDone = async () => {
    S.lastBackup = Date.now();
    await db.setMeta('lastBackup', S.lastBackup);
    if (location.hash === '' || location.hash === '#/') renderList();
  };
  modal({
    title: 'Sicherung ist fertig',
    body: `<p>${res.projectCount} Projekte und ${res.fileCount} Dateien, zusammen ${mb} MB.</p>
      ${canShare
        ? `<p>Tippe auf „Sichern oder senden“. Im nächsten Fenster hast du die Wahl:</p>
      <ul class="plain-list">
        <li><strong>„In Dateien sichern“</strong> und einen Ordner wählen, zum Beispiel iCloud Drive.</li>
        <li><strong>„AirDrop“</strong> und deinen Mac antippen. Auf dem Mac landet die Datei im Ordner „Downloads“.</li>
      </ul>`
        : '<p>Die Datei wird im Ordner „Downloads“ gespeichert.</p>'}`,
    actions: [
      { label: 'Abbrechen', value: null },
      {
        label: canShare ? 'Sichern oder senden' : 'Herunterladen',
        kind: 'primary',
        handler: async () => {
          if (canShare) {
            try {
              await navigator.share({ files: [res.file] });
              await markDone();
              toast('Sicherung gespeichert');
              return true;
            } catch (e) {
              if (e && e.name === 'AbortError') return false;
            }
          }
          const url = URL.createObjectURL(res.file);
          const a = document.createElement('a');
          a.href = url;
          a.download = res.file.name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 60000);
          await markDone();
          toast('Sicherung wurde in „Downloads“ gespeichert');
          return true;
        },
      },
    ],
  });
}

async function loadBackupFlow(file) {
  let parsed;
  try { parsed = await readBackup(file); } catch (e) { toast(e.message || 'Die Datei konnte nicht gelesen werden.'); return; }
  const h = parsed.header;
  const ok = await confirmBox('Sicherung laden?',
    `Die Sicherung vom <strong>${fmtDate(Date.parse(h.created))}</strong> enthält ${h.projects.length} Projekte. Alle Projekte, die jetzt auf diesem Gerät sind, werden dadurch <strong>ersetzt</strong>.`,
    'Sicherung laden', true);
  if (!ok) return;
  toast('Sicherung wird geladen …');
  try {
    await restoreBackup(file, parsed);
  } catch (e) {
    toast(e.message || 'Das Laden hat nicht geklappt.');
    return;
  }
  S.projects = await db.getAll('projects');
  toast('Sicherung geladen');
  go('#/');
}

// =====================================================================
// BILDSCHIRM 2: PROJEKT ANLEGEN / BEARBEITEN
// =====================================================================
function renderForm(orig) {
  const isNew = !orig;
  const d = orig ? structuredClone(orig) : blankProject();
  const origRefs = new Set(orig ? fileRefs(orig) : []);
  const added = new Set();
  let dirty = false;

  const field = (key, label, ph = '', type = 'text', extra = '') =>
    `<label class="field"><span>${label}</span><input type="${type}" data-f="${key}" value="${esc(d[key])}" placeholder="${esc(ph)}" ${extra} autocomplete="off"></label>`;

  app.innerHTML = `
  <div class="screen">
    <header class="topbar">
      <button class="btn icon-only" data-act="cancel" aria-label="Zurück">${icon('back')}</button>
      <div class="topbar-title"><h1>${isNew ? 'Neues Projekt' : 'Projekt bearbeiten'}</h1></div>
      <button class="btn" data-act="cancel">Abbrechen</button>
      <button class="btn primary" data-act="save">${icon('check')}<span>Speichern</span></button>
    </header>
    <main class="scroll">
      <div class="form-grid">
        <section class="card form-card">
          <h2>Allgemein</h2>
          ${field('name', 'Name *', 'z. B. Pullover für Anna')}
          <div class="field"><span>Status</span>
            <div class="segmented" id="f-status">${Object.keys(STATUS).map((s) => `<button type="button" data-status="${s}" class="${d.status === s ? 'on' : ''}">${STATUS[s]}</button>`).join('')}</div>
          </div>
          ${field('size', 'Größe', 'z. B. 38/40 oder M')}
          <div class="field"><span>Projektfoto (optional)</span>
            <div class="photo-pick">
              <div class="thumb small" id="f-photo">${icon('camera')}</div>
              <button type="button" class="btn" data-act="photo">${icon('photo')}<span>Foto wählen</span></button>
              <button type="button" class="btn danger-text" data-act="photo-del" id="f-photo-del" ${d.photoId ? '' : 'hidden'}>${icon('trash')}<span>Entfernen</span></button>
            </div>
          </div>
        </section>

        <section class="card form-card">
          <h2>Garn & Nadeln</h2>
          ${field('yarn', 'Garn / Modell', 'z. B. Merino 50, Modell 12')}
          <div class="row2">
            ${field('color', 'Farbe / Farbnummer', 'z. B. Beere 0045')}
            ${field('amount', 'Menge', 'z. B. 8 Knäuel à 50 g')}
          </div>
          <div class="row2">
            ${field('needles', 'Nadeln', 'z. B. 3,5 mm Rundnadel')}
            ${field('edge', 'Rand', 'z. B. Kettrand')}
          </div>
          <div class="field"><span>Maschenprobe auf 10 x 10 cm</span>
            <div class="gauge">
              <label><input type="text" inputmode="decimal" data-f="gaugeSts" value="${esc(d.gaugeSts)}" placeholder="22"><span>Maschen</span></label>
              <span class="x">×</span>
              <label><input type="text" inputmode="decimal" data-f="gaugeRows" value="${esc(d.gaugeRows)}" placeholder="30"><span>Reihen</span></label>
            </div>
            <small class="muted">Die Reihen brauchst du, damit die App Reihen und cm ineinander umrechnen kann.</small>
          </div>
        </section>

        <section class="card form-card">
          <h2>Teile</h2>
          <p class="muted">Jedes Teil hat seinen eigenen Zähler und Fahrplan.</p>
          <ul class="part-list" id="f-parts"></ul>
          <div class="add-row">
            <input type="text" id="f-newpart" placeholder="Neues Teil, z. B. Rückenteil" autocomplete="off">
            <button type="button" class="btn" data-act="part-add">${icon('plus')}<span>Hinzufügen</span></button>
          </div>
          <div class="chips">${PART_SUGGESTIONS.map((s) => `<button type="button" class="chip" data-sugg="${esc(s)}">+ ${esc(s)}</button>`).join('')}</div>
        </section>

        <section class="card form-card">
          <h2>Anleitungen</h2>
          <div id="f-instr"></div>
        </section>

        <section class="card form-card full">
          <h2>Notizen</h2>
          <textarea data-f="notes" rows="5" placeholder="Alles, was du dir merken willst">${esc(d.notes)}</textarea>
        </section>
      </div>
    </main>
  </div>`;

  const showPhoto = async () => {
    const el = app.querySelector('#f-photo');
    const url = d.photoId ? await fileUrl(d.photoId) : null;
    el.innerHTML = url ? `<img src="${url}" alt="">` : icon('camera');
    app.querySelector('#f-photo-del').hidden = !d.photoId;
  };
  const renderParts = () => {
    app.querySelector('#f-parts').innerHTML = d.parts.length ? d.parts.map((x, i) => `
      <li>
        <input type="text" value="${esc(x.name)}" data-pname="${x.id}" aria-label="Name des Teils">
        <button type="button" class="icon-btn" data-pmove="${x.id}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Nach oben">${icon('up')}</button>
        <button type="button" class="icon-btn" data-pmove="${x.id}" data-dir="1" ${i === d.parts.length - 1 ? 'disabled' : ''} aria-label="Nach unten">${icon('down')}</button>
        <button type="button" class="icon-btn danger-text" data-pdel="${x.id}" aria-label="Teil löschen">${icon('trash')}</button>
      </li>`).join('') : '<li class="muted">Noch keine Teile. Wenn du keine anlegst, gibt es ein Teil „Teil 1“.</li>';
  };
  const renderInstr = () => { app.querySelector('#f-instr').innerHTML = instrListHtml(d, false); };
  showPhoto(); renderParts(); renderInstr();

  const addPart = (name) => {
    name = name.trim();
    if (!name) return;
    d.parts.push(newPart(name));
    dirty = true;
    renderParts();
  };

  app.oninput = (e) => {
    const f = e.target.dataset.f;
    if (f) { d[f] = e.target.value; dirty = true; }
    const pn = e.target.dataset.pname;
    if (pn) { const x = d.parts.find((y) => y.id === pn); if (x) { x.name = e.target.value; dirty = true; } }
  };
  app.querySelector('#f-newpart').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addPart(e.target.value); e.target.value = ''; }
  });

  const finishCancel = async () => {
    for (const fid of added) { if (!origRefs.has(fid)) await deleteFile(fid); }
    go(S.returnTo || '#/');
  };

  app.onclick = async (e) => {
    const t = e.target;
    const st = t.closest('[data-status]');
    if (st) {
      d.status = st.dataset.status; dirty = true;
      app.querySelectorAll('#f-status button').forEach((b) => b.classList.toggle('on', b === st));
      return;
    }
    const sg = t.closest('[data-sugg]');
    if (sg) return addPart(sg.dataset.sugg);
    const pm = t.closest('[data-pmove]');
    if (pm) {
      const i = d.parts.findIndex((x) => x.id === pm.dataset.pmove);
      const j = i + Number(pm.dataset.dir);
      if (j >= 0 && j < d.parts.length) { [d.parts[i], d.parts[j]] = [d.parts[j], d.parts[i]]; dirty = true; renderParts(); }
      return;
    }
    const pd = t.closest('[data-pdel]');
    if (pd) {
      const x = d.parts.find((y) => y.id === pd.dataset.pdel);
      const hasData = x.rows || x.cm || x.steps.length || (x.log && x.log.length);
      if (hasData && !(await confirmBox('Teil löschen?', `„${esc(x.name)}“ hat schon einen Zählerstand, Schritte oder ein Protokoll. Wirklich löschen?`, 'Löschen', true))) return;
      d.parts = d.parts.filter((y) => y !== x);
      dirty = true;
      return renderParts();
    }
    const ia = t.closest('[data-iadd]');
    if (ia) {
      const ids = await addInstruction(d, ia.dataset.iadd);
      ids.forEach((id) => added.add(id));
      if (ids.length || ia.dataset.iadd === 'text') dirty = true;
      return renderInstr();
    }
    const ie = t.closest('[data-iedit]');
    if (ie) { if (await editInstruction(d, ie.dataset.iedit)) { dirty = true; renderInstr(); } return; }
    const idl = t.closest('[data-idel]');
    if (idl) {
      const ins = d.instructions.find((i) => i.id === idl.dataset.idel);
      if (await confirmBox('Anleitung entfernen?', `„${esc(ins.title)}“ wird aus dem Projekt entfernt.`, 'Entfernen', true)) {
        d.instructions = d.instructions.filter((i) => i !== ins);
        dirty = true;
        renderInstr();
      }
      return;
    }
    const act = t.closest('[data-act]');
    if (!act) return;
    switch (act.dataset.act) {
      case 'part-add': {
        const inp = app.querySelector('#f-newpart');
        addPart(inp.value); inp.value = '';
        break;
      }
      case 'photo': {
        const files = await pickFiles('pick-photo-single');
        if (!files[0]) return;
        const id = await storeFile(await shrinkImage(files[0]), files[0].name);
        added.add(id);
        d.photoId = id; dirty = true;
        showPhoto();
        break;
      }
      case 'photo-del': d.photoId = null; dirty = true; showPhoto(); break;
      case 'cancel':
        if (dirty && !(await confirmBox('Änderungen verwerfen?', 'Deine Änderungen an diesem Projekt werden nicht gespeichert.', 'Verwerfen', true))) return;
        finishCancel();
        break;
      case 'save': {
        d.name = d.name.trim();
        if (!d.name) {
          toast('Bitte gib dem Projekt einen Namen.');
          app.querySelector('[data-f="name"]').focus();
          return;
        }
        d.parts.forEach((x) => { x.name = x.name.trim() || 'Ohne Namen'; });
        if (!d.parts.length) d.parts.push(newPart('Teil 1'));
        if (!d.parts.find((x) => x.id === d.currentPartId)) d.currentPartId = d.parts[0].id;
        const keep = new Set(fileRefs(d));
        for (const fid of new Set([...origRefs, ...added])) {
          if (!keep.has(fid)) { forgetPdf(fid); await deleteFile(fid); }
        }
        await save(d);
        const i = S.projects.findIndex((x) => x.id === d.id);
        if (i >= 0) S.projects[i] = d; else S.projects.push(d);
        S.filter = d.status;
        toast('Gespeichert');
        go(isNew ? `#/projekt/${d.id}` : (S.returnTo || '#/'));
        break;
      }
      default:
    }
  };
}

// ---------- Anleitungen (gemeinsam) ----------
function instrListHtml(p, openable) {
  const items = p.instructions.length ? `<ul class="instr-list">${p.instructions.map((i) => `
    <li>
      ${openable
        ? `<button class="instr-main" data-iopen="${i.id}">${icon(TYPE_ICON[i.type])}<span><strong>${esc(i.title)}</strong><small>${TYPE_LABEL[i.type]} · zum Anzeigen tippen</small></span></button>`
        : `<div class="instr-main">${icon(TYPE_ICON[i.type])}<span><strong>${esc(i.title)}</strong><small>${TYPE_LABEL[i.type]}</small></span></div>`}
      <button type="button" class="icon-btn" data-iedit="${i.id}" aria-label="Bearbeiten">${icon('edit')}</button>
      <button type="button" class="icon-btn danger-text" data-idel="${i.id}" aria-label="Entfernen">${icon('trash')}</button>
    </li>`).join('')}</ul>` : '<p class="muted">Noch keine Anleitung. Füge eine PDF, Fotos oder einen Text hinzu.</p>';
  return `${items}
    <div class="btn-row">
      <button type="button" class="btn" data-iadd="pdf">${icon('plus')}<span>PDF</span></button>
      <button type="button" class="btn" data-iadd="photo">${icon('plus')}<span>Foto</span></button>
      <button type="button" class="btn" data-iadd="text">${icon('plus')}<span>Text</span></button>
    </div>`;
}

// Fügt Anleitungen hinzu, gibt die neu gespeicherten Datei-IDs zurück
async function addInstruction(p, type) {
  const ids = [];
  if (type === 'pdf') {
    const files = await pickFiles('pick-pdf');
    for (const f of files) {
      if (!/pdf/i.test(f.type) && !/\.pdf$/i.test(f.name)) { toast(`„${f.name}“ ist keine PDF-Datei.`); continue; }
      const id = await storeFile(f);
      ids.push(id);
      const ins = { id: uid(), type: 'pdf', title: f.name.replace(/\.pdf$/i, '') || 'Anleitung', fileId: id, page: 1, zoom: 1, markers: {} };
      p.instructions.push(ins);
      p.view = p.view || { sel: {} };
      p.view.tab = 'pdf';
      p.view.sel = { ...(p.view.sel || {}), pdf: ins.id };
    }
  } else if (type === 'photo') {
    const files = await pickFiles('pick-photo');
    let n = p.instructions.filter((i) => i.type === 'photo').length;
    for (const f of files) {
      if (!/^image\//.test(f.type) && !/\.(jpe?g|png|heic|webp|gif)$/i.test(f.name)) { toast(`„${f.name}“ ist kein Foto.`); continue; }
      const id = await storeFile(f);
      ids.push(id);
      n += 1;
      const ins = { id: uid(), type: 'photo', title: `Foto ${n}`, fileId: id, zoom: 1, marker: 0.02 };
      p.instructions.push(ins);
      p.view = p.view || { sel: {} };
      p.view.tab = 'photo';
      p.view.sel = { ...(p.view.sel || {}), photo: ins.id };
    }
  } else if (type === 'text') {
    const r = await textDialog('Text-Anleitung hinzufügen', '', '');
    if (r) {
      const ins = { id: uid(), type: 'text', title: r.title, text: r.text, zoom: 1, marker: 0.02 };
      p.instructions.push(ins);
      p.view = p.view || { sel: {} };
      p.view.tab = 'text';
      p.view.sel = { ...(p.view.sel || {}), text: ins.id };
    }
  }
  if (ids.length) toast(ids.length === 1 ? 'Hinzugefügt' : `${ids.length} hinzugefügt`);
  return ids;
}

function textDialog(title, t, text) {
  return modal({
    title,
    wide: true,
    body: `<label class="field"><span>Titel</span><input type="text" id="td-title" value="${esc(t)}" placeholder="z. B. Muster Rückenteil"></label>
      <label class="field"><span>Text</span><textarea id="td-text" rows="12" placeholder="Anleitung hier eintippen oder einfügen">${esc(text)}</textarea></label>`,
    actions: [
      { label: 'Abbrechen', value: null },
      {
        label: 'Speichern', kind: 'primary',
        handler: (el) => {
          const tt = el.querySelector('#td-title').value.trim() || 'Text';
          const tx = el.querySelector('#td-text').value;
          if (!tx.trim()) { toast('Bitte gib einen Text ein.'); return false; }
          return { title: tt, text: tx };
        },
      },
    ],
  });
}

async function editInstruction(p, id) {
  const ins = p.instructions.find((i) => i.id === id);
  if (!ins) return false;
  if (ins.type === 'text') {
    const r = await textDialog('Text bearbeiten', ins.title, ins.text);
    if (!r) return false;
    ins.title = r.title; ins.text = r.text;
    return true;
  }
  const n = await promptBox('Anleitung umbenennen', 'Titel', ins.title);
  if (!n) return false;
  ins.title = n;
  return true;
}

// =====================================================================
// STRICKEN & FAHRPLAN: gemeinsamer Rahmen
// =====================================================================
function ensurePart(p) {
  if (!p.parts.length) { p.parts.push(newPart('Teil 1')); save(p); }
  if (!p.parts.find((x) => x.id === p.currentPartId)) p.currentPartId = p.parts[0].id;
  return currentPart(p);
}

function knitTopbar(p, part, mode) {
  return `<header class="topbar">
    <button class="btn icon-only" data-act="home" aria-label="Zurück zu den Projekten">${icon('back')}</button>
    <div class="topbar-title"><h1>${esc(p.name)}</h1><div class="sub">Aktuelles Teil: <strong id="tb-part">${esc(part.name)}</strong></div></div>
    <div class="segmented top-switch">
      <button data-act="to-knit" class="${mode === 'knit' ? 'on' : ''}">Stricken</button>
      <button data-act="to-plan" class="${mode === 'plan' ? 'on' : ''}">Fahrplan & Notizen</button>
    </div>
    <button class="btn" data-act="switch-part">${icon('layers')}<span>Teil wechseln</span></button>
  </header>`;
}

async function switchPartDialog(p, onDone) {
  const r = await modal({
    title: 'Teil wechseln',
    body: `<div class="stack">${p.parts.map((x) => `
      <button class="btn big part-choice ${x.id === p.currentPartId ? 'on' : ''}" data-pick="${x.id}">
        <span class="pc-name">${esc(x.name)}</span><span class="pc-pos">${posLabel(p, x)}</span>
      </button>`).join('')}
      <button class="btn big" data-pick="__new">${icon('plus')}<span>Neues Teil anlegen</span></button></div>`,
    onMount: (el, close) => el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pick]');
      if (b) close(b.dataset.pick);
    }),
  });
  if (!r) return;
  if (r === '__new') {
    const name = await promptBox('Neues Teil', 'Name des Teils', '', 'Anlegen');
    if (!name) return;
    const x = newPart(name);
    p.parts.push(x);
    p.currentPartId = x.id;
  } else p.currentPartId = r;
  await save(p);
  onDone();
}

function commonTopActions(p, act, rerender) {
  switch (act) {
    case 'home': go('#/'); return true;
    case 'to-knit': go(`#/projekt/${p.id}`); return true;
    case 'to-plan': go(`#/projekt/${p.id}/fahrplan`); return true;
    case 'switch-part': switchPartDialog(p, rerender); return true;
    default: return false;
  }
}

// =====================================================================
// BILDSCHIRM 3: STRICKEN
// =====================================================================
function renderKnit(p) {
  let part = ensurePart(p);
  keepAwake(true);
  if (p.status === 'geplant' && (part.rows || part.cm)) p.status = 'aktiv';

  app.innerHTML = `
  <div class="screen knit-screen">
    ${knitTopbar(p, part, 'knit')}
    <div class="knit-layout">
      <section class="pane instr-pane" id="instr-pane"></section>
      <section class="pane counter-pane" id="counter-pane"></section>
    </div>
  </div>`;

  const viewer = new Viewer(app.querySelector('#instr-pane'), p, {
    save: () => save(p),
    add: async (type) => { await addInstruction(p, type); await save(p); },
    takeText: async (txt) => {
      const cp0 = currentPart(p);
      const st = { id: uid(), ...stepFromText(txt), done: false, reminder: null };
      if (await stepDialog(p, cp0, st, true)) {
        cp0.steps.push(st);
        await save(p);
        toast(`Schritt für „${cp0.name}“ übernommen`);
        renderCounter();
      }
    },
  });

  const cp = app.querySelector('#counter-pane');
  const reachedKey = (r) => (r && r.reached ? `${r.step.id}:${r.occurrence || 0}` : null);
  let lastKey = reachedKey(nextReminder(p, part));
  let showAllDone = false; // im Fahrplan auch alle früheren erledigten Schritte zeigen
  // Anleitung oben an der Stelle des Schritts öffnen
  const showInPdf = async (s) => {
    const ins = s.src && p.instructions.find((x) => x.id === s.src.ins);
    if (!ins) return;
    p.view = p.view || { sel: {} }; p.view.sel = p.view.sel || {};
    p.view.tab = ins.type || 'pdf'; p.view.sel[p.view.tab] = ins.id;
    if (s.src.page) ins.page = s.src.page;
    await save(p);
    route();
  };

  const tallyBtn = () => {
    const t = tallyOf(part);
    const n = tallyTotal(t);
    return `<button class="btn big tally-btn" data-c="tally">${icon('tally')}<span>Maschen zählen${n ? ` · ${n} M` : ''}</span></button>`;
  };

  const renderCounter = () => {
    part = currentPart(p);
    app.querySelector('#tb-part').textContent = part.name;
    const rows = part.rows || 0;
    const cmMode = part.mode === 'cm';
    const rem = nextReminder(p, part);
    const steps = part.steps;
    const curStep = curStepOf(part);
    const rpc = rowsPerCm(p);

    let counter;
    if (!cmMode) {
      const cm = cmFromRows(p, rows);
      const nextRow = rows + 1;
      counter = `
        <div class="count-block">
          <div class="count-label">${part.rounds ? 'Runden' : 'Reihen'} gestrickt</div>
          <div class="big-number">${rows}</div>
          <div class="count-info">
            ${part.rounds ? `<span class="pill">Als Nächstes: Runde ${nextRow}</span>`
              : `<span class="pill ${nextRow % 2 ? 'hin' : 'rueck'}">Als Nächstes: ${nextRow % 2 ? 'Hinreihe' : 'Rückreihe'}</span>`}
            <span class="muted">${cm !== null ? `≈ ${fmt(cm)} cm` : 'cm: Maschenprobe fehlt'}</span>
          </div>
        </div>
        <button class="btn-huge" data-c="plus">${icon('plus')}<span>1 ${part.rounds ? 'Runde' : 'Reihe'}</span></button>
        <div class="btn-row two">
          <button class="btn" data-c="minus">${icon('minus')}<span>1 ${part.rounds ? 'Runde' : 'Reihe'}</span></button>
          <button class="btn" data-c="reset">${icon('reset')}<span>Auf 0 setzen</span></button>
        </div>
        <button class="btn big log-btn" data-c="log-add">${icon('clip')}<span>Notieren</span></button>
        ${tallyBtn()}`;
    } else {
      const r2 = rowsFromCm(p, part.cm || 0);
      counter = `
        <div class="count-block">
          <div class="count-label">Gemessen</div>
          <div class="big-number cm"><input type="text" inputmode="decimal" id="cm-input" value="${fmt(part.cm || 0)}" aria-label="Gemessene cm"><span>cm</span></div>
          <div class="count-info"><span class="muted">${r2 !== null ? `≈ ${rowWord(part)} ${r2}` : `${rowWord(part, true)}: Maschenprobe fehlt`} · Zahl antippen zum Eintippen</span></div>
        </div>
        <div class="btn-row two">
          <button class="btn big" data-c="cm-minus">${icon('minus')}<span>0,5 cm</span></button>
          <button class="btn primary big" data-c="cm-plus">${icon('plus')}<span>0,5 cm</span></button>
        </div>
        <div class="btn-row"><button class="btn" data-c="reset">${icon('reset')}<span>Auf 0 setzen</span></button></div>
        <button class="btn big log-btn" data-c="log-add">${icon('clip')}<span>Notieren</span></button>
        ${tallyBtn()}`;
    }

    const log = sortedLog(p, part);
    // Nach „beide Seiten getrennt beenden“ stimmt die mitgezählte Maschenzahl (fürs ganze Teil) nicht mehr
    const split = !!(curStep && isSideStep(part, curStep));
    const sc = split ? null : stitchCount(part);
    const show = part.show || {};
    const showLog = !!show.log;
    const hints = logHints(p, part);
    const ex = expectedStitches(p, part);
    if (sc !== null && ex.after !== null) {
      const d = sc - ex.after;
      hints.push({ ok: d === 0, txt: `Laut Anleitung nach Schritt ${ex.nr}: ${ex.after} M · ${d === 0 ? 'stimmt ✓' : d > 0 ? `noch ${d} M weniger` : `noch ${-d} M mehr`}` });
    }
    const logCard = `
      <div class="card log-card">
        <div class="rem-head">${icon('clip')}<span>Protokoll</span>
          ${sc !== null ? `<button class="stitch-pill" data-c="stitches" aria-label="Maschenzahl ändern">${sc} M</button>` : ''}
          <button class="btn small hide-btn" data-c="hide-log">Ausblenden</button></div>
        ${hints.map((h) => `<div class="log-hint ${h.due ? 'due' : ''} ${h.ok ? 'ok' : ''}">${h.txt}</div>`).join('')}
        ${log.length ? `<ul class="log-list">${log.slice(0, 4).map((e) => logItemHtml(p, part, e)).join('')}</ul>`
          : '<p class="muted log-empty">Noch keine Einträge. Tippe auf „Notieren“, wenn du ab- oder zunimmst.</p>'}
        <div class="log-foot">
          ${log.length > 4 ? `<button class="btn small" data-c="log-all">${icon('list')}<span>Alle ${log.length} Einträge</span></button>` : ''}
          ${sc === null && !split ? `<button class="btn small" data-c="stitches">${icon('plus')}<span>${ex.before !== null ? `Maschenzahl mitzählen (${ex.before} M)` : 'Maschenzahl mitzählen'}</span></button>` : ''}
        </div>
      </div>`;

    const rp = part.repeat || { name: 'Wiederholung', current: 0, total: 0 };
    const showRep = show.rep ?? !!(rp.current || rp.total);
    const repeat = `
      <div class="card repeat-card">
        <div class="repeat-head"><button class="repeat-name" data-c="rep-edit">${icon('repeat')}<span>${esc(rp.name)}</span>${icon('edit', 'faint')}</button>
        <button class="btn small hide-btn" data-c="hide-rep">Ausblenden</button></div>
        <div class="repeat-row">
          <button class="btn round-btn" data-c="rep-minus" aria-label="Eins zurück">${icon('minus')}</button>
          <div class="repeat-val"><strong>${rp.current}</strong>${rp.total ? `<span> von ${rp.total}</span>` : ''}</div>
          <button class="btn round-btn primary" data-c="rep-plus" aria-label="Eins weiter">${icon('plus')}</button>
        </div>
        ${rp.total && rp.current >= rp.total ? '<div class="repeat-done">Geschafft! Alle Wiederholungen erledigt.</div>' : ''}
      </div>`;

    // Erinnerung zum aktuellen Schritt steht direkt im Fahrplan; eigene Karte nur, wenn es so weit ist
    // oder sie zu einem anderen Schritt gehört
    let remCard = '';
    if (rem && rem.reached && rem.step !== curStep) {
      const unitWord = rem.unit === 'cm' ? 'cm' : rowWord(part, true);
      const remaining = rem.unit === 'cm' ? `${fmt(rem.remaining)} cm` : `${Math.round(rem.remaining)} ${rem.remaining === 1 ? rowWord(part) : unitWord}`;
      const occ = rem.occurrence ? `<span class="pill">${rem.occurrence}. von ${rem.total}</span>` : '';
      remCard = rem.reached ? `
        <div class="card reminder-card reached">
          <div class="rem-head">${icon('bell')}<span>Jetzt ist es so weit!</span>${occ}</div>
          <div class="rem-title">${esc(rem.step.title)}</div>
          ${rem.step.desc ? `<p class="rem-desc">${esc(rem.step.desc)}</p>` : ''}
          <div class="rem-sub">${reminderLabel(p, rem.step.reminder)}</div>
          <button class="btn light" data-c="step-done" data-step="${rem.step.id}">${icon('check')}<span>Schritt erledigt</span></button>
        </div>` : `
        <div class="card reminder-card">
          <div class="rem-head">${icon('bell')}<span>Nächste Erinnerung</span>${occ}</div>
          <div class="rem-title">${esc(rem.step.title)}</div>
          <div class="rem-remaining">Noch ${remaining}</div>
          <div class="rem-sub">${reminderLabel(p, rem.step.reminder)}</div>
        </div>`;
    } else if (!rem && !rpc && steps.some((s) => !s.done && s.reminder)) {
      remCard = `<div class="card reminder-card empty">
        <div class="rem-head">${icon('bell')}<span>Erinnerungen</span></div>
        <p class="muted">Für die Umrechnung zwischen cm und Reihen fehlt die Maschenprobe (Reihen auf 10 cm).</p>
      </div>`;
    }

    cp.innerHTML = `
      <div class="counter-top">
        <div class="segmented small mode-switch">
          <button data-c="mode-rows" class="${!cmMode ? 'on' : ''}">${part.rounds ? 'Runden' : 'Reihen'} zählen</button>
          <button data-c="mode-cm" class="${cmMode ? 'on' : ''}">Nach cm</button>
        </div>
        <button class="chip ${part.rounds ? 'on' : ''}" data-c="rounds" aria-pressed="${part.rounds}">In Runden</button>
      </div>
      <div class="counter-grid">
        <div class="counter-col"><div class="counter-main">${counter}</div>${otherHeightAlarm(p, part)}${knitPlanHtml(p, part, rem, showAllDone)}${showLog ? logCard : ''}</div>
        <div class="counter-side">${remCard}${showRep ? repeat : ''}
          ${!showLog || !showRep ? `<div class="more-tools">
            ${!showLog ? `<button class="btn small" data-c="show-log">${icon('clip')}<span>Protokoll${log.length ? ` (${log.length})` : ''}</span></button>` : ''}
            ${!showRep ? `<button class="btn small" data-c="show-rep">${icon('repeat')}<span>Wiederholungszähler</span></button>` : ''}
          </div>` : ''}</div>
      </div>`;

    const inp = cp.querySelector('#cm-input');
    if (inp) {
      inp.addEventListener('focus', () => inp.select());
      inp.addEventListener('change', () => {
        const v = num(inp.value);
        if (v === null || v < 0) { inp.value = fmt(part.cm || 0); return; }
        part.cm = Math.round(v * 10) / 10;
        changed();
      });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
    }
  };

  const heightKey = () => { const h = heightState(p, part); return h && ['near', 'now', 'missed'].includes(h.kind) && !heightReached(p, part, h) ? `${h.kind}:${h.place.step.id}` : null; };
  let lastHeight = heightKey();
  const changed = () => {
    if (p.status === 'geplant') p.status = 'aktiv';
    save(p);
    const rem = nextReminder(p, part);
    const k = reachedKey(rem);
    const hk = heightKey();
    if ((k && k !== lastKey) || (hk && hk !== lastHeight)) chime();
    lastKey = k;
    lastHeight = hk;
    renderCounter();
  };

  cp.onclick = async (e) => {
    const lg = e.target.closest('[data-log]');
    if (lg) { if (await editLogEntry(p, part, lg.dataset.log)) renderCounter(); return; }
    const b = e.target.closest('[data-c]');
    if (!b) return;
    switch (b.dataset.c) {
      case 'plus': part.rows = (part.rows || 0) + 1; changed(); break;
      case 'minus': if ((part.rows || 0) > 0) { part.rows -= 1; changed(); } break;
      case 'cm-plus': part.cm = Math.round(((part.cm || 0) + 0.5) * 10) / 10; changed(); break;
      case 'cm-minus': part.cm = Math.max(0, Math.round(((part.cm || 0) - 0.5) * 10) / 10); changed(); break;
      case 'reset':
        if (await confirmBox('Auf 0 setzen?', `Der Zähler für „${esc(part.name)}“ wird auf 0 gesetzt.`, 'Auf 0 setzen', true)) {
          if (part.mode === 'cm') part.cm = 0; else part.rows = 0;
          changed();
        }
        break;
      case 'mode-rows': part.mode = 'rows'; lastKey = reachedKey(nextReminder(p, part)); save(p); renderCounter(); break;
      case 'mode-cm': part.mode = 'cm'; lastKey = reachedKey(nextReminder(p, part)); save(p); renderCounter(); break;
      case 'rounds': part.rounds = !part.rounds; save(p); renderCounter(); break;
      case 'rep-plus': part.repeat.current += 1; save(p); renderCounter(); break;
      case 'rep-minus': part.repeat.current = Math.max(0, part.repeat.current - 1); save(p); renderCounter(); break;
      case 'rep-edit': await repeatDialog(p, part); renderCounter(); break;
      case 'show-log': case 'hide-log': case 'show-rep': case 'hide-rep': {
        const [act, what] = b.dataset.c.split('-');
        part.show = { ...(part.show || {}), [what]: act === 'show' };
        save(p); renderCounter();
        break;
      }
      case 'log-add': if (await addLogEntry(p, part)) renderCounter(); break;
      case 'tally': await tallyDialog(p, part, () => {}); renderCounter(); break;
      case 'measure': if (await measureDialog(p, part)) changed(); break;
      case 'hc-done': {
        const s = part.steps.find((x) => x.id === b.dataset.step);
        if (s) { toast(setStepDone(part, s, true)); await save(p); lastHeight = heightKey(); renderCounter(); }
        break;
      }
      case 'shape-log': {
        const st = shapingState(p, part);
        const msg = st && st.next >= 0 ? await shapeMark(p, part, st.next) : null;
        if (msg) { toast(msg); renderCounter(); }
        break;
      }
      case 'side': await toggleSide(p, part, b.dataset.side); renderCounter(); break;
      case 'shape-all': shapeAllDialog(p, part, false, renderCounter); break;
      case 'shape-on': { const st = curStepOf(part); if (st) { st.shapeOff = false; save(p); renderCounter(); } break; }
      case 'shape-size': p.patternSize = +b.dataset.size; save(p); toast(`${p.patternSize + 1}. Größe gewählt. Gilt für alle Schritte dieses Projekts.`); renderCounter(); break;
      case 'log-all': go(`#/projekt/${p.id}/fahrplan`); break;
      case 'kp-more': showAllDone = !showAllDone; renderCounter(); break;
      case 'kp-fix': {
        const s = part.steps.find((x) => x.id === b.dataset.step);
        if (s && (await fixTextDialog(p, s))) { await save(p); toast('Korrigiert · die App rechnet jetzt mit deinem Text'); renderCounter(); }
        break;
      }
      case 'kp-copy': {
        const s = part.steps.find((x) => x.id === b.dataset.step);
        const n = s ? copyRefSteps(p, part, s) : 0;
        if (n) { await save(p); toast(`${n} Schritte übernommen`); renderCounter(); }
        break;
      }
      case 'kp-restore': {
        const s = part.steps.find((x) => x.id === b.dataset.step);
        if (s && s.src && s.src.orig) {
          const t = s.src.orig;
          s.src = { ...s.src, raw: t, fixed: false, orig: null };
          s.title = stepFromText(t).title || t;
          s.desc = t;
          s.shapeOk = null;
          await save(p); toast('Alter Text wiederhergestellt'); renderCounter();
        }
        break;
      }
      case 'kp-pdf': { const s = part.steps.find((x) => x.id === b.dataset.step); if (s) await showInPdf(s); break; }
      case 'kp-view': {
        const s = part.steps.find((x) => x.id === b.dataset.step);
        if (!s) break;
        const r = await stepViewDialog(p, part, s);
        if (r === 'toggle') { toast(setStepDone(part, s, !doneNow(part, s))); save(p); lastKey = reachedKey(nextReminder(p, part)); lastHeight = heightKey(); renderCounter(); }
        else if (r === 'edit') {
          const res = await stepDialog(p, part, s);
          if (res === 'delete') part.steps = part.steps.filter((x) => x !== s);
          if (res) { save(p); renderCounter(); }
        } else if (r === 'ablauf') { const t = cp.querySelector('.shape-card'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
        else if (r === 'pdf') await showInPdf(s);
        else if (r === 'fix' && (await fixTextDialog(p, s))) { await save(p); toast(`Schritt ${part.steps.indexOf(s) + 1} korrigiert · die App rechnet jetzt mit deinem Text`); renderCounter(); }
        break;
      }
      case 'stitches': if (await stitchDialog(p, part)) renderCounter(); break;
      case 'step-done': {
        const s = part.steps.find((x) => x.id === b.dataset.step);
        if (s) { toast(setStepDone(part, s, true)); save(p); lastKey = reachedKey(nextReminder(p, part)); lastHeight = heightKey(); renderCounter(); }
        break;
      }
      default:
    }
  };

  app.onclick = (e) => {
    const a = e.target.closest('.topbar [data-act]');
    if (a) commonTopActions(p, a.dataset.act, () => { part = currentPart(p); lastKey = reachedKey(nextReminder(p, part)); renderCounter(); });
  };

  renderCounter();
  if (S.scrollTo) {
    const target = cp.querySelector(S.scrollTo) || cp.querySelector('.counter-main');
    S.scrollTo = null;
    if (target) setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
  }
  // Anleitungsbereich passend zur tatsächlichen Höhe der Kopfzeile (damit die Leiste unten sichtbar bleibt)
  const fitPane = () => {
    const tb = app.querySelector('.knit-screen .topbar');
    if (tb) document.documentElement.style.setProperty('--top-h', `${tb.offsetHeight}px`);
  };
  fitPane();
  window.addEventListener('resize', fitPane);
  window.addEventListener('orientationchange', fitPane);
  S.cleanup = () => { viewer.destroy(); cp.onclick = null; window.removeEventListener('resize', fitPane); window.removeEventListener('orientationchange', fitPane); };
}

async function repeatDialog(p, part) {
  const rp = part.repeat;
  await modal({
    title: 'Wiederholungs-Zähler',
    body: `<label class="field"><span>Name</span><input type="text" id="rd-name" value="${esc(rp.name)}" placeholder="z. B. Abnahmen Armausschnitt"></label>
      <div class="row2">
        <label class="field"><span>Stand</span><input type="text" inputmode="numeric" id="rd-cur" value="${rp.current}"></label>
        <label class="field"><span>Wie oft insgesamt? (0 = ohne Ziel)</span><input type="text" inputmode="numeric" id="rd-total" value="${rp.total || 0}"></label>
      </div>`,
    actions: [
      { label: 'Abbrechen', value: null },
      {
        label: 'Speichern', kind: 'primary',
        handler: (el) => {
          rp.name = el.querySelector('#rd-name').value.trim() || 'Wiederholung';
          rp.current = Math.max(0, Math.round(num(el.querySelector('#rd-cur').value) || 0));
          rp.total = Math.max(0, Math.round(num(el.querySelector('#rd-total').value) || 0));
          save(p);
          return true;
        },
      },
    ],
  });
}

// =====================================================================
// BILDSCHIRM 4: FAHRPLAN & NOTIZEN
// =====================================================================
function renderPlan(p) {
  let part = ensurePart(p);
  keepAwake(true);
  let sorting = false;

  app.innerHTML = `
  <div class="screen plan-screen">
    ${knitTopbar(p, part, 'plan')}
    <div class="plan-layout">
      <section class="pane scroll" id="plan-left"></section>
      <section class="pane scroll" id="plan-right"></section>
    </div>
  </div>`;
  const left = app.querySelector('#plan-left');
  const right = app.querySelector('#plan-right');

  const renderLeft = () => {
    part = currentPart(p);
    app.querySelector('#tb-part').textContent = part.name;
    const steps = part.steps;
    const done = steps.filter((s) => s.done).length;
    const curStepP = curStepOf(part);
    const curIdx = curStepP ? steps.indexOf(curStepP) : -1;
    const splitAt = splitIndex(part);
    // Höhe jedes Schritts ab Anschlag; Warnung, wenn ein späterer offener Schritt tiefer beginnt
    const allSteps = p.parts.flatMap((x) => x.steps || []);
    const heights = steps.map((s) => stepHeight(p, s, allSteps));
    const orderWarn = {};
    let hi = null;
    steps.forEach((s, i) => {
      const h = heights[i];
      if (doneNow(part, s) || !h || h.total === null) return;
      if (hi && h.total < hi.total) orderWarn[i] = hi;
      if (!hi || h.total > hi.total) hi = { total: h.total, nr: i + 1 };
    });
    left.innerHTML = `
      <div class="chips part-chips">${p.parts.map((x) => `<button class="chip ${x.id === part.id ? 'on' : ''}" data-part="${x.id}">${esc(x.name)}</button>`).join('')}
        <button class="chip" data-a="part-new">${icon('plus')} Teil</button></div>
      ${(() => {
        const cur = curStepOf(part);
        const sub = cur ? `Schritt ${part.steps.indexOf(cur) + 1}: ${esc(placeName(cur, part.steps.indexOf(cur) + 1))}${sideLabel(part, cur)}` : '';
        return `<button class="btn primary big plan-go" data-a="knit-go">${icon('next')}<span>Weiterstricken${sub ? `<small>${sub}</small>` : ''}</span></button>`;
      })()}
      <div class="plan-head">
        <h2>Fahrplan · ${esc(part.name)}</h2>
        <span class="pill">${done}/${steps.length}</span>
        ${steps.length > 1 ? `<button class="btn small ${sorting ? 'primary' : ''}" data-a="sort">${icon('sort')}<span>${sorting ? 'Fertig' : 'Sortieren'}</span></button>` : ''}
      </div>
      ${steps.length ? `<ol class="steps">${steps.map((s, i) => {
        const dn = doneNow(part, s);
        const cls = dn ? 'done' : i === curIdx ? 'current' : 'open';
        const sideChip = splitAt >= 0 && i > splitAt
          ? `<button type="button" class="rem-chip side-chip" data-a="side-pick">${[1, 2].map((k) => `${k === curSide(part) ? '<strong>' : ''}${k}. Seite${s.done || (s.sideDone && s.sideDone[k]) ? ' ✓' : ''}${k === curSide(part) ? '</strong>' : ''}`).join(' · ')}</button>` : '';
        return `<li class="step ${cls}">
          <button class="step-check" data-toggle="${s.id}" aria-label="${dn ? 'Als offen markieren' : 'Als erledigt markieren'}">${dn ? icon('check') : `<span>${i + 1}</span>`}</button>
          <div class="step-main" data-sview="${s.id}">
            ${cls === 'current' ? '<span class="here">Hier bist du</span>' : ''}
            <h3>${esc(s.title)}</h3>
            ${s.desc && s.desc.trim() !== (s.title || '').trim() ? `<p>${esc(s.desc)}</p>` : ''}
            ${s.reminder ? `<span class="rem-chip">${icon('bell')}<span>${reminderLabel(p, s.reminder)}</span></span>` : ''}
            ${sideChip}
            ${stitchChipHtml(p, part, s)}
            ${heightChipHtml(heights[i], s, orderWarn[i])}
            ${cls === 'current' ? shapeChipHtml(p, part) : ''}
          </div>
          ${sorting
            ? `<div class="sort-btns"><button class="icon-btn" data-smove="${s.id}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Nach oben">${icon('up')}</button>
               <button class="icon-btn" data-smove="${s.id}" data-dir="1" ${i === steps.length - 1 ? 'disabled' : ''} aria-label="Nach unten">${icon('down')}</button></div>`
            : `<button class="icon-btn" data-sedit="${s.id}" aria-label="Schritt bearbeiten">${icon('edit')}</button>`}
        </li>`;
      }).join('')}</ol>` : `<div class="empty small">${icon('list', 'big')}<p>Noch keine Schritte für „${esc(part.name)}“. Lege die Schritte aus deiner Anleitung an, zum Beispiel „Bündchen 6 cm“ oder „Abnahmen Armausschnitt“.</p></div>`}
      <div class="plan-add">
        <button class="btn primary big" data-a="step-add">${icon('plus')}<span>Schritt hinzufügen</span></button>
        ${importSources(p).length ? `<button class="btn big" data-a="step-import">${icon('pdf')}<span>Aus Anleitung übernehmen</span></button>` : ''}
      </div>
      ${logSectionHtml()}`;
  };

  const logSectionHtml = () => {
    const log = sortedLog(p, part);
    // Nach „beide Seiten getrennt beenden“ stimmt die mitgezählte Maschenzahl (fürs ganze Teil) nicht mehr
    const curStep = curStepOf(part);
    const split = !!(curStep && isSideStep(part, curStep));
    const sc = split ? null : stitchCount(part);
    const after = runningStitches(p, part);
    return `<section class="log-section">
      <div class="plan-head">
        <h2>Protokoll · ${esc(part.name)}</h2>
        <span class="pill">${log.length}</span>
      </div>
      <div class="stitch-row">
        ${sc !== null
          ? `<span>Start <strong>${part.stitchStart} M</strong> · jetzt <strong class="accent">${sc} M</strong></span><button class="btn small" data-a="stitches">${icon('edit')}<span>Maschenzahl</span></button>`
          : `<span class="muted">Maschenzahl wird nicht mitgezählt.</span><button class="btn small" data-a="stitches">${icon('plus')}<span>Maschenzahl mitzählen</span></button>`}
      </div>
      ${log.length ? `<ul class="log-list full">${log.map((e) => logItemHtml(p, part, e, sc !== null ? after[e.id] : undefined)).join('')}</ul>`
        : `<p class="muted">Noch keine Einträge für „${esc(part.name)}“. Im Bildschirm „Stricken“ tippst du dafür auf „Notieren“.</p>`}
    </section>`;
  };

  const renderRight = () => {
    const g = num(p.gaugeSts) || num(p.gaugeRows) ? `${p.gaugeSts || '?'} M × ${p.gaugeRows || '?'} R auf 10 × 10 cm` : '';
    const rows = [['Garn', p.yarn], ['Farbe', p.color], ['Menge', p.amount], ['Nadeln', p.needles], ['Maschenprobe', g], ['Größe', p.size], ['Rand', p.edge]];
    right.innerHTML = `
      <div class="card">
        <div class="card-head"><h2>${icon('notes')}<span>Notizen</span></h2>
          <button class="btn small" data-a="edit-project">${icon('edit')}<span>Projekt bearbeiten</span></button></div>
        <dl class="details">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v ? esc(v) : '<span class="muted">–</span>'}</dd>`).join('')}</dl>
        <label class="field"><span>Freie Notizen</span><textarea id="plan-notes" rows="6" placeholder="Was du dir merken willst …">${esc(p.notes)}</textarea></label>
        <small class="muted">Wird automatisch gespeichert.</small>
      </div>
      <div class="card">
        <div class="card-head"><h2>${icon('pdf')}<span>Anleitungen</span></h2></div>
        ${instrListHtml(p, true)}
      </div>`;
  };

  // Welche Seite (nach dem Halsausschnitt) gerade gestrickt wird – zum Korrigieren
  const pickSide = async () => {
    const r = await modal({
      title: 'Welche Seite strickst du gerade?',
      body: `<p>Nach dem Halsausschnitt strickst du jede Seite für sich fertig. Die App merkt sich, welche Seite gerade dran ist.</p>
        <div class="stack">${[1, 2].map((k) => `<button class="btn big ${k === curSide(part) ? 'primary' : ''}" data-k="${k}">${k}. Seite${k === curSide(part) ? ' (jetzt)' : ''}</button>`).join('')}</div>`,
      onMount: (el, close) => el.addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) close(+b.dataset.k); }),
    });
    if (r === 1 || r === 2) { part.side = r; await save(p); toast(`Jetzt: ${r}. Seite`); renderLeft(); }
  };

  let noteTimer;
  app.oninput = (e) => {
    if (e.target.id === 'plan-notes') {
      p.notes = e.target.value;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => save(p), 400);
    }
  };

  app.onclick = async (e) => {
    const t = e.target;
    const top = t.closest('.topbar [data-act]');
    if (top) { commonTopActions(p, top.dataset.act, () => { renderLeft(); }); return; }
    const pt = t.closest('[data-part]');
    if (pt) { p.currentPartId = pt.dataset.part; save(p); return renderLeft(); }
    const lg = t.closest('[data-log]');
    if (lg) { if (await editLogEntry(p, part, lg.dataset.log)) renderLeft(); return; }
    if (t.closest('[data-a="side-pick"]')) { await pickSide(); return; }
    const tg = t.closest('[data-toggle]');
    if (tg) {
      const s = part.steps.find((x) => x.id === tg.dataset.toggle);
      toast(setStepDone(part, s, !doneNow(part, s))); save(p);
      return renderLeft();
    }
    const sm = t.closest('[data-smove]');
    if (sm) {
      const i = part.steps.findIndex((x) => x.id === sm.dataset.smove);
      const j = i + Number(sm.dataset.dir);
      if (j >= 0 && j < part.steps.length) { [part.steps[i], part.steps[j]] = [part.steps[j], part.steps[i]]; save(p); renderLeft(); }
      return;
    }
    const rmd = t.closest('[data-remind]');
    if (rmd) {
      const s = part.steps.find((x) => x.id === rmd.dataset.remind);
      s.reminder = { type: 'cm', value: +rmd.dataset.cm };
      save(p);
      toast(`Erinnerung bei ${fmt(+rmd.dataset.cm)} cm ab Anschlag angelegt`);
      return renderLeft();
    }
    if (t.closest('[data-shape]')) { shapeAllDialog(p, part, true, renderLeft); return; }
    const editStep = async (s) => {
      const r = await stepDialog(p, part, s);
      if (r === 'delete') part.steps = part.steps.filter((x) => x !== s);
      if (r) { save(p); renderLeft(); }
    };
    const sv = t.closest('[data-sview]');
    if (sv && !sorting) {
      const s = part.steps.find((x) => x.id === sv.dataset.sview);
      const r = await stepViewDialog(p, part, s);
      if (r === 'edit') return editStep(s);
      if (r === 'toggle') {
        toast(setStepDone(part, s, !doneNow(part, s))); save(p);
        return renderLeft();
      }
      if (r === 'ablauf') { S.scrollTo = '.shape-card'; return go(`#/projekt/${p.id}`); }
      if (r === 'pdf') {
        const ins = p.instructions.find((x) => x.id === s.src.ins);
        p.view = p.view || { sel: {} }; p.view.sel = p.view.sel || {};
        p.view.tab = 'pdf'; p.view.sel.pdf = ins.id;
        if (s.src.page) ins.page = s.src.page;
        await save(p);
        return go(`#/projekt/${p.id}`);
      }
      return;
    }
    const se = t.closest('[data-sedit]');
    if (se && !sorting) return editStep(part.steps.find((x) => x.id === se.dataset.sedit));
    const io = t.closest('[data-iopen]');
    if (io) {
      const ins = p.instructions.find((x) => x.id === io.dataset.iopen);
      p.view = p.view || { sel: {} };
      p.view.sel = p.view.sel || {};
      p.view.tab = ins.type; p.view.sel[ins.type] = ins.id;
      await save(p);
      return go(`#/projekt/${p.id}`);
    }
    const ia = t.closest('[data-iadd]');
    if (ia) { await addInstruction(p, ia.dataset.iadd); await save(p); return renderRight(); }
    const ie = t.closest('[data-iedit]');
    if (ie) { if (await editInstruction(p, ie.dataset.iedit)) { await save(p); renderRight(); } return; }
    const idl = t.closest('[data-idel]');
    if (idl) {
      const ins = p.instructions.find((i) => i.id === idl.dataset.idel);
      if (await confirmBox('Anleitung löschen?', `„${esc(ins.title)}“ wird endgültig aus dem Projekt gelöscht.`, 'Löschen', true)) {
        p.instructions = p.instructions.filter((i) => i !== ins);
        if (ins.fileId) { forgetPdf(ins.fileId); await deleteFile(ins.fileId); }
        await save(p);
        renderRight();
      }
      return;
    }
    const a = t.closest('[data-a]');
    if (!a) return;
    switch (a.dataset.a) {
      case 'sort': sorting = !sorting; renderLeft(); break;
      case 'log-add': if (await addLogEntry(p, part)) renderLeft(); break;
      case 'stitches': if (await stitchDialog(p, part)) renderLeft(); break;
      case 'tally': await tallyDialog(p, part); renderLeft(); break;
      case 'knit-go': S.scrollTo = '.kp-current'; go(`#/projekt/${p.id}`); break;
      case 'side-pick': await pickSide(); break;
      case 'step-add': {
        const s = { id: uid(), title: '', desc: '', done: false, reminder: null };
        const r = await stepDialog(p, part, s, true);
        if (r) { part.steps.push(s); save(p); renderLeft(); }
        break;
      }
      case 'step-import': {
        const n = await importDialog(p, part);
        if (n) { await save(p); renderLeft(); toast(n === 1 ? '1 Schritt übernommen' : `${n} Schritte übernommen`); }
        break;
      }
      case 'part-new': {
        const name = await promptBox('Neues Teil', 'Name des Teils', '', 'Anlegen');
        if (name) { const x = newPart(name); p.parts.push(x); p.currentPartId = x.id; save(p); renderLeft(); }
        break;
      }
      case 'edit-project': S.returnTo = `#/projekt/${p.id}/fahrplan`; go(`#/projekt/${p.id}/bearbeiten`); break;
      default:
    }
  };

  renderLeft();
  renderRight();
  S.cleanup = () => { clearTimeout(noteTimer); save(p); };
}

// =====================================================================
// STRICKPROTOKOLL: wann wie viele Maschen ab- oder zugenommen wurden
// =====================================================================
const LOG_KINDS = { ab: 'Abgenommen', zu: 'Zugenommen', kette: 'Abgekettet', sonst: 'Sonstiges' };
const LOG_VERB = { ab: 'abgenommen', zu: 'zugenommen', kette: 'abgekettet' };
const LOG_LAST = { ab: 'Letzte Abnahme', zu: 'Letzte Zunahme', kette: 'Letztes Abketten' };

const logOf = (part) => part.log || (part.log = []);
function stitchCount(part) {
  if (part.stitchStart === null || part.stitchStart === undefined) return null;
  return logOf(part).reduce((a, e) => a + logDelta(e), part.stitchStart);
}
// Position eines Eintrags in Reihen oder cm (umgerechnet, wenn nötig)
function logPos(p, e, unit) {
  if (unit === 'row') return e.row ?? (e.cm != null ? rowsFromCm(p, e.cm) : null);
  return e.cm ?? (e.row != null ? cmFromRows(p, e.row) : null);
}
// Neuester (höchste Reihe) zuerst
function sortedLog(p, part) {
  const k = (e) => logPos(p, e, 'row') ?? -1;
  const c = (e) => logPos(p, e, 'cm') ?? -1;
  return [...logOf(part)].sort((a, b) => (k(b) - k(a)) || (c(b) - c(a)) || ((b.at || 0) - (a.at || 0)));
}
// Laufende Maschenzahl nach jedem Eintrag (id → Zahl)
function runningStitches(p, part) {
  const out = {};
  if (stitchCount(part) === null) return out;
  let n = part.stitchStart;
  [...sortedLog(p, part)].reverse().forEach((e) => { n += logDelta(e); out[e.id] = n; });
  return out;
}
const stitchWord = (n) => `${n} M`;

function logWhat(e) {
  const side = e.both ? 'beidseitig ' : '';
  if (e.kind === 'sonst') return e.count ? `${side}${e.count} M` : '';
  return `${side}${e.count} M ${LOG_VERB[e.kind]}`;
}
function logPosLabel(part, e) {
  const a = [];
  if (e.row != null) a.push(`${rowWord(part)} ${e.row}`);
  if (e.cm != null) a.push(`${fmt(e.cm)} cm`);
  return a.join(' · ') || 'Ohne Reihe';
}

function logItemHtml(p, part, e, after) {
  const what = logWhat(e);
  const d = logDelta(e);
  const main = [what, e.kind === 'sonst' && !what ? (e.note || 'Sonstiges') : ''].filter(Boolean).join('');
  const note = e.note && !(e.kind === 'sonst' && !what) ? e.note : '';
  return `<li><button type="button" class="log-item k-${e.kind}" data-log="${e.id}">
    <span class="log-text"><strong>${esc(logPosLabel(part, e))}</strong> · ${esc(main)}${note ? `<small>${esc(note)}</small>` : ''}</span>
    ${d ? `<span class="log-delta">${d > 0 ? '+' : '−'}${Math.abs(d)} M</span>` : ''}
    ${after !== undefined ? `<span class="log-after">${stitchWord(after)}</span>` : ''}
  </button></li>`;
}

// Hinweise wie „Letzte Abnahme vor 2 Reihen“ und ob die nächste wieder dran ist
function logHints(p, part) {
  const list = sortedLog(p, part);
  const cmMode = part.mode === 'cm';
  const unit = cmMode ? 'cm' : 'row';
  const cur = cmMode ? (part.cm || 0) : (part.rows || 0);
  const kinds = ['ab', 'zu', 'kette'].filter((k) => list.some((e) => e.kind === k));
  // Abketten nur, wenn es der neueste Eintrag ist
  const shown = kinds.filter((k) => k !== 'kette' || (list[0] && list[0].kind === 'kette'));
  const amount = (v) => (cmMode ? `${fmt(v)} cm` : `${v} ${rowWord(part, v !== 1)}`);
  const out = [];
  for (const k of shown) {
    const same = list.filter((e) => e.kind === k && logPos(p, e, unit) !== null);
    if (!same.length) continue;
    const last = logPos(p, same[0], unit);
    const since = cmMode ? Math.round((cur - last) * 10) / 10 : cur - last;
    if (since < 0) continue;
    let txt = since === 0 ? (cmMode ? `${LOG_LAST[k]} bei ${fmt(last)} cm` : `${LOG_LAST[k]} in ${rowWord(part)} ${last}`) : `${LOG_LAST[k]} vor ${amount(since)}`;
    let due = false;
    if (same[1]) {
      const prev = logPos(p, same[1], unit);
      const gap = cmMode ? Math.round((last - prev) * 10) / 10 : last - prev;
      // Abstand 1 Reihe = meist links und rechts nacheinander, kein Rhythmus
      if (cmMode ? gap > 0 : gap > 1) {
        txt += ` · zuletzt alle ${amount(gap)}`;
        if (cmMode) {
          if (since >= gap) { txt += ' · jetzt wieder dran'; due = true; }
          else txt += ` · noch ${fmt(Math.round((gap - since) * 10) / 10)} cm`;
        } else {
          const next = cur + 1;
          const at = last + gap;
          if (next === at) { txt += ` · in der nächsten ${rowWord(part)} (${at}) wieder dran`; due = true; }
          else if (next > at) { txt += ` · wäre in ${rowWord(part)} ${at} dran gewesen`; due = true; }
          else txt += ` · wieder in ${rowWord(part)} ${at}`;
        }
      }
    }
    out.push({ txt, due });
  }
  return out;
}

// Eintrag anlegen/ändern. Gibt true, 'delete' oder null zurück.
function logDialog(p, part, e, isNew = false) {
  let kind = e.kind || 'ab';
  let count = e.count ?? 2;
  let both = !!e.both;
  let cmTouched = !isNew || part.mode === 'cm' || e.cm == null;
  const rows = part.rows || 0;
  const sc = stitchCount(part);
  const base = sc === null ? null : sc - (isNew ? 0 : logDelta(e));
  const rw = rowWord(part);
  return modal({
    title: isNew ? 'Notieren' : 'Eintrag ändern',
    body: `
      <div class="row2">
        <label class="field"><span>${rw}</span><input type="text" inputmode="numeric" id="ld-row" value="${e.row ?? ''}" placeholder="z. B. 14"></label>
        <label class="field"><span>cm (optional)</span><input type="text" inputmode="decimal" id="ld-cm" value="${e.cm != null ? fmt(e.cm) : ''}" placeholder="–"></label>
      </div>
      ${isNew && part.mode !== 'cm' ? `<div class="chips ld-rowpick">
        <button type="button" class="chip" data-row="${rows}">${rw} ${rows} · fertig gestrickt</button>
        <button type="button" class="chip" data-row="${rows + 1}">${rw} ${rows + 1} · strickst du gerade</button></div>` : ''}
      <div class="field"><span>Art</span>
        <div class="ld-kind">${Object.keys(LOG_KINDS).map((k) => `<button type="button" class="btn big" data-kind="${k}">${LOG_KINDS[k]}</button>`).join('')}</div>
      </div>
      <div class="field"><span>Anzahl Maschen</span>
        <div class="ld-count">
          <button type="button" class="btn round-btn" data-n="-1" aria-label="Eine weniger">${icon('minus')}</button>
          <input type="text" inputmode="numeric" id="ld-n" value="${count}" aria-label="Anzahl Maschen">
          <button type="button" class="btn round-btn primary" data-n="1" aria-label="Eine mehr">${icon('plus')}</button>
        </div>
        <div class="ld-quick">${[1, 2, 4, 6, 8].map((n) => `<button type="button" class="btn" data-q="${n}">${n}</button>`).join('')}</div>
      </div>
      <button type="button" class="switch-row" id="ld-both" role="switch">
        <span><strong>Beidseitig</strong><small>am Anfang und am Ende der ${rw} (zählt doppelt)</small></span><span class="switch"></span>
      </button>
      <label class="field"><span>Notiz (optional)</span><input type="text" id="ld-note" value="${esc(e.note || '')}" placeholder="z. B. 2 M re zus. / überzogen" autocomplete="off"></label>
      <div class="sd-preview" id="ld-preview"></div>`,
    actions: [
      ...(isNew ? [] : [{ label: 'Löschen', kind: 'danger-text left', handler: async () => ((await confirmBox('Eintrag löschen?', `„${esc(logPosLabel(part, e))} · ${esc(logWhat(e) || e.note || 'Sonstiges')}“ wird aus dem Protokoll gelöscht.`, 'Löschen', true)) ? 'delete' : false) }]),
      { label: 'Abbrechen', value: null },
      {
        label: 'Speichern', kind: 'primary big',
        handler: (el) => {
          const rv = el.querySelector('#ld-row').value.trim();
          const cv = el.querySelector('#ld-cm').value.trim();
          const row = rv === '' ? null : num(rv);
          const cm = cv === '' ? null : num(cv);
          if (row !== null && !(row >= 0)) { toast(`Bitte gib eine gültige ${rw} ein.`); return false; }
          if (cm !== null && !(cm >= 0)) { toast('Bitte gib gültige cm ein.'); return false; }
          if (row === null && cm === null) { toast(`Bitte gib die ${rw} oder die cm ein.`); return false; }
          const n = Math.max(0, Math.round(num(el.querySelector('#ld-n').value) || 0));
          if (kind !== 'sonst' && n < 1) { toast('Bitte gib an, wie viele Maschen.'); return false; }
          const note = el.querySelector('#ld-note').value.trim();
          if (kind === 'sonst' && !n && !note) { toast('Bitte schreib eine Notiz oder gib Maschen an.'); return false; }
          Object.assign(e, { kind, count: n, both: n ? both : false, note, row: row === null ? null : Math.round(row), cm: cm === null ? null : Math.round(cm * 10) / 10 });
          if (!e.at) e.at = Date.now();
          return true;
        },
      },
    ],
    onMount: (el) => {
      const rowIn = el.querySelector('#ld-row');
      const cmIn = el.querySelector('#ld-cm');
      const nIn = el.querySelector('#ld-n');
      const update = () => {
        el.querySelectorAll('[data-kind]').forEach((b) => b.classList.toggle('on', b.dataset.kind === kind));
        const sw = el.querySelector('#ld-both');
        sw.setAttribute('aria-checked', String(both));
        sw.classList.toggle('on', both);
        count = Math.max(0, Math.round(num(nIn.value) || 0));
        el.querySelectorAll('[data-q]').forEach((b) => b.classList.toggle('on', +b.dataset.q === count));
        el.querySelectorAll('[data-row]').forEach((b) => b.classList.toggle('on', b.dataset.row === rowIn.value.trim()));
        const tmp = { kind, count, both: count ? both : false };
        const d = logDelta(tmp);
        let txt = '';
        if (kind !== 'sonst' && count) {
          txt = `${both ? `${count} M × 2 = ` : ''}${Math.abs(d)} M ${d < 0 ? 'weniger' : 'mehr'}`;
          if (base !== null) txt += ` · danach ${base + d} M`;
        } else if (base !== null && d === 0) txt = `Maschenzahl bleibt bei ${base} M`;
        el.querySelector('#ld-preview').innerHTML = txt ? `${icon('list')}<div>${txt}</div>` : '';
      };
      const syncCm = () => {
        if (cmTouched) return;
        const r = num(rowIn.value);
        const c = r !== null ? cmFromRows(p, r) : null;
        cmIn.value = c !== null ? fmt(c) : '';
      };
      cmIn.addEventListener('input', () => { cmTouched = true; });
      rowIn.addEventListener('input', () => { syncCm(); update(); });
      nIn.addEventListener('input', update);
      nIn.addEventListener('focus', () => nIn.select());
      el.addEventListener('click', (ev) => {
        const t = ev.target;
        const k = t.closest('[data-kind]');
        if (k) { kind = k.dataset.kind; return update(); }
        const n = t.closest('[data-n]');
        if (n) { nIn.value = Math.max(0, count + Number(n.dataset.n)); return update(); }
        const q = t.closest('[data-q]');
        if (q) { nIn.value = q.dataset.q; return update(); }
        if (t.closest('#ld-both')) { both = !both; return update(); }
        const r = t.closest('[data-row]');
        if (r) { rowIn.value = r.dataset.row; syncCm(); update(); }
      });
      update();
    },
  });
}

// Neuen Eintrag mit sinnvollen Vorgaben anlegen (Art, Anzahl, beidseitig wie beim letzten Mal)
async function addLogEntry(p, part) {
  const last = sortedLog(p, part)[0];
  const cmMode = part.mode === 'cm';
  const e = {
    id: uid(),
    kind: last ? last.kind : 'ab',
    count: last && last.count ? last.count : 2,
    both: last ? !!last.both : true,
    note: '',
    row: cmMode ? rowsFromCm(p, part.cm || 0) : (part.rows || 0),
    cm: cmMode ? (part.cm || 0) : (() => { const c = cmFromRows(p, part.rows || 0); return c === null ? null : Math.round(c * 10) / 10; })(),
  };
  if (await logDialog(p, part, e, true)) {
    logOf(part).push(e);
    await save(p);
    toast('Notiert');
    return true;
  }
  return false;
}

async function editLogEntry(p, part, id) {
  const e = logOf(part).find((x) => x.id === id);
  if (!e) return false;
  const r = await logDialog(p, part, e);
  if (r === 'delete') { part.log = logOf(part).filter((x) => x !== e); toast('Eintrag gelöscht'); }
  if (r) { await save(p); return true; }
  return false;
}

// Kompatibel zu früher: Soll vorher/nachher
function stepStitches(p, st) {
  const r = parseShaping(p, st);
  return r && !r.needSize && !r.unsure && r.after !== null ? { after: r.after, before: r.before } : null;
}

// ---------- Seiten nach dem Halsausschnitt ----------
// Nach „die mittleren … M abk. und beide Seiten getrennt beenden“ wird jede Seite für sich
// fertig gestrickt: alle folgenden Schritte erst für die 1. Seite, dann für die 2. Seite.
// Gespeichert: part.side (1|2), je Schritt s.sideDone = { 1: true, 2: true }; s.done erst, wenn beide fertig.
function splitIndex(part) {
  const steps = part.steps || [];
  return steps.findIndex((s) => { const t = stepText(s); return /mittleren\b[^.]*\babk/i.test(t) && /getrennt|beide\s+seiten|jede\s+seite/i.test(t); });
}
function isSideStep(part, s) {
  const k = splitIndex(part);
  return k >= 0 && part.steps.indexOf(s) > k;
}
const curSide = (part) => (part.side === 2 ? 2 : 1);
// Ist der Schritt für die Seite, die gerade dran ist, erledigt?
function doneNow(part, s) {
  if (s.done) return true;
  return isSideStep(part, s) && !!(s.sideDone && s.sideDone[curSide(part)]);
}
function curStepOf(part) {
  return (part.steps || []).find((s) => !doneNow(part, s)) || null;
}
// Abhaken/Wieder öffnen. Bei Seiten-Schritten nur für die aktuelle Seite.
// Ist die 1. Seite ganz fertig, geht es automatisch mit der 2. Seite weiter. Gibt eine Meldung zurück.
function setStepDone(part, s, val) {
  const nr = part.steps.indexOf(s) + 1;
  if (!isSideStep(part, s)) {
    s.done = val;
  } else {
    const side = curSide(part);
    s.sideDone = { ...(s.sideDone || {}), [side]: val };
    s.done = !!(s.sideDone[1] && s.sideDone[2]);
    if (val && side === 1) {
      const rest = part.steps.slice(splitIndex(part) + 1);
      if (rest.every((x) => x.done || (x.sideDone && x.sideDone[1]))) {
        part.side = 2;
        const first = rest.find((x) => !x.done);
        return `Erste Seite fertig ✓ · jetzt die 2. Seite${first ? `, wieder ab Schritt ${part.steps.indexOf(first) + 1}` : ''}`;
      }
    }
  }
  if (!val) return `Schritt ${nr} wieder offen`;
  const nx = curStepOf(part);
  const sideTxt = isSideStep(part, s) ? ` (${curSide(part)}. Seite)` : '';
  return nx ? `Schritt ${nr} erledigt${sideTxt} ✓ · weiter mit Schritt ${part.steps.indexOf(nx) + 1}` : 'Alle Schritte erledigt ✓';
}
const sideLabel = (part, s) => (isSideStep(part, s) ? ` · ${curSide(part)}. Seite` : '');

// Stand des Ablaufs für den aktuellen Schritt eines Teils
function shapingState(p, part) {
  const step = curStepOf(part);
  if (!step) return null;
  if (step.shapeOff) return { step, nr: part.steps.indexOf(step) + 1, off: true };
  const sh = shapingFor(p, part, step);
  if (!sh) return null;
  if (sh.needSize) return { step, nr: part.steps.indexOf(step) + 1, needSize: sh.needSize, sample: sh.sample };
  if (sh.unsure) return { step, nr: part.steps.indexOf(step) + 1, unsure: sh.unsure };
  if (!sh.events.length) return null;
  const idx = part.steps.indexOf(step);
  const chain = stitchChain(p, part.steps, idx);
  // Nach „beide Seiten getrennt beenden“ wird der Ablauf je Seite gestrickt: erst Seite 1, dann Seite 2
  const perSide = isSideStep(part, step);
  const pass = perSide ? curSide(part) : 1;
  // Nur Einträge dieser Seite zählen, die genau zum Ablauf passen (Art, Anzahl, beidseitig)
  const mine = logOf(part).filter((e) => e.stepId === step.id && (e.pass || 1) === pass);
  const fits = (e) => { const ev = sh.events[e.ev]; return ev && e.kind === ev.kind && e.count === ev.count && !!e.both === !!ev.both; };
  const done = mine.filter(fits);
  const stale = mine.length - done.length;
  const doneIdx = new Set(done.map((e) => e.ev));
  const next = sh.events.findIndex((_, i) => !doneIdx.has(i));
  const first = done.filter((e) => e.row != null).sort((a, b) => a.ev - b.ev)[0];
  const anchor = first ? first.row - sh.events[first.ev].row + 1 : (part.rows || 0) + 1;
  // Gegenprobe mit den Schritten davor und einmalige Bestätigung durch die Strickerin
  const chainOk = chain && sh.before !== null ? chain.count === sh.before : null;
  // Ausgangszahl: aus der Anleitung („= … M“) oder, falls dort keine steht, vom Schritt davor weitergerechnet
  const base = sh.before !== null ? sh.before : chain ? chain.count : null;
  const baseInfo = sh.before === null && chain ? (chain.how === 'seite' ? 'je Seite, gerechnet' : 'gerechnet') : '';
  const afterEv = [];
  if (base !== null) { let n = base; sh.events.forEach((ev) => { n += logDelta(ev); afterEv.push(n); }); }
  if (afterEv.some((n) => n < 0)) afterEv.length = 0;
  // Übernommen vom anderen Teil und danach muss alles abgekettet sein (Schulter): Gegenprobe zwingend
  if (sh.fromRef && sh.mustEnd) {
    const total = sh.events.reduce((a, ev) => a + logDelta(ev), 0);
    if (base === null) return { step, nr: idx + 1, unsure: `Die App kann nicht nachprüfen, ob die Angaben vom ${partDat(sh.fromRef)} hier aufgehen, weil die Maschenzahl vorher nicht bekannt ist.` };
    if (base + total !== 0) return { step, nr: idx + 1, unsure: `Die Angaben vom ${partDat(sh.fromRef)} gehen nicht auf: Auf dieser Seite sind ${base} M, abgekettet würden ${-total} M.` };
  }
  const key = `${stepText(step)}|${sh.fromRef ? sh.text : ''}|${p.patternSize ?? ''}`;
  const confirmed = step.shapeOk === key;
  return { step, nr: idx + 1, sh, next, done: doneIdx.size, doneIdx, stale, anchor, afterEv, base: afterEv.length ? base : null, baseInfo, chain, chainOk, key, confirmed, perSide, pass, planned: (i) => anchor + sh.events[i].row - 1 };
}

const evText = (ev) => `${ev.both ? 'beidseitig ' : ''}${ev.count} M ${LOG_VERB[ev.kind]}`;
const evVerb = (ev) => `${ev.both ? 'beidseitig ' : ''}${ev.count} M ${{ kette: 'abketten', ab: 'abnehmen', zu: 'zunehmen' }[ev.kind]}`;

function chainHtml(st) {
  if (st.chainOk === null || st.chainOk === undefined) return '';
  const c = st.chain;
  const where = c.how === 'anschlag' ? `Schritt ${c.nr}: ${c.count} M angeschlagen` : `nach Schritt ${c.nr}: ${c.count} M`;
  return st.chainOk
    ? `<div class="log-hint ok">Gegenprobe ✓ passt zu ${where}</div>`
    : `<div class="log-hint warn">⚠ Passt nicht zusammen: ${where}, dieser Ablauf beginnt aber mit ${st.sh.before} M. Bitte Anleitung und Größe prüfen.</div>`;
}

function shapeCardHtml(p, part) {
  const st = shapingState(p, part);
  if (!st) return '';
  const rw = rowWord(part);
  if (st.unsure) {
    return `<div class="card shape-card unsure">
      <div class="rem-head">${icon('list')}<span>Ab- und Zunahmen</span></div>
      <div class="log-hint warn">⚠ ${esc(st.unsure)}</div>
      <p class="shape-sub">Bitte nach der Anleitung stricken und mit „Notieren“ beim Zähler selbst eintragen.</p>
    </div>`;
  }
  if (st.off) {
    return `<div class="card shape-card unsure">
      <div class="rem-head">${icon('list')}<span>Ab- und Zunahmen</span></div>
      <p class="shape-sub">Ablauf für diesen Schritt ausgeschaltet. Bitte nach der Anleitung stricken und mit „Notieren“ eintragen.</p>
      <div class="btn-row"><button class="btn small" data-c="shape-on">${icon('list')}<span>Ablauf wieder zeigen</span></button></div>
    </div>`;
  }
  if (st.needSize) {
    return `<div class="card shape-card">
      <div class="rem-head">${icon('list')}<span>Ab- und Zunahmen</span></div>
      <p class="shape-sub">Die Anleitung nennt hier ${st.needSize} Größen${p.size ? ` (in deinem Projekt steht Größe ${esc(p.size)})` : ''}. Welche strickst du? Die Zahl in Klammern ist die erste Angabe aus diesem Schritt.</p>
      <div class="chips">${Array.from({ length: st.needSize }, (_, k) => `<button class="chip" data-c="shape-size" data-size="${k}">${k + 1}. Größe (${esc(st.sample[k])})</button>`).join('')}</div>
    </div>`;
  }
  const total = st.sh.events.length;
  if (!st.confirmed) {
    return `<div class="card shape-card unsure">
      <div class="rem-head">${icon('list')}<span>Ab- und Zunahmen</span><span class="pill">${total} Einträge</span></div>
      <div class="shape-next">Bitte einmal prüfen</div>
      ${st.sh.fromRef ? `<p class="shape-sub">Vom ${esc(partDat(st.sh.fromRef))} übernommen${st.sh.perSideRef ? ', nur am äußeren Rand' : ''}${st.sh.mirror ? ', gegengleich' : ''}.</p>` : ''}
      <p class="shape-sub">Vergleiche, ob die App die Anleitung richtig verstanden hat${st.sh.before !== null ? ` (${st.sh.before} → ${st.sh.after} M)` : ''}. Danach kannst du abhaken.</p>
      ${chainHtml(st)}
      <div class="btn-row"><button class="btn primary big" data-c="shape-all">${icon('check')}<span>Prüfen</span></button></div>
    </div>`;
  }
  const sideTag = st.perSide ? ` · ${st.pass}. Seite` : '';
  const from = st.sh.fromRef ? `<div class="shape-sub">Vom ${esc(partDat(st.sh.fromRef))} übernommen${st.sh.perSideRef ? ', nur am äußeren Rand (Armausschnitt-Seite)' : ''}${st.sh.mirror ? ' · gegengleich' : ''}</div>` : '';
  if (st.next < 0) {
    const endN = st.base !== null ? st.afterEv[st.afterEv.length - 1] : st.sh.after;
    return `<div class="card shape-card">
      <div class="rem-head">${icon('list')}<span>Ab- und Zunahmen${sideTag}</span><span class="pill">${total}/${total}</span></div>
      <div class="log-hint ok">Alles notiert ✓${endN !== null && endN !== undefined ? ` · jetzt ${endN} M${st.perSide ? ' auf dieser Seite' : ''}` : ''}</div>
      <div class="btn-row"><button class="btn primary" data-c="step-done" data-step="${st.step.id}">${icon('check')}<span>Schritt ${st.nr} erledigt${st.perSide ? ` (${st.pass}. Seite)` : ''}</span></button>
      <button class="btn" data-c="shape-all">${icon('list')}<span>Ablauf</span></button></div>
    </div>`;
  }
  const staleHint = st.stale ? `<div class="log-hint warn">⚠ ${st.stale === 1 ? '1 Eintrag' : `${st.stale} Einträge`} im Protokoll ${st.stale === 1 ? 'passt' : 'passen'} nicht zum Ablauf (die App liest die Anleitung jetzt genauer). Bitte im Protokoll prüfen und falls nötig löschen.</div>` : '';
  const ev = st.sh.events[st.next];
  const row = st.planned(st.next);
  let status = '';
  let due = false;
  // Zählt sie die Reihen gar nicht mit (Zähler hinter dem Abgehakten)? Dann kein Hinweis.
  const doneRows = logOf(part).filter((e) => e.stepId === st.step.id && e.row != null).map((e) => e.row);
  const counting = !doneRows.length || (part.rows || 0) + 1 >= Math.max(...doneRows);
  if (part.mode !== 'cm' && counting) {
    const diff = row - ((part.rows || 0) + 1);
    if (diff === 0) { status = `Jetzt dran: am Anfang dieser ${rw}`; due = true; }
    else if (diff > 0) status = `Noch ${diff} ${rowWord(part, diff !== 1)} bis dahin`;
    else { status = `War in ${rw} ${row} dran`; due = true; }
  }
  const nn = needleNow(st);
  const exp = nn && nn.after !== null ? ` · danach ${nn.after} M` : '';
  // Abstand zur vorigen Zu-/Abnahme in Worten, damit man ohne Reihenzähler weiß, wann es dran ist.
  // Ändert sich der Abstand (z. B. von jeder 8. auf jede 6. Reihe), deutlich darauf hinweisen.
  const evs = st.sh.events;
  const prev = st.next > 0 ? evs[st.next - 1] : null;
  const prev2 = st.next > 1 ? evs[st.next - 2] : null;
  const noun = { zu: 'Zunahme', ab: 'Abnahme', kette: 'Abketten' }[ev.kind];
  const rwP = rowWord(part, true);
  let gapHtml = '';
  let changeHtml = '';
  if (prev) {
    const gap = ev.row - prev.row;
    gapHtml = gap <= 1 ? `<div class="shape-gap">In der nächsten ${rw}</div>`
      : `<div class="shape-gap">Nach dem letzten Abhaken: <strong>${gap - 1} ${gap - 1 === 1 ? rw : rwP} ohne ${noun}</strong>, dann in der <strong>${gap}. ${rw}</strong></div>`;
    const pairs = (a, b) => a.kind === 'kette' && b.kind === 'kette' && !a.both; // beidseitiges Abketten wechselt immer ab
    if (prev2 && !pairs(prev, ev) && prev.kind === ev.kind && prev2.kind === ev.kind) {
      const before = prev.row - prev2.row;
      if (before !== gap) changeHtml = `<div class="log-hint warn shape-change">⚠ Achtung, der Abstand ändert sich: ab jetzt in jeder ${gap}. ${rw} (bisher jede ${before}.)</div>`;
    }
  }
  return `<div class="card shape-card">
    <div class="rem-head">${icon('list')}<span>Ab- und Zunahmen${sideTag}</span><span class="pill">${st.done}/${total}</span></div>
    ${from}
    ${staleHint}
    ${st.chainOk === false ? chainHtml(st) : ''}
    ${changeHtml}
    <div class="shape-next">${evVerb(ev).replace(/^./, (c) => c.toUpperCase())}</div>
    ${gapHtml}
    <div class="shape-sub">${rw} ${row} ab Beginn dieses Schritts${ev.kind === 'kette' ? ` · am Anfang der ${rw}` : ''}${exp}</div>
    ${nn ? `<div class="needle-line">Auf der Nadel jetzt: <strong>${nn.now} M</strong></div>` : ''}
    ${status ? `<div class="log-hint ${due ? 'due' : ''}">${status}</div>` : ''}
    ${ev.both && ev.kind !== 'kette' ? sidesHtml(st, ev) : `<div class="btn-row"><button class="btn primary big" data-c="shape-log">${icon('check')}<span>${evText(ev)}</span></button>
      <button class="btn big" data-c="shape-all">${icon('list')}<span>Ablauf</span></button></div>`}
  </div>`;
}

// Beidseitig ab-/zunehmen: jede Seite einzeln antippen. Stand bleibt am Schritt gespeichert.
const sidesOf = (st) => (st.step.sides && st.step.sides.ev === st.next && (st.step.sides.pass || 1) === (st.pass || 1) ? st.step.sides : { ev: st.next, L: false, R: false, pass: st.pass || 1 });
// Eine Seite an- oder abhaken (Karte und Ablauf-Liste). Beide Seiten → Eintrag wie „Erledigt“.
async function toggleSide(p, part, side) {
  const st = shapingState(p, part);
  if (!st || st.needSize || st.unsure || st.off || !st.confirmed || st.next < 0) return;
  const cur = { ...sidesOf(st) };
  cur[side] = !cur[side];
  if (cur.L && cur.R) {
    st.step.sides = null;
    const msg = await shapeMark(p, part, st.next);
    if (msg) toast(msg); else { st.step.sides = cur; await save(p); }
  } else {
    st.step.sides = cur.L || cur.R ? cur : null;
    await save(p);
  }
}

function sidesHtml(st, ev) {
  const { L, R } = sidesOf(st);
  const verb = ev.kind === 'zu' ? 'zugenommen' : 'abgenommen';
  const line = L !== R ? `<div class="log-hint ok side-hint">${L ? 'Links' : 'Rechts'} ${verb} ✓ · jetzt noch ${L ? 'rechts' : 'links'}</div>` : '';
  const btn = (k, label, on) => `<button class="btn big side-btn ${on ? 'on' : ''}" data-c="side" data-side="${k}" aria-pressed="${on}">${on ? icon('check') : ''}<span>${label}</span></button>`;
  return `${line}
    <div class="side-row">${btn('L', 'Links', L)}${btn('R', 'Rechts', R)}</div>
    <div class="btn-row"><button class="btn" data-c="shape-all">${icon('list')}<span>Ablauf</span></button></div>`;
}

// Kleiner Knopf im Fahrplan beim aktuellen Schritt
function shapeChipHtml(p, part) {
  const st = shapingState(p, part);
  if (!st) return '';
  if (st.unsure) return `<span class="rem-chip warn-chip">⚠ <span>Kein Ablauf: ${esc(st.unsure)}</span></span>`;
  if (st.off) return '';
  if (st.needSize) return `<span class="rem-chip warn-chip">${icon('list')}<span>Ablauf: bitte im Stricken-Bildschirm die Größe wählen</span></span>`;
  const total = st.sh.events.length;
  if (st.chainOk === false) return `<button type="button" class="rem-chip warn-chip shape-chip" data-shape="1">⚠ <span>Ablauf passt nicht zum Schritt davor – bitte prüfen</span></button>`;
  if (!st.confirmed) return `<button type="button" class="rem-chip warn-chip shape-chip" data-shape="1">${icon('list')}<span>Ablauf: bitte einmal prüfen</span></button>`;
  const side = st.perSide ? ` · ${st.pass}. Seite` : '';
  const txt = `Ablauf: ${st.done} von ${total} Reihen erledigt${side}`;
  return `<span class="rem-chip">${icon('list')}<span>${txt}</span></span>`;
}

// Höhe, bei der ein Schritt beginnt – immer ab Anschlag, damit man Höhen vergleichen kann
function heightChipHtml(h, s, warn) {
  if (!h) return '';
  let txt;
  if (h.total !== null) {
    txt = `bei ${fmt(h.total)} cm ab Anschlag`;
    if (h.from === 'muster') txt += ` <small>(${fmt(h.cm)} cm ${esc(h.muster)} + ${fmt(h.rib)} cm Bündchen)</small>`;
  } else if (h.from === 'muster') {
    txt = `bei ${fmt(h.cm)} cm ${esc(h.muster)} <small>– plus Höhe des Bündchens!</small>`;
  } else return '';
  const remBtn = '';
  const w = warn ? `<span class="rem-chip warn-chip">⚠ <span>Beginnt tiefer (${fmt(h.total)} cm) als Schritt ${warn.nr} (${fmt(warn.total)} cm) davor – Reihenfolge prüfen!</span></span>` : '';
  return `<span class="rem-chip height-chip">${icon('ruler')}<span>${txt}</span>${remBtn}</span>${w}`;
}

// Maschenzahl vorher → nachher bei jedem Schritt mit Ab- oder Zunahmen (laut Anleitung)
function stitchChipHtml(p, part, s) {
  const sh = parseShaping(p, s);
  if (!sh || !sh.events || !sh.events.length) return '';
  let { before, after } = sh;
  let calc = false;
  let calcSide = false;
  if (before === null) {
    // Kein „= … M“ im Text: von der Maschenzahl nach dem Schritt davor weiterrechnen
    const ch = stitchChain(p, part.steps, part.steps.indexOf(s));
    if (!ch) return '';
    before = ch.count;
    calcSide = ch.how === 'seite';
    after = before + sh.events.reduce((a, ev) => a + logDelta(ev), 0);
    if (after < 0) return '';
    calc = true;
  }
  const end = after === 0 ? 'alle abgekettet' : `${after} M`;
  return `<span class="rem-chip stitch-chip">${icon('tally')}<span>${before} M → ${end}${calc ? (calcSide ? ' je Seite (gerechnet)' : ' (gerechnet)') : ''}</span></span>`;
}

// Ein Ereignis des Ablaufs abhaken: wird sofort ins Protokoll eingetragen (ohne Fenster)
async function shapeMark(p, part, i) {
  const st = shapingState(p, part);
  if (!st || st.needSize || st.unsure || st.off || !st.confirmed || !st.sh.events[i]) return null;
  if (st.doneIdx.has(i)) return null;
  const ev = st.sh.events[i];
  const row = st.planned(i);
  const c = cmFromRows(p, row);
  // Maschenzahl aus der Anleitung übernehmen, falls noch nicht mitgezählt
  let took = false;
  if (stitchCount(part) === null && st.sh.before !== null && st.done === 0) {
    part.stitchStart = st.sh.before - logOf(part).reduce((a, x) => a + logDelta(x), 0);
    took = true;
  }
  logOf(part).push({
    id: uid(), kind: ev.kind, count: ev.count, both: ev.both, note: '', at: Date.now(),
    row, cm: c === null ? null : Math.round(c * 10) / 10, stepId: st.step.id, ev: i,
    ...(st.perSide ? { pass: st.pass, note: `${st.pass}. Seite` } : {}),
  });
  await save(p);
  const nx = st.sh.events[i + 1];
  const gap = nx ? nx.row - ev.row : 0;
  const pv = st.sh.events[i - 1];
  const changed = nx && pv && nx.kind === ev.kind && pv.kind === ev.kind && ev.kind !== 'kette' && ev.row - pv.row !== gap;
  const nextTxt = nx && gap > 1 ? ` · jetzt ${gap - 1} ${rowWord(part, gap - 1 !== 1)} ohne${changed ? ` – ⚠ ab jetzt jede ${gap}. ${rowWord(part)}!` : ''}` : '';
  return `${evText(ev)} ✓${nextTxt}${took ? ` · Maschenzahl ${st.sh.before} M übernommen` : ''}`;
}

// Haken wieder entfernen
async function shapeUnmark(p, part, stepId, i, pass = 1) {
  part.log = logOf(part).filter((e) => !(e.stepId === stepId && e.ev === i && (e.pass || 1) === pass));
  await save(p);
}

// Maschen, die laut Ablauf jetzt auf der Nadel sein müssen (vorher − alles Abgehakte)
function needleNow(st) {
  if (!st || !st.sh || st.base === null || st.base === undefined) return null;
  let n = st.base;
  st.sh.events.forEach((ev, i) => { if (st.doneIdx.has(i)) n += logDelta(ev); });
  const ev = st.next >= 0 ? st.sh.events[st.next] : null;
  let after = ev ? n + logDelta(ev) : null;
  // Beidseitig: schon angetippte Seite zählt bereits mit
  if (ev && ev.both && ev.kind !== 'kette') {
    const sd = sidesOf(st);
    const one = logDelta({ kind: ev.kind, count: ev.count, both: false });
    n += one * ((sd.L ? 1 : 0) + (sd.R ? 1 : 0));
  }
  return { now: n, after, row: ev ? st.planned(st.next) : null };
}
function needleHtml(st, part) {
  const nn = needleNow(st);
  if (!nn) return '';
  const lbl = st.perSide ? `${st.pass}. Seite${st.sh.before === null ? ', gerechnet' : ''}` : st.baseInfo;
  return `<div class="needle-box"><div class="needle-label">Auf der Nadel${lbl ? ` (${lbl})` : ''}</div><div class="needle-now">${nn.now} M</div>
    ${nn.after !== null ? `<div class="needle-next">nach ${rowWord(part)} ${nn.row}: <strong>${nn.after === 0 ? 'alle abgekettet' : `${nn.after} M`}</strong></div>`
      : `<div class="needle-next">${st.perSide ? `Fertig für die ${st.pass}. Seite ✓` : 'Ablauf fertig ✓'}</div>`}</div>`;
}

function shapeAllDialog(p, part, fromPlan = false, onChange = () => {}) {
  const st0 = shapingState(p, part);
  if (!st0 || st0.needSize || st0.unsure || st0.off) return;
  const step = st0.step;
  const checking = !st0.confirmed;
  const src = step.src || null;
  const ins = src && src.ins ? p.instructions.find((x) => x.id === src.ins) : null;
  const original = src && src.raw ? src.raw : null;
  const listHtml = () => {
    const st = shapingState(p, part);
    const { doneIdx } = st;
    return st.sh.events.map((ev, i) => {
      const done = doneIdx.has(i);
      if (!checking && !done && i === st.next && ev.both && ev.kind !== 'kette') {
        const { L, R } = sidesOf(st);
        const verb = ev.kind === 'zu' ? 'zugenommen' : 'abgenommen';
        const sb = (k, label, on) => `<button type="button" class="btn side-btn ${on ? 'on' : ''}" data-sside="${k}" aria-pressed="${on}">${on ? icon('check') : ''}<span>${label}</span></button>`;
        return `<li><div class="shape-row next with-sides">
          <div class="sr-top"><span class="n">${i + 1}</span>
            <span class="t">${rowWord(part)} ${st.planned(i)}: ${evVerb(ev)}</span>
            ${st.afterEv.length ? `<span class="after">${st.afterEv[i]} M</span>` : ''}</div>
          ${L !== R ? `<div class="side-note">${L ? 'Links' : 'Rechts'} ${verb} ✓ · jetzt noch ${L ? 'rechts' : 'links'}</div>` : ''}
          <div class="side-row">${sb('L', 'Links', L)}${sb('R', 'Rechts', R)}</div></div></li>`;
      }
      return `<li><button type="button" class="shape-row ${done ? 'done' : !checking && i === st.next ? 'next' : ''}" data-ev="${i}" aria-pressed="${done}" ${checking ? 'disabled' : ''}>
        <span class="n">${done ? icon('check') : i + 1}</span>
        <span class="t">${rowWord(part)} ${st.planned(i)}: ${done ? evText(ev) : evVerb(ev)}</span>
        ${st.afterEv.length ? `<span class="after">${st.afterEv[i]} M</span>` : ''}</button></li>`;
    }).join('');
  };
  const sizeLine = p.patternSize !== null && p.patternSize !== undefined && original && original !== st0.sh.text
    ? `<p class="muted">Gewählte Größe: ${p.patternSize + 1}. Angabe in der Anleitung${p.size ? ` (Projekt: Größe ${esc(p.size)})` : ''}</p>` : '';
  modal({
    title: `${checking ? 'Prüfen' : 'Ablauf'} · Schritt ${st0.nr}${st0.perSide && !checking ? ` · ${st0.pass}. Seite` : ''}`,
    wide: true,
    body: `
      ${original ? `<div class="cmp"><div class="cmp-label">So steht es in der Anleitung${src.page ? ` (Seite ${src.page})` : ''}</div><div class="cmp-text">${esc(original)}</div></div>` : ''}
      <div class="cmp app"><div class="cmp-label">So hat die App es ${original ? 'für deine Größe ' : ''}verstanden</div><div class="cmp-text">${esc(st0.sh.text.trim())}</div>
        ${st0.base !== null ? `<div class="cmp-nums"><strong>${st0.base} M</strong> vorher → <strong>${st0.afterEv[st0.afterEv.length - 1]} M</strong> nachher${st0.baseInfo ? ` (${st0.baseInfo})` : ''} · ${st0.sh.events.length} Einträge</div>` : ''}</div>
      ${sizeLine}
      ${chainHtml(st0)}
      ${ins ? `<div class="btn-row"><button type="button" class="btn" data-pdf="1">${icon('pdf')}<span>In der PDF zeigen${src.page ? ` (Seite ${src.page})` : ''}</span></button></div>` : ''}
      ${checking
        ? '<p class="shape-tip">' + icon('check') + '<span>Vergleiche die Zahlen mit deiner Anleitung. Stimmt alles, tippe auf „Stimmt“. Danach kannst du die Zeilen abhaken.</span></p>'
        : '<p class="shape-tip">' + icon('check') + '<span>Tippe auf eine Zeile, wenn du sie gestrickt hast. Sie wird grün. Nochmal tippen macht es rückgängig. Beim beidseitigen Ab- oder Zunehmen tippst du in der aktuellen Zeile „Links“ und „Rechts“ einzeln an.</span></p>'}
      ${checking ? '' : `<div id="shape-now">${needleHtml(st0, part)}</div>`}
      <ul class="shape-list" id="shape-list">${listHtml()}</ul>
      <p class="muted">Abketten geht nur am Reihenanfang, deshalb kommt bei „beidseitig abketten“ erst die eine Seite und in der nächsten Reihe die andere. Beim beidseitigen Ab- oder Zunehmen sind beide Ränder in derselben Reihe.</p>`,
    actions: checking
      ? [{ label: 'Stimmt nicht', kind: 'danger-text left', value: 'off' }, { label: 'Später', value: null }, { label: st0.chainOk === false ? 'Stimmt trotzdem' : 'Stimmt ✓', kind: 'primary', value: 'ok' }]
      : fromPlan
        ? [{ label: 'Schließen', value: null }, { label: 'Zum Zähler', kind: 'primary', value: 'knit' }]
        : [{ label: 'Ganzen Schritt abschließen', kind: 'danger-text left', value: 'stepdone' }, { label: 'Schließen', kind: 'primary', value: null }],
    onMount: (el, close) => {
      const refresh = () => {
        const st = shapingState(p, part);
        el.querySelector('#shape-list').innerHTML = listHtml();
        const box = el.querySelector('#shape-now'); if (box) box.innerHTML = needleHtml(st, part);
        if (st && st.perSide) el.querySelector('.modal-head h2').textContent = `Ablauf · Schritt ${st.nr} · ${st.pass}. Seite`;
      };
      el.addEventListener('click', async (e) => {
        if (e.target.closest('[data-pdf]')) return close('pdf');
      });
      el.querySelector('#shape-list').addEventListener('click', async (e) => {
        const sbtn = e.target.closest('[data-sside]');
        if (sbtn && !checking) {
          await toggleSide(p, part, sbtn.dataset.sside);
          el.querySelector('#shape-list').innerHTML = listHtml();
          { const box = el.querySelector('#shape-now'); if (box) box.innerHTML = needleHtml(shapingState(p, part), part); }
          onChange();
          return;
        }
        const b = e.target.closest('[data-ev]');
        if (!b || checking) return;
        const i = +b.dataset.ev;
        if (b.classList.contains('done')) await shapeUnmark(p, part, step.id, i, (shapingState(p, part) || {}).pass || 1);
        else { const msg = await shapeMark(p, part, i); if (msg) toast(msg); }
        el.querySelector('#shape-list').innerHTML = listHtml();
        { const box = el.querySelector('#shape-now'); if (box) box.innerHTML = needleHtml(shapingState(p, part), part); }
        onChange();
      });
    },
  }).then(async (r) => {
    if (r === 'ok') {
      step.shapeOk = st0.key;
      await save(p);
      toast('Geprüft ✓ Jetzt kannst du abhaken.');
      onChange();
      if (fromPlan) { S.scrollTo = '.shape-card'; go(`#/projekt/${p.id}`); }
    } else if (r === 'stepdone') {
      const open = (st0.sh.events.length || 0) - (st0.done || 0);
      if (open > 0 && !(await confirmBox('Ganzen Schritt abschließen?', `Im Ablauf ${open === 1 ? 'ist noch 1 Eintrag' : `sind noch ${open} Einträge`} offen. Trotzdem den ganzen Schritt als erledigt abhaken?`, 'Abschließen', true))) return;
      toast(setStepDone(part, step, true));
      await save(p);
      onChange();
    } else if (r === 'off') {
      step.shapeOff = true;
      await save(p);
      toast('Ablauf ausgeschaltet. Bitte nach Anleitung stricken.');
      onChange();
    } else if (r === 'pdf' && ins) {
      p.view = p.view || { sel: {} };
      p.view.sel = p.view.sel || {};
      p.view.tab = 'pdf';
      p.view.sel.pdf = ins.id;
      if (src.page) ins.page = src.page;
      await save(p);
      go(`#/projekt/${p.id}`);
    } else if (r === 'knit') { S.scrollTo = '.shape-card'; go(`#/projekt/${p.id}`); }
  });
}

// Soll-Maschenzahl laut Fahrplan: vor und nach dem aktuellen Schritt
function expectedStitches(p, part) {
  const steps = part.steps || [];
  const i = steps.indexOf(curStepOf(part));
  const step = i >= 0 ? steps[i] : null;
  const info = stepStitches(p, step);
  let before = info ? info.before : null;
  if (before === null) {
    // sonst: was der letzte erledigte Schritt als Ergebnis nennt
    for (let j = (i < 0 ? steps.length : i) - 1; j >= 0; j--) {
      const x = stepStitches(p, steps[j]);
      if (x) { before = x.after; break; }
    }
  }
  return { step, nr: i + 1, before, after: info ? info.after : null };
}

// Startzahl der Maschen für ein Teil
async function stitchDialog(p, part) {
  const has = part.stitchStart !== null && part.stitchStart !== undefined;
  const ex = expectedStitches(p, part);
  const sugg = [];
  if (ex.before !== null) sugg.push([ex.before, ex.step ? `vor Schritt ${ex.nr}` : 'nach dem letzten Schritt']);
  if (ex.after !== null && ex.after !== ex.before) sugg.push([ex.after, `nach Schritt ${ex.nr}`]);
  const preset = has ? part.stitchStart : (sugg[0] ? sugg[0][0] : '');
  const r = await modal({
    title: 'Maschenzahl',
    body: `<p>Gib ein, mit wie vielen Maschen „${esc(part.name)}“ beginnt (bzw. wie viele du vor dem ersten Protokoll-Eintrag auf der Nadel hattest). Jeder Eintrag im Protokoll rechnet die Zahl dann weiter.</p>
      <label class="field"><span>Maschen am Anfang</span><input type="text" inputmode="numeric" id="st-start" value="${preset}" placeholder="z. B. 64"></label>
      ${sugg.length ? `<div class="field"><span>Laut Fahrplan${ex.step ? ` (Schritt ${ex.nr}: „${esc(ex.step.title)}“)` : ''}</span>
        <div class="chips">${sugg.map(([n, l]) => `<button type="button" class="chip" data-sn="${n}">${l}: ${n} M</button>`).join('')}</div></div>` : ''}
      ${has ? `<p class="muted">Aktuell: <strong>${stitchCount(part)} M</strong></p>` : ''}`,
    actions: [
      ...(has ? [{ label: 'Nicht mitzählen', kind: 'danger-text left', value: 'clear' }] : []),
      { label: 'Abbrechen', value: null },
      {
        label: 'Speichern', kind: 'primary',
        handler: (el) => {
          const v = num(el.querySelector('#st-start').value);
          if (!(v >= 0)) { toast('Bitte gib eine Maschenzahl ein.'); return false; }
          return { v: Math.round(v) };
        },
      },
    ],
    onMount: (el) => {
      const inp = el.querySelector('#st-start');
      const mark = () => el.querySelectorAll('[data-sn]').forEach((b) => b.classList.toggle('on', b.dataset.sn === inp.value.trim()));
      el.addEventListener('click', (e) => { const b = e.target.closest('[data-sn]'); if (b) { inp.value = b.dataset.sn; mark(); } });
      inp.addEventListener('input', mark);
      mark();
      if (!sugg.length) setTimeout(() => inp.focus(), 50);
    },
  });
  if (!r) return false;
  part.stitchStart = r === 'clear' ? null : r.v;
  await save(p);
  return true;
}

// =====================================================================
// NACHMESSEN & VORWARNUNG
// Die Strickerin misst ab und zu die Höhe (ab Anschlag). Die App vergleicht mit den
// Höhen im Fahrplan und warnt rechtzeitig – auch ohne dass jede Reihe gezählt wird.
// Gespeichert pro Teil: part.measure = { cm, at, rowsAt }
// =====================================================================
const WARN_CM = 2;          // so viele cm vorher kommt die Vorwarnung
const REMEASURE_ROWS = 10;  // nach so vielen Reihen bittet die App ums Nachmessen

// Kurzer Name für einen Schritt: „Schulterschräge“, „Halsausschnitt“ …
function placeName(s, nr) {
  const t = stepText(s);
  const m = t.match(/\bfür\s+(?:die|den|das)\s+([A-ZÄÖÜ][\wäöüß-]+)/i) || t.match(/\b(Halsausschnitt|Armausschnitte?|Schulterschräge|Armkugel|Ärmelschräge|Ausschnittrundung|Seitenschlitze?|Taschen?)\b/i);
  if (m) return m[1].replace(/^\w/, (c) => c.toUpperCase());
  return `Schritt ${nr}`;
}

// Offene Stellen dieses Teils mit Höhe ab Anschlag
function heightPlaces(p, part) {
  const all = p.parts.flatMap((x) => x.steps || []);
  return (part.steps || []).map((s, i) => ({ s, nr: i + 1, h: stepHeight(p, s, all) }))
    .filter((x) => !doneNow(part, x.s) && x.h && x.h.total !== null)
    .map((x) => ({ step: x.s, nr: x.nr, cm: x.h.total, h: x.h, name: placeName(x.s, x.nr) }));
}

// Geschätzte Höhe jetzt: letzte Messung + seitdem gezählte Reihen
function heightNow(p, part) {
  if (part.mode === 'cm' && part.cm > 0) return { cm: part.cm, rowsSince: 0, measured: true };
  const m = part.measure;
  if (!m || !(m.cm > 0)) return null;
  const rowsSince = Math.max(0, (part.rows || 0) - (m.rowsAt || 0));
  const rpc = rowsPerCm(p);
  return { cm: m.cm + (rpc ? rowsSince / rpc : 0), rowsSince, measured: rowsSince === 0, at: m.at };
}

// Zustand der Karte: 'ask' (noch nie gemessen), 'missed', 'now', 'near', 'far', 'done'
function heightState(p, part) {
  const places = heightPlaces(p, part);
  if (!places.length) return null;
  const hn = heightNow(p, part);
  if (!hn) return { kind: 'ask', places };
  const est = hn.cm;
  const missed = places.filter((x) => est > x.cm + 0.5).sort((a, b) => a.cm - b.cm)[0];
  const ahead = places.filter((x) => est <= x.cm + 0.5).sort((a, b) => a.cm - b.cm)[0];
  const due = part.mode !== 'cm' && (hn.rowsSince >= REMEASURE_ROWS || (hn.at && Date.now() - hn.at > 24 * 3600e3));
  if (missed) return { kind: 'missed', place: missed, est, hn, due };
  if (!ahead) return { kind: 'done', est, hn, due };
  const left = Math.round((ahead.cm - est) * 10) / 10;
  return { kind: left <= 0.3 ? 'now' : left <= WARN_CM ? 'near' : 'far', place: ahead, left, est, hn, due };
}

function heightCardHtml(p, part) {
  const st = heightState(p, part);
  if (!st) return '';
  const measureBtn = (big) => `<button class="btn ${big ? 'primary big' : ''} measure-btn" data-c="measure">${icon('ruler')}<span>${big ? 'Jetzt messen' : 'Neu messen'}</span></button>`;
  const since = (hn) => (hn.measured ? 'gerade gemessen' : `gemessen, seitdem ${hn.rowsSince} ${rowWord(part, hn.rowsSince !== 1)}`);
  const where = (x) => `${esc(x.name)} <span class="hc-cm">${heightText(x.h)}</span>`;
  if (st.kind === 'ask') {
    const x = st.places.slice().sort((a, b) => a.cm - b.cm)[0];
    return `<div class="card height-card">
      <div class="rem-head">${icon('ruler')}<span>Nachmessen</span></div>
      <p class="hc-text">Wie hoch ist dein Teil gerade? Dann sagt dir die App rechtzeitig Bescheid.</p>
      <p class="hc-next">Nächste Stelle: <strong>${where(x)}</strong></p>
      ${measureBtn(true)}
    </div>`;
  }
  const est = `<div class="hc-now">Etwa <strong>${fmt(st.est)} cm</strong> <small>(${since(st.hn)})</small></div>`;
  if (st.kind === 'missed') {
    return `<div class="card height-card alarm">
      <div class="rem-head">${icon('bell')}<span>Achtung</span></div>
      <p class="hc-big">Bei ${fmt(st.place.cm)} cm war dran: <strong>${esc(st.place.name)}</strong></p>
      ${est}
      <p class="hc-text">Hast du daran gedacht?</p>
      <div class="btn-row two"><button class="btn light big" data-c="hc-done" data-step="${st.place.step.id}">${icon('check')}<span>Ja, gemacht</span></button>${measureBtn(false)}</div>
    </div>`;
  }
  if (st.kind === 'now' || st.kind === 'near') {
    return `<div class="card height-card alarm">
      <div class="rem-head">${icon('bell')}<span>${st.kind === 'now' ? 'Jetzt ist es so weit!' : 'Gleich ist es so weit!'}</span></div>
      <p class="hc-big">${st.kind === 'now' ? `Jetzt dran: <strong>${esc(st.place.name)}</strong>` : `Noch etwa <strong>${fmt(st.left)} cm</strong>`}</p>
      ${st.kind === 'near' ? `<p class="hc-next">Dann kommt: <strong>${where(st.place)}</strong></p>` : ''}
      ${est}
      <p class="hc-text">Bitte jetzt öfter nachmessen.</p>
      ${measureBtn(false)}
    </div>`;
  }
  if (st.kind === 'done') {
    return `<div class="card height-card">
      <div class="rem-head">${icon('ruler')}<span>Nachmessen</span></div>
      ${est}<p class="hc-text">Keine weitere Höhenangabe mehr in diesem Teil.</p>${measureBtn(false)}
    </div>`;
  }
  return `<div class="card height-card ${st.due ? 'due' : ''}">
    <div class="rem-head">${icon('ruler')}<span>${st.due ? 'Bitte mal wieder nachmessen' : 'Nächste Stelle'}</span></div>
    <p class="hc-big">Noch etwa <strong>${fmt(st.left)} cm</strong></p>
    <p class="hc-next">Dann kommt: <strong>${where(st.place)}</strong></p>
    ${est}
    ${measureBtn(st.due)}
  </div>`;
}

// Höhe so, wie sie in der Anleitung steht; „ab Anschlag“ (so wird gemessen) dahinter
function heightText(h) {
  if (!h) return '';
  if (h.from === 'muster') {
    return `bei ${fmt(h.cm)} cm ${esc(h.muster)}${h.total !== null ? ` <small>(${fmt(h.total)} cm ab Anschlag)</small>` : ' <small>(plus Bündchen)</small>'}`;
  }
  return h.total !== null ? `bei ${fmt(h.total)} cm ab Anschlag` : `bei ${fmt(h.cm)} cm`;
}

// Verweis auf ein anderes Teil: „… wie beim Rückenteil arb.“ (eine Stelle) oder
// „gegengleich zum linken Vorderteil“ (das ganze Teil). Gibt null zurück, wenn kein Verweis da ist.
// „Linkes Vorderteil“ → „linken Vorderteil“ (für „vom …“, „beim …“, „zum …“)
const partDat = (name) => String(name).replace(/^(link|recht)e[rs]?\s/i, (m, a) => `${a.toLowerCase()}en `);
const refText = (x) => ((x.src && x.src.raw) || stepText(x)).trim();
function refSteps(p, part, s) {
  const r = findRef(stepText(s));
  if (!r || !r.noun) return null;
  const noun = r.noun.toLowerCase().slice(0, 6);
  const adj = r.adj ? r.adj.slice(0, 4) : null;
  const other = p.parts.find((x) => { const n = x.name.toLowerCase(); return x !== part && n.includes(noun) && (!adj || n.includes(adj)); });
  const name = other ? other.name : `${r.adj ? `${r.adj} ` : ''}${r.noun}`;
  const place = placeName(s, 0);
  const whole = /^Schritt/.test(place);
  if (!other) return { name, other: null, steps: [], mirror: r.mirror, whole };
  if (whole) return { name, other, steps: other.steps || [], mirror: r.mirror, whole };
  // Gleiche Stelle (z. B. „Schulterschräge“); gleiche Texte nur einmal
  const seen = new Set();
  const steps = (other.steps || []).filter((x) => {
    if (placeName(x, 0).toLowerCase() !== place.toLowerCase()) return false;
    const t = refText(x);
    if (seen.has(t)) return false;
    seen.add(t);
    return true;
  });
  return { name, other, steps, mirror: r.mirror, whole };
}

// Ab-/Zunahmen eines Schritts: aus dem eigenen Text oder, bei „wie beim Rückenteil“, vom anderen Teil übernommen
function shapingFor(p, part, step) {
  const own = parseShaping(p, step);
  if (own) return own;
  const ref = refSteps(p, part, step);
  if (!ref || ref.whole || ref.steps.length !== 1) return null;
  const perSide = isSideStep(part, step);
  const rt = refShapingText(refText(ref.steps[0]), perSide);
  const sh = parseShaping(p, { title: '', desc: rt.text });
  if (!sh) return null;
  return { ...sh, fromRef: ref.name, perSideRef: perSide, mirror: ref.mirror, mustEnd: rt.mustEnd };
}

// Ganzes Teil „gegengleich zum …“ / „wie beim …“: dessen Schritte in diesen Fahrplan übernehmen
function copyRefSteps(p, part, s) {
  const ref = refSteps(p, part, s);
  if (!ref || !ref.whole || !ref.steps.length) return 0;
  const at = part.steps.indexOf(s) + 1;
  const copies = ref.steps.map((x) => ({
    id: uid(), title: x.title, desc: x.desc, done: false, reminder: x.reminder ? { ...x.reminder } : null,
    src: x.src ? { ...x.src } : null, from: { part: ref.name, mirror: ref.mirror },
  }));
  part.steps.splice(at, 0, ...copies);
  s.done = true;
  return copies.length;
}

// Ist die Höhe des aktuellen Schritts schon erledigt? Ja, sobald die Ab-/Zunahmen geprüft sind
// und die Höhe erreicht ist – dann kein Alarm mehr, auch wenn sie später höher misst.
function heightReached(p, part, hs) {
  if (!hs || !hs.place || hs.place.step !== curStepOf(part) || !['now', 'missed'].includes(hs.kind)) return false;
  const st = shapingState(p, part);
  return !!(st && st.confirmed);
}

// Höhe im aktuellen Schritt: bis wohin, wie weit noch, Nachmessen
function kpHeightHtml(p, part, hs) {
  const to = `Gerade hoch bis ${heightText(hs.place.h).replace(/^bei /, "")}`;
  const btn = (main) => `<button class="btn ${main ? 'primary' : ''} measure-btn" data-c="measure">${icon('ruler')}<span>${main ? 'Jetzt messen' : 'Neu messen'}</span></button>`;
  const since = (hn) => (hn.measured ? 'gerade gemessen' : `gemessen, seitdem ${hn.rowsSince} ${rowWord(part, hn.rowsSince !== 1)}`);
  if (hs.kind === 'ask') return `<div class="kp-line">${icon('ruler')}<span>${to}</span></div><p class="kp-note">Wie hoch ist dein Teil gerade? Dann sagt dir die App, wie weit es noch ist.</p>${btn(true)}`;
  const now = `<p class="kp-note">Zuletzt etwa ${fmt(hs.est)} cm (${since(hs.hn)})</p>`;
  if (heightReached(p, part, hs)) return `<div class="log-hint ok">✓ ${heightText(hs.place.h).replace(/^bei /, '')} erreicht</div>`;
  if (hs.kind === 'now') return `<div class="kp-alarm">${heightText(hs.place.h).replace(/^bei /, '')} erreicht – jetzt ${esc(hs.place.name)} beginnen</div>${now}${btn(false)}`;
  if (hs.kind === 'missed') return `<div class="kp-alarm">Achtung: Die Stelle war schon ${heightText(hs.place.h)}</div>${now}${btn(false)}`;
  return `<div class="kp-line">${icon('ruler')}<span>${to}</span></div>
    <div class="kp-dist">Noch etwa ${fmt(hs.left)} cm</div>${now}${btn(hs.due)}`;
}

// Höhen-Alarm für eine Stelle, die nicht der aktuelle Schritt ist (z. B. verpasst)
function otherHeightAlarm(p, part) {
  const hs = heightState(p, part);
  const cur = curStepOf(part);
  if (!hs || !hs.place || hs.place.step === cur || !['now', 'missed'].includes(hs.kind)) return '';
  return heightCardHtml(p, part);
}

// Text eines Schritts korrigieren (z. B. wenn die PDF falsch gelesen wurde).
// Der neue Text ersetzt den alten; Höhe, Maschenzahl und Ablauf werden daraus neu berechnet.
// Der zuerst gelesene Text bleibt zum Vergleich in src.orig.
function fixTextDialog(p, s) {
  const src = s.src || {};
  const shown = (src.raw || stepText(s)).trim();
  return modal({
    title: 'Text korrigieren',
    wide: true,
    body: `<p>Schreib den Text so, wie er in deiner Anleitung steht. Die App rechnet danach mit diesem Text.</p>
      <label class="field"><span>Text aus der Anleitung</span><textarea id="fx-text" rows="${Math.max(4, Math.min(12, Math.ceil(shown.length / 34) + 1))}">${esc(shown)}</textarea></label>
      ${src.ins ? '<small class="muted">Tipp: Mit „In der PDF zeigen“ kannst du vorher nachsehen.</small>' : ''}`,
    actions: [
      { label: 'Abbrechen', value: null },
      {
        label: 'Übernehmen', kind: 'primary',
        handler: (el) => {
          const t = el.querySelector('#fx-text').value.replace(/\s+/g, ' ').trim();
          if (!t) { toast('Bitte gib einen Text ein.'); return false; }
          return t;
        },
      },
    ],
  }).then((t) => {
    if (!t || t === shown) return false;
    s.src = { ...src, orig: src.orig || shown, raw: t, fixed: true };
    s.title = stepFromText(t).title || t;
    s.desc = t;
    s.shapeOk = null; // Ablauf einmal neu prüfen lassen
    return true;
  });
}

// Fahrplan im Stricken-Bildschirm: alle Schritte untereinander, der aktuelle aufgeklappt mit allem,
// was man dafür braucht (Höhe, Ablauf der Ab-/Zunahmen, Abhaken). Antippen eines Schritts zeigt ihn ganz.
function knitPlanHtml(p, part, rem, showAllDone) {
  const steps = part.steps || [];
  if (!steps.length) {
    return `<div class="card kplan"><div class="rem-head">${icon('list')}<span>Fahrplan · ${esc(part.name)}</span></div>
      <p class="muted">Noch keine Schritte. Im Fahrplan kannst du sie aus der Anleitung übernehmen.</p></div>`;
  }
  const cur = curStepOf(part);
  const curIdx = cur ? steps.indexOf(cur) : steps.length;
  const all = p.parts.flatMap((x) => x.steps || []);
  const doneCount = steps.filter((s) => doneNow(part, s)).length;
  const split = splitIndex(part);
  const sideNote = split >= 0 && curIdx > split
    ? `<div class="kp-side">Ab Schritt ${split + 2} strickst du jede Seite einzeln · <strong>jetzt ${curSide(part)}. Seite</strong></div>` : '';

  const row = (s, i, cls) => {
    const h = stepHeight(p, s, all);
    const ht = h ? `<span class="kp-h">${heightText(h)}</span>` : '';
    const mark = cls === 'done' ? icon('check') : `<span>${i + 1}</span>`;
    return `<li class="ks ${cls}"><button type="button" class="ks-btn" data-c="kp-view" data-step="${s.id}">
      <span class="ks-n">${mark}</span><span class="ks-t"><span class="ks-title">${esc(s.title)}</span>${cls === 'next' ? ht : ''}</span></button></li>`;
  };

  // Frühere erledigte Schritte zusammenfassen, die letzten beiden immer zeigen
  const before = steps.slice(0, curIdx);
  const hidden = showAllDone ? 0 : Math.max(0, before.length - 2);
  let html = '';
  if (hidden) html += `<li class="ks more"><button type="button" class="ks-btn" data-c="kp-more"><span class="ks-n">${icon('check')}</span><span class="ks-t">${hidden} frühere ${hidden === 1 ? 'Schritt' : 'Schritte'} erledigt · zeigen</span></button></li>`;
  before.forEach((s, i) => { if (i >= hidden) html += row(s, i, doneNow(part, s) ? 'done' : 'next'); });
  if (showAllDone && before.length > 2) html += `<li class="ks more"><button type="button" class="ks-btn" data-c="kp-more"><span class="ks-n"></span><span class="ks-t">Weniger zeigen</span></button></li>`;

  if (cur) {
    const nr = curIdx + 1;
    const place = placeName(cur, nr);
    const headline = /^Schritt /.test(place) ? cur.title : place;
    // 1) Braunes Kästchen: Text aus der Anleitung (bzw. korrigiert); bei Verweisen der Text vom anderen Teil
    const src = cur.src || {};
    const ins = src.ins ? p.instructions.find((x) => x.id === src.ins) : null;
    const ref = refSteps(p, part, cur);
    const refBlock = !ref ? ''
      : ref.steps.length && !ref.whole ? `<div class="kp-ref-head kp-sub">Beim ${esc(partDat(ref.name))} steht:</div>${ref.steps.map((x) => `<p>${esc(refText(x))}</p>`).join('')}`
      : ref.whole && ref.steps.length ? `<button type="button" class="btn small kp-copy" data-c="kp-copy" data-step="${cur.id}">${icon('plus')}<span>Die ${ref.steps.length} Schritte vom ${esc(partDat(ref.name))} in den Fahrplan übernehmen${ref.mirror ? ' (gegengleich)' : ''}</span></button>`
      : `<p class="kp-note">Die Angaben dazu stehen beim ${esc(partDat(ref.name))}${ref.other ? ', dort passt aber kein Schritt' : ' – dieses Teil gibt es im Projekt noch nicht'}. Bitte dort nachsehen.</p>`;
    const origHtml = `<div class="kp-orig">
      <div class="kp-ref-head">${src.fixed ? 'Von dir korrigiert' : src.raw ? `Anleitung${src.page ? ` · Seite ${src.page}` : ''}` : 'Dein Text'}</div>
      <p>${esc(refText(cur))}</p>
      ${src.fixed && src.orig ? `<details class="kp-was"><summary>Vorher gelesen</summary><p>${esc(src.orig)}</p>
        <button type="button" class="btn small" data-c="kp-restore" data-step="${cur.id}">${icon('reset')}<span>Wieder den alten Text nehmen</span></button></details>` : ''}
      ${refBlock}
      <div class="kp-orig-btns"><button type="button" class="btn small" data-c="kp-fix" data-step="${cur.id}">${icon('edit')}<span>Korrigieren</span></button>
        ${ins ? `<button type="button" class="btn small" data-c="kp-pdf" data-step="${cur.id}">${icon('pdf')}<span>In der PDF zeigen</span></button>` : ''}</div>
    </div>`;
    // 2) Jetzt stricken: bis wohin (Höhe) und die Ab-/Zunahmen
    const todo = [];
    const mine = (t) => { const x = sizedText(p, t); return x && x.trim() !== t.trim() ? x.trim() : null; };
    const forSize = mine(refText(cur)) || (ref && !ref.whole && ref.steps.length === 1 ? mine(refText(ref.steps[0])) : null);
    if (forSize) todo.push(`<div class="kp-size">Für deine Größe (${(p.patternSize ?? 0) + 1}.): „${esc(forSize)}“</div>`);
    if (cur.from && cur.from.mirror) todo.push(`<div class="kp-line">Gegengleich zum ${esc(partDat(cur.from.part))}: alles am anderen Rand.</div>`);
    const hs = heightState(p, part);
    const h = stepHeight(p, cur, all);
    if (hs && hs.place && hs.place.step === cur) todo.push(kpHeightHtml(p, part, hs));
    else if (h) todo.push(`<div class="kp-line">${icon('ruler')}<span>Beginnt ${heightText(h)}</span></div>`);
    if (rem && rem.step === cur && !(hs && hs.place && hs.place.step === cur)) {
      const left = rem.unit === 'cm' ? `${fmt(rem.remaining)} cm` : `${Math.round(rem.remaining)} ${rowWord(part, Math.round(rem.remaining) !== 1)}`;
      todo.push(rem.reached ? `<div class="kp-alarm">Jetzt ${esc(/^Schritt /.test(place) ? `Schritt ${nr}` : place)} beginnen</div>` : `<div class="kp-dist">Noch ${left}</div>`);
    }
    const shape = shapeCardHtml(p, part);
    if (shape) todo.push(shape);
    const st = shapingState(p, part);
    // „Schritt erledigt“ nur, wenn es keinen Ablauf zum Abhaken gibt. Mit Ablauf: einzelne Abnahmen abhaken,
    // am Ende erscheint der Knopf im Ablauf selbst; ganzen Schritt vorher abschließen geht im Fenster „Ablauf“.
    const shapeDoneBtn = !!(st && !st.unsure && !st.off);
    html += `<li class="ks kp-current">
      <div class="here">Hier bist du · Schritt ${nr} von ${steps.length}${sideLabel(part, cur)}</div>
      <button type="button" class="kp-title" data-c="kp-view" data-step="${cur.id}">${esc(headline)}</button>
      ${origHtml}
      ${todo.length ? `<div class="kp-do"><div class="kp-ref-head">Jetzt stricken</div>${todo.join('')}</div>` : ''}
      ${shapeDoneBtn ? '' : `<button class="btn primary big kp-done" data-c="step-done" data-step="${cur.id}">${icon('check')}<span>Schritt ${nr} erledigt${isSideStep(part, cur) ? ` (${curSide(part)}. Seite)` : ''}</span></button>`}
    </li>`;
    steps.slice(curIdx + 1).forEach((s, k) => { html += row(s, curIdx + 1 + k, 'next'); });
  } else {
    html += `<li class="ks kp-current"><div class="log-hint ok">Alle Schritte für „${esc(part.name)}“ erledigt ✓</div></li>`;
  }

  return `<div class="card kplan">
    <div class="rem-head">${icon('list')}<span>Fahrplan · ${esc(part.name)}</span><span class="pill">${doneCount}/${steps.length}</span></div>
    ${sideNote}
    <ol class="kp-list">${html}</ol>
  </div>`;
}

// Großes, einfaches Fenster zum Eintragen der gemessenen Höhe
function measureDialog(p, part) {
  const hn = heightNow(p, part);
  let v = hn ? Math.round(hn.cm * 2) / 2 : 0;
  const show = (el) => { el.querySelector('#ms-in').value = v ? fmt(v) : ''; };
  return modal({
    title: 'Nachmessen',
    body: `
      <div class="ms-help">${icon('ruler')}<p>Leg das Teil flach hin. Miss <strong>ganz unten am Anschlag</strong> (mit Bündchen) bis <strong>zur Nadel</strong>, an der Seite.</p></div>
      <div class="ms-row">
        <button type="button" class="btn round-btn" data-m="-0.5" aria-label="0,5 cm weniger">${icon('minus')}</button>
        <label class="ms-val"><input type="text" inputmode="decimal" id="ms-in" placeholder="0" aria-label="Höhe in cm"><span>cm</span></label>
        <button type="button" class="btn round-btn primary" data-m="0.5" aria-label="0,5 cm mehr">${icon('plus')}</button>
      </div>`,
    actions: [
      { label: 'Abbrechen', value: null },
      {
        label: 'Speichern', kind: 'primary big',
        handler: (el) => {
          const n = num(el.querySelector('#ms-in').value);
          if (!(n > 0 && n < 300)) { toast('Bitte gib die gemessene Höhe in cm ein.'); return false; }
          return Math.round(n * 10) / 10;
        },
      },
    ],
    onMount: (el) => {
      show(el);
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-m]');
        if (!b) return;
        v = Math.max(0, Math.round(((num(el.querySelector('#ms-in').value) || 0) + Number(b.dataset.m)) * 10) / 10);
        show(el);
      });
      const i = el.querySelector('#ms-in');
      i.addEventListener('focus', () => i.select());
    },
  }).then(async (cm) => {
    if (!cm) return false;
    part.measure = { cm, at: Date.now(), rowsAt: part.rows || 0 };
    if (part.mode === 'cm') part.cm = cm;
    await save(p);
    toast(`${fmt(cm)} cm gespeichert`);
    return true;
  });
}

// =====================================================================
// MASCHEN ABZÄHLEN (Strichliste)
// Eigene Zählung pro Teil in part.stitchCheck = { tens, ones, target }.
// Ändert nichts am Reihenzähler, Protokoll oder an der Maschenzahl.
// =====================================================================
const tallyOf = (part) => {
  const t = part.stitchCheck || {};
  return { tens: Math.max(0, t.tens | 0), ones: Math.max(0, t.ones | 0), target: Number.isFinite(t.target) && t.target > 0 ? t.target : null };
};
const tallyTotal = (t) => t.tens * 10 + t.ones;

// Strichliste wie auf Papier: je 5 Striche ein Bündel mit Querstrich
function tallySvg(n) {
  if (!n) return '<p class="muted tally-empty">Noch keine Striche. Jeder Tipp auf „+10“ ist ein Strich.</p>';
  const groups = [];
  for (let g = 0; g < Math.ceil(n / 5); g++) {
    const k = Math.min(5, n - g * 5);
    let d = '';
    for (let i = 0; i < Math.min(k, 4); i++) d += `M${6 + i * 9} 4V40`;
    if (k === 5) d += 'M1 34L39 10';
    groups.push(`<svg class="tally-group" viewBox="0 0 40 44" aria-hidden="true"><path d="${d}"/></svg>`);
  }
  return `<div class="tally-list" aria-label="${n} Striche">${groups.join('')}</div>`;
}

// Vorschläge für das Ziel: mitgezählte Maschenzahl, Anschlag/Ergebnis laut Fahrplan
function tallySuggestions(p, part) {
  const out = [];
  const sc = stitchCount(part);
  if (sc !== null && sc > 0) out.push([sc, 'Maschenzahl']);
  const steps = part.steps || [];
  const i = steps.indexOf(curStepOf(part));
  const upto = i < 0 ? steps.length : i + 1; // aktueller Schritt zählt mit („161 M anschlagen“)
  const ch = stitchChain(p, steps, upto);
  if (ch && ch.count > 0 && !out.some(([n]) => n === ch.count)) out.push([ch.count, `laut Fahrplan, Schritt ${ch.nr}`]);
  return out;
}

function tallyDialog(p, part, onChange = () => {}) {
  const store = (t) => { part.stitchCheck = { tens: t.tens, ones: t.ones, target: t.target }; save(p); onChange(); };
  const sugg = tallySuggestions(p, part);
  {
    // Ziel einmal vorschlagen, wenn noch keins gesetzt ist
    const t = tallyOf(part);
    if (t.target === null && sugg.length && !part.stitchCheck) store({ ...t, target: sugg[0][0] });
  }
  const statusHtml = (t) => {
    const n = tallyTotal(t);
    if (t.target === null) return '';
    const d = t.target - n;
    if (d === 0) return '<div class="tally-status ok">Stimmt! ✓</div>';
    if (d < 0) return `<div class="tally-status bad">${-d} M zu viel</div>`;
    return `<div class="tally-status open">noch ${d} M${n ? `<small>Bist du fertig mit Zählen, sind es ${d} M zu wenig.</small>` : ''}</div>`;
  };
  const bodyHtml = () => {
    const t = tallyOf(part);
    const n = tallyTotal(t);
    return `
      <div class="tally-sum"><strong>${n}</strong><span>M</span>${t.target !== null ? `<em>von ${t.target}</em>` : ''}</div>
      <div class="tally-zero"><button type="button" class="btn small" data-t="reset" ${n ? '' : 'disabled'}>${icon('reset')}<span>Auf 0 setzen</span></button></div>
      ${statusHtml(t)}
      <button type="button" class="btn-huge tally-plus" data-t="+10">${icon('plus')}<span>10</span></button>
      <div class="tally-small">
        <button type="button" class="btn big" data-t="-10" ${t.tens ? '' : 'disabled'}>−10</button>
        <button type="button" class="btn big" data-t="-1" ${t.ones ? '' : 'disabled'}>−1</button>
        <button type="button" class="btn big primary" data-t="+1">+1</button>
      </div>
      <div class="tally-box">
        <div class="tally-head"><span>Strichliste</span><span>${t.tens} ${t.tens === 1 ? 'Strich' : 'Striche'} = ${t.tens * 10} M${t.ones ? ` · Rest ${t.ones} M` : ''}</span></div>
        ${tallySvg(t.tens)}
      </div>
      <div class="field tally-target"><span>Ziel (optional)</span>
        <div class="tally-target-row">
          <input type="text" inputmode="numeric" id="tl-target" value="${t.target ?? ''}" placeholder="z. B. 161" autocomplete="off" aria-label="Ziel in Maschen">
          <span>M</span>
          ${t.target !== null ? '<button type="button" class="btn small" data-t="no-target">Ohne Ziel</button>' : ''}
        </div>
        ${sugg.length ? `<div class="chips">${sugg.map(([v, l]) => `<button type="button" class="chip ${t.target === v ? 'on' : ''}" data-target="${v}">${v} M · ${esc(l)}</button>`).join('')}</div>` : ''}
      </div>`;
  };
  return modal({
    title: `Maschen zählen · ${esc(part.name)}`,
    wide: true,
    body: '<div id="tally"></div>',
    actions: [{ label: 'Fertig', kind: 'primary', value: null }],
    onMount: (el) => {
      const box = el.querySelector('#tally');
      const render = () => {
        // Eingabe im Zielfeld nicht unterbrechen
        const focused = document.activeElement && document.activeElement.id === 'tl-target';
        box.innerHTML = bodyHtml();
        if (focused) { const i = box.querySelector('#tl-target'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
      };
      const buzz = () => { try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) { /* egal */ } };
      box.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-t], [data-target]');
        if (!b || b.disabled) return;
        const t = tallyOf(part);
        if (b.dataset.target) { t.target = +b.dataset.target; store(t); return render(); }
        switch (b.dataset.t) {
          case '+10': t.tens += 1; buzz(); break;
          case '-10': if (t.tens) t.tens -= 1; break;
          case '+1': t.ones += 1; buzz(); break;
          case '-1': if (t.ones) t.ones -= 1; break;
          case 'no-target': t.target = null; break;
          case 'reset':
            if (!(await confirmBox('Auf 0 setzen?', `Die Zählung (${tallyTotal(t)} M) wird auf 0 gesetzt. Das Ziel, der Reihenzähler, das Protokoll und die Maschenzahl bleiben unverändert.`, 'Auf 0 setzen', true))) return;
            t.tens = 0; t.ones = 0;
            break;
          default: return;
        }
        store(t);
        render();
      });
      box.addEventListener('change', (e) => {
        if (e.target.id !== 'tl-target') return;
        const t = tallyOf(part);
        const v = Math.round(num(e.target.value));
        t.target = v > 0 ? v : null;
        store(t);
        render();
      });
      box.addEventListener('keydown', (e) => { if (e.target.id === 'tl-target' && e.key === 'Enter') e.target.blur(); });
      render();
    },
  });
}

// =====================================================================
// SCHRITTE AUS DER ANLEITUNG ÜBERNEHMEN
// =====================================================================
const importSources = (p) => p.instructions.filter((i) => i.type === 'pdf' || (i.type === 'text' && i.text && i.text.trim()));

// Passt ein Abschnitt der Anleitung zu einem Teil? („Ärmel“ ↔ „Linker Ärmel“, „Rücken“ ↔ „Rückenteil“)
const NAME_FILL = new Set(['linker', 'linke', 'linkes', 'rechter', 'rechte', 'rechtes', 'links', 'rechts', 'der', 'die', 'das', 'und', 'für', 'mit']);
function sectionMatchesPart(sec, partName) {
  const same = (w) => (/^(ausarbeit|fertigstell|zusammennäh|finish)/.test(w) ? 'fertig' : w.replace(/fuss/, 'fuß'));
  const lw = (x) => x.toLowerCase().replace(/[^a-zäöüß ]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !NAME_FILL.has(w)).map(same);
  const a = lw(sec);
  const b = lw(partName);
  if (!a.length || !b.length) return false;
  return a.some((x) => b.some((y) => x === y || x.startsWith(y) || y.startsWith(x)));
}

// Zeigt die erkannten Schritte zum Auswählen. Gibt die Zahl der übernommenen Schritte zurück.
function importDialog(p, part) {
  const srcs = importSources(p);
  let items = [];
  let curSrc = null;
  let sizes = null;
  let size = -1;
  let perSection = false;
  let onlyPart = false;
  let matchSecs = [];
  // Alle Teile, die zu einem Abschnitt passen („Ärmel“ → „Linker Ärmel“, „Rechter Ärmel“)
  const partsFor = (sec) => p.parts.filter((x) => sectionMatchesPart(sec, x.name));
  const ssel = p.view && p.view.sel && srcs.find((i) => i.id === p.view.sel[i.type]);
  return modal({
    title: 'Schritte aus Anleitung',
    wide: true,
    body: `
      ${srcs.length > 1 ? `<label class="field"><span>Anleitung</span><select id="im-src">${srcs.map((i) => `<option value="${i.id}" ${ssel === i ? 'selected' : ''}>${esc(i.title)}</option>`).join('')}</select></label>` : ''}
      <div id="im-opts"></div>
      <div id="im-list" class="im-list"><div class="loading">Anleitung wird gelesen …</div></div>`,
    actions: [
      { label: 'Abbrechen', value: null },
      {
        label: 'Übernehmen', kind: 'primary',
        handler: (el) => {
          const picked = [...el.querySelectorAll('.im-step input:checked')].map((c) => items[+c.dataset.k]);
          if (!picked.length) { toast('Bitte wähle mindestens einen Schritt aus.'); return false; }
          const target = el.querySelector('#im-part') ? el.querySelector('#im-part').value : part.id;
          let firstPart = null;
          let added = 0;
          for (const it of picked) {
            let dest;
            let dests;
            if (perSection && it.section) {
              dests = partsFor(it.section);
              if (!dests.length) { const np = newPart(it.section); p.parts.push(np); dests = [np]; }
            } else dests = [p.parts.find((x) => x.id === target) || part];
            if (!firstPart) firstPart = dests[0];
            const st = stepForSize(it, size, sizes && sizes.length);
            dests.forEach((dest) => {
              if (dest.steps.some((x) => x.title === st.title && x.desc === st.desc)) return; // schon vorhanden
              dest.steps.push({ id: uid(), title: st.title, desc: st.desc, done: false, reminder: null, src: { ins: curSrc ? curSrc.id : null, page: it.page || null, raw: it.raw || null } });
              added += 1;
            });
          }
          if (firstPart) p.currentPartId = firstPart.id;
          if (!added) toast('Diese Schritte sind schon im Fahrplan.');
          return added || null;
        },
      },
    ],
    onMount: (el) => {
      const list = el.querySelector('#im-list');
      const opts = el.querySelector('#im-opts');
      const okBtn = el.querySelector('.modal-actions [data-i="1"]');
      const sections = () => [...new Set(items.filter((x) => x.type === 'step' && x.section && !x.info).map((x) => x.section))];
      const updateCount = () => {
        const n = el.querySelectorAll('.im-step input:checked').length;
        const ps = el.querySelector('#im-part');
        const tp = ps ? p.parts.find((x) => x.id === ps.value) : null;
        const where = perSection && !onlyPart ? ' in passende Teile' : tp ? ` zu „${tp.name}“` : '';
        okBtn.textContent = `${n === 1 ? '1 Schritt' : `${n} Schritte`}${where} übernehmen`;
        okBtn.disabled = !n;
        const c = el.querySelector('#im-count');
        if (c) c.textContent = `${n} von ${el.querySelectorAll('.im-step').length} ausgewählt`;
      };
      const renderOpts = () => {
        const secs = sections().filter((x) => items.some((y) => y.section === x && y.checked));
        opts.innerHTML = `
          ${sizes ? `<label class="field"><span>Größe für dieses Projekt</span><select id="im-size"><option value="-1">Alle Größen anzeigen</option>${sizes.map((x, i) => `<option value="${i}" ${i === size ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>` : ''}
          <div class="field"><span>Hinzufügen zu</span>
            ${secs.length > 1 && !onlyPart ? `<div class="segmented" id="im-mode"><button type="button" data-m="one" class="${perSection ? '' : 'on'}">Einem Teil</button><button type="button" data-m="sec" class="${perSection ? 'on' : ''}">Je Abschnitt ein Teil</button></div>` : ''}
            ${perSection && !onlyPart
              ? '<small class="muted">Jeder Schritt kommt in das passende Teil (z. B. „Ärmel“ in „Linker Ärmel“ und „Rechter Ärmel“). Fehlende Teile werden angelegt.</small>'
              : `<select id="im-part">${p.parts.map((x) => `<option value="${x.id}" ${x.id === part.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`}
          </div>`;
      };
      const renderList = () => {
        const n = sizes && sizes.length;
        let html = '';
        if (matchSecs.length) {
          html += onlyPart
            ? `<div class="im-filter">${icon('list')}<span>Nur der Abschnitt ${matchSecs.map((x) => `„${esc(x)}“`).join(', ')} für „${esc(part.name)}“</span><button type="button" class="btn small" data-only="0">Ganze Anleitung</button></div>`
            : `<div class="im-filter">${icon('list')}<span>Ganze Anleitung</span><button type="button" class="btn small" data-only="1">Nur ${matchSecs.map((x) => `„${esc(x)}“`).join(', ')}</button></div>`;
        }
        html += `<div class="im-top"><span id="im-count"></span><button type="button" class="btn small" data-all="0">Keine</button></div>`;
        items.forEach((it, k) => {
          if (onlyPart && !matchSecs.includes(it.type === 'section' ? it.title : it.section)) return;
          if (it.type === 'section') {
            html += `<div class="im-sec"><span>${esc(it.title)}${it.info ? ' <small>· Info</small>' : ''}</span><button type="button" class="btn small" data-sec="${k}">Alle</button></div>`;
          } else {
            const { title, desc } = stepForSize(it, size, n);
            html += `<label class="im-step"><input type="checkbox" data-k="${k}" ${it.checked ? 'checked' : ''}><span><strong>${esc(title)}</strong>${desc && desc !== title ? `<small>${esc(desc)}</small>` : ''}</span>${it.page ? `<span class="im-page">S. ${it.page}</span>` : ''}</label>`;
          }
        });
        list.innerHTML = html;
        updateCount();
      };
      const load = async (src) => {
        curSrc = src;
        list.innerHTML = '<div class="loading">Anleitung wird gelesen …</div>';
        okBtn.disabled = true;
        let lines;
        try {
          lines = src.type === 'pdf' ? await pdfLines(await getDoc(src.fileId)) : textLines(src.text);
        } catch (e) {
          list.innerHTML = '<p class="im-msg">Die Anleitung konnte nicht gelesen werden.</p>';
          return;
        }
        const words = lines.reduce((a, l) => a + l.text.trim().split(/\s+/).length, 0);
        if (words < 15) {
          items = [];
          opts.innerHTML = '';
          list.innerHTML = `<p class="im-msg">In dieser PDF ist kein lesbarer Text. Wahrscheinlich wurde sie eingescannt oder fotografiert. Die Schritte musst du dann leider von Hand anlegen.</p>`;
          return;
        }
        items = suggestSteps(lines);
        sizes = detectSizes(lines);
        // Größe aus dem Projekt („Größe“ in Projekt bearbeiten) oder zuletzt gewählte Größe
        const norm = (x) => String(x || '').toLowerCase().replace(/\s/g, '');
        const fromProject = sizes ? sizes.findIndex((x) => norm(x) === norm(p.size)) : -1;
        size = fromProject >= 0 ? fromProject : sizes && p.patternSize != null && p.patternSize < sizes.length ? p.patternSize : -1;
        matchSecs = sections().filter((x) => sectionMatchesPart(x, part.name));
        onlyPart = matchSecs.length > 0;
        if (onlyPart) items.forEach((x) => { if (x.type === 'step' && matchSecs.includes(x.section)) x.checked = true; });
        perSection = !onlyPart && sections().filter((x) => items.some((y) => y.section === x && y.checked)).length > 1;
        if (!items.some((x) => x.type === 'step')) {
          opts.innerHTML = '';
          list.innerHTML = '<p class="im-msg">In dieser Anleitung wurden keine Schritte erkannt. Du kannst im Stricken-Bildschirm Text in der PDF markieren und mit „Als Schritt übernehmen“ einzeln holen.</p>';
          return;
        }
        renderOpts();
        renderList();
      };
      el.addEventListener('change', (e) => {
        if (e.target.id === 'im-src') load(srcs.find((i) => i.id === e.target.value));
        else if (e.target.id === 'im-size') {
          size = +e.target.value;
          p.patternSize = size >= 0 ? size : null;
          if (size >= 0 && !String(p.size || '').trim()) p.size = sizes[size]; // Größe im Projekt eintragen
          save(p);
          renderList();
        }
        else if (e.target.matches('.im-step input')) { items[+e.target.dataset.k].checked = e.target.checked; updateCount(); }
        else if (e.target.id === 'im-part') updateCount();
      });
      el.addEventListener('click', (e) => {
        const m = e.target.closest('[data-m]');
        if (m) { perSection = m.dataset.m === 'sec'; renderOpts(); updateCount(); return; }
        const only = e.target.closest('[data-only]');
        if (only) { onlyPart = only.dataset.only === '1'; if (onlyPart) perSection = false; renderOpts(); renderList(); return; }
        const sec = e.target.closest('[data-sec]');
        const all = e.target.closest('[data-all]');
        if (sec || all) {
          const k0 = sec ? +sec.dataset.sec : -1;
          const boxes = [];
          for (let k = k0 + 1; k < items.length; k++) {
            if (sec && items[k].type === 'section') break;
            if (items[k].type === 'step' && (!onlyPart || matchSecs.includes(items[k].section))) boxes.push(k);
          }
          const on = sec ? !boxes.every((k) => items[k].checked) : false;
          boxes.forEach((k) => { items[k].checked = on; });
          el.querySelectorAll('.im-step input').forEach((c) => { c.checked = !!items[+c.dataset.k].checked; });
          updateCount();
        }
      });
      load(ssel || srcs[0]);
    },
  });
}

// Schritt zum Lesen anzeigen: ganzer Text groß, dazu Höhe, Maschenzahl und passende Knöpfe.
// Gibt 'edit', 'toggle', 'pdf', 'ablauf' oder null zurück.
function stepViewDialog(p, part, s) {
  const nr = part.steps.indexOf(s) + 1;
  const text = stepText(s).trim();
  const allSteps = p.parts.flatMap((x) => x.steps || []);
  const h = stepHeight(p, s, allSteps);
  const sh = parseShaping(p, s);
  const info = [];
  if (h && h.total !== null) info.push(`${icon('ruler')}<span>Beginnt <strong>bei ${fmt(h.total)} cm ab Anschlag</strong>${h.from === 'muster' ? ` (${fmt(h.cm)} cm ${esc(h.muster)} + ${fmt(h.rib)} cm Bündchen)` : ''}</span>`);
  else if (h && h.from === 'muster') info.push(`${icon('ruler')}<span>Beginnt bei ${fmt(h.cm)} cm ${esc(h.muster)} <strong>plus Höhe des Bündchens</strong></span>`);
  if (sh && sh.events && sh.before !== null) info.push(`${icon('tally')}<span>Maschen: <strong>${sh.before} M → ${sh.after === 0 ? 'alle abgekettet' : `${sh.after} M`}</strong></span>`);
  else if (sh && sh.unsure) info.push(`<span class="sv-warn">⚠</span><span>${esc(sh.unsure)}</span>`);
  if (s.reminder) info.push(`${icon('bell')}<span>Erinnerung ${reminderLabel(p, s.reminder)}</span>`);
  const src = s.src || null;
  const ins = src && src.ins ? p.instructions.find((x) => x.id === src.ins) : null;
  const orig = src && src.raw && src.raw.trim() !== text ? src.raw.trim() : null;
  const dn = doneNow(part, s);
  const current = !dn && curStepOf(part) === s;
  const hasAblauf = current && sh && sh.events && sh.events.length && !s.shapeOff;
  return modal({
    title: `Schritt ${nr}${sideLabel(part, s)}${dn ? ' · erledigt ✓' : current ? ' · hier bist du' : ''}`,
    wide: true,
    body: `
      <div class="sv-text">${esc(text)}</div>
      ${info.length ? `<ul class="sv-info">${info.map((x) => `<li>${x}</li>`).join('')}</ul>` : ''}
      ${orig ? `<details class="share-help"><summary>Originaltext aus der Anleitung (alle Größen)</summary><p>${esc(orig)}</p></details>` : ''}
      ${s.src && s.src.fixed ? `<div class="log-hint ok">Von dir korrigiert</div>` : ''}
      ${s.src && s.src.fixed && s.src.orig ? `<details class="share-help"><summary>Vorher gelesen</summary><p>${esc(s.src.orig)}</p></details>` : ''}
      ${`<div class="stack sv-btns">
        ${hasAblauf ? `<button type="button" class="btn big" data-v="ablauf">${icon('next')}<span>Weiterstricken (Ablauf)</span></button>` : ''}
        <button type="button" class="btn big" data-v="fix">${icon('edit')}<span>Text korrigieren</span></button>
        ${ins ? `<button type="button" class="btn big" data-v="pdf">${icon('pdf')}<span>In der PDF zeigen${src.page ? ` (Seite ${src.page})` : ''}</span></button>` : ''}
      </div>`}`,
    actions: [
      { label: 'Bearbeiten', kind: 'left', value: 'edit' },
      { label: 'Schließen', value: null },
      { label: dn ? 'Wieder öffnen' : `Schritt erledigt${isSideStep(part, s) ? ` (${curSide(part)}. Seite)` : ''} ✓`, kind: 'primary', value: 'toggle' },
    ],
    onMount: (el, close) => el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (b) close(b.dataset.v);
    }),
  });
}

// Schritt anlegen/bearbeiten. Gibt true, 'delete' oder null zurück.
function stepDialog(p, part, s, isNew = false) {
  const r = s.reminder || {};
  const type = r.type || 'none';
  const curPos = part.mode === 'cm' ? (part.cm || 0) : (part.rows || 0);
  const repUnit = r.unit || (part.mode === 'cm' ? 'cm' : 'row');
  return modal({
    title: isNew ? 'Neuer Schritt' : 'Schritt bearbeiten',
    wide: true,
    body: `
      <label class="field"><span>Titel *</span><input type="text" id="sd-title" value="${esc(s.title)}" placeholder="z. B. Abnahmen Armausschnitt"></label>
      <label class="field"><span>Beschreibung</span><textarea id="sd-desc" rows="${Math.max(3, Math.min(12, Math.ceil((s.desc || '').length / 38) + 1))}" placeholder="Was genau ist zu tun?">${esc(s.desc)}</textarea></label>
      <div class="field"><span>Erinnerung</span>
        <div class="segmented" id="sd-type">
          ${[['none', 'Keine'], ['cm', 'Bei cm'], ['row', 'Bei Reihe'], ['repeat', 'Wiederkehrend']].map(([k, l]) => `<button type="button" data-t="${k}" class="${type === k ? 'on' : ''}">${l}</button>`).join('')}
        </div>
      </div>
      <div class="sd-box" data-box="cm"><label class="field inline"><span>bei</span><input type="text" inputmode="decimal" id="sd-cm" value="${type === 'cm' ? fmt(r.value) : ''}" placeholder="35"><span>cm</span></label></div>
      <div class="sd-box" data-box="row"><label class="field inline"><span>bei Reihe</span><input type="text" inputmode="numeric" id="sd-row" value="${type === 'row' ? r.value : ''}" placeholder="126"></label></div>
      <div class="sd-box" data-box="repeat">
        <div class="inline-wrap">
          <label class="field inline"><span>alle</span><input type="text" inputmode="decimal" id="sd-every" value="${type === 'repeat' ? fmt(r.every) : ''}" placeholder="8"></label>
          <div class="segmented small" id="sd-unit"><button type="button" data-u="row" class="${repUnit === 'row' ? 'on' : ''}">Reihen</button><button type="button" data-u="cm" class="${repUnit === 'cm' ? 'on' : ''}">cm</button></div>
          <label class="field inline"><input type="text" inputmode="numeric" id="sd-times" value="${type === 'repeat' ? r.times : ''}" placeholder="10"><span>-mal</span></label>
        </div>
        <label class="field inline"><span>gezählt ab</span><input type="text" inputmode="decimal" id="sd-start" value="${type === 'repeat' ? fmt(r.start || 0) : fmt(curPos)}"><span id="sd-start-unit"></span></label>
        <small class="muted">Beispiel: „alle 8 Reihen, 10-mal, gezählt ab Reihe 40“ erinnert dich in Reihe 48, 56, 64 …</small>
      </div>
      <div class="sd-preview" id="sd-preview"></div>`,
    actions: [
      ...(isNew ? [] : [{ label: 'Löschen', kind: 'danger-text left', handler: async () => ((await confirmBox('Schritt löschen?', `„${esc(s.title)}“ wird gelöscht.`, 'Löschen', true)) ? 'delete' : false) }]),
      { label: 'Abbrechen', value: null },
      {
        label: 'Speichern', kind: 'primary',
        handler: (el) => {
          const title = el.querySelector('#sd-title').value.trim();
          if (!title) { toast('Bitte gib dem Schritt einen Titel.'); return false; }
          const rem = readReminder(el);
          if (rem === false) return false;
          s.title = title;
          s.desc = el.querySelector('#sd-desc').value.trim();
          s.reminder = rem;
          return true;
        },
      },
    ],
    onMount: (el) => {
      let t = type;
      let unit = repUnit;
      const update = () => {
        el.querySelectorAll('.sd-box').forEach((b) => { b.hidden = b.dataset.box !== t; });
        el.querySelector('#sd-start-unit').textContent = unit === 'cm' ? 'cm' : '(Reihe)';
        const rem = readReminder(el, true);
        let txt = '';
        if (rem) {
          txt = reminderLabel(p, rem);
          if (rem.type === 'repeat') {
            const list = [];
            for (let i = 1; i <= Math.min(rem.times, 6); i++) list.push(fmt(rem.start + rem.every * i));
            txt += `<br><span class="muted">${unit === 'cm' ? 'bei' : 'in Reihe'} ${list.join(', ')}${rem.times > 6 ? ' …' : ''}${unit === 'cm' ? ' cm' : ''}</span>`;
          }
          if (!rowsPerCm(p)) txt += '<br><span class="muted">Tipp: Trage die Maschenprobe ein, dann rechnet die App cm und Reihen um.</span>';
        }
        el.querySelector('#sd-preview').innerHTML = txt ? `${icon('bell')}<div>${txt}</div>` : '';
      };
      el.dataset.unit = unit;
      el.dataset.type = t;
      el.querySelector('#sd-type').addEventListener('click', (e) => {
        const b = e.target.closest('[data-t]');
        if (!b) return;
        t = b.dataset.t; el.dataset.type = t;
        el.querySelectorAll('#sd-type button').forEach((x) => x.classList.toggle('on', x === b));
        update();
      });
      el.querySelector('#sd-unit').addEventListener('click', (e) => {
        const b = e.target.closest('[data-u]');
        if (!b) return;
        unit = b.dataset.u; el.dataset.unit = unit;
        el.querySelectorAll('#sd-unit button').forEach((x) => x.classList.toggle('on', x === b));
        update();
      });
      el.addEventListener('input', update);
      update();
      if (isNew) setTimeout(() => el.querySelector('#sd-title').focus(), 50);
    },
  });
}

// Liest die Erinnerung aus dem Dialog. quiet = keine Fehlermeldungen (für die Vorschau)
function readReminder(el, quiet = false) {
  const t = el.dataset.type;
  const fail = (msg) => { if (!quiet) toast(msg); return quiet ? null : false; };
  if (t === 'none') return null;
  if (t === 'cm') {
    const v = num(el.querySelector('#sd-cm').value);
    if (!(v > 0)) return fail('Bitte gib ein, bei wie vielen cm erinnert werden soll.');
    return { type: 'cm', value: Math.round(v * 10) / 10 };
  }
  if (t === 'row') {
    const v = num(el.querySelector('#sd-row').value);
    if (!(v > 0)) return fail('Bitte gib die Reihe ein.');
    return { type: 'row', value: Math.round(v) };
  }
  const unit = el.dataset.unit === 'cm' ? 'cm' : 'row';
  let every = num(el.querySelector('#sd-every').value);
  const times = Math.round(num(el.querySelector('#sd-times').value) || 0);
  let start = num(el.querySelector('#sd-start').value) || 0;
  if (!(every > 0)) return fail('Bitte gib ein, alle wie viele Reihen oder cm.');
  if (!(times >= 1)) return fail('Bitte gib ein, wie oft.');
  if (unit === 'row') { every = Math.round(every); start = Math.round(start); }
  return { type: 'repeat', unit, every, times, start: clamp(start, 0, 100000) };
}

start();
