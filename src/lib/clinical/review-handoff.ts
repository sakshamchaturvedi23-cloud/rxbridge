/**
 * src/lib/clinical/review-handoff.ts
 *
 * Pure P2-to-P3 review confirmation & PlanRequest validation helpers.
 * Guarantees:
 * - Non-UUID temporary IDs (`temp_id`, custom drugs) never enter `ConfirmedMedicine.medicine_id` or `PlanRequest`.
 * - NTI drugs strictly lock `selected_alternative_id = null` and `allow_alternative = false`.
 * - Uses `confirmedMedicinesToPlanItems()` from `src/types/contracts.ts` without modifying shared contracts.
 *
 * Owner: P2 (AI Extraction, Clinical Rules & Data Owner)
 */

import {
  confirmedMedicinesToPlanItems,
  type ConfirmedMedicine,
  type PlanRequest,
  type SafetyFlag,
} from "@/types/contracts";
export { confirmedMedicinesToPlanItems };
import { isNtiComposition, isScheduleHComposition } from "./nti-list";
import { CLINICAL_DISCLAIMERS } from "./safety-check";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidMedicineUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export interface ReviewHandoffRowInput {
  temp_id: string;
  matched_medicine_id: string | null;
  brand_name: string;
  composition_display: string | null;
  composition_key: string | null;
  dose: string | null;
  mrp: number;
  is_nti: boolean;
  is_schedule_h: boolean;
  is_custom: boolean;
  custom_strength?: string;
  isConfirmed: boolean;
  selected_alternative_id: string | null;
  alternativesGroup?: {
    janAushadhiOptions?: Array<{ id: string; brand_name: string; mrp: number }>;
    lowerPriceAlternatives?: Array<{ id: string; brand_name: string; mrp: number }>;
  } | null;
  quantity?: number | null;
  quantity_unit?: string | null;
  pack_count?: number | null;
  needs_pharmacist_verification?: boolean;
}

/**
 * Ensures NTI & Schedule H safety flags are present on a review row alongside any
 * allergy/condition/interaction flags from `/api/extract` or `/api/safety`.
 */
export function mergeRowClinicalSafetyFlags(
  existingFlags: SafetyFlag[] | undefined,
  opts: {
    brand_name: string;
    composition_display?: string | null;
    composition_key?: string | null;
    is_nti: boolean;
    is_schedule_h: boolean;
  }
): { isNti: boolean; isScheduleH: boolean; safetyFlags: SafetyFlag[] } {
  const compText = opts.composition_display || opts.composition_key || "";
  const isNti =
    Boolean(opts.is_nti) ||
    isNtiComposition(compText) ||
    isNtiComposition(opts.brand_name);
  const isScheduleH =
    Boolean(opts.is_schedule_h) || isNti || isScheduleHComposition(compText);

  const flags = [...(existingFlags ?? [])];

  if (isNti && !flags.some((f) => f.category === "nti_lock")) {
    flags.push({
      severity: "amber",
      category: "nti_lock",
      message:
        "Narrow Therapeutic Index medicine detected. Brand substitution is clinically locked.",
      disclaimer: CLINICAL_DISCLAIMERS.nti_lock,
    });
  }

  if (isScheduleH && !flags.some((f) => f.category === "schedule_h")) {
    flags.push({
      severity: "amber",
      category: "schedule_h",
      message:
        "Schedule H prescription drug. Valid prescription & pharmacist verification required.",
      disclaimer: CLINICAL_DISCLAIMERS.schedule_h,
    });
  }

  return { isNti, isScheduleH, safetyFlags: flags };
}

/**
 * Transforms confirmed review rows into strict `ConfirmedMedicine[]` for P3 `/api/plans`,
 * filtering out unlinked/custom rows that lack a valid catalog UUID.
 */
export function buildConfirmedMedicinesPayload(rows: ReviewHandoffRowInput[]): {
  confirmedMedicines: ConfirmedMedicine[];
  excludedCustomRows: ReviewHandoffRowInput[];
} {
  const confirmedMedicines: ConfirmedMedicine[] = [];
  const excludedCustomRows: ReviewHandoffRowInput[] = [];

  for (const r of rows) {
    if (!r.isConfirmed) continue;

    if (r.is_custom || !isValidMedicineUuid(r.matched_medicine_id)) {
      excludedCustomRows.push(r);
      continue;
    }

    const compText = r.composition_display || r.composition_key || "";
    const effectiveNti =
      Boolean(r.is_nti) || isNtiComposition(compText) || isNtiComposition(r.brand_name);
    const effectiveScheduleH =
      Boolean(r.is_schedule_h) || effectiveNti || isScheduleHComposition(compText);

    let safeAlternativeId: string | null = null;
    let altBrandName: string | null = null;
    let altMrp: number | null = null;

    if (
      !effectiveNti &&
      isValidMedicineUuid(r.selected_alternative_id) &&
      r.alternativesGroup
    ) {
      const allAlts = [
        ...(r.alternativesGroup.janAushadhiOptions || []),
        ...(r.alternativesGroup.lowerPriceAlternatives || []),
      ];
      const found = allAlts.find((a) => a.id === r.selected_alternative_id);
      if (found) {
        safeAlternativeId = found.id;
        altBrandName = found.brand_name;
        altMrp = found.mrp;
      }
    }

    confirmedMedicines.push({
      medicine_id: r.matched_medicine_id,
      brand_name: r.brand_name,
      composition_key: r.composition_key || r.composition_display || r.brand_name,
      strength: r.custom_strength || null,
      dosage: r.dose,
      mrp: Number(r.mrp) || 0,
      selected_alternative_id: safeAlternativeId,
      selected_alternative_brand_name: altBrandName,
      selected_alternative_mrp: altMrp,
      is_nti: effectiveNti,
      is_schedule_h: effectiveScheduleH,
      quantity: r.quantity ?? null,
      quantity_unit: r.quantity_unit ?? null,
      pack_count: r.pack_count ?? null,
      needs_pharmacist_verification: r.needs_pharmacist_verification ?? false,
    });
  }

  return { confirmedMedicines, excludedCustomRows };
}

