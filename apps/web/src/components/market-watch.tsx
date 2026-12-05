"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import type {
  MarketCategory,
  MarketCandle,
  MarketDataStatus,
  MarketInstrument,
  MarketQuote,
} from "@veytrix/shared";
import {
  getMarketHistory,
  getMarketInstruments,
  getMarketQuotes,
  getMarketStatus,
  MarketDataApiError,
} from "@/lib/market-data-api";

const categories: { value: MarketCategory | "all"; label: string }[] = [
  { value: "all", label: "All markets" },
  { value: "forex", label: "Forex" },
  { value: "metals", label: "Metals" },
  { value: "crypto", label: "Crypto" },
  { value: "indices", label: "Indices" },
  { value: "energy", label: "Energy" },
  { value: "synthetic", label: "Synthetic" },
  { value: "other", label: "Other" },
];

export interface MarketFeed {
  status: MarketDataStatus | null;
  instruments: MarketInstrument[];
  quotes: MarketQuote[];
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  instrumentError: string | null;
  quoteError: string | null;
  refresh: () => void;
}

function isInstrument(value: unknown): value is MarketInstrument {
  if (typeof value !== "object" || value === null) return false;
  const instrument = value as Record<string, unknown>;
  return (
    typeof instrument.symbol === "string" &&
    typeof instrument.displayName === "string" &&
    categories.some((category) => category.value === instrument.category) &&
    (instrument.pricePrecision === undefined ||
      (typeof instrument.pricePrecision === "number" &&
        Number.isInteger(instrument.pricePrecision) &&
        instrument.pricePrecision >= 0 &&
        instrument.pricePrecision <= 12))
  );
}

function isQuote(value: unknown): value is MarketQuote {
  if (typeof value !== "object" || value === null) return false;
  const quote = value as Record<string, unknown>;
  return (
    typeof quote.instrument === "string" &&
    (quote.bid === undefined ||
      (typeof quote.bid === "number" && Number.isFinite(quote.bid))) &&
    (quote.ask === undefined ||
      (typeof quote.ask === "number" && Number.isFinite(quote.ask))) &&
    (quote.last === undefined ||
      (typeof quote.last === "number" && Number.isFinite(quote.last))) &&
    (quote.bid !== undefined ||
      quote.ask !== undefined ||
      quote.last !== undefined) &&
    (quote.bid === undefined ||
      quote.ask === undefined ||
      quote.ask >= quote.bid) &&
    typeof quote.asOf === "string" &&
    Number.isFinite(Date.parse(quote.asOf)) &&
    ["spread", "change", "changePercent"].every(
      (field) =>
        quote[field] === undefined ||
        (typeof quote[field] === "number" && Number.isFinite(quote[field])),
    ) &&
    (quote.delayed === undefined || typeof quote.delayed === "boolean")
  );
}

