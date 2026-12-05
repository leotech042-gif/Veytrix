import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import type {
  ChartTimeframe,
  MarketCandle,
  MarketDataStatus,
  MarketInstrument,
  MarketQuote,
} from "@veytrix/shared";
import type { MarketDataProvider } from "./market-data-provider";

type SymbolDef = {
  ticker: string;
  display: string;
  name: string;
  category: "forex" | "metals" | "crypto";
  precision: number;
};

@Injectable()
export class TiingoMarketDataProvider implements MarketDataProvider {
  private readonly logger = new Logger(TiingoMarketDataProvider.name);
  private readonly apiKey = process.env.TIINGO_API_KEY?.trim();
  private readonly baseUrl = "https://api.tiingo.com";
  private readonly quoteCacheDurationMs = 5 * 60_000;
  private cachedQuotes: MarketQuote[] = [];
  private quotesFetchedAt = 0;
  private lastConnectionIssue: string | null = null;
  private statusCheckedAt = 0;
  private statusCache: import("@veytrix/shared").MarketDataStatus | null = null;

  /** Simple in-memory history cache to protect free-tier limits */
  private readonly historyCache = new Map<
    string,
    { at: number; candles: MarketCandle[] }
  >();
  private readonly historyCacheMs = 15 * 60_000; // 15 minutes

  private readonly symbols: SymbolDef[] = [
    // Forex Majors
    {
      ticker: "eurusd",
      display: "EURUSD",
      name: "Euro / US Dollar",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "gbpusd",
      display: "GBPUSD",
      name: "British Pound / US Dollar",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "usdjpy",
      display: "USDJPY",
      name: "US Dollar / Japanese Yen",
      category: "forex",
      precision: 3,
    },
    {
      ticker: "usdchf",
      display: "USDCHF",
      name: "US Dollar / Swiss Franc",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "audusd",
      display: "AUDUSD",
      name: "Australian Dollar / US Dollar",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "usdcad",
      display: "USDCAD",
      name: "US Dollar / Canadian Dollar",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "nzdusd",
      display: "NZDUSD",
      name: "New Zealand Dollar / US Dollar",
      category: "forex",
      precision: 5,
    },

    // Forex Crosses
    {
      ticker: "eurgbp",
      display: "EURGBP",
      name: "Euro / British Pound",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "eurjpy",
      display: "EURJPY",
      name: "Euro / Japanese Yen",
      category: "forex",
      precision: 3,
    },
    {
      ticker: "gbpjpy",
      display: "GBPJPY",
      name: "British Pound / Japanese Yen",
      category: "forex",
      precision: 3,
    },
    {
      ticker: "eurchf",
      display: "EURCHF",
      name: "Euro / Swiss Franc",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "audjpy",
      display: "AUDJPY",
      name: "Australian Dollar / Japanese Yen",
      category: "forex",
      precision: 3,
    },
    {
      ticker: "cadjpy",
      display: "CADJPY",
      name: "Canadian Dollar / Japanese Yen",
      category: "forex",
      precision: 3,
    },
    {
      ticker: "chfjpy",
      display: "CHFJPY",
      name: "Swiss Franc / Japanese Yen",
      category: "forex",
      precision: 3,
    },
    {
      ticker: "euraud",
      display: "EURAUD",
      name: "Euro / Australian Dollar",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "eurcad",
      display: "EURCAD",
      name: "Euro / Canadian Dollar",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "gbpaud",
      display: "GBPAUD",
      name: "British Pound / Australian Dollar",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "gbpcad",
      display: "GBPCAD",
      name: "British Pound / Canadian Dollar",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "audcad",
      display: "AUDCAD",
      name: "Australian Dollar / Canadian Dollar",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "audnzd",
      display: "AUDNZD",
      name: "Australian Dollar / New Zealand Dollar",
      category: "forex",
      precision: 5,
    },
    {
      ticker: "nzdjpy",
      display: "NZDJPY",
      name: "New Zealand Dollar / Japanese Yen",
      category: "forex",
      precision: 3,
    },

    // Metals
    {
      ticker: "xauusd",
      display: "XAUUSD",
      name: "Gold / US Dollar",
      category: "metals",
      precision: 2,
    },
    {
      ticker: "xagusd",
      display: "XAGUSD",
      name: "Silver / US Dollar",
      category: "metals",
      precision: 3,
    },

    // Crypto spot pairs (Tiingo consolidated crypto prices)
    {
      ticker: "btcusd",
      display: "BTCUSD",
      name: "Bitcoin / US Dollar",
      category: "crypto",
      precision: 2,
    },
    {
      ticker: "ethusd",
      display: "ETHUSD",
      name: "Ethereum / US Dollar",
      category: "crypto",
      precision: 2,
    },
    {
      ticker: "solusd",
      display: "SOLUSD",
      name: "Solana / US Dollar",
      category: "crypto",
      precision: 3,
    },
    {
      ticker: "xrpusd",
      display: "XRPUSD",
      name: "XRP / US Dollar",
      category: "crypto",
      precision: 4,
    },
    {
      ticker: "ltcusd",
      display: "LTCUSD",
      name: "Litecoin / US Dollar",
      category: "crypto",
      precision: 2,
    },
  ];

