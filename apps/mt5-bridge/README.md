# Veytrix MT5 bridge

The bridge connects Veytrix to a MetaTrader 5 account. It runs on a Windows PC
with the MetaTrader 5 terminal installed. Users log in from Veytrix with their
MT5 login, broker server and password. Veytrix then reads the account data and
the trade history from the bridge.

## Setup (Windows PC with MT5 terminal)

The bridge needs a PC. MetaTrader 5 does not run on a phone, so the phone is only
the Veytrix screen. Keep the bridge PC on while you trade.

1. Install MetaTrader 5 and open it at least once. Log in to your account there.
2. Install Python 3 from python.org. Tick "Add Python to PATH".
3. Copy this `apps/mt5-bridge` folder to the PC.
4. Double-click `start-bridge.bat`. It installs the MetaTrader5 package the first
   time and then starts the bridge. Keep the black window open.

   By hand instead:

   ```
   pip install MetaTrader5
   python bridge.py
   ```

5. Make the PC reachable from the Veytrix API. The API runs on a server, not on
your PC, so a local address is not enough. Use a tunnel:

   ```
   cloudflared tunnel --url http://127.0.0.1:8765
   ```

   Copy the public `https://...` link it prints.

6. In the Veytrix API environment, set the bridge address:

   ```
   MT5_BRIDGE_URL=https://<the-tunnel-link>
   ```

   If the API runs on the same PC as the bridge, use the default
   `http://127.0.0.1:8765` instead.

7. Optional but recommended: set `MT5_BRIDGE_TOKEN` on the bridge PC and on the
   API to the same secret value. The bridge then requires
   `Authorization: Bearer <token>`.

8. Restart the API. In Veytrix open Settings, tap `Check bridge`, then
   `Link MT5 account`. Pick your broker, pick the server, and enter your MT5 login
   and password.

A tunnel link changes each time you start cloudflared. Use a named tunnel if you
want a fixed link. Open port 8765 in the Windows firewall only for the tunnel.

## Settings in Veytrix

Auto trading uses drop-downs: risk percent, max lot, max trades per day, max open
trades, and the setups Veytrix may trade (both, quick only, intraday only).

## Endpoints

| Method | Path          | Use                                                     |
| ------ | ------------- | ------------------------------------------------------- |
| GET    | `/health`     | Bridge is running.                                      |
| GET    | `/status`     | Linked account or `connected: false`.                   |
| POST   | `/connect`    | Body: `{ "login", "password", "server" }`. Logs in.     |
| POST   | `/disconnect` | Logs out and closes the MT5 session.                    |
| GET    | `/history`    | `?days=1095` — closed and open MT5 trades.              |
| POST   | `/break-even` | Body: `{ "symbol", "direction", "entry" }`. Sets stop loss to entry on matching open positions. |
| POST   | `/watch`      | Body: `{ "watches": [{ "symbol", "direction", "entry", "takeProfit1", "expiresAt" }] }`. Registers TP1 watches. |
| GET    | `/watch`      | Lists watches and their last result.                    |
| POST   | `/unwatch`    | Body: `{}` clears watches, or `{ "key": "..." }` removes one. |
| POST   | `/trade`      | Body: `{ "symbol", "direction", "stopLoss", "takeProfit", "riskPercent", "maxLot", "volume" }`. Opens one market order and watches it for TP1. |
| GET    | `/positions`  | Open positions of the linked account.                   |
| GET    | `/symbol`     | `?name=XAUUSD` — digits, tick value, lot limits.        |

When the account is connected, the bridge checks open positions every 2
seconds. If a watched symbol and side reaches TP1, the bridge sends
`TRADE_ACTION_SLTP` with `sl` set to the setup entry and keeps the position's
existing TP. A stop loss already at entry or better is left unchanged. A
position on the loss side of entry is skipped.

## Auto trading

The Veytrix API reads the setups and calls `/trade` for each setup that passes
the auto-trade rules (style, signal strength, open trades, daily cap). Send
`riskPercent` and the bridge sizes the lot: risk money is balance times the
percent, divided by the loss per lot over the stop distance. `maxLot` caps the
result. The order is a market order with `sl` and `tp`, and the bridge then
watches it for TP1 break even. Symbol suffixes are resolved, so `XAUUSD` finds
`XAUUSDm` or `XAUUSD.a`.

Keep auto trading off until you check the symbol and lot size on a demo
account. Veytrix sets the stop loss for every order; it never opens a trade
without one.

The password is kept in memory only. It is not written to disk and not logged.
The bridge listens on all interfaces by default. Set `MT5_BRIDGE_HOST=127.0.0.1`
if the API runs on the same PC.
