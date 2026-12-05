import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import type {
  EconomicEvent,
  EconomicImpact,
  FundDirection,
  FundamentalsStatus,
} from "@veytrix/shared";
import type { FundamentalsProvider } from "./fundamentals-provider";

type CalendarRow = {
  title?: string;
  country?: string;
  date?: string;
  impact?: string;
  forecast?: string;
  previous?: string;
  actual?: string;
};

const PAIRS: Record<string, string[]> = {
  USD: ["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "USDCAD", "NZDUSD", "XAUUSD"],
  EUR: ["EURUSD", "EURGBP", "EURJPY", "EURCHF", "EURAUD"],
  GBP: ["GBPUSD", "EURGBP", "GBPJPY", "GBPCHF", "GBPAUD"],
  JPY: ["USDJPY", "EURJPY", "GBPJPY", "AUDJPY"],
  AUD: ["AUDUSD", "EURAUD", "GBPAUD", "AUDJPY"],
  CAD: ["USDCAD"],
  CHF: ["USDCHF", "EURCHF", "GBPCHF"],
  NZD: ["NZDUSD"],
  CNY: ["USDCNH"],
};

const CURRENCIES: Record<string, string> = {
  US: "USD", USA: "USD", USD: "USD",
  EU: "EUR", EMU: "EUR", EUR: "EUR",
  GB: "GBP", UK: "GBP", GBP: "GBP",
  JP: "JPY", JPN: "JPY", JPY: "JPY",
  AU: "AUD", AUS: "AUD", AUD: "AUD",
  CA: "CAD", CAN: "CAD", CAD: "CAD",
  CH: "CHF", CHE: "CHF", CHF: "CHF",
  NZ: "NZD", NZL: "NZD", NZD: "NZD",
  CN: "CNY", CHN: "CNY", CNY: "CNY",
};

@Injectable()
export class FfCalendarFundamentalsProvider implements FundamentalsProvider {
  private readonly logger = new Logger(FfCalendarFundamentalsProvider.name);
  private cache: { at: number; events: EconomicEvent[] } | null = null;
  private lastIssue: string | null = null;
  private readonly cacheMs = 15 * 60_000;
  private readonly feedUrl = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";

  getStatus(): FundamentalsStatus {
    if (this.lastIssue) {
      return {
        state: "disconnected",
        provider: "Forex Factory Calendar",
        message: this.lastIssue,
      };
    }
    return {
      state: "connected",
      provider: "Forex Factory Calendar",
      message: "Economic calendar feed · actual / forecast / previous",
      updatedAt: new Date().toISOString(),
    };
  }

  async getCalendar(from?: string, to?: string): Promise<readonly EconomicEvent[]> {
    if (this.cache && Date.now() - this.cache.at < this.cacheMs) {
      return this.filterRange(this.cache.events, from, to);
    }
    try {
      const response = await fetch(this.feedUrl, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        const message = `Forex Factory calendar feed failed (HTTP ${response.status}).`;
        this.lastIssue = message;
        this.logger.warn(message);
        if (this.cache) return this.filterRange(this.cache.events, from, to);
        throw new ServiceUnavailableException(message);
      }
      const payload: unknown = await response.json();
      if (!Array.isArray(payload)) throw new Error("Invalid Forex Factory calendar response.");
      const seen = new Set<string>();
      const events = payload
        .map((row) => this.mapEvent(row as CalendarRow))
        .filter((event): event is EconomicEvent => event !== null)
        .filter((event) => {
          if (seen.has(event.id)) return false;
          seen.add(event.id);
          return true;
        })
        .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
      this.cache = { at: Date.now(), events };
      this.lastIssue = null;
      return this.filterRange(events, from, to);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Forex Factory calendar request failed.";
      this.lastIssue = message;
      this.logger.warn("Forex Factory calendar request failed.", message);
      if (this.cache) return this.filterRange(this.cache.events, from, to);
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException("Forex Factory calendar is unreachable. Check the API server's internet connection.");
    }
  }

  private filterRange(events: readonly EconomicEvent[], from?: string, to?: string): EconomicEvent[] {
    const start = from ? Date.parse(from) : Number.NEGATIVE_INFINITY;
    const end = to ? Date.parse(to) + 86_400_000 : Number.POSITIVE_INFINITY;
    return events.filter((event) => {
      const time = Date.parse(event.time);
      return Number.isFinite(time) && time >= start && time <= end;
    });
  }

  private mapEvent(row: CalendarRow): EconomicEvent | null {
    const name = typeof row.title === "string" ? row.title.trim() : "";
    if (!name || typeof row.date !== "string") return null;
    const timeValue = Date.parse(row.date);
    if (!Number.isFinite(timeValue)) return null;
    const country = String(row.country ?? "").trim().toUpperCase();
    const currency = CURRENCIES[country] ?? country.slice(0, 3);
    const impact = this.mapImpact(row.impact);
    const actual = this.parseNumber(row.actual);
    const estimate = this.parseNumber(row.forecast);
    const previous = this.parseNumber(row.previous);
    const surprise = actual !== null && estimate !== null ? actual - estimate : null;
    const currencyBias = this.getBias(name, surprise, actual, estimate, impact);
    const affectedPairs = (PAIRS[currency] ?? []).map((symbol) => {
      const base = symbol.slice(0, 3);
      const quote = symbol.slice(3, 6);
      let bias: FundDirection = "neutral";
      if (currencyBias === "pending" || currencyBias === "neutral") bias = currencyBias;
      else if (base === currency) bias = currencyBias;
      else if (quote === currency) bias = currencyBias === "bullish" ? "bearish" : "bullish";
      if (symbol === "XAUUSD" && currency === "USD") {
        bias = currencyBias === "bullish" ? "bearish" : currencyBias === "bearish" ? "bullish" : currencyBias;
      }
      return { symbol, bias, note: `${name} → ${currency} ${currencyBias}` };
    });
    const analysis = [
      `${name} (${currency}) · impact ${impact}.`,
      actual !== null ? `Actual ${actual}.` : "",
      estimate !== null ? `Forecast ${estimate}.` : "",
      previous !== null ? `Previous ${previous}.` : "",
      surprise !== null ? `Surprise ${surprise > 0 ? "+" : ""}${surprise}.` : "",
      currencyBias === "pending" ? "Figures not released yet — bias pending." : `${currency} bias: ${currencyBias} from this print.`,
    ].filter(Boolean).join(" ");
    return {
      id: `${currency}-${name}-${new Date(timeValue).toISOString()}`.replace(/\s+/g, "_").slice(0, 120),
      time: new Date(timeValue).toISOString(),
      country,
      currency,
      event: name,
      impact,
      actual,
      estimate,
      previous,
      surprise,
      volatility: impact === "high" ? "highly_volatile" : impact === "medium" ? "normal" : "low",
      analysis,
      currencyBias,
      affectedPairs,
    };
  }

  private mapImpact(value: unknown): EconomicImpact {
    const text = String(value ?? "").toLowerCase();
    if (text.includes("high") || text === "3" || text === "red") return "high";
    if (text.includes("med") || text === "2" || text === "orange") return "medium";
    if (text.includes("low") || text === "1" || text === "yellow" || text.includes("holiday")) return "low";
    return "unknown";
  }

  private parseNumber(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    const raw = String(value).trim().replace(/,/g, "").replace(/%/g, "");
    if (!raw || raw === "-" || raw.toLowerCase() === "n/a") return null;
    const multiplier = /b$/i.test(raw) ? 1e9 : /m$/i.test(raw) ? 1e6 : /k$/i.test(raw) ? 1e3 : 1;
    const parsed = Number(raw.replace(/[bmk]$/i, ""));
    return Number.isFinite(parsed) ? parsed * multiplier : null;
  }

  private getBias(name: string, surprise: number | null, actual: number | null, estimate: number | null, impact: EconomicImpact): FundDirection {
    if (actual === null || estimate === null || surprise === null) return "pending";
    if (Math.abs(surprise) < 1e-12) return "neutral";
    const inverse = /unemployment|jobless|claims/i.test(name);
    if (impact === "low" && Math.abs(surprise) < 0.05) return "neutral";
    return inverse ? (surprise > 0 ? "bearish" : "bullish") : (surprise > 0 ? "bullish" : "bearish");
  }
}
