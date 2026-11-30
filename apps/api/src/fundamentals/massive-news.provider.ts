import { Injectable, Logger } from "@nestjs/common";
import type { MarketNewsArticle, MarketNewsCategory } from "@veytrix/shared";

type MassiveNewsRow = {
  id?: string;
  title?: string;
  description?: string;
  article_url?: string;
  published_utc?: string;
  publisher?: { name?: string };
  tickers?: string[];
};

@Injectable()
export class MassiveNewsProvider {
  private readonly logger = new Logger(MassiveNewsProvider.name);
  private readonly apiKey = process.env.MASSIVE_API_KEY?.trim();
  private readonly baseUrl = "https://api.massive.com/v2/reference/news";
  private cache = new Map<MarketNewsCategory, { at: number; articles: MarketNewsArticle[] }>();
  private readonly cacheMs = 5 * 60_000;

  async getNews(category: MarketNewsCategory = "forex"): Promise<MarketNewsArticle[]> {
    const cached = this.cache.get(category);
    if (cached && Date.now() - cached.at < this.cacheMs) return cached.articles;
    if (!this.apiKey) return cached?.articles ?? [];

    // Massive's ticker-news feed is US-equity news, not a forex macro-news feed.
    // These liquid ETF tickers are used as transparent market proxies.
    const tickers = category === "forex" ? ["UUP", "GLD"] : ["SPY", "AAPL", "GLD"];
    try {
      const batches = await Promise.all(tickers.map(async (ticker) => {
        const url = new URL(this.baseUrl);
        url.searchParams.set("ticker", ticker);
        url.searchParams.set("limit", "15");
        url.searchParams.set("sort", "published_utc");
        url.searchParams.set("order", "desc");
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" },
          signal: AbortSignal.timeout(12_000),
        });
        if (!response.ok) {
          this.logger.warn(`Massive news request for ${ticker} returned HTTP ${response.status}`);
          return [];
        }
        const body = await response.json() as { results?: MassiveNewsRow[] };
        return Array.isArray(body.results) ? body.results : [];
      }));
      const unique = new Map<string, MarketNewsArticle>();
      for (const row of batches.flat()) {
        if (!row.title || !row.published_utc || !row.article_url) continue;
        const key = row.article_url || row.title;
        if (unique.has(key)) continue;
        unique.set(key, {
          id: row.id || key,
          category,
          publishedAt: row.published_utc,
          headline: row.title,
          summary: category === "forex"
            ? `Related market-proxy news (UUP/GLD ETFs), not direct forex macro coverage. ${row.description ?? ""}`.trim()
            : row.description ?? "",
          source: row.publisher?.name ?? "Massive news feed",
          url: row.article_url,
          related: Array.isArray(row.tickers) ? row.tickers.join(", ") : "",
        });
      }
      const articles = [...unique.values()].sort(
        (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt),
      ).slice(0, 30);
      this.cache.set(category, { at: Date.now(), articles });
      return articles;
    } catch (error) {
      this.logger.warn("Massive news feed could not be refreshed.", error instanceof Error ? error.message : String(error));
      return cached?.articles ?? [];
    }
  }
}
