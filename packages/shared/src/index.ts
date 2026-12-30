export type MarketCategory =
  | "forex"
  | "metals"
  | "crypto"
  | "indices"
  | "energy"
  | "synthetic"
  | "other";

export type ChartTimeframe = "M1" | "M3" | "M5" | "M15" | "M30" | "H1" | "H4" | "D1" | "W1";

/** Session state reported by the market-data feed. */
export type MarketSessionState = "open" | "closed" | "unknown";

export interface MarketInstrument {
  symbol: string;
  displayName: string;
  category: MarketCategory;
  pricePrecision?: number;
  baseCurrency?: string;
  quoteCurrency?: string;
}

export interface MarketQuote {
  instrument: string;
  asOf: string;
  bid?: number;
  ask?: number;
  last?: number;
  spread?: number;
  change?: number;
  changePercent?: number;
  delayed?: boolean;
  /** "open" or "closed" as reported by the provider. */
  marketState?: MarketSessionState;
}

export interface MarketCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  /** Where the volume number came from. "tick" means tick volume, not exchange-traded volume. */
  volumeSource?: "exchange" | "tick";
}

export type MarketDataStatus = ProviderStatus & {
  delayed?: boolean;
};

export type FundamentalsStatus = ProviderStatus;
export type SignalProviderStatus = ProviderStatus;

export type ProviderStatus =
  | {
      state: "connected";
      provider: string;
      message: string;
      updatedAt: string;
      delayed?: boolean;
    }
  | {
      state: "unconfigured";
      provider: null;
      message: string;
    }
  | {
      state: "disconnected";
      provider: string;
      message: string;
    };

export type EconomicImpact = "high" | "medium" | "low" | "unknown";
export type FundDirection = "bullish" | "bearish" | "neutral" | "pending";

export interface AffectedPair {
  symbol: string;
  bias: FundDirection;
  note?: string;
}

export interface EconomicEvent {
  id: string;
  time: string;
  country: string;
  currency: string;
  event: string;
  impact: EconomicImpact;
  actual: number | null;
  estimate: number | null;
  previous: number | null;
  unit?: string;
  surprise: number | null;
  volatility: "highly_volatile" | "normal" | "low";
  analysis: string;
  currencyBias: FundDirection;
  affectedPairs: AffectedPair[];
}

export type MarketNewsCategory = "forex" | "general";

export interface MarketNewsArticle {
  id: string;
  category: MarketNewsCategory;
  publishedAt: string;
  headline: string;
  summary: string;
  source: string;
  url: string;
  image?: string;
  related?: string;
  /** Directional lean of the headline for its main affected asset. */
  bias?: FundDirection;
  /** Short explanation of why the headline leans that way. */
  analysis?: string;
  /** Assets or currencies the headline is scored against. */
  impacts?: string[];
  affectedPairs?: AffectedPair[];
  impact?: EconomicImpact;
}

/** Aggregate bias produced from news headlines and macro releases. */
export interface CurrencyBias {
  currency: string;
  bias: FundDirection;
  score: number;
  headlines: number;
  note: string;
}

export interface NewsBiasSnapshot {
  generatedAt: string;
  provider: string;
  articles: number;
  events: number;
  riskMode: "risk-on" | "risk-off" | "mixed";
  currencies: CurrencyBias[];
  pairs: AffectedPair[];
  summary: string;
}

export type SignalDirection = "bullish" | "bearish" | "neutral";

/**
 * Setup holding style: quick (1/3/5/15-minute day trade) or intraday.
 */
export type SignalSetupStyle = "quick" | "intraday";

export type SignalStrengthGrade = "A+" | "A" | "B" | "C";

/** How strong a setup is, with the reasons that built the score. */
export interface SignalStrength {
  /** 0 to 100. */
  score: number;
  grade: SignalStrengthGrade;
  /** Plain-English points that added or removed score. */
  factors: string[];
}

