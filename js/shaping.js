// Liest Ab- und Zunahmen aus dem Text eines Fahrplan-Schritts (ohne Browser-Abhängigkeiten, daher testbar).
// Beispiel: „beids. 1x 8 M abk. = 145 M, dann in jeder 2. R 2x 4 M und 6x 1 M abn.“
// → einzelne Ereignisse mit relativer Reihe, Art und Maschenzahl.
// Grundsatz: Lieber „unsicher“ melden als falsch rechnen. Prüfungen: tests/ablauf.test.mjs

// Wie viele Maschen ändert ein Eintrag? Beidseitig zählt doppelt.
export const logDelta = (e) => (e.kind === 'zu' ? 1 : e.kind === 'ab' || e.kind === 'kette' ? -1 : 0) * (e.count || 0) * (e.both ? 2 : 1);

// ---------- Größen ----------
// Zahlen: „8 (9 - 10)“, „8 (9) 10“, „8 (9) 10 (11) 12“, auch mit „x“: „6x (6x - 8x)“
const SIZE_RE = /(\d+(?:,\d+)?x?)\s*\(\s*(\d+(?:,\d+)?x?(?:\s*[-–]\s*\d+(?:,\d+)?x?)*)\s*\)((?:\s+\d+(?:,\d+)?x?(?:\s*\(\s*\d+(?:,\d+)?x?\s*\)\s+\d+(?:,\d+)?x?)*)?)/g;
function sizeVals(m) {
  const v = [m[1], ...m[2].split(/\s*[-–]\s*/)];
  if (v.length === 2 && m[3].trim()) return { v: [...v, ...m[3].trim().split(/[\s()]+/).filter(Boolean)], rest: true };
  return { v, rest: false };
}
function pickNumbers(text, i) {
  return text.replace(SIZE_RE, (...m) => {
    const { v, rest } = sizeVals(m);
    if (v[i] === undefined) return m[0];
    const x = rest && v.some((y) => /x$/.test(y)) ? 'x' : ''; // „3 (4) 5x“ → „4x“
    return (x ? v[i].replace(/x$/, '') + x : v[i]) + (rest ? '' : m[3]);
  });
}

// Ganze Satzteile je Größe: „in jeder 8. R 16x 1 M (in jeder 8. R 10x 1 M, in jeder 6. R 8x 1 M - in jeder 6. R 20x 1 M)“
// oder „2x 7 und 2x 8 M (2x 8 und 2x 9 M - 4x 9 M)“. Der Teil vor der Klammer gilt für die erste Größe.
const PHRASE_RE = /\(([^()]*[a-zäöüß][^()]*\s[-–]\s[^()]*)\)/gi;
const shapeOf = (s) => s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\d+(?:,\d+)?/g, '\\d+(?:,\\d+)?').replace(/\s+/g, '\\s*');
function phraseAlternatives(text) {
  const out = [];
  for (const m of text.matchAll(PHRASE_RE)) {
    if (/^\s*=/.test(m[1]) || !/\d/.test(m[1])) continue; // Erklärung wie „(= 2 M re zus.)“
    const alts = m[1].split(/\s+[-–]\s+/).map((x) => x.trim());
    const before = text.slice(0, m.index);
    let start = -1;
    const lead = alts[0].match(/^[a-zäöüß][a-zäöüß\s.]*?(?=\s*\d)/i);
    if (lead) {
      // Satzteil beginnt mit denselben Worten wie die Alternative (z. B. „in jeder“)
      start = before.toLowerCase().lastIndexOf(lead[0].trim().toLowerCase());
    } else {
      // Satzteil hat dieselbe Form wie die Alternative (z. B. „2x 7 und 2x 8 M“)
      const f = before.match(new RegExp(`(${shapeOf(alts[0])})\\s*$`, 'i'));
      if (f) start = f.index;
    }
    out.push({ index: m.index, end: m.index + m[0].length, start, first: start >= 0 ? before.slice(start).trim() : null, alts });
  }
  return out;
}
function pickPhrases(text, i) {
  const list = phraseAlternatives(text);
  if (list.some((x) => x.start < 0)) return null;
  let out = text;
  for (const x of list.reverse()) {
    const choice = i === 0 ? x.first : x.alts[i - 1];
    out = `${out.slice(0, x.start)}${choice} ${out.slice(x.end)}`;
  }
  return out;
}
function sizeInfo(text) {
  const nums = [...text.matchAll(SIZE_RE)].map((m) => sizeVals(m).v);
  const phr = phraseAlternatives(text);
  return { counts: [...nums.map((v) => v.length), ...phr.map((x) => x.alts.length + 1)], sample: nums[0] || (phr[0] && phr[0].first !== null ? [phr[0].first, ...phr[0].alts] : null) };
}

