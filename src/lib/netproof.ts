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
/** Browsers cap the resource-timing buffer (Chrome: 250 entries); once full,
 * new entries are silently dropped and the proof undercounts. Raise the cap
 * at startup so a long session keeps observing every request. */
const BUFFER_SIZE = 1000;
const records: NetworkRequest[] = [];
const seen = new Set<string>();
const listeners = new Set<() => void>();
let observer: PerformanceObserver | null = null;
let jobStart = 0;
/**
 * Counters are authoritative; `records` is a bounded display buffer. A job
 * that triggers more than MAX_REQUESTS requests must still report correct
 * totals instead of silently showing the cap.
 */
let totalCount = 0;
let sinceJobCount = 0;
let externalSinceJobCount = 0;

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
    const sameOrigin = parsed.origin === origin;
    totalCount += 1;
    if (entry.startTime >= jobStart) {
      sinceJobCount += 1;
      if (!sameOrigin) externalSinceJobCount += 1;
    }
    records.push({
      url: entry.name,
      origin: parsed.origin,
      sameOrigin,
      startTime: entry.startTime,
    });
    if (records.length > MAX_REQUESTS) {
      // Keep `seen` bounded: drop the dedupe keys of evicted records so the
      // set can never grow without limit over a long session.
      const evicted = records.splice(0, records.length - MAX_REQUESTS);
      for (const record of evicted) seen.delete(`${record.url}:${record.startTime}`);
    }
  }
  notify();
}

/** Starts passive observation. No request is made by this module. */
export function startNetworkProof(): void {
  if (observer || typeof PerformanceObserver === "undefined") return;
  try {
    if (typeof performance.setResourceTimingBufferSize === "function") {
      performance.setResourceTimingBufferSize(BUFFER_SIZE);
    }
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
  sinceJobCount = 0;
  externalSinceJobCount = 0;
  notify();
}

export function getNetworkProof(): NetworkProofSnapshot {
  return {
    total: totalCount,
    sinceJob: sinceJobCount,
    externalSinceJob: externalSinceJobCount,
    requests: records.slice(-30).reverse(),
  };
}

export function subscribeNetworkProof(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
