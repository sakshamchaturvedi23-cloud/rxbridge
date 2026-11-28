/**
 * tests/p3-reservation-contract-mapping.test.ts
 *
 * Integration and unit tests verifying:
 * 1. P3 CreateReservationRequest contract mapping integrity.
 * 2. Strict server-authoritative derivation of clinical verification flags.
 * 3. Prevention of client-override attacks (fabricated request bodies cannot clear verification).
 * 4. Validation of calculated_packs and prescribed_quantity.
 * 5. Separation of patient confirmation (confirmed_by_patient) from legal prescription validity.
 * 6. Enforcement of Schedule H pharmacist verification and NTI locks.
 */

import { createRequire } from "node:module";
import Module from "node:module";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

// Allow server-only package to resolve in the Node test runner (falls back to Next's bundled empty stub).
const nodeRequire = createRequire(import.meta.url);
const internalModule = Module as unknown as {
  _resolveFilename: (request: string, parent: unknown, isMain: boolean, options?: unknown) => string;
};
const origResolveFilename = internalModule._resolveFilename;
internalModule._resolveFilename = function (request: string, parent: unknown, isMain: boolean, options?: unknown) {
  if (request === "server-only") {
    try {
      return origResolveFilename.call(this, request, parent, isMain, options);
    } catch {
      return path.resolve(process.cwd(), "node_modules/next/dist/compiled/server-only/empty.js");
    }
  }
  return origResolveFilename.call(this, request, parent, isMain, options);
};

try {
  const serverOnlyPath = nodeRequire.resolve("server-only");

  nodeRequire.cache[serverOnlyPath] = {
    id: serverOnlyPath,
    filename: serverOnlyPath,
    loaded: true,
    exports: {},
  } as NodeModule;
} catch {
  // Handled by _resolveFilename fallback above.
}
import type {
  CreateReservationRequest,
  CreateReservationItem,
  PharmacistDecisionRequest,
} from "../src/types/contracts";
import type {
  TrustedMedicineRecord,
  TrustedPrescriptionRecord,
} from "../src/lib/server/reservations/map-reservation-item";

// Require ensures require.cache is populated before server-only module loads
const { mapReservationItemToDbInsert, buildServerClinicalContext } =
  nodeRequire("../src/lib/server/reservations/map-reservation-item") as typeof import("../src/lib/server/reservations/map-reservation-item");

test("P3 CreateReservationRequest contract mapping: preserves standard quantity, pack count, and verification flag", () => {
  const p3Request: CreateReservationRequest = {
    shop_id: "00000000-0000-4000-8000-000000000001",
    prescription_id: "11111111-1111-4000-8000-111111111111",
    plan_mode: "cheapest",
    items: [
      {
        requested_medicine_id: "22222222-2222-4000-8000-222222222222",
        allow_alternative: false,
        prescribed_quantity: 30,
        calculated_packs: 3,
        quantity_unit: "tablets",
        needs_pharmacist_verification: true,
      },
    ],
  };

  const reservationId = "33333333-3333-4000-8000-333333333333";
  // Without clinicalContext, conservative default is true
  const mappedRow = mapReservationItemToDbInsert(reservationId, p3Request.items[0]);

  assert.equal(mappedRow.reservation_id, reservationId);
  assert.equal(mappedRow.requested_medicine_id, "22222222-2222-4000-8000-222222222222");
  assert.equal(mappedRow.allow_alternative, false);
  assert.equal(mappedRow.quantity, 30, "prescribed_quantity (30) mapped to quantity without loss");
  assert.equal(mappedRow.pack_count, 3, "calculated_packs (3) mapped to pack_count");
  assert.equal(mappedRow.quantity_unit, "tablets", "quantity_unit preserved as clinical unit");
  assert.equal(mappedRow.needs_pharmacist_verification, true);
  assert.equal(mappedRow.item_status, "pending");
});

test("P3 CreateReservationRequest contract mapping: handles fractional quantities with zero precision loss", () => {
  const fractionalItem: CreateReservationItem = {
    requested_medicine_id: "44444444-4444-4000-8000-444444444444",
    allow_alternative: true,
    prescribed_quantity: 2.5, // e.g. 2.5 ml pediatric suspension
    calculated_packs: 1,
    quantity_unit: "ml",
    needs_pharmacist_verification: false,
  };

  // Safe OTC medicine verified in catalog
  const serverContext = buildServerClinicalContext(
    {
      id: "44444444-4444-4000-8000-444444444444",
      brand_name: "Pediatric Oral Solution",
      is_nti: false,
      is_schedule_h: false,
      manually_verified: true,
    },
    {
      id: "rx-1",
      confirmed_by_patient: true,
      patient_id: "patient-1",
    }
  );

  const mappedRow = mapReservationItemToDbInsert("test-res-id", fractionalItem, serverContext);

  assert.equal(mappedRow.quantity, 2.5, "Fractional quantity 2.5 ml preserved accurately without rounding");
  assert.equal(mappedRow.pack_count, 1);
  assert.equal(mappedRow.quantity_unit, "ml");
  assert.equal(mappedRow.needs_pharmacist_verification, false);
});

