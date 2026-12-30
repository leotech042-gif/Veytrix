/**
 * Backtest for the linked APA + SMC + price-action model.
 *
 * Data: Yahoo Finance. Hourly mode resamples H1 -> H4 and D1 for the top-down
 * check, then trades H1. Daily mode is kept for a long-history check.
 * Stooq currently blocks automated CSV downloads with a JS challenge.
 *
 * Run: corepack pnpm exec tsx scripts/backtest-intraday.ts [hourly|daily|both]
 */
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Candle = { t: number; o: number; h: number; l: number; c: number };

type SymbolDef = { ticker: string; spread: number };

const SYMBOLS: Record<string, SymbolDef> = {
  EURUSD: { ticker: "EURUSD=X", spread: 0.0001 },
  GBPUSD: { ticker: "GBPUSD=X", spread: 0.00012 },
  USDJPY: { ticker: "USDJPY=X", spread: 0.012 },
  AUDUSD: { ticker: "AUDUSD=X", spread: 0.00012 },
  USDCAD: { ticker: "USDCAD=X", spread: 0.00014 },
  USDCHF: { ticker: "USDCHF=X", spread: 0.00014 },
  NZDUSD: { ticker: "NZDUSD=X", spread: 0.00016 },
  EURJPY: { ticker: "EURJPY=X", spread: 0.014 },
  XAUUSD: { ticker: "GC=F", spread: 0.30 },
  US500: { ticker: "^GSPC", spread: 0.4 },
  US30: { ticker: "^DJI", spread: 2 },
  USTEC: { ticker: "^NDX", spread: 2 },
  EURGBP: { ticker: "EURGBP=X", spread: 0.00012 },
  EURCHF: { ticker: "EURCHF=X", spread: 0.00014 },
  GBPJPY: { ticker: "GBPJPY=X", spread: 0.02 },
  AUDJPY: { ticker: "AUDJPY=X", spread: 0.014 },
  CADJPY: { ticker: "CADJPY=X", spread: 0.014 },
  CHFJPY: { ticker: "CHFJPY=X", spread: 0.016 },
  USOIL: { ticker: "CL=F", spread: 0.03 },
  BTCUSD: { ticker: "BTC-USD", spread: 20 },
  ETHUSD: { ticker: "ETH-USD", spread: 2 },
  DE30: { ticker: "^GDAXI", spread: 2 },
};

const CACHE_DIR = "/tmp/veytrix-backtest";

async function fetchYahoo(ticker: string, interval: string, range: string): Promise<Candle[]> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const file = join(CACHE_DIR, `${ticker.replace(/[^a-z0-9]/gi, "_")}-${interval}-${range}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as Candle[];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    ticker,
  )}?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${ticker}: HTTP ${res.status}`);
  const json = (await res.json()) as {
    chart?: {
      result?: {
        timestamp?: number[];
        indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[] }[] };
      }[];
    };
  };
  const result = json.chart?.result?.[0];
  const q = result?.indicators?.quote?.[0];
  const ts = result?.timestamp ?? [];
  const candles: Candle[] = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q?.open?.[i];
    const h = q?.high?.[i];
    const l = q?.low?.[i];
    const c = q?.close?.[i];
    if (![o, h, l, c].every((v) => typeof v === "number" && Number.isFinite(v))) continue;
    candles.push({ t: ts[i] * 1000, o: o as number, h: h as number, l: l as number, c: c as number });
  }
  writeFileSync(file, JSON.stringify(candles));
  return candles;
}

// ---------- aggregation ----------

function aggregate(c: Candle[], keyOf: (t: number) => number): { candles: Candle[]; map: number[] } {
  const out: Candle[] = [];
  const map: number[] = [];
  let lastKey = Number.NaN;
  for (const bar of c) {
    const key = keyOf(bar.t);
    if (key !== lastKey) {
      out.push({ ...bar });
      lastKey = key;
    } else {
      const agg = out[out.length - 1];
      agg.h = Math.max(agg.h, bar.h);
      agg.l = Math.min(agg.l, bar.l);
      agg.c = bar.c;
    }
    map.push(out.length - 1);
  }
  return { candles: out, map };
}

// ---------- indicators ----------

function trueRange(c: Candle[], i: number): number {
  if (i === 0) return c[0].h - c[0].l;
  return Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
}

function atrSeries(c: Candle[], period = 14): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < c.length; i++) {
    const tr = trueRange(c, i);
    if (i < period) {
      sum += tr;
      out.push(sum / (i + 1));
    } else {
      out.push((out[i - 1] * (period - 1) + tr) / period);
    }
  }
  return out;
}

