# Sequence-of-Returns-Risiko, Fat Tails und deutsche Investmentbesteuerung (§§ 18, 20 InvStG): Eine Monte-Carlo-Analyse privater Altersvorsorge- und Entnahmestrategien

**Working Paper (Reproduzierbare Simulationsstudie)**  
**Stand:** Dezember 2026  
**JEL-Klassifikation:** G11 (Portfolio Choice; Investment Decisions), G51 (Household Saving, Borrowing, Debt, and Wealth), H24 (Personal Income and Other Nonbusiness Taxes and Subsidies)  
**Schlagwörter:** Monte-Carlo-Simulation, Student-$t$-Verteilung, Sequence-of-Returns-Risiko, Conditional Value at Risk (CVaR), Investmentsteuergesetz (InvStG), FIFO, Vorabpauschale, Safe Withdrawal Rate

---

## Abstract

Standardmodelle der privaten Altersvorsorge stützen sich häufig auf deterministische Durchschnittsrenditen oder normalverteilte Log-Renditen und vernachlässigen institutionelle Friktionen des deutschen Steuerrechts. Dieses Working Paper entwickelt ein integriertes, vollständig reproduzierbares Monte-Carlo-Simulationsmodell ($N = 10.000$ Pfade über einen 60-jährigen Lebenszyklus), das **Fat Tails** (standardisierte Student-$t$-Verteilung mit $\nu = 5$), eine **korrelierte 2-Asset-Portfolioallokation** (Aktien/Anleihen mit jährlichem Rebalancing), das **deutsche FIFO-Prinzip** (First-In-First-Out auf Jahrestranchen) sowie die **Vorabpauschale und Teilfreistellung nach §§ 18, 20 InvStG** abbildet.

Die empirischen Simulationsergebnisse zeigen vier zentrale Befunde: (1) Ein schwerer **Sequence-of-Returns-Crash (−35 %)** ein Jahr vor Renteneintritt reduziert das reale Median-Rentenvermögen um **37,9 %** und lässt die 25-jährige Überlebenswahrscheinlichkeit (Survival Rate) um **24,2 Prozentpunkte** einbrechen. (2) Eine Beimischung von 20 % Anleihen ($\rho = -0{,}2$) verbessert den **CVaR 5 % um +17,6 %** und senkt den Median-Drawdown von **29,6 % auf 21,3 %**, führt bei hohen fixen Entnahmezielen jedoch aufgrund von Langlebigkeitsrisiko und dem Verlust der 30-%-Aktienfonds-Teilfreistellung (ab $< 51\,\%$ Aktienquote) zu einer niedrigeren Survival Rate; ein Korrelationswechsel auf $\rho = +0{,}4$ (2022-Regime) eliminiert einen erheblichen Teil des Diversifikationspuffers (−11,4 % CVaR 5 % im 60/40-Portfolio). (3) Die deutsche Investmentbesteuerung reduziert die Survival Rate um **8,46 Prozentpunkte**; exaktes FIFO erhöht die reale Steuerlast gegenüber der Durchschnittskostenmethode um **4.426 €**, während die Vorabpauschale den Steuerstundungs-Zinseszins um **12.597 € (−2,7 %)** mindert. (4) Laufende Fondskosten von **1,50 % TER** statt **0,20 % TER** vernichten **23,4 %** des realen Median-Rentenkapitals (**−107.533 €**) und senken die Survival Rate um **21,5 Prozentpunkte**.

---

## 1. Einleitung & Problemstellung

Die wachsende Rentenlücke im umlagefinanzierten deutschen Rentensystem zwingt Privathaushalte zu langfristigem, kapitalgedecktem Vermögensaufbau. Während klassische Anlageberatung und einfache Online-Rechner häufig mit konstanten Durchschnittsrenditen argumentieren, weist die empirische Kapitalmarktforschung seit Jahrzehnten auf drei strukturelle Fehlerquellen hin:

