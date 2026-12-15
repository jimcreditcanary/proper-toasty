import { afterEach, describe, expect, it } from "vitest";
import { clientIp, resetRateLimits, takeRateLimit } from "../rate-limit";

afterEach(() => {
  resetRateLimits();
});

describe("takeRateLimit", () => {
  it("allows up to the limit inside the window and then blocks", () => {
    const first = takeRateLimit("bill:1.2.3.4", 2, 10_000, 1_000);
    const second = takeRateLimit("bill:1.2.3.4", 2, 10_000, 1_500);
    const third = takeRateLimit("bill:1.2.3.4", 2, 10_000, 2_000);
    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(third).toEqual({ allowed: false, retryAfterSec: 9 });
  });

  it("resets after the window", () => {
    takeRateLimit("solar:1.2.3.4", 1, 1_000, 0);
    const blocked = takeRateLimit("solar:1.2.3.4", 1, 1_000, 500);
    const again = takeRateLimit("solar:1.2.3.4", 1, 1_000, 1_000);
    expect(blocked.allowed).toBe(false);
    expect(again.allowed).toBe(true);
  });

  it("keeps buckets separate", () => {
    takeRateLimit("a:1", 1, 10_000, 0);
    expect(takeRateLimit("b:1", 1, 10_000, 0).allowed).toBe(true);
  });
});

describe("clientIp", () => {
  it("prefers the Vercel header and takes the first hop", () => {
    const req = new Request("https://example.test", {
      headers: {
        "x-vercel-forwarded-for": "203.0.113.5, 10.0.0.1",
        "x-real-ip": "198.51.100.9",
      },
    });
    expect(clientIp(req)).toBe("203.0.113.5");
  });

  it("returns null when no platform header is present", () => {
    expect(clientIp(new Request("https://example.test"))).toBeNull();
  });
});
