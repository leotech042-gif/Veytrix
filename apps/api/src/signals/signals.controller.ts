import { Controller, Get, Inject, Query } from "@nestjs/common";
import { SignalsService } from "./signals.service";

@Controller("signals")
export class SignalsController {
  constructor(
    @Inject(SignalsService)
    private readonly signals: SignalsService,
  ) {}

  @Get("status")
  getStatus() {
    return this.signals.getStatus();
  }

  /**
   * GET /signals/bias-board?limit=250
   * Directional bias for every quoted instrument.
   */
  @Get("bias-board")
  getBiasBoard(@Query("limit") limit?: string) {
    const parsed = Number(limit);
    return this.signals.getBiasBoard(
      Number.isFinite(parsed) && parsed > 0 ? Math.min(1000, Math.trunc(parsed)) : undefined,
    );
  }

  /**
   * GET /signals
   * GET /signals?instrument=XAUUSD
   * GET /signals?favorites=EURUSD,XAUUSD,GBPUSD&limit=12
   */
  @Get()
  getSignals(
    @Query("instrument") instrument?: string,
    @Query("favorites") favorites?: string,
    @Query("limit") limit?: string,
  ) {
    const favList = favorites
      ? favorites
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      : undefined;
    const parsedLimit = Number(limit);

    return this.signals.getSignals({
      instrument: instrument?.trim().toUpperCase() || undefined,
      favorites: favList,
      limit:
        Number.isFinite(parsedLimit) && parsedLimit > 0
          ? Math.min(40, Math.trunc(parsedLimit))
          : undefined,
    });
  }
}
