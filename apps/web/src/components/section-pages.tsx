"use client";

import { useState } from "react";
import type { ThemePreference } from "./theme-provider";
import { useHydrated, usePreferences } from "./theme-provider";
import { MarketWatch, useMarketFeed } from "./market-watch";
import { ChartTerminal } from "./chart-terminal";
import { SignalsPage } from "./signals-page";
import { FundamentalsPage } from "./fundamentals-page";
import { Dashboard } from "./dashboard";
import { HistoryPage } from "./history-page";
import { StatisticsPage } from "./statistics-page";
import Link from "next/link";
import { Mt5AccountPanel } from "./mt5-account-panel";
import { Mt5AutoTradePanel } from "./mt5-auto-trade-panel";

export function SectionPage({
  section,
  symbol = "",
  timeframe = "",
  setupId = "",
}: {
  section: string;
  symbol?: string;
  timeframe?: string;
  setupId?: string;
}) {
  if (section === "markets") return <MarketsSection />;
  if (section === "charts") return <ChartsSection symbol={symbol} timeframe={timeframe} setupId={setupId} />;
  if (section === "signals") return <SignalsPage />;
  if (section === "fundamentals") return <FundamentalsPage />;
  if (section === "history") return <HistoryPage />;
  if (section === "statistics") return <StatisticsPage />;
  if (section === "settings") return <SettingsPage />;
  if (section === "faq") return <FaqPage />;
  if (
    section === "privacy" ||
    section === "terms" ||
    section === "risk-disclosure"
  ) {
    return (
      <div className="page-heading">
        <h1>{section}</h1>
        <p className="home-empty">Legal copy is managed separately.</p>
      </div>
    );
  }
  return <Dashboard />;
}

function MarketsSection() {
  const feed = useMarketFeed();
  return (
    <div className="markets-screen-wrap">
      <MarketWatch feed={feed} />
    </div>
  );
}

function ChartsSection({ symbol, timeframe, setupId }: { symbol: string; timeframe?: string; setupId?: string }) {
  return <ChartTerminal initialSymbol={symbol} initialTimeframe={timeframe} initialSetupId={setupId} />;
}

function SettingsPage() {
  const { preferences, updatePreferences } = usePreferences();
  const feed = useMarketFeed();
  const hydrated = useHydrated();
  const [paper, setPaper] = useState(true);
  const [risk, setRisk] = useState("1");
  const [notif, setNotif] = useState(true);
  const [newsAlert, setNewsAlert] = useState(true);

  return (
    <div className="set-screen">
      <h2 className="set-group-title">Broker connection</h2>
      <Mt5AccountPanel autoOpen />
      <p className="set-hint">
        Log in with your MT5 login, broker server and password to link your account. Veytrix reads your MT5 history and can trade on the linked account through the MT5 bridge.
      </p>

      <h2 className="set-group-title">Auto trading</h2>
      <Mt5AutoTradePanel />

      <h2 className="set-group-title">Trading preferences</h2>
      <div className="set-card">
        <div className="set-row">
          <span className="set-ico">🛡</span>
          <div className="set-body">
            <strong>Account mode</strong>
            <span>Paper · no live balance</span>
          </div>
          <button
            type="button"
            className={`toggle${paper ? " on" : ""}`}
            aria-pressed={paper}
            onClick={() => setPaper((v) => !v)}
          />
        </div>
        <div className="set-row">
          <span className="set-ico">%</span>
          <div className="set-body">
            <strong>Risk per setup</strong>
            <span>Preference only</span>
          </div>
        </div>
        <div className="set-risk-pills">
          {["0.5", "1", "2"].map((r) => (
            <button
              key={r}
              type="button"
              className={`sig-filter${risk === r ? " on" : ""}`}
              onClick={() => setRisk(r)}
            >
              {r}%
            </button>
          ))}
        </div>
        <div className="set-row">
          <span className="set-ico">🔔</span>
          <div className="set-body">
            <strong>Signal notifications</strong>
            <span>Preference only</span>
          </div>
          <button
            type="button"
            className={`toggle${notif ? " on" : ""}`}
            aria-pressed={notif}
            onClick={() => setNotif((v) => !v)}
          />
        </div>
        <div className="set-row">
          <span className="set-ico">📅</span>
          <div className="set-body">
            <strong>High-impact news alerts</strong>
            <span>Watchlist currency events</span>
          </div>
          <button
            type="button"
            className={`toggle${newsAlert ? " on" : ""}`}
            aria-pressed={newsAlert}
            onClick={() => setNewsAlert((v) => !v)}
          />
        </div>
      </div>

      <h2 className="set-group-title">Appearance</h2>
      <div className="set-card">
        <div className="set-row">
          <span className="set-ico">◐</span>
          <div className="set-body">
            <strong>App theme</strong>
            <span>Shell only — does not change chart</span>
          </div>
          <div className="segmented-control" role="group">
            {(["light", "dark", "system"] as ThemePreference[]).map((theme) => (
              <button
                type="button"
                key={theme}
                className={
                  (hydrated ? preferences.theme : "system") === theme
                    ? "selected"
                    : ""
                }
                onClick={() => updatePreferences({ theme })}
              >
                {theme[0].toUpperCase() + theme.slice(1)}
              </button>
            ))}
          </div>
        </div>
        <div className="set-row">
          <span className="set-ico">▣</span>
          <div className="set-body">
            <strong>Chart color</strong>
            <span>Independent of app theme</span>
          </div>
          <div className="segmented-control" role="group">
            <button
              type="button"
              className={
                (hydrated ? preferences.chartBackground : "#ffffff") ===
                "#ffffff"
                  ? "selected"
                  : ""
              }
              onClick={() => updatePreferences({ chartBackground: "#ffffff" })}
            >
              White
            </button>
            <button
              type="button"
              className={
                (hydrated ? preferences.chartBackground : "#ffffff") ===
                "#0e141d"
                  ? "selected"
                  : ""
              }
              onClick={() => updatePreferences({ chartBackground: "#0e141d" })}
            >
              Dark
            </button>
          </div>
        </div>
        <div className="set-row">
          <span className="set-ico">◈</span>
          <div className="set-body">
            <strong>Market feed</strong>
            <span>
              {feed.status?.state === "connected"
                ? feed.status.provider
                : "Not linked"}
            </span>
          </div>
          <span
            className={`badge-status ${
              feed.status?.state === "connected" ? "on" : "off"
            }`}
          >
            {feed.status?.state === "connected" ? "On" : "Off"}
          </span>
        </div>
      </div>

      <h2 className="set-group-title">Statistics</h2>
      <div className="set-card">
        <Link href="/statistics?from=settings" className="set-row set-link-row" aria-label="Open statistics">
          <span className="set-ico">📊</span>
          <div className="set-body">
            <strong>Statistics</strong>
            <span>Trading report and performance</span>
          </div>
          <span className="set-chevron" aria-hidden="true">›</span>
        </Link>
      </div>
    </div>
  );
}

function FaqPage() {
  return (
    <div className="set-screen">
      <h2 className="set-group-title">FAQ</h2>
      <div className="set-card">
        <div className="set-row">
          <div className="set-body">
            <strong>Does Veytrix place trades?</strong>
            <span>No. Signals and charts are for analysis only.</span>
          </div>
        </div>
        <div className="set-row">
          <div className="set-body">
            <strong>Where does market data come from?</strong>
            <span>From the linked API — check Status on Settings.</span>
          </div>
        </div>
        <div className="set-row">
          <div className="set-body">
            <strong>Why is the chart white?</strong>
            <span>
              Chart color is separate from app theme. Change it under Settings →
              Chart color.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