export function useMarketFeed(): MarketFeed {
  const [status, setStatus] = useState<MarketDataStatus | null>(null);
  const [instruments, setInstruments] = useState<MarketInstrument[]>([]);
  const [quotes, setQuotes] = useState<MarketQuote[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [instrumentError, setInstrumentError] = useState<string | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      // The instrument catalogue is static provider metadata. Fetch it even
      // when live quote connectivity or the status endpoint is unavailable.
      const [statusResult, instrumentResult] = await Promise.allSettled([
        getMarketStatus(),
        getMarketInstruments(),
      ]);

      if (instrumentResult.status === "fulfilled") {
        if (instrumentResult.value.every(isInstrument)) {
          setInstruments(instrumentResult.value);
          setInstrumentError(null);
        } else {
          setInstruments([]);
          setInstrumentError("The provider returned an invalid instrument list.");
        }
      } else {
        setInstruments([]);
        setInstrumentError(
          instrumentResult.reason instanceof Error
            ? instrumentResult.reason.message
            : "Instrument discovery failed.",
        );
      }

      if (statusResult.status === "rejected") {
        setStatus(null);
        setError(
          statusResult.reason instanceof MarketDataApiError
            ? statusResult.reason.message
            : "The market-data status endpoint could not be reached.",
        );
        setQuotes([]);
        setQuoteError("Live quote availability could not be verified.");
        return;
      }

      const currentStatus = statusResult.value;
      setStatus(currentStatus);
      setError(null);

      if (currentStatus.state !== "connected") {
        setQuotes([]);
        setQuoteError(currentStatus.message || "Live quotes are unavailable.");
        return;
      }

      const quoteResult = await Promise.allSettled([getMarketQuotes()]).then(
        ([result]) => result,
      );

      if (quoteResult.status === "fulfilled") {
        if (!quoteResult.value.every(isQuote)) {
          setQuoteError("The provider returned invalid quote data.");
        } else if (quoteResult.value.length === 0) {
          setQuoteError("The provider returned no current quotes.");
        } else {
          setQuotes(quoteResult.value);
          setQuoteError(null);
        }
      } else {
        setQuoteError(
          quoteResult.reason instanceof Error
            ? quoteResult.reason.message
            : "Quote refresh failed.",
        );
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // Start the initial request after the effect commits. This keeps the
  // synchronous state updates inside refresh out of the effect body.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refresh();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  // The API currently exposes HTTP routes only; refresh through that real
  // endpoint instead of opening a WebSocket route that the server does not host.
  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    const scheduleRefresh = () => {
      timer = window.setTimeout(async () => {
        if (!active) return;
        await refresh();
        if (active) scheduleRefresh();
      }, 30_000);
    };

    scheduleRefresh();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [refresh]);

  return {
    status,
    instruments,
    quotes,
    loading,
    refreshing,
    error,
    instrumentError,
    quoteError,
    refresh: () => void refresh(),
  };
}

const favoritesKey = "veytrix.market-favorites.v1";
const favoritesEvent = "veytrix-market-favorites-change";
let favoritesRaw: string | null | undefined;
let cachedFavorites: string[] = [];
const defaultFavorites = ["XAUUSD"];
const emptyFavorites: string[] = [];

function getFavoritesSnapshot(): string[] {
  try {
    const raw = localStorage.getItem(favoritesKey);
    if (raw === favoritesRaw) return cachedFavorites;
    favoritesRaw = raw;
    const value: unknown = raw ? JSON.parse(raw) : defaultFavorites;
    cachedFavorites =
      Array.isArray(value) && value.every((item) => typeof item === "string") && value.length > 0
        ? value
        : defaultFavorites;
  } catch (error) {
    console.warn("Unable to read saved market favourites.", error);
  }
  return cachedFavorites;
}

export function useMarketFavorites() {
  const favorites = useSyncExternalStore(
    (onChange) => {
      window.addEventListener("storage", onChange);
      window.addEventListener(favoritesEvent, onChange);
      return () => {
        window.removeEventListener("storage", onChange);
        window.removeEventListener(favoritesEvent, onChange);
      };
    },
    getFavoritesSnapshot,
    () => emptyFavorites,
  );

  const toggle = (symbol: string) => {
    const next = favorites.includes(symbol)
      ? favorites.filter((favorite) => favorite !== symbol)
      : [...favorites, symbol];
    cachedFavorites = next;
    try {
      const raw = JSON.stringify(next);
      localStorage.setItem(favoritesKey, raw);
      favoritesRaw = raw;
    } catch (error) {
      console.warn("Unable to save market favourites.", error);
    }
    window.dispatchEvent(new Event(favoritesEvent));
  };

  return { favorites, toggle };
}

function formatPrice(value: number, instrument: MarketInstrument): string {
  const digits = instrument.pricePrecision ?? 8;
  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  }).format(value);
}

type WatchTab = "watchlist" | "all" | "metals" | "forex" | "crypto";

const CURRENCY_COUNTRIES: Record<string, string> = {
  EUR: "eu",
  USD: "us",
  GBP: "gb",
  JPY: "jp",
  AUD: "au",
  CAD: "ca",
  CHF: "ch",
  NZD: "nz",
  CNY: "cn",
};

