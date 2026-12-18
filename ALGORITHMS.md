# Kama Underwriting & Fraud Engine — Algorithm Reference

This document details all **12 algorithms** powering Kama's cash-flow underwriting and Level-2 graph fraud detection engine, including their academic references, how each is valued in the pipeline, and how they are weighted into the final credit decision.

---

## End-to-End Architecture

```text
Raw Multi-Account Ledger + AA Feed + Device/Geo Telemetry + Bureau/GST/SHG Data
   │
   ▼
[Layer 1: Algorithms 1–5]  ──► Composite Fraud Risk (0.0 – 1.0) + Tainted Txn IDs
   │
   ▼
[Layer 2: Algorithms 6–10] ──► Purified Monthly Income, CQR Band, Lean-Month Floor, ISI, Consumption Regularity
   │
   ▼
[Layer 3: Algorithms 11–12] ─► Social Centrality + 0–100 Scorecard + Isotonic PD + Max Safe EMI + Decision
```

---

## Layer 1: Graph Fraud & Behavioral Forensics (`composite_fraud_risk`)

Each Layer-1 algorithm outputs a normalized score $A_i \in [0, 1]$. They are combined into a single `composite_fraud_risk` score:

$$\text{Composite Fraud Risk} = \min\Big(1.0,\; 0.26\,A_2 + 0.22\,A_1 + 0.22\,A_3 + 0.17\,A_4 + 0.13\,A_5\Big)$$

In Layer 3 (Algorithm 12), `composite_fraud_risk` deducts up to **`−45.0` points** (`−45 × composite_fraud_risk`) and triggers an automatic **Hard Reject** if `composite_fraud_risk >= 0.45`.

### Weight Summary (Layer 1 = 100%)

| # | Algorithm | Weight in Layer 1 | Max Scorecard Deduction (`× 45`) | Primary Role |
| :---: | :--- | :---: | :---: | :--- |
| **2** | **Temporal Graph Cycles** | **26%** | `−11.70 pts` | Circular `A → B → C → A` round-tripping (`<= 5` hops, `<= 7` days) |
| **1** | **FlowScope Pass-Through & Fan-In/Out** | **22%** | `−9.90 pts` | 24h mule pass-through sweeps (`>= 85%–95%`) & fan-in/fan-out |
| **3** | **Level-2 Temporal Line-Graph & PPR Diffusion** | **22%** | `−9.90 pts` | 1–2 hop open layering (`Applicant → Intermediary → External Sink`) |
| **4** | **MAD Cash-Stuffing & Smurfing Z-Score** | **17%** | `−7.65 pts` | Pre-loan CDM cash spikes & sub-₹50,000 structuring |
| **5** | **Digital Footprint & Telemetry Anomaly** | **13%** | `−5.85 pts` | Shared devices, untrusted devices, geo-jumps, late-night spikes |

---

