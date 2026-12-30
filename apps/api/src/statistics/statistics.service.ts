import { Injectable } from "@nestjs/common";
import type { StatisticsRange, StatisticsSummary, TradeRecord } from "@veytrix/shared";
import { TradeHistoryService } from "../history/trade-history.service";
import { Mt5BridgeService } from "../mt5/mt5-bridge.service";

function rangeStart(range: string): number | null {
  const now = new Date();
  switch ((range ?? "all").toLowerCase()) {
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
    case "3y":
    case "all":
    default: {
      const start = new Date(now);
      start.setFullYear(start.getFullYear() - 3);
      return start.getTime();
    }
  }
}

function rangeDays(range: string): number {
  switch ((range ?? "all").toLowerCase()) {
    case "today":
      return 1;
    case "1w":
      return 7;
    case "3w":
      return 21;
    case "1m":
      return 30;
    case "3m":
      return 91;
    case "6m":
      return 182;
    case "1y":
      return 365;
    case "3y":
    case "all":
    default:
      return 365 * 3;
  }
}

@Injectable()
export class StatisticsService {
  constructor(
    private readonly history: TradeHistoryService,
    private readonly mt5: Mt5BridgeService,
  ) {}

  private filter(trades: TradeRecord[], range: string): TradeRecord[] {
    const since = rangeStart(range);
    if (since === null) return trades;
    return trades.filter(
      (trade) => Date.parse(trade.closedAt ?? trade.openedAt) >= since,
    );
  }

  private isWin(outcome: string): boolean {
    return outcome === "tp1" || outcome === "tp2" || outcome === "tp3" || outcome === "breakeven";
  }

  private isLoss(outcome: string): boolean {
    return outcome === "sl" || outcome === "missed_entry";
  }

  private value(trade: TradeRecord): number | null {
    if (trade.source === "mt5") {
      return typeof trade.profit === "number" && Number.isFinite(trade.profit)
        ? trade.profit
        : null;
    }
    return typeof trade.resultPips === "number" && Number.isFinite(trade.resultPips)
      ? trade.resultPips
      : null;
  }