1. **Verteilungs- und Reihenfolgerisiko:** Aktienrenditen folgen keiner idealen Normalverteilung, sondern weisen dicke Ränder (*Leptokurtosis / Fat Tails*) auf. Zudem ist die zeitliche Reihenfolge der Renditen (*Sequence-of-Returns-Risiko*, Bengen 1994; Cooley et al. 1998) in der Übergangsphase zwischen Ansparen und Entnahme entscheidend.
2. **Regimeabhängige Diversifikation:** Die klassische Portfoliotheorie (Markowitz 1952) profitiert in der 60/40- oder 80/20-Allokation von negativen Aktien-Anleihen-Korrelationen ($\rho < 0$). In Inflationsschocks (z. B. 2022) dreht sich diese Korrelation jedoch ins Positive ($\rho > 0$), wodurch der Risiko-Puffer im Stressfall versagt.
3. **Nationale Steuerfriktionen:** Internationale Studien (z. B. Trinity Study) modellieren US-Steuerregime oder Bruttorenditen. Im deutschen **Investmentsteuergesetz (InvStG)** wirken hingegen drei spezifische Mechanismen zusammen: die gestaffelte Teilfreistellung (§ 20 InvStG), die jährliche Vorabpauschale (§ 18 InvStG) und die zwingende FIFO-Verbrauchsfolge bei Teilverkäufen (§ 20 Abs. 4 Satz 7 EStG).

Ziel dieser Arbeit ist es, diese Effekte in einem einheitlichen quantitativen Modell zu isolieren und anhand reproduzierbarer 10.000-Pfad-Simulationen direkt vergleichbar zu machen.

---

## 2. Methodik & Mathematisches Modell

### 2.1 Systemarchitektur der Simulations-Pipeline

```mermaid
flowchart LR
    A["Mulberry32 PRNG (Seed)"] --> B["Box-Muller / Student-t (ν=5)"]
    B --> C["Cholesky-Korrelation (ρ)"]
    C --> D["2-Asset-Renditen (Aktien/Anleihen)"]
    D --> E["FIFO-Tranchen-Engine"]
    E --> F["InvStG Steuern (VP & TFS)"]
    F --> G["Inflation (Real) & Risikometrik"]
```

### 2.2 Stochastischer Renditeprozess (GBM vs. Student-$t$)

Für zwei korrelierte Assetklassen — Aktien ($E$) und Staats-/Unternehmensanleihen ($B$) — werden pro Jahr $t$ zwei unabhängige standardisierte Zufallsschocks $\epsilon_{1,t}, \epsilon_{2,t}$ mit Erwartungswert $0$ und Varianz $1$ generiert.

- **Log-Normal-Referenz (GBM):** $\epsilon \sim \mathcal{N}(0, 1)$ mittels Box-Muller-Transformation.
- **Fat-Tail-Modell (Student-$t$):** Um realistische Extremereignisse abzubilden, wird eine Student-$t$-Verteilung mit $\nu = 5$ Freiheitsgraden (Exzess-Kurtosis $\kappa = \frac{6}{\nu - 4} = 6$) auf Einheitsvarianz skaliert:

$$T_{\text{std}} = \frac{Z}{\sqrt{\chi^2_\nu / \nu}} \cdot \sqrt{\frac{\nu - 2}{\nu}}, \quad Z \sim \mathcal{N}(0,1)$$

Über eine Cholesky-Zerlegung mit Korrelationskoeffizient $\rho \in [-1, 1]$ entstehen korrelierte Innovationsprozesse:

$$X_{E,t} = \epsilon_{1,t}, \qquad X_{B,t} = \rho \epsilon_{1,t} + \sqrt{1 - \rho^2}\,\epsilon_{2,t}$$

Die diskreten Jahresrenditen nach laufenden Fondskosten ($\text{TER}$) folgen der Itô-korrigierten Log-Rendite-Gleichung:

