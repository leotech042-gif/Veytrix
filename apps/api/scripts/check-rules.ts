/**
 * Focused check of the new rule tools on synthetic candles.
 * Run: corepack pnpm exec tsx scripts/check-rules.ts
 */
import { TechnicalSignalProvider } from "../src/signals/technical-signal.provider";

const provider = new TechnicalSignalProvider({} as never);
const anyProvider = provider as unknown as Record<string, (...args: unknown[]) => unknown>;

function series(points: number[], step = 0.0001): { time: string; open: number; high: number; low: number; close: number; volume: number }[] {
  const out = [];
  let prev = points[0];
  let i = 0;
  for (const target of points) {
    const steps = 6;
    for (let s = 1; s <= steps; s++) {
      const close = prev + ((target - prev) * s) / steps;
      out.push({
        time: new Date(Date.UTC(2026, 0, 1, 0, i++)).toISOString(),
        open: close - step / 2,
        high: close + step,
        low: close - step,
        close,
        volume: 1000 + (i % 7) * 50,
      });
    }
    prev = target;
  }
  return out;
}

const candles = series([1.1, 1.2, 1.0, 1.4, 0.95, 1.3]);

const qm = anyProvider.findQmLevel(candles, "bullish") as { level: number; stop: number } | null;
console.log("QM:", qm, "expected level near 1.0, stop near 0.95");

const vp = anyProvider.volumeProfile(candles) as { poc: number; vah: number; val: number } | null;
console.log("VP:", vp, "expected inside 0.95..1.4");

const pools = anyProvider.liquidityPools(candles, "bullish") as { level: number; touches: number }[];
console.log("Pools:", pools);

const breakers = anyProvider.findBreakerBlocks(candles, "bullish") as unknown[];
console.log("Breakers:", breakers.length);

const ok =
  qm !== null &&
  Math.abs(qm.level - 1.0) < 0.02 &&
  qm.stop < qm.level &&
  vp !== null &&
  vp.val >= 0.94 &&
  vp.vah <= 1.41 &&
  vp.poc >= vp.val &&
  vp.poc <= vp.vah;
console.log(ok ? "RULES OK" : "RULES FAILED");
process.exit(ok ? 0 : 1);
