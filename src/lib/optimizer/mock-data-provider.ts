/**
 * src/lib/optimizer/mock-data-provider.ts
 *
 * In-memory Mock Data Provider for RxBridge P3 Phase 1.
 * Provides:
 * 1. 20 Bhopal pharmacies matching exact archetype distribution:
 *    - 8 neighborhood, 5 chain, 4 wholesale, 3 Jan Aushadhi.
 * 2. Real medicine catalog loaded directly from `data/final_medicine.csv` without fabricated UUIDs.
 * 3. Deterministic simulated inventory generation (fixed hashing on shop_id + medicine_id).
 * 4. Strict NTI clinical safety enforcement:
 *    - NTI medicines are matched ONLY by exact UUID; never substituted by salt or generic.
 * 5. Price estimation using real catalog MRP and archetype discount tiers.
 *    - All prices are marked as prototype estimates with stock_source = "simulated".
 *
 * Owner: P3 (Shops, Optimizer & Pharmacist Operations Owner)
 * Branch: p3-implementation
 */

import fs from "node:fs";
import path from "node:path";
import type { StockSource } from "../../types/contracts";
import type { Database } from "../../types/database.types";

export interface BhopalPharmacy {
  id: string;
  name: string;
  shop_type: "chemist" | "jan_aushadhi";
  archetype: "neighborhood" | "chain" | "wholesale" | "jan_aushadhi";
  address: string;
  lat: number;
  lng: number;
  default_discount_pct: number;
  reliability_score: number;
  total_requests: number;
  confirmed_requests: number;
  data_source: "public_listing" | "synthetic_demo";
  source_reference?: string | null;
}

export type ShopInsert = Database["public"]["Tables"]["shops"]["Insert"];
export type ShopRow = Database["public"]["Tables"]["shops"]["Row"];

/**
 * Converts a mock pharmacy record into the exact existing Supabase `shops` insert shape,
 * strictly stripping mock-only metadata (`data_source`, `source_reference`).
 */
export function toShopRow(shop: BhopalPharmacy): ShopInsert {
  return {
    id: shop.id,
    name: shop.name,
    shop_type: shop.shop_type,
    archetype: shop.archetype,
    address: shop.address,
    lat: shop.lat,
    lng: shop.lng,
    default_discount_pct: shop.default_discount_pct,
    reliability_score: shop.reliability_score,
    total_requests: shop.total_requests,
    confirmed_requests: shop.confirmed_requests,
  };
}

export interface MockMedicine {
  id: string;
  brand_name: string;
  manufacturer: string | null;
  pack_size: string | null;
  composition_display: string;
  composition_key: string;
  mrp: number;
  is_jan_aushadhi: boolean;
  is_nti: boolean;
  is_schedule_h: boolean;
  manually_verified: boolean;
}

export interface MockShopInventoryItem {
  id: string;
  shop_id: string;
  medicine_id: string;
  in_stock: boolean;
  discount_pct: number;
  stock_source: StockSource; // strictly "simulated"
  updated_at: string;
}

export interface MockQuotedMedicine {
  requested_medicine_id: string;
  quoted_medicine_id: string;
  quoted_brand_name: string;
  is_alternative: boolean;
  is_jan_aushadhi: boolean;
  is_nti: boolean;
  mrp: number;
  final_price: number;
  savings: number;
  stock_source: StockSource;
  quantity?: number | null;
  pack_count?: number;
  quantity_unit?: string | null;
  needs_pharmacist_verification?: boolean;
}

// ============================================================================
// Deterministic Hash Function (FNV-1a 32-bit float output [0, 1))
// ============================================================================
function deterministicFloatHash(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

// ============================================================================
// CSV Parsing Utility (Handles embedded commas and quotes)
// ============================================================================
function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === "," && !inQuotes) {
      result.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  result.push(current);
  return result;
}

