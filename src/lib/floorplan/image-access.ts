// Who may read a private floorplan object.
//
// uploadFloorplan() always writes:
//   anon-uploads/{32 hex}/{timestamp}-floorplan.jpg|png
// The image route used to sign any key that did not contain ".." or a
// leading slash. Callers now have to present one of:
//   - the httpOnly cookie set when this browser uploaded the file
//   - a signed-in user who owns the check or floorplan_uploads row
//   - the installer bound to a lead that references the key
//   - an admin, and only when a row actually stores the key
//
// A well-formed key that is not stored and not in the cookie is denied.
// That keeps the route from signing arbitrary objects in the bucket.

import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getBoundInstallerId } from "@/lib/installer-auth/get-bound-installer";

export const FLOORPLAN_KEY_COOKIE = "pt_floorplan_keys";
const MAX_KEYS = 20;
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_AGE_SEC = 90 * 24 * 60 * 60;

export const FLOORPLAN_OBJECT_KEY =
  /^anon-uploads\/[0-9a-f]{32}\/\d+-floorplan\.(jpg|png)$/;

export function isFloorplanObjectKey(key: string): boolean {
  return FLOORPLAN_OBJECT_KEY.test(key);
}

export type FloorplanReader = {
  userId: string | null;
  role: "admin" | "installer" | "user" | null;
  installerId: number | null;
};

export type FloorplanOwnership = {
  stored: boolean;
  ownedByUser: boolean;
  ownedByInstaller: boolean;
};

function cookieSecret(): string | null {
  const dedicated = process.env.FLOORPLAN_COOKIE_SECRET;
  if (dedicated && dedicated.length >= 16) return dedicated;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (service && service.length >= 16) return service;
  return null;
}

export function rememberFloorplanKey(existing: readonly string[], key: string): string[] {
  if (!isFloorplanObjectKey(key)) return existing.filter(isFloorplanObjectKey).slice(-MAX_KEYS);
  const without = existing.filter((item) => item !== key && isFloorplanObjectKey(item));
  return [...without, key].slice(-MAX_KEYS);
}

export function sealFloorplanKeys(keys: readonly string[], now = Date.now()): string | null {
  const secret = cookieSecret();
  if (!secret) return null;
  const clean = keys.filter(isFloorplanObjectKey).slice(-MAX_KEYS);
  const body = Buffer.from(
    JSON.stringify({ keys: clean, exp: now + MAX_AGE_MS }),
    "utf8",
  ).toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function openFloorplanKeys(token: string | null | undefined, now = Date.now()): string[] {
  const secret = cookieSecret();
  if (!secret || !token) return [];
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return [];
  const body = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const actualBuf = Buffer.from(mac);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length) return [];
  if (!timingSafeEqual(actualBuf, expectedBuf)) return [];
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
      keys?: unknown;
      exp?: unknown;
    };
    if (typeof parsed.exp !== "number" || parsed.exp <= now) return [];
    if (!Array.isArray(parsed.keys)) return [];
    return parsed.keys.filter(
      (key): key is string => typeof key === "string" && isFloorplanObjectKey(key),
    );
  } catch {
    return [];
  }
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) !== name) continue;
    return decodeURIComponent(trimmed.slice(eq + 1));
  }
  return null;
}

export function allowFloorplanRead(input: {
  key: string;
  cookieKeys: readonly string[];
  reader: FloorplanReader;
  ownership: FloorplanOwnership;
}): boolean {
  if (!isFloorplanObjectKey(input.key)) return false;
  if (input.cookieKeys.includes(input.key)) return true;
  if (!input.ownership.stored) return false;
  if (input.reader.role === "admin") return true;
  return input.ownership.ownedByUser || input.ownership.ownedByInstaller;
}

export function attachFloorplanKeyCookie(
  res: NextResponse,
  req: Request,
  objectKey: string,
): void {
  if (!isFloorplanObjectKey(objectKey)) return;
  const existing = openFloorplanKeys(readCookie(req.headers.get("cookie"), FLOORPLAN_KEY_COOKIE));
  const token = sealFloorplanKeys(rememberFloorplanKey(existing, objectKey));
  if (!token) return;
  res.cookies.set(FLOORPLAN_KEY_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE_SEC,
  });
}

