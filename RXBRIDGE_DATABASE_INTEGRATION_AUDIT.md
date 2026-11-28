> **HANDOFF STATUS — 29 November 2026**
> This report contains historical database observations. Its migration recommendations are not blanket authorization to modify the live database.
> The current P3 handoff includes additive migration files, but they have NOT been applied.
> Do not re-run `schema.sql`. Review the current migration files, existing schema, RLS policies, and migration history before applying anything.
> Pharmacy seed data is for a simulated prototype only. No live inventory is populated by the seed script.
> Security and RLS findings in the P3 handoff addendum must be reviewed before production use.

# RxBridge — Database Readiness & Integration Contract Audit

**Date of Execution**: November 28, 2026
**Auditor**: Antigravity AI Engineering (P1/P3 Architecture Lead)
**Branch**: `p3-implementation`
**Target Database**: Supabase PostgreSQL (`hjjnanwlcerxapeugama.supabase.co`)
**Audit Mode**: READ-ONLY (No files, database objects, migrations, RLS policies, or environment variables were modified)

---

## Executive Summary

Prior to P2 initiating development of the pharmacist-facing module, an authoritative, live read-only audit of the connected Supabase database, existing schema migrations, TypeScript contracts, and cross-module integration boundaries was performed.

### Key Audit Findings
1. **Live Database Status**: All 10 tables defined in `schema.sql` (`profiles`, `medicines`, `shops`, `shop_inventory`, `prescriptions`, `reservations`, `reservation_items`, `ocr_aliases`, `patient_reports`, `share_tokens`) **already exist** in the live PostgreSQL database.
2. **Data Seeding Disparity**: While `medicines` (4,597 rows) and `ocr_aliases` (14,392 rows) are populated, `shops` (0 rows), `shop_inventory` (0 rows), `reservations` (0 rows), and `reservation_items` (0 rows) are **completely empty** in the database.
3. **Critical Schema Omission in `reservation_items`**: The live `reservation_items` table and `schema.sql` lack `quantity` and `pack_count` columns. Line-item quantities cannot currently be stored in PostgreSQL.
4. **Contract Implementation Status**: `CreateReservationRequest` and `PharmacistDecisionRequest` exist **only as TypeScript interface definitions** in `src/types/contracts.ts`. No API routes (`/api/reservations`) or UI callers currently exist in the codebase.
5. **Storage Security Boundary**: The `prescriptions` bucket is private (`public: false`). Its RLS policy strictly permits patient self-access. **Pharmacists cannot directly download prescription files via client-side Supabase storage**; they must use an authenticated server-side signed URL endpoint.

---

## 1. Actual Database Readiness (Live Verification vs. Code Inspection)

The following metrics were verified directly against the live Supabase instance (`hjjnanwlcerxapeugama.supabase.co`) using the PostgREST API and OpenAPI schema introspection, distinguishing live state from repository definitions:

| Table Name | Exists in Live DB? | Live Row Count | Primary Key | Foreign Keys Established in Postgres | Live Status & Readiness |
|---|:---:|:---:|:---:|---|---|
| `profiles` | **YES** | 2 | `id` (UUID) | $\to$ `auth.users(id)` | Ready. Has `role` ('patient'/'pharmacist') & `assigned_shop_id`. |
| `medicines` | **YES** | 4,597 | `id` (UUID) | None | Ready. 4,597 authentic Indian medicine SKUs populated with NTI/Schedule H flags. |
| `shops` | **YES** | 0 | `id` (UUID) | None | **Table exists, but 0 rows seeded.** Must seed the 20 Bhopal pharmacies. |
| `shop_inventory` | **YES** | 0 | `id` (UUID) | $\to$ `shops(id)`, `medicines(id)` | **Table exists, but 0 rows seeded.** Inventory currently evaluated in-memory. |
| `prescriptions` | **YES** | 1 | `id` (UUID) | $\to$ `profiles(id)` | Ready. Contains `image_url`, `extracted_items`, `trust_checks`. |
| `reservations` | **YES** | 0 | `id` (UUID) | $\to$ `profiles(id)`, `shops(id)`, `prescriptions(id)` | **Table exists, but empty.** Ready for reservation insertion. |
| `reservation_items` | **YES** | 0 | `id` (UUID) | $\to$ `reservations(id)`, `medicines(id)` (requested & suggested) | **Table exists, but lacks `quantity` and `pack_count` columns.** |
| `ocr_aliases` | **YES** | 14,392 | `id` (UUID) | $\to$ `medicines(id)` | Ready. Auto-learning alias repository active. |
| `patient_reports` | **YES** | 0 | `id` (UUID) | $\to$ `profiles(id)` | Table exists; Phase 3 feature. |
| `share_tokens` | **YES** | 0 | `token` (UUID) | $\to$ `profiles(id)` | Table exists; Phase 3 QR sharing feature. |

