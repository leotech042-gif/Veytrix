import type {
  Mt5ActionResult,
  Mt5BrokerListResponse,
  Mt5LoginRequest,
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

export function logoutMt5(): Promise<Mt5ActionResult> {
  return request<Mt5ActionResult>("/mt5/logout", { method: "POST" });
}
