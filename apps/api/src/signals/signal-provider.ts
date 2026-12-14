import type { SignalProviderStatus, TradingSignal } from "@veytrix/shared";

export const SIGNAL_PROVIDER = Symbol("SIGNAL_PROVIDER");

export type SignalQuery = {
  /** Single pair search — deep analysis */
  instrument?: string;
  /** Favourite symbols only — light/cached scan */
  favorites?: string[];
  /** Maximum pairs to scan in one pass (1-40). */
  limit?: number;
};

export interface SignalProvider {
  getStatus(): SignalProviderStatus | Promise<SignalProviderStatus>;
  getSignals(query?: SignalQuery): Promise<readonly TradingSignal[]>;
  /** Directional bias for every quoted instrument. */
  getBiasBoard?(limit?: number): Promise<readonly TradingSignal[]>;
}