/** One chart's direction and the plain reason for it. */
export interface SignalBiasNote {
  timeframe: string;
  bias: SignalDirection;
  note: string;
}

/** Lifecycle state of a generated setup. A setup is never "filled" without verified execution. */
export type SignalSetupStatus =
  | "developing"
  | "pending"
  | "active"
  | "filled"
  | "invalidated"
  | "cancelled"
  | "completed";

/** APA entry model families detected by the engine. */
export type ApaModel =
  | "classic_a"
  | "classic_v"
  | "rbs"
  | "sbr"
  | "qmr"
  | "double_bottom"
  | "double_top";

/** One contributing factor to a confidence score. */
export interface SignalConfidenceFactor {
  category: string;
  points: number;
  note: string;
}

/** Fibonacci anchors and retracement levels recorded for audit. */
export interface SignalFibAnchor {
  swingHigh: number;
  swingLow: number;
  ratios: number[];
  levels: number[];
}

/** Fixed range volume profile output. */
export interface SignalVolumeProfile {
  poc: number;
  vah: number;
  val: number;
  hvn: number[];
  lvn: number[];
  volumeSource: "exchange" | "tick" | "none";
  acceptance: "above" | "below" | "at" | "unknown";
}

/** Multi-timeframe directional bias with conflict handling. */
export interface SignalMultiTimeframeBias {
  daily: SignalDirection;
  h4: SignalDirection;
  classification: "bullish" | "bearish" | "ranging" | "transitional";
  aligned: boolean;
  reasons: string[];
  invalidation: string[];
}

export interface TradingSignal {
  id: string;
  instrument: string;
  type: "setup" | "bias";
  direction: SignalDirection;
  confidence: number;
  timeframe: ChartTimeframe;
  title: string;
  summary: string;
  /** Technical structure and price-action context shown when bias is expanded. */
  technicalExplanation?: string;
  /** Daily, 4-hour and entry chart reads with a short reason each. */
  biasNotes?: SignalBiasNote[];
  /** Recent released macro context for the instrument; not a price forecast. */
  fundamentalExplanation?: string;
  createdAt: string;
  entry?: number;
  stopLoss?: number;
  /** Primary / final target (usually TP3) */
  takeProfit?: number;
  takeProfit1?: number;
  takeProfit2?: number;
  takeProfit3?: number;
  /** Overall R:R to the final opposing-liquidity target. */
  riskReward?: number;
  /** Holding style of the setup. */
  setupStyle?: SignalSetupStyle;
  /** Score, grade and the reasons behind them. */
  strength?: SignalStrength;
  /** "ready" when price is at the entry level; "pending" when it must retest it. */
  entryStatus?: "ready" | "pending";
  /** Lifecycle state of the setup. */
  setupStatus?: SignalSetupStatus;
  /** Primary setup model label. */
  setupModel?: string;
  /** APA models detected for this setup. */
  apaModels?: ApaModel[];
  /** Conditions that invalidate the setup. */
  invalidation?: string;
  /** Transparent confidence breakdown by category. */
  confidenceFactors?: SignalConfidenceFactor[];
  /** Directional (technical/HTF) bias, independent of fundamental bias. */
  directionalBias?: SignalDirection;
  /** Fundamental bias from news/macro, independent of directional bias. */
  fundamentalBias?: SignalDirection;
  /** Fibonacci anchors and levels recorded for audit. */
  fibAnchors?: SignalFibAnchor[];
  /** Fixed range volume profile output. */
  volumeProfile?: SignalVolumeProfile;
  /** Multi-timeframe directional bias. */
  multiTimeframeBias?: SignalMultiTimeframeBias;
  riskPips?: number;
  rewardPips?: number;
  tags?: string[];
  marketOpen?: boolean;
  leanScore?: number;
  marketState?: MarketSessionState;
  /** TP1 has been reached after the setup was issued. */
  tp1Hit?: boolean;
  /** Time when TP1 was first reached. */
  tp1HitAt?: string;
  /** TP2 has been reached after the setup was issued. */
  tp2Hit?: boolean;
  /** Time when TP2 was first reached. */
  tp2HitAt?: string;
  /** TP3 (full target) has been reached after the setup was issued. */
  tp3Hit?: boolean;
  /** Time when TP3 was first reached. */
  tp3HitAt?: string;
  /** Stop loss has been moved to entry (break even). */
  breakEvenSet?: boolean;
  /** Original stop loss before any break-even or trailing shift. */
  initialStopLoss?: number;
  /** Setup is taken inside a high-impact news window. */
  newsPlay?: boolean;
}

