import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-DNS-Prefetch-Control", value: "on" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
];

const nextConfig: NextConfig = {
  // Inline the deploy environment into the client bundle at build time.
  // Vercel always sets VERCEL_ENV for the build, but only exposes
  // NEXT_PUBLIC_VERCEL_ENV when "Automatically expose System Environment
  // Variables" is on. Without this, browser Sentry events were tagged
  // "development" in production and the devops hub's production filter
  // dropped them.
  env: {
    NEXT_PUBLIC_VERCEL_ENV: process.env.VERCEL_ENV ?? process.env.NEXT_PUBLIC_VERCEL_ENV ?? "development",
  },
  // Inline above-the-fold critical CSS into the HTML response,
  // defer the rest. Without this, Next ships every page's CSS as
  // a render-blocking <link rel="stylesheet">, which PSI flagged
  // as costing ~580ms on the mobile homepage (two CSS chunks
  // worth 24 KiB blocking initial paint). Uses Critters under the
  // hood — it scans the SSR'd HTML, picks the rules that match,
  // and inlines them. The rest of the stylesheet loads async.
  experimental: {
    optimizeCss: true,
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
      // Pexels CDN — used for blog cover images set by the weekly
      // blog auto-generator (/api/cron/blog-generator). Each new
      // post pulls a fresh Pexels photo per pillar keyword so the
      // /blog index doesn't show the same fallback hero on every
      // row. Free-license photos, no attribution required.
      { protocol: "https", hostname: "images.pexels.com" },
      // Installer logos live in the public installer-logos Supabase
      // Storage bucket (migration 064). Hostname pattern covers any
      // Supabase project ref so this works across local / preview /
      // production without rebuilding the regex.
      {
        protocol: "https",
        hostname: "*.supabase.co",
        pathname: "/storage/v1/object/public/installer-logos/**",
      },
    ],
    // Next 16 tightened the default: without an explicit `qualities`
    // list, the optimiser only accepts q=75 and 400s everything else
    // with INVALID_IMAGE_OPTIMIZE_REQUEST. Blog covers + report
    // imagery use 80; some larger imagery uses 90 for crisper
    // rendering on retina screens. List every value any Image
    // component requests across the codebase — silent 400s otherwise.
    qualities: [60, 70, 75, 80, 85, 90, 100],
  },
  // Nested favicon paths bug: browsers + crawlers occasionally
  // request /favicon.ico (and friends) under whatever URL they're
  // currently on (e.g. /installer/favicon.ico, /r/<token>/favicon.ico).
  // Without these rewrites they 404 — and because the headers rule
  // below applied `immutable, max-age=1yr` to anything matching an
  // asset extension at any depth, the 404 was getting cached for a
  // YEAR. Users who hit it once saw a permanently broken favicon
  // until the browser cache expired.
  //
  // Permanent (301) redirects for common URL guesses. Helps users
  // who type the singular form or a synonym + consolidates SEO
  // weight onto the canonical URL. Order matters — more specific
  // patterns must come first.
  async redirects() {
    return [
      // ── Apex → www, permanent (308) ─────────────────────────────
      //
      // Must be the FIRST rule — host-matched redirects are
      // evaluated in order, and any path-level rule above that
      // matches first on the apex host would short-circuit this.
      //
      // Vercel's default apex→www at the dashboard level is 307
      // Temporary, which search engines treat as "come back later"
      // rather than "consolidate signals to the new URL". That was
      // the root cause of Bing Webmaster Tools flagging
      // "Large number of pages pointing to the same canonical URL"
      // in Oct 2026 — Bing was crawling both propertoasty.com and
      // www.propertoasty.com for every page without consolidating
      // the signals. Forcing 308 here overrides Vercel's default
      // and gives us a proper permanent redirect.
      {
        source: "/:path*",
        has: [{ type: "host", value: "propertoasty.com" }],
        destination: "https://www.propertoasty.com/:path*",
        permanent: true,
      },

      // Singular → plural canonical for the public tool routes.
      // NOTE: do NOT redirect /installer — that's the auth-gated
      // installer portal (real route).
      { source: "/heat-pump", destination: "/heat-pumps", permanent: true },
      { source: "/solar-panel", destination: "/solar-panels", permanent: true },

      // Common "find an installer" synonyms → the combined hub
      { source: "/find-installer", destination: "/installers", permanent: true },
      { source: "/find-an-installer", destination: "/installers", permanent: true },
      { source: "/find-installers", destination: "/installers", permanent: true },

      // Quote / pricing intents → the property check (which is the
      // entry to a quote)
      { source: "/quote", destination: "/check", permanent: true },
      { source: "/get-quote", destination: "/check", permanent: true },
      { source: "/get-a-quote", destination: "/check", permanent: true },
      { source: "/request-a-quote", destination: "/check", permanent: true },

      // Plural variants of the existing singular tool routes
      { source: "/heatpumps", destination: "/heat-pumps", permanent: true },
      { source: "/solars", destination: "/solar-panels", permanent: true },
    ];
  },

  // beforeFiles runs before filesystem routing, so these rewrites
  // resolve BEFORE Next tries to serve the actual file path.
  async rewrites() {
    // IndexNow verifies ownership by fetching https://host/<key>.txt.
    // Serve it from the key endpoint via a rewrite built from the env
    // var (only when set — dev/preview without the key just skips it).
    const indexNowKey = process.env.INDEX_NOW_KEY;
    const indexNowRewrite = indexNowKey
      ? [{ source: `/${indexNowKey}.txt`, destination: "/api/indexnow-key" }]
      : [];
    return {
      beforeFiles: [
        { source: "/:path*/favicon.ico", destination: "/favicon.ico" },
        { source: "/:path*/icon.svg", destination: "/icon.svg" },
        {
          source: "/:path*/apple-touch-icon.png",
          destination: "/apple-touch-icon.png",
        },
        ...indexNowRewrite,
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
      // ── Auth + portal pages: no HTML caching ────────────────────
      //
      // Symptom this fixes: user was on /installer (logged in),
      // pressed back several times, eventually landed on the
      // login form with NO CSS — the page rendered as raw HTML.
      //
      // Root cause: browser back/forward cache (bfcache) + the
      // HTTP cache serve the previous HTML response from memory.
      // After a redeploy, the chunk-hashes referenced by that
      // stale HTML no longer exist — the CSS link 404s, and the
      // page renders unstyled.
      //
      // Fix: tell the browser not to cache HTML responses on
      // routes where the user is authenticated or in the middle
      // of an auth flow. Re-fetching from the server is cheap
      // (these aren't ISR pages anyway) and always returns HTML
      // with the current build's chunk hashes.
      //
      // We only apply this to dynamic surfaces — the homepage,
      // blog, guides, etc. keep their default caching so they
      // stay fast.
      {
        source: "/auth/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, must-revalidate" },
        ],
      },
      {
        source: "/installer/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, must-revalidate" },
        ],
      },
      {
        source: "/admin/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, must-revalidate" },
        ],
      },
      {
        source: "/dashboard/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, must-revalidate" },
        ],
      },
      // Long-cache static assets — root-level files only. The
      // earlier `/(.*)\\.ico` pattern matched at every depth, so a
      // 404 at /installer/favicon.ico was getting the 1-year
      // immutable cache. The `[^/]+` segment caps the match at
      // root-level paths; the rewrites above handle anything at
      // a nested depth by mapping it back to the root file.
      {
        source:
          "/:file([^/]+)\\.(js|css|woff2?|ttf|otf|ico|svg|png|jpg|jpeg|gif|webp)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
    ];
  },
};

