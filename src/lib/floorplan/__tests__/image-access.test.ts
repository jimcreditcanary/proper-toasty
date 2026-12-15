import { afterEach, describe, expect, it } from "vitest";
import {
  allowFloorplanRead,
  isFloorplanObjectKey,
  openFloorplanKeys,
  readCookie,
  rememberFloorplanKey,
  sealFloorplanKeys,
} from "../image-access";

const KEY = "anon-uploads/0123456789abcdef0123456789abcdef/1710000000000-floorplan.jpg";
const OTHER = "anon-uploads/fedcba9876543210fedcba9876543210/1710000000001-floorplan.png";

afterEach(() => {
  delete process.env.FLOORPLAN_COOKIE_SECRET;
});

describe("isFloorplanObjectKey", () => {
  it("accepts the key shape uploadFloorplan writes", () => {
    expect(isFloorplanObjectKey(KEY)).toBe(true);
    expect(isFloorplanObjectKey(OTHER)).toBe(true);
  });

  it("rejects traversal, other prefixes, and odd extensions", () => {
    expect(isFloorplanObjectKey("../" + KEY)).toBe(false);
    expect(isFloorplanObjectKey("/" + KEY)).toBe(false);
    expect(isFloorplanObjectKey("anon-uploads/../secret")).toBe(false);
    expect(isFloorplanObjectKey("user-uploads/0123456789abcdef0123456789abcdef/1-floorplan.jpg")).toBe(false);
    expect(isFloorplanObjectKey(KEY + ".pdf")).toBe(false);
    expect(isFloorplanObjectKey(KEY.replace("jpg", "gif"))).toBe(false);
    expect(isFloorplanObjectKey("anon-uploads/ABCDEF0123456789ABCDEF0123456789/1-floorplan.jpg")).toBe(false);
  });
});

describe("floorplan key cookie", () => {
  it("round-trips the keys and rejects tampering and expiry", () => {
    process.env.FLOORPLAN_COOKIE_SECRET = "test-secret-at-least-16";
    const token = sealFloorplanKeys([KEY, OTHER], 1_000);
    expect(openFloorplanKeys(token, 1_000)).toEqual([KEY, OTHER]);
    expect(openFloorplanKeys(token + "x", 1_000)).toEqual([]);
    expect(openFloorplanKeys(token, 1_000 + 90 * 24 * 60 * 60 * 1000)).toEqual([]);
    const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.FLOORPLAN_COOKIE_SECRET;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(sealFloorplanKeys([KEY])).toBeNull();
    if (serviceRole) process.env.SUPABASE_SERVICE_ROLE_KEY = serviceRole;
  });

  it("keeps the newest 20 keys", () => {
    const keys = Array.from({ length: 25 }, (_, i) =>
      `anon-uploads/${i.toString(16).padStart(32, "0")}/${i}-floorplan.jpg`,
    );
    const remembered = keys.reduce<string[]>(
      (acc, key) => rememberFloorplanKey(acc, key),
      [],
    );
    expect(remembered).toHaveLength(20);
    expect(remembered[19]).toBe(keys[24]);
    expect(remembered).not.toContain(keys[0]);
  });

  it("reads one named cookie", () => {
    expect(readCookie("a=1; pt_floorplan_keys=abc%2Edef; b=2", "pt_floorplan_keys")).toBe("abc.def");
  });
});

describe("allowFloorplanRead", () => {
  const nobody = { userId: null, role: null, installerId: null } as const;
  const empty = { stored: false, ownedByUser: false, ownedByInstaller: false };

  it("allows the uploading browser via the cookie before a row exists", () => {
    expect(allowFloorplanRead({
      key: KEY,
      cookieKeys: [KEY],
      reader: nobody,
      ownership: empty,
    })).toBe(true);
  });

  it("denies a stranger who only knows the key", () => {
    expect(allowFloorplanRead({
      key: KEY,
      cookieKeys: [],
      reader: nobody,
      ownership: { stored: true, ownedByUser: false, ownedByInstaller: false },
    })).toBe(false);
  });

  it("allows the owning user, the bound installer, and an admin when the key is stored", () => {
    expect(allowFloorplanRead({
      key: KEY,
      cookieKeys: [],
      reader: { userId: "user-1", role: "user", installerId: null },
      ownership: { stored: true, ownedByUser: true, ownedByInstaller: false },
    })).toBe(true);
    expect(allowFloorplanRead({
      key: KEY,
      cookieKeys: [],
      reader: { userId: "inst-user", role: "installer", installerId: 4 },
      ownership: { stored: true, ownedByUser: false, ownedByInstaller: true },
    })).toBe(true);
    expect(allowFloorplanRead({
      key: KEY,
      cookieKeys: [],
      reader: { userId: "admin-1", role: "admin", installerId: null },
      ownership: { stored: true, ownedByUser: false, ownedByInstaller: false },
    })).toBe(true);
  });

  it("does not let an admin sign a key that is not stored", () => {
    expect(allowFloorplanRead({
      key: KEY,
      cookieKeys: [],
      reader: { userId: "admin-1", role: "admin", installerId: null },
      ownership: empty,
    })).toBe(false);
  });
});
