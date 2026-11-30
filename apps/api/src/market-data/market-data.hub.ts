import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import type { Server as HttpServer } from "http";
import { WebSocketServer, type WebSocket } from "ws";
import type { MarketQuote } from "@veytrix/shared";

export type MarketWsServerMessage =
  | { type: "hello"; serverTime: number; path: string }
  | { type: "pong"; serverTime: number }
  | { type: "quotes"; quotes: MarketQuote[]; serverTime: number }
  | { type: "status"; state: string; provider: string | null; message: string };

export type MarketWsClientMessage =
  | { type: "ping" }
  | { type: "subscribe"; instruments?: string[] };

type ClientState = {
  socket: WebSocket;
  instruments: Set<string> | null; // null = all
};

@Injectable()
export class MarketDataHub implements OnModuleDestroy {
  private readonly logger = new Logger(MarketDataHub.name);
  private wss: WebSocketServer | null = null;
  private readonly clients = new Map<WebSocket, ClientState>();
  private lastQuotes: MarketQuote[] = [];

  attach(server: HttpServer) {
    if (this.wss) return;

    this.wss = new WebSocketServer({ server, path: "/ws/market" });
    this.wss.on("connection", (socket) => {
      this.clients.set(socket, { socket, instruments: null });
      this.send(socket, {
        type: "hello",
        serverTime: Date.now(),
        path: "/ws/market",
      });
      if (this.lastQuotes.length > 0) {
        this.send(socket, {
          type: "quotes",
          quotes: this.lastQuotes,
          serverTime: Date.now(),
        });
      }
      this.logger.log(`Market WS client connected (${this.clients.size})`);

      socket.on("message", (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as MarketWsClientMessage;
          if (msg?.type === "ping") {
            this.send(socket, { type: "pong", serverTime: Date.now() });
            return;
          }
          if (msg?.type === "subscribe") {
            const state = this.clients.get(socket);
            if (!state) return;
            if (Array.isArray(msg.instruments) && msg.instruments.length > 0) {
              state.instruments = new Set(
                msg.instruments.map((s) => s.trim().toUpperCase()).filter(Boolean),
              );
            } else {
              state.instruments = null;
            }
            // Push current snapshot filtered
            if (this.lastQuotes.length > 0) {
              this.send(socket, {
                type: "quotes",
                quotes: this.filterQuotes(this.lastQuotes, state.instruments),
                serverTime: Date.now(),
              });
            }
          }
        } catch {
          /* ignore bad payload */
        }
      });

      socket.on("close", () => this.clients.delete(socket));
      socket.on("error", () => this.clients.delete(socket));
    });

    this.logger.log("WebSocket market hub attached at /ws/market");
  }

  /** Called by the ticker when fresh quotes arrive */
  publishQuotes(quotes: MarketQuote[]) {
    this.lastQuotes = quotes;
    const serverTime = Date.now();
    for (const [, state] of this.clients) {
      if (state.socket.readyState !== state.socket.OPEN) continue;
      const filtered = this.filterQuotes(quotes, state.instruments);
      this.send(state.socket, { type: "quotes", quotes: filtered, serverTime });
    }
  }

  publishStatus(state: string, provider: string | null, message: string) {
    const payload: MarketWsServerMessage = {
      type: "status",
      state,
      provider,
      message,
    };
    const data = JSON.stringify(payload);
    for (const [socket] of this.clients) {
      if (socket.readyState === socket.OPEN) socket.send(data);
    }
  }

  private filterQuotes(
    quotes: MarketQuote[],
    instruments: Set<string> | null,
  ): MarketQuote[] {
    if (!instruments || instruments.size === 0) return quotes;
    return quotes.filter((q) => instruments.has(q.instrument.toUpperCase()));
  }

  private send(socket: WebSocket, message: MarketWsServerMessage) {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  onModuleDestroy() {
    for (const [socket] of this.clients) {
      try {
        socket.close();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    this.wss?.close();
    this.wss = null;
  }
}
