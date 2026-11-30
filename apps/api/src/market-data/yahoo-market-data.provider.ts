import { Injectable, Logger } from "@nestjs/common";
import type {
  ChartTimeframe,
  MarketCandle,
  MarketDataStatus,
  MarketInstrument,
  MarketQuote,
} from "@veytrix/shared";
import type { MarketDataProvider } from "./market-data-provider";

type SymbolDef = {
  /** Yahoo Finance symbol */
  yahoo: string;
  display: string;
  name: string;
  category: "forex" | "metals" | "indices" | "crypto";
  precision: number;
};

/**
 * Yahoo Finance upstream for Veytrix.
 * No API key required. External clients still call only the Veytrix API.
 */
@Injectable()
export class YahooMarketDataProvider implements MarketDataProvider {
  private readonly logger = new Logger(YahooMarketDataProvider.name);
  private readonly quoteCacheDurationMs = 20_000;
  private cachedQuotes: MarketQuote[] = [];
  private quotesFetchedAt = 0;
  private readonly historyCache = new Map<
    string,
    { at: number; candles: MarketCandle[] }
  >();

  private readonly symbols: SymbolDef[] = [
    // Forex majors
    {
      yahoo: "EURUSD=X",
      display: "EURUSD",
      name: "Euro / US Dollar",
      category: "forex",
      precision: 5,
    },
    {
      yahoo: "GBPUSD=X",
      display: "GBPUSD",
      name: "British Pound / US Dollar",
      category: "forex",
      precision: 5,
    },
    {
      yahoo: "USDJPY=X",
      display: "USDJPY",
      name: "US Dollar / Japanese Yen",
      category: "forex",
      precision: 3,
    },
    {
      yahoo: "USDCHF=X",
      display: "USDCHF",
      name: "US Dollar / Swiss Franc",
      category: "forex",
      precision: 5,
    },
    {
      yahoo: "AUDUSD=X",
      display: "AUDUSD",
      name: "Australian Dollar / US Dollar",
      category: "forex",
      precision: 5,
    },
    {
      yahoo: "USDCAD=X",
      display: "USDCAD",
      name: "US Dollar / Canadian Dollar",
      category: "forex",
      precision: 5,
    },
    {
      yahoo: "NZDUSD=X",
      display: "NZDUSD",
      name: "New Zealand Dollar / US Dollar",
      category: "forex",
      precision: 5,
    },
    // Crosses
    {
      yahoo: "EURGBP=X",
      display: "EURGBP",
      name: "Euro / British Pound",
      category: "forex",
      precision: 5,
    },
    {
      yahoo: "EURJPY=X",
      display: "EURJPY",
      name: "Euro / Japanese Yen",
      category: "forex",
      precision: 3,
    },
    {
      yahoo: "GBPJPY=X",
      display: "GBPJPY",
      name: "British Pound / Japanese Yen",
      category: "forex",
      precision: 3,
    },
    // Metals (futures proxies commonly used for spot display)
    {
      yahoo: "GC=F",
      display: "XAUUSD",
      name: "Gold / US Dollar",
      category: "metals",
      precision: 2,
    },
    {
      yahoo: "SI=F",
      display: "XAGUSD",
      name: "Silver / US Dollar",
      category: "metals",
      precision: 3,
    },
    // Crypto
    {
      yahoo: "BTC-USD",
      display: "BTCUSD",
      name: "Bitcoin / US Dollar",
      category: "crypto",
      precision: 2,
    },
    {
      yahoo: "ETH-USD",
      display: "ETHUSD",
      name: "Ethereum / US Dollar",
      category: "crypto",
      precision: 2,
    },
    // Indices
    {
      yahoo: "^GSPC",
      display: "US500",
      name: "S&P 500",
      category: "indices",
      precision: 2,
    },
    {
      yahoo: "^DJI",
      display: "US30",
      name: "Dow Jones",
      category: "indices",
      precision: 2,
    },
    {
      yahoo: "^IXIC",
      display: "US100",
      name: "Nasdaq 100",
      category: "indices",
      precision: 2,
    },
  ];