const tidy = (s) => s.replace(/[ \t]{2,}/g, ' ').replace(/ ([.,;])/g, '$1');

// Text für eine Größe (i = 0 erste Größe). n = Zahl der Größen. Unveränderter Text, wenn es nicht passt.
export function textForSize(text, i, n) {
  const { counts } = sizeInfo(text);
  if (!counts.length || counts.some((c) => c !== n) || i == null || i < 0 || i >= n) return text;
  const t = pickPhrases(text, i);
  return t === null ? text : tidy(pickNumbers(t, i));
}

export const stepText = (st) => (st ? (st.desc && st.desc.length >= (st.title || '').replace(/\s*…$/, '').length ? st.desc : `${st.title || ''} ${st.desc || ''}`) : '');

// ---------- Unsichere Formulierungen ----------
const UNSURE = [
  [/mittler/i, 'Hier werden mittlere Maschen abgekettet und die Seiten getrennt gestrickt.'],
  [/getrennt|separat|jede seite für sich|beide seiten einzeln/i, 'Die Seiten werden getrennt gestrickt.'],
  [/abwechselnd/i, 'Der Abstand wechselt („abwechselnd“).'],
  [/gleichzeitig/i, 'Hier passiert etwas gleichzeitig.'],
  [/(?:jede[rn]?|alle)\s+(?:\d+(?:,\d+)?\.?\s*)?cm/i, 'Der Abstand ist in cm angegeben, nicht in Reihen.'],
  [/nach\s+(?:weiteren\s+)?\d+(?:,\d+)?\s*(?:cm|r\b|reihen|rd\b|runden)/i, 'Zwischendurch wird eine Strecke ohne Abnahmen gestrickt.'],
];

const SHAPE_RE = new RegExp([
  /(?<both>beids\.?|beidseitig\w*|an beiden seiten|an jeder seite)/.source,
  /(?:in\s+)?jede[rn]?\s+(?:(?<evN>\d+)\.\s*)?(?:folg(?:\.|enden?)\s*)?(?<evU>hinr\w*|rückr\w*|r\b|reihe\b|rd\b|runde\b)/.source,
  /alle\s+(?<alle>\d+)\s*(?:r\b|reihen\b|rd\b|runden\b)/.source,
  /(?:die\s+)?restl(?:\.|ichen?)\s+(?<rest>\d+)\s*m(?:aschen)?\b/.source,
  // „2x 4 M“, auch „2x 7 und 2x 8 M“ (M nur am Ende)
  /(?<gT>\d+)\s*[x×]\s*(?<gC>\d+)(?:\s*m(?:aschen)?\b|(?=\s*(?:,|und)\s*\d+\s*[x×]))/.source,
  /=\s*(?<mark>\d+)\s*m(?:aschen)?\b/.source,
  /(?<one>\d+)\s*m(?:aschen)?\.?(?=\s+(?:abk|abn|zun|aufn))/.source,
  /\b(?<verb>abk\w*|abn\w*|zun\w*|aufn\w*)/.source,
].join('|'), 'gi');