$$R_{k,t} = \exp\left(\ln(1 + \mu_k - \text{TER}) - \frac{1}{2}\sigma_k^2 + \sigma_k X_{k,t}\right) - 1, \quad k \in \{E, B\}$$

Bei jährlichem Rebalancing beträgt die Portfoliorendite $R_{P,t} = w_E R_{E,t} + (1 - w_E) R_{B,t}$.

### 2.3 Deutsche Besteuerung (§§ 18, 19, 20 InvStG & FIFO)

- **Teilfreistellung (§ 20 InvStG):** Abhängig von der Aktienquote $w_E$ gilt:
  $$\text{TFS}(w_E) = \begin{cases} 30\,\% & \text{für } w_E \ge 0{,}51 \text{ (Aktienfonds)} \\ 15\,\% & \text{für } 0{,}25 \le w_E < 0{,}51 \text{ (Mischfonds)} \\ 0\,\% & \text{für } w_E < 0{,}25 \end{cases}$$
  Mit Abgeltungssteuer inkl. Solidaritätszuschlag ($\tau_0 = 26{,}375\,\%$) folgt der effektive Steuersatz $\tau_{\text{eff}} = \tau_0 (1 - \text{TFS})$.
- **Vorabpauschale (§ 18 InvStG):** In Jahren mit positivem Wertzuwachs ($R_{P,t} > 0$) wird der Basisertrag $B_t^{\text{VP}} = K_{t-1} \cdot r_{\text{Basis}} \cdot 0{,}70$ (mit Basiszins $r_{\text{Basis}} = 2{,}5\,\%$) auf den tatsächlichen Jahresgewinn gedeckelt. Nach Teilfreistellung und Sparer-Pauschbetrag ($F = 1.000\text{ €}$) fällt Abgeltungssteuer an. Die versteuerte Vorabpauschale erhöht gem. § 19 InvStG die steuerliche Kostenbasis der Depottranchen, um Doppelbesteuerung bei späterem Verkauf auszuschließen.
- **Exaktes FIFO-Tranchen-Tracking:** Jeder Sparjahrgang wird als separates Los $(V_j, C_j)$ mit aktuellem Marktwert $V_j$ und Anschaffungskosten $C_j$ geführt. In der Entnahmephase werden Lose streng chronologisch beginnend mit $j = 0$ liquidiert, bis die inflationsangepasste Netto-Entnahme $E_{\text{netto},t} = 12 e_0 (1+\pi)^t$ gedeckt ist.

### 2.4 Risikokennzahlen

Alle Geldgrößen werden mit $(1+\pi)^t$ auf heutige Kaufkraft (**real €**) diskontiert. Ausgewertet werden:
- **Survival Rate:** Anteil der Pfade mit $K_{\text{Alter } 90} > 0$.
- **CVaR 5 % (Expected Shortfall):** Durchschnittliches reales Rentenkapital der schlechtesten 5 % aller Pfade ($\text{ES}_{0{,}05}$).
- **Max Drawdown (MDD):** Maximaler relativer Rückgang vom bisherigen realen Höchststand während der Ansparphase (Median und P90).
- **Realisierte Sharpe Ratio:** Median der pfadspezifischen annualisierten realen Überschussrendite (über $r_f^{\text{real}} = 0{,}5\,\%$) geteilt durch die realisierte Volatilität.

---

## 3. Experimentelles Design & Basiskalibrierung

Alle Experimente wurden mit $N = 10.000$ Pfaden und festem Seed (`20261216`) in Node.js (`scratch/run_study.mjs`) durchgeführt.