// ============================================================================
// Singleton Data Cache
// ============================================================================
let cachedShops: BhopalPharmacy[] | null = null;
let cachedMedicines: MockMedicine[] | null = null;
let medicinesByIdMap: Map<string, MockMedicine> | null = null;
let medicinesByCompKeyMap: Map<string, MockMedicine[]> | null = null;

/**
 * Loads the 20 curated Bhopal pharmacies from `data/mock/bhopal_pharmacies.json`.
 */
export function getMockShops(): BhopalPharmacy[] {
  if (cachedShops) return cachedShops;

  const jsonPath = path.join(process.cwd(), "data", "mock", "bhopal_pharmacies.json");
  if (!fs.existsSync(jsonPath)) {
    throw new Error(`Bhopal pharmacies mock file not found at: ${jsonPath}`);
  }

  const raw = fs.readFileSync(jsonPath, "utf-8");
  cachedShops = JSON.parse(raw) as BhopalPharmacy[];
  return cachedShops;
}

/**
 * Loads all medicines from `data/final_medicine.csv`.
 * Guaranteed to use authentic catalog medicine IDs and clinical flags.
 */
export function getMockMedicines(): MockMedicine[] {
  if (cachedMedicines) return cachedMedicines;

  const csvPath = path.join(process.cwd(), "data", "final_medicine.csv");
  if (!fs.existsSync(csvPath)) {
    throw new Error(`Medicine catalog CSV not found at: ${csvPath}`);
  }

  const content = fs.readFileSync(csvPath, "utf-8");
  const lines = content.split(/\r?\n/);
  const medicines: MockMedicine[] = [];

  // Line 0 is header: "id","brand_name","manufacturer","pack_size","composition_display","composition_key","mrp","is_jan_aushadhi","is_nti","is_schedule_h","manually_verified","created_at"
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const cols = parseCsvLine(line);
    if (cols.length < 11) continue;

    const id = cols[0].replace(/^"|"$/g, "").trim();
    const brand_name = cols[1].replace(/^"|"$/g, "").trim();
    const manufacturer = cols[2].replace(/^"|"$/g, "").trim() || null;
    const pack_size = cols[3].replace(/^"|"$/g, "").trim() || null;
    const composition_display = cols[4].replace(/^"|"$/g, "").trim();
    const composition_key = cols[5].replace(/^"|"$/g, "").trim().toLowerCase();
    const mrp = Number.parseFloat(cols[6].replace(/^"|"$/g, "").trim()) || 0;
    const is_jan_aushadhi = cols[7].replace(/^"|"$/g, "").trim().toLowerCase() === "true";
    const is_nti = cols[8].replace(/^"|"$/g, "").trim().toLowerCase() === "true";
    const is_schedule_h = cols[9].replace(/^"|"$/g, "").trim().toLowerCase() === "true";
    const manually_verified = cols[10].replace(/^"|"$/g, "").trim().toLowerCase() === "true";

    medicines.push({
      id,
      brand_name,
      manufacturer,
      pack_size,
      composition_display,
      composition_key,
      mrp,
      is_jan_aushadhi,
      is_nti,
      is_schedule_h,
      manually_verified,
    });
  }

  cachedMedicines = medicines;

  // Build indexed fast-lookup maps
  medicinesByIdMap = new Map();
  medicinesByCompKeyMap = new Map();

  for (const med of medicines) {
    medicinesByIdMap.set(med.id, med);

    const compKey = med.composition_key;
    const existing = medicinesByCompKeyMap.get(compKey);
    if (existing) {
      existing.push(med);
    } else {
      medicinesByCompKeyMap.set(compKey, [med]);
    }
  }

  return cachedMedicines;
}

/**
 * Retrieves a medicine by its UUID.
 */
export function getMockMedicineById(medicineId: string): MockMedicine | null {
  if (!medicinesByIdMap) {
    getMockMedicines(); // initialize
  }
  return medicinesByIdMap?.get(medicineId) ?? null;
}

/**
 * Retrieves all same-salt medicines matching a composition_key.
 */
