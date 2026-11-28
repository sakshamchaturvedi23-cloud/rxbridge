-- =====================================================================
-- Migration: 202611290003_rpc_state_machine_and_self_approval_hardening.sql
-- Purpose:
--   Reconciles remaining database security, concurrency, and workflow gaps
--   without requiring out-of-repo Migration 4 / 4.1 artifacts:
--   1. Block pharmacist self-approval on prescription_verifications and
--      reservations (trigger + RPC guards).
--   2. Enforce DB-level reservation state machine + terminal-state
--      immutability trigger + per-item Schedule H partially_verified checks.
--   3. Prevent direct release_reservation_stock() calls on confirmed/active
--      reservations without a valid cancelling/expiring target status, and
--      make reserve/release/fulfill RPCs validate reservation status and
--      update fulfilment_status + order_status atomically when requested.
--   4. Acquire shop_inventory row locks in deterministic inventory ID order
--      (ORDER BY id ASC) across all stock RPCs to prevent multi-item deadlocks.
--   5. Fix res_patient_cancel order_status consistency ('pending' / 'declined')
--      and clarify pack-level movement ledger text.
--   6. Revoke default PUBLIC / anon EXECUTE on SECURITY DEFINER stock RPCs.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Anti-Self-Approval Trigger on prescription_verifications
-- ---------------------------------------------------------------------
create or replace function public.guard_prescription_verifications_invariants()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_patient_id uuid;
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
begin
  select p.patient_id into v_patient_id
  from public.prescriptions p
  where p.id = new.prescription_id;

  if v_patient_id is null then
    raise exception 'Referenced prescription % not found', new.prescription_id;
  end if;

  if auth.uid() is not null and v_jwt_role <> 'service_role' then
    if new.verified_by = v_patient_id or auth.uid() = v_patient_id then
      raise exception 'Pharmacist cannot verify their own prescription';
    end if;

    if not public.is_shop_member(new.shop_id, array['owner', 'licensed_pharmacist']) then
      raise exception 'Only an active owner or licensed_pharmacist can record prescription verification';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_prescription_verifications on public.prescription_verifications;
create trigger trg_guard_prescription_verifications
  before insert or update on public.prescription_verifications
  for each row
  execute function public.guard_prescription_verifications_invariants();

-- ---------------------------------------------------------------------
-- 2. Harden Clinical Guard on reservation_items (Insert + Update)
-- ---------------------------------------------------------------------
create or replace function public.guard_reservation_items_clinical_invariants()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_is_nti boolean := false;
  v_is_schedule_h boolean := false;
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
begin
  select m.is_nti, m.is_schedule_h
  into v_is_nti, v_is_schedule_h
  from public.medicines m
  where m.id = new.requested_medicine_id;

  if coalesce(v_is_nti, false) then
    new.allow_alternative := false;
    new.needs_pharmacist_verification := true;
    if new.item_status in ('substitute_suggested', 'substitute_approved')
       or (new.suggested_medicine_id is not null and new.suggested_medicine_id is distinct from new.requested_medicine_id) then
      raise exception 'NTI medicine cannot be substituted';
    end if;
  end if;

  if tg_op = 'INSERT' and coalesce(v_is_schedule_h, false) then
    new.needs_pharmacist_verification := true;
  end if;

  if tg_op = 'UPDATE' and auth.uid() is not null and v_jwt_role <> 'service_role' then
    if new.requested_medicine_id is distinct from old.requested_medicine_id
       or new.requested_qty is distinct from old.requested_qty
       or new.quantity is distinct from old.quantity
       or new.pack_count is distinct from old.pack_count
       or new.quantity_unit is distinct from old.quantity_unit then
      raise exception 'Cannot mutate prescribed medicine identity or requested quantities';
    end if;

    if (coalesce(v_is_nti, false) or coalesce(v_is_schedule_h, false))
       and new.needs_pharmacist_verification = false then
      raise exception 'NTI and Schedule H items always require pharmacist verification';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_reservation_items_clinical on public.reservation_items;
create trigger trg_guard_reservation_items_clinical
  before insert or update on public.reservation_items
  for each row
  execute function public.guard_reservation_items_clinical_invariants();

-- ---------------------------------------------------------------------
-- 3. DB-Level Reservation State Machine, Terminal Lock, Anti-Self-Approval,
--    and Per-Item Schedule H Partially Verified Gate
-- ---------------------------------------------------------------------
create or replace function public.guard_reservations_state_and_clinical()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_allowed boolean := false;
  v_verif_status text := null;
  v_item_decisions jsonb := '[]'::jsonb;
  v_rx_item record;
