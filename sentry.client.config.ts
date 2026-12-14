// Sentry browser-side config. Imported by instrumentation-client.ts, the
// Next.js client entry point. No-op when NEXT_PUBLIC_SENTRY_DSN isn't set so
// dev / preview / test environments don't emit anything.
//
// Free tier limits (5K errors/mo, 10K performance events/mo) easily
// covered by sampleRate 0.1 on the perf side. Errors all reported.

import * as Sentry from "@sentry/nextjs";
import { scrubEvent } from "@/lib/sentry-scrub";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    // NEXT_PUBLIC_VERCEL_ENV is inlined from VERCEL_ENV by next.config.ts
    // (`env`), so this matches the server/edge configs on every deploy.
    environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? "development",
    // 100% of errors. Free tier headroom is plenty.
    sampleRate: 1.0,
    // 10% of transactions for perf monitoring — keeps us well under
    // the free monthly quota even with traffic spikes.
    tracesSampleRate: 0.1,
    // Strip PII from errors before they leave the browser.
    sendDefaultPii: false,
    // Belt and braces: strip emails and phone numbers from messages and drop
    // request data, headers, cookies and any user object.
    beforeSend: (event) => scrubEvent(event),
    // Filter noise: known browser-extension errors, third-party scripts.
    ignoreErrors: [
      // Browser extensions / safari quirks
      /ResizeObserver loop/,
      "Non-Error promise rejection captured",
      // Stripe.js loader sometimes throws a benign abort during
      // hot-reload in dev; production unaffected.
      "Network request failed",
    ],
  });
}