function WatchAssetMark({
  part,
  symbol,
}: {
  part: string;
  symbol: string;
}) {
  const country = CURRENCY_COUNTRIES[part];
  let label = part.slice(0, 3);
  let tone = "watch-asset--generic";
  if (part === "XAU") {
    label = "Au";
    tone = "watch-asset--gold";
  } else if (part === "XAG") {
    label = "Ag";
    tone = "watch-asset--silver";
  } else if (part === "BTC") {
    label = "₿";
    tone = "watch-asset--bitcoin";
  } else if (part === "ETH") {
    label = "◆";
    tone = "watch-asset--ethereum";
  } else if (country || (symbol.startsWith("US") && /[0-9]/.test(symbol))) {
    tone = "watch-asset--flag";
  }

  return (
    <span className={"watch-asset " + tone} aria-label={part} title={part}>
      {country ? (
        <img src={"https://flagcdn.com/w80/" + country + ".png"} alt={part} loading="lazy" />
      ) : label}
    </span>
  );
}

function WatchPairMark({ instrument }: { instrument: MarketInstrument }) {
  const symbol = instrument.symbol.toUpperCase();
  const base = symbol.slice(0, 3);
  const quote = symbol.length >= 6 ? symbol.slice(3, 6) : "";
  const isIndex = instrument.category === "indices";
  return (
    <span className="watch-pair-mark" aria-hidden="true">
      <WatchAssetMark part={isIndex ? "USD" : base} symbol={symbol} />
      {isIndex ? (
        <span className="watch-asset watch-asset--generic">{symbol}</span>
      ) : quote ? (
        <WatchAssetMark part={quote} symbol={symbol} />
      ) : null}
    </span>
  );
}

function sparklinePath(values: number[]): string {
  if (values.length < 2) return "";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || Math.max(Math.abs(max) * 0.00001, 1);
  return values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * 100;
      const y = 27 - ((value - min) / range) * 22;
      return (index === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1);
    })
    .join(" ");
}