function avgBodySeries(c: Candle[], period = 14): number[] {
  const out: number[] = [];
  let sum = 0;
  const buf: number[] = [];
  for (let i = 0; i < c.length; i++) {
    const body = Math.abs(c[i].c - c[i].o);
    sum += body;
    buf.push(body);
    if (buf.length > period) sum -= buf.shift()!;
    out.push(sum / buf.length);
  }
  return out;
}

type Pivot = { i: number; price: number; kind: "high" | "low" };

function pivots(c: Candle[], lookback: number): Pivot[] {
  const out: Pivot[] = [];
  for (let i = lookback; i < c.length - lookback; i++) {
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= lookback; k++) {
      if (c[i].h <= c[i - k].h || c[i].h <= c[i + k].h) isHigh = false;
      if (c[i].l >= c[i - k].l || c[i].l >= c[i + k].l) isLow = false;
    }
    if (isHigh) out.push({ i, price: c[i].h, kind: "high" });
    if (isLow) out.push({ i, price: c[i].l, kind: "low" });
  }
  return out;
}

function structureState(len: number, pv: Pivot[]): ("bullish" | "bearish" | "neutral")[] {
  const state: ("bullish" | "bearish" | "neutral")[] = new Array(len).fill("neutral");
  let lastHigh: Pivot | null = null;
  let prevHigh: Pivot | null = null;
  let lastLow: Pivot | null = null;
  let prevLow: Pivot | null = null;
  let p = 0;
  for (let i = 0; i < len; i++) {
    while (p < pv.length && pv[p].i <= i) {
      const pivot = pv[p];
      if (pivot.kind === "high") {
        prevHigh = lastHigh;
        lastHigh = pivot;
      } else {
        prevLow = lastLow;
        lastLow = pivot;
      }
      p++;
    }
    if (lastHigh && prevHigh && lastLow && prevLow) {
      const hh = lastHigh.price > prevHigh.price;
      const hl = lastLow.price > prevLow.price;
      const lh = lastHigh.price < prevHigh.price;
      const ll = lastLow.price < prevLow.price;
      state[i] = hh && hl ? "bullish" : lh && ll ? "bearish" : "neutral";
    }
  }
  return state;
}

/** Map each lower-timeframe bar to the last COMPLETED higher-timeframe bar state. */
function completedStateMap(map: number[], state: ("bullish" | "bearish" | "neutral")[]) {
  return map.map((g) => (g - 1 >= 0 ? state[g - 1] : "neutral"));
}

// ---------- zones ----------

type Zone = {
  kind: "fvg" | "ob";
  dir: "bullish" | "bearish";
  top: number;
  bottom: number;
  created: number;
  invalid: boolean;
};

function buildZones(c: Candle[], atrArr: number[], bodyAvg: number[]): Zone[][] {
  const zonesByBar: Zone[][] = [];
  const live: Zone[] = [];
  for (let i = 0; i < c.length; i++) {
    if (i >= 2) {
      if (c[i].l > c[i - 2].h) live.push({ kind: "fvg", dir: "bullish", top: c[i].l, bottom: c[i - 2].h, created: i, invalid: false });
      if (c[i].h < c[i - 2].l) live.push({ kind: "fvg", dir: "bearish", top: c[i - 2].l, bottom: c[i].h, created: i, invalid: false });
    }
    if (i >= 1 && Math.abs(c[i].c - c[i].o) > 1.5 * bodyAvg[i] && bodyAvg[i] > 0) {
      const bullish = c[i].c > c[i].o;
      for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
        const opp = bullish ? c[k].c < c[k].o : c[k].c > c[k].o;
        if (opp) {
          live.push({ kind: "ob", dir: bullish ? "bullish" : "bearish", top: c[k].h, bottom: c[k].l, created: i, invalid: false });
          break;
        }
      }
    }
    for (const z of live) {
      if (z.invalid) continue;
      if (z.dir === "bullish" && c[i].c < z.bottom - 0.5 * atrArr[i]) z.invalid = true;
      if (z.dir === "bearish" && c[i].c > z.top + 0.5 * atrArr[i]) z.invalid = true;
    }
    zonesByBar.push(live.filter((z) => !z.invalid && i - z.created <= 60).slice(-40));
    for (let k = live.length - 1; k >= 0; k--) {
      if (live[k].invalid || i - live[k].created > 200) live.splice(k, 1);
    }
  }
  return zonesByBar;
}

