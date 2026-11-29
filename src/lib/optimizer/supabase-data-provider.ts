/**
 * src/lib/optimizer/supabase-data-provider.ts
 *
 * Live Supabase inventory provider for the P3 pharmacy optimizer.
 * Loads verified shops, active non-expired shop_inventory rows (checking ATP = on_hand - reserved),
 * and catalog medicines. Never falls back to mock data if a database request fails.
 */

import { createAdminClient, createClient } from "@/lib/supabase/server";
import type { PlanMode, PlanRequest, StockSource } from "@/types/contracts";
import { isValidCoordinate } from "./distance";
import {
  calculateRequiredPacks,
  getMockShops,
  isClinicallyEquivalentForGenericSubstitution,
  type BhopalPharmacy,
  type MatchShopMedicineOptions,
  type MockMedicine,
  type MockQuotedMedicine,
} from "./mock-data-provider";
import type { OptimizerDataProvider } from "./types";

export class LiveInventoryDatabaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LiveInventoryDatabaseError";
  }
}

export interface LiveShopInventoryRow {
  id: string;
  shop_id: string;
  medicine_id: string | null;
  in_stock: boolean;
  is_available: boolean;
  is_archived: boolean;
  quantity_on_hand: number;
  quantity_reserved: number;
  expiry_date: string | null;
  mrp: number | null;
  selling_price: number | null;
  discount_pct: number;
  stock_source: string;
}

function normalizeStockSource(raw: string): StockSource {
  if (raw === "confirmed" || raw === "pharmacy_reported" || raw === "simulated") {
    return raw;
  }
  return "pharmacy_reported";
}

function todayDateOnlyIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Pure builder for a live Supabase-backed OptimizerDataProvider (unit-testable without network).
 */