export function getMockMedicinesByCompositionKey(compositionKey: string): MockMedicine[] {
  if (!medicinesByCompKeyMap) {
    getMockMedicines(); // initialize
  }
  const cleanKey = compositionKey.trim().toLowerCase();
  return medicinesByCompKeyMap?.get(cleanKey) ?? [];
}

/**
 * Determines whether a specific medicine is in stock at a specific shop.
 * Follows deterministic archetype stock rules:
 * - Jan Aushadhi: stocks 85% of Jan Aushadhi generic catalog; 0% commercial branded drugs.
 * - Wholesale: stocks 85% of branded catalog, 80% NTI, 30% generic options.
 * - Chain: stocks 80% of branded catalog, 85% NTI, 20% generic options.
 * - Neighborhood: stocks 60% of common drugs, 50% NTI, 10% generic options.
 */
export function isMedicineInStockAtShop(
  shop: BhopalPharmacy,
  medicine: MockMedicine
): boolean {
  const hashVal = deterministicFloatHash(`${shop.id}:${medicine.id}`);

  // Common high-frequency essential medicines (guaranteed baseline in commercial pharmacies)
  const isCommonEssential =
    /paracetamol|amoxicillin|pantoprazole|telmisartan|metformin|atorvastatin|cetirizine/i.test(
      medicine.composition_display || medicine.brand_name
    );

  switch (shop.archetype) {
    case "jan_aushadhi":
      // Jan Aushadhi Kendras ONLY stock PMBI generic drugs
      if (!medicine.is_jan_aushadhi) return false;
      return hashVal < 0.88;

    case "wholesale":
      if (medicine.is_jan_aushadhi) return hashVal < 0.35;
      if (medicine.is_nti) return hashVal < 0.82;
      return isCommonEssential ? hashVal < 0.95 : hashVal < 0.85;

    case "chain":
      if (medicine.is_jan_aushadhi) return hashVal < 0.22;
      if (medicine.is_nti) return hashVal < 0.88;
      return isCommonEssential ? hashVal < 0.96 : hashVal < 0.82;

    case "neighborhood":
      if (medicine.is_jan_aushadhi) return hashVal < 0.10;
      if (medicine.is_nti) return hashVal < 0.55;
      return isCommonEssential ? hashVal < 0.92 : hashVal < 0.65;

    default:
      return hashVal < 0.60;
  }
}

/**
 * Calculates the required number of commercial packs based on prescribed quantity,
 * unit, and catalog pack size string.
 *
 * Rules:
 * 1. If prescribed quantity is not provided or <= 0: defaults to 1 pack (backward compatibility).
 * 2. If unit is already a pack unit (strip, pack, bottle, tube, vial, box): packCount = ceil(prescribedQty).
 * 3. If unit is discrete (tablets, capsules, units) and catalog pack size is known (e.g. 10):
 *    packCount = ceil(prescribedQty / packSize).
 * 4. If unit is discrete or specified but catalog pack size is unknown:
 *    packCount = 1, needsPharmacistVerification = true.
 */
export function calculateRequiredPacks(
  prescribedQty: number | null | undefined,
  unit: string | null | undefined,
  packSizeStr: string | null | undefined
): { packCount: number; needsPharmacistVerification: boolean } {
  if (!prescribedQty || prescribedQty <= 0) {
    return { packCount: 1, needsPharmacistVerification: true };
  }

  const cleanUnit = (unit || "").trim().toLowerCase();

  // If unit is already pack-based
  if (
    cleanUnit.includes("strip") ||
    cleanUnit.includes("pack") ||
    cleanUnit.includes("bottle") ||
    cleanUnit.includes("tube") ||
    cleanUnit.includes("box") ||
    cleanUnit.includes("vial")
  ) {
    return {
      packCount: Math.max(1, Math.ceil(prescribedQty)),
      needsPharmacistVerification: false,
    };
  }

  // If unit is discrete (tablets, capsules, etc.) or default count
  const packSize = parsePackQuantity(packSizeStr);
  if (packSize && packSize > 0) {
    return {
      packCount: Math.max(1, Math.ceil(prescribedQty / packSize)),
      needsPharmacistVerification: false,
    };
  }

  // Pack size unknown in catalog: default to 1 pack, but flag for pharmacist verification
  return {
    packCount: 1,
    needsPharmacistVerification: true,
  };
}

