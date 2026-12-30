import type {
  ChartTimeframe,
  MarketCandle,
  MarketDataStatus,
  MarketInstrument,
  MarketQuote,
} from "@veytrix/shared";

export const MARKET_DATA_PROVIDER = Symbol("MARKET_DATA_PROVIDER");

export interface MarketDataProvider {
  getStatus(): MarketDataStatus | Promise<MarketDataStatus>;
  getInstruments?(): Promise<readonly MarketInstrument[]>;
  getQuotes(): Promise<readonly MarketQuote[]>;
  /** Fast single-instrument quote used by the live chart. */
  getQuote?(instrument: string): Promise<MarketQuote | null>;
  getHistory?(
    instrument: string,
    timeframe: ChartTimeframe,
  ): Promise<readonly MarketCandle[]>;
}