---

## 2. Detailed Column, Constraint & Index Verification

Introspected directly from live PostgreSQL table definitions:

### 2.1 Table: `reservations`
- `id` (UUID, Primary Key, default: `gen_random_uuid()`)
- `patient_id` (UUID, NOT NULL, Foreign Key $\to$ `profiles.id` on delete cascade)
- `shop_id` (UUID, NOT NULL, Foreign Key $\to$ `shops.id` on delete cascade)
- `prescription_id` (UUID, NULL, Foreign Key $\to$ `prescriptions.id`)
- `plan_mode` (TEXT, NOT NULL)
- `verification_status` (TEXT, NOT NULL, default: `'pending'`, Check: `in ('pending', 'verified', 'original_required', 'rejected')`)
- `order_status` (TEXT, NOT NULL, default: `'pending'`, Check: `in ('pending', 'confirmed', 'partial_substitute', 'declined', 'picked_up')`)
- `estimated_total` (NUMERIC(10,2), NOT NULL, default: `0`)
- `pharmacist_note` (TEXT, NULL)
- `created_at` (TIMESTAMPTZ, default: `now()`)
- `updated_at` (TIMESTAMPTZ, default: `now()`)

### 2.2 Table: `reservation_items`
- `id` (UUID, Primary Key, default: `gen_random_uuid()`)
- `reservation_id` (UUID, NOT NULL, Foreign Key $\to$ `reservations.id` on delete cascade)
- `requested_medicine_id` (UUID, NOT NULL, Foreign Key $\to$ `medicines.id`)
- `allow_alternative` (BOOLEAN, NOT NULL, default: `false`)
- `item_status` (TEXT, NOT NULL, default: `'pending'`, Check: `in ('pending', 'confirmed', 'declined', 'substitute_suggested', 'substitute_approved', 'substitute_rejected')`)
- `suggested_medicine_id` (UUID, NULL, Foreign Key $\to$ `medicines.id`)
- `final_price` (NUMERIC(10,2), NULL)
- `updated_at` (TIMESTAMPTZ, default: `now()`)

> [!CAUTION]
> **Critical Architectural Defect**: `reservation_items` has **no column** for `quantity` (e.g. 30 tablets) or `pack_count` (e.g. 3 packs). A pharmacist receiving an order will see what medicine was ordered, but has no database field indicating how many units or packs were requested.

### 2.3 Table: `shops` & `shop_inventory`
- `shops`: `id`, `name`, `shop_type` ('chemist'/'jan_aushadhi'), `archetype`, `address`, `lat`, `lng`, `default_discount_pct`, `reliability_score`, `total_requests`, `confirmed_requests`.
- `shop_inventory`: `id`, `shop_id`, `medicine_id`, `in_stock`, `discount_pct`, `stock_source` ('simulated'/'pharmacy_reported'/'confirmed'), unique constraint on `(shop_id, medicine_id)`. Index on `medicine_id` where `in_stock = true`.

---

## 3. Migration Status & Analysis of `schema.sql`

1. **Migration Execution Status**:
   - The tables in `schema.sql` have **already been applied** to the remote Supabase database.
   - However, no migration tracking table (`supabase_migrations.schema_migrations`) or migration history folder exists in the repository.
2. **Analysis of `schema.sql`**:
   - `schema.sql` is a **monolithic baseline schema snapshot**, not an additive or idempotent migration.
   - Statements are written as raw `create table ...` without `IF NOT EXISTS` or `DROP TABLE IF EXISTS`.
   - **Do NOT re-execute `schema.sql` directly** on the live database; doing so will fail with PostgreSQL error `relation "profiles" already exists`.
   - Any new changes (such as adding `quantity` to `reservation_items`) must be written as an additive `ALTER TABLE` migration.

---

## 4. Row-Level Security (RLS) & Storage Security Findings

### 4.1 Database Table RLS
Tested with anonymous client vs. service role client:
- **Enforcement**: RLS is **ENABLED** on all 10 public tables (`alter table ... enable row level security`).
- **Anonymous Queries**: Returned 0 rows across all tables (queries safely rejected/filtered by default).
- **Service Role Queries**: Successfully bypassed RLS as intended for administrative/server-side operations.

