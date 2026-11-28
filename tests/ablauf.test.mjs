// Prüft, ob die App Strick-Anweisungen richtig in einen Ablauf umrechnet.
// Ausführen im Projektordner:  node tests/ablauf.test.mjs
// Grundsatz: Lieber „unsicher“ als falsch rechnen. Neue Formulierungen hier ergänzen.
import { parseShaping } from '../js/shaping.js';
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

const SIZES = [
  ['Größen 48/50 (52/54 - 56/58) Material: Lana Grossa', ['48/50', '52/54', '56/58']],
  ['Größe 36/38 (40/42) 44/46. Material', ['36/38', '40/42', '44/46']],
  ['Größen: S, M, L und XL Garn', ['S', 'M', 'L', 'XL']],
  ['Größe 38 – 40 – 42 Material', ['38', '40', '42']],
];
const APPLY = [
  ['beids. 1x 6 (8 - 10) M abk. = 137 (145 - 153) M', 1, 3, 'beids. 1x 8 M abk. = 145 M'],
  ['1x 4 (5) 6 M, dann 3 (4) 5x 1 M abk. = 100 (104) 108 M', 1, 3, '1x 5 M, dann 4x 1 M abk. = 104 M'],
  ['8 (9 - 10)x 1 M zun.', 2, 3, '10x 1 M zun.'],
  ['21 (23 - 25) M', 1, 4, '21 (23 - 25) M'], // passt nicht zur Zahl der Größen → unverändert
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
const total = CASES.length + SIZES.length + APPLY.length;
console.log(bad ? `${bad} von ${total} Prüfungen falsch` : `Alle ${total} Prüfungen richtig`);
process.exit(bad ? 1 : 0);
