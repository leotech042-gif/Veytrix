import type { AffectedPair, FundDirection } from "@veytrix/shared";

/** Major FX pairs expanded from a currency view. */
export const CURRENCY_PAIRS: Record<string, string[]> = {
  USD: ["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "USDCAD", "NZDUSD", "USDCNH", "XAUUSD"],
  EUR: ["EURUSD", "EURGBP", "EURJPY", "EURCHF", "EURAUD", "EURCAD", "EURNZD"],
  GBP: ["GBPUSD", "EURGBP", "GBPJPY", "GBPCHF", "GBPAUD", "GBPCAD", "GBPNZD"],
  JPY: ["USDJPY", "EURJPY", "GBPJPY", "AUDJPY", "CADJPY", "CHFJPY", "NZDJPY"],
  AUD: ["AUDUSD", "EURAUD", "GBPAUD", "AUDJPY", "AUDCAD", "AUDCHF", "AUDNZD"],
  CAD: ["USDCAD", "EURCAD", "GBPCAD", "AUDCAD", "CADJPY", "CADCHF"],
  CHF: ["USDCHF", "EURCHF", "GBPCHF", "AUDCHF", "CADCHF", "CHFJPY"],
  NZD: ["NZDUSD", "EURNZD", "GBPNZD", "AUDNZD", "NZDJPY"],
  CNY: ["USDCNH"],
};

const CURRENCY_WORDS: { currency: string; pattern: RegExp }[] = [
  { currency: "USD", pattern: /\b(usd|dollar|dollars|greenback|fed|fomc|powell|federal reserve|treasury)\b/i },
  { currency: "EUR", pattern: /\b(eur|euro|euros|ecb|lagarde|eurozone|euro area)\b/i },
  { currency: "GBP", pattern: /\b(gbp|pound|sterling|boe|bailey|bank of england|uk inflation)\b/i },
  { currency: "JPY", pattern: /\b(jpy|yen|boj|ueda|bank of japan|japan)\b/i },
  { currency: "AUD", pattern: /\b(aud|aussie|rba|australia|australian)\b/i },
  { currency: "CAD", pattern: /\b(cad|loonie|boc|bank of canada|canada|canadian)\b/i },
  { currency: "CHF", pattern: /\b(chf|franc|snb|swiss|switzerland)\b/i },
  { currency: "NZD", pattern: /\b(nzd|kiwi|rbnz|new zealand)\b/i },
  { currency: "CNY", pattern: /\b(cny|yuan|renminbi|pboc|china|chinese)\b/i },
];

const POLICY_CUES: { pattern: RegExp; score: number; note: string }[] = [
  { pattern: /\b(hawkish|rate hike|rate hikes|raise rates|raises rates|tightening|higher for longer)\b/i, score: 1.5, note: "hawkish policy tone" },
  { pattern: /\b(dovish|rate cut|rate cuts|cut rates|cuts rates|easing|looser policy)\b/i, score: -1.5, note: "dovish policy tone" },
  { pattern: /\b(rate decision|holds rates|keeps rates|interest rate decision)\b/i, score: 0, note: "policy decision" },
];

const DATA_CUES: { pattern: RegExp; score: number; note: string }[] = [
  { pattern: /\b(inflation|consumer prices|cpi|ppi)\b.*\b(rises|rise|rises|jumps|accelerat|hotter|beats|beat|higher than expected)\b/i, score: 1.2, note: "hotter inflation" },
  { pattern: /\b(inflation|consumer prices|cpi|ppi)\b.*\b(cools|cool|eases|slows|slowed|falls|below expected)\b/i, score: -1.2, note: "cooler inflation" },
  { pattern: /\b(payrolls|nonfarm|jobs report|employment)\b.*\b(beats|beat|strong|robust|surges)\b/i, score: 1.2, note: "strong labour data" },
  { pattern: /\b(payrolls|nonfarm|jobs report|employment)\b.*\b(misses|miss|weak|disappoint|slows)\b/i, score: -1.2, note: "soft labour data" },
  { pattern: /\b(unemployment|jobless claims)\b.*\b(rises|rise|jumps|jump|higher)\b/i, score: -1.2, note: "rising unemployment" },
  { pattern: /\b(unemployment|jobless claims)\b.*\b(falls|fall|drops|drop|lower)\b/i, score: 1.2, note: "falling unemployment" },
  { pattern: /\b(recession|hard landing|contraction|default)\b/i, score: -1.5, note: "recession risk" },
];

const DIRECTION_CUES: { pattern: RegExp; score: number; note: string }[] = [
  { pattern: /\b(rallies|rally|rebounds|rebound|bounces|surges|surge|soars|climbs|jumps|strengthens|gains)\b/i, score: 1, note: "upside move" },
  { pattern: /\b(falls|fall|slips|drops|tumbles|plunges|weakens|slides|selloff|sell-off|slumps|sinks)\b/i, score: -1, note: "downside move" },
];

/** The asset a headline talks about, by first mention. */
const SUBJECT_WORDS: { key: string; pattern: RegExp }[] = [
  { key: "XAU", pattern: /\b(gold|bullion|xau)\b/i },
  { key: "USOIL", pattern: /\b(oil|crude|wti|brent|opec)\b/i },
  { key: "BTC", pattern: /\b(bitcoin|btc)\b/i },
  { key: "USD", pattern: /\b(usd|dollar|dollars|greenback|fed|fomc|powell)\b/i },
  { key: "EUR", pattern: /\b(eur|euro|euros|ecb|lagarde)\b/i },
  { key: "GBP", pattern: /\b(gbp|pound|sterling|boe|bailey)\b/i },
  { key: "JPY", pattern: /\b(jpy|yen|boj|ueda)\b/i },
  { key: "AUD", pattern: /\b(aud|aussie|rba)\b/i },
  { key: "CAD", pattern: /\b(cad|loonie|boc)\b/i },
  { key: "CHF", pattern: /\b(chf|franc|snb)\b/i },
  { key: "NZD", pattern: /\b(nzd|kiwi|rbnz)\b/i },
  { key: "CNY", pattern: /\b(cny|yuan|renminbi|pboc)\b/i },
];

function subjectOf(text: string): string | null {
  let best: { key: string; index: number } | null = null;
  for (const entry of SUBJECT_WORDS) {
    const index = text.search(entry.pattern);
    if (index < 0) continue;
    if (!best || index < best.index) best = { key: entry.key, index };
  }
  return best?.key ?? null;
}

const RISK_OFF_CUES: RegExp[] = [
  /\b(war|invasion|attack|strikes|escalation|sanctions|conflict|geopolitical)\b/i,
  /\b(crisis|meltdown|crash|collapse|panic|turmoil)\b/i,
  /\b(tariff|tariffs|trade war|embargo)\b/i,
];

const RISK_ON_CUES: RegExp[] = [
  /\b(record high|record highs|optimism|optimistic|recovery|rebound|eases tensions|ceasefire|trade deal)\b/i,
];

const SAFE_HAVENS = ["USD", "JPY", "CHF"];
const RISK_CURRENCIES = ["AUD", "NZD", "CAD", "EUR", "GBP"];
const COMMODITY_CUES: { pattern: RegExp; scores: Record<string, number>; note: string }[] = [
  { pattern: /\b(gold|bullion|xau)\b/i, scores: { XAU: 0.6 }, note: "gold in focus" },
  { pattern: /\b(safe.haven|central bank buying|gold demand)\b/i, scores: { XAU: 1.4 }, note: "gold safe-haven demand" },
  { pattern: /\b(oil|crude|opec|wti|brent)\b/i, scores: { USOIL: 0.5 }, note: "oil in focus" },
  { pattern: /\b(opec)\b.*\b(cut|cuts|reduce|reduces|supply cut)\b|\b(supply cut)\b/i, scores: { USOIL: 1.5 }, note: "oil supply cut" },
  { pattern: /\b(oil|crude)\b.*\b(surge|jumps|rallies|rises)\b/i, scores: { USOIL: 1 }, note: "oil rally" },
  { pattern: /\b(oil|crude)\b.*\b(falls|slides|drops|slumps)\b/i, scores: { USOIL: -1 }, note: "oil selloff" },
  { pattern: /\b(bitcoin|btc|etf approval|institutional adoption)\b/i, scores: { BTC: 1 }, note: "crypto demand" },
  { pattern: /\b(bitcoin|btc|crypto)\b.*\b(ban|bans|crackdown|hack|outflows)\b/i, scores: { BTC: -1.5 }, note: "crypto risk" },
];

export type HeadlineAnalysis = {
  bias: FundDirection;
  score: number;
  currencies: { currency: string; score: number }[];
  pairs: AffectedPair[];
  analysis: string;
  impacts: string[];
  risk: "risk-on" | "risk-off" | "mixed";
};

function matchScore(text: string, cues: { pattern: RegExp; score: number; note: string }[]): { score: number; notes: string[] } {
  let score = 0;
  const notes: string[] = [];
  for (const cue of cues) {
    if (cue.pattern.test(text)) {
      score += cue.score;
      if (cue.note) notes.push(cue.note);
    }
  }
  return { score, notes };
}

export function pairBiasFromScores(scores: Map<string, number>): AffectedPair[] {
  const pairs = new Map<string, FundDirection>();
  const setPair = (symbol: string, bias: FundDirection) => {
    if (!pairs.has(symbol)) pairs.set(symbol, bias);
  };
  const direction = (value: number): FundDirection =>
    value > 0.6 ? "bullish" : value < -0.6 ? "bearish" : "neutral";

  for (const [currency, list] of Object.entries(CURRENCY_PAIRS)) {
    const baseScore = scores.get(currency) ?? 0;
    for (const symbol of list) {
      const base = symbol.slice(0, 3);
      const quote = symbol.slice(3, 6);
      if (base === currency) {
        setPair(symbol, direction(baseScore - (scores.get(quote) ?? 0)));
      } else if (quote === currency) {
        setPair(symbol, direction((scores.get(base) ?? 0) - baseScore));
      }
    }
  }

  const usd = scores.get("USD") ?? 0;
  const gold = scores.get("XAU") ?? 0;
  if (gold !== 0 || usd !== 0) setPair("XAUUSD", direction(gold - usd));
  const oil = scores.get("USOIL") ?? 0;
  if (oil !== 0) setPair("USOIL", direction(oil));
  const btc = scores.get("BTC") ?? 0;
  if (btc !== 0) setPair("BTCUSD", direction(btc - usd));

  return [...pairs.entries()].map(([symbol, bias]) => ({ symbol, bias }));
}

/**
 * Score a headline or a short summary with a keyword model.
 * This is a transparent directional lean, not a price forecast.
 */
export function analyseHeadline(text: string): HeadlineAnalysis {
  const scores = new Map<string, number>();
  const add = (key: string, value: number) => {
    scores.set(key, (scores.get(key) ?? 0) + value);
  };

  const detected = CURRENCY_WORDS.filter((entry) => entry.pattern.test(text)).map((entry) => entry.currency);
  const mentioned = new Set<string>(detected);
  const policy = matchScore(text, POLICY_CUES);
  const data = matchScore(text, DATA_CUES);
  const direction = matchScore(text, DIRECTION_CUES);

  for (const currency of detected) add(currency, policy.score + data.score);

  if (direction.score !== 0) {
    const subject = subjectOf(text);
    if (subject) add(subject, direction.score * 1.2);
  }

  const riskOff = RISK_OFF_CUES.some((pattern) => pattern.test(text));
  const riskOn = !riskOff && RISK_ON_CUES.some((pattern) => pattern.test(text));
  const risk: HeadlineAnalysis["risk"] = riskOff ? "risk-off" : riskOn ? "risk-on" : "mixed";

  if (riskOff) {
    for (const currency of SAFE_HAVENS) add(currency, 0.8);
    for (const currency of RISK_CURRENCIES) add(currency, -0.6);
    add("XAU", 1);
    add("BTC", -0.8);
  } else if (riskOn) {
    for (const currency of SAFE_HAVENS) add(currency, -0.4);
    for (const currency of RISK_CURRENCIES) add(currency, 0.5);
    add("XAU", -0.5);
    add("BTC", 0.7);
  }

  for (const cue of COMMODITY_CUES) {
    if (!cue.pattern.test(text)) continue;
    for (const [key, value] of Object.entries(cue.scores)) {
      add(key, value);
      mentioned.add(key);
    }
  }

  const ranked = [...scores.entries()]
    .filter(([, score]) => Math.abs(score) > 0.4)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));

  // Prefer an asset the headline actually names over an inferred safe haven.
  const main = ranked.find(([key]) => mentioned.has(key)) ?? ranked[0];
  const bias: FundDirection = !main ? "neutral" : main[1] > 0 ? "bullish" : "bearish";
  const pairs = pairBiasFromScores(scores);
  const notes = [...policy.notes, ...data.notes];
  if (riskOff) notes.push("risk-off tone");
  if (riskOn) notes.push("risk-on tone");
  const impact =
    riskOff || riskOn || Math.abs(policy.score) >= 1.5 || Math.abs(data.score) >= 1.2
      ? "high"
      : "medium";

  const asset = main?.[0];
  const analysis = asset
    ? `${asset} leans ${bias} (${notes.length ? notes.join(", ") : "headline tone"}). Keyword bias only; confirm with price structure.`
    : "No clear directional cue in this headline. Treat it as context, not a trade bias.";

  return {
    bias,
    score: main?.[1] ?? 0,
    currencies: ranked.map(([currency, score]) => ({ currency, score: Math.round(score * 10) / 10 })),
    pairs,
    analysis,
    impacts: ranked.map(([key]) => key),
    risk,
  };
}