test("Security & Clinical Context: fabricated client request body CANNOT clear verification flag", () => {
  // A malicious client passes false for verification and tries to claim OTC in the payload
  const maliciousClientPayload: CreateReservationItem = {
    requested_medicine_id: "55555555-5555-4000-8000-555555555555",
    allow_alternative: false,
    prescribed_quantity: 10,
    calculated_packs: 1,
    quantity_unit: "tablets",
    needs_pharmacist_verification: false, // Malicious override attempt!
  };

  // Trusted DB record shows medicine is actually Schedule H
  const trustedDbMedicine: TrustedMedicineRecord = {
    id: "55555555-5555-4000-8000-555555555555",
    brand_name: "Alprazolam 0.5mg",
    is_nti: false,
    is_schedule_h: true, // DB truth
    manually_verified: true,
  };

  const trustedDbPrescription: TrustedPrescriptionRecord = {
    id: "rx-valid",
    confirmed_by_patient: true,
    patient_id: "patient-1",
  };

  // Build server context from DB truth
  const serverContext = buildServerClinicalContext(trustedDbMedicine, trustedDbPrescription);

  const mappedRow = mapReservationItemToDbInsert("test-res-id", maliciousClientPayload, serverContext);

  assert.equal(
    mappedRow.needs_pharmacist_verification,
    true,
    "Server overrides client false: Schedule H drug strictly requires pharmacist verification"
  );
});

test("Clinical Separation: patient_confirmed_extraction does NOT clear Schedule H verification requirement", () => {
  const scheduleHItem: CreateReservationItem = {
    requested_medicine_id: "66666666-6666-4000-8000-666666666666",
    allow_alternative: false,
    prescribed_quantity: 10,
    calculated_packs: 1,
    quantity_unit: "tablets",
    needs_pharmacist_verification: false,
  };

  const trustedScheduleHMed: TrustedMedicineRecord = {
    id: "66666666-6666-4000-8000-666666666666",
    brand_name: "Amoxicillin 500mg",
    is_nti: false,
    is_schedule_h: true,
    manually_verified: true,
  };

  // Patient confirmed the OCR extraction, but pharmacist has not yet verified the prescription
  const serverContext = buildServerClinicalContext(
    trustedScheduleHMed,
    {
      id: "rx-patient-confirmed",
      confirmed_by_patient: true, // Patient confirmed OCR
      patient_id: "patient-1",
    },
    {
      prescriptionVerifiedByPharmacist: false, // Pharmacist has not verified
    }
  );

  assert.equal(serverContext.patient_confirmed_extraction, true, "Patient confirmation recorded");
  assert.equal(serverContext.prescription_verified_by_pharmacist, false, "Pharmacist verification not established");
  assert.equal(serverContext.requires_pharmacist_verification, true, "Schedule H still requires pharmacist verification");

  const mappedRow = mapReservationItemToDbInsert("test-res-id", scheduleHItem, serverContext);
  assert.equal(
    mappedRow.needs_pharmacist_verification,
    true,
    "Patient confirmation alone CANNOT bypass pharmacist verification for Schedule H"
  );
});

test("Security: invalid or unverified medicine ID cannot receive a trusted OTC determination", () => {
  const itemWithInvalidMedId: CreateReservationItem = {
    requested_medicine_id: "unmatched-or-fake-uuid",
    allow_alternative: false,
    prescribed_quantity: 10,
    calculated_packs: 1,
    quantity_unit: "tablets",
    needs_pharmacist_verification: false,
  };

  // Database lookup returns null (medicine not in catalog)
  const serverContext = buildServerClinicalContext(null, null);

  const mappedRow = mapReservationItemToDbInsert("test-res-id", itemWithInvalidMedId, serverContext);

  assert.equal(serverContext.is_verified_in_catalog, false);
  assert.equal(
    mappedRow.needs_pharmacist_verification,
    true,
    "Unmatched/unverified medicine ID cannot bypass pharmacist verification"
  );
});

