// POST /api/floorplan/extract-metrics
//
// Reads structured data off the labels printed on a floorplan image:
// per-room dimensions, total area (m² + sq ft), floor count.
//
// Fires automatically when the wizard's Step 4 floorplan upload
// succeeds. Failure modes are silent on the wizard — we still let
// the user proceed even if Claude couldn't parse anything; the
// report just won't have the labelled-rooms section populated.
//
// Anonymous wizard sessions are allowed when the upload cookie matches
// the object key. Anyone else needs to own the check or the lead.

import { NextResponse } from "next/server";
import { z } from "zod";
import { denyUnlessFloorplanOwner } from "@/lib/floorplan/image-access";
import { enforceRateLimit, PAID_ROUTE_LIMITS } from "@/lib/http/rate-limit";
import { extractFloorplanMetrics } from "@/lib/services/floorplan-metrics";

export const runtime = "nodejs";
export const maxDuration = 60;

const RequestSchema = z.object({
  objectKey: z.string().min(1).max(500),
});

export async function POST(req: Request) {
  const limited = enforceRateLimit(req, "floorplan-extract", PAID_ROUTE_LIMITS.claude);
  if (limited) return limited;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = RequestSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const denied = await denyUnlessFloorplanOwner(req, parsed.data.objectKey);
  if (denied) return denied;

  const result = await extractFloorplanMetrics(parsed.data.objectKey);

  if (!result.ok || !result.metrics) {
    // Non-fatal — return 200 with ok=false so the wizard knows
    // extraction failed without crashing the upload flow.
    return NextResponse.json({
      ok: false,
      error: result.error ?? "Extraction failed",
      metrics: null,
    });
  }

  return NextResponse.json({
    ok: true,
    metrics: result.metrics,
  });
}
