import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import type {
  ChartTimeframe,
  MarketCandle,
  MarketCategory,
  MarketDataStatus,
  MarketInstrument,
  MarketQuote,
  MarketSessionState,
} from "@veytrix/shared";
import type { MarketDataProvider } from "./market-data-provider";

type BiquoteSymbol = {
  name?: string;
  description?: string;
  exchange?: string;
  type?: string;
  digits?: number;
  currency?: string;
  isActive?: boolean;
  hasData?: boolean;
};

type BiquoteTick = {
  symbol?: string;
  description?: string;
  bid?: number;
  ask?: number;
  mid?: number;
  spread?: number;
  high?: number;
  low?: number;
  dayDiffPercent?: number;
  timestamp?: string;
  marketState?: string;
  stale?: boolean;
  quoteAgeSeconds?: number;
};

type BiquoteBar = {
  openTime?: string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
  tickVolume?: number;
  isOpen?: boolean;
};

type BiquoteOhlc = {
  symbol?: string;
  interval?: string;
  bars?: BiquoteBar[];
};

/** Instruments fetched in one `/api/latest` call. */
const QUOTE_BATCH_SIZE = 100;
/** The catalogue is static metadata; it changes rarely. */
const INSTRUMENT_CACHE_MS = 10 * 60_000;
const QUOTE_CACHE_MS = 15_000;
const SINGLE_QUOTE_CACHE_MS = 1_500;
const HISTORY_CACHE_MS = 45_000;

const METALS = new Set(["XAU", "XAG", "XPT", "XPD", "XPB", "XZN", "COPPER"]);
const ENERGY = new Set(["USOIL", "UKOIL", "BZ", "CL", "NATGAS", "XNG", "WTI", "BRENT"]);

const CATEGORY_BY_TYPE: Record<string, MarketCategory> = {
  forex: "forex",
  crypto: "crypto",
  index: "indices",
  commodity: "metals",
  stock: "other",
};

const INTERVAL_BY_TIMEFRAME: Record<ChartTimeframe, string> = {
  M1: "1m",
  M3: "1m",
  M5: "5m",
  M15: "15m",
  M30: "30m",
  H1: "1h",
  H4: "4h",
  D1: "1d",
  W1: "1d",
};

const LIMIT_BY_TIMEFRAME: Record<ChartTimeframe, number> = {
  M1: 1000,
  M3: 1000,
  M5: 1000,
  M15: 1000,
  M30: 1000,
  H1: 1000,
  H4: 1000,
  D1: 1000,
  W1: 1000,
};

function round(value: number, digits: number): number {
  const factor = 10 ** Math.max(0, Math.min(10, digits));
  return Math.round(value * factor) / factor;
}

function sessionState(value: string | undefined): MarketSessionState {
  if (value === "open" || value === "closed") return value;
  return "unknown";
}

function splitPair(name: string): { base?: string; quote?: string } {
  if (/^[A-Z]{6}$/.test(name)) {
    return { base: name.slice(0, 3), quote: name.slice(3, 6) };
  }
  if (name.length > 4 && name.endsWith("USDT")) {
    return { base: name.slice(0, -4), quote: "USDT" };
  }
  if (name.length === 7 && name.endsWith("USD")) {
    return { base: name.slice(0, 4), quote: "USD" };
  }
  return {};
}

@Injectable()
export class BiquoteMarketDataProvider implements MarketDataProvider {
  private readonly logger = new Logger(BiquoteMarketDataProvider.name);
  private readonly baseUrl = (process.env.BIQUOTE_BASE_URL?.trim() || "https://biquote.io").replace(/\/+$/, "");

  private instrumentsCache: MarketInstrument[] | null = null;
  private instrumentsAt = 0;
  private precisionBySymbol = new Map<string, number>();
  private categoryBySymbol = new Map<string, MarketCategory>();

  private quotesCache: MarketQuote[] = [];
  private quotesAt = 0;
  private singleQuoteCache = new Map<string, { at: number; quote: MarketQuote }>();
  private historyCache = new Map<string, { at: number; candles: MarketCandle[] }>();

