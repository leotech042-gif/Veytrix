import {
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import type {
  ChartTimeframe,
  EconomicEvent,
  FundDirection,
  MarketCandle,
  MarketInstrument,
  MarketQuote,
  Mt5WatchRequest,
  NewsBiasSnapshot,
  SignalDirection,
  SignalProviderStatus,
  SignalSetupStyle,
  TradingSignal,
} from "@veytrix/shared";
import type { SignalProvider, SignalQuery } from "./signal-provider";
import {
  MARKET_DATA_PROVIDER,
  type MarketDataProvider,
} from "../market-data/market-data-provider";
import { MacroBiasService } from "../fundamentals/macro-bias.service";
import { TradeHistoryService } from "../history/trade-history.service";
import { Mt5BridgeService } from "../mt5/mt5-bridge.service";

/** Preferred scan order: majors and gold first, then the rest. */
const MAJOR_ORDER = [
  "XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USDJPY", "AUDUSD",
  "USDCAD", "USDCHF", "NZDUSD", "EURGBP", "EURJPY", "GBPJPY",
  "USDCNH", "USOIL", "BTCUSD", "ETHUSD", "US500", "US30", "USTEC", "DE30",
];

/** Forex open roughly Sun 22:00 UTC → Fri 22:00 UTC */
function isForexMarketOpen(now = new Date()): boolean {
  const day = now.getUTCDay();
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (day === 6) return false;
  if (day === 5 && minutes >= 22 * 60) return false;
  if (day === 0 && minutes < 22 * 60) return false;
  return true;
}

type CachedSignal = { at: number; signal: TradingSignal };

type StructureBias = SignalDirection;

interface SwingPoint {
  index: number;
  price: number;
  kind: "high" | "low";
}

interface Zone {
  top: number;
  bottom: number;
  mid: number;
  kind: "ob" | "fvg" | "sr" | "breaker" | "fib";
  direction: "bullish" | "bearish";
}

interface SetupResult {
  entry: number;
  stopLoss: number;
  takeProfit: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  riskReward: number;
  riskPips: number;
  rewardPips: number;
  timeframe: ChartTimeframe;
  style: SignalSetupStyle;
  entryStatus: "ready" | "pending";
  anchor: string;
  tags: string[];
}

/** Tracked setup so TP1 hits and break-even survive signal rescans. */
interface TrackedSetup {
  symbol: string;
  direction: "bullish" | "bearish";
  timeframe: ChartTimeframe;
  style: SignalSetupStyle;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  createdAt: number;
  tp1Hit: boolean;
  tp1HitAt?: string;
  breakEvenSet: boolean;
  brokerBreakEvenRequested: boolean;
}

const STYLE_LABEL: Record<SignalSetupStyle, string> = {
  scalp: "Scalp",
  intraday: "Intraday",
  swing: "Swing",
};

/** Style target rules: scalp ≈1:2, intraday ≥1:5, swing ≥1:8. */
const STYLE_RULES: Record<
  SignalSetupStyle,
  { tp1R: number; tp2R: number; minRr: number; maxRr: number; minConfidence: number }
> = {
  scalp: { tp1R: 0.8, tp2R: 1.4, minRr: 1.4, maxRr: 2.6, minConfidence: 60 },
  intraday: { tp1R: 1.5, tp2R: 3, minRr: 5, maxRr: 15, minConfidence: 58 },
  swing: { tp1R: 2, tp2R: 4, minRr: 8, maxRr: 25, minConfidence: 56 },
};

@Injectable()
export class TechnicalSignalProvider implements SignalProvider {
  private readonly logger = new Logger(TechnicalSignalProvider.name);
  private readonly signalCache = new Map<string, CachedSignal>();
  private readonly signalCacheMs = 60_000;
  private readonly trackedSetups = new Map<string, TrackedSetup>();

  constructor(
    @Inject(MARKET_DATA_PROVIDER)
    private readonly marketData: MarketDataProvider,
    @Optional()
    private readonly macroBias?: MacroBiasService,
    @Optional()
    private readonly tradeHistory?: TradeHistoryService,
    @Optional()
    private readonly mt5?: Mt5BridgeService,
  ) {}

  private prioritise(symbols: string[]): string[] {
    const rank = new Map(MAJOR_ORDER.map((symbol, index) => [symbol, index]));
    return [...new Set(symbols)].sort((a, b) => {
      const aRank = rank.get(a.toUpperCase()) ?? Number.MAX_SAFE_INTEGER;
      const bRank = rank.get(b.toUpperCase()) ?? Number.MAX_SAFE_INTEGER;
      if (aRank !== bRank) return aRank - bRank;
      return a.localeCompare(b);
    });
  }

  /**
   * Directional bias for every quoted instrument, from live session data.
   * Cheap enough to cover the whole Biquote universe on every request.
   */
  async getBiasBoard(limit = 250): Promise<readonly TradingSignal[]> {
    const quotes = (await this.marketData.getQuotes()) as MarketQuote[];
    const instruments = this.marketData.getInstruments
      ? ((await this.marketData.getInstruments()) as MarketInstrument[])
      : [];
    const categoryBy = new Map(
      instruments.map((item) => [item.symbol.toUpperCase(), item.category]),
    );
    const macro: NewsBiasSnapshot | null = this.macroBias
      ? await this.macroBias.getSnapshot().catch(() => null)
      : null;
    const macroBySymbol = new Map(
      (macro?.pairs ?? []).map((pair) => [pair.symbol.toUpperCase(), pair.bias]),
    );
    const now = new Date().toISOString();
    const rows: TradingSignal[] = [];

    for (const quote of quotes) {
      const symbol = quote.instrument.toUpperCase();
      const pct = quote.changePercent;
      const closed = quote.marketState === "closed";
      let direction: SignalDirection = "neutral";
      if (typeof pct === "number" && Number.isFinite(pct)) {
        direction = pct >= 0.15 ? "bullish" : pct <= -0.15 ? "bearish" : "neutral";
      }
      const strength = typeof pct === "number" && Number.isFinite(pct) ? Math.abs(pct) : 0;
      let confidence = Math.min(92, Math.round(42 + strength * 9));
      const newsBias = macroBySymbol.get(symbol);
      if (direction !== "neutral" && newsBias && newsBias !== "neutral" && newsBias !== "pending") {
        if (newsBias === direction) confidence = Math.min(95, confidence + 5);
        else confidence = Math.max(30, confidence - 6);
      }
      const arrow = direction === "bullish" ? "↑" : direction === "bearish" ? "↓" : "→";
      const changeText =
        typeof pct === "number" && Number.isFinite(pct)
          ? `${pct > 0 ? "+" : ""}${pct.toFixed(2)}% session move`
          : "no session change available";
      rows.push({
        id: `${symbol}-board`,
        instrument: symbol,
        type: "bias",
        direction,
        confidence,
        timeframe: "D1",
        title: `${arrow} ${this.capitalize(direction)} · ${symbol}`,
        summary: `${changeText}. ${closed ? "Market closed — last known price." : "Market open."}`,
        technicalExplanation: `Session bias from the daily open. ${
          newsBias && newsBias !== "pending" ? `News/macro lean: ${newsBias}.` : "No news lean."
        }`,
        fundamentalExplanation:
          newsBias && newsBias !== "pending"
            ? `${symbol} news and macro lean ${newsBias}${macro ? ` in a ${macro.riskMode} market` : ""}.`
            : undefined,
        createdAt: now,
        marketOpen: !closed,
        marketState: quote.marketState,
        tags: categoryBy.get(symbol) ? [categoryBy.get(symbol) as string] : undefined,
      });
    }

    const categoryRank: Record<string, number> = {
      metals: 0, forex: 1, crypto: 2, indices: 3, energy: 4, other: 5,
    };
    const majorRank = new Map(MAJOR_ORDER.map((symbol, index) => [symbol, index]));
    const rankOf = (row: TradingSignal) =>
      majorRank.get(row.instrument) ??
      MAJOR_ORDER.length + (categoryRank[row.tags?.[0] ?? "other"] ?? 5);

    return rows
      .sort(
        (a, b) =>
          rankOf(a) - rankOf(b) ||
          b.confidence - a.confidence ||
          a.instrument.localeCompare(b.instrument),
      )
      .slice(0, Math.max(1, Math.min(1000, limit)));
  }

  async getStatus(): Promise<SignalProviderStatus> {
    try {
      const marketStatus = await this.marketData.getStatus();
      if (marketStatus.state === "connected") {
        return {
          state: "connected",
          provider: "Veytrix Technical Engine",
          message: `Live market feed connected · ${marketStatus.provider ?? "market data"} · multi-TF PA/SMC analysis`,
          updatedAt: new Date().toISOString(),
        };
      }
      if (marketStatus.state === "unconfigured") {
        return {
          state: "unconfigured",
          provider: null,
          message: "Signal engine is waiting for a configured live market-data provider.",
        };
      }
      return {
        state: "disconnected",
        provider: "Veytrix Technical Engine",
        message: `Signal engine cannot scan because market data is disconnected. ${marketStatus.message}`,
      };
    } catch (error) {
      this.logger.error("Unable to verify signal market-data connection", error);
      return {
        state: "disconnected",
        provider: "Veytrix Technical Engine",
        message: "Signal engine cannot verify its live market-data connection.",
      };
    }
  }

  async getSignals(query?: SignalQuery): Promise<readonly TradingSignal[]> {
    try {
      const quotes = (await this.marketData.getQuotes()) as MarketQuote[];
      const instruments = this.marketData.getInstruments
        ? ((await this.marketData.getInstruments()) as MarketInstrument[])
        : [];

      if (!quotes.length) {
        throw new ServiceUnavailableException(
          "Signal scan unavailable: the market-data provider returned no live quotes.",
        );
      }

      const instrumentFilter = query?.instrument?.toUpperCase();
      const favorites = (query?.favorites ?? [])
        .map((s) => s.toUpperCase())
        .filter(Boolean);
      const scanLimit = Math.max(
        1,
        Math.min(40, query?.limit ?? (instrumentFilter ? 1 : 10)),
      );

      let symbols: string[] = [];
      if (instrumentFilter) {
        symbols = [instrumentFilter];
      } else if (favorites.length > 0) {
        symbols = this.prioritise(favorites).slice(0, scanLimit);
      } else {
        // A direct /signals request scans live provider quotes by default.
        symbols = this.prioritise(
          quotes.map((quote) => quote.instrument.toUpperCase()),
        ).slice(0, scanLimit);
      }

      const macro: NewsBiasSnapshot | null = this.macroBias
        ? await this.macroBias.getSnapshot().catch(() => null)
        : null;
      const events: readonly EconomicEvent[] = this.macroBias
        ? await this.macroBias.getUpcomingEvents().catch(() => [])
        : [];

      const signals: TradingSignal[] = [];
      const deep = Boolean(instrumentFilter);

      for (const symbol of symbols) {
        const quote = quotes.find(
          (q) => q.instrument.toUpperCase() === symbol,
        );
        if (
          !quote ||
          ![quote.last, quote.bid, quote.ask].some(
            (value) => typeof value === "number" && Number.isFinite(value) && value > 0,
          )
        ) {
          this.logger.warn(`Skipping ${symbol}: no usable live quote is available.`);
          continue;
        }

        // Deep single-pair scans include M5 history; do not reuse a shallower watchlist result.
        const cacheKey = `${symbol}:${deep ? "deep" : "watchlist"}`;
        const cached = this.signalCache.get(cacheKey);
        if (cached && Date.now() - cached.at < this.signalCacheMs) {
          signals.push(this.applyTracking(cached.signal, quote));
          continue;
        }

        const instrument =
          instruments.find((i) => i.symbol.toUpperCase() === symbol) ??
          ({
            symbol,
            displayName: symbol,
            category: "forex" as const,
            pricePrecision: 5,
          } satisfies MarketInstrument);

        // Crypto trades continuously; forex/metals follow their market session.
        const marketOpen =
          instrument.category === "crypto" || isForexMarketOpen();
        const analysis = await this.analysePair(
          quote,
          instrument,
          marketOpen,
          deep,
          macro,
          events,
        );

        if (analysis) {
          this.signalCache.set(cacheKey, { at: Date.now(), signal: analysis });
          signals.push(this.applyTracking(analysis, quote));
        }

        if (!instrumentFilter) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }

      this.syncBrokerWatches();

      return signals.sort((a, b) => {
        if (a.type === "setup" && b.type !== "setup") return -1;
        if (b.type === "setup" && a.type !== "setup") return 1;
        return b.confidence - a.confidence;
      });
    } catch (err) {
      this.logger.error("Signal scan failed", err);
      if (err instanceof ServiceUnavailableException) throw err;
      throw new ServiceUnavailableException(
        err instanceof Error
          ? `Signal scan failed: ${err.message}`
          : "Signal scan failed because the market-data service could not complete the request.",
      );
    }
  }

  private async analysePair(
    quote: MarketQuote,
    instrument: MarketInstrument,
    marketOpen: boolean,
    deep: boolean,
    macro: NewsBiasSnapshot | null = null,
    events: readonly EconomicEvent[] = [],
  ): Promise<TradingSignal | null> {
    const mid =
      quote.last ??
      (quote.bid !== undefined && quote.ask !== undefined
        ? (quote.bid + quote.ask) / 2
        : undefined);

    const precision = instrument.pricePrecision ?? 5;
    const now = new Date().toISOString();
    const sessionNote = marketOpen ? "Market open." : "Market closed.";

    const d1 = await this.safeHistory(quote.instrument, "D1");
    const h4 = await this.safeHistory(quote.instrument, "H4");
    const h1 = await this.safeHistory(quote.instrument, "H1");
    const m15 = await this.safeHistory(quote.instrument, "M15");
    const m30 = await this.safeHistory(quote.instrument, "M30");
    const m5 = deep ? await this.safeHistory(quote.instrument, "M5") : [];

    let changePercent: number | null = null;
    let refLabel = "vs prior close";

    if (d1.length >= 1 && mid !== undefined && mid > 0) {
      const lastBar = d1[d1.length - 1];
      const lastBarDay = String(lastBar.time).slice(0, 10);
      const today = new Date().toISOString().slice(0, 10);
      const prevClose =
        lastBarDay === today && d1.length >= 2
          ? d1[d1.length - 2].close
          : lastBar.close;
      if (prevClose > 0) {
        changePercent = ((mid - prevClose) / prevClose) * 100;
      }
    }

    if (
      changePercent === null &&
      typeof quote.changePercent === "number" &&
      Number.isFinite(quote.changePercent)
    ) {
      changePercent = quote.changePercent;
      refLabel = "quote change%";
    }

    if ((mid === undefined || mid <= 0) && changePercent === null) {
      return null;
    }

    let direction: SignalDirection = "neutral";
    let confidence = 40;
    const reasons: string[] = [];
    const newsLean = macro?.pairs.find(
      (pair) => pair.symbol.toUpperCase() === quote.instrument.toUpperCase(),
    );
    const fundamentalExplanation = newsLean
      ? `${quote.instrument} news and macro lean ${newsLean.bias}${
          macro ? ` in a ${macro.riskMode} market` : ""
        }. ${macro?.summary ?? ""}`.trim()
      : macro
        ? `No direct headline lean for ${quote.instrument}. Overall tone: ${macro.riskMode}.`
        : undefined;

    if (changePercent !== null) {
      if (changePercent >= 0.12) {
        direction = "bullish";
        confidence = Math.min(88, 50 + Math.abs(changePercent) * 12);
        reasons.push(
          `D1 session bias bullish (+${changePercent.toFixed(2)}% ${refLabel})`,
        );
      } else if (changePercent <= -0.12) {
        direction = "bearish";
        confidence = Math.min(88, 50 + Math.abs(changePercent) * 12);
        reasons.push(
          `D1 session bias bearish (${changePercent.toFixed(2)}% ${refLabel})`,
        );
      } else {
        reasons.push(
          `D1 session flat (${changePercent >= 0 ? "+" : ""}${changePercent.toFixed(2)}% ${refLabel})`,
        );
      }
    }

    const d1Struct = this.structureBias(d1);
    const h4Struct = this.structureBias(h4);
    const h1Struct = this.structureBias(h1);
    const bosH1 = this.detectBosChoch(h1);

    if (h4Struct && h4Struct !== "neutral") {
      if (direction === "neutral") {
        direction = h4Struct;
        confidence = Math.min(72, confidence + 14);
        reasons.push(`H4 structure ${h4Struct}`);
      } else if (h4Struct === direction) {
        confidence = Math.min(94, confidence + 10);
        reasons.push(`H4 structure agrees (${h4Struct})`);
      } else {
        confidence = Math.max(32, confidence - 12);
        reasons.push(`H4 structure opposes (${h4Struct})`);
      }
    }

    if (h1Struct && h1Struct !== "neutral") {
      if (h1Struct === direction) {
        confidence = Math.min(95, confidence + 6);
        reasons.push(`H1 structure agrees`);
      } else if (direction !== "neutral") {
        confidence = Math.max(30, confidence - 8);
        reasons.push(`H1 leans ${h1Struct}`);
      }
    }

    if (bosH1) {
      if (bosH1.kind === "bos" && bosH1.direction === direction) {
        confidence = Math.min(96, confidence + 8);
        reasons.push(`H1 BOS ${bosH1.direction}`);
      } else if (bosH1.kind === "choch") {
        reasons.push(`H1 CHoCH → ${bosH1.direction}`);
        if (direction === "neutral") {
          direction = bosH1.direction;
          confidence = Math.min(70, confidence + 10);
        } else if (bosH1.direction === direction) {
          confidence = Math.min(94, confidence + 6);
        } else {
          confidence = Math.max(28, confidence - 10);
        }
      }
    }

    if (
      newsLean &&
      (newsLean.bias === "bullish" || newsLean.bias === "bearish")
    ) {
      if (direction === "neutral") {
        direction = newsLean.bias;
        confidence = Math.min(62, confidence + 4);
        reasons.push(`News bias ${newsLean.bias}`);
      } else if (newsLean.bias === direction) {
        confidence = Math.min(95, confidence + 5);
        reasons.push(`News bias agrees (${newsLean.bias})`);
      } else {
        confidence = Math.max(25, confidence - 7);
        reasons.push(`News bias opposes (${newsLean.bias})`);
      }
    }

    const newsWindow = this.newsWindowBias(quote.instrument, events);
    if (newsWindow && direction !== "neutral") {
      if (newsWindow.bias === direction) {
        confidence = Math.min(95, confidence + 4);
        reasons.push(
          `High-impact ${newsWindow.event.event} window: ${newsWindow.event.currency} bias ${newsWindow.bias} agrees`,
        );
      } else {
        confidence = Math.max(30, confidence - 3);
        reasons.push(
          `High-impact ${newsWindow.event.event} window leans ${newsWindow.bias}`,
        );
      }
    }

    const price = mid ?? quote.last ?? 0;
    if (price <= 0 || direction === "neutral") {
      const arrow =
        direction === "bullish" ? "↑" : direction === "bearish" ? "↓" : "→";
      return {
        id: `${quote.instrument}-bias-${Date.now()}`,
        instrument: quote.instrument,
        type: "bias",
        direction,
        confidence: Math.round(confidence),
        timeframe: "D1",
        title: `${arrow} ${this.capitalize(direction)} · ${quote.instrument}`,
        summary: `${reasons.join(". ") || "No clear directional edge"}. ${sessionNote}`,
        technicalExplanation: `${reasons.join(". ") || "No clear directional edge"}. ${sessionNote}`,
        fundamentalExplanation,
        createdAt: now,
        marketOpen,
        marketState: quote.marketState,
      };
    }

    // Entry search across timeframes. Each style uses the frames where its
    // stop size and target size are realistic.
    const frameList: {
      tf: ChartTimeframe;
      candles: MarketCandle[];
      styles: SignalSetupStyle[];
    }[] = [
      { tf: "M5", candles: m5, styles: ["scalp"] },
      { tf: "M15", candles: m15, styles: ["scalp", "intraday"] },
      { tf: "M30", candles: m30, styles: ["scalp", "intraday"] },
      { tf: "H1", candles: h1, styles: ["intraday", "swing"] },
      { tf: "H4", candles: h4, styles: ["intraday", "swing"] },
      { tf: "D1", candles: d1, styles: ["swing"] },
    ];
    const entryFrames = frameList.filter((frame) => frame.candles.length >= 25);

    const newsPlay = Boolean(newsWindow && newsWindow.bias === direction);
    const htfAligned = h4Struct === direction || h1Struct === direction;

    let bestSetup: SetupResult | null = null;
    let bestScore = -Infinity;

    for (const frame of entryFrames) {
      for (const style of frame.styles) {
        if (
          style === "swing" &&
          !(h4Struct === direction || d1Struct === direction || newsPlay)
        ) {
          continue;
        }
        const setup = this.buildStyleSetup(
          frame.candles,
          direction,
          price,
          precision,
          frame.tf,
          style,
        );
        if (!setup) continue;
        const score =
          setup.tags.length * 10 +
          Math.min(setup.riskReward, 12) * 2.5 +
          (setup.entryStatus === "ready" ? 6 : 0) +
          (style === "intraday" ? 5 : style === "swing" ? 4 : 0) +
          (frame.tf === "H1" || frame.tf === "H4" ? 3 : 0) +
          (frame.tf === "M15" || frame.tf === "M30" ? 1 : 0);
        if (score > bestScore) {
          bestScore = score;
          bestSetup = setup;
        }
      }
    }

    if (bestSetup && newsPlay && !bestSetup.tags.includes("NewsPlay")) {
      bestSetup.tags.push("NewsPlay");
    }
    const minConfidence = bestSetup
      ? STYLE_RULES[bestSetup.style].minConfidence - (newsPlay ? 4 : 0)
      : 58;

    if (
      bestSetup &&
      bestSetup.tags.length >= 2 &&
      confidence >= minConfidence &&
      (htfAligned || newsPlay)
    ) {
      confidence = Math.min(
        96,
        confidence +
          bestSetup.tags.length * 3 +
          (bestSetup.entryStatus === "ready" ? 3 : 0) +
          (newsPlay ? 3 : 0),
      );
      const styleLabel = STYLE_LABEL[bestSetup.style];
      reasons.push(
        `${styleLabel} entry on ${bestSetup.timeframe}: ${bestSetup.tags.join(" + ")}`,
      );
      reasons.push(
        `Entry ${bestSetup.entry} ${
          bestSetup.entryStatus === "ready" ? "ready now" : "pending retest"
        } at ${bestSetup.anchor}`,
      );
      reasons.push(
        `SL ${bestSetup.stopLoss} (${bestSetup.riskPips} pips risk) · TP1 ${bestSetup.takeProfit1} · TP2 ${bestSetup.takeProfit2} · TP3 ${bestSetup.takeProfit3}`,
      );
      reasons.push(`R:R 1:${bestSetup.riskReward} to TP3`);

      return {
        id: `${quote.instrument}-setup-${Date.now()}`,
        instrument: quote.instrument,
        type: "setup",
        direction,
        confidence: Math.round(confidence),
        timeframe: bestSetup.timeframe,
        title: `${direction === "bullish" ? "Buy" : "Sell"} Setup – ${quote.instrument}`,
        summary: `${reasons.join(". ")}. ${sessionNote}`,
        technicalExplanation: `${reasons.join(". ")}. ${sessionNote}`,
        fundamentalExplanation,
        entry: bestSetup.entry,
        stopLoss: bestSetup.stopLoss,
        takeProfit: bestSetup.takeProfit,
        takeProfit1: bestSetup.takeProfit1,
        takeProfit2: bestSetup.takeProfit2,
        takeProfit3: bestSetup.takeProfit3,
        riskReward: bestSetup.riskReward,
        setupStyle: bestSetup.style,
        entryStatus: bestSetup.entryStatus,
        riskPips: bestSetup.riskPips,
        rewardPips: bestSetup.rewardPips,
        tags: bestSetup.tags,
        newsPlay,
        createdAt: now,
        marketOpen,
        marketState: quote.marketState,
      };
    }

    const arrow =
      direction === "bullish" ? "↑" : direction === "bearish" ? "↓" : "→";
    return {
      id: `${quote.instrument}-bias-${Date.now()}`,
      instrument: quote.instrument,
      type: "bias",
      direction,
      confidence: Math.round(confidence),
      timeframe: "D1",
      title: `${arrow} ${this.capitalize(direction)} · ${quote.instrument}`,
      summary: `${reasons.join(". ") || "Bias only — no entry confluence"}. ${sessionNote}`,
      technicalExplanation: `${reasons.join(". ") || "Bias only — no entry confluence"}. ${sessionNote}`,
      fundamentalExplanation,
      createdAt: now,
      marketOpen,
      marketState: quote.marketState,
    };
  }

  // ─── Structure ───────────────────────────────────────────────────

  private structureBias(candles: MarketCandle[]): StructureBias | null {
    if (candles.length < 12) return null;
    const swings = this.findSwings(candles, 2);
    if (swings.length < 4) return this.biasFromCandles(candles);

    const highs = swings.filter((s) => s.kind === "high").slice(-3);
    const lows = swings.filter((s) => s.kind === "low").slice(-3);
    if (highs.length >= 2 && lows.length >= 2) {
      const hh = highs[highs.length - 1].price > highs[highs.length - 2].price;
      const hl = lows[lows.length - 1].price > lows[lows.length - 2].price;
      const lh = highs[highs.length - 1].price < highs[highs.length - 2].price;
      const ll = lows[lows.length - 1].price < lows[lows.length - 2].price;
      if (hh && hl) return "bullish";
      if (lh && ll) return "bearish";
    }
    return this.biasFromCandles(candles);
  }

  private detectBosChoch(
    candles: MarketCandle[],
  ): { kind: "bos" | "choch"; direction: SignalDirection } | null {
    if (candles.length < 16) return null;
    const swings = this.findSwings(candles, 2);
    if (swings.length < 4) return null;

    const last = candles[candles.length - 1];
    const highs = swings.filter((s) => s.kind === "high");
    const lows = swings.filter((s) => s.kind === "low");
    if (highs.length < 2 || lows.length < 2) return null;

    const prevHigh = highs[highs.length - 2].price;
    const lastHigh = highs[highs.length - 1].price;
    const prevLow = lows[lows.length - 2].price;
    const lastLow = lows[lows.length - 1].price;

    const wasBull = lastHigh >= prevHigh && lastLow >= prevLow;
    const wasBear = lastHigh <= prevHigh && lastLow <= prevLow;

    if (wasBull && last.close < lastLow) {
      return { kind: "choch", direction: "bearish" };
    }
    if (wasBear && last.close > lastHigh) {
      return { kind: "choch", direction: "bullish" };
    }
    if (wasBull && last.close > lastHigh) {
      return { kind: "bos", direction: "bullish" };
    }
    if (wasBear && last.close < lastLow) {
      return { kind: "bos", direction: "bearish" };
    }
    return null;
  }

  private findSwings(candles: MarketCandle[], leftRight = 2): SwingPoint[] {
    const out: SwingPoint[] = [];
    for (let i = leftRight; i < candles.length - leftRight; i++) {
      let isHigh = true;
      let isLow = true;
      for (let j = 1; j <= leftRight; j++) {
        if (
          candles[i].high < candles[i - j].high ||
          candles[i].high < candles[i + j].high
        ) {
          isHigh = false;
        }
        if (
          candles[i].low > candles[i - j].low ||
          candles[i].low > candles[i + j].low
        ) {
          isLow = false;
        }
      }
      if (isHigh) out.push({ index: i, price: candles[i].high, kind: "high" });
      if (isLow) out.push({ index: i, price: candles[i].low, kind: "low" });
    }
    return out;
  }

  // ─── Zones ───────────────────────────────────────────────────────

  private findFvgZones(candles: MarketCandle[]): Zone[] {
    const zones: Zone[] = [];
    for (let i = 2; i < candles.length; i++) {
      const c0 = candles[i - 2];
      const c2 = candles[i];
      if (c0.high < c2.low) {
        zones.push({
          top: c2.low,
          bottom: c0.high,
          mid: (c2.low + c0.high) / 2,
          kind: "fvg",
          direction: "bullish",
        });
      }
      if (c0.low > c2.high) {
        zones.push({
          top: c0.low,
          bottom: c2.high,
          mid: (c0.low + c2.high) / 2,
          kind: "fvg",
          direction: "bearish",
        });
      }
    }
    return zones.slice(-6);
  }

  private findOrderBlocks(
    candles: MarketCandle[],
    bias: SignalDirection,
  ): Zone[] {
    if (bias === "neutral" || candles.length < 10) return [];
    const zones: Zone[] = [];
    const recent = candles.slice(-40);

    for (let i = 2; i < recent.length - 3; i++) {
      const c = recent[i];
      const next = recent[i + 1];
      const next2 = recent[i + 2];

      const bullImpulse =
        bias === "bullish" &&
        c.close < c.open &&
        next.close > c.high &&
        next2.close > next.close;

      const bearImpulse =
        bias === "bearish" &&
        c.close > c.open &&
        next.close < c.low &&
        next2.close < next.close;

      if (bullImpulse || bearImpulse) {
        zones.push({
          top: c.high,
          bottom: c.low,
          mid: (c.high + c.low) / 2,
          kind: "ob",
          direction: bias === "bullish" ? "bullish" : "bearish",
        });
      }
    }
    return zones.slice(-4);
  }

  private findSrZones(candles: MarketCandle[]): Zone[] {
    const swings = this.findSwings(candles, 2);
    const zones: Zone[] = [];
    const tol = this.avgRange(candles) * 0.35;

    for (const s of swings.slice(-10)) {
      const cluster = swings.filter(
        (x) => Math.abs(x.price - s.price) <= tol && x.kind === s.kind,
      );
      if (cluster.length >= 2) {
        const prices = cluster.map((c) => c.price);
        const top = Math.max(...prices);
        const bottom = Math.min(...prices);
        zones.push({
          top,
          bottom,
          mid: (top + bottom) / 2,
          kind: "sr",
          direction: s.kind === "low" ? "bullish" : "bearish",
        });
      }
    }
    return zones.slice(-5);
  }

  private detectLiquiditySweep(
    candles: MarketCandle[],
    bias: SignalDirection,
  ): boolean {
    if (candles.length < 8 || bias === "neutral") return false;
    const swings = this.findSwings(candles, 2);
    const last = candles[candles.length - 1];
    const prev = candles[candles.length - 2];

    if (bias === "bullish") {
      const lows = swings.filter((s) => s.kind === "low").slice(-3);
      if (!lows.length) return false;
      const lvl = Math.min(...lows.map((l) => l.price));
      return prev.low < lvl && last.close > lvl;
    }
    const highs = swings.filter((s) => s.kind === "high").slice(-3);
    if (!highs.length) return false;
    const lvl = Math.max(...highs.map((h) => h.price));
    return prev.high > lvl && last.close < lvl;
  }

  private detectBreakRetest(
    candles: MarketCandle[],
    bias: SignalDirection,
  ): boolean {
    if (candles.length < 12 || bias === "neutral") return false;
    const swings = this.findSwings(candles, 2);
    const last = candles[candles.length - 1];

    if (bias === "bullish") {
      const highs = swings.filter((s) => s.kind === "high");
      if (highs.length < 2) return false;
      const broken = highs[highs.length - 2].price;
      const broke = candles.some(
        (c, i) => i > highs[highs.length - 2].index && c.close > broken,
      );
      return broke && last.low <= broken * 1.001 && last.close >= broken;
    }

    const lows = swings.filter((s) => s.kind === "low");
    if (lows.length < 2) return false;
    const broken = lows[lows.length - 2].price;
    const broke = candles.some(
      (c, i) => i > lows[lows.length - 2].index && c.close < broken,
    );
    return broke && last.high >= broken * 0.999 && last.close <= broken;
  }

  private fibAnchors(
    candles: MarketCandle[],
    bias: SignalDirection,
  ): { level: number; stop: number; ratio: number }[] {
    if (candles.length < 15 || bias === "neutral") return [];
    const slice = candles.slice(-60);
    let swingHigh = -Infinity;
    let swingLow = Infinity;
    for (const c of slice) {
      swingHigh = Math.max(swingHigh, c.high);
      swingLow = Math.min(swingLow, c.low);
    }
    const range = swingHigh - swingLow;
    if (range <= 0 || range < this.avgRange(slice) * 2) return [];
    return [0.5, 0.618, 0.786].map((ratio) =>
      bias === "bullish"
        ? { level: swingHigh - range * ratio, stop: swingLow - range * 0.05, ratio }
        : { level: swingLow + range * ratio, stop: swingHigh + range * 0.05, ratio },
    );
  }

  /** ATR from true ranges. Gives a stable stop distance that suits the pair. */
  private atr(candles: MarketCandle[], period = 14): number {
    if (candles.length < 2) return 0;
    const slice = candles.slice(-(period + 1));
    let sum = 0;
    let count = 0;
    for (let i = 1; i < slice.length; i++) {
      const c = slice[i];
      const prev = slice[i - 1];
      const tr = Math.max(
        c.high - c.low,
        Math.abs(c.high - prev.close),
        Math.abs(c.low - prev.close),
      );
      if (Number.isFinite(tr) && tr > 0) {
        sum += tr;
        count += 1;
      }
    }
    return count ? sum / count : this.avgRange(candles.slice(-period));
  }

  /**
   * Reward-to-risk that real structure allows: next opposing swing, the
   * recent range extreme, and measured fib extensions from the range.
   */
  private structureRr(
    candles: MarketCandle[],
    bias: SignalDirection,
    entry: number,
    risk: number,
    style: SignalSetupStyle,
  ): number {
    if (risk <= 0 || bias === "neutral") return 0;
    const swings = this.findSwings(candles, 2);
    const slice = candles.slice(-60);
    let swingHigh = -Infinity;
    let swingLow = Infinity;
    for (const c of slice) {
      swingHigh = Math.max(swingHigh, c.high);
      swingLow = Math.min(swingLow, c.low);
    }
    const range = swingHigh - swingLow;
    const candidates: number[] = [];
    const addTarget = (target: number) => {
      const reward = bias === "bullish" ? target - entry : entry - target;
      if (Number.isFinite(reward) && reward > 0) candidates.push(reward / risk);
    };

    if (bias === "bullish") {
      const highs = swings
        .filter((s) => s.kind === "high" && s.price > entry)
        .map((s) => s.price);
      if (highs.length) addTarget(Math.min(...highs));
      const recent = candles.slice(-120).map((c) => c.high).filter((p) => p > entry);
      if (recent.length) addTarget(Math.max(...recent));
      if (range > 0) {
        addTarget(swingHigh + range * 0.272);
        addTarget(swingHigh + range * 0.618);
        if (style === "swing") {
          addTarget(swingHigh + range * 1.0);
          addTarget(swingHigh + range * 1.618);
        }
      }
    } else {
      const lows = swings
        .filter((s) => s.kind === "low" && s.price < entry)
        .map((s) => s.price);
      if (lows.length) addTarget(Math.max(...lows));
      const recent = candles.slice(-120).map((c) => c.low).filter((p) => p < entry);
      if (recent.length) addTarget(Math.min(...recent));
      if (range > 0) {
        addTarget(swingLow - range * 0.272);
        addTarget(swingLow - range * 0.618);
        if (style === "swing") {
          addTarget(swingLow - range * 1.0);
          addTarget(swingLow - range * 1.618);
        }
      }
    }

    return candidates.length ? Math.max(...candidates) : 0;
  }

  /**
   * Build one setup from a real entry level (zone, fib, break-retest or sweep
   * level), with the stop beyond that structure and style-based targets.
   */
  private buildStyleSetup(
    candles: MarketCandle[],
    bias: SignalDirection,
    mid: number,
    precision: number,
    timeframe: ChartTimeframe,
    style: SignalSetupStyle,
  ): SetupResult | null {
    if (bias === "neutral" || candles.length < 25 || mid <= 0) return null;
    const bull = bias === "bullish";
    const atr = this.atr(candles, 14);
    if (atr <= 0) return null;

    const fvgs = this.findFvgZones(candles).filter((z) => z.direction === bias);
    const obs = this.findOrderBlocks(candles, bias);
    const srs = this.findSrZones(candles).filter((z) => z.direction === bias);
    const sweep = this.detectLiquiditySweep(candles, bias);
    const br = this.detectBreakRetest(candles, bias);
    const fibs = this.fibAnchors(candles, bias);
    const bos = this.detectBosChoch(candles);

    const tags: string[] = [];
    if (bos?.direction === bias) tags.push(bos.kind.toUpperCase());
    if (fvgs.length) tags.push("FVG");
    if (obs.length) tags.push("OB");
    if (srs.length) tags.push("S/R");
    if (sweep) tags.push("LiqSweep");
    if (br) tags.push("BreakRetest");
    if (fibs.length) tags.push("Fib");
    if (tags.length < 2) return null;

    // Entry must sit at a valid level close to price, not anywhere in the range.
    const maxDist = atr * (style === "scalp" ? 1.0 : style === "intraday" ? 1.6 : 2.5);
    const readyTol = atr * (style === "scalp" ? 0.18 : 0.22);

    type Candidate = {
      level: number;
      stop: number;
      label: string;
      weight: number;
      readyForced?: boolean;
    };
    const candidates: Candidate[] = [];

    const pushZone = (z: Zone, label: string, weight: number) => {
      const width = Math.abs(z.top - z.bottom);
      if (!(width > 0)) return;
      if (bull) {
        if (mid > z.top + atr * 0.15) {
          // Price is above a bullish zone: limit at the proximal quarter.
          const level = z.top - width * 0.25;
          if (level > 0 && level < mid) {
            candidates.push({ level, stop: z.bottom - atr * 0.15, label, weight });
          }
        } else if (mid >= z.bottom - atr * 0.15 && mid <= z.top + atr * 0.15) {
          candidates.push({ level: mid, stop: z.bottom - atr * 0.15, label, weight, readyForced: true });
        }
      } else if (mid < z.bottom - atr * 0.15) {
        const level = z.bottom + width * 0.25;
        if (level > mid) {
          candidates.push({ level, stop: z.top + atr * 0.15, label, weight });
        }
      } else if (mid <= z.top + atr * 0.15 && mid >= z.bottom - atr * 0.15) {
        candidates.push({ level: mid, stop: z.top + atr * 0.15, label, weight, readyForced: true });
      }
    };
    for (const z of obs) pushZone(z, "order block", 3.0);
    for (const z of fvgs) pushZone(z, "fair value gap", 2.8);
    for (const z of srs) pushZone(z, "support/resistance", 2.6);

    const fibRatio = style === "swing" ? 0.618 : 0.5;
    const fib =
      fibs.find((f) => Math.abs(f.ratio - fibRatio) < 0.01) ??
      fibs.find((f) => Math.abs(f.ratio - 0.618) < 0.01);
    if (fib) {
      const valid = bull ? fib.level < mid : fib.level > mid;
      if (valid) {
        candidates.push({
          level: fib.level,
          stop: fib.stop,
          label: `fib ${fib.ratio} retracement`,
          weight: 2.0,
        });
      }
    }

    if (br) {
      const swings = this.findSwings(candles, 2);
      if (bull) {
        const highs = swings.filter((s) => s.kind === "high");
        const level = highs.length >= 2 ? highs[highs.length - 2].price : 0;
        if (level > 0 && level < mid) {
          candidates.push({ level, stop: level - atr * 0.8, label: "broken resistance retest", weight: 2.9 });
        }
      } else {
        const lows = swings.filter((s) => s.kind === "low");
        const level = lows.length >= 2 ? lows[lows.length - 2].price : 0;
        if (level > 0 && level > mid) {
          candidates.push({ level, stop: level + atr * 0.8, label: "broken support retest", weight: 2.9 });
        }
      }
    }

    if (sweep) {
      const swings = this.findSwings(candles, 2);
      const prev = candles[candles.length - 2];
      if (bull) {
        const lows = swings.filter((s) => s.kind === "low").slice(-3);
        if (lows.length) {
          const level = Math.min(...lows.map((l) => l.price));
          if (level < mid) {
            candidates.push({
              level,
              stop: Math.min(level, prev.low) - atr * 0.35,
              label: "liquidity sweep reclaim",
              weight: 2.7,
            });
          }
        }
      } else {
        const highs = swings.filter((s) => s.kind === "high").slice(-3);
        if (highs.length) {
          const level = Math.max(...highs.map((h) => h.price));
          if (level > mid) {
            candidates.push({
              level,
              stop: Math.max(level, prev.high) + atr * 0.35,
              label: "liquidity sweep reclaim",
              weight: 2.7,
            });
          }
        }
      }
    }

    let anchor: (Candidate & { dist: number }) | null = null;
    let anchorScore = -Infinity;
    for (const c of candidates) {
      const dist = Math.abs(mid - c.level);
      if (!c.readyForced && dist > maxDist) continue;
      const score = c.weight - (dist / atr) * 0.5 + (c.readyForced ? 1 : 0);
      if (score > anchorScore) {
        anchorScore = score;
        anchor = { ...c, dist };
      }
    }
    if (!anchor) return null;

    const entry = +anchor.level.toFixed(precision);
    if (!(entry > 0)) return null;
    const entryStatus: "ready" | "pending" =
      anchor.readyForced || anchor.dist <= readyTol ? "ready" : "pending";

    // Stop loss: beyond the structure that invalidates the setup, plus a
    // volatility buffer. Never tighter than the style minimum.
    const buffer = Math.max(
      atr * (style === "scalp" ? 0.45 : style === "intraday" ? 0.6 : 0.9),
      entry * (style === "scalp" ? 0.0004 : style === "intraday" ? 0.0006 : 0.001),
    );
    const structStop = bull
      ? Math.min(anchor.stop, entry - atr * 0.1)
      : Math.max(anchor.stop, entry + atr * 0.1);
    let stopLoss = +(
      bull ? structStop - buffer : structStop + buffer
    ).toFixed(precision);

    let risk = bull ? entry - stopLoss : stopLoss - entry;
    const minRisk = Math.max(
      atr * (style === "scalp" ? 0.9 : style === "intraday" ? 1.25 : 1.6),
      entry * (style === "scalp" ? 0.0008 : style === "intraday" ? 0.0012 : 0.002),
    );
    const maxRisk = entry * (style === "scalp" ? 0.008 : style === "intraday" ? 0.02 : 0.045);
    if (risk < minRisk) {
      stopLoss = +(
        bull ? entry - minRisk : entry + minRisk
      ).toFixed(precision);
      risk = bull ? entry - stopLoss : stopLoss - entry;
    }
    if (!(risk > 0) || risk > maxRisk) return null;

    const rules = STYLE_RULES[style];
    const structureRr = this.structureRr(candles, bias, entry, risk, style);
    let finalRr: number;

    if (style === "scalp") {
      // Short-term setup: about 1:2 or lower. Reject when the first opposite
      // level sits closer than 1.2R.
      if (structureRr > 0 && structureRr < 1.2) return null;
      finalRr = structureRr >= 1.5 ? Math.min(rules.maxRr, structureRr) : 2.0;
    } else if (style === "intraday") {
      finalRr =
        structureRr >= rules.minRr
          ? Math.min(rules.maxRr, structureRr)
          : 5 + Math.min(4, Math.max(0, tags.length - 2)) * 0.5;
    } else {
      // Swing setup: needs a multi-target structure to reach 1:8 or better.
      if (structureRr < 5) return null;
      finalRr = Math.max(rules.minRr, Math.min(rules.maxRr, structureRr));
    }

    finalRr = Math.round(finalRr * 10) / 10;
    if (finalRr < rules.minRr || finalRr > rules.maxRr) return null;

    const level = (multiple: number) =>
      +(bull ? entry + risk * multiple : entry - risk * multiple).toFixed(precision);
    const takeProfit1 = level(rules.tp1R);
    const takeProfit2 = level(rules.tp2R);
    const takeProfit3 = level(finalRr);

    if (
      bull &&
      !(stopLoss < entry && takeProfit1 > entry && takeProfit3 > entry)
    ) {
      return null;
    }
    if (
      !bull &&
      !(stopLoss > entry && takeProfit1 < entry && takeProfit3 < entry)
    ) {
      return null;
    }

    const finalRisk = Math.abs(entry - stopLoss);
    const riskPip = precision >= 4 ? 0.0001 : precision === 3 ? 0.01 : 0.1;
    return {
      entry,
      stopLoss,
      takeProfit: takeProfit3,
      takeProfit1,
      takeProfit2,
      takeProfit3,
      riskReward: finalRr,
      riskPips: Math.round(finalRisk / riskPip),
      rewardPips: Math.round(Math.abs(takeProfit3 - entry) / riskPip),
      timeframe,
      style,
      entryStatus,
      anchor: anchor.label,
      tags,
    };
  }

  /**
   * High-impact event in the news window (2 hours before to 30 minutes after)
   * that directly affects this pair. The bias is the expected direction from
   * forecast vs previous figures.
   */
  private newsWindowBias(
    instrument: string,
    events: readonly EconomicEvent[],
  ): { event: EconomicEvent; bias: FundDirection } | null {
    if (!events.length) return null;
    const symbol = instrument.toUpperCase();
    const now = Date.now();
    for (const event of events) {
      if (event.impact !== "high") continue;
      const time = Date.parse(event.time);
      if (!Number.isFinite(time) || time < now - 30 * 60_000 || time > now + 120 * 60_000) continue;
      const pair = (event.affectedPairs ?? []).find(
        (item) => item.symbol.toUpperCase() === symbol,
      );
      if (!pair) continue;
      if (pair.bias === "bullish" || pair.bias === "bearish") {
        return { event, bias: pair.bias };
      }
    }
    return null;
  }

  /**
   * Keep issued setups alive across scans. When live price reaches TP1, mark
   * the hit and move the stop loss to entry (break even) to remove risk. For a
   * linked MT5 account the same hit asks the bridge to set break even on the
   * matching broker position.
   */
  private applyTracking(
    signal: TradingSignal,
    quote: MarketQuote,
  ): TradingSignal {
    if (
      signal.type !== "setup" ||
      signal.entry === undefined ||
      signal.stopLoss === undefined ||
      signal.takeProfit1 === undefined ||
      signal.direction === "neutral"
    ) {
      return signal;
    }
    const style: SignalSetupStyle = signal.setupStyle ?? "intraday";
    const key = `${signal.instrument}:${signal.timeframe}:${signal.direction}:${style}`;
    const now = Date.now();
    let tracked = this.trackedSetups.get(key);
    if (!tracked || now - tracked.createdAt > 24 * 60 * 60_000) {
      tracked = {
        symbol: signal.instrument.toUpperCase(),
        direction: signal.direction,
        timeframe: signal.timeframe,
        style,
        entry: signal.entry,
        stopLoss: signal.stopLoss,
        takeProfit1: signal.takeProfit1,
        createdAt: now,
        tp1Hit: false,
        breakEvenSet: false,
        brokerBreakEvenRequested: false,
      };
      this.trackedSetups.set(key, tracked);
    } else if (!tracked.tp1Hit) {
      tracked.entry = signal.entry;
      tracked.stopLoss = signal.stopLoss;
      tracked.takeProfit1 = signal.takeProfit1;
    }

    const price =
      quote.last ??
      (quote.bid !== undefined && quote.ask !== undefined
        ? (quote.bid + quote.ask) / 2
        : undefined);
    this.tradeHistory?.observe(signal, price);
    if (!tracked.tp1Hit && price !== undefined && price > 0) {
      const hit =
        signal.direction === "bullish"
          ? price >= tracked.takeProfit1
          : price <= tracked.takeProfit1;
      if (hit) {
        tracked.tp1Hit = true;
        tracked.breakEvenSet = true;
        tracked.tp1HitAt = new Date(now).toISOString();
        this.logger.log(
          `TP1 hit on ${signal.instrument} (${signal.timeframe} ${signal.direction}) — break-even set at ${tracked.entry}`,
        );
        if (this.mt5 && !tracked.brokerBreakEvenRequested) {
          tracked.brokerBreakEvenRequested = true;
          void this.mt5
            .moveToBreakEven({
              symbol: tracked.symbol,
              direction: tracked.direction,
              entry: tracked.entry,
              takeProfit1: tracked.takeProfit1,
            })
            .then((result) => {
              if (result?.moved) {
                this.logger.log(
                  `Broker break even on ${tracked?.symbol}: ${result.message}`,
                );
              }
            });
        }
      }
    }

    if (!tracked.tp1Hit) return signal;
    return {
      ...signal,
      tp1Hit: true,
      tp1HitAt: tracked.tp1HitAt,
      breakEvenSet: tracked.breakEvenSet,
      stopLoss: tracked.breakEvenSet ? tracked.entry : signal.stopLoss,
    };
  }

  /**
   * Send the open setups to the MT5 bridge. The bridge watches the linked
   * account's own open positions and sets their stop loss to entry when price
   * reaches TP1, even when no Veytrix scan is running.
   */
  private syncBrokerWatches(): void {
    if (!this.mt5) return;
    const now = Date.now();
    const watches: Mt5WatchRequest[] = [];
    for (const tracked of this.trackedSetups.values()) {
      if (tracked.tp1Hit) continue;
      const expiresAt = tracked.createdAt + 24 * 60 * 60_000;
      if (expiresAt <= now) continue;
      watches.push({
        symbol: tracked.symbol,
        direction: tracked.direction,
        entry: tracked.entry,
        takeProfit1: tracked.takeProfit1,
        expiresAt: new Date(expiresAt).toISOString(),
      });
    }
    if (watches.length) void this.mt5.syncWatches(watches);
  }

  private avgRange(candles: MarketCandle[]): number {
    if (!candles.length) return 0;
    const sum = candles.reduce((a, c) => a + (c.high - c.low), 0);
    return sum / candles.length;
  }

  private async safeHistory(
    instrument: string,
    timeframe: ChartTimeframe,
  ): Promise<MarketCandle[]> {
    if (!this.marketData.getHistory) return [];
    try {
      const candles = await this.marketData.getHistory(instrument, timeframe);
      return Array.isArray(candles) ? [...candles] : [];
    } catch {
      return [];
    }
  }

  private biasFromCandles(candles: MarketCandle[]): SignalDirection | null {
    if (candles.length < 8) return null;
    const recent = candles.slice(-8);
    const first = recent[0].close;
    const last = recent[recent.length - 1].close;
    if (!first || first <= 0) return null;
    const change = ((last - first) / first) * 100;
    const highs = recent.map((c) => c.high);
    const lows = recent.map((c) => c.low);
    const hh = highs[highs.length - 1] > highs[0];
    const hl = lows[lows.length - 1] > lows[0];
    const lh = highs[highs.length - 1] < highs[0];
    const ll = lows[lows.length - 1] < lows[0];
    if (change > 0.15 && hh && hl) return "bullish";
    if (change < -0.15 && lh && ll) return "bearish";
    if (change > 0.3) return "bullish";
    if (change < -0.3) return "bearish";
    return "neutral";
  }

  private capitalize(value: string) {
    return value.charAt(0).toUpperCase() + value.slice(1);
  }
}
