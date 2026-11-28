/**
 * src/lib/optimizer/split-cart-evaluator.ts
 *
 * Two-pharmacy split-cart combination engine for RxBridge.
 * Evaluates pairs of pharmacies to fulfill 100% of a patient's prescription
 * when no single pharmacy has all medicines in stock (or for multi-stop optimization).
 *
 * Guarantees:
 * 1. Independent prescription line item tracking by index (preserves duplicate medicine UUIDs).
 * 2. Unordered pair enumeration with zero self-pairing (i < j).
 * 3. Exact line assignment: each line item is fulfilled by exactly one pharmacy.
 * 4. Price-optimal line arbitration: if both stock an item, assigns to lower final_price.
 * 5. Deterministic tie-breaking for equal prices (distance to user, then stable shop ID).
 * 6. Valid split requirements: rejects incomplete pairs and trivial pairs (0 items at one shop).
 * 7. Traversal order optimization: visits closer pharmacy first (Stop 1 = closer, Stop 2 = farther).
 * 8. Two-leg route distances: Stop 1 = User -> Stop 1, Stop 2 = Stop 1 -> Stop 2.
 * 9. Strict clinical locks: NTI medicines are never substituted under any flag or mode.
 * 10. Explicit Generic Saver exploration (only when exploreGenericAlternatives = true).
 * 11. Full monetary consistency and rounding to 2 decimal places.
 *
 * Owner: P3 (Shops, Optimizer & Pharmacist Operations Owner)
 */

import {
  type BhopalPharmacy,
  type MockQuotedMedicine,
  getMockMedicineById,
  matchMedicineForShop,
} from "./mock-data-provider";
import { calculateHaversineDistance, isValidCoordinate } from "./distance";
import type {
  PlanRequest,
  PlanStop,
  QuotedItem,
  ShopQuoteSummary,
  SplitShopCandidate,
} from "./types";
import type { EvaluateShopOptions } from "./single-shop-evaluator";

export interface SplitCartOptions extends EvaluateShopOptions {
  /**
   * Optional maximum search radius in kilometers.
   * If provided, each pharmacy's direct distance from the patient must be <= maxRadiusKm.
   */
  maxRadiusKm?: number;
}

/**
 * Converts an internal MockQuotedMedicine quote into the public QuotedItem contract.
 */
