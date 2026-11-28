-- =====================================================================
-- Migration: 202611290002_security_and_contract_hardening.sql
-- Purpose:
--   1. Ensure reservation_items quantity/pack columns exist idempotently.
--   2. Prevent profile role/assigned_shop_id self-escalation (RLS + trigger).
--   3. Remove profiles fallback from get_my_shop_id() and is_shop_member().
--   4. Tighten RLS WITH CHECK constraints on shops, shop_inventory,
--      prescriptions, reservations, and reservation_items.
--   5. Enforce database-level NTI non-substitution and Schedule H verification
--      triggers on reservations and reservation_items.
--   6. Fix reserve_reservation_stock() to only use suggested_medicine_id
--      when item_status = 'substitute_approved'.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Ensure reservation_items quantity/pack columns exist
-- ---------------------------------------------------------------------
alter table public.reservation_items
  add column if not exists quantity numeric(10,3),
  add column if not exists pack_count integer not null default 1,
  add column if not exists quantity_unit text,
  add column if not exists needs_pharmacist_verification boolean not null default true;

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

-- ---------------------------------------------------------------------
-- 2. Harden get_my_shop_id() & is_shop_member() (no profiles fallback)
-- ---------------------------------------------------------------------
create or replace function public.get_my_shop_id()
returns uuid
language sql
security definer
stable
set search_path = public
as $$
  select pm.shop_id
  from public.pharmacy_members pm
  where pm.user_id = (select auth.uid())
    and pm.is_active = true
  order by
    case pm.member_role
      when 'owner' then 1
      when 'licensed_pharmacist' then 2
      else 3
    end,
    pm.created_at asc
  limit 1;
$$;

create or replace function public.is_shop_member(
  p_shop_id uuid,
  p_roles text[] default array['owner', 'licensed_pharmacist', 'staff']
)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select (
    p_shop_id is not null
    and (select auth.uid()) is not null
    and (
      exists (
        select 1
        from public.pharmacy_members pm
        where pm.shop_id = p_shop_id
          and pm.user_id = (select auth.uid())
          and pm.is_active = true
          and pm.member_role = any(p_roles)
      )
      or (
        'owner' = any(p_roles)
        and exists (
          select 1
          from public.shops s
          where s.id = p_shop_id
            and s.owner_id = (select auth.uid())
        )
      )
    )
  );
$$;

-- ---------------------------------------------------------------------
-- 3. Protect profiles.role & profiles.assigned_shop_id (RLS + Trigger)
-- ---------------------------------------------------------------------
create or replace function public.protect_profiles_sensitive_fields()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
begin
  if auth.uid() is not null and v_jwt_role <> 'service_role' then
    if tg_op = 'INSERT' then
      if new.role <> 'patient' or new.assigned_shop_id is not null then
        raise exception 'Cannot self-assign privileged role or shop membership';
      end if;
    elsif tg_op = 'UPDATE' then
      if new.role is distinct from old.role or new.assigned_shop_id is distinct from old.assigned_shop_id then
        raise exception 'Cannot self-modify role or assigned_shop_id';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_profiles_sensitive_fields on public.profiles;
create trigger trg_protect_profiles_sensitive_fields
  before insert or update on public.profiles
  for each row
  execute function public.protect_profiles_sensitive_fields();

drop policy if exists "profiles_self_insert" on public.profiles;
drop policy if exists "profiles_self_update" on public.profiles;

create policy "profiles_self_insert" on public.profiles
  for insert to authenticated
  with check (
    (select auth.uid()) = id
    and role = 'patient'
    and assigned_shop_id is null
  );

create policy "profiles_self_update" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check (
    (select auth.uid()) = id
    and role = (
      select p.role from public.profiles p where p.id = profiles.id
    )
    and assigned_shop_id is not distinct from (
      select p.assigned_shop_id from public.profiles p where p.id = profiles.id
    )
  );

-- ---------------------------------------------------------------------
-- 4. Clinical Safeguard Triggers (NTI Lock & Schedule H Verification Gate)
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
    if new.item_status in ('substitute_suggested', 'substitute_approved')
       or (new.suggested_medicine_id is not null and new.suggested_medicine_id is distinct from new.requested_medicine_id) then
      raise exception 'NTI medicine cannot be substituted';
    end if;
  end if;

  if tg_op = 'UPDATE' and auth.uid() is not null and v_jwt_role <> 'service_role' then
    if new.requested_medicine_id is distinct from old.requested_medicine_id
       or new.requested_qty is distinct from old.requested_qty
       or new.quantity is distinct from old.quantity
       or new.pack_count is distinct from old.pack_count
       or new.quantity_unit is distinct from old.quantity_unit then
      raise exception 'Cannot mutate prescribed medicine identity or requested quantities';
    end if;

    if coalesce(v_is_nti, false) and new.needs_pharmacist_verification = false then
      raise exception 'NTI items always require pharmacist verification';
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

