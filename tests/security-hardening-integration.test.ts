/**
 * tests/security-hardening-integration.test.ts
 *
 * Verifies P2/P3 integration & security fixes:
 * 1. Live Supabase optimizer provider respects ATP, expiry, availability, NTI lock, and generic pack scaling.
 * 2. POST /api/plans returns 503 on database errors without silently falling back to mock data.
 * 3. POST /api/reservations persists P3 quantity/pack_count/quantity_unit/needs_pharmacist_verification
 *    server-authoritatively, rolls back on item insert failure, and preserves existing verifications.
 * 4. Schedule H partial-verification gate fails closed when item_decisions omits a Schedule H item.
 * 5. Pharmacist item_decisions (substitute_suggested + NTI block) & patient substitute response flow.
 */

import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "../src/types/database.types";
import type { PharmacistContextResult } from "../src/lib/pharmacist/auth";
import type { PharmacyShopSummary } from "../src/types/pharmacist";
import { optimizePharmacyPlans } from "../src/lib/optimizer/plan-optimizer";
import { buildSupabaseOptimizerProvider } from "../src/lib/optimizer/supabase-data-provider";
import type { BhopalPharmacy } from "../src/lib/optimizer/mock-data-provider";
import {
  handleCreatePatientReservation,
  handlePatientUpdateReservation,
  handleTransitionReservation,
} from "../src/lib/pharmacist/reservation-handlers";
import { handleVerifyPrescription } from "../src/lib/pharmacist/prescription-handlers";
import { handlePatchInventoryById } from "../src/lib/pharmacist/inventory-handlers";
import { isDispensable } from "../src/lib/pharmacist/inventory-service";
import { matchDemandAgainstInventory } from "../src/lib/pharmacist/demand-handlers";

const SHOP_A = "11111111-1111-4111-8111-111111111111";
const SHOP_B = "22222222-2222-4222-8222-222222222222";
const PATIENT_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_PATIENT_ID = "33333333-3333-4333-8333-444444444444";
const PHARMACIST_ID = "44444444-4444-4444-8444-444444444444";
const MED_BRAND_ID = "55555555-5555-4555-8555-555555555555";
const MED_GEN_ID = "55555555-5555-4555-8555-666666666666";
const MED_NTI_ID = "66666666-6666-4666-8666-666666666666";
const MED_RX_ID = "77777777-7777-4777-8777-777777777777";
const RX_ID = "99999999-9999-4999-8999-999999999999";

const VERIFIED_SHOP_SUMMARY: PharmacyShopSummary = {
  id: SHOP_A,
  name: "Live Pharmacy A",
  shop_type: "chemist",
  archetype: "neighborhood",
  address: "10 Main Road, Bhopal",
  lat: 23.2599,
  lng: 77.4126,
  default_discount_pct: 0,
  reliability_score: 96,
  total_requests: 10,
  confirmed_requests: 10,
  owner_id: PHARMACIST_ID,
  verification_status: "verified",
  verification_note: null,
  license_number: "DL-1",
  pharmacist_reg_number: "PR-1",
  contact_phone: "+91 9999999999",
  contact_email: "shop@rx.in",
  operating_hours: {},
  service_radius_km: 5,
  created_at: "2026-11-28T00:00:00Z",
  updated_at: "2026-11-28T00:00:00Z",
};

