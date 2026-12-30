import { Controller, Get, Query } from "@nestjs/common";
import type { StatisticsSummary } from "@veytrix/shared";
import { StatisticsService } from "./statistics.service";

@Controller("statistics")
export class StatisticsController {
  constructor(private readonly stats: StatisticsService) {}

  @Get()
  async getStatistics(
    @Query("range") range?: string,
    @Query("scope") scope?: string,
  ): Promise<StatisticsSummary> {
    const s =
      scope === "signal" || scope === "broker" || scope === "both"
        ? scope
        : "both";
    return this.stats.getSummary(range ?? "all", s);
  }
}