  getStatus(): MarketDataStatus {
    return {
      state: "connected",
      provider: "Veytrix",
      message: "Veytrix market data (Yahoo Finance upstream)",
      updatedAt: new Date().toISOString(),
      delayed: true,
    };
  }

  async getInstruments(): Promise<readonly MarketInstrument[]> {
    return this.symbols.map((s) => ({
      symbol: s.display,
      displayName: s.name,
      category: s.category,
      pricePrecision: s.precision,
      baseCurrency: s.display.slice(0, 3),
      quoteCurrency: s.display.slice(3),
    }));
  }

  async getQuotes(): Promise<readonly MarketQuote[]> {
    if (
      this.cachedQuotes.length > 0 &&
      Date.now() - this.quotesFetchedAt < this.quoteCacheDurationMs
    ) {
      return this.cachedQuotes;
    }

    const quotes: MarketQuote[] = [];
    // Batch in small groups to avoid rate limits
    const batchSize = 6;
    for (let i = 0; i < this.symbols.length; i += batchSize) {
      const batch = this.symbols.slice(i, i + batchSize);
      const results = await Promise.all(
        batch.map((s) => this.fetchQuote(s)),
      );
      for (const q of results) {
        if (q) quotes.push(q);
      }
    }

    if (quotes.length === 0 && this.cachedQuotes.length > 0) {
      return this.cachedQuotes.map((q) => ({ ...q, delayed: true }));
    }

    if (quotes.length > 0) {
      this.cachedQuotes = quotes;
      this.quotesFetchedAt = Date.now();
    }
    return quotes.length > 0 ? quotes : this.cachedQuotes;
  }

