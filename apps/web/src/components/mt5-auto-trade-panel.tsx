"use client";

import { useCallback, useEffect, useState } from "react";
import type { Mt5AutoTradeSettings, Mt5AutoTradeState } from "@veytrix/shared";
import {
  getAutoTradeState,
  runAutoTradeScan,
  updateAutoTradeSettings,
} from "@/lib/mt5-api";

const RISK_OPTIONS = ["0.25", "0.5", "1", "2", "3", "5"];
const LOT_OPTIONS = ["0.01", "0.05", "0.1", "0.25", "0.5", "1", "2", "5", "10"];
const TRADE_OPTIONS = ["1", "2", "3", "4", "5", "6", "8", "10"];

type StyleChoice = "both" | "quick" | "intraday";

function styleChoice(styles: Mt5AutoTradeSettings["styles"] | undefined): StyleChoice {
  const quick = styles?.includes("quick") ?? false;
  const intraday = styles?.includes("intraday") ?? false;
  if (quick && !intraday) return "quick";
  if (intraday && !quick) return "intraday";
  return "both";
}

function stylesFor(choice: StyleChoice): Mt5AutoTradeSettings["styles"] {
  if (choice === "quick") return ["quick"];
  if (choice === "intraday") return ["intraday"];
  return ["quick", "intraday"];
}

/** Keep a saved value that is not in the list, so the drop-down never looks empty. */
function withValue(list: string[], value: string): string[] {
  if (list.includes(value)) return list;
  return [...list, value].sort((a, b) => Number(a) - Number(b));
}