  async getSummary(
    range: string,
    scope: "signal" | "broker" | "both" = "both",
  ): Promise<StatisticsSummary> {
    const { trades: mt5Trades } = await this.mt5.getHistory();
    const veytrixTrades = this.history.list();

    const signalTrades =
      scope === "broker" ? [] : this.filter(veytrixTrades, range);
    const brokerTrades =
      scope === "signal" ? [] : this.filter(mt5Trades, range);

    const allForMetrics = scope === "broker" ? brokerTrades : signalTrades;

    const closed = allForMetrics
      .filter((t) => t.outcome !== "pending" && t.outcome !== "active")
      .slice()
      .sort(
        (a, b) =>
          Date.parse(a.closedAt ?? a.openedAt) - Date.parse(b.closedAt ?? b.openedAt),
      );

    const values = closed
      .map((t) => this.value(t))
      .filter((v): v is number => v !== null);

    const wins = closed.filter((t) => this.isWin(t.outcome)).length;
    const losses = closed.filter((t) => this.isLoss(t.outcome)).length;
    const breakeven = closed.filter((t) => t.outcome === "breakeven").length;
    const pending = allForMetrics.filter(
      (t) => t.outcome === "pending" || t.outcome === "active",
    ).length;
    const cancelled = allForMetrics.filter((t) => t.outcome === "cancelled").length;
    const invalidated = allForMetrics.filter((t) => t.outcome === "invalidated").length;
    const expired = allForMetrics.filter((t) => t.outcome === "expired").length;
    const missedEntry = allForMetrics.filter((t) => t.outcome === "missed_entry").length;

    const grossProfit = values.filter((v) => v > 0).reduce((a, b) => a + b, 0);
    const grossLoss = values.filter((v) => v < 0).reduce((a, b) => a + b, 0);
    const net = grossProfit + grossLoss;

    // Max drawdown from cumulative value series.
    let peak = 0;
    let cum = 0;
    let maxDrawdown = 0;
    for (const value of values) {
      cum += value;
      peak = Math.max(peak, cum);
      maxDrawdown = Math.max(maxDrawdown, peak - cum);
    }

    const rrValues = closed
      .map((t) => t.resultR)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    const avgRR =
      rrValues.length > 0
        ? rrValues.reduce((a, b) => a + b, 0) / rrValues.length
        : null;

    const winValues = closed
      .filter((t) => this.isWin(t.outcome))
      .map((t) => this.value(t))
      .filter((v): v is number => v !== null);
    const lossValues = closed
      .filter((t) => this.isLoss(t.outcome))
      .map((t) => this.value(t))
      .filter((v): v is number => v !== null);

    const avgWin =
      winValues.length > 0
        ? winValues.reduce((a, b) => a + b, 0) / winValues.length
        : null;
    const avgLoss =
      lossValues.length > 0
        ? lossValues.reduce((a, b) => a + b, 0) / lossValues.length
        : null;

    const holds = closed
      .filter((t) => t.closedAt)
      .map((t) => Date.parse(t.closedAt as string) - Date.parse(t.openedAt))
      .filter((ms) => Number.isFinite(ms) && ms >= 0);
    const avgHoldMs =
      holds.length > 0
        ? holds.reduce((a, b) => a + b, 0) / holds.length
        : null;

    const byPairMap = new Map<
      string,
      { total: number; wins: number; losses: number; net: number }
    >();
    for (const t of closed) {
      const cur = byPairMap.get(t.symbol) ?? { total: 0, wins: 0, losses: 0, net: 0 };
      cur.total += 1;
      if (this.isWin(t.outcome)) cur.wins += 1;
      if (this.isLoss(t.outcome)) cur.losses += 1;
      const v = this.value(t);
      if (v !== null) cur.net += v;
      byPairMap.set(t.symbol, cur);
    }
    const byPair = [...byPairMap.entries()].map(([pair, v]) => ({
      pair,
      total: v.total,
      wins: v.wins,
      losses: v.losses,
      netResult: Math.round(v.net * 10) / 10,
    }));

    const byModelMap = new Map<
      string,
      { total: number; wins: number; losses: number; net: number }
    >();
    for (const t of closed) {
      const model = t.setupModel ?? "unknown";
      const cur = byModelMap.get(model) ?? { total: 0, wins: 0, losses: 0, net: 0 };
      cur.total += 1;
      if (this.isWin(t.outcome)) cur.wins += 1;
      if (this.isLoss(t.outcome)) cur.losses += 1;
      const v = this.value(t);
      if (v !== null) cur.net += v;
      byModelMap.set(model, cur);
    }
    const byModel = [...byModelMap.entries()].map(([model, v]) => ({
      model,
      total: v.total,
      wins: v.wins,
      losses: v.losses,
      netResult: Math.round(v.net * 10) / 10,
    }));

    const byDirectionMap = new Map<
      "bullish" | "bearish",
      { total: number; wins: number; losses: number; breakeven: number; net: number }
    >();
    byDirectionMap.set("bullish", { total: 0, wins: 0, losses: 0, breakeven: 0, net: 0 });
    byDirectionMap.set("bearish", { total: 0, wins: 0, losses: 0, breakeven: 0, net: 0 });
    for (const t of allForMetrics) {
      const cur = byDirectionMap.get(t.direction)!;
      cur.total += 1;
      if (t.outcome === "breakeven") cur.breakeven += 1;
    }
    for (const t of closed) {
      const cur = byDirectionMap.get(t.direction)!;
      if (this.isWin(t.outcome)) cur.wins += 1;
      if (this.isLoss(t.outcome)) cur.losses += 1;
      const v = this.value(t);
      if (v !== null) cur.net += v;
    }
    const byDirection = (["bullish", "bearish"] as const).map((direction) => {
      const cur = byDirectionMap.get(direction)!;
      const closedCount = cur.wins + cur.losses + cur.breakeven;
      return {
        direction,
        total: cur.total,
        wins: cur.wins,
        losses: cur.losses,
        breakeven: cur.breakeven,
        winRate:
          closedCount > 0 ? Math.round((cur.wins / closedCount) * 1000) / 10 : null,
        netResult: Math.round(cur.net * 10) / 10,
      };
    });

    let bestInstrument: string | null = null;
    let worstInstrument: string | null = null;
    if (byPair.length > 0) {
      bestInstrument = [...byPair].sort((a, b) => b.wins - a.wins)[0].pair;
      worstInstrument = [...byPair].sort((a, b) => b.losses - a.losses)[0].pair;
    }

    const totalBuy = allForMetrics.filter((t) => t.direction === "bullish").length;
    const totalSell = allForMetrics.filter((t) => t.direction === "bearish").length;

    // Broker monetary aggregates.
    let brokerProfit: number | null = null;
    let brokerCommission: number | null = null;
    let brokerSwap: number | null = null;
    if (brokerTrades.length > 0) {
      const profits = brokerTrades
        .map((t) => t.profit)
        .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      brokerProfit =
        profits.length > 0 ? profits.reduce((a, b) => a + b, 0) : null;
    }

    // Equity curve from closed trades in chronological order.
    let cumValue = 0;
    const equityCurve = closed.map((t) => {
      const v = this.value(t);
      if (v !== null) cumValue += v;
      return { time: t.closedAt ?? t.openedAt, value: Math.round(cumValue * 10) / 10 };
    });

    const days = rangeDays(range);
    const profitFactor =
      grossLoss !== 0
        ? Math.round((grossProfit / Math.abs(grossLoss)) * 100) / 100
        : grossProfit > 0
          ? null
          : 0;

    return {
      generatedAt: new Date().toISOString(),
      range: range as StatisticsRange,
      scope,
      totalAnalysed: allForMetrics.length,
      totalValid: closed.length,
      totalTriggered: allForMetrics.filter((t) => t.filledAt).length,
      totalWins: wins,
      totalLosses: losses,
      totalBreakeven: breakeven,
      totalPending: pending,
      totalCancelled: cancelled,
      totalInvalidated: invalidated,
      totalExpired: expired,
      totalMissedEntry: missedEntry,
      winRate: closed.length > 0 ? Math.round((wins / closed.length) * 1000) / 10 : null,
      profitFactor,
      grossProfit: values.length > 0 ? Math.round(grossProfit * 10) / 10 : null,
      grossLoss: values.length > 0 ? Math.round(grossLoss * 10) / 10 : null,
      netResult: values.length > 0 ? Math.round(net * 10) / 10 : null,
      averageRR: avgRR !== null ? Math.round(avgRR * 100) / 100 : null,
      averageWin: avgWin !== null ? Math.round(avgWin * 10) / 10 : null,
      averageLoss: avgLoss !== null ? Math.round(avgLoss * 10) / 10 : null,
      maxDrawdown: values.length > 0 ? Math.round(maxDrawdown * 10) / 10 : null,
      maxDrawdownPct: peak > 0 ? Math.round((maxDrawdown / peak) * 1000) / 10 : null,
      tradesPerWeek: closed.length > 0 ? Math.round((closed.length / days) * 7 * 10) / 10 : null,
      averageHoldMs: avgHoldMs,
      bestInstrument,
      worstInstrument,
      totalBuy,
      totalSell,
      byModel,
      byPair,
      byDirection,
      equityCurve,
      brokerProfit,
      brokerCommission,
      brokerSwap,
      brokerTradeCount: brokerTrades.length,
    };
  }
}