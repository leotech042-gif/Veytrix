import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import type { MarketNewsArticle, MarketNewsCategory } from "@veytrix/shared";
import { analyseHeadline } from "./news-analysis";

type BiquoteNewsRow = {
  title?: string;
  description?: string;
  url?: string;
  publisher?: string;
  publishedDate?: string;
  imageUrl?: string | null;
  category?: string | null;
};

const CURRENCY_HINT = /\b(usd|dollar|eur|euro|gbp|pound|jpy|yen|aud|aud|nzd|cad|chf|cny|yuan|fed|ecb|boj|boe|rba|boc|snb|gold|xau|oil|crude|bitcoin|btc|inflation|cpi|payrolls|gdp|rates)\b/i;

@Injectable()
export class BiquoteNewsProvider {
  private readonly logger = new Logger(BiquoteNewsProvider.name);
  private readonly baseUrl = (process.env.BIQUOTE_BASE_URL?.trim() || "https://biquote.io").replace(/\/+$/, "");
  private readonly cache = new Map<MarketNewsCategory, { at: number; articles: MarketNewsArticle[] }>();
  private readonly cacheMs = 2 * 60_000;
  private lastIssue: string | null = null;

  getStatus() {
    if (this.lastIssue) {
      return {
        state: "disconnected" as const,
        provider: "Biquote News",
        message: this.lastIssue,
      };
    }
    return {
      state: "connected" as const,
      provider: "Biquote News",
      message: "Market, macro and crypto headlines with keyword bias",
      updatedAt: new Date().toISOString(),
    };
  }

  async getNews(category: MarketNewsCategory): Promise<readonly MarketNewsArticle[]> {
    const cached = this.cache.get(category);
    if (cached && Date.now() - cached.at < this.cacheMs) return cached.articles;

    const url = new URL(`${this.baseUrl}/api/news/market`);
    url.searchParams.set("maxResults", "50");
    url.searchParams.set("language", "en");
    url.searchParams.set("country", "US");

    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload: unknown = await response.json();
      if (!Array.isArray(payload)) throw new Error("invalid news payload");

      const seen = new Set<string>();
      const articles: MarketNewsArticle[] = [];
      for (const raw of payload) {
        if (typeof raw !== "object" || raw === null) continue;
        const row = raw as BiquoteNewsRow;
        const headline = typeof row.title === "string" ? row.title.trim() : "";
        const link = typeof row.url === "string" ? row.url.trim() : "";
        const publishedAt = typeof row.publishedDate === "string" ? row.publishedDate : "";
        if (!headline || !link || !Number.isFinite(Date.parse(publishedAt))) continue;
        if (seen.has(link)) continue;
        seen.add(link);

        // Score the headline only. Biquote descriptions aggregate several
        // related stories, so mixing them would cancel the bias.
        const rawDescription = typeof row.description === "string" ? row.description.trim() : "";
        const withoutTitle = rawDescription.toLowerCase().startsWith(headline.toLowerCase().slice(0, 40))
          ? rawDescription.slice(headline.length).trim()
          : rawDescription;
        const description = withoutTitle.length > 240 ? `${withoutTitle.slice(0, 237).trim()}…` : withoutTitle;
        const analysis = analyseHeadline(headline);
        const relevant = CURRENCY_HINT.test(`${headline} ${description}`);

        articles.push({
          id: link,
          category: relevant ? "forex" : "general",
          publishedAt,
          headline,
          summary: description,
          source: typeof row.publisher === "string" && row.publisher.trim() ? row.publisher.trim() : "Biquote",
          url: link,
          ...(typeof row.imageUrl === "string" && row.imageUrl ? { image: row.imageUrl } : {}),
          ...(analysis.impacts.length ? { related: analysis.impacts.join(", ") } : {}),
          bias: analysis.bias,
          analysis: analysis.analysis,
          impacts: analysis.impacts,
          affectedPairs: analysis.pairs.slice(0, 12),
          impact: analysis.risk === "mixed" ? "medium" : "high",
        });
      }

      articles.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
      const filtered =
        category === "forex"
          ? articles.filter((article) => article.category === "forex")
          : articles;
      const result = (filtered.length >= 5 ? filtered : articles).slice(0, 50);

      this.cache.set(category, { at: Date.now(), articles: result });
      this.lastIssue = null;
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Biquote news request failed.";
      this.lastIssue = message;
      this.logger.warn("Biquote news request failed", message);
      if (cached) return cached.articles;
      throw new ServiceUnavailableException({
        code: "BIQUOTE_NEWS_UNAVAILABLE",
        message: "Biquote news could not be reached. Try again later.",
      });
    }
  }
}
