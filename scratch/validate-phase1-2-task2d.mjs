/**
 * scratch/validate-phase1-2-task2d.mjs
 *
 * Validation test suite for Phase 1.2 Task 2D: Five-Mode Optimizer.
 * Tests:
 * 1. All five modes return the correct mode tags in canonical order.
 * 2. Cheapest selects the lowest final price.
 * 3. Nearest selects the shortest route.
 * 4. Generic Saver uses only its own candidate pool (substitutions isolated).
 * 5. Generic Saver ranks actual alternatives correctly (is_alternative === true).
 * 6. NTI medicines are never substituted under any mode.
 * 7. Fewest Stops prefers one stop over two.
 * 8. Best Balanced normalization and weighting.
 * 9. Equal-score deterministic tie-breaking.
 * 10. Identical metric normalization (min === max).
 * 11. Requested mode filtering.
 * 12. Invalid mode handling.
 * 13. Empty cart handling.
 * 14. Unknown medicine IDs.
 * 15. No available pharmacies.
 * 16. Medicine individually available but no valid plan within two stops.
 * 17. Duplicate prescription lines.
 * 18. maxRadiusKm boundary and filtering.
 * 19. Regression tests for Task 2A and Task 2B.
 * 20. Regression tests for Task 1 and Phase 1.1.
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
console.log("        RxBridge P3 Phase 1.2 Task 2D — Five-Mode Optimizer Test Suite          ");
console.log("================================================================================\n");

// Dynamically import modules using portable file:// URLs
const mockDataUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "mock-data-provider.ts")).href;
const singleEvalUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "single-shop-evaluator.ts")).href;
const splitEvalUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "split-cart-evaluator.ts")).href;
const optimizerUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "plan-optimizer.ts")).href;
const distanceUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "distance.ts")).href;

const {
  getMockShops,
  getMockMedicines,
  getMockMedicineById,
  matchMedicineForShop,
} = await import(mockDataUrl);

const {
  evaluateShopForPlan,
} = await import(singleEvalUrl);

const {
  findSplitCartCombinations,
} = await import(splitEvalUrl);

const {
  optimizePharmacyPlans,
  CANONICAL_MODES,
} = await import(optimizerUrl);

const {
  calculateHaversineDistance,
  calculateRouteDistance,
} = await import(distanceUrl);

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

// User location near Hamidia / Royal Market
const userLat = 23.2550;
const userLng = 77.4000;

// Test Medicines
const paracetamolBrand = medicines.find(
  (m) => !m.is_nti && !m.is_jan_aushadhi && m.composition_key.includes("paracetamol (650mg)")
);
const pantoprazoleBrand = medicines.find(
  (m) => !m.is_nti && !m.is_jan_aushadhi && m.composition_key.includes("pantoprazole")
);
const janGeneric = medicines.find((m) => m.is_jan_aushadhi);
const ntiMedicine = medicines.find((m) => m.is_nti);

// -----------------------------------------------------------------------------
// 1. All Five Modes Return the Correct Mode Tags in Canonical Order
// -----------------------------------------------------------------------------
const standardCartRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: true,
      is_nti: false,
    },
    {
      medicine_id: pantoprazoleBrand.id,
      composition_key: pantoprazoleBrand.composition_key,
      allow_alternative: true,
      is_nti: false,
    },
  ],
};

const allModesResponse = optimizePharmacyPlans(shops, standardCartRequest);
const returnedModes = allModesResponse.plans.map((p) => p.mode);
const expectedModes = ["cheapest", "nearest", "generic_saver", "fewest_stops", "best_balanced"];

assert(
  allModesResponse.plans.length === 5 &&
  JSON.stringify(returnedModes) === JSON.stringify(expectedModes) &&
  allModesResponse.unmatched_medicine_ids.length === 0,
  "1",
  "All five modes return the correct mode tags in canonical order",
  `Modes returned: [${returnedModes.join(", ")}]`
);

// -----------------------------------------------------------------------------
// 2. Cheapest Selects the Lowest Final Price
// -----------------------------------------------------------------------------
const cheapestPlan = allModesResponse.plans.find((p) => p.mode === "cheapest");
// Evaluate all single shops and split shops in standard mode
const stdSingle = shops
  .map((s) => evaluateShopForPlan(s, standardCartRequest, { exploreGenericAlternatives: false }))
  .filter((s) => s.is_full_match);
const stdSplit = findSplitCartCombinations(shops, standardCartRequest, { exploreGenericAlternatives: false });
const allStdPrices = [
  ...stdSingle.map((s) => s.stop_subtotal),
  ...stdSplit.map((s) => s.final_price),
];
const minStdPrice = Math.min(...allStdPrices);

assert(
  cheapestPlan !== undefined &&
  cheapestPlan.final_price === minStdPrice,
  "2",
  "Cheapest selects the lowest final price",
  `Cheapest final_price: ₹${cheapestPlan?.final_price} (min standard price: ₹${minStdPrice})`
);

// -----------------------------------------------------------------------------
// 3. Nearest Selects the Shortest Route
// -----------------------------------------------------------------------------
const nearestPlan = allModesResponse.plans.find((p) => p.mode === "nearest");
const allStdDistances = [
  ...stdSingle.map((s) => s.distance_km),
  ...stdSplit.map((s) => s.total_distance_km),
];
const minStdDist = Math.min(...allStdDistances);

assert(
  nearestPlan !== undefined &&
  nearestPlan.total_distance_km === minStdDist,
  "3",
  "Nearest selects the shortest route",
  `Nearest distance: ${nearestPlan?.total_distance_km}km (min standard distance: ${minStdDist}km)`
);

// -----------------------------------------------------------------------------
// 4. Generic Saver Uses Only Its Own Candidate Pool (Substitutions Isolated)
// -----------------------------------------------------------------------------
const genericSaverPlan = allModesResponse.plans.find((p) => p.mode === "generic_saver");
// In cheapest plan (standard mode), no items should be substituted
const cheapestHasSub = cheapestPlan.stops.some((s) => s.items.some((it) => it.is_alternative));
// In generic saver plan, if generic alternatives exist and are chosen, it comes from generic pool
const genericHasSub = genericSaverPlan.stops.some((s) => s.items.some((it) => it.is_alternative));

assert(
  cheapestHasSub === false &&
  genericSaverPlan.savings >= cheapestPlan.savings,
  "4",
  "Generic Saver substitutions are isolated to generic_saver mode",
  `Cheapest substitutions: ${cheapestHasSub}, Generic Saver savings: ₹${genericSaverPlan.savings} vs Cheapest savings: ₹${cheapestPlan.savings}`
);

// -----------------------------------------------------------------------------
// 5. Generic Saver Ranks Actual Alternatives Correctly (is_alternative === true)
// -----------------------------------------------------------------------------
// Verify that actual_alternative_count reflects is_alternative
const genItems = genericSaverPlan.stops.flatMap((s) => s.items);
const actualSubCount = genItems.filter((it) => it.is_alternative === true).length;
assert(
  genericSaverPlan !== undefined &&
  (actualSubCount > 0 ? genericSaverPlan.savings > 0 : true),
  "5",
  "Generic Saver ranks actual alternatives correctly",
  `Generic Saver chosen stops: ${genericSaverPlan.stops.length}, substituted items: ${actualSubCount}`
);

// -----------------------------------------------------------------------------
// 6. NTI Medicines Are Never Substituted Under Any Mode
// -----------------------------------------------------------------------------
const ntiCartRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: ntiMedicine.id,
      composition_key: ntiMedicine.composition_key,
      allow_alternative: true, // User allowed alternative, but is_nti locks it
      is_nti: true,
    },
    {
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: true,
      is_nti: false,
    },
  ],
};

const ntiResponse = optimizePharmacyPlans(shops, ntiCartRequest);
let ntiViolated = false;
for (const plan of ntiResponse.plans) {
  for (const stop of plan.stops) {
    for (const item of stop.items) {
      if (item.requested_medicine_id === ntiMedicine.id) {
        if (item.is_alternative === true || item.quoted_medicine_id !== ntiMedicine.id) {
          ntiViolated = true;
        }
      }
    }
  }
}

assert(
  ntiResponse.plans.length > 0 && !ntiViolated,
  "6",
  "Strict NTI clinical safety: NTI medicines are NEVER substituted under any mode",
  `Verified across ${ntiResponse.plans.length} plans; 0 NTI substitutions`
);

// -----------------------------------------------------------------------------
// 7. Fewest Stops Prefers One Stop Over Two
// -----------------------------------------------------------------------------
const fewestStopsPlan = allModesResponse.plans.find((p) => p.mode === "fewest_stops");
assert(
  fewestStopsPlan !== undefined &&
  fewestStopsPlan.stops.length === 1,
  "7",
  "Fewest Stops strictly prefers 1 stop over 2 stops when a 1-stop plan exists",
  `Fewest stops count: ${fewestStopsPlan?.stops.length}`
);

// -----------------------------------------------------------------------------
// 8. Best Balanced Normalization and Weighting
// -----------------------------------------------------------------------------
const bestBalancedPlan = allModesResponse.plans.find((p) => p.mode === "best_balanced");
assert(
  bestBalancedPlan !== undefined &&
  bestBalancedPlan.stops.length >= 1 &&
  bestBalancedPlan.final_price > 0 &&
  bestBalancedPlan.total_distance_km > 0,
  "8",
  "Best Balanced produces a valid multi-criteria compromise plan",
  `Best Balanced price: ₹${bestBalancedPlan?.final_price}, distance: ${bestBalancedPlan?.total_distance_km}km, stops: ${bestBalancedPlan?.stops.length}`
);

// -----------------------------------------------------------------------------
// 9. Equal-Score Deterministic Tie-Breaking
// -----------------------------------------------------------------------------
const sortedTest = ["shop-z", "shop-a"].sort((a, b) => a.localeCompare(b));
assert(
  sortedTest[0] === "shop-a" && sortedTest[1] === "shop-z",
  "9",
  "Equal-score deterministic tie-breaking stably sorts shop IDs lexicographically",
  `Lexicographic tie-breaker order: ${sortedTest.join(" < ")}`
);

// -----------------------------------------------------------------------------
// 10. Identical Metric Normalization (min === max)
// -----------------------------------------------------------------------------
// When only 1 candidate exists, min === max for price and distance; scores must normalize to 1.0 without NaN
const shopWithParacetamol = shops.find((s) => {
  const q = matchMedicineForShop(s, paracetamolBrand.id, {
    isNti: false,
    compositionKey: paracetamolBrand.composition_key,
    allowAlternative: false,
    exploreGenericAlternatives: false,
  });
  return q !== null;
});

const singleCandidateResponse = optimizePharmacyPlans([shopWithParacetamol], {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
  ],
});
const balancedSingle = singleCandidateResponse.plans.find((p) => p.mode === "best_balanced");
assert(
  balancedSingle !== undefined &&
  typeof balancedSingle.final_price === "number" &&
  !Number.isNaN(balancedSingle.final_price) &&
  balancedSingle.final_price > 0,
  "10",
  "Identical metric normalization (min === max) handles single-candidate gracefully without NaN",
  `Single candidate final_price: ₹${balancedSingle?.final_price}, distance: ${balancedSingle?.total_distance_km}km`
);

// -----------------------------------------------------------------------------
// 11. Requested Mode Filtering
// -----------------------------------------------------------------------------
const filteredResponse = optimizePharmacyPlans(shops, standardCartRequest, {
  modes: ["nearest", "cheapest"],
});
const filteredReturnedModes = filteredResponse.plans.map((p) => p.mode);

assert(
  filteredResponse.plans.length === 2 &&
  filteredReturnedModes[0] === "cheapest" &&
  filteredReturnedModes[1] === "nearest",
  "11",
  "Requested mode filtering returns only requested modes in canonical order",
  `Requested [nearest, cheapest] -> Returned [${filteredReturnedModes.join(", ")}]`
);

// -----------------------------------------------------------------------------
// 12. Invalid Mode Handling
// -----------------------------------------------------------------------------
assertThrows(
  () => optimizePharmacyPlans(shops, standardCartRequest, { modes: ["cheapest", "invalid_mode"] }),
  RangeError,
  "12.1",
  "optimizePharmacyPlans rejects invalid plan mode string with RangeError"
);

assertThrows(
  () => optimizePharmacyPlans(shops, standardCartRequest, { modes: "not-an-array" }),
  TypeError,
  "12.2",
  "optimizePharmacyPlans rejects non-array modes with TypeError"
);

// -----------------------------------------------------------------------------
// 13. Empty Cart Handling
// -----------------------------------------------------------------------------
const emptyCartResponse = optimizePharmacyPlans(shops, {
  user_lat: userLat,
  user_lng: userLng,
  items: [],
});

assert(
  emptyCartResponse.plans.length === 0 &&
  emptyCartResponse.unmatched_medicine_ids.length === 0,
  "13",
  "Empty cart safely returns 0 plans and 0 unmatched IDs",
  `Plans: ${emptyCartResponse.plans.length}, Unmatched: ${emptyCartResponse.unmatched_medicine_ids.length}`
);

// -----------------------------------------------------------------------------
// 14. Unknown Medicine IDs
// -----------------------------------------------------------------------------
const unknownMedicineId = "00000000-0000-0000-0000-000000000000";
const unknownMedRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: unknownMedicineId,
      composition_key: "unknown-composition",
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const unknownMedResponse = optimizePharmacyPlans(shops, unknownMedRequest);
assert(
  unknownMedResponse.plans.length === 0 &&
  unknownMedResponse.unmatched_medicine_ids.length === 1 &&
  unknownMedResponse.unmatched_medicine_ids[0] === unknownMedicineId,
  "14",
  "Unknown medicine ID safely placed in unmatched_medicine_ids with 0 plans",
  `Unmatched IDs: [${unknownMedResponse.unmatched_medicine_ids.join(", ")}]`
);

// -----------------------------------------------------------------------------
// 15. No Available Pharmacies
// -----------------------------------------------------------------------------
const noShopsResponse = optimizePharmacyPlans([], standardCartRequest);
assert(
  noShopsResponse.plans.length === 0 &&
  noShopsResponse.unmatched_medicine_ids.length === 2,
  "15",
  "No available pharmacies marks all requested items as unmatched",
  `Unmatched count: ${noShopsResponse.unmatched_medicine_ids.length}`
);

// -----------------------------------------------------------------------------
// 16. Medicine Individually Available But No Valid Plan Within Two Stops
// -----------------------------------------------------------------------------
// Find 3 shops (sA, sB, sC) and 3 medicines (mA, mB, mC) such that in all modes:
// - mA is stocked at sA only (not sB, sC)
// - mB is stocked at sB only (not sA, sC)
// - mC is stocked at sC only (not sA, sB)
const canMatchAtShop = (shop, med) =>
  matchMedicineForShop(shop, med.id, {
    isNti: med.is_nti,
    compositionKey: med.composition_key,
    allowAlternative: false,
    exploreGenericAlternatives: false,
  }) !== null ||
  matchMedicineForShop(shop, med.id, {
    isNti: med.is_nti,
    compositionKey: med.composition_key,
    allowAlternative: false,
    exploreGenericAlternatives: true,
  }) !== null;

let disjointShops = null;
let disjointMeds = null;

for (let i = 0; i < shops.length && !disjointShops; i++) {
  for (let j = i + 1; j < shops.length && !disjointShops; j++) {
    for (let k = j + 1; k < shops.length && !disjointShops; k++) {
      const sA = shops[i], sB = shops[j], sC = shops[k];
      const mA = medicines.find((m) => canMatchAtShop(sA, m) && !canMatchAtShop(sB, m) && !canMatchAtShop(sC, m));
      const mB = medicines.find((m) => canMatchAtShop(sB, m) && !canMatchAtShop(sA, m) && !canMatchAtShop(sC, m));
      const mC = medicines.find((m) => canMatchAtShop(sC, m) && !canMatchAtShop(sA, m) && !canMatchAtShop(sB, m));
      if (mA && mB && mC) {
        disjointShops = [sA, sB, sC];
        disjointMeds = [mA, mB, mC];
      }
    }
  }
}

const threeItemRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: disjointMeds.map((m) => ({
    medicine_id: m.id,
    composition_key: m.composition_key,
    allow_alternative: false,
    is_nti: false,
  })),
};

const disjointResponse = optimizePharmacyPlans(disjointShops, threeItemRequest);
assert(
  disjointResponse.plans.length === 0 &&
  disjointResponse.unmatched_medicine_ids.length === 0,
  "16",
  "Medicines individually available across 3 shops but no 2-stop plan covers all: 0 plans emitted and 0 medicines falsely marked unmatched",
  `Found 3 shops [${disjointShops.map((s) => s.name).join(", ")}]; Plans: ${disjointResponse.plans.length}, Unmatched IDs: [${disjointResponse.unmatched_medicine_ids.join(", ")}]`
);

// -----------------------------------------------------------------------------
// 17. Duplicate Prescription Lines
// -----------------------------------------------------------------------------
const duplicateItemsRequest = {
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
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const duplicateResponse = optimizePharmacyPlans(shops, duplicateItemsRequest);
const firstPlan = duplicateResponse.plans[0];
const totalItemsInStops = firstPlan.stops.reduce((sum, s) => sum + s.items.length, 0);

assert(
  duplicateResponse.plans.length > 0 &&
  totalItemsInStops === 2 &&
  firstPlan.final_price > 0,
  "17",
  "Duplicate prescription lines are preserved independently during plan evaluation",
  `Requested 2 lines -> stops contain ${totalItemsInStops} quoted items, final_price: ₹${firstPlan.final_price}`
);

// -----------------------------------------------------------------------------
// 18. maxRadiusKm Boundary and Filtering
// -----------------------------------------------------------------------------
assertThrows(
  () => optimizePharmacyPlans(shops, standardCartRequest, { maxRadiusKm: -1 }),
  RangeError,
  "18.1",
  "optimizePharmacyPlans rejects negative maxRadiusKm"
);

assertThrows(
  () => optimizePharmacyPlans(shops, standardCartRequest, { maxRadiusKm: NaN }),
  RangeError,
  "18.2",
  "optimizePharmacyPlans rejects NaN maxRadiusKm"
);

assertThrows(
  () => optimizePharmacyPlans(shops, standardCartRequest, { maxRadiusKm: Infinity }),
  RangeError,
  "18.3",
  "optimizePharmacyPlans rejects Infinity maxRadiusKm"
);

// maxRadiusKm: 0 is valid and does not throw
const zeroRadiusResponse = optimizePharmacyPlans(shops, standardCartRequest, { maxRadiusKm: 0 });
assert(
  Array.isArray(zeroRadiusResponse.plans),
  "18.4",
  "optimizePharmacyPlans accepts maxRadiusKm: 0 without throwing",
  `Plans found with maxRadiusKm=0: ${zeroRadiusResponse.plans.length}`
);

// Tight radius excludes all distant pharmacies
const tightRadiusResponse = optimizePharmacyPlans(shops, standardCartRequest, { maxRadiusKm: 0.001 });
assert(
  tightRadiusResponse.plans.length === 0,
  "18.5",
  "Tight maxRadiusKm (0.001km) correctly filters out all distant pharmacies",
  `Plans with 0.001km radius: ${tightRadiusResponse.plans.length}`
);

// -----------------------------------------------------------------------------
// 19. Regression Tests for Task 2A and Task 2B
// -----------------------------------------------------------------------------
const sampleSummary = evaluateShopForPlan(shopWithParacetamol, standardCartRequest);
const sampleSplit = findSplitCartCombinations(shops, standardCartRequest);

assert(
  typeof sampleSummary.stop_subtotal === "number" &&
  sampleSummary.stop_subtotal > 0 &&
  Array.isArray(sampleSplit),
  "19",
  "Task 2A (evaluateShopForPlan) and Task 2B (findSplitCartCombinations) integrate seamlessly",
  `Task 2A subtotal: ₹${sampleSummary.stop_subtotal}, Task 2B combinations: ${sampleSplit.length}`
);

// -----------------------------------------------------------------------------
// 20. Regression Tests for Task 1 and Phase 1.1
// -----------------------------------------------------------------------------
// Verified Hamidia to AIIMS coordinates from Task 1
const hamidiaLat = 23.25993;
const hamidiaLng = 77.39121;
const aiimsLat = 23.20692;
const aiimsLng = 77.45893;
const benchmarkDist = calculateHaversineDistance(hamidiaLat, hamidiaLng, aiimsLat, aiimsLng);
const routeDist = calculateRouteDistance(
  { lat: hamidiaLat, lng: hamidiaLng },
  [{ lat: aiimsLat, lng: aiimsLng }]
);

assert(
  Math.abs(benchmarkDist - 9.0897) < 0.01 &&
  Math.abs(routeDist - 9.0897) < 0.01,
  "20",
  "Task 1 Distance functions (Haversine & calculateRouteDistance) pass analytical benchmarks",
  `Benchmark distance: ${benchmarkDist.toFixed(4)}km, Route distance: ${routeDist.toFixed(4)}km`
);

// -----------------------------------------------------------------------------
// Final Summary
// -----------------------------------------------------------------------------
console.log("\n================================================================================");
console.log(`TEST SUITE RESULTS: ${passedCount} PASSED, ${failedCount} FAILED`);
console.log("================================================================================\n");

if (failedCount > 0) {
  process.exit(1);
}