const NOT_FOUND = () =>
  NextResponse.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });

async function loadReader(): Promise<FloorplanReader> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { userId: null, role: null, installerId: null };
  const { data: profile } = await supabase
    .from("users")
    .select("role")
    .eq("id", user.id)
    .maybeSingle<{ role: string | null }>();
  const role =
    profile?.role === "admin"
      ? "admin"
      : profile?.role === "installer"
        ? "installer"
        : "user";
  const installerId =
    role === "installer"
      ? await getBoundInstallerId(createAdminClient(), user.id)
      : null;
  return { userId: user.id, role, installerId };
}

export async function lookupFloorplanOwnership(
  reader: FloorplanReader,
  key: string,
): Promise<FloorplanOwnership> {
  const admin = createAdminClient();
  const [checksRes, uploadsRes, snapshotRes] = await Promise.all([
    admin
      .from("checks")
      .select("user_id, homeowner_lead_id")
      .eq("floorplan_object_key", key)
      .limit(5),
    admin
      .from("floorplan_uploads")
      .select("id, user_id")
      .eq("image_object_key", key)
      .limit(5),
    admin
      .from("installer_leads")
      .select("id, installer_id")
      .filter("analysis_snapshot->>floorplanObjectKey", "eq", key)
      .limit(5),
  ]);
  if (checksRes.error) throw new Error(checksRes.error.message);
  if (uploadsRes.error) throw new Error(uploadsRes.error.message);
  if (snapshotRes.error) {
    console.error("[floorplan] lead snapshot lookup failed", snapshotRes.error.message);
  }

  const checks = checksRes.data ?? [];
  const uploads = uploadsRes.data ?? [];
  const snapshots = snapshotRes.error ? [] : (snapshotRes.data ?? []);
  const leadIds = checks
    .map((row) => row.homeowner_lead_id)
    .filter((id): id is string => !!id);
  const uploadIds = uploads.map((row) => row.id);

  let linkedToInstaller = false;
  if (reader.installerId && leadIds.length > 0) {
    const linked = await admin
      .from("installer_leads")
      .select("id")
      .eq("installer_id", reader.installerId)
      .in("homeowner_lead_id", leadIds)
      .limit(1);
    if (linked.error) throw new Error(linked.error.message);
    linkedToInstaller = (linked.data ?? []).length > 0;
  }
  if (reader.installerId && !linkedToInstaller && uploadIds.length > 0) {
    const linked = await admin
      .from("installer_leads")
      .select("id")
      .eq("installer_id", reader.installerId)
      .in("floorplan_upload_id", uploadIds)
      .limit(1);
    if (linked.error) throw new Error(linked.error.message);
    linkedToInstaller = (linked.data ?? []).length > 0;
  }

  const ownedByUser =
    !!reader.userId &&
    (checks.some((row) => row.user_id === reader.userId) ||
      uploads.some((row) => row.user_id === reader.userId));
  const ownedByInstaller =
    !!reader.installerId &&
    (linkedToInstaller ||
      snapshots.some((row) => Number(row.installer_id) === reader.installerId));

  return {
    stored: checks.length > 0 || uploads.length > 0 || snapshots.length > 0,
    ownedByUser,
    ownedByInstaller,
  };
}

/** 404 when this request may not read the key. Null when it may. */
export async function denyUnlessFloorplanOwner(
  req: Request,
  key: string,
): Promise<NextResponse | null> {
  const cookieKeys = openFloorplanKeys(
    readCookie(req.headers.get("cookie"), FLOORPLAN_KEY_COOKIE),
  );
  if (isFloorplanObjectKey(key) && cookieKeys.includes(key)) return null;
  if (!isFloorplanObjectKey(key)) return NOT_FOUND();

  try {
    const reader = await loadReader();
    const ownership = await lookupFloorplanOwnership(reader, key);
    if (allowFloorplanRead({ key, cookieKeys, reader, ownership })) return null;
  } catch (err) {
    console.error(
      "[floorplan] ownership check failed",
      err instanceof Error ? err.message : "error",
    );
  }
  return NOT_FOUND();
}