/**
 * Computes quoted price and savings for a medicine at a given shop, scaled by pack count.
 */
export function calculateQuotation(
  shop: BhopalPharmacy,
  requestedMedicine: MockMedicine,
  quotedMedicine: MockMedicine,
  isAlternative: boolean = false,
  packCount: number = 1,
  prescribedQuantity?: number | null,
  quantityUnit?: string | null,
  needsPharmacistVerification?: boolean
): MockQuotedMedicine {
  const effectiveDiscount = shop.default_discount_pct;
  const safePackCount = Math.max(1, packCount || 1);
  const totalQuotedMrp = Number((quotedMedicine.mrp * safePackCount).toFixed(2));
  const totalRequestedMrp = Number((requestedMedicine.mrp * safePackCount).toFixed(2));
  const rawFinalPrice = totalQuotedMrp * (1 - effectiveDiscount / 100);
  const final_price = Number(rawFinalPrice.toFixed(2));
  const savings = Number(Math.max(0, totalRequestedMrp - final_price).toFixed(2));

  return {
    requested_medicine_id: requestedMedicine.id,
    quoted_medicine_id: quotedMedicine.id,
    quoted_brand_name: quotedMedicine.brand_name,
    is_alternative: isAlternative || requestedMedicine.id !== quotedMedicine.id,
    is_jan_aushadhi: quotedMedicine.is_jan_aushadhi,
    is_nti: quotedMedicine.is_nti,
    mrp: totalQuotedMrp,
    final_price,
    savings,
    stock_source: "simulated",
    quantity: prescribedQuantity ?? null,
    pack_count: safePackCount,
    quantity_unit: quantityUnit ?? null,
    needs_pharmacist_verification: needsPharmacistVerification ?? false,
  };
}

export interface MatchShopMedicineOptions {
  isNti?: boolean;
  compositionKey?: string;
  allowAlternative?: boolean;
  /**
   * Explicit Generic Saver Mode Exception:
   * Only when explicitly requested by the optimizer (Generic Saver mode), explore eligible
   * Jan Aushadhi generic alternatives matching the exact composition key.
   * In normal fulfillment, this MUST remain false or undefined.
   */
  exploreGenericAlternatives?: boolean;
  prescribedQuantity?: number | null;
  quantityUnit?: string | null;
  calculatedPacks?: number | null;
  needsPharmacistVerification?: boolean;
}

/**
 * Detects the dosage form category (e.g. tablet, capsule, liquid, injectable, topical)
 * from brand name, pack size, and composition.
 */
export function getDosageFormCategory(medicine: MockMedicine): string {
  const combined = `${medicine.brand_name} ${medicine.pack_size || ""} ${medicine.composition_display || ""}`.toLowerCase();
  if (/\b(capsule|capsules|cap|caps)\b/.test(combined)) return "capsule";
  if (/\b(tablet|tablets|tab|tabs)\b/.test(combined)) return "tablet";
  if (/\b(syrup|suspension|drops|liquid|solution|elixir)\b/.test(combined)) return "liquid";
  if (/\b(injection|inj|vial|ampoule|infusion)\b/.test(combined)) return "injectable";
  if (/\b(cream|ointment|gel|lotion)\b/.test(combined)) return "topical";
  if (/\b(inhaler|respule|rotacap)\b/.test(combined)) return "inhaler";
  return "other";
}

/**
 * Detects whether a medicine has a prolonged, sustained, or extended release formulation.
 */
export function isModifiedReleaseFormulation(medicine: MockMedicine): boolean {
  const combined = `${medicine.brand_name} ${medicine.pack_size || ""} ${medicine.composition_display || ""}`.toLowerCase();
  return /\b(pr|sr|er|cr|xl|xr|mr|retard|extended\s+release|prolonged\s+release|sustained\s+release|delayed\s+release)\b/.test(
    combined
  );
}

