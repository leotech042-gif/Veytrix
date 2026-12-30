import { Injectable } from "@nestjs/common";
import type { MarketCandle, SignalDirection } from "@veytrix/shared";

export interface SwingPoint {
  index: number;
  price: number;
  kind: "high" | "low";
}

@Injectable()
export class SwingDetectionService {
  findSwings(candles: readonly MarketCandle[], leftRight = 2): SwingPoint[] {
    const out: SwingPoint[] = [];
    for (let i = leftRight; i < candles.length - leftRight; i++) {
      let isHigh = true;
      let isLow = true;
      for (let j = 1; j <= leftRight; j++) {
        if (
          candles[i].high < candles[i - j].high ||
          candles[i].high < candles[i + j].high
        ) {
          isHigh = false;
        }
        if (
          candles[i].low > candles[i - j].low ||
          candles[i].low > candles[i + j].low
        ) {
          isLow = false;
        }
      }
      if (isHigh) out.push({ index: i, price: candles[i].high, kind: "high" });
      if (isLow) out.push({ index: i, price: candles[i].low, kind: "low" });
    }
    return out;
  }

  structureBias(candles: readonly MarketCandle[]): SignalDirection | null {
    if (candles.length < 12) return null;
    const swings = this.findSwings(candles, 2);
    if (swings.length < 4) return this.biasFromCandles(candles);
    const highs = swings.filter((s) => s.kind === "high").slice(-3);
    const lows = swings.filter((s) => s.kind === "low").slice(-3);
    if (highs.length >= 2 && lows.length >= 2) {
      const hh = highs[highs.length - 1].price > highs[highs.length - 2].price;
      const hl = lows[lows.length - 1].price > lows[lows.length - 2].price;
      const lh = highs[highs.length - 1].price < highs[highs.length - 2].price;
      const ll = lows[lows.length - 1].price < lows[lows.length - 2].price;
      if (hh && hl) return "bullish";
      if (lh && ll) return "bearish";
    }
    return this.biasFromCandles(candles);
  }

  private biasFromCandles(candles: readonly MarketCandle[]): SignalDirection | null {
    if (candles.length < 5) return null;
    const first = candles[0].close;
    const last = candles[candles.length - 1].close;
    const mid = (Math.max(...candles.map((c) => c.high)) + Math.min(...candles.map((c) => c.low))) / 2;
    if (last > mid && last > first) return "bullish";
    if (last < mid && last < first) return "bearish";
    return "neutral";
  }
}
