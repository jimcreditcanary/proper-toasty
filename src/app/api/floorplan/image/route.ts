import { NextResponse } from "next/server";
import { denyUnlessFloorplanOwner } from "@/lib/floorplan/image-access";
import { enforceRateLimit, PAID_ROUTE_LIMITS } from "@/lib/http/rate-limit";
import { signedReadUrl } from "@/lib/services/floorplan";

// GET /api/floorplan/image?key=<objectKey>
//
// Streams a private floorplan to the browser. The key must be one this
// app issued, and the caller must be the uploader (httpOnly cookie),
// the owning user, the installer on the lead, or an admin.

export const runtime = "nodejs";

export async function GET(req: Request) {
  const limited = enforceRateLimit(req, "floorplan-image", PAID_ROUTE_LIMITS.floorplanImage);
  if (limited) return limited;

  const objectKey = new URL(req.url).searchParams.get("key") ?? "";
  const denied = await denyUnlessFloorplanOwner(req, objectKey);
  if (denied) return denied;

  let signed: string;
  try {
    signed = await signedReadUrl(objectKey, 300);
  } catch (err) {
    console.error("[floorplan/image] sign failed", err instanceof Error ? err.name : "error");
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  try {
    const upstream = await fetch(signed);
    if (!upstream.ok) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const bytes = await upstream.arrayBuffer();
    const contentType = upstream.headers.get("content-type") ?? "image/jpeg";
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (err) {
    console.error("[floorplan/image] fetch failed", err instanceof Error ? err.name : "error");
    return NextResponse.json({ error: "Could not load image" }, { status: 502 });
  }
}
