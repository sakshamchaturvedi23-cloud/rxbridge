/**
 * scratch/validate-phase1-2-task2a.mjs
 *
 * Validation test suite for Phase 1.2 Task 2A: Single-Pharmacy Evaluation.
 * Tests:
 * 1. Full-cart fulfilment.
 * 2. Partial fulfilment.
 * 3. Unknown medicine UUID.
 * 4. Normal mode exact-SKU behaviour.
 * 5. Jan Aushadhi branded-medicine behaviour.
 * 6. Generic Saver alternative selection.
 * 7. NTI lock under Generic Saver.
 * 8. Duplicate medicine IDs.
 * 9. Empty cart.
 * 10. Invalid user coordinates.
 * 11. Monetary precision and savings calculation.
 * 12. shopSummaryToPlanStop() output and field mapping.
 */

import { register } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Dynamically resolve repository root from script location
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");

// Register self-contained ESM resolver hook so Node resolves extensionless local TS imports
const resolverHookCode = `
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const parentURL = context.parentURL;
    if (parentURL && parentURL.startsWith("file:")) {
      const parentDir = path.dirname(fileURLToPath(parentURL));
      const targetPath = path.resolve(parentDir, specifier);
      if (fs.existsSync(targetPath + ".ts")) {
        return nextResolve(pathToFileURL(targetPath + ".ts").href, context);
      }
      if (fs.existsSync(targetPath + ".js")) {
        return nextResolve(pathToFileURL(targetPath + ".js").href, context);
      }
    }
  }
  return nextResolve(specifier, context);
}
`;
register("data:text/javascript," + encodeURIComponent(resolverHookCode), import.meta.url);

// Ensure working directory is repo root
process.chdir(repoRoot);

console.log("================================================================================");
console.log("       RxBridge P3 Phase 1.2 Task 2A — Single-Shop Evaluator Test Suite        ");
console.log("================================================================================\n");

// Dynamically import modules using portable file:// URLs
const mockDataUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "mock-data-provider.ts")).href;
const evaluatorUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "single-shop-evaluator.ts")).href;

const {
  getMockShops,
  getMockMedicines,
} = await import(mockDataUrl);

const {
  evaluateShopForPlan,
  shopSummaryToPlanStop,
} = await import(evaluatorUrl);

const shops = getMockShops();
const medicines = getMockMedicines();

let passedCount = 0;
let failedCount = 0;

function assert(condition, testId, testTitle, detail = "") {
  if (condition) {
    passedCount++;
    console.log(`✅ [TEST ${testId} PASSED] ${testTitle}`);
    if (detail) console.log(`   ${detail}`);
  } else {
    failedCount++;
    console.error(`❌ [TEST ${testId} FAILED] ${testTitle}`);
    if (detail) console.error(`   ${detail}`);
  }
}

function assertThrows(fn, expectedErrorType, testId, testTitle, detail = "") {
  try {
    fn();
    failedCount++;
    console.error(`❌ [TEST ${testId} FAILED] ${testTitle} (Expected error not thrown)`);
  } catch (err) {
    if (err instanceof expectedErrorType) {
      passedCount++;
      console.log(`✅ [TEST ${testId} PASSED] ${testTitle}`);
      console.log(`   Caught expected ${err.name}: "${err.message}"`);
    } else {
      failedCount++;
      console.error(`❌ [TEST ${testId} FAILED] ${testTitle}`);
      console.error(`   Expected ${expectedErrorType.name}, caught ${err?.name}: ${err?.message}`);
    }
  }
}

// Bhopal central coordinates for user
const userLat = 23.2300;
const userLng = 77.4000;

// Locate specific test medicines
const paracetamolBrand = medicines.find(
  (m) => !m.is_nti && !m.is_jan_aushadhi && m.composition_key.includes("paracetamol (650mg)")
);
const pantoprazoleBrand = medicines.find(
  (m) => !m.is_nti && !m.is_jan_aushadhi && m.composition_key.includes("pantoprazole")
);
const ntiMedicine = medicines.find((m) => m.is_nti);

