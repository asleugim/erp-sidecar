import { getBrasiliaDateIso } from "../providers/conta-azul-v2.js";
import type { StorageAdapter } from "../storage/types.js";
import type { MetricsRegistry } from "./metrics.js";

export class QuotaExceededError extends Error {
  readonly status = 429;
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = "QuotaExceededError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class CircuitBreakerOpenError extends Error {
  readonly status = 503;
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = "CircuitBreakerOpenError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface TenantQueueState {
  nextAvailableAt: number;
  queueDepth: number;
  tail: Promise<void>;
  errorTimestamps: number[];
  circuitOpenUntil: number;
  authTimestamps: number[];
  minuteTimestamps: number[];
}

export interface RateLimiterOptions {
  rps: number;
  dailyLimit: number;
  authPerMinLimit: number;
  circuitBreakerErrorThreshold: number;
  circuitBreakerWindowMs: number;
  circuitBreakerCooldownMs: number;
  perMinuteLimit?: number;
}

/**
 * Per-tenant pacing queue + daily quota + OAuth endpoint guard + anti-ban circuit breaker.
 *
 * Bling API v3 enforces account-wide limits:
 * - 3 requests/second and 120,000 requests/day per account
 * - 10-minute IP ban at 300 errors/10s or 600 requests/10s
 * - 60-minute IP ban at >20 requests/60s on /oauth/token
 */
export class TenantRateLimiter {
  private readonly tenants = new Map<string, TenantQueueState>();
  private readonly minIntervalMs: number;

  constructor(
    private readonly options: RateLimiterOptions,
    private readonly store: StorageAdapter,
    private readonly metrics: MetricsRegistry
  ) {
    this.minIntervalMs = Math.ceil(1000 / options.rps);
  }

  private getState(tenantId: string): TenantQueueState {
    let state = this.tenants.get(tenantId);
    if (!state) {
      state = {
        nextAvailableAt: 0,
        queueDepth: 0,
        tail: Promise.resolve(),
        errorTimestamps: [],
        circuitOpenUntil: 0,
        authTimestamps: [],
        minuteTimestamps: [],
      };
      this.tenants.set(tenantId, state);
    }
    return state;
  }

  /**
   * Returns the daily quota date key (`YYYY-MM-DD`) in America/Sao_Paulo (UTC-3),
   * matching Bling API v3's 00:00 BRT daily quota reset window.
   */
  todayKey(nowMs: number = Date.now()): string {
    return getBrasiliaDateIso(nowMs);
  }

  /**
   * Acquires a paced slot in the tenant's FIFO queue before calling Bling API v3.
   * Returns how many milliseconds the request waited in queue.
   */
  async acquireApiSlot(tenantId: string): Promise<{ waitMs: number; dailyUsed: number }> {
    const state = this.getState(tenantId);
    const now = Date.now();

    if (state.circuitOpenUntil > now) {
      const retryAfter = Math.max(1, Math.ceil((state.circuitOpenUntil - now) / 1000));
      throw new CircuitBreakerOpenError(
        `Anti-ban circuit breaker open for tenant "${tenantId}". Cooling down for ${retryAfter}s to avoid upstream IP block.`,
        retryAfter
      );
    }

    const dateKey = this.todayKey();
    const currentDaily = await this.store.getDailyQuota(tenantId, dateKey);
    if (currentDaily >= this.options.dailyLimit) {
      throw new QuotaExceededError(
        `Daily API quota (${this.options.dailyLimit}) reached for tenant "${tenantId}".`,
        3600
      );
    }

    const enqueuedAt = Date.now();
    state.queueDepth += 1;

    const releasePromise = state.tail.then(async () => {
      try {
        const slotNow = Date.now();
        if (state.circuitOpenUntil > slotNow) {
          const retryAfter = Math.max(
            1,
            Math.ceil((state.circuitOpenUntil - slotNow) / 1000)
          );
          throw new CircuitBreakerOpenError(
            `Anti-ban circuit breaker tripped while queued for tenant "${tenantId}".`,
            retryAfter
          );
        }

        const waitUntil = Math.max(slotNow, state.nextAvailableAt);
        const sleepMs = waitUntil - slotNow;
        if (sleepMs > 0) {
          await sleep(sleepMs);
        }

        // Enforce optional per-minute sliding window ceiling (e.g. Conta Azul 600 req/min)
        if (this.options.perMinuteLimit && this.options.perMinuteLimit > 0) {
          const checkNow = Date.now();
          const minCutoff = checkNow - 60_000;
          state.minuteTimestamps = state.minuteTimestamps.filter((ts) => ts > minCutoff);
          if (state.minuteTimestamps.length >= this.options.perMinuteLimit) {
            const oldest = state.minuteTimestamps[0] ?? checkNow;
            const minWaitMs = Math.max(50, oldest + 60_000 - checkNow);
            if (minWaitMs <= 10_000) {
              await sleep(minWaitMs);
            } else {
              throw new QuotaExceededError(
                `Per-minute API ceiling (${this.options.perMinuteLimit}/min) reached for tenant "${tenantId}".`,
                Math.ceil(minWaitMs / 1000)
              );
            }
          }
          state.minuteTimestamps.push(Date.now());
        }

        state.nextAvailableAt = Date.now() + this.minIntervalMs;
      } finally {
        state.queueDepth = Math.max(0, state.queueDepth - 1);
      }
    });

    // Ensure future callers continue even if one slot threw
    state.tail = releasePromise.catch(() => {});
    await releasePromise;

    const dailyUsed = await this.store.incrementDailyQuota(tenantId, dateKey);
    return {
      waitMs: Math.max(0, Date.now() - enqueuedAt),
      dailyUsed,
    };
  }

