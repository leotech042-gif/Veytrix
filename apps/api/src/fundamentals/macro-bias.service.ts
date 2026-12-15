import { Inject, Injectable, Logger } from "@nestjs/common";
import type { CurrencyBias, EconomicEvent, FundDirection, NewsBiasSnapshot } from "@veytrix/shared";
import { BiquoteNewsProvider } from "./biquote-news.provider";
import {
  FUNDAMENTALS_PROVIDER,
  type FundamentalsProvider,
} from "./fundamentals-provider";
import { CURRENCY_PAIRS, analyseHeadline, pairBiasFromScores } from "./news-analysis";

export type PairBiasNote = {
  bias: FundDirection;
  note: string;
  score: number;
};

const CACHE_MS = 3 * 60_000;
/** Currencies the workspace trades; other calendar currencies are ignored. */
const MAJOR_CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "NZD", "CNY"]);
const IMPACT_WEIGHT: Record<string, number> = { high: 2, medium: 1.2, low: 0.6, unknown: 0.5 };

@Injectable()
export class MacroBiasService {
  private readonly logger = new Logger(MacroBiasService.name);
  private cache: { at: number; snapshot: NewsBiasSnapshot } | null = null;
  private inFlight: Promise<NewsBiasSnapshot> | null = null;

  constructor(
    @Inject(BiquoteNewsProvider)
    private readonly news: BiquoteNewsProvider,
    @Inject(FUNDAMENTALS_PROVIDER)
    private readonly calendar: FundamentalsProvider,
  ) {}

