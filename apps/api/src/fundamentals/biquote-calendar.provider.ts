import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import type {
  EconomicEvent,
  EconomicImpact,
  FundDirection,
  FundamentalsStatus,
} from "@veytrix/shared";
import type { FundamentalsProvider } from "./fundamentals-provider";
import { CURRENCY_PAIRS } from "./news-analysis";

type BiquoteCalendarRow = {
  id?: string;
  eventId?: string;
  time?: string;
  period?: string | null;
  countryCode?: string;
  currency?: string;
  name?: string;
  importance?: string;
  type?: string;
  unit?: string | null;
  multiplier?: string | null;
  digits?: number | null;
  actual?: number | null;
  forecast?: number | null;
  previous?: number | null;
  revisedPrevious?: number | null;
  timeMode?: string;
  source?: string | null;
};

const COUNTRY_NAMES: Record<string, string> = {
  US: "United States",
  EU: "Euro Area",
  GB: "United Kingdom",
  JP: "Japan",
  AU: "Australia",
  CA: "Canada",
  CH: "Switzerland",
  NZ: "New Zealand",
  CN: "China",
};

@Injectable()
export class BiquoteCalendarProvider implements FundamentalsProvider {
  private readonly logger = new Logger(BiquoteCalendarProvider.name);
  private readonly baseUrl = (process.env.BIQUOTE_BASE_URL?.trim() || "https://biquote.io").replace(/\/+$/, "");
  private cache: { at: number; events: EconomicEvent[] } | null = null;
  private readonly cacheMs = 10 * 60_000;
  private lastIssue: string | null = null;

  getStatus(): FundamentalsStatus {
    if (this.lastIssue) {
      return {
        state: "disconnected",
        provider: "Biquote Calendar",
        message: this.lastIssue,
      };
    }
    return {
      state: "connected",
      provider: "Biquote Calendar",
      message: "Macro calendar · actual / forecast / previous · pair bias",
      updatedAt: new Date().toISOString(),
    };
  }

  async getCalendar(from?: string, to?: string): Promise<readonly EconomicEvent[]> {
    if (this.cache && Date.now() - this.cache.at < this.cacheMs) {
      return this.filterRange(this.cache.events, from, to);
    }

    const start = from ?? new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const end = to ?? new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const url = new URL(`${this.baseUrl}/api/calendar`);
    url.searchParams.set("from", start);
    url.searchParams.set("to", end);
    url.searchParams.set("importance", "low");
    url.searchParams.set("countries", "US,EU,GB,JP,AU,CA,CH,NZ,CN");
    url.searchParams.set("limit", "500");

    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload: unknown = await response.json();
      if (!Array.isArray(payload)) throw new Error("invalid calendar payload");

      const seen = new Set<string>();
      const events = payload
        .map((row) => this.mapEvent(row as BiquoteCalendarRow))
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
      const message = error instanceof Error ? error.message : "Biquote calendar request failed.";
      this.lastIssue = message;
      this.logger.warn("Biquote calendar request failed", message);
      if (this.cache) return this.filterRange(this.cache.events, from, to);
      throw new ServiceUnavailableException({
        code: "BIQUOTE_CALENDAR_UNAVAILABLE",
        message: "Biquote economic calendar is unreachable. Check the API server connection.",
      });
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

  private mapEvent(row: BiquoteCalendarRow): EconomicEvent | null {
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!name) return null;
    const timeValue = row.time ? Date.parse(row.time) : Number.NaN;
    if (!Number.isFinite(timeValue)) return null;

    const country = String(row.countryCode ?? "").toUpperCase();
    const currency = String(row.currency ?? country.slice(0, 3)).toUpperCase();
    const impact = this.mapImpact(row.importance);
    const actual = this.num(row.actual);
    const estimate = this.num(row.forecast);
    const previous = this.num(row.revisedPrevious ?? row.previous);
    const surprise = actual !== null && estimate !== null ? actual - estimate : null;
    const forecastSurprise = estimate !== null && previous !== null ? estimate - previous : null;
    const currencyBias = this.biasFor(name, surprise, actual, estimate, previous, forecastSurprise, impact);
    const reason =
      actual === null && estimate !== null && previous !== null
        ? `${name}: forecast ${estimate} vs previous ${previous} → ${currency} ${currencyBias}`
        : actual !== null && estimate !== null
          ? `${name}: actual ${actual} vs forecast ${estimate} → ${currency} ${currencyBias}`
          : `${name} → ${currency} ${currencyBias}`;
    const affectedPairs = this.expandPairs(currency, currencyBias, reason);

    const unit = typeof row.unit === "string" && row.unit.trim() ? row.unit.trim() : undefined;
    const timeMode = typeof row.timeMode === "string" ? row.timeMode : "exact";

    const parts: string[] = [`${name} (${currency}) · impact ${impact}.`];
    if (unit) parts.push(`Unit ${unit}.`);
    if (actual !== null) parts.push(`Actual ${actual}.`);
    if (estimate !== null) parts.push(`Forecast ${estimate}.`);
    if (previous !== null) parts.push(`Previous ${previous}.`);
    if (surprise !== null) parts.push(`Surprise ${surprise > 0 ? "+" : ""}${surprise.toFixed(2)}.`);
    if (currencyBias === "pending") {
      parts.push("Figures not released yet — bias pending.");
    } else if (actual === null && estimate !== null && previous !== null) {
      parts.push(
        `Forecast ${estimate} vs previous ${previous} → ${currency} leans ${currencyBias} (future news bias).`,
      );
    } else {
      parts.push(`${currency} bias: ${currencyBias} from this print.`);
    }
    if (timeMode !== "exact") parts.push("Exact release time is not confirmed by the provider.");
    if (impact === "high") parts.push("High-impact release — expect elevated volatility.");

    return {
      id: String(row.id ?? `${currency}-${name}-${timeValue}`),
      time: new Date(timeValue).toISOString(),
      country: COUNTRY_NAMES[country] ?? country,
      currency,
      event: name,
      impact,
      actual,
      estimate,
      previous,
      ...(unit ? { unit } : {}),
      surprise,
      volatility: impact === "high" ? "highly_volatile" : impact === "medium" ? "normal" : "low",
      analysis: parts.join(" "),
      currencyBias,
      affectedPairs,
    };
  }