| Parameter | Basiswert | Ökonomische Begründung |
| :--- | :--- | :--- |
| Lebenszyklus | Alter 30 → 65 → 90 | 35 Jahre Ansparphase, 25 Jahre Entnahmephase |
| Startkapital / Sparrate | 15.000 € / 500 € pro Monat | Typischer Berufseinsteiger-Sparplan (+2,0 % Dynamik p.a.) |
| Ziel-Entnahme (netto, real) | 1.800 € pro Monat | Inflationsindexierte private Zusatzrente |
| Aktien ($E$) / Anleihen ($B$) | $\mu_E = 7{,}5\,\%, \sigma_E = 16\,\%$ / $\mu_B = 3{,}2\,\%, \sigma_B = 6\,\%$ | Langfristige globale Kapitalmarktschätzungen (nominal) |
| Inflation $\pi$ / TER | $2{,}2\,\%$ / $0{,}20\,\%$ | EZB-Zielkorridor + physischer Welt-ETF |
| Steuerregime (Basis) | InvStG aktiv, FIFO, Vorabpauschale | Realistisches deutsches Privatanleger-Setting |

---

## 4. Empirische Ergebnisse

### 4.1 Experiment 1: Verteilungsrisiko (GBM vs. Student-$t$) & Sequence-of-Returns-Crash

| Szenario (100 % Aktien) | Median Rente (real) | P10 Rente (real) | CVaR 5 % (real) | Survival Rate (90 J.) | Median MDD | P90 MDD | Sharpe |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| GBM (Normalverteilung) | 465.167 € | 214.569 € | 142.401 € | 55,28 % | −30,1 % | −46,0 % | 0,27 |
| **Student-$t$ ($\nu = 5$, Fat Tails)** | **459.473 €** | **213.339 €** | **139.169 €** | **55,14 %** | **−29,6 %** | **−48,5 %** | **0,27** |
| GBM + Crash (−35 % vor Rente) | 290.275 € | 136.962 € | 94.304 € | 31,44 % | −43,1 % | −58,1 % | 0,19 |
| **Student-$t$ + Crash (−35 %)** | **285.369 €** | **137.344 €** | **94.370 €** | **30,95 %** | **−42,1 %** | **−58,2 %** | **0,18** |

**Befund:** Bei identischer Varianz $\sigma^2$ senken Fat Tails ($\nu = 5$) den Median um 1,2 %, verschärfen jedoch insbesondere das Extremrisiko: Der **P90 Max Drawdown steigt um +2,5 Prozentpunkte** (auf −48,5 %), und der CVaR 5 % fällt um 2,3 %. Noch gravierender wirkt das Sequence-of-Returns-Risiko: Ein einzelner **−35-%-Crash im Alter 64** zerstört **37,9 %** des Median-Rentenkapitals und drückt die Survival Rate von 55,14 % auf **30,95 %**.

---

### 4.2 Experiment 2: 2-Asset-Markowitz-Allokation & Korrelationsbruch ($\rho = -0{,}2$ vs. $+0{,}4$)

| Allokation & Korrelation | TFS § 20 | Median Rente (real) | CVaR 5 % (real) | Survival Rate (90 J.) | Median MDD | P90 MDD | Sharpe |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 / 0 (Aktien pur) | 30 % | 459.473 € | 139.169 € | **55,14 %** | −29,6 % | −48,5 % | 0,27 |
| 80 / 20 ($\rho = -0{,}2$) | 30 % | 418.968 € | 163.666 € | 48,32 % | −21,3 % | −36,7 % | **0,28** |
| 60 / 40 ($\rho = -0{,}2$) | 30 % | 373.769 € | 186.179 € | 34,16 % | −13,9 % | −24,8 % | **0,28** |
| 40 / 60 ($\rho = -0{,}2$) | **15 %** | 324.750 € | **199.440 €** | 9,88 % | **−8,1 %** | **−15,1 %** | **0,28** |
| *80 / 20 ($\rho = +0{,}4$, Stress)* | 30 % | 411.910 € | 153.103 € | 46,66 % | −23,4 % | −39,8 % | 0,26 |
| *60 / 40 ($\rho = +0{,}4$, Stress)* | 30 % | 365.242 € | 164.887 € | 33,09 % | −17,7 % | −31,1 % | 0,25 |