  /**
   * Protects /oauth/token from ever hitting Bling's 20 req/60s 1-hour IP ban.
   */
  acquireAuthSlot(tenantId: string): void {
    const state = this.getState(tenantId);
    const now = Date.now();
    const cutoff = now - 60_000;
    state.authTimestamps = state.authTimestamps.filter((ts) => ts > cutoff);

    if (state.authTimestamps.length >= this.options.authPerMinLimit) {
      const oldest = state.authTimestamps[0] ?? now;
      const retryAfter = Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000));
      throw new QuotaExceededError(
        `OAuth token refresh guard triggered for tenant "${tenantId}" (${this.options.authPerMinLimit}/min limit to prevent 1h IP block).`,
        retryAfter
      );
    }

    state.authTimestamps.push(now);
  }

  /**
   * Proactively paces the next request slot when an upstream API (such as Olist v3)
   * signals `X-RateLimit-Remaining: 0` alongside `X-RateLimit-Reset` seconds.
   */
  recordUpstreamRateLimitHeaders(
    tenantId: string,
    remainingHeader: string | undefined,
    resetHeader: string | undefined,
    maxPauseSec = 10
  ): void {
    if (remainingHeader === undefined) return;
    const remaining = Number(remainingHeader);
    if (!Number.isFinite(remaining) || remaining > 0) return;

    const resetSec = Number(resetHeader ?? 1);
    const boundedSec =
      Number.isFinite(resetSec) && resetSec > 0 ? Math.min(resetSec, maxPauseSec) : 1;
    const state = this.getState(tenantId);
    const pauseUntil = Date.now() + boundedSec * 1000;
    if (pauseUntil > state.nextAvailableAt) {
      state.nextAvailableAt = pauseUntil;
    }
  }

  /**
   * Records upstream error statuses (4xx/5xx) to trip the anti-ban circuit breaker
   * long before reaching Bling's 300 errors/10s IP ban threshold.
   */
  recordUpstreamError(tenantId: string): void {
    const state = this.getState(tenantId);
    const now = Date.now();
    const cutoff = now - this.options.circuitBreakerWindowMs;
    state.errorTimestamps = state.errorTimestamps.filter((ts) => ts > cutoff);
    state.errorTimestamps.push(now);

    if (
      state.errorTimestamps.length >= this.options.circuitBreakerErrorThreshold &&
      state.circuitOpenUntil <= now
    ) {
      state.circuitOpenUntil = now + this.options.circuitBreakerCooldownMs;
      this.metrics.inc("circuitBreakerTrips");
    }
  }

  async getTenantStats(tenantId: string): Promise<{
    queueDepth: number;
    dailyUsed: number;
    dailyLimit: number;
    rpsLimit: number;
    perMinuteLimit: number;
    circuitOpen: boolean;
    recentErrorsInWindow: number;
  }> {
    const state = this.getState(tenantId);
    const now = Date.now();
    const cutoff = now - this.options.circuitBreakerWindowMs;
    const recentErrors = state.errorTimestamps.filter((ts) => ts > cutoff).length;

    return {
      queueDepth: state.queueDepth,
      dailyUsed: await this.store.getDailyQuota(tenantId, this.todayKey()),
      dailyLimit: this.options.dailyLimit,
      rpsLimit: this.options.rps,
      perMinuteLimit: this.options.perMinuteLimit ?? 0,
      circuitOpen: state.circuitOpenUntil > now,
      recentErrorsInWindow: recentErrors,
    };
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