export function buildSupabaseOptimizerProvider(params: {
  medicines: MockMedicine[];
  inventoryRows: LiveShopInventoryRow[];
  referenceDate?: string;
}): OptimizerDataProvider {
  const medById = new Map<string, MockMedicine>();
  const medsByCompKey = new Map<string, MockMedicine[]>();

  for (const m of params.medicines) {
    const normalizedMed: MockMedicine = {
      ...m,
      composition_key: (m.composition_key || "").trim().toLowerCase(),
    };
    medById.set(normalizedMed.id, normalizedMed);
    const list = medsByCompKey.get(normalizedMed.composition_key) ?? [];
    list.push(normalizedMed);
    medsByCompKey.set(normalizedMed.composition_key, list);
  }

  const today = params.referenceDate ?? todayDateOnlyIso();
  const invByShopAndMed = new Map<string, LiveShopInventoryRow>();
  for (const inv of params.inventoryRows) {
    if (!inv.medicine_id) continue;
    if (inv.is_archived || !inv.is_available) continue;
    if (!inv.expiry_date || inv.expiry_date <= today) continue;
    if (inv.quantity_on_hand - inv.quantity_reserved <= 0) continue;
    invByShopAndMed.set(`${inv.shop_id}:${inv.medicine_id}`, inv);
  }

  function quoteFromInventory(
    shop: BhopalPharmacy,
    reqMed: MockMedicine,
    quotedMed: MockMedicine,
    inv: LiveShopInventoryRow,
    isAlternative: boolean,
    packCount: number,
    options?: MatchShopMedicineOptions
  ): MockQuotedMedicine | null {
    const safePackCount = Math.max(1, packCount || 1);
    const atp = inv.quantity_on_hand - inv.quantity_reserved;
    if (atp < safePackCount) {
      return null;
    }

    const basePackMrp = inv.mrp ?? quotedMed.mrp;
    const unitPackPrice =
      inv.selling_price !== null && inv.selling_price !== undefined
        ? Number(inv.selling_price)
        : Number(
            (
              basePackMrp *
              (1 - (inv.discount_pct ?? shop.default_discount_pct) / 100)
            ).toFixed(2)
          );

    const totalQuotedMrp = Number((basePackMrp * safePackCount).toFixed(2));
    const totalRequestedMrp = Number((reqMed.mrp * safePackCount).toFixed(2));
    const final_price = Number((unitPackPrice * safePackCount).toFixed(2));
    const savings = Number(Math.max(0, totalRequestedMrp - final_price).toFixed(2));

    return {
      requested_medicine_id: reqMed.id,
      quoted_medicine_id: quotedMed.id,
      quoted_brand_name: quotedMed.brand_name,
      is_alternative: isAlternative || reqMed.id !== quotedMed.id,
      is_jan_aushadhi: quotedMed.is_jan_aushadhi,
      is_nti: quotedMed.is_nti,
      mrp: totalQuotedMrp,
      final_price,
      savings,
      stock_source: normalizeStockSource(inv.stock_source),
      quantity: options?.prescribedQuantity ?? null,
      pack_count: safePackCount,
      quantity_unit: options?.quantityUnit ?? null,
      needs_pharmacist_verification: Boolean(options?.needsPharmacistVerification),
    };
  }

  return {
    getMedicineById: (medicineId: string) => medById.get(medicineId) ?? null,
    matchMedicineForShop: (
      shop: BhopalPharmacy,
      requestedMedicineId: string,
      options?: MatchShopMedicineOptions
    ): MockQuotedMedicine | null => {
      const reqMed = medById.get(requestedMedicineId);
      if (!reqMed) return null;

      const isNti = Boolean(options?.isNti || reqMed.is_nti);
      let packCount = 1;
      let needsVerification = Boolean(options?.needsPharmacistVerification);

      if (options?.calculatedPacks && options.calculatedPacks > 0) {
        packCount = options.calculatedPacks;
      } else if (options?.prescribedQuantity && options.prescribedQuantity > 0) {
        const packInfo = calculateRequiredPacks(
          options.prescribedQuantity,
          options.quantityUnit,
          reqMed.pack_size
        );
        packCount = packInfo.packCount;
        needsVerification = packInfo.needsPharmacistVerification;
      }

      // 1. NTI strict match
      if (isNti) {
        const inv = invByShopAndMed.get(`${shop.id}:${reqMed.id}`);
        if (!inv) return null;
        return quoteFromInventory(shop, reqMed, reqMed, inv, false, packCount, {
          ...options,
          needsPharmacistVerification: needsVerification,
        });
      }

      // 2. Generic Saver mode
      if (options?.exploreGenericAlternatives) {
        const compKey = (options.compositionKey || reqMed.composition_key)
          .trim()
          .toLowerCase();
        const candidates = medsByCompKey.get(compKey) ?? [];
        const availableGenerics: Array<{
          med: MockMedicine;
          inv: LiveShopInventoryRow;
          packs: number;
          needsVerif: boolean;
          totalPrice: number;
        }> = [];

        for (const cand of candidates) {
          if (!cand.is_jan_aushadhi) continue;
          if (!isClinicallyEquivalentForGenericSubstitution(reqMed, cand)) continue;
          const inv = invByShopAndMed.get(`${shop.id}:${cand.id}`);
          if (!inv) continue;

          let candPacks = packCount;
          let candNeedsVerif = needsVerification;
          if (cand.id !== reqMed.id && options.prescribedQuantity && options.prescribedQuantity > 0) {
            const pInfo = calculateRequiredPacks(
              options.prescribedQuantity,
              options.quantityUnit,
              cand.pack_size
            );
            candPacks = pInfo.packCount;
            candNeedsVerif = pInfo.needsPharmacistVerification;
          }

          if (inv.quantity_on_hand - inv.quantity_reserved < candPacks) continue;
          const unitPrice =
            inv.selling_price ??
            Number(
              (
                (inv.mrp ?? cand.mrp) *
                (1 - (inv.discount_pct ?? shop.default_discount_pct) / 100)
              ).toFixed(2)
            );
          availableGenerics.push({
            med: cand,
            inv,
            packs: candPacks,
            needsVerif: candNeedsVerif,
            totalPrice: unitPrice * candPacks,
          });
        }

        availableGenerics.sort((a, b) => a.totalPrice - b.totalPrice);
        if (availableGenerics.length > 0) {
          const best = availableGenerics[0];
          return quoteFromInventory(
            shop,
            reqMed,
            best.med,
            best.inv,
            best.med.id !== reqMed.id,
            best.packs,
            {
              ...options,
              needsPharmacistVerification: best.needsVerif,
            }
          );
        }
      }

      // 3. Exact medicine match
      const exactInv = invByShopAndMed.get(`${shop.id}:${reqMed.id}`);
      if (!exactInv) return null;
      return quoteFromInventory(shop, reqMed, reqMed, exactInv, false, packCount, {
        ...options,
        needsPharmacistVerification: needsVerification,
      });
    },
  };
}

