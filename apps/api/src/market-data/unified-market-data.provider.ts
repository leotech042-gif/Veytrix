import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import type {
  ChartTimeframe,
  MarketCandle,
  MarketDataStatus,
  MarketInstrument,
  MarketQuote,
} from "@veytrix/shared";
import type { MarketDataProvider } from "./market-data-provider";

type Asset = "forex" | "stock" | "crypto";
type SymbolDef = {
  symbol: string;
  name: string;
  asset: Asset;
  category: MarketInstrument["category"];
  precision: number;
  massiveTicker?: string;
  base?: string;
  quote?: string;
  binanceSymbol?: string;
};

type MassiveForexSnapshot = {
  ticker?: string;
  updated?: number;
  lastQuote?: { a?: number; b?: number; t?: number };
  lastTrade?: { p?: number; t?: number };
  day?: { c?: number };
  prevDay?: { c?: number };
  todaysChange?: number;
  todaysChangePerc?: number;
};
type MassiveEnvelope<T> = { results?: T[]; tickers?: T[]; status?: string; message?: string };

const SYMBOLS: SymbolDef[] = [
  ...[
    ["EURUSD", "Euro / US Dollar", "EUR", "USD", 5],
    ["GBPUSD", "British Pound / US Dollar", "GBP", "USD", 5],
    ["USDJPY", "US Dollar / Japanese Yen", "USD", "JPY", 3],
    ["USDCHF", "US Dollar / Swiss Franc", "USD", "CHF", 5],
    ["AUDUSD", "Australian Dollar / US Dollar", "AUD", "USD", 5],
    ["USDCAD", "US Dollar / Canadian Dollar", "USD", "CAD", 5],
    ["NZDUSD", "New Zealand Dollar / US Dollar", "NZD", "USD", 5],
    ["EURGBP", "Euro / British Pound", "EUR", "GBP", 5],
    ["EURJPY", "Euro / Japanese Yen", "EUR", "JPY", 3],
    ["GBPJPY", "British Pound / Japanese Yen", "GBP", "JPY", 3],
    ["XAUUSD", "Gold / US Dollar", "XAU", "USD", 2],
    ["XAGUSD", "Silver / US Dollar", "XAG", "USD", 3],
  ].map(([symbol, name, base, quote, precision]) => ({
    symbol: symbol as string,
    name: name as string,
    asset: "forex" as const,
    category: (symbol === "XAUUSD" || symbol === "XAGUSD" ? "metals" : "forex") as MarketInstrument["category"],
    precision: Number(precision),
    massiveTicker: `C:${symbol}`,
    base: base as string,
    quote: quote as string,
  })),
  ...[
    ["AAPL", "Apple Inc."],
    ["MSFT", "Microsoft Corporation"],
    ["NVDA", "NVIDIA Corporation"],
    ["AMZN", "Amazon.com Inc."],
    ["TSLA", "Tesla Inc."],
  ].map(([symbol, name]) => ({
    symbol: symbol as string,
    name: name as string,
    asset: "stock" as const,
    category: "other" as const,
    precision: 2,
    massiveTicker: symbol as string,
  })),
  ...[
    ["BTCUSD", "Bitcoin / US Dollar", "BTCUSDT", 2],
    ["ETHUSD", "Ethereum / US Dollar", "ETHUSDT", 2],
    ["BNBUSD", "BNB / US Dollar", "BNBUSDT", 2],
    ["SOLUSD", "Solana / US Dollar", "SOLUSDT", 3],
    ["XRPUSD", "XRP / US Dollar", "XRPUSDT", 4],
    ["ADAUSD", "Cardano / US Dollar", "ADAUSDT", 5],
    ["DOGEUSD", "Dogecoin / US Dollar", "DOGEUSDT", 5],
  ].map(([symbol, name, binanceSymbol, precision]) => ({
    symbol: symbol as string,
    name: name as string,
    asset: "crypto" as const,
    category: "crypto" as const,
    precision: Number(precision),
    binanceSymbol: binanceSymbol as string,
  })),
];

