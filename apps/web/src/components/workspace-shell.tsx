"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { getMarketStatus } from "@/lib/market-data-api";
import type { MarketDataStatus } from "@veytrix/shared";
import { ThemeToggle } from "./theme-toggle";
import { useHydrated } from "./theme-provider";
import {
  NotificationBell,
  NotificationsProvider,
} from "./notifications";
import { TradingChart } from "./trading-chart";
import { useMarketFeed } from "./market-watch";
import { VeytrixLoader } from "./veytrix-loader";

const navItems = [
  { href: "/charts", label: "Chart" },
  { href: "/signals", label: "Signals" },
  { href: "/markets", label: "Markets" },
  { href: "/fundamentals", label: "News" },
  { href: "/history", label: "History" },
  { href: "/statistics", label: "Statistics" },
  { href: "/settings", label: "Settings" },
  { href: "/faq", label: "FAQ" },
] as const;

const bottomNav = [
  { href: "/signals", label: "Signals", icon: "signals" },
  { href: "/markets", label: "Markets", icon: "markets" },
  { href: "/charts", label: "Chart", icon: "chart" },
  { href: "/fundamentals", label: "News", icon: "news" },
  { href: "/history", label: "History", icon: "history" },
  { href: "/settings", label: "Settings", icon: "settings" },
] as const;