// Locate shops of different archetypes
const wholesaleShop = shops.find((s) => s.archetype === "wholesale");
const janKendraShop = shops.find((s) => s.archetype === "jan_aushadhi");
const neighborhoodShop = shops.find((s) => s.archetype === "neighborhood");

// -----------------------------------------------------------------------------
// 1. Full-Cart Fulfilment Test
// -----------------------------------------------------------------------------
// Pick medicines known to be in stock at wholesale shop
const fullRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
    {
      medicine_id: pantoprazoleBrand.id,
      composition_key: pantoprazoleBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const fullSummary = evaluateShopForPlan(wholesaleShop, fullRequest);
assert(
  fullSummary.is_full_match === true &&
  fullSummary.items.length === 2 &&
  fullSummary.fulfilled_medicine_ids.length === 2 &&
  fullSummary.missing_medicine_ids.length === 0 &&
  fullSummary.stop_subtotal > 0,
  "1",
  "Full-cart fulfillment at well-stocked pharmacy",
  `Quoted 2/2 items: stop_subtotal=₹${fullSummary.stop_subtotal}, distance=${fullSummary.distance_km}km`
);

// -----------------------------------------------------------------------------
// 2. Partial Fulfilment Test
// -----------------------------------------------------------------------------
// In normal mode, Jan Aushadhi Kendras stock 0% commercial branded medicines.
// A request with 1 Jan Aushadhi generic and 1 branded medicine should be partially fulfilled.
const janGeneric = medicines.find((m) => m.is_jan_aushadhi);
const partialRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: janGeneric.id,
      composition_key: janGeneric.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
    {
      medicine_id: paracetamolBrand.id, // Branded drug
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const partialSummary = evaluateShopForPlan(janKendraShop, partialRequest);
assert(
  partialSummary.is_full_match === false &&
  partialSummary.missing_medicine_ids.includes(paracetamolBrand.id) &&
  partialSummary.fulfilled_medicine_ids.length >= 0,
  "2",
  "Partial fulfillment correctly partitions fulfilled and missing items",
  `Fulfilled: ${partialSummary.fulfilled_medicine_ids.length}, Missing: ${partialSummary.missing_medicine_ids.length} (contains branded drug)`
);

// -----------------------------------------------------------------------------
// 3. Unknown Medicine UUID Test
// -----------------------------------------------------------------------------
const unknownUuid = "00000000-0000-0000-0000-000000000000";
const unknownRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: unknownUuid,
      composition_key: "unknown (100mg)",
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const unknownSummary = evaluateShopForPlan(wholesaleShop, unknownRequest);
assert(
  unknownSummary.is_full_match === false &&
  unknownSummary.missing_medicine_ids.includes(unknownUuid) &&
  unknownSummary.items.length === 0,
  "3",
  "Unknown medicine UUID recorded in missing_medicine_ids without error",
  `Missing items: [${unknownSummary.missing_medicine_ids.join(", ")}]`
);

// -----------------------------------------------------------------------------
// 4. Normal Mode Exact-SKU Behaviour Test
// -----------------------------------------------------------------------------
// Even if allow_alternative = true, normal mode MUST NOT substitute.
const normalModeRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: true, // Patient allowed alternative
      is_nti: false,
    },
  ],
};

const normalModeSummary = evaluateShopForPlan(wholesaleShop, normalModeRequest, {
  exploreGenericAlternatives: false,
});
const quotedItemNormal = normalModeSummary.items[0];
assert(
  quotedItemNormal !== undefined &&
  quotedItemNormal.requested_medicine_id === paracetamolBrand.id &&
  quotedItemNormal.quoted_medicine_id === paracetamolBrand.id &&
  quotedItemNormal.is_alternative === false,
  "4",
  "Normal mode fulfills exact SKU without autonomous substitution (even with allow_alternative=true)",
  `Requested=${quotedItemNormal?.requested_medicine_id}, Quoted=${quotedItemNormal?.quoted_medicine_id}, is_alternative=${quotedItemNormal?.is_alternative}`
);

