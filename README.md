# Veytrix

**Institutional Automatic Trading AI**

Veytrix is a TypeScript monorepo that delivers market data, charts, and trading signals from **one unified source**.

## Single data source

| Surface              | Data provider |
|----------------------|---------------|
| Market quotes        | **Deriv**     |
| Chart candles        | **Deriv**     |
| Trading signals      | Derived from the same Deriv candles |
| Fundamentals / news  | Separate providers (Finnhub / FF calendar) |

There is **no** Tiingo feed and **no** TradingView chart widget in the current codebase.  
The Charts page uses the native Veytrix SVG chart (`TradingChart` component) that requests history from the Veytrix API, which is backed exclusively by the Deriv WebSocket provider.

## Architecture

```
apps/
  api/          NestJS – market-data + signals
    market-data/
      deriv-market-data.provider.ts   ← active provider
    signals/
      technical-signal.provider.ts    ← consumes same candles
  web/          Next.js dashboard
    components/
      trading-chart.tsx               ← native chart + drawing tools
      market-watch.tsx
      signals-page.tsx
```

`AppModule` binds:

```ts
{
  provide: MARKET_DATA_PROVIDER,
  useClass: DerivMarketDataProvider,
}
```

## Requirements

- Node.js 20.9 or newer
- Corepack + pnpm 12.16 or newer

## Getting started

1. Copy `.env.example` → `apps/api/.env` and `apps/web/.env.local`
2. Optional: set `DERIV_APP_ID` (defaults to public demo app_id `1089`)
3. `corepack pnpm install`
4. `corepack pnpm dev`

- Dashboard → http://localhost:3000  
- API → http://localhost:4000/api

## Chart features (native Veytrix)

- Candlesticks from Deriv history
- Drawing tools: trend, ray, horizontal, vertical, rectangle, Fibonacci
- SMA / EMA overlays
- Signal levels (Entry / SL / TP) drawn from the same analysis engine
- Full-screen mode + screenshot to Signal Room
- Persistent drawings per symbol + timeframe (localStorage)
- Theme-aware (light / dark chart background)

## Status endpoints

- `GET /api/market-data/status` → reports `provider: "Deriv"` when connected
- `GET /api/signals/status`

## Notes

- No order execution / broker login yet.
- Provider credentials stay server-side.
- Chart, quotes and signals always share the same Deriv candle stream.
