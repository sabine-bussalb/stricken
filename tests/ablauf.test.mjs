// Prüft, ob die App Strick-Anweisungen richtig in einen Ablauf umrechnet.
// Ausführen im Projektordner:  node tests/ablauf.test.mjs
// Grundsatz: Lieber „unsicher“ als falsch rechnen. Neue Formulierungen hier ergänzen.
import { parseShaping, stitchChain, stepHeight, findRef, refShapingText } from '../js/shaping.js';
import { applySize, detectSizes } from '../js/extract.js';

// [Text, Größe (0 = erste) oder null, erwartet: {before, after, n} | "unsure" | "needSize" | null]
const CASES = [
  ["Für die Armausschnitte in 35 cm Strukturmuster beids. 1x 8 M abk. = 145 M, dann in jeder 2. R 2x 4 M und 6x 1 M abk.",null,{"before":161,"after":117,"n":18}],
  ["Für die Armausschnitte in 35 cm beids. 1x 8 M abk. = 145 M, dann in jeder 2. R 2x 4 M und 6x 1 M abk. = 117 M",null,{"before":161,"after":117,"n":18}],
  ["Für die Armausschnitte beids. 1x 8 (9 - 10) M abk. = 145 (153 - 161) M, dann in jeder 2. R 2x 4 M und 6x 1 M abk.",1,{"before":171,"after":125,"n":18}],
  ["Für die Armausschnitte beids. 1x 8 (9 - 10) M abk. = 145 (153 - 161) M",null,"needSize"],
  ["Für die Armausschnitte beids. 1x 8 (9) 10 M abk. = 145 (153) 161 M",2,{"before":181,"after":161,"n":2}],
  ["Armkugel: beidseitig 1x 3 M, 1x 2 M und 2x 1 M abketten = 60 M",null,{"before":74,"after":60,"n":8}],
  ["Für die Ärmelschrägen beids. in jeder 6. R 8x 1 M zunehmen = 80 M",null,{"before":64,"after":80,"n":8}],
  ["Für die Schrägen beids. in jeder 4. R 6x 1 M und in jeder 6. R 2x 1 M zun. = 76 M",null,{"before":60,"after":76,"n":8}],
  ["Für die Armausschnitte beids. in jeder 2. Hinr. 5x 1 M abn. (= 2 M re zus. stricken) = 90 M",null,{"before":100,"after":90,"n":5}],
  ["Für die Armausschnitte beidseitig 4 M abketten, dann in jeder 2. R 3x 1 M abnehmen = 86 M",null,{"before":100,"after":86,"n":5}],
  ["Für den Halsausschnitt die mittleren 21 M abk. und beide Seiten getrennt beenden. Am inneren Rand in jeder 2. R 1x 3 M, 2x 2 M und 3x 1 M abk.",null,"unsure"],
  ["Beids. abwechselnd in jeder 4. und 6. R 7x 1 M zun.",null,"unsure"],
  ["Beids. alle 3 cm 5x 1 M zunehmen = 70 M",null,"unsure"],
  ["Für die Armausschnitte beids. 1x 8 M abk. = 150 M, dann in jeder 2. R 2x 4 M abk. = 140 M",null,"unsure"],
  ["Bündchen 6 cm im Rippenmuster stricken",null,null],
  ["Gleichzeitig für die Schulterschräge beids. in jeder 2. R 3x 9 M abk.",null,"unsure"],
  ["Für die Schulterschrägen beids. in jeder 2. R 3x 9 M und 1x 10 M abk.",null,{"before":null,"after":null,"n":8}],
  ["Beids. 3 M, 2 M und 1 M abk.",null,"unsure"],
  ["Es liegen jetzt 161 M auf der Nadel. Beids. 1x 8 M abk.",null,"unsure"],
  ["Für die Ärmelschrägen beids. in jeder 8. Rd 6x 1 M zun. (aus dem Querfaden verschränkt) = 72 Maschen",null,{"before":60,"after":72,"n":6}],
  ["Beids. in jeder folg. 4. R 3x 1 M abn. = 94 M",null,{"before":100,"after":94,"n":3}],
  ["Für die Armausschnitte beids. 1x 4 (5) 6 M, dann in jeder 2. R 1x 2 M und 3 (4) 5x 1 M abk. = 100 (104) 108 M",1,{"before":126,"after":104,"n":12}],
  ["Für die Armausschnitte beids. 1x 4 (5 - 6) M abk.",3,"needSize"],
  ["Beids. 1x 8 (9 - 10) M und 2 (3) x 1 M abk.",1,"unsure"],
];

