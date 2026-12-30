import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import type {
  Mt5AutoTradeSettings,
  Mt5AutoTradeState,
  Mt5AutoTradeTrade,
  Mt5OrderResult,
  Mt5Status,
  TradingSignal,
} from "@veytrix/shared";
import { SignalsService } from "../signals/signals.service";
import { Mt5BridgeService } from "./mt5-bridge.service";

const SCAN_MS = 90_000;
const LOG_LIMIT = 60;

const DEFAULT_SETTINGS: Mt5AutoTradeSettings = {
  enabled: false,
  riskPercent: 1,
  maxLot: 5,
  maxTradesPerDay: 3,
  maxOpenPositions: 2,
  styles: ["quick", "intraday"],
  minStrength: 70,
  magic: 770077,
};

function cleanNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function normSymbol(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function sameSymbol(a: string, b: string): boolean {
  const left = normSymbol(a);
  const right = normSymbol(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length >= 4 && right.length >= 4) {
    return left.startsWith(right) || right.startsWith(left);
  }
  return false;
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Auto trading for the linked MT5 account.
 *
 * The engine reads Veytrix setups and sends a market order to the MT5 bridge
 * for each ready setup that passes the rules: style allowed, strength at or
 * above the minimum, no open trade on the same symbol, daily and open trade
 * caps. The bridge sizes the lot from the risk percent and sets the stop loss
 * and take profit. Settings live in memory and are never written to disk.
 */
@Injectable()
export class AutoTradeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AutoTradeService.name);
  private settings: Mt5AutoTradeSettings = { ...DEFAULT_SETTINGS };
  private trades: Mt5AutoTradeTrade[] = [];
  private lastScanAt?: string;
  private message = "Auto trading is off. Turn it on to trade new Veytrix setups.";
  private scanning = false;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly mt5: Mt5BridgeService,
    private readonly signals: SignalsService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.scan(), SCAN_MS);
    // Do not keep the process alive only for the scan timer.
    (this.timer as { unref?: () => void }).unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  getSettings(): Mt5AutoTradeSettings {
    return { ...this.settings, styles: [...this.settings.styles] };
  }

  updateSettings(patch: Record<string, unknown>): Mt5AutoTradeSettings {
    const s = this.settings;
    const stylesRaw = patch.styles;
    const styles = Array.isArray(stylesRaw)
      ? (["quick", "intraday"] as const).filter((style) => stylesRaw.includes(style))
      : s.styles;
    this.settings = {
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : s.enabled,
      riskPercent: cleanNumber(patch.riskPercent, s.riskPercent, 0.1, 10),
      maxLot: cleanNumber(patch.maxLot, s.maxLot, 0.01, 100),
      maxTradesPerDay: Math.round(cleanNumber(patch.maxTradesPerDay, s.maxTradesPerDay, 1, 20)),
      maxOpenPositions: Math.round(
        cleanNumber(patch.maxOpenPositions, s.maxOpenPositions, 1, 20),
      ),
      styles: styles.length ? [...styles] : ["quick", "intraday"],
      minStrength: Math.round(cleanNumber(patch.minStrength, s.minStrength, 0, 100)),
      magic: Math.round(cleanNumber(patch.magic, s.magic, 1, 2_000_000_000)),
    };
    this.message = this.settings.enabled
      ? "Auto trading is on. The engine scans new setups every 90 seconds."
      : "Auto trading is off. Turn it on to trade new Veytrix setups.";
    return this.getSettings();
  }

  private todayCount(): number {
    const today = dayKey(new Date());
    return this.trades.filter(
      (trade) => trade.status === "filled" && dayKey(new Date(trade.openedAt)) === today,
    ).length;
  }

  async getState(): Promise<Mt5AutoTradeState> {
    const status = await this.mt5.status();
    const openPositions = status.linked ? await this.mt5.positions() : [];
    return {
      settings: this.getSettings(),
      status,
      trades: this.trades.slice(0, 30),
      openPositions,
      todayCount: this.todayCount(),
      lastScanAt: this.lastScanAt,
      message: this.message,
    };
  }

  /** Open one trade for a setup id from the current Veytrix signals. */
  async tradeSetup(signalId: string): Promise<Mt5OrderResult> {
    const id = String(signalId ?? "").trim();
    if (!id) throw new BadRequestException("A setup id is required.");
    const status = await this.mt5.status();
    if (!status.linked) {
      throw new BadRequestException("Link your MT5 account before trading.");
    }
    const signals = await this.signals.getSignals({ limit: 40 });
    const signal = signals.find((item) => item.id === id);
    if (!signal) {
      throw new BadRequestException(
        "This setup is no longer in the current signals. Refresh the signals page and try again.",
      );
    }
    const result = await this.execute(signal, status);
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  private canTrade(signal: TradingSignal, openSymbols: string[]): string | null {
    if (signal.type !== "setup") return "Not a setup.";
    if (signal.direction === "neutral") return "Direction is neutral.";
    if (!signal.entry || !signal.stopLoss) return "Setup has no entry or stop loss.";
    if (signal.entryStatus !== "ready") return "Price is not at the entry yet.";
    if (signal.setupStyle && !this.settings.styles.includes(signal.setupStyle)) {
      return `Style ${signal.setupStyle} is off.`;
    }
    const strength = signal.strength?.score ?? signal.confidence ?? 0;
    if (strength < this.settings.minStrength) {
      return `Signal strength ${Math.round(strength)} is below ${this.settings.minStrength}.`;
    }
    if (openSymbols.some((symbol) => sameSymbol(symbol, signal.instrument))) {
      return `A position on ${signal.instrument} is already open.`;
    }
    const lastAttempt = this.trades.find(
      (trade) => trade.setupId === signal.id && trade.status === "filled",
    );
    if (lastAttempt) return "This setup was already traded.";
    return null;
  }

  private async execute(
    signal: TradingSignal,
    status: Mt5Status,
  ): Promise<Mt5OrderResult> {
    const takeProfit = signal.takeProfit ?? signal.takeProfit3 ?? signal.takeProfit2;
    try {
      const result = await this.mt5.openTrade({
        symbol: signal.instrument,
        direction: signal.direction === "bearish" ? "bearish" : "bullish",
        stopLoss: signal.stopLoss ?? 0,
        takeProfit: takeProfit && takeProfit > 0 ? takeProfit : undefined,
        riskPercent: this.settings.riskPercent,
        maxLot: this.settings.maxLot,
        magic: this.settings.magic,
        comment: `Veytrix ${signal.setupStyle ?? "setup"}`.slice(0, 26),
      });
      this.pushTrade(signal, result, true);
      this.message = result.message;
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed: Mt5OrderResult = {
        ok: false,
        symbol: signal.instrument,
        message,
      };
      this.pushTrade(signal, failed, false);
      if (!status.linked) this.message = message;
      return failed;
    }
  }

  private pushTrade(signal: TradingSignal, result: Mt5OrderResult, filled: boolean): void {
    const trade: Mt5AutoTradeTrade = {
      id: `auto:${signal.id}:${Date.now()}`,
      ticket: result.ticket,
      symbol: result.symbol || signal.instrument,
      direction: signal.direction === "bearish" ? "bearish" : "bullish",
      setupId: signal.id,
      volume: result.volume,
      entry: result.price ?? signal.entry,
      stopLoss: result.stopLoss ?? signal.stopLoss,
      takeProfit: result.takeProfit ?? signal.takeProfit ?? signal.takeProfit3,
      riskPercent: this.settings.riskPercent,
      openedAt: new Date().toISOString(),
      status: filled ? "filled" : "rejected",
      message: result.message,
    };
    this.trades.unshift(trade);
    if (this.trades.length > LOG_LIMIT) this.trades.length = LOG_LIMIT;
  }

  /** One auto-trade scan. Also called by the timer. */
  async scan(): Promise<void> {
    if (!this.settings.enabled || this.scanning) return;
    this.scanning = true;
    try {
      const status = await this.mt5.status();
      if (!status.linked) {
        this.message = "Auto trading is on, but no MT5 account is linked or the bridge is offline.";
        return;
      }
      const openPositions = await this.mt5.positions();
      const openSymbols = openPositions.map((position) => position.symbol);
      let openCount = openPositions.length;
      const signals = await this.signals.getSignals({ limit: 40 });
      let opened = 0;

      for (const signal of signals) {
        if (this.todayCount() >= this.settings.maxTradesPerDay) break;
        if (openCount >= this.settings.maxOpenPositions) break;
        const reason = this.canTrade(signal, openSymbols);
        if (reason) continue;
        const result = await this.execute(signal, status);
        if (result.ok) {
          opened += 1;
          openCount += 1;
          openSymbols.push(result.symbol || signal.instrument);
          this.logger.log(
            `Auto trade opened: ${signal.instrument} ${signal.direction} (${signal.id})`,
          );
        } else {
          this.logger.warn(
            `Auto trade skipped for ${signal.instrument} (${signal.id}): ${result.message}`,
          );
        }
      }

      this.lastScanAt = new Date().toISOString();
      if (opened === 0) {
        this.message = `Auto trading is on. Last scan found no ready setup that passes your rules (${this.todayCount()}/${this.settings.maxTradesPerDay} trades today, ${openCount}/${this.settings.maxOpenPositions} open).`;
      } else {
        this.message = `Auto trading opened ${opened} trade${opened === 1 ? "" : "s"} (${this.todayCount()}/${this.settings.maxTradesPerDay} today).`;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Auto trade scan failed: ${message}`);
      this.message = `Auto trade scan failed: ${message}`;
      this.lastScanAt = new Date().toISOString();
    } finally {
      this.scanning = false;
    }
  }
}
