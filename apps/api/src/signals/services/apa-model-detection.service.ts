import { Injectable } from "@nestjs/common";
import type { ApaModel, MarketCandle, SignalDirection } from "@veytrix/shared";
import { SwingDetectionService } from "./swing-detection.service";

@Injectable()
export class ApaModelDetectionService {
  private readonly swings = new SwingDetectionService();

  detect(candles: readonly MarketCandle[], bias: SignalDirection): ApaModel[] {
    if (bias === "neutral" || candles.length < 30) return [];
    const models: ApaModel[] = [];
    if (this.classicA(candles, bias)) models.push("classic_a");
    if (this.classicV(candles, bias)) models.push("classic_v");
    if (bias === "bullish" && this.rbs(candles)) models.push("rbs");
    if (bias === "bearish" && this.sbr(candles)) models.push("sbr");
    if (this.qmr(candles, bias)) models.push("qmr");
    if (bias === "bullish" && this.doubleBottom(candles)) models.push("double_bottom");
    if (bias === "bearish" && this.doubleTop(candles)) models.push("double_top");
    return models;
  }

  private classicA(candles: readonly MarketCandle[], bias: SignalDirection): boolean {
    // Provisional: OB-type reaction framework. A candidate OB in the bias
    // direction plus a liquidity sweep and a structural break in that direction.
    const slice = candles.slice(-60);
    const swings = this.swings.findSwings(slice, 2);
    if (swings.length < 4) return false;
    const last = slice[slice.length - 1];
    const sweep =
      bias === "bullish"
        ? slice.slice(-3).some((c) => {
            const lows = swings.filter((s) => s.kind === "low").map((s) => s.price);
            const lvl = lows.length ? Math.min(...lows) : Infinity;
            return c.low < lvl && c.close > lvl;
          })
        : slice.slice(-3).some((c) => {
            const highs = swings.filter((s) => s.kind === "high").map((s) => s.price);
            const lvl = highs.length ? Math.max(...highs) : -Infinity;
            return c.high > lvl && c.close < lvl;
          });
    // structural break: last close beyond prior swing extreme
    const breakOk =
      bias === "bullish"
        ? last.close > Math.max(...swings.filter((s) => s.kind === "high").map((s) => s.price).slice(-2))
        : last.close < Math.min(...swings.filter((s) => s.kind === "low").map((s) => s.price).slice(-2));
    return sweep && breakOk;
  }

  private classicV(candles: readonly MarketCandle[], bias: SignalDirection): boolean {
    // Provisional: sharp V-shaped reversal with a liquidity sweep and displacement.
    const slice = candles.slice(-40);
    const swings = this.swings.findSwings(slice, 2);
    if (swings.length < 3) return false;
    const last3 = swings.slice(-3);
    if (bias === "bullish") {
      // low, high, low where second low sweeps first low then closes up
      if (!(last3[0]?.kind === "low" && last3[1]?.kind === "high" && last3[2]?.kind === "low")) return false;
      const sweep = last3[2].price < last3[0].price;
      const reclaim = slice[slice.length - 1].close > last3[2].price + (last3[1].price - last3[2].price) * 0.3;
      return sweep && reclaim;
    }
    if (!(last3[0]?.kind === "high" && last3[1]?.kind === "low" && last3[2]?.kind === "high")) return false;
    const sweep = last3[2].price > last3[0].price;
    const reclaim = slice[slice.length - 1].close < last3[2].price - (last3[2].price - last3[1].price) * 0.3;
    return sweep && reclaim;
  }

  private rbs(candles: readonly MarketCandle[]): boolean {
    const slice = candles.slice(-60);
    const swings = this.swings.findSwings(slice, 2);
    const highs = swings.filter((s) => s.kind === "high");
    if (highs.length < 2) return false;
    const level = highs[highs.length - 2].price;
    const broke = slice.some((c) => c.close > level);
    const retest = slice.slice(-5).some((c) => c.low <= level * 1.001 && c.low >= level * 0.999 && c.close >= level);
    return broke && retest;
  }

  private sbr(candles: readonly MarketCandle[]): boolean {
    const slice = candles.slice(-60);
    const swings = this.swings.findSwings(slice, 2);
    const lows = swings.filter((s) => s.kind === "low");
    if (lows.length < 2) return false;
    const level = lows[lows.length - 2].price;
    const broke = slice.some((c) => c.close < level);
    const retest = slice.slice(-5).some((c) => c.high >= level * 0.999 && c.high <= level * 1.001 && c.close <= level);
    return broke && retest;
  }

  private qmr(candles: readonly MarketCandle[], bias: SignalDirection): boolean {
    const slice = candles.slice(-60);
    const swings = this.swings.findSwings(slice, 2);
    if (swings.length < 4) return false;
    const w = swings.slice(-4);
    if (bias === "bullish") {
      if (!(w[0].kind === "high" && w[1].kind === "low" && w[2].kind === "high" && w[3].kind === "low")) return false;
      if (!(w[2].price > w[0].price && w[3].price < w[1].price)) return false;
      const after = slice.slice(w[3].index + 1);
      return after.some((c) => c.close > w[1].price);
    }
    if (!(w[0].kind === "low" && w[1].kind === "high" && w[2].kind === "low" && w[3].kind === "high")) return false;
    if (!(w[2].price < w[0].price && w[3].price > w[1].price)) return false;
    const after = slice.slice(w[3].index + 1);
    return after.some((c) => c.close < w[1].price);
  }

  private doubleBottom(candles: readonly MarketCandle[]): boolean {
    const slice = candles.slice(-80);
    const swings = this.swings.findSwings(slice, 2);
    const lows = swings.filter((s) => s.kind === "low").slice(-4);
    if (lows.length < 2) return false;
    const a = lows[lows.length - 2];
    const b = lows[lows.length - 1];
    if (Math.abs(a.price - b.price) > (a.price + b.price) / 2 * 0.005) return false;
    const betweenHighs = swings.filter((s) => s.kind === "high" && s.index > a.index && s.index < b.index);
    if (!betweenHighs.length) return false;
    const midHigh = Math.max(...betweenHighs.map((s) => s.price));
    // confirmation: close above mid high recently
    return slice.slice(-3).some((c) => c.close > midHigh);
  }

  private doubleTop(candles: readonly MarketCandle[]): boolean {
    const slice = candles.slice(-80);
    const swings = this.swings.findSwings(slice, 2);
    const highs = swings.filter((s) => s.kind === "high").slice(-4);
    if (highs.length < 2) return false;
    const a = highs[highs.length - 2];
    const b = highs[highs.length - 1];
    if (Math.abs(a.price - b.price) > (a.price + b.price) / 2 * 0.005) return false;
    const betweenLows = swings.filter((s) => s.kind === "low" && s.index > a.index && s.index < b.index);
    if (!betweenLows.length) return false;
    const midLow = Math.min(...betweenLows.map((s) => s.price));
    return slice.slice(-3).some((c) => c.close < midLow);
  }
}
