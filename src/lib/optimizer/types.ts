/**
 * src/lib/optimizer/types.ts
 *
 * Internal optimizer domain types and re-exported shared public contracts.
 * Reuses existing contracts from `src/types/contracts.ts` without duplication.
 *
 * Owner: P3 (Shops, Optimizer & Pharmacist Operations Owner)
 * Scope: Internal optimizer calculations, single-shop & split-cart candidate modeling.
 */

import type {
  PlanMode,
  PlanRequest,
  PlanResponse,
  PharmacyPlan,
  PlanStop,
  QuotedItem,
  StockSource,
} from "../../types/contracts";

// ============================================================================
// Public Shared Contracts Re-export (Zero Duplication)
// ============================================================================
export type {
  PlanMode,
  PlanRequest,
  PlanResponse,
  PharmacyPlan,
  PlanStop,
  QuotedItem,
  StockSource,
};

// ============================================================================
// Geographic & Spatial Types
// ============================================================================

/**
 * 2D Geographic coordinate in WGS84 decimal degrees.
 */
export interface Coordinate {
  lat: number;
  lng: number;
}

// ============================================================================
// Internal Optimizer Working Types
// ============================================================================

/**
 * Item-level quotation evaluation for a requested medicine at a single pharmacy.
 */
export interface ShopItemQuote {
  requested_medicine_id: string;
  is_available: boolean;
  quote: QuotedItem | null;
  savings: number;
}

/**
 * Aggregated quotation result for a single pharmacy covering all or a subset of requested items.
 */
export interface ShopQuoteSummary {
  shop_id: string;
  shop_name: string;
  shop_type: "chemist" | "jan_aushadhi";
  address: string;
  lat: number;
  lng: number;
  distance_km: number;
  reliability_score: number;
  items: QuotedItem[];
  fulfilled_medicine_ids: string[];
  missing_medicine_ids: string[];
  stop_subtotal: number;
  total_mrp: number;
  total_savings: number;
  is_full_match: boolean;
}

/**
 * Candidate single-pharmacy plan fulfilling 100% of requested items at one shop.
 */
export interface SingleShopCandidate {
  shop_summary: ShopQuoteSummary;
  total_mrp: number;
  final_price: number;
  savings: number;
  total_distance_km: number;
  stops: PlanStop[];
}

/**
 * Candidate two-pharmacy plan fulfilling 100% of requested items partitioned across two shops.
 */
export interface SplitShopCandidate {
  primary_shop_summary: ShopQuoteSummary;
  secondary_shop_summary: ShopQuoteSummary;
  total_mrp: number;
  final_price: number;
  savings: number;
  total_distance_km: number;
  stops: PlanStop[];
}

import type {
  BhopalPharmacy,
  MatchShopMedicineOptions,
  MockMedicine,
  MockQuotedMedicine,
} from "./mock-data-provider";

/**
 * Pluggable data provider for the pharmacy optimizer (live Supabase or mock unit tests).
 */
export interface OptimizerDataProvider {
  getMedicineById: (medicineId: string) => MockMedicine | null;
  matchMedicineForShop: (
    shop: BhopalPharmacy,
    requestedMedicineId: string,
    options?: MatchShopMedicineOptions
  ) => MockQuotedMedicine | null;
}

/**
 * Configurable weights for scoring candidate plans in "best_balanced" mode.
 */
export interface OptimizerWeights {
  price_weight: number;
  distance_weight: number;
  reliability_weight: number;
  split_penalty_weight: number;
}
