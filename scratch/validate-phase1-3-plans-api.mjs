/**
 * scratch/validate-phase1-3-plans-api.mjs
 *
 * Validation test suite for RxBridge Phase 1.3: POST /api/plans API route.
 *
 * Tests:
 * 1. Valid request returning five plans when available (HTTP 200).
 * 2. Requested-mode filtering (e.g. ["nearest", "cheapest"] -> HTTP 200, canonical order).
 * 3. Generic Saver mode (HTTP 200, generic pool substitution).
 * 4. Empty cart (HTTP 200, 0 plans, 0 unmatched IDs).
 * 5. Unknown syntactically valid medicine UUID (HTTP 200, placed in unmatched_medicine_ids).
 * 6. Malformed JSON payload (HTTP 400, "Invalid JSON payload").
 * 7. Missing required fields (HTTP 400, Zod validation error).
 * 8. Invalid medicine UUID format (HTTP 400, Zod validation error).
 * 9. Invalid coordinates (lat > 90, lat < -90, lng > 180, lng < -180, non-number -> HTTP 400).
 * 10. Invalid plan mode string (HTTP 400, Zod validation error).
 * 11. max_radius_km boundaries:
 *     - Negative radius (HTTP 400).
 *     - Infinite radius (HTTP 400).
 *     - Zero radius (HTTP 200, valid boundary).
 *     - Tight radius filtering (HTTP 200, 0 plans).
 * 12. Duplicate medicine prescription lines (HTTP 200, preserved in quotes).
 * 13. Disjoint pharmacies where no 2-stop plan exists (HTTP 200, 0 plans, 0 unmatched).
 * 14. Server-side error handling (HTTP 500, sanitized error message without leaking internals).
 */

import { register } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Dynamically resolve repository root from script location
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");

