"use client";

import { useEffect, useState } from "react";
import { getMarketHistory } from "@/lib/market-data-api";

type CacheEntry = { at: number; values: number[] };

const cache = new Map<string, CacheEntry>();
const CACHE_MS = 5 * 60_000;
const BATCH_SIZE = 4;

/**
 * Small H1/M5 close series for watchlist sparklines. Requests run in small
 * batches so a long list does not flood the market-data API.
 */
export function useMiniSeries(symbols: string[]): Record<string, number[]> {
  const key = symbols.join(",");
  const [series, setSeries] = useState<Record<string, number[]>>(() => {
    const initial: Record<string, number[]> = {};
    for (const symbol of symbols) {
      const hit = cache.get(symbol);
      if (hit) initial[symbol] = hit.values;
    }
    return initial;
  });

  useEffect(() => {
    let active = true;
    const wanted = (key ? key.split(",") : []).filter((symbol) => {
      const hit = cache.get(symbol);
      return !hit || Date.now() - hit.at > CACHE_MS;
    });
    if (wanted.length === 0) return;

    void (async () => {
      for (let index = 0; index < wanted.length; index += BATCH_SIZE) {
        if (!active) return;
        const batch = wanted.slice(index, index + BATCH_SIZE);
        const results = await Promise.all(
          batch.map(async (symbol) => {
            try {
              const candles = await getMarketHistory(symbol, "M5");
              const values = candles
                .filter((candle) => Number.isFinite(candle.close) && candle.close > 0)
                .slice(-32)
                .map((candle) => candle.close);
              if (values.length > 1) cache.set(symbol, { at: Date.now(), values });
              return [symbol, values] as const;
            } catch {
              return [symbol, [] as number[]] as const;
            }
          }),
        );
        if (!active) return;
        setSeries((current) => {
          const next = { ...current };
          for (const [symbol, values] of results) {
            if (values.length > 1) next[symbol] = values;
          }
          return next;
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [key]);

  return series;
}

export function Sparkline({
  values,
  className,
}: {
  values?: number[];
  className?: string;
}) {
  if (!values || values.length < 2) {
    return <span className={"tv-spark empty" + (className ? " " + className : "")} />;
  }

  const width = 72;
  const height = 26;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || Math.max(Math.abs(max) * 0.000001, 1);
  const step = width / (values.length - 1);
  const path = values
    .map((value, index) => {
      const x = index * step;
      const y = height - 2 - ((value - min) / range) * (height - 4);
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
  const up = values[values.length - 1] >= values[0];

  return (
    <svg
      className={
        "tv-spark " + (up ? "up" : "down") + (className ? " " + className : "")
      }
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
