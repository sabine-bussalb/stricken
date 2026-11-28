// Liest Ab- und Zunahmen aus dem Text eines Fahrplan-Schritts (ohne Browser-Abhängigkeiten, daher testbar).

// Wie viele Maschen ändert ein Eintrag? Beidseitig zählt doppelt.
export const logDelta = (e) => (e.kind === 'zu' ? 1 : e.kind === 'ab' || e.kind === 'kette' ? -1 : 0) * (e.count || 0) * (e.both ? 2 : 1);

// ---------- Ablauf aus der Anleitung lesen ----------
// „beids. 1x 8 M abk. = 145 M, dann in jeder 2. R 2x 4 M und 6x 1 M abk.“
// → einzelne Ereignisse mit relativer Reihe, Art und Maschenzahl.
// Grundsatz: Lieber „unsicher“ melden als falsch rechnen.

// Größenangaben: „8 (9 - 10)“ oder „8 (9) 10“ oder „8 (9) 10 (11) 12“
const SIZE_RE = /(\d+(?:,\d+)?x?)\s*\(\s*(\d+(?:,\d+)?x?(?:\s*[-–]\s*\d+(?:,\d+)?x?)*)\s*\)((?:\s+\d+(?:,\d+)?x?(?:\s*\(\s*\d+(?:,\d+)?x?\s*\)\s+\d+(?:,\d+)?x?)*)?)/g;
// Alle Werte einer Größenangabe; rest = true, wenn die Zahlen nach der Klammer dazugehören
function sizeVals(m) {
  const v = [m[1], ...m[2].split(/\s*[-–]\s*/)];
  if (v.length === 2 && m[3].trim()) return { v: [...v, ...m[3].trim().split(/[\s()]+/).filter(Boolean)], rest: true };
  return { v, rest: false };
}
function sizeCounts(text) {
  return [...text.matchAll(SIZE_RE)].map((m) => sizeVals(m).v.length);
}
function pickSize(text, i) {
  return text.replace(SIZE_RE, (...m) => {
    const { v, rest } = sizeVals(m);
    if (v[i] === undefined) return m[0];
    const x = rest && v.some((y) => /x$/.test(y)) ? 'x' : ''; // „3 (4) 5x“ → „4x“
    return (x ? v[i].replace(/x$/, '') + x : v[i]) + (rest ? '' : m[3]);
  });
}
export const stepText = (st) => (st ? (st.desc && st.desc.length >= (st.title || '').replace(/\s*…$/, '').length ? st.desc : `${st.title || ''} ${st.desc || ''}`) : '');

// Formulierungen, die sich nicht sicher in Reihen umrechnen lassen
const UNSURE = [
  [/mittler/i, 'Hier werden mittlere Maschen abgekettet und die Seiten getrennt gestrickt.'],
  [/getrennt|separat|jede seite für sich|beide seiten einzeln/i, 'Die Seiten werden getrennt gestrickt.'],
  [/abwechselnd/i, 'Der Abstand wechselt („abwechselnd“).'],
  [/gleichzeitig/i, 'Hier passiert etwas gleichzeitig.'],
  [/(?:jede[rn]?|alle)\s+(?:\d+(?:,\d+)?\.?\s*)?cm/i, 'Der Abstand ist in cm angegeben, nicht in Reihen.'],
  [/nach\s+(?:weiteren\s+)?\d+(?:,\d+)?\s*(?:cm|r\b|reihen|rd\b|runden)/i, 'Zwischendurch wird eine Strecke ohne Abnahmen gestrickt.'],
];

const SHAPE_RE = /(beids\.?|beidseitig\w*|an beiden seiten|an jeder seite)|(?:in\s+)?jede[rn]?\s+(?:(\d+)\.\s*)?(?:folg(?:\.|enden?)\s*)?(hinr\w*|rückr\w*|r\b|reihe\b|rd\b|runde\b)|alle\s+(\d+)\s*(?:r\b|reihen\b|rd\b|runden\b)|(\d+)\s*[x×]\s*(\d+)\s*m(?:aschen)?\b|=\s*(\d+)\s*m(?:aschen)?\b|(\d+)\s*m(?:aschen)?\.?(?=\s+(?:abk|abn|zun|aufn))|\b(abk\w*|abn\w*|zun\w*|aufn\w*)/gi;

