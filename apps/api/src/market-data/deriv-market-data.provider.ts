import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import type {
  ChartTimeframe,
  MarketCandle,
  MarketDataStatus,
  MarketCategory,
  MarketInstrument,
  MarketQuote,
} from "@veytrix/shared";
import type { MarketDataProvider } from "./market-data-provider";

type SymbolDef = {
  deriv: string;
  display: string;
  name: string;
  category: MarketCategory;
  precision: number;
};

const DEFAULT_APP_ID = "1089";

@Injectable()
export class DerivMarketDataProvider implements MarketDataProvider {
  private readonly logger = new Logger(DerivMarketDataProvider.name);
  private readonly appId =
    process.env.DERIV_APP_ID?.trim() || DEFAULT_APP_ID;
  private readonly wsUrl = `wss://ws.derivws.com/websockets/v3?app_id=${this.appId}`;

  private readonly quoteCacheDurationMs = 30_000;
  private cachedQuotes: MarketQuote[] = [];
  private quotesFetchedAt = 0;
  private lastSuccessfulAt = 0;
  private symbolsLoadedAt = 0;
  private symbolsLoad?: Promise<void>;

  private readonly historyCache = new Map<
    string,
    { at: number; candles: MarketCandle[] }
  >();
  private readonly historyCacheMs = 30_000;

  private symbols: SymbolDef[] = [
    { deriv: "frxEURUSD", display: "EURUSD", name: "Euro / US Dollar", category: "forex", precision: 5 },
    { deriv: "frxGBPUSD", display: "GBPUSD", name: "British Pound / US Dollar", category: "forex", precision: 5 },
    { deriv: "frxUSDJPY", display: "USDJPY", name: "US Dollar / Japanese Yen", category: "forex", precision: 3 },
    { deriv: "frxUSDCHF", display: "USDCHF", name: "US Dollar / Swiss Franc", category: "forex", precision: 5 },
    { deriv: "frxAUDUSD", display: "AUDUSD", name: "Australian Dollar / US Dollar", category: "forex", precision: 5 },
    { deriv: "frxUSDCAD", display: "USDCAD", name: "US Dollar / Canadian Dollar", category: "forex", precision: 5 },
    { deriv: "frxNZDUSD", display: "NZDUSD", name: "New Zealand Dollar / US Dollar", category: "forex", precision: 5 },
    { deriv: "frxEURGBP", display: "EURGBP", name: "Euro / British Pound", category: "forex", precision: 5 },
    { deriv: "frxEURJPY", display: "EURJPY", name: "Euro / Japanese Yen", category: "forex", precision: 3 },
    { deriv: "frxGBPJPY", display: "GBPJPY", name: "British Pound / Japanese Yen", category: "forex", precision: 3 },
    { deriv: "frxAUDJPY", display: "AUDJPY", name: "Australian Dollar / Japanese Yen", category: "forex", precision: 3 },
    { deriv: "frxEURAUD", display: "EURAUD", name: "Euro / Australian Dollar", category: "forex", precision: 5 },
    { deriv: "frxGBPAUD", display: "GBPAUD", name: "British Pound / Australian Dollar", category: "forex", precision: 5 },
    { deriv: "frxXAUUSD", display: "XAUUSD", name: "Gold / US Dollar", category: "metals", precision: 2 },
    { deriv: "frxXAGUSD", display: "XAGUSD", name: "Silver / US Dollar", category: "metals", precision: 3 },
  ];

  async getStatus(): Promise<MarketDataStatus> {
    // The UI checks status before requesting instruments and quotes. Probe the
    // provider here so the first status check can establish a real connection
    // instead of permanently blocking the first market-data request.
    let quotes: readonly MarketQuote[] = [];
    try {
      quotes = await this.getQuotes();
    } catch {
      // The disconnected status below reports the actual failed connection.
    }

    const fresh =
      this.lastSuccessfulAt > 0 &&
      Date.now() - this.lastSuccessfulAt < 120_000;
    if (!fresh || quotes.length === 0) {
      return {
        state: "disconnected",
        provider: "Deriv",
        message:
          this.lastSuccessfulAt === 0
            ? "Deriv has not returned a verified market quote yet."
            : "Deriv data is stale. Waiting for a fresh market-data response.",
      };
    }
    const delayed = quotes.every((quote) => quote.delayed === true);
    return {
      state: "connected",
      provider: "Deriv",
      message: delayed
        ? "Deriv is temporarily returning cached quotes."
        : "Market data verified from Deriv.",
      updatedAt: new Date(this.lastSuccessfulAt).toISOString(),
      delayed,
    };
  }

