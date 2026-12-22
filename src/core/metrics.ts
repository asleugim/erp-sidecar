import { APP_VERSION } from "../version.js";

const HTTP_LATENCY_BUCKETS_MS = [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000] as const;

export class MetricsRegistry {
  private readonly startedAt = Date.now();
  private inFlightRequests = 0;
  private httpStatusCounts = {
    "2xx": 0,
    "3xx": 0,
    "4xx": 0,
    "5xx": 0,
  };
  private httpDurationCount = 0;
  private httpDurationSumMs = 0;
  private httpDurationBuckets = new Array<number>(HTTP_LATENCY_BUCKETS_MS.length).fill(0);

  private counters = {
    proxyRequestsTotal: 0,
    proxyUpstreamCalls: 0,
    proxyCacheHits: 0,
    proxyCacheMisses: 0,
    proxy429Retries: 0,
    proxy401Refreshes: 0,
    proxyErrorsTotal: 0,
    proxyTimeoutsTotal: 0,
    circuitBreakerTrips: 0,
    oauthRefreshesTotal: 0,
    oauthSingleFlightDeduped: 0,
    webhooksReceived: 0,
    webhooksRejectedSignature: 0,
    webhooksDeduplicated: 0,
    webhooksFanoutSucceeded: 0,
    webhooksFanoutFailed: 0,
    syncRunsTotal: 0,
    syncItemsUpserted: 0,
  };

  inc(metric: keyof MetricsRegistry["counters"], amount = 1): void {
    this.counters[metric] += amount;
  }

  incInFlight(): void {
    this.inFlightRequests += 1;
  }

  decInFlight(): void {
    this.inFlightRequests = Math.max(0, this.inFlightRequests - 1);
  }

  getInFlight(): number {
    return this.inFlightRequests;
  }

  recordHttpRequest(status: number, durationMs: number): void {
    const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
    if (status >= 200 && status < 300) {
      this.httpStatusCounts["2xx"] += 1;
    } else if (status >= 300 && status < 400) {
      this.httpStatusCounts["3xx"] += 1;
    } else if (status >= 400 && status < 500) {
      this.httpStatusCounts["4xx"] += 1;
    } else if (status >= 500) {
      this.httpStatusCounts["5xx"] += 1;
    }

    this.httpDurationCount += 1;
    this.httpDurationSumMs += safeDuration;

    for (let i = 0; i < HTTP_LATENCY_BUCKETS_MS.length; i += 1) {
      const bound = HTTP_LATENCY_BUCKETS_MS[i]!;
      if (safeDuration <= bound) {
        this.httpDurationBuckets[i] = (this.httpDurationBuckets[i] ?? 0) + 1;
      }
    }
  }

  snapshot(extra: Record<string, unknown> = {}): Record<string, unknown> {
    const totalCacheChecks =
      this.counters.proxyCacheHits + this.counters.proxyCacheMisses;
    const cacheHitRate =
      totalCacheChecks > 0
        ? Number((this.counters.proxyCacheHits / totalCacheChecks).toFixed(4))
        : 0;
    const avgDurationMs =
      this.httpDurationCount > 0
        ? Number((this.httpDurationSumMs / this.httpDurationCount).toFixed(2))
        : 0;

    return {
      version: APP_VERSION,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      inFlightRequests: this.inFlightRequests,
      cacheHitRate,
      http: {
        total: this.httpDurationCount,
        status2xx: this.httpStatusCounts["2xx"],
        status3xx: this.httpStatusCounts["3xx"],
        status4xx: this.httpStatusCounts["4xx"],
        status5xx: this.httpStatusCounts["5xx"],
        avgDurationMs,
      },
      counters: { ...this.counters },
      ...extra,
    };
  }

  toPrometheus(): string {
    const rssBytes = process.memoryUsage().rss;
    const lines: string[] = [
      "# HELP erp_sidecar_build_info Build version metadata for ERP Sidecar",
      "# TYPE erp_sidecar_build_info gauge",
      `erp_sidecar_build_info{version="${APP_VERSION}"} 1`,
      "# HELP erp_sidecar_uptime_seconds Process uptime in seconds",
      "# TYPE erp_sidecar_uptime_seconds gauge",
      `erp_sidecar_uptime_seconds ${Math.floor((Date.now() - this.startedAt) / 1000)}`,
      "# HELP erp_sidecar_http_in_flight_requests Current number of in-flight HTTP requests",
      "# TYPE erp_sidecar_http_in_flight_requests gauge",
      `erp_sidecar_http_in_flight_requests ${this.inFlightRequests}`,
      "# HELP erp_sidecar_process_resident_memory_bytes Resident set size memory in bytes",
      "# TYPE erp_sidecar_process_resident_memory_bytes gauge",
      `erp_sidecar_process_resident_memory_bytes ${rssBytes}`,
      "# HELP erp_sidecar_http_requests_total Total HTTP requests handled by status class",
      "# TYPE erp_sidecar_http_requests_total counter",
      `erp_sidecar_http_requests_total{status_class="2xx"} ${this.httpStatusCounts["2xx"]}`,
      `erp_sidecar_http_requests_total{status_class="3xx"} ${this.httpStatusCounts["3xx"]}`,
      `erp_sidecar_http_requests_total{status_class="4xx"} ${this.httpStatusCounts["4xx"]}`,
      `erp_sidecar_http_requests_total{status_class="5xx"} ${this.httpStatusCounts["5xx"]}`,
      "# HELP erp_sidecar_http_request_duration_ms HTTP request latency distribution in milliseconds",
      "# TYPE erp_sidecar_http_request_duration_ms histogram",
    ];

    for (let i = 0; i < HTTP_LATENCY_BUCKETS_MS.length; i += 1) {
      const bound = HTTP_LATENCY_BUCKETS_MS[i]!;
      const count = this.httpDurationBuckets[i] ?? 0;
      lines.push(`erp_sidecar_http_request_duration_ms_bucket{le="${bound}"} ${count}`);
    }
    lines.push(
      `erp_sidecar_http_request_duration_ms_bucket{le="+Inf"} ${this.httpDurationCount}`
    );
    lines.push(
      `erp_sidecar_http_request_duration_ms_sum ${Number(this.httpDurationSumMs.toFixed(2))}`
    );
    lines.push(`erp_sidecar_http_request_duration_ms_count ${this.httpDurationCount}`);

    for (const [key, value] of Object.entries(this.counters)) {
      const snake = key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
      lines.push(`# TYPE erp_sidecar_${snake} counter`);
      lines.push(`erp_sidecar_${snake} ${value}`);
    }

    return `${lines.join("\n")}\n`;
  }
}
