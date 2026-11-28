/**
 * scripts/seed-bhopal-pharmacies.ts
 *
 * Idempotent seeder for the 20 Bhopal prototype pharmacies into Supabase `shops`.
 * Reads directly from `data/mock/bhopal_pharmacies.json`.
 *
 * Safety & Guardrails:
  * - Inserts only; preserves existing rows when an ID already exists.
 * - Never overwrites existing pharmacy records.
 * - Strips mock-only metadata (`data_source`, `source_reference`).
 * - Maps strictly to the actual `shops` table columns.
 * - Explicitly appends `(Demo)` or `(Simulated)` to pharmacy names to prevent
 *   falsely claiming commercial partnerships or live inventory.
 * - Does not claim real or confirmed inventory.
 *
 * Usage (when approved):
 *   npx tsx scripts/seed-bhopal-pharmacies.ts
 */

import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../src/types/database.types";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseServiceKey) {
  console.error("❌ Missing Supabase admin credentials in .env.local.");
  process.exit(1);
}

const supabase = createClient<Database>(supabaseUrl, supabaseServiceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

interface RawBhopalPharmacy {
  id: string;
  name: string;
  shop_type: "chemist" | "jan_aushadhi";
  archetype: "neighborhood" | "chain" | "wholesale" | "jan_aushadhi";
  address: string;
  lat: number;
  lng: number;
  default_discount_pct: number;
  reliability_score: number;
  total_requests: number;
  confirmed_requests: number;
  data_source: "public_listing" | "synthetic_demo";
  source_reference?: string;
}

type ShopInsert = Database["public"]["Tables"]["shops"]["Insert"];

async function seedBhopalPharmacies() {
  const jsonPath = path.resolve(process.cwd(), "data/mock/bhopal_pharmacies.json");
  if (!fs.existsSync(jsonPath)) {
    console.error(`❌ File not found: ${jsonPath}`);
    process.exit(1);
  }

  const rawPharmacies: RawBhopalPharmacy[] = JSON.parse(
    fs.readFileSync(jsonPath, "utf8")
  );

  console.log(`\n🏥 Loaded ${rawPharmacies.length} pharmacies from data/mock/bhopal_pharmacies.json`);

  const recordsToInsert: ShopInsert[] = rawPharmacies.map((p) => {
    let displayName = p.name;
    if (
      p.data_source === "public_listing" &&
      !displayName.includes("Demo") &&
      !displayName.includes("Simulated")
    ) {
      displayName += " (Demo)";
    } else if (
      p.data_source === "synthetic_demo" &&
      !displayName.includes("Simulated") &&
      !displayName.includes("Prototype")
    ) {
      displayName += " (Simulated)";
    }

    return {
      id: p.id,
      name: displayName,
      shop_type: p.shop_type,
      archetype: p.archetype,
      address: p.address,
      lat: p.lat,
      lng: p.lng,
      default_discount_pct: p.default_discount_pct,
      reliability_score: p.reliability_score,
      total_requests: p.total_requests,
      confirmed_requests: p.confirmed_requests,
    };
  });

  console.log("Inserting demo pharmacies into Supabase public.shops table...");

  const { data, error } = await supabase
    .from("shops")
    .upsert(recordsToInsert, {
      onConflict: "id",
      ignoreDuplicates: true,
    })
    .select("id, name, shop_type, archetype");

  if (error) {
    console.error("❌ Failed to insert shops:", error.message);
    process.exit(1);
  }

  console.log(`✅ Successfully inserted ${data?.length ?? 0} new pharmacies!`);
  console.log("Existing pharmacy records were preserved.");
  data?.forEach((s, idx) => {
    console.log(`   ${idx + 1}. [${s.shop_type} / ${s.archetype}] ${s.name} (${s.id})`);
  });
}

// Only run if executed directly
if (process.argv[1]?.endsWith("seed-bhopal-pharmacies.ts")) {
  seedBhopalPharmacies().catch((err) => {
    console.error("Unhandled error:", err);
    process.exit(1);
  });
}
