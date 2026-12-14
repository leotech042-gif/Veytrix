import { Module } from "@nestjs/common";
import { FundamentalsController } from "./fundamentals.controller";
import { FundamentalsService } from "./fundamentals.service";
import { FUNDAMENTALS_PROVIDER } from "./fundamentals-provider";
import { BiquoteNewsProvider } from "./biquote-news.provider";
import { BiquoteCalendarProvider } from "./biquote-calendar.provider";
import { MacroBiasService } from "./macro-bias.service";

@Module({
  controllers: [FundamentalsController],
  providers: [
    FundamentalsService,
    BiquoteNewsProvider,
    BiquoteCalendarProvider,
    MacroBiasService,
    {
      provide: FUNDAMENTALS_PROVIDER,
      useExisting: BiquoteCalendarProvider,
    },
  ],
  exports: [FundamentalsService, MacroBiasService],
})
export class FundamentalsModule {}
