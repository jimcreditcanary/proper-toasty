// Next.js client instrumentation (project root). Since Next 15.3 this is the
// only file that runs in the browser before the app hydrates, and it is how
// @sentry/nextjs expects the browser SDK to be initialised. Without it
// sentry.client.config.ts was never imported, so no browser errors were sent.
import * as Sentry from "@sentry/nextjs";

import "./sentry.client.config";

// Lets Sentry start a navigation span when the App Router changes route.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