/**
 * Extracts pack quantity count (e.g. 15 from "strip of 15 capsule pr", 10 from "strip of 10 tablets").
 */
export function parsePackQuantity(packSize: string | null | undefined): number | null {
  if (!packSize) return null;
  const match =
    packSize.match(/\b(?:strip|bottle|box|pack|tube)\s+of\s+(\d+)\b/i) ||
    packSize.match(/\b(\d+)\s*(?:tablets?|capsules?|tablet\s+[a-z]+|capsule\s+[a-z]+|units?)\b/i);
  if (match) {
    const qty = Number.parseInt(match[1], 10);
    return Number.isFinite(qty) && qty > 0 ? qty : null;
  }
  return null;
}

/**
 * Checks clinical formulation equivalence between prescribed medicine and candidate generic:
 * 1. Matching composition_key
 * 2. Incompatible dosage forms prevented (e.g. capsule vs tablet, liquid vs tablet)
 * 3. Modified-release (PR/SR/ER/CR) formulations cannot be substituted by immediate-release
 * 4. Pack quantity safeguards: candidate pack cannot be smaller than prescribed pack
 */
export function isClinicallyEquivalentForGenericSubstitution(
  prescribed: MockMedicine,
  candidate: MockMedicine
): boolean {
  // 1. Exact composition key match
  if (prescribed.composition_key !== candidate.composition_key) {
    return false;
  }

  // 2. Dosage form compatibility
  const prescribedForm = getDosageFormCategory(prescribed);
  const candidateForm = getDosageFormCategory(candidate);
  if (prescribedForm !== "other" && candidateForm !== "other" && prescribedForm !== candidateForm) {
    return false;
  }

  // 3. Release mechanism compatibility (e.g. PR capsule cannot match immediate-release tablet)
  const prescribedIsModified = isModifiedReleaseFormulation(prescribed);
  const candidateIsModified = isModifiedReleaseFormulation(candidate);
  if (prescribedIsModified !== candidateIsModified) {
    return false;
  }

  // 4. Pack quantity safeguard: candidate cannot deliver fewer units than prescribed
  const prescribedPack = parsePackQuantity(prescribed.pack_size);
  const candidatePack = parsePackQuantity(candidate.pack_size);
  if (prescribedPack !== null && candidatePack !== null) {
    if (candidatePack < prescribedPack) {
      return false;
    }
  }

  return true;
}

/**
 * Core clinical matching function for a single medicine request at a single pharmacy.
 *
 * STRICT CLINICAL & PATIENT-CONFIRMATION GUARDRAILS:
 * 1. NTI Safety: If isNti is true (or medicine is NTI), matches ONLY the exact requested UUID.
 *    Never substitutes by salt, never replaces with generic, never returns a different SKU under ANY flag or mode.
 *    If exact UUID is out of stock, returns null (unmatched at this pharmacy).
 * 2. Generic Saver Mode Exception:
 *    - Only active if explicitly requested via exploreGenericAlternatives = true.
 *    - Never explores alternatives for NTI drugs.
 *    - Looks for in-stock Jan Aushadhi generics that are clinically equivalent (matching dosage form,
 *      release profile, and pack quantity).
 *    - If found, returns quote retaining requested_medicine_id with quoted_medicine_id = alternative ID and is_alternative = true.
 *    - If no clinically equivalent generic alternative is in stock, falls back to exact prescribed medicine if in stock.
 * 3. Normal Fulfillment (Default across all standard plan modes):
 *    - Matches ONLY the exact requested medicine_id received in PlanRequest.
 *    - Does NOT silently replace or substitute, even if allowAlternative = true was passed.
 *    - If exact medicine is unavailable at this pharmacy, returns null (no silent substitution).
 */