// ---------- model ----------

type Params = {
  htfFilter: boolean;
  discountFilter: boolean;
  entryDepth: number;
  minRrTp1: number;
  minRrTp2: number;
  zoneLookback: number;
  maxBarsToFill: number;
  timeoutBars: number;
  plan: "nearest" | "fixed";
  tp1R: number | null;
  finalR: number;
};

const BASE: Params = {
  htfFilter: true,
  discountFilter: true,
  entryDepth: 0.5,
  minRrTp1: 1,
  minRrTp2: 2,
  zoneLookback: 40,
  maxBarsToFill: 12,
  timeoutBars: 96,
  plan: "nearest",
  tp1R: null,
  finalR: 2,
};

type Funnel = Record<"bias" | "discount" | "zone" | "sweep" | "shift" | "room" | "fill", number>;

type Trade = {
  symbol: string;
  dir: "bullish" | "bearish";
  entryTime: number;
  exitTime: number;
  r: number;
  grossR: number;
  outcome: "tp1" | "tp2" | "tp3" | "be" | "loss" | "timeout";
  rrTp1: number;
  rrTp2: number;
  mfeR: number;
  costR: number;
  holdH: number;
};

function backtest(
  htf: { candles: Candle[]; map: number[] },
  candles: Candle[],
  symbol: string,
  spread: number,
  params: Params,
  funnel: Funnel,
): Trade[] {
  const atrArr = atrSeries(candles);
  const bodyAvg = avgBodySeries(candles);
  const pv = pivots(candles, 3);
  const state = structureState(candles.length, pv);
  const zonesByBar = buildZones(candles, atrArr, bodyAvg);

  // Higher-timeframe bias: D1 and H4 must agree.
  const d1 = (() => {
    const agg = aggregate(htf.candles, (t) => Math.floor(t / 86_400_000));
    const p = pivots(agg.candles, 2);
    return { candles: agg.candles, map: agg.map, state: structureState(agg.candles.length, p) };
  })();
  const h4 = (() => {
    const agg = aggregate(htf.candles, (t) => Math.floor(t / 14_400_000));
    const p = pivots(agg.candles, 3);
    return { candles: agg.candles, map: agg.map, state: structureState(agg.candles.length, p) };
  })();
  const d1State = completedStateMap(d1.map, d1.state);
  const h4State = completedStateMap(h4.map, h4.state);

  // Last confirmed D1 swing high/low as of the end of each D1 bar.
  const d1Pivots = pivots(d1.candles, 2);
  const dHighAt = new Array<number>(d1.candles.length).fill(Number.NaN);
  const dLowAt = new Array<number>(d1.candles.length).fill(Number.NaN);
  {
    let hi = Number.NaN;
    let lo = Number.NaN;
    let p = 0;
    for (let g = 0; g < d1.candles.length; g++) {
      while (p < d1Pivots.length && d1Pivots[p].i + 2 <= g) {
        if (d1Pivots[p].kind === "high") hi = d1Pivots[p].price;
        else lo = d1Pivots[p].price;
        p++;
      }
      dHighAt[g] = hi;
      dLowAt[g] = lo;
    }
  }

  const trades: Trade[] = [];
  let busyUntil = -1;

  for (let i = 120; i < candles.length - 2; i++) {
    if (i <= busyUntil) continue;

    let dir: "bullish" | "bearish" | "neutral" = "neutral";
    if (params.htfFilter) {
      if (d1State[i] === h4State[i] && d1State[i] !== "neutral") dir = d1State[i];
    } else {
      dir = state[i];
    }
    if (dir === "neutral") continue;
    funnel.bias++;
    const bullish = dir === "bullish";

    // Dealing range from D1 swings.
    const dIdx = d1.map[i];
    const rangeHigh = dIdx >= 0 ? dHighAt[dIdx] : Number.NaN;
    const rangeLow = dIdx >= 0 ? dLowAt[dIdx] : Number.NaN;
    if (!Number.isFinite(rangeHigh) || !Number.isFinite(rangeLow)) continue;
    if (rangeHigh <= rangeLow) continue;
    const mid = (rangeHigh + rangeLow) / 2;
    if (params.discountFilter) {
      if (bullish && candles[i].c > mid) continue;
      if (!bullish && candles[i].c < mid) continue;
    }
    funnel.discount++;

    // Fresh zone in trade direction.
    const zones = zonesByBar[i] ?? [];
    const candidates = zones
      .filter((z) => z.dir === dir && i - z.created <= params.zoneLookback && i - z.created >= 2)
      .sort((a, b) => b.created - a.created);
    if (!candidates.length) continue;
    funnel.zone++;

    // Sweep of a swing and the zone's far edge, closed back inside.
    const lows = pv.filter((p) => p.kind === "low" && p.i + 3 <= i);
    const highs = pv.filter((p) => p.kind === "high" && p.i + 3 <= i);
    if (!lows.length || !highs.length) continue;
    const lastSwingLow = lows[lows.length - 1].price;
    const lastSwingHigh = highs[highs.length - 1].price;
    const swept = bullish
      ? candles[i].l < Math.min(lastSwingLow, candidates[0].bottom) && candles[i].c > lastSwingLow
      : candles[i].h > Math.max(lastSwingHigh, candidates[0].top) && candles[i].c < lastSwingHigh;
    if (!swept) continue;
    funnel.sweep++;

    // Shift: displacement close beyond the sweep bar's extreme.
    let shiftIdx = -1;
    for (let j = i + 1; j <= Math.min(i + 8, candles.length - 2); j++) {
      const body = Math.abs(candles[j].c - candles[j].o);
      if (body <= 1.1 * bodyAvg[j]) continue;
      if (bullish && candles[j].c > candles[i].h) {
        shiftIdx = j;
        break;
      }
      if (!bullish && candles[j].c < candles[i].l) {
        shiftIdx = j;
        break;
      }
    }
    if (shiftIdx < 0) continue;
    funnel.shift++;

    const legLow = Math.min(...candles.slice(i, shiftIdx + 1).map((c) => c.l));
    const legHigh = Math.max(...candles.slice(i, shiftIdx + 1).map((c) => c.h));
    const legRange = legHigh - legLow;
    if (legRange <= 0) continue;
    const entry = bullish
      ? legHigh - legRange * params.entryDepth
      : legLow + legRange * params.entryDepth;

    const buffer = 0.25 * atrArr[shiftIdx];
    const stop = bullish ? legLow - buffer : legHigh + buffer;
    const risk = bullish ? entry - stop : stop - entry;
    if (!(risk > 0.5 * atrArr[shiftIdx])) continue;

    let tp1: number;
    let tp2: number;
    let tp3: number;
    if (params.plan === "fixed") {
      const at = (r: number) => (bullish ? entry + risk * r : entry - risk * r);
      tp1 = at(params.tp1R ?? params.finalR);
      tp2 = at(params.finalR);
      tp3 = at(params.finalR);
    } else {
      const pools = bullish
        ? highs.map((p) => p.price).filter((p) => p > entry).sort((a, b) => a - b)
        : lows.map((p) => p.price).filter((p) => p < entry).sort((a, b) => b - a);
      const dist = (p: number) => (bullish ? p - entry : entry - p);
      const ok1 = pools.filter((p) => dist(p) >= risk * params.minRrTp1);
      const ok2 = pools.filter((p) => dist(p) >= risk * params.minRrTp2);
      tp1 = ok1.length ? ok1[0] : bullish ? entry + risk * params.minRrTp1 : entry - risk * params.minRrTp1;
      tp2 = ok2.length ? ok2[0] : bullish ? entry + risk * params.minRrTp2 : entry - risk * params.minRrTp2;
      tp3 = bullish ? Math.max(rangeHigh, entry + risk * 3) : Math.min(rangeLow, entry - risk * 3);
    }
    funnel.room++;

    // Limit entry valid for N bars.
    let fillIdx = -1;
    for (let k = shiftIdx + 1; k <= Math.min(shiftIdx + params.maxBarsToFill, candles.length - 2); k++) {
      if (bullish ? candles[k].l <= stop : candles[k].h >= stop) break;
      if (bullish ? candles[k].l <= entry : candles[k].h >= entry) {
        fillIdx = k;
        break;
      }
    }
    if (fillIdx < 0) continue;
    funnel.fill++;

    let grossR = 0;
    let remaining = 1;
    let stopNow = stop;
    let outcome: Trade["outcome"] = "timeout";
    let exitIdx = fillIdx;
    let tp1Done = false;
    let tp2Done = false;
    let mfeR = 0;

    for (let k = fillIdx; k <= Math.min(fillIdx + params.timeoutBars, candles.length - 1); k++) {
      exitIdx = k;
      const favorable = bullish
        ? (candles[k].h - entry) / risk
        : (entry - candles[k].l) / risk;
      mfeR = Math.max(mfeR, favorable);

      const hitStop = bullish ? candles[k].l <= stopNow : candles[k].h >= stopNow;
      if (hitStop) {
        grossR += remaining * ((stopNow - entry) / (bullish ? risk : -risk));
        outcome = tp2Done ? "tp2" : tp1Done ? "be" : "loss";
        remaining = 0;
        break;
      }
      if (params.tp1R !== null && !tp1Done && (bullish ? candles[k].h >= tp1 : candles[k].l <= tp1)) {
        grossR += 0.5 * ((tp1 - entry) / (bullish ? risk : -risk));
        remaining -= 0.5;
        stopNow = entry;
        tp1Done = true;
        outcome = "tp1";
        continue;
      }
      if ((params.tp1R === null || tp1Done) && !tp2Done && (bullish ? candles[k].h >= tp2 : candles[k].l <= tp2)) {
        grossR += remaining * ((tp2 - entry) / (bullish ? risk : -risk));
        remaining = 0;
        tp2Done = true;
        outcome = "tp2";
        break;
      }
    }
    if (remaining > 0) {
      grossR += remaining * ((candles[exitIdx].c - entry) / (bullish ? risk : -risk));
    }

    const costR = spread / risk;
    trades.push({
      symbol,
      dir,
      entryTime: candles[fillIdx].t,
      exitTime: candles[exitIdx].t,
      grossR,
      r: grossR - costR,
      outcome,
      rrTp1: Math.abs(tp1 - entry) / risk,
      rrTp2: Math.abs(tp2 - entry) / risk,
      mfeR,
      costR,
      holdH: (candles[exitIdx].t - candles[fillIdx].t) / 3_600_000,
    });
    busyUntil = exitIdx;
  }
  return trades;
}

