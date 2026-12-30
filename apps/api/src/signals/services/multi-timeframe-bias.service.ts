import { Injectable } from "@nestjs/common";
import type {
  MarketCandle,
  SignalDirection,
  SignalMultiTimeframeBias,
} from "@veytrix/shared";
import { SwingDetectionService } from "./swing-detection.service";

@Injectable()
export class MultiTimeframeBiasService {
  private readonly swings = new SwingDetectionService();

  analyse(
    d1: readonly MarketCandle[],
    h4: readonly MarketCandle[],
    h1?: readonly MarketCandle[],
  ): SignalMultiTimeframeBias {
    const daily = this.swings.structureBias(d1) ?? "neutral";
    const h4Bias = this.swings.structureBias(h4) ?? "neutral";
    const h1Bias = h1 ? this.swings.structureBias(h1) ?? "neutral" : "neutral";

    const reasons: string[] = [];
    const invalidation: string[] = [];
    let classification: SignalMultiTimeframeBias["classification"];

    if (daily === "neutral" && h4Bias === "neutral") {
      classification = "ranging";
      reasons.push("Daily and 4-hour structure are both flat.");
    } else if (daily !== "neutral" && h4Bias !== "neutral" && daily !== h4Bias) {
      classification = "transitional";
      reasons.push(`Daily structure is ${daily} but 4-hour structure is ${h4Bias}.`);
      reasons.push("The two timeframes disagree, so the market is corrective or transitional.");
    } else {
      classification = daily !== "neutral" ? daily : h4Bias !== "neutral" ? h4Bias : "ranging";
      if (daily !== "neutral") reasons.push(`Daily structure is ${daily}.`);
      if (h4Bias !== "neutral" && h4Bias === classification)
        reasons.push(`4-hour structure agrees (${h4Bias}).`);
      if (h4Bias === "neutral") reasons.push("4-hour structure is neutral; daily bias stands.");
    }

    if (h1Bias !== "neutral") {
      if (h1Bias === classification) reasons.push(`1-hour structure agrees (${h1Bias}).`);
      else if (classification !== "ranging" && classification !== "transitional")
        reasons.push(`1-hour leans ${h1Bias} (entry refinement only).`);
    }

    const aligned =
      (classification === "bullish" || classification === "bearish") &&
      (h4Bias === classification || h4Bias === "neutral") &&
      daily !== "neutral";

    if (classification === "bullish") {
      invalidation.push("Daily closes below the last higher low.");
      invalidation.push("4-hour closes below the protected swing low.");
    } else if (classification === "bearish") {
      invalidation.push("Daily closes above the last lower high.");
      invalidation.push("4-hour closes above the protected swing high.");
    } else {
      invalidation.push("No directional bias: wait for Daily and 4-hour to agree.");
    }

    return {
      daily,
      h4: h4Bias,
      classification,
      aligned,
      reasons,
      invalidation,
    };
  }
}
