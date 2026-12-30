import type { StatisticsRange, StatisticsSummary } from "@veytrix/shared";

const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? "/api").replace(/\/+$/, "");

export async function getStatistics(
  range: string,
  scope: "signal" | "broker" | "both" = "both",
): Promise<StatisticsSummary> {
  const q = new URLSearchParams({ range, scope });
  const response = await fetch(`${apiUrl}/statistics?${q.toString()}`, {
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
        : `Statistics request failed (${response.status}).`;
    throw new Error(message);
  }
  return payload as StatisticsSummary;
}