// ---------- stats ----------

function stats(trades: Trade[]) {
  const n = trades.length;
  const wins = trades.filter((t) => t.r > 0);
  const losses = trades.filter((t) => t.r <= 0);
  const grossWin = wins.reduce((s, t) => s + t.r, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.r, 0));
  let peak = 0;
  let equity = 0;
  let maxDd = 0;
  for (const t of trades) {
    equity += t.r;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }
  return {
    trades: n,
    winRate: n ? wins.length / n : 0,
    avgR: n ? trades.reduce((s, t) => s + t.r, 0) / n : 0,
    totalR: trades.reduce((s, t) => s + t.r, 0),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : Number.POSITIVE_INFINITY,
    maxDdR: maxDd,
    avgWinR: wins.length ? grossWin / wins.length : 0,
    avgLossR: losses.length ? -grossLoss / losses.length : 0,
    avgRrTp1: n ? trades.reduce((s, t) => s + t.rrTp1, 0) / n : 0,
    avgRrTp2: n ? trades.reduce((s, t) => s + t.rrTp2, 0) / n : 0,
    tp3: trades.filter((t) => t.outcome === "tp3").length,
    tp2: trades.filter((t) => t.outcome === "tp2").length,
    tp1: trades.filter((t) => t.outcome === "tp1").length,
    be: trades.filter((t) => t.outcome === "be").length,
    loss: trades.filter((t) => t.outcome === "loss").length,
    reach1: trades.filter((t) => t.mfeR >= 1).length / Math.max(1, n),
    reach2: trades.filter((t) => t.mfeR >= 2).length / Math.max(1, n),
    reach3: trades.filter((t) => t.mfeR >= 3).length / Math.max(1, n),
    reach5: trades.filter((t) => t.mfeR >= 5).length / Math.max(1, n),
    reach8: trades.filter((t) => t.mfeR >= 8).length / Math.max(1, n),
    avgCostR: n ? trades.reduce((s, t) => s + t.costR, 0) / n : 0,
    avgHoldH: n ? trades.reduce((s, t) => s + t.holdH, 0) / n : 0,
  };
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const num = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : "inf");