function timeLabel(value?: string): string {
  if (!value) return "not yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "not yet";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function num(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Auto trading rules for the linked MT5 account.
 * The API sizes the lot from the risk percent and sends the order to the
 * MT5 bridge. Settings are kept in API memory only.
 */
export function Mt5AutoTradePanel() {
  const [state, setState] = useState<Mt5AutoTradeState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await getAutoTradeState();
      setState(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Auto trading is unavailable.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(patch: Partial<Mt5AutoTradeSettings>) {
    setSaving(true);
    setError(null);
    try {
      const next = await updateAutoTradeSettings(patch);
      setState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the setting.");
    } finally {
      setSaving(false);
    }
  }

  async function scanNow() {
    setScanning(true);
    setError(null);
    try {
      const next = await runAutoTradeScan();
      setState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The scan failed.");
    } finally {
      setScanning(false);
    }
  }

  if (loading && !state) {
    return (
      <section className="mt5-panel" aria-label="Auto trading">
        <p className="mt5-help">Reading auto-trade settings…</p>
      </section>
    );
  }

  const settings = state?.settings;
  const linked = Boolean(state?.status.linked);
  const on = Boolean(settings?.enabled);
  const trades = state?.trades ?? [];

  return (
    <section className="mt5-panel" aria-label="Auto trading">
      <div className="mt5-head">
        <span className="set-ico" aria-hidden="true">
          ⚡
        </span>
        <div className="mt5-head-text">
          <strong>Auto trading</strong>
          <span>
            {linked
              ? `${state?.todayCount ?? 0} trades today · ${state?.openPositions.length ?? 0} open`
              : "Link your MT5 account first"}
          </span>
        </div>
        <span className={`badge-status ${on ? "on" : "off"}`}>{on ? "On" : "Off"}</span>
      </div>

      <div className="mt5-row">
        <div className="mt5-field">
          <label className="mt5-label" htmlFor="auto-risk">
            Risk per trade (% of balance)
          </label>
          <select
            id="auto-risk"
            className="mt5-input mt5-select"
            value={String(settings?.riskPercent ?? 1)}
            onChange={(event) => void save({ riskPercent: num(event.target.value, 1) })}
            disabled={!settings || saving}
          >
            {withValue(RISK_OPTIONS, String(settings?.riskPercent ?? 1)).map((risk) => (
              <option key={risk} value={risk}>
                {risk}%
              </option>
            ))}
          </select>
        </div>
        <div className="mt5-field">
          <label className="mt5-label" htmlFor="auto-max-lot">
            Max lot size
          </label>
          <select
            id="auto-max-lot"
            className="mt5-input mt5-select"
            value={String(settings?.maxLot ?? 5)}
            onChange={(event) => void save({ maxLot: num(event.target.value, 5) })}
            disabled={!settings || saving}
          >
            {withValue(LOT_OPTIONS, String(settings?.maxLot ?? 5)).map((lot) => (
              <option key={lot} value={lot}>
                {lot} {lot === "1" ? "lot" : "lots"}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mt5-row">
        <div className="mt5-field">
          <label className="mt5-label" htmlFor="auto-trades-day">
            Max trades per day
          </label>
          <select
            id="auto-trades-day"
            className="mt5-input mt5-select"
            value={String(settings?.maxTradesPerDay ?? 3)}
            onChange={(event) => void save({ maxTradesPerDay: num(event.target.value, 3) })}
            disabled={!settings || saving}
          >
            {withValue(TRADE_OPTIONS, String(settings?.maxTradesPerDay ?? 3)).map((count) => (
              <option key={count} value={count}>
                {count} {count === "1" ? "trade" : "trades"}
              </option>
            ))}
          </select>
        </div>
        <div className="mt5-field">
          <label className="mt5-label" htmlFor="auto-open">
            Max open trades
          </label>
          <select
            id="auto-open"
            className="mt5-input mt5-select"
            value={String(settings?.maxOpenPositions ?? 2)}
            onChange={(event) => void save({ maxOpenPositions: num(event.target.value, 2) })}
            disabled={!settings || saving}
          >
            {withValue(TRADE_OPTIONS, String(settings?.maxOpenPositions ?? 2)).map((count) => (
              <option key={count} value={count}>
                {count} open
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mt5-field">
        <label className="mt5-label" htmlFor="auto-style">
          Setups Veytrix may trade
        </label>
        <select
          id="auto-style"
          className="mt5-input mt5-select"
          value={styleChoice(settings?.styles)}
          onChange={(event) =>
            void save({ styles: stylesFor(event.target.value as StyleChoice) })
          }
          disabled={!settings || saving}
        >
          <option value="both">Both — quick and intraday</option>
          <option value="quick">Quick only</option>
          <option value="intraday">Intraday only</option>
        </select>
      </div>

      <div className="mt5-field">
        <span className="mt5-label">Minimum signal strength: {settings?.minStrength ?? 70}</span>
        <input
          className="mt5-range"
          type="range"
          min={0}
          max={100}
          step={5}
          value={settings?.minStrength ?? 70}
          onChange={(event) =>
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    settings: { ...prev.settings, minStrength: Number(event.target.value) },
                  }
                : prev,
            )
          }
          onPointerUp={() => void save({ minStrength: settings?.minStrength ?? 70 })}
          onKeyUp={() => void save({ minStrength: settings?.minStrength ?? 70 })}
          disabled={!settings || saving}
        />
      </div>

      {state?.message ? <p className="mt5-help">{state.message}</p> : null}
      <p className="mt5-help">
        Auto trading sends a market order to the bridge for each ready setup that passes
        these rules. The lot size comes from the risk percent and the stop distance. The
        bridge sets the stop loss and take profit. When TP1 is hit, the stop loss moves to
        entry.
      </p>
      <p className="mt5-help">Last scan: {timeLabel(state?.lastScanAt)}</p>

      {error ? (
        <p className="mt5-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="mt5-actions">
        <button
          type="button"
          className={`mt5-submit${on ? " danger" : ""}`}
          onClick={() => void save({ enabled: !on })}
          disabled={!settings || saving}
        >
          {on ? "Turn auto trading off" : "Turn auto trading on"}
        </button>
        <button
          type="button"
          className="mt5-ghost-btn"
          onClick={() => void scanNow()}
          disabled={!linked || scanning}
        >
          {scanning ? "Scanning…" : "Scan now"}
        </button>
        <button type="button" className="mt5-ghost-btn" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {trades.length ? (
        <div className="mt5-trade-list">
          <span className="mt5-label">Today and recent auto trades</span>
          {trades.slice(0, 8).map((trade) => (
            <div key={trade.id} className={`mt5-trade-row ${trade.status}`}>
              <strong>
                {trade.symbol} · {trade.direction === "bullish" ? "Buy" : "Sell"}
              </strong>
              <span>
                {trade.volume ? `${trade.volume} lots · ` : ""}
                {trade.entry ? `@ ${trade.entry} · ` : ""}
                {trade.status === "filled" ? "sent to MT5" : "not opened"}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
