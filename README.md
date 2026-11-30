# Veytrix

**Institutional Automatic Trading AI**

Veytrix is a TypeScript monorepo that delivers **market quotes, charts, and signals through one public API**.

External developers and other apps should call **only the Veytrix API**. They never talk to the upstream data source directly.

## Architecture (single source of truth)

```
Other apps / programmers
        │
        ▼
  Veytrix Public API   ←── this is what you expose and document
  /api/market-data/*
  /api/signals/*
        │
        ▼
  YahooMarketDataProvider (upstream, server-side only)
```

| Surface         | Comes from                          |
|-----------------|-------------------------------------|
| Market quotes   | Veytrix API → Yahoo Finance         |
| Chart candles   | Veytrix API → Yahoo Finance         |
| Trading signals | Same candles via technical engine   |
| Chart UI        | Native Veytrix SVG chart            |

No Deriv. No TradingView widget. No client-side third-party chart data.

## Public API (for other programmers)

Base URL (local): `http://localhost:4000/api`

| Method | Path | Description |
|--------|------|-------------|
| GET | `/market-data/status` | Provider status (`provider: "Veytrix"`) |
| GET | `/market-data/instruments` | List of tradeable symbols |
| GET | `/market-data/quotes` | Latest quotes (bid/ask/last/change) |
| GET | `/market-data/history?instrument=XAUUSD&timeframe=M5` | OHLC candles |
| GET | `/signals` | Trading signals |
| GET | `/signals/status` | Signal engine status |
| GET | `/health` | API health |

Example:

```bash
curl "http://localhost:4000/api/market-data/quotes"
curl "http://localhost:4000/api/market-data/history?instrument=EURUSD&timeframe=M15"
```

Supported timeframes: `M1`, `M3`, `M5`, `M15`, `M30`, `H1`, `H4`, `D1`, `W1`

## Requirements

- Node.js 20.9 or newer
- Corepack + pnpm 12.16 or newer

## Getting started

1. Copy `.env.example` → `apps/api/.env` and `apps/web/.env.local`
2. No market-data API key required (Yahoo upstream is key-free)
3. Optional: set `FINNHUB_API_KEY` for news / fundamentals
4. `corepack pnpm install`
5. `corepack pnpm dev`

- Dashboard → http://localhost:3000  
- API → http://localhost:4000/api

## Chart (native Veytrix)

- Candlesticks from Veytrix history API
- Drawing tools: trend, ray, horizontal, vertical, rectangle, Fibonacci
- SMA / EMA overlays
- Signal levels (Entry / SL / TP)
- Full-screen + screenshot to Signal Room
- Persistent drawings (localStorage)
- Clean mobile-style bottom nav

## Notes

- Upstream (Yahoo) is delayed / free-tier data — fine for analysis, not for HFT.
- Credentials (if any future provider needs them) stay server-side only.
- Rate-limited via NestJS Throttler (100 req / min by default).
- No order execution / broker login yet.