@Injectable()
export class UnifiedMarketDataProvider implements MarketDataProvider {
  private readonly logger = new Logger(UnifiedMarketDataProvider.name);
  private readonly massiveKey = process.env.MASSIVE_API_KEY?.trim();
  private readonly massiveBase = "https://api.massive.com";
  private readonly binanceBase = "https://api.binance.com";
  private quoteCache: { at: number; quotes: MarketQuote[] } | null = null;
  private readonly quoteCacheMs = 30_000;
  private readonly historyCache = new Map<string, { at: number; candles: MarketCandle[] }>();
  private readonly historyCacheMs = 60_000;

  getStatus(): MarketDataStatus {
    return {
      state: "connected",
      provider: this.massiveKey ? "Massive + Binance" : "Binance",
      message: this.massiveKey
        ? "Forex, metals and US equities use Massive; crypto uses Binance. Data recency and access depend on your provider entitlements."
        : "Crypto data uses Binance. Add MASSIVE_API_KEY to enable forex, metals and US equities.",
      updatedAt: new Date().toISOString(),
      ...(!this.massiveKey && { delayed: true }),
    };
  }

  async getInstruments(): Promise<readonly MarketInstrument[]> {
    return SYMBOLS.map((item) => ({
      symbol: item.symbol,
      displayName: item.name,
      category: item.category,
      pricePrecision: item.precision,
      ...(item.base && { baseCurrency: item.base }),
      ...(item.quote && { quoteCurrency: item.quote }),
    }));
  }

  async getQuotes(): Promise<readonly MarketQuote[]> {
    if (this.quoteCache && Date.now() - this.quoteCache.at < this.quoteCacheMs) {
      return this.quoteCache.quotes;
    }

    const quotes: MarketQuote[] = [];
    try {
      quotes.push(...await this.getBinanceQuotes());
    } catch (error) {
      this.logger.warn("Binance crypto quotes unavailable.", error instanceof Error ? error.message : String(error));
    }

    if (this.massiveKey) {
      try {
        quotes.push(...await this.getMassiveForexQuotes());
      } catch (error) {
        this.logger.warn("Massive forex snapshot unavailable.", error instanceof Error ? error.message : String(error));
      }
      try {
        quotes.push(...await this.getMassiveStockQuotes());
      } catch (error) {
        this.logger.warn("Massive stock quotes unavailable.", error instanceof Error ? error.message : String(error));
      }
    }

    if (quotes.length === 0) {
      throw new ServiceUnavailableException({
        code: "MARKET_DATA_QUOTES_UNAVAILABLE",
        message: "No provider returned valid quotes. Check provider access, API-key configuration and network connectivity.",
      });
    }
    this.quoteCache = { at: Date.now(), quotes };
    return quotes;
  }

  async getHistory(instrument: string, timeframe: ChartTimeframe): Promise<readonly MarketCandle[]> {
    const asset = SYMBOLS.find((item) => item.symbol === instrument);
    if (!asset) return [];
    const cacheKey = `${instrument}:${timeframe}`;
    const cached = this.historyCache.get(cacheKey);
    if (cached && Date.now() - cached.at < this.historyCacheMs) return cached.candles;

    let candles: MarketCandle[] = [];
    if (asset.asset === "crypto") {
      candles = await this.getBinanceHistory(asset, timeframe);
    } else if (this.massiveKey && asset.massiveTicker) {
      candles = await this.getMassiveHistory(asset, timeframe);
    }
    if (candles.length > 0) this.historyCache.set(cacheKey, { at: Date.now(), candles });
    return candles;
  }