  async getStatus(): Promise<MarketDataStatus> {
    try {
      const response = await fetch(`${this.baseUrl}/api/latest?symbols=EURUSD`, {
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return {
        state: "connected",
        provider: "Biquote",
        message: "Biquote live market feed · forex, metals, crypto, indices and CFDs",
        updatedAt: new Date().toISOString(),
        delayed: false,
      };
    } catch (error) {
      return {
        state: "disconnected",
        provider: "Biquote",
        message: `Biquote is unreachable: ${error instanceof Error ? error.message : "network error"}`,
      };
    }
  }

  async getInstruments(): Promise<readonly MarketInstrument[]> {
    if (this.instrumentsCache && Date.now() - this.instrumentsAt < INSTRUMENT_CACHE_MS) {
      return this.instrumentsCache;
    }

    const url = `${this.baseUrl}/api/symbols?quotedWithinDays=7`;
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      throw new ServiceUnavailableException({
        code: "BIQUOTE_SYMBOLS_UNAVAILABLE",
        message: `Biquote instrument catalogue failed (HTTP ${response.status}).`,
      });
    }
    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) {
      throw new ServiceUnavailableException({
        code: "BIQUOTE_SYMBOLS_INVALID",
        message: "Biquote returned an invalid instrument catalogue.",
      });
    }

    const instruments: MarketInstrument[] = [];
    this.precisionBySymbol.clear();
    this.categoryBySymbol.clear();

    for (const raw of payload) {
      if (typeof raw !== "object" || raw === null) continue;
      const row = raw as BiquoteSymbol;
      const symbol = typeof row.name === "string" ? row.name.trim().toUpperCase() : "";
      if (!symbol) continue;
      if (row.isActive === false || row.hasData === false) continue;

      const category = this.categoryFor(symbol, row);
      const digits = Number(row.digits);
      const precision = Number.isInteger(digits) && digits >= 0 && digits <= 10 ? digits : this.defaultPrecision(category);
      const pair = splitPair(symbol);

      instruments.push({
        symbol,
        displayName: typeof row.description === "string" && row.description.trim() ? row.description.trim() : symbol,
        category,
        pricePrecision: precision,
        ...(pair.base ? { baseCurrency: pair.base } : {}),
        ...(pair.quote ? { quoteCurrency: pair.quote } : {}),
      });
      this.precisionBySymbol.set(symbol, precision);
      this.categoryBySymbol.set(symbol, category);
    }

    instruments.sort((a, b) => a.symbol.localeCompare(b.symbol));
    this.instrumentsCache = instruments;
    this.instrumentsAt = Date.now();
    return instruments;
  }

