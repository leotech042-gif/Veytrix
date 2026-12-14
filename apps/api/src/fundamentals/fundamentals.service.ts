import { Inject, Injectable } from "@nestjs/common";
import type {
  EconomicEvent,
  FundamentalsStatus,
  MarketNewsArticle,
  MarketNewsCategory,
  NewsBiasSnapshot,
} from "@veytrix/shared";
import { BiquoteNewsProvider } from "./biquote-news.provider";
import { MacroBiasService } from "./macro-bias.service";
import {
  FUNDAMENTALS_PROVIDER,
  type FundamentalsProvider,
} from "./fundamentals-provider";

@Injectable()
export class FundamentalsService {
  constructor(
    @Inject(FUNDAMENTALS_PROVIDER)
    private readonly provider: FundamentalsProvider,
    private readonly newsProvider: BiquoteNewsProvider,
    private readonly macroBias: MacroBiasService,
  ) {}

  getStatus(): FundamentalsStatus | Promise<FundamentalsStatus> {
    return this.provider.getStatus();
  }

  getCalendar(from?: string, to?: string): Promise<readonly EconomicEvent[]> {
    return this.provider.getCalendar(from, to);
  }

  getNews(category: MarketNewsCategory): Promise<readonly MarketNewsArticle[]> {
    return this.newsProvider.getNews(category);
  }

  getNewsBias(): Promise<NewsBiasSnapshot> {
    return this.macroBias.getSnapshot();
  }
}