**Befund (Trade-off zwischen Drawdown-Schutz und Langlebigkeitsrisiko):**
1. Eine 80/20- oder 60/40-Allokation reduziert den Median-Drawdown drastisch (von −29,6 % auf −21,3 % bzw. −13,9 %) und hebt das Tail-Kapital (**CVaR 5 % steigt um +17,6 % bzw. +33,8 %**).
2. Dennoch sinkt die **Survival Rate** bei einer fixen Entnahme von 1.800 €/Monat massiv (bis auf **9,88 %** bei 40/60): Über einen 60-jährigen Horizont überkompensiert das *Shortfall- bzw. Langlebigkeitsrisiko* niedriger Anleiherenditen den Volatilitätsvorteil. Zudem halbiert das Unterschreiten der 51-%-Aktienquote die steuerliche Teilfreistellung nach § 20 InvStG von 30 % auf 15 %.
3. **Regime-Wechsel ($\rho = +0{,}4$):** Dreht die Aktien-Anleihen-Korrelation ins Positive, verliert das 60/40-Portfolio **11,4 % seines CVaR 5 %** (186.179 € → 164.887 €), der Median-Drawdown steigt um +3,8 Prozentpunkte und die Sharpe Ratio fällt von 0,28 auf 0,25.

---

### 4.3 Experiment 3: Quantifizierung der deutschen Steuerfriktionen (InvStG)

| Steuer-Modellierung (100 % Aktien, Student-$t$) | Median Rente (real) | Survival Rate (90 J.) | Δ Survival vs. Brutto | Median Steuerlast (real) |
| :--- | ---: | ---: | ---: | ---: |
| Brutto (keine Steuern) | 472.070 € | 63,60 % | — | 0 € |
| Abgeltungssteuer (Ø-Kosten, ohne VP) | 472.070 € | 56,01 % | −7,59 pp | 95.814 € |
| Abgeltungssteuer (**FIFO**, ohne VP) | 472.070 € | 55,57 % | −8,03 pp | 100.240 € |
| **Vollmodell (FIFO + Vorabpauschale)** | **459.473 €** | **55,14 %** | **−8,46 pp** | **101.385 €** |

**Befund:**
- Die Vernachlässigung von Steuern überschätzt die Überlebenswahrscheinlichkeit um **8,46 Prozentpunkte** (reale Lebenszeit-Steuerlast im Median: **101.385 €**).
- **FIFO-Effekt:** Gegenüber der vereinfachten Durchschnittskostenmethode verursacht das gesetzliche FIFO-Prinzip **+4.426 € höhere reale Steuern** und −0,44 pp Survival Rate, da in den ersten Rentenjahren gezielt die ältesten Tranchen mit dem höchsten Gewinnanteil liquidiert werden.
- **Vorabpauschale (§ 18 InvStG):** Trotz Anrechnung nach § 19 InvStG verringert der jährliche Liquiditätsabfluss den Zinseszinseffekt der Steuerstundung und senkt das reale Median-Rentenkapital um **−12.597 € (−2,7 %)**.

---

### 4.4 Experiment 4: Fondskosten (TER) & Entnahme-Sensitivität

| Kostenregime & Entnahme (netto, real) | Median Rente (real) | CVaR 5 % (real) | Survival Rate (90 J.) | Sharpe Ratio |
| :--- | ---: | ---: | ---: | ---: |
| ETF (0,20 % TER) · 1.500 €/Mon. | 459.473 € | 139.169 € | **64,75 %** | 0,27 |
| ETF (0,20 % TER) · 1.800 €/Mon. | 459.473 € | 139.169 € | 55,14 % | 0,27 |
| ETF (0,20 % TER) · 2.200 €/Mon. | 459.473 € | 139.169 € | 43,81 % | 0,27 |
| Aktiver Fonds (1,50 % TER) · 1.500 €/Mon. | 351.940 € | 113.552 € | 43,67 % | 0,19 |
| **Aktiver Fonds (1,50 % TER) · 1.800 €/Mon.** | **351.940 €** | **113.552 €** | **33,66 %** | **0,19** |