// Echte Sätze aus Lana Grossa „Herrenpullover Cool Wool, Modell 41“ (Größen 48/50, 52/54, 56/58).
// Kontrolle: Die Rechnung muss auf die Anschlagzahlen der Anleitung kommen (149/161/173 bzw. 77/81/85).
const LG = {
  arm: 'Für die Armausschnitte in 35 cm Strukturmuster beids. 1x 6 (8 - 10) M abk. = 137 (145 - 153) M, dann in jeder 2. R 2x 4 M und 6x (6x - 8x) 1 M abn. = 109 (117 - 121) M.',
  schulter: 'Für die Schulterschräge in 58 (59 - 61) cm Strukturmuster beids. in jeder 2. R 2x 7 und 2x 8 M (2x 8 und 2x 9 M - 4x 9 M) abk., dann die restl. 49 M für den Halsausschnitt abk.',
  hals: 'Für den Halsausschnitt jedoch nach 60 (61 - 63) cm ab Anschlag die mittleren 31 M abk. und beide Seiten getrennt beenden. Für die Ausschnittrundung in jeder 2. R 2x 2 und 5x 1 M abn.',
  aermel: 'Für die Ärmelschräge beids. in jeder 8. R 16x 1 M (in jeder 8. R 10x 1 M, in jeder 6. R 8x 1 M - in jeder 6. R 20x 1 M) zun. = 109 (117 - 125) M.',
  kugel: 'Für die Armkugel in 38 cm Strukturmuster beids. 1x 6 (8 - 10) M abk. in jeder 2. R 1x 4 M, 2x 2 M, 20x (22x - 24x) 1 M, 2x 2 M, 2x 4 M und die restl. 17 M abk.',
};
CASES.push(
  [LG.arm, 0, { before: 149, after: 109, n: 10 }],
  [LG.arm, 1, { before: 161, after: 117, n: 10 }],
  [LG.arm, 2, { before: 173, after: 121, n: 12 }],
  [LG.schulter, 0, { before: 109, after: 0, n: 9 }],
  [LG.schulter, 1, { before: 117, after: 0, n: 9 }],
  [LG.schulter, 2, { before: 121, after: 0, n: 9 }],
  [LG.hals, 1, 'unsure'],
  [LG.aermel, 0, { before: 77, after: 109, n: 16 }],
  [LG.aermel, 1, { before: 81, after: 117, n: 18 }],
  [LG.aermel, 2, { before: 85, after: 125, n: 20 }],
  [LG.kugel, 0, { before: 109, after: 0, n: 57 }],
  [LG.kugel, 1, { before: 117, after: 0, n: 61 }],
  [LG.kugel, 2, { before: 125, after: 0, n: 65 }],
  [LG.arm, null, 'needSize'],
  // so steht der Schritt nach dem Übernehmen mit Größe 52/54 im Fahrplan
  ['Für die Armausschnitte in 35 cm Strukturmuster beids. 1x 8 M abk. = 145 M, dann in jeder 2. R 2x 4 M und 6x 1 M abn. = 117 M.', null, { before: 161, after: 117, n: 10 }],
);

