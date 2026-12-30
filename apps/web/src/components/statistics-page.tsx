"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { Mt5Status, StatisticsSummary } from "@veytrix/shared";
import {
  ColorType,
  LineSeries,
  createChart,
  type UTCTimestamp,
} from "lightweight-charts";
import { getStatistics } from "@/lib/statistics-api";
import { getMt5Status } from "@/lib/mt5-api";
import { VeytrixLoader } from "./veytrix-loader";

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

const TABS = [
  { value: "summary", label: "Summary" },
  { value: "pnl", label: "Profit & Loss" },
  { value: "longshort", label: "Long & Short" },
  { value: "symbols", label: "Symbols" },
] as const;

function fmt(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toFixed(digits);
}

function fmtMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "—";
  const minutes = Math.floor(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="stat-metric">
      <span className="stat-metric-label">{label}</span>
      <strong className="stat-metric-value">{value}</strong>
      {hint ? <span className="stat-metric-hint">{hint}</span> : null}
    </div>
  );
}

function EquityChart({ data }: { data: { time: string; value: number }[] }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    if (data.length < 2) return;

    const chart = createChart(ref.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "var(--text-secondary)",
        fontFamily: "Inter, system-ui, sans-serif",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "var(--border-subtle)" },
        horzLines: { color: "var(--border-subtle)" },
      },
      rightPriceScale: { borderColor: "var(--border)" },
      timeScale: { borderColor: "var(--border)", timeVisible: true, secondsVisible: false },
      crosshair: { vertLine: { color: "var(--accent)" }, horzLine: { color: "var(--accent)" } },
    });

    const series = chart.addSeries(LineSeries, {
      color: "var(--accent)",
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
    });

    const seen = new Map<number, number>();
    for (const point of data) {
      const time = Math.floor(Date.parse(point.time) / 1000);
      if (!Number.isFinite(time) || time <= 0) continue;
      seen.set(time, point.value);
    }
    const points = [...seen.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([time, value]) => ({ time: time as UTCTimestamp, value }));
    if (points.length >= 2) series.setData(points);
    chart.timeScale().fitContent();

    return () => chart.remove();
  }, [data]);

  if (data.length < 2) {
    return <div className="stat-empty">Not enough closed trades for a performance curve.</div>;
  }
  return <div ref={ref} className="stat-chart" aria-label="Performance curve" />;
}

function SourceBlock({
  title,
  subtitle,
  summary,
  unit,
  empty,
}: {
  title: string;
  subtitle: string;
  summary: StatisticsSummary | null;
  unit: string;
  empty: string;
}) {
  if (!summary || summary.totalAnalysed === 0) {
    return (
      <section className="stat-source">
        <div className="stat-source-head">
          <h2>{title}</h2>
          <p>{subtitle}</p>
        </div>
        <div className="stat-empty">{empty}</div>
      </section>
    );
  }

  return (
    <section className="stat-source">
      <div className="stat-source-head">
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      <div className="stat-metrics">
        <Metric label="Total analysed" value={String(summary.totalAnalysed)} />
        <Metric label="Closed trades" value={String(summary.totalValid)} />
        <Metric label="Winning trades" value={String(summary.totalWins)} />
        <Metric label="Losing trades" value={String(summary.totalLosses)} />
        <Metric label="Breakeven trades" value={String(summary.totalBreakeven)} />
        <Metric
          label="Win rate"
          value={summary.winRate == null ? "—" : `${summary.winRate}%`}
        />
        <Metric
          label="Profit factor"
          value={summary.profitFactor == null ? "—" : summary.profitFactor.toFixed(2)}
          hint="Gross profit ÷ gross loss"
        />
        <Metric
          label="Avg winning result"
          value={summary.averageWin == null ? "—" : `${fmt(summary.averageWin)} ${unit}`}
        />
        <Metric
          label="Avg losing result"
          value={summary.averageLoss == null ? "—" : `${fmt(summary.averageLoss)} ${unit}`}
        />
        <Metric
          label="Max drawdown"
          value={
            summary.maxDrawdown == null
              ? "—"
              : `${fmt(summary.maxDrawdown)} ${unit}${
                  summary.maxDrawdownPct != null ? ` · ${summary.maxDrawdownPct}%` : ""
                }`
          }
        />
        <Metric
          label="Trades per week"
          value={summary.tradesPerWeek == null ? "—" : summary.tradesPerWeek.toFixed(1)}
        />
        <Metric label="Avg holding time" value={fmtMs(summary.averageHoldMs)} />
      </div>
    </section>
  );
}

