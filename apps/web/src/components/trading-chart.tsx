"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useRouter } from "next/navigation";
import type { ChartTimeframe, MarketCandle, MarketInstrument, TradingSignal } from "@veytrix/shared";
import { getMarketHistory, getSignals } from "@/lib/market-data-api";
import { useMarketFavorites } from "./market-watch";
import { usePreferences } from "./theme-provider";
import { VeytrixLoader } from "./veytrix-loader";

type DrawingTool = "cursor" | "trend" | "ray" | "horizontal" | "vertical" | "rectangle" | "fib";
type Drawing = { id: number; tool: Exclude<DrawingTool, "cursor">; x1: number; y1: number; x2: number; y2: number };
const WIDTH = 1000;
const HEIGHT = 560;
const PAD = { left: 18, right: 86, top: 38, bottom: 38 };
const timeframes: ChartTimeframe[] = ["M1", "M3", "M5", "M15", "M30", "H1", "H4", "D1", "W1"];

function pairFlags(symbol: string): string {
  const s = symbol.toUpperCase().replace(/[^A-Z]/g, "");
  if (s.startsWith("XAU")) return "🥇";
  if (s.startsWith("XAG")) return "🥈";
  if (s.startsWith("BTC")) return "₿";
  return "";
}

function sma(values: number[], period: number): Array<number | null> {
  return values.map((_, index) => index + 1 < period ? null : values.slice(index + 1 - period, index + 1).reduce((a, b) => a + b, 0) / period);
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

export function TradingChart({ instruments, initialInstrument = "", compact = false }: {
  instruments: MarketInstrument[];
  initialInstrument?: string;
  compact?: boolean;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const router = useRouter();
  const svgRef = useRef<SVGSVGElement>(null);
  const { favorites } = useMarketFavorites();
  const { preferences } = usePreferences();
  const list = useMemo(() => {
    const preferred = favorites.map((s) => s.toUpperCase());
    const filtered = instruments.filter((item) => preferred.includes(item.symbol.toUpperCase()));
    return filtered.length ? filtered : instruments;
  }, [instruments, favorites]);

  const [selectedInstrument, setSelectedInstrument] = useState(initialInstrument);
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("M30");
  const [candles, setCandles] = useState<MarketCandle[]>([]);
  const [signal, setSignal] = useState<TradingSignal | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tool, setTool] = useState<DrawingTool>("cursor");
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [drawingsReady, setDrawingsReady] = useState(false);
  const loadedDrawingsKey = useRef("");
  const [draft, setDraft] = useState<Drawing | null>(null);
  const [showSma, setShowSma] = useState(false);
  const [showEma, setShowEma] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);

  const symbol = selectedInstrument || initialInstrument || list[0]?.symbol || "";
  const drawingsKey = `veytrix:chart-drawings:v1:${symbol}:${timeframe}`;
  const instrument = list.find((item) => item.symbol === symbol) ?? instruments.find((item) => item.symbol === symbol);
  const background = preferences.chartBackground || "#101722";
  const bullish = preferences.bullishColor || "#16c784";
  const bearish = preferences.bearishColor || "#ea3943";
  const isLight = background.toLowerCase() === "#ffffff" || background.toLowerCase() === "#fff";

  const load = useCallback(async () => {
    if (!symbol) { setCandles([]); setLoading(false); return; }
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
        setError("No Deriv candle history is available for this instrument and timeframe.");
      } else {
        setCandles(history.slice(-180));
        setSignal(signals.find((item) => item.instrument === symbol) ?? null);
      }
    } catch (cause) {
      setCandles([]);
      setSignal(null);
      setError(cause instanceof Error ? cause.message : "Unable to load Veytrix market data.");
    } finally {
      setLoading(false);
    }
  }, [symbol, timeframe]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    const timer = window.setInterval(() => { void load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    setDrawingsReady(false);
    loadedDrawingsKey.current = "";
    try {
      const raw = localStorage.getItem(drawingsKey);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      const valid = Array.isArray(parsed)
        ? parsed.filter((item): item is Drawing =>
            typeof item === "object" &&
            item !== null &&
            typeof item.id === "number" &&
            ["trend", "ray", "horizontal", "vertical", "rectangle", "fib"].includes(item.tool) &&
            [item.x1, item.y1, item.x2, item.y2].every(
              (value) => typeof value === "number" && Number.isFinite(value),
            ),
          )
        : [];
      setDrawings(valid);
    } catch {
      setDrawings([]);
    }
    loadedDrawingsKey.current = drawingsKey;
    setDrawingsReady(true);
  }, [drawingsKey]);

  useEffect(() => {
    if (!drawingsReady || loadedDrawingsKey.current !== drawingsKey) return;
    try {
      localStorage.setItem(drawingsKey, JSON.stringify(drawings));
    } catch {
      setError("Drawings could not be saved in this browser.");
    }
  }, [drawings, drawingsKey, drawingsReady]);

  useEffect(() => {
    const sync = () => setFullScreen(document.fullscreenElement === panelRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  const values = candles.map((c) => c.close);
  const signalPrices = [signal?.entry, signal?.stopLoss, signal?.takeProfit1, signal?.takeProfit2, signal?.takeProfit3 ?? signal?.takeProfit].filter((value): value is number => value != null && Number.isFinite(value));
  const high = candles.length ? Math.max(...candles.map((c) => c.high), ...signalPrices) : 1;
  const low = candles.length ? Math.min(...candles.map((c) => c.low), ...signalPrices) : 0;
  const range = Math.max(high - low, Math.abs(high) * 0.0001, 0.000001);
  const plotW = WIDTH - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const y = (price: number) => PAD.top + ((high - price) / range) * plotH;
  const x = (index: number) => PAD.left + (index + 0.5) * plotW / Math.max(candles.length, 1);
  const priceAt = (pointY: number) => high - ((pointY - PAD.top) / plotH) * range;
  const pathFor = (series: Array<number | null>) => {
    let started = false;
    return series.flatMap((value, index) => {
      if (value == null) return [];
      const command = `${started ? "L" : "M"} ${x(index)} ${y(value)}`;
      started = true;
      return [command];
    }).join(" ");
  };
  const averageSma = sma(values, 20);
  const averageEma = ema(values, 20);

  const pointFromEvent = (event: ReactPointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - bounds.left) / bounds.width) * WIDTH;
    const py = ((event.clientY - bounds.top) / bounds.height) * HEIGHT;
    return { x: Math.max(PAD.left, Math.min(WIDTH - PAD.right, px)), y: Math.max(PAD.top, Math.min(HEIGHT - PAD.bottom, py)) };
  };
  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (tool === "cursor") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointFromEvent(event);
    setDraft({ id: Date.now(), tool, x1: point.x, y1: point.y, x2: point.x, y2: point.y });
  };
  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!draft) return;
    const point = pointFromEvent(event);
    setDraft((current) => current ? { ...current, x2: point.x, y2: point.y } : null);
  };
  const onPointerUp = () => {
    if (draft) setDrawings((items) => [...items, draft]);
    setDraft(null);
  };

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
        if (!context) { URL.revokeObjectURL(url); return; }
        context.scale(2, 2);
        context.drawImage(image, 0, 0, WIDTH, HEIGHT);
        URL.revokeObjectURL(url);
        try {
          localStorage.setItem("veytrix:signal-chart-screenshot", JSON.stringify({
            image: canvas.toDataURL("image/png"),
            instrument: symbol,
            timeframe,
            capturedAt: new Date().toISOString(),
            signal,
          }));
          router.push("/signals");
        } catch {
          setError("Screenshot could not be saved. Browser storage may be full.");
        }
      };
      image.onerror = () => { URL.revokeObjectURL(url); setError("Could not render chart screenshot."); };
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
    else setFullScreen((value) => !value);
  };

  const renderDrawing = (item: Drawing) => {
    const color = "#e4b45c";
    if (item.tool === "horizontal") return <line key={item.id} x1={PAD.left} x2={WIDTH - PAD.right} y1={item.y1} y2={item.y1} stroke={color} strokeWidth="1.5" strokeDasharray="7 4" />;
    if (item.tool === "vertical") return <line key={item.id} x1={item.x1} x2={item.x1} y1={PAD.top} y2={HEIGHT - PAD.bottom} stroke={color} strokeWidth="1.5" strokeDasharray="7 4" />;
    if (item.tool === "trend" || item.tool === "ray") {
      const dx = item.x2 - item.x1;
      const dy = item.y2 - item.y1;
      const endX = item.tool === "ray" && dx !== 0 ? WIDTH - PAD.right : item.x2;
      const endY = item.tool === "ray" && dx !== 0 ? item.y1 + (dy / dx) * (endX - item.x1) : item.y2;
      return <line key={item.id} x1={item.x1} y1={item.y1} x2={endX} y2={endY} stroke={color} strokeWidth="2" />;
    }
    if (item.tool === "rectangle") return <rect key={item.id} x={Math.min(item.x1, item.x2)} y={Math.min(item.y1, item.y2)} width={Math.abs(item.x2 - item.x1)} height={Math.abs(item.y2 - item.y1)} fill={color} fillOpacity=".08" stroke={color} strokeWidth="1.5" />;
    const levels = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
    return <g key={item.id}>{levels.map((level) => {
      const yy = item.y1 + (item.y2 - item.y1) * level;
      return <g key={level}><line x1={Math.min(item.x1, item.x2)} x2={Math.max(item.x1, item.x2)} y1={yy} y2={yy} stroke={color} strokeWidth="1" strokeDasharray="4 3" /><text x={Math.max(item.x1, item.x2) + 5} y={yy - 3} fill={color} fontSize="11">{(level * 100).toFixed(1)}%</text></g>;
    })}</g>;
  };

  return (
    <section ref={panelRef} className={`panel trading-chart-panel chart-alien${compact ? " compact" : ""}${fullScreen ? " chart-fullscreen" : ""}`}>
      <div className="chart-alien-head">
        <div className="chart-alien-pair">
          <span className="chart-pair-flags">{pairFlags(symbol)}</span>
          <div className="chart-alien-pair-text"><strong>{symbol || "Select instrument"}</strong><span>VEYTRIX · DERIV DATA</span></div>
        </div>
        <span style={{ fontSize: 11, color: loading ? "var(--muted)" : error ? "var(--danger)" : "var(--accent)" }}>{loading ? "SYNCING" : error ? "NO DATA" : "SOURCE VERIFIED"}</span>
      </div>

      <div className="chart-tool-rail" role="toolbar" aria-label="Chart drawing tools">
        {(["cursor", "trend", "ray", "horizontal", "vertical", "rectangle", "fib"] as DrawingTool[]).map((item) => (
          <button type="button" key={item} className={`chart-icon-btn${tool === item ? " on" : ""}`} onClick={() => setTool(item)} title={item} aria-label={item}>
            {item === "cursor" ? "↖" : item === "trend" ? "／" : item === "ray" ? "↗" : item === "horizontal" ? "―" : item === "vertical" ? "│" : item === "rectangle" ? "▱" : "F"}
          </button>
        ))}
        <button type="button" className="chart-icon-btn" onClick={() => setDrawings((items) => items.slice(0, -1))} title="Undo drawing" aria-label="Undo drawing">↶</button>
        <button type="button" className="chart-icon-btn" onClick={() => setDrawings([])} title="Clear drawings" aria-label="Clear drawings">⌫</button>
        <button type="button" className="chart-icon-btn" onClick={() => void captureToSignalRoom()} title="Capture chart and open Signal Room" aria-label="Send chart screenshot to Signal Room">▣</button>
        <button type="button" className="chart-icon-btn" onClick={toggleFullscreen} aria-label="Toggle fullscreen">{fullScreen ? "✕" : "⛶"}</button>
      </div>

      <div className="chart-alien-canvas">
        {loading && candles.length === 0 ? <VeytrixLoader variant="inline" label="Loading Deriv candles…" /> : null}
        {error && candles.length === 0 ? <div className="chart-overlay" role="alert"><strong>{error}</strong></div> : null}
        <svg ref={svgRef} className="veytrix-native-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={`Veytrix ${symbol} ${timeframe} candlestick chart`} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} style={{ background }}>
          <rect width={WIDTH} height={HEIGHT} fill={background} />
          {Array.from({ length: 6 }, (_, i) => {
            const yy = PAD.top + (plotH * i) / 5;
            const price = high - (range * i) / 5;
            return <g key={i}><line x1={PAD.left} x2={WIDTH - PAD.right} y1={yy} y2={yy} stroke={isLight ? "#dce2ea" : "#293548"} strokeWidth="1" /><text x={WIDTH - PAD.right + 8} y={yy + 4} fill={isLight ? "#526174" : "#aab6c8"} fontSize="12">{price.toFixed(instrument?.pricePrecision ?? 3)}</text></g>;
          })}
          {candles.map((candle, index) => {
            const xx = x(index);
            const bodyW = Math.max(2, Math.min(9, plotW / candles.length * 0.66));
            const up = candle.close >= candle.open;
            const color = up ? bullish : bearish;
            return <g key={candle.time}><line x1={xx} x2={xx} y1={y(candle.high)} y2={y(candle.low)} stroke={color} strokeWidth="1.3" /><rect x={xx - bodyW / 2} y={Math.min(y(candle.open), y(candle.close))} width={bodyW} height={Math.max(1.5, Math.abs(y(candle.open) - y(candle.close)))} fill={color} /></g>;
          })}
          {showSma ? <path d={pathFor(averageSma)} fill="none" stroke="#e4b45c" strokeWidth="2" /> : null}
          {showEma ? <path d={pathFor(averageEma)} fill="none" stroke="#6f9cff" strokeWidth="2" /> : null}
          {signal?.entry != null ? <g><line x1={PAD.left} x2={WIDTH - PAD.right} y1={y(signal.entry)} y2={y(signal.entry)} stroke="#e4b45c" strokeDasharray="6 4" /><text x={PAD.left + 6} y={y(signal.entry) - 6} fill="#e4b45c" fontSize="12">ENTRY</text></g> : null}
          {signal?.stopLoss != null ? <g><line x1={PAD.left} x2={WIDTH - PAD.right} y1={y(signal.stopLoss)} y2={y(signal.stopLoss)} stroke={bearish} strokeDasharray="5 4" /><text x={PAD.left + 6} y={y(signal.stopLoss) - 6} fill={bearish} fontSize="12">SL</text></g> : null}
          {([signal?.takeProfit1, signal?.takeProfit2, signal?.takeProfit3 ?? signal?.takeProfit].filter((v): v is number => v != null)).map((price, index) => <g key={index}><line x1={PAD.left} x2={WIDTH - PAD.right} y1={y(price)} y2={y(price)} stroke={bullish} strokeDasharray="5 4" /><text x={PAD.left + 6} y={y(price) - 6} fill={bullish} fontSize="12">TP{index + 1}</text></g>)}
          {drawings.map(renderDrawing)}
          {draft ? renderDrawing(draft) : null}
          {candles.length > 0 ? <text x={PAD.left} y={HEIGHT - 10} fill={isLight ? "#526174" : "#aab6c8"} fontSize="12">{new Date(candles[0].time).toLocaleString()}　—　{new Date(candles[candles.length - 1].time).toLocaleString()}</text> : null}
          {signal ? <text x={PAD.left} y={22} fill={signal.direction === "bullish" ? bullish : signal.direction === "bearish" ? bearish : "#e4b45c"} fontSize="15" fontWeight="700">{signal.direction.toUpperCase()} BIAS · {signal.confidence}% · {signal.timeframe}</text> : null}
        </svg>
      </div>

      <div className="chart-bottom-bar chart-bottom-bar-compact">
        <select className="chart-pair-select" value={symbol} onChange={(event) => { setSelectedInstrument(event.target.value); setDrawings([]); }} aria-label="Instrument">
          {list.map((item) => <option key={item.symbol} value={item.symbol}>{item.symbol}</option>)}
        </select>
        <select className="chart-tf-pill" value={timeframe} onChange={(event) => setTimeframe(event.target.value as ChartTimeframe)} aria-label="Timeframe">
          {timeframes.map((tf) => <option key={tf} value={tf}>{tf}</option>)}
        </select>
        <button type="button" className={`chart-icon-btn${showSma ? " on" : ""}`} onClick={() => setShowSma((value) => !value)} aria-pressed={showSma}>SMA</button>
        <button type="button" className={`chart-icon-btn${showEma ? " on" : ""}`} onClick={() => setShowEma((value) => !value)} aria-pressed={showEma}>EMA</button>
        <button type="button" className="chart-icon-btn" onClick={() => void load()} aria-label="Refresh chart">↻</button>
      </div>
      {signal ? <p className="chart-tools-hint">Veytrix analysis: {signal.summary}</p> : null}
      <p className="chart-tools-hint">Drawings are interactive. Choose a tool, then drag on the chart. Chart, quote and signal analysis use the configured Veytrix market-data provider.</p>
    </section>
  );
}
