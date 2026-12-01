"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useRouter } from "next/navigation";
import type { ChartTimeframe, MarketCandle, MarketInstrument, TradingSignal } from "@veytrix/shared";
import { getMarketHistory, getSignals } from "@/lib/market-data-api";
import { usePreferences } from "./theme-provider";
import { VeytrixLoader } from "./veytrix-loader";

type DrawingTool = "cursor" | "trend" | "ray" | "horizontal" | "vertical" | "rectangle" | "fib";
type ChartStyle = "candles" | "bars" | "line" | "area";
type Drawing = { id: number; tool: Exclude<DrawingTool, "cursor">; x1: number; y1: number; x2: number; y2: number };

const WIDTH = 1000;
const HEIGHT = 560;
const PAD = { left: 12, right: 78, top: 28, bottom: 28 };
const timeframes: ChartTimeframe[] = ["M1", "M3", "M5", "M15", "M30", "H1", "H4", "D1", "W1"];

function isLightColor(hex: string): boolean {
  const value = hex.replace("#", "");
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return false;
  const channels = [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16) / 255);
  const linear = channels.map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2] > 0.55;
}

function formatCandleTime(value: string, timeframe: ChartTimeframe): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return timeframe === "D1" || timeframe === "W1"
    ? new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date)
    : new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

function pairFlags(symbol: string): string {
  const s = symbol.toUpperCase().replace(/[^A-Z]/g, "");
  if (s.startsWith("XAU")) return "🥇";
  if (s.startsWith("XAG")) return "🥈";
  if (s.startsWith("BTC")) return "₿";
  return "";
}

function sma(values: number[], period: number): Array<number | null> {
  return values.map((_, index) =>
    index + 1 < period
      ? null
      : values.slice(index + 1 - period, index + 1).reduce((a, b) => a + b, 0) / period,
  );
}

function rsi(values: number[], period = 14): Array<number | null> {
  return values.map((_, index) => {
    if (index < period) return null;
    let gains = 0;
    let losses = 0;
    for (let cursor = index - period + 1; cursor <= index; cursor += 1) {
      const delta = values[cursor] - values[cursor - 1];
      if (delta > 0) gains += delta;
      else losses -= delta;
    }
    if (losses === 0) return 100;
    const strength = gains / losses;
    return 100 - 100 / (1 + strength);
  });
}

function bollinger(values: number[], period = 20, multiplier = 2) {
  const middle = sma(values, period);
  const upper = values.map((_, index) => {
    if (index + 1 < period || middle[index] == null) return null;
    const window = values.slice(index + 1 - period, index + 1);
    const variance = window.reduce((sum, value) => sum + (value - middle[index]!) ** 2, 0) / period;
    return middle[index]! + Math.sqrt(variance) * multiplier;
  });
  const lower = upper.map((value, index) => value == null ? null : 2 * middle[index]! - value);
  return { upper, middle, lower };
}

function ema(values: number[], period: number): Array<number | null> {
  const result: Array<number | null> = [];
  const alpha = 2 / (period + 1);
  let previous: number | null = null;
  values.forEach((value, index) => {
    previous = previous === null ? value : value * alpha + previous * (1 - alpha);
    result.push(index + 1 < period ? null : previous);
  });
  return result;
}

