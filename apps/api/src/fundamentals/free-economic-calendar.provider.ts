import { Injectable } from "@nestjs/common";
import type { EconomicEvent, FundamentalsStatus } from "@veytrix/shared";
import type { FundamentalsProvider } from "./fundamentals-provider";

/**
 * Safe placeholder until official agency calendars are integrated and validated.
 * We deliberately do not scrape/re-publish third-party calendar feeds without a
 * licence, and we never invent forecasts, actuals, impact ratings or release times.
 */
@Injectable()
export class FreeEconomicCalendarProvider implements FundamentalsProvider {
  getStatus(): FundamentalsStatus {
    return {
      state: "disconnected",
      provider: "Veytrix official-source calendar",
      message: "The economic calendar is temporarily unavailable while official government and central-bank sources are being integrated. No third-party calendar feed is used.",
    };
  }

  async getCalendar(_from?: string, _to?: string): Promise<readonly EconomicEvent[]> {
    return [];
  }
}
