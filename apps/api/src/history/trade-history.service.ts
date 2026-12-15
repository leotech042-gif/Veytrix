import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TradeOutcome, TradeRecord, TradingSignal } from "@veytrix/shared";

const MAX_AGE_MS = 3 * 365 * 24 * 60 * 60 * 1000;
const OPEN_EXPIRY_MS = 72 * 60 * 60 * 1000;

function keyOf(symbol: string, timeframe: string, direction: string): string {
  return `${symbol.toUpperCase()}:${timeframe}:${direction}`;
}

function pipSize(price: number): number {
  if (price >= 1000) return 0.1;
  if (price >= 100) return 0.01;
  if (price >= 10) return 0.01;
  return 0.0001;
}

/**
 * Keeps a history of every Veytrix setup and its outcome.
 * Outcomes: tp, sl, break_even (after TP1 hit) and missed_entry.
 */
@Injectable()
export class TradeHistoryService implements OnModuleDestroy {
  private readonly logger = new Logger(TradeHistoryService.name);
  private readonly records = new Map<string, TradeRecord>();
  private readonly active = new Map<string, string>();
  private readonly file =
    process.env.TRADE_HISTORY_FILE?.trim() ||
    join(process.cwd(), "data", "trade-history.json");
  private saveTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.load();
  }

  list(): TradeRecord[] {
    return [...this.records.values()].sort(
      (a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt),
    );
  }

  /** Call on every signal scan with the live price. */
  observe(signal: TradingSignal, price: number | undefined): void {
    if (
      signal.type !== "setup" ||
      signal.entry === undefined ||
      signal.stopLoss === undefined ||
      signal.takeProfit1 === undefined ||
      signal.direction === "neutral"
    ) {
      return;
    }
    const now = Date.now();
    const key = keyOf(signal.instrument, signal.timeframe, signal.direction);
    let record = this.active.has(key)
      ? this.records.get(this.active.get(key) as string)
      : undefined;

    if (!record) {
      record = {
        id: `vx:${key}:${now}`,
        source: "veytrix",
        symbol: signal.instrument.toUpperCase(),
        direction: signal.direction,
        timeframe: signal.timeframe,
        entry: signal.entry,
        stopLoss: signal.stopLoss,
        initialStopLoss: signal.stopLoss,
        takeProfit1: signal.takeProfit1,
        takeProfit2: signal.takeProfit2,
        takeProfit3: signal.takeProfit3,
        openedAt: new Date(now).toISOString(),
        outcome: "open",
        breakEven: false,
        confidence: signal.confidence,
        note: signal.newsPlay ? "News play window" : undefined,
      };
      this.records.set(record.id, record);
      this.active.set(key, record.id);
      this.prune(now);
      this.scheduleSave();
    }

    if (!record.filledAt) {
      // Pending entry: keep the newest level set until price reaches the entry.
      record.entry = signal.entry;
      record.stopLoss = signal.stopLoss;
      record.initialStopLoss = signal.stopLoss;
      record.takeProfit1 = signal.takeProfit1;
      record.takeProfit2 = signal.takeProfit2;
      record.takeProfit3 = signal.takeProfit3;
      const risk = Math.max(Math.abs(record.entry - record.stopLoss), 1e-9);
      if (price !== undefined && price > 0) {
        const nearEntry =
          record.direction === "bullish"
            ? price <= record.entry + risk * 0.25
            : price >= record.entry - risk * 0.25;
        const tp1 = record.takeProfit1 ?? null;
        const pastTp1 =
          tp1 !== null &&
          (record.direction === "bullish" ? price >= tp1 : price <= tp1);
        if (nearEntry) {
          record.filledAt = new Date(now).toISOString();
        } else if (pastTp1) {
          this.close(record, "missed_entry", tp1 as number, now);
          return;
        }
      }
      if (!record.filledAt && now - Date.parse(record.openedAt) > OPEN_EXPIRY_MS) {
        this.close(record, "missed_entry", price ?? record.entry, now);
        return;
      }
      return;
    }

    if (price === undefined || price <= 0) return;
    const bull = record.direction === "bullish";
    const tp3 = record.takeProfit3 ?? null;
    const hitTp3 = tp3 !== null && (bull ? price >= tp3 : price <= tp3);

    if (!record.breakEven) {
      const tp1 = record.takeProfit1 ?? null;
      const hitTp1 =
        tp1 !== null && (bull ? price >= tp1 : price <= tp1);
      if (hitTp1) {
        record.breakEven = true;
        record.tp1HitAt = new Date(now).toISOString();
        record.stopLoss = record.entry;
      } else {
        const hitSl = bull
          ? price <= record.stopLoss
          : price >= record.stopLoss;
        if (hitSl) {
          this.close(record, "sl", record.stopLoss, now);
          return;
        }
      }
    }

    if (hitTp3) {
      this.close(record, "tp", tp3 as number, now);
      return;
    }
    if (record.breakEven) {
      const hitEntry = bull ? price <= record.entry : price >= record.entry;
      if (hitEntry) {
        this.close(record, "break_even", record.entry, now);
      }
    }
  }

  onModuleDestroy(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.save();
  }

  private close(
    record: TradeRecord,
    outcome: TradeOutcome,
    closePrice: number,
    now: number,
  ): void {
    record.outcome = outcome;
    record.closePrice = closePrice;
    record.closedAt = new Date(now).toISOString();
    const risk = Math.abs(record.entry - (record.initialStopLoss ?? record.stopLoss));
    const move =
      record.direction === "bullish"
        ? closePrice - record.entry
        : record.entry - closePrice;
    record.resultPips = Math.round((move / pipSize(record.entry)) * 10) / 10;
    record.resultR = risk > 0 ? Math.round((move / risk) * 100) / 100 : null;
    for (const [key, id] of this.active) {
      if (id === record.id) this.active.delete(key);
    }
    this.scheduleSave();
  }

  private prune(now: number): void {
    for (const [id, record] of this.records) {
      if (now - Date.parse(record.openedAt) > MAX_AGE_MS) {
        this.records.delete(id);
        for (const [key, activeId] of this.active) {
          if (activeId === id) this.active.delete(key);
        }
      }
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, 1500);
    this.saveTimer.unref?.();
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify([...this.records.values()]), "utf8");
    } catch (error) {
      this.logger.warn(
        `Unable to save trade history: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private load(): void {
    try {
      if (!existsSync(this.file)) return;
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (!Array.isArray(parsed)) return;
      for (const raw of parsed) {
        if (typeof raw !== "object" || raw === null) continue;
        const record = raw as TradeRecord;
        if (
          typeof record.id !== "string" ||
          typeof record.symbol !== "string" ||
          typeof record.openedAt !== "string" ||
          typeof record.entry !== "number"
        ) {
          continue;
        }
        this.records.set(record.id, record);
        if (record.outcome === "open") {
          this.active.set(
            keyOf(record.symbol, record.timeframe, record.direction),
            record.id,
          );
        }
      }
    } catch (error) {
      this.logger.warn(
        `Unable to load trade history: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
