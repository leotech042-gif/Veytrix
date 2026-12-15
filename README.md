# Veytrix

Veytrix is a TypeScript monorepo for a trading workspace. The API server holds every provider call; the interface does not invent prices or signals when a provider is unavailable.

## Requirements

- Node.js 20.9 or newer
- Corepack and pnpm 12.16 or newer

## Getting started

1. Optionally copy `apps/api/.env.example` to `apps/api/.env` to change the port or the Biquote base URL. Biquote needs no API key.
2. Set `NEXT_PUBLIC_API_URL=http://localhost:4000/api` in `apps/web/.env.local` when using the local API.
3. Install dependencies with `corepack pnpm install`.
4. Start both apps with `corepack pnpm dev`.

The web app runs at `http://localhost:3000`; the API runs at `http://localhost:4000/api`.

## Market data (Biquote)

- `apps/api/src/market-data/biquote-market-data.provider.ts` is the only market-data provider. It uses the public Biquote API (`https://biquote.io`) with no key and no signup.
- Instruments come from `GET /api/symbols?quotedWithinDays=7`. The catalogue includes forex, metals, energy, crypto, index CFDs and equity CFDs. Instruments without data are dropped.
- Quotes come from `GET /api/latest` in batches of 100 symbols, cached for 15 seconds. Each quote carries `marketState` and `stale`, so a closed market shows its last price and is marked as closed, not as a live quote.
- Biquote `last` is always 0, so Veytrix uses `mid` (or `(bid + ask) / 2`) as the price. The day change is taken from `dayDiffPercent`.
- Candles come from `GET /api/{symbol}/ohlc`. Biquote offers 1m, 5m, 15m, 30m, 1h, 4h and 1d. The chart timeframe `M3` maps to 1m and `W1` maps to 1d.
- Biquote quotes are indicative OTC broker prices, not exchange-licensed data. Do not present them as official exchange prices.

## Signals

- `GET /api/signals` scans live quotes with multi-timeframe price action (structure, BOS/CHoCH, order blocks, FVG, S/R, liquidity sweeps) and returns setups and bias. Use `?instrument=EURUSD` for a deep single-pair scan, `?favorites=A,B` for a watchlist, and `?limit=1..40` to set the scan size.
- Each setup has a style: **scalp** (about 1:2 or lower, TP1 0.8R), **intraday** (1:5 or higher, TP1 1.5R, TP2 3R) or **swing** (1:8 or higher, TP1 2R, TP2 4R). The engine tests entries on M5 to D1 and picks the best setup.
- Entry comes from a real level close to price: order block, fair value gap, S/R zone, fib retracement, break-retest level or liquidity sweep level. `entryStatus` says `ready` when price is at the level, or `pending` when price must retest it.
- Stop loss sits beyond the structure that invalidates the setup, plus an ATR buffer. Risk is never below the style minimum, and too-wide stops are rejected. The structure target sets the final R:R; setups without enough room are rejected.
- `GET /api/signals/bias-board` returns a direction bias for every quoted instrument, from the live session change and market state. This covers all Biquote pairs without heavy candle scans.
- Signals do not invent a direction when the data is missing. A closed market shows "Market closed" in the summary.

## Fundamentals, news and macro bias

- `GET /api/fundamentals/news` returns Biquote market headlines (`/api/news/market`) with a keyword bias, a short analysis and the affected pairs.
- `GET /api/fundamentals/calendar` returns the Biquote economic calendar (`/api/calendar`) with actual, forecast and previous values, and a currency and pair bias per event.
- `GET /api/fundamentals/bias` aggregates scored headlines and released macro events into a currency and pair bias snapshot with a risk tone.
- The signal engine reads that snapshot. When the news lean agrees with the technical direction, confidence rises; when it opposes, confidence falls and the signal says so.
- Keyword bias is context only. It does not replace price structure, and it is not a forecast.

## MT5 bridge

- `apps/mt5-bridge/bridge.py` connects Veytrix to a MetaTrader 5 account. It runs on a Windows PC with the MT5 terminal and the `MetaTrader5` Python package. See `apps/mt5-bridge/README.md`.
- Users link an account in Settings or History: search the broker or prop firm, tap the broker, pick or search the server, then enter the MT5 login and password. The password goes to the bridge only and is not stored by the API.
- Veytrix keeps no bundled broker list. `GET /api/mt5/brokers?q=` searches live external broker directories (mtbridge.in and the TradeVPS broker API) and returns matching brokers, server names and other similar brokers. Empty or short queries return no list.
- `GET /api/mt5/status`, `POST /api/mt5/login` and `POST /api/mt5/logout` manage the linked account.
- Auto break-even on the broker: when signal tracking sees TP1 hit, the API calls the bridge `/break-even` for that symbol, direction and entry. The bridge moves the stop loss of every matching open position to entry with `TRADE_ACTION_SLTP`. The API also sends open setups to the bridge `/watch`; the bridge watches the account's own open positions every 2 seconds and sets break even when their price reaches TP1.
- `GET /api/history` reads closed and open MT5 trades from the linked account and shows them in the MT5 history group.
- Set `MT5_BRIDGE_URL` (default `http://127.0.0.1:8765`) and optionally `MT5_BRIDGE_TOKEN` on the API.

## Licensing and security

- Biquote is free for commercial and non-commercial use. Do not resell or redistribute the raw feed, and do not re-expose Biquote quotes through your own public market-data API.
- Keep no credentials in `NEXT_PUBLIC_*` variables.
- Do not treat an API response as a guarantee of exchange execution prices or broker tradability.

## Current product boundaries

- The dashboard is a market-analysis workspace, not a broker or order-execution connection.
- The hosted TradingView chart and the Biquote feed are separate services.
- Signals depend on the real market data available to the API. Missing upstream data stays visibly unavailable rather than being replaced with sample prices.
- Authentication and persistent user accounts require separate production integrations.
- The MT5 bridge links an account, reads history and sets break even on open positions. Veytrix does not open new trades on the broker.
