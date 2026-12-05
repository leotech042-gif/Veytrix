import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { HealthController } from "./health.controller";
import { MarketDataController } from "./market-data/market-data.controller";
import { MarketDataService } from "./market-data/market-data.service";
import { MARKET_DATA_PROVIDER } from "./market-data/market-data-provider";
import { TiingoMarketDataProvider } from "./market-data/tiingo-market-data.provider";
import { BinanceMarketDataProvider } from "./market-data/binance-market-data.provider";
import { CompositeMarketDataProvider } from "./market-data/composite-market-data.provider";
import { SignalsController } from "./signals/signals.controller";
import { SignalsService } from "./signals/signals.service";
import { SIGNAL_PROVIDER } from "./signals/signal-provider";
import { TechnicalSignalProvider } from "./signals/technical-signal.provider";
import { FundamentalsModule } from "./fundamentals/fundamentals.module";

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
  controllers: [HealthController, MarketDataController, SignalsController],
  providers: [
    MarketDataService,
    SignalsService,
    TiingoMarketDataProvider,
    BinanceMarketDataProvider,
    CompositeMarketDataProvider,
    {
      provide: MARKET_DATA_PROVIDER,
      useFactory: (tiingo: TiingoMarketDataProvider, binance: BinanceMarketDataProvider) =>
        new CompositeMarketDataProvider(tiingo, binance),
      inject: [TiingoMarketDataProvider, BinanceMarketDataProvider],
    },

    TechnicalSignalProvider,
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