// -----------------------------------------------------------------------------
// 5. Jan Aushadhi Branded-Medicine Behaviour Test
// -----------------------------------------------------------------------------
// In normal mode, asking for branded Paracetamol at Jan Aushadhi MUST return missing
const janNormalRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: true,
      is_nti: false,
    },
  ],
};

const janNormalSummary = evaluateShopForPlan(janKendraShop, janNormalRequest);
assert(
  janNormalSummary.is_full_match === false &&
  janNormalSummary.items.length === 0 &&
  janNormalSummary.missing_medicine_ids.includes(paracetamolBrand.id),
  "5",
  "Jan Aushadhi Kendra returns missing for commercial branded drug in normal mode",
  `Items quoted: ${janNormalSummary.items.length}, Missing: [${janNormalSummary.missing_medicine_ids.join(", ")}]`
);

// -----------------------------------------------------------------------------
// 6. Generic Saver Alternative Selection Test
// -----------------------------------------------------------------------------
// When exploreGenericAlternatives: true, Jan Aushadhi Kendra quotes generic equivalent!
const genericSaverSummary = evaluateShopForPlan(janKendraShop, janNormalRequest, {
  exploreGenericAlternatives: true,
});
const genericQuote = genericSaverSummary.items[0];
assert(
  genericSaverSummary.is_full_match === true &&
  genericQuote !== undefined &&
  genericQuote.requested_medicine_id === paracetamolBrand.id &&
  genericQuote.is_alternative === true &&
  genericQuote.is_jan_aushadhi === true &&
  genericQuote.quoted_medicine_id !== paracetamolBrand.id,
  "6",
  "Generic Saver mode enables Jan Aushadhi generic alternative discovery",
  `Quoted: "${genericQuote?.quoted_brand_name}" (₹${genericQuote?.final_price}) for requested "${paracetamolBrand.brand_name}"`
);

// -----------------------------------------------------------------------------
// 7. Strict NTI Lock Under Generic Saver Test
// -----------------------------------------------------------------------------
// Even under exploreGenericAlternatives: true, NTI drug MUST NEVER be substituted!
const ntiRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: ntiMedicine.id,
      composition_key: ntiMedicine.composition_key,
      allow_alternative: true,
      is_nti: true, // STRICT NTI LOCK
    },
  ],
};

const ntiSummary = evaluateShopForPlan(janKendraShop, ntiRequest, {
  exploreGenericAlternatives: true, // Try to trigger alternative!
});

// Since Jan Aushadhi Kendra doesn't have the exact branded NTI drug, it MUST be missing, NOT substituted!
assert(
  (ntiSummary.items.length === 0 && ntiSummary.missing_medicine_ids.includes(ntiMedicine.id)) ||
  (ntiSummary.items.length === 1 && ntiSummary.items[0].quoted_medicine_id === ntiMedicine.id && !ntiSummary.items[0].is_alternative),
  "7",
  "Strict NTI lock enforced: NTI drug is NEVER substituted, even under Generic Saver mode",
  `NTI items quoted: ${ntiSummary.items.length}, Missing: ${ntiSummary.missing_medicine_ids.length}`
);

// -----------------------------------------------------------------------------
// 8. Duplicate Medicine IDs Test
// -----------------------------------------------------------------------------
// If prescription has two rows for same medicine (e.g. morning and night doses)
const duplicateRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
    {
      medicine_id: paracetamolBrand.id, // Duplicate
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const duplicateSummary = evaluateShopForPlan(wholesaleShop, duplicateRequest);
assert(
  duplicateSummary.items.length === 2 &&
  duplicateSummary.fulfilled_medicine_ids.length === 2 &&
  duplicateSummary.fulfilled_medicine_ids[0] === paracetamolBrand.id &&
  duplicateSummary.fulfilled_medicine_ids[1] === paracetamolBrand.id,
  "8",
  "Duplicate requested medicine IDs are preserved without lossy deduplication",
  `Items quoted: ${duplicateSummary.items.length}, subtotal=₹${duplicateSummary.stop_subtotal}`
);

// -----------------------------------------------------------------------------
// 9. Empty Cart Test
// -----------------------------------------------------------------------------
const emptyRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [],
};