begin
  -- A. Terminal states cannot transition away or mutate core fields
  if old.fulfilment_status in ('fulfilled', 'rejected', 'cancelled', 'expired') then
    if new.fulfilment_status is distinct from old.fulfilment_status
       or new.order_status is distinct from old.order_status
       or new.verification_status is distinct from old.verification_status
       or new.patient_id is distinct from old.patient_id
       or new.shop_id is distinct from old.shop_id
       or new.prescription_id is distinct from old.prescription_id
       or new.plan_mode is distinct from old.plan_mode
       or new.estimated_total is distinct from old.estimated_total then
      raise exception 'Cannot modify terminal reservation (current status: %)', old.fulfilment_status;
    end if;
  end if;

  -- B. Enforce valid state transitions when fulfilment_status changes
  if new.fulfilment_status is distinct from old.fulfilment_status then
    v_allowed := case old.fulfilment_status
      when 'pending' then new.fulfilment_status in (
        'under_review', 'awaiting_clarification', 'approved',
        'partially_approved', 'rejected', 'cancelled', 'expired'
      )
      when 'under_review' then new.fulfilment_status in (
        'awaiting_clarification', 'approved', 'partially_approved',
        'rejected', 'cancelled', 'expired'
      )
      when 'awaiting_clarification' then new.fulfilment_status in (
        'under_review', 'approved', 'partially_approved',
        'rejected', 'cancelled', 'expired'
      )
      when 'approved' then new.fulfilment_status in (
        'preparing', 'ready_for_pickup', 'cancelled', 'expired'
      )
      when 'partially_approved' then new.fulfilment_status in (
        'preparing', 'ready_for_pickup', 'cancelled', 'expired'
      )
      when 'preparing' then new.fulfilment_status in (
        'ready_for_pickup', 'fulfilled', 'cancelled'
      )
      when 'ready_for_pickup' then new.fulfilment_status in (
        'fulfilled', 'cancelled', 'expired'
      )
      else false
    end;

    if not v_allowed then
      raise exception 'Invalid reservation status transition from % to %',
        old.fulfilment_status, new.fulfilment_status;
    end if;

    if new.fulfilment_status in ('rejected', 'cancelled', 'awaiting_clarification')
       and coalesce(nullif(trim(new.status_reason), ''), '') = '' then
      raise exception 'A non-empty status_reason is required when transitioning reservation to %',
        new.fulfilment_status;
    end if;

    if new.fulfilment_status in ('cancelled', 'expired')
       and exists (
         select 1
         from public.reservation_items ri
         where ri.reservation_id = new.id
           and ri.stock_deducted = false
           and ri.stock_reserved_qty > 0
       ) then
      raise exception 'Cannot transition reservation % to % while reserved stock remains unreleased',
        new.id, new.fulfilment_status;
    end if;
  end if;

  -- C. Prevent pharmacist self-approval / self-fulfillment on own patient reservation
  if auth.uid() is not null and v_jwt_role <> 'service_role' and old.patient_id = auth.uid() then
    if new.verification_status is distinct from old.verification_status
       or (
         new.fulfilment_status is distinct from old.fulfilment_status
         and new.fulfilment_status in (
           'under_review', 'awaiting_clarification', 'approved',
           'partially_approved', 'preparing', 'ready_for_pickup', 'fulfilled', 'rejected'
         )
       ) then
      raise exception 'Pharmacist cannot verify, approve, or transition their own reservation';
    end if;
  end if;

  -- D. Schedule H / NTI Prescription Verification Gate (Reservation + Per-Item)
  if new.fulfilment_status in ('approved', 'partially_approved', 'preparing', 'ready_for_pickup', 'fulfilled')
     or new.order_status in ('confirmed', 'partial_substitute', 'picked_up') then

    for v_rx_item in
      select
        ri.id,
        ri.requested_medicine_id,
        m.brand_name
      from public.reservation_items ri
      join public.medicines m on m.id = ri.requested_medicine_id
      left join public.shop_inventory si on si.id = ri.inventory_id
      where ri.reservation_id = new.id
        and (
          m.is_schedule_h = true
          or m.is_nti = true
          or coalesce(si.is_rx_required, false) = true
        )
        and (
          ri.approved_qty > 0
          or new.fulfilment_status = 'approved'
          or new.order_status = 'confirmed'
        )
    loop
      if new.prescription_id is null then
        raise exception 'Schedule H / NTI items require an attached prescription before approval';
      end if;

      if v_verif_status is null then
        select pv.status, coalesce(pv.item_decisions, '[]'::jsonb)
        into v_verif_status, v_item_decisions
        from public.prescription_verifications pv
        where pv.prescription_id = new.prescription_id
          and pv.shop_id = new.shop_id
        limit 1;

        if v_verif_status is null or v_verif_status not in ('approved', 'partially_verified') then
          raise exception 'Schedule H / NTI items require verified prescription (current status: %)',
            coalesce(v_verif_status, 'missing');
        end if;
      end if;

      -- Fail closed when prescription_verifications is partially_verified:
      -- each approved Rx line item must have an explicit 'approved' decision.
      if v_verif_status = 'partially_verified' then
        if not exists (
          select 1
          from jsonb_array_elements(v_item_decisions) as dec
          where dec->>'decision' = 'approved'
            and (
              (nullif(dec->>'medicine_id', '') is not null and dec->>'medicine_id' = v_rx_item.requested_medicine_id::text)
              or (nullif(dec->>'brand_name', '') is not null and lower(dec->>'brand_name') = lower(coalesce(v_rx_item.brand_name, '')))
            )
        ) then
          raise exception 'Schedule H / NTI item % was not explicitly approved in partial prescription verification',
            coalesce(v_rx_item.brand_name, v_rx_item.requested_medicine_id::text);
        end if;
      end if;
    end loop;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_reservations_schedule_h on public.reservations;
