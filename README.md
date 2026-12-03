# Veytrix

Veytrix is a TypeScript monorepo for a trading workspace. Provider credentials remain on the API server; the interface must not invent prices or signals when a provider is unavailable.

## Requirements

- Node.js 20.9 or newer
- Corepack and pnpm 12.16 or newer

## Getting started

1. Create `apps/api/.env` and set `TIINGO_API_KEY=your_token`.
2. Optionally set `FUNDAMENTALS_PROVIDER=finnhub` and `FINNHUB_API_KEY=your_token` if you want Finnhub's economic calendar instead of the default Forex Factory calendar.
3. Set `NEXT_PUBLIC_API_URL=http://localhost:4000/api` in `apps/web/.env.local` when using the local API.
4. Install dependencies with `corepack pnpm install`.
5. Start both apps with `corepack pnpm dev`.

The web app runs at `http://localhost:3000`; the API runs at `http://localhost:4000/api`.

## Data and chart integrations

- The API binds the Tiingo market-data adapter. It serves the supported FX and metals symbols plus selected crypto spot pairs from Tiingo's FX and crypto price endpoints.
- Market quotes and historical candles are provided by the backend through `/api/market-data`. No mock quote provider is selected by default.
- Financial headlines are fetched by the backend from Tiingo News through `/api/fundamentals/news`. The API maps Tiingo article fields into the existing Headlines screen and links to the original publisher.
- The economic calendar remains a separate feed. Forex Factory is the default calendar provider; set `FUNDAMENTALS_PROVIDER=finnhub` with `FINNHUB_API_KEY` to opt into Finnhub. Tiingo News does not replace an economic-calendar feed.
- Tiingo company fundamentals are a separate add-on product and are not represented as a forex or macroeconomic calendar. Add access only after confirming the required account entitlement and licence.
- The Charts page embeds TradingView's hosted Advanced Chart widget. Its chart data is supplied by TradingView independently of the Tiingo quotes shown in Markets; the hosted widget is not a custom Tiingo datafeed.
- TradingView symbols are mapped from the selected Veytrix instrument where supported. Confirm TradingView's widget terms and symbol availability for your intended use.

## Licensing and security

- Never commit provider credentials or send them in chat. Keep `TIINGO_API_KEY` and `FINNHUB_API_KEY` in `apps/api/.env`; never expose them through `NEXT_PUBLIC_*` variables.
- Tiingo's standard individual plans are marked internal-use-only. Before displaying or redistributing Tiingo news, quotes, or fundamentals to Veytrix customers, obtain the appropriate commercial/display redistribution licence from Tiingo.
- Do not treat an API response as a guarantee of exchange execution prices or broker tradability.

## Current product boundaries

- The dashboard is a market-analysis workspace, not a broker or order-execution connection.
- The hosted TradingView chart and Tiingo market feed are separate services.
- Signals depend on the real market data available to the API. Missing upstream data must remain visibly unavailable rather than being replaced with sample prices.
- Authentication, persistent user accounts, broker connectivity, and order execution require separate production integrations.