/**
 * Builds a validated P3 `PlanRequest` from `ConfirmedMedicine[]` using `confirmedMedicinesToPlanItems()`.
 * Enforces UUID integrity and NTI `allow_alternative: false` invariants.
 */
export function buildValidatedPlanRequest(
  medicines: ConfirmedMedicine[],
  userLat: number,
  userLng: number,
  prescriptionId?: string | null
): PlanRequest {
  if (!Number.isFinite(userLat) || userLat < -90 || userLat > 90) {
    throw new Error(`Invalid user_lat coordinate: ${userLat}`);
  }
  if (!Number.isFinite(userLng) || userLng < -180 || userLng > 180) {
    throw new Error(`Invalid user_lng coordinate: ${userLng}`);
  }

  const sanitizedMedicines = medicines
    .filter((m) => isValidMedicineUuid(m.medicine_id))
    .map((m) => {
      const effectiveNti =
        Boolean(m.is_nti) ||
        isNtiComposition(m.composition_key) ||
        isNtiComposition(m.brand_name);

      return {
        ...m,
        is_nti: effectiveNti,
        selected_alternative_id:
          !effectiveNti && isValidMedicineUuid(m.selected_alternative_id)
            ? m.selected_alternative_id
            : null,
      };
    });

  return {
    user_lat: userLat,
    user_lng: userLng,
    ...(isValidMedicineUuid(prescriptionId) ? { prescription_id: prescriptionId } : {}),
    items: confirmedMedicinesToPlanItems(sanitizedMedicines),
  };
}

/**
 * Checks whether an async hydration response matches the latest sequence token
 * for `rowId`, preventing late responses from overwriting unconfirmed or removed rows.
 */
export function shouldApplyHydrationResult(
  sequenceMap: Readonly<Record<string, number>>,
  rowId: string,
  expectedSeq: number
): boolean {
  return (sequenceMap[rowId] ?? 0) === expectedSeq;
}

/**
 * Produces a non-confirmed error state when catalog hydration fails, rather than silently
 * confirming a row with stale `mrp: 0`.
 */
export function buildHydrationFailurePatch(errorMessage?: string): {
  isHydrating: false;
  alternativesLoading: false;
  isConfirmed: false;
  hydrationError: string;
} {
  return {
    isHydrating: false,
    alternativesLoading: false,
    isConfirmed: false,
    hydrationError:
      errorMessage ||
      "Could not verify medicine details from catalog. Please retry or search manually.",
  };
}

export interface SafetyItemResultLike {
  temp_id: string;
  is_nti?: boolean;
  is_schedule_h?: boolean;
  safety_flags: SafetyFlag[];
}

/**
 * Applies safety evaluation results (from POST /api/safety or offline fallback)
 * onto review rows while strictly locking `selected_alternative_id` to null for NTI items.
 */
export function mergeSafetyEvaluationIntoRows<
  T extends {
    temp_id: string;
    brand_name: string;
    composition_display: string | null;
    composition_key: string | null;
    is_nti: boolean;
    is_schedule_h: boolean;
    safety_flags?: SafetyFlag[];
    selected_alternative_id: string | null;
  }
>(rows: T[], evaluatedItems: SafetyItemResultLike[]): T[] {
  const byTempId = new Map(evaluatedItems.map((it) => [it.temp_id, it]));
  return rows.map((row) => {
    const evalItem = byTempId.get(row.temp_id);
    if (!evalItem) return row;

    const merged = mergeRowClinicalSafetyFlags(evalItem.safety_flags, {
      brand_name: row.brand_name,
      composition_display: row.composition_display,
      composition_key: row.composition_key,
      is_nti: Boolean(evalItem.is_nti || row.is_nti),
      is_schedule_h: Boolean(evalItem.is_schedule_h || row.is_schedule_h),
    });

    return {
      ...row,
      is_nti: merged.isNti,
      is_schedule_h: merged.isScheduleH,
      safety_flags: merged.safetyFlags,
      selected_alternative_id: merged.isNti ? null : row.selected_alternative_id,
    };
  });
}
