/**
 * src/lib/server/reservations/map-reservation-item.ts
 *
 * Dedicated Server-Only Module for Reservation Line-Item Ingestion & Mapping.
 *
 * Security & Clinical Invariants:
 * 1. Server-Only Execution: Enforced via `import "server-only"` and runtime environment check.
 * 2. Zero Client Authority: Clinical safety flags (NTI, Schedule H, verification requirement)
 *    are derived exclusively from trusted database records, never from client input.
 * 3. Validation: Rejects invalid pack counts (<= 0, non-integer, non-finite) and invalid
 *    prescribed quantities (<= 0, non-finite) with explicit errors.
 * 4. Prescription Separation: Patient confirmation of OCR (`confirmed_by_patient`) is strictly
 *    separated from pharmacist verification (`prescription_verified_by_pharmacist`).
 *    Patient confirmation alone NEVER bypasses verification for Schedule H or NTI drugs.
 * 5. Conservative Default: If context cannot be established, defaults to verification required.
 */

import "server-only";

if (typeof window !== "undefined") {
  throw new Error(
    "Security Violation: map-reservation-item is a server-only module and must never run in a browser runtime."
  );
}

import type { CreateReservationItem, ReservationItemStatus } from "@/types/contracts";

export interface TrustedMedicineRecord {
  id: string;
  brand_name: string;
  is_nti: boolean;
  is_schedule_h: boolean;
  manually_verified: boolean;
}

export interface TrustedPrescriptionRecord {
  id: string;
  confirmed_by_patient: boolean;
  patient_id: string;
}

export interface ClinicalVerificationContext {
  is_nti: boolean;
  is_schedule_h: boolean;
  is_verified_in_catalog: boolean;
  patient_confirmed_extraction: boolean;
  prescription_verified_by_pharmacist: boolean;
  requires_pharmacist_verification: boolean;
}

/**
 * Derives a strictly server-authoritative clinical context from trusted database records.
 * NEVER accepts clinical flags from user/client request bodies.
 *
 * Clinical Separation:
 * - `patient_confirmed_extraction`: indicates patient confirmed the OCR extraction.
 * - `prescription_verified_by_pharmacist`: indicates whether a licensed pharmacist
 *   has authenticated the prescription (defaults to false at intake).
 * - In the absence of established pharmacist verification, Schedule H and NTI medicines
 *   conservatively require pharmacist verification at pickup.
 */
export function buildServerClinicalContext(
  medicine: TrustedMedicineRecord | null | undefined,
  prescription: TrustedPrescriptionRecord | null | undefined,
  options?: {
    safetyFlagPresent?: boolean;
    prescriptionVerifiedByPharmacist?: boolean;
  }
): ClinicalVerificationContext {
  if (!medicine) {
    // Medicine not found in catalog or invalid UUID -> untrusted, requires verification
    return {
      is_verified_in_catalog: false,
      is_nti: true, // conservative fallback
      is_schedule_h: true, // conservative fallback
      patient_confirmed_extraction: false,
      prescription_verified_by_pharmacist: false,
      requires_pharmacist_verification: true,
    };
  }

  const isNti = Boolean(medicine.is_nti);
  const isScheduleH = Boolean(medicine.is_schedule_h);
  const isVerifiedInCatalog = Boolean(medicine.manually_verified);
  const patientConfirmedExtraction = Boolean(prescription && prescription.confirmed_by_patient);
  const prescriptionVerifiedByPharmacist = Boolean(options?.prescriptionVerifiedByPharmacist ?? false);
  const hasSafetyFlag = Boolean(options?.safetyFlagPresent);

  // Conservative Clinical Invariant:
  // Patient confirmation of OCR extraction does NOT equal prescription authenticity or legal validity.
  // In the absence of established pharmacist verification (prescriptionVerifiedByPharmacist === false),
  // Schedule H medicines ALWAYS require pharmacist verification at pickup.
  const requiresPharmacistVerification =
    isNti ||
    (isScheduleH && !prescriptionVerifiedByPharmacist) ||
    !isVerifiedInCatalog ||
    hasSafetyFlag;

  return {
    is_nti: isNti,
    is_schedule_h: isScheduleH,
    is_verified_in_catalog: isVerifiedInCatalog,
    patient_confirmed_extraction: patientConfirmedExtraction,
    prescription_verified_by_pharmacist: prescriptionVerifiedByPharmacist,
    requires_pharmacist_verification: requiresPharmacistVerification,
  };
}

/**
 * Server-authoritative mapper: converts P3 CreateReservationItem into public.reservation_items DB insert shape.
 *
 * @param reservationId - UUID of parent reservation header
 * @param item - Untrusted client input item
 * @param clinicalContext - Server-derived clinical verification context
 */
export function mapReservationItemToDbInsert(
  reservationId: string,
  item: CreateReservationItem,
  clinicalContext?: ClinicalVerificationContext
) {
  // 1. Validate calculated_packs: must be positive integer when supplied
  let packCount: number;
  if (item.calculated_packs === undefined || item.calculated_packs === null) {
    // Explicit documented fallback for genuinely omitted legacy values
    packCount = 1;
  } else if (
    typeof item.calculated_packs !== "number" ||
    !Number.isFinite(item.calculated_packs) ||
    !Number.isInteger(item.calculated_packs) ||
    item.calculated_packs <= 0
  ) {
    throw new Error(
      `Invalid calculated_packs (${item.calculated_packs}): must be a positive integer when supplied.`
    );
  } else {
    packCount = item.calculated_packs;
  }

  // 2. Validate prescribed_quantity: must be finite positive number when supplied
  let quantity: number | null = null;
  if (item.prescribed_quantity !== undefined && item.prescribed_quantity !== null) {
    if (
      typeof item.prescribed_quantity !== "number" ||
      !Number.isFinite(item.prescribed_quantity) ||
      item.prescribed_quantity <= 0
    ) {
      throw new Error(
        `Invalid prescribed_quantity (${item.prescribed_quantity}): must be a finite positive number when supplied.`
      );
    }
    quantity = item.prescribed_quantity;
  }

  // 3. Server-authoritative determination of needs_pharmacist_verification:
  // Client-supplied item.needs_pharmacist_verification is untrusted and NEVER determines this flag.
  let serverNeedsVerification: boolean;
  if (!clinicalContext) {
    // Conservative security default: if server clinical context cannot be established, require verification
    serverNeedsVerification = true;
  } else if (
    clinicalContext.is_nti === true ||
    (clinicalContext.is_schedule_h === true && !clinicalContext.prescription_verified_by_pharmacist) ||
    clinicalContext.requires_pharmacist_verification === true ||
    clinicalContext.is_verified_in_catalog === false ||
    item.calculated_packs === undefined ||
    item.calculated_packs === null ||
    quantity === null
  ) {
    serverNeedsVerification = true;
  } else if (
    clinicalContext.is_verified_in_catalog === true &&
    clinicalContext.is_nti === false &&
    clinicalContext.is_schedule_h === false &&
    clinicalContext.requires_pharmacist_verification === false
  ) {
    serverNeedsVerification = false;
  } else {
    serverNeedsVerification = true;
  }

  return {
    reservation_id: reservationId,
    requested_medicine_id: item.requested_medicine_id,
    allow_alternative: item.allow_alternative,
    quantity,
    pack_count: packCount,
    quantity_unit: item.quantity_unit?.trim() || null,
    needs_pharmacist_verification: serverNeedsVerification,
    item_status: "pending" as ReservationItemStatus,
  };
}
