# Hinweise für Claude

- Die Nutzerin schreibt Deutsch: Antworten und Zwischenschritte immer auf Deutsch.
- Adresse der App (GitHub Pages, Branch `main`): **https://sabine-bussalb.github.io/stricken/**
  Wenn die Nutzerin nach der Adresse oder dem Link fragt, oder sie zum Weitergeben/Installieren braucht, diese Adresse nennen.
- Nach jeder Änderung an der App `VERSION` in `sw.js` hochzählen und die Änderung nach `main` übernehmen.
- Vor Änderungen an der Ablauf-Erkennung (`js/shaping.js`, `js/extract.js`): `node tests/ablauf.test.mjs` muss fehlerfrei durchlaufen.
