import { Controller, Get, Query } from "@nestjs/common";
import type { TradeHistoryResponse } from "@veytrix/shared";
import { TradeHistoryService } from "./trade-history.service";
import { Mt5BridgeService } from "../mt5/mt5-bridge.service";

function rangeStart(range?: string): number | null {
  const now = new Date();
  switch ((range ?? "3y").toLowerCase()) {
    case "today": {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      return start.getTime();
    }
    case "1w":
      return now.getTime() - 7 * 24 * 60 * 60 * 1000;
    case "3w":
      return now.getTime() - 21 * 24 * 60 * 60 * 1000;
    case "1m": {
      const start = new Date(now);
      start.setMonth(start.getMonth() - 1);
      return start.getTime();
    }
    case "3m": {
      const start = new Date(now);
      start.setMonth(start.getMonth() - 3);
      return start.getTime();
    }
    case "6m": {
      const start = new Date(now);
      start.setMonth(start.getMonth() - 6);
      return start.getTime();
    }
    case "1y": {
      const start = new Date(now);
      start.setFullYear(start.getFullYear() - 1);
      return start.getTime();
    }
    case "2y": {
      const start = new Date(now);
      start.setFullYear(start.getFullYear() - 2);
      return start.getTime();
    }
    case "3y": {
      const start = new Date(now);
      start.setFullYear(start.getFullYear() - 3);
      return start.getTime();
    }
    case "all":
      return null;
    default: {
      const start = new Date(now);
      start.setFullYear(start.getFullYear() - 3);
      return start.getTime();
    }
  }
}

@Controller("history")
export class HistoryController {
  constructor(
    private readonly history: TradeHistoryService,
    private readonly mt5: Mt5BridgeService,
  ) {}

  /** GET /history?range=3y|2y|1y|6m|3m|1m|3w|1w|today|all */
  @Get()
  async getHistory(@Query("range") range?: string): Promise<TradeHistoryResponse> {
    if (!range) range = "all";
    const [{ status, trades: mt5Trades }, veytrixTrades] = await Promise.all([
      this.mt5.getHistory(),
      Promise.resolve(this.history.list()),
    ]);
    const trades = [...mt5Trades, ...veytrixTrades].sort(
      (a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt),
    );
    const since = rangeStart(range);
    return {
      generatedAt: new Date().toISOString(),
      trades:
        since === null
          ? trades
          : trades.filter(
              (trade) =>
                Date.parse(trade.closedAt ?? trade.openedAt) >= since,
            ),
      mt5: status,
    };
  }
}