// Sentry wraps the build to upload source maps + auto-instrument
// API routes. Skipped silently when SENTRY_AUTH_TOKEN isn't set
// (i.e. local dev / CI without secrets) — withSentryConfig
// degrades to a no-op in that case.
//
// Source-map UPLOAD is gated to production deploys only. On a
// Pro-tier Vercel build the server-side upload + processing of
// ~1200 source-map files dominates wall time (~60s of a ~120s
// build). Preview deploys (every PR branch push) don't benefit
// from symbolicated stack traces — they exist for visual
// verification — so skipping the upload there roughly halves
// the preview build duration without affecting production
// error-monitoring quality.
//
// The Sentry SDK runtime instrumentation still runs on previews;
// errors still report to Sentry. The only thing skipped is the
// build-time UPLOAD of source maps to Sentry's storage.
const isProdDeploy = process.env.VERCEL_ENV === "production";

export default withSentryConfig(nextConfig, {
  // Org + project come from env vars so different deploy
  // environments can point at different Sentry projects.
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  // Suppresses log output when SENTRY_AUTH_TOKEN missing — keeps
  // local builds quiet. Also silent on previews now that we don't
  // upload anything from them.
  silent: !process.env.SENTRY_AUTH_TOKEN || !isProdDeploy,
  // Widen the upload to include every served file (helps with
  // server-side rendered chunks). Only matters when we're actually
  // uploading, so gate on isProdDeploy.
  widenClientFileUpload: isProdDeploy,
  // Tunnel Sentry SDK requests through our own /monitoring path
  // to avoid ad-blockers killing error reports in the browser.
  tunnelRoute: "/monitoring",
  // Webpack-build-time options. Top-level `disableLogger` is
  // deprecated in @sentry/nextjs v10 — moved into the webpack
  // treeshake bag.
  webpack: {
    treeshake: {
      // Tree-shake Sentry SDK debug-logger statements out of the
      // bundle — noisy + we don't need them.
      removeDebugLogging: true,
    },
  },
  // Source map handling — `disable: true` skips the upload
  // entirely. On previews this saves the ~60s upload+processing
  // round-trip. On production we still upload so runtime errors
  // get symbolicated stack traces in Sentry.
  sourcemaps: {
    disable: !isProdDeploy,
  },
});