  async getInstruments(): Promise<readonly MarketInstrument[]> {
    await this.ensureSymbols();
    return this.symbols.map((s) => ({
      symbol: s.display,
      displayName: s.name,
      category: s.category,
      pricePrecision: s.precision,
      ...(s.category === "forex" || s.category === "metals" || s.category === "crypto"
        ? {
            baseCurrency: s.display.slice(0, 3),
            quoteCurrency: s.display.slice(3),
          }
        : {}),
    }));
  }

  async getQuotes(): Promise<readonly MarketQuote[]> {
    await this.ensureSymbols();
    if (
      this.cachedQuotes.length > 0 &&
      Date.now() - this.quotesFetchedAt < this.quoteCacheDurationMs
    ) {
      return this.cachedQuotes;
    }

    try {
      const quotes = await this.fetchQuotesBatch();
      if (quotes.length > 0) {
        this.cachedQuotes = quotes;
        this.quotesFetchedAt = Date.now();
        this.lastSuccessfulAt = this.quotesFetchedAt;
      }
      return quotes.length > 0 ? quotes : this.cachedQuotes;
    } catch (err) {
      this.logger.warn(
        `Deriv quotes failed: ${err instanceof Error ? err.message : err}`,
      );
      if (this.cachedQuotes.length > 0) {
        return this.cachedQuotes.map((q) => ({ ...q, delayed: true }));
      }
      throw new ServiceUnavailableException(
        "Deriv market data is temporarily unavailable.",
      );
    }
  }

  async getHistory(
    instrument: string,
    timeframe: ChartTimeframe,
  ): Promise<readonly MarketCandle[]> {
    await this.ensureSymbols();
    const def = this.symbols.find(
      (s) => s.display === instrument.toUpperCase(),
    );
    if (!def) return [];

    const key = `${def.display}:${timeframe}`;
    const cached = this.historyCache.get(key);
    if (cached && Date.now() - cached.at < this.historyCacheMs) {
      return cached.candles;
    }

    const granularity = this.toGranularity(timeframe);
    const count = timeframe === "D1" || timeframe === "W1" ? 200 : 300;

    try {
      const candles = await this.requestCandles(def.deriv, granularity, count);
      const fetchedAt = Date.now();
      this.historyCache.set(key, { at: fetchedAt, candles });
      if (candles.length > 0) this.lastSuccessfulAt = fetchedAt;
      return candles;
    } catch (err) {
      this.logger.warn(
        `Deriv history ${instrument} failed: ${
          err instanceof Error ? err.message : err
        }`,
      );
      return cached?.candles ?? [];
    }
  }

  private async ensureSymbols(): Promise<void> {
    if (this.symbolsLoadedAt && Date.now() - this.symbolsLoadedAt < 6 * 60 * 60_000) return;
    if (this.symbolsLoad) return this.symbolsLoad;
    this.symbolsLoad = this.fetchActiveSymbols()
      .then((discovered) => {
        if (discovered.length > 0) {
          // Keep the Veytrix catalogue bounded so quote refreshes stay within
          // Deriv's public API rate limits. The full discovery is not fabricated.
          const preferredOrder = new Map(this.symbols.map((item, index) => [item.deriv, index]));
          discovered.sort((a, b) =>
            (preferredOrder.get(a.deriv) ?? Number.MAX_SAFE_INTEGER) -
            (preferredOrder.get(b.deriv) ?? Number.MAX_SAFE_INTEGER),
          );
          this.symbols = discovered.slice(0, 50);
        }
        this.symbolsLoadedAt = Date.now();
      })
      .catch((error: unknown) => {
        this.logger.warn(`Deriv active-symbol discovery failed; retaining verified fallback catalogue: ${error instanceof Error ? error.message : error}`);
        this.symbolsLoadedAt = Date.now();
      })
      .finally(() => { this.symbolsLoad = undefined; });
    return this.symbolsLoad;
  }

