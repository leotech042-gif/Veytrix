"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import type { SeriesType } from "lightweight-charts";
import type { ChartTimeframe, MarketCandle, MarketInstrument, MarketQuote, TradingSignal } from "@veytrix/shared";
import { getMarketHistory, getMarketQuote, getSignals } from "@/lib/market-data-api";
import { DrawingManager, defaultStyleFor, type Drawing, type DrawingKind, type DrawingStyle } from "lightweight-charts-drawing";
import { useHydrated, usePreferences } from "./theme-provider";
import { useMarketFavorites } from "./market-watch";
import { bollinger, ema, macd, rsi, sma } from "./chart/indicators";
import { VeytrixLoader } from "./veytrix-loader";
import { useNotifications } from "./notifications";

const timeframes: { value: ChartTimeframe; label: string }[] = [
  { value: "M1", label: "1m" },
  { value: "M3", label: "3m" },
  { value: "M5", label: "5m" },
  { value: "M15", label: "15m" },
  { value: "M30", label: "30m" },
  { value: "H1", label: "1H" },
  { value: "H4", label: "4H" },
  { value: "D1", label: "1D" },
  { value: "W1", label: "1W" },
];

const TF_GROUPS: { name: string; items: ChartTimeframe[] }[] = [
  { name: "MINUTES", items: ["M1", "M3", "M5", "M15", "M30"] },
  { name: "HOURS", items: ["H1", "H4"] },
  { name: "DAYS", items: ["D1"] },
  { name: "WEEKS", items: ["W1"] },
];

const intraday: ChartTimeframe[] = ["M1", "M3", "M5", "M15", "M30", "H1", "H4"];
const timeframeMinutes: Record<string, number> = {
  M1: 1, M3: 3, M5: 5, M15: 15, M30: 30, H1: 60, H4: 240, D1: 1440, W1: 10080,
};

const DRAWING_KIND_SET = new Set<string>([
  "horizontal-line","horizontal-ray","vertical-line","cross-line","arrow-marker",
  "arrow-mark-up","arrow-mark-down","price-label","flag-mark","trend-line","ray",
  "extended-line","info-line","trend-angle","long-position","short-position",
  "gann-fan","gann-box","fib-time-zone","fib-circles","fib-speed-resistance-fan",
  "fib-speed-resistance-arcs","fib-spiral","fib-wedge","pitchfan","cyclic-lines",
  "sine-line","time-cycles","arrow","rectangle","circle","ellipse",
  "fib-retracement","price-range","date-range","date-and-price-range",
  "position-forecast","bar-pattern","ghost-feed","triangle","parallel-channel",
  "pitchfork","schiff-pitchfork","modified-schiff-pitchfork","inside-pitchfork",
  "trend-based-fib-extension","trend-based-fib-time","gann-square-fixed",
  "gann-square","sector","disjoint-channel","flat-top-bottom","fib-channel",
  "rotated-rectangle","curve","arc","double-curve","abcd-pattern","xabcd-pattern",
  "cypher-pattern","head-and-shoulders","triangle-pattern","three-drives-pattern",
  "elliott-impulse","elliott-correction","elliott-triangle","elliott-double-combo",
  "elliott-triple-combo","polyline","path","brush","highlighter","text","note",
  "pin","comment","price-note","signpost","callout","font-icon","table","image",
  "regression-trend","anchored-vwap","fixed-range-volume-profile",
  "anchored-volume-profile",
]);

const DRAWING_GROUPS: { name: string; icon: string; kinds: string[] }[] = [
  { name: "Lines", icon: "╱", kinds: ["horizontal-line","horizontal-ray","vertical-line","cross-line","trend-line","ray","extended-line","info-line","trend-angle","arrow"] },
  { name: "Channels", icon: "∥", kinds: ["parallel-channel","disjoint-channel","flat-top-bottom","fib-channel"] },
  { name: "Fibonacci & Gann", icon: "φ", kinds: ["fib-retracement","trend-based-fib-extension","trend-based-fib-time","fib-time-zone","fib-circles","fib-speed-resistance-fan","fib-speed-resistance-arcs","fib-spiral","fib-wedge","pitchfan","cyclic-lines","sine-line","time-cycles","pitchfork","schiff-pitchfork","modified-schiff-pitchfork","inside-pitchfork","gann-fan","gann-box","gann-square","gann-square-fixed"] },
  { name: "Patterns", icon: "△", kinds: ["abcd-pattern","xabcd-pattern","cypher-pattern","head-and-shoulders","triangle-pattern","three-drives-pattern","elliott-impulse","elliott-correction","elliott-triangle","elliott-double-combo","elliott-triple-combo","bar-pattern","ghost-feed"] },
  { name: "Shapes", icon: "□", kinds: ["rectangle","circle","ellipse","triangle","rotated-rectangle","curve","arc","double-curve","sector","polyline","path","brush","highlighter"] },
  { name: "Position & Forecast", icon: "◎", kinds: ["long-position","short-position","position-forecast"] },
  { name: "Annotations", icon: "T", kinds: ["text","note","pin","comment","price-note","signpost","callout","font-icon","table","image","price-label","flag-mark","arrow-marker","arrow-mark-up","arrow-mark-down"] },
  { name: "Analysis", icon: "📊", kinds: ["regression-trend","anchored-vwap","fixed-range-volume-profile","anchored-volume-profile"] },
  { name: "Ranges", icon: "↔", kinds: ["price-range","date-range","date-and-price-range"] },
];

const DRAWING_TOOLS: { kind: DrawingKind; label: string; group: string; icon: string }[] = Array.from(
  DRAWING_KIND_SET,
).map((kind) => {
  const group = DRAWING_GROUPS.find((g) => g.kinds.includes(kind)) ?? { name: "Other", icon: "•", kinds: [] };
  return {
    kind: kind as DrawingKind,
    label: kind
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" "),
    group: group.name,
    icon: group.icon,
  };
});

type ChartKind = "candles" | "line" | "area";

type Studies = {
  sma: boolean;
  ema: boolean;
  bollinger: boolean;
  volume: boolean;
  rsi: boolean;
  macd: boolean;
};

const defaultStudies: Studies = {
  sma: true,
  ema: false,
  bollinger: false,
  volume: true,
  rsi: false,
  macd: false,
};

type Legend = {
  open: number;
  high: number;
  low: number;
  close: number;
  changePercent: number | null;
} | null;

function subscribeToResolvedTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

function getResolvedTheme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function getServerTheme(): "light" | "dark" {
  return "dark";
}

function precisionOf(instrument?: MarketInstrument): number {
  const precision = instrument?.pricePrecision;
  if (typeof precision !== "number" || !Number.isFinite(precision)) return 2;
  return Math.max(0, Math.min(8, Math.round(precision)));
}

function formatPrice(value: number, precision: number): string {
  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  }).format(value);
}

function changePercentOf(candles: MarketCandle[]): number | null {
  if (candles.length < 2) return null;
  const first = candles[0].close;
  const last = candles[candles.length - 1].close;
  if (!Number.isFinite(first) || first <= 0) return null;
  return ((last - first) / first) * 100;
}

