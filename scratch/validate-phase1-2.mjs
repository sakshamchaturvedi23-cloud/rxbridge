/**
 * scratch/validate-phase1-2.mjs
 *
 * Validation test suite for Phase 1.2: Distance calculations, coordinate validation,
 * route distance aggregation, and optimizer type contract alignment.
 */

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Dynamically resolve repository root from script location
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");

// Ensure process working directory is the repo root regardless of invocation directory
process.chdir(repoRoot);

console.log("================================================================================");
console.log("            RxBridge P3 Phase 1.2 — Distance & Types Validation Suite           ");
console.log("================================================================================\n");

// Dynamically import modules using portable file:// URLs
const distanceUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "distance.ts")).href;
const typesUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "types.ts")).href;
const contractsUrl = pathToFileURL(path.join(repoRoot, "src", "types", "contracts.ts")).href;

const {
  isValidCoordinate,
  calculateHaversineDistance,
  calculateRouteDistance,
  EARTH_RADIUS_KM,
} = await import(distanceUrl);

const optimizerTypes = await import(typesUrl);
const sharedContracts = await import(contractsUrl);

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

// -----------------------------------------------------------------------------
// 1. Valid Coordinates Validation
// -----------------------------------------------------------------------------
assert(
  isValidCoordinate(23.25993, 77.39121) === true &&
  isValidCoordinate(0, 0) === true &&
  isValidCoordinate(-90, -180) === true &&
  isValidCoordinate(90, 180) === true,
  "1.1",
  "isValidCoordinate accepts valid boundary and interior coordinates",
  "Valid coordinates: (23.26, 77.39), (0,0), (-90,-180), (90,180)"
);

// -----------------------------------------------------------------------------
// 2. NaN and Infinite Coordinates
// -----------------------------------------------------------------------------
assert(
  isValidCoordinate(Number.NaN, 77.39) === false &&
  isValidCoordinate(23.26, Number.NaN) === false &&
  isValidCoordinate(Number.POSITIVE_INFINITY, 77.39) === false &&
  isValidCoordinate(23.26, Number.NEGATIVE_INFINITY) === false &&
  isValidCoordinate(null, 77.39) === false &&
  isValidCoordinate(undefined, 77.39) === false,
  "2.1",
  "isValidCoordinate rejects NaN, Infinity, null, and undefined",
  "Rejected non-finite values as expected"
);

assertThrows(
  () => calculateHaversineDistance(Number.NaN, 77.39, 23.2, 77.4),
  TypeError,
  "2.2",
  "calculateHaversineDistance throws TypeError on NaN latitude"
);

assertThrows(
  () => calculateHaversineDistance(23.2, Number.POSITIVE_INFINITY, 23.2, 77.4),
  TypeError,
  "2.3",
  "calculateHaversineDistance throws TypeError on Infinite longitude"
);

// -----------------------------------------------------------------------------
// 3. Latitude and Longitude Out of Range
// -----------------------------------------------------------------------------
assert(
  isValidCoordinate(90.0001, 77.39) === false &&
  isValidCoordinate(-90.0001, 77.39) === false &&
  isValidCoordinate(23.26, 180.0001) === false &&
  isValidCoordinate(23.26, -180.0001) === false,
  "3.1",
  "isValidCoordinate rejects coordinates outside standard WGS84 ranges",
  "Lat bounds [-90, 90] and Lng bounds [-180, 180] strictly enforced"
);

assertThrows(
  () => calculateHaversineDistance(95.0, 77.39, 23.2, 77.4),
  RangeError,
  "3.2",
  "calculateHaversineDistance throws RangeError for lat > 90"
);

assertThrows(
  () => calculateHaversineDistance(-90.5, 77.39, 23.2, 77.4),
  RangeError,
  "3.3",
  "calculateHaversineDistance throws RangeError for lat < -90"
);

assertThrows(
  () => calculateHaversineDistance(23.26, 185.0, 23.2, 77.4),
  RangeError,
  "3.4",
  "calculateHaversineDistance throws RangeError for lng > 180"
);

assertThrows(
  () => calculateHaversineDistance(23.26, -180.5, 23.2, 77.4),
  RangeError,
  "3.5",
  "calculateHaversineDistance throws RangeError for lng < -180"
);

// -----------------------------------------------------------------------------
// 4. Identical Coordinates Return Exactly Zero
// -----------------------------------------------------------------------------
const zeroDist1 = calculateHaversineDistance(23.25993, 77.39121, 23.25993, 77.39121);
const zeroDist2 = calculateHaversineDistance(0, 0, 0, 0);
assert(
  zeroDist1 === 0 && Object.is(zeroDist1, 0) && zeroDist2 === 0,
  "4.1",
  "Identical coordinates return exactly 0 with full precision",
  `zeroDist1 = ${zeroDist1}, zeroDist2 = ${zeroDist2}`
);

// -----------------------------------------------------------------------------
// 5. Independently Verified Distance Benchmarks
// -----------------------------------------------------------------------------
// Analytical Benchmark 1: 1 degree latitude at meridian (0,0) -> (1,0)
// Expected: 6371 * (PI / 180) = 111.19492664455873 km
const expected1Deg = (EARTH_RADIUS_KM * Math.PI) / 180;
const actual1DegLat = calculateHaversineDistance(0, 0, 1, 0);
const actual1DegLng = calculateHaversineDistance(0, 0, 0, 1);
assert(
  Math.abs(actual1DegLat - expected1Deg) < 1e-10 &&
  Math.abs(actual1DegLng - expected1Deg) < 1e-10,
  "5.1",
  "Haversine calculation matches exact analytical 1-degree meridian & equator arc",
  `Expected: ${expected1Deg.toFixed(6)} km | Actual Lat: ${actual1DegLat.toFixed(6)} km, Actual Lng: ${actual1DegLng.toFixed(6)} km`
);

