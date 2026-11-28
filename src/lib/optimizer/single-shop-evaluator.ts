/**
 * src/lib/optimizer/single-shop-evaluator.ts
 *
 * Single-pharmacy quotation and fulfillment evaluator for RxBridge.
 * Evaluates an entire patient PlanRequest against a single pharmacy's inventory.
 *
 * Guarantees:
 * 1. User coordinate validation using `isValidCoordinate`.
 * 2. Great-circle distance calculation via `calculateHaversineDistance`.
 * 3. Exact SKU matching in normal mode (preserves requested medicine identity).
 * 4. Strict NTI locks (never substituted in any mode, including Generic Saver).
 * 5. Explicit Generic Saver exploration (only when options.exploreGenericAlternatives = true).
 * 6. Line item independence without deduplication of duplicate requests.
 * 7. Monetary consistency:
 *    - `total_mrp`: Sum of catalog MRP of the requested medicines (patient baseline).
 *    - `stop_subtotal`: Sum of quoted final prices at this pharmacy.
 *    - `total_savings`: Actual patient savings against the requested medicines' MRP.
 * 8. Lossless conversion into public `PlanStop` contract via `shopSummaryToPlanStop`.
 *
 * Owner: P3 (Shops, Optimizer & Pharmacist Operations Owner)
 */

import {
  type BhopalPharmacy,
  getMockMedicineById,
  matchMedicineForShop,
} from "./mock-data-provider";
import { calculateHaversineDistance, isValidCoordinate } from "./distance";
import type {
  OptimizerDataProvider,
  PlanRequest,
  PlanStop,
  QuotedItem,
  ShopQuoteSummary,
} from "./types";

export interface EvaluateShopOptions {
  /**
   * Explicit Generic Saver Mode Exception:
   * When true, explores eligible Jan Aushadhi generic alternatives for non-NTI medicines.
   * In normal fulfillment modes, this must remain false or undefined.
   */
  exploreGenericAlternatives?: boolean;
  /**
   * Optional pluggable data provider (e.g. live Supabase inventory).
   */
  dataProvider?: OptimizerDataProvider;
}

/**
 * Evaluates a single pharmacy against all requested medicines in a patient's PlanRequest.
 *
 * @param shop - The Bhopal pharmacy to evaluate
 * @param request - The patient PlanRequest containing user coordinates and requested items
 * @param options - Optional evaluation parameters (e.g. exploreGenericAlternatives)
 * @returns ShopQuoteSummary with items, totals, distance, reliability, and full match status
 */
export function evaluateShopForPlan(
  shop: BhopalPharmacy,
  request: PlanRequest,
  options?: EvaluateShopOptions
): ShopQuoteSummary {
  // 1. Validate user coordinates
  if (!isValidCoordinate(request.user_lat, request.user_lng)) {
    throw new RangeError(
      `Invalid user coordinates in PlanRequest: lat=${request.user_lat}, lng=${request.user_lng}`
    );
  }

  // 2. Validate shop coordinates
  if (!isValidCoordinate(shop.lat, shop.lng)) {
    throw new RangeError(
      `Invalid shop coordinates for shop ${shop.id} (${shop.name}): lat=${shop.lat}, lng=${shop.lng}`
    );
  }

  // 3. Calculate distance from patient to pharmacy
  const rawDistance = calculateHaversineDistance(
    request.user_lat,
    request.user_lng,
    shop.lat,
    shop.lng
  );
  const distance_km = Number(rawDistance.toFixed(2));

  const items: QuotedItem[] = [];
  const fulfilled_medicine_ids: string[] = [];
  const missing_medicine_ids: string[] = [];

  let rawTotalMrp = 0;
  let rawStopSubtotal = 0;
  let rawTotalSavings = 0;

  const getMedById = options?.dataProvider?.getMedicineById ?? getMockMedicineById;
  const matchMedForShop = options?.dataProvider?.matchMedicineForShop ?? matchMedicineForShop;

  // 4. Iterate through requested line items independently
  for (const item of request.items) {
    const reqMed = getMedById(item.medicine_id);

    // If medicine is unknown in the catalog, it cannot be matched anywhere
    if (!reqMed) {
      missing_medicine_ids.push(item.medicine_id);
      continue;
    }

    const itemWithQty = item as unknown as {
      prescribed_quantity?: number | null;
      quantity_unit?: string | null;
      calculated_packs?: number | null;
      needs_pharmacist_verification?: boolean;
    };

    const quote = matchMedForShop(shop, item.medicine_id, {
      isNti: item.is_nti,
      compositionKey: item.composition_key,
      allowAlternative: item.allow_alternative,
      exploreGenericAlternatives: options?.exploreGenericAlternatives === true,
      prescribedQuantity: itemWithQty.prescribed_quantity,
      quantityUnit: itemWithQty.quantity_unit,
      calculatedPacks: itemWithQty.calculated_packs,
      needsPharmacistVerification: itemWithQty.needs_pharmacist_verification,
    });

    if (quote) {
      const quotedItem: QuotedItem = {
        requested_medicine_id: quote.requested_medicine_id,
        quoted_medicine_id: quote.quoted_medicine_id,
        quoted_brand_name: quote.quoted_brand_name,
        is_alternative: quote.is_alternative,
        is_jan_aushadhi: quote.is_jan_aushadhi,
        mrp: quote.mrp,
        final_price: quote.final_price,
        stock_source: quote.stock_source,
        quantity: quote.quantity,
        pack_count: quote.pack_count,
        quantity_unit: quote.quantity_unit,
        needs_pharmacist_verification: quote.needs_pharmacist_verification,
      };

      items.push(quotedItem);
      fulfilled_medicine_ids.push(item.medicine_id);

      // Monetary accumulation:
      // Baseline MRP is the catalog MRP of the requested medicine scaled by pack count.
      const packCount = quote.pack_count || 1;
      rawTotalMrp += reqMed.mrp * packCount;
      rawStopSubtotal += quote.final_price;
      rawTotalSavings += quote.savings;
    } else {
      missing_medicine_ids.push(item.medicine_id);
    }
  }

  const total_mrp = Number(rawTotalMrp.toFixed(2));
  const stop_subtotal = Number(rawStopSubtotal.toFixed(2));
  const total_savings = Number(rawTotalSavings.toFixed(2));
  const is_full_match = missing_medicine_ids.length === 0;

  return {
    shop_id: shop.id,
    shop_name: shop.name,
    shop_type: shop.shop_type,
    address: shop.address,
    lat: shop.lat,
    lng: shop.lng,
    distance_km,
    reliability_score: shop.reliability_score,
    items,
    fulfilled_medicine_ids,
    missing_medicine_ids,
    stop_subtotal,
    total_mrp,
    total_savings,
    is_full_match,
  };
}

/**
 * Converts an evaluated ShopQuoteSummary into a standard public PlanStop contract.
 *
 * @param summary - The evaluated ShopQuoteSummary
 * @returns PlanStop matching shared contracts exactly
 */
export function shopSummaryToPlanStop(summary: ShopQuoteSummary): PlanStop {
  return {
    shop_id: summary.shop_id,
    shop_name: summary.shop_name,
    shop_type: summary.shop_type,
    address: summary.address,
    lat: summary.lat,
    lng: summary.lng,
    distance_km: Number(summary.distance_km.toFixed(2)),
    reliability_score: summary.reliability_score,
    items: summary.items,
    stop_subtotal: Number(summary.stop_subtotal.toFixed(2)),
  };
}
