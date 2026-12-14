import type {
  EconomicEvent,
  FundamentalsStatus,
  MarketNewsArticle,
  MarketNewsCategory,
  NewsBiasSnapshot,
} from "@veytrix/shared";

export class FundamentalsApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FundamentalsApiError";
  }
}

const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? "/api").replace(/\/+$/, "");

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, { cache: "no-store" });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      typeof payload === "object" &&
      payload !== null &&
      "message" in payload &&
      typeof (payload as { message?: unknown }).message === "string"
        ? (payload as { message: string }).message
        : `Fundamentals request failed (${response.status}).`;
    throw new FundamentalsApiError(message);
  }
  return payload as T;
}

export function getFundamentalsStatus(): Promise<FundamentalsStatus> {
  return getJson<FundamentalsStatus>("/fundamentals/status");
}

export function getEconomicCalendar(
  from?: string,
  to?: string,
): Promise<EconomicEvent[]> {
  const q = new URLSearchParams();
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  const qs = q.toString();
  return getJson<EconomicEvent[]>(
    `/fundamentals/calendar${qs ? `?${qs}` : ""}`,
  );
}

export function getFinancialNews(
  category: MarketNewsCategory = "forex",
): Promise<MarketNewsArticle[]> {
  const q = new URLSearchParams({ category });
  return getJson<MarketNewsArticle[]>(`/fundamentals/news?${q.toString()}`);
}

/** Aggregate directional bias from scored headlines and released macro data. */
export function getNewsBias(): Promise<NewsBiasSnapshot> {
  return getJson<NewsBiasSnapshot>("/fundamentals/bias");
}
