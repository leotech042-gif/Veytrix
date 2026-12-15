# Veytrix MT5 bridge

The bridge connects Veytrix to a MetaTrader 5 account. It runs on a Windows PC
with the MetaTrader 5 terminal installed. Users log in from Veytrix with their
MT5 login, broker server and password. Veytrix then reads the account data and
the trade history from the bridge.

## Setup (Windows PC with MT5 terminal)

1. Install MetaTrader 5 and open it at least once.
2. Open PowerShell in this folder.
3. Install the MetaTrader5 Python package:

   ```
   pip install MetaTrader5
   ```

4. Start the bridge:

   ```
   python bridge.py
   ```

5. In the Veytrix API environment, set the bridge address:

   ```
   MT5_BRIDGE_URL=http://<bridge-pc-ip>:8765
   ```

   If the bridge is on the same PC as the API, the default
   `http://127.0.0.1:8765` is used.

6. Optional: set `MT5_BRIDGE_TOKEN` on the bridge PC and on the API to the same
   secret value. The bridge then requires `Authorization: Bearer <token>`.

Open port 8765 in the Windows firewall only for the API host.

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

When the account is connected, the bridge checks open positions every 2
seconds. If a watched symbol and side reaches TP1, the bridge sends
`TRADE_ACTION_SLTP` with `sl` set to the setup entry and keeps the position's
existing TP. It does not open new trades. A stop loss already at entry or
better is left unchanged. A position on the loss side of entry is skipped.

The password is kept in memory only. It is not written to disk and not logged.
The bridge listens on all interfaces by default. Set `MT5_BRIDGE_HOST=127.0.0.1`
if the API runs on the same PC.