### Algorithm 1 — FlowScope Pass-Through & Fan-In/Out (**22%**)
* **Research Reference:** Xiangfeng Li, Shenghua Liu, Zifeng Li, Xiaotian Han, Chuan Shi, Bryan Hooi, He Huang, & Xueqi Cheng (2020). *"FlowScope: Spotting Money Laundering Based on Graphs"*. **AAAI-20** — [DOI: 10.1609/aaai.v34i04.5906](https://doi.org/10.1609/aaai.v34i04.5906) · [AAAI Proceedings](https://ojs.aaai.org/index.php/AAAI/article/view/5906).
* **How It Is Used:** Models inflows and outflows across the applicant's accounts to detect mule accounts that receive funds and immediately sweep them out without retaining genuine working balances. Flagged pass-through inflows are excluded from Layer-2 income reconstruction.
* **How It Is Valued:** Flags 24-hour inflow→outflow retention `>= 85%–95%` and measures overall outflow-to-inflow concentration and unique inflow/outflow counterparty counts (`score` in `[0.0, 1.0]`).

### Algorithm 2 — Temporal Graph Cycles (**26%**)
* **Research Reference:** Yejin Kim, Youngbin Lee, Minyoung Choe, Sungju Oh, & Yongjae Lee (2024). *"Temporal Graph Networks for Graph Anomaly Detection in Financial Networks"*. **arXiv:2404.00060** — [https://arxiv.org/abs/2404.00060](https://arxiv.org/abs/2404.00060).
* **How It Is Used:** Detects artificial turnover inflation where an applicant bounces funds through accomplices and back to themselves before applying for a loan.
* **How It Is Valued:** Traverses timestamp-ordered directed transfers (`t_1 <= t_2 <= ...`) for cycles returning to the applicant within `<= 5` hops and `Δt <= 7 days`. Scored as `min(1.0, detected_cycles × 0.18)`.

### Algorithm 3 — Level-2 Temporal Line-Graph & PPR Diffusion (**22%**)
* **Research References:**
  * Mark Weber et al. (2019). *"Anti-Money Laundering in Bitcoin: Experimenting with Graph Convolutional Networks for Financial Forensics"*. **KDD '19 Workshop / arXiv:1908.02591** — [https://arxiv.org/abs/1908.02591](https://arxiv.org/abs/1908.02591).
  * Yingtong Dou, Zhiwei Liu, Li Sun, Yutong Deng, Hao Peng, & Philip S. Yu (2020). *"Enhancing Graph Neural Network-based Fraud Detectors against Camouflaged Fraudsters (CARE-GNN)"*. **ACM CIKM 2020 / arXiv:2008.08692** — [https://arxiv.org/abs/2008.08692](https://arxiv.org/abs/2008.08692).
  * Combined with multi-hop **LAS-GNN / LineMVGNN / AMLPD** 2-hop temporal line-graph patterns.
* **How It Is Used:** Catches open layering (`Applicant → Kama Intermediary → External Exit Sink`) where funds leave the bank ecosystem and never loop back to the applicant.
* **How It Is Valued:** Expands 1-hop Kama counterparties into their 60-day outgoing Level-2 transactions, measures rapid 2-hop pass-through motifs (`dt <= 24h`, retention `80%–105%`), propagates Personalized PageRank (`PPR`) risk with `0.85` decay, and combines them as:
  $$\text{Score} = \min\Big(1.0,\; 0.45 \times \text{rapid\_2hop\_rate} + 0.35 \times \text{ppr\_risk} + 0.20 \times \max(\text{neighbor\_risk\_ratio},\, \text{dispersion\_score})\Big)$$

### Algorithm 4 — MAD Cash-Stuffing & Smurfing Z-Score (**17%**)
* **Research Reference:** Robust Median Absolute Deviation (MAD) anomaly detection applied to structured cash deposits.
* **How It Is Used:** Detects last-minute CDM/agent cash padding meant to inflate bank balances or evade the ₹50,000 PAN reporting threshold.
* **How It Is Valued:** Computes $Z = 0.6745 \times (\text{max\_cash} - \text{median\_in}) / \text{MAD\_in}$ on cash deposits, adding `+0.10` per CDM spike (`>= ₹10,000`), `+0.06` per round/sub-₹50k structuring deposit, and `+0.25` when `Z > 3.5` (clamped to `1.0`).

### Algorithm 5 — Digital Footprint & Telemetry Anomaly (**13%**)
* **Research Reference:** Tobias Berg, Valentin Burg, Ana Gombović, & Manju Puri (2020). *"On the Rise of FinTechs: Credit Scoring Using Digital Footprints"*. **The Review of Financial Studies**, Vol. 33, Issue 7, pp. 2845–2897 — [DOI: 10.1093/rfs/hhz099](https://doi.org/10.1093/rfs/hhz099).
* **How It Is Used:** Flags account takeover, mule-farm device sharing, and abnormal transaction timing.
* **How It Is Valued:** Combines shared-device usage across persons (`+0.35`), untrusted devices (`+0.25` each), impossible geo-location jumps (`+0.08` each, max `0.30`), and late-night `00:00–05:00` transaction ratio `> 15%` (`+0.20`), clamped to `1.0`.

---

## Layer 2: Income Reconstruction & Volatility

Layer 2 purifies inflows by removing `own_money` transfers, Layer-1 flagged fraud transactions, and uncorroborated CDM spikes (`>= ₹10,000`).

### Algorithm 6 — Verifiability-Weighted Income Aggregation
* **Research Reference:** Multi-tier cash-flow verification adapted for India's Account Aggregator (AA) + MSME/gig ecosystem.
* **How It Is Used:** Prevents unverified self-declared cash from inflating borrowing capacity while still crediting corroborated informal income.
* **How It Is Valued:**
  * **Tier 1 (100%):** Verified bank credits, gig platform earnings, merchant settlements, and co-op ledgers.
  * **Tier 2 (65%–100%):** Customer confirmations (`100%` if linked to a ledger transaction, `65%` if peer-confirmed).
  * **Tier 3 (Capped at 35% of Tier 1):** Self-declared cash, capped at `0.35 × Tier 1`. Also computes source concentration **HHI**.

### Algorithm 7 — Empirical Bayes Hierarchical Shrinkage
* **Research Reference:** Keming Yu & Rana A. Moyeed (2001). *"Bayesian Quantile Regression"*. **Statistics & Probability Letters**, Vol. 54, Issue 4, pp. 437–447 — [DOI: 10.1016/S0167-7152(01)00124-9](https://doi.org/10.1016/S0167-7152(01)00124-9) (combined with hierarchical Empirical Bayes shrinkage).
* **How It Is Used:** Stabilizes income estimates for thin-file applicants with only 1–3 months of history by borrowing strength from cohort priors `(occupation_tag, income_pattern)`.
* **How It Is Valued:** Blends observed mean with cohort prior using `w = n_months / (n_months + 3.0)`. When `n_months < 3`, supplies the quantile baseline; when `n_months < 4`, sets the conservative floor at `0.70 × posterior_mean`.

### Algorithm 8 — Conformalized Quantile Regression (CQR)
* **Research Reference:** Yaniv Romano, Evan Patterson, & Emmanuel J. Candès (2019). *"Conformalized Quantile Regression"*. **NeurIPS 2019**, Vol. 32 — [arXiv:1905.03222](https://arxiv.org/abs/1905.03222).
* **How It Is Used:** Produces distribution-free `[cqr_low, cqr_high]` income intervals that automatically widen for seasonal workers and tighten for steady salaried earners.
* **How It Is Valued:** Computes `[Q20, Q50, Q80]` with conformal margin `q = 0.15 × max(Q80 − Q20, 0.12 × Q50)`. Derives **Income Stability Index (`ISI`)** = `clamp(1 − CV, 0, 1)`, worth up to **`+18.0 pts`** in Layer 3.

### Algorithm 9 — Non-Exchangeable Adaptive Conformal Inference
* **Research Reference:** Rina Foygel Barber, Emmanuel J. Candès, Aaditya Ramdas, & Ryan J. Tibshirani (2023). *"Conformal Prediction Beyond Exchangeability"*. **The Annals of Statistics**, Vol. 51, No. 2, pp. 816–845 — [arXiv:2202.13415](https://arxiv.org/abs/2202.13415) · [DOI: 10.1214/23-AOS2275](https://doi.org/10.1214/23-AOS2275).
* **How It Is Used:** Accounts for time-series drift and recent income shocks by weighting recent months higher than older months.
* **How It Is Valued:** Uses exponential decay `λ = 0.85` (`0.85^(n − 1 − i)`) to compute `adaptive_Q20`. For `>= 4` observed months, **Lean-Month Floor** = `min(cqr_low, adaptive_Q20)`.

### Algorithm 10 — Household Consumption Regularity
* **Research Reference:** Jung Youn Lee, Joonhyuk Yang, & Eric T. Anderson (2025). *"Using Grocery Data for Credit Decisions"*. **Management Science**, Vol. 71, No. 4, pp. 2753–2777 — [DOI: 10.1287/mnsc.2022.02364](https://doi.org/10.1287/mnsc.2022.02364).
* **How It Is Used:** Captures household cash-flow resilience through essential spending consistency across MCCs (`5411` groceries, `4900` utilities, `5912` pharmacy, `5541` fuel, `4814` telecom, `9311` tax).
* **How It Is Valued:** `regularity_score = clamp(1 − CV_essential, 0, 1)`, worth up to **`+10.0 pts`** in Layer 3.

---

## Layer 3: Network Centrality & Final Scorecard

### Algorithm 11 — Social & SHG Network Centrality
* **Research Reference:** María Óskarsdóttir, Cristián Bravo, Carlos Sarraute, Jan Vanthienen, & Bart Baesens (2019). *"The Value of Big Data for Credit Scoring: Enhancing Financial Inclusion using Mobile Phone Data and Social Network Analytics"*. **Applied Soft Computing** (Vol. 74, pp. 26–39) — [https://doi.org/10.1016/j.asoc.2018.10.004](https://doi.org/10.1016/j.asoc.2018.10.004).
* **How It Is Used:** Rewards community-anchored thin-file borrowers with active Self-Help Group (SHG) memberships, accepted peer links, UPI Circle delegations, and diverse counterparties.
* **How It Is Valued (`0.0` – `1.0`, worth up to `+8.0 pts` in Algorithm 12):**
  $$\text{Network Score} = \min\Big(1.0,\; 0.35(\text{Active SHGs}) + \min(0.30,\; 0.15 \times \text{Accepted Peer Links}) + 0.20(\text{Active UPI Circles}) + \min\Big(0.25,\; \frac{\text{Unique Counterparties}}{20}\Big)\Big)$$

### Algorithm 12 — FinRegLab Cash-Flow Scorecard + Isotonic Calibrated PD
* **Research Reference:** FinRegLab (2019–2023). *"The Use of Cash-Flow Data in Underwriting Credit: Empirical Research Findings"* — [https://finreglab.org/the-use-of-cash-flow-data-in-underwriting-credit-empirical-research-findings/](https://finreglab.org/the-use-of-cash-flow-data-in-underwriting-credit-empirical-research-findings/).
* **How the Final `0–100` Score Is Valued & Weighted:**

| Component | Exact Rule | Weight / Range |
| :--- | :--- | :---: |
| **Base Score** | Starting cash-flow baseline | **`52.0 pts`** |
| **Income Stability (Algo 8)** | `ISI × 18.0` | `0` to `+18.0 pts` |
| **ADB Liquidity Cushion** | `min(12.0, adb_cushion_ratio × 2.5)` | `0` to `+12.0 pts` |
| **Consumption Regularity (Algo 10)** | `regularity_score × 10.0` | `0` to `+10.0 pts` |
| **Network Centrality (Algo 11)** | `network_score × 8.0` | `0` to `+8.0 pts` |
| **Full KYC & Verified GSTIN** | `+6.0` (`kyc_level == full`) + `+6.0` (verified active GSTIN) | `0` to `+12.0 pts` |
| **Layer-1 Fraud Risk (Algos 1–5)** | `−45.0 × composite_fraud_risk` | `0` to `−45.0 pts` |
| **Lean-Month FOIR (`FOIR_lean`)** | `−8.0` if `> 0.35`; `−18.0` if `> 0.55` | `0` to `−18.0 pts` |
| **Delinquent Loan DPD** | `−min(28.0, max_dpd × 0.55)` | `0` to `−28.0 pts` |
| **Open Identity / GSTIN-PAN Conflicts** | `−22.0` per open conflict | `−22.0 pts` each |
| **Overdue Card Statements** | `−10.0` per overdue statement | `−10.0 pts` each |
| **Failed NACH / Auto-Debits** | `−7.5` per failed NACH | `−7.5 pts` each |
| **Excess Bureau Enquiries** | `−3.5` per enquiry above 2 | `−3.5 pts` each |

* **Hard Reject Gates:** `composite_fraud_risk >= 0.45`, OR `open_conflicts > 0`, OR `max_dpd >= 30` $\rightarrow$ **`REJECT`**.
* **Decision Grades:** `>= 82` $\rightarrow$ **Grade A (`APPROVE`)**, `>= 58` $\rightarrow$ **Grade B (`CONDITIONAL_APPROVE`)**, `< 58` $\rightarrow$ **Grade C (`MANUAL_REVIEW`)**.
* **Max Safe EMI & Principal:** `max_safe_emi = max(0, 0.45 × lean_month_floor − existing_obligations)`, converted to max eligible principal using reducing-balance present value.
* **Isotonic Calibrated PD:** Score `[0, 25, 45, 60, 75, 88, 100]` maps piecewise-monotonically to Probability of Default `[0.85, 0.62, 0.34, 0.16, 0.065, 0.022, 0.008]`.
