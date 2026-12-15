"use client";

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
import type { ChartTimeframe, MarketCandle, MarketInstrument } from "@veytrix/shared";
import { getMarketHistory } from "@/lib/market-data-api";
import { DrawingManager, type Drawing, type DrawingKind, type DrawingStyle } from "lightweight-charts-drawing";
import { useHydrated, usePreferences } from "./theme-provider";
import { useMarketFavorites } from "./market-watch";
import { bollinger, ema, macd, rsi, sma } from "./chart/indicators";
import { VeytrixLoader } from "./veytrix-loader";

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

const intraday: ChartTimeframe[] = ["M1", "M3", "M5", "M15", "M30", "H1", "H4"];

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
  rsi: ISeriesApi<SeriesType> | null;
  macd: { hist: ISeriesApi<SeriesType>; line: ISeriesApi<SeriesType>; signal: ISeriesApi<SeriesType> } | null;
  byTime: Map<number, MarketCandle>;
};

export function TradingChart({
  instruments,
  initialInstrument = "",
  compact = false,
  symbol: controlledSymbol,
  onSymbolChange,
  watchlistOpen,
  onToggleWatchlist,
}: {
  instruments: MarketInstrument[];
  initialInstrument?: string;
  compact?: boolean;
  symbol?: string;
  onSymbolChange?: (symbol: string) => void;
  watchlistOpen?: boolean;
  onToggleWatchlist?: () => void;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const byTimeRef = useRef(new Map<number, MarketCandle>());
  const seriesRef = useRef<SeriesRefs>({ chart: null, main: null, sma: null, ema: null, bollinger: [], volume: null, rsi: null, macd: null, byTime: new Map() });
  const candlesRef = useRef<MarketCandle[]>([]);
  const hasFittedRef = useRef(false);
  const drawingManagerRef = useRef<DrawingManager | null>(null);

  const hydrated = useHydrated();
  const { preferences } = usePreferences();
  const { favorites, toggle: toggleFavorite } = useMarketFavorites();
  const theme = useSyncExternalStore(
    subscribeToResolvedTheme,
    getResolvedTheme,
    getServerTheme,
  );

  const [localSymbol, setLocalSymbol] = useState(initialInstrument);
  const [timeframe, setTimeframe] = useState<ChartTimeframe>(() =>
    intraday.concat("D1", "W1").includes(preferences.defaultTimeframe)
      ? preferences.defaultTimeframe
      : "H1",
  );
  const [chartKind, setChartKind] = useState<ChartKind>("candles");
  const [studies, setStudies] = useState<Studies>(defaultStudies);
  const [candles, setCandles] = useState<MarketCandle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [fullScreen, setFullScreen] = useState(false);
  const [hoverLegend, setHoverLegend] = useState<Legend>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState<
    "indicators" | "style" | "interval" | "draw" | null
  >(null);
  const [pickerSearch, setPickerSearch] = useState("");
  const [drawSearch, setDrawSearch] = useState("");
  const [activeTool, setActiveTool] = useState<DrawingKind | null>(null);
  const [selectedDrawings, setSelectedDrawings] = useState<string[]>([]);
  const [selectedDrawing, setSelectedDrawing] = useState<Drawing | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set(["Lines"]));
  const [editColor, setEditColor] = useState("#2962ff");
  const [editWidth, setEditWidth] = useState(2);
  const [editStyle, setEditStyle] = useState<"solid" | "dashed" | "dotted">("solid");
  const [editFill, setEditFill] = useState(false);
  const [editFillColor, setEditFillColor] = useState("#2962ff");
  const [editTransparency, setEditTransparency] = useState(80);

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
    setPickerOpen(false);
    setPickerSearch("");
  };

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
      if (studies.sma && s.sma) s.sma.setData(linePoints(data, sma(closes, 20)));
      if (studies.ema && s.ema) s.ema.setData(linePoints(data, ema(closes, 50)));
      if (studies.bollinger && s.bollinger.length) {
        const bands = bollinger(closes, 20, 2);
        if (s.bollinger[0]) s.bollinger[0].setData(linePoints(data, bands.upper));
        if (s.bollinger[1]) s.bollinger[1].setData(linePoints(data, bands.mid));
        if (s.bollinger[2]) s.bollinger[2].setData(linePoints(data, bands.lower));
      }
      if (studies.volume && s.volume) {
        s.volume.setData(
          data.flatMap((candle) => {
            const seconds = toUnixSeconds(candle.time);
            if (seconds === null || !candle.volume) return [];
            return [{ time: seconds as UTCTimestamp, value: candle.volume, color: candle.close >= candle.open ? "rgba(8, 153, 129, 0.45)" : "rgba(242, 54, 69, 0.45)" }];
          }),
        );
      }
      if (studies.rsi && s.rsi) {
        s.rsi.setData(linePoints(data, rsi(closes, 14)));
      }
      if (studies.macd && s.macd) {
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
        s.chart.timeScale().fitContent();
        hasFittedRef.current = true;
      }
    },
    [chartKind, studies, precision],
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
    seriesRef.current = { chart: null, main: null, sma: null, ema: null, bollinger: [], volume: null, rsi: null, macd: null, byTime: new Map() };
    hasFittedRef.current = false;

    const light = theme === "light";
    const background = light ? "#ffffff" : preferences.chartBackground;
    const textColor = light ? "#131722" : "#d1d4dc";
    const gridColor = light ? "#e0e3eb" : "#1e222d";
    const borderColor = light ? "#e0e3eb" : "#2a2e39";
    const upColor = preferences.bullishColor;
    const downColor = preferences.bearishColor;

    const chart = createChart(container, {
      autoSize: true,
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

    let volumeSeries: ISeriesApi<SeriesType> | null = null;
    if (studies.volume) {
      const pane = chart.addPane();
      pane.setStretchFactor(0.18);
      volumeSeries = pane.addSeries(HistogramSeries, {
        priceFormat: { type: "volume" },
        priceLineVisible: false,
        lastValueVisible: false,
      });
    }

    let rsiSeries: ISeriesApi<SeriesType> | null = null;
    if (studies.rsi) {
      const pane = chart.addPane();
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
    if (studies.macd) {
      const pane = chart.addPane();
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
      rsi: rsiSeries,
      macd: macdObj,
      byTime: new Map(),
    };

    if (mainSeries) {
      const manager = new DrawingManager(chart, mainSeries, {
        magnet: "weak",
        interval: timeframe,
      });
      manager.setInterval(timeframe);
      manager.on("tool", (kind) => setActiveTool(kind));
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
        if (ids.length === 1) {
          const d = manager.get(ids[0]) ?? null;
          setSelectedDrawing(d);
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
          }
        } else {
          setSelectedDrawing(null);
        }
      });
      drawingManagerRef.current = manager;
    }

    chart.timeScale().fitContent();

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
      seriesRef.current = { chart: null, main: null, sma: null, ema: null, bollinger: [], volume: null, rsi: null, macd: null, byTime: new Map() };
    };
  }, [
    applyData,
    chartKind,
    precision,
    preferences.bullishColor,
    preferences.bearishColor,
    preferences.chartBackground,
    studies,
    theme,
    timeframe,
    symbol,
  ]);

  useEffect(() => {
    candlesRef.current = candles;
    applyData(candles);
  }, [candles, applyData]);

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

  const toggleFullScreen = () => {
    const panel = panelRef.current;
    if (!panel) return;
    if (document.fullscreenElement === panel) {
      void document.exitFullscreen();
      return;
    }
    if (typeof panel.requestFullscreen !== "function") {
      setFullScreen((current) => !current);
      return;
    }
    void panel.requestFullscreen().catch(() => setFullScreen(true));
  };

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

  // group draw tools for menu
  const groupedDrawTools = useMemo(() => {
    if (drawSearch.trim()) return null;
    const groups = DRAWING_GROUPS.map((g) => ({
      ...g,
      tools: DRAWING_TOOLS.filter((t) => t.group === g.name),
    })).filter((g) => g.tools.length > 0);
    const groupedKinds = new Set(DRAWING_GROUPS.flatMap((g) => g.kinds));
    const otherTools = DRAWING_TOOLS.filter((t) => !groupedKinds.has(t.kind));
    if (otherTools.length) groups.push({ name: "Other", icon: "•", kinds: [], tools: otherTools });
    return groups;
  }, [drawSearch]);

  return (
    <section
      ref={panelRef}
      className={`trading-chart-panel tv-chart${compact ? " tv-chart-compact" : ""}${fullScreen ? " chart-fullscreen" : ""}`}
    >

      {menuOpen === "indicators" ? (
        <div className="tv-menu tv-menu-indicators">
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
        <div className="tv-menu tv-menu-interval">
          {timeframes.map((item) => (
            <button
              key={item.value}
              type="button"
              className={timeframe === item.value ? "selected" : ""}
              onClick={() => {
                setTimeframe(item.value);
                setMenuOpen(null);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      {menuOpen === "style" ? (
        <div className="tv-menu tv-menu-style">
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

      {menuOpen === "draw" ? (
        <div className="tv-menu tv-menu-draw">
          <label className="tv-symbol-search">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              placeholder="Search drawing tool"
              value={drawSearch}
              onChange={(event) => setDrawSearch(event.target.value)}
              autoFocus
            />
          </label>
          <div className="tv-draw-list">
            {groupedDrawTools
              ? groupedDrawTools.map((group) => (
                  <div key={group.name} className="tv-draw-group">
                    <button
                      type="button"
                      className="tv-draw-group-head"
                      onClick={() =>
                        setExpandedGroups((current) => {
                          const next = new Set(current);
                          if (next.has(group.name)) next.delete(group.name);
                          else next.add(group.name);
                          return next;
                        })
                      }
                    >
                      <span>{group.icon}</span> {group.name}
                      <span className="tv-draw-group-count">{group.tools.length}</span>
                    </button>
                    {expandedGroups.has(group.name) ? (
                      <div className="tv-draw-group-tools">
                        {group.tools.map((tool) => (
                          <button
                            key={tool.kind}
                            type="button"
                            className={activeTool === tool.kind ? "selected" : ""}
                            onClick={() => {
                              drawingManagerRef.current?.setTool(tool.kind);
                              setActiveTool(tool.kind);
                              setMenuOpen(null);
                            }}
                          >
                            <span className="tv-draw-tool-icon">{tool.icon}</span>
                            {tool.label}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))
              : (
                  <div className="tv-draw-flat">
                    {filteredDrawTools.map((tool) => (
                      <button
                        key={tool.kind}
                        type="button"
                        className={activeTool === tool.kind ? "selected" : ""}
                        onClick={() => {
                          drawingManagerRef.current?.setTool(tool.kind);
                          setActiveTool(tool.kind);
                          setMenuOpen(null);
                        }}
                      >
                        <span className="tv-draw-tool-icon">{tool.icon}</span>
                        {tool.label}
                      </button>
                    ))}
                  </div>
                )}
            {filteredDrawTools.length === 0 ? (
              <span className="tv-symbol-blank">No tools match.</span>
            ) : null}
          </div>
        </div>
      ) : null}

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
          {timeframes.map((item) => (
            <button
              key={item.value}
              type="button"
              className={"tv-interval" + (timeframe === item.value ? " active" : "")}
              onClick={() => setTimeframe(item.value)}
            >
              {item.label}
            </button>
          ))}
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
            className="tv-action"
            onClick={toggleFullScreen}
            aria-label={fullScreen ? "Exit full screen" : "Full screen chart"}
          >
            {fullScreen ? "↙" : "⛶"}
          </button>
        </div>
      </div>

      <div className="chart-canvas-wrap">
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

        {selectedDrawing ? (
          <div className="tv-draw-editor" role="dialog" aria-label="Drawing settings">
            <div className="tv-draw-editor-head">
              <strong>{selectedDrawing.kind}</strong>
              <button
                type="button"
                onClick={() => {
                                     drawingManagerRef.current?.select([]);
                  setSelectedDrawings([]);
                  setSelectedDrawing(null);
                }}
              >
                ×
              </button>
            </div>
            <label>
              Color
              <input
                type="color"
                value={editColor}
                onChange={(e) => {
                  setEditColor(e.target.value);
                  updateSelected({ color: e.target.value, textColor: e.target.value });
                }}
              />
            </label>
            <label>
              Width
              <input
                type="range"
                min={1}
                max={6}
                value={editWidth}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setEditWidth(v);
                  updateSelected({ width: v });
                }}
              />
              <span>{editWidth}</span>
            </label>
            <label>
              Style
              <select
                value={editStyle}
                onChange={(e) => {
                  const v = e.target.value as "solid" | "dashed" | "dotted";
                  setEditStyle(v);
                  updateSelected({ lineStyle: v });
                }}
              >
                <option value="solid">Solid</option>
                <option value="dashed">Dashed</option>
                <option value="dotted">Dotted</option>
              </select>
            </label>
            <label>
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
              <label>
                Fill color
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
            <label>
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
            <div className="tv-draw-editor-actions">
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
                }}
              >
                Hide
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  const mgr = drawingManagerRef.current;
                  if (!mgr || !selectedDrawing) return;
                  mgr.remove(selectedDrawing.id);
                  setSelectedDrawings([]);
                  setSelectedDrawing(null);
                }}
              >
                Delete
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="tv-mobile-bar">
        <div className="tv-mobile-pill">
          <div className="tv-symbol-wrap">
            <button
              type="button"
              className="tv-mobile-symbol"
              onClick={() => setPickerOpen((open) => !open)}
              aria-expanded={pickerOpen}
              aria-label="Change symbol"
            >
              <span className="tv-mobile-badge" aria-hidden="true">
                {symbol.slice(0, 2) || "VX"}
              </span>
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
            onClick={() =>
              setMenuOpen((current) => (current === "interval" ? null : "interval"))
            }
            aria-label="Change timeframe"
          >
            {intervalLabel}
          </button>
        </div>
        <div className="tv-mobile-tools">
          {onToggleWatchlist ? (
            <button
              type="button"
              className={"tv-mobile-tool" + (watchlistOpen ? " active" : "")}
              onClick={onToggleWatchlist}
              aria-label={watchlistOpen ? "Hide watchlist" : "Show watchlist"}
            >
              ☰
            </button>
          ) : null}
          <button
            type="button"
            className={"tv-mobile-tool" + (menuOpen === "draw" ? " active" : "")}
            onClick={() => setMenuOpen((current) => (current === "draw" ? null : "draw"))}
            aria-label="Drawing tools"
          >
            ✏
          </button>
          <button
            type="button"
            className={"tv-mobile-tool" + (menuOpen === "style" ? " active" : "")}
            onClick={() => setMenuOpen((current) => (current === "style" ? null : "style"))}
            aria-label="Chart style"
          >
            ✎
          </button>
          <button
            type="button"
            className={"tv-mobile-tool" + (menuOpen === "indicators" ? " active" : "")}
            onClick={() => setMenuOpen((current) => (current === "indicators" ? null : "indicators"))}
            aria-label="Indicators"
          >
            ƒx
          </button>
          <button
            type="button"
            className="tv-mobile-tool"
            onClick={toggleFullScreen}
            aria-label={fullScreen ? "Exit full screen" : "Full screen chart"}
          >
            {fullScreen ? "↙" : "⛶"}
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