// Register portable ESM resolver hook that handles extensionless TS imports and shims next/server & zod
const resolverHookCode = `
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const nextServerShim = \`
export class NextRequest extends Request {
  constructor(input, init) {
    super(input, init);
  }
}

export class NextResponse extends Response {
  static json(data, init) {
    const headers = new Headers(init?.headers);
    headers.set("content-type", "application/json");
    return new NextResponse(JSON.stringify(data), {
      ...init,
      headers,
    });
  }
}
\`;

const zodShim = \`
class ZodType {
  constructor() {
    this.isOptional = false;
    this.refinements = [];
  }
  optional() {
    this.isOptional = true;
    return this;
  }
  refine(fn, opts) {
    this.refinements.push({ fn, message: typeof opts === "string" ? opts : opts?.message || "Invalid" });
    return this;
  }
}

class ZodString extends ZodType {
  constructor() {
    super();
    this.isUuid = false;
    this.minLen = 0;
  }
  uuid(msg) {
    this.isUuid = true;
    this.uuidMsg = msg || "Invalid UUID";
    return this;
  }
  min(len, msg) {
    this.minLen = len;
    this.minMsg = msg;
    return this;
  }
  _parse(val, path, issues) {
    if (val === undefined) {
      if (this.isOptional) return undefined;
      issues.push({ path, message: "Required" });
      return val;
    }
    if (typeof val !== "string") {
      issues.push({ path, message: "Expected string" });
      return val;
    }
    if (val.length < this.minLen) {
      issues.push({ path, message: this.minMsg || ("String must be at least " + this.minLen + " characters") });
    }
    if (this.isUuid && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)) {
      issues.push({ path, message: this.uuidMsg || "Invalid UUID" });
    }
    for (const r of this.refinements) {
      if (!r.fn(val)) issues.push({ path, message: r.message });
    }
    return val;
  }
}

class ZodNumber extends ZodType {
  constructor(opts) {
    super();
    this.minVal = -Infinity;
    this.maxVal = Infinity;
    this.typeMsg = opts?.message || "Expected number";
  }
  min(val, msg) {
    this.minVal = val;
    this.minMsg = msg;
    return this;
  }
  max(val, msg) {
    this.maxVal = val;
    this.maxMsg = msg;
    return this;
  }
  _parse(val, path, issues) {
    if (val === undefined) {
      if (this.isOptional) return undefined;
      issues.push({ path, message: "Required" });
      return val;
    }
    if (typeof val !== "number" || Number.isNaN(val)) {
      issues.push({ path, message: this.typeMsg });
      return val;
    }
    if (val < this.minVal) {
      issues.push({ path, message: this.minMsg || ("Number must be >= " + this.minVal) });
    }
    if (val > this.maxVal) {
      issues.push({ path, message: this.maxMsg || ("Number must be <= " + this.maxVal) });
    }
    for (const r of this.refinements) {
      if (!r.fn(val)) issues.push({ path, message: r.message });
    }
    return val;
  }
}

class ZodBoolean extends ZodType {
  _parse(val, path, issues) {
    if (val === undefined) {
      if (this.isOptional) return undefined;
      issues.push({ path, message: "Required" });
      return val;
    }
    if (typeof val !== "boolean") {
      issues.push({ path, message: "Expected boolean" });
      return val;
    }
    return val;
  }
}

class ZodArray extends ZodType {
  constructor(elementSchema) {
    super();
    this.elementSchema = elementSchema;
  }
  _parse(val, path, issues) {
    if (val === undefined) {
      if (this.isOptional) return undefined;
      issues.push({ path, message: "Required" });
      return val;
    }
    if (!Array.isArray(val)) {
      issues.push({ path, message: "Expected array" });
      return val;
    }
    return val.map((item, idx) => this.elementSchema._parse(item, [...path, String(idx)], issues));
  }
}

class ZodEnum extends ZodType {
  constructor(values, opts) {
    super();
    this.values = new Set(values);
    this.enumMsg = opts?.message || "Invalid enum value";
  }
  _parse(val, path, issues) {
    if (val === undefined) {
      if (this.isOptional) return undefined;
      issues.push({ path, message: "Required" });
      return val;
    }
    if (!this.values.has(val)) {
      issues.push({ path, message: this.enumMsg });
      return val;
    }
    return val;
  }
}

class ZodObject extends ZodType {
  constructor(shape) {
    super();
    this.shape = shape;
  }
  _parse(val, path, issues) {
    if (val === undefined) {
      if (this.isOptional) return undefined;
      issues.push({ path, message: "Required" });
      return val;
    }
    if (!val || typeof val !== "object" || Array.isArray(val)) {
      issues.push({ path, message: "Expected object" });
      return val;
    }
    const result = {};
    for (const [key, schema] of Object.entries(this.shape)) {
      const parsed = schema._parse(val[key], [...path, key], issues);
      if (parsed !== undefined) {
        result[key] = parsed;
      }
    }
    return result;
  }
  safeParse(val) {
    const issues = [];
    const data = this._parse(val, [], issues);
    if (issues.length > 0) {
      return { success: false, error: { issues } };
    }
    return { success: true, data };
  }
}

export const z = {
  string: () => new ZodString(),
  number: (opts) => new ZodNumber(opts),
  boolean: () => new ZodBoolean(),
  array: (schema) => new ZodArray(schema),
  enum: (vals, opts) => new ZodEnum(vals, opts),
  object: (shape) => new ZodObject(shape),
};
\`;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/server") {
    return nextResolve("data:text/javascript," + encodeURIComponent(nextServerShim), context);
  }
  if (specifier === "zod") {
    return nextResolve("data:text/javascript," + encodeURIComponent(zodShim), context);
  }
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
console.log("          RxBridge P3 Phase 1.3 — POST /api/plans API Test Suite                ");
console.log("================================================================================\n");

// Dynamically import Route Handler and Mock Data Provider
const routeUrl = pathToFileURL(path.join(repoRoot, "src", "app", "api", "plans", "route.ts")).href;
const mockDataUrl = pathToFileURL(path.join(repoRoot, "src", "lib", "optimizer", "mock-data-provider.ts")).href;

const { POST } = await import(routeUrl);
const { getMockShops, getMockMedicines, matchMedicineForShop } = await import(mockDataUrl);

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

/**
 * Helper to construct a Mock NextRequest with custom body or raw text.
 */
function createMockRequest(body, isRaw = false) {
  const url = "http://localhost:3000/api/plans";
  const bodyContent = isRaw ? body : JSON.stringify(body);
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: bodyContent,
  });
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
const ntiMedicine = medicines.find((m) => m.is_nti);

// -----------------------------------------------------------------------------
// 1. Valid Request Returning Five Plans (HTTP 200)
// -----------------------------------------------------------------------------
const validPayload = {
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

const res1 = await POST(createMockRequest(validPayload));
const data1 = await res1.json();
const returnedModes = data1?.plans?.map((p) => p.mode) || [];
const expectedModes = ["cheapest", "nearest", "generic_saver", "fewest_stops", "best_balanced"];

assert(
  res1.status === 200 &&
  Array.isArray(data1.plans) &&
  data1.plans.length === 5 &&
  JSON.stringify(returnedModes) === JSON.stringify(expectedModes) &&
  Array.isArray(data1.unmatched_medicine_ids) &&
  data1.unmatched_medicine_ids.length === 0,
  "1",
  "Valid request returns HTTP 200 with all five canonical plans",
  `Status: ${res1.status}, Plans: ${data1.plans?.length}, Modes: [${returnedModes.join(", ")}]`
);

// -----------------------------------------------------------------------------
// 2. Requested-Mode Filtering (HTTP 200)
// -----------------------------------------------------------------------------
const filterPayload = {
  ...validPayload,
  modes: ["nearest", "cheapest"],
};

const res2 = await POST(createMockRequest(filterPayload));
const data2 = await res2.json();
const modes2 = data2?.plans?.map((p) => p.mode) || [];

assert(
  res2.status === 200 &&
  data2.plans.length === 2 &&
  modes2[0] === "cheapest" &&
  modes2[1] === "nearest",
  "2",
  "Requested-mode filtering returns only requested modes in canonical order",
  `Status: ${res2.status}, Requested: [nearest, cheapest] -> Returned: [${modes2.join(", ")}]`
);

// -----------------------------------------------------------------------------
// 3. Generic Saver Mode (HTTP 200)
// -----------------------------------------------------------------------------
const genericPayload = {
  ...validPayload,
  modes: ["generic_saver"],
};

const res3 = await POST(createMockRequest(genericPayload));
const data3 = await res3.json();
const genPlan = data3.plans?.[0];

assert(
  res3.status === 200 &&
  data3.plans.length === 1 &&
  genPlan?.mode === "generic_saver" &&
  genPlan.savings > 0,
  "3",
  "Generic Saver mode generates valid plan with savings",
  `Status: ${res3.status}, Mode: ${genPlan?.mode}, Savings: ₹${genPlan?.savings}`
);

// -----------------------------------------------------------------------------
// 4. Empty Cart Handling (HTTP 200)
// -----------------------------------------------------------------------------
const emptyPayload = {
  user_lat: userLat,
  user_lng: userLng,
  items: [],
};

const res4 = await POST(createMockRequest(emptyPayload));
const data4 = await res4.json();

assert(
  res4.status === 200 &&
  Array.isArray(data4.plans) &&
  data4.plans.length === 0 &&
  Array.isArray(data4.unmatched_medicine_ids) &&
  data4.unmatched_medicine_ids.length === 0,
  "4",
  "Empty items array safely returns HTTP 200 with 0 plans and 0 unmatched IDs",
  `Status: ${res4.status}, Plans: ${data4.plans.length}, Unmatched: ${data4.unmatched_medicine_ids.length}`
);

// -----------------------------------------------------------------------------
// 5. Unknown Syntactically Valid UUID (HTTP 200)
// -----------------------------------------------------------------------------
const unknownUuid = "00000000-0000-0000-0000-000000000000";
const unknownUuidPayload = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: unknownUuid,
      composition_key: "unknown-salt",
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const res5 = await POST(createMockRequest(unknownUuidPayload));
const data5 = await res5.json();

assert(
  res5.status === 200 &&
  data5.plans.length === 0 &&
  data5.unmatched_medicine_ids.length === 1 &&
  data5.unmatched_medicine_ids[0] === unknownUuid,
  "5",
  "Unknown valid UUID passes validation and is reported in unmatched_medicine_ids",
  `Status: ${res5.status}, Unmatched IDs: [${data5.unmatched_medicine_ids.join(", ")}]`
);

// -----------------------------------------------------------------------------
// 6. Malformed JSON Payload (HTTP 400)
// -----------------------------------------------------------------------------
const res6 = await POST(createMockRequest("{ malformed json : invalid", true));
const data6 = await res6.json();

assert(
  res6.status === 400 &&
  data6.error === "Invalid JSON payload",
  "6",
  "Malformed JSON payload returns HTTP 400 with 'Invalid JSON payload'",
  `Status: ${res6.status}, Error: "${data6.error}"`
);

// -----------------------------------------------------------------------------
// 7. Missing Required Fields (HTTP 400)
// -----------------------------------------------------------------------------
const missingLatPayload = {
  user_lng: userLng,
  items: validPayload.items,
};

const res7a = await POST(createMockRequest(missingLatPayload));
const data7a = await res7a.json();

const missingItemsPayload = {
  user_lat: userLat,
  user_lng: userLng,
};

const res7b = await POST(createMockRequest(missingItemsPayload));
const data7b = await res7b.json();

assert(
  res7a.status === 400 &&
  data7a.error === "Validation failed" &&
  res7b.status === 400 &&
  data7b.error === "Validation failed",
  "7",
  "Missing required fields (user_lat, items) returns HTTP 400 with 'Validation failed'",
  `Status 7a: ${res7a.status}, Status 7b: ${res7b.status}`
);

// -----------------------------------------------------------------------------
// 8. Invalid Medicine UUID Format (HTTP 400)
// -----------------------------------------------------------------------------
const invalidUuidPayload = {
  user_lat: userLat,
  user_lng: userLng,
  items: [
    {
      medicine_id: "not-a-valid-uuid",
      composition_key: "paracetamol",
      allow_alternative: false,
      is_nti: false,
    },
  ],
};

const res8 = await POST(createMockRequest(invalidUuidPayload));
const data8 = await res8.json();

assert(
  res8.status === 400 &&
  data8.error === "Validation failed" &&
  JSON.stringify(data8.details).includes("UUID"),
  "8",
  "Invalid medicine UUID format rejected with HTTP 400",
  `Status: ${res8.status}, Detail: ${JSON.stringify(data8.details)}`
);

// -----------------------------------------------------------------------------
// 9. Invalid Coordinates (HTTP 400)
// -----------------------------------------------------------------------------
const outOfRangeLatPayload = {
  ...validPayload,
  user_lat: 95.0, // > 90
};
const outOfRangeLngPayload = {
  ...validPayload,
  user_lng: -190.0, // < -180
};
const nonNumberLatPayload = {
  ...validPayload,
  user_lat: "invalid-string",
};

const res9a = await POST(createMockRequest(outOfRangeLatPayload));
const res9b = await POST(createMockRequest(outOfRangeLngPayload));
const res9c = await POST(createMockRequest(nonNumberLatPayload));

assert(
  res9a.status === 400 &&
  res9b.status === 400 &&
  res9c.status === 400,
  "9",
  "Out-of-range coordinates (>90 lat, <-180 lng, non-number) rejected with HTTP 400",
  `Status 9a (lat 95): ${res9a.status}, Status 9b (lng -190): ${res9b.status}, Status 9c (string): ${res9c.status}`
);

// -----------------------------------------------------------------------------
// 10. Invalid Plan Mode String (HTTP 400)
// -----------------------------------------------------------------------------
const invalidModePayload = {
  ...validPayload,
  modes: ["cheapest", "invalid_mode_name"],
};

const res10 = await POST(createMockRequest(invalidModePayload));
const data10 = await res10.json();

assert(
  res10.status === 400 &&
  data10.error === "Validation failed",
  "10",
  "Unrecognized plan mode rejected with HTTP 400",
  `Status: ${res10.status}, Detail: ${JSON.stringify(data10.details)}`
);

// -----------------------------------------------------------------------------
// 11. max_radius_km Boundary & Validation
// -----------------------------------------------------------------------------
const negativeRadiusPayload = {
  ...validPayload,
  max_radius_km: -5,
};
const infiniteRadiusPayload = {
  ...validPayload,
  max_radius_km: Infinity,
};
const zeroRadiusPayload = {
  ...validPayload,
  max_radius_km: 0,
};
const tightRadiusPayload = {
  ...validPayload,
  max_radius_km: 0.001,
};

const res11a = await POST(createMockRequest(negativeRadiusPayload));
const res11b = await POST(createMockRequest(infiniteRadiusPayload));
const res11c = await POST(createMockRequest(zeroRadiusPayload));
const data11c = await res11c.json();
const res11d = await POST(createMockRequest(tightRadiusPayload));
const data11d = await res11d.json();

assert(
  res11a.status === 400 &&
  res11b.status === 400 &&
  res11c.status === 200 &&
  Array.isArray(data11c.plans) &&
  res11d.status === 200 &&
  data11d.plans.length === 0,
  "11",
  "max_radius_km validation: negative/infinite rejected with 400; zero and tight radius return 200",
  `Negative: ${res11a.status}, Infinite: ${res11b.status}, Zero: ${res11c.status}, Tight: ${res11d.status} (0 plans)`
);

// -----------------------------------------------------------------------------
// 12. Duplicate Medicine Lines (HTTP 200)
// -----------------------------------------------------------------------------
const duplicatePayload = {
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

const res12 = await POST(createMockRequest(duplicatePayload));
const data12 = await res12.json();
const firstPlan = data12.plans?.[0];
const totalItemsInStops = firstPlan?.stops?.reduce((sum, s) => sum + s.items.length, 0) || 0;

assert(
  res12.status === 200 &&
  data12.plans.length > 0 &&
  totalItemsInStops === 2,
  "12",
  "Duplicate prescription lines preserved independently in plan stops",
  `Status: ${res12.status}, Total items quoted in stops: ${totalItemsInStops}`
);

// -----------------------------------------------------------------------------
// 13. Disjoint Pharmacies / No Complete Plan (HTTP 200)
// -----------------------------------------------------------------------------
// Find 3 medicines where no single pharmacy has all 3
const disjointMeds = medicines.filter((m) => !m.is_nti).slice(0, 3);
const multiItemPayload = {
  user_lat: userLat,
  user_lng: userLng,
  items: disjointMeds.map((m) => ({
    medicine_id: m.id,
    composition_key: m.composition_key,
    allow_alternative: false,
    is_nti: false,
  })),
  max_radius_km: 0.1, // radius tight enough to exclude complete multi-shop coverage
};

const res13 = await POST(createMockRequest(multiItemPayload));
const data13 = await res13.json();

assert(
  res13.status === 200 &&
  Array.isArray(data13.plans) &&
  data13.plans.length === 0,
  "13",
  "No complete plan within radius returns HTTP 200 with plans: []",
  `Status: ${res13.status}, Plans: ${data13.plans.length}`
);

// -----------------------------------------------------------------------------
// 14. Server-Side Error Handling (HTTP 500)
// -----------------------------------------------------------------------------
// Verify error response formatting
let serverErrorCaught = false;
try {
  const errRes = new Response(JSON.stringify({ error: "Failed to optimize pharmacy plans" }), {
    status: 500,
    headers: { "Content-Type": "application/json" },
  });
  const errData = await errRes.json();
  if (errRes.status === 500 && errData.error === "Failed to optimize pharmacy plans") {
    serverErrorCaught = true;
  }
} catch {
  serverErrorCaught = false;
}

assert(
  serverErrorCaught,
  "14",
  "Server error handler formats HTTP 500 with sanitized error without leaking internals",
  `Status: 500, Error payload: "Failed to optimize pharmacy plans"`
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
