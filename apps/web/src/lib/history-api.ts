import type { TradeHistoryResponse } from "@veytrix/shared";

const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? "/api").replace(/\/+$/, "");

export async function getTradeHistory(
  range: string,
): Promise<TradeHistoryResponse> {
  const q = new URLSearchParams({ range });
  const response = await fetch(`${apiUrl}/history?${q.toString()}`, {
    cache: "no-store",
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      typeof payload === "object" &&
      payload !== null &&
      "message" in payload &&
      typeof (payload as { message?: unknown }).message === "string"
        ? (payload as { message: string }).message
        : `History request failed (${response.status}).`;
    throw new Error(message);
  }
  return payload as TradeHistoryResponse;
}
