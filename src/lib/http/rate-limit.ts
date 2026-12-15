// Per-isolate fixed window for public routes that call paid APIs.
//
// This does not coordinate across Vercel instances, and a cold start
// resets the counters. It stops a tight loop on one warm isolate.
// A shared store (Upstash, Vercel KV, or a firewall rule) is still
// required before these caps can be treated as a real spend limit.
//
// Limits are deliberately high relative to one homeowner check.
// google-refresh fires once per stale installer card on a directory
// page, so its cap is higher than the Claude routes.

import { NextResponse } from "next/server";

export const RATE_WINDOW_MS = 10 * 60 * 1000;

export const PAID_ROUTE_LIMITS = {
  claude: 20,
  solar: 30,
  address: 40,
  imagery: 120,
  googleRefresh: 200,
  checkatrade: 30,
  floorplanImage: 120,
} as const;

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

export function resetRateLimits(): void {
  buckets.clear();
}

export function clientIp(req: Request): string | null {
  // Vercel sets x-vercel-forwarded-for. Fall back to the headers the
  // platform also sends. The first hop is the client.
  const raw =
    req.headers.get("x-vercel-forwarded-for") ??
    req.headers.get("x-real-ip") ??
    req.headers.get("x-forwarded-for");
  if (!raw) return null;
  const first = raw.split(",")[0]?.trim() ?? "";
  if (!first || first.length > 64) return null;
  return first;
}

export function takeRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  if (buckets.size > MAX_BUCKETS) {
    for (const [bucketKey, bucket] of buckets) {
      if (now >= bucket.resetAt) buckets.delete(bucketKey);
    }
  }

  const existing = buckets.get(key);
  if (!existing || now >= existing.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true };
  }
  if (existing.count >= limit) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  existing.count += 1;
  return { allowed: true };
}

export function enforceRateLimit(
  req: Request,
  bucket: string,
  limit: number,
  windowMs = RATE_WINDOW_MS,
): NextResponse | null {
  // Requests with no platform IP share one bucket so a header-less
  // flood is still capped. On Vercel the header is always set.
  const ip = clientIp(req) ?? "unknown";
  const result = takeRateLimit(`${bucket}:${ip}`, limit, windowMs);
  if (result.allowed) return null;
  return NextResponse.json(
    { error: "Too many requests" },
    {
      status: 429,
      headers: {
        "Retry-After": String(result.retryAfterSec),
        "Cache-Control": "no-store",
      },
    },
  );
}
