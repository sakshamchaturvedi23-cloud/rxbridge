/**
 * scripts/seed-bhopal-inventory.ts
 *
 * Idempotent seeder for the 20 Bhopal prototype pharmacies and realistic active inventory.
 *
 * Requirements:
 * 1. Upserts 20 Bhopal pharmacies from data/mock/bhopal_pharmacies.json into public.shops
 *    with verification_status = 'verified'.
 * 2. Populates active, non-expired public.shop_inventory rows for:
 *    - Core prescription demo items (Augmentin, Pan-D, Dolo 650, Telma 40, Metolar, ZEN 200, Thyronorm, etc.)
 *    - Bioequivalent Jan Aushadhi generics (Amoxicillin+Clav, Pantoprazole+Domperidone, Paracetamol, Aspirin, etc.)
 *    - Active OPD medicines
 * 3. Enforces strict schema constraints:
 *    - is_available = true, is_archived = false, in_stock = true
 *    - quantity_on_hand = 50, quantity_reserved = 0 (ATP = 50)
 *    - future expiry_date ('2028-06-30')
 *    - realistic MRP & selling_price
 *    - stock_source = 'pharmacy_reported'
 *
 * Usage:
 *   npx tsx scripts/seed-bhopal-inventory.ts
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

// Key catalog medicine UUIDs verified to exist in the database
const CORE_DEMO_MEDICINE_IDS = [
  // Demo Rx 1 & Review Core
  "fa842009-26d5-4730-8ee1-c0bc4eea35e4", // Augmentin 625 Duo Tablet
  "2d79e6c0-db44-4d3a-9aec-b0a963b0827e", // Pan-D Capsule PR
  "67960ba6-17c1-48a4-88ab-05d78f7fa54a", // Dolo 650 Tablet
  "aeba45a6-a99f-4a3f-8e48-3e6a154988b8", // Mox CV 625 Tablet
  "d42264d4-3cf0-4494-9c17-9c13e20d24ce", // Pantocid DSR Capsule

  // Demo Rx 2 (NTI & Cardio)
  "1171f843-a7f6-4de8-9c6b-364b6ea145f7", // ZEN 200 Tablet (NTI)
  "676b925b-1376-42bd-9cc2-f11ffd1af3ed", // Thyronorm 50mcg Tablet
  "a0c895cb-139a-4d40-9eeb-4c350a8072b2", // Telma 40 Tablet
  "d0e734cd-910a-499e-a1ff-68b1daa17922", // Metolar XR 50 Capsule
  "450b30a9-34f7-4593-9fb9-fb1bd5f9a092", // Azithral 500 Tablet

  // Jan Aushadhi generic equivalents
  "226d6b79-f3ab-44bf-8971-f93d90b70c9e", // Amoxycillin 500 + Clavulanic 125 (Jan Aushadhi)
  "d9c292e7-9093-4684-8473-00acbe481e9c", // Domperidone 30 + Pantoprazole 40 (Jan Aushadhi)
  "a006f117-9f11-432e-aa80-7d23c15a1632", // Pantolup D (Jan Aushadhi)
  "d6814636-47b0-4827-8566-87e73a87d84e", // Apcil Tablet (Jan Aushadhi)
  "c451714a-953f-428e-a23f-8921e55e31b4", // Aspirin 75mg Tablet (Jan Aushadhi)
  "f38bd03b-1565-491f-8a73-fd31ac952d5a", // Glimepiride 2 + Metformin 500 (Jan Aushadhi)
  "e3156c1b-c2fa-4121-bf3a-0fece0a83d50", // Atorvastatin 10mg Tablet (Jan Aushadhi)
  "6f80805f-0b2e-4b77-977f-8cfeef445f90", // Pantoprazole 40mg Tablet (Jan Aushadhi)
];

async function seedBhopalInventory() {
  console.log("🏥 Starting Bhopal Shops and Inventory Seeding...");

  // 1. Load and Upsert Shops
  const jsonPath = path.resolve(process.cwd(), "data/mock/bhopal_pharmacies.json");
  if (!fs.existsSync(jsonPath)) {
    throw new Error(`File not found: ${jsonPath}`);
  }

  const rawPharmacies: RawBhopalPharmacy[] = JSON.parse(
    fs.readFileSync(jsonPath, "utf8")
  );

  console.log(`Loaded ${rawPharmacies.length} pharmacies from data/mock/bhopal_pharmacies.json`);

  const shopRecords = rawPharmacies.map((p) => {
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
      verification_status: "verified" as const, // CRITICAL: Mark verified so optimizer includes them!
    };
  });

  const { error: shopErr } = await supabase
    .from("shops")
    .upsert(shopRecords, { onConflict: "id" });

  if (shopErr) {
    throw new Error(`Failed to upsert shops: ${shopErr.message}`);
  }
  console.log(`✅ Successfully upserted ${shopRecords.length} verified Bhopal pharmacies into public.shops.`);

  // 2. Fetch Catalog Medicines to Seed in Inventory
  const { data: coreMeds, error: medErr } = await supabase
    .from("medicines")
    .select("id, brand_name, composition_key, mrp, is_jan_aushadhi, is_nti, is_schedule_h")
    .in("id", CORE_DEMO_MEDICINE_IDS);

  if (medErr || !coreMeds) {
    throw new Error(`Failed to fetch core medicines: ${medErr?.message}`);
  }

  // Also fetch 50 additional Jan Aushadhi & OPD medicines for general coverage
  const { data: extraJaMeds } = await supabase
    .from("medicines")
    .select("id, brand_name, composition_key, mrp, is_jan_aushadhi, is_nti, is_schedule_h")
    .eq("is_jan_aushadhi", true)
    .limit(30);

  const { data: extraCommercialMeds } = await supabase
    .from("medicines")
    .select("id, brand_name, composition_key, mrp, is_jan_aushadhi, is_nti, is_schedule_h")
    .eq("is_jan_aushadhi", false)
    .limit(30);

  const allMedsMap = new Map<string, (typeof coreMeds)[0]>();
  for (const m of [...coreMeds, ...(extraJaMeds || []), ...(extraCommercialMeds || [])]) {
    allMedsMap.set(m.id, m);
  }
  const allMeds = Array.from(allMedsMap.values());
  console.log(`📦 Preparing inventory across ${allMeds.length} distinct catalog medicines.`);

  // 3. Query existing inventory to avoid duplicates
  const shopIds = shopRecords.map((s) => s.id);
  const { data: existingInv, error: existingInvErr } = await supabase
    .from("shop_inventory")
    .select("shop_id, medicine_id")
    .eq("is_archived", false)
    .in("shop_id", shopIds)
    .limit(10000);

  if (existingInvErr) {
    throw new Error(`Failed to load existing inventory: ${existingInvErr.message}`);
  }

  const existingSet = new Set(
    (existingInv || []).map((row) => `${row.shop_id}:${row.medicine_id}`)
  );

  const inventoryRowsToInsert: Database["public"]["Tables"]["shop_inventory"]["Insert"][] = [];
  const futureExpiry = "2028-06-30"; // Satisfies future expiry date requirement

  for (const shop of shopRecords) {
    const isJaKendra = shop.shop_type === "jan_aushadhi";

    for (const med of allMeds) {
      // Stock allocation logic by archetype:
      // Jan Aushadhi Kendras stock Jan Aushadhi generics
      // Commercial pharmacies stock commercial drugs + selected generics
      let shouldStock = false;

      if (isJaKendra) {
        shouldStock = med.is_jan_aushadhi;
      } else {
        if (!med.is_jan_aushadhi) {
          shouldStock = true; // Stock commercial brands at chemist shops
        } else {
          // Chemist shops stock some common generic alternatives
          shouldStock = shop.archetype === "wholesale" || shop.archetype === "chain";
        }
      }

      if (!shouldStock) continue;

      const key = `${shop.id}:${med.id}`;
      if (existingSet.has(key)) continue;

      const baseMrp = Number(med.mrp) || 50;
      const discount = Number(shop.default_discount_pct) || 0;
      const sellingPrice = Number((baseMrp * (1 - discount / 100)).toFixed(2));

      inventoryRowsToInsert.push({
        shop_id: shop.id,
        medicine_id: med.id,
        in_stock: true,
        is_available: true,
        is_archived: false,
        quantity_on_hand: 50,
        quantity_reserved: 0,
        min_stock_threshold: 5,
        expiry_date: futureExpiry,
        mrp: baseMrp,
        selling_price: sellingPrice,
        discount_pct: discount,
        stock_source: "pharmacy_reported",
        is_catalog_linked: true,
        is_rx_required: Boolean(med.is_schedule_h || med.is_nti),
        batch_number: `BPL-${shop.archetype.substring(0, 3).toUpperCase()}-2026`,
      });
    }
  }

  console.log(`Generated ${inventoryRowsToInsert.length} new inventory items to insert.`);

  // Insert in batches of 100 to avoid payload size limits
  const BATCH_SIZE = 100;
  let insertedTotal = 0;

  for (let i = 0; i < inventoryRowsToInsert.length; i += BATCH_SIZE) {
    const batch = inventoryRowsToInsert.slice(i, i + BATCH_SIZE);
    const { error: invErr } = await supabase.from("shop_inventory").insert(batch);

    if (invErr) {
      if (invErr.code === "23505" || invErr.message.includes("shop_inventory_active_catalog_uidx")) {
        for (const row of batch) {
          const { error: singleErr } = await supabase.from("shop_inventory").insert(row);
          if (!singleErr) {
            insertedTotal += 1;
          } else if (
            singleErr.code !== "23505" &&
            !singleErr.message.includes("shop_inventory_active_catalog_uidx")
          ) {
            throw new Error(`Failed to insert inventory row: ${singleErr.message}`);
          }
        }
        continue;
      }
      throw new Error(`Failed to insert inventory batch ${i / BATCH_SIZE}: ${invErr.message}`);
    }
    insertedTotal += batch.length;
  }

  console.log(`✅ Successfully seeded ${insertedTotal} shop_inventory rows!`);
  console.log("🎉 Bhopal shops and inventory seeding completed successfully!");
}

seedBhopalInventory()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("❌ Seeding failed:", err);
    process.exit(1);
  });