  async getSnapshot(): Promise<NewsBiasSnapshot> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.snapshot;
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.build();
    try {
      const snapshot = await this.inFlight;
      this.cache = { at: Date.now(), snapshot };
      return snapshot;
    } finally {
      this.inFlight = null;
    }
  }

  /** High-impact events in the news window: 2 hours before to 30 minutes after. */
  async getUpcomingEvents(
    beforeMs = 120 * 60_000,
    afterMs = 30 * 60_000,
  ): Promise<readonly EconomicEvent[]> {
    try {
      const events = await this.calendar.getCalendar();
      const now = Date.now();
      return events.filter((event) => {
        if (event.impact !== "high") return false;
        const time = Date.parse(event.time);
        return Number.isFinite(time) && time >= now - afterMs && time <= now + beforeMs;
      });
    } catch (error) {
      this.logger.warn("Upcoming event lookup failed", error instanceof Error ? error.message : error);
      return [];
    }
  }

  async getPairBias(symbol: string): Promise<PairBiasNote | null> {
    try {
      const snapshot = await this.getSnapshot();
      const upper = symbol.trim().toUpperCase();
      const pair = snapshot.pairs.find((entry) => entry.symbol === upper);
      if (pair) {
        const score = snapshot.currencies.find((c) => upper.includes(c.currency))?.score ?? 0;
        return { bias: pair.bias, score, note: `${upper}: news and macro lean ${pair.bias}.` };
      }
      const scores = this.scoresFromSnapshot(snapshot);
      const derived = this.derivePair(upper, scores);
      return derived;
    } catch (error) {
      this.logger.warn("Macro bias lookup failed", error instanceof Error ? error.message : error);
      return null;
    }
  }

  private async build(): Promise<NewsBiasSnapshot> {
    const [newsResult, calendarResult] = await Promise.allSettled([
      this.news.getNews("general"),
      this.calendar.getCalendar(),
    ]);

    const articles = newsResult.status === "fulfilled" ? newsResult.value : [];
    const events = calendarResult.status === "fulfilled" ? calendarResult.value : [];
    if (newsResult.status === "rejected") this.logger.warn("News bias has no headlines.");
    if (calendarResult.status === "rejected") this.logger.warn("News bias has no calendar events.");

    const scores = new Map<string, number>();
    const counts = new Map<string, number>();
    const add = (key: string, value: number, count = 0) => {
      scores.set(key, (scores.get(key) ?? 0) + value);
      if (count) counts.set(key, (counts.get(key) ?? 0) + count);
    };

    let riskOn = 0;
    let riskOff = 0;

    for (const article of articles) {
      const analysis = analyseHeadline(`${article.headline}. ${article.summary}`);
      if (analysis.risk === "risk-off") riskOff += 1;
      if (analysis.risk === "risk-on") riskOn += 1;
      for (const entry of analysis.currencies.slice(0, 4)) {
        add(entry.currency, Math.max(-2, Math.min(2, entry.score)), 1);
      }
    }

    for (const event of events) {
      if (event.currencyBias === "pending" || event.currencyBias === "neutral") continue;
      if (!MAJOR_CURRENCIES.has(event.currency)) continue;
      const future = event.actual === null;
      const baseWeight = IMPACT_WEIGHT[event.impact] ?? 0.5;
      const weight = baseWeight * (future ? 0.6 : 1);
      const direction = event.currencyBias === "bullish" ? 1 : -1;
      add(event.currency, direction * weight, 1);
    }

    const currencies: CurrencyBias[] = [...scores.entries()]
      .filter(([currency]) => /^[A-Z]{3}$/.test(currency))
      .map(([currency, score]) => {
        const rounded = Math.round(score * 10) / 10;
        const bias: FundDirection = rounded >= 1 ? "bullish" : rounded <= -1 ? "bearish" : "neutral";
        return {
          currency,
          bias,
          score: rounded,
          headlines: counts.get(currency) ?? 0,
          note: `${currency} news/macro score ${rounded > 0 ? "+" : ""}${rounded} across ${counts.get(currency) ?? 0} items.`,
        };
      })
      .sort((a, b) => Math.abs(b.score) - Math.abs(a.score));

    const pairs = pairBiasFromScores(scores).sort((a, b) => {
      const rank = (bias: FundDirection) => (bias === "neutral" ? 0 : 1);
      return rank(b.bias) - rank(a.bias);
    });

    const riskMode: NewsBiasSnapshot["riskMode"] =
      riskOff > riskOn + 1 ? "risk-off" : riskOn > riskOff + 1 ? "risk-on" : "mixed";
    const leaders = currencies.slice(0, 3).filter((entry) => entry.bias !== "neutral");

    const summary = articles.length
      ? `${articles.length} headlines and ${events.length} calendar events scored. ${riskMode} tone. ${
          leaders.length
            ? leaders.map((leader) => `${leader.currency} ${leader.bias}`).join(", ") + " lead."
            : "No clear currency leader."
        }`
      : "No headlines or calendar events are available right now. Bias is unavailable.";

    return {
      generatedAt: new Date().toISOString(),
      provider: "Biquote News + Calendar",
      articles: articles.length,
      events: events.length,
      riskMode,
      currencies,
      pairs,
      summary,
    };
  }

  private scoresFromSnapshot(snapshot: NewsBiasSnapshot): Map<string, number> {
    return new Map(snapshot.currencies.map((entry) => [entry.currency, entry.score]));
  }

  private derivePair(symbol: string, scores: Map<string, number>): PairBiasNote | null {
    if (/^[A-Z]{6}$/.test(symbol)) {
      const base = symbol.slice(0, 3);
      const quote = symbol.slice(3, 6);
      const baseScore = scores.get(base);
      const quoteScore = scores.get(quote);
      if (baseScore === undefined && quoteScore === undefined) return null;
      const diff = (baseScore ?? 0) - (quoteScore ?? 0);
      const bias: FundDirection = diff > 0.6 ? "bullish" : diff < -0.6 ? "bearish" : "neutral";
      return { bias, score: Math.round(diff * 10) / 10, note: `${symbol}: ${base} ${baseScore ?? 0} vs ${quote} ${quoteScore ?? 0}.` };
    }
    if (symbol === "XAUUSD") {
      const usd = scores.get("USD") ?? 0;
      const bias: FundDirection = usd > 0.6 ? "bearish" : usd < -0.6 ? "bullish" : "neutral";
      return { bias, score: Math.round(-usd * 10) / 10, note: "Gold leans against the USD news score." };
    }
    return null;
  }

  /** Pairs for a currency, used by the signal engine when a symbol is not in the snapshot. */
  static pairsForCurrency(currency: string): string[] {
    return CURRENCY_PAIRS[currency] ?? [];
  }
}