function toUnixSeconds(iso: string): number | null {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

function linePoints(
  candles: MarketCandle[],
  values: (number | null)[],
): { time: UTCTimestamp; value: number }[] {
  const points: { time: UTCTimestamp; value: number }[] = [];
  for (let index = 0; index < candles.length; index += 1) {
    const value = values[index];
    const seconds = toUnixSeconds(candles[index].time);
    if (seconds === null || value === null || !Number.isFinite(value)) continue;
    points.push({ time: seconds as UTCTimestamp, value });
  }
  return points;
}

type SeriesRefs = {
  chart: IChartApi | null;
  main: ISeriesApi<SeriesType> | null;
  sma: ISeriesApi<SeriesType> | null;
  ema: ISeriesApi<SeriesType> | null;
  bollinger: ISeriesApi<SeriesType>[];
  volume: ISeriesApi<SeriesType> | null;
  volumePane: any;
  rsi: ISeriesApi<SeriesType> | null;
  rsiPane: any;
  macd: { hist: ISeriesApi<SeriesType>; line: ISeriesApi<SeriesType>; signal: ISeriesApi<SeriesType> } | null;
  macdPane: any;
  byTime: Map<number, MarketCandle>;
};

function useTimeframeFavorites() {
  const [favorites, setFavorites] = useState<string[]>([]);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("veytrix.chart-timeframe-favorites.v1");
      const value = raw ? JSON.parse(raw) : [];
      if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
        setFavorites(value);
      }
    } catch {
      /* ignore */
    }
  }, []);
  const toggle = (timeframe: string) => {
    setFavorites((current) => {
      const next = current.includes(timeframe)
        ? current.filter((item) => item !== timeframe)
        : [...current, timeframe];
      try {
        window.localStorage.setItem("veytrix.chart-timeframe-favorites.v1", JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  return { favorites, toggle };
}

/** Candle close countdown; isolated so only this label re-renders each second. */
function CandleCountdown({ seconds }: { seconds: number }) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    const tick = () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const remaining = Math.max(0, seconds - (nowSec % seconds));
      const m = Math.floor(remaining / 60);
      const s = remaining % 60;
      setLabel(`${m}:${String(s).padStart(2, "0")}`);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [seconds]);
  return <span className="tv-axis-tag-time">{label}</span>;
}

export function TradingChart({
  instruments,
  initialInstrument = "",
  initialTimeframe = "",
  initialSetupId = "",
  compact = false,
  symbol: controlledSymbol,
  onSymbolChange,
  watchlistOpen,
  onToggleWatchlist,
  backHref = "",
}: {
  instruments: MarketInstrument[];
  initialInstrument?: string;
  initialTimeframe?: string;
  initialSetupId?: string;
  compact?: boolean;
  symbol?: string;
  onSymbolChange?: (symbol: string) => void;
  watchlistOpen?: boolean;
  onToggleWatchlist?: () => void;
  backHref?: string;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const byTimeRef = useRef(new Map<number, MarketCandle>());
  const seriesRef = useRef<SeriesRefs>({ chart: null, main: null, sma: null, ema: null, bollinger: [], volume: null, volumePane: null, rsi: null, rsiPane: null, macd: null, macdPane: null, byTime: new Map() });
  const candlesRef = useRef<MarketCandle[]>([]);
  const hasFittedRef = useRef(false);
  const drawingManagerRef = useRef<DrawingManager | null>(null);
  const setupDrawingIdsRef = useRef<string[]>([]);
  const liveBarRef = useRef<{ time: number; open: number; high: number; low: number; close: number } | null>(null);
  const viewKeyRef = useRef("");
  const axisTagRef = useRef<HTMLDivElement>(null);
  const paletteRef = useRef({ theme: "dark" as "light" | "dark", background: "#131722", bullish: "#26a69a", bearish: "#ef5350" });

  const hydrated = useHydrated();
  const { preferences, updatePreferences } = usePreferences();
  const { favorites, toggle: toggleFavorite } = useMarketFavorites();
  const theme = useSyncExternalStore(
    subscribeToResolvedTheme,
    getResolvedTheme,
    getServerTheme,
  );

  const [localSymbol, setLocalSymbol] = useState(initialInstrument);
  const [setupSignal, setSetupSignal] = useState<TradingSignal | null>(null);
  const [showSetupDrawings, setShowSetupDrawings] = useState<boolean>(() => {
    try { return window.localStorage.getItem("veytrix.show-setup-drawings.v1") !== "0"; } catch { return true; }
  });
  useEffect(() => {
    try { window.localStorage.setItem("veytrix.show-setup-drawings.v1", showSetupDrawings ? "1" : "0"); } catch { /* ignore */ }
  }, [showSetupDrawings]);
  const setupLinesRef = useRef<any[]>([]);
  const { push: pushNotification } = useNotifications();
  const [timeframe, setTimeframe] = useState<ChartTimeframe>(() => {
    const valid: string[] = intraday.concat("D1", "W1");
    try {
      const stored = window.localStorage.getItem("veytrix.chart-timeframe.v1");
      if (stored && valid.includes(stored)) return stored as ChartTimeframe;
    } catch { /* ignore */ }
    return valid.includes(preferences.defaultTimeframe)
      ? preferences.defaultTimeframe
      : "H1";
  });
  paletteRef.current = {
    theme,
    background: preferences.chartBackground,
    bullish: preferences.bullishColor,
    bearish: preferences.bearishColor,
  };
  const appliedPrefsRef = useRef(false);
  useEffect(() => {
    if (!hydrated || appliedPrefsRef.current) return;
    appliedPrefsRef.current = true;
    let hasStoredTimeframe = false;
    try { hasStoredTimeframe = Boolean(window.localStorage.getItem("veytrix.chart-timeframe.v1")); } catch { /* ignore */ }
    const savedTimeframe = preferences.defaultTimeframe;
    if (!hasStoredTimeframe && savedTimeframe && intraday.concat("D1", "W1").includes(savedTimeframe)) {
      changeTimeframe(savedTimeframe);
    }
    if (!controlledSymbol && !initialInstrument && preferences.defaultInstrument) {
      setLocalSymbol(preferences.defaultInstrument.toUpperCase());
    }
  }, [hydrated, preferences, controlledSymbol, initialInstrument]);
  const [chartKind, setChartKind] = useState<ChartKind>(() => {
    try { const v = window.localStorage.getItem("veytrix.chart-kind.v1"); if (v === "candles" || v === "line" || v === "area") return v; } catch { /* ignore */ }
    return "candles";
  });
  const [studies, setStudies] = useState<Studies>(() => {
    try {
      const raw = window.localStorage.getItem("veytrix.studies.v1");
      if (raw) {
        const v = JSON.parse(raw);
        if (v && typeof v === "object") return { ...defaultStudies, ...v };
      }
    } catch { /* ignore */ }
    return defaultStudies;
  });
  const studiesRef = useRef<Studies>(studies);
  useEffect(() => { studiesRef.current = studies; }, [studies]);
  const [candles, setCandles] = useState<MarketCandle[]>([]);
  const [quote, setQuote] = useState<MarketQuote | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [fullScreen, setFullScreen] = useState(false);
  const [hoverLegend, setHoverLegend] = useState<Legend>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState<
    "indicators" | "style" | "interval" | "draw" | "settings" | null
  >(null);
  const [drawTab, setDrawTab] = useState<string>("All");
  const [drawToolbarOpen, setDrawToolbarOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");
  const [drawSearch, setDrawSearch] = useState("");
  const [activeTool, setActiveTool] = useState<DrawingKind | null>(null);
  const timeframeFavoritesState = useTimeframeFavorites();
  const timeframeFavorites = timeframeFavoritesState.favorites;
  const toggleTimeframeFavorite = timeframeFavoritesState.toggle;

  const [drawingFavorites, setDrawingFavorites] = useState<string[]>([]);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("veytrix.drawing-favorites.v1");
      const value = raw ? JSON.parse(raw) : [];
      if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
        setDrawingFavorites(value);
      }
    } catch {
      /* ignore */
    }
  }, []);
  const toggleDrawingFavorite = (kind: string) => {
    setDrawingFavorites((current) => {
      const next = current.includes(kind)
        ? current.filter((item) => item !== kind)
        : [...current, kind];
      try {
        window.localStorage.setItem("veytrix.drawing-favorites.v1", JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  const [showDrawingFavorites, setShowDrawingFavorites] = useState<boolean>(false);
  useEffect(() => {
    try {
      setShowDrawingFavorites(window.localStorage.getItem("veytrix.show-drawing-favorites.v1") === "1");
    } catch {
      /* ignore */
    }
  }, []);
  useEffect(() => {
    try {
      window.localStorage.setItem("veytrix.show-drawing-favorites.v1", showDrawingFavorites ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [showDrawingFavorites]);
  const [selectedDrawings, setSelectedDrawings] = useState<string[]>([]);
  const [selectedDrawing, setSelectedDrawing] = useState<Drawing | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set(["Lines"]));
  const [editColor, setEditColor] = useState("#2962ff");
  const [editWidth, setEditWidth] = useState(2);
  const [editStyle, setEditStyle] = useState<"solid" | "dashed" | "dotted">("solid");
  const [editFill, setEditFill] = useState(false);
  const [editFillColor, setEditFillColor] = useState("#2962ff");
  const [editTransparency, setEditTransparency] = useState(80);
  const [editLocked, setEditLocked] = useState(false);
  const [editText, setEditText] = useState("");
  const [editFontSize, setEditFontSize] = useState(12);
  const [editBold, setEditBold] = useState(false);
  const [editItalic, setEditItalic] = useState(false);
  const [editExtendLeft, setEditExtendLeft] = useState(false);
  const [editExtendRight, setEditExtendRight] = useState(false);
  const [editMiddlePoint, setEditMiddlePoint] = useState(false);
  const [editStats, setEditStats] = useState(false);
  const [editPriceLabels, setEditPriceLabels] = useState(false);
  const [editShowTime, setEditShowTime] = useState(false);
  const [drawMoreOpen, setDrawMoreOpen] = useState(false);

  // Fetch the setup identified by the route (View Chart) so its levels can be drawn.
  // Poll it so TP hits and stop shifts from the engine reach the chart, and fall
  // back to the signal saved by the Signal Room when a scan no longer returns it.
  useEffect(() => {
    if (!initialSetupId) { setSetupSignal(null); return; }
    let active = true;
    let timer: number | undefined;
    const readCached = (): TradingSignal | null => {
      try {
        const raw = window.sessionStorage.getItem("veytrix.view-setup.v1");
        if (!raw) return null;
        const parsed = JSON.parse(raw) as TradingSignal;
        return parsed && parsed.id === initialSetupId ? parsed : null;
      } catch {
        return null;
      }
    };
    const load = async () => {
      let found: TradingSignal | null = null;
      try {
        const list = await getSignals({ instrument: (controlledSymbol ?? localSymbol ?? initialInstrument) });
        if (!active) return;
        found = list.find((s) => s.id === initialSetupId) ?? null;
      } catch {
        found = null;
      }
      if (!active) return;
      setSetupSignal(found ?? readCached());
      if (active) timer = window.setTimeout(load, 20_000);
    };
    void load();
    return () => { active = false; if (timer !== undefined) window.clearTimeout(timer); };
  }, [initialSetupId, controlledSymbol, localSymbol, initialInstrument]);

  const wanted = controlledSymbol ?? localSymbol;
  const activeInstrument =
    instruments.find(
      (instrument) => instrument.symbol.toUpperCase() === wanted.toUpperCase(),
    ) ??
    instruments.find(
      (instrument) =>
        instrument.symbol.toUpperCase() ===
        (initialInstrument || preferences.defaultInstrument || "XAUUSD").toUpperCase(),
    ) ??
    instruments.find((instrument) => instrument.symbol.toUpperCase() === "XAUUSD") ??
    instruments[0];
  const symbol = activeInstrument?.symbol ?? "";
  const precision = precisionOf(activeInstrument);
  const isFavorite = favorites.some(
    (item) => item.toUpperCase() === symbol.toUpperCase(),
  );

  const setSymbol = (next: string) => {
    setLocalSymbol(next);
    onSymbolChange?.(next);
    updatePreferences({ defaultInstrument: next.toUpperCase() });
    setPickerOpen(false);
    setPickerSearch("");
  };

  const changeTimeframe = (next: ChartTimeframe) => {
    setTimeframe(next);
    try { window.localStorage.setItem("veytrix.chart-timeframe.v1", next); } catch { /* ignore */ }
    updatePreferences({ defaultTimeframe: next });
  };

  // Apply route-provided timeframe once.
  const appliedTfRef = useRef(false);
  useEffect(() => {
    if (appliedTfRef.current) return;
    if (!initialTimeframe) return;
    const tf = initialTimeframe as ChartTimeframe;
    if (intraday.concat("D1", "W1").includes(tf)) {
      appliedTfRef.current = true;
      changeTimeframe(tf);
    }
  }, [initialTimeframe]);

  // ------- candles -------
  useEffect(() => {
    if (!symbol) return;
    let active = true;
    let timer: number | undefined;

    const load = async () => {
      setLoading(true);
      setHoverLegend(null);
      try {
        const history = await getMarketHistory(symbol, timeframe);
        if (!active) return;
        setCandles(history);
        setError(history.length ? null : "No candles returned for this instrument.");
      } catch (loadError) {
        if (!active) return;
        setError(
          loadError instanceof Error ? loadError.message : "Chart data is unavailable.",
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
  }, [symbol, timeframe, reloadToken]);

  const applyData = useCallback(
    (data: MarketCandle[]) => {
      const s = seriesRef.current;
      if (!s.chart || !s.main) return;

      const byTime = new Map<number, MarketCandle>();
      const seen = new Set<number>();
      const candleData: { time: UTCTimestamp; open: number; high: number; low: number; close: number }[] = [];
      for (const candle of data) {
        const seconds = toUnixSeconds(candle.time);
        if (seconds === null || seen.has(seconds)) continue;
        seen.add(seconds);
        byTime.set(seconds, candle);
        candleData.push({ time: seconds as UTCTimestamp, open: candle.open, high: candle.high, low: candle.low, close: candle.close });
      }
      byTimeRef.current = byTime;
      s.byTime = byTime;

      const main = s.main;
      if (chartKind === "candles") {
        main.setData(candleData);
      } else {
        main.setData(candleData.map((candle) => ({ time: candle.time, value: candle.close })));
      }

      const closes = data.map((candle) => candle.close);
      const st = studiesRef.current;
      if (st.sma && s.sma) s.sma.setData(linePoints(data, sma(closes, 20)));
      if (st.ema && s.ema) s.ema.setData(linePoints(data, ema(closes, 50)));
      if (st.bollinger && s.bollinger.length) {
        const bands = bollinger(closes, 20, 2);
        if (s.bollinger[0]) s.bollinger[0].setData(linePoints(data, bands.upper));
        if (s.bollinger[1]) s.bollinger[1].setData(linePoints(data, bands.mid));
        if (s.bollinger[2]) s.bollinger[2].setData(linePoints(data, bands.lower));
      }
      if (st.volume && s.volume) {
        s.volume.setData(
          data.flatMap((candle) => {
            const seconds = toUnixSeconds(candle.time);
            if (seconds === null || !candle.volume) return [];
            return [{ time: seconds as UTCTimestamp, value: candle.volume, color: candle.close >= candle.open ? "rgba(8, 153, 129, 0.45)" : "rgba(242, 54, 69, 0.45)" }];
          }),
        );
      }
      if (st.rsi && s.rsi) {
        s.rsi.setData(linePoints(data, rsi(closes, 14)));
      }
      if (st.macd && s.macd) {
        const values = macd(closes);
        s.macd.hist.setData(
          linePoints(data, values.hist).map((point) => ({
            ...point,
            color: point.value >= 0 ? "rgba(8, 153, 129, 0.6)" : "rgba(242, 54, 69, 0.6)",
          })),
        );
        s.macd.line.setData(linePoints(data, values.line));
        s.macd.signal.setData(linePoints(data, values.signal));
      }

      if (!hasFittedRef.current && data.length) {
        const ts = s.chart.timeScale();
        let restored = false;
        // Keep the user's zoom and scroll position across reloads and setting changes.
        try {
          const raw = window.localStorage.getItem(viewKeyRef.current);
          if (raw) {
            const saved = JSON.parse(raw) as { from?: unknown; to?: unknown };
            const from = Number(saved.from);
            const to = Number(saved.to);
            if (Number.isFinite(from) && Number.isFinite(to)) {
              const safeFrom = Math.max(from, -5);
              const safeTo = Math.min(to, data.length + 12);
              if (safeTo - safeFrom >= 5) {
                ts.setVisibleLogicalRange({ from: safeFrom, to: safeTo });
                restored = true;
              }
            }
          }
        } catch {
          restored = false;
        }
        if (!restored) ts.fitContent();
        hasFittedRef.current = true;
      }
    },
    [chartKind, precision],
  );

  // ------- chart -------
  useEffect(() => {
    const container = canvasRef.current;
    if (!container) return;

    setSelectedDrawings([]);
    setSelectedDrawing(null);
    chartRef.current?.remove();
    chartRef.current = null;
    drawingManagerRef.current?.destroy();
    drawingManagerRef.current = null;
    seriesRef.current = { chart: null, main: null, sma: null, ema: null, bollinger: [], volume: null, volumePane: null, rsi: null, rsiPane: null, macd: null, macdPane: null, byTime: new Map() };
    hasFittedRef.current = false;
    liveBarRef.current = null;
    viewKeyRef.current = `veytrix.chart-view.v1.${symbol}.${timeframe}`;

    const palette = paletteRef.current;
    const light = palette.theme === "light";
    const background = light ? "#ffffff" : palette.background;
    const textColor = light ? "#131722" : "#d1d4dc";
    const gridColor = light ? "#e0e3eb" : "#1e222d";
    const borderColor = light ? "#e0e3eb" : "#2a2e39";
    const upColor = palette.bullish;
    const downColor = palette.bearish;

    const chart = createChart(container, {
      autoSize: true,
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: { time: true, price: true },
        axisDoubleClickReset: { time: true, price: true },
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      layout: {
        background: { type: ColorType.Solid, color: background },
        textColor,
        fontFamily: "Inter, system-ui, sans-serif",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: gridColor },
        horzLines: { color: gridColor },
      },
      rightPriceScale: {
        borderColor,
        scaleMargins: { top: 0.12, bottom: 0.08 },
      },
      timeScale: {
        borderColor,
        timeVisible: intraday.includes(timeframe),
        secondsVisible: false,
        rightOffset: 5,
        barSpacing: 7,
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#758696", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#363a45" },
        horzLine: { color: "#758696", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#363a45" },
      },
      localization: {
        priceFormatter: (price: number) => formatPrice(price, precision),
      },
    });
    chartRef.current = chart;

    const priceFormat = {
      type: "price" as const,
      precision,
      minMove: 1 / 10 ** precision,
    };

    let mainSeries: ISeriesApi<SeriesType> | null = null;
    if (chartKind === "candles") {
      mainSeries = chart.addSeries(CandlestickSeries, {
        upColor,
        downColor,
        borderVisible: false,
        wickUpColor: upColor,
        wickDownColor: downColor,
        priceFormat,
      });
    } else if (chartKind === "area") {
      mainSeries = chart.addSeries(AreaSeries, {
        lineColor: upColor,
        lineWidth: 2,
        priceFormat,
        topColor: "rgba(8, 153, 129, 0.25)",
        bottomColor: "rgba(8, 153, 129, 0.02)",
      });
    } else {
      mainSeries = chart.addSeries(LineSeries, {
        color: upColor,
        lineWidth: 2,
        priceFormat,
      });
    }

    let smaSeries: ISeriesApi<SeriesType> | null = null;
    let emaSeries: ISeriesApi<SeriesType> | null = null;
    const bollingerSeries: ISeriesApi<SeriesType>[] = [];
    if (studies.sma) {
      smaSeries = chart.addSeries(LineSeries, { color: "#2962ff", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
    }
    if (studies.ema) {
      emaSeries = chart.addSeries(LineSeries, { color: "#ff9800", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
    }
    if (studies.bollinger) {
      for (const color of ["#9c27b0", "#9c27b0", "#9c27b0"]) {
        bollingerSeries.push(
          chart.addSeries(LineSeries, { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false }),
        );
      }
    }

    const initStudies = studiesRef.current;
    let volumeSeries: ISeriesApi<SeriesType> | null = null;
    let volumePane: any = null;
    if (initStudies.volume) {
      const pane = chart.addPane();
      volumePane = pane;
      pane.setStretchFactor(0.18);
      volumeSeries = pane.addSeries(HistogramSeries, {
        priceFormat: { type: "volume" },
        priceLineVisible: false,
        lastValueVisible: false,
      });
    }

    let rsiSeries: ISeriesApi<SeriesType> | null = null;
    let rsiPane: any = null;
    if (initStudies.rsi) {
      const pane = chart.addPane();
      rsiPane = pane;
      pane.setStretchFactor(0.2);
      rsiSeries = pane.addSeries(LineSeries, {
        color: "#7e57c2",
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        priceFormat: { type: "price", precision: 2, minMove: 0.01 },
      });
      for (const level of [70, 30]) {
        rsiSeries.createPriceLine({
          price: level,
          color: "rgba(120, 123, 134, 0.6)",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: String(level),
        });
      }
    }

    let macdObj: SeriesRefs["macd"] = null;
    let macdPane: any = null;
    if (initStudies.macd) {
      const pane = chart.addPane();
      macdPane = pane;
      pane.setStretchFactor(0.22);
      const hist = pane.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false });
      const macdLine = pane.addSeries(LineSeries, { color: "#2962ff", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
      const signalLine = pane.addSeries(LineSeries, { color: "#ff9800", lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      macdObj = { hist, line: macdLine, signal: signalLine };
    }

    seriesRef.current = {
      chart,
      main: mainSeries,
      sma: smaSeries,
      ema: emaSeries,
      bollinger: bollingerSeries,
      volume: volumeSeries,
      volumePane,
      rsi: rsiSeries,
      rsiPane,
      macd: macdObj,
      macdPane,
      byTime: new Map(),
    };

    if (mainSeries) {
      try { mainSeries.applyOptions({ lastValueVisible: false }); } catch { /* ignore */ }
      const manager = new DrawingManager(chart, mainSeries, {
        magnet: "weak",
        interval: timeframe,
      });
      manager.setInterval(timeframe);
      manager.on("tool", (kind) => setActiveTool(kind));
      const drawingsKey = `veytrix.drawings.${symbol}.${timeframe}`;
      const saveDrawings = () => {
        try {
          const userDrawings = manager
            .drawings()
            .filter((d) => !setupDrawingIdsRef.current.includes(d.id));
          window.localStorage.setItem(drawingsKey, JSON.stringify(userDrawings));
        } catch { /* ignore */ }
      };
      manager.on("change", saveDrawings);
      manager.on("add", saveDrawings);
      manager.on("update", saveDrawings);
      manager.on("remove", saveDrawings);
      // Restore previously saved drawings.
      try {
        const raw = window.localStorage.getItem(drawingsKey);
        if (raw) {
          const list = JSON.parse(raw);
          if (Array.isArray(list)) {
            for (const d of list) {
              try { manager.add(d); } catch { /* ignore */ }
            }
          }
        }
      } catch { /* ignore */ }
      manager.on("textEdit", (d: Drawing) => {
        const text = window.prompt("Drawing text", d.text ?? "");
        if (text !== null) {
          d.text = text;
          manager.update(d);
        }
      });
      manager.on("tableEdit", (d, cell, box) => {
        const text = window.prompt("Cell text", (d.style?.tableCells as string[][] | undefined)?.[cell[0]]?.[cell[1]] ?? "");
        if (text !== null) {
          manager.setTableCellText(d.id, cell, text);
          manager.endTableEdit();
        }
      });
      manager.on("selection", (ids) => {
        setSelectedDrawings([...ids]);
        setDrawMoreOpen(false);
        if (ids.length === 1) {
          const d = manager.get(ids[0]) ?? null;
          setSelectedDrawing(d);
          setEditLocked(Boolean(d?.locked));
          if (d?.style) {
            setEditColor(d.style.color ?? "#2962ff");
            setEditWidth(d.style.width ?? 2);
            setEditStyle(
              d.style.lineStyle === "dashed"
                ? "dashed"
                : d.style.lineStyle === "dotted"
                  ? "dotted"
                  : "solid",
            );
            setEditFill(Boolean(d.style.fillBackground));
            setEditFillColor(d.style.backgroundColor ?? d.style.color ?? "#2962ff");
            setEditTransparency(d.style.transparency ?? 80);
            setEditText(d.text ?? d.style.text ?? "");
            setEditFontSize(d.style.fontSize ?? 12);
            setEditBold(Boolean(d.style.bold));
            setEditItalic(Boolean(d.style.italic));
            setEditExtendLeft(Boolean(d.style.extendLeft));
            setEditExtendRight(Boolean(d.style.extendRight));
            setEditMiddlePoint(Boolean(d.style.showMiddlePoint));
            setEditStats(Boolean(d.style.showStats));
            setEditPriceLabels(Boolean(d.style.showPriceLabels));
            setEditShowTime(Boolean(d.style.showTime));
          }
        } else {
          setSelectedDrawing(null);
          setEditLocked(false);
        }
      });
      drawingManagerRef.current = manager;
    }

    // Remember the visible range so a refresh or setting change keeps the zoom.
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      try {
        const range = chart.timeScale().getVisibleLogicalRange();
        if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;
        window.localStorage.setItem(
          viewKeyRef.current,
          JSON.stringify({ from: Math.round(range.from * 100) / 100, to: Math.round(range.to * 100) / 100 }),
        );
      } catch { /* ignore */ }
    });

    chart.subscribeClick(() => {
      setMenuOpen(null);
      setPickerOpen(false);
    });

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHoverLegend(null);
        return;
      }
      const candle = byTimeRef.current.get(Number(param.time));
      if (!candle) return;
      setHoverLegend({
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        changePercent:
          candle.open > 0 ? ((candle.close - candle.open) / candle.open) * 100 : null,
      });
    });

    applyData(candlesRef.current);

    return () => {
      drawingManagerRef.current?.destroy();
      drawingManagerRef.current = null;
      chart.remove();
      chartRef.current = null;
      seriesRef.current = { chart: null, main: null, sma: null, ema: null, bollinger: [], volume: null, volumePane: null, rsi: null, rsiPane: null, macd: null, macdPane: null, byTime: new Map() };
    };
  }, [
    applyData,
    chartKind,
    precision,
    timeframe,
    symbol,
  ]);

  // Apply theme / palette / style changes in place, without rebuilding the chart.
  useEffect(() => {
    const chart = chartRef.current;
    const main = seriesRef.current.main;
    if (!chart) return;
    const light = theme === "light";
    const borderColor = light ? "#e0e3eb" : "#2a2e39";
    try {
      chart.applyOptions({
        layout: {
          background: { type: ColorType.Solid, color: light ? "#ffffff" : preferences.chartBackground },
          textColor: light ? "#131722" : "#d1d4dc",
        },
        grid: {
          vertLines: { color: light ? "#e0e3eb" : "#1e222d" },
          horzLines: { color: light ? "#e0e3eb" : "#1e222d" },
        },
        rightPriceScale: { borderColor },
        timeScale: { borderColor },
      });
      if (main) {
        if (chartKind === "candles") {
          main.applyOptions({
            upColor: preferences.bullishColor,
            downColor: preferences.bearishColor,
            wickUpColor: preferences.bullishColor,
            wickDownColor: preferences.bearishColor,
          } as any);
        } else if (chartKind === "area") {
          main.applyOptions({ lineColor: preferences.bullishColor } as any);
        } else {
          main.applyOptions({ color: preferences.bullishColor } as any);
        }
      }
    } catch { /* ignore */ }
  }, [theme, preferences.chartBackground, preferences.bullishColor, preferences.bearishColor, chartKind]);

  // Add/remove indicator series when the user toggles them, without rebuilding the chart.
  useEffect(() => {
    const chart = chartRef.current;
    const s = seriesRef.current;
    if (!chart) return;
    const st = studies;
    // SMA
    if (st.sma && !s.sma) {
      s.sma = chart.addSeries(LineSeries, { color: "#2962ff", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
    } else if (!st.sma && s.sma) {
      chart.removeSeries(s.sma);
      s.sma = null;
    }
    // EMA
    if (st.ema && !s.ema) {
      s.ema = chart.addSeries(LineSeries, { color: "#ff9800", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
    } else if (!st.ema && s.ema) {
      chart.removeSeries(s.ema);
      s.ema = null;
    }
    // Bollinger
    if (st.bollinger && (!s.bollinger || s.bollinger.length === 0)) {
      const series: ISeriesApi<SeriesType>[] = [];
      for (const color of ["#9c27b0", "#9c27b0", "#9c27b0"]) {
        series.push(chart.addSeries(LineSeries, { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false }));
      }
      s.bollinger = series;
    } else if (!st.bollinger && s.bollinger && s.bollinger.length) {
      s.bollinger.forEach((series) => chart.removeSeries(series));
      s.bollinger = [];
    }
    // Volume
    if (st.volume && !s.volume) {
      const pane = chart.addPane();
      s.volumePane = pane;
      pane.setStretchFactor(0.18);
      s.volume = pane.addSeries(HistogramSeries, {
        priceFormat: { type: "volume" },
        priceLineVisible: false,
        lastValueVisible: false,
      });
    } else if (!st.volume && s.volume) {
      chart.removeSeries(s.volume);
      s.volume = null;
      if (s.volumePane) {
        try { chart.removePane(chart.panes().indexOf(s.volumePane)); } catch { /* ignore */ }
        s.volumePane = null;
      }
    }
    // RSI
    if (st.rsi && !s.rsi) {
      const pane = chart.addPane();
      s.rsiPane = pane;
      pane.setStretchFactor(0.2);
      const rsiSeries = pane.addSeries(LineSeries, {
        color: "#7e57c2",
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        priceFormat: { type: "price", precision: 2, minMove: 0.01 },
      });
      for (const level of [70, 30]) {
        rsiSeries.createPriceLine({
          price: level,
          color: "rgba(120, 123, 134, 0.6)",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: String(level),
        });
      }
      s.rsi = rsiSeries;
    } else if (!st.rsi && s.rsi) {
      chart.removeSeries(s.rsi);
      s.rsi = null;
      if (s.rsiPane) {
        try { chart.removePane(chart.panes().indexOf(s.rsiPane)); } catch { /* ignore */ }
        s.rsiPane = null;
      }
    }
    // MACD
    if (st.macd && !s.macd) {
      const pane = chart.addPane();
      s.macdPane = pane;
      pane.setStretchFactor(0.22);
      const hist = pane.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false });
      const macdLine = pane.addSeries(LineSeries, { color: "#2962ff", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
      const signalLine = pane.addSeries(LineSeries, { color: "#ff9800", lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      s.macd = { hist, line: macdLine, signal: signalLine };
    } else if (!st.macd && s.macd) {
      chart.removeSeries(s.macd.hist);
      chart.removeSeries(s.macd.line);
      chart.removeSeries(s.macd.signal);
      s.macd = null;
      if (s.macdPane) {
        try { chart.removePane(chart.panes().indexOf(s.macdPane)); } catch { /* ignore */ }
        s.macdPane = null;
      }
    }
    applyData(candlesRef.current);
  }, [studies]);

  useEffect(() => {
    try { window.localStorage.setItem("veytrix.studies.v1", JSON.stringify(studies)); } catch { /* ignore */ }
  }, [studies]);
  useEffect(() => {
    try { window.localStorage.setItem("veytrix.chart-kind.v1", chartKind); } catch { /* ignore */ }
  }, [chartKind]);
  useEffect(() => {
    candlesRef.current = candles;
    applyData(candles);
  }, [candles, applyData]);

  // Live quote for the active symbol through one small request.
  useEffect(() => {
    if (!symbol) { setQuote(null); return; }
    let active = true;
    setQuote((current) =>
      current && current.instrument.toUpperCase() === symbol.toUpperCase() ? current : null,
    );
    const load = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const found = await getMarketQuote(symbol);
        if (active && found) setQuote(found);
      } catch {
        /* keep the last good quote on a failed tick */
      }
    };
    void load();
    const id = window.setInterval(() => { void load(); }, 2000);
    return () => { active = false; window.clearInterval(id); };
  }, [symbol]);

  const livePrice =
    quote && (!quote.instrument || quote.instrument.toUpperCase() === symbol.toUpperCase())
      ? quote.last
      : undefined;
  const displayPrice =
    livePrice ?? (candles.length ? candles[candles.length - 1].close : undefined);

  // Push live price ticks into the last candle so the chart moves in real time.
  useEffect(() => {
    const s = seriesRef.current;
    const price = livePrice;
    if (!s.chart || !s.main || price === undefined || !Number.isFinite(price) || price <= 0) return;
    const step = (timeframeMinutes[timeframe] ?? 15) * 60;
    const nowSec = Math.floor(Date.now() / 1000);
    // Use the local clock for the candle bucket so the bar and its countdown agree.
    const bucket = Math.floor(nowSec / step) * step;
    const history = candlesRef.current;
    const last = history[history.length - 1];
    const lastTime = last ? toUnixSeconds(last.time) : null;
    try {
      if (chartKind === "candles") {
        if (lastTime === null || !last) return;
        if (bucket > lastTime && bucket - lastTime <= step * 3) {
          const prev =
            liveBarRef.current && liveBarRef.current.time === bucket
              ? liveBarRef.current
              : { time: bucket, open: price, high: price, low: price, close: price };
          const bar = {
            time: bucket as UTCTimestamp,
            open: prev.open,
            high: Math.max(prev.high, price),
            low: Math.min(prev.low, price),
            close: price,
          };
          liveBarRef.current = { ...bar, time: bucket };
          s.main.update(bar);
        } else {
          const base =
            liveBarRef.current && liveBarRef.current.time === lastTime
              ? liveBarRef.current
              : { time: lastTime, open: last.open, high: last.high, low: last.low, close: last.close };
          const bar = {
            time: lastTime as UTCTimestamp,
            open: base.open,
            high: Math.max(base.high, price),
            low: Math.min(base.low, price),
            close: price,
          };
          liveBarRef.current = { ...bar, time: lastTime };
          s.main.update(bar);
        }
      } else if (lastTime !== null) {
        s.main.update({ time: lastTime as UTCTimestamp, value: price });
      }
    } catch {
      /* ignore */
    }
  }, [
    livePrice,
    candles,
    timeframe,
    chartKind,
    symbol,
    applyData,
    studies,
    theme,
    preferences.bullishColor,
    preferences.bearishColor,
    preferences.chartBackground,
  ]);

  // Keep the live price + countdown tag on the right price axis at the last price.
  useEffect(() => {
    const chart = chartRef.current;
    const main = seriesRef.current.main;
    const tag = axisTagRef.current;
    if (!chart || !main || !tag || displayPrice === undefined) return;
    const update = () => {
      try {
        const y = main.priceToCoordinate(displayPrice);
        const width = chart.priceScale("right").width();
        if (y === null || !Number.isFinite(y)) {
          tag.style.visibility = "hidden";
          return;
        }
        tag.style.top = `${Math.round(y * 2) / 2}px`;
        tag.style.setProperty("--axis-w", `${Math.round(width)}px`);
        tag.style.visibility = "visible";
      } catch {
        tag.style.visibility = "hidden";
      }
    };
    update();
    const ts = chart.timeScale();
    ts.subscribeVisibleLogicalRangeChange(update);
    const id = window.setInterval(update, 500);
    window.addEventListener("resize", update);
    return () => {
      ts.unsubscribeVisibleLogicalRangeChange(update);
      window.clearInterval(id);
      window.removeEventListener("resize", update);
    };
  }, [
    displayPrice,
    symbol,
    timeframe,
    chartKind,
    studies,
    theme,
    applyData,
    preferences.bullishColor,
    preferences.bearishColor,
    preferences.chartBackground,
  ]);

  // Setup levels, target hits and trailing stop for the drawn setup.
  const setupLevels = useMemo(() => {
    if (!setupSignal || setupSignal.type !== "setup") return null;
    const entry = setupSignal.entry;
    const initialSl = setupSignal.initialStopLoss ?? setupSignal.stopLoss;
    const tp1 = setupSignal.takeProfit1 ?? setupSignal.takeProfit;
    const tp2 = setupSignal.takeProfit2;
    const tp3 = setupSignal.takeProfit3 ?? setupSignal.takeProfit ?? tp2 ?? tp1;
    if (typeof entry !== "number" || typeof initialSl !== "number") return null;
    return { entry, initialSl, tp1, tp2, tp3, isLong: setupSignal.direction === "bullish" };
  }, [setupSignal]);

  const serverStage = setupSignal?.tp3Hit ? 3 : setupSignal?.tp2Hit ? 2 : setupSignal?.tp1Hit ? 1 : 0;

  const setupStage = useMemo(() => {
    if (!setupLevels) return 0;
    let stage = serverStage;
    const price = quote?.last ?? (candles.length ? candles[candles.length - 1].close : undefined);
    if (typeof price === "number" && price > 0) {
      const hit = (level?: number) =>
        typeof level === "number" && (setupLevels.isLong ? price >= level : price <= level);
      if (stage < 1 && hit(setupLevels.tp1)) stage = 1;
      if (stage < 2 && stage >= 1 && hit(setupLevels.tp2)) stage = 2;
      if (stage < 3 && stage >= 2 && hit(setupLevels.tp3)) stage = 3;
    }
    return stage;
  }, [setupLevels, serverStage, quote, candles]);

  const effectiveStop = useMemo(() => {
    if (!setupLevels) return undefined;
    if (setupStage >= 3) return setupLevels.tp2 ?? setupLevels.tp1;
    if (setupStage === 2) return setupLevels.tp1;
    if (setupStage === 1) return setupLevels.entry;
    return setupLevels.initialSl;
  }, [setupLevels, setupStage]);

  // Drop an alert when a target is reached and the stop shifts.
  const notifiedRef = useRef<{ id: string; stage: number }>({ id: "", stage: 0 });
  const notifyRef = useRef(pushNotification);
  notifyRef.current = pushNotification;
  useEffect(() => {
    if (!setupSignal || !setupLevels) return;
    if (notifiedRef.current.id !== setupSignal.id) {
      notifiedRef.current = { id: setupSignal.id, stage: serverStage };
    }
    const previous = notifiedRef.current.stage;
    if (setupStage <= previous) return;
    const sym = setupSignal.instrument.toUpperCase();
    const href = `/charts?symbol=${encodeURIComponent(sym)}&timeframe=${encodeURIComponent(setupSignal.timeframe)}&setupId=${encodeURIComponent(setupSignal.id)}`;
    const baseId = `${setupSignal.instrument}:${setupSignal.timeframe}:${setupSignal.direction}:${setupLevels.entry}`;
    for (let stage = previous + 1; stage <= setupStage; stage += 1) {
      if (stage === 1) {
        notifyRef.current({
          id: `tp1:${baseId}`,
          kind: "tp",
          title: `TP 1 hit · ${sym}`,
          body: `Break even set. Stop loss moved to entry ${setupLevels.entry}.`,
          href,
        });
      } else if (stage === 2) {
        notifyRef.current({
          id: `tp2:${baseId}`,
          kind: "tp",
          title: `TP 2 hit · ${sym}`,
          body: `Stop loss moved to TP 1${setupLevels.tp1 != null ? ` (${setupLevels.tp1})` : ""}.`,
          href,
        });
      } else {
        notifyRef.current({
          id: `tp3:${baseId}`,
          kind: "tp",
          title: `TP 3 hit (full target) · ${sym}`,
          body: `Full target reached. Stop loss moved to TP 2${setupLevels.tp2 != null ? ` (${setupLevels.tp2})` : ""}.`,
          href,
        });
      }
    }
    notifiedRef.current.stage = setupStage;
  }, [setupStage, setupSignal, setupLevels, serverStage]);

  // Draw setup levels (entry, current SL, TPs) as horizontal price lines.
  useEffect(() => {
    const series = seriesRef.current?.main;
    if (!series) return;
    for (const line of setupLinesRef.current) {
      try { series.removePriceLine(line); } catch { /* ignore */ }
    }
    setupLinesRef.current = [];
    if (!showSetupDrawings || !setupSignal || !setupLevels) return;
    const entry = setupLevels.entry;
    const pip = (price: number) => (price >= 1000 ? 0.1 : price >= 10 ? 0.01 : 0.0001);
    const ps = pip(entry);
    const pipsOf = (price: number) => Math.round((Math.abs(price - entry) / ps) * 10) / 10;
    const side = setupLevels.isLong ? "Long" : "Short";
    const stopTitle =
      setupStage === 0
        ? `SL (-${pipsOf(setupLevels.initialSl)} pips)`
        : setupStage === 1
          ? "SL · Break even"
          : setupStage === 2
            ? "SL · TP1 locked"
            : "SL · TP2 locked";
    const levels: { price: number | undefined; color: string; title: string; solid: boolean }[] = [
      { price: entry, color: "#2962ff", title: `${side} · ${setupSignal.entryStatus === "pending" ? "Limit entry" : "Entry"}`, solid: false },
      { price: effectiveStop, color: "#e85d6a", title: stopTitle, solid: true },
      {
        price: setupLevels.tp1,
        color: "#3dba8a",
        title: `TP1${setupStage >= 1 ? " ✓" : ""}${setupLevels.tp1 != null ? ` (+${pipsOf(setupLevels.tp1)} pips)` : ""}`,
        solid: setupStage >= 1,
      },
      {
        price: setupLevels.tp2,
        color: "#3dba8a",
        title: `TP2${setupStage >= 2 ? " ✓" : ""}${setupLevels.tp2 != null ? ` (+${pipsOf(setupLevels.tp2)} pips)` : ""}`,
        solid: setupStage >= 2,
      },
      {
        price: setupLevels.tp3,
        color: "#3dba8a",
        title: `TP3${setupStage >= 3 ? " ✓" : ""}${setupLevels.tp3 != null ? ` (+${pipsOf(setupLevels.tp3)} pips)` : ""}`,
        solid: setupStage >= 3,
      },
    ];
    for (const lvl of levels) {
      if (typeof lvl.price !== "number" || !Number.isFinite(lvl.price)) continue;
      try {
        const line = series.createPriceLine({
          price: lvl.price,
          color: lvl.color,
          lineWidth: lvl.solid ? 2 : 1,
          lineStyle: lvl.solid ? 0 : 2,
          axisLabelVisible: true,
          title: lvl.title,
        });
        setupLinesRef.current.push(line);
      } catch { /* ignore */ }
    }
    return () => {
      for (const line of setupLinesRef.current) {
        try { series.removePriceLine(line); } catch { /* ignore */ }
      }
      setupLinesRef.current = [];
    };
  }, [setupSignal, setupLevels, setupStage, effectiveStop, showSetupDrawings, symbol, timeframe]);

  // Draw the Long/Short position tool for the setup.
  useEffect(() => {
    const mgr = drawingManagerRef.current;
    if (!mgr) return;
    for (const id of setupDrawingIdsRef.current) {
      try { mgr.remove(id); } catch { /* ignore */ }
    }
    setupDrawingIdsRef.current = [];
    if (!showSetupDrawings || !setupSignal || !setupLevels) return;
    const { entry, initialSl, tp3, isLong } = setupLevels;
    if (typeof entry !== "number" || typeof initialSl !== "number" || typeof tp3 !== "number") return;
    const candleList = candlesRef.current;
    const last = candleList[candleList.length - 1];
    const lastTime = last ? toUnixSeconds(last.time) : null;
    if (lastTime === null) return;
    const step = (timeframeMinutes[timeframe] ?? 15) * 60;
    // Limit / pending setups sit on the current candle and extend into the future.
    // Ready (market) setups start where the setup was issued and run to now.
    const isPending = setupSignal.entryStatus === "pending";
    let anchorTime = lastTime - step * 8;
    let endTime = lastTime + step;
    if (isPending) {
      anchorTime = lastTime;
      endTime = lastTime + step * 6;
    } else {
      const createdMs = Date.parse(setupSignal.createdAt);
      if (Number.isFinite(createdMs)) {
        const createdSec = Math.floor(createdMs / 1000);
        const anchor = [...candleList]
          .reverse()
          .find((c) => (toUnixSeconds(c.time) ?? Number.POSITIVE_INFINITY) <= createdSec + step);
        const anchorSec = anchor ? toUnixSeconds(anchor.time) : null;
        if (anchorSec !== null && anchorSec < lastTime) anchorTime = anchorSec;
      }
      endTime = Math.max(lastTime + step, anchorTime + step * 4);
    }
    const kind = isLong ? "long-position" : "short-position";
    try {
      const id = mgr.add({
        kind,
        points: [
          { time: anchorTime as any, price: entry },
          { time: endTime as any, price: entry },
        ],
        style: {
          ...defaultStyleFor(kind as DrawingKind),
          stopLevel: Math.abs(entry - initialSl),
          profitLevel: Math.abs(tp3 - entry),
          stopColor: "#e85d6a",
          targetColor: "#3dba8a",
        },
      } as any);
      if (typeof id === "string") setupDrawingIdsRef.current.push(id);
    } catch { /* ignore */ }
  }, [setupSignal, setupLevels, showSetupDrawings, timeframe, symbol]);

  useEffect(() => {
    const sync = () => setFullScreen(document.fullscreenElement === panelRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  // Close popups when tapping outside them (mobile + desktop).
  useEffect(() => {
    if (menuOpen === null && !pickerOpen) return;
    const handler = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest(".tv-menu, .tv-symbol-pop")) return;
      if (target.closest(".tv-chart-top, .tv-mobile-bar, .tv-mobile-tools, .tv-mobile-pill")) return;
      setMenuOpen(null);
      setPickerOpen(false);
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [menuOpen, pickerOpen]);

  const resetChartView = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      chart.priceScale("right").setAutoScale(true);
      chart.timeScale().fitContent();
      try { window.localStorage.removeItem(viewKeyRef.current); } catch { /* ignore */ }
    } catch {
      /* ignore */
    }
  }, []);

  const armDrawTool = (kind: DrawingKind | null) => {
    drawingManagerRef.current?.setTool(kind);
    setActiveTool(kind);
  };

  const removeSelectedDrawings = () => {
    const mgr = drawingManagerRef.current;
    if (!mgr) return;
    for (const id of selectedDrawings) {
      if (setupDrawingIdsRef.current.includes(id)) continue;
      try { mgr.remove(id); } catch { /* ignore */ }
    }
    mgr.select([]);
    setSelectedDrawings([]);
    setSelectedDrawing(null);
  };

  const toggleFullScreen = () => {
    const panel = panelRef.current;
    if (!panel) return;
    if (fullScreen && !document.fullscreenElement) {
      setFullScreen(false);
      return;
    }
    if (document.fullscreenElement === panel) {
      void document.exitFullscreen().catch(() => setFullScreen(false));
      return;
    }
    if (document.fullscreenElement && document.fullscreenElement !== panel) {
      void document.exitFullscreen().then(() => panel.requestFullscreen?.()).catch(() => setFullScreen(false));
      return;
    }
    if (typeof panel.requestFullscreen !== "function") {
      setFullScreen((current) => !current);
      return;
    }
    void panel.requestFullscreen().then(() => setFullScreen(true)).catch(() => setFullScreen(true));
  };
  // Keep state in sync if fullscreen exits via Escape.
  useEffect(() => {
    const sync = () => setFullScreen(document.fullscreenElement === panelRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  // selected drawing helpers (kept in state to avoid ref access during render)

  const updateSelected = useCallback((patch: Partial<DrawingStyle>) => {
    const mgr = drawingManagerRef.current;
    if (!mgr || selectedDrawings.length !== 1) return;
    const d = mgr.get(selectedDrawings[0]);
    if (!d) return;
    d.style = { ...d.style, ...patch };
    mgr.update(d);
  }, [selectedDrawings]);


  const pickerItems = useMemo(() => {
    const query = pickerSearch.trim().toLowerCase();
    const list = instruments.filter((instrument) => {
      if (!query) return true;
      return (
        instrument.symbol.toLowerCase().includes(query) ||
        instrument.displayName.toLowerCase().includes(query)
      );
    });
    return list
      .slice()
      .sort((a, b) => {
        const aFavorite = favorites.includes(a.symbol);
        const bFavorite = favorites.includes(b.symbol);
        if (aFavorite !== bFavorite) return Number(bFavorite) - Number(aFavorite);
        return a.symbol.localeCompare(b.symbol);
      })
      .slice(0, 200);
  }, [favorites, instruments, pickerSearch]);

  const filteredDrawTools = useMemo(() => {
    const query = drawSearch.trim().toLowerCase();
    if (!query) return DRAWING_TOOLS;
    return DRAWING_TOOLS.filter((tool) =>
      tool.label.toLowerCase().includes(query),
    );
  }, [drawSearch]);

  const lastLegend = useMemo<Legend>(() => {
    if (!candles.length) return null;
    const last = candles[candles.length - 1];
    const previous = candles.length > 1 ? candles[candles.length - 2] : null;
    return {
      open: last.open,
      high: last.high,
      low: last.low,
      close: last.close,
      changePercent:
        previous && previous.close > 0
          ? ((last.close - previous.close) / previous.close) * 100
          : null,
    };
  }, [candles]);
  const legend = hoverLegend ?? lastLegend;
  const sessionChange = changePercentOf(candles);
  const intervalLabel =
    timeframes.find((item) => item.value === timeframe)?.label ?? timeframe;

  const drawTabs = useMemo(() => {
    const names = DRAWING_GROUPS.map((g) => g.name);
    if (DRAWING_TOOLS.some((t) => !names.includes(t.group))) names.push("Other");
    return ["All", "Favourites", ...names];
  }, []);
  const activeDrawTools = useMemo(() => {
    if (drawSearch.trim()) return filteredDrawTools;
    if (drawTab === "Favourites") return DRAWING_TOOLS.filter((t) => drawingFavorites.includes(t.kind));
    if (drawTab === "All") return DRAWING_TOOLS;
    return DRAWING_TOOLS.filter((t) => t.group === drawTab);
  }, [drawTab, drawSearch, filteredDrawTools, drawingFavorites]);

  return (
    <section
      ref={panelRef}
      className={`trading-chart-panel tv-chart${compact ? " tv-chart-compact" : ""}${fullScreen ? " chart-fullscreen" : ""}`}
    >

      {menuOpen === "indicators" ? (
        <div className="tv-menu tv-menu-indicators tv-sheet">
          <div className="tv-sheet-head">
            <strong>Indicators</strong>
            <button type="button" className="tv-sheet-close" onClick={() => setMenuOpen(null)} aria-label="Close indicators">×</button>
          </div>
          {(
            [
              ["sma", "SMA 20", "Simple moving average"],
              ["ema", "EMA 50", "Exponential moving average"],
              ["bollinger", "Bollinger Bands", "20 period, 2 deviations"],
              ["volume", "Volume", "Volume histogram pane"],
              ["rsi", "RSI 14", "Relative strength pane"],
              ["macd", "MACD", "12 / 26 / 9 pane"],
            ] as const
          ).map(([key, label, hint]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={studies[key]}
                onChange={(event) =>
                  setStudies((current) => ({
                    ...current,
                    [key]: event.target.checked,
                  }))
                }
              />
              <span>
                <strong>{label}</strong>
                <small>{hint}</small>
              </span>
            </label>
          ))}
        </div>
      ) : null}

      {menuOpen === "interval" ? (
        <div className="tv-menu tv-menu-interval tv-sheet">
          <div className="tv-sheet-head">
            <strong>Interval</strong>
            <button type="button" className="tv-sheet-close" onClick={() => setMenuOpen(null)} aria-label="Close intervals">×</button>
          </div>
          <div className="tv-tf-scroll">
            <div className="tv-tf-heading">FAVOURITES</div>
            <div className="tv-tf-fav-row">
              {timeframeFavorites.length === 0 ? (
                <span className="tv-tf-fav-empty">Tap ☆ to pin a timeframe here.</span>
              ) : (
                timeframeFavorites.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    className={"tv-tf-fav" + (timeframe === tf ? " selected" : "")}
                    onClick={() => {
                      changeTimeframe(tf as ChartTimeframe);
                      setMenuOpen(null);
                    }}
                  >
                    {timeframes.find((item) => item.value === tf)?.label ?? tf}
                  </button>
                ))
              )}
            </div>
            {TF_GROUPS.map((group) => (
              <div key={group.name} className="tv-tf-group">
                <div className="tv-tf-heading">{group.name}</div>
                <div className="tv-tf-grid">
                  {group.items.map((value) => {
                    const item = timeframes.find((tf) => tf.value === value);
                    if (!item) return null;
                    return (
                      <button
                        key={value}
                        type="button"
                        className={"tv-tf-cell" + (timeframe === value ? " selected" : "")}
                        onClick={() => {
                          changeTimeframe(item.value);
                          setMenuOpen(null);
                        }}
                      >
                        {item.label}
                        <span
                          role="button"
                          tabIndex={0}
                          className={"tv-time-star" + (timeframeFavorites.includes(item.value) ? " on" : "")}
                          aria-label={timeframeFavorites.includes(item.value) ? "Remove from favourites" : "Add to favourites"}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleTimeframeFavorite(item.value);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              event.stopPropagation();
                              toggleTimeframeFavorite(item.value);
                            }
                          }}
                        >
                          {timeframeFavorites.includes(item.value) ? "★" : "☆"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {menuOpen === "style" ? (
        <div className="tv-menu tv-menu-style tv-sheet">
          <div className="tv-sheet-head">
            <strong>Chart style</strong>
            <button type="button" className="tv-sheet-close" onClick={() => setMenuOpen(null)} aria-label="Close chart style">×</button>
          </div>
          {(
            [
              ["candles", "Candles"],
              ["line", "Line"],
              ["area", "Area"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={chartKind === value ? "selected" : ""}
              onClick={() => {
                setChartKind(value);
                setMenuOpen(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {menuOpen === "settings" ? (
        <div className="tv-menu tv-menu-settings tv-sheet">
          <div className="tv-sheet-head">
            <strong>Chart settings</strong>
            <button type="button" className="tv-sheet-close" onClick={() => setMenuOpen(null)} aria-label="Close chart settings">×</button>
          </div>
          <div className="tv-tf-heading">CHART STYLE</div>
          <div className="tv-settings-styles">
            {(
              [
                ["candles", "Candles"],
                ["line", "Line"],
                ["area", "Area"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={"tv-settings-btn" + (chartKind === value ? " selected" : "")}
                onClick={() => setChartKind(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="tv-tf-heading">CHART</div>
          <div className="tv-settings-list">
            <button
              type="button"
              className={"tv-settings-btn" + (showSetupDrawings ? " selected" : "")}
              onClick={() => setShowSetupDrawings((v) => !v)}
            >
              ◎ Setups {showSetupDrawings ? "· On" : "· Off"}
            </button>
            <button
              type="button"
              className="tv-settings-btn"
              onClick={() => { resetChartView(); setMenuOpen(null); }}
            >
              ↺ Reset chart view
            </button>
            <button
              type="button"
              className="tv-settings-btn"
              onClick={() => { toggleFullScreen(); setMenuOpen(null); }}
            >
              {fullScreen ? "↙ Exit full screen" : "⛶ Full screen"}
            </button>
          </div>
        </div>
      ) : null}

      {menuOpen === "draw" ? (
        <div className="tv-menu tv-menu-draw tv-sheet">
          <div className="tv-sheet-head">
            <strong>Drawings</strong>
            <button type="button" className="tv-sheet-close" onClick={() => setMenuOpen(null)} aria-label="Close drawings">×</button>
          </div>
          <label className="tv-symbol-search">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              placeholder="Search drawing tool"
              value={drawSearch}
              onChange={(event) => setDrawSearch(event.target.value)}
            />
          </label>
          <div className="tv-draw-tabs" role="tablist">
            {drawTabs.map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={drawTab === tab}
                className={"tv-draw-tab" + (drawTab === tab ? " active" : "")}
                onClick={() => setDrawTab(tab)}
              >
                {tab}
              </button>
            ))}
          </div>
          <div className="tv-draw-list">
            {activeDrawTools.length === 0 ? (
              <span className="tv-symbol-blank">No tools match.</span>
            ) : (
              <div className="tv-draw-cards">
                {activeDrawTools.map((tool) => (
                  <button
                    key={tool.kind}
                    type="button"
                    className={"tv-tool-card" + (activeTool === tool.kind ? " selected" : "")}
                    onClick={() => {
                      drawingManagerRef.current?.setTool(tool.kind);
                      setActiveTool(tool.kind);
                      setMenuOpen(null);
                    }}
                  >
                    <span className="tv-draw-tool-icon">{tool.icon}</span>
                    <span className="tv-tool-card-label">{tool.label}</span>
                    <span
                      role="button"
                      tabIndex={0}
                      className={"tv-draw-star" + (drawingFavorites.includes(tool.kind) ? " on" : "")}
                      aria-label={drawingFavorites.includes(tool.kind) ? "Remove from favourites" : "Add to favourites"}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleDrawingFavorite(tool.kind);
                      }}
                    >
                      {drawingFavorites.includes(tool.kind) ? "★" : "☆"}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}



      <div className="chart-canvas-wrap" style={{ minHeight: 420 }}>
        <div className="tv-legend">
          <span className="tv-legend-symbol">{symbol}</span>
          <span className="tv-legend-interval">{intervalLabel}</span>
          {legend ? (
            <>
              <span>O <b>{formatPrice(legend.open, precision)}</b></span>
              <span>H <b>{formatPrice(legend.high, precision)}</b></span>
              <span>L <b>{formatPrice(legend.low, precision)}</b></span>
              <span>C <b>{formatPrice(legend.close, precision)}</b></span>
              {legend.changePercent !== null ? (
                <span className={"tv-legend-change " + (legend.changePercent >= 0 ? "up" : "down")}>
                  {legend.changePercent >= 0 ? "+" : ""}
                  {legend.changePercent.toFixed(2)}%
                </span>
              ) : null}
            </>
          ) : null}
          {sessionChange !== null ? (
            <span className={"tv-legend-session " + (sessionChange >= 0 ? "up" : "down")} title="Change over the loaded range">
              {sessionChange >= 0 ? "+" : ""}
              {sessionChange.toFixed(2)}%
            </span>
          ) : null}
        </div>


        <div className="tv-watermark" aria-hidden="true">
          <img src="/logo.svg" alt="" width={56} height={56} />
          <span>VEYTRIX</span>
        </div>

        {displayPrice !== undefined ? (
          <div
            ref={axisTagRef}
            className="tv-axis-tag"
            aria-label={`${symbol} live price and candle time left`}
            style={{ visibility: "hidden" }}
          >
            <div className="tv-axis-tag-row">
              <span className="tv-axis-tag-sym">{symbol}</span>
              <span className="tv-axis-tag-price">{formatPrice(displayPrice, precision)}</span>
            </div>
            <CandleCountdown seconds={(timeframeMinutes[timeframe] ?? 15) * 60} />
          </div>
        ) : null}

        {!selectedDrawing ? (
        <>
        <button
          type="button"
          className="tv-draw-toggle"
          onClick={() => setDrawToolbarOpen((v) => !v)}
          aria-expanded={drawToolbarOpen}
          aria-label="Toggle drawing tools"
          title="Drawing tools"
        >
          ✏
        </button>
        {drawToolbarOpen ? (
        <div className="tv-draw-float" role="toolbar" aria-label="Quick drawing tools">
          <button
            type="button"
            className={activeTool === null ? "active" : ""}
            onClick={() => armDrawTool(null)}
            title="Cursor"
            aria-label="Cursor"
          >
            ↖
          </button>
          <button
            type="button"
            className={activeTool === "trend-line" ? "active" : ""}
            onClick={() => armDrawTool("trend-line")}
            title="Trend line"
            aria-label="Trend line"
          >
            ╱
          </button>
          <button
            type="button"
            className={activeTool === "horizontal-line" ? "active" : ""}
            onClick={() => armDrawTool("horizontal-line")}
            title="Horizontal line"
            aria-label="Horizontal line"
          >
            ─
          </button>
          <button
            type="button"
            className={activeTool === "horizontal-ray" ? "active" : ""}
            onClick={() => armDrawTool("horizontal-ray")}
            title="Horizontal ray"
            aria-label="Horizontal ray"
          >
            ━
          </button>
          <span className="tv-draw-float-sep" aria-hidden="true" />
          <button
            type="button"
            className={activeTool === "rectangle" ? "active" : ""}
            onClick={() => armDrawTool("rectangle")}
            title="Rectangle"
            aria-label="Rectangle"
          >
            □
          </button>
          <button
            type="button"
            className={activeTool === "fib-retracement" ? "active" : ""}
            onClick={() => armDrawTool("fib-retracement")}
            title="Fib retracement"
            aria-label="Fib retracement"
          >
            φ
          </button>
          <span className="tv-draw-float-sep" aria-hidden="true" />
          <button
            type="button"
            className={activeTool === "long-position" ? "active" : ""}
            onClick={() => armDrawTool("long-position")}
            title="Long position"
            aria-label="Long position"
          >
            ▲
          </button>
          <button
            type="button"
            className={activeTool === "short-position" ? "active" : ""}
            onClick={() => armDrawTool("short-position")}
            title="Short position"
            aria-label="Short position"
          >
            ▼
          </button>
          <button
            type="button"
            className={activeTool === "text" ? "active" : ""}
            onClick={() => armDrawTool("text")}
            title="Text"
            aria-label="Text"
          >
            T
          </button>
          <span className="tv-draw-float-sep" aria-hidden="true" />
          <button
            type="button"
            className="tv-draw-float-danger"
            onClick={removeSelectedDrawings}
            disabled={selectedDrawings.length === 0}
            title="Remove selected drawing"
            aria-label="Remove selected drawing"
          >
            ✕
          </button>
        </div>
        ) : null}
        </>
        ) : null}

        {selectedDrawing ? (
          <div className="tv-draw-settings" role="toolbar" aria-label="Drawing settings">
            <span className="tv-ds-grip" aria-hidden="true">⋮⋮</span>
            <label className="tv-ds-color" title="Color">
              <input
                type="color"
                value={editColor}
                aria-label="Drawing color"
                onChange={(e) => {
                  setEditColor(e.target.value);
                  updateSelected({ color: e.target.value, textColor: e.target.value });
                }}
              />
            </label>
            <button
              type="button"
              className="tv-ds-btn"
              title={`Line style: ${editStyle}`}
              aria-label={`Line style: ${editStyle}`}
              onClick={() => {
                const next =
                  editStyle === "solid" ? "dashed" : editStyle === "dashed" ? "dotted" : "solid";
                setEditStyle(next);
                updateSelected({ lineStyle: next });
              }}
            >
              {editStyle === "solid" ? "──" : editStyle === "dashed" ? "┄┄" : "┈┈"}
            </button>
            <select
              className="tv-ds-width"
              value={editWidth}
              aria-label="Line width"
              title="Line width"
              onChange={(e) => {
                const v = Number(e.target.value);
                setEditWidth(v);
                updateSelected({ width: v });
              }}
            >
              {[1, 2, 3, 4, 5, 6].map((w) => (
                <option key={w} value={w}>{w}px</option>
              ))}
            </select>
            <span className="tv-draw-float-sep" aria-hidden="true" />
            <button
              type="button"
              className={"tv-ds-btn" + (editLocked ? " active" : "")}
              title={editLocked ? "Unlock drawing" : "Lock drawing"}
              aria-label={editLocked ? "Unlock drawing" : "Lock drawing"}
              aria-pressed={editLocked}
              onClick={() => {
                const mgr = drawingManagerRef.current;
                if (!mgr || selectedDrawings.length !== 1) return;
                const d = mgr.get(selectedDrawings[0]);
                if (!d) return;
                d.locked = !d.locked;
                mgr.update(d);
                setEditLocked(Boolean(d.locked));
                setSelectedDrawing({ ...d });
              }}
            >
              {editLocked ? (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="5" y="11" width="14" height="9" rx="2" />
                  <path d="M8 11V8a4 4 0 018 0v3" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="5" y="11" width="14" height="9" rx="2" />
                  <path d="M8 11V8a4 4 0 017.6-1.9" />
                </svg>
              )}
            </button>
            <button
              type="button"
              className="tv-ds-btn tv-ds-danger"
              title="Delete drawing"
              aria-label="Delete drawing"
              onClick={() => {
                const mgr = drawingManagerRef.current;
                if (!mgr || !selectedDrawing) return;
                mgr.remove(selectedDrawing.id);
                setSelectedDrawings([]);
                setSelectedDrawing(null);
                setDrawMoreOpen(false);
              }}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 7h16" />
                <path d="M9 7V5h6v2" />
                <path d="M7 7l1 12h8l1-12" />
              </svg>
            </button>
            <button
              type="button"
              className={"tv-ds-btn" + (drawMoreOpen ? " active" : "")}
              title="More settings"
              aria-label="More settings"
              aria-expanded={drawMoreOpen}
              onClick={() => setDrawMoreOpen((v) => !v)}
            >
              ⋯
            </button>
            {drawMoreOpen ? (
              <div className="tv-ds-more" role="dialog" aria-label="Drawing settings">
                <div className="tv-ds-more-head">
                  <strong>Drawing settings</strong>
                  <button type="button" className="tv-sheet-close" onClick={() => setDrawMoreOpen(false)} aria-label="Close drawing settings">×</button>
                </div>
                <div className="tv-tf-heading">STYLE</div>
                <div className="tv-ds-more-row">
                  <label className="tv-ds-check">
                    <input
                      type="checkbox"
                      checked={editFill}
                      onChange={(e) => {
                        setEditFill(e.target.checked);
                        updateSelected({ fillBackground: e.target.checked });
                      }}
                    />
                    Fill background
                  </label>
                  {editFill ? (
                    <label className="tv-ds-check">
                      Fill colour
                      <input
                        type="color"
                        value={editFillColor}
                        onChange={(e) => {
                          setEditFillColor(e.target.value);
                          updateSelected({ backgroundColor: e.target.value });
                        }}
                      />
                    </label>
                  ) : null}
                </div>
                <label className="tv-ds-more-row">
                  Transparency
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={editTransparency}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setEditTransparency(v);
                      updateSelected({ transparency: v });
                    }}
                  />
                  <span>{editTransparency}</span>
                </label>
                <div className="tv-ds-more-row">
                  <label className="tv-ds-check">
                    <input type="checkbox" checked={editMiddlePoint} onChange={(e) => { setEditMiddlePoint(e.target.checked); updateSelected({ showMiddlePoint: e.target.checked }); }} />
                    Middle point
                  </label>
                  <label className="tv-ds-check">
                    <input type="checkbox" checked={editExtendLeft} onChange={(e) => { setEditExtendLeft(e.target.checked); updateSelected({ extendLeft: e.target.checked }); }} />
                    Extend left
                  </label>
                  <label className="tv-ds-check">
                    <input type="checkbox" checked={editExtendRight} onChange={(e) => { setEditExtendRight(e.target.checked); updateSelected({ extendRight: e.target.checked }); }} />
                    Extend right
                  </label>
                </div>
                <div className="tv-tf-heading">TEXT</div>
                <label className="tv-ds-more-row">
                  <input className="tv-ds-text" type="text" value={editText} placeholder="Label text" onChange={(e) => { setEditText(e.target.value); updateSelected({ text: e.target.value }); }} />
                </label>
                <div className="tv-ds-more-row">
                  <label className="tv-ds-check">
                    Size
                    <select className="tv-ds-width" value={editFontSize} onChange={(e) => { const v = Number(e.target.value); setEditFontSize(v); updateSelected({ fontSize: v }); }}>
                      {[10, 11, 12, 14, 16, 20, 24].map((size) => (
                        <option key={size} value={size}>{size}px</option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className={"tv-settings-btn" + (editBold ? " selected" : "")} onClick={() => { const v = !editBold; setEditBold(v); updateSelected({ bold: v }); }}><b>B</b></button>
                  <button type="button" className={"tv-settings-btn" + (editItalic ? " selected" : "")} onClick={() => { const v = !editItalic; setEditItalic(v); updateSelected({ italic: v }); }}><i>I</i></button>
                </div>
                <div className="tv-tf-heading">LABELS</div>
                <div className="tv-ds-more-row">
                  <label className="tv-ds-check">
                    <input type="checkbox" checked={editStats} onChange={(e) => { setEditStats(e.target.checked); updateSelected({ showStats: e.target.checked }); }} />
                    Stats
                  </label>
                  <label className="tv-ds-check">
                    <input type="checkbox" checked={editPriceLabels} onChange={(e) => { setEditPriceLabels(e.target.checked); updateSelected({ showPriceLabels: e.target.checked }); }} />
                    Price labels
                  </label>
                  <label className="tv-ds-check">
                    <input type="checkbox" checked={editShowTime} onChange={(e) => { setEditShowTime(e.target.checked); updateSelected({ showTime: e.target.checked }); }} />
                    Time label
                  </label>
                </div>
                <div className="tv-tf-heading">ACTIONS</div>
                <div className="tv-ds-more-actions">
                  <button
                    type="button"
                    onClick={() => {
                      const mgr = drawingManagerRef.current;
                      if (!mgr || !selectedDrawing) return;
                      mgr.bringToFront(selectedDrawing.id);
                    }}
                  >
                    Front
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const mgr = drawingManagerRef.current;
                      if (!mgr || !selectedDrawing) return;
                      mgr.sendToBack(selectedDrawing.id);
                    }}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const mgr = drawingManagerRef.current;
                      if (!mgr || !selectedDrawing) return;
                      mgr.toggleAnchored(selectedDrawing.id);
                    }}
                  >
                    Anchor
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const mgr = drawingManagerRef.current;
                      if (!mgr || !selectedDrawing) return;
                      const { id, ...rest } = selectedDrawing;
                      mgr.add(rest as unknown as Parameters<typeof mgr.add>[0]);
                      setDrawMoreOpen(false);
                    }}
                  >
                    Duplicate
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const mgr = drawingManagerRef.current;
                      if (!mgr || !selectedDrawing) return;
                      mgr.setHidden(selectedDrawing.id, true);
                      mgr.select([]);
                      setSelectedDrawings([]);
                      setSelectedDrawing(null);
                      setDrawMoreOpen(false);
                    }}
                  >
                    Hide
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <div
          ref={canvasRef}
          className="chart-canvas tv-canvas"
          aria-label={`${symbol} ${intervalLabel} chart`}
        />

        {(loading && candles.length === 0) || error ? (
          <div className="chart-overlay" role={error ? "alert" : "status"}>
            {error ? (
              <>
                <span className="chart-placeholder-icon" aria-hidden="true">⌁</span>
                <strong>
                  {!symbol
                    ? "Select a market to load its chart."
                    : "Chart data unavailable"}
                </strong>
                <span>
                  {error}
                  <button
                    type="button"
                    className="tv-retry"
                    onClick={() => setReloadToken((token) => token + 1)}
                  >
                    Retry
                  </button>
                </span>
              </>
            ) : (
              <VeytrixLoader variant="inline" label="Loading chart…" />
            )}
          </div>
        ) : null}


      </div>

      <div className="tv-chart-top">
        {onToggleWatchlist ? (
          <button
            type="button"
            className={"tv-wl-toggle" + (watchlistOpen ? " active" : "")}
            onClick={onToggleWatchlist}
            aria-label={watchlistOpen ? "Hide watchlist" : "Show watchlist"}
          >
            ☰
          </button>
        ) : null}
        <div className="tv-symbol-wrap">
          {favorites.length > 0 ? (
            <div className="tv-symbol-fav-pairs" role="tablist" aria-label="Favourite pairs">
              {favorites.map((pair) => (
                <button
                  key={pair}
                  type="button"
                  className={"tv-symbol-fav-pair" + (pair.toUpperCase() === symbol.toUpperCase() ? " active" : "")}
                  onClick={() => setSymbol(pair)}
                >
                  {pair}
                </button>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            className="tv-symbol-button"
            onClick={() => setPickerOpen((open) => !open)}
            aria-expanded={pickerOpen}
            aria-label="Change symbol"
          >
            <span className="tv-symbol-text">
              <strong>{symbol || "Select"}</strong>
              <small>{activeInstrument?.displayName}</small>
            </span>
            <span className="tv-symbol-caret">▾</span>
          </button>
          {pickerOpen ? (
            <div className="tv-symbol-pop">
              <label className="tv-symbol-search">
                <span aria-hidden="true">⌕</span>
                <input
                  type="search"
                  value={pickerSearch}
                  placeholder="Search symbol or name"
                  onChange={(event) => setPickerSearch(event.target.value)}
                  autoFocus
                />
              </label>
              <ul className="tv-symbol-list">
                {pickerItems.map((instrument) => (
                  <li key={instrument.symbol}>
                    <button
                      type="button"
                      className={
                        "tv-symbol-option" +
                        (instrument.symbol === symbol ? " selected" : "")
                      }
                      onClick={() => setSymbol(instrument.symbol)}
                    >
                      <span className="tv-symbol-option-text">
                        <strong>{instrument.symbol}</strong>
                        <small>{instrument.displayName}</small>
                      </span>
                      <span
                        className={
                          "tv-star small" +
                          (favorites.includes(instrument.symbol) ? " on" : "")
                        }
                        role="button"
                        tabIndex={0}
                        aria-label={
                          favorites.includes(instrument.symbol)
                            ? "Remove from watchlist"
                            : "Add to watchlist"
                        }
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleFavorite(instrument.symbol);
                        }}
                      >
                        {favorites.includes(instrument.symbol) ? "★" : "☆"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <div className="tv-intervals">
          {timeframeFavorites.length > 0
            ? timeframeFavorites.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  className={"tv-interval" + (tf === timeframe ? " active" : "")}
                  onClick={() => changeTimeframe(tf as ChartTimeframe)}
                >
                  {timeframes.find((item) => item.value === tf)?.label ?? tf}
                </button>
              ))
            : timeframes.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className={"tv-interval" + (timeframe === item.value ? " active" : "")}
                  onClick={() => changeTimeframe(item.value)}
                >
                  {item.label}
                </button>
              ))}
          <button
            type="button"
            className={"tv-interval tv-interval-more" + (menuOpen === "interval" ? " active" : "")}
            onClick={() =>
              setMenuOpen((current) => (current === "interval" ? null : "interval"))
            }
            aria-label="All timeframes"
            title="All timeframes"
          >
            ⋯
          </button>
        </div>
        <div className="tv-chart-actions">
          <button
            type="button"
            className={"tv-action" + (menuOpen === "draw" ? " active" : "")}
            onClick={() =>
              setMenuOpen((current) => (current === "draw" ? null : "draw"))
            }
          >
            ✏ <span className="tv-action-label">Draw</span>
          </button>
          <button
            type="button"
            className={"tv-action" + (menuOpen === "style" ? " active" : "")}
            onClick={() =>
              setMenuOpen((current) => (current === "style" ? null : "style"))
            }
          >
            ✎ <span className="tv-action-label">Style</span>
          </button>
          <button
            type="button"
            className={"tv-action" + (menuOpen === "indicators" ? " active" : "")}
            onClick={() =>
              setMenuOpen((current) => (current === "indicators" ? null : "indicators"))
            }
          >
            ƒx <span className="tv-action-label">Indicators</span>
          </button>
          <button
            type="button"
            className={"tv-action" + (showSetupDrawings ? " active" : "")}
            onClick={() => setShowSetupDrawings((v) => !v)}
            aria-pressed={showSetupDrawings}
            title="Show or hide setup drawings"
          >
            ◎ <span className="tv-action-label">Setups</span>
          </button>
          <button
            type="button"
            className="tv-action"
            onClick={resetChartView}
            aria-label="Reset chart view"
            title="Reset chart view"
          >
            ↺ <span className="tv-action-label">Reset</span>
          </button>
          <button
            type="button"
            className="tv-action"
            onClick={toggleFullScreen}
            aria-label={fullScreen ? "Exit full screen" : "Full screen chart"}
          >
            {fullScreen ? "↙" : "⛶"}
          </button>
        </div>
      </div>
      <div className="tv-mobile-bar">
        {backHref ? (
          <Link href={backHref} className="tv-mobile-back" aria-label="Back to Market Watchlist">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
          </Link>
        ) : null}
        <div className="tv-mobile-pill">
          <div className="tv-symbol-wrap">
            <button
              type="button"
              className="tv-mobile-symbol"
              onClick={() => {
                setDrawToolbarOpen(false);
                setPickerOpen((open) => !open);
              }}
              aria-expanded={pickerOpen}
              aria-label="Change symbol"
            >
              <strong>{symbol || "Select"}</strong>
            </button>
            {pickerOpen ? (
              <div className="tv-symbol-pop">
                <label className="tv-symbol-search">
                  <span aria-hidden="true">⌕</span>
                  <input
                    type="search"
                    value={pickerSearch}
                    placeholder="Search symbol or name"
                    onChange={(event) => setPickerSearch(event.target.value)}
                    autoFocus
                  />
                </label>
                <ul className="tv-symbol-list">
                  {pickerItems.map((instrument) => (
                    <li key={instrument.symbol}>
                      <button
                        type="button"
                        className={
                          "tv-symbol-option" +
                          (instrument.symbol === symbol ? " selected" : "")
                        }
                        onClick={() => setSymbol(instrument.symbol)}
                      >
                        <span className="tv-symbol-option-text">
                          <strong>{instrument.symbol}</strong>
                          <small>{instrument.displayName}</small>
                        </span>
                        <span
                          className={
                            "tv-star small" +
                            (favorites.includes(instrument.symbol) ? " on" : "")
                          }
                          role="button"
                          tabIndex={0}
                          aria-label={
                            favorites.includes(instrument.symbol)
                              ? "Remove from watchlist"
                              : "Add to watchlist"
                          }
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleFavorite(instrument.symbol);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              event.stopPropagation();
                              toggleFavorite(instrument.symbol);
                            }
                          }}
                        >
                          {favorites.includes(instrument.symbol) ? "★" : "☆"}
                        </span>
                      </button>
                    </li>
                  ))}
                  {pickerItems.length === 0 ? (
                    <li className="tv-symbol-blank">No instruments match this search.</li>
                  ) : null}
                </ul>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="tv-mobile-tf"
            onClick={() => {
              setDrawToolbarOpen(false);
              setPickerOpen(false);
              setMenuOpen((current) => (current === "interval" ? null : "interval"));
            }}
            aria-label="Change timeframe"
            aria-expanded={menuOpen === "interval"}
          >
            {intervalLabel}
            <span className="tv-mobile-caret" aria-hidden="true">▾</span>
          </button>
          <button
            type="button"
            className={"tv-mobile-icon" + (menuOpen === "indicators" ? " active" : "")}
            onClick={() => {
              setDrawToolbarOpen(false);
              setPickerOpen(false);
              setMenuOpen((current) => (current === "indicators" ? null : "indicators"));
            }}
            aria-label="Indicators"
            aria-expanded={menuOpen === "indicators"}
            title="Indicators"
          >
            ƒx
          </button>
          <button
            type="button"
            className={"tv-mobile-icon" + (activeTool !== null || drawToolbarOpen ? " active" : "")}
            onClick={() => {
              setPickerOpen(false);
              setMenuOpen((current) => (current === "draw" ? null : "draw"));
            }}
            aria-label="Drawing tools"
            aria-expanded={menuOpen === "draw"}
            title="Drawing tools"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 20l1-5L16.5 3.5a2.1 2.1 0 013 3L8 18l-4 2z" />
              <path d="M14.5 5.5l3 3" />
            </svg>
          </button>
          <button
            type="button"
            className={"tv-mobile-icon" + (menuOpen === "settings" ? " active" : "")}
            onClick={() => {
              setDrawToolbarOpen(false);
              setPickerOpen(false);
              setMenuOpen((current) => (current === "settings" ? null : "settings"));
            }}
            aria-label="Chart settings"
            aria-expanded={menuOpen === "settings"}
            title="Chart settings"
          >
            ⋯
          </button>
        </div>
      </div>

      <div className="tv-chart-foot">
        <span className="tv-chart-foot-brand">
          <img src="/logo.svg" alt="" width={14} height={14} />
          {activeInstrument
            ? `${activeInstrument.symbol} · ${activeInstrument.displayName}`
            : "Veytrix chart"}
        </span>
        <span className="tv-chart-foot-right">
          {loading ? "Updating…" : "Veytrix · Biquote data"}
        </span>
      </div>
    </section>
  );
}