**Befund:** Eine TER-Differenz von 1,30 Prozentpunkten (0,20 % vs. 1,50 %) reduziert das reale Median-Rentenvermögen um **−107.533 € (−23,4 %)** und lässt die Survival Rate bei 1.800 € Entnahme um **−21,48 Prozentpunkte** einbrechen. Bemerkenswert: Ein kostengünstiger ETF trägt **2.200 €/Monat** mit einer höheren Sicherheit (43,81 %) als ein aktiver Fonds **1.500 €/Monat** (43,67 %).

---

## 5. Diskussion, Handlungsempfehlungen & Modellgrenzen

### Implikationen für die Praxis
1. **Kosten schlagen Allokations-Feintuning:** Der Unterschied zwischen 0,20 % und 1,50 % TER (−23,4 % Endvermögen) übersteigt sämtliche sekundären Steuer- und Verteilungseffekte bei Weitem.
2. **Aktienquote & § 20 InvStG:** Langfristige Sparer sollten die 51-%-Schwelle (Aktienfonds-Teilfreistellung) im Blick behalten und bei hohen Entnahmezielen das Langlebigkeitsrisiko defensiver Portfolios nicht unterschätzen.
3. **Steueroptimierung gegen FIFO:** Da FIFO die ältesten, gewinnreichsten Tranchen zuerst auflöst, kann in der Praxis ein **Depot-Split (Mehr-ETF-Strategie über die Zeit)** die effektive Steuerlast in den ersten Rentenjahren legal Richtung LIFO verschieben.

### Kritische Einordnung & Ausblick
Das Modell abstrahiert bewusst von (a) zeitvariabler Volatilität (GARCH-Clustering), (b) stochastischer, mit Aktienrenditen korrelierter Inflation, (c) dynamischen Entnahmeregeln (z. B. Guyton-Klinger-Guardrails statt starrer Realentnahme) sowie (d) variablen Basiszinsen bei der Vorabpauschale. Eine Erweiterung auf **Regime-Switching-Prozesse (Markov-Ketten)** und **dynamische Entnahmeregeln** stellt ein vielversprechendes Forschungsfeld für weiterführende Arbeiten dar.

---

## 6. Reproduzierbarkeit & Interaktiver Begleiter

- **Interaktiver Simulator (identische Engine):** [finanz-kompass.html](file:///C:/Users/sebas/.gemini/antigravity/brain/ba6fe5f0-a5ef-4895-b4ac-252cb7eeaf6a/finanz-kompass.html)
- **Simulationsskript ($N = 10.000$, Seed `20261216`):** [run_study.mjs](file:///C:/Users/sebas/.gemini/antigravity/brain/ba6fe5f0-a5ef-4895-b4ac-252cb7eeaf6a/scratch/run_study.mjs)

---

## Literaturverzeichnis

- Bengen, W. P. (1994). Determining Withdrawal Rates Using Historical Data. *Journal of Financial Planning*, 7(4), 171–180.
- Cooley, P. L., Hubbard, C. M., & Walz, D. T. (1998). Retirement Savings: Choosing a Withdrawal Rate That Is Sustainable. *AAII Journal*, 20(2), 16–21.
- Glasserman, P. (2004). *Monte Carlo Methods in Financial Engineering*. Springer.
- Investmentsteuergesetz (InvStG) in der Fassung vom 19. Juli 2016 (BGBl. I S. 1730), §§ 18–20.
- Markowitz, H. (1952). Portfolio Selection. *The Journal of Finance*, 7(1), 77–91.
- Rockafellar, R. T., & Uryasev, S. (2000). Optimization of Conditional Value-at-Risk. *Journal of Risk*, 2(3), 21–41.
