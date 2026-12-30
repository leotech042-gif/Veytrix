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
  observe(
    signal: TradingSignal,
    price: number | undefined,
    high?: number,
    low?: number,
    atMs?: number,
  ): void {
    if (
      signal.type !== "setup" ||
      signal.entry === undefined ||
      signal.stopLoss === undefined ||
      signal.takeProfit1 === undefined ||
      signal.direction === "neutral"
    ) {
      return;
    }
    const now = atMs ?? Date.now();
    const key = keyOf(signal.instrument, signal.timeframe, signal.direction);
    let record = this.active.has(key)
      ? this.records.get(this.active.get(key) as string)
      : undefined;

    if (!record) {
      record = {
        id: `vx:${key}:${now}`,
        source: "veytrix",
        signalId: signal.id,
        symbol: signal.instrument.toUpperCase(),
        direction: signal.direction,
        timeframe: signal.timeframe,
        setupModel: signal.setupModel,
        entry: signal.entry,
        stopLoss: signal.stopLoss,
        initialStopLoss: signal.stopLoss,
        takeProfit1: signal.takeProfit1,
        takeProfit2: signal.takeProfit2,
        takeProfit3: signal.takeProfit3,
        openedAt: new Date(now).toISOString(),
        outcome: "pending",
        breakEven: false,
        confidence: signal.confidence,
        note: signal.newsPlay ? "News play window" : undefined,
      };
      this.records.set(record.id, record);
      this.active.set(key, record.id);
      this.prune(now);
      this.scheduleSave();
    } else {
      // Keep signal identity and model up to date without changing levels after fill.
      if (!record.signalId) record.signalId = signal.id;
      if (!record.setupModel) record.setupModel = signal.setupModel;
    }

    // Do not change original levels after the entry is filled.
    if (!record.filledAt) {
      record.takeProfit1 = signal.takeProfit1;
      record.takeProfit2 = signal.takeProfit2;
      record.takeProfit3 = signal.takeProfit3;
      // Only refresh entry/SL while still pending.
      record.entry = signal.entry;
      record.stopLoss = signal.stopLoss;
      record.initialStopLoss = signal.stopLoss;
    }

    const bull = record.direction === "bullish";
    const hi = high ?? price;
    const lo = low ?? price;
    if (price === undefined || price <= 0) {
      // Expiry check for pending entries.
      if (!record.filledAt && now - Date.parse(record.openedAt) > OPEN_EXPIRY_MS) {
        this.close(record, "expired", record.entry, now);
      }
      return;
    }

    if (!record.filledAt) {
      const risk = Math.max(Math.abs(record.entry - record.stopLoss), 1e-9);
      const nearEntry =
        bull ? price <= record.entry + risk * 0.25 : price >= record.entry - risk * 0.25;
      const tp1 = record.takeProfit1 ?? null;
      const pastTp1 =
        tp1 !== null && (bull ? (hi ?? price) >= tp1 : (lo ?? price) <= tp1);
      if (nearEntry) {
        record.filledAt = new Date(now).toISOString();
        record.outcome = "active";
      } else if (pastTp1) {
        this.close(record, "missed_entry", tp1 as number, now);
        return;
      }
      if (!record.filledAt && now - Date.parse(record.openedAt) > OPEN_EXPIRY_MS) {
        this.close(record, "expired", price, now);
        return;
      }
      return;
    }

    // Active trade: evaluate targets and stop loss using candle range.
    if (record.outcome !== "active") return;

    const tp1 = record.takeProfit1 ?? null;
    const tp2 = record.takeProfit2 ?? null;
    const tp3 = record.takeProfit3 ?? null;
    const sl = record.stopLoss;

    // Check stop loss.
    const slHit = bull ? (lo ?? price) <= sl : (hi ?? price) >= sl;
    // Check targets.
    const tp1Hit = tp1 !== null && (bull ? (hi ?? price) >= tp1 : (lo ?? price) <= tp1);
    const tp2Hit = tp2 !== null && (bull ? (hi ?? price) >= tp2 : (lo ?? price) <= tp2);
    const tp3Hit = tp3 !== null && (bull ? (hi ?? price) >= tp3 : (lo ?? price) <= tp3);

    // Ambiguous: SL and a TP in the same candle with no tick sequence.
    if (slHit && (tp1Hit || tp2Hit || tp3Hit)) {
      // Conservative: treat as stop loss hit.
      record.ambiguous = true;
      this.close(record, "sl", sl, now);
      return;
    }

    if (!record.breakEven && tp1Hit) {
      record.breakEven = true;
      record.tp1HitAt = new Date(now).toISOString();
      record.stopLoss = record.entry;
      // Record tp1 outcome only if no further target; otherwise continue.
    }

    if (slHit) {
      // If TP1 already hit, this is breakeven stop.
      if (record.breakEven && !tp2Hit && !tp3Hit) {
        this.close(record, "breakeven", record.entry, now);
        return;
      }
      this.close(record, "sl", sl, now);
      return;
    }

    if (tp3Hit) {
      record.tp3HitAt = new Date(now).toISOString();
      this.close(record, "tp3", tp3 as number, now);
      return;
    }
    if (tp2Hit && !record.tp2HitAt) {
      record.tp2HitAt = new Date(now).toISOString();
    }
    if (tp1Hit && !record.tp1HitAt) {
      record.tp1HitAt = new Date(now).toISOString();
    }

    // If TP2 hit but not TP3, keep active; store tp2 hit time.
    if (tp2Hit && !tp3Hit) {
      if (!record.tp2HitAt) record.tp2HitAt = new Date(now).toISOString();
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
    record.outcomeAt = new Date(now).toISOString();
    record.priceAtOutcome = closePrice;
    const risk = Math.abs(record.entry - (record.initialStopLoss ?? record.stopLoss));
    const move =
      record.direction === "bullish"
        ? closePrice - record.entry
        : record.entry - closePrice;
    record.resultPips = Math.round((move / pipSize(record.entry)) * 10) / 10;
    record.resultR = risk > 0 ? Math.round((move / risk) * 100) / 100 : null;
    record.timeToOutcomeMs = Math.max(0, now - Date.parse(record.openedAt));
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
      const legacyMap: Record<string, TradeOutcome> = {
        tp: "tp3",
        sl: "sl",
        break_even: "tp1",
        missed_entry: "missed_entry",
        open: "pending",
      };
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
        if (!(record.outcome in legacyMap) && !["pending","active","tp1","tp2","tp3","sl","breakeven","missed_entry","cancelled","invalidated","expired"].includes(record.outcome)) {
          record.outcome = "pending";
        }
        if (record.outcome in legacyMap) {
          record.outcome = legacyMap[record.outcome as string];
        }
        // Pending vs active based on filledAt.
        if (record.outcome === "pending" && record.filledAt) {
          record.outcome = "active";
        }
        if (record.outcome === "active" && !record.filledAt) {
          record.outcome = "pending";
        }
        this.records.set(record.id, record);
        if (record.outcome === "pending" || record.outcome === "active") {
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
