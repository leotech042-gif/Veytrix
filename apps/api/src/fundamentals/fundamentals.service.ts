import { Inject, Injectable } from "@nestjs/common";
import type { EconomicEvent, FundamentalsStatus, MarketNewsArticle, MarketNewsCategory } from "@veytrix/shared";
import { TiingoNewsProvider } from "./tiingo-news.provider";
import {
  FUNDAMENTALS_PROVIDER,
  type FundamentalsProvider,
} from "./fundamentals-provider";

@Injectable()
export class FundamentalsService {
  constructor(
    @Inject(FUNDAMENTALS_PROVIDER)
    private readonly provider: FundamentalsProvider,
    private readonly tiingoNews: TiingoNewsProvider,
  ) {}

  getStatus(): FundamentalsStatus | Promise<FundamentalsStatus> {
    return this.provider.getStatus();
  }

  getCalendar(from?: string, to?: string): Promise<readonly EconomicEvent[]> {
    return this.provider.getCalendar(from, to);
  }

  getNews(category: MarketNewsCategory): Promise<readonly MarketNewsArticle[]> {
    return this.tiingoNews.getNews(category);
  }
}