export function parseShaping(p, st) {
  if (!st) return null;
  let text = stepText(st);
  const { counts, sample } = sizeInfo(text);
  if (counts.length) {
    if (counts.some((c) => c !== counts[0])) return { unsure: 'Die Größenangaben in diesem Schritt sind nicht einheitlich.' };
    if (p.patternSize === null || p.patternSize === undefined || p.patternSize >= counts[0]) return { needSize: counts[0], sample };
    const t = pickPhrases(text, p.patternSize);
    if (t === null) return { unsure: 'Die Anleitung nennt hier für die Größen unterschiedliche Abläufe, die App kann deine Größe nicht sicher heraussuchen. Tippe im Fahrplan auf den Schritt und lass im Text nur die Angaben für deine Größe stehen.' };
    text = pickNumbers(t, p.patternSize);
  }
  // Übrige Klammern: Erklärungen („(= 2 M re zus.)“) weglassen; Klammern mit Zahlen sind verdächtig
  for (const m of text.matchAll(/\(([^)]*)\)/g)) {
    if (/\d/.test(m[1]) && !/^\s*=/.test(m[1])) {
      const looksSize = /\d+\s*[x×]/i.test(m[1]) || /\bR\b|Reihe/i.test(m[1]);
      return { unsure: looksSize
        ? `Die Angabe „(${m[1].trim()})“ sieht aus wie eine andere Größe, aber die Anzahl der Größen passt nicht. Vielleicht ist beim Korrigieren eine Größe verloren gegangen. Am einfachsten: Lass nur den Text für deine Größe stehen, ganz ohne Klammern.`
        : `Die Angabe „(${m[1].trim()})“ versteht die App nicht.` };
    }
  }
  text = text.replace(/\([^)]*\)/g, ' ');
  if (!/\d+\s*[x×]?\s*\d*\s*m(?:aschen)?\b/i.test(text) || !/(abk|abn|zun|aufn)/i.test(text)) return null;
  for (const [re, why] of UNSURE) if (re.test(text)) return { unsure: why };

  let both = false;
  let every = null;
  const groups = [];
  const marks = [];
  const used = [];
  for (const m of text.matchAll(SHAPE_RE)) {
    const g = m.groups;
    const span = [m.index, m.index + m[0].length];
    if (g.both) both = true;
    else if (g.evU) every = (g.evN ? +g.evN : 1) * (/^(hin|rück)/i.test(g.evU) ? 2 : 1);
    else if (g.alle) every = +g.alle;
    else if (g.rest) {
      // „die restl. 17 M abk.“: alle übrigen Maschen auf einmal, nicht beidseitig
      marks.push({ at: groups.length, value: +g.rest });
      groups.push({ times: 1, count: +g.rest, every, both: false, kind: 'kette', rest: true });
      used.push(span);
    } else if (g.gT) { groups.push({ times: +g.gT, count: +g.gC, every, both, kind: null }); used.push(span); }
    else if (g.mark) { marks.push({ at: groups.length, value: +g.mark }); used.push(span); }
    else if (g.one) { groups.push({ times: 1, count: +g.one, every, both, kind: null }); used.push(span); }
    else if (g.verb) {
      const w = g.verb.toLowerCase();
      const kind = /^abk/.test(w) ? 'kette' : /^(zun|aufn)/.test(w) ? 'zu' : 'ab';
      groups.forEach((x) => { if (!x.kind) x.kind = kind; });
    }
  }
  // Jede Maschenangabe muss verstanden worden sein
  for (const m of text.matchAll(/\d+\s*m(?:aschen)?\b/gi)) {
    if (!used.some(([a, b]) => m.index >= a && m.index < b)) return { unsure: `„${m[0]}“ kann die App nicht zuordnen.` };
  }
  if (groups.some((g) => !g.kind)) return { unsure: 'Nicht klar, ob ab- oder zugenommen wird.' };
  if (groups.some((g) => !g.rest && (g.times < 1 || g.times > 60 || g.count < 1 || g.count > 60))) return { unsure: 'Ungewöhnliche Zahlen im Text.' };
  if (groups.some((g) => g.kind === 'kette' && g.both && g.every && g.every % 2)) return { unsure: 'Beidseitiges Abketten mit ungeradem Reihenabstand.' };
  if (!groups.length) return null;

  // Ereignisse erzeugen (Reihe 1 = erste Reihe dieses Schritts).
  // Abketten geht nur am Reihenanfang: beidseitig = erst die eine Seite (Reihe r, Hinreihe),
  // dann die andere (Reihe r+1). Abnahmen/Zunahmen beidseitig = beide Ränder in einer Reihe.
  const events = [];
  let sideA = -1; // letzte Reihe (0-basiert), in der auf der ersten Seite abgekettet wurde
  let pos = -1;   // letzte Reihe (0-basiert) einer Abnahme/Zunahme, bezogen auf Hinreihen
  groups.forEach((g, gi) => {
    for (let k = 0; k < g.times; k++) {
      const step = g.every || 2;
      if (g.kind === 'kette' && g.both) {
        const a = sideA >= 0 ? sideA + step : pos >= 0 ? pos + step : 0;
        sideA = a;
        pos = a;
        events.push({ row: a + 1, kind: 'kette', count: g.count, both: false, g: gi });
        events.push({ row: a + 2, kind: 'kette', count: g.count, both: false, g: gi });
      } else {
        // „in jeder 8. R“ am Anfang eines Schritts: erst 7 Reihen stricken, in der 8. Reihe zu-/abnehmen
        pos = pos < 0 ? (g.kind !== 'kette' && g.every && g.every > 1 ? g.every - 1 : 0) : pos + step;
        sideA = -1;
        events.push({ row: pos + 1, kind: g.kind, count: g.count, both: g.both && g.kind !== 'kette', g: gi });
      }
    }
  });
  events.sort((x, y) => x.row - y.row);

  // Maschenzahl: aus dem ersten „= N M“ (oder „restl. N M“) zurückrechnen und alle weiteren prüfen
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

