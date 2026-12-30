"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { SignalProviderStatus, TradingSignal, SignalDirection } from "@veytrix/shared";
import {
  getMarketQuotes,
  getSignalBiasBoard,
  getSignalStatus,
  getSignals,
} from "@/lib/market-data-api";
import { useMarketFavorites } from "./market-watch";
import { VeytrixLoader } from "./veytrix-loader";

const PREFERRED_PAIRS = [
  "XAUUSD", "EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "XAGUSD", "GBPJPY",
];

function isSignalStatus(value: unknown): value is SignalProviderStatus {
  if (typeof value !== "object" || value === null) return false;
  const status = value as Record<string, unknown>;
  return (
    typeof status.message === "string" &&
    ((status.state === "unconfigured" && status.provider === null) ||
      (status.state === "connected" && typeof status.provider === "string") ||
      (status.state === "disconnected" && typeof status.provider === "string"))
  );
}

function isTradingSignal(value: unknown): value is TradingSignal {
  if (typeof value !== "object" || value === null) return false;
  const signal = value as Record<string, unknown>;
  return (
    typeof signal.id === "string" &&
    typeof signal.instrument === "string" &&
    (signal.type === "setup" || signal.type === "bias") &&
    (signal.direction === "bullish" ||
      signal.direction === "bearish" ||
      signal.direction === "neutral") &&
    typeof signal.confidence === "number" &&
    typeof signal.timeframe === "string" &&
    typeof signal.summary === "string"
  );
}

function sortSignals(list: TradingSignal[]): TradingSignal[] {
  return [...list].sort((a, b) => {
    if (a.type === "setup" && b.type !== "setup") return -1;
    if (b.type === "setup" && a.type !== "setup") return 1;
    return b.confidence - a.confidence;
  });
}

function fmt(n: number | undefined | null): string {
  if (n == null || Number.isNaN(n)) return "—";
  return String(n);
}

function biasLabel(value?: SignalDirection): string {
  if (value === "bullish") return "BULLISH";
  if (value === "bearish") return "BEARISH";
  return "NEUTRAL";
}

function biasClass(value?: SignalDirection): string {
  if (value === "bullish") return "buy";
  if (value === "bearish") return "sell";
  return "neutral";
}

function ConfidenceBars({ confidence }: { confidence: number }) {
  const value = Math.max(0, Math.min(100, Math.round(confidence)));
  const lit = Math.round((value / 100) * 5);
  return (
    <div className="vx-conf-bars" aria-label={`Confidence ${value}%`}>
      {Array.from({ length: 5 }).map((_, i) => (
        <span
          key={i}
          className={"vx-conf-bar" + (i < lit ? " lit" : "")}
          style={{ height: 6 + i * 3 }}
        />
      ))}
      <span className="vx-conf-pct">{value}%</span>
    </div>
  );
}