drop trigger if exists trg_guard_reservations_state_and_clinical on public.reservations;
create trigger trg_guard_reservations_state_and_clinical
  before update on public.reservations
  for each row
  execute function public.guard_reservations_state_and_clinical();

-- ---------------------------------------------------------------------
-- 4. Fix res_patient_cancel order_status consistency
-- ---------------------------------------------------------------------
drop policy if exists "res_patient_cancel" on public.reservations;
create policy "res_patient_cancel" on public.reservations
  for update to authenticated
  using (
    (select auth.uid()) = patient_id
    and fulfilment_status in ('pending', 'under_review')
    and order_status = 'pending'
  )
  with check (
    (select auth.uid()) = patient_id
    and fulfilment_status = 'cancelled'
    and order_status in ('pending', 'declined')
    and verification_status = (
      select r.verification_status from public.reservations r where r.id = reservations.id
    )
    and estimated_total = (
      select r.estimated_total from public.reservations r where r.id = reservations.id
    )
    and shop_id = (
      select r.shop_id from public.reservations r where r.id = reservations.id
    )
    and patient_id = (
      select r.patient_id from public.reservations r where r.id = reservations.id
    )
    and prescription_id is not distinct from (
      select r.prescription_id from public.reservations r where r.id = reservations.id
    )
    and plan_mode = (
      select r.plan_mode from public.reservations r where r.id = reservations.id
    )
  );

-- ---------------------------------------------------------------------
-- 4b. Null Expiry Hardening (NOT VALID check, trigger, RLS, one-time sync)
-- ---------------------------------------------------------------------
create or replace function public.sync_shop_inventory_in_stock()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.in_stock := (new.quantity_on_hand - new.quantity_reserved) > 0
    and new.is_available = true
    and new.is_archived = false
    and new.expiry_date is not null
    and new.expiry_date > current_date;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_sync_shop_inventory_in_stock on public.shop_inventory;
create trigger trg_sync_shop_inventory_in_stock
  before insert or update on public.shop_inventory
  for each row
  execute function public.sync_shop_inventory_in_stock();

-- 1. Drop legacy blanket CHECK constraint if present and run one-time re-evaluation
--    on existing shop_inventory rows before enabling the scoped expiry trigger.
alter table public.shop_inventory
  drop constraint if exists chk_shop_inventory_expiry_date_required;

update public.shop_inventory
set
  is_available = case
    when expiry_date is null or expiry_date <= current_date then false
    else is_available
  end,
  in_stock = (quantity_on_hand - quantity_reserved) > 0
    and (
      case when expiry_date is null or expiry_date <= current_date then false else is_available end
    ) = true
    and is_archived = false
    and expiry_date is not null
    and expiry_date > current_date
where expiry_date is null
   or expiry_date <= current_date
   or in_stock is distinct from (
     (quantity_on_hand - quantity_reserved) > 0
     and is_available = true
     and is_archived = false
     and expiry_date is not null
     and expiry_date > current_date
   );

-- 2. Scoped BEFORE INSERT OR UPDATE trigger on shop_inventory:
--    - Blocks new inserts with NULL expiry_date
--    - Blocks making NULL/expired rows available or increasing quantity_on_hand
--    - Always allows archiving, deactivating, reducing holds (release),
--      or deducting already-reserved stock (fulfill / writeoff)
create or replace function public.guard_shop_inventory_expiry_invariants()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.expiry_date is null then
      raise exception 'expiry_date is required when inserting new shop_inventory rows';
    end if;
    return new;
  end if;

  -- UPDATE: allow deactivation (is_available = false), archive (is_archived = true),
  -- stock release (quantity_reserved decreases), and fulfillment/write-offs (quantity_on_hand decreases).
  if new.expiry_date is null or new.expiry_date <= current_date then
    if new.is_available = true
       and (coalesce(old.is_available, false) = false or new.expiry_date is distinct from old.expiry_date) then
      raise exception 'Cannot mark inventory item % available without a future expiry_date (current: %)',
        new.id, new.expiry_date;
    end if;

    if new.quantity_on_hand > old.quantity_on_hand then
      raise exception 'Cannot increase quantity_on_hand on inventory item % without a future expiry_date (current: %)',
        new.id, new.expiry_date;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_shop_inventory_expiry on public.shop_inventory;
create trigger trg_guard_shop_inventory_expiry
  before insert or update on public.shop_inventory
  for each row
  execute function public.guard_shop_inventory_expiry_invariants();

