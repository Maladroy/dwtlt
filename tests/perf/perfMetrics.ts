import { monitorEventLoopDelay } from 'node:perf_hooks';

export interface LatencySummary {
  count: number;
  minMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function summarizeLatencies(samplesMs: number[]): LatencySummary {
  if (samplesMs.length === 0) {
    return { count: 0, minMs: 0, meanMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) sum += sorted[i];
  const r = (v: number) => Number(v.toFixed(2));
  return {
    count: sorted.length,
    minMs: r(sorted[0]),
    meanMs: r(sum / sorted.length),
    p50Ms: r(percentile(sorted, 50)),
    p95Ms: r(percentile(sorted, 95)),
    p99Ms: r(percentile(sorted, 99)),
    maxMs: r(sorted[sorted.length - 1]),
  };
}

export interface EventLoopLagSummary {
  minMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

export function startEventLoopMonitor() {
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  return {
    stop(): EventLoopLagSummary {
      h.disable();
      const nsToMs = (ns: number) => Number(Math.max(0, ns / 1e6).toFixed(2));
      return {
        minMs: nsToMs(h.min),
        meanMs: nsToMs(h.mean),
        p50Ms: nsToMs(h.percentile(50)),
        p95Ms: nsToMs(h.percentile(95)),
        p99Ms: nsToMs(h.percentile(99)),
        maxMs: nsToMs(h.max),
      };
    },
  };
}

export interface MemorySnapshotMB {
  rssMB: number;
  heapUsedMB: number;
  heapTotalMB: number;
}

export function readMemoryMB(): MemorySnapshotMB {
  const m = process.memoryUsage();
  const toMB = (bytes: number) => Number((bytes / (1024 * 1024)).toFixed(2));
  return {
    rssMB: toMB(m.rss),
    heapUsedMB: toMB(m.heapUsed),
    heapTotalMB: toMB(m.heapTotal),
  };
}