export function parseShaping(p, st) {
  if (!st) return null;
  let text = stepText(st);
  const counts = sizeCounts(text);
  if (counts.length) {
    if (counts.some((c) => c !== counts[0])) return { unsure: 'Die Größenangaben in diesem Schritt sind nicht einheitlich.' };
    if (p.patternSize === null || p.patternSize === undefined || p.patternSize >= counts[0]) {
      const first = [...text.matchAll(SIZE_RE)][0];
      return { needSize: counts[0], sample: sizeVals(first).v };
    }
    text = pickSize(text, p.patternSize);
  }
  // Erklärungen in Klammern („(= 2 M re zus. stricken)“) gehören nicht zur Rechnung
  text = text.replace(/\([^)]*\)/g, ' ');
  if (!/\d+\s*[x×]?\s*\d*\s*m(?:aschen)?\b/i.test(text) || !/(abk|abn|zun|aufn)/i.test(text)) return null;
  for (const [re, why] of UNSURE) if (re.test(text)) return { unsure: why };

  let both = false;
  let every = null;
  const groups = [];
  const marks = [];
  const used = [];
  for (const m of text.matchAll(SHAPE_RE)) {
    if (m[1]) both = true;
    else if (m[3]) every = (m[2] ? +m[2] : 1) * (/^(hin|rück)/i.test(m[3]) ? 2 : 1);
    else if (m[4]) every = +m[4];
    else if (m[5]) { groups.push({ times: +m[5], count: +m[6], every, both, kind: null }); used.push([m.index, m.index + m[0].length]); }
    else if (m[7]) { marks.push({ at: groups.length, value: +m[7] }); used.push([m.index, m.index + m[0].length]); }
    else if (m[8]) { groups.push({ times: 1, count: +m[8], every, both, kind: null }); used.push([m.index, m.index + m[0].length]); }
    else if (m[9]) {
      const w = m[9].toLowerCase();
      const kind = /^abk/.test(w) ? 'kette' : /^(zun|aufn)/.test(w) ? 'zu' : 'ab';
      groups.forEach((g) => { if (!g.kind) g.kind = kind; });
    }
  }
  // Jede Maschenangabe muss verstanden worden sein
  for (const m of text.matchAll(/\d+\s*m(?:aschen)?\b/gi)) {
    if (!used.some(([a, b]) => m.index >= a && m.index < b)) return { unsure: `„${m[0]}“ kann die App nicht zuordnen.` };
  }
  if (groups.some((g) => !g.kind)) return { unsure: 'Nicht klar, ob ab- oder zugenommen wird.' };
  if (groups.some((g) => g.times < 1 || g.times > 60 || g.count < 1 || g.count > 60)) return { unsure: 'Ungewöhnliche Zahlen im Text.' };
  if (groups.some((g) => g.kind === 'kette' && g.both && g.every && g.every % 2)) return { unsure: 'Beidseitiges Abketten mit ungeradem Reihenabstand.' };
  if (!groups.length) return null;

  // Ereignisse erzeugen. Abketten geht nur am Reihenanfang: beidseitig = erst die eine
  // Seite (Reihe r), dann die andere (Reihe r+1). Abnahmen/Zunahmen beidseitig = in einer Reihe.
  const events = [];
  let sideA = -1;
  let pos = -1;
  groups.forEach((g, gi) => {
    for (let k = 0; k < g.times; k++) {
      const step = g.every || 2;
      if (g.kind === 'kette' && g.both) {
        const a = sideA < 0 ? (pos < 0 ? 0 : pos + step) : sideA + step;
        sideA = a;
        events.push({ row: a + 1, kind: 'kette', count: g.count, both: false, g: gi });
        events.push({ row: a + 2, kind: 'kette', count: g.count, both: false, g: gi });
        pos = a + 1;
      } else {
        pos = pos < 0 ? 0 : pos + step;
        events.push({ row: pos + 1, kind: g.kind, count: g.count, both: g.both && g.kind !== 'kette', g: gi });
        sideA = -1;
      }
    }
  });
  events.sort((x, y) => x.row - y.row);

  // Maschenzahl: aus dem ersten „= N M“ zurückrechnen und alle weiteren „= N M“ prüfen
  const gDelta = (g) => logDelta({ kind: g.kind, count: g.count * g.times, both: g.both });
  const upTo = (n) => groups.slice(0, n).reduce((a, g) => a + gDelta(g), 0);
  let before = null;
  if (marks.length) {
    before = marks[0].value - upTo(marks[0].at);
    for (const mk of marks.slice(1)) {
      const calc = before + upTo(mk.at);
      if (calc !== mk.value) return { unsure: `Die App kommt auf ${calc} M, die Anleitung sagt ${mk.value} M.` };
    }
    if (before <= 0) return { unsure: 'Die Maschenzahl ergibt keinen Sinn.' };
  }
  const after = before !== null ? before + upTo(groups.length) : null;
  return { events, before, after, text };
}