const SIZES = [
  ['Größen 48/50 (52/54 - 56/58) Material: Lana Grossa', ['48/50', '52/54', '56/58']],
  ['Größe 36/38 (40/42) 44/46. Material', ['36/38', '40/42', '44/46']],
  ['Größen: S, M, L und XL Garn', ['S', 'M', 'L', 'XL']],
  ['Größe 38 – 40 – 42 Material', ['38', '40', '42']],
  ['Größe 48/50, 52/54 und 56/58. Die Angaben für Größe 52/54', ['48/50', '52/54', '56/58']],
];
const APPLY = [
  ['beids. 1x 6 (8 - 10) M abk. = 137 (145 - 153) M', 1, 3, 'beids. 1x 8 M abk. = 145 M'],
  ['1x 4 (5) 6 M, dann 3 (4) 5x 1 M abk. = 100 (104) 108 M', 1, 3, '1x 5 M, dann 4x 1 M abk. = 104 M'],
  ['8 (9 - 10)x 1 M zun.', 2, 3, '10x 1 M zun.'],
  ['21 (23 - 25) M', 1, 4, '21 (23 - 25) M'],
  [LG.aermel, 1, 3, 'Für die Ärmelschräge beids. in jeder 8. R 10x 1 M, in jeder 6. R 8x 1 M zun. = 117 M.'],
  [LG.schulter, 1, 3, 'Für die Schulterschräge in 59 cm Strukturmuster beids. in jeder 2. R 2x 8 und 2x 9 M abk., dann die restl. 49 M für den Halsausschnitt abk.'],
  [LG.arm, 1, 3, 'Für die Armausschnitte in 35 cm Strukturmuster beids. 1x 8 M abk. = 145 M, dann in jeder 2. R 2x 4 M und 6x 1 M abn. = 117 M.'], // passt nicht zur Zahl der Größen → unverändert
];

let bad = 0;
const check = (ok, label, exp, got) => { if (!ok) { bad++; console.log('FALSCH:', label, '\n  erwartet', JSON.stringify(exp), '\n  bekommen', JSON.stringify(got)); } };
for (const [t, size, exp] of CASES) {
  const r = parseShaping({ patternSize: size }, { title: t });
  const got = r === null ? null : r.unsure ? 'unsure' : r.needSize ? 'needSize' : { before: r.before, after: r.after, n: r.events.length };
  check(JSON.stringify(got) === JSON.stringify(exp), t, exp, got);
}
for (const [t, exp] of SIZES) { const got = detectSizes([{ text: t }]); check(JSON.stringify(got) === JSON.stringify(exp), t, exp, got); }
for (const [t, i, n, exp] of APPLY) { const got = applySize(t, i, n); check(got === exp, t, exp, got); }

// Gegenprobe über mehrere Schritte (Ärmel 52/54): Anschlag 81 M muss zum Beginn der Schräge passen
{
  const P = { patternSize: 1 };
  const steps = [
    { title: '77 (81 - 85) M mit Nd. Nr. 4,5 anschlagen und im Bundmuster str.' },
    { title: 'Nach 7 cm Bundmuster zu Nd. Nr. 5 wechseln und im Strukturmuster str.' },
    { title: LG.aermel },
    { title: LG.kugel },
  ];
  const c2 = stitchChain(P, steps, 2);
  check(c2 && c2.count === 81 && c2.nr === 1, 'Gegenprobe Ärmelschräge', 81, c2);
  const s2 = parseShaping(P, steps[2]);
  check(s2.before === c2.count, 'Ärmelschräge beginnt beim Anschlag', c2.count, s2.before);
  const c3 = stitchChain(P, steps, 3);
  const s3 = parseShaping(P, steps[3]);
  check(c3 && c3.count === 117 && s3.before === 117, 'Armkugel beginnt nach der Schräge', 117, [c3, s3.before]);
  // Ein Druckfehler (z. B. 85 statt 81) muss auffallen
  const bad = [{ title: '85 M anschlagen' }, { title: 'Für die Ärmelschräge beids. in jeder 8. R 10x 1 M, in jeder 6. R 8x 1 M zun. = 117 M.' }];
  const cb = stitchChain({}, bad, 1);
  check(cb.count !== parseShaping({}, bad[1]).before, 'Druckfehler fällt auf', 'ungleich', [cb.count, parseShaping({}, bad[1]).before]);
  // „Wie das Rückenteil“ → unbekannt, keine falsche Gegenprobe
  const v = stitchChain(P, [{ title: '161 M anschlagen' }, { title: 'Wie das Rückenteil str.' }], 2);
  check(v === null, 'Wie das Rückenteil → keine Gegenprobe', null, v);
}

