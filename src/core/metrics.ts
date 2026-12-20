export class MetricsRegistry {
  private readonly startedAt = Date.now();
  private counters = {
    proxyRequestsTotal: 0,
    proxyUpstreamCalls: 0,
    proxyCacheHits: 0,
    proxyCacheMisses: 0,
    proxy429Retries: 0,
    proxy401Refreshes: 0,
    proxyErrorsTotal: 0,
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

  snapshot(extra: Record<string, unknown> = {}): Record<string, unknown> {
    const totalCacheChecks =
      this.counters.proxyCacheHits + this.counters.proxyCacheMisses;
    const cacheHitRate =
      totalCacheChecks > 0
        ? Number((this.counters.proxyCacheHits / totalCacheChecks).toFixed(4))
        : 0;

    return {
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      cacheHitRate,
      counters: { ...this.counters },
      ...extra,
    };
  }

  toPrometheus(): string {
    const lines: string[] = [
      "# HELP erp_sidecar_uptime_seconds Process uptime in seconds",
      "# TYPE erp_sidecar_uptime_seconds gauge",
      `erp_sidecar_uptime_seconds ${Math.floor((Date.now() - this.startedAt) / 1000)}`,
    ];

    for (const [key, value] of Object.entries(this.counters)) {
      const snake = key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
      lines.push(`# TYPE erp_sidecar_${snake} counter`);
      lines.push(`erp_sidecar_${snake} ${value}`);
    }

    return `${lines.join("\n")}\n`;
  }
}
