import type {
  Mt5ActionResult,
  Mt5AutoTradeSettings,
  Mt5AutoTradeState,
  Mt5BrokerListResponse,
  Mt5LoginRequest,
  Mt5OrderResult,
  Mt5Status,
} from "@veytrix/shared";

const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? "/api").replace(/\/+$/, "");

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    cache: "no-store",
    ...init,
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      typeof payload === "object" &&
      payload !== null &&
      "message" in payload
        ? Array.isArray((payload as { message?: unknown }).message)
          ? (payload as { message: unknown[] }).message.join(" ")
          : String((payload as { message?: unknown }).message)
        : `MT5 request failed (${response.status}).`;
    throw new Error(message);
  }
  return payload as T;
}

export function getMt5Status(): Promise<Mt5Status> {
  return request<Mt5Status>("/mt5/status");
}

export function searchMt5Brokers(q: string): Promise<Mt5BrokerListResponse> {
  const query = new URLSearchParams();
  if (q.trim()) query.set("q", q.trim());
  const qs = query.toString();
  return request<Mt5BrokerListResponse>(`/mt5/brokers${qs ? `?${qs}` : ""}`);
}

export function loginMt5(input: Mt5LoginRequest): Promise<Mt5ActionResult> {
  return request<Mt5ActionResult>("/mt5/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function getAutoTradeState(): Promise<Mt5AutoTradeState> {
  return request<Mt5AutoTradeState>("/mt5/auto-trade");
}

export function updateAutoTradeSettings(
  patch: Partial<Mt5AutoTradeSettings>,
): Promise<Mt5AutoTradeState> {
  return request<Mt5AutoTradeState>("/mt5/auto-trade/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function runAutoTradeScan(): Promise<Mt5AutoTradeState> {
  return request<Mt5AutoTradeState>("/mt5/auto-trade/scan", { method: "POST" });
}

export function tradeSetupOnMt5(signalId: string): Promise<Mt5OrderResult> {
  return request<Mt5OrderResult>("/mt5/auto-trade/trade", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signalId }),
  });
}

export function logoutMt5(): Promise<Mt5ActionResult> {
  return request<Mt5ActionResult>("/mt5/logout", { method: "POST" });
}
