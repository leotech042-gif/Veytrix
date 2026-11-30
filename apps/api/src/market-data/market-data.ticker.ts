import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import type { MarketQuote } from "@veytrix/shared";
import { MarketDataService } from "./market-data.service";
import { MarketDataHub } from "./market-data.hub";

/**
 * Polls the configured market-data provider and pushes quotes over WebSocket.
 * Interval is intentionally moderate to respect free upstream rate limits.
 */
@Injectable()
export class MarketDataTicker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MarketDataTicker.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private readonly intervalMs = Number(process.env.MARKET_WS_INTERVAL_MS ?? 15_000);

  constructor(
    private readonly marketData: MarketDataService,
    @Optional() @Inject(MarketDataHub) private readonly hub?: MarketDataHub,
  ) {}

  onModuleInit() {
    if (!this.hub) {
      this.logger.warn("MarketDataHub not available — ticker disabled");
      return;
    }
    // First tick shortly after boot
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.logger.log(
      `Market quote ticker started (every ${this.intervalMs}ms) → /ws/market`,
    );
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick() {
    if (this.running || !this.hub) return;
    this.running = true;
    try {
      const status = await this.marketData.getStatus();
      this.hub.publishStatus(
        status.state,
        status.state === "unconfigured" ? null : status.provider,
        status.message,
      );

      if (status.state !== "connected") return;

      const quotes = (await this.marketData.getQuotes()) as MarketQuote[];
      if (Array.isArray(quotes) && quotes.length > 0) {
        this.hub.publishQuotes(quotes);
      }
    } catch (err) {
      this.logger.debug(
        `Ticker tick failed: ${err instanceof Error ? err.message : err}`,
      );
    } finally {
      this.running = false;
    }
  }
}
