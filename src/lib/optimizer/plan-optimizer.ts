/**
 * src/lib/optimizer/plan-optimizer.ts
 *
 * Five-mode pharmacy plan optimization engine for RxBridge.
 * Evaluates patient PlanRequests against all active pharmacies and generates
 * deterministic, ranked PharmacyPlan results across five distinct modes:
 *
 * 1. cheapest: Minimizes patient out-of-pocket expenditure (final_price).
 * 2. nearest: Minimizes total travel distance (total_distance_km).
 * 3. generic_saver: Maximizes patient savings via bioequivalent Jan Aushadhi generic discovery.
 * 4. fewest_stops: Prioritizes single-trip convenience (1 stop < 2 stops).
 * 5. best_balanced: Multi-criteria compromise between price (40%), distance (30%),
 *                   reliability (20%), and stop convenience (10%).
 *
 * Guarantees:
 * - Independent candidate pool generation (Standard vs Generic Saver).
 * - Generic Saver substitutions are strictly isolated to `generic_saver` mode.
 * - NTI medicines are NEVER substituted under any condition, flag, or mode.
 * - Full 100% prescription fulfillment required for all emitted plans.
 * - Clean canonical mode ordering and lossless contract mapping.
 * - Accurate unmatched medicine discovery without false negatives.
 *
 * Owner: P3 (Shops, Optimizer & Pharmacist Operations Owner)
 */

import {
  type BhopalPharmacy,
  matchMedicineForShop,
} from "./mock-data-provider";
import { calculateHaversineDistance, isValidCoordinate } from "./distance";
import {
  evaluateShopForPlan,
  shopSummaryToPlanStop,
} from "./single-shop-evaluator";
import { findSplitCartCombinations } from "./split-cart-evaluator";
import type {
  OptimizerDataProvider,
  PlanMode,
  PlanRequest,
  PlanResponse,
  PharmacyPlan,
  PlanStop,
  ShopQuoteSummary,
  SplitShopCandidate,
} from "./types";

/**
 * Options for configuring pharmacy plan optimization.
 */
export interface OptimizeOptions {
  /**
   * Optional maximum search radius in kilometers.
   * If provided, each participating pharmacy must be within maxRadiusKm from the patient.
   */
  maxRadiusKm?: number;

  /**
   * Optional subset of plan modes to evaluate.
   * If omitted, all five canonical modes are evaluated.
   */
  modes?: PlanMode[];

  /**
   * Optional pluggable data provider (live Supabase inventory vs mock provider).
   */
  dataProvider?: OptimizerDataProvider;
}

/**
 * Canonical ordering of the five public PlanModes.
 */
export const CANONICAL_MODES: readonly PlanMode[] = [
  "cheapest",
  "nearest",
  "generic_saver",
  "fewest_stops",
  "best_balanced",
] as const;

const VALID_MODES = new Set<string>(CANONICAL_MODES);

/**
 * Normalized internal candidate representation for deterministic ranking.
 */
interface InternalCandidate {
  stops: PlanStop[];
  total_mrp: number;
  final_price: number;
  savings: number;
  total_distance_km: number;
  stop_count: number;
  reliability_score: number;
  actual_alternative_count: number;
  stable_shop_ids: string;
}

/**
 * Converts a 100% matched ShopQuoteSummary into an internal candidate.
 */
function toInternalCandidateFromSummary(summary: ShopQuoteSummary): InternalCandidate {
  const planStop = shopSummaryToPlanStop(summary);
  const actualAlternativeCount = summary.items.filter(
    (it) => it.is_alternative === true
  ).length;

  return {
    stops: [planStop],
    total_mrp: summary.total_mrp,
    final_price: summary.stop_subtotal,
    savings: summary.total_savings,
    total_distance_km: summary.distance_km,
    stop_count: 1,
    reliability_score: summary.reliability_score,
    actual_alternative_count: actualAlternativeCount,
    stable_shop_ids: summary.shop_id,
  };
}

/**
 * Converts a 100% matched SplitShopCandidate into an internal candidate.
 * Two-stop reliability is calculated as the item-count-weighted average across both stops.
 */