drop policy if exists "inventory_public_verified_read" on public.shop_inventory;
create policy "inventory_public_verified_read" on public.shop_inventory
  for select to authenticated
  using (
    is_archived = false
    and is_available = true
    and expiry_date is not null
    and expiry_date > current_date
    and exists (
      select 1 from public.shops s
      where s.id = shop_inventory.shop_id
        and s.verification_status = 'verified'
    )
  );

-- ---------------------------------------------------------------------
-- 5. Hardened Stock RPCs (Drop Overloads, Status Gates, Role Enforcement,
--    Deterministic Lock Ordering, Null-Expiry Guard, Explicit Grants)
-- ---------------------------------------------------------------------
drop function if exists public.adjust_shop_inventory(uuid, integer, text, text, uuid);

create or replace function public.adjust_shop_inventory(
  p_inventory_id uuid,
  p_delta integer,
  p_movement_type text,
  p_reason text default null,
  p_reservation_id uuid default null
)
returns public.shop_inventory
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv public.shop_inventory%rowtype;
  v_updated public.shop_inventory%rowtype;
  v_prev_qty integer;
  v_new_qty integer;
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
begin
  if p_movement_type not in (
    'initial_stock',
    'restock',
    'manual_adjustment',
    'correction',
    'reservation_hold',
    'reservation_release',
    'reservation_fulfill',
    'expired_writeoff',
    'archive'
  ) then
    raise exception 'Invalid movement_type: %', p_movement_type;
  end if;

  select * into v_inv
  from public.shop_inventory
  where id = p_inventory_id
  for update;

  if not found then
    raise exception 'Inventory item % not found', p_inventory_id;
  end if;

  if not (
    v_jwt_role = 'service_role'
    or coalesce(auth.role(), '') = 'service_role'
    or public.is_shop_member(v_inv.shop_id, array['owner', 'licensed_pharmacist'])
  ) then
    raise exception 'Unauthorized: caller must be an active owner or licensed_pharmacist of shop %', v_inv.shop_id;
  end if;

  -- Block only NEW upward stock commitments when expiry_date is missing or expired;
  -- downward write-offs/corrections remain permitted on legacy/expired rows.
  if p_delta > 0 and (v_inv.expiry_date is null or v_inv.expiry_date <= current_date) then
    raise exception 'Cannot increase stock on inventory item % with missing or expired expiry_date (%)', v_inv.id, v_inv.expiry_date;
  end if;

  v_prev_qty := v_inv.quantity_on_hand;
  v_new_qty := v_prev_qty + p_delta;

  if v_new_qty < 0 then
    raise exception 'Stock cannot become negative (current %, delta %)', v_prev_qty, p_delta;
  end if;

  if v_new_qty < v_inv.quantity_reserved then
    raise exception 'New quantity_on_hand (%) cannot be less than quantity_reserved (%)', v_new_qty, v_inv.quantity_reserved;
  end if;

  -- Intentionally updates only quantity_on_hand; quantity_reserved cannot be altered here.
  update public.shop_inventory
  set quantity_on_hand = v_new_qty
  where id = p_inventory_id
  returning * into v_updated;

  insert into public.inventory_movements (
    shop_id,
    inventory_id,
    medicine_id,
    previous_qty,
    new_qty,
    delta_qty,
    movement_type,
    actor_id,
    reservation_id,
    reason
  ) values (
    v_inv.shop_id,
    v_inv.id,
    v_inv.medicine_id,
    v_prev_qty,
    v_new_qty,
    p_delta,
    p_movement_type,
    auth.uid(),
    p_reservation_id,
    p_reason
  );

  return v_updated;
end;
$$;

drop function if exists public.reserve_reservation_stock(uuid, jsonb);
drop function if exists public.reserve_reservation_stock(uuid, jsonb, text);