async function run(label: string, params: Params, mode: "hourly" | "daily") {
  const all: Trade[] = [];
  const perSymbol: Record<string, Trade[]> = {};
  const funnel: Funnel = { bias: 0, discount: 0, zone: 0, sweep: 0, shift: 0, room: 0, fill: 0 };
  for (const [name, def] of Object.entries(SYMBOLS)) {
    try {
      let trades: Trade[] = [];
      if (mode === "hourly") {
        const h1 = await fetchYahoo(def.ticker, "1h", "730d");
        trades = backtest({ candles: h1, map: h1.map((_, idx) => idx) }, h1, name, def.spread, params, funnel);
      } else {
        const d1 = await fetchYahoo(def.ticker, "1d", "10y");
        trades = backtest({ candles: d1, map: d1.map((_, idx) => idx) }, d1, name, def.spread, params, funnel);
      }
      perSymbol[name] = trades;
      all.push(...trades);
    } catch (error) {
      console.log(`  ${name}: data failed (${error instanceof Error ? error.message : error})`);
    }
  }
  all.sort((a, b) => a.entryTime - b.entryTime);
  const s = stats(all);
  console.log(`\n=== ${label} (${mode}) ===`);
  console.log(
    `funnel: bias ${funnel.bias} -> discount ${funnel.discount} -> zone ${funnel.zone} -> sweep ${funnel.sweep} -> shift ${funnel.shift} -> room ${funnel.room} -> fill ${funnel.fill}`,
  );
  console.log(
    `trades ${s.trades} | win ${pct(s.winRate)} | avgR ${num(s.avgR)} | totalR ${num(s.totalR)} | PF ${num(s.profitFactor)} | maxDD ${num(s.maxDdR)}R | avgWin ${num(s.avgWinR)}R | avgLoss ${num(s.avgLossR)}R | RR TP1 ${num(s.avgRrTp1)} TP2 ${num(s.avgRrTp2)}`,
  );
  console.log(
    `outcomes: TP3 ${s.tp3} | TP2 ${s.tp2} | TP1 ${s.tp1} | BE ${s.be} | loss ${s.loss}`,
  );
  console.log(
    `reached: 1R ${pct(s.reach1)} | 2R ${pct(s.reach2)} | 3R ${pct(s.reach3)} | 5R ${pct(s.reach5)} | 8R ${pct(s.reach8)}`,
  );
  console.log(
    `cost ${num(s.avgCostR)}R per trade | avg time in trade ${num(s.avgHoldH)}h`,
  );
  for (const [name, trades] of Object.entries(perSymbol)) {
    const ps = stats(trades);
    if (!ps.trades) continue;
    console.log(
      `  ${name.padEnd(7)} n=${String(ps.trades).padStart(3)} win=${pct(ps.winRate).padStart(6)} avgR=${num(ps.avgR).padStart(6)} PF=${num(ps.profitFactor).padStart(5)}`,
    );
  }
  if (all.length >= 20) {
    const cut = all[Math.floor(all.length * 0.7)];
    const train = stats(all.filter((t) => t.entryTime < cut.entryTime));
    const test = stats(all.filter((t) => t.entryTime >= cut.entryTime));
    console.log(
      `  split: first 70% n=${train.trades} win=${pct(train.winRate)} avgR=${num(train.avgR)} | last 30% n=${test.trades} win=${pct(test.winRate)} avgR=${num(test.avgR)}`,
    );
  }
  return { all, stats: s, perSymbol };
}