function toInternalCandidateFromSplit(split: SplitShopCandidate): InternalCandidate {
  const stop1 = split.stops[0];
  const stop2 = split.stops[1];
  const count1 = stop1.items.length;
  const count2 = stop2.items.length;
  const totalCount = count1 + count2;

  const weightedReliability =
    totalCount > 0
      ? (stop1.reliability_score * count1 + stop2.reliability_score * count2) / totalCount
      : (stop1.reliability_score + stop2.reliability_score) / 2;

  const actualAlternativeCount =
    stop1.items.filter((it) => it.is_alternative === true).length +
    stop2.items.filter((it) => it.is_alternative === true).length;

  // Stable canonical shop ID representation sorted lexicographically
  const stableShopIds = [stop1.shop_id, stop2.shop_id].sort().join(":");

  return {
    stops: split.stops,
    total_mrp: split.total_mrp,
    final_price: split.final_price,
    savings: split.savings,
    total_distance_km: split.total_distance_km,
    stop_count: 2,
    reliability_score: Number(weightedReliability.toFixed(4)),
    actual_alternative_count: actualAlternativeCount,
    stable_shop_ids: stableShopIds,
  };
}

/**
 * Mode 1: cheapest
 * Minimizes patient final price.
 * Tie-breakers: distance asc -> stop_count asc -> reliability desc -> stable shop IDs.
 */
function selectCheapest(candidates: InternalCandidate[]): InternalCandidate | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => {
    if (a.final_price !== b.final_price) {
      return a.final_price - b.final_price;
    }
    if (a.total_distance_km !== b.total_distance_km) {
      return a.total_distance_km - b.total_distance_km;
    }
    if (a.stop_count !== b.stop_count) {
      return a.stop_count - b.stop_count;
    }
    if (a.reliability_score !== b.reliability_score) {
      return b.reliability_score - a.reliability_score;
    }
    return a.stable_shop_ids.localeCompare(b.stable_shop_ids);
  });
  return sorted[0];
}

/**
 * Mode 2: nearest
 * Minimizes total travel distance.
 * Tie-breakers: final_price asc -> stop_count asc -> reliability desc -> stable shop IDs.
 */
function selectNearest(candidates: InternalCandidate[]): InternalCandidate | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => {
    if (a.total_distance_km !== b.total_distance_km) {
      return a.total_distance_km - b.total_distance_km;
    }
    if (a.final_price !== b.final_price) {
      return a.final_price - b.final_price;
    }
    if (a.stop_count !== b.stop_count) {
      return a.stop_count - b.stop_count;
    }
    if (a.reliability_score !== b.reliability_score) {
      return b.reliability_score - a.reliability_score;
    }
    return a.stable_shop_ids.localeCompare(b.stable_shop_ids);
  });
  return sorted[0];
}

/**
 * Mode 3: generic_saver
 * Maximizes savings via Jan Aushadhi generic substitution from the Generic Saver candidate pool.
 * Tie-breakers: actual_alternative_count desc -> distance asc -> stop_count asc -> stable shop IDs.
 */
function selectGenericSaver(candidates: InternalCandidate[]): InternalCandidate | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => {
    if (a.savings !== b.savings) {
      return b.savings - a.savings;
    }
    if (a.actual_alternative_count !== b.actual_alternative_count) {
      return b.actual_alternative_count - a.actual_alternative_count;
    }
    if (a.total_distance_km !== b.total_distance_km) {
      return a.total_distance_km - b.total_distance_km;
    }
    if (a.stop_count !== b.stop_count) {
      return a.stop_count - b.stop_count;
    }
    return a.stable_shop_ids.localeCompare(b.stable_shop_ids);
  });
  return sorted[0];
}

/**
 * Mode 4: fewest_stops
 * Minimizes trips by prioritizing single-stop over two-stop routes.
 * Tie-breakers: final_price asc -> distance asc -> reliability desc -> stable shop IDs.
 */
function selectFewestStops(candidates: InternalCandidate[]): InternalCandidate | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => {
    if (a.stop_count !== b.stop_count) {
      return a.stop_count - b.stop_count;
    }
    if (a.final_price !== b.final_price) {
      return a.final_price - b.final_price;
    }
    if (a.total_distance_km !== b.total_distance_km) {
      return a.total_distance_km - b.total_distance_km;
    }
    if (a.reliability_score !== b.reliability_score) {
      return b.reliability_score - a.reliability_score;
    }
    return a.stable_shop_ids.localeCompare(b.stable_shop_ids);
  });
  return sorted[0];
}

/**
 * Mode 5: best_balanced
 * Multi-criteria weighted compromise.
 *
 * Product Weighting Model (MVP choices, not scientifically validated constants):
 * - Price: 40% (0.40)
 * - Distance: 30% (0.30)
 * - Reliability: 20% (0.20)
 * - Stop convenience: 10% (0.10) [1 stop = 1.0, 2 stops = 0.70]
 *
 * Normalizes price and distance across the standard candidate pool via min-max normalization.
 * Higher normalized scores represent better outcomes.
 *
 * Tie-breakers: final_price asc -> distance asc -> stable shop IDs.
 */
