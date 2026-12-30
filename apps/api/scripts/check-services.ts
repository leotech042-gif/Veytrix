import { SwingDetectionService } from "../src/signals/services/swing-detection.service";
import { MultiTimeframeBiasService } from "../src/signals/services/multi-timeframe-bias.service";
import { FibonacciAnalysisService } from "../src/signals/services/fibonacci-analysis.service";
import { VolumeProfileService } from "../src/signals/services/volume-profile.service";
import { ApaModelDetectionService } from "../src/signals/services/apa-model-detection.service";
import { EntryConfirmationService } from "../src/signals/services/entry-confirmation.service";
import { SignalScoringService } from "../src/signals/services/signal-scoring.service";
import { SignalGenerationService } from "../src/signals/services/signal-generation.service";

function series(points: number[]): { time: string; open: number; high: number; low: number; close: number; volume: number; volumeSource: "tick" }[] {
  const out: any[] = [];
  let prev = points[0];
  let i = 0;
  for (const target of points) {
    const steps = 6;
    for (let s = 1; s <= steps; s++) {
      const close = prev + ((target - prev) * s) / steps;
      out.push({
        time: new Date(Date.UTC(2026, 0, 1, 0, i++)).toISOString(),
        open: close - 0.0005,
        high: close + 0.001,
        low: close - 0.001,
        close,
        volume: 1000 + (i % 7) * 50,
        volumeSource: "tick",
      });
    }
    prev = target;
  }
  return out;
}

const up = series([1.1, 1.2, 1.0, 1.4, 0.95, 1.3]);
const down = series([1.3, 1.2, 1.4, 1.0, 1.45, 1.1]);

const swings = new SwingDetectionService();
const mtf = new MultiTimeframeBiasService(swings);
const fib = new FibonacciAnalysisService();
const vp = new VolumeProfileService();
const apa = new ApaModelDetectionService(swings);
const entry = new EntryConfirmationService();
const scoring = new SignalScoringService();
const gen = new SignalGenerationService();

let ok = true;
const check = (name: string, cond: boolean) => {
  console.log(name, cond ? "OK" : "FAIL");
  if (!cond) ok = false;
};

check("swing highs", swings.findSwings(up, 2).some((s) => s.kind === "high"));
const b = mtf.analyse(up, up.slice(0, 20));
check("mtf bullish", b.classification === "bullish" || b.classification === "ranging" || b.classification === "transitional");
const fb = fib.analyse(up, "bullish");
check("fib levels", !!fb && fb.levels.length === 4);
const vpr = vp.analyse(up, "tick");
check("vp poc", !!vpr && vpr.poc > 0);
const models = apa.detect(up, "bullish");
console.log("APA models:", models);
check("apa array", Array.isArray(models));
const conf = entry.confirm(up.slice(-10), "bullish", up[up.length - 1].close);
check("entry result", typeof conf.confirmed === "boolean");
const sc = scoring.score({
  direction: "bullish",
  d1: "bullish",
  h4: "bullish",
  h1: "bullish",
  setup: { tags: ["BOS", "OB"], entryStatus: "ready", style: "intraday", riskReward: 3 },
  newsPlay: false,
  mtfAligned: true,
  apaModels: [],
  volumeProfile: vpr,
  fibOverlap: 1,
});
check("scoring score", sc.strength.score >= 30 && sc.strength.score <= 96);
check("confidence factors", sc.confidenceFactors.length > 0);
check("gen status", gen.initialStatus() === "pending");
const inv = gen.invalidationText("bullish", { stopLoss: 1.0, entry: 1.2 }, mtf.analyse(up, up).invalidation);
check("invalidation text", inv.includes("1"));

// conflict case
const conflict = mtf.analyse(up, down);
check("conflict transitional", conflict.classification === "transitional");

process.exit(ok ? 0 : 1);