export type TradeSource = "veytrix" | "mt5";
export type TradeOutcome =
  | "pending"
  | "active"
  | "tp1"
  | "tp2"
  | "tp3"
  | "sl"
  | "breakeven"
  | "missed_entry"
  | "cancelled"
  | "invalidated"
  | "expired";

// Backwards-compatible aliases for older records.
export type LegacyTradeOutcome = "tp" | "sl" | "break_even" | "missed_entry" | "open";

export interface TradeRecord {
  id: string;
  source: TradeSource;
  symbol: string;
  direction: "bullish" | "bearish";
  timeframe: string;
  entry: number;
  stopLoss: number;
  initialStopLoss?: number;
  takeProfit1?: number;
  takeProfit2?: number;
  takeProfit3?: number;
  openedAt: string;
  filledAt?: string;
  closedAt?: string;
  closePrice?: number | null;
  outcome: TradeOutcome;
  breakEven: boolean;
  signalId?: string;
  setupModel?: string;
  entryTimeframe?: string;
  tp1HitAt?: string;
  tp2HitAt?: string;
  tp3HitAt?: string;
  slHitAt?: string;
  breakevenAt?: string;
  outcomeAt?: string;
  priceAtOutcome?: number | null;
  timeToOutcomeMs?: number | null;
  ambiguous?: boolean;
  cancelledAt?: string;
  invalidatedAt?: string;
  expiredAt?: string;
  accountId?: string;
  mt5Ticket?: number;
  resultPips?: number | null;
  resultR?: number | null;
  confidence?: number;
  volume?: number;
  profit?: number | null;
  executedOnMt5?: boolean;
  note?: string;
}

export interface Mt5Account {
  login: string;
  name?: string;
  server: string;
  broker?: string;
  company?: string;
  currency?: string;
  balance?: number;
  equity?: number;
  marginFree?: number;
  leverage?: number;
  connectedAt: string;
}

export interface Mt5Status {
  linked: boolean;
  message: string;
  /** The bridge answered the status request. */
  bridgeReachable?: boolean;
  account?: Mt5Account;
}

export interface Mt5Server {
  name: string;
  type: "demo" | "real";
}

export interface Mt5Broker {
  id: string;
  name: string;
  servers: Mt5Server[];
  website?: string;
  source?: string;
}

export interface Mt5BrokerListResponse {
  brokers: Mt5Broker[];
  totalServers: number;
  totalBrokers?: number;
  /** External directory that supplied the results. */
  source?: string;
  /** Note shown to the user, e.g. when the external search is offline. */
  message?: string;
}

export interface Mt5WatchRequest {
  symbol: string;
  direction: "bullish" | "bearish";
  entry: number;
  takeProfit1: number;
  expiresAt: string;
}

export interface Mt5BreakEvenAction {
  ticket: number;
  symbol: string;
  status: "moved" | "already" | "skipped" | "failed";
  message?: string;
  oldSl?: number;
  newSl?: number;
}

export interface Mt5BreakEvenResult {
  ok: boolean;
  moved: number;
  actions: Mt5BreakEvenAction[];
  message: string;
}

export type Mt5OrderSide = "buy" | "sell";

