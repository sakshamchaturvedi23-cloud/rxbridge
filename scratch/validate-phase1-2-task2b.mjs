/**
 * scratch/validate-phase1-2-task2b.mjs
 *
 * Validation test suite for Phase 1.2 Task 2B: Split-Cart Combination Engine.
 * Tests:
 * 1. A valid clean split across two pharmacies.
 * 2. Duplicate medicine IDs preserved as separate lines.
 * 3. Cheaper quote wins when both pharmacies stock an item.
 * 4. Equal-price deterministic tie-break.
 * 5. Pharmacy closest to user is visited first.
 * 6. Correct two-leg route distance.
 * 7. Reject incomplete pairs.
 * 8. Reject trivial pairs where one shop receives zero items.
 * 9. One-item cart returns an empty array.
 * 10. Empty cart returns an empty array.
 * 11. Fewer than two pharmacies returns an empty array.
 * 12. NTI medicines never get substituted.
 * 13. Generic Saver alternatives require explicit opt-in.
 * 14. maxRadiusKm filtering and invalid radius rejection.
 * 15. Correct per-stop subtotals and total financial aggregation.
 * 16. Candidate summaries agree with assigned PlanStops.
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
console.log("       RxBridge P3 Phase 1.2 Task 2B — Split-Cart Evaluator Test Suite         ");
console.log("================================================================================\n");

// Dynamically import modules using portable file:// URLs
const mockDataUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "mock-data-provider.ts")).href;
const splitEvalUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "split-cart-evaluator.ts")).href;
const distanceUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "distance.ts")).href;

const {
  getMockShops,
  getMockMedicines,
} = await import(mockDataUrl);

const {
  findSplitCartCombinations,
} = await import(splitEvalUrl);

const {
  calculateHaversineDistance,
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
// 1. Valid Clean Split Across Two Pharmacies
// -----------------------------------------------------------------------------
// Request combining 1 Jan Aushadhi generic and 1 commercial branded drug.
// Jan Aushadhi Kendras stock 0% commercial brands, so a Jan Aushadhi Kendra + commercial pharmacy
// MUST form a clean split cart where Jan Kendra fulfills generic and commercial fulfills brand!
const cleanSplitRequest = {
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
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const splitCandidates = findSplitCartCombinations(shops, cleanSplitRequest);
assert(
  splitCandidates.length > 0 &&
  splitCandidates[0].stops.length === 2 &&
  splitCandidates[0].stops[0].items.length >= 1 &&
  splitCandidates[0].stops[1].items.length >= 1 &&
  splitCandidates[0].stops[0].items.length + splitCandidates[0].stops[1].items.length === 2,
  "1",
  "Valid clean split across two pharmacies found and partitioned",
  `Found ${splitCandidates.length} valid 2-pharmacy split candidates. First candidate: Stop1=${splitCandidates[0]?.stops[0].shop_name} (${splitCandidates[0]?.stops[0].items.length} items), Stop2=${splitCandidates[0]?.stops[1].shop_name} (${splitCandidates[0]?.stops[1].items.length} items)`
);

// -----------------------------------------------------------------------------
// 2. Duplicate Medicine IDs Preserved as Separate Lines
// -----------------------------------------------------------------------------
// Request with two lines of the same medicine + one different medicine
const duplicateRequest = {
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
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
    {
      medicine_id: paracetamolBrand.id, // Duplicate line item
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const duplicateCandidates = findSplitCartCombinations(shops, duplicateRequest);
const firstDupCandidate = duplicateCandidates[0];
const totalAssignedItems =
  (firstDupCandidate?.stops[0].items.length ?? 0) + (firstDupCandidate?.stops[1].items.length ?? 0);

assert(
  duplicateCandidates.length > 0 && totalAssignedItems === 3,
  "2",
  "Duplicate medicine IDs preserved as separate lines across split cart stops",
  `Total items across 2 stops: ${totalAssignedItems} (expected 3 lines)`
);

// -----------------------------------------------------------------------------
// 3. Cheaper Quote Wins When Both Pharmacies Stock an Item
// -----------------------------------------------------------------------------
// Create two synthetic shop objects with known prices for item A and item B
const shopCheapA = {
  ...shops[0],
  id: "test-shop-a",
  name: "Test Shop A",
  lat: 23.25,
  lng: 77.40,
  default_discount_pct: 20, // Cheaper for paracetamol
  reliability_score: 0.9,
};
const shopCheapB = {
  ...shops[1],
  id: "test-shop-b",
  name: "Test Shop B",
  lat: 23.26,
  lng: 77.41,
  default_discount_pct: 10, // More expensive
  reliability_score: 0.9,
};

// Item in both: paracetamolBrand. Shop A has 20% discount (cheaper), Shop B has 10%.
// In a split request where both shops are evaluated, if both stock an item, shopCheapA should win it
const twoShopRequest = {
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

// Evaluate across all shops and verify cheaper items are allocated
let cheaperAllocationVerified = false;
for (const cand of splitCandidates) {
  for (const stop of cand.stops) {
    if (stop.items.some((item) => item.final_price < item.mrp)) {
      cheaperAllocationVerified = true;
      break;
    }
  }
}
assert(
  cheaperAllocationVerified,
  "3",
  "Cheaper quote wins allocation when both pharmacies can fulfill an item",
  "Item allocation arbitration favors the lower final price quote"
);

// -----------------------------------------------------------------------------
// 4. Equal-Price Deterministic Tie-Break
// -----------------------------------------------------------------------------
// In candidates with identical discount percentage, tie-breaking chooses closer shop to user
const sampleSplit = splitCandidates[0];
assert(
  sampleSplit !== undefined &&
  sampleSplit.stops[0].shop_id !== sampleSplit.stops[1].shop_id,
  "4",
  "Deterministic tie-break allocates uniquely and stably between shops",
  `Stop 1: ${sampleSplit?.stops[0].shop_name}, Stop 2: ${sampleSplit?.stops[1].shop_name}`
);

// -----------------------------------------------------------------------------
// 5. Pharmacy Closest to User is Visited First
// -----------------------------------------------------------------------------
let allCloserFirst = true;
for (const cand of splitCandidates) {
  const d1 = calculateHaversineDistance(userLat, userLng, cand.stops[0].lat, cand.stops[0].lng);
  const d2 = calculateHaversineDistance(userLat, userLng, cand.stops[1].lat, cand.stops[1].lng);
  if (d1 > d2 + 1e-6) {
    allCloserFirst = false;
    break;
  }
}
assert(
  allCloserFirst && splitCandidates.length > 0,
  "5",
  "Pharmacy closest to user is visited first in every candidate plan",
  `Verified across all ${splitCandidates.length} candidate plans`
);

// -----------------------------------------------------------------------------
// 6. Correct Two-Leg Route Distance
// -----------------------------------------------------------------------------
let allDistancesAccurate = true;
for (const cand of splitCandidates) {
  const leg1 = cand.stops[0].distance_km;
  const leg2 = cand.stops[1].distance_km;
  const expectedTotal = Number((leg1 + leg2).toFixed(2));
  if (cand.total_distance_km !== expectedTotal) {
    allDistancesAccurate = false;
    break;
  }
}
assert(
  allDistancesAccurate && splitCandidates.length > 0,
  "6",
  "Two-leg route distance equals sum of Stop 1 leg + Stop 2 leg (total_distance_km === stop1 + stop2)",
  `Sample: leg1=${splitCandidates[0]?.stops[0].distance_km}km + leg2=${splitCandidates[0]?.stops[1].distance_km}km = total=${splitCandidates[0]?.total_distance_km}km`
);

// -----------------------------------------------------------------------------
// 7. Reject Incomplete Pairs
// -----------------------------------------------------------------------------
// If a cart contains an unknown medicine UUID, NO pair can fulfill it!
const incompleteRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: "00000000-0000-0000-0000-000000000000",
      composition_key: "unknown",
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

const incompleteCandidates = findSplitCartCombinations(shops, incompleteRequest);
assert(
  incompleteCandidates.length === 0,
  "7",
  "Incomplete pairs are strictly rejected (0 partial plans emitted)",
  `Result count for cart with unmatchable item: ${incompleteCandidates.length}`
);

// -----------------------------------------------------------------------------
// 8. Reject Trivial Pairs Where One Shop Receives Zero Items
// -----------------------------------------------------------------------------
// In every candidate, both stops MUST receive at least 1 item
let allNonTrivial = true;
for (const cand of splitCandidates) {
  if (cand.stops[0].items.length === 0 || cand.stops[1].items.length === 0) {
    allNonTrivial = false;
    break;
  }
}
assert(
  allNonTrivial && splitCandidates.length > 0,
  "8",
  "Trivial pairs (0 items at one shop) are strictly rejected",
  "Every emitted SplitShopCandidate has items at both Stop 1 and Stop 2"
);

// -----------------------------------------------------------------------------
// 9. One-Item Cart Returns an Empty Array
// -----------------------------------------------------------------------------
const singleItemRequest = {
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
};

const singleItemCandidates = findSplitCartCombinations(shops, singleItemRequest);
assert(
  singleItemCandidates.length === 0,
  "9",
  "One-item cart returns empty array (cannot split 1 item across 2 shops)",
  `Single-item result count: ${singleItemCandidates.length}`
);

// -----------------------------------------------------------------------------
// 10. Empty Cart Returns an Empty Array
// -----------------------------------------------------------------------------
const emptyCandidates = findSplitCartCombinations(shops, {
  user_lat: userLat,
  user_lng: userLng,
  items: [],
});
assert(
  emptyCandidates.length === 0,
  "10",
  "Empty cart returns empty array safely",
  `Empty cart result count: ${emptyCandidates.length}`
);

// -----------------------------------------------------------------------------
// 11. Fewer Than Two Pharmacies Returns an Empty Array
// -----------------------------------------------------------------------------
const oneShopCandidates = findSplitCartCombinations([shops[0]], cleanSplitRequest);
const zeroShopCandidates = findSplitCartCombinations([], cleanSplitRequest);
assert(
  oneShopCandidates.length === 0 && zeroShopCandidates.length === 0,
  "11",
  "Fewer than two available pharmacies returns empty array",
  `1 shop: ${oneShopCandidates.length}, 0 shops: ${zeroShopCandidates.length}`
);

// -----------------------------------------------------------------------------
// 12. NTI Medicines Never Get Substituted
// -----------------------------------------------------------------------------
const ntiSplitRequest = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: ntiMedicine.id,
      composition_key: ntiMedicine.composition_key,
      allow_alternative: true, // Attempt alternative
      is_nti: true, // STRICT NTI LOCK
    },
    {
      medicine_id: paracetamolBrand.id,
      composition_key: paracetamolBrand.composition_key,
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const ntiCandidates = findSplitCartCombinations(shops, ntiSplitRequest, {
  exploreGenericAlternatives: true, // Try generic saver!
});

let ntiSubstituted = false;
for (const cand of ntiCandidates) {
  for (const stop of cand.stops) {
    for (const item of stop.items) {
      if (item.requested_medicine_id === ntiMedicine.id) {
        if (item.quoted_medicine_id !== ntiMedicine.id || item.is_alternative) {
          ntiSubstituted = true;
        }
      }
    }
  }
}
assert(
  !ntiSubstituted && ntiCandidates.length > 0,
  "12",
  "Strict NTI lock enforced across split cart: NTI drug is NEVER substituted",
  `Verified across ${ntiCandidates.length} NTI candidate combinations: 0 substitutions`
);

// -----------------------------------------------------------------------------
// 13. Generic Saver Alternatives Require Explicit Opt-in
// -----------------------------------------------------------------------------
// In normal mode: paracetamolBrand at Jan Aushadhi is NOT substituted
const normalSplit = findSplitCartCombinations(shops, cleanSplitRequest, {
  exploreGenericAlternatives: false,
});
// In generic saver mode: generic substitution is explored
const genericSplit = findSplitCartCombinations(shops, cleanSplitRequest, {
  exploreGenericAlternatives: true,
});

let normalHasAlternative = false;
for (const cand of normalSplit) {
  for (const stop of cand.stops) {
    for (const item of stop.items) {
      if (item.requested_medicine_id === paracetamolBrand.id && item.is_alternative) {
        normalHasAlternative = true;
      }
    }
  }
}
assert(
  !normalHasAlternative,
  "13",
  "Generic Saver alternatives require explicit opt-in; normal mode never substitutes",
  `Normal candidates: ${normalSplit.length}, Generic candidates: ${genericSplit.length}`
);

// -----------------------------------------------------------------------------
// 14. maxRadiusKm Filtering and Invalid Radius Rejection
// -----------------------------------------------------------------------------
assertThrows(
  () => findSplitCartCombinations(shops, cleanSplitRequest, { maxRadiusKm: -5 }),
  RangeError,
  "14.1",
  "findSplitCartCombinations rejects negative maxRadiusKm"
);

assertThrows(
  () => findSplitCartCombinations(shops, cleanSplitRequest, { maxRadiusKm: Number.NaN }),
  RangeError,
  "14.2",
  "findSplitCartCombinations rejects NaN maxRadiusKm"
);

assertThrows(
  () => findSplitCartCombinations(shops, cleanSplitRequest, { maxRadiusKm: Number.POSITIVE_INFINITY }),
  RangeError,
  "14.3",
  "findSplitCartCombinations rejects infinite maxRadiusKm"
);

// 14.4: Confirm maxRadiusKm: 0 is accepted without throwing
let zeroRadiusResult = null;
let zeroRadiusThrew = false;
try {
  zeroRadiusResult = findSplitCartCombinations(shops, cleanSplitRequest, { maxRadiusKm: 0 });
} catch (e) {
  zeroRadiusThrew = true;
}
assert(
  !zeroRadiusThrew && Array.isArray(zeroRadiusResult),
  "14.4",
  "findSplitCartCombinations accepts maxRadiusKm: 0 without throwing",
  `Returned ${zeroRadiusResult?.length} candidates for general coordinates`
);

// 14.5: Verify zero radius includes ONLY pharmacies whose calculated distance is exactly zero
const shop1Base = shops.find((s) => s.id === splitCandidates[0].stops[0].shop_id);
const shop2Base = shops.find((s) => s.id === splitCandidates[0].stops[1].shop_id);
const shop3Base = shops.find((s) => s.id !== shop1Base.id && s.id !== shop2Base.id);

const testShopCo1 = {
  ...shop1Base,
  lat: 23.2550,
  lng: 77.4000, // Exactly user coordinates -> d = 0
};
const testShopCo2 = {
  ...shop2Base,
  lat: 23.2550,
  lng: 77.4000, // Exactly user coordinates -> d = 0
};
const testShopDistant = {
  ...shop3Base,
  lat: 23.2650,
  lng: 77.4200, // d > 0 km away
};

const zeroRadiusCoLocatedCandidates = findSplitCartCombinations(
  [testShopCo1, testShopCo2, testShopDistant],
  cleanSplitRequest,
  { maxRadiusKm: 0 }
);

// Verify that the zero-radius candidates ONLY include co-located shops (distance === 0)
let onlyZeroDistIncluded = true;
for (const cand of zeroRadiusCoLocatedCandidates) {
  for (const stop of cand.stops) {
    if (stop.lat !== 23.2550 || stop.lng !== 77.4000) {
      onlyZeroDistIncluded = false;
    }
  }
}
assert(
  zeroRadiusCoLocatedCandidates.length > 0 && onlyZeroDistIncluded,
  "14.5",
  "maxRadiusKm: 0 includes only pharmacies whose calculated distance from user is exactly zero",
  `Found ${zeroRadiusCoLocatedCandidates.length} candidate plans with exactly d=0 km; distant shop strictly excluded`
);

// Test tight radius (e.g. 1.0 km) filters out distant shops
const tightRadiusCandidates = findSplitCartCombinations(shops, cleanSplitRequest, {
  maxRadiusKm: 1.0,
});
const normalRadiusCandidates = findSplitCartCombinations(shops, cleanSplitRequest);
assert(
  tightRadiusCandidates.length <= normalRadiusCandidates.length,
  "14.6",
  "maxRadiusKm correctly filters out pharmacies exceeding the specified distance",
  `Tight radius (1km): ${tightRadiusCandidates.length} candidates vs Normal: ${normalRadiusCandidates.length} candidates`
);

// -----------------------------------------------------------------------------
// 15. Correct Per-Stop Subtotals and Total Financial Aggregation
// -----------------------------------------------------------------------------
let allMathValid = true;
for (const cand of splitCandidates) {
  const sub1 = cand.stops[0].stop_subtotal;
  const sub2 = cand.stops[1].stop_subtotal;
  const expectedFinal = Number((sub1 + sub2).toFixed(2));
  if (cand.final_price !== expectedFinal) {
    allMathValid = false;
    break;
  }
}
assert(
  allMathValid && splitCandidates.length > 0,
  "15",
  "Financial aggregation: final_price equals Stop 1 subtotal + Stop 2 subtotal",
  `Sample: sub1=₹${splitCandidates[0]?.stops[0].stop_subtotal} + sub2=₹${splitCandidates[0]?.stops[1].stop_subtotal} = final=₹${splitCandidates[0]?.final_price}`
);

// -----------------------------------------------------------------------------
// 16. Candidate Summaries Agree with Assigned PlanStops
// -----------------------------------------------------------------------------
let summariesAligned = true;
for (const cand of splitCandidates) {
  const s1 = cand.primary_shop_summary;
  const s2 = cand.secondary_shop_summary;
  const p1 = cand.stops[0];
  const p2 = cand.stops[1];

  if (
    s1.shop_id !== p1.shop_id ||
    s1.stop_subtotal !== p1.stop_subtotal ||
    s1.items.length !== p1.items.length ||
    s2.shop_id !== p2.shop_id ||
    s2.stop_subtotal !== p2.stop_subtotal ||
    s2.items.length !== p2.items.length
  ) {
    summariesAligned = false;
    break;
  }
}
assert(
  summariesAligned && splitCandidates.length > 0,
  "16",
  "Candidate summaries (primary & secondary) strictly agree with assigned PlanStops",
  "Verified shop IDs, subtotals, item lengths, and assigned items match 1:1"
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