// Text eines Schritts für die gewählte Größe. null = Größe fehlt oder passt nicht.
export function sizedText(p, text) {
  const { counts } = sizeInfo(text);
  if (!counts.length) return text;
  const ps = p.patternSize;
  if (ps === null || ps === undefined || counts.some((c) => c !== counts[0]) || ps >= counts[0]) return null;
  const t = textForSize(text, ps, counts[0]);
  return t === text ? null : t;
}

// Gegenprobe: Welche Maschenzahl ergibt sich aus den Schritten davor?
// „161 M … anschlagen“ oder das Ergebnis eines vorherigen Ablaufs. null = unbekannt.
export function stitchChain(p, steps, i) {
  let cur = null;
  for (let j = 0; j < i && j < steps.length; j++) {
    const st = steps[j];
    const t = sizedText(p, stepText(st));
    if (t === null) { cur = null; continue; }
    // „die mittleren 31 M abk. und beide Seiten getrennt beenden“ → Maschen je Seite.
    // Steht davor „Wie das Rückenteil str.“, gilt die bisher bekannte Zahl aus den Schritten davor weiter.
    const mid = t.match(/mittleren\s+(\d+)\s*M(?:aschen)?\b[^.]*?abk/i);
    if (mid && /getrennt|beide\s+seiten|jede\s+seite/i.test(t)) {
      const rest = cur ? cur.count - +mid[1] : NaN;
      cur = rest > 0 && rest % 2 === 0 ? { count: rest / 2, nr: j + 1, how: 'seite' } : null;
      continue;
    }
    if (/\bwie (?:das|beim|den|die|der)\s/i.test(t)) cur = null; // „Wie das Rückenteil str.“
    const sh = parseShaping(p, st);
    if (sh && sh.unsure) { cur = null; continue; }
    if (sh && sh.events) {
      if (sh.after !== null) cur = { count: sh.after, nr: j + 1, how: 'nach' };
      else if (cur) {
        // Keine Zahl im Text („in jeder 2. R 2x 2 und 5x 1 M abn.“): von der bekannten Zahl weiterrechnen
        const n = cur.count + sh.events.reduce((a, ev) => a + logDelta(ev), 0);
        cur = n > 0 ? { count: n, nr: j + 1, how: cur.how === 'seite' ? 'seite' : 'nach' } : null;
      }
      continue;
    }
    const a = t.match(/(\d+)\s*M(?:aschen)?\b(?:(?!\d+\s*M\b)[\s\S]){0,60}?(?:anschlag|auffass)/i);
    if (a) cur = { count: +a[1], nr: j + 1, how: 'anschlag' };
  }
  return cur;
}

