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
  SignalBiasNote,
  SignalDirection,
  SignalProviderStatus,
  SignalSetupStyle,
  SignalStrength,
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
import { SwingDetectionService } from "./services/swing-detection.service";
import { MultiTimeframeBiasService } from "./services/multi-timeframe-bias.service";
import { FibonacciAnalysisService } from "./services/fibonacci-analysis.service";
import { VolumeProfileService } from "./services/volume-profile.service";
import { ApaModelDetectionService } from "./services/apa-model-detection.service";
import { EntryConfirmationService } from "./services/entry-confirmation.service";
import { SignalScoringService } from "./services/signal-scoring.service";
import { SignalGenerationService } from "./services/signal-generation.service";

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

/** Tracked setup so target hits, break-even and stop trailing survive signal rescans. */
interface TrackedSetup {
  symbol: string;
  direction: "bullish" | "bearish";
  timeframe: ChartTimeframe;
  style: SignalSetupStyle;
  entry: number;
  initialStopLoss: number;
  /** Current stop loss after break-even / trailing shifts. */
  stopLoss: number;
  takeProfit1: number;
  takeProfit2?: number;
  takeProfit3?: number;
  createdAt: number;
  tp1Hit: boolean;
  tp1HitAt?: string;
  tp2Hit: boolean;
  tp2HitAt?: string;
  tp3Hit: boolean;
  tp3HitAt?: string;
  breakEvenSet: boolean;
  brokerBreakEvenRequested: boolean;
}

const STYLE_LABEL: Record<SignalSetupStyle, string> = {
  quick: "Quick entry",
  intraday: "Intraday",
};

/**
 * Style target rules. Quick day trades take 1:2 to 1:3 on 1 to 15 minute
 * charts, intraday takes 1:5 or better, swing takes 1:8 or better.
 */
const STYLE_RULES: Record<
  SignalSetupStyle,
  { tp1R: number; tp2R: number; minRr: number; maxRr: number; minConfidence: number }
> = {
  quick: { tp1R: 1, tp2R: 2, minRr: 2, maxRr: 3, minConfidence: 55 },
  intraday: { tp1R: 1.5, tp2R: 3, minRr: 5, maxRr: 15, minConfidence: 58 },
};

/** Stop, reach and risk limits per style. */
const STYLE_GEOMETRY: Record<
  SignalSetupStyle,
  {
    buffer: number;
    minRiskAtr: number;
    minRiskPct: number;
    maxRiskPct: number;
    maxDistAtr: number;
  }
> = {
  quick: { buffer: 0.25, minRiskAtr: 0.4, minRiskPct: 0.0003, maxRiskPct: 0.008, maxDistAtr: 1.0 },
  intraday: { buffer: 0.6, minRiskAtr: 1.25, minRiskPct: 0.0012, maxRiskPct: 0.02, maxDistAtr: 1.6 },
};

