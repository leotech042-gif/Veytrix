import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import type { MarketNewsArticle, MarketNewsCategory } from "@veytrix/shared";

type TiingoNewsRow = {
  id?: number | string;
  title?: string;
  url?: string;
  description?: string;
  publishedDate?: string;
  crawlDate?: string;
  source?: string;
  tickers?: string[];
  tags?: string[];
};

@Injectable()
export class TiingoNewsProvider {
  private readonly logger = new Logger(TiingoNewsProvider.name);
  private readonly apiKey = process.env.TIINGO_API_KEY?.trim();
  private readonly baseUrl = "https://api.tiingo.com/tiingo/news";
  private readonly cache = new Map<MarketNewsCategory, { at: number; articles: MarketNewsArticle[] }>();
  private readonly cacheMs = 2 * 60_000;
  private readonly forexTickers = [
    "eurusd", "gbpusd", "usdjpy", "usdchf", "audusd", "usdcad",
    "nzdusd", "xauusd", "xagusd", "eurgbp", "eurjpy", "gbpjpy",
  ];

  async getNews(category: MarketNewsCategory): Promise<readonly MarketNewsArticle[]> {
    if (!this.apiKey) {
      throw new ServiceUnavailableException({
        code: "TIINGO_NEWS_UNCONFIGURED",
        message: "TIINGO_API_KEY is not set in the API environment.",
      });
    }

    const cached = this.cache.get(category);
    if (cached && Date.now() - cached.at < this.cacheMs) return cached.articles;

    const params = new URLSearchParams({
      sortBy: "crawlDate",
      limit: "40",
    });
    if (category === "forex") params.set("tickers", this.forexTickers.join(","));

    try {
      const response = await fetch(`${this.baseUrl}?${params.toString()}`, {
        headers: { Authorization: `Token ${this.apiKey}` },
      });
      if (!response.ok) {
        this.logger.warn(`Tiingo news HTTP ${response.status}`);
        if (cached) return cached.articles;
        throw new ServiceUnavailableException({
          code: "TIINGO_NEWS_UNAVAILABLE",
          message: `Tiingo news is unavailable (HTTP ${response.status}).`,
        });
      }

      const payload: unknown = await response.json();
      if (!Array.isArray(payload)) {
        throw new Error("Tiingo returned an invalid news response.");
      }

      const articles = payload
        .map((value): MarketNewsArticle | null => {
          if (typeof value !== "object" || value === null) return null;
          const row = value as TiingoNewsRow;
          if (typeof row.title !== "string" || typeof row.url !== "string") return null;
          const publishedAt = row.publishedDate ?? row.crawlDate;
          if (!publishedAt || !Number.isFinite(Date.parse(publishedAt))) return null;
          const tickers = Array.isArray(row.tickers)
            ? row.tickers.filter((ticker): ticker is string => typeof ticker === "string")
            : [];
          return {
            id: String(row.id ?? row.url),
            category,
            publishedAt,
            headline: row.title,
            summary: typeof row.description === "string" ? row.description : "",
            source: typeof row.source === "string" ? row.source : "Tiingo",
            url: row.url,
            related: tickers.length ? tickers.join(", ") : undefined,
          };
        })
        .filter((article): article is MarketNewsArticle => article !== null)
        .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

      this.cache.set(category, { at: Date.now(), articles });
      return articles;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.warn("Tiingo news request failed.", error instanceof Error ? error.message : error);
      if (cached) return cached.articles;
      throw new ServiceUnavailableException({
        code: "TIINGO_NEWS_UNAVAILABLE",
        message: "Tiingo news could not be reached. Try again later.",
      });
    }
  }
}
