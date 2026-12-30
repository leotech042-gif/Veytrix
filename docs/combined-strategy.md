# Veytrix Combined Strategy (APA + SMC + Price Action)

This document links three methods into one rule set:

- **APA** = Analysis → Point of Interest → Action. The workflow.
- **SMC** = liquidity, order blocks, fair value gaps, premium and discount. The location.
- **Pure price action** = bars, swings, zones, closed-bar confirmation. The trigger and the levels.

The goal is one clear model: **Context → Zone → Sweep → Shift → Entry → Stop → Target**.

A valid setup needs all seven parts. If one part is missing, there is no trade.
A direction without a setup is not a signal.

---

## 1. Similarities (where the three methods agree)

| Point | APA | SMC | Price action |
|---|---|---|---|
| Start from the high timeframe | Yes | Yes (D1/H4 bias) | Yes (trend) |
| Trade from a marked level, not the middle | POI | OB / FVG / PD array | Support, resistance, zone |
| Wait for proof before entry | Action | Sweep + MSS | Closed rejection or breakout bar |
| Stop at invalidation, not at a random amount | Implied | Below sweep | Below structure |
| Target is a visible level | Implied | Next liquidity pool | Next swing / measured move |
| Low frequency, selective | Yes | Yes | Yes |

## 2. Differences (and what we take from each)

| Point | APA | SMC | Price action | What we take |
|---|---|---|---|---|
| Core idea | Two timeframes filter fake moves | Liquidity and imbalance drive price | Bar-by-bar reading | Two timeframes + liquidity + closed bars |
| Trigger | Not public | Sweep + CHoCH + FVG/OB retrace | Pin, engulfing, inside bar, retest | Sweep + closed-bar MSS, entry on retrace |
| Stop | Not public | Beyond sweep or OB candle | Beyond pattern extreme | Beyond the sweep extreme, wider of the two |
| Entry style | Precision | Limit in the gap or block | Stop order above the bar | Limit at 50% of the FVG (fallback: 62% OTE) |
| Time filter | Not stated | Killzones | Not stated | Session windows |
| Weakness | Vague, paid | Over-labeling, redrawing | Subjective patterns | Fixed definitions, one trigger rule |

---

## 3. The model (Veytrix Confluence Model)

### Step 1 – Context (APA "Analysis")

- Read **D1**: trend or range, main swing highs and lows.
- Read **H4**: does H4 agree with D1?
- **Rule:** D1 and H4 must point the same way. If they disagree, bias = neutral, no trade.
- Mark the **dealing range** = last clear D1/H4 swing low to swing high.
- **Rule:** buy only in the discount half (below 50%). Sell only in the premium half (above 50%).

Output: `direction` = long | short | neutral.

### Step 2 – Point of interest (SMC + price action)

Mark only these zones, on H4 and H1:

1. **Order block** – last opposite candle before a strong move.
2. **Fair value gap** – three candles with no overlap between candle 1 and candle 3.
3. **Prior day high / low** and **week high / low**.
4. **Equal highs / equal lows** (liquidity).
5. **Range edge** or role-reversal level.

Rules:

- The zone must be **fresh** (not already tapped after the move that made it).
- The zone must overlap at least one other marked level. One level alone is not enough.
- A zone inside the premium half is only for shorts. A zone inside the discount half is only for longs.

Output: a short list of 1 to 3 zones, each with a price band.

### Step 3 – Sweep (SMC liquidity)

- Price must reach the zone.
- Price must **take out** a visible level: a swing high/low, equal highs/lows, or prior day high/low.
- The sweep must happen **at or just beyond** the zone.

Rule: a break with no rejection is a breakout, not a sweep. Wait.

### Step 4 – Shift (trigger)

On M15 (higher timeframes: H1 or H4):

- Price makes a **CHoCH / MSS** against the sweep direction.
- The break must be a **closed candle** beyond the swing, with **displacement** (body larger than the average of the last 10 bodies).
- The displacement should leave an **FVG**.

