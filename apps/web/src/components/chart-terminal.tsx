"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { MarketCategory, MarketInstrument } from "@veytrix/shared";
import { useMarketFavorites, useMarketFeed, WatchPairMark } from "./market-watch";
import { Sparkline, useMiniSeries } from "./chart/sparkline";
import { useHydrated, usePreferences } from "./theme-provider";
import { TradingChart } from "./trading-chart";
import { VeytrixLoader } from "./veytrix-loader";

type Tab = "watchlist" | "all" | MarketCategory;

const tabs: { value: Tab; label: string }[] = [
  { value: "watchlist", label: "Watchlist" },
  { value: "all", label: "All" },
  { value: "metals", label: "Metals" },
  { value: "forex", label: "Forex" },
  { value: "indices", label: "Indices" },
  { value: "crypto", label: "Crypto" },
  { value: "energy", label: "Energy" },
];

const categoryOrder: Record<string, number> = {
  metals: 0,
  forex: 1,
  crypto: 2,
  indices: 3,
  energy: 4,
  synthetic: 5,
  other: 6,
};

const preferred = [
  "XAUUSD",
  "XAGUSD",
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "AUDUSD",
  "USDCAD",
  "USDCHF",
  "NZDUSD",
  "EURJPY",
  "GBPJPY",
  "BTCUSD",
  "ETHUSD",
];

const visibleKey = "veytrix.chart-watchlist.open";

const phoneQuery = "(max-width: 899px)";