### 4.2 Cross-User RLS Policies (Patient $\leftrightarrow$ Pharmacist)
1. **`reservations`**:
   - `res_patient_all`: Patient has full access to reservations where `auth.uid() = patient_id`.
   - `res_pharmacist_select`: Pharmacist has `SELECT` access where `shop_id = public.get_my_shop_id()`.
   - `res_pharmacist_update`: Pharmacist has `UPDATE` access where `shop_id = public.get_my_shop_id()`.
2. **`reservation_items`**:
   - Evaluated through parent `reservations` via `EXISTS (select 1 from reservations r where r.id = reservation_items.reservation_id ...)`.
   - Pharmacist can only read/update line items for reservations belonging to their assigned shop.
3. **Database Function `public.get_my_shop_id()`**:
   - Implemented in PostgreSQL:
     ```sql
     select assigned_shop_id from public.profiles where id = auth.uid() and role = 'pharmacist';
     ```
   - **Prerequisite**: A user logging into the pharmacist portal **MUST** have a profile record with `role = 'pharmacist'` and a non-null `assigned_shop_id` pointing to a valid `shops.id`. If `assigned_shop_id` is null, `get_my_shop_id()` returns `NULL`, and all pharmacist queries return 0 rows.

### 4.3 Storage Bucket Privacy & Access Policies
- **Bucket Introspection**:
  - `prescriptions`: `public: false` (**PRIVATE bucket**).
  - `reports`: `public: true` (Public bucket).
- **Storage Object RLS Policies (`storage.objects`)**:
  - `storage_patient_insert`: Allows insert only if `(storage.foldername(name))[1] = auth.uid()::text`.
  - `storage_patient_select`: Allows select only if `(storage.foldername(name))[1] = auth.uid()::text`.
  - `storage_patient_delete`: Allows delete only if `(storage.foldername(name))[1] = auth.uid()::text`.
- **Pharmacist Storage Access Limitation**:
  - There is **no storage policy** allowing a pharmacist to select or download files from `storage.objects`.
  - **Rule**: Pharmacists **cannot** fetch prescription files directly from Supabase Storage on the frontend.
  - **Required Pattern**: Pharmacists must call a server-side Next.js route (e.g. `GET /api/reservations/[id]/prescription-url`), which uses `SUPABASE_SERVICE_ROLE_KEY` to verify the pharmacist's `assigned_shop_id` and generate a short-lived signed URL (300s TTL).

---

## 5. Contract Compatibility Matrix & Mismatch Analysis

| Dimension | Patient Plan / Review Output | Current `schema.sql` / DB | `src/types/contracts.ts` | Compatibility Status |
|---|---|---|---|:---:|
| **Prescribed Quantity** | `quantity` (e.g. 30 tablets) | **MISSING** in `reservation_items` | **MISSING** in `CreateReservationRequest` | ❌ **Mismatch** |
| **Pack Count** | `calculated_packs` (e.g. 3 packs) | **MISSING** in `reservation_items` | **MISSING** in `CreateReservationRequest` | ❌ **Mismatch** |
| **Verification Flag** | `needs_pharmacist_verification` | **MISSING** in `reservation_items` | **MISSING** in `CreateReservationRequest` | ❌ **Mismatch** |
| **Medicine ID** | Catalog UUID | `requested_medicine_id` (UUID) | `requested_medicine_id` (UUID) | ✔ Compatible |
| **NTI Brand Substitution** | `allow_alternative: false` | `allow_alternative: false` | `allow_alternative: false` | ✔ Compatible |
| **Shop ID** | UUID from `shops` | `shop_id` (UUID FK) | `shop_id` (UUID) | ✔ Compatible |
| **Prescription Reference** | UUID from `prescriptions` | `prescription_id` (UUID FK) | `prescription_id` (UUID) | ✔ Compatible |
| **Plan Mode** | 5 modes | `plan_mode` (TEXT) | `plan_mode` (TEXT) | ✔ Compatible |
| **Verification Status** | Review stage status | `verification_status` (Enum) | `verification_status` (Enum) | ✔ Compatible |
| **Order Status** | Reservation lifecycle | `order_status` (Enum) | `order_status` (Enum) | ✔ Compatible |
| **Estimated Total** | Cart subtotal | `estimated_total` (NUMERIC) | Computed subtotal | ✔ Compatible |

### Detailed Discrepancies to Resolve:

1. **Missing Quantity in `reservation_items`**:
   The patient journey computes and verifies `quantity: 30` and `pack_count: 3`. If stored in the existing database schema, this data is lost.
   - *Fix Needed*: Add `quantity int`, `pack_count int default 1`, and `quantity_unit text` to `reservation_items`.