export function TradingChart({
  instruments,
  initialInstrument = "",
  compact = false,
}: {
  instruments: MarketInstrument[];
  initialInstrument?: string;
  compact?: boolean;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const router = useRouter();
  const svgRef = useRef<SVGSVGElement>(null);
  const { preferences } = usePreferences();

  const list = useMemo(() => instruments, [instruments]);

  const [selectedInstrument, setSelectedInstrument] = useState(initialInstrument);
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("H1");
  const [candles, setCandles] = useState<MarketCandle[]>([]);
  const [signal, setSignal] = useState<TradingSignal | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tool, setTool] = useState<DrawingTool>("cursor");
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const loadedDrawingsKey = useRef("");
  const [draft, setDraft] = useState<Drawing | null>(null);
  const [showSma, setShowSma] = useState(false);
  const [showEma, setShowEma] = useState(false);
  const [showBollinger, setShowBollinger] = useState(false);
  const [showRsi, setShowRsi] = useState(false);
  const [showMacd, setShowMacd] = useState(false);
  const [showVolume, setShowVolume] = useState(false);
  const [chartStyle, setChartStyle] = useState<ChartStyle>("candles");
  const [crosshair, setCrosshair] = useState<{ x: number; y: number } | null>(null);
  const [fullScreen, setFullScreen] = useState(false);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [zoomX, setZoomX] = useState(1);
  const [zoomY, setZoomY] = useState(1);
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; zoomX: number; zoomY: number } | null>(null);

  const symbol = selectedInstrument || initialInstrument || list[0]?.symbol || "";
  const drawingsKey = `veytrix:chart-drawings:v1:${symbol}:${timeframe}`;
  const instrument =
    list.find((item) => item.symbol === symbol) ??
    instruments.find((item) => item.symbol === symbol);

  const background = preferences.chartBackground || "#0b1118";
  const bullish = preferences.bullishColor || "#26b88a";
  const bearish = preferences.bearishColor || "#e0646f";
  const isLight = isLightColor(background);

  const load = useCallback(async () => {
    if (!symbol) {
      setCandles([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const [history, signals] = await Promise.all([
        getMarketHistory(symbol, timeframe),
        getSignals({ instrument: symbol }).catch(() => []),
      ]);
      if (!Array.isArray(history) || history.length === 0) {
        setCandles([]);
        setSignal(signals.find((item) => item.instrument === symbol) ?? null);
        setError("No candle history for this instrument / timeframe.");
      } else {
        setCandles(history.slice(-160));
        setSignal(signals.find((item) => item.instrument === symbol) ?? null);
      }
    } catch (cause) {
      setCandles([]);
      setSignal(null);
      setError(cause instanceof Error ? cause.message : "Unable to load market data.");
    } finally {
      setLoading(false);
    }
  }, [symbol, timeframe]);

  useEffect(() => {
    setTimeframe(preferences.defaultTimeframe);
  }, [preferences.defaultTimeframe]);

  useEffect(() => {
    if (!selectedInstrument && preferences.defaultInstrument) {
      setSelectedInstrument(preferences.defaultInstrument);
    }
  }, [preferences.defaultInstrument, selectedInstrument]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void load();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const raw = localStorage.getItem(drawingsKey);
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        const valid = Array.isArray(parsed)
          ? parsed.filter(
              (item): item is Drawing =>
                typeof item === "object" &&
                item !== null &&
                typeof (item as Drawing).id === "number" &&
                ["trend", "ray", "horizontal", "vertical", "rectangle", "fib"].includes(
                  (item as Drawing).tool,
                ) &&
                [(item as Drawing).x1, (item as Drawing).y1, (item as Drawing).x2, (item as Drawing).y2].every(
                  (v) => typeof v === "number" && Number.isFinite(v),
                ),
            )
          : [];
        setDrawings(valid);
      } catch {
        setDrawings([]);
      }
      loadedDrawingsKey.current = drawingsKey;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [drawingsKey]);

  useEffect(() => {
    if (loadedDrawingsKey.current !== drawingsKey) return;
    try {
      localStorage.setItem(drawingsKey, JSON.stringify(drawings));
    } catch {
      /* storage full */
    }
  }, [drawings, drawingsKey]);

  useEffect(() => {
    const sync = () => setFullScreen(document.fullscreenElement === panelRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  const values = candles.map((c) => c.close);
  // Keep the price scale anchored to candle data. Distant TP/SL levels must not
  // flatten the candles by expanding the chart to fit every signal level.
  const high = candles.length ? Math.max(...candles.map((c) => c.high)) : 1;
  const low = candles.length ? Math.min(...candles.map((c) => c.low)) : 0;
  const range = Math.max(high - low, Math.abs(high) * 0.0001, 0.000001);
  const plotW = WIDTH - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const indicatorCount = Number(showRsi) + Number(showMacd);
  const indicatorPanelHeight = indicatorCount * 76;
  const volumePanelHeight = showVolume ? 44 : 0;
  const pricePlotH = plotH - indicatorPanelHeight - volumePanelHeight;

  const y = (price: number) => PAD.top + pricePlotH / 2 + (((high + low) / 2 - price) / range) * pricePlotH * zoomY + panY;
  const x = (index: number) => PAD.left + (((index + 0.5) * plotW) / Math.max(candles.length, 1)) * zoomX + panX;

  const pathFor = (series: Array<number | null>) => {
    let started = false;
    return series
      .flatMap((value, index) => {
        if (value == null) return [];
        const command = `${started ? "L" : "M"} ${x(index)} ${y(value)}`;
        started = true;
        return [command];
      })
      .join(" ");
  };

  const averageSma = sma(values, 20);
  const averageEma = ema(values, 20);
  const bands = bollinger(values, 20, 2);
  const rsiValues = rsi(values, 14);
  const macdFast = ema(values, 12);
  const macdSlow = ema(values, 26);
  const macdValues = macdFast.map((value, index) => value == null || macdSlow[index] == null ? null : value - macdSlow[index]!);
  const macdSignal = ema(macdValues.map((value) => value ?? 0), 9).map((value, index) => macdValues[index] == null ? null : value);
  const macdHistogram = macdValues.map((value, index) => value == null || macdSignal[index] == null ? null : value - macdSignal[index]!);
  const closePath = pathFor(values);
  const areaPath = closePath && candles.length
    ? `${closePath} L ${x(candles.length - 1)} ${PAD.top + pricePlotH} L ${x(0)} ${PAD.top + pricePlotH} Z`
    : "";

  const crosshairIndex = crosshair && candles.length
    ? Math.max(0, Math.min(candles.length - 1, Math.round(((crosshair.x - PAD.left - panX) / (zoomX * plotW)) * candles.length - 0.5)))
    : -1;
  const hoverCandle = crosshairIndex >= 0 ? candles[crosshairIndex] : null;
  const lastClose = candles.length ? candles[candles.length - 1].close : null;
  const prevClose = candles.length > 1 ? candles[candles.length - 2].close : null;
  const change =
    lastClose != null && prevClose != null ? lastClose - prevClose : null;
  const changePct =
    lastClose != null && prevClose != null && prevClose !== 0
      ? ((lastClose - prevClose) / prevClose) * 100
      : null;

  const pointFromEvent = (event: ReactPointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - bounds.left) / bounds.width) * WIDTH;
    const py = ((event.clientY - bounds.top) / bounds.height) * HEIGHT;
    return {
      x: Math.max(PAD.left, Math.min(WIDTH - PAD.right, px)),
      y: Math.max(PAD.top, Math.min(HEIGHT - PAD.bottom, py)),
    };
  };

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size >= 2) {
      const points = Array.from(pointersRef.current.values());
      pinchRef.current = { distance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y), zoomX, zoomY };
      dragRef.current = null;
      setDraft(null);
      return;
    }
    const point = pointFromEvent(event);
    if (tool === "cursor") {
      dragRef.current = { x: event.clientX, y: event.clientY, panX, panY };
      return;
    }
    setDraft({ id: Date.now(), tool, x1: point.x, y1: point.y, x2: point.x, y2: point.y });
  };

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (pointersRef.current.has(event.pointerId)) {
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (pinchRef.current && pointersRef.current.size >= 2) {
      const points = Array.from(pointersRef.current.values());
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      const factor = distance / Math.max(pinchRef.current.distance, 1);
      setZoomX(Math.max(0.5, Math.min(8, pinchRef.current.zoomX * factor)));
      setZoomY(Math.max(0.5, Math.min(8, pinchRef.current.zoomY * factor)));
      return;
    }
    if (dragRef.current) {
      const bounds = event.currentTarget.getBoundingClientRect();
      setPanX(dragRef.current.panX + ((event.clientX - dragRef.current.x) / bounds.width) * WIDTH);
      setPanY(dragRef.current.panY + ((event.clientY - dragRef.current.y) / bounds.height) * HEIGHT);
      return;
    }
    const point = pointFromEvent(event);
    setCrosshair(point);
    if (!draft) return;
    setDraft((current) => (current ? { ...current, x2: point.x, y2: point.y } : null));
  };

  const onPointerUp = (event: React.PointerEvent<SVGSVGElement>) => {
    pointersRef.current.delete(event.pointerId);
    pinchRef.current = null;
    dragRef.current = null;
    if (pointersRef.current.size === 1 && tool === "cursor") {
      const remaining = Array.from(pointersRef.current.values())[0];
      dragRef.current = { x: remaining.x, y: remaining.y, panX, panY };
    }
    if (draft) setDrawings((items) => [...items, draft]);
    setDraft(null);
  };

  const onChartWheel = (event: React.WheelEvent<SVGSVGElement>) => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.12 : 0.89;
    if (event.shiftKey) setZoomY((value) => Math.max(0.5, Math.min(8, value * factor)));
    else if (event.ctrlKey || event.metaKey) setZoomY((value) => Math.max(0.5, Math.min(8, value * factor)));
    else setZoomX((value) => Math.max(0.5, Math.min(8, value * factor)));
  };

  const resetChartView = () => { setPanX(0); setPanY(0); setZoomX(1); setZoomY(1); };

  const captureToSignalRoom = async () => {
    const svg = svgRef.current;
    if (!svg) return;
    try {
      const source = new XMLSerializer().serializeToString(svg);
      const blob = new Blob([source], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = WIDTH * 2;
        canvas.height = HEIGHT * 2;
        const context = canvas.getContext("2d");
        if (!context) {
          URL.revokeObjectURL(url);
          return;
        }
        context.scale(2, 2);
        context.drawImage(image, 0, 0, WIDTH, HEIGHT);
        URL.revokeObjectURL(url);
        try {
          localStorage.setItem(
            "veytrix:signal-chart-screenshot",
            JSON.stringify({
              image: canvas.toDataURL("image/png"),
              instrument: symbol,
              timeframe,
              capturedAt: new Date().toISOString(),
              signal,
            }),
          );
          router.push("/signals");
        } catch {
          setError("Screenshot could not be saved.");
        }
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        setError("Could not render chart screenshot.");
      };
      image.src = url;
    } catch {
      setError("Could not capture this chart.");
    }
  };

  const toggleFullscreen = () => {
    const panel = panelRef.current;
    if (!panel) return;
    if (document.fullscreenElement === panel) void document.exitFullscreen();
    else if (panel.requestFullscreen) void panel.requestFullscreen().catch(() => setFullScreen(true));
    else setFullScreen((v) => !v);
  };

  const renderDrawing = (item: Drawing) => {
    const color = "#c4a574";
    if (item.tool === "horizontal")
      return (
        <line
          key={item.id}
          x1={PAD.left}
          x2={WIDTH - PAD.right}
          y1={item.y1}
          y2={item.y1}
          stroke={color}
          strokeWidth="1.4"
          strokeDasharray="6 4"
        />
      );
    if (item.tool === "vertical")
      return (
        <line
          key={item.id}
          x1={item.x1}
          x2={item.x1}
          y1={PAD.top}
          y2={HEIGHT - PAD.bottom}
          stroke={color}
          strokeWidth="1.4"
          strokeDasharray="6 4"
        />
      );
    if (item.tool === "trend" || item.tool === "ray") {
      const dx = item.x2 - item.x1;
      const dy = item.y2 - item.y1;
      const endX = item.tool === "ray" && dx !== 0 ? WIDTH - PAD.right : item.x2;
      const endY =
        item.tool === "ray" && dx !== 0
          ? item.y1 + (dy / dx) * (endX - item.x1)
          : item.y2;
      return (
        <line
          key={item.id}
          x1={item.x1}
          y1={item.y1}
          x2={endX}
          y2={endY}
          stroke={color}
          strokeWidth="2"
        />
      );
    }
    if (item.tool === "rectangle")
      return (
        <rect
          key={item.id}
          x={Math.min(item.x1, item.x2)}
          y={Math.min(item.y1, item.y2)}
          width={Math.abs(item.x2 - item.x1)}
          height={Math.abs(item.y2 - item.y1)}
          fill={color}
          fillOpacity=".1"
          stroke={color}
          strokeWidth="1.4"
        />
      );
    const levels = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
    return (
      <g key={item.id}>
        {levels.map((level) => {
          const yy = item.y1 + (item.y2 - item.y1) * level;
          return (
            <g key={level}>
              <line
                x1={Math.min(item.x1, item.x2)}
                x2={Math.max(item.x1, item.x2)}
                y1={yy}
                y2={yy}
                stroke={color}
                strokeWidth="1"
                strokeDasharray="4 3"
              />
              <text
                x={Math.max(item.x1, item.x2) + 4}
                y={yy - 3}
                fill={color}
                fontSize="10"
              >
                {(level * 100).toFixed(1)}%
              </text>
            </g>
          );
        })}
      </g>
    );
  };

  const precision = instrument?.pricePrecision ?? 2;

  return (
    <section
      ref={panelRef}
      className={`panel trading-chart-panel chart-alien${compact ? " compact" : ""}${
        fullScreen ? " chart-fullscreen" : ""
      }`}
    >
      <div className="chart-alien-head">
        <div className="chart-alien-pair">
          <span className="chart-pair-flags">{pairFlags(symbol)}</span>
          <div className="chart-alien-pair-text">
            <strong>
              {symbol || "Select"}{" "}
              {lastClose != null ? lastClose.toFixed(precision) : ""}
            </strong>
            <span>
              {change != null && changePct != null ? (
                <span style={{ color: change >= 0 ? bullish : bearish }}>
                  {change >= 0 ? "+" : ""}
                  {change.toFixed(precision)} ({changePct >= 0 ? "+" : ""}
                  {changePct.toFixed(2)}%)
                </span>
              ) : (
                "VEYTRIX"
              )}
            </span>
          </div>
        </div>
        <span
          style={{
            fontSize: 11,
            color: loading ? "var(--muted)" : error ? "var(--danger)" : "var(--accent)",
          }}
        >
          {loading ? "SYNC" : error ? "OFF" : "API CONNECTED"}
        </span>
      </div>

      <div className="chart-tool-rail" role="toolbar" aria-label="Drawing tools">
        {(["cursor", "trend", "ray", "horizontal", "vertical", "rectangle", "fib"] as DrawingTool[]).map(
          (item) => (
            <button
              type="button"
              key={item}
              className={`chart-icon-btn${tool === item ? " on" : ""}`}
              onClick={() => setTool(item)}
              title={item}
              aria-label={item}
            >
              {item === "cursor"
                ? "↖"
                : item === "trend"
                  ? "／"
                  : item === "ray"
                    ? "↗"
                    : item === "horizontal"
                      ? "―"
                      : item === "vertical"
                        ? "│"
                        : item === "rectangle"
                          ? "▱"
                          : "F"}
            </button>
          ),
        )}
        <button
          type="button"
          className="chart-icon-btn"
          onClick={() => setDrawings((items) => items.slice(0, -1))}
          title="Undo"
        >
          ↶
        </button>
        <button type="button" className="chart-icon-btn" onClick={() => setDrawings([])} title="Clear">
          ⌫
        </button>
        <button
          type="button"
          className="chart-icon-btn"
          onClick={() => void captureToSignalRoom()}
          title="Send to Signal Room"
        >
          ▣
        </button>
        <button type="button" className="chart-icon-btn" onClick={toggleFullscreen}>
          {fullScreen ? "✕" : "⛶"}
        </button>
      </div>

      <div className="chart-alien-canvas">
        {loading && candles.length === 0 ? (
          <VeytrixLoader variant="inline" label="Loading candles…" />
        ) : null}
        {error && candles.length === 0 ? (
          <div className="chart-overlay" role="alert">
            <strong>{error}</strong>
          </div>
        ) : null}

        <svg
          ref={svgRef}
          className="veytrix-native-chart"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-label={`Veytrix ${symbol} ${timeframe}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={() => setCrosshair(null)}
          onWheel={onChartWheel}
          style={{ background, touchAction: "none", cursor: tool === "cursor" ? "grab" : "crosshair" }}
        >
          <rect width={WIDTH} height={HEIGHT} fill={background} />

          {Array.from({ length: 6 }, (_, i) => {
            const yy = PAD.top + (pricePlotH * i) / 5;
            const price = (high + low) / 2 - ((yy - PAD.top - pricePlotH / 2 - panY) / (pricePlotH * zoomY)) * range;
            return (
              <g key={i}>
                <line
                  x1={PAD.left}
                  x2={WIDTH - PAD.right}
                  y1={yy}
                  y2={yy}
                  stroke={isLight ? "#e8ecf1" : "#1e2636"}
                  strokeWidth="1"
                />
                <text
                  x={WIDTH - PAD.right + 6}
                  y={yy + 4}
                  fill={isLight ? "#5a6a7e" : "#8b9bb4"}
                  fontSize="11"
                >
                  {price.toFixed(precision)}
                </text>
              </g>
            );
          })}

          {chartStyle === "line" || chartStyle === "area" ? (
            <g>
              {chartStyle === "area" ? (
                <path d={areaPath} fill={bullish} fillOpacity=".12" stroke="none" />
              ) : null}
              <path d={closePath} fill="none" stroke={bullish} strokeWidth="2" />
            </g>
          ) : candles.map((candle, index) => {
            const xx = x(index);
            const bodyW = Math.max(2, Math.min(16, (plotW / candles.length) * 0.7 * zoomX));
            const up = candle.close >= candle.open;
            const color = up ? bullish : bearish;
            return chartStyle === "bars" ? (
              <g key={candle.time} stroke={color} strokeWidth="1.4">
                <line x1={xx} x2={xx} y1={y(candle.high)} y2={y(candle.low)} />
                <line x1={xx - bodyW} x2={xx} y1={y(candle.open)} y2={y(candle.open)} />
                <line x1={xx} x2={xx + bodyW} y1={y(candle.close)} y2={y(candle.close)} />
              </g>
            ) : (
              <g key={candle.time}>
                <line x1={xx} x2={xx} y1={y(candle.high)} y2={y(candle.low)} stroke={color} strokeWidth="1.2" />
                <rect x={xx - bodyW / 2} y={Math.min(y(candle.open), y(candle.close))} width={bodyW} height={Math.max(1.4, Math.abs(y(candle.open) - y(candle.close)))} fill={color} />
              </g>
            );
          })}

          {showSma ? (
            <path d={pathFor(averageSma)} fill="none" stroke="#c4a574" strokeWidth="1.8" />
          ) : null}
          {showEma ? (
            <path d={pathFor(averageEma)} fill="none" stroke="#6f9cff" strokeWidth="1.8" />
          ) : null}
          {showBollinger ? (
            <g fill="none" stroke="#a78bfa" strokeWidth="1.2" strokeDasharray="4 3">
              <path d={pathFor(bands.upper)} /><path d={pathFor(bands.middle)} /><path d={pathFor(bands.lower)} />
            </g>
          ) : null}

          {signal?.entry != null ? (
            <g>
              <line
                x1={PAD.left}
                x2={WIDTH - PAD.right}
                y1={y(signal.entry)}
                y2={y(signal.entry)}
                stroke="#c4a574"
                strokeDasharray="5 4"
              />
              <text x={PAD.left + 4} y={y(signal.entry) - 5} fill="#c4a574" fontSize="11">
                ENTRY
              </text>
            </g>
          ) : null}
          {signal?.stopLoss != null ? (
            <g>
              <line
                x1={PAD.left}
                x2={WIDTH - PAD.right}
                y1={y(signal.stopLoss)}
                y2={y(signal.stopLoss)}
                stroke={bearish}
                strokeDasharray="5 4"
              />
              <text x={PAD.left + 4} y={y(signal.stopLoss) - 5} fill={bearish} fontSize="11">
                SL
              </text>
            </g>
          ) : null}
          {([signal?.takeProfit1, signal?.takeProfit2, signal?.takeProfit3 ?? signal?.takeProfit].filter(
            (v): v is number => v != null,
          ) as number[]).map((price, index) => (
            <g key={index}>
              <line
                x1={PAD.left}
                x2={WIDTH - PAD.right}
                y1={y(price)}
                y2={y(price)}
                stroke={bullish}
                strokeDasharray="5 4"
              />
              <text x={PAD.left + 4} y={y(price) - 5} fill={bullish} fontSize="11">
                TP{index + 1}
              </text>
            </g>
          ))}

          {showRsi || showMacd ? (
            <g>
              {showRsi ? (() => {
                const top = PAD.top + pricePlotH + 8;
                const height = 60;
                const path = rsiValues.flatMap((value, index) => value == null ? [] : [`${index === 0 || rsiValues[index - 1] == null ? "M" : "L"} ${x(index)} ${top + height - (value / 100) * height}`]).join(" ");
                return <g>
                  <line x1={PAD.left} x2={WIDTH - PAD.right} y1={top + height * .3} y2={top + height * .3} stroke="#64748b" strokeDasharray="3 4" />
                  <line x1={PAD.left} x2={WIDTH - PAD.right} y1={top + height * .7} y2={top + height * .7} stroke="#64748b" strokeDasharray="3 4" />
                  <path d={path} fill="none" stroke="#c4a574" strokeWidth="1.5" />
                  <text x={PAD.left + 4} y={top + 10} fill="#c4a574" fontSize="10">RSI 14</text>
                </g>;
              })() : null}
              {showMacd ? (() => {
                const offset = PAD.top + pricePlotH + (showRsi ? 76 : 0) + 8;
                const height = 60;
                const maxAbs = Math.max(...macdHistogram.filter((v): v is number => v != null).map(Math.abs), 0.000001);
                const path = macdSignal.flatMap((value, index) => value == null ? [] : [`${index === 0 || macdSignal[index - 1] == null ? "M" : "L"} ${x(index)} ${offset + height / 2 - (value / (maxAbs * 2)) * height}`]).join(" ");
                return <g>
                  <line x1={PAD.left} x2={WIDTH - PAD.right} y1={offset + height / 2} y2={offset + height / 2} stroke="#64748b" />
                  {macdHistogram.map((value, index) => value == null ? null : <rect key={index} x={x(index) - 2} y={value >= 0 ? offset + height / 2 - (value / (maxAbs * 2)) * height : offset + height / 2} width="4" height={Math.max(1, Math.abs(value / (maxAbs * 2)) * height)} fill={value >= 0 ? bullish : bearish} />)}
                  <path d={path} fill="none" stroke="#6f9cff" strokeWidth="1.2" />
                  <text x={PAD.left + 4} y={offset + 10} fill="#6f9cff" fontSize="10">MACD 12 26 9</text>
                </g>;
              })() : null}
            </g>
          ) : null}
          {showVolume ? (() => {
            const top = HEIGHT - PAD.bottom - 40;
            const maxVolume = Math.max(...candles.map((candle) => candle.volume ?? 0), 1);
            return <g>
              {candles.map((candle, index) => {
                const volume = candle.volume ?? 0;
                const height = (volume / maxVolume) * 34;
                return <rect key={`vol-${candle.time}`} x={x(index) - 2} y={top + 34 - height} width="4" height={height} fill={candle.close >= candle.open ? bullish : bearish} fillOpacity=".55" />;
              })}
              <text x={PAD.left + 4} y={top + 9} fill={isLight ? "#64748b" : "#94a3b8"} fontSize="10">VOLUME</text>
            </g>;
          })() : null}
          {candles.length > 1 ? Array.from({ length: 5 }, (_, tick) => {
            const index = Math.round((tick / 4) * (candles.length - 1));
            const xx = x(index);
            return (
              <g key={`time-${tick}`}>
                <line
                  x1={xx}
                  x2={xx}
                  y1={PAD.top}
                  y2={HEIGHT - PAD.bottom}
                  stroke={isLight ? "#d9e0e8" : "#273244"}
                  strokeWidth="1"
                  strokeOpacity=".38"
                />
                <text
                  x={xx}
                  y={HEIGHT - 8}
                  textAnchor={tick === 0 ? "start" : tick === 4 ? "end" : "middle"}
                  fill={isLight ? "#64748b" : "#8391a6"}
                  fontSize="10"
                >
                  {formatCandleTime(candles[index].time, timeframe)}
                </text>
              </g>
            );
          }) : null}
          {lastClose != null ? (
            <g>
              <line
                x1={PAD.left}
                x2={WIDTH - PAD.right}
                y1={y(lastClose)}
                y2={y(lastClose)}
                stroke={change != null && change >= 0 ? bullish : bearish}
                strokeWidth="1"
                strokeDasharray="3 4"
                strokeOpacity=".8"
              />
              <rect
                x={WIDTH - PAD.right + 1}
                y={y(lastClose) - 9}
                width={PAD.right - 4}
                height="18"
                rx="3"
                fill={change != null && change >= 0 ? bullish : bearish}
              />
              <text
                x={WIDTH - PAD.right + 5}
                y={y(lastClose) + 4}
                fill="#081018"
                fontSize="10"
                fontWeight="700"
              >
                {lastClose.toFixed(precision)}
              </text>
            </g>
          ) : null}
          {crosshair ? (
            <g pointerEvents="none" stroke={isLight ? "#64748b" : "#cbd5e1"} strokeWidth="1" strokeDasharray="3 4">
              <line x1={crosshair.x} x2={crosshair.x} y1={PAD.top} y2={HEIGHT - PAD.bottom} />
              <line x1={PAD.left} x2={WIDTH - PAD.right} y1={crosshair.y} y2={crosshair.y} />
            </g>
          ) : null}
          {drawings.map(renderDrawing)}
          {draft ? renderDrawing(draft) : null}

          {hoverCandle ? (
            <text x={PAD.left + 180} y={18} fill={isLight ? "#334155" : "#cbd5e1"} fontSize="11">
              O {hoverCandle.open.toFixed(precision)}  H {hoverCandle.high.toFixed(precision)}  L {hoverCandle.low.toFixed(precision)}  C {hoverCandle.close.toFixed(precision)}
            </text>
          ) : null}
          {signal ? (
            <text
              x={PAD.left}
              y={18}
              fill={
                signal.direction === "bullish"
                  ? bullish
                  : signal.direction === "bearish"
                    ? bearish
                    : "#c4a574"
              }
              fontSize="13"
              fontWeight="700"
            >
              {signal.direction.toUpperCase()} · {signal.confidence}%
            </text>
          ) : null}
        </svg>
      </div>

      <div className="chart-bottom-bar chart-bottom-bar-compact">
        <select
          className="chart-pair-select"
          value={symbol}
          onChange={(e) => {
            setSelectedInstrument(e.target.value);
            setDrawings([]);
            resetChartView();
          }}
          aria-label="Instrument"
        >
          {list.map((item) => (
            <option key={item.symbol} value={item.symbol}>
              {item.symbol}
            </option>
          ))}
        </select>

        <div className="chart-timeframe-strip" role="group" aria-label="Chart timeframe">
          {timeframes.map((tf) => (
            <button key={tf} type="button" className={`chart-timeframe-btn${timeframe === tf ? " active" : ""}`} aria-pressed={timeframe === tf} onClick={() => setTimeframe(tf)}>
              {tf}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`chart-icon-btn${showSma ? " on" : ""}`}
          onClick={() => setShowSma((v) => !v)}
        >
          SMA
        </button>
        <button
          type="button"
          className={`chart-icon-btn${showEma ? " on" : ""}`}
          onClick={() => setShowEma((v) => !v)}
        >
          EMA
        </button>
        <button type="button" className={`chart-icon-btn${showBollinger ? " on" : ""}`} onClick={() => setShowBollinger((v) => !v)} title="Bollinger Bands">BB</button>
        <button type="button" className={`chart-icon-btn${showRsi ? " on" : ""}`} onClick={() => setShowRsi((v) => !v)} title="Relative Strength Index">RSI</button>
        <button type="button" className={`chart-icon-btn${showMacd ? " on" : ""}`} onClick={() => setShowMacd((v) => !v)} title="Moving Average Convergence Divergence">MACD</button>
        <button type="button" className={`chart-icon-btn${showVolume ? " on" : ""}`} onClick={() => setShowVolume((v) => !v)} title="Volume">VOL</button>
        <select className="chart-tf-pill" value={chartStyle} onChange={(event) => setChartStyle(event.target.value as ChartStyle)} aria-label="Chart type">
          <option value="candles">Candles</option><option value="bars">Bars</option><option value="line">Line</option><option value="area">Area</option>
        </select>
        <button type="button" className="chart-icon-btn" onClick={() => setPanX((value) => Math.min(plotW * 2, value + 100))} aria-label="Pan chart left" title="Older candles">←</button>
        <button type="button" className="chart-icon-btn" onClick={() => setPanX((value) => Math.max(-plotW * 3, value - 100))} aria-label="Pan chart right" title="Newer candles">→</button>
        <button type="button" className="chart-icon-btn" onClick={() => setPanY((value) => value - 35)} aria-label="Move price scale up" title="Move chart up">↑</button>
        <button type="button" className="chart-icon-btn" onClick={() => setPanY((value) => value + 35)} aria-label="Move price scale down" title="Move chart down">↓</button>
        <button type="button" className="chart-icon-btn" onClick={() => setZoomX((value) => Math.max(0.5, value / 1.2))} aria-label="Zoom out">−</button>
        <button type="button" className="chart-icon-btn" onClick={() => setZoomX((value) => Math.min(8, value * 1.2))} aria-label="Zoom in">+</button>
        <button type="button" className="chart-icon-btn" onClick={resetChartView} aria-label="Reset chart view" title="Reset view">⌂</button>
        <button type="button" className="chart-icon-btn" onClick={() => void load()} aria-label="Refresh">↻</button>
      </div>

      {signal ? <p className="chart-tools-hint">Veytrix · {signal.summary}</p> : null}
      <p className="chart-tools-hint">
        Veytrix API · Draw on chart · Tools in bottom bar
      </p>
    </section>
  );
}