function selectBestBalanced(candidates: InternalCandidate[]): InternalCandidate | null {
  if (candidates.length === 0) return null;

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  let minDistance = Infinity;
  let maxDistance = -Infinity;

  for (const c of candidates) {
    if (c.final_price < minPrice) minPrice = c.final_price;
    if (c.final_price > maxPrice) maxPrice = c.final_price;
    if (c.total_distance_km < minDistance) minDistance = c.total_distance_km;
    if (c.total_distance_km > maxDistance) maxDistance = c.total_distance_km;
  }

  const scored = candidates.map((candidate) => {
    const priceScore =
      maxPrice === minPrice
        ? 1.0
        : (maxPrice - candidate.final_price) / (maxPrice - minPrice);

    const distanceScore =
      maxDistance === minDistance
        ? 1.0
        : (maxDistance - candidate.total_distance_km) / (maxDistance - minDistance);

    const reliabilityScore = candidate.reliability_score / 100;
    const stopScore = candidate.stop_count === 1 ? 1.0 : 0.70;

    const score =
      0.40 * priceScore +
      0.30 * distanceScore +
      0.20 * reliabilityScore +
      0.10 * stopScore;

    return { candidate, score };
  });

  scored.sort((a, b) => {
    const diff = b.score - a.score;
    if (Math.abs(diff) > 1e-9) {
      return diff;
    }
    if (a.candidate.final_price !== b.candidate.final_price) {
      return a.candidate.final_price - b.candidate.final_price;
    }
    if (a.candidate.total_distance_km !== b.candidate.total_distance_km) {
      return a.candidate.total_distance_km - b.candidate.total_distance_km;
    }
    return a.candidate.stable_shop_ids.localeCompare(b.candidate.stable_shop_ids);
  });

  return scored[0].candidate;
}

/**
 * Optimizes pharmacy plans for a patient's prescription request across five modes.
 *
 * @param shops - Array of available BhopalPharmacy records
 * @param request - Patient PlanRequest containing user coordinates and requested items
 * @param options - Optional optimization options (maxRadiusKm, modes)
 * @returns PlanResponse containing ranked PharmacyPlan results and unmatched medicine IDs
 */