export function isSupabaseOptimizerConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
      (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
        process.env.SUPABASE_SERVICE_ROLE_KEY?.trim())
  );
}

/**
 * Loads verified shops, catalog medicines, and live shop_inventory from Supabase.
 * Throws LiveInventoryDatabaseError on any Supabase query failure (never falls back to mock).
 */
export async function loadLiveOptimizerContext(
  request: PlanRequest,
  modes: readonly PlanMode[]
): Promise<{
  shops: BhopalPharmacy[];
  dataProvider?: OptimizerDataProvider;
  isFallbackSimulated?: boolean;
}> {
  let supabase;
  try {
    const userClient = await createClient();
    const { data: authData } = await userClient.auth.getUser();
    supabase = authData?.user ? userClient : createAdminClient();
  } catch {
    try {
      supabase = createAdminClient();
    } catch (err) {
      throw new LiveInventoryDatabaseError(
        err instanceof Error ? err.message : "Failed to initialize Supabase client"
      );
    }
  }

  const requestedMedIds = Array.from(
    new Set(request.items.map((it) => it.medicine_id))
  );

  const [shopsRes, medsRes] = await Promise.all([
    supabase
      .from("shops")
      .select(
        "id, name, shop_type, archetype, address, lat, lng, default_discount_pct, reliability_score, total_requests, confirmed_requests"
      )
      .eq("verification_status", "verified"),
    requestedMedIds.length > 0
      ? supabase
          .from("medicines")
          .select(
            "id, brand_name, manufacturer, pack_size, composition_display, composition_key, mrp, is_jan_aushadhi, is_nti, is_schedule_h, manually_verified"
          )
          .in("id", requestedMedIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (shopsRes.error) {
    throw new LiveInventoryDatabaseError(
      `Failed to load verified pharmacies: ${shopsRes.error.message}`
    );
  }
  if (medsRes.error) {
    throw new LiveInventoryDatabaseError(
      `Failed to load requested medicines: ${medsRes.error.message}`
    );
  }

  const allMedicines: MockMedicine[] = (medsRes.data ?? []).map((m) => ({
    id: m.id,
    brand_name: m.brand_name,
    manufacturer: m.manufacturer,
    pack_size: m.pack_size,
    composition_display: m.composition_display,
    composition_key: (m.composition_key || "").trim().toLowerCase(),
    mrp: Number(m.mrp) || 0,
    is_jan_aushadhi: Boolean(m.is_jan_aushadhi),
    is_nti: Boolean(m.is_nti),
    is_schedule_h: Boolean(m.is_schedule_h),
    manually_verified: Boolean(m.manually_verified),
  }));

  if (modes.includes("generic_saver") && allMedicines.length > 0) {
    const nonNtiCompKeys = Array.from(
      new Set(
        allMedicines
          .filter((m) => !m.is_nti && m.composition_key)
          .map((m) => m.composition_key)
      )
    );
    if (nonNtiCompKeys.length > 0) {
      const { data: genData, error: genErr } = await supabase
        .from("medicines")
        .select(
          "id, brand_name, manufacturer, pack_size, composition_display, composition_key, mrp, is_jan_aushadhi, is_nti, is_schedule_h, manually_verified"
        )
        .eq("is_jan_aushadhi", true)
        .in("composition_key", nonNtiCompKeys);

      if (genErr) {
        throw new LiveInventoryDatabaseError(
          `Failed to load Jan Aushadhi alternatives: ${genErr.message}`
        );
      }

      const seenMedIds = new Set(allMedicines.map((m) => m.id));
      for (const m of genData ?? []) {
        if (seenMedIds.has(m.id)) continue;
        seenMedIds.add(m.id);
        allMedicines.push({
          id: m.id,
          brand_name: m.brand_name,
          manufacturer: m.manufacturer,
          pack_size: m.pack_size,
          composition_display: m.composition_display,
          composition_key: (m.composition_key || "").trim().toLowerCase(),
          mrp: Number(m.mrp) || 0,
          is_jan_aushadhi: Boolean(m.is_jan_aushadhi),
          is_nti: Boolean(m.is_nti),
          is_schedule_h: Boolean(m.is_schedule_h),
          manually_verified: Boolean(m.manually_verified),
        });
      }
    }
  }

  const shops: BhopalPharmacy[] = (shopsRes.data ?? [])
    .filter((s) => isValidCoordinate(s.lat, s.lng))
    .map((s) => ({
      id: s.id,
      name: s.name,
      shop_type: (s.shop_type === "jan_aushadhi" ? "jan_aushadhi" : "chemist") as
        | "chemist"
        | "jan_aushadhi",
      archetype: (["neighborhood", "chain", "wholesale", "jan_aushadhi"].includes(
        s.archetype
      )
        ? s.archetype
        : "neighborhood") as BhopalPharmacy["archetype"],
      address: s.address,
      lat: s.lat,
      lng: s.lng,
      default_discount_pct: Number(s.default_discount_pct) || 0,
      reliability_score: Number(s.reliability_score) || 90,
      total_requests: Number(s.total_requests) || 0,
      confirmed_requests: Number(s.confirmed_requests) || 0,
      data_source: "public_listing",
    }));

  const shopIds = shops.map((s) => s.id);
  const candidateMedIds = allMedicines.map((m) => m.id);
  let inventoryRows: LiveShopInventoryRow[] = [];

  if (shopIds.length > 0 && candidateMedIds.length > 0) {
    const today = todayDateOnlyIso();
    const { data: invData, error: invErr } = await supabase
      .from("shop_inventory")
      .select(
        "id, shop_id, medicine_id, in_stock, is_available, is_archived, quantity_on_hand, quantity_reserved, expiry_date, mrp, selling_price, discount_pct, stock_source"
      )
      .in("shop_id", shopIds)
      .in("medicine_id", candidateMedIds)
      .eq("is_archived", false)
      .eq("is_available", true)
      .not("expiry_date", "is", null)
      .gt("expiry_date", today);

    if (invErr) {
      throw new LiveInventoryDatabaseError(
        `Failed to load shop inventory: ${invErr.message}`
      );
    }

    inventoryRows = (invData ?? []) as LiveShopInventoryRow[];
  }

  // Graceful fallback: If Supabase returns 0 verified shops or 0 matching inventory rows
  if (shops.length === 0 || inventoryRows.length === 0) {
    console.warn(
      `[loadLiveOptimizerContext] Supabase returned ${shops.length} verified shops and ${inventoryRows.length} inventory rows for candidate medicines. Falling back to simulated Bhopal stock.`
    );
    return {
      shops: getMockShops(),
      dataProvider: undefined,
      isFallbackSimulated: true,
    };
  }

  return {
    shops,
    dataProvider: buildSupabaseOptimizerProvider({
      medicines: allMedicines,
      inventoryRows,
    }),
    isFallbackSimulated: false,
  };
}
