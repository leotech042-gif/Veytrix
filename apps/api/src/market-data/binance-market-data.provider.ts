import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import type { ChartTimeframe, MarketCandle, MarketDataStatus, MarketInstrument, MarketQuote } from "@veytrix/shared";
import type { MarketDataProvider } from "./market-data-provider";

type BinanceSymbol = { symbol: string; pair: string; name: string; precision: number };

@Injectable()
export class BinanceMarketDataProvider implements MarketDataProvider {
  private readonly logger = new Logger(BinanceMarketDataProvider.name);
  private readonly baseUrl = "https://data-api.binance.vision";
  private readonly quoteCacheMs = 15_000;
  private quotesCache: MarketQuote[] = [];
  private quotesAt = 0;
  private readonly historyCache = new Map<string, { at: number; candles: MarketCandle[] }>();
  private readonly symbols: BinanceSymbol[] = [
    { symbol: "BTCUSD", pair: "BTCUSDT", name: "Bitcoin / Tether", precision: 2 },
    { symbol: "ETHUSD", pair: "ETHUSDT", name: "Ethereum / Tether", precision: 2 },
    { symbol: "BNBUSD", pair: "BNBUSDT", name: "BNB / Tether", precision: 2 },
    { symbol: "SOLUSD", pair: "SOLUSDT", name: "Solana / Tether", precision: 3 },
    { symbol: "XRPUSD", pair: "XRPUSDT", name: "XRP / Tether", precision: 4 },
    { symbol: "LTCUSD", pair: "LTCUSDT", name: "Litecoin / Tether", precision: 2 },
  ];

  async getStatus(): Promise<MarketDataStatus> {
    try {
      const response = await fetch(`${this.baseUrl}/api/v3/ping`, { signal: AbortSignal.timeout(6_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { state: "connected", provider: "Binance", message: "Binance public spot market API is reachable.", updatedAt: new Date().toISOString(), delayed: false };
    } catch (error) {
      return { state: "disconnected", provider: "Binance", message: `Binance API is unreachable: ${error instanceof Error ? error.message : "network error"}` };
    }
  }

  async getInstruments(): Promise<readonly MarketInstrument[]> {
    return this.symbols.map((item) => ({
      symbol: item.symbol,
      displayName: item.name,
      category: "crypto",
      pricePrecision: item.precision,
      baseCurrency: item.pair.slice(0, -4),
      quoteCurrency: "USDT",
    }));
  }

  async getQuotes(): Promise<readonly MarketQuote[]> {
    if (this.quotesCache.length && Date.now() - this.quotesAt < this.quoteCacheMs) return this.quotesCache;
    const pairs = this.symbols.map((item) => item.pair);
    const url = `${this.baseUrl}/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(pairs))}`;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`Binance ticker request failed (HTTP ${response.status}).`);
      const payload: unknown = await response.json();
      if (!Array.isArray(payload)) throw new Error("Binance returned an unexpected ticker response.");
      const quotes: MarketQuote[] = [];
      for (const raw of payload) {
        if (typeof raw !== "object" || raw === null) continue;
        const row = raw as Record<string, unknown>;
        const pair = String(row.symbol ?? "");
        const definition = this.symbols.find((item) => item.pair === pair);
        const last = Number(row.lastPrice);
        if (!definition || !Number.isFinite(last) || last <= 0) continue;
        const bid = Number(row.bidPrice);
        const ask = Number(row.askPrice);
        const change = Number(row.priceChange);
        const changePercent = Number(row.priceChangePercent);
        quotes.push({
          instrument: definition.symbol,
          asOf: new Date().toISOString(),
          last: +last.toFixed(definition.precision),
          ...(Number.isFinite(bid) && bid > 0 ? { bid: +bid.toFixed(definition.precision) } : {}),
          ...(Number.isFinite(ask) && ask > 0 ? { ask: +ask.toFixed(definition.precision) } : {}),
          ...(Number.isFinite(bid) && Number.isFinite(ask) && ask >= bid ? { spread: +(ask - bid).toFixed(definition.precision) } : {}),
          ...(Number.isFinite(change) ? { change: +change.toFixed(definition.precision) } : {}),
          ...(Number.isFinite(changePercent) ? { changePercent: +changePercent.toFixed(3) } : {}),
          delayed: false,
        });
      }
      if (!quotes.length) throw new Error("Binance returned no matching crypto ticker prices.");
      this.quotesCache = quotes;
      this.quotesAt = Date.now();
      return quotes;
    } catch (error) {
      this.logger.warn("Binance crypto quotes unavailable", error instanceof Error ? error.message : error);
      if (this.quotesCache.length) return this.quotesCache.map((quote) => ({ ...quote, delayed: true }));
      throw new ServiceUnavailableException({ code: "BINANCE_QUOTES_UNAVAILABLE", message: error instanceof Error ? error.message : "Binance crypto quotes are unavailable." });
    }
  }

  async getHistory(instrument: string, timeframe: ChartTimeframe): Promise<readonly MarketCandle[]> {
    const definition = this.symbols.find((item) => item.symbol === instrument.toUpperCase() || item.pair === instrument.toUpperCase());
    if (!definition) return [];
    const key = `${definition.pair}:${timeframe}`;
    const cached = this.historyCache.get(key);
    if (cached && Date.now() - cached.at < 60_000) return cached.candles;
    const interval: Record<ChartTimeframe, string> = { M1: "1m", M3: "3m", M5: "5m", M15: "15m", M30: "30m", H1: "1h", H4: "4h", D1: "1d", W1: "1w" };
    const url = new URL(`${this.baseUrl}/api/v3/klines`);
    url.searchParams.set("symbol", definition.pair);
    url.searchParams.set("interval", interval[timeframe]);
    url.searchParams.set("limit", "500");
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`Binance candle request failed (HTTP ${response.status}).`);
      const payload: unknown = await response.json();
      if (!Array.isArray(payload)) return cached?.candles ?? [];
      const candles: MarketCandle[] = [];
      for (const raw of payload) {
        if (!Array.isArray(raw) || raw.length < 6) continue;
        const [openTime, openRaw, highRaw, lowRaw, closeRaw, volumeRaw] = raw;
        const open = Number(openRaw), high = Number(highRaw), low = Number(lowRaw), close = Number(closeRaw), volume = Number(volumeRaw);
        if (![open, high, low, close].every(Number.isFinite) || high < Math.max(open, close, low) || low > Math.min(open, close, high)) continue;
        candles.push({ time: new Date(Number(openTime)).toISOString(), open: +open.toFixed(definition.precision), high: +high.toFixed(definition.precision), low: +low.toFixed(definition.precision), close: +close.toFixed(definition.precision), ...(Number.isFinite(volume) ? { volume } : {}) });
      }
      this.historyCache.set(key, { at: Date.now(), candles });
      return candles;
    } catch (error) {
      this.logger.warn(`Binance history unavailable for ${definition.pair} ${timeframe}`, error instanceof Error ? error.message : error);
      return cached?.candles ?? [];
    }
  }
}