2. **`CreateReservationRequest` Contract Extension**:
   `src/types/contracts.ts` line 201 must be expanded from:
   ```typescript
   export interface CreateReservationRequest {
     shop_id: string;
     prescription_id?: string | null;
     plan_mode: PlanMode;
     items: {
       requested_medicine_id: string;
       allow_alternative: boolean;
     }[];
   }
   ```
   to include:
   ```typescript
   export interface CreateReservationRequest {
     shop_id: string;
     prescription_id?: string | null;
     plan_mode: PlanMode;
     items: {
       requested_medicine_id: string;
       allow_alternative: boolean;
       prescribed_quantity?: number | null;
       calculated_packs?: number | null;
       quantity_unit?: string | null;
       needs_pharmacist_verification?: boolean;
     }[];
   }
   ```
3. **Multi-Stop Reservation Fan-Out**:
   In `schema.sql`, `reservations.shop_id` is a single UUID. When a patient accepts a 2-stop split cart, the frontend must generate **two separate reservation records** (one for Stop 1 and one for Stop 2), each referencing its respective `shop_id` and assigned items.

---

## 6. Implementation Status of Patient & Pharmacist Contracts

| Contract / Interface | File Location | Status | Implementation Details |
|---|---|:---:|---|
| `CreateReservationRequest` | `src/types/contracts.ts` | **Defined Only** | Interface exists in TypeScript. No API endpoint exists under `src/app/api/reservations/` (only `.gitkeep`). No patient UI caller exists on `/plans`. |
| `PharmacistDecisionRequest` | `src/types/contracts.ts` | **Defined Only** | Interface exists in TypeScript. No API endpoint or pharmacist review screen exists to process decisions. |
| `PlanRequest` / `PlanResponse` | `src/types/contracts.ts` | **Fully Implemented** | Consumed by `POST /api/plans` and rendered by `/plans`. |
| `ExtractRequest` / `ExtractResponse` | `src/types/contracts.ts` | **Fully Implemented** | Consumed by `POST /api/extract` and rendered by `/review`. |

---

## 7. APIs & Database Functions Required for P2 Integration

P2 needs the following specific APIs and database functions to build the pharmacist workflow:

```mermaid
sequenceDiagram
    autonumber
    actor Patient
    participant P1 as P1/P3 Patient App (/plans)
    participant API as RxBridge Server (/api/reservations)
    participant DB as Supabase DB (PostgreSQL)
    participant Storage as Supabase Storage (Private)
    actor Pharmacist
    participant P2 as P2 Pharmacist App (/pharmacist)

    Patient->>P1: Selects Pharmacy Plan & clicks "Reserve"
    P1->>API: POST /api/reservations (CreateReservationRequest)
    API->>DB: INSERT INTO reservations & reservation_items
    DB-->>API: reservation_id(s) confirmed
    API-->>P1: 201 Created

    Pharmacist->>P2: Opens Dashboard
    P2->>API: GET /api/reservations?shop_id=...
    API->>DB: SELECT * FROM reservations WHERE shop_id = get_my_shop_id()
    DB-->>API: Pending reservations list
    API-->>P2: JSON reservations

    Pharmacist->>P2: Clicks "View Prescription Document"
    P2->>API: GET /api/reservations/:id/prescription-url
    API->>DB: Verify pharmacist shop_id == reservation.shop_id
    API->>Storage: createSignedUrl(path, 300)
    Storage-->>API: Signed URL (300s TTL)
    API-->>P2: { signed_url: "..." }

    Pharmacist->>P2: Approves/Modifies & verifies Rx
    P2->>API: PATCH /api/reservations/:id (PharmacistDecisionRequest)
    API->>DB: UPDATE reservations & reservation_items
    DB-->>API: Updated state
    API-->>P2: 200 OK
```

### 1. `POST /api/reservations` (Patient $\to$ Server)
- **Role**: Creates new reservation(s) from confirmed plan stops.
- **Payload**: `CreateReservationRequest` (handles 1 stop or fans out 2 stops for split carts).
- **Inserts**: `reservations` (header) and `reservation_items` (lines).
- **Validation**: Enforces NTI lock (`allow_alternative = false` if `is_nti = true`).

### 2. `GET /api/reservations` (Pharmacist $\to$ Server)
- **Role**: Returns reservations pending for the authenticated pharmacist's pharmacy.
- **Security**: Filters using `shop_id = public.get_my_shop_id()`.
- **Response**: List of reservations with patient name, prescription link status, created timestamp, estimated total, and line items with requested brand and pack count.

