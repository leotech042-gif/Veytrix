import { Module } from "@nestjs/common";
import { FundamentalsController } from "./fundamentals.controller";
import { FundamentalsService } from "./fundamentals.service";
import { FUNDAMENTALS_PROVIDER } from "./fundamentals-provider";
import { FreeEconomicCalendarProvider } from "./free-economic-calendar.provider";
import { MassiveNewsProvider } from "./massive-news.provider";

@Module({
  controllers: [FundamentalsController],
  providers: [
    FundamentalsService,
    MassiveNewsProvider,
    {
      provide: FUNDAMENTALS_PROVIDER,
      useClass: FreeEconomicCalendarProvider,
    },
  ],
  exports: [FundamentalsService],
})
export class FundamentalsModule {}