  private fetchActiveSymbols(): Promise<SymbolDef[]> {
    return new Promise((resolve, reject) => {
      const WebSocketCtor = this.getWebSocket();
      if (!WebSocketCtor) { reject(new Error("WebSocket not available")); return; }
      const ws = new WebSocketCtor(this.wsUrl);
      let settled = false;
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Deriv active-symbol discovery timeout"));
      }, 10_000);
      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws.close(); } catch { /* ignore */ }
      };
      ws.onopen = () => ws.send(JSON.stringify({ active_symbols: "brief", product_type: "basic" }));
      ws.onmessage = (event: { data: unknown }) => {
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          if (msg.error) {
            cleanup();
            reject(new Error(String((msg.error as { message?: string }).message ?? "Deriv symbol discovery error")));
            return;
          }
          if (!Array.isArray(msg.active_symbols)) return;
          const mapped = (msg.active_symbols as Array<Record<string, unknown>>).flatMap((item) => {
            const code = String(item.symbol ?? "").trim();
            const market = String(item.market ?? "").toLowerCase();
            const displayName = String(item.display_name ?? code).trim();
            if (!code) return [];
            let category: MarketCategory;
            let display = code;
            if (market.includes("forex") || code.startsWith("frx")) {
              display = code.startsWith("frx") ? code.slice(3) : displayName.replace(/[^A-Za-z]/g, "");
              if (!/^[A-Z]{6}$/.test(display.toUpperCase())) return [];
              display = display.toUpperCase();
              category = display.startsWith("XAU") || display.startsWith("XAG") ? "metals" : "forex";
            } else if (market.includes("synthetic") || /^(R_|1HZ|JD)/.test(code)) {
              category = "synthetic";
            } else if (market.includes("crypto")) {
              category = "crypto";
              display = code.replace(/^cry/i, "");
            } else if (market.includes("index")) {
              category = "indices";
            } else if (market.includes("commodit") || market.includes("oil") || market.includes("energy")) {
              category = /oil|energy/i.test(market + " " + displayName) ? "energy" : "metals";
            } else {
              return [];
            }
            const pip = String(item.pip ?? "");
            const precision = pip.includes(".") ? pip.split(".")[1].length : 2;
            return [{
              deriv: code,
              display,
              name: displayName,
              category,
              precision: Math.max(0, Math.min(8, precision)),
            }];
          });
          const unique = new Map<string, SymbolDef>();
          for (const item of mapped) unique.set(item.display, item);
          cleanup();
          resolve([...unique.values()]);
        } catch (error) {
          cleanup();
          reject(error);
        }
      };
      ws.onerror = () => {
        cleanup();
        reject(new Error("Deriv active-symbol WebSocket error"));
      };
    });
  }

  private toGranularity(tf: ChartTimeframe): number {
    switch (tf) {
      case "M1": return 60;
      case "M3": return 180;
      case "M5": return 300;
      case "M15": return 900;
      case "M30": return 1800;
      case "H1": return 3600;
      case "H4": return 14400;
      case "D1": return 86400;
      case "W1": return 604800;
      default: return 3600;
    }
  }

  private fetchQuotesBatch(): Promise<MarketQuote[]> {
    return new Promise((resolve, reject) => {
      const WebSocketCtor = this.getWebSocket();
      if (!WebSocketCtor) {
        reject(new Error("WebSocket not available"));
        return;
      }

      const ws = new WebSocketCtor(this.wsUrl);
      const results = new Map<string, MarketQuote>();
      let pending = this.symbols.length;
      let settled = false;
      const timer = setTimeout(() => {
        cleanup();
        if (results.size > 0) resolve([...results.values()]);
        else reject(new Error("Deriv quote timeout"));
      }, 12_000);

      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws.close(); } catch { /* ignore */ }
      };

      ws.onopen = () => {
        for (const s of this.symbols) {
          ws.send(
            JSON.stringify({
              ticks_history: s.deriv,
              end: "latest",
              count: 1,
              style: "ticks",
            }),
          );
        }
      };

      ws.onmessage = (event: { data: unknown }) => {
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          if (msg.error) {
            pending -= 1;
            if (pending <= 0) {
              cleanup();
              resolve([...results.values()]);
            }
            return;
          }
          if (msg.msg_type === "history" || msg.msg_type === "tick") {
            const history = msg.history as
              | { prices?: number[]; times?: number[] }
              | undefined;
            const tick = msg.tick as
              | { bid?: number; ask?: number; quote?: number; symbol?: string }
              | undefined;
            const echo = msg.echo_req as { ticks_history?: string } | undefined;
            const derivSym =
              tick?.symbol ??
              echo?.ticks_history ??
              (typeof msg.ticks_history === "string"
                ? msg.ticks_history
                : undefined);
            const def = this.symbols.find((s) => s.deriv === derivSym);
            if (def) {
              let last: number | undefined;
              if (history?.prices?.length) {
                last = history.prices[history.prices.length - 1];
              } else if (tick?.quote != null) {
                last = Number(tick.quote);
              } else if (tick?.bid != null && tick?.ask != null) {
                last = (Number(tick.bid) + Number(tick.ask)) / 2;
              }
              if (last != null && Number.isFinite(last)) {
                const tickEpoch = history?.times?.[history.times.length - 1];
                const asOf =
                  tickEpoch != null && Number.isFinite(Number(tickEpoch))
                    ? new Date(Number(tickEpoch) * 1000).toISOString()
                    : new Date().toISOString();
                const hasBidAsk = tick?.bid != null && tick?.ask != null;
                results.set(def.display, {
                  instrument: def.display,
                  asOf,
                  last,
                  ...(hasBidAsk
                    ? {
                        bid: Number(tick!.bid),
                        ask: Number(tick!.ask),
                        spread: Number(
                          (Number(tick!.ask) - Number(tick!.bid)).toFixed(
                            def.precision + 1,
                          ),
                        ),
                      }
                    : {}),
                  delayed: false,
                });
              }
            }
            pending -= 1;
            if (pending <= 0) {
              cleanup();
              resolve([...results.values()]);
            }
          }
        } catch {
          /* ignore */
        }
      };

      ws.onerror = () => {
        cleanup();
        if (results.size > 0) resolve([...results.values()]);
        else reject(new Error("Deriv WebSocket error"));
      };
    });
  }

  private requestCandles(
    derivSymbol: string,
    granularity: number,
    count: number,
  ): Promise<MarketCandle[]> {
    return new Promise((resolve, reject) => {
      const WebSocketCtor = this.getWebSocket();
      if (!WebSocketCtor) {
        reject(new Error("WebSocket not available"));
        return;
      }

      const ws = new WebSocketCtor(this.wsUrl);
      let settled = false;
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Deriv history timeout"));
      }, 15_000);

      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws.close(); } catch { /* ignore */ }
      };

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            ticks_history: derivSymbol,
            end: "latest",
            count,
            granularity,
            style: "candles",
            adjust_start_time: 1,
          }),
        );
      };

      ws.onmessage = (event: { data: unknown }) => {
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          if (msg.error) {
            cleanup();
            reject(
              new Error(
                String((msg.error as { message?: string }).message ?? "Deriv error"),
              ),
            );
            return;
          }
          if (msg.msg_type === "candles" || msg.candles) {
            const raw = (msg.candles as Array<Record<string, unknown>>) ?? [];
            const candles: MarketCandle[] = raw
              .map((c) => {
                const epoch = Number(c.epoch);
                return {
                  time: new Date(epoch * 1000).toISOString(),
                  open: Number(c.open),
                  high: Number(c.high),
                  low: Number(c.low),
                  close: Number(c.close),
                };
              })
              .filter(
                (c) =>
                  Number.isFinite(c.open) &&
                  Number.isFinite(c.high) &&
                  Number.isFinite(c.low) &&
                  Number.isFinite(c.close),
              );
            cleanup();
            resolve(candles);
          }
        } catch (err) {
          cleanup();
          reject(err);
        }
      };

      ws.onerror = () => {
        cleanup();
        reject(new Error("Deriv history WebSocket error"));
      };
    });
  }

  private getWebSocket(): (typeof WebSocket) | null {
    if (typeof WebSocket !== "undefined") return WebSocket;
    const g = globalThis as unknown as { WebSocket?: typeof WebSocket };
    return g.WebSocket ?? null;
  }
}
