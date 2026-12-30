import { Injectable } from "@nestjs/common";
import type { SignalDirection, SignalSetupStatus, TradingSignal } from "@veytrix/shared";

@Injectable()
export class SignalGenerationService {
  /** A freshly generated, not-yet-filled setup is pending entry. */
  initialStatus(): SignalSetupStatus {
    return "pending";
  }

  invalidationText(direction: SignalDirection, setup: {
    stopLoss: number;
    entry: number;
  }, mtfInvalidation: string[]): string {
    const base =
      direction === "bullish"
        ? `Bullish setup is invalid if price closes below ${setup.stopLoss}.`
        : `Bearish setup is invalid if price closes above ${setup.stopLoss}.`;
    return [base, ...mtfInvalidation].join(" ");
  }

  applyLifecycle(signal: TradingSignal, status: SignalSetupStatus): TradingSignal {
    return { ...signal, setupStatus: status };
  }
}
