import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { HealthController } from "./health.controller";
import { MarketDataController } from "./market-data/market-data.controller";
import { MarketDataService } from "./market-data/market-data.service";
import { MARKET_DATA_PROVIDER } from "./market-data/market-data-provider";
import { BiquoteMarketDataProvider } from "./market-data/biquote-market-data.provider";
import { StooqMarketDataProvider } from "./market-data/stooq-market-data.provider";
import { SignalsController } from "./signals/signals.controller";
import { SignalsService } from "./signals/signals.service";
import { SIGNAL_PROVIDER } from "./signals/signal-provider";
import { TechnicalSignalProvider } from "./signals/technical-signal.provider";
import { SwingDetectionService } from "./signals/services/swing-detection.service";
import { MultiTimeframeBiasService } from "./signals/services/multi-timeframe-bias.service";
import { FibonacciAnalysisService } from "./signals/services/fibonacci-analysis.service";
import { VolumeProfileService } from "./signals/services/volume-profile.service";
import { ApaModelDetectionService } from "./signals/services/apa-model-detection.service";
import { EntryConfirmationService } from "./signals/services/entry-confirmation.service";
import { SignalScoringService } from "./signals/services/signal-scoring.service";
import { SignalGenerationService } from "./signals/services/signal-generation.service";
import { FundamentalsModule } from "./fundamentals/fundamentals.module";
import { HistoryController } from "./history/history.controller";
import { StatisticsController } from "./statistics/statistics.controller";
import { StatisticsService } from "./statistics/statistics.service";
import { TradeHistoryService } from "./history/trade-history.service";
import { AutoTradeService } from "./mt5/auto-trade.service";
import { BrokerDirectoryService } from "./mt5/broker-directory";
import { Mt5BridgeService } from "./mt5/mt5-bridge.service";
import { Mt5Controller } from "./mt5/mt5.controller";

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 100,
      },
    ]),
    FundamentalsModule,
  ],
  controllers: [
    HealthController,
    MarketDataController,
    SignalsController,
    HistoryController,
    StatisticsController,
    Mt5Controller,
  ],
  providers: [
    MarketDataService,
    SignalsService,
    TradeHistoryService,
    StatisticsService,
    Mt5BridgeService,
    AutoTradeService,
    BrokerDirectoryService,
    BiquoteMarketDataProvider,
    StooqMarketDataProvider,
    {
      provide: MARKET_DATA_PROVIDER,
      useExisting: StooqMarketDataProvider,
    },

    TechnicalSignalProvider,
    SwingDetectionService,
    MultiTimeframeBiasService,
    FibonacciAnalysisService,
    VolumeProfileService,
    ApaModelDetectionService,
    EntryConfirmationService,
    SignalScoringService,
    SignalGenerationService,
    {
      provide: SIGNAL_PROVIDER,
      useExisting: TechnicalSignalProvider,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
