// Statistics and ordering helpers of the measurements (kept free of side effects so they can be tested).

/** Deterministic shuffle (mulberry32), so a run can be repeated with the same order. */
export function shuffled(items, s) {
  let a = s >>> 0;
  const random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Statistics over the successful values; failures (null) count into the failure rate. */
export function statistics(values) {
  const ok = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  const n = ok.length;
  const failures = values.length - n;
  if (n === 0) return { n: 0, attempts: values.length, failures, failureRate: values.length ? 1 : null };
  const rank = (p) => ok[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))];
  const mean = ok.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(ok.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
  return {
    n, attempts: values.length, failures, failureRate: +(failures / values.length).toFixed(3),
    median: n % 2 ? ok[(n - 1) / 2] : Math.round((ok[n / 2 - 1] + ok[n / 2]) / 2), mean: Math.round(mean), p95: rank(0.95), p99: rank(0.99), sd: sd === null ? null : Math.round(sd), min: ok[0], max: ok[n - 1],
  };
}