// ---------- Höhe, bei der ein Schritt beginnt ----------
// „nach 60 (61 - 63) cm ab Anschlag“ → 61 cm ab Anschlag
// „in 58 (59 - 61) cm Strukturmuster“ → 59 cm Muster + Bündchenhöhe (aus „Nach 7 cm Bundmuster“) = 66 cm ab Anschlag
// „Nach 7 cm Bundmuster“ → 7 cm ab Anschlag (das Bündchen beginnt am Anschlag)
const cmNum = (s) => parseFloat(String(s).replace(',', '.'));
export function ribHeight(p, steps) {
  for (const st of steps) {
    const t = sizedText(p, stepText(st));
    const m = t && t.match(/\bnach\s+(\d+(?:,\d+)?)\s*cm\s+(?:bund|bündchen|rippen)/i);
    if (m) return cmNum(m[1]);
  }
  return null;
}
export function stepHeight(p, st, allSteps) {
  const t = sizedText(p, stepText(st));
  if (!t) return null;
  const m = t.match(/\b(?:nach|in|bei|ab)\s+(?:einer\s+(?:gesamt)?höhe\s+von\s+)?(\d+(?:,\d+)?)\s*cm\b(?:\s+(ab\s+(?:anschlag|anschlagkante|beginn)|gesamt\w*|bund\w*|bündchen\w*|rippen\w*|[a-zäöüß]*muster))?/i);
  if (!m) return null;
  const cm = cmNum(m[1]);
  const what = (m[2] || '').toLowerCase();
  if (/^(ab|gesamt|bund|bündchen|rippen)/.test(what)) return { total: cm, cm, from: 'anschlag', label: m[0] };
  if (what) {
    // Höhe im Muster: Bündchen darunter kommt dazu
    const rib = ribHeight(p, allSteps);
    const name = m[2].replace(/^\w/, (c) => c.toUpperCase());
    return { total: rib !== null ? cm + rib : null, cm, rib, from: 'muster', muster: name, label: m[0] };
  }
  return { total: null, cm, from: 'unklar', label: m[0] };
}

// ---------- Verweise auf andere Teile ----------
// „… wie beim Rückenteil arb.“, „gegengleich zum linken Vorderteil“ → { mirror, adj, noun } oder null
export function findRef(text) {
  const t = String(text || '');
  const m = t.match(/\b(?:[Ww]ie\s+(?:beim|bei\s+dem|bei\s+der|am|im)|[Gg]egengleich(?:\s+(?:zum|zur|wie\s+(?:beim|am|im)))?)\s+(?:(linke\w*|rechte\w*)\s+)?([A-ZÄÖÜ][\wäöüß-]+)?/);
  if (!m) return null;
  return { mirror: /gegengleich/i.test(m[0]), adj: m[1] ? m[1].toLowerCase() : null, noun: m[2] || null };
}

// Ab-/Zunahmen aus dem Schritt eines anderen Teils übernehmen.
// perSide: Hier wird nur eine Seite gestrickt (nach „beide Seiten getrennt beenden“). Dann gilt
// „beidseitig“ nur für den äußeren Rand, und Teilsätze zum Halsausschnitt gehören zum anderen Teil.
// Gibt den Text zurück, mit dem gerechnet wird, und ob danach alle Maschen abgekettet sein müssen.
export function refShapingText(text, perSide) {
  let t = String(text || '');
  let mustEnd = false;
  if (perSide) {
    const parts = t.split(/,\s*(?=(?:dann|anschließend)\b)/i);
    const keep = parts.filter((x) => !/hals/i.test(x));
    if (keep.length < parts.length && parts.some((x) => /hals/i.test(x) && /restl/i.test(x))) mustEnd = true;
    t = keep.join(', ').replace(/\b(?:beids\.?|beidseitig\w*|an beiden seiten|an jeder seite)\s*/gi, '');
    if (!/[.!]\s*$/.test(t)) t += '.';
  }
  return { text: t, mustEnd };
}
