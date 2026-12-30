import { Injectable } from "@nestjs/common";
import type { MarketCandle, SignalDirection } from "@veytrix/shared";

@Injectable()
export class EntryConfirmationService {
  confirm(
    candles: readonly MarketCandle[],
    direction: SignalDirection,
    entryZone: number,
  ): { confirmed: boolean; contradictory: boolean; reason: string } {
    if (candles.length < 8 || direction === "neutral") {
      return { confirmed: false, contradictory: false, reason: "Not enough M15 data." };
    }
    const last = candles[candles.length - 1];
    const prev = candles[candles.length - 2];
    const atr =
      Math.max(last.high - last.low, Math.abs(last.high - prev.close), Math.abs(last.low - prev.close)) || 1;
    const nearZone = Math.abs(last.close - entryZone) <= atr * 0.6;
    let contradictory = false;
    if (direction === "bullish") {
      contradictory = last.close < prev.close && last.high - last.close > atr * 0.6;
    } else {
      contradictory = last.close > prev.close && last.close - last.low > atr * 0.6;
    }
    const confirmed = nearZone && !contradictory;
    const reason = confirmed
      ? "M15 confirms entry zone."
      : contradictory
        ? "M15 shows contradictory price action."
        : "M15 has not reached the entry zone.";
    return { confirmed, contradictory, reason };
  }
}