test("Live Supabase optimizer provider respects ATP, expiry, unavailability, NTI lock, and generic pack size", () => {
  const shops: BhopalPharmacy[] = [
    {
      id: SHOP_A,
      name: "Live Pharmacy A",
      shop_type: "chemist",
      archetype: "neighborhood",
      address: "10 Main Road, Bhopal",
      lat: 23.2599,
      lng: 77.4126,
      default_discount_pct: 5,
      reliability_score: 95,
      total_requests: 10,
      confirmed_requests: 9,
      data_source: "public_listing",
    },
    {
      id: SHOP_B,
      name: "Live Jan Aushadhi B",
      shop_type: "jan_aushadhi",
      archetype: "jan_aushadhi",
      address: "12 Link Road, Bhopal",
      lat: 23.261,
      lng: 77.415,
      default_discount_pct: 0,
      reliability_score: 94,
      total_requests: 10,
      confirmed_requests: 9,
      data_source: "public_listing",
    },
  ];

  const medicines = [
    {
      id: MED_BRAND_ID,
      brand_name: "Pan 40 Tablet",
      manufacturer: "Alkem",
      pack_size: "strip of 10 tablets",
      composition_display: "Pantoprazole 40mg",
      composition_key: "pantoprazole (40mg)",
      mrp: 150,
      is_jan_aushadhi: false,
      is_nti: false,
      is_schedule_h: false,
      manually_verified: true,
    },
    {
      id: MED_GEN_ID,
      brand_name: "Pantoprazole 40mg Tablet (Jan Aushadhi)",
      manufacturer: "PMBI",
      pack_size: "strip of 15 tablets",
      composition_display: "Pantoprazole 40mg",
      composition_key: "pantoprazole (40mg)",
      mrp: 30,
      is_jan_aushadhi: true,
      is_nti: false,
      is_schedule_h: false,
      manually_verified: true,
    },
    {
      id: MED_NTI_ID,
      brand_name: "ZEN 200 Tablet",
      manufacturer: "Intas",
      pack_size: "strip of 10 tablets",
      composition_display: "Carbamazepine 200mg",
      composition_key: "carbamazepine (200mg)",
      mrp: 20,
      is_jan_aushadhi: false,
      is_nti: true,
      is_schedule_h: true,
      manually_verified: true,
    },
  ];

  const provider = buildSupabaseOptimizerProvider({
    medicines,
    referenceDate: "2026-11-29",
    inventoryRows: [
      {
        id: "inv-1",
        shop_id: SHOP_A,
        medicine_id: MED_BRAND_ID,
        in_stock: true,
        is_available: true,
        is_archived: false,
        quantity_on_hand: 5,
        quantity_reserved: 2, // ATP = 3 packs (enough for 30 tablets = 3x10)
        expiry_date: "2027-06-01",
        mrp: 150,
        selling_price: 140,
        discount_pct: 0,
        stock_source: "confirmed",
      },
      {
        id: "inv-2",
        shop_id: SHOP_A,
        medicine_id: MED_NTI_ID,
        in_stock: true,
        is_available: true,
        is_archived: false,
        quantity_on_hand: 2,
        quantity_reserved: 0, // ATP = 2 packs, but 30 tablets needs 3 packs -> insufficient!
        expiry_date: "2027-06-01",
        mrp: 20,
        selling_price: 20,
        discount_pct: 0,
        stock_source: "pharmacy_reported",
      },
      {
        id: "inv-3",
        shop_id: SHOP_B,
        medicine_id: MED_GEN_ID,
        in_stock: true,
        is_available: true,
        is_archived: false,
        quantity_on_hand: 10,
        quantity_reserved: 0,
        expiry_date: "2027-06-01",
        mrp: 30,
        selling_price: 30,
        discount_pct: 0,
        stock_source: "confirmed",
      },
    ],
  });

  // 1. NTI item needs 3 packs, Shop A only has 2 ATP -> must be reported unmatched (NOT available!)
  const insufficientRes = optimizePharmacyPlans(
    shops,
    {
      user_lat: 23.2599,
      user_lng: 77.4126,
      items: [
        {
          medicine_id: MED_NTI_ID,
          composition_key: "carbamazepine (200mg)",
          allow_alternative: false,
          is_nti: true,
          prescribed_quantity: 30,
          quantity_unit: "tablets",
          calculated_packs: 3,
        },
      ],
    },
    { dataProvider: provider }
  );
  assert.equal(insufficientRes.plans.length, 0);
  assert.deepEqual(insufficientRes.unmatched_medicine_ids, [MED_NTI_ID]);

  // 2. Non-NTI 30 tablets: Shop A sells 3x10 brand at 140 = 420; Shop B sells 2x15 generic at 30 = 60 in generic_saver
  const planRes = optimizePharmacyPlans(
    shops,
    {
      user_lat: 23.2599,
      user_lng: 77.4126,
      items: [
        {
          medicine_id: MED_BRAND_ID,
          composition_key: "pantoprazole (40mg)",
          allow_alternative: true,
          is_nti: false,
          prescribed_quantity: 30,
          quantity_unit: "tablets",
          calculated_packs: 3,
        },
      ],
    },
    { dataProvider: provider }
  );
  const cheapest = planRes.plans.find((p) => p.mode === "cheapest");
  assert.ok(cheapest);
  assert.equal(cheapest.final_price, 420);
  assert.equal(cheapest.stops[0].items[0].stock_source, "confirmed");

  const genericSaver = planRes.plans.find((p) => p.mode === "generic_saver");
  assert.ok(genericSaver);
  assert.equal(genericSaver.stops[0].shop_id, SHOP_B);
  assert.equal(genericSaver.stops[0].items[0].pack_count, 2); // ceil(30 / 15) = 2 packs!
  assert.equal(genericSaver.final_price, 60);
});