export function MarketWatch({
  feed,
  favoritesOnly = false,
  compact = false,
}: {
  feed: MarketFeed;
  favoritesOnly?: boolean;
  compact?: boolean;
}) {
  const { favorites, toggle } = useMarketFavorites();
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<WatchTab>("watchlist");
  const [selectedSymbol, setSelectedSymbol] = useState("");
  const [dailyHistory, setDailyHistory] = useState<
    Record<string, Pick<MarketCandle, "time" | "close">[]>
  >({});
  const [hourlyHistory, setHourlyHistory] = useState<
    Record<string, Pick<MarketCandle, "time" | "close" | "volume">[]>
  >({});
  const [historyRetryTick, setHistoryRetryTick] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setHistoryRetryTick((current) => current + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const quoteBySymbol = useMemo(
    () =>
      new Map(
        feed.quotes.map((quote) => [
          quote.instrument.toUpperCase(),
          quote,
        ]),
      ),
    [feed.quotes],
  );

  const counts = useMemo(() => {
    const symbols = new Set(
      feed.instruments.map((item) => item.symbol.toUpperCase()),
    );
    return {
      watchlist: favorites.filter((item) => symbols.has(item.toUpperCase()))
        .length,
      all: feed.instruments.length,
      metals: feed.instruments.filter((item) => item.category === "metals")
        .length,
      forex: feed.instruments.filter((item) => item.category === "forex")
        .length,
      crypto: feed.instruments.filter((item) => item.category === "crypto")
        .length,
    };
  }, [favorites, feed.instruments]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const preferredOrder = [
      "XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USDJPY", "AUDUSD",
      "USDCAD", "USDCHF", "NZDUSD", "GBPJPY", "EURJPY", "BTCUSD",
      "ETHUSD", "BNBUSD", "SOLUSD", "XRPUSD",
    ];
    const categoryOrder: Record<string, number> = {
      metals: 0, forex: 1, crypto: 2, indices: 3, energy: 4,
      synthetic: 5, other: 6,
    };
    const preferredRank = new Map(preferredOrder.map((symbol, index) => [symbol, index]));
    return feed.instruments
      .filter((instrument) => {
        const isFavorite = favorites.includes(instrument.symbol);
        const matchesTab = favoritesOnly
          ? isFavorite
          : tab === "watchlist"
            ? isFavorite || query.length > 0
            : tab === "all"
              ? true
              : tab === "metals"
                ? instrument.category === "metals"
                : tab === "forex"
                  ? instrument.category === "forex"
                  : instrument.category === "crypto";
        const matchesSearch =
          !query ||
          instrument.symbol.toLowerCase().includes(query) ||
          instrument.displayName.toLowerCase().includes(query);
        return matchesTab && matchesSearch;
      })
      .sort((a, b) => {
        if (tab === "watchlist" || favoritesOnly) {
          const aFavorite = favorites.indexOf(a.symbol);
          const bFavorite = favorites.indexOf(b.symbol);
          if (aFavorite !== -1 && bFavorite !== -1) return aFavorite - bFavorite;
          if (aFavorite !== -1) return -1;
          if (bFavorite !== -1) return 1;
        }
        const categoryDifference =
          (categoryOrder[a.category] ?? 99) - (categoryOrder[b.category] ?? 99);
        if (categoryDifference !== 0) return categoryDifference;
        const aRank = preferredRank.get(a.symbol.toUpperCase()) ?? Number.MAX_SAFE_INTEGER;
        const bRank = preferredRank.get(b.symbol.toUpperCase()) ?? Number.MAX_SAFE_INTEGER;
        if (aRank !== bRank) return aRank - bRank;
        return a.symbol.localeCompare(b.symbol);
      });
  }, [favorites, favoritesOnly, feed.instruments, search, tab]);

  useEffect(() => {
    if (feed.status?.state !== "connected" || filtered.length === 0) return;
    let active = true;
    const missing = filtered
      .slice(0, 40)
      .filter((instrument) => !dailyHistory[instrument.symbol.toUpperCase()]?.length);
    if (missing.length === 0) return;

    void (async () => {
      const entries: (readonly [
        string,
        Pick<MarketCandle, "time" | "close">[],
      ])[] = [];

      // Fetch history in small batches to avoid upstream rate limits.
      for (let index = 0; index < missing.length; index += 3) {
        if (!active) return;
        const batch = missing.slice(index, index + 3);
        const batchEntries = await Promise.all(
          batch.map(async (instrument) => {
            try {
              const candles = await getMarketHistory(instrument.symbol, "D1");
              const values = candles
                .filter(
                  (candle) =>
                    Number.isFinite(candle.close) && candle.close > 0,
                )
                .slice(-24)
                .map((candle) => ({
                  time: candle.time,
                  close: candle.close,
                }));
              return [instrument.symbol.toUpperCase(), values] as const;
            } catch {
              return [
                instrument.symbol.toUpperCase(),
                [] as Pick<MarketCandle, "time" | "close">[],
              ] as const;
            }
          }),
        );
        entries.push(...batchEntries);

        if (index + 3 < missing.length) {
          await new Promise((resolve) => window.setTimeout(resolve, 350));
        }
      }

      if (!active) return;
      setDailyHistory((current) => {
        const successful = entries.filter(([, values]) => values.length > 0);
        if (successful.length === 0) return current;
        const next = { ...current };
        for (const [symbol, values] of successful) next[symbol] = values;
        return next;
      });
    })();

    return () => {
      active = false;
    };
  }, [dailyHistory, feed.status?.state, filtered, historyRetryTick]);

  useEffect(() => {
    if (feed.status?.state !== "connected" || filtered.length === 0) return;
    let active = true;
    const missing = filtered
      .slice(0, 40)
      .filter((instrument) => !hourlyHistory[instrument.symbol.toUpperCase()]?.length);
    if (missing.length === 0) return;

    void (async () => {
      const entries: (readonly [
        string,
        Pick<MarketCandle, "time" | "close">[],
      ])[] = [];
      for (let index = 0; index < missing.length; index += 3) {
        if (!active) return;
        const batch = missing.slice(index, index + 3);
        const batchEntries = await Promise.all(
          batch.map(async (instrument) => {
            try {
              const candles = await getMarketHistory(instrument.symbol, "H1");
              const values = candles
                .filter((candle) => Number.isFinite(candle.close) && candle.close > 0)
                .slice(-24)
                .map((candle) => ({ time: candle.time, close: candle.close, ...(typeof candle.volume === "number" && Number.isFinite(candle.volume) ? { volume: candle.volume } : {}) }));
              return [instrument.symbol.toUpperCase(), values] as const;
            } catch {
              return [
                instrument.symbol.toUpperCase(),
                [] as Pick<MarketCandle, "time" | "close">[],
              ] as const;
            }
          }),
        );
        entries.push(...batchEntries);
        if (index + 3 < missing.length) {
          await new Promise((resolve) => window.setTimeout(resolve, 250));
        }
      }
      if (!active) return;
      setHourlyHistory((current) => {
        const successful = entries.filter(([, values]) => values.length > 0);
        if (successful.length === 0) return current;
        const next = { ...current };
        for (const [symbol, values] of successful) next[symbol] = values;
        return next;
      });
    })();
    return () => {
      active = false;
    };
  }, [filtered, feed.status?.state, hourlyHistory, historyRetryTick]);

  const currentRows = filtered.slice(0, 40);
  const watchTitle =
    tab === "watchlist"
      ? "WATCHLIST"
      : tab === "all"
        ? "ALL MARKETS"
        : tab.toUpperCase();

  function changePercent(instrument: MarketInstrument): number | null {
    const quote = quoteBySymbol.get(instrument.symbol.toUpperCase());
    if (
      typeof quote?.changePercent === "number" &&
      Number.isFinite(quote.changePercent)
    ) {
      return quote.changePercent;
    }
    const candles = dailyHistory[instrument.symbol.toUpperCase()];
    if (!candles || candles.length < 2) return null;
    const lastCandle = candles[candles.length - 1];
    const lastStart = Date.parse(lastCandle.time);
    const quoteTime = Date.parse(quote?.asOf ?? "");
    const lastIsComplete =
      Number.isFinite(lastStart) &&
      Number.isFinite(quoteTime) &&
      lastStart + 24 * 60 * 60_000 <= quoteTime;
    const referenceCandle = lastIsComplete
      ? lastCandle
      : candles[candles.length - 2];
    const base = referenceCandle.close;
    const currentPrice = quote?.last ?? quote?.bid ?? quote?.ask;
    if (
      currentPrice === undefined ||
      !Number.isFinite(currentPrice) ||
      !Number.isFinite(base) ||
      base <= 0
    )
      return null;
    return ((currentPrice - base) / base) * 100;
  }

  function formatVolume(value: number | null): string {
    if (value === null || !Number.isFinite(value)) return "—";
    if (value >= 1_000_000_000) return (value / 1_000_000_000).toFixed(2) + "B";
    if (value >= 1_000_000) return (value / 1_000_000).toFixed(2) + "M";
    if (value >= 1_000) return (value / 1_000).toFixed(2) + "K";
    return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  function formattedChange(value: number | null): string {
    if (value === null || !Number.isFinite(value)) return "—";
    return (value > 0 ? "+" : "") + value.toFixed(2) + "%";
  }

  return (
    <section
      className={
        "watchlist-screen" + (compact ? " watchlist-compact" : "")
      }
    >
      <div className="watchlist-top">
        <label className="watchlist-search">
          <span aria-hidden="true">⌕</span>
          <span className="visually-hidden">Search symbol or name</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search symbol or name"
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

        <div
          className="watchlist-tabs"
          role="tablist"
          aria-label="Market categories"
        >
          {(
            [
              ["watchlist", "☆  Watchlist", counts.watchlist],
              ["all", "All", counts.all],
              ["metals", "Metals", counts.metals],
              ["forex", "Forex", counts.forex],
              ["crypto", "Crypto", counts.crypto],
            ] as [WatchTab, string, number][]
          ).map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              className={"watchlist-tab" + (tab === value ? " active" : "")}
              onClick={() => setTab(value)}
            >
              {label} <span>{count}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="watchlist-columns">
        <span>{watchTitle}</span>
        <span>H1 TREND · 24H VOL · LAST / CHG%</span>
      </div>

      {feed.error ? (
        <div className="inline-error" role="alert">
          {feed.error}
        </div>
      ) : null}
      {feed.instrumentError ? (
        <div className="inline-error" role="alert">
          Instrument list unavailable: {feed.instrumentError}
        </div>
      ) : null}
      {feed.quoteError ? (
        <div className="inline-error" role="alert">
          Latest quotes unavailable: {feed.quoteError}
        </div>
      ) : null}

      {feed.status?.state === "unconfigured" ? (
        <div className="watchlist-empty" role="status">
          <strong>No market data provider connected</strong>
          <span>
            Connect a licensed provider to display real instruments and prices.
          </span>
          <Link href="/settings">Provider settings</Link>
        </div>
      ) : null}
      {feed.status?.state === "disconnected" ? (
        <div className="watchlist-empty" role="status">
          {feed.status.message}
        </div>
      ) : null}
      {feed.loading ? (
        <div className="watchlist-empty" role="status">
          Loading market data…
        </div>
      ) : null}

      {!feed.loading &&
      feed.status?.state === "connected" &&
      currentRows.length === 0 ? (
        <div className="watchlist-empty" role="status">
          {search
            ? "No instruments match this search."
            : tab === "watchlist"
              ? "Your watchlist is empty. Add instruments with the star."
              : "No instruments are available in this category."}
        </div>
      ) : null}

      <ul className="watchlist-list">
        {currentRows.map((instrument) => {
          const quote = quoteBySymbol.get(instrument.symbol.toUpperCase());
          const last =
            quote?.last ?? quote?.bid ?? quote?.ask ?? undefined;
          const chg = changePercent(instrument);
          const symbolKey = instrument.symbol.toUpperCase();
          const hourlyCandles = hourlyHistory[symbolKey] ?? [];
          const spark = hourlyCandles.map((candle) => candle.close);
          const volumeValues = hourlyCandles.slice(-24)
            .map((candle) => candle.volume)
            .filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0);
          const volume = volumeValues.length > 0
            ? volumeValues.reduce((total, value) => total + value, 0)
            : null;
          const isFav = favorites.includes(instrument.symbol);
          const isSelected =
            selectedSymbol.toUpperCase() === instrument.symbol.toUpperCase();

          return (
            <li
              key={instrument.symbol}
              className={
                "watchlist-row" +
                (isSelected ? " selected" : "") +
                (chg != null && chg >= 0 ? " up" : chg != null ? " down" : "")
              }
            >
              <Link
                href={`/charts?symbol=${encodeURIComponent(instrument.symbol)}`}
                className="watchlist-main"
                onClick={() => setSelectedSymbol(instrument.symbol)}
              >
                <WatchPairMark instrument={instrument} />
                <span className="watchlist-meta">
                  <strong>{instrument.symbol}</strong>
                  <span>{instrument.displayName}</span>
                </span>
                {spark.length > 1 ? (
                  <svg
                    className="watchlist-spark"
                    viewBox="0 0 100 30"
                    aria-hidden="true"
                  >
                    <path
                      d={sparklinePath(spark)}
                      fill="none"
                      className={spark[spark.length - 1] >= spark[0] ? "up" : "down"}
                      stroke="currentColor"
                      strokeWidth="1.5"
                    />
                  </svg>
                ) : (
                  <span className="watchlist-spark empty" />
                )}
                <span className="watchlist-volume">
                  <strong>{formatVolume(volume)}</strong>
                  <small>24H VOL</small>
                </span>
                <span className="watchlist-price">
                  <strong>
                    {last !== undefined
                      ? formatPrice(last, instrument)
                      : "—"}
                  </strong>
                  <span
                    className={
                      chg != null && chg >= 0
                        ? "chg up"
                        : chg != null
                          ? "chg down"
                          : "chg"
                    }
                  >
                    {formattedChange(chg)}
                  </span>
                  <small className={`watchlist-feed-tag ${!quote ? "missing" : quote.delayed ? "delayed" : "live"}`}>
                    {!quote ? "NO QUOTE" : quote.delayed ? "DELAYED" : "LIVE"}
                  </small>
                </span>
              </Link>
              <button
                type="button"
                className="watchlist-star"
                aria-label={isFav ? "Remove from watchlist" : "Add to watchlist"}
                aria-pressed={isFav}
                onClick={() => toggle(instrument.symbol)}
              >
                {isFav ? "★" : "☆"}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="watchlist-footer">
        <span>
          {feed.refreshing ? "Refreshing…" : feed.status?.provider ?? "Veytrix"}{" "}
          · {feed.quotes.length} quotes · refreshes every 30s
        </span>
      </div>
    </section>
  );
}
