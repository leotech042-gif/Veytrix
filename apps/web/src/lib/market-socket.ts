"use client";

import type { MarketQuote } from "@veytrix/shared";

export type MarketSocketMessage =
  | { type: "hello"; serverTime: number; path: string }
  | { type: "pong"; serverTime: number }
  | { type: "quotes"; quotes: MarketQuote[]; serverTime: number }
  | { type: "status"; state: string; provider: string | null; message: string };

function wsBaseUrl(): string {
  const api = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api";
  // Strip trailing /api → base host, then use ws scheme
  const base = api.replace(/\/api\/?$/, "");
  if (base.startsWith("https://")) return base.replace(/^https/, "wss");
  if (base.startsWith("http://")) return base.replace(/^http/, "ws");
  // relative or empty — use current origin
  if (typeof window !== "undefined") {
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    return `${proto}://${window.location.host}`;
  }
  return "ws://localhost:4000";
}

export type MarketSocketHandlers = {
  onQuotes?: (quotes: MarketQuote[]) => void;
  onStatus?: (state: string, provider: string | null, message: string) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onError?: () => void;
};

/**
 * Connect to Veytrix market WebSocket (`/ws/market`).
 * Returns a cleanup function.
 */
export function connectMarketSocket(
  handlers: MarketSocketHandlers,
  instruments?: string[],
): () => void {
  let socket: WebSocket | null = null;
  let closed = false;
  let reconnectTimer: number | undefined;
  let pingTimer: number | undefined;
  let attempt = 0;

  const connect = () => {
    if (closed) return;
    const url = `${wsBaseUrl()}/ws/market`;
    try {
      socket = new WebSocket(url);
    } catch {
      handlers.onError?.();
      scheduleReconnect();
      return;
    }

    socket.onopen = () => {
      attempt = 0;
      handlers.onOpen?.();
      if (instruments && instruments.length > 0) {
        socket?.send(
          JSON.stringify({ type: "subscribe", instruments }),
        );
      }
      pingTimer = window.setInterval(() => {
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "ping" }));
        }
      }, 25_000);
    };

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as MarketSocketMessage;
        if (msg.type === "quotes") handlers.onQuotes?.(msg.quotes);
        if (msg.type === "status")
          handlers.onStatus?.(msg.state, msg.provider, msg.message);
      } catch {
        /* ignore */
      }
    };

    socket.onerror = () => {
      handlers.onError?.();
    };

    socket.onclose = () => {
      if (pingTimer !== undefined) {
        window.clearInterval(pingTimer);
        pingTimer = undefined;
      }
      handlers.onClose?.();
      scheduleReconnect();
    };
  };

  const scheduleReconnect = () => {
    if (closed) return;
    attempt += 1;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 4));
    reconnectTimer = window.setTimeout(connect, delay);
  };

  connect();

  return () => {
    closed = true;
    if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
    if (pingTimer !== undefined) window.clearInterval(pingTimer);
    try {
      socket?.close();
    } catch {
      /* ignore */
    }
  };
}