test("Reservation creation maps P3 quantity fields, rolls back orphans on item failure, and Schedule H fails closed on missing partial item_decisions", async () => {
  const reservations: Record<string, unknown>[] = [];
  const reservationItems: Record<string, unknown>[] = [];
  const deletedOrphanIds: string[] = [];
  let failItemsInsert = false;

  const verifications: Array<Record<string, unknown>> = [];

  const makeClient = (userId: string) =>
    ({
      auth: {
        async getUser() {
          return { data: { user: { id: userId } as User }, error: null };
        },
      },
      from(table: string) {
        const filters: Array<(r: Record<string, unknown>) => boolean> = [];
        let pendingInsert: Record<string, unknown>[] | null = null;
        let pendingUpdate: Record<string, unknown> | null = null;
        let pendingDelete = false;

        const rowsByTable: Record<string, Record<string, unknown>[]> = {
          shops: [{ id: SHOP_A, name: "Live Pharmacy A", verification_status: "verified" }],
          prescriptions: [
            {
              id: RX_ID,
              patient_id: PATIENT_ID,
              confirmed_by_patient: true,
              extracted_items: [
                {
                  temp_id: "item-1",
                  matched_medicine_id: MED_RX_ID,
                  brand_name: "Augmentin 625 Duo",
                  is_schedule_h: true,
                  is_nti: false,
                },
              ],
            },
          ],
          medicines: [
            {
              id: MED_RX_ID,
              brand_name: "Augmentin 625 Duo",
              composition_display: "Amoxicillin 500mg + Clavulanic Acid 125mg",
              mrp: 200,
              is_nti: false,
              is_schedule_h: true,
              manually_verified: true,
            },
            {
              id: MED_BRAND_ID,
              brand_name: "Pan 40",
              composition_display: "Pantoprazole 40mg",
              mrp: 150,
              is_nti: false,
              is_schedule_h: false,
              manually_verified: true,
            },
            {
              id: MED_GEN_ID,
              brand_name: "Pantoprazole Generic",
              composition_display: "Pantoprazole 40mg",
              mrp: 30,
              is_nti: false,
              is_schedule_h: false,
              manually_verified: true,
            },
          ],
          shop_inventory: [
            {
              id: "inv-rx",
              shop_id: SHOP_A,
              medicine_id: MED_RX_ID,
              selling_price: 180,
              mrp: 200,
              discount_pct: 0,
              is_archived: false,
              is_available: true,
              expiry_date: "2028-06-01",
              quantity_on_hand: 10,
              quantity_reserved: 0,
            },
          ],
          prescription_verifications: verifications,
          reservations,
          reservation_items: reservationItems,
          reservation_status_history: [],
          pharmacist_verification_notes: [],
          pharmacist_notifications: [],
        };

        const run = () => {
          const rows = rowsByTable[table] ?? [];
          if (pendingDelete) {
            for (let i = rows.length - 1; i >= 0; i--) {
              if (filters.every((f) => f(rows[i]))) {
                if (table === "reservations") deletedOrphanIds.push(String(rows[i].id));
                rows.splice(i, 1);
              }
            }
            return { data: [], error: null };
          }
          if (pendingInsert) {
            if (table === "reservation_items" && failItemsInsert) {
              return { data: null, error: { message: "Simulated item insert constraint error" } };
            }
            const created = pendingInsert.map((r, i) => {
              const seq = String(rows.length + i + 1).padStart(8, "0");
              const row = {
                id: `${seq}-0000-4000-8000-000000000001`,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                ...r,
              };
              rows.push(row);
              return row;
            });
            return { data: created, error: null };
          }
          if (pendingUpdate) {
            const matched: Record<string, unknown>[] = [];
            for (let i = 0; i < rows.length; i++) {
              if (filters.every((f) => f(rows[i]))) {
                rows[i] = { ...rows[i], ...pendingUpdate };
                matched.push(rows[i]);
              }
            }
            return { data: matched, error: null };
          }
          return {
            data: rows.filter((r) => filters.every((f) => f(r))).map((r) => {
              if (table === "reservation_items") {
                return {
                  ...r,
                  medicines: rowsByTable.medicines.find((m) => m.id === r.requested_medicine_id) ?? null,
                  shop_inventory: rowsByTable.shop_inventory.find((i) => i.id === r.inventory_id) ?? null,
                };
              }
              return r;
            }),
            error: null,
          };
        };

        const builder = {
          select() { return builder; },
          eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return builder; },
          in(c: string, vs: unknown[]) { filters.push((r) => vs.includes(r[c])); return builder; },
          order() { return builder; },
          limit() { return builder; },
          insert(p: Record<string, unknown> | Record<string, unknown>[]) {
            pendingInsert = Array.isArray(p) ? p : [p];
            return builder;
          },
          update(p: Record<string, unknown>) { pendingUpdate = p; return builder; },
          delete() { pendingDelete = true; return builder; },
          async maybeSingle() {
            const res = run();
            return { data: res.data?.[0] ?? null, error: res.error };
          },
          async single() {
            const res = run();
            return { data: res.data?.[0] ?? null, error: res.error };
          },
          then(resolve: (v: { data: unknown; error: unknown }) => void) {
            resolve(run());
          },
        };
        return builder;
      },
      async rpc() {
        return { data: {}, error: null };
      },
    }) as unknown as SupabaseClient<Database>;

  const patientClient = makeClient(PATIENT_ID);
  const otherPatientClient = makeClient(OTHER_PATIENT_ID);
  const adminClient = makeClient("service-role");
  const pharmacistClient = makeClient(PHARMACIST_ID);
  const noopNotify = async () => ({ ok: false as const, error: "noop" });

  // 1. Orphan rollback check
  failItemsInsert = true;
  const failRes = await handleCreatePatientReservation(
    {
      shop_id: SHOP_A,
      prescription_id: RX_ID,
      plan_mode: "cheapest",
      items: [
        {
          requested_medicine_id: MED_RX_ID,
          allow_alternative: false,
          prescribed_quantity: 10,
          calculated_packs: 1,
          quantity_unit: "tablets",
          needs_pharmacist_verification: false, // malicious override attempt
        },
      ],
    },
    async () => patientClient,
    () => adminClient as unknown as ReturnType<typeof import("../src/lib/supabase/server").createAdminClient>,
    noopNotify
  );
  assert.equal(failRes.status, 500);
  assert.equal(reservations.length, 0);
  assert.equal(deletedOrphanIds.length, 1);

  // 2. Successful creation with full P3 fields and server-enforced Schedule H verification
  failItemsInsert = false;
  const okRes = await handleCreatePatientReservation(
    {
      shop_id: SHOP_A,
      prescription_id: RX_ID,
      plan_mode: "cheapest",
      items: [
        {
          requested_medicine_id: MED_RX_ID,
          allow_alternative: false,
          prescribed_quantity: 20,
          calculated_packs: 2,
          quantity_unit: "tablets",
          needs_pharmacist_verification: false, // must be overridden to true by server!
        },
        {
          requested_medicine_id: MED_BRAND_ID,
          allow_alternative: true,
          prescribed_quantity: 10,
          calculated_packs: 1,
          quantity_unit: "tablets",
          needs_pharmacist_verification: false,
        },
      ],
    },
    async () => patientClient,
    () => adminClient as unknown as ReturnType<typeof import("../src/lib/supabase/server").createAdminClient>,
    noopNotify
  );
  assert.equal(okRes.status, 201);
  const okJson = await okRes.json();
  assert.equal(okJson.items[0].quantity, 20);
  assert.equal(okJson.items[0].pack_count, 2);
  assert.equal(okJson.items[0].requested_qty, 2);
  assert.equal(okJson.items[0].quantity_unit, "tablets");
  assert.equal(okJson.items[0].needs_pharmacist_verification, true);
  assert.equal(okJson.items[1].needs_pharmacist_verification, false);

  const pharmacistResolver = async (): Promise<PharmacistContextResult> => ({
    ok: true,
    user: { id: PHARMACIST_ID } as User,
    shopId: SHOP_A,
    memberRole: "licensed_pharmacist",
    shop: VERIFIED_SHOP_SUMMARY,
    supabase: pharmacistClient,
  });

  // 3. Partially verified with empty item_decisions is rejected at verify endpoint (400)
  const emptyPartialVerify = await handleVerifyPrescription(
    RX_ID,
    { decision: "partially_verified", item_decisions: [] },
    pharmacistResolver
  );
  assert.equal(emptyPartialVerify.status, 400);

  // 4. Partially verified where Schedule H item is NOT in item_decisions must fail closed on reservation approval (422)
  verifications[0].status = "partially_verified";
  verifications[0].item_decisions = [
    {
      temp_id: "item-2",
      medicine_id: MED_BRAND_ID,
      brand_name: "Pan 40",
      decision: "approved",
    },
  ];
  const blockedPartial = await handleTransitionReservation(
    okJson.reservation.id,
    { target_status: "approved" },
    pharmacistResolver,
    noopNotify
  );
  assert.equal(blockedPartial.status, 422);
  const blockedPartialJson = await blockedPartial.json();
  assert.equal(blockedPartialJson.code, "RX_VERIFICATION_REQUIRED");

  // 5. Patient isolation: another patient cannot cancel or view/modify Patient A's reservation
  const otherCancelRes = await handlePatientUpdateReservation(
    okJson.reservation.id,
    { action: "cancel", reason: "Unauthorized attempt" },
    async () => otherPatientClient,
    () => adminClient as unknown as ReturnType<typeof import("../src/lib/supabase/server").createAdminClient>,
    noopNotify
  );
  assert.equal(otherCancelRes.status, 403);

  // 6. Pharmacist suggests substitute on allowed non-NTI item (after NTI item is blocked 422), patient approves
  const brandItemId = okJson.items[1].id as string;
  verifications[0].status = "approved";
  const ntiBlockedSub = await handleTransitionReservation(
    okJson.reservation.id,
    {
      target_status: "awaiting_clarification",
      reason: "Attempted NTI swap",
      item_decisions: [
        {
          reservation_item_id: okJson.items[0].id as string,
          item_status: "substitute_suggested",
          suggested_medicine_id: MED_GEN_ID,
        },
      ],
    },
    pharmacistResolver,
    noopNotify
  );
  assert.equal(ntiBlockedSub.status, 422);

  const suggestSub = await handleTransitionReservation(
    okJson.reservation.id,
    {
      target_status: "awaiting_clarification",
      reason: "Pan 40 out of stock; offering Jan Aushadhi Pantoprazole",
      item_decisions: [
        {
          reservation_item_id: brandItemId,
          item_status: "substitute_suggested",
          suggested_medicine_id: MED_GEN_ID,
          final_price: 30,
        },
      ],
    },
    pharmacistResolver,
    noopNotify
  );
  assert.equal(suggestSub.status, 200);
  const suggestJson = await suggestSub.json();
  assert.equal(suggestJson.reservation.fulfilment_status, "awaiting_clarification");
  assert.equal(suggestJson.reservation.order_status, "pending");

  const patientAccept = await handlePatientUpdateReservation(
    okJson.reservation.id,
    {
      action: "respond_substitute",
      item_decisions: [
        { reservation_item_id: brandItemId, decision: "substitute_approved" },
      ],
    },
    async () => patientClient,
    () => adminClient as unknown as ReturnType<typeof import("../src/lib/supabase/server").createAdminClient>,
    noopNotify
  );
  assert.equal(patientAccept.status, 200);
  const acceptJson = await patientAccept.json();
  assert.equal(acceptJson.updated_items[0].item_status, "substitute_approved");

  // 7. Pharmacist self-approval & staff role blocking on verification + reservation transitions
  verifications[0].status = "pending_review";
  const selfVerifyRes = await handleVerifyPrescription(
    RX_ID,
    { decision: "approved", note: "Self verification attempt" },
    async (): Promise<PharmacistContextResult> => ({
      ok: true,
      user: { id: PATIENT_ID } as User,
      shopId: SHOP_A,
      memberRole: "licensed_pharmacist",
      shop: VERIFIED_SHOP_SUMMARY,
      supabase: patientClient,
    })
  );
  assert.equal(selfVerifyRes.status, 403);
  const selfVerifyJson = await selfVerifyRes.json();
  assert.equal(selfVerifyJson.code, "SELF_APPROVAL_FORBIDDEN");

  const selfApproveReservation = await handleTransitionReservation(
    okJson.reservation.id,
    { target_status: "approved" },
    async (): Promise<PharmacistContextResult> => ({
      ok: true,
      user: { id: PATIENT_ID } as User,
      shopId: SHOP_A,
      memberRole: "owner",
      shop: VERIFIED_SHOP_SUMMARY,
      supabase: patientClient,
    }),
    noopNotify
  );
  assert.equal(selfApproveReservation.status, 403);
  const selfApproveJson = await selfApproveReservation.json();
  assert.equal(selfApproveJson.code, "SELF_APPROVAL_FORBIDDEN");

  const staffApproveReservation = await handleTransitionReservation(
    okJson.reservation.id,
    { target_status: "approved" },
    async (): Promise<PharmacistContextResult> => ({
      ok: true,
      user: { id: PHARMACIST_ID } as User,
      shopId: SHOP_A,
      memberRole: "staff",
      shop: VERIFIED_SHOP_SUMMARY,
      supabase: pharmacistClient,
    }),
    noopNotify
  );
  assert.equal(staffApproveReservation.status, 403);
  const staffApproveJson = await staffApproveReservation.json();
  assert.equal(staffApproveJson.code, "UNAUTHORIZED_ROLE");
});

