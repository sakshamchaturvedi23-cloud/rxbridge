/**
 * src/app/api/plans/route.ts
 *
 * POST /api/plans
 *
 * Pharmacy plan optimizer API endpoint for RxBridge.
 * Evaluates patient prescription items and coordinates against Bhopal pharmacies
 * to generate ranked, multi-mode fulfillment plans (cheapest, nearest, generic_saver,
 * fewest_stops, best_balanced).
 *
 * Owner: P3 (Shops, Optimizer & Pharmacist Operations Owner)
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { PlanRequest, PlanResponse, PlanMode } from "../../../types/contracts";
import {
  optimizePharmacyPlans,
  type OptimizeOptions,
  CANONICAL_MODES,
} from "../../../lib/optimizer/plan-optimizer";
import { getMockShops } from "../../../lib/optimizer/mock-data-provider";
import {
  isSupabaseOptimizerConfigured,
  LiveInventoryDatabaseError,
  loadLiveOptimizerContext,
} from "../../../lib/optimizer/supabase-data-provider";


const planItemSchema = z.object({
  medicine_id: z.string().uuid("Invalid medicine_id: must be a valid UUID"),
  brand_name: z.string().nullable().optional(),
  composition_key: z.string().min(1, "composition_key is required"),
  allow_alternative: z.boolean(),
  is_nti: z.boolean(),
  prescribed_quantity: z.number().nullable().optional(),
  quantity_unit: z.string().nullable().optional(),
  calculated_packs: z.number().nullable().optional(),
  needs_pharmacist_verification: z.boolean().optional(),
});

const planRequestSchema = z.object({
  user_lat: z
    .number({ message: "user_lat must be a number" })
    .min(-90, "user_lat must be between -90 and 90")
    .max(90, "user_lat must be between -90 and 90"),
  user_lng: z
    .number({ message: "user_lng must be a number" })
    .min(-180, "user_lng must be between -180 and 180")
    .max(180, "user_lng must be between -180 and 180"),
  items: z.array(planItemSchema),
  max_radius_km: z
    .number({ message: "max_radius_km must be a number" })
    .refine((n) => Number.isFinite(n) && n >= 0, {
      message: "max_radius_km must be a non-negative finite number",
    })
    .optional(),
  modes: z
    .array(z.enum(CANONICAL_MODES as [PlanMode, ...PlanMode[]]), {
      message: "modes must be an array of valid PlanMode values",
    })
    .optional(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  // 1. Safe JSON parsing: Malformed JSON returns HTTP 400
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload" },
      { status: 400 }
    );
  }

  // 2. Validate request payload using Zod
  const parseResult = planRequestSchema.safeParse(body);
  if (!parseResult.success) {
    return NextResponse.json(
      {
        error: "Validation failed",
        details: parseResult.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 }
    );
  }

  const validated = parseResult.data;

  // 3. Build PlanRequest containing user_lat, user_lng, and items with full quantity propagation
  const planRequest: PlanRequest = {
    user_lat: validated.user_lat,
    user_lng: validated.user_lng,
    items: validated.items.map((it) => ({
      medicine_id: it.medicine_id,
      brand_name: it.brand_name,
      composition_key: it.composition_key,
      allow_alternative: it.allow_alternative,
      is_nti: it.is_nti,
      prescribed_quantity: it.prescribed_quantity,
      quantity_unit: it.quantity_unit,
      calculated_packs: it.calculated_packs,
      needs_pharmacist_verification: it.needs_pharmacist_verification,
    })),
  };

  // 4. Build OptimizeOptions from max_radius_km and modes
  const options: OptimizeOptions = {};
  if (validated.max_radius_km !== undefined) {
    options.maxRadiusKm = validated.max_radius_km;
  }
  if (validated.modes !== undefined) {
    options.modes = validated.modes;
  }

  // 5. Load shops & inventory (live Supabase when configured; never silently fall back on DB error)
  try {
    const useMockMode =
      process.env.RXBRIDGE_USE_MOCK_OPTIMIZER === "true" ||
      !isSupabaseOptimizerConfigured();

    if (!useMockMode) {
      const liveCtx = await loadLiveOptimizerContext(
        planRequest,
        options.modes ?? CANONICAL_MODES
      );
      const result: PlanResponse = optimizePharmacyPlans(
        liveCtx.shops,
        planRequest,
        {
          ...options,
          ...(liveCtx.dataProvider ? { dataProvider: liveCtx.dataProvider } : {}),
        }
      );
      const dataSource = liveCtx.isFallbackSimulated
        ? "simulated_stock"
        : "supabase_live";
      return NextResponse.json(
        { ...result, data_source: dataSource },
        { status: 200 }
      );
    }

    const shops = getMockShops();
    const result: PlanResponse = optimizePharmacyPlans(shops, planRequest, options);
    return NextResponse.json(
      { ...result, data_source: "simulated_mock" },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof LiveInventoryDatabaseError) {
      console.error("[POST /api/plans] Live Supabase inventory failure:", error.message);
      return NextResponse.json(
        {
          error: "Failed to load live pharmacy inventory from database",
          code: "DATABASE_UNAVAILABLE",
        },
        { status: 503 }
      );
    }
    console.error("[POST /api/plans] Internal optimizer failure:", error);
    return NextResponse.json(
      { error: "Failed to optimize pharmacy plans" },
      { status: 500 }
    );
  }
}