/** One market order for the MT5 bridge. */
export interface Mt5OrderRequest {
  symbol: string;
  direction: "bullish" | "bearish";
  stopLoss: number;
  takeProfit?: number;
  /** Fixed lot size. Leave out to size the lot from riskPercent. */
  volume?: number;
  /** Percent of account balance to risk when volume is not set. */
  riskPercent?: number;
  /** Hard cap on the lot size. */
  maxLot?: number;
  comment?: string;
  magic?: number;
}

/** Answer from the bridge after an order attempt. */
export interface Mt5OrderResult {
  ok: boolean;
  symbol: string;
  side?: Mt5OrderSide;
  ticket?: number;
  volume?: number;
  price?: number;
  stopLoss?: number;
  takeProfit?: number;
  retcode?: number;
  message: string;
}

/** One open MT5 position, read from the bridge. */
export interface Mt5Position {
  ticket: number;
  symbol: string;
  direction: "bullish" | "bearish";
  volume: number;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  profit: number;
  comment?: string;
}

/** Auto-trade rules used by the API when it opens a trade. */
export interface Mt5AutoTradeSettings {
  enabled: boolean;
  /** Percent of balance to risk per trade. */
  riskPercent: number;
  /** Hard lot cap per trade. */
  maxLot: number;
  maxTradesPerDay: number;
  maxOpenPositions: number;
  styles: SignalSetupStyle[];
  /** Minimum signal strength score (0-100) to trade. */
  minStrength: number;
  magic: number;
}

export interface Mt5AutoTradeTrade {
  id: string;
  ticket?: number;
  symbol: string;
  direction: "bullish" | "bearish";
  setupId?: string;
  volume?: number;
  entry?: number;
  stopLoss?: number;
  takeProfit?: number;
  riskPercent: number;
  openedAt: string;
  status: "filled" | "rejected";
  message: string;
}

export interface Mt5AutoTradeState {
  settings: Mt5AutoTradeSettings;
  status: Mt5Status;
  /** Trades the engine opened today, newest first. */
  trades: Mt5AutoTradeTrade[];
  openPositions: Mt5Position[];
  todayCount: number;
  lastScanAt?: string;
  message: string;
}

export interface Mt5LoginRequest {
  login: string;
  password: string;
  server: string;
  broker?: string;
}

export interface Mt5ActionResult {
  ok: boolean;
  message: string;
  status: Mt5Status;
}

export interface TradeHistoryResponse {
  generatedAt: string;
  trades: TradeRecord[];
  mt5: Mt5Status;
}

export type StatisticsRange =
  | "all"
  | "1y"
  | "6m"
  | "3m"
  | "1m"
  | "3w"
  | "1w"
  | "today";

export interface StatisticsSummary {
  generatedAt: string;
  range: StatisticsRange;
  scope: "signal" | "broker" | "both";
  totalAnalysed: number;
  totalValid: number;
  totalTriggered: number;
  totalWins: number;
  totalLosses: number;
  totalBreakeven: number;
  totalPending: number;
  totalCancelled: number;
  totalInvalidated: number;
  totalExpired: number;
  totalMissedEntry: number;
  winRate: number | null;
  profitFactor: number | null;
  grossProfit: number | null;
  grossLoss: number | null;
  netResult: number | null;
  averageRR: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  maxDrawdown: number | null;
  maxDrawdownPct: number | null;
  tradesPerWeek: number | null;
  averageHoldMs: number | null;
  bestInstrument: string | null;
  worstInstrument: string | null;
  totalBuy: number;
  totalSell: number;
  byModel: { model: string; total: number; wins: number; losses: number; netResult: number | null }[];
  byPair: { pair: string; total: number; wins: number; losses: number; netResult: number | null }[];
  byDirection: { direction: "bullish" | "bearish"; total: number; wins: number; losses: number; breakeven: number; winRate: number | null; netResult: number | null }[];
  equityCurve: { time: string; value: number }[];
  brokerProfit: number | null;
  brokerCommission: number | null;
  brokerSwap: number | null;
  brokerTradeCount: number;
}