  async getQuotes(): Promise<readonly MarketQuote[]> {
    if (this.quotesCache.length && Date.now() - this.quotesAt < QUOTE_CACHE_MS) {
      return this.quotesCache;
    }

    const instruments = await this.getInstruments();
    const symbols = instruments.map((instrument) => instrument.symbol);
    if (!symbols.length) {
      throw new ServiceUnavailableException({
        code: "BIQUOTE_QUOTES_UNAVAILABLE",
        message: "Biquote returned no instruments to quote.",
      });
    }

    const bySymbol = new Map<string, BiquoteTick>();
    const batches: string[][] = [];
    for (let index = 0; index < symbols.length; index += QUOTE_BATCH_SIZE) {
      batches.push(symbols.slice(index, index + QUOTE_BATCH_SIZE));
    }

    const results = await Promise.allSettled(
      batches.map(async (batch) => {
        const query = batch.map((symbol) => `symbols=${encodeURIComponent(symbol)}`).join("&");
        const response = await fetch(`${this.baseUrl}/api/latest?${query}`, {
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload: unknown = await response.json();
        if (typeof payload !== "object" || payload === null) throw new Error("invalid quote payload");
        return payload as Record<string, BiquoteTick>;
      }),
    );

    let failed = 0;
    for (const result of results) {
      if (result.status === "fulfilled") {
        for (const [symbol, tick] of Object.entries(result.value)) {
          if (tick && typeof tick === "object") bySymbol.set(symbol.toUpperCase(), tick);
        }
      } else {
        failed += 1;
      }
    }

    if (!bySymbol.size) {
      this.logger.warn("Biquote returned no quotes.");
      if (this.quotesCache.length) {
        return this.quotesCache.map((quote) => ({ ...quote, delayed: true }));
      }
      throw new ServiceUnavailableException({
        code: "BIQUOTE_QUOTES_UNAVAILABLE",
        message: "Biquote did not return market quotes. The feed may be offline.",
      });
    }
    if (failed) {
      this.logger.warn(`Biquote quote batch ${failed}/${batches.length} failed; keeping the rest.`);
    }

    const quotes: MarketQuote[] = [];
    for (const instrument of instruments) {
      const tick = bySymbol.get(instrument.symbol);
      if (!tick) continue;
      const precision = instrument.pricePrecision ?? this.defaultPrecision(instrument.category);
      const quote = this.quoteFromTick(instrument.symbol, tick, precision);
      if (quote) quotes.push(quote);
    }

    if (!quotes.length) {
      throw new ServiceUnavailableException({
        code: "BIQUOTE_QUOTES_UNAVAILABLE",
        message: "Biquote quoted no instruments with usable prices.",
      });
    }

    this.quotesCache = quotes;
    this.quotesAt = Date.now();
    return quotes;
  }

  /** Single-instrument quote for the live chart (one small upstream request). */
  async getQuote(instrument: string): Promise<MarketQuote | null> {
    const symbol = instrument.trim().toUpperCase();
    if (!/^[A-Z0-9._/-]{2,20}$/.test(symbol)) return null;
    const cached = this.singleQuoteCache.get(symbol);
    if (cached && Date.now() - cached.at < SINGLE_QUOTE_CACHE_MS) return cached.quote;

    if (!this.precisionBySymbol.size) await this.getInstruments().catch(() => []);
    const response = await fetch(
      `${this.baseUrl}/api/latest?symbols=${encodeURIComponent(symbol)}`,
      { signal: AbortSignal.timeout(8_000) },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload: unknown = await response.json();
    if (typeof payload !== "object" || payload === null) return null;
    const record = payload as Record<string, BiquoteTick>;
    const tick = record[symbol] ?? Object.values(record).find((value) => value && typeof value === "object");
    if (!tick || typeof tick !== "object") return null;
    const precision =
      this.precisionBySymbol.get(symbol) ??
      this.defaultPrecision(this.categoryBySymbol.get(symbol) ?? "other");
    const quote = this.quoteFromTick(symbol, tick, precision);
    if (quote) this.singleQuoteCache.set(symbol, { at: Date.now(), quote });
    return quote;
  }

  private quoteFromTick(symbol: string, tick: BiquoteTick, precision: number): MarketQuote | null {
    const mid = Number.isFinite(Number(tick.mid)) && Number(tick.mid) > 0
      ? Number(tick.mid)
      : this.midFrom(Number(tick.bid), Number(tick.ask));
    if (mid === null) return null;

    const bid = Number(tick.bid);
    const ask = Number(tick.ask);
    const spread = Number(tick.spread);
    const changePercent = Number(tick.dayDiffPercent);
    const state = sessionState(tick.marketState);
    const change =
      Number.isFinite(changePercent) && changePercent !== 0
        ? mid - mid / (1 + changePercent / 100)
        : undefined;

    return {
      instrument: symbol,
      asOf: this.isoTime(tick.timestamp),
      last: round(mid, precision),
      ...(Number.isFinite(bid) && bid > 0 ? { bid: round(bid, precision) } : {}),
      ...(Number.isFinite(ask) && ask > 0 ? { ask: round(ask, precision) } : {}),
      ...(Number.isFinite(spread) && spread > 0 ? { spread: round(spread, precision) } : {}),
      ...(change !== undefined && Number.isFinite(change) ? { change: round(change, precision) } : {}),
      ...(Number.isFinite(changePercent) ? { changePercent: round(changePercent, 3) } : {}),
      delayed: Boolean(tick.stale) || state === "closed",
      marketState: state,
    };
  }

  async getHistory(instrument: string, timeframe: ChartTimeframe): Promise<readonly MarketCandle[]> {
    const symbol = instrument.trim().toUpperCase();
    if (!/^[A-Z0-9._/-]{2,20}$/.test(symbol)) return [];
    if (!this.precisionBySymbol.size) await this.getInstruments().catch(() => []);

    const interval = INTERVAL_BY_TIMEFRAME[timeframe];
    const limit = LIMIT_BY_TIMEFRAME[timeframe];
    // Request the widest available window (up to 5 years back) so charts show
    // as much history as Biquote can provide.
    const from = new Date();
    from.setFullYear(from.getFullYear() - 5);
    const fromIso = from.toISOString();
    const key = `${symbol}:${interval}:${limit}:${fromIso.slice(0, 10)}`;
    const cached = this.historyCache.get(key);
    if (cached && Date.now() - cached.at < HISTORY_CACHE_MS) return cached.candles;

    const precision = this.precisionBySymbol.get(symbol) ?? this.defaultPrecision(this.categoryBySymbol.get(symbol) ?? "forex");
    const url = new URL(`${this.baseUrl}/api/${encodeURIComponent(symbol)}/ohlc`);
    url.searchParams.set("interval", interval);
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("from", fromIso);

    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload: unknown = await response.json();
      if (typeof payload !== "object" || payload === null) throw new Error("invalid OHLC payload");
      const body = payload as BiquoteOhlc;
      const bars = Array.isArray(body.bars) ? body.bars : [];

      const candles: MarketCandle[] = [];
      for (const bar of bars) {
        const open = Number(bar.open);
        const high = Number(bar.high);
        const low = Number(bar.low);
        const close = Number(bar.close);
        const time = bar.openTime ? Date.parse(bar.openTime) : Number.NaN;
        if (![open, high, low, close, time].every(Number.isFinite)) continue;
        if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) continue;
        const hasTick = Number.isFinite(Number(bar.tickVolume)) && Number(bar.tickVolume) > 0;
      const hasExchange = Number.isFinite(Number(bar.volume)) && Number(bar.volume) > 0;
      const volume = hasExchange
        ? Number(bar.volume)
        : hasTick
          ? Number(bar.tickVolume)
          : undefined;
      const volumeSource = hasExchange
        ? "exchange"
        : hasTick
          ? "tick"
          : undefined;

        candles.push({
          time: new Date(time).toISOString(),
          open: round(open, precision),
          high: round(high, precision),
          low: round(low, precision),
          close: round(close, precision),
          ...(volume !== undefined && volume > 0 ? { volume } : {}),
          ...(volumeSource ? { volumeSource } : {}),
        });
      }

      // Biquote returns bars newest-first; candle consumers expect oldest-first.
      candles.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
      this.historyCache.set(key, { at: Date.now(), candles });
      return candles;
    } catch (error) {
      this.logger.warn(
        `Biquote OHLC unavailable for ${symbol} ${timeframe}: ${error instanceof Error ? error.message : "request failed"}`,
      );
      return cached?.candles ?? [];
    }
  }

  private midFrom(bid: number, ask: number): number | null {
    if (Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > 0) return (bid + ask) / 2;
    if (Number.isFinite(bid) && bid > 0) return bid;
    if (Number.isFinite(ask) && ask > 0) return ask;
    return null;
  }

  private isoTime(value: string | undefined): string {
    if (typeof value === "string") {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
    }
    return new Date().toISOString();
  }

  private categoryFor(symbol: string, row: BiquoteSymbol): MarketCategory {
    const type = String(row.type ?? "").toLowerCase();
    const base = symbol.slice(0, 3);
    const upper = symbol.toUpperCase();

    if (type === "commodity") {
      if (METALS.has(base) || upper.includes("GOLD") || upper.includes("SILVER")) return "metals";
      if (ENERGY.has(base) || upper.includes("OIL") || upper.includes("GAS")) return "energy";
      return "metals";
    }
    if (type === "index") return "indices";
    if (type === "stock") return "other";
    if (type === "crypto") return "crypto";
    if (type === "forex") return "forex";

    return CATEGORY_BY_TYPE[type] ?? "other";
  }

  private defaultPrecision(category: MarketCategory): number {
    if (category === "crypto") return 2;
    if (category === "metals") return 2;
    if (category === "indices") return 1;
    if (category === "energy") return 2;
    return 5;
  }
}