const mode = (process.argv[2] ?? "hourly") as "hourly" | "daily" | "both";

(async () => {
  if (mode === "hourly" || mode === "both") {
    await run("SCALP 1:1 (single target)", { ...BASE, entryDepth: 0.62, plan: "fixed", tp1R: null, finalR: 1, timeoutBars: 48 }, "hourly");
    await run("SCALP 1:2 (50% at 1R, BE, runner 2R)", { ...BASE, entryDepth: 0.62, plan: "fixed", tp1R: 1, finalR: 2, timeoutBars: 48 }, "hourly");
    await run("INTRADAY 1:5 (single target)", { ...BASE, entryDepth: 0.62, plan: "fixed", tp1R: null, finalR: 5, timeoutBars: 240 }, "hourly");
    await run("INTRADAY 1:5 (50% at 2R, BE, runner 5R)", { ...BASE, entryDepth: 0.62, plan: "fixed", tp1R: 2, finalR: 5, timeoutBars: 240 }, "hourly");
    await run("SWING 1:8 (50% at 3R, BE, runner 8R)", { ...BASE, entryDepth: 0.62, plan: "fixed", tp1R: 3, finalR: 8, timeoutBars: 480 }, "hourly");
    await run("MICRO 0.25R target, 1R stop", { ...BASE, entryDepth: 0.62, plan: "fixed", tp1R: null, finalR: 0.25, timeoutBars: 12 }, "hourly");
    await run("MICRO 0.5R target, 1R stop", { ...BASE, entryDepth: 0.62, plan: "fixed", tp1R: null, finalR: 0.5, timeoutBars: 24 }, "hourly");
  }
  if (mode === "daily" || mode === "both") {
    await run("BASE daily", BASE, "daily");
  }
})();
