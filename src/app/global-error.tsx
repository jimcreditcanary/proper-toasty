"use client";

// Root error boundary. Unlike error.tsx (which sits inside the root layout),
// this catches errors thrown by the root layout itself, so it has to render
// its own <html> and <body>. Next.js reports these errors to Sentry through
// onRequestError / the browser SDK, but a render error that reaches this
// boundary bypasses React's normal reporting path, so capture it explicitly.

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";

interface GlobalErrorProps {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}

export default function GlobalError({ error, unstable_retry }: GlobalErrorProps) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en-GB">
      <body style={{ fontFamily: "system-ui, sans-serif", background: "#fbf7f0", margin: 0 }}>
        <main
          style={{
            minHeight: "100vh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
          }}
        >
          <div
            style={{
              maxWidth: 440,
              width: "100%",
              background: "#fff",
              borderRadius: 16,
              border: "1px solid #e5e2db",
              padding: 32,
              textAlign: "center",
            }}
          >
            <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>Something went wrong</h1>
            <p style={{ color: "#475569", fontSize: 14, lineHeight: 1.6, margin: 0 }}>
              We hit an unexpected error loading the page. Our team has been notified.
            </p>
            {error.digest && (
              <p style={{ marginTop: 12, fontSize: 10, color: "#94a3b8", fontFamily: "monospace" }}>
                Reference: {error.digest}
              </p>
            )}
            <div style={{ marginTop: 24, display: "flex", gap: 8, justifyContent: "center" }}>
              <button
                type="button"
                onClick={() => unstable_retry()}
                style={{
                  borderRadius: 999,
                  border: "none",
                  background: "#e2714b",
                  color: "#fff",
                  fontSize: 14,
                  fontWeight: 500,
                  height: 40,
                  padding: "0 20px",
                  cursor: "pointer",
                }}
              >
                Try again
              </button>
              {/* Plain anchor on purpose: the root layout just failed, so a full
                  page load is safer than a client-side navigation. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a
                href="/"
                style={{
                  borderRadius: 999,
                  border: "1px solid #e5e2db",
                  background: "#fff",
                  color: "#334155",
                  fontSize: 14,
                  fontWeight: 500,
                  height: 40,
                  lineHeight: "40px",
                  padding: "0 20px",
                  textDecoration: "none",
                }}
              >
                Go home
              </a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
