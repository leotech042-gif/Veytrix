import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import type {
  Mt5Account,
  Mt5ActionResult,
  Mt5BreakEvenAction,
  Mt5BreakEvenResult,
  Mt5LoginRequest,
  Mt5OrderRequest,
  Mt5OrderResult,
  Mt5Position,
  Mt5Status,
  Mt5WatchRequest,
  TradeOutcome,
  TradeRecord,
} from "@veytrix/shared";

type RawTrade = Record<string, unknown>;

type BridgeAccount = {
  login?: string | number;
  name?: string;
  server?: string;
  company?: string;
  currency?: string;
  balance?: number;
  equity?: number;
  marginFree?: number;
  leverage?: number;
  connectedAt?: string;
};

type BridgeStatusPayload = {
  ok?: boolean;
  connected?: boolean;
  account?: BridgeAccount | null;
};

type BridgeConnectPayload = {
  ok?: boolean;
  message?: string;
  error?: string;
  account?: BridgeAccount | null;
};

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:8765";

class BridgeError extends Error {
  constructor(
    message: string,
    readonly offline = false,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function num(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function iso(value: unknown): string | undefined {
  const asNumber = num(value);
  if (asNumber !== undefined) {
    // MT5 bridge timestamps are often Unix seconds.
    const ms = asNumber < 1e12 ? asNumber * 1000 : asNumber;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  const text = str(value);
  if (!text) return undefined;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * Connects the API to the Veytrix MT5 bridge (apps/mt5-bridge).
 * The bridge runs next to the MetaTrader 5 terminal, logs in with the user's
 * MT5 login, server and password, and returns account data and trade history.
 * The password passes through to the bridge and is never stored here.
 */
@Injectable()
export class Mt5BridgeService {
  private readonly logger = new Logger(Mt5BridgeService.name);
  private watchWarnAt = 0;

  private get baseUrl(): string {
    return (process.env.MT5_BRIDGE_URL?.trim() || DEFAULT_BRIDGE_URL).replace(
      /\/+$/,
      "",
    );
  }

  private get token(): string | undefined {
    return process.env.MT5_BRIDGE_TOKEN?.trim() || undefined;
  }

  private async request<T>(
    path: string,
    init: { method?: string; body?: unknown } = {},
    timeoutMs = 15_000,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? "GET",
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new BridgeError("The MT5 bridge is offline.", true);
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const body = payload as { message?: unknown; error?: unknown } | null;
      const message =
        str(body?.error) ?? str(body?.message) ?? `MT5 bridge error (HTTP ${response.status}).`;
      throw new BridgeError(message);
    }
    return payload as T;
  }

  private accountFrom(
    raw: BridgeAccount | null | undefined,
    fallback?: { server?: string; broker?: string },
  ): Mt5Account | undefined {
    if (!raw) return undefined;
    const login =
      typeof raw.login === "number" ? String(raw.login) : str(raw.login);
    if (!login) return undefined;
    return {
      login,
      name: str(raw.name),
      server: str(raw.server) ?? fallback?.server ?? "MT5",
      broker: fallback?.broker,
      company: str(raw.company),
      currency: str(raw.currency),
      balance: num(raw.balance),
      equity: num(raw.equity),
      marginFree: num(raw.marginFree),
      leverage: num(raw.leverage),
      connectedAt: str(raw.connectedAt) ?? new Date().toISOString(),
    };
  }

  async status(): Promise<Mt5Status> {
    try {
      const payload = await this.request<BridgeStatusPayload>("/status", {}, 6_000);
      if (payload.connected && payload.account) {
        const account = this.accountFrom(payload.account);
        if (account) {
          return {
            linked: true,
            bridgeReachable: true,
            account,
            message: `MT5 linked · Account ${account.login} · ${account.server}`,
          };
        }
      }
      return {
        linked: false,
        bridgeReachable: true,
        message:
          "MT5 bridge is online. Log in with your MT5 login, server and password to link your account.",
      };
    } catch (error) {
      const offline = error instanceof BridgeError && error.offline;
      if (offline) {
        return {
          linked: false,
          bridgeReachable: false,
          message:
            "The MT5 bridge is offline. Start the MT5 bridge on the trading PC, then log in.",
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        linked: false,
        bridgeReachable: true,
        message: `MT5 bridge answered with an error: ${message}`,
      };
    }
  }

  async login(input: Mt5LoginRequest): Promise<Mt5ActionResult> {
    const login = String(input.login ?? "").trim();
    const server = String(input.server ?? "").trim();
    const password = String(input.password ?? "");
    const broker = str(input.broker);

    if (!/^\d{3,20}$/.test(login)) {
      throw new BadRequestException("Enter your MT5 account number (digits only).");
    }
    if (!server) {
      throw new BadRequestException("Choose your broker or type the server name.");
    }
    if (!password) {
      throw new BadRequestException("Enter your MT5 password.");
    }

    try {
      const payload = await this.request<BridgeConnectPayload>(
        "/connect",
        { method: "POST", body: { login, password, server } },
        45_000,
      );
      if (payload.ok === false) {
        throw new BadRequestException(
          payload.error ?? payload.message ?? "MT5 login failed. Check your login, server and password.",
        );
      }
      const account = this.accountFrom(payload.account, { server, broker });
      if (!account) {
        throw new BadRequestException("MT5 did not return account data after login.");
      }
      return {
        ok: true,
        message: `MT5 account ${account.login} linked on ${account.server}.`,
        status: {
          linked: true,
          bridgeReachable: true,
          account,
          message: `MT5 linked · Account ${account.login} · ${account.server}`,
        },
      };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      if (error instanceof BridgeError && error.offline) {
        throw new BadRequestException(
          "The MT5 bridge is offline. Start the MT5 bridge on the trading PC and try again.",
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new BadRequestException(
        message.startsWith("MT5 login failed") ? message : `MT5 login failed: ${message}`,
      );
    }
  }

  /**
   * Register setup watches on the bridge. The bridge watches open positions
   * and sets their stop loss to entry when price reaches TP1.
   */
  async syncWatches(watches: Mt5WatchRequest[]): Promise<void> {
    if (!watches.length) return;
    try {
      await this.request<unknown>(
        "/watch",
        { method: "POST", body: { watches } },
        4_000,
      );
      this.watchWarnAt = 0;
    } catch (error) {
      if (Date.now() - this.watchWarnAt > 5 * 60_000) {
        this.watchWarnAt = Date.now();
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`MT5 break-even watch sync skipped: ${message}`);
      }
    }
  }

  /**
   * Signal tracking saw TP1 hit. Ask the bridge to move the stop loss of every
   * matching open position (same symbol and direction) to the setup entry.
   */
  async moveToBreakEven(input: {
    symbol: string;
    direction: "bullish" | "bearish";
    entry: number;
    takeProfit1: number;
  }): Promise<Mt5BreakEvenResult | null> {
    try {
      const payload = await this.request<
        Partial<Mt5BreakEvenResult> & { actions?: unknown; moved?: unknown }
      >(
        "/break-even",
        {
          method: "POST",
          body: {
            symbol: input.symbol,
            direction: input.direction,
            entry: input.entry,
            takeProfit1: input.takeProfit1,
          },
        },
        15_000,
      );
      const actions = Array.isArray(payload.actions)
        ? (payload.actions as Mt5BreakEvenAction[])
        : [];
      const moved = typeof payload.moved === "number" ? payload.moved : 0;
      const message =
        str(payload.message) ??
        (moved > 0
          ? `Break even set on ${moved} MT5 position${moved === 1 ? "" : "s"} for ${input.symbol}.`
          : `No MT5 position needed a break-even change for ${input.symbol}.`);
      if (moved > 0) {
        this.logger.log(
          `MT5 break even set on ${moved} position(s) for ${input.symbol} at ${input.entry}`,
        );
      }
      return { ok: payload.ok !== false, moved, actions, message };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`MT5 break-even request failed for ${input.symbol}: ${message}`);
      return null;
    }
  }

  /**
   * Place one market order on the linked MT5 account.
   * The bridge sizes the lot from riskPercent and sets the stop loss.
   */
  async openTrade(input: Mt5OrderRequest): Promise<Mt5OrderResult> {
    const symbol = String(input.symbol ?? "").trim().toUpperCase();
    if (!symbol) {
      throw new BadRequestException("The setup has no symbol.");
    }
    if (!(input.stopLoss > 0)) {
      throw new BadRequestException("The setup has no stop loss.");
    }
    try {
      const payload = await this.request<
        Partial<Mt5OrderResult> & { error?: unknown; ok?: boolean }
      >("/trade", { method: "POST", body: { ...input, symbol } }, 45_000);
      if (payload.ok === false) {
        throw new BadRequestException(
          str(payload.error) ?? payload.message ?? "MT5 rejected the order.",
        );
      }
      const message =
        str(payload.message) ??
        `Order placed on MT5 for ${symbol}${
          typeof payload.ticket === "number" ? ` (ticket ${payload.ticket})` : ""
        }.`;
      this.logger.log(message);
      return {
        ok: true,
        symbol: str(payload.symbol) ?? symbol,
        side: payload.side === "sell" ? "sell" : payload.side === "buy" ? "buy" : undefined,
        ticket: typeof payload.ticket === "number" ? payload.ticket : undefined,
        volume: typeof payload.volume === "number" ? payload.volume : undefined,
        price: typeof payload.price === "number" ? payload.price : undefined,
        stopLoss: typeof payload.stopLoss === "number" ? payload.stopLoss : undefined,
        takeProfit: typeof payload.takeProfit === "number" ? payload.takeProfit : undefined,
        retcode: typeof payload.retcode === "number" ? payload.retcode : undefined,
        message,
      };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      if (error instanceof BridgeError && error.offline) {
        throw new BadRequestException(
          "The MT5 bridge is offline. Start the bridge on the trading PC to trade.",
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new BadRequestException(`MT5 order failed: ${message}`);
    }
  }

  /** Read the open positions of the linked account. */
  async positions(): Promise<Mt5Position[]> {
    try {
      const payload = await this.request<{ positions?: unknown }>(
        "/positions",
        { method: "GET" },
        8_000,
      );
      const rows = Array.isArray(payload.positions) ? payload.positions : [];
      const out: Mt5Position[] = [];
      for (const row of rows) {
        if (typeof row !== "object" || row === null) continue;
        const item = row as Record<string, unknown>;
        const ticket = num(item.ticket);
        const symbol = str(item.symbol);
        const entry = num(item.entry);
        if (ticket === undefined || !symbol || entry === undefined) continue;
        out.push({
          ticket,
          symbol: symbol.toUpperCase(),
          direction: item.direction === "bearish" ? "bearish" : "bullish",
          volume: num(item.volume) ?? 0,
          entry,
          stopLoss: num(item.stopLoss) ?? 0,
          takeProfit: num(item.takeProfit) ?? 0,
          profit: num(item.profit) ?? 0,
          comment: str(item.comment),
        });
      }
      return out;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`MT5 positions request failed: ${message}`);
      return [];
    }
  }

  async logout(): Promise<Mt5ActionResult> {
    try {
      await this.request<unknown>("/disconnect", { method: "POST" }, 8_000);
    } catch (error) {
      this.logger.warn(
        `MT5 disconnect failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return {
      ok: true,
      message: "MT5 account disconnected.",
      status: await this.status(),
    };
  }

  async getHistory(): Promise<{ status: Mt5Status; trades: TradeRecord[] }> {
    const status = await this.status();
    if (!status.linked) return { status, trades: [] };

    try {
      const payload = await this.request<
        unknown[] | { trades?: unknown; positions?: unknown }
      >("/history?days=1095", { method: "GET" }, 30_000);
      const rows: unknown[] = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.trades)
          ? payload.trades
          : Array.isArray(payload?.positions)
            ? payload.positions
            : [];
      const trades = rows
        .map((row) => this.mapTrade(row))
        .filter((trade): trade is TradeRecord => trade !== null)
        .sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt));
      return {
        status: {
          ...status,
          message: `MT5 linked · Account ${status.account?.login ?? ""} · ${trades.length} trades read.`,
        },
        trades,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`MT5 history request failed: ${message}`);
      return {
        status: {
          ...status,
          message: `MT5 account is linked but history could not be read (${message}).`,
        },
        trades: [],
      };
    }
  }

  private mapTrade(raw: unknown): TradeRecord | null {
    if (typeof raw !== "object" || raw === null) return null;
    const row = raw as RawTrade;
    const symbol = str(row.symbol) ?? str(row.instrument) ?? str(row.pair);
    if (!symbol) return null;
    const dirText = (str(row.direction) ?? str(row.type) ?? "").toLowerCase();
    const isSell =
      dirText === "sell" || dirText === "bearish" || dirText === "short" || dirText === "1";
    const direction: TradeRecord["direction"] = isSell ? "bearish" : "bullish";
    const entry = num(row.entry ?? row.openPrice ?? row.priceOpen ?? row.price_open);
    const openedAt = iso(row.openedAt ?? row.openTime ?? row.time ?? row.open_time);
    if (entry === undefined || !openedAt) return null;
    const closePrice =
      num(row.closePrice ?? row.close_price ?? row.priceClose ?? row.price_close) ?? null;
    const closedAt =
      iso(row.closedAt ?? row.closeTime ?? row.close_time ?? row.time_c) ?? undefined;
    const profit = num(row.profit) ?? null;
    const outcomeText = (str(row.outcome) ?? "").toLowerCase();
    const legacyMap: Record<string, TradeOutcome> = {
      tp: "tp3",
      sl: "sl",
      break_even: "tp1",
      missed_entry: "missed_entry",
      open: closedAt ? "active" : "pending",
    };
    let outcome: TradeOutcome = closedAt ? "active" : "pending";
    if (outcomeText in legacyMap) {
      outcome = legacyMap[outcomeText];
    } else if (closedAt) {
      outcome =
        profit === null ? "tp3" : profit > 0 ? "tp3" : profit < 0 ? "sl" : "breakeven";
    }
    const riskRaw = num(row.resultR ?? row.rMultiple);
    const pipsRaw = num(row.resultPips ?? row.pips);
    return {
      id: `mt5:${str(row.id) ?? str(row.ticket) ?? `${symbol}-${openedAt}`}`,
      source: "mt5",
      symbol: symbol.toUpperCase(),
      direction,
      timeframe: str(row.timeframe) ?? "MT5",
      entry,
      stopLoss: num(row.stopLoss ?? row.sl) ?? 0,
      takeProfit1: num(row.takeProfit1 ?? row.tp1 ?? row.takeProfit ?? row.tp),
      takeProfit2: num(row.takeProfit2 ?? row.tp2),
      takeProfit3: num(row.takeProfit3 ?? row.tp3),
      openedAt,
      closedAt,
      closePrice,
      outcome,
      breakEven: row.breakEven === true || outcome === "breakeven" || outcome === "tp1",
      resultPips: pipsRaw ?? null,
      resultR: riskRaw ?? null,
      volume: num(row.volume ?? row.lots),
      profit,
      executedOnMt5: true,
      note: str(row.comment ?? row.note),
    };
  }
}
