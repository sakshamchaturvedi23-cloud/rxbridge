/**
 * src/lib/server/reservations/reservation-mapping-core.ts
 *
 * Pure server-side reservation line-item ingestion & mapping logic.
 * Separated so `map-reservation-item.ts` can enforce `import "server-only"`
 * for Next.js bundles while testable server handlers can run in Node test runners.
 */

if (typeof window !== "undefined") {
  throw new Error(
    "Security Violation: reservation-mapping-core is server-only and must never run in a browser runtime."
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

export function buildServerClinicalContext(
  medicine: TrustedMedicineRecord | null | undefined,
  prescription: TrustedPrescriptionRecord | null | undefined,
  options?: {
    safetyFlagPresent?: boolean;
    prescriptionVerifiedByPharmacist?: boolean;
  }
): ClinicalVerificationContext {
  if (!medicine) {
    return {
      is_verified_in_catalog: false,
      is_nti: true,
      is_schedule_h: true,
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

export function mapReservationItemToDbInsert(
  reservationId: string,
  item: CreateReservationItem,
  clinicalContext?: ClinicalVerificationContext
) {
  let packCount: number;
  if (item.calculated_packs === undefined || item.calculated_packs === null) {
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

  let serverNeedsVerification: boolean;
  if (!clinicalContext) {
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
    allow_alternative: clinicalContext?.is_nti ? false : item.allow_alternative,
    quantity,
    pack_count: packCount,
    quantity_unit: item.quantity_unit?.trim() || null,
    needs_pharmacist_verification: serverNeedsVerification,
    item_status: "pending" as ReservationItemStatus,
  };
}