Rule: wick-only breaks do not count. No shift, no trade.

### Step 5 – Entry

- Place a **limit order at 50% of the displacement FVG**.
- If there is no FVG, use the **62%–79% retrace (OTE)** of the displacement leg.
- If there is no FVG and no OTE area, skip.
- **Cancel the order if price does not retrace within 12 bars** on the entry timeframe. Do not chase.

Output: entry price, order type, expiry.

### Step 6 – Stop loss

- Place the stop **beyond the sweep extreme**, plus a buffer.
- Buffer = the larger of: 0.15 × ATR(14) on the entry timeframe, or 2 × spread.
- Never place the stop inside the zone or between the entry and the sweep extreme.

### Step 7 – Targets

| Target | Price | Action |
|---|---|---|
| TP1 | Nearest opposing liquidity (swing, prior day high/low), minimum 1R | Close 50%, move stop to entry |
| TP2 | Next liquidity pool, minimum 2R | Close 30% |
| TP3 | Dealing-range high/low or measured move | Close the rest, or trail below swing lows (long) |

- If TP1 is less than 1R away, skip the setup. There is no room.
- If the room to TP2 is less than 2R, take the setup as TP1 only, and mark it lower grade.

### Step 8 – Invalidation (before and after entry)

- Price closes back through the entry zone against the trade → cancel.
- Price hits the entry timeframe swing that made the shift → exit early.
- No follow-through within 20 bars after entry → exit or tighten.
- Never widen the stop. Never add to a losing trade.

---

## 4. No-trade filters

Do not trade when any of these is true:

1. D1 and H4 disagree.
2. Price is on the wrong side of the 50% level.
3. The zone is already tested.
4. No sweep, or a sweep with no shift.
5. Spread is above 1.5 × its normal value.
6. High-impact news within 30 minutes (CPI, NFP, FOMC, rate decisions).
7. Room to TP1 is under 1R.
8. Fewer than 3 of the 6 checklist items below are true.

## 5. Setup grading

| Grade | Conditions |
|---|---|
| **A** | D1 + H4 + H1 agree, zone overlaps 2+ levels, clean sweep, strong displacement, TP2 ≥ 3R |
| **B** | D1 + H4 agree, zone overlaps 1 level, normal displacement, TP2 ≥ 2R |
| **C** | Everything else that still passes all steps. Trade at half size, or skip. |

Risk per trade: fixed % of account. A = full size, B = 0.75 size, C = 0.5 size.

---

## 6. The 6-item checklist

1. HTF bias clear and aligned (D1 + H4).
2. Price in the correct premium or discount half.
3. Zone is fresh and overlaps another level.
4. Liquidity swept at the zone.
5. Closed-bar MSS with displacement.
6. Room to TP1 ≥ 1R and to TP2 ≥ 2R.

All 6 = A setup. 5 = B. 4 = C or skip. 3 or fewer = no trade.

---

## 7. Win rate: what is true and what is not

There is no guaranteed high win rate. Win rate is a **choice about targets**:

| Target plan | Typical effect |
|---|---|
| TP1 at 1R, close 100% | Higher win rate, small average win |
| TP1 at 1R (50%) + runner to 3R | Medium win rate, larger average win |
| Single target at 3R | Lower win rate, needs fewer winners to profit |

The edge comes from **expectancy**, not win rate:

`Expectancy = (win rate × average win) − (loss rate × average loss)`

Example: 50% wins at 2R = `0.5 × 2R − 0.5 × 1R = +0.5R` per trade.

So the strategy works this way:

- **High selectivity** (all filters) raises the win rate.
- **Partial at TP1 + break-even** cuts full losses.
- **Runner to TP2/TP3** keeps the average win above 1R.

This is a hypothesis. It must be tested before it is trusted.

---

## 8. Mapping to the Veytrix signal engine