/** Weight of each tool when the engine ranks an entry level. */
const KIND_WEIGHT: Record<string, number> = {
  QM: 3.4,
  Breaker: 3.2,
  OB: 3,
  FVG: 2.8,
  VP: 2.6,
  Liquidity: 2.4,
  "S/R": 2.2,
  Fib: 2,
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
    @Optional()
    private readonly swingDetection?: SwingDetectionService,
    @Optional()
    private readonly multiTfBias?: MultiTimeframeBiasService,
    @Optional()
    private readonly fibService?: FibonacciAnalysisService,
    @Optional()
    private readonly volumeProfileService?: VolumeProfileService,
    @Optional()
    private readonly apaService?: ApaModelDetectionService,
    @Optional()
    private readonly entryConfirmation?: EntryConfirmationService,
    @Optional()
    private readonly scoring?: SignalScoringService,
    @Optional()
    private readonly generation?: SignalGenerationService,
  ) {}

  private get swingDetectionSvc(): SwingDetectionService {
    return this.swingDetection ?? new SwingDetectionService();
  }
  private get multiTfBiasSvc(): MultiTimeframeBiasService {
    return this.multiTfBias ?? new MultiTimeframeBiasService();
  }
  private get fibSvc(): FibonacciAnalysisService {
    return this.fibService ?? new FibonacciAnalysisService();
  }
  private get volumeProfileSvc(): VolumeProfileService {
    return this.volumeProfileService ?? new VolumeProfileService();
  }
  private get apaSvc(): ApaModelDetectionService {
    return this.apaService ?? new ApaModelDetectionService();
  }
  private get entryConfirmationSvc(): EntryConfirmationService {
    return this.entryConfirmation ?? new EntryConfirmationService();
  }
  private get scoringSvc(): SignalScoringService {
    return this.scoring ?? new SignalScoringService();
  }
  private get generationSvc(): SignalGenerationService {
    return this.generation ?? new SignalGenerationService();
  }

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
        directionalBias: direction,
        fundamentalBias: newsBias && newsBias !== "pending" ? newsBias : "neutral",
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
          signals.push(await this.applyTracking(cached.signal, quote));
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
          signals.push(await this.applyTracking(analysis, quote));
        }

        if (!instrumentFilter) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }

      this.syncBrokerWatches();

      return signals.sort((a, b) => {
        if (a.type === "setup" && b.type !== "setup") return -1;
        if (b.type === "setup" && a.type !== "setup") return 1;
        return (
          (b.strength?.score ?? 0) - (a.strength?.score ?? 0) ||
          b.confidence - a.confidence
        );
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
    const m5 = await this.safeHistory(quote.instrument, "M5");
    const m3 = await this.safeHistory(quote.instrument, "M3");
    const m1 = await this.safeHistory(quote.instrument, "M1");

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
          `D1 session moved up (+${changePercent.toFixed(2)}% ${refLabel})`,
        );
      } else if (changePercent <= -0.12) {
        direction = "bearish";
        confidence = Math.min(88, 50 + Math.abs(changePercent) * 12);
        reasons.push(
          `D1 session moved down (${changePercent.toFixed(2)}% ${refLabel})`,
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
    const d1Read = this.structureRead(d1);
    const h4Read = this.structureRead(h4);
    const h1Read = this.structureRead(h1);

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
    if (price <= 0) return null;

    // Multi-timeframe bias: Daily sets direction, H4 confirms or conflicts.
    // A conflict makes the market transitional; no forced bullish/bearish.
    const mtfBias = this.multiTfBiasSvc.analyse(d1, h4, h1);
    const htfBias: StructureBias | null =
      mtfBias.classification === "bullish"
        ? "bullish"
        : mtfBias.classification === "bearish"
          ? "bearish"
          : null;
    if (htfBias) direction = htfBias;
    const htfAligned = mtfBias.aligned;
    if (htfAligned) confidence = Math.max(confidence, 62);

    const biasNotes: SignalBiasNote[] = [];
    if (d1Read) biasNotes.push({ timeframe: "D1", ...d1Read });
    if (h4Read) biasNotes.push({ timeframe: "H4", ...h4Read });
    if (h1Read) biasNotes.push({ timeframe: "H1", ...h1Read });

    // Every scanned pair gets a bias line, so a pair with no setup still
    // says which way it leans and why.
    const biasCard = (reason: string): TradingSignal => ({
      id: `${quote.instrument}-bias`,
      instrument: quote.instrument,
      type: "bias",
      direction: htfBias ?? direction,
      confidence: Math.round(Math.min(95, Math.max(35, confidence))),
      timeframe: "D1",
      title: `Bias – ${quote.instrument}`,
      summary: reason,
      technicalExplanation: reason,
      biasNotes,
      tags: [],
      multiTimeframeBias: mtfBias,
      directionalBias: (htfBias ?? direction) as SignalDirection,
      fundamentalBias: (newsLean?.bias === "bullish" || newsLean?.bias === "bearish" ? newsLean.bias : "neutral") as SignalDirection,
      createdAt: now,
      marketOpen,
      marketState: quote.marketState,
    });

    if (
      direction === "neutral" ||
      mtfBias.classification === "transitional" ||
      mtfBias.classification === "ranging"
    ) {
      const reason =
        mtfBias.classification === "transitional"
          ? "Daily and 4-hour structure disagree. No trade until they agree."
          : mtfBias.classification === "ranging"
            ? "Daily and 4-hour structure give no direction. Do not trade."
            : "Daily and 4-hour structure give no direction. Do not trade.";
      const card = biasCard(reason);
      return { ...card, direction: "neutral", multiTimeframeBias: mtfBias, directionalBias: "neutral", fundamentalBias: (newsLean?.bias === "bullish" || newsLean?.bias === "bearish" ? newsLean.bias : "neutral") as SignalDirection };
    }

    // Entry search across timeframes. Each style uses the frames where its
    // stop size and target size are realistic.
    const frameList: {
      tf: ChartTimeframe;
      candles: MarketCandle[];
      styles: SignalSetupStyle[];
    }[] = [
      { tf: "M1", candles: m1, styles: ["quick"] },
      { tf: "M3", candles: m3, styles: ["quick"] },
      { tf: "M5", candles: m5, styles: ["quick"] },
      { tf: "M15", candles: m15, styles: ["quick", "intraday"] },
      { tf: "M30", candles: m30, styles: ["intraday"] },
      { tf: "H1", candles: h1, styles: ["intraday"] },
      { tf: "H4", candles: h4, styles: ["intraday"] },
    ];
    const entryFrames = frameList.filter((frame) => frame.candles.length >= 25);

    const newsPlay = Boolean(newsWindow && newsWindow.bias === direction);

    let bestSetup: SetupResult | null = null;
    let bestScore = -Infinity;
    let bestFrameCandles: MarketCandle[] = [];

    for (const frame of entryFrames) {
      for (const style of frame.styles) {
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
          (style === "intraday" ? 5 : 3) +
          (frame.tf === "H1" || frame.tf === "H4" ? 3 : 0) +
          (frame.tf === "M15" || frame.tf === "M30" ? 1 : 0);
        if (score > bestScore) {
          bestScore = score;
          bestSetup = setup;
          bestFrameCandles = [...frame.candles];
        }
      }
    }

    if (bestSetup && newsPlay && !bestSetup.tags.includes("NewsPlay")) {
      bestSetup.tags.push("NewsPlay");
    }
    const minConfidence = bestSetup
      ? STYLE_RULES[bestSetup.style].minConfidence - (newsPlay ? 4 : 0)
      : 58;

    if (process.env.SIGNAL_DEBUG) {
      console.log(
        quote.instrument,
        "dir",
        direction,
        "d1",
        d1Struct,
        "h4",
        h4Struct,
        "h1",
        h1Struct,
        "aligned",
        htfAligned,
        "conf",
        Math.round(confidence),
        "min",
        minConfidence,
        "setup",
        bestSetup ? `${bestSetup.style}/${bestSetup.timeframe}/${bestSetup.entryStatus}/tags=${bestSetup.tags.join("+")}` : "none",
      );
    }

    if (
      bestSetup &&
      bestSetup.tags.length >= 2 &&
      confidence >= minConfidence &&
      htfAligned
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
      const apaModels = this.apaSvc.detect(bestFrameCandles, direction);
      for (const m of apaModels) {
        const tag = m === "classic_a" ? "ClassicA" : m === "classic_v" ? "ClassicV" : m === "rbs" ? "RBS" : m === "sbr" ? "SBR" : m === "qmr" ? "QMR" : m === "double_bottom" ? "DoubleBottom" : "DoubleTop";
        if (!bestSetup.tags.includes(tag)) bestSetup.tags.push(tag);
      }
      const fibAnchor = this.fibSvc.analyse(bestFrameCandles, direction);
      const fibAnchors = fibAnchor ? [fibAnchor] : [];
      const fibOverlap = fibAnchor
        ? this.fibSvc.overlaps(
            fibAnchor.levels,
            [
              ...(bestSetup.entry ? [bestSetup.entry] : []),
            ],
            this.atr(bestFrameCandles, 14) * 0.4,
          ).length
        : 0;
      const frameForVolume = m30.length >= 30 ? m30 : bestFrameCandles;
      const hasExchange = frameForVolume.some((c) => c.volumeSource === "exchange");
      const hasTick = frameForVolume.some(
        (c) => c.volumeSource === "tick" || (typeof c.volume === "number" && c.volume > 0),
      );
      const volumeSource: "exchange" | "tick" | "none" = hasExchange
        ? "exchange"
        : hasTick
          ? "tick"
          : "none";
      const volumeProfile = this.volumeProfileSvc.analyse(frameForVolume, volumeSource);
      if (volumeProfile && !bestSetup.tags.includes("VP")) {
        // tag VP if entry near POC/VAH/VAL
        const tol = this.atr(bestFrameCandles, 14) * 0.4;
        if (
          Math.abs(bestSetup.entry - volumeProfile.poc) <= tol ||
          Math.abs(bestSetup.entry - volumeProfile.vah) <= tol ||
          Math.abs(bestSetup.entry - volumeProfile.val) <= tol
        ) {
          bestSetup.tags.push("VP");
        }
      }
      const confirmation = this.entryConfirmationSvc.confirm(
        m15,
        direction,
        bestSetup.entry,
      );
      if (confirmation.confirmed) confidence = Math.min(96, confidence + 3);
      if (confirmation.contradictory) confidence = Math.max(30, confidence - 4);

      const scored = this.scoringSvc.score({
        direction,
        d1: d1Struct,
        h4: h4Struct,
        h1: h1Struct,
        setup: bestSetup,
        newsPlay,
        mtfAligned: htfAligned,
        apaModels,
        volumeProfile,
        fibOverlap,
      });
      const strength = scored.strength;
      const confidenceFactors = scored.confidenceFactors;
      reasons.push(
        `Signal strength ${strength.score}/100 (${strength.grade}): ${strength.factors.join(", ")}`,
      );

      return {
        id: `${quote.instrument}-setup`,
        instrument: quote.instrument,
        type: "setup",
        direction,
        confidence: Math.round(confidence),
        timeframe: bestSetup.timeframe,
        title: `${direction === "bullish" ? "Buy" : "Sell"} Setup – ${quote.instrument}`,
        summary: `${reasons.join(". ")}. ${sessionNote}`,
        technicalExplanation: `${reasons.join(". ")}. ${sessionNote}`,
        biasNotes: [
          ...biasNotes,
          {
            timeframe: "Entry",
            bias: direction,
            note: `on ${bestSetup.timeframe}, from ${bestSetup.tags
              .filter((tag) => tag !== "InZone")
              .join(" + ")}; ${
              bestSetup.entryStatus === "ready"
                ? "price is at the zone now"
                : "wait for the retest"
            }`,
          },
        ],
        fundamentalExplanation,
        entry: bestSetup.entry,
        stopLoss: bestSetup.stopLoss,
        takeProfit: bestSetup.takeProfit,
        takeProfit1: bestSetup.takeProfit1,
        takeProfit2: bestSetup.takeProfit2,
        takeProfit3: bestSetup.takeProfit3,
        riskReward: bestSetup.riskReward,
        strength,
        setupStyle: bestSetup.style,
        entryStatus: bestSetup.entryStatus,
        setupStatus: this.generationSvc.initialStatus(),
        setupModel: bestSetup.tags.filter((t) =>
          ["OB", "FVG", "Breaker", "QM", "ClassicA", "ClassicV", "RBS", "SBR", "QMR", "DoubleBottom", "DoubleTop", "VP", "Liquidity", "S/R", "Fib", "BOS", "CHOCH", "LiqSweep"].includes(t),
        ).join(" + ") || "Structure",
        apaModels,
        invalidation: this.generationSvc.invalidationText(direction, bestSetup, mtfBias.invalidation),
        confidenceFactors,
        fibAnchors,
        volumeProfile: volumeProfile ?? undefined,
        multiTimeframeBias: mtfBias,
        directionalBias: (htfBias ?? direction) as SignalDirection,
        fundamentalBias: (newsLean?.bias === "bullish" || newsLean?.bias === "bearish" ? newsLean.bias : "neutral") as SignalDirection,
        riskPips: bestSetup.riskPips,
        rewardPips: bestSetup.rewardPips,
        tags: bestSetup.tags,
        newsPlay,
        createdAt: now,
        marketOpen,
        marketState: quote.marketState,
      };
    }

    if (!htfAligned) {
      return biasCard(
        "Daily and 4-hour structure disagree. No trade until they agree.",
      );
    }
    if (!bestSetup) {
      return biasCard(
        "Daily bias is clear, but price is not at a valid entry zone. Do not trade.",
      );
    }
    return biasCard(
      "An entry model exists, but the target is too small for this style. Do not trade.",
    );
  }

  /**
   * Signal strength: a 0-100 score built only from rules of the model.
   * Trend agreement, structure tags, entry readiness and reward quality add
   * points. A high-impact news window removes points, because the spread
   * widens and the fill is less reliable.
   */
  private strengthOf(
    direction: SignalDirection,
    d1: StructureBias | null,
    h4: StructureBias | null,
    h1: StructureBias | null,
    setup: SetupResult,
    newsPlay: boolean,
  ): SignalStrength {
    let score = 45;
    const factors: string[] = [];
    const add = (points: number, label: string) => {
      score += points;
      factors.push(points >= 0 ? `+ ${label}` : `- ${label}`);
    };

    if (d1 === direction) add(9, "Daily trend agrees");
    if (h4 === direction) add(9, "4-hour trend agrees");
    if (h1 === direction) add(5, "1-hour trend agrees");

    let tagPoints = 0;
    const addTag = (name: string, points: number, label: string) => {
      if (!setup.tags.includes(name) || tagPoints + points > 34) return;
      tagPoints += points;
      add(points, label);
    };
    addTag("BOS", 7, "Break of structure");
    addTag("CHOCH", 7, "Change of character");
    addTag("LiqSweep", 8, "Liquidity sweep");
    addTag("OB", 6, "Order block");
    addTag("Breaker", 7, "Breaker block");
    addTag("FVG", 5, "Fair value gap");
    addTag("VP", 5, "Volume profile level");
    addTag("QM", 7, "Head and shoulders (QM) level");
    addTag("Liquidity", 4, "Liquidity pool");
    addTag("S/R", 3, "Support or resistance");
    addTag("Fib", 3, "Fib retracement");

    if (setup.entryStatus === "ready") add(6, "Price is at the entry now");

    const rules = STYLE_RULES[setup.style];
    const rrPoints = Math.round(
      Math.min(8, Math.max(0, setup.riskReward - rules.minRr)),
    );
    if (rrPoints >= 1) {
      add(rrPoints, `Reward 1:${setup.riskReward} against a 1:${rules.minRr} minimum`);
    }
    if (newsPlay) add(-4, "High-impact news window: wider spread");

    score = Math.max(30, Math.min(96, Math.round(score)));
    const grade: SignalStrength["grade"] =
      score >= 85 ? "A+" : score >= 72 ? "A" : score >= 60 ? "B" : "C";
    return { score, grade, factors };
  }

  /**
   * Breaker blocks: order blocks that price has already closed through. A
   * supply zone that price broke upward turns into demand, and a broken
   * demand zone turns into supply. Price often returns to the broken block
   * before the move continues, so it is a real entry level.
   */
  private findBreakerBlocks(
    candles: MarketCandle[],
    bias: SignalDirection,
  ): Zone[] {
    if (candles.length < 40 || bias === "neutral") return [];
    const recent = candles.slice(-80);
    const last = recent[recent.length - 1];
    const opposite: SignalDirection = bias === "bullish" ? "bearish" : "bullish";
    const zones = this.findOrderBlocks(recent, opposite).slice(-6);
    const out: Zone[] = [];
    for (const z of zones) {
      // A breaker is confirmed only when price now trades beyond the far side.
      const through = bias === "bullish" ? last.close > z.top : last.close < z.bottom;
      if (!through) continue;
      out.push({ ...z, kind: "breaker", direction: bias });
    }
    return out.slice(-3);
  }

  /**
   * Fixed range volume profile over the recent swing: the point of control
   * (POC, most traded price) and the value area edges (70% of volume). The
   * POC and the value-area edges are prices where the market found fair value,
   * so they work as entry levels and as confluence for other tools.
   */
  private volumeProfile(
    candles: MarketCandle[],
  ): { poc: number; vah: number; val: number } | null {
    const slice = candles.slice(-120).filter((c) => c.high > c.low);
    if (slice.length < 30) return null;
    let low = Infinity;
    let high = -Infinity;
    for (const c of slice) {
      low = Math.min(low, c.low);
      high = Math.max(high, c.high);
    }
    if (!(high > low)) return null;
    const bins = 40;
    const step = (high - low) / bins;
    if (!(step > 0)) return null;

    const hist = new Array<number>(bins).fill(0);
    for (const c of slice) {
      const volume =
        typeof c.volume === "number" && c.volume > 0
          ? c.volume
          : Math.max(c.high - c.low, step);
      const first = Math.max(0, Math.min(bins - 1, Math.floor((c.low - low) / step)));
      const lastBin = Math.max(0, Math.min(bins - 1, Math.floor((c.high - low) / step)));
      const share = volume / (lastBin - first + 1);
      for (let b = first; b <= lastBin; b++) hist[b] += share;
    }
    const total = hist.reduce((a, b) => a + b, 0);
    if (!(total > 0)) return null;

    let poc = 0;
    for (let i = 1; i < bins; i++) if (hist[i] > hist[poc]) poc = i;

    let lower = poc;
    let upper = poc;
    let counted = hist[poc];
    while (counted < total * 0.7 && (lower > 0 || upper < bins - 1)) {
      const downValue = lower > 0 ? hist[lower - 1] : -1;
      const upValue = upper < bins - 1 ? hist[upper + 1] : -1;
      if (upValue >= downValue) {
        upper += 1;
        counted += Math.max(0, upValue);
      } else {
        lower -= 1;
        counted += Math.max(0, downValue);
      }
    }

    return {
      poc: low + step * (poc + 0.5),
      vah: low + step * (upper + 1),
      val: low + step * lower,
    };
  }

  /**
   * Head-and-shoulders level, called Quasimodo (QM) in SMC: a high, a low, a
   * higher high (the head), then a lower low that sweeps the old low. The
   * neckline level of the left shoulder is the entry. The stop goes beyond the
   * sweep low. Bearish is the mirror image.
   */
  private findQmLevel(
    candles: MarketCandle[],
    bias: SignalDirection,
  ): { level: number; stop: number } | null {
    if (candles.length < 30 || bias === "neutral") return null;
    const swings = this.findSwings(candles, 2);
    if (swings.length < 5) return null;
    const window = swings.slice(-7);

    for (let i = window.length - 4; i >= 0; i--) {
      const a = window[i];
      const b = window[i + 1];
      const c = window[i + 2];
      const d = window[i + 3];
      if (!a || !b || !c || !d) continue;

      if (bias === "bullish") {
        if (a.kind !== "high" || b.kind !== "low" || c.kind !== "high" || d.kind !== "low") continue;
        if (!(c.price > a.price && d.price < b.price)) continue;
        const after = candles.slice(d.index + 1);
        if (!after.some((k) => k.close > b.price)) continue;
        return { level: b.price, stop: d.price };
      }

      if (a.kind !== "low" || b.kind !== "high" || c.kind !== "low" || d.kind !== "high") continue;
      if (!(c.price < a.price && d.price > b.price)) continue;
      const after = candles.slice(d.index + 1);
      if (!after.some((k) => k.close < b.price)) continue;
      return { level: b.price, stop: d.price };
    }
    return null;
  }

  /**
   * Resting liquidity: equal highs (stops of sellers) or equal lows (stops of
   * buyers) within one fifth of an average range of each other. Price returns
   * to these pools to fill orders before it turns, so they are entry levels.
   */
  private liquidityPools(
    candles: MarketCandle[],
    bias: SignalDirection,
  ): { level: number; touches: number }[] {
    if (candles.length < 30 || bias === "neutral") return [];
    const swings = this.findSwings(candles, 2);
    const side = bias === "bullish" ? "low" : "high";
    const tolerance = this.avgRange(candles) * 0.2;
    const points = swings.filter((s) => s.kind === side).slice(-12);
    const used = new Set<number>();
    const pools: { level: number; touches: number }[] = [];

    for (let i = 0; i < points.length; i++) {
      if (used.has(i)) continue;
      const cluster = [points[i]];
      for (let j = i + 1; j < points.length; j++) {
        if (used.has(j)) continue;
        if (Math.abs(points[j].price - points[i].price) <= tolerance) {
          cluster.push(points[j]);
          used.add(j);
        }
      }
      if (cluster.length < 2) continue;
      const prices = cluster.map((p) => p.price);
      pools.push({
        level: side === "low" ? Math.min(...prices) : Math.max(...prices),
        touches: cluster.length,
      });
    }
    return pools.slice(-3);
  }

  /** A wick through a liquidity pool that closes back inside is a sweep. */
  private detectSweepAtPools(
    candles: MarketCandle[],
    bias: SignalDirection,
    pools: { level: number }[],
  ): { level: number } | null {
    if (!pools.length || bias === "neutral") return null;
    for (const candle of candles.slice(-3)) {
      for (const pool of pools) {
        if (bias === "bullish" && candle.low < pool.level && candle.close > pool.level) {
          return { level: pool.level };
        }
        if (bias === "bearish" && candle.high > pool.level && candle.close < pool.level) {
          return { level: pool.level };
        }
      }
    }
    return null;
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

  /**
   * Structure read with a short plain reason, so the page can say why a chart
   * is bullish, bearish or neutral.
   */
  private structureRead(candles: MarketCandle[]): {
    bias: StructureBias;
    note: string;
  } | null {
    if (candles.length < 12) return null;
    const swings = this.findSwings(candles, 2);
    if (swings.length >= 4) {
      const highs = swings.filter((s) => s.kind === "high");
      const lows = swings.filter((s) => s.kind === "low");
      if (highs.length >= 2 && lows.length >= 2) {
        const lastHigh = highs[highs.length - 1].price;
        const prevHigh = highs[highs.length - 2].price;
        const lastLow = lows[lows.length - 1].price;
        const prevLow = lows[lows.length - 2].price;
        if (lastHigh > prevHigh && lastLow > prevLow) {
          return { bias: "bullish", note: "higher high and higher low" };
        }
        if (lastHigh < prevHigh && lastLow < prevLow) {
          return { bias: "bearish", note: "lower high and lower low" };
        }
        // The swings disagree, so use the position in the range. This keeps
        // the note in line with the bias the rest of the engine uses.
        const fallback = this.biasFromCandles(candles);
        if (fallback === "bullish") {
          return {
            bias: "bullish",
            note: "mixed swings, but price holds above the middle of the range",
          };
        }
        if (fallback === "bearish") {
          return {
            bias: "bearish",
            note: "mixed swings, but price holds below the middle of the range",
          };
        }
        return {
          bias: "neutral",
          note: "inside range: the last high and the last low point both ways",
        };
      }
    }
    const bias = this.biasFromCandles(candles);
    if (!bias) return null;
    return {
      bias,
      note:
        bias === "bullish"
          ? "price holds above the middle of the recent range"
          : bias === "bearish"
            ? "price holds below the middle of the recent range"
            : "price sits on the middle of the recent range",
    };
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
      }
    }

    return candidates.length ? Math.max(...candidates) : 0;
  }

  /**
   * Build one setup by applying the tools of the model together.
   *
   * Each tool gives a real price level: order block, breaker block, fair value
   * gap, volume-profile POC and value-area edges, Fibonacci retracement,
   * head-and-shoulders (QM) neckline, resting liquidity pools and support or
   * resistance. A price becomes an entry only when all of these pass:
   *
   * 1. Price has triggered: a break of structure or a liquidity sweep in the
   *    trade direction.
   * 2. At least two tools agree within one ATR band of the level.
   * 3. At least one agreeing tool is a primary tool (block, gap, profile).
   * 4. The level is within reach of price, and the stop sits beyond the
   *    structure that would invalidate it.
   * 5. Structure gives the reward the style demands (quick 1:2, intraday 1:5,
   *    swing 1:8).
   */
  private buildStyleSetup(
    candles: MarketCandle[],
    bias: SignalDirection,
    mid: number,
    precision: number,
    timeframe: ChartTimeframe,
    style: SignalSetupStyle,
  ): SetupResult | null {
    if (bias === "neutral" || candles.length < 30 || mid <= 0) return null;
    const bull = bias === "bullish";
    const atr = this.atr(candles, 14);
    if (atr <= 0) return null;

    const geometry = STYLE_GEOMETRY[style];
    const agreeBand = atr * 0.4;
    const readyBand = atr * 0.22;
    const maxDist = atr * geometry.maxDistAtr;

    interface Marker {
      kind: string;
      label: string;
      price: number;
      stop: number;
      top: number;
      bottom: number;
      primary: boolean;
    }
    const markers: Marker[] = [];
    const mark = (
      kind: string,
      label: string,
      price: number,
      stop: number,
      primary: boolean,
      top = price,
      bottom = price,
    ) => {
      if (!(price > 0) || !(stop > 0)) return;
      if (bull ? stop >= price : stop <= price) return;
      markers.push({
        kind,
        label,
        price,
        stop,
        top: Math.max(top, bottom),
        bottom: Math.min(top, bottom),
        primary,
      });
    };

    // 1. Order blocks, applied as the entry level of the impulse leg.
    for (const z of this.findOrderBlocks(candles, bias)) {
      mark(
        "OB",
        "order block",
        bull ? z.top : z.bottom,
        bull ? z.bottom - atr * 0.15 : z.top + atr * 0.15,
        true,
        z.top,
        z.bottom,
      );
    }

    // 2. Breaker blocks, applied as a retest of a broken block.
    for (const z of this.findBreakerBlocks(candles, bias)) {
      mark(
        "Breaker",
        "breaker block",
        bull ? z.top : z.bottom,
        bull ? z.bottom - atr * 0.15 : z.top + atr * 0.15,
        true,
        z.top,
        z.bottom,
      );
    }

    // 3. Fair value gaps, applied as the entry inside the imbalance.
    for (const z of this.findFvgZones(candles).filter((z) => z.direction === bias)) {
      mark(
        "FVG",
        "fair value gap",
        bull ? z.top : z.bottom,
        bull ? z.bottom - atr * 0.15 : z.top + atr * 0.15,
        true,
        z.top,
        z.bottom,
      );
    }

    // 4. Volume profile, applied as POC and value-area entries.
    const profile = this.volumeProfile(candles);
    if (profile) {
      const stop = bull ? profile.val - atr * 0.3 : profile.vah + atr * 0.3;
      mark("VP", "volume profile POC", profile.poc, stop, true);
      mark("VP", "value area high", profile.vah, stop, true);
      mark("VP", "value area low", profile.val, stop, true);
    }

    // 5. Fibonacci retracement of the impulse leg.
    for (const fib of this.fibAnchors(candles, bias)) {
      mark("Fib", `fib ${fib.ratio}`, fib.level, fib.stop, false);
    }

    // 6. Head and shoulders (QM) neckline entry.
    const qm = this.findQmLevel(candles, bias);
    if (qm) mark("QM", "head and shoulders (QM) level", qm.level, qm.stop, true);

    // 7. Resting liquidity pools.
    const pools = this.liquidityPools(candles, bias);
    for (const pool of pools) {
      mark(
        "Liquidity",
        "equal-liquidity pool",
        pool.level,
        bull ? pool.level - atr * 0.45 : pool.level + atr * 0.45,
        false,
      );
    }

    // 8. Support and resistance clusters.
    for (const z of this.findSrZones(candles).filter((z) => z.direction === bias)) {
      mark(
        "S/R",
        "support/resistance",
        bull ? z.top : z.bottom,
        bull ? z.bottom - atr * 0.2 : z.top + atr * 0.2,
        false,
        z.top,
        z.bottom,
      );
    }

    // Trigger: the model needs a shift or a sweep before an entry can exist.
    const structure = this.detectBosChoch(candles);
    const sweep = this.detectSweepAtPools(candles, bias, pools);
    const shift = structure?.direction === bias ? structure.kind : null;
    if (!shift && !sweep) return null;

    let chosen:
      | {
          marker: Marker;
          agreeing: Marker[];
          score: number;
          ready: boolean;
          inZone: boolean;
        }
      | null = null;

    for (const marker of markers) {
      // A buy works with a zone at or below price, a sell with one at or
      // above. A zone that holds price right now always counts.
      if (bull ? marker.bottom > mid + readyBand : marker.top < mid - readyBand) {
        continue;
      }
      const dist =
        bull
          ? mid > marker.top
            ? mid - marker.top
            : 0
          : mid < marker.bottom
            ? marker.bottom - mid
            : 0;
      if (dist > maxDist) continue;

      const agreeing = markers.filter(
        (other) => Math.abs(other.price - marker.price) <= agreeBand,
      );
      const kinds = new Set(agreeing.map((other) => other.kind));
      if (kinds.size < 2) continue;
      if (!agreeing.some((other) => other.primary)) continue;

      // Price is inside the zone: it has reacted from it and the zone is
      // still valid, so the trade is taken now at the market price.
      const inZone = mid <= marker.top && mid >= marker.bottom;
      const ready = inZone || dist <= readyBand;
      let score = 0;
      for (const kind of kinds) score += KIND_WEIGHT[kind] ?? 1;
      score += inZone ? 4 : ready ? 2 : 0;
      score -= (dist / atr) * 0.8;

      if (!chosen || score > chosen.score) {
        chosen = { marker, agreeing, score, ready, inZone };
      }
    }

    if (!chosen) return null;

    const entryStatus: "ready" | "pending" = chosen.ready ? "ready" : "pending";
    const entry = +(
      chosen.inZone ? mid : chosen.marker.price
    ).toFixed(precision);
    if (!(entry > 0)) return null;

    // Stop loss: beyond the structure that invalidates the setup, with a
    // volatility buffer, and never tighter than the style minimum.
    const structureStop = chosen.inZone
      ? bull
        ? Math.min(chosen.marker.bottom, entry - atr * 0.1)
        : Math.max(chosen.marker.top, entry + atr * 0.1)
      : bull
        ? Math.min(chosen.marker.stop, entry - atr * 0.1)
        : Math.max(chosen.marker.stop, entry + atr * 0.1);
    const buffer = Math.max(atr * geometry.buffer, entry * geometry.minRiskPct * 0.5);
    let stopLoss = +(
      bull ? structureStop - buffer : structureStop + buffer
    ).toFixed(precision);

    let risk = bull ? entry - stopLoss : stopLoss - entry;
    const minRisk = Math.max(atr * geometry.minRiskAtr, entry * geometry.minRiskPct);
    if (risk < minRisk) {
      stopLoss = +(bull ? entry - minRisk : entry + minRisk).toFixed(precision);
      risk = bull ? entry - stopLoss : stopLoss - entry;
    }
    if (!(risk > 0) || risk > entry * geometry.maxRiskPct) return null;

    const rules = STYLE_RULES[style];
    const structureRr = this.structureRr(candles, bias, entry, risk);
    let finalRr: number;

    // Targets come from real structure. If structure does not reach the
    // reward the style needs, there is no setup.
    if (structureRr < rules.minRr) return null;
    finalRr = Math.min(rules.maxRr, structureRr);

    finalRr = Math.round(finalRr * 10) / 10;
    if (finalRr < rules.minRr || finalRr > rules.maxRr) return null;

    const level = (multiple: number) =>
      +(bull ? entry + risk * multiple : entry - risk * multiple).toFixed(precision);
    const takeProfit1 = level(rules.tp1R);
    const takeProfit2 = level(rules.tp2R);
    const takeProfit3 = level(finalRr);

    if (bull && !(stopLoss < entry && takeProfit1 > entry && takeProfit3 > entry)) return null;
    if (!bull && !(stopLoss > entry && takeProfit1 < entry && takeProfit3 < entry)) return null;

    // Tags list the tools that agree on this exact level, so the card shows
    // what the entry is built from.
    const tags: string[] = [];
    if (chosen.inZone) tags.push("InZone");
    if (shift === "bos") tags.push("BOS");
    if (shift === "choch") tags.push("CHOCH");
    if (sweep) tags.push("LiqSweep");
    for (const kind of new Set(chosen.agreeing.map((other) => other.kind))) {
      tags.push(kind);
    }

    const anchorLabels = [...new Set(chosen.agreeing.map((other) => other.label))];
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
      anchor: anchorLabels.slice(0, 3).join(" + "),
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
  private async applyTracking(
    signal: TradingSignal,
    quote: MarketQuote,
  ): Promise<TradingSignal> {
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
        initialStopLoss: signal.stopLoss,
        stopLoss: signal.stopLoss,
        takeProfit1: signal.takeProfit1,
        takeProfit2: signal.takeProfit2,
        takeProfit3: signal.takeProfit3 ?? signal.takeProfit,
        createdAt: now,
        tp1Hit: false,
        tp2Hit: false,
        tp3Hit: false,
        breakEvenSet: false,
        brokerBreakEvenRequested: false,
      };
      this.trackedSetups.set(key, tracked);
    } else if (!tracked.tp1Hit) {
      // Before the first target, follow the latest scan levels.
      tracked.entry = signal.entry;
      tracked.initialStopLoss = signal.stopLoss;
      tracked.stopLoss = signal.stopLoss;
      tracked.takeProfit1 = signal.takeProfit1;
      tracked.takeProfit2 = signal.takeProfit2;
      tracked.takeProfit3 = signal.takeProfit3 ?? signal.takeProfit;
    }

    const price =
      quote.last ??
      (quote.bid !== undefined && quote.ask !== undefined
        ? (quote.bid + quote.ask) / 2
        : undefined);
    let high: number | undefined;
    let low: number | undefined;
    try {
      const candles = await this.safeHistory(signal.instrument, signal.timeframe);
      const last = candles.length ? candles[candles.length - 1] : undefined;
      high = last?.high;
      low = last?.low;
    } catch {
      high = undefined;
      low = undefined;
    }
    this.tradeHistory?.observe(signal, price, high, low, Date.now());

    const bull = signal.direction === "bullish";
    const reached = (level: number | undefined): boolean =>
      typeof level === "number" &&
      price !== undefined &&
      price > 0 &&
      (bull ? price >= level : price <= level);
    const stamp = new Date(now).toISOString();

    // TP1: move the stop to entry so the trade is risk free.
    if (!tracked.tp1Hit && reached(tracked.takeProfit1)) {
      tracked.tp1Hit = true;
      tracked.tp1HitAt = stamp;
      tracked.breakEvenSet = true;
      tracked.stopLoss = tracked.entry;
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

    // TP2: trail the stop up to TP1.
    if (tracked.tp1Hit && !tracked.tp2Hit && reached(tracked.takeProfit2)) {
      tracked.tp2Hit = true;
      tracked.tp2HitAt = stamp;
      tracked.stopLoss = tracked.takeProfit1;
      this.logger.log(
        `TP2 hit on ${signal.instrument} (${signal.timeframe} ${signal.direction}) — stop trailed to TP1 ${tracked.takeProfit1}`,
      );
    }

    // TP3 (full target): trail the stop up to TP2.
    if (tracked.tp2Hit && !tracked.tp3Hit && reached(tracked.takeProfit3)) {
      tracked.tp3Hit = true;
      tracked.tp3HitAt = stamp;
      tracked.stopLoss = tracked.takeProfit2 ?? tracked.takeProfit1;
      this.logger.log(
        `TP3 hit on ${signal.instrument} (${signal.timeframe} ${signal.direction}) — full target, stop trailed to ${tracked.stopLoss}`,
      );
    }

    if (!tracked.tp1Hit) return signal;
    return {
      ...signal,
      tp1Hit: true,
      tp1HitAt: tracked.tp1HitAt,
      tp2Hit: tracked.tp2Hit,
      tp2HitAt: tracked.tp2HitAt,
      tp3Hit: tracked.tp3Hit,
      tp3HitAt: tracked.tp3HitAt,
      breakEvenSet: tracked.breakEvenSet,
      initialStopLoss: tracked.initialStopLoss,
      stopLoss: tracked.stopLoss,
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