create or replace function public.guard_reservations_schedule_h_gate()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_has_rx_item boolean := false;
  v_verif_status text := null;
begin
  if new.fulfilment_status in ('approved', 'partially_approved', 'preparing', 'ready_for_pickup', 'fulfilled')
     or new.order_status in ('confirmed', 'partial_substitute', 'picked_up') then

    select exists (
      select 1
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
    ) into v_has_rx_item;

    if v_has_rx_item then
      if new.prescription_id is null then
        raise exception 'Schedule H / NTI items require an attached prescription before approval';
      end if;

      select pv.status into v_verif_status
      from public.prescription_verifications pv
      where pv.prescription_id = new.prescription_id
        and pv.shop_id = new.shop_id
      limit 1;

      if v_verif_status is null or v_verif_status not in ('approved', 'partially_verified') then
        raise exception 'Schedule H / NTI items require verified prescription (current status: %)', coalesce(v_verif_status, 'missing');
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_reservations_schedule_h on public.reservations;
create trigger trg_guard_reservations_schedule_h
  before update on public.reservations
  for each row
  execute function public.guard_reservations_schedule_h_gate();

-- ---------------------------------------------------------------------
-- 5. Tighten RLS Policies (shops, shop_inventory, prescriptions, reservations)
-- ---------------------------------------------------------------------
drop policy if exists "shops_owner_update" on public.shops;
create policy "shops_owner_update" on public.shops
  for update to authenticated
  using (
    public.is_shop_member(id, array['owner'])
    or owner_id = (select auth.uid())
  )
  with check (
    (public.is_shop_member(id, array['owner']) or owner_id = (select auth.uid()))
    and owner_id is not distinct from (
      select s.owner_id from public.shops s where s.id = shops.id
    )
    and verification_status = (
      select s.verification_status from public.shops s where s.id = shops.id
    )
    and verification_note is not distinct from (
      select s.verification_note from public.shops s where s.id = shops.id
    )
    and reliability_score = (
      select s.reliability_score from public.shops s where s.id = shops.id
    )
    and total_requests = (
      select s.total_requests from public.shops s where s.id = shops.id
    )
    and confirmed_requests = (
      select s.confirmed_requests from public.shops s where s.id = shops.id
    )
  );

drop policy if exists "inventory_member_insert" on public.shop_inventory;
drop policy if exists "inventory_member_update" on public.shop_inventory;

create policy "inventory_member_insert" on public.shop_inventory
  for insert to authenticated
  with check (
    public.is_shop_member(shop_id)
    and quantity_reserved = 0
    and stock_source in ('pharmacy_reported', 'simulated')
  );

create policy "inventory_member_update" on public.shop_inventory
  for update to authenticated
  using (public.is_shop_member(shop_id))
  with check (
    public.is_shop_member(shop_id)
    and shop_id = (
      select si.shop_id from public.shop_inventory si where si.id = shop_inventory.id
    )
    and quantity_reserved = (
      select si.quantity_reserved from public.shop_inventory si where si.id = shop_inventory.id
    )
  );

drop policy if exists "rx_pharmacist_read_assigned" on public.prescriptions;
create policy "rx_pharmacist_read_assigned" on public.prescriptions
  for select to authenticated
  using (
    exists (
      select 1 from public.reservations r
      where r.prescription_id = prescriptions.id
        and public.is_shop_member(r.shop_id)
        and r.fulfilment_status not in ('cancelled', 'expired')
    )
    or exists (
      select 1 from public.prescription_verifications pv
      where pv.prescription_id = prescriptions.id
        and public.is_shop_member(pv.shop_id)
        and pv.status <> 'rejected'
        and (
          pv.reservation_id is null
          or exists (
            select 1 from public.reservations r2
            where r2.id = pv.reservation_id
              and r2.fulfilment_status not in ('cancelled', 'expired')
          )
        )
    )
  );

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
    and order_status = 'pending'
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

drop policy if exists "res_pharmacist_update" on public.reservations;
create policy "res_pharmacist_update" on public.reservations
  for update to authenticated
  using (public.is_shop_member(shop_id))
  with check (
    public.is_shop_member(shop_id)
    and patient_id = (
      select r.patient_id from public.reservations r where r.id = reservations.id
    )
    and shop_id = (
      select r.shop_id from public.reservations r where r.id = reservations.id
    )
    and prescription_id is not distinct from (
      select r.prescription_id from public.reservations r where r.id = reservations.id
    )
    and plan_mode = (
      select r.plan_mode from public.reservations r where r.id = reservations.id
    )
    and (
      public.is_shop_member(shop_id, array['owner', 'licensed_pharmacist'])
      or verification_status = (
        select r.verification_status from public.reservations r where r.id = reservations.id
      )
    )
  );