export function matchMedicineForShop(
  shop: BhopalPharmacy,
  requestedMedicineId: string,
  options?: MatchShopMedicineOptions
): MockQuotedMedicine | null {
  const reqMed = getMockMedicineById(requestedMedicineId);
  if (!reqMed) return null;

  const isNti = Boolean(options?.isNti || reqMed.is_nti);

  let packCount = 1;
  let needsVerification = false;
  if (options?.calculatedPacks && options.calculatedPacks > 0) {
    packCount = options.calculatedPacks;
    needsVerification = Boolean(options.needsPharmacistVerification);
  } else if (options?.prescribedQuantity && options.prescribedQuantity > 0) {
    const packInfo = calculateRequiredPacks(
      options.prescribedQuantity,
      options.quantityUnit,
      reqMed.pack_size
    );
    packCount = packInfo.packCount;
    needsVerification = packInfo.needsPharmacistVerification;
  }

  // --------------------------------------------------------------------------
  // Rule 1: NTI Strict Match (Never substitute under ANY circumstances or mode)
  // --------------------------------------------------------------------------
  if (isNti) {
    const inStock = isMedicineInStockAtShop(shop, reqMed);
    if (!inStock) return null;
    return calculateQuotation(
      shop,
      reqMed,
      reqMed,
      false,
      packCount,
      options?.prescribedQuantity,
      options?.quantityUnit,
      needsVerification
    );
  }

  // --------------------------------------------------------------------------
  // Rule 2: Generic Saver Mode Exception (Explicit optimizer comparison proposal)
  // --------------------------------------------------------------------------
  if (options?.exploreGenericAlternatives) {
    const compKey = options.compositionKey || reqMed.composition_key;
    const sameSaltCandidates = getMockMedicinesByCompositionKey(compKey);

    // Look for in-stock Jan Aushadhi generic equivalents meeting clinical formulation & pack safeguards
    const inStockGenerics = sameSaltCandidates
      .filter(
        (m) =>
          m.is_jan_aushadhi &&
          isClinicallyEquivalentForGenericSubstitution(reqMed, m) &&
          isMedicineInStockAtShop(shop, m)
      )
      .sort((a, b) => a.mrp - b.mrp);

    if (inStockGenerics.length > 0) {
      const bestGeneric = inStockGenerics[0];
      const isAlt = bestGeneric.id !== reqMed.id;
      let effectivePackCount = packCount;
      let effectiveNeedsVerif = needsVerification;
      if (isAlt && options?.prescribedQuantity && options.prescribedQuantity > 0) {
        const altPackInfo = calculateRequiredPacks(
          options.prescribedQuantity,
          options.quantityUnit,
          bestGeneric.pack_size
        );
        effectivePackCount = altPackInfo.packCount;
        effectiveNeedsVerif = altPackInfo.needsPharmacistVerification;
      }
      return calculateQuotation(
        shop,
        reqMed,
        bestGeneric,
        isAlt,
        effectivePackCount,
        options?.prescribedQuantity,
        options?.quantityUnit,
        effectiveNeedsVerif
      );
    }

    // If no clinically equivalent generic is available at this shop, fallback to exact medicine if in stock
    const exactInStock = isMedicineInStockAtShop(shop, reqMed);
    if (exactInStock) {
      return calculateQuotation(
        shop,
        reqMed,
        reqMed,
        false,
        packCount,
        options?.prescribedQuantity,
        options?.quantityUnit,
        needsVerification
      );
    }

    return null;
  }

  // --------------------------------------------------------------------------
  // Rule 3: Normal Fulfillment (Exact medicine_id match only)
  // Strict P2 confirmation boundary: allowAlternative alone must NOT cause autonomous substitution.
  // If exact medicine is unavailable, return null (unmatched at this pharmacy).
  // --------------------------------------------------------------------------
  const exactInStock = isMedicineInStockAtShop(shop, reqMed);
  if (!exactInStock) {
    return null;
  }

  return calculateQuotation(
    shop,
    reqMed,
    reqMed,
    false,
    packCount,
    options?.prescribedQuantity,
    options?.quantityUnit,
    needsVerification
  );
}