create or replace function public.reserve_reservation_stock(
  p_reservation_id uuid,
  p_item_approvals jsonb default null,
  p_target_status text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res public.reservations%rowtype;
  v_item public.reservation_items%rowtype;
  v_inv public.shop_inventory%rowtype;
  v_approval jsonb;
  v_target_qty integer;
  v_target_inv_id uuid;
  v_delta integer;
  v_release integer;
  v_atp integer;
  v_items_updated integer := 0;
  v_total_reserved_delta integer := 0;
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_lock_ids uuid[] := '{}'::uuid[];
  v_lock_id uuid;
  v_has_substitutes boolean := false;
  v_next_order_status text;
begin
  select * into v_res
  from public.reservations
  where id = p_reservation_id
  for update;

  if not found then
    raise exception 'Reservation % not found', p_reservation_id;
  end if;

  if not (
    v_jwt_role = 'service_role'
    or coalesce(auth.role(), '') = 'service_role'
    or public.is_shop_member(v_res.shop_id, array['owner', 'licensed_pharmacist'])
  ) then
    raise exception 'Unauthorized: caller must be an active owner or licensed_pharmacist of shop %', v_res.shop_id;
  end if;

  if v_jwt_role <> 'service_role' and coalesce(auth.role(), '') <> 'service_role' and auth.uid() = v_res.patient_id then
    raise exception 'Unauthorized: pharmacist cannot reserve stock for their own reservation';
  end if;

  if v_res.fulfilment_status not in ('pending', 'under_review', 'awaiting_clarification', 'approved', 'partially_approved') then
    raise exception 'Cannot reserve stock for reservation in status %', v_res.fulfilment_status;
  end if;

  if p_target_status is not null and p_target_status not in ('approved', 'partially_approved') then
    raise exception 'Invalid reserve target_status: %', p_target_status;
  end if;

  if p_item_approvals is not null and jsonb_typeof(p_item_approvals) <> 'array' then
    raise exception 'p_item_approvals must be a JSON array';
  end if;

  -- Lock reservation_items in deterministic order and collect all shop_inventory IDs
  for v_item in
    select *
    from public.reservation_items
    where reservation_id = p_reservation_id
    order by id
    for update
  loop
    if v_item.stock_deducted then
      continue;
    end if;

    v_target_qty := v_item.approved_qty;
    v_target_inv_id := v_item.inventory_id;

    if p_item_approvals is not null then
      select elem into v_approval
      from jsonb_array_elements(p_item_approvals) as elem
      where (elem->>'reservation_item_id')::uuid = v_item.id
      limit 1;

      if v_approval is not null then
        if v_approval ? 'approved_qty' and nullif(v_approval->>'approved_qty', '') is not null then
          v_target_qty := (v_approval->>'approved_qty')::integer;
        end if;
        if v_approval ? 'inventory_id' and nullif(v_approval->>'inventory_id', '') is not null then
          v_target_inv_id := (v_approval->>'inventory_id')::uuid;
        end if;
      end if;
    end if;

    if v_target_inv_id is null and v_target_qty > 0 then
      select si.id into v_target_inv_id
      from public.shop_inventory si
      where si.shop_id = v_res.shop_id
        and si.medicine_id = (
          case
            when v_item.item_status = 'substitute_approved' and v_item.suggested_medicine_id is not null
              then v_item.suggested_medicine_id
            else v_item.requested_medicine_id
          end
        )
        and si.is_archived = false
      limit 1;
    end if;

    if v_target_inv_id is not null then
      v_lock_ids := array_append(v_lock_ids, v_target_inv_id);
    end if;
    if v_item.inventory_id is not null then
      v_lock_ids := array_append(v_lock_ids, v_item.inventory_id);
    end if;
  end loop;

  -- Acquire shop_inventory row locks in strict sorted UUID order (deadlock-free)
  if coalesce(array_length(v_lock_ids, 1), 0) > 0 then
    for v_lock_id in
      select distinct u_id
      from unnest(v_lock_ids) as u_id
      order by u_id asc
    loop
      perform 1
      from public.shop_inventory
      where id = v_lock_id
        and shop_id = v_res.shop_id
      for update;
    end loop;
  end if;

  for v_item in
    select *
    from public.reservation_items
    where reservation_id = p_reservation_id
    order by id
  loop
    if v_item.stock_deducted then
      continue;
    end if;

    v_target_qty := v_item.approved_qty;
    v_target_inv_id := v_item.inventory_id;

    if p_item_approvals is not null then
      select elem into v_approval
      from jsonb_array_elements(p_item_approvals) as elem
      where (elem->>'reservation_item_id')::uuid = v_item.id
      limit 1;

      if v_approval is not null then
        if v_approval ? 'approved_qty' and nullif(v_approval->>'approved_qty', '') is not null then
          v_target_qty := (v_approval->>'approved_qty')::integer;
        end if;
        if v_approval ? 'inventory_id' and nullif(v_approval->>'inventory_id', '') is not null then
          v_target_inv_id := (v_approval->>'inventory_id')::uuid;
        end if;
      end if;
    end if;

    if v_target_qty < 0 then
      raise exception 'approved_qty cannot be negative for reservation_item %', v_item.id;
    end if;

    if v_target_inv_id is null and v_target_qty > 0 then
      select si.id into v_target_inv_id
      from public.shop_inventory si
      where si.shop_id = v_res.shop_id
        and si.medicine_id = (
          case
            when v_item.item_status = 'substitute_approved' and v_item.suggested_medicine_id is not null
              then v_item.suggested_medicine_id
            else v_item.requested_medicine_id
          end
        )
        and si.is_archived = false
      limit 1;

      if v_target_inv_id is null then
        raise exception 'No active shop_inventory row found for reservation_item %', v_item.id;
      end if;
    end if;

    v_delta := v_target_qty - v_item.stock_reserved_qty;

    if v_delta > 0 then
      select * into v_inv
      from public.shop_inventory
      where id = v_target_inv_id
        and shop_id = v_res.shop_id;

      if not found then
        raise exception 'Inventory item % not found in shop %', v_target_inv_id, v_res.shop_id;
      end if;

      if v_inv.is_archived then
        raise exception 'Cannot reserve archived inventory item %', v_inv.id;
      end if;

      if not v_inv.is_available then
        raise exception 'Cannot reserve unavailable inventory item %', v_inv.id;
      end if;

      if v_inv.expiry_date is null or v_inv.expiry_date <= current_date then
        raise exception 'Cannot reserve inventory item % with missing or expired expiry_date (%)', v_inv.id, v_inv.expiry_date;
      end if;

      v_atp := v_inv.quantity_on_hand - v_inv.quantity_reserved;
      if v_atp < v_delta then
        raise exception 'Insufficient available stock for inventory % (available %, needed %)', v_inv.id, v_atp, v_delta;
      end if;

      update public.shop_inventory
      set quantity_reserved = quantity_reserved + v_delta
      where id = v_inv.id;

      update public.reservation_items
      set
        inventory_id = v_inv.id,
        approved_qty = v_target_qty,
        stock_reserved_qty = v_item.stock_reserved_qty + v_delta,
        updated_at = now()
      where id = v_item.id;

      insert into public.inventory_movements (
        shop_id, inventory_id, medicine_id,
        previous_qty, new_qty, delta_qty,
        movement_type, actor_id, reservation_id, reason
      ) values (
        v_res.shop_id, v_inv.id, v_inv.medicine_id,
        v_atp, v_atp - v_delta, -v_delta,
        'reservation_hold', auth.uid(), p_reservation_id,
        format('Reserved %s pack(s) for reservation %s', v_delta, p_reservation_id)
      );

      v_items_updated := v_items_updated + 1;
      v_total_reserved_delta := v_total_reserved_delta + v_delta;

    elsif v_delta < 0 and v_item.inventory_id is not null then
      v_release := 0;

      select * into v_inv
      from public.shop_inventory
      where id = v_item.inventory_id
        and shop_id = v_res.shop_id;

      if found then
        v_atp := greatest(0, v_inv.quantity_on_hand - v_inv.quantity_reserved);
        v_release := least(-v_delta, v_inv.quantity_reserved);

        update public.shop_inventory
        set quantity_reserved = greatest(0, quantity_reserved - v_release)
        where id = v_inv.id;

        if v_release > 0 then
          insert into public.inventory_movements (
            shop_id, inventory_id, medicine_id,
            previous_qty, new_qty, delta_qty,
            movement_type, actor_id, reservation_id, reason
          ) values (
            v_res.shop_id, v_inv.id, v_inv.medicine_id,
            v_atp, v_atp + v_release, v_release,
            'reservation_release', auth.uid(), p_reservation_id,
            format('Reduced reservation hold by %s pack(s)', v_release)
          );
        end if;
      end if;

      update public.reservation_items
      set
        approved_qty = v_target_qty,
        stock_reserved_qty = v_target_qty,
        updated_at = now()
      where id = v_item.id;

      v_items_updated := v_items_updated + 1;
      v_total_reserved_delta := v_total_reserved_delta - v_release;

    else
      if v_item.approved_qty <> v_target_qty or v_item.inventory_id is distinct from v_target_inv_id then
        update public.reservation_items
        set
          inventory_id = coalesce(v_target_inv_id, inventory_id),
          approved_qty = v_target_qty,
          updated_at = now()
        where id = v_item.id;
      end if;
    end if;
  end loop;

  if p_target_status is not null and v_res.fulfilment_status <> p_target_status then
    select exists (
      select 1
      from public.reservation_items ri
      where ri.reservation_id = p_reservation_id
        and ri.item_status in ('substitute_approved', 'substitute_suggested')
    ) into v_has_substitutes;

    v_next_order_status := case
      when p_target_status = 'partially_approved' or v_has_substitutes then 'partial_substitute'
      else 'confirmed'
    end;

    update public.reservations
    set
      fulfilment_status = p_target_status,
      order_status = v_next_order_status,
      updated_at = now()
    where id = p_reservation_id;
  end if;

  return jsonb_build_object(
    'reservation_id', p_reservation_id,
    'items_updated', v_items_updated,
    'total_reserved_delta', v_total_reserved_delta
  );
end;
$$;

drop function if exists public.release_reservation_stock(uuid, text);
drop function if exists public.release_reservation_stock(uuid, text, text);

create or replace function public.release_reservation_stock(
  p_reservation_id uuid,
  p_reason text default null,
  p_target_status text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res public.reservations%rowtype;
  v_item public.reservation_items%rowtype;
  v_inv public.shop_inventory%rowtype;
  v_release integer;
  v_prev_atp integer;
  v_items_released integer := 0;
  v_total_released_qty integer := 0;
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_lock_id uuid;
begin
  select * into v_res
  from public.reservations
  where id = p_reservation_id
  for update;

  if not found then
    raise exception 'Reservation % not found', p_reservation_id;
  end if;

  if not (
    v_jwt_role = 'service_role'
    or coalesce(auth.role(), '') = 'service_role'
    or public.is_shop_member(v_res.shop_id, array['owner', 'licensed_pharmacist'])
  ) then
    raise exception 'Unauthorized: caller must be an active owner or licensed_pharmacist of shop %', v_res.shop_id;
  end if;

  if v_res.fulfilment_status = 'fulfilled' then
    raise exception 'Cannot release stock on an already fulfilled reservation';
  end if;

  if v_res.fulfilment_status in ('approved', 'partially_approved', 'preparing', 'ready_for_pickup') then
    if p_target_status is null or p_target_status not in ('cancelled', 'expired') then
      raise exception 'Cannot release stock on active reservation in status % without transitioning to cancelled or expired',
        v_res.fulfilment_status;
    end if;
    if p_target_status = 'cancelled' and coalesce(nullif(trim(p_reason), ''), '') = '' then
      raise exception 'A non-empty p_reason is required when releasing stock via cancellation';
    end if;
  elsif p_target_status is not null and p_target_status not in ('rejected', 'cancelled', 'expired') then
    raise exception 'Invalid release target_status: %', p_target_status;
  end if;

  -- Lock reservation_items and shop_inventory in deterministic sorted ID order
  perform 1
  from public.reservation_items
  where reservation_id = p_reservation_id
  order by id
  for update;

  for v_lock_id in
    select distinct ri.inventory_id
    from public.reservation_items ri
    where ri.reservation_id = p_reservation_id
      and ri.inventory_id is not null
      and ri.stock_reserved_qty > 0
      and ri.stock_deducted = false
    order by ri.inventory_id asc
  loop
    perform 1
    from public.shop_inventory
    where id = v_lock_id
      and shop_id = v_res.shop_id
    for update;
  end loop;

  for v_item in
    select *
    from public.reservation_items
    where reservation_id = p_reservation_id
    order by id
  loop
    if v_item.stock_reserved_qty <= 0 or v_item.stock_deducted then
      continue;
    end if;

    if v_item.inventory_id is not null then
      select * into v_inv
      from public.shop_inventory
      where id = v_item.inventory_id
        and shop_id = v_res.shop_id;

      if found then
        v_prev_atp := greatest(0, v_inv.quantity_on_hand - v_inv.quantity_reserved);
        v_release := least(v_item.stock_reserved_qty, v_inv.quantity_reserved);

        update public.shop_inventory
        set quantity_reserved = greatest(0, quantity_reserved - v_release)
        where id = v_inv.id;

        if v_release > 0 then
          insert into public.inventory_movements (
            shop_id, inventory_id, medicine_id,
            previous_qty, new_qty, delta_qty,
            movement_type, actor_id, reservation_id, reason
          ) values (
            v_res.shop_id, v_inv.id, v_inv.medicine_id,
            v_prev_atp, v_prev_atp + v_release, v_release,
            'reservation_release', auth.uid(), p_reservation_id,
            coalesce(p_reason, format('Released %s reserved pack(s)', v_release))
          );
        end if;

        v_total_released_qty := v_total_released_qty + v_release;
      end if;
    end if;

    update public.reservation_items
    set
      stock_reserved_qty = 0,
      updated_at = now()
    where id = v_item.id;

    v_items_released := v_items_released + 1;
  end loop;

  if p_target_status is not null and v_res.fulfilment_status <> p_target_status then
    update public.reservations
    set
      fulfilment_status = p_target_status,
      order_status = 'declined',
      status_reason = coalesce(nullif(trim(p_reason), ''), status_reason),
      updated_at = now()
    where id = p_reservation_id;
  end if;

  return jsonb_build_object(
    'reservation_id', p_reservation_id,
    'items_released', v_items_released,
    'total_released_qty', v_total_released_qty
  );
end;
$$;

drop function if exists public.fulfill_reservation_stock(uuid);

create or replace function public.fulfill_reservation_stock(
  p_reservation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res public.reservations%rowtype;
  v_item public.reservation_items%rowtype;
  v_inv public.shop_inventory%rowtype;
  v_items_fulfilled integer := 0;
  v_total_deducted_qty integer := 0;
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_lock_id uuid;
begin
  select * into v_res
  from public.reservations
  where id = p_reservation_id
  for update;

  if not found then
    raise exception 'Reservation % not found', p_reservation_id;
  end if;

  if not (
    v_jwt_role = 'service_role'
    or coalesce(auth.role(), '') = 'service_role'
    or public.is_shop_member(v_res.shop_id, array['owner', 'licensed_pharmacist'])
  ) then
    raise exception 'Unauthorized: caller must be an active owner or licensed_pharmacist of shop %', v_res.shop_id;
  end if;

  if v_jwt_role <> 'service_role' and coalesce(auth.role(), '') <> 'service_role' and auth.uid() = v_res.patient_id then
    raise exception 'Unauthorized: pharmacist cannot fulfill their own reservation';
  end if;

  if v_res.fulfilment_status not in ('preparing', 'ready_for_pickup', 'fulfilled') then
    raise exception 'Reservation must be in preparing or ready_for_pickup state before fulfillment (current: %)',
      v_res.fulfilment_status;
  end if;

  -- Lock reservation_items and shop_inventory in deterministic sorted ID order
  perform 1
  from public.reservation_items
  where reservation_id = p_reservation_id
  order by id
  for update;

  for v_lock_id in
    select distinct ri.inventory_id
    from public.reservation_items ri
    where ri.reservation_id = p_reservation_id
      and ri.inventory_id is not null
      and ri.stock_deducted = false
      and ri.approved_qty > 0
    order by ri.inventory_id asc
  loop
    perform 1
    from public.shop_inventory
    where id = v_lock_id
      and shop_id = v_res.shop_id
    for update;
  end loop;

  for v_item in
    select *
    from public.reservation_items
    where reservation_id = p_reservation_id
    order by id
  loop
    if v_item.stock_deducted or v_item.approved_qty <= 0 then
      continue;
    end if;

    if v_item.inventory_id is null then
      raise exception 'Reservation item % has no linked inventory_id for fulfillment', v_item.id;
    end if;

    select * into v_inv
    from public.shop_inventory
    where id = v_item.inventory_id
      and shop_id = v_res.shop_id;

    if not found then
      raise exception 'Inventory item % not found in shop %', v_item.inventory_id, v_res.shop_id;
    end if;

    if v_inv.quantity_on_hand < v_item.approved_qty then
      raise exception 'Insufficient quantity_on_hand (%) to fulfill approved_qty (%) for inventory %',
        v_inv.quantity_on_hand, v_item.approved_qty, v_inv.id;
    end if;

    if v_inv.quantity_reserved < v_item.stock_reserved_qty then
      raise exception 'Inventory quantity_reserved (%) is less than item stock_reserved_qty (%) for inventory %',
        v_inv.quantity_reserved, v_item.stock_reserved_qty, v_inv.id;
    end if;

    if (v_inv.quantity_on_hand - v_item.approved_qty) < (v_inv.quantity_reserved - v_item.stock_reserved_qty) then
      raise exception 'Fulfilling unreserved quantity would violate remaining reserved stock invariant for inventory %', v_inv.id;
    end if;

    update public.shop_inventory
    set
      quantity_on_hand = quantity_on_hand - v_item.approved_qty,
      quantity_reserved = quantity_reserved - v_item.stock_reserved_qty
    where id = v_inv.id;

    update public.reservation_items
    set
      stock_deducted = true,
      stock_reserved_qty = 0,
      updated_at = now()
    where id = v_item.id;

    insert into public.inventory_movements (
      shop_id, inventory_id, medicine_id,
      previous_qty, new_qty, delta_qty,
      movement_type, actor_id, reservation_id, reason
    ) values (
      v_res.shop_id, v_inv.id, v_inv.medicine_id,
      v_inv.quantity_on_hand, v_inv.quantity_on_hand - v_item.approved_qty, -v_item.approved_qty,
      'reservation_fulfill', auth.uid(), p_reservation_id,
      format('Fulfilled %s pack(s) for reservation %s', v_item.approved_qty, p_reservation_id)
    );

    v_items_fulfilled := v_items_fulfilled + 1;
    v_total_deducted_qty := v_total_deducted_qty + v_item.approved_qty;
  end loop;

  if v_res.fulfilment_status <> 'fulfilled' then
    update public.reservations
    set
      fulfilment_status = 'fulfilled',
      order_status = 'picked_up',
      updated_at = now()
    where id = p_reservation_id;
  end if;

  return jsonb_build_object(
    'reservation_id', p_reservation_id,
    'items_fulfilled', v_items_fulfilled,
    'total_deducted_qty', v_total_deducted_qty
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Lock down EXECUTE privileges on SECURITY DEFINER helper & stock RPCs
-- ---------------------------------------------------------------------
revoke all on function public.get_my_shop_id() from public, anon, authenticated;
grant execute on function public.get_my_shop_id() to authenticated, service_role;

revoke all on function public.is_shop_member(uuid, text[]) from public, anon, authenticated;
grant execute on function public.is_shop_member(uuid, text[]) to authenticated, service_role;

revoke all on function public.adjust_shop_inventory(uuid, integer, text, text, uuid) from public, anon, authenticated;
grant execute on function public.adjust_shop_inventory(uuid, integer, text, text, uuid) to authenticated, service_role;

revoke all on function public.reserve_reservation_stock(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.reserve_reservation_stock(uuid, jsonb, text) to authenticated, service_role;

revoke all on function public.release_reservation_stock(uuid, text, text) from public, anon, authenticated;
grant execute on function public.release_reservation_stock(uuid, text, text) to authenticated, service_role;

revoke all on function public.fulfill_reservation_stock(uuid) from public, anon, authenticated;
grant execute on function public.fulfill_reservation_stock(uuid) to authenticated, service_role;
