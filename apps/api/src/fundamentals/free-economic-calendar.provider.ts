import { Injectable, Logger } from "@nestjs/common";
import type {
  EconomicEvent,
  EconomicImpact,
  FundDirection,
  FundamentalsStatus,
} from "@veytrix/shared";
import type { FundamentalsProvider } from "./fundamentals-provider";

const FEED_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const CURRENCY_PAIRS: Record<string, string[]> = {
  USD: ["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "USDCAD", "NZDUSD", "XAUUSD"],
  EUR: ["EURUSD", "EURGBP", "EURJPY", "EURCHF", "EURAUD"],
  GBP: ["GBPUSD", "EURGBP", "GBPJPY", "GBPAUD"],
  JPY: ["USDJPY", "EURJPY", "GBPJPY", "AUDJPY"],
  AUD: ["AUDUSD", "EURAUD", "GBPAUD", "AUDJPY"],
  CAD: ["USDCAD"],
  CHF: ["USDCHF", "EURCHF"],
  NZD: ["NZDUSD"],
  CNY: ["USDCNH"],
};

type FeedEvent = {
  title?: unknown;
  country?: unknown;
  date?: unknown;
  impact?: unknown;
  forecast?: unknown;
  previous?: unknown;
  actual?: unknown;
};

@Injectable()
export class FreeEconomicCalendarProvider implements FundamentalsProvider {
  private readonly logger = new Logger(FreeEconomicCalendarProvider.name);
  private cache: { at: number; events: EconomicEvent[] } | null = null;
  private readonly cacheMs = 60 * 60_000;

  getStatus(): FundamentalsStatus {
    return {
      state: "connected",
      provider: "Forex Factory Calendar (free weekly feed)",
      message: "Weekly economic calendar. Actual release figures are not supplied by this feed and remain blank until a verified source provides them.",
      updatedAt: new Date().toISOString(),
    };
  }

  async getCalendar(from?: string, to?: string): Promise<readonly EconomicEvent[]> {
    if (!this.cache || Date.now() - this.cache.at >= this.cacheMs) {
      try {
        const response = await fetch(FEED_URL, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(12_000),
        });
        if (!response.ok) {
          this.logger.warn(`Calendar feed returned HTTP ${response.status}`);
          return this.filter(this.cache?.events ?? [], from, to);
        }
        const payload: unknown = await response.json();
        if (!Array.isArray(payload)) {
          this.logger.warn("Calendar feed returned an unexpected payload.");
          return this.filter(this.cache?.events ?? [], from, to);
        }
        const events = payload
          .map((row) => this.mapEvent(row as FeedEvent))
          .filter((event): event is EconomicEvent => event !== null)
          .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
        this.cache = { at: Date.now(), events };
      } catch (error) {
        this.logger.warn(
          "Free economic calendar could not be refreshed.",
          error instanceof Error ? error.message : String(error),
        );
        return this.filter(this.cache?.events ?? [], from, to);
      }
    }
    return this.filter(this.cache.events, from, to);
  }

  private filter(events: EconomicEvent[], from?: string, to?: string): EconomicEvent[] {
    const start = from && /^\d{4}-\d{2}-\d{2}$/.test(from)
      ? Date.parse(`${from}T00:00:00Z`) : Number.NEGATIVE_INFINITY;
    const end = to && /^\d{4}-\d{2}-\d{2}$/.test(to)
      ? Date.parse(`${to}T23:59:59.999Z`) : Number.POSITIVE_INFINITY;
    return events.filter((event) => {
      const time = Date.parse(event.time);
      return Number.isFinite(time) && time >= start && time <= end;
    });
  }

  private mapEvent(row: FeedEvent): EconomicEvent | null {
    if (typeof row.title !== "string" || typeof row.date !== "string") return null;
    const time = new Date(row.date);
    if (!Number.isFinite(time.getTime())) return null;
    const currency = typeof row.country === "string" ? row.country.toUpperCase() : "ALL";
    const impact = this.mapImpact(row.impact);
    const actual = this.toNumber(row.actual);
    const estimate = this.toNumber(row.forecast);
    const previous = this.toNumber(row.previous);
    const surprise = actual !== null && estimate !== null ? actual - estimate : null;
    const currencyBias = this.bias(row.title, surprise, impact);
    const pairs = (CURRENCY_PAIRS[currency] ?? []).map((symbol) => {
      const base = symbol.slice(0, 3);
      const quote = symbol.slice(3, 6);
      let bias: FundDirection = currencyBias;
      if (currencyBias !== "pending" && currencyBias !== "neutral") {
        if (quote === currency) bias = currencyBias === "bullish" ? "bearish" : "bullish";
        else if (base !== currency && symbol !== "XAUUSD") bias = "neutral";
      }
      if (symbol === "XAUUSD" && currency === "USD") {
        bias = currencyBias === "bullish" ? "bearish" : currencyBias === "bearish" ? "bullish" : currencyBias;
      }
      return { symbol, bias, note: `${row.title} · ${currency} ${currencyBias}` };
    });
    const volatility = impact === "high" ? "highly_volatile" : impact === "medium" ? "normal" : "low";
    const analysis = actual === null
      ? `${row.title} affects ${currency}. Actual release data is not supplied by the free weekly feed; fundamental direction remains pending.`
      : `${row.title}: actual ${actual}, forecast ${estimate ?? "not supplied"}, previous ${previous ?? "not supplied"}.`;
    return {
      id: `${currency}-${row.title}-${time.toISOString()}`.replace(/\s+/g, "_").slice(0, 120),
      time: time.toISOString(),
      country: currency,
      currency,
      event: row.title,
      impact,
      actual,
      estimate,
      previous,
      surprise,
      volatility,
      analysis,
      currencyBias,
      affectedPairs: pairs,
    };
  }

  private mapImpact(value: unknown): EconomicImpact {
    const text = String(value ?? "").toLowerCase();
    if (text.includes("high")) return "high";
    if (text.includes("med")) return "medium";
    if (text.includes("low")) return "low";
    return "unknown";
  }

  private toNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "string" || !value.trim()) return null;
    const normalized = value.trim().replace(/,/g, "");
    const match = normalized.match(/^(-?\d+(?:\.\d+)?)([KMB])?%?$/i);
    if (!match) return null;
    const amount = Number(match[1]);
    const scale = match[2]?.toUpperCase();
    return amount * (scale === "K" ? 1_000 : scale === "M" ? 1_000_000 : scale === "B" ? 1_000_000_000 : 1);
  }

  private bias(name: string, surprise: number | null, impact: EconomicImpact): FundDirection {
    if (surprise === null) return "pending";
    if (Math.abs(surprise) < 1e-9) return "neutral";
    const inverse = /unemployment|jobless|claims/i.test(name);
    if (impact === "low" && Math.abs(surprise) < 0.05) return "neutral";
    return (surprise > 0) !== inverse ? "bullish" : "bearish";
  }
}
