import { Injectable } from "@nestjs/common";
import type { MarketCandle, SignalVolumeProfile } from "@veytrix/shared";

@Injectable()
export class VolumeProfileService {
  analyse(
    candles: readonly MarketCandle[],
    volumeSource: "exchange" | "tick" | "none" = "tick",
  ): SignalVolumeProfile | null {
    const slice = candles.slice(-120).filter((c) => c.high > c.low);
    if (slice.length < 30) return null;
    let low = Infinity;
    let high = -Infinity;
    for (const c of slice) {
      low = Math.min(low, c.low);
      high = Math.max(high, c.high);
    }
    if (!(high > low)) return null;
    const bins = 40;
    const step = (high - low) / bins;
    if (!(step > 0)) return null;

    const hist = new Array<number>(bins).fill(0);
    for (const c of slice) {
      const volume =
        typeof c.volume === "number" && c.volume > 0
          ? c.volume
          : Math.max(c.high - c.low, step);
      const first = Math.max(0, Math.min(bins - 1, Math.floor((c.low - low) / step)));
      const lastBin = Math.max(0, Math.min(bins - 1, Math.floor((c.high - low) / step)));
      const share = volume / (lastBin - first + 1);
      for (let b = first; b <= lastBin; b++) hist[b] += share;
    }
    const total = hist.reduce((a, b) => a + b, 0);
    if (!(total > 0)) return null;

    const avgBin = total / bins;
    const hvn: number[] = [];
    const lvn: number[] = [];
    for (let i = 0; i < bins; i++) {
      const price = low + step * (i + 0.5);
      if (hist[i] >= avgBin * 1.5) hvn.push(price);
      if (hist[i] <= avgBin * 0.5 && hist[i] > 0) lvn.push(price);
    }

    let poc = 0;
    for (let i = 1; i < bins; i++) if (hist[i] > hist[poc]) poc = i;

    let lower = poc;
    let upper = poc;
    let counted = hist[poc];
    while (counted < total * 0.7 && (lower > 0 || upper < bins - 1)) {
      const downValue = lower > 0 ? hist[lower - 1] : -1;
      const upValue = upper < bins - 1 ? hist[upper + 1] : -1;
      if (upValue >= downValue) {
        upper += 1;
        counted += Math.max(0, upValue);
      } else {
        lower -= 1;
        counted += Math.max(0, downValue);
      }
    }

    const pocPrice = low + step * (poc + 0.5);
    const vah = low + step * (upper + 1);
    const val = low + step * lower;

    const lastClose = slice[slice.length - 1].close;
    let acceptance: SignalVolumeProfile["acceptance"] = "unknown";
    if (lastClose > vah) acceptance = "above";
    else if (lastClose < val) acceptance = "below";
    else acceptance = "at";

    return {
      poc: pocPrice,
      vah,
      val,
      hvn: hvn.slice(0, 8),
      lvn: lvn.slice(0, 8),
      volumeSource,
      acceptance,
    };
  }
}
