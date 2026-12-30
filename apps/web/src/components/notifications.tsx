"use client";

import Link from "next/link";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { EconomicEvent, TradingSignal } from "@veytrix/shared";
import { getEconomicCalendar } from "@/lib/fundamentals-api";
import { getSignals } from "@/lib/market-data-api";
import { useMarketFavorites } from "./market-watch";

export type AlertKind = "setup" | "trigger" | "sl" | "tp" | "news";

export type AppNotification = {
  id: string;
  kind: AlertKind;
  title: string;
  body: string;
  href?: string;
  createdAt: number;
  read: boolean;
};

type NotificationsContextValue = {
  items: AppNotification[];
  unread: number;
  markAllRead: () => void;
  markRead: (id: string) => void;
  clearAll: () => void;
  open: boolean;
  setOpen: (v: boolean) => void;
  live: boolean;
  /** Add an alert from any component (for example a TP hit seen on the chart). */
  push: (n: {
    id: string;
    kind: AlertKind;
    title: string;
    body: string;
    href?: string;
    createdAt?: number;
  }) => void;
};

const NotificationsContext = createContext<NotificationsContextValue | null>(
  null,
);

const STORAGE_KEY = "veytrix.notifications.v1";
const SEEN_KEY = "veytrix.notifications.seen.v1";

function apiBase(): string {
  return (process.env.NEXT_PUBLIC_API_URL ?? "/api").replace(/\/+$/, "");
}

function wsAlertsUrl(): string {
  const base = apiBase().replace(/\/api$/, "");
  if (base.startsWith("https://")) {
    return base.replace(/^https/, "wss") + "/ws/alerts";
  }
  if (base.startsWith("http://")) {
    return base.replace(/^http/, "ws") + "/ws/alerts";
  }
  if (typeof window !== "undefined") {
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    return `${proto}://${window.location.host}${base}/ws/alerts`;
  }
  return "ws://localhost:4000/ws/alerts";
}

function loadStored(): AppNotification[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AppNotification[];
    return Array.isArray(parsed) ? parsed.slice(0, 80) : [];
  } catch {
    return [];
  }
}

function loadSeen(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as string[];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveSeen(seen: Set<string>) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-200)));
  } catch {
    /* ignore */
  }
}

function kindLabel(kind: AlertKind): string {
  switch (kind) {
    case "setup":
      return "Setup";
    case "trigger":
      return "Trigger";
    case "sl":
      return "Stop loss";
    case "tp":
      return "Take profit";
    case "news":
      return "News";
  }
}

