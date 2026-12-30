import { Injectable } from "@nestjs/common";
import type { MarketCandle, SignalDirection, SignalFibAnchor } from "@veytrix/shared";

@Injectable()
export class FibonacciAnalysisService {
  private readonly ratios = [0.5, 0.618, 0.705, 0.786];

  analyse(
    candles: readonly MarketCandle[],
    bias: SignalDirection,
  ): SignalFibAnchor | null {
    if (bias === "neutral" || candles.length < 15) return null;
    const slice = candles.slice(-60);
    let swingHigh = -Infinity;
    let swingLow = Infinity;
    for (const c of slice) {
      swingHigh = Math.max(swingHigh, c.high);
      swingLow = Math.min(swingLow, c.low);
    }
    const range = swingHigh - swingLow;
    if (!(range > 0)) return null;
    const avgRange =
      slice.reduce((s, c, i) => (i === 0 ? 0 : s + (c.high - c.low)), 0) /
      Math.max(1, slice.length - 1);
    if (range < avgRange * 2) return null;

    const levels =
      bias === "bullish"
        ? this.ratios.map((r) => swingHigh - range * r)
        : this.ratios.map((r) => swingLow + range * r);

    return {
      swingHigh,
      swingLow,
      ratios: [...this.ratios],
      levels,
    };
  }

  overlaps(levels: readonly number[], poiLevels: readonly number[], tolerance: number): number[] {
    const out: number[] = [];
    for (const level of levels) {
      if (poiLevels.some((p) => Math.abs(p - level) <= tolerance)) out.push(level);
    }
    return out;
  }
}