  async getStatus(): Promise<MarketDataStatus> {
    if (!this.apiKey) {
      return {
        state: "unconfigured",
        provider: null,
        message: "TIINGO_API_KEY is missing from apps/api/.env. Restart the API after adding it.",
      };
    }

    if (this.statusCache && Date.now() - this.statusCheckedAt < 30_000) {
      return this.statusCache;
    }

    try {
      const response = await fetch("https://api.tiingo.com/api/test", {
        headers: { Authorization: `Token ${this.apiKey}` },
        signal: AbortSignal.timeout(8_000),
      });

      if (!response.ok) {
        const message =
          response.status === 401
            ? "Tiingo rejected the API key (HTTP 401). Check that the replacement key is correct."
            : response.status === 403
              ? "Tiingo authenticated the request but denied access (HTTP 403). Check your plan and FX/Crypto product permissions."
              : `Tiingo API verification failed (HTTP ${response.status}).`;
        this.lastConnectionIssue = message;
        this.statusCache = { state: "disconnected", provider: "Tiingo", message };
        this.statusCheckedAt = Date.now();
        return this.statusCache;
      }

      this.statusCache = this.lastConnectionIssue
        ? {
            state: "disconnected",
            provider: "Tiingo",
            message: this.lastConnectionIssue,
          }
        : {
            state: "connected",
            provider: "Tiingo",
            message: "Tiingo API key verified. Market-feed access is checked separately when quotes are requested.",
            updatedAt: new Date().toISOString(),
            delayed: false,
          };
      this.statusCheckedAt = Date.now();
      return this.statusCache;
    } catch (error) {
      const message = error instanceof Error && error.name === "TimeoutError"
        ? "Tiingo API verification timed out. Check your internet connection and try again."
        : "Could not reach Tiingo to verify the API key. Check the API server's internet connection.";
      this.lastConnectionIssue = message;
      this.statusCache = { state: "disconnected", provider: "Tiingo", message };
      this.statusCheckedAt = Date.now();
      return this.statusCache;
    }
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
    if (!this.apiKey) return [];

    if (
      this.cachedQuotes.length > 0 &&
      Date.now() - this.quotesFetchedAt < this.quoteCacheDurationMs
    ) {
      return this.cachedQuotes;
    }

    const quotes: MarketQuote[] = [];
    let endpointFailures = 0;
    const fxSymbols = this.symbols.filter((symbol) => symbol.category !== "crypto");
    const cryptoSymbols = this.symbols.filter((symbol) => symbol.category === "crypto");

    if (fxSymbols.length > 0) {
      const params = new URLSearchParams({
        tickers: fxSymbols.map((symbol) => symbol.ticker).join(","),
        token: this.apiKey,
      });
      try {
        const response = await fetch(`${this.baseUrl}/tiingo/fx/top?${params.toString()}`);
        if (!response.ok) {
          this.lastConnectionIssue = response.status === 401
            ? "Tiingo FX rejected the API key (HTTP 401)."
            : response.status === 403
              ? "Tiingo FX access is forbidden (HTTP 403). Confirm FX API access is enabled on the Tiingo account."
              : `Tiingo FX quotes failed (HTTP ${response.status}).`;
          endpointFailures += 1;
          this.statusCache = null;
          this.logger.warn(`Tiingo FX quotes HTTP ${response.status}`);
        } else {
          const payload: unknown = await response.json();
          if (Array.isArray(payload)) {
            for (const value of payload) {
              if (typeof value !== "object" || value === null) continue;
              const item = value as Record<string, unknown>;
              const ticker = typeof item.ticker === "string" ? item.ticker.toLowerCase() : "";
              const symbolInfo = fxSymbols.find((symbol) => symbol.ticker === ticker);
              if (!symbolInfo) continue;

              const mid = Number(item.midPrice ?? item.lastPrice);
              if (!Number.isFinite(mid) || mid <= 0) continue;
              const bidValue = item.bidPrice == null ? undefined : Number(item.bidPrice);
              const askValue = item.askPrice == null ? undefined : Number(item.askPrice);
              const bid = bidValue !== undefined && Number.isFinite(bidValue) && bidValue > 0 ? bidValue : undefined;
              const ask = askValue !== undefined && Number.isFinite(askValue) && askValue > 0 ? askValue : undefined;
              if (bid !== undefined && ask !== undefined && bid > ask) continue;

              quotes.push({
                instrument: symbolInfo.display,
                asOf: typeof item.quoteTimestamp === "string" ? item.quoteTimestamp : new Date().toISOString(),
                last: +mid.toFixed(symbolInfo.precision),
                ...(bid !== undefined ? { bid: +bid.toFixed(symbolInfo.precision) } : {}),
                ...(ask !== undefined ? { ask: +ask.toFixed(symbolInfo.precision) } : {}),
                ...(bid !== undefined && ask !== undefined ? { spread: +(ask - bid).toFixed(symbolInfo.precision) } : {}),
                delayed: false,
              });
            }
          }
        }
      } catch (error) {
        this.lastConnectionIssue = "Tiingo FX feed could not be reached from the API server.";
        this.statusCache = null;
        endpointFailures += 1;
        this.logger.warn("Tiingo FX quote request failed.", error instanceof Error ? error.message : error);
      }
    }

    if (cryptoSymbols.length > 0) {
      const params = new URLSearchParams({
        tickers: cryptoSymbols.map((symbol) => symbol.ticker).join(","),
        token: this.apiKey,
      });
      try {
        // The supported crypto prices endpoint is used for last prices.
        // Tiingo explicitly deprecates its crypto top-of-book endpoint.
        const response = await fetch(`${this.baseUrl}/tiingo/crypto/prices?${params.toString()}`);
        if (!response.ok) {
          this.lastConnectionIssue = response.status === 401
            ? "Tiingo Crypto rejected the API key (HTTP 401)."
            : response.status === 403
              ? "Tiingo Crypto access is forbidden (HTTP 403). Confirm Crypto API access is enabled on the Tiingo account."
              : `Tiingo Crypto prices failed (HTTP ${response.status}).`;
          endpointFailures += 1;
          this.statusCache = null;
          this.logger.warn(`Tiingo crypto prices HTTP ${response.status}`);
        } else {
          const payload: unknown = await response.json();
          if (Array.isArray(payload)) {
            for (const value of payload) {
              if (typeof value !== "object" || value === null) continue;
              const item = value as Record<string, unknown>;
              const ticker = typeof item.ticker === "string" ? item.ticker.toLowerCase() : "";
              const symbolInfo = cryptoSymbols.find((symbol) => symbol.ticker === ticker);
              if (!symbolInfo) continue;

              const priceData = item.priceData;
              const rows = Array.isArray(priceData) ? priceData : priceData && typeof priceData === "object" ? [priceData] : [];
              const latest = rows
                .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
                .sort((a, b) => Date.parse(String(b.date ?? "")) - Date.parse(String(a.date ?? "")))[0];
              const close = Number(latest?.close);
              if (!Number.isFinite(close) || close <= 0) continue;

              quotes.push({
                instrument: symbolInfo.display,
                asOf: typeof latest?.date === "string" ? latest.date : new Date().toISOString(),
                last: +close.toFixed(symbolInfo.precision),
                delayed: false,
              });
            }
          }
        }
      } catch (error) {
        this.lastConnectionIssue = "Tiingo Crypto feed could not be reached from the API server.";
        this.statusCache = null;
        endpointFailures += 1;
        this.logger.warn("Tiingo crypto price request failed.", error instanceof Error ? error.message : error);
      }
    }

    // Keep previously valid instruments visible when one Tiingo product endpoint
    // is temporarily unavailable, but mark those carried-forward values delayed.
    const freshSymbols = new Set(quotes.map((quote) => quote.instrument.toUpperCase()));
    for (const cached of this.cachedQuotes) {
      if (!freshSymbols.has(cached.instrument.toUpperCase())) {
        quotes.push({ ...cached, delayed: true });
      }
    }

    if (quotes.length === 0) {
      return this.useCachedQuotesOrThrow(this.lastConnectionIssue ?? "Tiingo returned no current FX or crypto prices. Check product access and market hours.");
    }

    if (endpointFailures === 0) this.lastConnectionIssue = null;
    this.cachedQuotes = quotes;
    this.quotesFetchedAt = Date.now();
    return quotes;
  }