function subscribeToViewport(onChange: () => void): () => void {
  const media = window.matchMedia(phoneQuery);
  media.addEventListener("change", onChange);
  window.addEventListener("storage", onChange);
  return () => {
    media.removeEventListener("change", onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** On a phone the chart must stay visible, so the drawer always starts closed. */
function readStoredOpen(): boolean {
  try {
    if (window.matchMedia(phoneQuery).matches) return false;
    const stored = window.localStorage.getItem(visibleKey);
    if (stored === "0") return false;
    if (stored === "1") return true;
    return true;
  } catch {
    return false;
  }
}

function formatPrice(value: number, instrument?: MarketInstrument): string {
  const precision = instrument?.pricePrecision ?? 5;
  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: Math.min(precision, 6),
    maximumFractionDigits: Math.min(precision, 6),
  }).format(value);
}

export function ChartTerminal({ initialSymbol = "", initialTimeframe = "", initialSetupId = "" }: { initialSymbol?: string; initialTimeframe?: string; initialSetupId?: string }) {
  const feed = useMarketFeed();
  const { favorites, toggle } = useMarketFavorites();
  const { preferences, updatePreferences } = usePreferences();
  const [tab, setTab] = useState<Tab>("watchlist");
  const [search, setSearch] = useState("");
  const storedOpen = useSyncExternalStore(
    subscribeToViewport,
    readStoredOpen,
    () => false,
  );
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  const open = openOverride ?? storedOpen;

  const fallbackSymbol =
    (initialSymbol || preferences.defaultInstrument || "XAUUSD").toUpperCase();
  const [selectedSymbol, setSelectedSymbol] = useState(fallbackSymbol);
  const [syncedRouteSymbol, setSyncedRouteSymbol] = useState(initialSymbol);
  const hydrated = useHydrated();
  const appliedPrefsRef = useRef(false);
  useEffect(() => {
    if (!hydrated || appliedPrefsRef.current || initialSymbol) return;
    appliedPrefsRef.current = true;
    const saved = preferences.defaultInstrument;
    if (saved) setSelectedSymbol(saved.toUpperCase());
  }, [hydrated, preferences.defaultInstrument, initialSymbol]);

  // A tap on a market quote opens /charts?symbol=PAIR. Follow that change
  // even when the chart page is already mounted (default stays XAUUSD).
  if (initialSymbol && initialSymbol !== syncedRouteSymbol) {
    setSyncedRouteSymbol(initialSymbol);
    const nextSymbol = initialSymbol.toUpperCase();
    if (nextSymbol !== selectedSymbol) setSelectedSymbol(nextSymbol);
  }

  const selectSymbol = (next: string) => {
    const symbol = next.toUpperCase();
    setSelectedSymbol(symbol);
    updatePreferences({ defaultInstrument: symbol });
    try {
      window.history.replaceState(
        null,
        "",
        `/charts?symbol=${encodeURIComponent(symbol)}`,
      );
    } catch {
      /* ignore */
    }
  };

  const setWatchlistOpen = (next: boolean) => {
    setOpenOverride(next);
    try {
      window.localStorage.setItem(visibleKey, next ? "1" : "0");
    } catch {
      /* ignore */
    }
  };

  const quoteBySymbol = useMemo(
    () =>
      new Map(
        feed.quotes.map((quote) => [quote.instrument.toUpperCase(), quote]),
      ),
    [feed.quotes],
  );

  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = feed.instruments.filter((instrument) => {
      const matchesSearch =
        !query ||
        instrument.symbol.toLowerCase().includes(query) ||
        instrument.displayName.toLowerCase().includes(query);
      if (!matchesSearch) return false;
      if (tab === "all") return true;
      if (tab === "watchlist") {
        return favorites.includes(instrument.symbol) || query.length > 0;
      }
      return instrument.category === tab;
    });

    const rank = new Map(preferred.map((symbol, index) => [symbol, index]));
    return list
      .slice()
      .sort((a, b) => {
        if (tab === "watchlist") {
          const aFavorite = favorites.includes(a.symbol);
          const bFavorite = favorites.includes(b.symbol);
          if (aFavorite !== bFavorite) return Number(bFavorite) - Number(aFavorite);
          const aIndex = favorites.indexOf(a.symbol);
          const bIndex = favorites.indexOf(b.symbol);
          if (aIndex !== bIndex) return aIndex - bIndex;
        }
        const category = (categoryOrder[a.category] ?? 99) - (categoryOrder[b.category] ?? 99);
        if (category !== 0) return category;
        const aRank = rank.get(a.symbol.toUpperCase()) ?? Number.MAX_SAFE_INTEGER;
        const bRank = rank.get(b.symbol.toUpperCase()) ?? Number.MAX_SAFE_INTEGER;
        if (aRank !== bRank) return aRank - bRank;
        return a.symbol.localeCompare(b.symbol);
      });
  }, [favorites, feed.instruments, search, tab]);

  const visibleRows = rows.slice(0, 200);
  const sparkSymbols = useMemo(
    () => visibleRows.map((instrument) => instrument.symbol),
    [visibleRows],
  );
  const sparklines = useMiniSeries(sparkSymbols);

  const activeSymbol = selectedSymbol;

  return (
    <div className={"tv-terminal" + (open ? " watchlist-open" : "")}>
      {open ? (
        <>
          <div
            className="tv-scrim"
            aria-hidden="true"
            onClick={() => setWatchlistOpen(false)}
          />
          <aside className="tv-watch" aria-label="Watchlist">
            <div className="tv-watch-top">
              <label className="tv-search">
                <span aria-hidden="true">⌕</span>
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search symbol or name"
                  aria-label="Search symbol or name"
                />
                {search ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setSearch("")}
                  >
                    ×
                  </button>
                ) : null}
              </label>
              <div className="tv-tabs" role="tablist" aria-label="Market groups">
                {tabs.map((item) => {
                  const count =
                    item.value === "watchlist"
                      ? favorites.length
                      : item.value === "all"
                        ? feed.instruments.length
                        : feed.instruments.filter(
                            (instrument) => instrument.category === item.value,
                          ).length;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      role="tab"
                      aria-selected={tab === item.value}
                      className={"tv-tab" + (tab === item.value ? " active" : "")}
                      onClick={() => setTab(item.value)}
                    >
                      {item.label} <span>{count}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="tv-watch-head">
              <span>{search ? "RESULTS" : tab.toUpperCase()}</span>
              <span>LAST · CHG%</span>
              <button
                type="button"
                className="tv-watch-close"
                onClick={() => setWatchlistOpen(false)}
                aria-label="Hide watchlist"
                title="Hide watchlist"
              >
                ×
              </button>
            </div>

            {feed.loading ? (
              <VeytrixLoader variant="inline" label="Loading markets…" />
            ) : null}
            {feed.error ? (
              <p className="tv-watch-note error" role="alert">
                {feed.error}
              </p>
            ) : null}

            <ul className="tv-watch-list">
              {visibleRows.map((instrument) => {
                const quote = quoteBySymbol.get(instrument.symbol.toUpperCase());
                const price = quote?.last ?? quote?.bid ?? quote?.ask;
                const change = quote?.changePercent;
                const isFavorite = favorites.includes(instrument.symbol);
                const selected =
                  instrument.symbol.toUpperCase() === activeSymbol.toUpperCase();
                return (
                  <li key={instrument.symbol}>
                    <button
                      type="button"
                      className={"tv-row" + (selected ? " selected" : "")}
                      onClick={() => {
                        selectSymbol(instrument.symbol);
                        if (window.innerWidth < 900) setWatchlistOpen(false);
                      }}
                      aria-current={selected ? "true" : undefined}
                    >
                      <WatchPairMark instrument={instrument} />
                      <span className="tv-row-meta">
                        <strong>{instrument.symbol}</strong>
                        <small>{instrument.displayName}</small>
                      </span>
                      <Sparkline values={sparklines[instrument.symbol]} />
                      <span className="tv-row-price">
                        <strong>
                          {price !== undefined
                            ? formatPrice(price, instrument)
                            : "—"}
                        </strong>
                        <small
                          className={
                            change === undefined
                              ? ""
                              : change >= 0
                                ? "up"
                                : "down"
                          }
                        >
                          {change === undefined
                            ? "—"
                            : `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`}
                        </small>
                      </span>
                    </button>
                    <button
                      type="button"
                      className={"tv-star row" + (isFavorite ? " on" : "")}
                      aria-pressed={isFavorite}
                      aria-label={
                        isFavorite
                          ? `Remove ${instrument.symbol} from watchlist`
                          : `Add ${instrument.symbol} to watchlist`
                      }
                      onClick={() => toggle(instrument.symbol)}
                    >
                      {isFavorite ? "★" : "☆"}
                    </button>
                  </li>
                );
              })}
            </ul>

            {!feed.loading && visibleRows.length === 0 ? (
              <p className="tv-watch-note">
                {search
                  ? "No instruments match this search."
                  : tab === "watchlist"
                    ? "Your watchlist is empty. Add a pair with the star."
                    : "No instruments in this group."}
              </p>
            ) : null}

            <div className="tv-watch-foot">
              <button
                type="button"
                className="tv-hide-watchlist"
                onClick={() => setWatchlistOpen(false)}
              >
                Hide watchlist
              </button>
              <span>{feed.instruments.length} pairs</span>
            </div>
          </aside>
        </>
      ) : null}

      <div className="tv-chart-pane">
        <TradingChart
          instruments={feed.instruments}
          initialInstrument={activeSymbol}
          initialTimeframe={initialTimeframe}
          initialSetupId={initialSetupId}
          symbol={activeSymbol}
          onSymbolChange={selectSymbol}
          watchlistOpen={open}
          onToggleWatchlist={() => setWatchlistOpen(!open)}
          backHref="/markets"
        />
      </div>
    </div>
  );
}
