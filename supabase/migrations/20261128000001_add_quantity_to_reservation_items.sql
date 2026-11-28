-- =====================================================================
-- Migration: Add Quantity & Pack Fields to reservation_items
-- Target Table: public.reservation_items
-- Rationale:
--   Prescriptions specify prescribed units (e.g. 30 tablets or 2.5 ml),
--   while pharmacy fulfillment operates in whole retail packs (e.g. 2 strips).
--   This migration adds `quantity`, `pack_count`, `quantity_unit`, and
--   `needs_pharmacist_verification` to persist line-item clinical requirements
--   throughout the reservation and fulfillment lifecycle.
--
-- Backward Compatibility & Clinical Safety:
--   - `quantity` is NUMERIC(10,3) NULLABLE (preserves fractional doses like 2.5 ml,
--     supports legacy rows, check constraint enforces positive value when set).
--   - `pack_count` is INTEGER NOT NULL DEFAULT 1 (guarantees retail pack units
--     are always >= 1; preserves legacy rows).
--   - `quantity_unit` is TEXT NULLABLE (stores clinical dosage units: tablets, ml, etc.).
--   - `needs_pharmacist_verification` is BOOLEAN NOT NULL DEFAULT true.
--     SAFETY CRITICAL: Defaults to true so that missing or legacy records
--     conservatively require pharmacist verification at pickup rather than
--     being silently treated as verified.
--   - Constraint existence checks are strictly scoped via `conrelid = 'public.<table_name>'::regclass`.
--   - Completely additive and idempotent (IF NOT EXISTS checks).
-- =====================================================================

-- 1. Add columns to reservation_items if not already present
alter table public.reservation_items
  add column if not exists quantity numeric(10,3),
  add column if not exists pack_count integer not null default 1,
  add column if not exists quantity_unit text,
  add column if not exists needs_pharmacist_verification boolean not null default true;

-- 2. Add sanity check constraints idempotently (strictly scoped to public.reservation_items)
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.reservation_items'::regclass
      and conname = 'chk_reservation_items_quantity_positive'
  ) then
    alter table public.reservation_items
      add constraint chk_reservation_items_quantity_positive
      check (quantity is null or quantity > 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.reservation_items'::regclass
      and conname = 'chk_reservation_items_pack_count_positive'
  ) then
    alter table public.reservation_items
      add constraint chk_reservation_items_pack_count_positive
      check (pack_count > 0);
  end if;
end $$;

-- 3. Referential integrity for profiles.assigned_shop_id -> shops.id (strictly scoped to public.profiles)
-- In initial schema.sql, profiles was created before shops, leaving assigned_shop_id without an FK.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and conname = 'profiles_assigned_shop_id_fkey'
  ) then
    alter table public.profiles
      add constraint profiles_assigned_shop_id_fkey
      foreign key (assigned_shop_id) references public.shops(id) on delete set null;
  end if;
end $$;

-- 4. Helpful column comments for audit and clinical documentation
comment on column public.reservation_items.quantity is 'Prescribed clinical quantity count (e.g. 30 for 30 tablets, 2.5 for 2.5 ml). Supports fractional doses. Null if unspecified.';
comment on column public.reservation_items.pack_count is 'Calculated retail packaging units to dispense (e.g., 2 packs). Defaults to 1.';
comment on column public.reservation_items.quantity_unit is 'Clinical dosage unit of measure (e.g., tablets, capsules, ml, puffs, sachets).';
comment on column public.reservation_items.needs_pharmacist_verification is 'Safety flag: true if prescription requires pharmacist review at pickup (Schedule H, NTI, unconfirmed dosage, or legacy record). Conservative default is true.';