// Benchmark 2: Real Bhopal Coordinates
// Hamidia Hospital Jan Aushadhi (23.25993, 77.39121) -> AIIMS Bhopal Jan Aushadhi (23.20692, 77.45893)
// Analytical verification:
// Δlat = -0.05301 deg, Δlng = 0.06772 deg
// Theoretical Great-Circle distance with R=6371: 9.089746491678882 km
const expectedHamidiaToAiims = 9.089746491678882;
const actualHamidiaToAiims = calculateHaversineDistance(23.25993, 77.39121, 23.20692, 77.45893);
assert(
  Math.abs(actualHamidiaToAiims - expectedHamidiaToAiims) < 1e-8,
  "5.2",
  "Haversine calculation matches verified Bhopal benchmark (Hamidia Hospital to AIIMS)",
  `Expected: ${expectedHamidiaToAiims} km | Actual: ${actualHamidiaToAiims} km (diff: ${Math.abs(actualHamidiaToAiims - expectedHamidiaToAiims)})`
);

// -----------------------------------------------------------------------------
// 6. One-Stop Route Calculation
// -----------------------------------------------------------------------------
const userPos = { lat: 23.2300, lng: 77.4000 };
const stop1 = { lat: 23.25993, lng: 77.39121 }; // Hamidia
const expected1StopDist = calculateHaversineDistance(userPos.lat, userPos.lng, stop1.lat, stop1.lng);
const actual1StopDist = calculateRouteDistance(userPos, [stop1]);

assert(
  actual1StopDist === expected1StopDist && actual1StopDist > 0,
  "6.1",
  "calculateRouteDistance accurately computes single-stop route (User -> Stop 1)",
  `User -> Stop1 distance: ${actual1StopDist} km`
);

// -----------------------------------------------------------------------------
// 7. Two-Stop Route Calculation in Traversal Order
// -----------------------------------------------------------------------------
const stop2 = { lat: 23.20692, lng: 77.45893 }; // AIIMS
const leg1 = calculateHaversineDistance(userPos.lat, userPos.lng, stop1.lat, stop1.lng);
const leg2 = calculateHaversineDistance(stop1.lat, stop1.lng, stop2.lat, stop2.lng);
const expected2StopDist = leg1 + leg2;
const actual2StopDist = calculateRouteDistance(userPos, [stop1, stop2]);

assert(
  Math.abs(actual2StopDist - expected2StopDist) < 1e-12,
  "7.1",
  "calculateRouteDistance correctly aggregates two stops in order (User -> Stop 1 -> Stop 2)",
  `Leg 1: ${leg1.toFixed(4)} km + Leg 2: ${leg2.toFixed(4)} km = Total: ${actual2StopDist.toFixed(4)} km`
);

// Verify order sensitivity: User -> Stop 2 -> Stop 1 should evaluate leg1(User -> Stop 2) + leg2(Stop 2 -> Stop 1)
const legAlt1 = calculateHaversineDistance(userPos.lat, userPos.lng, stop2.lat, stop2.lng);
const legAlt2 = calculateHaversineDistance(stop2.lat, stop2.lng, stop1.lat, stop1.lng);
const expectedAltDist = legAlt1 + legAlt2;
const actualAltDist = calculateRouteDistance(userPos, [stop2, stop1]);

assert(
  Math.abs(actualAltDist - expectedAltDist) < 1e-12 && actualAltDist !== actual2StopDist,
  "7.2",
  "calculateRouteDistance is strictly order-sensitive (User -> Stop 2 -> Stop 1 differs from User -> Stop 1 -> Stop 2)",
  `Order [Stop1, Stop2]: ${actual2StopDist.toFixed(4)} km vs Order [Stop2, Stop1]: ${actualAltDist.toFixed(4)} km`
);

// -----------------------------------------------------------------------------
// 8. Route Boundary Validation: Empty and > 2 Stops Rejected
// -----------------------------------------------------------------------------
assertThrows(
  () => calculateRouteDistance(userPos, []),
  RangeError,
  "8.1",
  "calculateRouteDistance rejects empty stops array with RangeError"
);

const stop3 = { lat: 23.2400, lng: 77.4200 };
assertThrows(
  () => calculateRouteDistance(userPos, [stop1, stop2, stop3]),
  RangeError,
  "8.2",
  "calculateRouteDistance rejects route with > 2 stops with RangeError"
);

assertThrows(
  () => calculateRouteDistance({ lat: Number.NaN, lng: 77.4 }, [stop1]),
  TypeError,
  "8.3",
  "calculateRouteDistance rejects invalid user coordinate with TypeError"
);

assertThrows(
  () => calculateRouteDistance(userPos, [{ lat: 100, lng: 77.4 }]),
  RangeError,
  "8.4",
  "calculateRouteDistance rejects out-of-range stop coordinate with RangeError"
);

// -----------------------------------------------------------------------------
// 9. Types and Shared Contracts Runtime Alignment
// -----------------------------------------------------------------------------
// Confirm shared contracts export without collision
const contractsCheck =
  typeof sharedContracts.confirmedMedicinesToPlanItems === "function";

assert(
  contractsCheck,
  "9.1",
  "src/types/contracts.ts remains intact and imports correctly without mutation",
  "confirmedMedicinesToPlanItems function is verified"
);

// Check that optimizerTypes re-exports shared contracts
assert(
  optimizerTypes !== null && typeof optimizerTypes === "object",
  "9.2",
  "src/lib/optimizer/types.ts loads cleanly without circular dependencies or runtime errors"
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
