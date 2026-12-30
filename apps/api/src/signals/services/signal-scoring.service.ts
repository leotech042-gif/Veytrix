import { Injectable } from "@nestjs/common";
import type {
  MarketCandle,
  SignalConfidenceFactor,
  SignalDirection,
  SignalStrength,
  SignalVolumeProfile,
} from "@veytrix/shared";

interface SetupLike {
  tags: string[];
  entryStatus: "ready" | "pending";
  style: "quick" | "intraday";
  riskReward: number;
}

@Injectable()
export class SignalScoringService {
  score(input: {
    direction: SignalDirection;
    d1: SignalDirection | null;
    h4: SignalDirection | null;
    h1: SignalDirection | null;
    setup: SetupLike;
    newsPlay: boolean;
    mtfAligned: boolean;
    apaModels: string[];
    volumeProfile?: SignalVolumeProfile | null;
    fibOverlap?: number;
  }): { strength: SignalStrength; confidenceFactors: SignalConfidenceFactor[] } {
    let score = 45;
    const factors: string[] = [];
    const breakdown: SignalConfidenceFactor[] = [];
    const add = (points: number, label: string, category: string) => {
      score += points;
      factors.push(points >= 0 ? `+ ${label}` : `- ${label}`);
      breakdown.push({ category, points, note: label });
    };

    if (input.d1 === input.direction) add(9, "Daily trend agrees", "mtf");
    if (input.h4 === input.direction) add(9, "4-hour trend agrees", "mtf");
    if (input.h1 === input.direction) add(5, "1-hour trend agrees", "mtf");
    if (input.mtfAligned) add(4, "Daily and 4-hour aligned", "mtf");

    let tagPoints = 0;
    const addTag = (name: string, points: number, label: string) => {
      if (!input.setup.tags.includes(name) || tagPoints + points > 34) return;
      tagPoints += points;
      add(points, label, "structure");
    };
    addTag("BOS", 7, "Break of structure");
    addTag("CHOCH", 7, "Change of character");
    addTag("LiqSweep", 8, "Liquidity sweep");
    addTag("OB", 6, "Order block");
    addTag("Breaker", 7, "Breaker block");
    addTag("FVG", 5, "Fair value gap");
    addTag("VP", 5, "Volume profile level");
    addTag("QM", 7, "Quasimodo level");
    addTag("Liquidity", 4, "Liquidity pool");
    addTag("S/R", 3, "Support or resistance");
    addTag("Fib", 3, "Fib retracement");
    addTag("ClassicA", 6, "Classic A model");
    addTag("ClassicV", 6, "Classic V model");
    addTag("RBS", 6, "RBS model");
    addTag("SBR", 6, "SBR model");
    addTag("QMR", 6, "QMR model");
    addTag("DoubleBottom", 6, "Double bottom model");
    addTag("DoubleTop", 6, "Double top model");

    if (input.setup.entryStatus === "ready") add(6, "Price is at the entry now", "entry");

    const rules = input.setup.style === "quick"
      ? { minRr: 2 }
      : { minRr: 5 };
    const rrPoints = Math.round(
      Math.min(8, Math.max(0, input.setup.riskReward - rules.minRr)),
    );
    if (rrPoints >= 1) {
      add(rrPoints, `Reward 1:${input.setup.riskReward} against a 1:${rules.minRr} minimum`, "reward");
    }

    if (input.apaModels.length > 0) {
      add(Math.min(6, input.apaModels.length * 2), `APA models: ${input.apaModels.join(", ")}`, "apa");
    }
    if (input.fibOverlap && input.fibOverlap > 0) {
      add(Math.min(4, input.fibOverlap), "Fibonacci confluence with a POI", "fib");
    }
    if (input.volumeProfile) {
      if (input.volumeProfile.acceptance === "at") add(3, "Price at volume-profile value area", "volume");
      else if (input.volumeProfile.acceptance === "above" && input.direction === "bullish")
        add(2, "Price accepted above value area", "volume");
      else if (input.volumeProfile.acceptance === "below" && input.direction === "bearish")
        add(2, "Price accepted below value area", "volume");
    }

    if (input.newsPlay) add(-4, "High-impact news window: wider spread", "news");

    score = Math.max(30, Math.min(96, Math.round(score)));
    const grade: SignalStrength["grade"] =
      score >= 85 ? "A+" : score >= 72 ? "A" : score >= 60 ? "B" : "C";
    const strength: SignalStrength = { score, grade, factors };
    return { strength, confidenceFactors: breakdown };
  }
}
