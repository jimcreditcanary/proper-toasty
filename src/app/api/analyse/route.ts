import { NextResponse } from "next/server";
import { enforceRateLimit, PAID_ROUTE_LIMITS } from "@/lib/http/rate-limit";
import { getBuildingInsights } from "@/lib/services/solar";
import { getEpc } from "@/lib/services/epc";
import { getPvgisYield } from "@/lib/services/pvgis";
import { getFloodWarnings } from "@/lib/services/enrichment/flood";
import { getListedBuildings } from "@/lib/services/enrichment/listed";
import { getPlanningFlags } from "@/lib/services/enrichment/planning";
import { buildEligibility } from "@/lib/services/eligibility";
import { loadSizingInputs } from "@/lib/admin/sizing-inputs";
import { createAdminClient } from "@/lib/supabase/admin";
import { AnalyseRequestSchema, type AnalyseResponse } from "@/lib/schemas/analyse";
import { emptyFloorplanAnalysis } from "@/lib/schemas/floorplan";
import type { BuildingInsightsResponse, RoofSegment } from "@/lib/schemas/solar";
import type { EpcByAddressResponse } from "@/lib/schemas/epc";

export const runtime = "nodejs";
// 60s was the Vercel Hobby cap; we're on Pro so 300s is permitted.
// Complex multi-section floorplans (3+ floors, garage, basement,
// loft conversions, garden offices — i.e. typical UK Victorian /
// Edwardian retrofit candidates) tip the parallel EPC + Solar +
// flood + listed + planning chain over 60s. 300s gives headroom
// for the worst case while keeping a hard upper bound.
//
// LONG-TERM: refactor to a background-job pattern (return job ID
// immediately, client polls /api/analyse/status?id=). Removes the
// timeout class of failures entirely. Tracked separately.
export const maxDuration = 300;

function pickBestRoofSegment(segments: RoofSegment[]): RoofSegment | null {
  if (!segments.length) return null;
  const scored = segments
    .map((s) => ({
      s,
      area: s.stats?.areaMeters2 ?? 0,
      pitchDelta: Math.abs((s.pitchDegrees ?? 35) - 35),
    }))
    .sort((a, b) => {
      if (b.area !== a.area) return b.area - a.area;
      return a.pitchDelta - b.pitchDelta;
    });
  return scored[0]?.s ?? null;
}

export async function POST(req: Request) {
  const limited = enforceRateLimit(req, "analyse", PAID_ROUTE_LIMITS.claude);
  if (limited) return limited;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = AnalyseRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }
  const request = parsed.data;
  const { address, precomputedFloorplan } = request;

  // Fan out solar, EPC, the three enrichments, and the sizing-input
  // load immediately — none depend on each other. Sizing inputs feed
  // the finance + heat-pump grant lines later; the DB read is cheap
  // and runs alongside the external lookups so it adds no latency.
  const adminForSizing = createAdminClient();
  const [solar, epc, flood, listed, planning, sizing] = await Promise.all([
    getBuildingInsights(address.latitude, address.longitude).catch((err) => {
      console.warn("Solar failed during analyse:", err);
      return { coverage: false as const, reason: "Solar lookup failed." } satisfies BuildingInsightsResponse;
    }),
    address.uprn || (address.postcode && address.line1)
      ? getEpc({
          uprn: address.uprn,
          postcode: address.postcode ?? undefined,
          addressLine1: address.line1,
          // Pass the full single-line address so the EPC fuzzy matcher
          // can disambiguate flats in multi-occupancy buildings — see
          // GetEpcInput.addressFull in src/lib/services/epc.ts.
          addressFull: address.formattedAddress || undefined,
        }).catch((err) => {
          console.warn("EPC failed during analyse:", err);
          return { found: false, reason: "EPC lookup failed." } as EpcByAddressResponse;
        })
      : Promise.resolve<EpcByAddressResponse>({ found: false, reason: "No identifier for EPC lookup." }),
    getFloodWarnings(address.latitude, address.longitude).catch((err) => {
      console.warn("Flood enrichment failed:", err);
      return null;
    }),
    getListedBuildings(address.latitude, address.longitude).catch((err) => {
      console.warn("Listed enrichment failed:", err);
      return null;
    }),
    getPlanningFlags(address.latitude, address.longitude).catch((err) => {
      console.warn("Planning enrichment failed:", err);
      return null;
    }),
    loadSizingInputs(adminForSizing),
  ]);

  // Claude needs EPC context; PVGIS needs Solar's best segment. Run in parallel.
  const epcFloorAreaM2 = epc.found ? epc.certificate.totalFloorAreaM2 : null;
  const epcPropertyType = epc.found ? epc.certificate.propertyType : null;
  const epcAgeBand = epc.found ? epc.certificate.constructionAgeBand : null;

  // v3: floorplan analysis is built up by the user in the Step 4 editor and
  // passed through as `precomputedFloorplan`. We no longer run a Claude
  // extraction pass here — the editor + /api/floorplan/suggest-placements
  // produce the analysis blob. If for some reason the client doesn't send
  // one (older browsers / interrupted state), we synthesise an empty one
  // so the rest of the pipeline still works.
  const floorplan: AnalyseResponse["floorplan"] = precomputedFloorplan
    ? {
        analysis: precomputedFloorplan.analysis,
        degraded: precomputedFloorplan.degraded,
        reason: precomputedFloorplan.reason,
      }
    : {
        analysis: emptyFloorplanAnalysis(),
        degraded: false,
      };
  // Silence unused-var lint for context fields that v2 needed but v3 doesn't.
  void epcFloorAreaM2;
  void epcPropertyType;
  void epcAgeBand;

  let pvgisPromise: Promise<AnalyseResponse["pvgis"]> = Promise.resolve(null);
  let pvgisPeakKwp: number | null = null;
  if (solar.coverage) {
    const segments = solar.data.solarPotential.roofSegmentStats ?? [];
    const best = pickBestRoofSegment(segments);
    const configs = solar.data.solarPotential.solarPanelConfigs ?? [];
    const maxConfig = configs.length ? configs[configs.length - 1] : null;
    if (best && maxConfig && typeof best.pitchDegrees === "number" && typeof best.azimuthDegrees === "number") {
      const peakPowerKwp = (maxConfig.panelsCount * 400) / 1000;
      pvgisPeakKwp = peakPowerKwp;
      pvgisPromise = getPvgisYield({
        lat: address.latitude,
        lng: address.longitude,
        peakPowerKwp,
        anglePitchDegrees: best.pitchDegrees,
        googleAzimuthDegrees: best.azimuthDegrees,
      }).catch((err) => {
        console.warn("PVGIS failed during analyse:", err);
        return null;
      });
    }
  }

  const pvgis = await pvgisPromise;

  const { eligibility, finance } = buildEligibility({
    request,
    solar,
    epc,
    pvgisAnnualKwh: pvgis?.annualKwh ?? null,
    pvgisPeakKwp,
    sizing,
  });

  const out: AnalyseResponse = {
    solar,
    epc,
    pvgis,
    floorplan,
    enrichments: { flood, listed, planning },
    eligibility,
    finance,
  };
  return NextResponse.json(out);
}