// Höhen ab Anschlag (Herrenpullover, 52/54): Bündchen 7 cm, „in … cm Strukturmuster“ zählt ab Bündchen
{
  const P = { patternSize: 1 };
  const all = [
    { title: '77 (81 - 85) M mit Nd. Nr. 4,5 anschlagen und im Bundmuster str.' },
    { title: 'Nach 7 cm Bundmuster zu Nd. Nr. 5 wechseln und im Strukturmuster gerade hochstr.' },
  ];
  const H = (t) => { const h = stepHeight(P, { title: t }, all); return h && h.total; };
  check(H(LG.arm) === 42, 'Armausschnitt bei 42 cm ab Anschlag', 42, H(LG.arm));
  check(H(LG.schulter) === 66, 'Schulterschräge bei 66 cm ab Anschlag', 66, H(LG.schulter));
  check(H(LG.hals) === 61, 'Halsausschnitt bei 61 cm ab Anschlag', 61, H(LG.hals));
  check(H(LG.kugel) === 45, 'Armkugel bei 45 cm ab Anschlag', 45, H(LG.kugel));
  check(H(LG.hals) < H(LG.schulter), 'Hals kommt vor der Schulter', 'Hals < Schulter', [H(LG.hals), H(LG.schulter)]);
  const noRib = stepHeight(P, { title: LG.schulter }, []);
  check(noRib.total === null && noRib.cm === 59, 'Ohne Bündchen-Angabe keine geratene Gesamthöhe', '59 / null', noRib);
}

// Vorderteil 52/54: nach dem Halsausschnitt 43 M je Seite, Ausschnittrundung → 34 M (= Schulter 2x 8 + 2x 9)
{
  const P = { patternSize: 1 };
  const steps = [
    { title: '149 (161 - 173) M mit Nd. Nr. 4,5 anschlagen und im Bundmuster str.' },
    { title: LG.arm },
    { title: 'Für den Halsausschnitt nach 60 (61 - 63) cm ab Anschlag die mittleren 31 M abk. und beide Seiten getrennt beenden.' },
    { title: 'Für die Ausschnittrundung in jeder 2. R 2x 2 und 5x 1 M abn.' },
  ];
  const c = stitchChain(P, steps, 3);
  check(c && c.count === 43 && c.how === 'seite', 'Nach dem Halsausschnitt 43 M je Seite', 43, c);
  const r = parseShaping(P, steps[3]);
  const end = c.count + r.events.reduce((a, ev) => a + (ev.kind === 'ab' ? -ev.count : 0), 0);
  check(end === 34, 'Nach der Ausschnittrundung 34 M je Seite', 34, end);
  const odd = stitchChain(P, [{ title: '116 M anschlagen' }, { title: 'die mittleren 31 M abk. und beide Seiten getrennt beenden.' }], 2);
  check(odd === null, 'Ungerade Restmaschen → keine geratene Zahl', null, odd);
}