  private async fetchQuote(s: SymbolDef): Promise<MarketQuote | null> {
    try {
      const url =
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s.yahoo)}` +
        `?interval=1d&range=2d`;
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Veytrix/1.0 (market-data)",
          Accept: "application/json",
        },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        chart?: {
          result?: Array<{
            meta?: {
              regularMarketPrice?: number;
              previousClose?: number;
              chartPreviousClose?: number;
              regularMarketTime?: number;
            };
          }>;
        };
      };
      const meta = data?.chart?.result?.[0]?.meta;
      const last = Number(meta?.regularMarketPrice);
      if (!Number.isFinite(last) || last <= 0) return null;

      const prev = Number(
        meta?.previousClose ?? meta?.chartPreviousClose ?? last,
      );
      const change =
        Number.isFinite(prev) && prev > 0 ? last - prev : undefined;
      const changePercent =
        change !== undefined && prev > 0 ? (change / prev) * 100 : undefined;
      const asOf =
        typeof meta?.regularMarketTime === "number"
          ? new Date(meta.regularMarketTime * 1000).toISOString()
          : new Date().toISOString();

      return {
        instrument: s.display,
        asOf,
        last: +last.toFixed(s.precision),
        ...(change !== undefined && {
          change: +change.toFixed(s.precision),
        }),
        ...(changePercent !== undefined && {
          changePercent: +changePercent.toFixed(2),
        }),
        delayed: true,
      };
    } catch (err) {
      this.logger.debug(
        `Yahoo quote failed for ${s.display}: ${err instanceof Error ? err.message : err}`,
      );
      return null;
    }
  }

  async getHistory(
    instrument: string,
    timeframe: ChartTimeframe,
  ): Promise<readonly MarketCandle[]> {
    const symbolInfo = this.symbols.find(
      (s) =>
        s.display === instrument.toUpperCase() ||
        s.display === instrument ||
        s.yahoo === instrument,
    );
    if (!symbolInfo) return [];

    const cacheKey = `${symbolInfo.display}:${timeframe}`;
    const cached = this.historyCache.get(cacheKey);
    const cacheMs: Record<ChartTimeframe, number> = {
      M1: 60_000,
      M3: 3 * 60_000,
      M5: 5 * 60_000,
      M15: 15 * 60_000,
      M30: 30 * 60_000,
      H1: 60 * 60_000,
      H4: 2 * 60 * 60_000,
      D1: 6 * 60 * 60_000,
      W1: 12 * 60 * 60_000,
    };
    if (cached && Date.now() - cached.at < (cacheMs[timeframe] ?? 60_000)) {
      return cached.candles;
    }

    const { interval, range } = this.yahooParams(timeframe);
    const url =
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbolInfo.yahoo)}` +
      `?interval=${interval}&range=${range}`;

    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Veytrix/1.0 (market-data)",
          Accept: "application/json",
        },
      });
      if (!res.ok) {
        this.logger.warn(
          `Yahoo history ${symbolInfo.display} ${timeframe} HTTP ${res.status}`,
        );
        return cached?.candles ?? [];
      }

      const data = (await res.json()) as {
        chart?: {
          result?: Array<{
            timestamp?: number[];
            indicators?: {
              quote?: Array<{
                open?: Array<number | null>;
                high?: Array<number | null>;
                low?: Array<number | null>;
                close?: Array<number | null>;
                volume?: Array<number | null>;
              }>;
            };
          }>;
        };
      };

      const result = data?.chart?.result?.[0];
      const timestamps = result?.timestamp ?? [];
      const quote = result?.indicators?.quote?.[0];
      if (!quote || timestamps.length === 0) return cached?.candles ?? [];

      const candles: MarketCandle[] = [];
      for (let i = 0; i < timestamps.length; i++) {
        const open = Number(quote.open?.[i]);
        const high = Number(quote.high?.[i]);
        const low = Number(quote.low?.[i]);
        const close = Number(quote.close?.[i]);
        const volume = Number(quote.volume?.[i]);
        if (
          !Number.isFinite(open) ||
          !Number.isFinite(high) ||
          !Number.isFinite(low) ||
          !Number.isFinite(close)
        ) {
          continue;
        }
        candles.push({
          time: new Date(timestamps[i] * 1000).toISOString(),
          open,
          high,
          low,
          close,
          ...(Number.isFinite(volume) ? { volume } : {}),
        });
      }

      candles.sort(
        (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime(),
      );

      // Aggregate M3 from M1 if needed
      let final = candles;
      if (timeframe === "M3") {
        final = this.aggregate(candles, 3);
      }

      this.historyCache.set(cacheKey, { at: Date.now(), candles: final });
      return final;
    } catch (err) {
      this.logger.warn(
        `Yahoo history failed ${symbolInfo.display} ${timeframe}: ${err instanceof Error ? err.message : err}`,
      );
      return cached?.candles ?? [];
    }
  }

  private yahooParams(timeframe: ChartTimeframe): {
    interval: string;
    range: string;
  } {
    switch (timeframe) {
      case "M1":
        return { interval: "1m", range: "1d" };
      case "M3":
        return { interval: "1m", range: "5d" };
      case "M5":
        return { interval: "5m", range: "5d" };
      case "M15":
        return { interval: "15m", range: "10d" };
      case "M30":
        return { interval: "30m", range: "1mo" };
      case "H1":
        return { interval: "60m", range: "1mo" };
      case "H4":
        return { interval: "60m", range: "3mo" };
      case "D1":
        return { interval: "1d", range: "1y" };
      case "W1":
        return { interval: "1wk", range: "2y" };
      default:
        return { interval: "60m", range: "1mo" };
    }
  }

  private aggregate(
    candles: MarketCandle[],
    intervalMinutes: number,
  ): MarketCandle[] {
    const intervalMs = intervalMinutes * 60_000;
    const buckets = new Map<number, MarketCandle[]>();
    for (const c of candles) {
      const t = Date.parse(c.time);
      if (!Number.isFinite(t)) continue;
      const start = Math.floor(t / intervalMs) * intervalMs;
      const list = buckets.get(start) ?? [];
      list.push(c);
      buckets.set(start, list);
    }
    return [...buckets.entries()]
      .sort(([a], [b]) => a - b)
      .map(([start, list]) => {
        const ordered = list.sort(
          (a, b) => Date.parse(a.time) - Date.parse(b.time),
        );
        return {
          time: new Date(start).toISOString(),
          open: ordered[0].open,
          high: Math.max(...ordered.map((c) => c.high)),
          low: Math.min(...ordered.map((c) => c.low)),
          close: ordered[ordered.length - 1].close,
        };
      });
  }
}