### 3. `GET /api/reservations/[id]/prescription-url` (Pharmacist $\to$ Server)
- **Role**: Authorizes and generates short-lived signed URL for viewing the prescription image or PDF.
- **Security**: Verifies that the authenticated user's `assigned_shop_id` matches `reservations.shop_id`.
- **Call**: Calls `supabase.storage.from("prescriptions").createSignedUrl(path, 300)`.

### 4. `PATCH /api/reservations/[id]` (Pharmacist $\to$ Server)
- **Role**: Submits pharmacist verification and line-item disposition.
- **Payload**: `PharmacistDecisionRequest`.
- **Updates**:
  - `reservations.verification_status` (`"verified" | "original_required" | "rejected"`).
  - `reservations.order_status` (`"confirmed" | "partial_substitute" | "declined"`).
  - `reservation_items.item_status` (`"confirmed" | "declined" | "substitute_suggested"`).
  - `reservation_items.suggested_medicine_id` (if alternative offered).
  - `reservation_items.final_price` (actual counter price).
- **Clinical Invariants**:
  - NTI Check: Rejects substitute suggestion with HTTP 422 if `medicines.is_nti === true`.
  - Schedule H Check: Rejects transition to `"confirmed"` or `"picked_up"` if `verification_status !== 'verified'`.

---

## 8. Exact Folder & Shared Ownership Boundaries

In compliance with `SOURCE_OF_TRUTH.md` Section 2:

| Module / Component | Owner | Path Boundary | Permitted Actions for P2 |
|---|---|---|---|
| **Database Schema** | **P3** | `schema.sql`, `src/types/database.types.ts` | **Read-Only**. Only P3 can execute migrations and re-generate `database.types.ts`. |
| **Shared Contracts** | **Shared** | `src/types/contracts.ts` | Propose extensions (`quantity`, `pack_count`) to P3 lead before modifying. |
| **Pharmacist UI** | **P2** | `src/app/(pharmacist)/`, `src/components/pharmacist/` | **Full Ownership**. Build dashboard, queue, verification modals, and counter checkout. |
| **Reservation APIs** | **P3 / P2 Shared** | `src/app/api/reservations/` | Implement endpoints adhering to contract signatures and RLS constraints. |
| **Patient UI & Shell** | **P1** | `src/app/(patient)/`, `src/components/patient/`, `src/components/shared/` | Read-only for P2. P1 wires the "Reserve at Shop" CTA on `/plans`. |
| **AI Extraction & Safety** | **P2** | `src/app/api/extract/`, `src/app/api/safety/`, `src/lib/clinical/` | **Full Ownership**. Existing live OCR and clinical verification logic. |
| **Optimizer & Data Mock** | **P3** | `src/lib/optimizer/`, `data/` | Read-only for P2. Supplies Bhopal pharmacy network and pricing algorithms. |

---

## 9. Outstanding Blockers Before Integration

The following sequential prerequisites must be addressed before P2 can complete the pharmacist workflow:

1. **Database Schema Update (P3 Owner Task)**:
   - Create and apply an additive migration to add `quantity (INT NULL)`, `pack_count (INT NOT NULL DEFAULT 1)`, and `quantity_unit (TEXT NULL)` to `reservation_items`.
   - Re-run `npx supabase gen types typescript --remote=hjjnanwlcerxapeugama > src/types/database.types.ts`.
2. **Seed Bhopal Pharmacies into Database (P3 Owner Task)**:
   - Seed the 20 curated Bhopal pharmacies from `data/mock/bhopal_pharmacies.json` into the `shops` table.
   - Without rows in `shops`, `reservations.shop_id` foreign keys cannot resolve to real pharmacies, and pharmacist profiles cannot link to `assigned_shop_id`.
3. **Create Pharmacist Test User (P3 / Supabase Task)**:
   - Create an authenticated user in Supabase with `role = 'pharmacist'` and `assigned_shop_id` pointing to one of the seeded Bhopal pharmacies.
4. **Contract Update in `contracts.ts` (Shared Task)**:
   - Update `CreateReservationRequest` to include `prescribed_quantity`, `calculated_packs`, and `needs_pharmacist_verification`.
5. **Implement `/api/reservations` Routes (P2/P3 Implementation Task)**:
   - Implement `POST /api/reservations`, `GET /api/reservations`, `GET /api/reservations/[id]/prescription-url`, and `PATCH /api/reservations/[id]`.

---

## 10. Audit Confirmation

- **Read-Only Compliance**: Verified. No source files, database tables, Postgres functions, migrations, RLS policies, or `.env.local` variables were modified.
- **Repository Integrity**: Working tree on `p3-implementation` remains strictly preserved and passing all regression suites.