export function optimizePharmacyPlans(
  shops: BhopalPharmacy[],
  request: PlanRequest,
  options?: OptimizeOptions
): PlanResponse {
  // 1. Validate user coordinates
  if (!isValidCoordinate(request.user_lat, request.user_lng)) {
    throw new RangeError(
      `Invalid user coordinates in PlanRequest: lat=${request.user_lat}, lng=${request.user_lng}`
    );
  }

  // 2. Validate maxRadiusKm if supplied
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

  // 3. Validate options.modes if supplied
  if (options?.modes !== undefined) {
    if (!Array.isArray(options.modes)) {
      throw new TypeError("options.modes must be an array of PlanMode");
    }
    for (const m of options.modes) {
      if (!VALID_MODES.has(m)) {
        throw new RangeError(
          `Invalid plan mode: "${m}". Valid modes are: ${Array.from(VALID_MODES).join(", ")}`
        );
      }
    }
  }

  // 4. Determine modes to evaluate in canonical order
  const modesToRun: PlanMode[] = options?.modes
    ? (CANONICAL_MODES.filter((m) => options.modes!.includes(m)) as PlanMode[])
    : [...CANONICAL_MODES];

  // 5. Boundary guard: empty cart
  if (!request?.items || !Array.isArray(request.items) || request.items.length === 0) {
    return {
      plans: [],
      unmatched_medicine_ids: [],
    };
  }

  // 6. Validate shop coordinates and pre-filter by radius
  const eligibleShops: BhopalPharmacy[] = [];
  if (shops && Array.isArray(shops)) {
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

      if (options?.maxRadiusKm !== undefined && dUser > options.maxRadiusKm) {
        continue;
      }

      eligibleShops.push(shop);
    }
  }

  // 7. Check for unmatched medicines across eligible shops
  // A medicine is unmatched if NO eligible pharmacy can provide a quote for it
  // in the active search pool (including generic exploration if generic_saver is active).
  const matchMedForShop = options?.dataProvider?.matchMedicineForShop ?? matchMedicineForShop;
  const unmatchedMedicineIds: string[] = [];
  const seenUnmatched = new Set<string>();
  const hasGenericSaver = modesToRun.includes("generic_saver");

  for (const item of request.items) {
    if (seenUnmatched.has(item.medicine_id)) {
      continue;
    }

    let matchedAtAnyShop = false;
    for (const shop of eligibleShops) {
      // Direct standard match check
      const quoteStd = matchMedForShop(shop, item.medicine_id, {
        isNti: item.is_nti,
        compositionKey: item.composition_key,
        allowAlternative: item.allow_alternative,
        exploreGenericAlternatives: false,
        prescribedQuantity: item.prescribed_quantity,
        quantityUnit: item.quantity_unit,
        calculatedPacks: item.calculated_packs,
        needsPharmacistVerification: item.needs_pharmacist_verification,
      });
      if (quoteStd !== null) {
        matchedAtAnyShop = true;
        break;
      }

      // If generic_saver is part of search pool, also check generic alternative
      if (hasGenericSaver) {
        const quoteGen = matchMedForShop(shop, item.medicine_id, {
          isNti: item.is_nti,
          compositionKey: item.composition_key,
          allowAlternative: item.allow_alternative,
          exploreGenericAlternatives: true,
          prescribedQuantity: item.prescribed_quantity,
          quantityUnit: item.quantity_unit,
          calculatedPacks: item.calculated_packs,
          needsPharmacistVerification: item.needs_pharmacist_verification,
        });
        if (quoteGen !== null) {
          matchedAtAnyShop = true;
          break;
        }
      }
    }

    if (!matchedAtAnyShop) {
      seenUnmatched.add(item.medicine_id);
      unmatchedMedicineIds.push(item.medicine_id);
    }
  }

  // If there are no eligible shops or no modes to run, return early
  if (eligibleShops.length === 0 || modesToRun.length === 0) {
    return {
      plans: [],
      unmatched_medicine_ids: unmatchedMedicineIds,
    };
  }

  // 8. Generate Candidate Pools
  // Standard Pool: exploreGenericAlternatives = false
  const standardPool: InternalCandidate[] = [];
  const needsStandardPool = modesToRun.some((m) => m !== "generic_saver");

  if (needsStandardPool) {
    // 8a. Complete single-shop candidates
    for (const shop of eligibleShops) {
      const summary = evaluateShopForPlan(shop, request, {
        exploreGenericAlternatives: false,
        dataProvider: options?.dataProvider,
      });
      if (summary.is_full_match) {
        standardPool.push(toInternalCandidateFromSummary(summary));
      }
    }

    // 8b. Two-shop split candidates
    const splitCandidates = findSplitCartCombinations(eligibleShops, request, {
      exploreGenericAlternatives: false,
      maxRadiusKm: options?.maxRadiusKm,
      dataProvider: options?.dataProvider,
    });
    for (const split of splitCandidates) {
      standardPool.push(toInternalCandidateFromSplit(split));
    }
  }

  // Generic Saver Pool: exploreGenericAlternatives = true
  const genericPool: InternalCandidate[] = [];
  if (hasGenericSaver) {
    // 8c. Complete single-shop candidates with generic alternatives
    for (const shop of eligibleShops) {
      const summary = evaluateShopForPlan(shop, request, {
        exploreGenericAlternatives: true,
        dataProvider: options?.dataProvider,
      });
      if (summary.is_full_match) {
        genericPool.push(toInternalCandidateFromSummary(summary));
      }
    }

    // 8d. Two-shop split candidates with generic alternatives
    const splitCandidates = findSplitCartCombinations(eligibleShops, request, {
      exploreGenericAlternatives: true,
      maxRadiusKm: options?.maxRadiusKm,
      dataProvider: options?.dataProvider,
    });
    for (const split of splitCandidates) {
      genericPool.push(toInternalCandidateFromSplit(split));
    }
  }

  // 9. Select best plan for each requested mode in canonical order
  const plans: PharmacyPlan[] = [];

  for (const mode of modesToRun) {
    let chosen: InternalCandidate | null = null;
    switch (mode) {
      case "cheapest":
        chosen = selectCheapest(standardPool);
        break;
      case "nearest":
        chosen = selectNearest(standardPool);
        break;
      case "generic_saver":
        chosen = selectGenericSaver(genericPool);
        break;
      case "fewest_stops":
        chosen = selectFewestStops(standardPool);
        break;
      case "best_balanced":
        chosen = selectBestBalanced(standardPool);
        break;
    }

    if (chosen) {
      plans.push({
        mode,
        total_mrp: Number(chosen.total_mrp.toFixed(2)),
        final_price: Number(chosen.final_price.toFixed(2)),
        savings: Number(chosen.savings.toFixed(2)),
        total_distance_km: Number(chosen.total_distance_km.toFixed(2)),
        stops: chosen.stops,
      });
    }
  }

  return {
    plans,
    unmatched_medicine_ids: unmatchedMedicineIds,
  };
}
