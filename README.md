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
  REST  /api/market-data/*
  WS    /ws/market
  /api/signals/*
        │
        ▼
  YahooMarketDataProvider (upstream, server-side only)
```

| Surface         | Comes from                          |
|-----------------|-------------------------------------|
| Market quotes   | Veytrix API / WebSocket → Yahoo     |
| Chart candles   | Veytrix API → Yahoo Finance         |
| Trading signals | Same candles via technical engine   |
| Chart UI        | Native Veytrix SVG chart            |

No Deriv. No TradingView widget. No client-side third-party chart data.

## Public API (for other programmers)

Base URL (local): `http://localhost:4000/api`  
WebSocket (local): `ws://localhost:4000/ws/market`

### REST

| Method | Path | Description |
|--------|------|-------------|
| GET | `/market-data/status` | Provider status (`provider: "Veytrix"`) |
| GET | `/market-data/instruments` | List of tradeable symbols |
| GET | `/market-data/quotes` | Latest quotes (bid/ask/last/change) |
| GET | `/market-data/history?instrument=XAUUSD&timeframe=M5` | OHLC candles |
| GET | `/signals` | Trading signals |
| GET | `/signals/status` | Signal engine status |
| GET | `/health` | API health |

### WebSocket real-time quotes

Connect to `ws://localhost:4000/ws/market` (or `wss://` in production).

**Server → client**

```json
{ "type": "hello", "serverTime": 1730000000000, "path": "/ws/market" }
{ "type": "quotes", "quotes": [ /* MarketQuote[] */ ], "serverTime": 1730000000000 }
{ "type": "status", "state": "connected", "provider": "Veytrix", "message": "..." }
{ "type": "pong", "serverTime": 1730000000000 }
```

**Client → server**

```json
{ "type": "ping" }
{ "type": "subscribe", "instruments": ["EURUSD", "XAUUSD"] }
```

Omit `instruments` (or send empty) to receive all symbols. Quotes are pushed about every 15s (configurable via `MARKET_WS_INTERVAL_MS`). The dashboard uses this socket automatically and falls back to HTTP polling if the socket is down.

Example:

```bash
curl "http://localhost:4000/api/market-data/quotes"
# Live stream (requires websocat or similar)
websocat ws://localhost:4000/ws/market
```

Supported timeframes: `M1`, `M3`, `M5`, `M15`, `M30`, `H1`, `H4`, `D1`, `W1`

## Requirements

- Node.js 20.9 or newer
- Corepack + pnpm 12.16 or newer

## Getting started

1. Copy `.env.example` → `apps/api/.env` and `apps/web/.env.local`
2. No market-data API key required (Yahoo upstream is key-free)
3. Optional: set `FINNHUB_API_KEY` for news / fundamentals
4. Optional: `MARKET_WS_INTERVAL_MS=15000` (quote push interval)
5. `corepack pnpm install`
6. `corepack pnpm dev`

- Dashboard → http://localhost:3000  
- API → http://localhost:4000/api  
- Market WS → ws://localhost:4000/ws/market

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