  private useCachedQuotesOrThrow(
    message: string,
    status?: number,
  ): readonly MarketQuote[] {
    if (this.cachedQuotes.length > 0) {
      this.logger.warn(
        `${message} Returning cached provider quotes as delayed.`,
      );
      return this.cachedQuotes.map((quote) => ({ ...quote, delayed: true }));
    }

    this.logger.warn(message);
    throw new ServiceUnavailableException({
      code: "MARKET_DATA_QUOTES_UNAVAILABLE",
      message,
      ...(status === 429 && { retryable: true }),
    });
  }

  /**
   * Real Tiingo FX history → MarketCandle[]
   * https://api.tiingo.com/tiingo/fx/{ticker}/prices
   */
  async getHistory(
    instrument: string,
    timeframe: ChartTimeframe,
  ): Promise<readonly MarketCandle[]> {
    if (!this.apiKey) return [];

    const symbolInfo = this.symbols.find(
      (s) => s.display === instrument || s.ticker === instrument.toLowerCase(),
    );
    if (!symbolInfo) return [];

    const cacheKey = `${symbolInfo.ticker}:${timeframe}`;
    const cached = this.historyCache.get(cacheKey);
    if (cached && Date.now() - cached.at < this.historyCacheMs) {
      return cached.candles;
    }

    const { resampleFreq, startDate } = this.historyParams(timeframe);
    const endDate = new Date().toISOString().slice(0, 10);

    const historyPath =
      symbolInfo.category === "crypto"
        ? `${this.baseUrl}/tiingo/crypto/prices`
        : `${this.baseUrl}/tiingo/fx/${symbolInfo.ticker}/prices`;
    const historyParams = new URLSearchParams({
      startDate,
      endDate,
      resampleFreq,
      token: this.apiKey,
      ...(symbolInfo.category === "crypto" ? { tickers: symbolInfo.ticker } : {}),
    });
    const url = `${historyPath}?${historyParams.toString()}`;

    try {
      const res = await fetch(url);
      if (!res.ok) {
        this.lastConnectionIssue = res.status === 401
          ? "Tiingo rejected the API key while requesting historical prices (HTTP 401)."
          : res.status === 403
            ? "Tiingo denied history access for " + symbolInfo.display + " (HTTP 403). Check product permissions."
            : "Tiingo history request failed (HTTP " + res.status + ").";
        this.statusCache = null;
        this.logger.warn(
          `Tiingo history ${symbolInfo.ticker} ${timeframe} HTTP ${res.status}`,
        );
        return cached?.candles ?? [];
      }

      const data: unknown = await res.json();
      if (!Array.isArray(data)) return cached?.candles ?? [];

      const rows: unknown[] =
        symbolInfo.category === "crypto"
          ? data.flatMap((item) => {
              if (typeof item !== "object" || item === null) return [];
              const priceData = (item as Record<string, unknown>).priceData;
              return Array.isArray(priceData) ? priceData : priceData && typeof priceData === "object" ? [priceData] : [];
            })
          : data;
      const candles: MarketCandle[] = [];

      for (const row of rows) {
        if (typeof row !== "object" || row === null) continue;
        const r = row as Record<string, unknown>;

        const open = Number(r.open);
        const high = Number(r.high);
        const low = Number(r.low);
        const close = Number(r.close);
        const dateRaw = r.date ?? r.timestamp;

        if (
          !Number.isFinite(open) ||
          !Number.isFinite(high) ||
          !Number.isFinite(low) ||
          !Number.isFinite(close) ||
          typeof dateRaw !== "string"
        ) {
          continue;
        }

        candles.push({
          time: dateRaw,
          open,
          high,
          low,
          close,
          ...(typeof r.volume === "number" && Number.isFinite(r.volume)
            ? { volume: r.volume }
            : {}),
        });
      }

      // Tiingo sometimes returns oldest→newest; ensure ascending
      candles.sort(
        (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime(),
      );

      this.historyCache.set(cacheKey, { at: Date.now(), candles });
      return candles;
    } catch (err) {
      this.lastConnectionIssue = "Tiingo could not be reached while requesting historical prices.";
      this.statusCache = null;
      this.logger.warn(
        `Tiingo history failed for ${symbolInfo.ticker} ${timeframe}`,
        err instanceof Error ? err.message : err,
      );
      return cached?.candles ?? [];
    }
  }

  /** Map chart TF → Tiingo resampleFreq + lookback start */
  private historyParams(timeframe: ChartTimeframe): {
    resampleFreq: string;
    startDate: string;
  } {
    const daysBack = (n: number) => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() - n);
      return d.toISOString().slice(0, 10);
    };

    switch (timeframe) {
      case "M1":
        return { resampleFreq: "1min", startDate: daysBack(2) };
      case "M3":
        return { resampleFreq: "3min", startDate: daysBack(4) };
      case "M5":
        return { resampleFreq: "5min", startDate: daysBack(5) };
      case "M15":
        return { resampleFreq: "15min", startDate: daysBack(10) };
      case "M30":
        return { resampleFreq: "30min", startDate: daysBack(14) };
      case "H1":
        return { resampleFreq: "1hour", startDate: daysBack(30) };
      case "H4":
        return { resampleFreq: "4hour", startDate: daysBack(60) };
      case "D1":
        // Daily bars for bias / % change
        return { resampleFreq: "1day", startDate: daysBack(120) };
      case "W1":
        return { resampleFreq: "1day", startDate: daysBack(400) };
      default:
        return { resampleFreq: "1hour", startDate: daysBack(30) };
    }
  }
}
