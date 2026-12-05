import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import type { ChartTimeframe, MarketCandle, MarketDataStatus, MarketInstrument, MarketQuote } from "@veytrix/shared";
import type { MarketDataProvider } from "./market-data-provider";
import { BinanceMarketDataProvider } from "./binance-market-data.provider";
import { TiingoMarketDataProvider } from "./tiingo-market-data.provider";

@Injectable()
export class CompositeMarketDataProvider implements MarketDataProvider {
  private readonly logger = new Logger(CompositeMarketDataProvider.name);
  constructor(private readonly tiingo: TiingoMarketDataProvider, private readonly binance: BinanceMarketDataProvider) {}

  async getStatus(): Promise<MarketDataStatus> {
    const [fx, crypto] = await Promise.all([this.tiingo.getStatus(), this.binance.getStatus()]);
    const connected = fx.state === "connected" || crypto.state === "connected";
    const message = `Forex/metals: ${fx.state} — ${fx.message} Crypto: ${crypto.state} — ${crypto.message}`;
    if (connected) return { state: "connected", provider: "Tiingo + Binance", message, updatedAt: new Date().toISOString(), delayed: Boolean(fx.delayed || crypto.delayed) };
    if (fx.state === "unconfigured" && crypto.state === "unconfigured") return { state: "unconfigured", provider: null, message };
    return { state: "disconnected", provider: "Tiingo + Binance", message };
  }

  async getInstruments(): Promise<readonly MarketInstrument[]> {
    const [fx, crypto] = await Promise.all([this.tiingo.getInstruments?.() ?? [], this.binance.getInstruments?.() ?? []]);
    return [...fx, ...crypto];
  }

  async getQuotes(): Promise<readonly MarketQuote[]> {
    const results = await Promise.allSettled([this.tiingo.getQuotes(), this.binance.getQuotes()]);
    const quotes = results.flatMap((result) => result.status === "fulfilled" ? [...result.value] : []);
    for (const result of results) if (result.status === "rejected") this.logger.warn("One market-data provider failed; retaining quotes from the other provider.", result.reason);
    if (quotes.length) return quotes;
    const reason = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    throw new ServiceUnavailableException({ code: "MARKET_DATA_QUOTES_UNAVAILABLE", message: reason?.reason instanceof Error ? reason.reason.message : "Neither Tiingo nor Binance returned market quotes." });
  }

  getHistory(instrument: string, timeframe: ChartTimeframe): Promise<readonly MarketCandle[]> {
    const symbol = instrument.toUpperCase();
    const isCrypto = ["BTCUSD", "ETHUSD", "BNBUSD", "SOLUSD", "XRPUSD", "LTCUSD", "BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT", "LTCUSDT"].includes(symbol);
    return isCrypto ? this.binance.getHistory(instrument, timeframe) : this.tiingo.getHistory?.(instrument, timeframe) ?? Promise.resolve([]);
  }
}
