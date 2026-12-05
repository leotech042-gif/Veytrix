import { Module } from "@nestjs/common";
import { FundamentalsController } from "./fundamentals.controller";
import { FundamentalsService } from "./fundamentals.service";
import { FUNDAMENTALS_PROVIDER } from "./fundamentals-provider";
import { FinnhubFundamentalsProvider } from "./finnhub-fundamentals.provider";
import { TiingoNewsProvider } from "./tiingo-news.provider";
import { FfCalendarFundamentalsProvider } from "./ff-calendar.provider";

const useFinnhub =
  process.env.FUNDAMENTALS_PROVIDER?.trim().toLowerCase() === "finnhub" &&
  Boolean(process.env.FINNHUB_API_KEY?.trim());

@Module({
  controllers: [FundamentalsController],
  providers: [
    FundamentalsService,
    TiingoNewsProvider,
    FinnhubFundamentalsProvider,
    FfCalendarFundamentalsProvider,
    {
      provide: FUNDAMENTALS_PROVIDER,
      useExisting: useFinnhub ? FinnhubFundamentalsProvider : FfCalendarFundamentalsProvider,
    },
  ],
  exports: [FundamentalsService],
})
export class FundamentalsModule {}