function toQuotedItem(quote: MockQuotedMedicine): QuotedItem {
  return {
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
}

/**
 * Finds all valid, non-trivial 2-pharmacy split cart candidates that together
 * fulfill 100% of the requested prescription items.
 *
 * @param shops - Array of available BhopalPharmacy records
 * @param request - Patient PlanRequest containing coordinates and requested items
 * @param options - Options including exploreGenericAlternatives and maxRadiusKm
 * @returns Array of valid SplitShopCandidate objects covering 100% of items
 */
export function findSplitCartCombinations(
  shops: BhopalPharmacy[],
  request: PlanRequest,
  options?: SplitCartOptions
): SplitShopCandidate[] {
  // 1. Boundary Guards: requires at least 2 requested items and at least 2 pharmacies
  if (!request?.items || !Array.isArray(request.items) || request.items.length < 2) {
    return [];
  }
  if (!shops || !Array.isArray(shops) || shops.length < 2) {
    return [];
  }

  // 2. Validate user coordinates
  if (!isValidCoordinate(request.user_lat, request.user_lng)) {
    throw new RangeError(
      `Invalid user coordinates in PlanRequest: lat=${request.user_lat}, lng=${request.user_lng}`
    );
  }

  // 3. Validate maxRadiusKm if supplied
  if (options?.maxRadiusKm !== undefined) {
    if (
      typeof options.maxRadiusKm !== "number" ||
      !Number.isFinite(options.maxRadiusKm) ||
      options.maxRadiusKm < 0
    ) {
      throw new RangeError(
        `Invalid maxRadiusKm: expected non-negative finite number, received ${options.maxRadiusKm}`
      );
    }
  }

  // 4. Pre-filter shops by coordinates and optional radius
  const eligibleShops: BhopalPharmacy[] = [];
  const distToUser = new Map<string, number>();

  for (const shop of shops) {
    if (!isValidCoordinate(shop.lat, shop.lng)) {
      throw new RangeError(
        `Invalid shop coordinates for shop ${shop.id} (${shop.name}): lat=${shop.lat}, lng=${shop.lng}`
      );
    }

    const dUser = calculateHaversineDistance(
      request.user_lat,
      request.user_lng,
      shop.lat,
      shop.lng
    );

    // Apply maxRadiusKm to each pharmacy's direct distance from the patient
    if (options?.maxRadiusKm !== undefined && dUser > options.maxRadiusKm) {
      continue;
    }

    distToUser.set(shop.id, dUser);
    eligibleShops.push(shop);
  }

  if (eligibleShops.length < 2) {
    return [];
  }

  const getMedById = options?.dataProvider?.getMedicineById ?? getMockMedicineById;
  const matchMedForShop = options?.dataProvider?.matchMedicineForShop ?? matchMedicineForShop;

  // 5. Pre-fetch catalog medicines for all request items
  const reqMeds = request.items.map((item) => getMedById(item.medicine_id));
  // If any requested medicine is missing from the catalog, no pair can fulfill it
  if (reqMeds.some((m) => m === null)) {
    return [];
  }

  // 6. Pre-evaluate item quotes for each eligible shop across all requested line items
  // quotesByShop[shopId][lineIndex] = MockQuotedMedicine | null
  const quotesByShop = new Map<string, (MockQuotedMedicine | null)[]>();

  for (const shop of eligibleShops) {
    const shopQuotes: (MockQuotedMedicine | null)[] = [];
    for (let k = 0; k < request.items.length; k++) {
      const item = request.items[k];
      const q = matchMedForShop(shop, item.medicine_id, {
        isNti: item.is_nti,
        compositionKey: item.composition_key,
        allowAlternative: item.allow_alternative,
        exploreGenericAlternatives: options?.exploreGenericAlternatives === true,
        prescribedQuantity: item.prescribed_quantity,
        quantityUnit: item.quantity_unit,
        calculatedPacks: item.calculated_packs,
        needsPharmacistVerification: item.needs_pharmacist_verification,
      });
      shopQuotes.push(q);
    }
    quotesByShop.set(shop.id, shopQuotes);
  }

  const candidates: SplitShopCandidate[] = [];

  // 7. Enumerate unique unordered pharmacy pairs (i < j)
  for (let i = 0; i < eligibleShops.length; i++) {
    const shopA = eligibleShops[i];
    const quotesA = quotesByShop.get(shopA.id)!;

    for (let j = i + 1; j < eligibleShops.length; j++) {
      const shopB = eligibleShops[j];
      const quotesB = quotesByShop.get(shopB.id)!;

      // Defensive guard against identical shop
      if (shopA.id === shopB.id) continue;

      const assignedA: { quote: MockQuotedMedicine; lineIndex: number }[] = [];
      const assignedB: { quote: MockQuotedMedicine; lineIndex: number }[] = [];
      let pairValid = true;

      // 8. Allocate each prescription line item k exactly once
      for (let k = 0; k < request.items.length; k++) {
        const qA = quotesA[k];
        const qB = quotesB[k];

        if (!qA && !qB) {
          // Unfulfilled item: pair cannot cover 100% of cart
          pairValid = false;
          break;
        }

        if (qA && !qB) {
          assignedA.push({ quote: qA, lineIndex: k });
        } else if (!qA && qB) {
          assignedB.push({ quote: qB, lineIndex: k });
        } else if (qA && qB) {
          // Both stock the item: arbitrate by lower final price
          if (qA.final_price < qB.final_price) {
            assignedA.push({ quote: qA, lineIndex: k });
          } else if (qB.final_price < qA.final_price) {
            assignedB.push({ quote: qB, lineIndex: k });
          } else {
            // Equal price tie-break: closer shop to user, then stable shop ID
            const dA = distToUser.get(shopA.id)!;
            const dB = distToUser.get(shopB.id)!;
            if (dA < dB) {
              assignedA.push({ quote: qA, lineIndex: k });
            } else if (dB < dA) {
              assignedB.push({ quote: qB, lineIndex: k });
            } else {
              if (shopA.id.localeCompare(shopB.id) <= 0) {
                assignedA.push({ quote: qA, lineIndex: k });
              } else {
                assignedB.push({ quote: qB, lineIndex: k });
              }
            }
          }
        }
      }

      if (!pairValid) continue;

      // 9. Reject trivial combinations where either pharmacy receives 0 items
      if (assignedA.length === 0 || assignedB.length === 0) continue;

      // 10. Route and Stop Order: visit closer pharmacy first
      const distA = distToUser.get(shopA.id)!;
      const distB = distToUser.get(shopB.id)!;

      let stop1Shop: BhopalPharmacy;
      let stop2Shop: BhopalPharmacy;
      let stop1Assigned: typeof assignedA;
      let stop2Assigned: typeof assignedB;

      if (distA < distB) {
        stop1Shop = shopA;
        stop2Shop = shopB;
        stop1Assigned = assignedA;
        stop2Assigned = assignedB;
      } else if (distB < distA) {
        stop1Shop = shopB;
        stop2Shop = shopA;
        stop1Assigned = assignedB;
        stop2Assigned = assignedA;
      } else {
        // Equal distance: tie-break by stable shop ID
        if (shopA.id.localeCompare(shopB.id) <= 0) {
          stop1Shop = shopA;
          stop2Shop = shopB;
          stop1Assigned = assignedA;
          stop2Assigned = assignedB;
        } else {
          stop1Shop = shopB;
          stop2Shop = shopA;
          stop1Assigned = assignedB;
          stop2Assigned = assignedA;
        }
      }

      // Calculate route legs
      const rawLeg1 = calculateHaversineDistance(
        request.user_lat,
        request.user_lng,
        stop1Shop.lat,
        stop1Shop.lng
      );
      const rawLeg2 = calculateHaversineDistance(
        stop1Shop.lat,
        stop1Shop.lng,
        stop2Shop.lat,
        stop2Shop.lng
      );

      const stop1Dist = Number(rawLeg1.toFixed(2));
      const stop2Dist = Number(rawLeg2.toFixed(2));
      const totalDist = Number((stop1Dist + stop2Dist).toFixed(2));

      // Construct QuotedItems and calculate stop totals
      const stop1Items = stop1Assigned.map((a) => toQuotedItem(a.quote));
      const stop1Subtotal = Number(
        stop1Items.reduce((sum, item) => sum + item.final_price, 0).toFixed(2)
      );
      const stop1Savings = Number(
        stop1Assigned.reduce((sum, a) => sum + a.quote.savings, 0).toFixed(2)
      );
      const stop1Mrp = Number(
        stop1Assigned.reduce((sum, a) => {
          const packCount = a.quote.pack_count || 1;
          return sum + reqMeds[a.lineIndex]!.mrp * packCount;
        }, 0).toFixed(2)
      );

      const stop2Items = stop2Assigned.map((a) => toQuotedItem(a.quote));
      const stop2Subtotal = Number(
        stop2Items.reduce((sum, item) => sum + item.final_price, 0).toFixed(2)
      );
      const stop2Savings = Number(
        stop2Assigned.reduce((sum, a) => sum + a.quote.savings, 0).toFixed(2)
      );
      const stop2Mrp = Number(
        stop2Assigned.reduce((sum, a) => {
          const packCount = a.quote.pack_count || 1;
          return sum + reqMeds[a.lineIndex]!.mrp * packCount;
        }, 0).toFixed(2)
      );

      // Financial aggregates across entire split cart
      const finalPrice = Number((stop1Subtotal + stop2Subtotal).toFixed(2));
      const totalSavings = Number((stop1Savings + stop2Savings).toFixed(2));
      const totalMrp = Number((stop1Mrp + stop2Mrp).toFixed(2));

      // 11. Construct PlanStop objects
      const planStop1: PlanStop = {
        shop_id: stop1Shop.id,
        shop_name: stop1Shop.name,
        shop_type: stop1Shop.shop_type,
        address: stop1Shop.address,
        lat: stop1Shop.lat,
        lng: stop1Shop.lng,
        distance_km: stop1Dist,
        reliability_score: stop1Shop.reliability_score,
        items: stop1Items,
        stop_subtotal: stop1Subtotal,
      };

      const planStop2: PlanStop = {
        shop_id: stop2Shop.id,
        shop_name: stop2Shop.name,
        shop_type: stop2Shop.shop_type,
        address: stop2Shop.address,
        lat: stop2Shop.lat,
        lng: stop2Shop.lng,
        distance_km: stop2Dist,
        reliability_score: stop2Shop.reliability_score,
        items: stop2Items,
        stop_subtotal: stop2Subtotal,
      };

      // 12. Construct ShopQuoteSummary objects for each stop
      const primarySummary: ShopQuoteSummary = {
        shop_id: stop1Shop.id,
        shop_name: stop1Shop.name,
        shop_type: stop1Shop.shop_type,
        address: stop1Shop.address,
        lat: stop1Shop.lat,
        lng: stop1Shop.lng,
        distance_km: stop1Dist,
        reliability_score: stop1Shop.reliability_score,
        items: stop1Items,
        fulfilled_medicine_ids: stop1Assigned.map(
          (a) => request.items[a.lineIndex].medicine_id
        ),
        missing_medicine_ids: stop2Assigned.map(
          (a) => request.items[a.lineIndex].medicine_id
        ),
        stop_subtotal: stop1Subtotal,
        total_mrp: stop1Mrp,
        total_savings: stop1Savings,
        is_full_match: false,
      };

      const secondarySummary: ShopQuoteSummary = {
        shop_id: stop2Shop.id,
        shop_name: stop2Shop.name,
        shop_type: stop2Shop.shop_type,
        address: stop2Shop.address,
        lat: stop2Shop.lat,
        lng: stop2Shop.lng,
        distance_km: stop2Dist,
        reliability_score: stop2Shop.reliability_score,
        items: stop2Items,
        fulfilled_medicine_ids: stop2Assigned.map(
          (a) => request.items[a.lineIndex].medicine_id
        ),
        missing_medicine_ids: stop1Assigned.map(
          (a) => request.items[a.lineIndex].medicine_id
        ),
        stop_subtotal: stop2Subtotal,
        total_mrp: stop2Mrp,
        total_savings: stop2Savings,
        is_full_match: false,
      };

      candidates.push({
        primary_shop_summary: primarySummary,
        secondary_shop_summary: secondarySummary,
        total_mrp: totalMrp,
        final_price: finalPrice,
        savings: totalSavings,
        total_distance_km: totalDist,
        stops: [planStop1, planStop2],
      });
    }
  }

  return candidates;
}
