"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Mt5Broker, Mt5Status } from "@veytrix/shared";
import {
  getMt5Status,
  loginMt5,
  logoutMt5,
  searchMt5Brokers,
} from "@/lib/mt5-api";

const MIN_QUERY = 2;

function fmtMoney(value: number | undefined, currency?: string): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const amount = value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return currency ? `${amount} ${currency}` : amount;
}

export function Mt5AccountPanel({
  autoOpen = false,
  onLinked,
  onDisconnected,
}: {
  /** Show the login form at once when no account is linked. */
  autoOpen?: boolean;
  onLinked?: () => void;
  onDisconnected?: () => void;
}) {
  const [status, setStatus] = useState<Mt5Status | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);

  const [query, setQuery] = useState("");
  const [brokers, setBrokers] = useState<Mt5Broker[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<Mt5Broker | null>(null);
  const [manual, setManual] = useState(false);
  const [serverQuery, setServerQuery] = useState("");
  const [serverPicked, setServerPicked] = useState(false);

  const [server, setServer] = useState("");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const next = await getMt5Status();
      setStatus(next);
      setError(null);
    } catch (err) {
      setStatus(null);
      setError(err instanceof Error ? err.message : "MT5 status is unavailable.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getMt5Status()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch((err) => {
        if (!cancelled) {
          setStatus(null);
          setError(err instanceof Error ? err.message : "MT5 status is unavailable.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const linked = Boolean(status?.linked && status.account);
  const formVisible = !linked && (autoOpen || open);
  const inDetails = manual || selected !== null;
  const cleanQuery = query.trim();

  // External broker search: runs only after the user types at least 2 letters.
  useEffect(() => {
    if (!formVisible || inDetails) return;
    let cancelled = false;
    const short = cleanQuery.length < MIN_QUERY;
    const timer = window.setTimeout(() => {
      if (short) {
        setBrokers([]);
        setSearchNote(null);
        setSearching(false);
        return;
      }
      setSearching(true);
      void searchMt5Brokers(cleanQuery)
        .then((response) => {
          if (cancelled) return;
          setBrokers(response.brokers);
          setSource(response.source ?? null);
          setSearchNote(response.message ?? null);
        })
        .catch((err) => {
          if (cancelled) return;
          setBrokers([]);
          setSource(null);
          setSearchNote(
            err instanceof Error
              ? err.message
              : "Broker search is unavailable now. Enter your server name manually.",
          );
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, short ? 0 : 420);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cleanQuery, formVisible, inDetails]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    const cleanLogin = login.trim();
    const cleanServer = server.trim();
    if (!/^\d{3,20}$/.test(cleanLogin)) {
      setError("Enter your MT5 account number (digits only).");
      return;
    }
    if (!cleanServer) {
      setError("Pick your broker server or type the server name.");
      return;
    }
    if (!password) {
      setError("Enter your MT5 password.");
      return;
    }

    setSubmitting(true);
    try {
      const result = await loginMt5({
        login: cleanLogin,
        password,
        server: cleanServer,
        broker: selected?.name,
      });
      setStatus(result.status);
      setPassword("");
      setNotice(result.message);
      setOpen(false);
      onLinked?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "MT5 login failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogout() {
    setDisconnecting(true);
    setError(null);
    try {
      const result = await logoutMt5();
      setStatus(result.status);
      setNotice(result.message);
      onDisconnected?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not disconnect MT5.");
    } finally {
      setDisconnecting(false);
    }
  }

  function resetFlow() {
    setSelected(null);
    setManual(false);
    setServerQuery("");
    setServerPicked(false);
    setServer("");
    setQuery("");
    setBrokers([]);
    setError(null);
  }

  function pickBroker(broker: Mt5Broker) {
    setSelected(broker);
    setManual(false);
    setServerQuery("");
    setServerPicked(false);
    setServer("");
    setSearchNote(null);
    setQuery("");
    setBrokers([]);
  }

  if (loading && !status) {
    return (
      <section className="mt5-panel" aria-label="MT5 account">
        <p className="mt5-help">Checking the MT5 bridge…</p>
      </section>
    );
  }

  const account = status?.account;
  const selectedServers = selected
    ? selected.servers.filter((item) =>
        serverQuery.trim()
          ? item.name.toLowerCase().includes(serverQuery.trim().toLowerCase())
          : true,
      )
    : [];

  return (
    <section className="mt5-panel" aria-label="MT5 account">
      {linked && account ? (
        <>
          <div className="mt5-head">
            <span className="set-ico link" aria-hidden="true">⛓</span>
            <div className="mt5-head-text">
              <strong>MT5 account {account.login}</strong>
              <span>
                {account.name ? `${account.name} · ` : ""}
                {account.server}
              </span>
            </div>
            <span className="badge-status on">Connected</span>
          </div>
          <div className="mt5-account-grid">
            <div>
              <span>Balance</span>
              <strong>{fmtMoney(account.balance, account.currency)}</strong>
            </div>
            <div>
              <span>Equity</span>
              <strong>{fmtMoney(account.equity, account.currency)}</strong>
            </div>
            <div>
              <span>Free margin</span>
              <strong>{fmtMoney(account.marginFree, account.currency)}</strong>
            </div>
            <div>
              <span>Leverage</span>
              <strong>{account.leverage ? `1:${account.leverage}` : "—"}</strong>
            </div>
          </div>
          {notice ? <p className="mt5-notice">{notice}</p> : null}
          {status?.message ? <p className="mt5-help">{status.message}</p> : null}
          <p className="mt5-help">
            Auto break-even is on: when a Veytrix setup hits TP1, the bridge sets
            the stop loss of the matching open MT5 position to its entry.
          </p>
          {error ? <p className="mt5-error" role="alert">{error}</p> : null}
          <div className="mt5-actions">
            <button type="button" className="mt5-ghost-btn" onClick={() => void refresh()}>
              Refresh
            </button>
            <button
              type="button"
              className="mt5-ghost-btn danger"
              onClick={() => void handleLogout()}
              disabled={disconnecting}
            >
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="mt5-head">
            <span className="set-ico link" aria-hidden="true">⛓</span>
            <div className="mt5-head-text">
              <strong>MetaTrader 5</strong>
              <span>
                {status?.bridgeReachable ? "Bridge online · no account linked" : "Bridge offline"}
              </span>
            </div>
            <span className={`badge-status ${status?.bridgeReachable ? "on" : "off"}`}>
              {status?.bridgeReachable ? "Ready" : "Offline"}
            </span>
          </div>
          {status?.message ? <p className="mt5-help">{status.message}</p> : null}
          <details className="mt5-steps">
            <summary>How to start the bridge</summary>
            <ol>
              <li>
                Use a Windows PC with MetaTrader 5 installed. Open MT5 once and log in
                there. A phone cannot run the bridge.
              </li>
              <li>
                Install Python 3 from python.org. Tick “Add Python to PATH” in the
                installer.
              </li>
              <li>
                Copy the <code>apps/mt5-bridge</code> folder to that PC.
              </li>
              <li>
                Double-click <code>start-bridge.bat</code>. Keep the black window open.
                It prints the bridge address and port 8765.
              </li>
              <li>
                Make the PC reachable from Veytrix: run{" "}
                <code>cloudflared tunnel --url http://127.0.0.1:8765</code> in another
                window and copy the public https link it prints.
              </li>
              <li>
                Set the API variable <code>MT5_BRIDGE_URL</code> to that link and restart
                the API. Set the same <code>MT5_BRIDGE_TOKEN</code> on the bridge and the
                API to keep the bridge private.
              </li>
              <li>Come back here, tap “Check bridge”, then tap “Link MT5 account”.</li>
            </ol>
          </details>
          {notice ? <p className="mt5-notice">{notice}</p> : null}
          {error && !formVisible ? (
            <p className="mt5-error" role="alert">{error}</p>
          ) : null}

          {!formVisible ? (
            <div className="mt5-actions">
              <button
                type="button"
                className="mt5-submit"
                onClick={() => {
                  setOpen(true);
                  setError(null);
                }}
              >
                Link MT5 account
              </button>
              <button type="button" className="mt5-ghost-btn" onClick={() => void refresh()}>
                Check bridge
              </button>
            </div>
          ) : (
            <form className="mt5-form" onSubmit={handleSubmit} autoComplete="off">
              {!inDetails ? (
                <>
                  <div className="mt5-field">
                    <label className="mt5-label" htmlFor="mt5-broker-search">
                      Search your broker or prop firm
                    </label>
                    <input
                      id="mt5-broker-search"
                      className="mt5-input"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="e.g. Exness, IC Markets, FTMO"
                      autoComplete="off"
                      autoFocus
                    />
                    <span className="mt5-help">
                      Veytrix searches live broker directories. Type at least{" "}
                      {MIN_QUERY} letters, then tap your broker to see its server
                      names.
                    </span>
                  </div>

                  <div className="mt5-list" role="listbox" aria-label="Brokers">
                    {cleanQuery.length < MIN_QUERY ? (
                      <p className="mt5-help mt5-list-note">
                        Type your broker or prop firm name to search.
                      </p>
                    ) : null}
                    {cleanQuery.length >= MIN_QUERY && searching && brokers.length === 0 ? (
                      <p className="mt5-help mt5-list-note">Searching external directories…</p>
                    ) : null}
                    {cleanQuery.length >= MIN_QUERY && !searching && searchNote && brokers.length === 0 ? (
                      <p className="mt5-help mt5-list-note">{searchNote}</p>
                    ) : null}
                    {brokers.map((broker) => (
                      <button
                        key={broker.id}
                        type="button"
                        role="option"
                        aria-selected={false}
                        className="mt5-list-item"
                        onClick={() => pickBroker(broker)}
                      >
                        <strong>{broker.name}</strong>
                        <span>
                          {broker.servers.length}{" "}
                          {broker.servers.length === 1 ? "server" : "servers"}
                          {broker.source ? ` · ${broker.source}` : ""}
                        </span>
                      </button>
                    ))}
                    {searchNote && brokers.length > 0 ? (
                      <p className="mt5-help mt5-list-note">{searchNote}</p>
                    ) : null}
                  </div>

                  {cleanQuery.length >= MIN_QUERY && !searching ? (
                    <div className="mt5-actions">
                      <button
                        type="button"
                        className="mt5-ghost-btn"
                        onClick={() => {
                          setManual(true);
                          setSelected(null);
                          setSearchNote(null);
                        }}
                      >
                        My broker is not listed — enter details manually
                      </button>
                    </div>
                  ) : null}

                  {source && brokers.length > 0 ? (
                    <p className="mt5-help">
                      Live results from {source}. Server names come from those
                      directories; check them in your MT5 terminal.
                    </p>
                  ) : null}
                </>
              ) : (
                <>
                  <div className="mt5-servers">
                    <div className="mt5-servers-head">
                      <div>
                        <strong>{manual ? "Your MT5 details" : selected?.name}</strong>
                        <span>
                          {manual
                            ? "Type the server name as it shows in MT5"
                            : `${selected?.servers.length ?? 0} ${
                                (selected?.servers.length ?? 0) === 1 ? "server" : "servers"
                              } · pick yours or search below`}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="mt5-ghost-btn small"
                        onClick={resetFlow}
                      >
                        {manual ? "Back to search" : "Change broker"}
                      </button>
                    </div>

                    {selected && selected.servers.length > 0 && serverPicked && server ? (
                      <div className="mt5-picked">
                        <div>
                          <span>Server</span>
                          <strong>{server}</strong>
                        </div>
                        <button
                          type="button"
                          className="mt5-ghost-btn small"
                          onClick={() => {
                            setServerPicked(false);
                            setServer("");
                            setServerQuery("");
                          }}
                        >
                          Change server
                        </button>
                      </div>
                    ) : null}

                    {selected && selected.servers.length > 0 && !serverPicked ? (
                      <>
                        <div className="mt5-field">
                          <label className="mt5-label" htmlFor="mt5-server-search">
                            Search server name
                          </label>
                          <input
                            id="mt5-server-search"
                            className="mt5-input"
                            value={serverQuery}
                            onChange={(event) => setServerQuery(event.target.value)}
                            placeholder="e.g. Exness-MT5Trial or Live"
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </div>
                        <div className="mt5-server-list" role="listbox" aria-label="Servers">
                          {selectedServers.length === 0 ? (
                            <p className="mt5-help mt5-list-note">
                              No server matched. Type the exact server name below.
                            </p>
                          ) : null}
                          {selectedServers.slice(0, 120).map((item) => (
                            <button
                              key={item.name}
                              type="button"
                              role="option"
                              aria-selected={server === item.name}
                              className={`mt5-server${server === item.name ? " on" : ""}`}
                              onClick={() => {
                                setServer(item.name);
                                setServerPicked(true);
                                setServerQuery("");
                              }}
                            >
                              <strong>{item.name}</strong>
                              <span className={`mt5-tag ${item.type}`}>
                                {item.type === "demo" ? "Demo" : "Live"}
                              </span>
                            </button>
                          ))}
                        </div>
                      </>
                    ) : null}
                  </div>

                  <div className="mt5-field">
                    <label className="mt5-label" htmlFor="mt5-server">
                      Server name
                    </label>
                    <input
                      id="mt5-server"
                      className="mt5-input"
                      value={server}
                      onChange={(event) => setServer(event.target.value)}
                      placeholder="Pick a server above or type it as in MT5"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>

                  <div className="mt5-row">
                    <div className="mt5-field">
                      <label className="mt5-label" htmlFor="mt5-login">
                        MT5 login
                      </label>
                      <input
                        id="mt5-login"
                        className="mt5-input"
                        value={login}
                        onChange={(event) => setLogin(event.target.value)}
                        placeholder="Account number"
                        inputMode="numeric"
                        autoComplete="username"
                      />
                    </div>
                    <div className="mt5-field">
                      <label className="mt5-label" htmlFor="mt5-password">
                        Password
                      </label>
                      <input
                        id="mt5-password"
                        className="mt5-input"
                        type="password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="MT5 password"
                        autoComplete="current-password"
                      />
                    </div>
                  </div>
                </>
              )}

              {error ? <p className="mt5-error" role="alert">{error}</p> : null}
              {inDetails ? (
                <p className="mt5-help">
                  Your password goes to the MT5 bridge only. Veytrix does not save it.
                </p>
              ) : null}
              <div className="mt5-actions">
                {inDetails ? (
                  <button type="submit" className="mt5-submit" disabled={submitting}>
                    {submitting ? "Linking account…" : "Link MT5 account"}
                  </button>
                ) : null}
                {!autoOpen ? (
                  <button
                    type="button"
                    className="mt5-ghost-btn"
                    onClick={() => {
                      if (inDetails) resetFlow();
                      else {
                        setOpen(false);
                        setError(null);
                      }
                    }}
                  >
                    {inDetails ? "Cancel" : "Cancel"}
                  </button>
                ) : (
                  <button type="button" className="mt5-ghost-btn" onClick={() => void refresh()}>
                    Check bridge
                  </button>
                )}
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
