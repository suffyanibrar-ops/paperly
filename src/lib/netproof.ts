export interface NetworkRequest {
  url: string;
  origin: string;
  sameOrigin: boolean;
  startTime: number;
}

export interface NetworkProofSnapshot {
  /** Requests seen since the app loaded. */
  total: number;
  /** Requests seen since the current/last job started. */
  sinceJob: number;
  /** Non-same-origin requests since the job started — should always be 0. */
  externalSinceJob: number;
  /** Most recent requests, newest last. */
  requests: NetworkRequest[];
}

const MAX_REQUESTS = 200;
const records: NetworkRequest[] = [];
const seen = new Set<string>();
const listeners = new Set<() => void>();
let observer: PerformanceObserver | null = null;
let jobStart = 0;

function notify() {
  for (const listener of listeners) listener();
}

function capture(entries: PerformanceEntryList) {
  const origin = typeof location === "undefined" ? "" : location.origin;
  for (const entry of entries) {
    if (entry.entryType !== "resource") continue;
    const key = `${entry.name}:${entry.startTime}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let parsed: URL;
    try {
      parsed = new URL(entry.name);
    } catch {
      continue;
    }
    records.push({
      url: entry.name,
      origin: parsed.origin,
      sameOrigin: parsed.origin === origin,
      startTime: entry.startTime,
    });
    if (records.length > MAX_REQUESTS) records.splice(0, records.length - MAX_REQUESTS);
  }
  notify();
}

/** Starts passive observation. No request is made by this module. */
export function startNetworkProof(): void {
  if (observer || typeof PerformanceObserver === "undefined") return;
  try {
    observer = new PerformanceObserver((list) => capture(list.getEntries()));
    observer.observe({ type: "resource", buffered: true });
    capture(performance.getEntriesByType("resource"));
  } catch {
    observer = null;
  }
}

/** Marks the boundary used by "requests since job start". */
export function markJobStart(): void {
  jobStart = typeof performance === "undefined" ? 0 : performance.now();
  notify();
}

export function getNetworkProof(): NetworkProofSnapshot {
  const since = records.filter((entry) => entry.startTime >= jobStart);
  return {
    total: records.length,
    sinceJob: since.length,
    externalSinceJob: since.filter((entry) => !entry.sameOrigin).length,
    requests: records.slice(-30).reverse(),
  };
}

export function subscribeNetworkProof(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