  private mapImpact(value: unknown): EconomicImpact {
    const text = String(value ?? "").toLowerCase();
    if (text.includes("high") || text === "3") return "high";
    if (text.includes("med") || text === "2") return "medium";
    if (text.includes("low") || text === "1") return "low";
    return "unknown";
  }

  private num(value: unknown): number | null {
    if (value === null || value === undefined || value === "") return null;
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private biasFor(
    name: string,
    surprise: number | null,
    actual: number | null,
    estimate: number | null,
    previous: number | null,
    forecastSurprise: number | null,
    impact: EconomicImpact,
  ): FundDirection {
    // Released print: score actual vs forecast.
    if (actual !== null && estimate !== null && surprise !== null) {
      if (Math.abs(surprise) < 1e-9) return "neutral";
      const inverse = /unemployment|jobless|claims|layoffs/i.test(name);
      if (impact === "low" && Math.abs(surprise) < 0.05) return "neutral";
      return inverse ? (surprise > 0 ? "bearish" : "bullish") : surprise > 0 ? "bullish" : "bearish";
    }
    // Future event: lean from forecast vs previous.
    if (estimate !== null && previous !== null && forecastSurprise !== null) {
      if (Math.abs(forecastSurprise) < 1e-9) return "neutral";
      const inverse = /unemployment|jobless|claims|layoffs/i.test(name);
      if (impact === "low" && Math.abs(forecastSurprise) < 0.05) return "neutral";
      return inverse
        ? forecastSurprise > 0 ? "bearish" : "bullish"
        : forecastSurprise > 0 ? "bullish" : "bearish";
    }
    return "pending";
  }

  private expandPairs(currency: string, bias: FundDirection, reason: string): EconomicEvent["affectedPairs"] {
    if (bias === "pending" || bias === "neutral") {
      return (CURRENCY_PAIRS[currency] ?? []).map((symbol) => ({
        symbol,
        bias,
        note: reason,
      }));
    }
    return (CURRENCY_PAIRS[currency] ?? []).map((symbol) => {
      const base = symbol.slice(0, 3);
      const quote = symbol.slice(3, 6);
      let pairBias: FundDirection = "neutral";
      let pairReason = reason;
      if (base === currency) pairBias = bias;
      else if (quote === currency) {
        pairBias = bias === "bullish" ? "bearish" : "bullish";
        pairReason = `${reason} (quote currency, inverse)`;
      }
      return {
        symbol,
        bias: pairBias,
        note: pairReason,
      };
    });
  }
}
