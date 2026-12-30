"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { TradeHistoryResponse, TradeOutcome, TradeRecord } from "@veytrix/shared";
import { getTradeHistory } from "@/lib/history-api";
import { VeytrixLoader } from "./veytrix-loader";
import { Mt5AccountPanel } from "./mt5-account-panel";

const RANGES = [
  { value: "all", label: "All time / 3 years" },
  { value: "1y", label: "1 year" },
  { value: "6m", label: "6 months" },
  { value: "3m", label: "3 months" },
  { value: "1m", label: "1 month" },
  { value: "3w", label: "3 weeks" },
  { value: "1w", label: "Last week" },
  { value: "today", label: "Today" },
] as const;

const OUTCOME_LABEL: Record<TradeOutcome, string> = {
  pending: "PENDING",
  active: "ACTIVE",
  tp1: "TP1 HIT",
  tp2: "TP2 HIT",
  tp3: "TP3 HIT",
  sl: "STOP LOSS HIT",
  breakeven: "BREAKEVEN",
  missed_entry: "MISSED ENTRY",
  cancelled: "CANCELLED",
  invalidated: "INVALIDATED",
  expired: "EXPIRED",
};

const OUTCOME_COLOR: Record<TradeOutcome, string> = {
  pending: "neutral",
  active: "neutral",
  tp1: "green",
  tp2: "green",
  tp3: "green",
  sl: "red",
  breakeven: "neutral",
  missed_entry: "amber",
  cancelled: "neutral",
  invalidated: "amber",
  expired: "amber",
};

function pipSize(price: number): number {
  if (price >= 1000) return 0.1;
  if (price >= 10) return 0.01;
  return 0.0001;
}

function pipsOf(trade: TradeRecord): number | null {
  if (typeof trade.resultPips === "number" && Number.isFinite(trade.resultPips)) {
    return trade.resultPips;
  }
  if ((trade.outcome === "pending" || trade.outcome === "active") || trade.closePrice == null) return null;
  const move =
    trade.direction === "bullish"
      ? trade.closePrice - trade.entry
      : trade.entry - trade.closePrice;
  return Math.round((move / pipSize(trade.entry)) * 10) / 10;
}

function fmtPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return String(value);
}