function isAlertKind(v: string): v is AlertKind {
  return (
    v === "setup" ||
    v === "trigger" ||
    v === "sl" ||
    v === "tp" ||
    v === "news"
  );
}

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { favorites } = useMarketFavorites();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [toast, setToast] = useState<AppNotification | null>(null);
  const [leavingToast, setLeavingToast] = useState<AppNotification | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [live, setLive] = useState(false);
  const seenRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setItems(loadStored());
      seenRef.current = loadSeen();
      setHydrated(true);
    }, 0);

    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, 80)));
    } catch {
      /* ignore */
    }
  }, [items, hydrated]);

  // Keep only one floating alert on screen. A new alert takes the same slot,
  // while the old one fades out. The records stay in the notification centre.
  const pushOne = useCallback((n: AppNotification) => {
    if (seenRef.current.has(n.id)) return;
    seenRef.current.add(n.id);
    saveSeen(seenRef.current);
    setItems((prev) => {
      if (prev.some((p) => p.id === n.id)) return prev;
      return [n, ...prev].slice(0, 80);
    });
    setToast((current) => {
      if (current && current.id !== n.id) setLeavingToast(current);
      return n;
    });
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((current) => {
        if (current) setLeavingToast(current);
        return null;
      });
    }, 15_000);
  }, []);

  // Clear the outgoing card after its fade-out transition.
  useEffect(() => {
    if (!leavingToast) return;
    const timer = window.setTimeout(() => setLeavingToast(null), 380);
    return () => window.clearTimeout(timer);
  }, [leavingToast]);

  useEffect(() => () => {
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current);
  }, []);

  const dismissToast = useCallback((id: string) => {
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current);
    setToast((current) => {
      if (current?.id === id) {
        setLeavingToast(current);
        return null;
      }
      return current;
    });
  }, []);

  const push = useCallback(
    (n: {
      id: string;
      kind: AlertKind;
      title: string;
      body: string;
      href?: string;
      createdAt?: number;
    }) => {
      pushOne({
        ...n,
        createdAt: n.createdAt ?? Date.now(),
        read: false,
      });
    },
    [pushOne],
  );

  // WebSocket live channel
  useEffect(() => {
    if (!hydrated) return;

    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | undefined;
    let pingTimer: number | undefined;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      try {
        ws = new WebSocket(wsAlertsUrl());
      } catch {
        setLive(false);
        scheduleRetry();
        return;
      }

      ws.onopen = () => {
        attempt = 0;
        setLive(true);
        pingTimer = window.setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping" }));
          }
        }, 25_000);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type?: string;
            payload?: {
              id?: string;
              kind?: string;
              title?: string;
              body?: string;
              href?: string;
              createdAt?: number;
            };
          };
          if (msg.type !== "alert" || !msg.payload?.id || !msg.payload.kind)
            return;
          if (!isAlertKind(msg.payload.kind)) return;
          pushOne({
            id: msg.payload.id,
            kind: msg.payload.kind,
            title: msg.payload.title ?? "Alert",
            body: msg.payload.body ?? "",
            href: msg.payload.href,
            createdAt: msg.payload.createdAt ?? Date.now(),
            read: false,
          });
        } catch {
          /* ignore */
        }
      };

      ws.onclose = () => {
        setLive(false);
        if (pingTimer !== undefined) window.clearInterval(pingTimer);
        scheduleRetry();
      };

      ws.onerror = () => {
        setLive(false);
        try {
          ws?.close();
        } catch {
          /* ignore */
        }
      };
    };

    const scheduleRetry = () => {
      if (closed) return;
      attempt += 1;
      const delay = Math.min(30_000, 1500 * attempt);
      retryTimer = window.setTimeout(connect, delay);
    };

    connect();

    return () => {
      closed = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (pingTimer !== undefined) window.clearInterval(pingTimer);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    };
  }, [hydrated, pushOne]);

  // HTTP fallback poll when WS is down
  useEffect(() => {
    if (!hydrated || live) return;
    let cancelled = false;

    async function poll() {
      const pairs =
        favorites.length > 0
          ? favorites.map((s) => s.toUpperCase())
          : ["EURUSD", "GBPUSD", "XAUUSD", "USDJPY"];

      try {
        const signals = await getSignals({ favorites: pairs });
        if (!cancelled && Array.isArray(signals)) {
          for (const s of signals as TradingSignal[]) {
            if (s.type !== "setup") continue;
            const dir =
              s.direction === "bullish"
                ? "BUY"
                : s.direction === "bearish"
                  ? "SELL"
                  : "BIAS";
            const sym = s.instrument.toUpperCase();
            const baseId = `${s.instrument}:${s.timeframe}:${s.direction}:${s.entry ?? ""}`;
            const chartHref = `/charts?symbol=${encodeURIComponent(sym)}&timeframe=${encodeURIComponent(s.timeframe)}&setupId=${encodeURIComponent(s.id)}`;
            if (s.tp3Hit) {
              pushOne({
                id: `tp3:${baseId}`,
                kind: "tp",
                title: `TP 3 hit (full target) · ${sym}`,
                body: `Setup reached TP 3. Stop loss moved to TP 2${s.takeProfit2 != null ? ` (${s.takeProfit2})` : ""}.`,
                href: chartHref,
                createdAt: Date.now(),
                read: false,
              });
              continue;
            }
            if (s.tp2Hit) {
              pushOne({
                id: `tp2:${baseId}`,
                kind: "tp",
                title: `TP 2 hit · ${sym}`,
                body: `Stop loss moved to TP 1${s.takeProfit1 != null ? ` (${s.takeProfit1})` : ""}.`,
                href: chartHref,
                createdAt: Date.now(),
                read: false,
              });
              continue;
            }
            if (s.tp1Hit) {
              pushOne({
                id: `tp1:${baseId}`,
                kind: "tp",
                title: `TP 1 hit · ${sym}`,
                body: `Set break even: move stop loss to entry ${s.entry}. Risk is now zero.`,
                href: chartHref,
                createdAt: Date.now(),
                read: false,
              });
              continue;
            }
            pushOne({
              id: `setup:${baseId}`,
              kind: "setup",
              title: `Setup · ${sym}`,
              body: `${dir} ${s.timeframe}${s.entry != null ? ` · entry ${s.entry}` : ""}${s.takeProfit1 != null ? ` · TP1 ${s.takeProfit1}` : ""}${s.takeProfit3 != null ? ` · TP3 ${s.takeProfit3}` : ""}${s.riskReward != null ? ` · R:R 1:${s.riskReward}` : ""}`,
              href: chartHref,
              createdAt: Date.now(),
              read: false,
            });
          }
        }
      } catch {
        /* offline */
      }

      try {
        const events = await getEconomicCalendar();
        if (!cancelled && Array.isArray(events)) {
          const now = Date.now();
          for (const ev of events as EconomicEvent[]) {
            if (ev.impact !== "high") continue;
            const t = new Date(ev.time).getTime();
            if (Number.isNaN(t)) continue;
            if (t < now - 15 * 60_000 || t > now + 2 * 60 * 60_000) continue;
            const when = new Date(ev.time).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            });
            const preBias = (ev.affectedPairs ?? [])
              .filter((p) => p.bias === "bullish" || p.bias === "bearish")
              .slice(0, 4)
              .map((p) => `${p.symbol} ${p.bias}`)
              .join(", ");
            pushOne({
              id: `news:${ev.id}`,
              kind: "news",
              title: `High impact · ${ev.currency ?? "Market"} · ${ev.event}`,
              body: `${ev.event} · ${when}${preBias ? ` · Pre-news bias: ${preBias}` : ""}`,
              href: "/fundamentals",
              createdAt: Date.now(),
              read: false,
            });
          }
        }
      } catch {
        /* ignore */
      }
    }

    void poll();
    const timer = window.setInterval(() => void poll(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [favorites, hydrated, live, pushOne]);

  const unread = useMemo(
    () => items.filter((i) => !i.read).length,
    [items],
  );

  const markAllRead = useCallback(() => {
    setItems((prev) => prev.map((i) => ({ ...i, read: true })));
  }, []);

  const markRead = useCallback((id: string) => {
    setItems((prev) =>
      prev.map((i) => (i.id === id ? { ...i, read: true } : i)),
    );
  }, []);

  const clearAll = useCallback(() => setItems([]), []);

  const value: NotificationsContextValue = {
    items,
    unread,
    markAllRead,
    markRead,
    clearAll,
    open,
    setOpen,
    live,
    push,
  };

  return (
    <NotificationsContext.Provider value={value}>
      {children}
      <div className="notif-toasts" aria-live="polite">
        {leavingToast && leavingToast.id !== toast?.id ? (
          <div
            key={`out-${leavingToast.id}`}
            className={`notif-toast notif-toast-leaving notif-toast-${leavingToast.kind}`}
            role="status"
            aria-hidden="true"
          >
            <div className="notif-toast-head">
              <span className={`notif-kind notif-kind-${leavingToast.kind}`}>{kindLabel(leavingToast.kind)}</span>
            </div>
            <strong>{leavingToast.title}</strong>
            <span className="notif-toast-body">{leavingToast.body}</span>
          </div>
        ) : null}
        {toast ? (
          <div key={toast.id} className={`notif-toast notif-toast-enter notif-toast-${toast.kind}`} role="status">
            <div className="notif-toast-head">
              <span className={`notif-kind notif-kind-${toast.kind}`}>{kindLabel(toast.kind)}</span>
              <button
                type="button"
                className="notif-toast-x"
                aria-label="Dismiss alert"
                onClick={() => dismissToast(toast.id)}
              >
                ×
              </button>
            </div>
            <strong>{toast.title}</strong>
            <span className="notif-toast-body">{toast.body}</span>
            {toast.href ? (
              <Link
                href={toast.href}
                className="notif-toast-link"
                onClick={() => dismissToast(toast.id)}
              >
                Open chart →
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </NotificationsContext.Provider>
  );
}

export function useNotifications(): NotificationsContextValue {
  const ctx = useContext(NotificationsContext);
  if (!ctx) {
    throw new Error("useNotifications must be used within NotificationsProvider");
  }
  return ctx;
}

export function NotificationBell() {
  const { unread, open, setOpen, items, markAllRead, markRead, clearAll, live } =
    useNotifications();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && rootRef.current && rootRef.current.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [open, setOpen]);

  return (
    <div className="notif-root" ref={rootRef}>
      <button
        type="button"
        className="icon-button notif-bell"
        aria-label={unread ? `${unread} notifications` : "Notifications"}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path
            d="M6 9a6 6 0 0112 0c0 7 3 9 3 9H3s3-2 3-9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M10 21a2 2 0 004 0" strokeLinecap="round" />
        </svg>
        {unread > 0 && (
          <span className="notif-badge">{unread > 9 ? "9+" : unread}</span>
        )}
        {unread > 0 ? (
          <span
            className={`notif-live-dot${live ? " on" : ""}`}
            title={live ? "Live alerts" : "Alerts offline"}
          />
        ) : null}
      </button>

      {open && (
        <>
          <button
            type="button"
            className="notif-backdrop"
            aria-label="Close notifications"
            onClick={() => setOpen(false)}
          />
          <div className="notif-panel" role="dialog" aria-label="Notifications">
            <div className="notif-panel-head">
              <strong>
                Alerts{" "}
                <span className={`notif-live-label${live ? " on" : ""}`}>
                  {live ? "· live" : "· offline"}
                </span>
              </strong>
              <div className="notif-panel-actions">
                <button type="button" className="text-button" onClick={markAllRead}>
                  Read all
                </button>
                <button type="button" className="text-button" onClick={clearAll}>
                  Clear
                </button>
              </div>
            </div>
            <div className="notif-list">
              {items.length === 0 && (
                <div className="notif-empty">No alerts yet</div>
              )}
              {items.map((n) => (
                <Link
                  key={n.id}
                  href={n.href ?? "/signals"}
                  className={`notif-item${n.read ? "" : " unread"}`}
                  onClick={() => {
                    markRead(n.id);
                    setOpen(false);
                  }}
                >
                  <span className={`notif-kind notif-kind-${n.kind}`}>
                    {kindLabel(n.kind)}
                  </span>
                  <strong>{n.title}</strong>
                  <span className="notif-body">{n.body}</span>
                  <span className="notif-time">
                    {new Date(n.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </Link>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
