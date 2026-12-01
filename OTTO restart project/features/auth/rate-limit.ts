import type { NextRequest } from "next/server";

export interface RateLimitCheck {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface LoginRateLimiterOptions {
  windowMs?: number;
  maxUserAttempts?: number;
  maxIpAttempts?: number;
  maxKeys?: number;
}

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_USER_ATTEMPTS = 10;
const DEFAULT_MAX_IP_ATTEMPTS = 30;
const DEFAULT_MAX_KEYS = 5000;

export function extractClientIp(request: Pick<NextRequest, "headers">): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) return first.slice(0, 128);
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 128);
  return "unknown";
}

export class LoginRateLimiter {
  private readonly windowMs: number;
  private readonly maxUserAttempts: number;
  private readonly maxIpAttempts: number;
  private readonly maxKeys: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: LoginRateLimiterOptions = {}) {
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxUserAttempts = options.maxUserAttempts ?? DEFAULT_MAX_USER_ATTEMPTS;
    this.maxIpAttempts = options.maxIpAttempts ?? DEFAULT_MAX_IP_ATTEMPTS;
    this.maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  }

  private userKey(ip: string, username: string): string {
    return `u:${ip}:${username.trim().toLowerCase().slice(0, 128)}`;
  }

  private ipKey(ip: string): string {
    return `ip:${ip}`;
  }

  private pruneBucket(key: string, now: number): number[] {
    const cutoff = now - this.windowMs;
    const entries = this.buckets.get(key);
    if (!entries) return [];
    const active = entries.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
    } else if (active.length !== entries.length) {
      this.buckets.set(key, active);
    }
    return active;
  }

  private enforceCapacity(now: number): void {
    if (this.buckets.size < this.maxKeys) return;
    const cutoff = now - this.windowMs;
    for (const [key, entries] of this.buckets.entries()) {
      const active = entries.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, active);
      }
      if (this.buckets.size < this.maxKeys) return;
    }
    // Still at capacity: evict oldest inserted key (Map preserves insertion order)
    while (this.buckets.size >= this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }

  check(ip: string, username: string, now = Date.now()): RateLimitCheck {
    const userHits = this.pruneBucket(this.userKey(ip, username), now);
    const ipHits = this.pruneBucket(this.ipKey(ip), now);

    let retryMs = 0;
    if (userHits.length >= this.maxUserAttempts) {
      retryMs = Math.max(retryMs, userHits[0] + this.windowMs - now);
    }
    if (ipHits.length >= this.maxIpAttempts) {
      retryMs = Math.max(retryMs, ipHits[0] + this.windowMs - now);
    }

    if (retryMs > 0) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)) };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordFailure(ip: string, username: string, now = Date.now()): void {
    this.enforceCapacity(now);
    const uKey = this.userKey(ip, username);
    const iKey = this.ipKey(ip);
    const uHits = this.pruneBucket(uKey, now);
    uHits.push(now);
    this.buckets.set(uKey, uHits);

    const iHits = this.pruneBucket(iKey, now);
    iHits.push(now);
    this.buckets.set(iKey, iHits);
  }

  reset(ip: string, username: string): void {
    this.buckets.delete(this.userKey(ip, username));
  }

  size(): number {
    return this.buckets.size;
  }
}

export const loginRateLimiter = new LoginRateLimiter();