  private async massive<T>(path: string): Promise<T> {
    if (!this.massiveKey) throw new Error("MASSIVE_API_KEY is not configured.");
    const url = new URL(path, this.massiveBase);
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${this.massiveKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Massive HTTP ${response.status}`);
    return await response.json() as T;
  }

  private async getMassiveForexQuotes(): Promise<MarketQuote[]> {
    const definitions = SYMBOLS.filter((item) => item.asset === "forex");
    const tickers = definitions.map((item) => item.massiveTicker!).join(",");
    const body = await this.massive<MassiveEnvelope<MassiveForexSnapshot>>(
      `/v2/snapshot/locale/global/markets/forex/tickers?tickers=${encodeURIComponent(tickers)}`,
    );
    const wanted = new Map(definitions.map((item) => [item.massiveTicker, item]));
    const output: MarketQuote[] = [];

    // Massive's v2 forex snapshot uses "tickers", lastQuote.a/b/t, and millisecond timestamps.
    for (const row of body.tickers ?? []) {
      const def = wanted.get(row.ticker);
      if (!def) continue;
      const bid = Number(row.lastQuote?.b);
      const ask = Number(row.lastQuote?.a);
      const validBid = Number.isFinite(bid) && bid > 0;
      const validAsk = Number.isFinite(ask) && ask > 0;
      const last = validBid && validAsk
        ? (bid + ask) / 2
        : Number(row.day?.c ?? row.lastTrade?.p);
      if (!Number.isFinite(last) || last <= 0) continue;

      const timestamp = Number(row.lastQuote?.t ?? row.updated);
      output.push({
        instrument: def.symbol,
        asOf: Number.isFinite(timestamp) && timestamp > 0
          ? new Date(timestamp).toISOString()
          : new Date(0).toISOString(),
        last: +last.toFixed(def.precision),
        delayed: !Number.isFinite(timestamp) || timestamp <= 0 || Date.now() - timestamp > 60_000,
        ...(validBid && { bid: +bid.toFixed(def.precision) }),
        ...(validAsk && { ask: +ask.toFixed(def.precision) }),
        ...(validBid && validAsk && ask >= bid && { spread: +(ask - bid).toFixed(def.precision) }),
        ...(Number.isFinite(row.todaysChange) && { change: row.todaysChange }),
        ...(Number.isFinite(row.todaysChangePerc) && { changePercent: row.todaysChangePerc }),
      });
    }
    return output;
  }

  private async getMassiveStockQuotes(): Promise<MarketQuote[]> {
    const stocks = SYMBOLS.filter((item) => item.asset === "stock");
    const rows = await Promise.all(stocks.map(async (def) => {
      try {
        const body = await this.massive<{ results?: { p?: number; t?: number } }>(
          `/v2/last/trade/${encodeURIComponent(def.symbol)}`,
        );
        const price = Number(body.results?.p);
        if (!Number.isFinite(price) || price <= 0) return null;
        const timestamp = Number(body.results?.t);
        return {
          instrument: def.symbol,
          asOf: Number.isFinite(timestamp) && timestamp > 0
            ? new Date(timestamp / 1_000_000).toISOString()
            : new Date(0).toISOString(),
          last: +price.toFixed(def.precision),
          delayed: !Number.isFinite(timestamp) || timestamp <= 0 || Date.now() - timestamp / 1_000_000 > 60_000,
        } satisfies MarketQuote;
      } catch {
        return null;
      }
    }));
    return rows.filter((row): row is NonNullable<typeof row> => row !== null);
  }

  private async getBinanceQuotes(): Promise<MarketQuote[]> {
    const symbols = SYMBOLS.filter((item) => item.asset === "crypto");
    const query = encodeURIComponent(JSON.stringify(symbols.map((item) => item.binanceSymbol)));
    const response = await fetch(`${this.binanceBase}/api/v3/ticker/24hr?symbols=${query}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Binance HTTP ${response.status}`);
    const rows = await response.json() as Array<{
      symbol: string; lastPrice: string; bidPrice: string; askPrice: string; closeTime: number;
    }>;
    const byPair = new Map(rows.map((row) => [row.symbol, row]));
    return symbols.flatMap((def) => {
      const row = byPair.get(def.binanceSymbol!);
      if (!row) return [];
      const last = Number(row.lastPrice);
      const bid = Number(row.bidPrice);
      const ask = Number(row.askPrice);
      if (!Number.isFinite(last) || last <= 0) return [];
      return [{
        instrument: def.symbol,
        asOf: new Date(row.closeTime).toISOString(),
        last: +last.toFixed(def.precision),
        ...(Number.isFinite(bid) && bid > 0 && { bid: +bid.toFixed(def.precision) }),
        ...(Number.isFinite(ask) && ask > 0 && { ask: +ask.toFixed(def.precision) }),
        ...(Number.isFinite(bid) && Number.isFinite(ask) && ask >= bid && { spread: +(ask - bid).toFixed(def.precision) }),
      }];
    });
  }

  private async getMassiveHistory(def: SymbolDef, timeframe: ChartTimeframe): Promise<MarketCandle[]> {
    const params = this.historyParams(timeframe);
    const path = `/v2/aggs/ticker/${encodeURIComponent(def.massiveTicker!)}/range/${params.multiplier}/${params.timespan}/${params.from}/${params.to}?adjusted=true&sort=asc&limit=5000`;
    const body = await this.massive<MassiveEnvelope<{
      t: number; o: number; h: number; l: number; c: number; v?: number;
    }>>(path);
    return (body.results ?? []).filter((row) =>
      [row.t, row.o, row.h, row.l, row.c].every(Number.isFinite),
    ).map((row) => ({
      time: new Date(row.t).toISOString(),
      open: row.o,
      high: row.h,
      low: row.l,
      close: row.c,
      ...(Number.isFinite(row.v) ? { volume: row.v } : {}),
    }));
  }

  private async getBinanceHistory(def: SymbolDef, timeframe: ChartTimeframe): Promise<MarketCandle[]> {
    const interval: Record<ChartTimeframe, string> = {
      M1: "1m", M3: "3m", M5: "5m", M15: "15m", M30: "30m",
      H1: "1h", H4: "4h", D1: "1d", W1: "1w",
    };
    const url = new URL("/api/v3/klines", this.binanceBase);
    url.searchParams.set("symbol", def.binanceSymbol!);
    url.searchParams.set("interval", interval[timeframe]);
    url.searchParams.set("limit", "1000");
    const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error(`Binance klines HTTP ${response.status}`);
    const rows = await response.json() as Array<[number, string, string, string, string, string]>;
    return rows.filter((row) => Array.isArray(row) && row.length >= 6).map((row) => ({
      time: new Date(Number(row[0])).toISOString(),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    })).filter((row) => [row.open, row.high, row.low, row.close].every(Number.isFinite));
  }

  private historyParams(timeframe: ChartTimeframe): {
    multiplier: number; timespan: "minute" | "hour" | "day" | "week"; from: string; to: string;
  } {
    const now = new Date();
    const to = now.toISOString().slice(0, 10);
    const days = timeframe === "M1" ? 3 : timeframe === "M3" || timeframe === "M5" ? 10 :
      timeframe === "M15" ? 20 : timeframe === "M30" ? 30 : timeframe === "H1" ? 90 :
      timeframe === "H4" ? 180 : timeframe === "D1" ? 730 : 3650;
    now.setUTCDate(now.getUTCDate() - days);
    const from = now.toISOString().slice(0, 10);
    switch (timeframe) {
      case "M1": return { multiplier: 1, timespan: "minute", from, to };
      case "M3": return { multiplier: 3, timespan: "minute", from, to };
      case "M5": return { multiplier: 5, timespan: "minute", from, to };
      case "M15": return { multiplier: 15, timespan: "minute", from, to };
      case "M30": return { multiplier: 30, timespan: "minute", from, to };
      case "H1": return { multiplier: 1, timespan: "hour", from, to };
      case "H4": return { multiplier: 4, timespan: "hour", from, to };
      case "D1": return { multiplier: 1, timespan: "day", from, to };
      case "W1": return { multiplier: 1, timespan: "week", from, to };
    }
    throw new Error(`Unsupported chart timeframe: ${timeframe}`);
  }
}
