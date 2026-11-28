# RxBridge Database Hardening & Staging Verification Runbook

> **CRITICAL SAFETY RULE:** Do **not** run unverified migrations against the live production database directly. Execute this entire verification sequence first against an isolated **Supabase branch database** or **local Supabase instance** (`supabase start`).

---

## 1. Read-Only Production Pre-Check

Before applying any migration to production or staging clones, inspect legacy `NULL` expiry rows (and any pre-existing reserved holds on them) in read-only mode:

```sql
select count(*) as null_expiry_rows
from public.shop_inventory
where expiry_date is null;

select count(*) as null_expiry_with_reserved_holds
from public.shop_inventory
where expiry_date is null
  and quantity_reserved > 0;
```

If `null_expiry_rows > 0`, note that migration `202611290003` runs a one-time re-evaluation `UPDATE` before enabling `trg_guard_shop_inventory_expiry`, marking those rows `is_available = false, in_stock = false` so they cannot take **new** commitments, while still allowing existing reservations (`null_expiry_with_reserved_holds`) to release, fulfill, reduce holds, deactivate, or archive cleanly.

---

## 2. Production Emergency Hotfix Only (Optional Intermediate Step)

If production currently has `202611290001_pharmacist_workflow.sql` applied without `202611290002` / `202611290003`, apply the idempotent standalone hotfix first to close `PUBLIC`/`anon` `EXECUTE` exposure immediately:

- File: `supabase/migrations/202611290000_hotfix_revoke_rpc_exposure.sql`

> **Important CLI Note:** Because `202611290000` sorts before `202611290001` (already recorded in `supabase_migrations`), `supabase db push` skips lower-timestamped migrations by default. Apply `202611290000` either with `--include-all`:
>
> ```bash
> supabase db push --include-all
> ```
>
> or run `supabase/migrations/202611290000_hotfix_revoke_rpc_exposure.sql` manually via `psql` / Supabase SQL Editor.

*(On a fresh branch or local Supabase reset, `202611290000` safely no-ops before `001`, and `202611290003` reapplies the complete `REVOKE ALL FROM public, anon, authenticated` + selective `GRANT` lockdown.)*

---

## 3. Apply the Full Migration Chain on Staging / Branch DB

Apply migrations in strict chronological order:

1. `supabase/migrations/20261128000001_add_quantity_to_reservation_items.sql`
2. `supabase/migrations/20261128000002_seed_bhopal_demo_pharmacies.sql` *(20 synthetic demo `shops` only; no real inventory)*
3. `supabase/migrations/202611290000_hotfix_revoke_rpc_exposure.sql`
4. `supabase/migrations/202611290001_pharmacist_workflow.sql`
5. `supabase/migrations/202611290002_security_and_contract_hardening.sql`
6. `supabase/migrations/202611290003_rpc_state_machine_and_self_approval_hardening.sql`

With Supabase CLI targeting your **branch/local** project only:

```bash
supabase db reset --local
# OR on a dedicated Supabase preview branch:
# supabase db push --linked
```

---

## 4. Run Automated SQL Hardening Assertions

Execute the rollback-wrapped assertion script against your **staging / local** database:

```bash
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/hardening.sql
```

This tests:
- Legacy 2-argument overloads (`reserve_reservation_stock(uuid, jsonb)` and `release_reservation_stock(uuid, text)`) do not exist.
- All `SECURITY DEFINER` RPCs pin `search_path = public` and revoke `anon` / `PUBLIC` `EXECUTE`.
- Blanket `chk_shop_inventory_expiry_date_required` check constraint was replaced by `trg_guard_shop_inventory_expiry` and `NULL`/expired rows have `in_stock = false`.
- New commitments (`reserve` with `v_delta > 0`, upward `adjust`, new `INSERT`) fail clearly on `NULL`/expired `expiry_date`, while legacy `release`, `fulfill`, downward write-offs, deactivation, and archival succeed cleanly.
- Self-approval, `partially_verified` omissions, `'staff'` adjustments/releases, and terminal-state reverts are rejected.

---

## 5. Verify Function Overloads & `pg_proc.proacl`

Run the following verification query on staging/branch DB:

```sql
select p.oid::regprocedure, p.proacl
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'reserve_reservation_stock',
    'release_reservation_stock',
    'fulfill_reservation_stock',
    'adjust_shop_inventory'
  )
order by 1;
```

**Expected Result:**
- **Exactly 4 rows**:
  1. `adjust_shop_inventory(uuid,integer,text,text,uuid)`
  2. `fulfill_reservation_stock(uuid)`
  3. `release_reservation_stock(uuid,text,text)`
  4. `reserve_reservation_stock(uuid,jsonb,text)`
- **ACL Check:** Every row's `proacl` contains **no** `anon=` entry and **no** leading `=X/` (`PUBLIC`) entry (only `authenticated=X/...` and `service_role=X/...` alongside owner).

---

## 6. Manual Role & Concurrency Test Matrix (Staging Only)

Run with separate JWT contexts (`request.jwt.claim.sub` / `request.jwt.claim.role = 'authenticated'`):

| Actor | Scenario | Expected Outcome |
| :--- | :--- | :--- |
| **`staff`** | Direct `rpc('adjust_shop_inventory', ...)` | Rejected (`Unauthorized: caller must be an active owner or licensed_pharmacist`) |
| **`staff`** | Direct `rpc('reserve_reservation_stock' / 'release_reservation_stock' / 'fulfill_reservation_stock', ...)` | Rejected (`Unauthorized: caller must be an active owner or licensed_pharmacist`) |
| **`patient`** | Direct `PATCH` / `UPDATE` on `reservations` when `fulfilment_status = 'approved'` | Blocked (`0 rows` via RLS `res_patient_cancel`; HTTP `409` from API) |
| **`patient`** | `PATCH /api/reservations/[id]` (`action: 'cancel'`) in `'pending'` / `'under_review'` | Succeeds (`fulfilment_status = 'cancelled'`, `order_status = 'declined'`) |
| **`licensed_pharmacist`** | Verify prescription or approve reservation where `patient_id = auth.uid()` | Rejected (`Pharmacist cannot verify their own prescription` / `SELF_APPROVAL_FORBIDDEN`) |
| **`licensed_pharmacist`** | Approve reservation while `prescription_verifications.status = 'partially_verified'` with unapproved Schedule H item | Rejected by trigger & API (`422 RX_VERIFICATION_REQUIRED`) |
| **`licensed_pharmacist`** | Reserve (`v_delta > 0`) or upward `adjust_shop_inventory` (+delta) on `NULL`/expired `expiry_date` | Rejected cleanly with explicit message (`P0001`) |
| **`licensed_pharmacist`** | Release, fulfill, deactivate, or archive existing reservation/hold on legacy `NULL`/expired `expiry_date` | Succeeds cleanly; `quantity_reserved` decrements accurately |
| **`owner` / `licensed_pharmacist`** | Revert `fulfilled` / `cancelled` / `expired` reservation back to `'pending'` or `'approved'` | Rejected by `trg_guard_reservations_state_and_clinical` |
| **Two concurrent sessions** | Transaction A reserves `[inv_B, inv_A]`; Transaction B reserves `[inv_A, inv_B]` (`last 1 pack` on each) | Deterministic `ORDER BY u_id ASC` locking avoids deadlocks; one commits, second gets `Insufficient available stock` (`409`) |