test("Clinical Rules: NTI medicines ALWAYS require pharmacist verification regardless of prescription or patient confirmation", () => {
  const ntiItem: CreateReservationItem = {
    requested_medicine_id: "77777777-7777-4000-8000-777777777777",
    allow_alternative: false,
    prescribed_quantity: 30,
    calculated_packs: 1,
    quantity_unit: "tablets",
    needs_pharmacist_verification: false, // Attempt to clear
  };

  const trustedNtiMed: TrustedMedicineRecord = {
    id: "77777777-7777-4000-8000-777777777777",
    brand_name: "Thyronorm 50mcg",
    is_nti: true, // Narrow Therapeutic Index
    is_schedule_h: false,
    manually_verified: true,
  };

  const serverContext = buildServerClinicalContext(
    trustedNtiMed,
    {
      id: "rx-valid",
      confirmed_by_patient: true,
      patient_id: "patient-1",
    },
    {
      prescriptionVerifiedByPharmacist: true, // Even if prescription was verified, NTI is locked
    }
  );

  const mappedRow = mapReservationItemToDbInsert("test-res-id", ntiItem, serverContext);

  assert.equal(serverContext.is_nti, true);
  assert.equal(
    mappedRow.needs_pharmacist_verification,
    true,
    "NTI medicines always require pharmacist verification at pickup"
  );
});

test("Validation: invalid calculated_packs values are rejected with clear errors", () => {
  const baseItem: CreateReservationItem = {
    requested_medicine_id: "88888888-8888-4000-8000-888888888888",
    allow_alternative: false,
    prescribed_quantity: 10,
  };

  // Zero packs
  assert.throws(
    () => mapReservationItemToDbInsert("res-id", { ...baseItem, calculated_packs: 0 }),
    /Invalid calculated_packs \(0\): must be a positive integer/
  );

  // Negative packs
  assert.throws(
    () => mapReservationItemToDbInsert("res-id", { ...baseItem, calculated_packs: -2 }),
    /Invalid calculated_packs \(-2\): must be a positive integer/
  );

  // Fractional pack count (retail packaging units must be whole packages)
  assert.throws(
    () => mapReservationItemToDbInsert("res-id", { ...baseItem, calculated_packs: 1.5 }),
    /Invalid calculated_packs \(1.5\): must be a positive integer/
  );

  // Non-finite values
  assert.throws(
    () => mapReservationItemToDbInsert("res-id", { ...baseItem, calculated_packs: Number.NaN }),
    /Invalid calculated_packs \(NaN\): must be a positive integer/
  );
  assert.throws(
    () => mapReservationItemToDbInsert("res-id", { ...baseItem, calculated_packs: Number.POSITIVE_INFINITY }),
    /Invalid calculated_packs \(Infinity\): must be a positive integer/
  );
});

test("Validation: invalid prescribed_quantity values are rejected with clear errors", () => {
  const baseItem: CreateReservationItem = {
    requested_medicine_id: "99999999-9999-4000-8000-999999999999",
    allow_alternative: false,
    calculated_packs: 1,
  };

  // Zero quantity
  assert.throws(
    () => mapReservationItemToDbInsert("res-id", { ...baseItem, prescribed_quantity: 0 }),
    /Invalid prescribed_quantity \(0\): must be a finite positive number/
  );

  // Negative quantity
  assert.throws(
    () => mapReservationItemToDbInsert("res-id", { ...baseItem, prescribed_quantity: -5 }),
    /Invalid prescribed_quantity \(-5\): must be a finite positive number/
  );

  // Non-finite quantity
  assert.throws(
    () => mapReservationItemToDbInsert("res-id", { ...baseItem, prescribed_quantity: Number.NaN }),
    /Invalid prescribed_quantity \(NaN\): must be a finite positive number/
  );
});

test("Fallback: genuinely omitted legacy fields follow documented fallback", () => {
  const legacyItem: CreateReservationItem = {
    requested_medicine_id: "aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa",
    allow_alternative: false,
    // prescribed_quantity and calculated_packs explicitly undefined/omitted
  };

  const mappedRow = mapReservationItemToDbInsert("test-res-id", legacyItem);

  assert.equal(mappedRow.quantity, null, "Omitted quantity defaults to null");
  assert.equal(mappedRow.pack_count, 1, "Omitted calculated_packs safely defaults to 1 pack for backward compatibility");
  assert.equal(mappedRow.quantity_unit, null);
  assert.equal(
    mappedRow.needs_pharmacist_verification,
    true,
    "SAFETY: Missing pack count/quantity conservatively requires verification at pickup"
  );
});

test("Verification flag authority: PharmacistDecisionRequest does not expose client-overrideable needs_pharmacist_verification", () => {
  const decision: PharmacistDecisionRequest = {
    reservation_id: "test-res-id",
    verification_status: "verified",
    item_updates: [
      {
        reservation_item_id: "item-1",
        item_status: "confirmed",
        final_price: 45.0,
      },
    ],
  };

  assert.equal(decision.verification_status, "verified");
  assert.equal(decision.item_updates?.[0].item_status, "confirmed");
  const itemUpdate = decision.item_updates?.[0];
  assert.equal("needs_pharmacist_verification" in (itemUpdate ?? {}), false);
});