| Engine field | Strategy rule |
|---|---|
| `direction` | Step 1 (D1 + H4) |
| `type = "setup"` | Only when steps 1–7 all pass. No bias-only card. |
| `setupStyle` quick | Entry M1–M15, TP1 ≈ 1R, TP2 ≈ 2R, final 1:2 to 1:3 |
| `setupStyle` intraday | Entry M15–H4, TP1 ≈ 1.5R, TP2 ≈ 3R, final 1:5 or better |
| `entryStatus` pending | Step 5 limit not filled yet |
| `entryStatus` ready | Price inside the FVG/OB band |
| TP1 alert → break-even | Step 7: 50% close, SL to entry (already in the MT5 bridge) |
| Reject / `null` | Any filter in section 4 is true |

---

## 9. Test plan (before any live use)

1. Write the rules into code with fixed numbers. No manual redrawing.
2. Backtest on at least 2 years of M15 data for 6–10 pairs, with spread and commission.
3. Record for every trade: grade, style, session, RR to TP1/TP2, result in R.
4. Measure: win rate, average R, profit factor, max drawdown, expectancy, trades per month.
5. Forward test on demo for 100 trades.
6. Only then compare with the current engine settings.

Minimum target before live size: **profit factor > 1.3 and positive expectancy after costs**, over at least 200 trades.

---

## 10. Backtest results (Dec 2026)

Script: `apps/api/scripts/backtest-intraday.ts`.
Data: Yahoo Finance H1, about 2.9 years (730 days), 21 instruments. Costs = estimated spread, charged in R.
Rules tested exactly as in section 3, with these switches:

| Config | Trades | Win rate | Avg R | Profit factor | Max DD | Avg win | Avg loss | RR TP1 / TP2 |
|---|---|---|---|---|---|---|---|---|
| 50% entry + partials (base) | 135 | 56.3% | +0.13 | 1.29 | 8.7R | 1.06R | -1.06R | 1.16 / 2.15 |
| **62% entry + partials** | **113** | **65.5%** | **+0.28** | **1.76** | **4.3R** | **0.99R** | **-1.07R** | **1.20 / 2.18** |
| 62% entry + single TP2 | 112 | 44.6% | +0.33 | 1.56 | 10.9R | 2.07R | -1.07R | 1.21 / 2.20 |
| 62% entry, no HTF filter | 186 | 66.1% | +0.27 | 1.72 | 6.5R | 0.97R | -1.10R | 1.14 / 2.20 |

### 10.1 Target-size test (same entry: 62%, HTF filter on)

| Plan | Trades | Win rate | Avg R | PF | Max DD | Avg win | First 70% | Last 30% |
|---|---|---|---|---|---|---|---|---|
| **Scalp 1:1, one target** | **118** | **72.9%** | **+0.38** | **2.29** | **3.6R** | 0.91R | 72.0% / +0.36R | 75.0% / +0.41R |
| Scalp 1:2 (50% at 1R, BE) | 117 | 73.5% | +0.27 | 1.95 | 3.3R | 0.75R | 72.8% / +0.21R | 75.0% / +0.40R |
| Intraday 1:5, one target | 111 | 25.2% | +0.43 | 1.54 | 20.6R | 4.89R | 18.2% / +0.01R | 41.2% / +1.38R |
| Intraday 1:5 (50% at 2R, BE) | 112 | 47.3% | +0.35 | 1.63 | 14.6R | 1.94R | 38.5% / +0.01R | 67.6% / +1.15R |
| Swing 1:8 (50% at 3R, BE) | 110 | 30.0% | +0.25 | 1.33 | 18.1R | 3.33R | 26.0% / +0.04R | 39.4% / +0.75R |

How often price reaches each multiple of risk, from the same entries:

| 1R | 2R | 3R | 5R | 8R |
|---|---|---|---|---|
| 73% | 47% | 31% | 25% | 15% |

What this says:

- A **minimum 1:5 target is possible**, but only about 1 trade in 4 ever reaches 5R. The equity curve is rough (max DD 20.6R) and the first half of the data is flat.
- A **1:8 target needs about 8 trades to produce one winner**. Profit factor 1.33 with 18R drawdown is too weak to rely on.
- **Scalp at 1:1 is the best plan in this test** on all counts: 72.9% win, +0.38R per trade, PF 2.29, 3.6R drawdown, and it holds up in both halves.
- Scalp at 1:2 is close behind, with a smaller average win but the same stability.
- Reaching 1R happens 73% of the time. Reaching 2R happens 47% of the time. This is the basis of the results above.

Chosen setting for now: scalp 1:1 as the main model. Intraday 1:5 and swing 1:8 are allowed but only at reduced size, because their drawdown is 4 to 6 times larger.

### 10.2 Fast in-and-out scalping (small target, wide stop)

| Plan | Trades | Win rate | Avg R | PF | Max DD | Avg win | Avg loss | Avg time in trade |
|---|---|---|---|---|---|---|---|---|
| **Micro 0.25R target** | 123 | **96.7%** | +0.15 | 8.88 | 1.1R | 0.17R | -0.58R | **0.5h** |
| **Micro 0.5R target** | 122 | **95.1%** | +0.34 | 7.57 | 1.2R | 0.41R | -1.06R | 2.1h |

That is the high win rate and the quick in-and-out that a scalping bot promises. The limits are real:

1. **Frequency is low.** All plans take about 1 trade every 6 days on each of the 21 symbols. The setups are rare. "Open, close, see another setup at once" is not what these rules give. To get many trades you must drop the filters, and then the edge goes away.
2. **Cost takes a large share of a small target.** The spread costs about 0.08R on every trade. That is 32% of a 0.25R target and 16% of a 0.5R target. Double the slippage and the micro plan makes almost nothing.
3. **One loss is many wins.** On the 0.25R plan, one loss (-0.58R) needs about 3.4 wins to get back. The win rate looks high, but each bad trade costs much more than each good one.
4. **More positions do not add edge.** Ten positions from one signal = one risk, ten times larger. Profit and loss both scale, so the risk of ruin grows first.
5. **Big lots scale the same R.** With the 0.5R plan, +0.34R per trade means: risk $100 per trade gives $34 average, and a loss is about $106. Risk $3,000 per trade gives about $1,000 average, and a loss is about $3,180. The lot size does not change the edge; it changes the size of the swings.
6. **This test uses hourly bars.** Entry, stop and target inside one bar are not modelled. Real ticks, slippage, requotes and broker limits on fast scalping make live results worse, not better.

What this says:

- A **deep 62% entry** beats the 50% entry. Better price, smaller loss size, higher win rate.
- **Partials + break-even** give a better equity curve than one far target (max DD 4.3R vs 10.9R).
- The **HTF filter does not add edge** in this test. It only cuts trade count (113 vs 186). Keep it for discipline, not for profit.
- Full loss is about -1R, average win about +1R, so the edge comes from the **high hit rate**, not from big winners.

Limits of this test:

- Only about 3 years of hourly data. Different markets will differ.
- No session filter and no news filter were applied.
- Confluence scoring (grade A/B/C) and overlapping zone checks were not enforced.
- Fill price assumes the limit fills exactly; slippage is only partly covered by the spread cost.
- 2 to 10 trades per symbol. Per-symbol records are too small to judge.

Before live size: forward test 100 trades on demo, then compare live results with these numbers.

## 11. Sources

- APA: https://lowkeyfx.com/apa-strategy
- ICT 2022 model: https://innercircletrader.net/tutorials/complete-ict-trading-strategy-2022/
- ICT liquidity sweep: https://innercircletrader.net/tutorials/ict-liquidity-sweep-vs-liquidity-run/
- Price action pin bar: https://priceaction.com/price-action-university/strategies/pin-bar/
- Price action confluence: https://priceaction.com/blog/articles/simplest-trading-strategy-in-the-world/
- CME support/resistance: https://www.cmegroup.com/education/courses/technical-analysis/support-and-resistance
- CME risk control: https://www.cmegroup.com/education/courses/trade-and-risk-management/controlling-risk

This document is a trading hypothesis, not financial advice. No rule set has a guaranteed win rate.
