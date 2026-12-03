import { Module } from "@nestjs/common";
import { FundamentalsController } from "./fundamentals.controller";
import { FundamentalsService } from "./fundamentals.service";
import { FUNDAMENTALS_PROVIDER } from "./fundamentals-provider";
import { FinnhubFundamentalsProvider } from "./finnhub-fundamentals.provider";
import { TiingoNewsProvider } from "./tiingo-news.provider";

@Module({
  controllers: [FundamentalsController],
  providers: [
    FundamentalsService,
    TiingoNewsProvider,
    {
      provide: FUNDAMENTALS_PROVIDER,
      useClass: FinnhubFundamentalsProvider,
    },
  ],
  exports: [FundamentalsService],
})
export class FundamentalsModule {}
