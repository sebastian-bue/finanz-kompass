# Finanz-Kompass Quant

**Offener Monte-Carlo Vermögens- & Ruhestands-Simulator für deutsche Privatanleger** — inklusive Student-$t$ Fat Tails ($\nu = 5$), korrelierter 2-Asset-Markowitz-Allokation, exaktem FIFO-Tranchen-Tracking, Vorabpauschale (§ 18 InvStG), automatischer Teilfreistellung (§ 20 InvStG) sowie persönlichem Finanzplan & 90-%-Ziel-Rückwärtsrechner.

Zero-Dependency Web-App (läuft 100 % lokal im Browser und direkt auf **GitHub Pages**) + reproduzierbare **10.000-Pfad-Simulationsstudie** und **Working Paper (Markdown & LaTeX)**.

---

## Features

- **Mein Finanz-Plan (Praxis-Tab):** Haushalts-Check (Nettoeinkommen, Fixkosten, Sparquote), 3-Monats-Notgroschen-Status, dynamische 5-Punkte-Checkliste und **Binary-Search-Zielrechner** für ≥ 90 % Ruhestands-Sicherheit.
- **Stochastisches Kapitalmarktmodell:** Geometrische Brownsche Bewegung (GBM) vs. standardisierte **Student-$t$-Verteilung ($\nu = 5$, Exzess-Kurtosis = 6)**, Cholesky-korrelierte 2-Asset-Allokation (Aktien/Anleihen, Korrelation $\rho$), jährliches Rebalancing und deterministischer **−35-%-Sequence-Crash-Stresstest**.
- **Deutsche Investmentbesteuerung (§§ 18, 19, 20 InvStG):** Gestaffelte Teilfreistellung (≥ 51 % → 30 %, ≥ 25 % → 15 %, darunter 0 %), jährliche Vorabpauschale inkl. Kostenbasis-Anrechnung (§ 19 InvStG), 1.000-€-Sparer-Pauschbetrag und **exaktes FIFO-Tranchen-Tracking** vs. Durchschnittskosten.
- **Quantitative Risikokennzahlen:** Median, P10–P90 Fan-Chart, **CVaR 5 % (Expected Shortfall)** mit Histogramm, **Median & P90 Max Drawdown**, **realisierte Sharpe Ratio**, **Szenario-Vergleich (A/B)** und **CSV-Export**.

---

## Projektstruktur

```text
finanz-kompass/
├── index.html               # GitHub-Pages-fähige Web-App (Zero Dependencies)
├── styles.css               # Responsive Light/Dark Fintech-Designsystem
├── src/
│   ├── engine.js            # Geteilte Monte-Carlo- & InvStG-Engine (ES Module)
│   └── app.js               # UI, Canvas-Charts, Finanz-Plan & localStorage
├── study/
│   └── run-study.mjs        # Reproduzierbare 10.000-Pfad-Studie (Seed 20261216)
├── paper/
│   ├── research-paper.md    # Vollständiges BWL Working Paper (Markdown)
│   └── research-paper.tex   # Overleaf-fertige LaTeX-Fassung
├── tests/
│   └── engine.test.mjs      # Automatisierte Unit-Tests (node:test)
└── LICENSE                  # MIT
```

---

## Schnellstart (Lokal)

Da die App native ES Modules (`type="module"`) verwendet, starte sie über einen beliebigen lokalen Webserver (Node.js ≥ 18):

```bash
# Unit-Tests ausführen
node --test tests/engine.test.mjs

# 10.000-Pfad-Simulationsstudie reproduzieren
node study/run-study.mjs

# Lokalen Webserver für die App starten (z. B. mit npx serve)
npx serve .
```

---

## Deployment auf GitHub Pages (in 2 Minuten)

1. Erstelle ein neues Repository auf GitHub (z. B. `finanz-kompass`).
2. Pushe dieses Projekt auf den Branch `main`:
   ```bash
   git remote add origin https://github.com/<DEIN-USERNAME>/finanz-kompass.git
   git branch -M main
   git push -u origin main
   ```
3. Gehe in GitHub auf **Settings → Pages → Build and deployment**:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main` / `/ (root)` → **Save**
4. Nach ca. 60 Sekunden ist deine Live-App unter `https://<DEIN-USERNAME>.github.io/finanz-kompass/` erreichbar.

---

## Hinweis

Dieses Projekt dient der akademischen Forschung, Finanzbildung und eigenen Szenario-Analyse. Es stellt **keine Anlage- oder Steuerberatung** dar.