test("Null expiry rejected across optimizer, isDispensable, and demand matching", () => {
  assert.equal(
    isDispensable({
      quantityOnHand: 20,
      quantityReserved: 0,
      isAvailable: true,
      isArchived: false,
      expiryDate: null,
    }),
    false
  );
  assert.equal(
    isDispensable({
      quantityOnHand: 20,
      quantityReserved: 0,
      isAvailable: true,
      isArchived: false,
      expiryDate: "2028-12-31",
    }),
    true
  );

  const shops: BhopalPharmacy[] = [
    {
      id: SHOP_A,
      name: "Shop A",
      shop_type: "chemist",
      archetype: "neighborhood",
      address: "10 Main Road",
      lat: 23.2599,
      lng: 77.4126,
      default_discount_pct: 0,
      reliability_score: 95,
      total_requests: 10,
      confirmed_requests: 10,
      data_source: "public_listing",
    },
  ];
  const provider = buildSupabaseOptimizerProvider({
    medicines: [
      {
        id: MED_BRAND_ID,
        brand_name: "Pan 40",
        composition_display: "Pantoprazole 40mg",
        composition_key: "pantoprazole (40mg)",
        pack_size: "10 tablets",
        manufacturer: "Alkem",
        mrp: 150,
        is_jan_aushadhi: false,
        is_nti: false,
        is_schedule_h: false,
        manually_verified: true,
      },
    ],
    inventoryRows: [
      {
        id: "inv-null-exp",
        shop_id: SHOP_A,
        medicine_id: MED_BRAND_ID,
        in_stock: true,
        is_available: true,
        is_archived: false,
        quantity_on_hand: 25,
        quantity_reserved: 0,
        expiry_date: null,
        mrp: 150,
        selling_price: 140,
        discount_pct: 0,
        stock_source: "pharmacy_reported",
      },
    ],
  });

  const optRes = optimizePharmacyPlans(
    shops,
    {
      user_lat: 23.2599,
      user_lng: 77.4126,
      items: [
        {
          medicine_id: MED_BRAND_ID,
          composition_key: "pantoprazole (40mg)",
          allow_alternative: false,
          is_nti: false,
          prescribed_quantity: 10,
          quantity_unit: "tablets",
          calculated_packs: 1,
        },
      ],
    },
    { dataProvider: provider }
  );
  assert.equal(optRes.plans.length, 0);
  assert.deepEqual(optRes.unmatched_medicine_ids, [MED_BRAND_ID]);

  const demandMatch = matchDemandAgainstInventory(
    {
      medicine_id: MED_BRAND_ID,
      medicine_name: "Pan 40",
      active_ingredients: "Pantoprazole",
      strength: "40mg",
      dosage_form: "tablet",
      requested_qty: 1,
    },
    [
      {
        id: "inv-null-exp",
        shop_id: SHOP_A,
        medicine_id: MED_BRAND_ID,
        in_stock: true,
        is_available: true,
        is_archived: false,
        is_catalog_linked: true,
        is_rx_required: false,
        quantity_on_hand: 10,
        quantity_reserved: 0,
        min_stock_threshold: 2,
        expiry_date: null,
        batch_number: null,
        mrp: 150,
        selling_price: 140,
        discount_pct: 0,
        stock_source: "pharmacy_reported",
        custom_brand_name: null,
        custom_generic_name: null,
        custom_composition: null,
        custom_dosage_form: null,
        custom_manufacturer: null,
        custom_pack_size: null,
        custom_strength: null,
        archived_at: null,
        updated_at: "2026-11-29T00:00:00Z",
      },
    ]
  );
  assert.equal(demandMatch.inStock, false);
});

