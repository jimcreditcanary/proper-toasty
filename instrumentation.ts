// Next.js server instrumentation (project root, next to sentry.*.config.ts).
// Without this file the server and edge Sentry configs are never loaded:
// @sentry/nextjs stopped auto-injecting them in v8, and Next only runs
// `register` from here. `onRequestError` receives the errors Next catches
// itself (server components, route handlers, server actions, middleware).
import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export const onRequestError = Sentry.captureRequestError;