function fmtDateTime(iso: string | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const minutes = Math.floor(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

type Stats = {
  total: number;
  wins: number;
  losses: number;
  grossProfit: number;
  grossLoss: number;
  net: number;
  profitFactor: number | null;
  sharpe: number | null;
  recovery: number | null;
  maxDrawdown: number;
  maxDrawdownPct: number | null;
  tradesPerWeek: number | null;
  avgHoldMs: number | null;
  winRate: number | null;
};

export function computeStats(trades: TradeRecord[], range: string): Stats {
  const closed = trades
    .filter((trade) => trade.outcome !== "pending" && trade.outcome !== "active")
    .sort(
      (a, b) =>
        Date.parse(a.closedAt ?? a.openedAt) - Date.parse(b.closedAt ?? b.openedAt),
    );
  const values = closed
    .map((trade) => pipsOf(trade))
    .filter((value): value is number => value !== null);
  const grossProfit = values.filter((v) => v > 0).reduce((a, b) => a + b, 0);
  const grossLoss = values.filter((v) => v < 0).reduce((a, b) => a + b, 0);
  const net = grossProfit + grossLoss;
  const wins = values.filter((v) => v > 0).length;
  const losses = values.filter((v) => v < 0).length;

  let peak = 0;
  let cum = 0;
  let maxDrawdown = 0;
  for (const value of values) {
    cum += value;
    peak = Math.max(peak, cum);
    maxDrawdown = Math.max(maxDrawdown, peak - cum);
  }

  const mean = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const variance = values.length > 1
    ? values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1)
    : 0;
  const std = Math.sqrt(variance);

  const holds = closed
    .filter((trade) => trade.closedAt)
    .map((trade) => Date.parse(trade.closedAt as string) - Date.parse(trade.openedAt))
    .filter((ms) => Number.isFinite(ms) && ms >= 0);
  const avgHoldMs = holds.length
    ? holds.reduce((a, b) => a + b, 0) / holds.length
    : null;

  const rangeDays: Record<string, number> = {
    "3y": 365 * 3, "2y": 365 * 2, "1y": 365, "6m": 182, "3m": 91,
    "1m": 30, "3w": 21, "1w": 7, today: 1,
  };
  const days = rangeDays[range] ?? 365 * 3;

  return {
    total: closed.length,
    wins,
    losses,
    grossProfit: Math.round(grossProfit * 10) / 10,
    grossLoss: Math.round(grossLoss * 10) / 10,
    net: Math.round(net * 10) / 10,
    profitFactor:
      grossLoss !== 0
        ? Math.round((grossProfit / Math.abs(grossLoss)) * 100) / 100
        : grossProfit > 0
          ? null
          : 0,
    sharpe: std > 0 ? Math.round((mean / std) * 100) / 100 : null,
    recovery:
      maxDrawdown > 0 ? Math.round((net / maxDrawdown) * 100) / 100 : null,
    maxDrawdown: Math.round(maxDrawdown * 10) / 10,
    maxDrawdownPct: peak > 0 ? Math.round((maxDrawdown / peak) * 1000) / 10 : null,
    tradesPerWeek: closed.length ? Math.round((closed.length / days) * 7 * 10) / 10 : null,
    avgHoldMs,
    winRate: closed.length ? Math.round((wins / closed.length) * 1000) / 10 : null,
  };
}

function StatRow({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="hist-stat-row">
      <div>
        <strong>{label}</strong>
        {hint ? <span>{hint}</span> : null}
      </div>
      <b>{value}</b>
    </div>
  );
}

export function HistoryStatistics({
  trades,
  range,
  rangeLabel,
}: {
  trades: TradeRecord[];
  range: string;
  rangeLabel: string;
}) {
  const stats = useMemo(() => computeStats(trades, range), [trades, range]);
  const totalAbs = Math.abs(stats.grossProfit) + Math.abs(stats.grossLoss);
  const profitPct = totalAbs > 0 ? (stats.grossProfit / totalAbs) * 100 : 0;
  const netUp = stats.net >= 0;

  return (
    <section className="hist-report" aria-label="Trade statistics">
      <div className="hist-report-head">
        <div>
          <h2>Report</h2>
          <span>{rangeLabel} · {stats.total} closed trades</span>
        </div>
      </div>

      <div className="hist-report-ring-row">
        <div className="hist-ring-side">
          <span>Gross profit</span>
          <strong className="up">{stats.grossProfit.toFixed(1)} p</strong>
        </div>
        <div
          className="hist-ring"
          style={{
            background:
              totalAbs > 0
                ? `conic-gradient(var(--success, #00e5c0) 0% ${profitPct}%, var(--danger, #ff5c7a) ${profitPct}% 100%)`
                : "var(--surface-raised)",
          }}
        >
          <div className="hist-ring-core">
            <strong className={netUp ? "up" : "down"}>
              {stats.net > 0 ? "+" : ""}
              {stats.net.toFixed(1)}
            </strong>
            <span>Total · pips</span>
          </div>
        </div>
        <div className="hist-ring-side right">
          <span>Gross loss</span>
          <strong className="down">{stats.grossLoss.toFixed(1)} p</strong>
        </div>
      </div>

      <div className="hist-stat-list">
        <StatRow
          label="Profit factor"
          value={
            stats.profitFactor === null
              ? stats.grossProfit > 0
                ? "∞"
                : "0"
              : stats.profitFactor.toFixed(2)
          }
          hint="Gross profit ÷ gross loss"
        />
        <StatRow
          label="Sharpe ratio"
          value={stats.sharpe === null ? "—" : stats.sharpe.toFixed(2)}
          hint="Average result ÷ spread of results, per trade"
        />
        <StatRow
          label="Recovery factor"
          value={stats.recovery === null ? "—" : stats.recovery.toFixed(2)}
          hint="Net result ÷ max drawdown"
        />
        <StatRow
          label="Max drawdown"
          value={
            stats.maxDrawdown > 0
              ? `${stats.maxDrawdown.toFixed(1)} p${stats.maxDrawdownPct !== null ? ` · ${stats.maxDrawdownPct}%` : ""}`
              : "0 p"
          }
          hint="Largest fall from a result peak"
        />
        <div className="hist-stat-pair">
          <div>
            <span>Trades per week</span>
            <strong>{stats.tradesPerWeek === null ? "—" : stats.tradesPerWeek.toFixed(1)}</strong>
          </div>
          <div>
            <span>Average hold time</span>
            <strong>{stats.avgHoldMs === null ? "—" : fmtDuration(stats.avgHoldMs)}</strong>
          </div>
          <div>
            <span>Win rate</span>
            <strong>{stats.winRate === null ? "—" : `${stats.winRate}%`}</strong>
          </div>
          <div>
            <span>Wins / losses</span>
            <strong>{stats.wins} / {stats.losses}</strong>
          </div>
        </div>
      </div>
      <p className="hist-report-note">
        Results are shown in pips from Veytrix prices. Money values need a linked broker account.
      </p>
    </section>
  );
}

function outcomeClass(outcome: TradeOutcome): string {
  if (outcome === "tp1" || outcome === "tp2" || outcome === "tp3") return "win";
  if (outcome === "sl") return "loss";
  if (outcome === "missed_entry") return "miss";
  return "open";
}

function TradeRow({ trade }: { trade: TradeRecord }) {
  const [expanded, setExpanded] = useState(false);
  const pips = pipsOf(trade);
  const isBuy = trade.direction === "bullish";
  const color = OUTCOME_COLOR[trade.outcome];
  return (
    <article className={`hist-row ${isBuy ? "buy" : "sell"} hist-row-compact`}>
      <button
        type="button"
        className="hist-row-head"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <span className={`hist-result-dot ${color}`} aria-hidden="true" />
        <strong className="hist-row-symbol">{trade.symbol}</strong>
        <span className={`hist-dir ${isBuy ? "buy" : "sell"}`}>
          {isBuy ? "BUY" : "SELL"}
        </span>
        <span className={`hist-outcome ${outcomeClass(trade.outcome)}`}>
          {OUTCOME_LABEL[trade.outcome]}
        </span>
        <span className="hist-row-chevron" aria-hidden="true">
          {expanded ? "▴" : "▾"}
        </span>
      </button>
      {expanded && (
        <div className="hist-row-details">
          <div className="hist-row-grid">
            <div>
              <span>Opened</span>
              <strong>{fmtDateTime(trade.openedAt)}</strong>
            </div>
            <div>
              <span>Closed</span>
              <strong>{fmtDateTime(trade.closedAt)}</strong>
            </div>
            <div>
              <span>Entry price</span>
              <strong>{fmtPrice(trade.entry)}</strong>
            </div>
            <div>
              <span>Exit price</span>
              <strong>{fmtPrice(trade.closePrice)}</strong>
            </div>
            <div>
              <span>Stop loss</span>
              <strong>{fmtPrice(trade.stopLoss)}</strong>
            </div>
            <div>
              <span>Take profit 1</span>
              <strong>{fmtPrice(trade.takeProfit1)}</strong>
            </div>
            <div>
              <span>Take profit 2</span>
              <strong>{fmtPrice(trade.takeProfit2)}</strong>
            </div>
            <div>
              <span>Take profit 3</span>
              <strong>{fmtPrice(trade.takeProfit3)}</strong>
            </div>
            <div>
              <span>Result</span>
              <strong className={pips != null && pips > 0 ? "up" : pips != null && pips < 0 ? "down" : ""}>
                {pips != null ? `${pips > 0 ? "+" : ""}${pips} p` : "—"}
              </strong>
            </div>
            <div>
              <span>Timeframe</span>
              <strong>{trade.timeframe}</strong>
            </div>
            <div>
              <span>Signal source</span>
              <strong>
                {trade.source === "mt5" ? "MT5" : "Veytrix"}
                {trade.source === "veytrix" && trade.executedOnMt5 ? " · MT5" : ""}
              </strong>
            </div>
            <div>
              <span>Execution status</span>
              <strong>{trade.outcome === "pending" || trade.outcome === "active" ? "Open" : "Closed"}</strong>
            </div>
          </div>
          {trade.note ? <p className="hist-row-note">{trade.note}</p> : null}
        </div>
      )}
    </article>
  );
}

export function HistoryPage() {
  const [range, setRange] = useState<string>("all");
  const [data, setData] = useState<TradeHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showLink, setShowLink] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      void getTradeHistory(range)
        .then((response) => {
          if (cancelled) return;
          setData(response);
          setError(null);
        })
        .catch((err) => {
          if (cancelled) return;
          setData(null);
          setError(err instanceof Error ? err.message : "History is unavailable.");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [range, refreshKey]);

  const trades = data?.trades ?? [];
  const mt5Trades = trades.filter((trade) => trade.source === "mt5");
  const veytrixTrades = trades.filter((trade) => trade.source === "veytrix");
  const rangeLabel = RANGES.find((item) => item.value === range)?.label ?? range;

  return (
    <div className="hist-screen">
      <div className="hist-top">
        <div>
          <h1>History</h1>
          <p>Veytrix {rangeLabel.toLowerCase()} · {trades.length} trades</p>
        </div>
        <Link href="/statistics?from=history" className="hist-stats-btn" aria-label="Open statistics">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 19V12M9 19V5M14 19v-7M19 19V9" />
          </svg>
          Statistics
        </Link>
      </div>

      <div className="hist-ranges" role="tablist" aria-label="History range">
        {RANGES.map((item) => (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={range === item.value}
            className={`hist-range${range === item.value ? " on" : ""}`}
            onClick={() => setRange(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? <VeytrixLoader variant="inline" label="Loading history…" /> : null}
      {!loading && error ? (
        <div className="home-empty" role="alert">{error}</div>
      ) : null}

      {!loading && !error ? (
        <>
          <section className="hist-group" aria-label="MT5 history">
            <div className="hist-group-head">
              <h2>MT5 history</h2>
              <div className="hist-group-tools">
                {data && !data.mt5.linked ? (
                  <button
                    type="button"
                    className={`hist-link-btn${showLink ? " on" : ""}`}
                    aria-expanded={showLink}
                    onClick={() => setShowLink((value) => !value)}
                  >
                    {showLink ? "Close" : "Link MT5 account"}
                  </button>
                ) : null}
                <span>{mt5Trades.length}</span>
              </div>
            </div>
            {data?.mt5.message ? (
              <p className="hist-group-note">{data.mt5.message}</p>
            ) : null}
            {showLink && data && !data.mt5.linked ? (
              <Mt5AccountPanel
                autoOpen
                onLinked={() => {
                  setShowLink(false);
                  setRefreshKey((key) => key + 1);
                }}
              />
            ) : null}
            {mt5Trades.length === 0 ? (
              <div className="hist-empty">No MT5 trades in this range.</div>
            ) : (
              mt5Trades.map((trade) => <TradeRow key={trade.id} trade={trade} />)
            )}
          </section>

          <section className="hist-group" aria-label="Veytrix history">
            <div className="hist-group-head">
              <h2>Veytrix history</h2>
              <span>{veytrixTrades.length}</span>
            </div>
            <p className="hist-group-note">
              All Veytrix signals in this range. This includes trades that Veytrix auto-trades on MT5.
            </p>
            {veytrixTrades.length === 0 ? (
              <div className="hist-empty">
                No Veytrix trades in this range yet. Veytrix records a trade when a signal entry is filled.
              </div>
            ) : (
              veytrixTrades.map((trade) => <TradeRow key={trade.id} trade={trade} />)
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