drop policy if exists "res_items_pharmacist_update" on public.reservation_items;
create policy "res_items_pharmacist_update" on public.reservation_items
  for update to authenticated
  using (
    exists (
      select 1 from public.reservations r
      where r.id = reservation_items.reservation_id
        and public.is_shop_member(r.shop_id)
    )
  )
  with check (
    exists (
      select 1 from public.reservations r
      where r.id = reservation_items.reservation_id
        and public.is_shop_member(r.shop_id)
    )
    and reservation_id = (
      select ri.reservation_id from public.reservation_items ri where ri.id = reservation_items.id
    )
    and requested_medicine_id = (
      select ri.requested_medicine_id from public.reservation_items ri where ri.id = reservation_items.id
    )
    and allow_alternative = (
      select ri.allow_alternative from public.reservation_items ri where ri.id = reservation_items.id
    )
    and requested_qty = (
      select ri.requested_qty from public.reservation_items ri where ri.id = reservation_items.id
    )
    and stock_reserved_qty = (
      select ri.stock_reserved_qty from public.reservation_items ri where ri.id = reservation_items.id
    )
    and stock_deducted = (
      select ri.stock_deducted from public.reservation_items ri where ri.id = reservation_items.id
    )
  );

drop policy if exists "res_items_patient_substitute_update" on public.reservation_items;
create policy "res_items_patient_substitute_update" on public.reservation_items
  for update to authenticated
  using (
    exists (
      select 1 from public.reservations r
      where r.id = reservation_items.reservation_id
        and r.patient_id = (select auth.uid())
    )
    and item_status = 'substitute_suggested'
    and allow_alternative = true
  )
  with check (
    exists (
      select 1 from public.reservations r
      where r.id = reservation_items.reservation_id
        and r.patient_id = (select auth.uid())
    )
    and item_status in ('substitute_approved', 'substitute_rejected')
    and reservation_id = (
      select ri.reservation_id from public.reservation_items ri where ri.id = reservation_items.id
    )
    and requested_medicine_id = (
      select ri.requested_medicine_id from public.reservation_items ri where ri.id = reservation_items.id
    )
    and suggested_medicine_id is not distinct from (
      select ri.suggested_medicine_id from public.reservation_items ri where ri.id = reservation_items.id
    )
    and allow_alternative = (
      select ri.allow_alternative from public.reservation_items ri where ri.id = reservation_items.id
    )
    and approved_qty = (
      select ri.approved_qty from public.reservation_items ri where ri.id = reservation_items.id
    )
    and stock_reserved_qty = (
      select ri.stock_reserved_qty from public.reservation_items ri where ri.id = reservation_items.id
    )
    and stock_deducted = (
      select ri.stock_deducted from public.reservation_items ri where ri.id = reservation_items.id
    )
  );

-- ---------------------------------------------------------------------
-- 6. Fix reserve_reservation_stock RPC (only use approved substitutes)
-- ---------------------------------------------------------------------
create or replace function public.reserve_reservation_stock(
  p_reservation_id uuid,
  p_item_approvals jsonb default null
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
begin
  select * into v_res
  from public.reservations
  where id = p_reservation_id
  for update;

  if not found then
    raise exception 'Reservation % not found', p_reservation_id;
  end if;

  if not (
    coalesce(auth.role(), '') = 'service_role'
    or public.is_shop_member(v_res.shop_id)
  ) then
    raise exception 'Unauthorized: caller is not an active member of shop %', v_res.shop_id;
  end if;

  if p_item_approvals is not null and jsonb_typeof(p_item_approvals) <> 'array' then
    raise exception 'p_item_approvals must be a JSON array';
  end if;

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
        and shop_id = v_res.shop_id
      for update;

      if not found then
        raise exception 'Inventory item % not found in shop %', v_target_inv_id, v_res.shop_id;
      end if;

      if v_inv.is_archived then
        raise exception 'Cannot reserve archived inventory item %', v_inv.id;
      end if;

      if not v_inv.is_available then
        raise exception 'Cannot reserve unavailable inventory item %', v_inv.id;
      end if;

      if v_inv.expiry_date is not null and v_inv.expiry_date <= current_date then
        raise exception 'Cannot reserve expired inventory item % (expired %)', v_inv.id, v_inv.expiry_date;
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
        format('Reserved %s unit(s) for reservation %s', v_delta, p_reservation_id)
      );

      v_items_updated := v_items_updated + 1;
      v_total_reserved_delta := v_total_reserved_delta + v_delta;

    elsif v_delta < 0 and v_item.inventory_id is not null then
      v_release := 0;

      select * into v_inv
      from public.shop_inventory
      where id = v_item.inventory_id
        and shop_id = v_res.shop_id
      for update;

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
            format('Reduced reservation hold by %s unit(s)', v_release)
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

  return jsonb_build_object(
    'reservation_id', p_reservation_id,
    'items_updated', v_items_updated,
    'total_reserved_delta', v_total_reserved_delta
  );
end;
$$;
