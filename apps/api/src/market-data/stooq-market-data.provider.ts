import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type {
  ChartTimeframe,
  MarketCandle,
  MarketDataStatus,
  MarketInstrument,
  MarketQuote,
} from "@veytrix/shared";
import { BiquoteMarketDataProvider } from "./biquote-market-data.provider";
import type { MarketDataProvider } from "./market-data-provider";

const STOOQ_BASE = "https://stooq.com/q/d/l/";
const HISTORY_CACHE_MS = 10 * 60_000;

function round(value: number, digits: number): number {
  const factor = 10 ** Math.max(0, Math.min(10, digits));
  return Math.round(value * factor) / factor;
}

function stooqInterval(timeframe: ChartTimeframe): string | null {
  if (timeframe === "D1") return "d";
  if (timeframe === "W1") return "w";
  return null;
}

function stooqSymbols(symbol: string): string[] {
  const s = symbol.trim().toLowerCase();
  const variants = [s];
  if (!s.includes(".")) variants.push(`${s}.us`);
  return variants;
}

@Injectable()
export class StooqMarketDataProvider implements MarketDataProvider {
  private readonly logger = new Logger(StooqMarketDataProvider.name);
  private readonly apiKey = process.env.STOOQ_API_KEY?.trim() || "";
  private readonly historyCache = new Map<string, { at: number; candles: MarketCandle[] }>();

  constructor(
    @Optional()
    @Inject(BiquoteMarketDataProvider)
    private readonly biquote?: BiquoteMarketDataProvider,
  ) {}

  async getStatus(): Promise<MarketDataStatus> {
    if (this.biquote) return this.biquote.getStatus();
    return {
      state: "unconfigured",
      provider: null,
      message: "No market-data provider is configured.",
    };
  }

  async getInstruments(): Promise<readonly MarketInstrument[]> {
    if (this.biquote) return this.biquote.getInstruments();
    return [];
  }

  async getQuotes(): Promise<readonly MarketQuote[]> {
    if (this.biquote) return this.biquote.getQuotes();
    throw new Error("No quote provider configured.");
  }

  async getHistory(
    instrument: string,
    timeframe: ChartTimeframe,
  ): Promise<readonly MarketCandle[]> {
    const interval = stooqInterval(timeframe);
    const symbol = instrument.trim().toUpperCase();

    if (!interval || !this.apiKey) {
      // Fall back to Biquote when Stooq is not configured or timeframe unsupported.
      if (this.biquote) return this.biquote.getHistory(instrument, timeframe);
      return [];
    }

    const cacheKey = `${symbol}:${interval}`;
    const cached = this.historyCache.get(cacheKey);
    if (cached && Date.now() - cached.at < HISTORY_CACHE_MS) return cached.candles;

    // Resolve price precision from Biquote's instrument catalogue when possible.
    let precision = 5;
    if (this.biquote) {
      try {
        const instruments = await this.biquote.getInstruments();
        const found = instruments.find((item) => item.symbol === symbol);
        if (found?.pricePrecision !== undefined) precision = found.pricePrecision;
      } catch {
        // ignore
      }
    }

    for (const candidate of stooqSymbols(symbol)) {
      const url = new URL(STOOQ_BASE);
      url.searchParams.set("s", candidate);
      url.searchParams.set("i", interval);
      url.searchParams.set("apikey", this.apiKey);

      try {
        const response = await fetch(url.toString(), {
          signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) continue;
        const text = await response.text();
        if (text.trim().startsWith("<")) continue; // HTML / browser check

        const candles = this.parseCsv(text, precision);
        if (candles.length) {
          this.historyCache.set(cacheKey, { at: Date.now(), candles });
          return candles;
        }
      } catch (error) {
        this.logger.warn(
          `Stooq history failed for ${candidate} ${timeframe}: ${error instanceof Error ? error.message : "request failed"}`,
        );
      }
    }

    // Fall back to Biquote if Stooq returned nothing.
    if (this.biquote) return this.biquote.getHistory(instrument, timeframe);
    return [];
  }

  private parseCsv(text: string, precision: number): MarketCandle[] {
    const lines = text.trim().split(/\r?\n/);
    if (lines.length < 2) return [];
    const header = lines[0].toLowerCase();
    if (!header.includes("date") || !header.includes("close")) return [];

    const columns = header.split(",");
    const idx = (name: string) => columns.findIndex((c) => c.trim() === name);
    const dateIdx = idx("date");
    const openIdx = idx("open");
    const highIdx = idx("high");
    const lowIdx = idx("low");
    const closeIdx = idx("close");
    const volumeIdx = idx("volume");

    const candles: MarketCandle[] = [];
    for (let i = 1; i < lines.length; i++) {
      const row = lines[i].split(",");
      if (row.length < 5) continue;
      const date = row[dateIdx]?.trim();
      const open = Number(row[openIdx]);
      const high = Number(row[highIdx]);
      const low = Number(row[lowIdx]);
      const close = Number(row[closeIdx]);
      const volume = volumeIdx >= 0 ? Number(row[volumeIdx]) : Number.NaN;
      if (!date || ![open, high, low, close].every(Number.isFinite)) continue;
      if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) continue;

      const time = new Date(`${date}T00:00:00Z`);
      if (!Number.isFinite(time.getTime())) continue;

      candles.push({
        time: time.toISOString(),
        open: round(open, precision),
        high: round(high, precision),
        low: round(low, precision),
        close: round(close, precision),
        ...(Number.isFinite(volume) && volume > 0 ? { volume } : {}),
      });
    }

    // Stooq returns oldest-first already; ensure sorted.
    candles.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    return candles;
  }
}