function NavIcon({ name, active }: { name: string; active?: boolean }) {
  const c = active ? "var(--accent)" : "currentColor";
  const s = 20;
  switch (name) {
    case "chart":
      return (
        <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth="1.8">
          <path d="M4 19h16M6 16l3-5 3 3 4-7 2 3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "signals":
      return (
        <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth="1.8">
          <path d="M4 19V12M9 19V5M14 19v-7M19 19V9" strokeLinecap="round" />
        </svg>
      );
    case "markets":
      return (
        <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth="1.8">
          <path d="M4 6h16M4 12h16M4 18h10" strokeLinecap="round" />
        </svg>
      );
    case "news":
      return (
        <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth="1.8">
          <rect x="4" y="5" width="16" height="14" rx="2" />
          <path d="M8 9h8M8 13h5" strokeLinecap="round" />
        </svg>
      );
    case "history":
      return (
        <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case "settings":
      return (
        <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth="1.8">
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" strokeLinecap="round" />
        </svg>
      );
    default:
      return null;
  }
}

type StatusState =
  | { kind: "checking" }
  | { kind: "error" }
  | { kind: "ready"; status: MarketDataStatus };

function useMarketConnection(): StatusState {
  const [state, setState] = useState<StatusState>({ kind: "checking" });
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const check = async () => {
      try {
        const status = await getMarketStatus();
        if (active) setState({ kind: "ready", status });
      } catch {
        if (active) setState({ kind: "error" });
      } finally {
        if (active) timer = window.setTimeout(check, 30_000);
      }
    };
    void check();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);
  return state;
}

function connectionLabel(state: StatusState): string {
  if (state.kind === "checking") return "Checking";
  if (state.kind === "error") return "Offline";
  if (state.status.state === "connected") {
    return state.status.delayed ? "Delayed" : "Live";
  }
  if (state.status.state === "disconnected") return "Disconnected";
  return "Not set";
}

/** Route feedback is confined to the selected room; the chart remains interactive. */
function RoomRouteLoader() {
  const pathname = usePathname();
  const [visible, setVisible] = useState(false);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setVisible(true);
    const timer = window.setTimeout(() => setVisible(false), 450);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  if (!visible) return null;
  return <VeytrixLoader variant="overlay" label="Loading room…" />;
}

function ShellInner({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const connection = useMarketConnection();
  const hydrated = useHydrated();
  const feed = useMarketFeed();
  const [roomWidth, setRoomWidth] = useState(420);
  const [roomPreference, setRoomPreference] = useState<{
    pathname: string;
    open: boolean;
  } | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const visibleConnection: StatusState = hydrated ? connection : { kind: "checking" };
  const isConnected =
    visibleConnection.kind === "ready" &&
    visibleConnection.status.state === "connected" &&
    !visibleConnection.status.delayed;
  const onChart = pathname.startsWith("/charts");
  const isSettings = pathname.startsWith("/settings");
  const showSideRoom = !onChart && !isSettings;
  const roomOpen =
    roomPreference?.pathname === pathname ? roomPreference.open : showSideRoom;
  const roomVisible = showSideRoom && roomOpen;


  return (
    <div className="app-shell vx-shell">
      <div className="workspace-main">
        <header className="topbar vx-topbar">
          <div className="vx-top-left">
            <Link className="brand" href="/charts">
              <img src="/logo.svg" alt="" width={24} height={24} />
              <span style={{ letterSpacing: "0.16em", fontSize: 12, fontWeight: 800 }}>VEYTRIX</span>
            </Link>
            <span className="market-state">
              <span className={`state-dot${isConnected ? " connected" : ""}`} />
              {connectionLabel(visibleConnection)}
            </span>
          </div>

          <div className="vx-top-right">
            <nav className="vx-top-nav" aria-label="Workspace">
              {navItems.map((item) => {
                const active = pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`vx-top-link${active ? " active" : ""}`}
                    aria-current={active ? "page" : undefined}
                    aria-expanded={showSideRoom && active ? roomOpen : undefined}
                    onClick={(event) => {
                      if (active && showSideRoom) {
                        event.preventDefault();
                        setRoomPreference({ pathname, open: !roomOpen });
                      }
                    }}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>
            <NotificationBell />
            <ThemeToggle />
          </div>
        </header>

        <div
          ref={workspaceRef}
          className={`vx-body${showSideRoom ? " with-room" : ""}${isSettings ? " settings-fullscreen" : ""}${onChart ? " is-chart" : ""}`}
        >
          {showSideRoom ? (
            <div className="vx-chart-pane desktop-pane">
              <TradingChart instruments={feed.instruments} compact />
            </div>
          ) : null}

          {roomVisible ? (
            <div
              className="vx-room-resizer"
              role="separator"
              aria-label="Resize chart and room panels"
              aria-orientation="vertical"
              aria-valuemin={280}
              aria-valuemax={720}
              aria-valuenow={roomWidth}
              tabIndex={0}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (event.buttons !== 1 || !workspaceRef.current) return;
                const bounds = workspaceRef.current.getBoundingClientRect();
                const nextWidth = Math.min(720, Math.max(280, bounds.right - event.clientX));
                setRoomWidth(nextWidth);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault();
                  setRoomWidth((width) =>
                    Math.min(720, Math.max(280, width + (event.key === "ArrowLeft" ? 20 : -20))),
                  );
                }
                if (event.key === "Home") setRoomWidth(280);
                if (event.key === "End") setRoomWidth(720);
              }}
              onDoubleClick={() => setRoomWidth(420)}
              title="Drag to resize · double-click to reset"
            />
          ) : null}

          <main
            className={`main-area vx-room-pane${onChart ? " is-chart" : ""}${isSettings ? " is-settings" : ""}`}
            style={roomVisible ? { width: roomWidth, flexBasis: roomWidth } : undefined}
            hidden={showSideRoom && !roomOpen}
          >
            {roomVisible ? <RoomRouteLoader /> : null}
            {children}
          </main>
        </div>

        {!onChart ? (
          <div className="mobile-nav-dock">
            <Link href="/terminal" className="mobile-home-return" aria-label="Return to Veytrix home" title="Home">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M19 12H5M12 19l-7-7 7-7" />
              </svg>
            </Link>
            <nav className="mobile-bottom-nav mt5-nav" aria-label="Primary">
            {bottomNav.map((item) => {
              const active = pathname.startsWith(item.href);
              const isChart = item.href === "/charts";
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`mobile-bottom-item${active ? " active" : ""}${isChart ? " mt5-center" : ""}`}
                  aria-current={active ? "page" : undefined}
                >
                  <span className="mt5-ico">
                    <NavIcon name={item.icon} active={active} />
                  </span>
                  <span>{item.label}</span>
                </Link>
              );
            })}
            </nav>
          </div>
        ) : (
          <Link href="/markets" className="chart-back-arrow" aria-label="Back to Market Watchlist">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
            <span>Markets</span>
          </Link>
        )}
      </div>
    </div>
  );
}

export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  return (
    <NotificationsProvider>
      <ShellInner>{children}</ShellInner>
    </NotificationsProvider>
  );
}
