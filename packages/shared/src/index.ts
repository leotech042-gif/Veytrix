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

/** Setup holding style: short scalp, intraday or multi-day swing. */
export type SignalSetupStyle = "scalp" | "intraday" | "swing";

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
  /** "ready" when price is at the entry level; "pending" when it must retest it. */
  entryStatus?: "ready" | "pending";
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
  /** Stop loss has been moved to entry (break even). */
  breakEvenSet?: boolean;
  /** Setup is taken inside a high-impact news window. */
  newsPlay?: boolean;
}

export type TradeSource = "veytrix" | "mt5";
export type TradeOutcome = "tp" | "sl" | "break_even" | "missed_entry" | "open";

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
  tp1HitAt?: string;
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