const emptySummary = evaluateShopForPlan(wholesaleShop, emptyRequest);
assert(
  emptySummary.is_full_match === true &&
  emptySummary.items.length === 0 &&
  emptySummary.stop_subtotal === 0 &&
  emptySummary.total_mrp === 0 &&
  emptySummary.total_savings === 0 &&
  emptySummary.fulfilled_medicine_ids.length === 0 &&
  emptySummary.missing_medicine_ids.length === 0,
  "9",
  "Empty cart evaluates safely to zero totals with is_full_match=true",
  `Totals: subtotal=${emptySummary.stop_subtotal}, mrp=${emptySummary.total_mrp}, savings=${emptySummary.total_savings}`
);

// -----------------------------------------------------------------------------
// 10. Invalid User Coordinates Test
// -----------------------------------------------------------------------------
assertThrows(
  () => evaluateShopForPlan(wholesaleShop, { user_lat: Number.NaN, user_lng: 77.4, items: [] }),
  RangeError,
  "10.1",
  "evaluateShopForPlan rejects NaN user latitude"
);

assertThrows(
  () => evaluateShopForPlan(wholesaleShop, { user_lat: 95.0, user_lng: 77.4, items: [] }),
  RangeError,
  "10.2",
  "evaluateShopForPlan rejects out-of-range user latitude (> 90)"
);

// -----------------------------------------------------------------------------
// 11. Monetary Precision and Savings Calculation Test
// -----------------------------------------------------------------------------
// Check that totals are rounded to 2 decimal places and savings reflects requested MRP - final_price
const monetaryRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
    {
      medicine_id: pantoprazoleBrand.id,
      composition_key: pantoprazoleBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const monetarySummary = evaluateShopForPlan(wholesaleShop, monetaryRequest);
const expectedMrp = Number((paracetamolBrand.mrp + pantoprazoleBrand.mrp).toFixed(2));
const calculatedSavings = Number((monetarySummary.total_mrp - monetarySummary.stop_subtotal).toFixed(2));

assert(
  monetarySummary.total_mrp === expectedMrp &&
  Math.abs(monetarySummary.total_savings - calculatedSavings) < 0.02 &&
  Number.isFinite(monetarySummary.stop_subtotal) &&
  Number.isFinite(monetarySummary.total_savings),
  "11",
  "Monetary totals and savings accurately reflect baseline requested MRP minus quoted price",
  `Total MRP: ₹${monetarySummary.total_mrp}, Subtotal: ₹${monetarySummary.stop_subtotal}, Savings: ₹${monetarySummary.total_savings}`
);

// -----------------------------------------------------------------------------
// 12. shopSummaryToPlanStop() Output & Field Mapping Test
// -----------------------------------------------------------------------------
const planStop = shopSummaryToPlanStop(fullSummary);
const expectedKeys = [
  "shop_id",
  "shop_name",
  "shop_type",
  "address",
  "lat",
  "lng",
  "distance_km",
  "reliability_score",
  "items",
  "stop_subtotal",
];
const actualKeys = Object.keys(planStop);
const hasAllKeys = expectedKeys.every((k) => k in planStop);
const noExtraKeys = actualKeys.every((k) => expectedKeys.includes(k));

assert(
  hasAllKeys &&
  noExtraKeys &&
  planStop.shop_id === fullSummary.shop_id &&
  planStop.stop_subtotal === fullSummary.stop_subtotal &&
  planStop.distance_km === fullSummary.distance_km &&
  planStop.items === fullSummary.items,
  "12",
  "shopSummaryToPlanStop converts summary to PlanStop contract 1:1 without extra or missing fields",
  `Keys verified: [${actualKeys.join(", ")}]`
);

// -----------------------------------------------------------------------------
// SUMMARY
// -----------------------------------------------------------------------------
console.log("\n================================================================================");
console.log(`TEST SUITE RESULTS: ${passedCount} PASSED, ${failedCount} FAILED`);
console.log("================================================================================\n");

if (failedCount > 0) {
  process.exit(1);
}