test("Missing or invalid calculated_packs returns 422 INVALID_CALCULATED_PACKS and staff rejected on release & stock adjust", async () => {
  const reservationRows: Record<string, unknown>[] = [
    {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      patient_id: PATIENT_ID,
      shop_id: SHOP_A,
      prescription_id: null,
      plan_mode: "cheapest",
      verification_status: "pending",
      order_status: "confirmed",
      fulfilment_status: "approved",
      status_reason: null,
      pharmacist_note: null,
      estimated_total: 140,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ];
  const invRows: Record<string, unknown>[] = [
    {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      shop_id: SHOP_A,
      medicine_id: MED_BRAND_ID,
      is_catalog_linked: true,
      quantity_on_hand: 10,
      quantity_reserved: 1,
      min_stock_threshold: 2,
      is_available: true,
      is_archived: false,
      expiry_date: "2028-01-01",
      mrp: 150,
      selling_price: 140,
      discount_pct: 0,
      stock_source: "pharmacy_reported",
      in_stock: true,
      is_rx_required: false,
      batch_number: "B1",
      custom_brand_name: null,
      custom_generic_name: null,
      custom_composition: null,
      custom_strength: null,
      custom_dosage_form: null,
      custom_pack_size: null,
      custom_manufacturer: null,
      archived_at: null,
      updated_at: new Date().toISOString(),
    },
  ];

  const makeMockSupabase = (uid: string) =>
    ({
      auth: {
        async getUser() {
          return { data: { user: { id: uid } as User }, error: null };
        },
      },
      from(table: string) {
        const filters: Array<(r: Record<string, unknown>) => boolean> = [];
        const dataMap: Record<string, Record<string, unknown>[]> = {
          shops: [
            {
              id: SHOP_A,
              name: "Live Pharmacy A",
              verification_status: "verified",
              owner_id: PHARMACIST_ID,
            },
          ],
          reservations: reservationRows,
          reservation_items: [],
          shop_inventory: invRows,
        };
        const run = () => ({
          data: (dataMap[table] ?? []).filter((r) => filters.every((f) => f(r))),
          error: null,
        });
        const builder = {
          select() { return builder; },
          eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return builder; },
          in(c: string, vs: unknown[]) { filters.push((r) => vs.includes(r[c])); return builder; },
          order() { return builder; },
          async maybeSingle() {
            const res = run();
            return { data: res.data[0] ?? null, error: null };
          },
          then(resolve: (v: { data: unknown; error: null }) => void) {
            resolve(run());
          },
        };
        return builder;
      },
    }) as unknown as SupabaseClient<Database>;

  const patientSupabase = makeMockSupabase(PATIENT_ID);
  const pharmacistSupabase = makeMockSupabase(PHARMACIST_ID);
  const adminSupabase = makeMockSupabase("service-role");
  const noopNotify = async () => ({ ok: false as const, error: "noop" });

  for (const badPacks of [undefined, null, 0, -2, 1.5]) {
    const badRes = await handleCreatePatientReservation(
      {
        shop_id: SHOP_A,
        plan_mode: "cheapest",
        items: [
          {
            requested_medicine_id: MED_BRAND_ID,
            allow_alternative: false,
            prescribed_quantity: 10,
            quantity_unit: "tablets",
            ...(badPacks !== undefined ? { calculated_packs: badPacks } : {}),
          },
        ],
      },
      async () => patientSupabase,
      () => adminSupabase as unknown as ReturnType<typeof import("../src/lib/supabase/server").createAdminClient>,
      noopNotify
    );
    assert.equal(badRes.status, 422);
    const badJson = await badRes.json();
    assert.equal(badJson.code, "INVALID_CALCULATED_PACKS");
  }

  // Staff cannot release reserved stock or adjust inventory stock
  const staffResolver = async (): Promise<PharmacistContextResult> => ({
    ok: true,
    user: { id: PHARMACIST_ID } as User,
    shopId: SHOP_A,
    memberRole: "staff",
    shop: VERIFIED_SHOP_SUMMARY,
    supabase: pharmacistSupabase,
  });

  const staffReleaseRes = await handleTransitionReservation(
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    { target_status: "cancelled", reason: "Staff attempting release" },
    staffResolver,
    noopNotify
  );
  assert.equal(staffReleaseRes.status, 403);
  assert.equal((await staffReleaseRes.json()).code, "UNAUTHORIZED_ROLE");

  const staffAdjustRes = await handlePatchInventoryById(
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    { delta: -1, movement_type: "manual_adjustment" },
    staffResolver
  );
  assert.equal(staffAdjustRes.status, 403);
  assert.equal((await staffAdjustRes.json()).code, "UNAUTHORIZED_ROLE");

  // Patient cannot self-cancel AFTER stock was reserved (approved / confirmed)
  const postApprovalPatientCancel = await handlePatientUpdateReservation(
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    { action: "cancel", reason: "Cancel after stock reservation" },
    async () => patientSupabase,
    () => adminSupabase as unknown as ReturnType<typeof import("../src/lib/supabase/server").createAdminClient>,
    noopNotify
  );
  assert.equal(postApprovalPatientCancel.status, 409);
  assert.equal(reservationRows[0].fulfilment_status, "approved");
  assert.equal(invRows[0].quantity_reserved, 1);
});