export function SignalsPage() {
  const router = useRouter();
  const { favorites: marketFavorites } = useMarketFavorites();
  const [status, setStatus] = useState<SignalProviderStatus | null>(null);
  const [signals, setSignals] = useState<TradingSignal[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"all" | "setup" | "bias">("all");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setRefreshing(true);
    setScanError(null);
    try {
      const st = await getSignalStatus();
      if (!isSignalStatus(st)) throw new Error("Invalid signal status response.");
      setStatus(st);
      if (st.state !== "connected") {
        setSignals([]);
        setScanError(st.message);
        return;
      }

      const quotes = await getMarketQuotes();
      const available = new Set(
        quotes.map((quote) => quote.instrument.toUpperCase()),
      );
      const requested = marketFavorites.length > 0
        ? marketFavorites.map((symbol) => symbol.toUpperCase())
        : PREFERRED_PAIRS.filter((symbol) => available.has(symbol));
      const pairs = (requested.length > 0
        ? requested
        : quotes.map((quote) => quote.instrument.toUpperCase())
      ).filter((symbol, index, all) => available.has(symbol) && all.indexOf(symbol) === index).slice(0, 8);

      if (pairs.length === 0) {
        setSignals([]);
        setScanError(
          marketFavorites.length > 0
            ? "Your watchlist has no current quotes from the connected provider. Check market-data access or choose instruments with available quotes."
            : "The connected provider has not returned any current quotes to scan.",
        );
        return;
      }

      const raw = await getSignals({ favorites: pairs, limit: 12 });
      if (!Array.isArray(raw) || !raw.every(isTradingSignal)) {
        throw new Error("The signal engine returned an invalid response.");
      }
      setSignals(sortSignals(raw));
      if (raw.length === 0) {
        setScanError("No directional bias or valid entry setup currently meets the analysis rules for the quoted instruments.");
      }
    } catch (e) {
      setSignals([]);
      setScanError(
        e instanceof Error
          ? e.message
          : "Signal scan failed. Check market-data access and the Veytrix API.",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [marketFavorites]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const q = query.trim().toLowerCase();
  const filtered = signals.filter((s) => {
    if (filter === "setup" && s.type !== "setup") return false;
    if (filter === "bias" && s.type !== "bias") return false;
    if (!q) return true;
    return (
      s.instrument.toLowerCase().includes(q) ||
      s.summary.toLowerCase().includes(q)
    );
  });
  const setups = filtered.filter((s) => s.type === "setup");
  const biases = filtered.filter((s) => s.type === "bias");
  const showSetups = filter === "all" || filter === "setup";
  const showBias = filter === "all" || filter === "bias";

  function viewChart(signal: TradingSignal) {
    // Keep a copy so the chart can still draw the setup if the next scan misses it.
    try {
      window.sessionStorage.setItem("veytrix.view-setup.v1", JSON.stringify(signal));
    } catch {
      /* ignore */
    }
    const params = new URLSearchParams();
    params.set("symbol", signal.instrument.toUpperCase());
    params.set("timeframe", signal.timeframe);
    params.set("setupId", signal.id);
    router.push(`/charts?${params.toString()}`);
  }

  return (
    <div className="sig-screen">
      <div className="sig-toolbar">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search pair or text…"
          aria-label="Search signals"
        />
        <button
          type="button"
          className="secondary-button"
          disabled={refreshing}
          onClick={() => void load()}
        >
          {refreshing ? "Scanning…" : "Rescan"}
        </button>
      </div>

      <div className="sig-filters">
        {(["all", "setup", "bias"] as const).map((f) => (
          <button
            key={f}
            type="button"
            className={`sig-filter${filter === f ? " on" : ""}`}
            onClick={() => setFilter(f)}
          >
            {f === "all" ? "All" : f === "setup" ? "Setups" : "Directional Bias"}
          </button>
        ))}
      </div>

      {status && status.state !== "connected" && (
        <div className="home-empty">{status.message}</div>
      )}
      {loading && <VeytrixLoader variant="inline" label="Loading signals…" />}
      {scanError && <div className="home-empty">{scanError}</div>}

      {!loading && !scanError && setups.length === 0 && biases.length === 0 && (
        <div className="home-empty">
          No valid setup or directional bias was returned. Check the pair scan and candle history.
        </div>
      )}

      {showSetups && (
        <div className="sig-card-grid">
          {setups.map((signal) => {
            const isBuy = signal.direction === "bullish";
            const isSell = signal.direction === "bearish";
            const dir = isBuy ? "BUY" : isSell ? "SELL" : "BIAS";
            const closed = signal.marketOpen === false;
            const styleLabel =
              signal.setupStyle === "quick" ? "QUICK ENTRY" : "INTRADAY";
            const entryStatus = signal.entryStatus ?? "pending";
            const tp1Hit = signal.tp1Hit === true;
            const tp2Hit = signal.tp2Hit === true;
            const tp3Hit = signal.tp3Hit === true;
            const setupStatus = tp3Hit
              ? "TP3 HIT · FULL TARGET"
              : tp2Hit
                ? "TP2 HIT · SL AT TP1"
                : tp1Hit
                  ? "TP1 HIT · BREAK EVEN"
                  : entryStatus === "ready"
                    ? `READY ${dir}`
                    : `PENDING ${dir}`;
            const tp1 = signal.takeProfit1 ?? signal.takeProfit;
            const tp2 = signal.takeProfit2;
            const tp3 = signal.takeProfit3 ?? signal.takeProfit;
            const score = Math.max(0, Math.min(100, Math.round(signal.strength?.score ?? signal.confidence)));
            const techText = signal.technicalExplanation?.trim();
            const fundText = signal.fundamentalExplanation?.trim();
            const summaryText = signal.summary?.trim();
            const biasNotes = signal.biasNotes ?? [];
            const factors = signal.strength?.factors ?? [];
            const confidenceFactors = signal.confidenceFactors ?? [];
            const hasTechnical = Boolean(techText || biasNotes.length > 0 || factors.length > 0);
            const hasFundamental = Boolean(fundText);
            const hasOther = Boolean(
              (summaryText && summaryText !== techText) ||
                signal.invalidation ||
                confidenceFactors.length > 0,
            );

            return (
              <article
                key={signal.id}
                className={`vx-sig-card ${isBuy ? "buy" : isSell ? "sell" : "neutral"}`}
              >
                <div className="vx-sig-head">
                  <span className="vx-sig-kind">
                    <span className="vx-sig-dot" />
                    {signal.instrument} · {signal.timeframe}
                  </span>
                  <span className={`vx-sig-status${closed ? " closed" : ""}`}>
                    {setupStatus}
                  </span>
                </div>

                <div className="vx-sig-title">
                  <strong>{signal.instrument}</strong>
                  <span className="vx-sig-tf">{styleLabel}</span>
                  <span className={`vx-sig-dir ${isBuy ? "buy" : isSell ? "sell" : "bias"}`}>
                    {dir}
                  </span>
                </div>

                <div className="vx-sig-grid">
                  <div><span>Entry</span><strong>{fmt(signal.entry)}</strong></div>
                  <div><span>Target</span><strong>{fmt(tp3)}</strong></div>
                  <div><span>Stop Loss</span><strong>{fmt(signal.stopLoss)}</strong></div>
                  <div><span>TP1</span><strong>{fmt(tp1)}</strong></div>
                  <div><span>TP2</span><strong>{fmt(tp2)}</strong></div>
                  <div><span>TP3</span><strong>{fmt(tp3)}</strong></div>
                  <div><span>R:R</span><strong>{signal.riskReward != null ? `1:${signal.riskReward}` : "—"}</strong></div>
                  <div><span>Risk</span><strong>{signal.riskPips != null ? `${signal.riskPips} pips` : "—"}</strong></div>
                  <div><span>Reward</span><strong>{signal.rewardPips != null ? `${signal.rewardPips} pips` : "—"}</strong></div>
                </div>

                <div className="vx-sig-conf-row">
                  <span className="vx-sig-conf-label">Confidence</span>
                  <ConfidenceBars confidence={signal.confidence} />
                </div>

                <div className="vx-strength-line-wrap">
                  <div className="vx-strength-meta">
                    <span className="vx-strength-class">SIGNAL STRENGTH</span>
                    <span className="vx-strength-grade">{signal.strength?.grade ?? ""}</span>
                  </div>
                  <div className="vx-strength-line">
                    <div className="vx-strength-track">
                      <div className={`vx-strength-fill ${isBuy ? "buy" : "sell"}`} style={{ width: `${score}%` }} />
                    </div>
                    <span className="vx-strength-pct">{score}%</span>
                  </div>
                </div>

                <button
                  type="button"
                  className="vx-view-chart"
                  onClick={() => viewChart(signal)}
                >
                  VIEW ON CHART
                </button>

                <details className="vx-sig-explain">
                  <summary>Learn more</summary>
                  <div className="vx-sig-explain-body">
                    {hasTechnical ? (
                      <section>
                        <h4>Technical</h4>
                        {techText ? <p>{techText}</p> : null}
                        {biasNotes.length > 0 ? (
                          <ul className="vx-sig-explain-list">
                            {biasNotes.map((note, i) => (
                              <li key={`${note.timeframe}-${i}`}>
                                <strong>{note.timeframe}</strong> {note.bias} — {note.note}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {factors.length > 0 ? (
                          <ul className="vx-sig-explain-list">
                            {factors.map((factor, i) => (
                              <li key={`factor-${i}`}>{factor}</li>
                            ))}
                          </ul>
                        ) : null}
                      </section>
                    ) : null}
                    {hasFundamental ? (
                      <section>
                        <h4>Fundamentals</h4>
                        <p>{fundText}</p>
                      </section>
                    ) : null}
                    {hasOther ? (
                      <section>
                        <h4>Other explanations</h4>
                        {summaryText && summaryText !== techText ? <p>{summaryText}</p> : null}
                        {signal.invalidation ? (
                          <p>
                            <strong>Invalidation:</strong> {signal.invalidation}
                          </p>
                        ) : null}
                        {confidenceFactors.length > 0 ? (
                          <ul className="vx-sig-explain-list">
                            {confidenceFactors.map((factor, i) => (
                              <li key={`cf-${i}`}>
                                <strong>{factor.category}</strong> {factor.points > 0 ? `+${factor.points}` : factor.points} — {factor.note}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </section>
                    ) : null}
                    {!hasTechnical && !hasFundamental && !hasOther ? (
                      <p>No extra explanation is available for this setup.</p>
                    ) : null}
                  </div>
                </details>
              </article>
            );
          })}
        </div>
      )}

      {showBias && <BiasBoard query={q} />}
    </div>
  );
}

/** Directional bias for the instruments on the user's watchlist. */
function BiasBoard({ query }: { query: string }) {
  const { favorites } = useMarketFavorites();
  const [rows, setRows] = useState<TradingSignal[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    const load = async () => {
      try {
        const list = await getSignalBiasBoard(1000);
        if (!active) return;
        setRows(Array.isArray(list) ? list : []);
        setError(null);
      } catch (e) {
        if (!active) return;
        setRows([]);
        setError(
          e instanceof Error ? e.message : "Directional bias is unavailable.",
        );
      } finally {
        if (active) setLoading(false);
        if (active) timer = window.setTimeout(load, 60_000);
      }
    };

    void load();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  const watchlistRows = favorites
    .map((symbol) => rows.find((row) => row.instrument.toUpperCase() === symbol.toUpperCase()))
    .filter((row): row is TradingSignal => Boolean(row));
  const needle = query.trim().toLowerCase();
  const filtered = watchlistRows.filter((row) =>
    !needle ||
    row.instrument.toLowerCase().includes(needle) ||
    row.summary.toLowerCase().includes(needle) ||
    (row.technicalExplanation ?? "").toLowerCase().includes(needle) ||
    (row.fundamentalExplanation ?? "").toLowerCase().includes(needle)
  );
  const visible = showAll ? filtered : filtered.slice(0, 60);
  const up = filtered.filter((row) => row.direction === "bullish").length;
  const down = filtered.filter((row) => row.direction === "bearish").length;

  if (loading) return <VeytrixLoader variant="inline" label="Loading directional bias…" />;
  if (error) return <div className="home-empty">{error}</div>;
  if (!rows.length) return null;

  return (
    <section className="sig-bias-block" aria-label="Directional bias board">
      <p className="sig-bias-note">
        DIRECTIONAL BIAS · WATCHLIST · {filtered.length} instruments · {up} bullish · {down} bearish
      </p>
      {favorites.length === 0 ? (
        <div className="home-empty">Add instruments to your Market Watch favourites to see their directional bias here.</div>
      ) : filtered.length === 0 ? (
        <div className="home-empty">No watchlist bias matches this filter or search.</div>
      ) : (
        <div className="news-pair-list">
          {visible.map((row) => {
            const tech = row.technicalExplanation?.trim();
            const fund = row.fundamentalExplanation?.trim();
            const isBuy = row.direction === "bullish";
            const isSell = row.direction === "bearish";
            const dirBias = row.directionalBias ?? row.direction;
            const fundBias = row.fundamentalBias ?? "neutral";
            return (
              <article key={row.id} className={`vx-sig-card ${isBuy ? "buy" : isSell ? "sell" : "neutral"}`}>
                <div className="vx-sig-head">
                  <span className="vx-sig-kind">BIAS · {row.timeframe}</span>
                  <span className={`news-pair-bias ${row.direction}`}>{row.direction.toUpperCase()}</span>
                </div>
                <div className="vx-sig-title">
                  <strong>{row.instrument}</strong>
                  <span className={`vx-sig-dir ${isBuy ? "buy" : isSell ? "sell" : "bias"}`}>{row.direction.toUpperCase()}</span>
                </div>
                <ConfidenceBars confidence={row.confidence} />
                <div className="vx-sig-bias-block">
                  <div className="vx-sig-bias">
                    <span className="vx-sig-bias-label">Directional Bias</span>
                    <span className={`vx-sig-bias-value ${biasClass(dirBias)}`}>{biasLabel(dirBias)}</span>
                  </div>
                  {tech && tech !== row.summary && <p className="vx-sig-bias-note">{tech}</p>}
                </div>
                <div className="vx-sig-bias-block">
                  <div className="vx-sig-bias">
                    <span className="vx-sig-bias-label">Fundamental Bias</span>
                    <span className={`vx-sig-bias-value ${biasClass(fundBias)}`}>{biasLabel(fundBias)}</span>
                  </div>
                  {fund && <p className="vx-sig-bias-note fund">Fundamental context: {fund}</p>}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {filtered.length > visible.length ? (
        <button
          type="button"
          className="sig-filter"
          onClick={() => setShowAll(true)}
        >
          Show all {filtered.length}
        </button>
      ) : null}
    </section>
  );
}