export function StatisticsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const from = searchParams.get("from");
  const backHref = from === "settings" ? "/settings" : "/history";
  const backLabel = from === "settings" ? "Back to Settings" : "Back to History";

  const [range, setRange] = useState<string>("all");
  const [tab, setTab] = useState<string>("summary");
  const [signal, setSignal] = useState<StatisticsSummary | null>(null);
  const [broker, setBroker] = useState<StatisticsSummary | null>(null);
  const [mt5, setMt5] = useState<Mt5Status | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      Promise.all([getStatistics(range, "signal"), getStatistics(range, "broker"), getMt5Status()])
        .then(([signalSummary, brokerSummary, status]) => {
          if (cancelled) return;
          setSignal(signalSummary);
          setBroker(brokerSummary);
          setMt5(status);
          setError(null);
        })
        .catch((err) => {
          if (cancelled) return;
          setSignal(null);
          setBroker(null);
          setError(err instanceof Error ? err.message : "Statistics unavailable.");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [range]);

  const rangeLabel = RANGES.find((item) => item.value === range)?.label ?? range;

  const signalDirectionRows = signal?.byDirection ?? [];
  const brokerDirectionRows = broker?.byDirection ?? [];
  const signalPairs = signal?.byPair ?? [];
  const brokerPairs = broker?.byPair ?? [];

  return (
    <div className="stat-room">
      <div className="stat-top">
        <Link href={backHref} className="stat-back" aria-label={backLabel}>
          ← {backLabel}
        </Link>
        <div className="stat-title-block">
          <h1>Statistics</h1>
          <p>
            Trading report · {rangeLabel}
            {mt5?.linked && mt5.account ? ` · MT5 ${mt5.account.login}` : ""}
          </p>
        </div>
        <label className="stat-range-wrap">
          <span className="sr-only">Date range</span>
          <select
            className="stat-range"
            value={range}
            onChange={(event) => setRange(event.target.value)}
            aria-label="Statistics date range"
          >
            {RANGES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="stat-tabs" role="tablist" aria-label="Statistics sections">
        {TABS.map((item) => (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={tab === item.value}
            className={`stat-tab${tab === item.value ? " on" : ""}`}
            onClick={() => setTab(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? <VeytrixLoader variant="inline" label="Loading statistics…" /> : null}
      {!loading && error ? <div className="home-empty" role="alert">{error}</div> : null}

      {!loading && !error ? (
        <>
          {tab === "summary" ? (
            <>
              <SourceBlock
                title="Veytrix analytical performance"
                subtitle="Calculated from Veytrix signals tracked against market prices. Values in pips."
                summary={signal}
                unit="p"
                empty="No Veytrix signal records in this range."
              />
              <section className="stat-source">
                <div className="stat-source-head">
                  <h2>MT5 broker performance</h2>
                  <p>
                    Calculated from verified broker executions, including realized P&L. Money values
                    require a linked account.
                  </p>
                </div>
                {!mt5?.linked ? (
                  <div className="stat-empty">
                    MT5 is not linked. Connect an account in Settings to see broker performance.
                  </div>
                ) : broker && broker.brokerTradeCount > 0 ? (
                  <div className="stat-metrics">
                    <Metric label="Broker trades" value={String(broker.brokerTradeCount)} />
                    <Metric
                      label="Gross profit"
                      value={
                        broker.grossProfit == null ? "—" : `${fmt(broker.grossProfit)}`
                      }
                    />
                    <Metric
                      label="Gross loss"
                      value={broker.grossLoss == null ? "—" : `${fmt(broker.grossLoss)}`}
                    />
                    <Metric
                      label="Net result"
                      value={broker.netResult == null ? "—" : `${fmt(broker.netResult)}`}
                    />
                    <Metric
                      label="Profit factor"
                      value={
                        broker.profitFactor == null ? "—" : broker.profitFactor.toFixed(2)
                      }
                    />
                    <Metric
                      label="Win rate"
                      value={broker.winRate == null ? "—" : `${broker.winRate}%`}
                    />
                    <Metric
                      label="Closed trades"
                      value={String(broker.totalValid)}
                    />
                    <Metric
                      label="Winning trades"
                      value={String(broker.totalWins)}
                    />
                    <Metric
                      label="Losing trades"
                      value={String(broker.totalLosses)}
                    />
                    <Metric
                      label="Breakeven trades"
                      value={String(broker.totalBreakeven)}
                    />
                    <Metric
                      label="Broker profit"
                      value={
                        broker.brokerProfit == null ? "—" : `${fmt(broker.brokerProfit)}`
                      }
                      hint="Sum of realized P&L"
                    />
                    <Metric
                      label="Commission"
                      value={
                        broker.brokerCommission == null ? "Unavailable" : `${fmt(broker.brokerCommission)}`
                      }
                    />
                    <Metric
                      label="Swap"
                      value={broker.brokerSwap == null ? "Unavailable" : `${fmt(broker.brokerSwap)}`}
                    />
                  </div>
                ) : (
                  <div className="stat-empty">
                    No MT5 trades in this range.
                  </div>
                )}
              </section>
            </>
          ) : null}

          {tab === "pnl" ? (
            <>
              <section className="stat-source">
                <div className="stat-source-head">
                  <h2>Veytrix profit & loss</h2>
                  <p>Values in pips. Performance curve uses closed trades in chronological order.</p>
                </div>
                {signal && signal.totalValid > 0 ? (
                  <>
                    <div className="stat-metrics">
                      <Metric label="Gross profit" value={`${fmt(signal.grossProfit)} p`} />
                      <Metric label="Gross loss" value={`${fmt(signal.grossLoss)} p`} />
                      <Metric
                        label="Net result"
                        value={`${signal.netResult != null && signal.netResult > 0 ? "+" : ""}${fmt(signal.netResult)} p`}
                      />
                      <Metric
                        label="Profit factor"
                        value={signal.profitFactor == null ? "—" : signal.profitFactor.toFixed(2)}
                      />
                      <Metric label="Avg winning result" value={`${fmt(signal.averageWin)} p`} />
                      <Metric label="Avg losing result" value={`${fmt(signal.averageLoss)} p`} />
                      <Metric
                        label="Max drawdown"
                        value={
                          signal.maxDrawdown == null
                            ? "—"
                            : `${fmt(signal.maxDrawdown)} p${
                                signal.maxDrawdownPct != null ? ` · ${signal.maxDrawdownPct}%` : ""
                              }`
                        }
                      />
                    </div>
                    <EquityChart data={signal.equityCurve} />
                  </>
                ) : (
                  <div className="stat-empty">No Veytrix closed trades in this range.</div>
                )}
              </section>

              <section className="stat-source">
                <div className="stat-source-head">
                  <h2>MT5 profit & loss</h2>
                  <p>Broker realized P&L only. No fabricated monetary values.</p>
                </div>
                {!mt5?.linked ? (
                  <div className="stat-empty">MT5 is not linked.</div>
                ) : broker && broker.brokerTradeCount > 0 ? (
                  <>
                    <div className="stat-metrics">
                      <Metric label="Gross profit" value={fmt(broker.grossProfit)} />
                      <Metric label="Gross loss" value={fmt(broker.grossLoss)} />
                      <Metric label="Net result" value={fmt(broker.netResult)} />
                      <Metric
                        label="Profit factor"
                        value={broker.profitFactor == null ? "—" : broker.profitFactor.toFixed(2)}
                      />
                      <Metric label="Broker profit" value={fmt(broker.brokerProfit)} />
                    </div>
                    <EquityChart data={broker.equityCurve} />
                  </>
                ) : (
                  <div className="stat-empty">No MT5 trades in this range.</div>
                )}
              </section>
            </>
          ) : null}

          {tab === "longshort" ? (
            <>
              <section className="stat-source">
                <div className="stat-source-head">
                  <h2>Veytrix long & short</h2>
                  <p>Buy and sell performance from tracked signals.</p>
                </div>
                {signal && signal.totalAnalysed > 0 ? (
                  <div className="stat-table-wrap">
                    <table className="stat-table">
                      <thead>
                        <tr>
                          <th>Direction</th>
                          <th>Trades</th>
                          <th>Wins</th>
                          <th>Losses</th>
                          <th>Breakeven</th>
                          <th>Win rate</th>
                          <th>Net</th>
                        </tr>
                      </thead>
                      <tbody>
                        {signalDirectionRows.map((row) => (
                          <tr key={row.direction}>
                            <td>{row.direction === "bullish" ? "BUY" : "SELL"}</td>
                            <td>{row.total}</td>
                            <td>{row.wins}</td>
                            <td>{row.losses}</td>
                            <td>{row.breakeven}</td>
                            <td>{row.winRate == null ? "—" : `${row.winRate}%`}</td>
                            <td>{fmt(row.netResult)} p</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="stat-empty">No Veytrix records in this range.</div>
                )}
              </section>

              <section className="stat-source">
                <div className="stat-source-head">
                  <h2>MT5 long & short</h2>
                  <p>Buy and sell performance from broker executions.</p>
                </div>
                {!mt5?.linked ? (
                  <div className="stat-empty">MT5 is not linked.</div>
                ) : broker && broker.brokerTradeCount > 0 ? (
                  <div className="stat-table-wrap">
                    <table className="stat-table">
                      <thead>
                        <tr>
                          <th>Direction</th>
                          <th>Trades</th>
                          <th>Wins</th>
                          <th>Losses</th>
                          <th>Breakeven</th>
                          <th>Win rate</th>
                          <th>Net</th>
                        </tr>
                      </thead>
                      <tbody>
                        {brokerDirectionRows.map((row) => (
                          <tr key={row.direction}>
                            <td>{row.direction === "bullish" ? "BUY" : "SELL"}</td>
                            <td>{row.total}</td>
                            <td>{row.wins}</td>
                            <td>{row.losses}</td>
                            <td>{row.breakeven}</td>
                            <td>{row.winRate == null ? "—" : `${row.winRate}%`}</td>
                            <td>{fmt(row.netResult)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="stat-empty">No MT5 trades in this range.</div>
                )}
              </section>
            </>
          ) : null}

          {tab === "symbols" ? (
            <>
              <section className="stat-source">
                <div className="stat-source-head">
                  <h2>Veytrix by symbol</h2>
                  <p>Total trades, wins, losses and net result in pips.</p>
                </div>
                {signalPairs.length > 0 ? (
                  <div className="stat-table-wrap">
                    <table className="stat-table">
                      <thead>
                        <tr>
                          <th>Symbol</th>
                          <th>Trades</th>
                          <th>Wins</th>
                          <th>Losses</th>
                          <th>Net (p)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {signalPairs
                          .slice()
                          .sort((a, b) => b.total - a.total)
                          .map((row) => (
                            <tr key={row.pair}>
                              <td>{row.pair}</td>
                              <td>{row.total}</td>
                              <td>{row.wins}</td>
                              <td>{row.losses}</td>
                              <td>{fmt(row.netResult)} p</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="stat-empty">No Veytrix symbols in this range.</div>
                )}
              </section>

              <section className="stat-source">
                <div className="stat-source-head">
                  <h2>MT5 by symbol</h2>
                  <p>Total trades, wins, losses and net result in broker currency.</p>
                </div>
                {!mt5?.linked ? (
                  <div className="stat-empty">MT5 is not linked.</div>
                ) : brokerPairs.length > 0 ? (
                  <div className="stat-table-wrap">
                    <table className="stat-table">
                      <thead>
                        <tr>
                          <th>Symbol</th>
                          <th>Trades</th>
                          <th>Wins</th>
                          <th>Losses</th>
                          <th>Net</th>
                        </tr>
                      </thead>
                      <tbody>
                        {brokerPairs
                          .slice()
                          .sort((a, b) => b.total - a.total)
                          .map((row) => (
                            <tr key={row.pair}>
                              <td>{row.pair}</td>
                              <td>{row.total}</td>
                              <td>{row.wins}</td>
                              <td>{row.losses}</td>
                              <td>{fmt(row.netResult)}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="stat-empty">No MT5 symbols in this range.</div>
                )}
              </section>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