// Wie in der App der Nutzerin: Halsausschnitt-Schritt beginnt mit „Wie das Rückenteil str.“
{
  const P = { patternSize: 1 };
  const steps = [
    { title: '161 M mit Nd. Nr. 4,5 anschlagen und im Bundmuster str.' },
    { title: 'Für die Armausschnitte in 35 cm Strukturmuster beids. 1x 8 M abk. = 145 M, dann in jeder 2. R 2x 4 M und 6x 1 M abn. = 117 M.' },
    { title: 'Wie das Rückenteil str., für den Halsausschnitt jedoch nach 61 cm ab Anschlag die mittleren 31 M abk. und beide Seiten getrennt beenden.' },
    { title: 'Für die Ausschnittrundung in jeder 2. R 2x 2 und 5x 1 M abn.' },
  ];
  const c = stitchChain(P, steps, 3);
  check(c && c.count === 43, '„Wie das Rückenteil …“ mit bekannter Zahl davor → 43 M je Seite', 43, c);
  const only = stitchChain(P, steps.slice(2), 1);
  check(only === null, 'Ohne Schritte davor keine geratene Zahl', null, only);
}
// Schulterschräge am Vorderteil „wie beim Rückenteil“: je Seite nur am äußeren Rand, ohne den Halsausschnitt des Rückenteils.
// Gegenprobe: Nach der Ausschnittrundung 34 M je Seite, die Schulterschräge muss genau diese 34 M abketten.
{
  const P = { patternSize: 1 };
  const r = refShapingText(LG.schulter, true);
  const sh = parseShaping(P, { title: '', desc: r.text });
  const sum = sh && sh.events ? sh.events.reduce((a, ev) => a + ev.count, 0) : null;
  check(sh && sh.events && sh.events.length === 4 && sum === 34 && r.mustEnd && sh.events.every((ev) => !ev.both && ev.kind === 'kette'),
    'Schulterschräge wie beim Rückenteil, eine Seite: 8, 8, 9, 9 M abketten = 34 M', 34, sh && sh.events);
  check(sh && sh.events.map((ev) => ev.row).join() === '1,3,5,7', 'Schulterschräge: in jeder 2. Reihe', '1,3,5,7', sh && sh.events.map((ev) => ev.row).join());
  const both = refShapingText(LG.schulter, false);
  check(both.text === LG.schulter && !both.mustEnd, 'Ohne getrennte Seiten bleibt der Text unverändert', LG.schulter, both.text);
  const steps = [
    { title: '161 M mit Nd. Nr. 4,5 anschlagen und im Bundmuster str.' },
    { title: 'Für die Armausschnitte in 35 cm Strukturmuster beids. 1x 8 M abk. = 145 M, dann in jeder 2. R 2x 4 M und 6x 1 M abn. = 117 M.' },
    { title: 'Für den Halsausschnitt nach 61 cm ab Anschlag die mittleren 31 M abk. und beide Seiten getrennt beenden.' },
    { title: 'Für die Ausschnittrundung in jeder 2. R 2x 2 und 5x 1 M abn.' },
    { title: 'Die Schulterschräge in 59 cm Strukturmuster wie beim Rückenteil arb.' },
  ];
  const c = stitchChain(P, steps, 4);
  check(c && c.count === 34, 'Vor der Schulterschräge: 34 M je Seite (weitergerechnet)', 34, c);
}
{
  const a = findRef('Die Schulterschräge in 59 cm Strukturmuster wie beim Rückenteil arb.');
  check(a && a.noun === 'Rückenteil' && !a.mirror, 'Verweis „wie beim Rückenteil“', 'Rückenteil', a);
  const b = findRef('Das rechte Vorderteil gegengleich zum linken Vorderteil arbeiten.');
  check(b && b.noun === 'Vorderteil' && b.adj === 'linken' && b.mirror, 'Verweis „gegengleich zum linken Vorderteil“', 'linken Vorderteil', b);
  const c = findRef('Die 2. Seite gegengleich beenden.');
  check(c && c.mirror && !c.noun, '„gegengleich beenden“ ohne Teil', null, c);
  const d = findRef('Wie das Rückenteil str., für den Halsausschnitt jedoch nach 61 cm die mittleren 31 M abk.');
  check(d === null, '„Wie das Rückenteil str.“ ist kein Verweis auf einen einzelnen Schritt', null, d);
}
{
  // „in jeder 8. R“: erste Zunahme in Reihe 8, nicht in Reihe 1
  const rows = (txt, size = 1) => { const sh = parseShaping({ patternSize: size }, { title: '', desc: txt }); return sh && sh.events ? sh.events.map((ev) => ev.row).join() : null; };
  const a = rows('Für die Ärmelschräge beids. in jeder 8. R 16x 1 M (in jeder 8. R 10x 1 M, in jeder 6. R 8x 1 M - in jeder 6. R 20x 1 M) zun. = 117 M.', 1);
  check(a === '8,16,24,32,40,48,56,64,72,80,86,92,98,104,110,116,122,128', 'Ärmelschräge 2. Größe: erste Zunahme in Reihe 8, ab der 11. jede 6. Reihe', '8,…,80,86,…,128', a);
  const b = rows('Für die Ärmelschräge beids. in jeder 8. R 12x 1 M, in jeder 6. R 6x 1 M zun. = 117 M.');
  check(b === '8,16,24,32,40,48,56,64,72,80,88,96,102,108,114,120,126,132', 'Korrigierter Ärmel: 12x jede 8. R, dann 6x jede 6. R', '8,…,96,102,…,132', b);
  const c = rows('Für die Armkugel beids. 1x 4 M abk., dann in jeder 2. R 2x 1 M abn.');
  check(c && c.startsWith('1,'), 'Abketten am Anfang eines Schritts bleibt in Reihe 1', '1,…', c);
}

const total = CASES.length + SIZES.length + APPLY.length + 16 + 8 + 3;
console.log(bad ? `${bad} von ${total} Prüfungen falsch` : `Alle ${total} Prüfungen richtig`);
process.exit(bad ? 1 : 0);
