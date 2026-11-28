-- =====================================================================
-- Verification Script: supabase/tests/hardening.sql
-- Purpose: Static/staging pg_catalog + transactional rollback assertions
--          for migrations 202611290000..202611290003.
-- NOTE: Do NOT execute against production. Run only inside an isolated
--       staging/disposable Postgres instance wrapped in BEGIN ... ROLLBACK.
-- =====================================================================

begin;

-- 1. Verify old overload signatures do NOT exist
do $$
begin
  if to_regprocedure('public.reserve_reservation_stock(uuid, jsonb)') is not null then
    raise exception 'FAIL: Legacy 2-arg overload reserve_reservation_stock(uuid, jsonb) still exists';
  end if;

  if to_regprocedure('public.release_reservation_stock(uuid, text)') is not null then
    raise exception 'FAIL: Legacy 2-arg overload release_reservation_stock(uuid, text) still exists';
  end if;

  if to_regprocedure('public.reserve_reservation_stock(uuid, jsonb, text)') is null then
    raise exception 'FAIL: Expected reserve_reservation_stock(uuid, jsonb, text) missing';
  end if;

  if to_regprocedure('public.release_reservation_stock(uuid, text, text)') is null then
    raise exception 'FAIL: Expected release_reservation_stock(uuid, text, text) missing';
  end if;

  if to_regprocedure('public.fulfill_reservation_stock(uuid)') is null then
    raise exception 'FAIL: Expected fulfill_reservation_stock(uuid) missing';
  end if;

  if to_regprocedure('public.adjust_shop_inventory(uuid, integer, text, text, uuid)') is null then
    raise exception 'FAIL: Expected adjust_shop_inventory(uuid, integer, text, text, uuid) missing';
  end if;
end $$;

-- 2. Verify SECURITY DEFINER functions pin search_path = public & revoke PUBLIC/anon EXECUTE
do $$
declare
  v_fn regprocedure;
  v_fns regprocedure[] := array[
    'public.get_my_shop_id()'::regprocedure,
    'public.is_shop_member(uuid, text[])'::regprocedure,
    'public.adjust_shop_inventory(uuid, integer, text, text, uuid)'::regprocedure,
    'public.reserve_reservation_stock(uuid, jsonb, text)'::regprocedure,
    'public.release_reservation_stock(uuid, text, text)'::regprocedure,
    'public.fulfill_reservation_stock(uuid)'::regprocedure
  ];
  v_proconfig text[];
begin
  foreach v_fn in array v_fns loop
    if has_function_privilege('anon', v_fn, 'execute') then
      raise exception 'FAIL: anon must not have EXECUTE privilege on %', v_fn;
    end if;

    if not has_function_privilege('authenticated', v_fn, 'execute') then
      raise exception 'FAIL: authenticated missing expected EXECUTE privilege on %', v_fn;
    end if;

    select p.proconfig into v_proconfig
    from pg_proc p
    where p.oid = v_fn;

    if v_proconfig is null or not ('search_path=public' = any(v_proconfig)) then
      raise exception 'FAIL: Function % is missing pinned SET search_path = public', v_fn;
    end if;
  end loop;
end $$;

-- 3. Verify blanket CHECK was replaced by scoped trg_guard_shop_inventory_expiry
do $$
begin
  if exists (
    select 1
    from pg_constraint
    where conrelid = 'public.shop_inventory'::regclass
      and conname = 'chk_shop_inventory_expiry_date_required'
  ) then
    raise exception 'FAIL: Blanket chk_shop_inventory_expiry_date_required constraint should have been dropped';
  end if;

  if not exists (
    select 1
    from pg_trigger t
    where t.tgrelid = 'public.shop_inventory'::regclass
      and t.tgname = 'trg_guard_shop_inventory_expiry'
      and not t.tgisinternal
  ) then
    raise exception 'FAIL: trg_guard_shop_inventory_expiry trigger missing on public.shop_inventory';
  end if;
end $$;

-- 4. Transactional behavioral checks with synthetic users/fixtures (rolled back at end)
do $$
declare
  v_patient_id uuid := gen_random_uuid();
  v_pharmacist_id uuid := gen_random_uuid();
  v_staff_id uuid := gen_random_uuid();
  v_shop_id uuid := gen_random_uuid();
  v_med_rx_id uuid := gen_random_uuid();
  v_med_otc_id uuid := gen_random_uuid();
  v_med_legacy_id uuid := gen_random_uuid();
  v_med_expired_id uuid := gen_random_uuid();
  v_inv_null_exp_id uuid := gen_random_uuid();
  v_inv_expired_id uuid := gen_random_uuid();
  v_inv_rx_id uuid := gen_random_uuid();
  v_rx_id uuid := gen_random_uuid();
  v_res_id uuid := gen_random_uuid();
  v_res_item_id uuid := gen_random_uuid();
  v_res_cancel_id uuid := gen_random_uuid();
  v_res_cancel_item_id uuid := gen_random_uuid();
  v_res_fulfill_id uuid := gen_random_uuid();
  v_res_fulfill_item_id uuid := gen_random_uuid();
  v_qty_reserved_after_cancel integer;
  v_qty_reserved_after_fulfill integer;
  v_qty_on_hand_after_fulfill integer;
  v_caught boolean;
begin
  -- Seed minimal auth.users + profiles + shop + members + medicines
  insert into auth.users (id, email) values
    (v_patient_id, 'test-patient-' || v_patient_id || '@example.com'),
    (v_pharmacist_id, 'test-pharm-' || v_pharmacist_id || '@example.com'),
    (v_staff_id, 'test-staff-' || v_staff_id || '@example.com');

  insert into public.profiles (id, role) values
    (v_patient_id, 'patient'),
    (v_pharmacist_id, 'pharmacist'),
    (v_staff_id, 'pharmacist')
  on conflict (id) do nothing;

  insert into public.shops (id, name, shop_type, verification_status)
  values (v_shop_id, 'Test Hardening Pharmacy', 'chemist', 'verified');

  insert into public.pharmacy_members (shop_id, user_id, member_role, is_active) values
    (v_shop_id, v_pharmacist_id, 'licensed_pharmacist', true),
    (v_shop_id, v_staff_id, 'staff', true);

  insert into public.medicines (
    id, brand_name, composition_display, composition_key, mrp, is_schedule_h, is_nti
  ) values
    (v_med_rx_id, 'Augmentin 625', 'Amoxicillin 500mg + Clavulanic Acid 125mg', 'amoxicillin_500_clavulanic_125', 220, true, false),
    (v_med_otc_id, 'Dolo 650', 'Paracetamol 650mg', 'paracetamol_650', 35, false, false),
    (v_med_legacy_id, 'Crocin Legacy', 'Paracetamol 500mg', 'paracetamol_500', 25, false, false),
    (v_med_expired_id, 'Pan Expired', 'Pantoprazole 40mg', 'pantoprazole_40', 110, false, false);

  -- Check 4A: New INSERT with NULL expiry_date must be blocked by trg_guard_shop_inventory_expiry
  v_caught := false;
  begin
    insert into public.shop_inventory (
      id, shop_id, medicine_id, quantity_on_hand, quantity_reserved, expiry_date, is_available, is_archived
    ) values (
      gen_random_uuid(), v_shop_id, v_med_otc_id, 10, 0, null, true, false
    );
  exception when raise_exception then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: New INSERT with NULL expiry_date was permitted';
  end if;

  -- Simulate pre-existing legacy rows (created prior to migration 003)
  alter table public.shop_inventory disable trigger trg_guard_shop_inventory_expiry;
  insert into public.shop_inventory (
    id, shop_id, medicine_id, quantity_on_hand, quantity_reserved, expiry_date, is_available, is_archived
  ) values
    -- Legacy NULL-expiry row with 2 packs already reserved across 2 approved reservations (5 on hand, 2 reserved)
    (v_inv_null_exp_id, v_shop_id, v_med_legacy_id, 5, 2, null, false, false),
    -- Legacy expired row with 1 pack reserved
    (v_inv_expired_id, v_shop_id, v_med_expired_id, 4, 1, current_date - interval '1 day', false, false),
    -- Valid active Schedule H inventory
    (v_inv_rx_id, v_shop_id, v_med_rx_id, 20, 0, current_date + interval '180 days', true, false);
  alter table public.shop_inventory enable trigger trg_guard_shop_inventory_expiry;

  if exists (
    select 1 from public.shop_inventory where id in (v_inv_null_exp_id, v_inv_expired_id) and in_stock = true
  ) then
    raise exception 'FAIL: NULL or expired expiry_date row was marked in_stock = true by trigger';
  end if;

  -- Check 4B: Legacy NULL-expiry/expired rows cannot be made available or increased,
  -- but downward write-offs and archiving remain allowed.
  v_caught := false;
  begin
    update public.shop_inventory set is_available = true where id = v_inv_null_exp_id;
  exception when raise_exception then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: Legacy NULL-expiry row was allowed to become is_available = true';
  end if;

  v_caught := false;
  begin
    update public.shop_inventory set quantity_on_hand = quantity_on_hand + 1 where id = v_inv_expired_id;
  exception when raise_exception then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: Expired row allowed upward quantity_on_hand mutation';
  end if;

  insert into public.prescriptions (id, patient_id, image_url, confirmed_by_patient)
  values (v_rx_id, v_patient_id, 'prescriptions/test.jpg', true);

  -- Check A: Self-approval on prescription_verifications must fail when acting as patient
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', v_patient_id::text, true);
  v_caught := false;
  begin
    insert into public.prescription_verifications (
      prescription_id, shop_id, status, verified_by, item_decisions
    ) values (
      v_rx_id, v_shop_id, 'approved', v_patient_id, '[]'::jsonb
    );
  exception when others then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: Self-approval on prescription_verifications was allowed';
  end if;

  -- Check B: partially_verified missing item_decisions must block reservation approval
  perform set_config('request.jwt.claim.role', 'service_role', true);
  insert into public.prescription_verifications (
    prescription_id, shop_id, status, verified_by, item_decisions
  ) values (
    v_rx_id, v_shop_id, 'partially_verified', v_pharmacist_id, '[]'::jsonb
  );

  insert into public.reservations (
    id, patient_id, shop_id, prescription_id, plan_mode, fulfilment_status, order_status
  ) values (
    v_res_id, v_patient_id, v_shop_id, v_rx_id, 'cheapest', 'pending', 'pending'
  );

  insert into public.reservation_items (
    id, reservation_id, requested_medicine_id, inventory_id, requested_qty, approved_qty, pack_count, needs_pharmacist_verification
  ) values (
    v_res_item_id, v_res_id, v_med_rx_id, v_inv_rx_id, 1, 1, 1, true
  );

  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', v_pharmacist_id::text, true);
  v_caught := false;
  begin
    update public.reservations
    set fulfilment_status = 'approved', order_status = 'confirmed'
    where id = v_res_id;
  exception when others then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: partially_verified with unapproved Schedule H item allowed reservation approval';
  end if;

  -- Check C: NEW reserve (v_delta > 0) and upward adjust (p_delta > 0) must fail on NULL and expired expiry_date
  v_caught := false;
  begin
    perform public.reserve_reservation_stock(
      v_res_id,
      jsonb_build_array(jsonb_build_object(
        'reservation_item_id', v_res_item_id,
        'approved_qty', 1,
        'inventory_id', v_inv_null_exp_id
      )),
      'approved'
    );
  exception when raise_exception then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: reserve_reservation_stock (v_delta > 0) permitted NULL expiry_date inventory';
  end if;

  v_caught := false;
  begin
    perform public.adjust_shop_inventory(v_inv_null_exp_id, 5, 'restock', 'NULL expiry restock attempt');
  exception when raise_exception then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: adjust_shop_inventory (+delta) permitted NULL expiry_date inventory';
  end if;

  v_caught := false;
  begin
    perform public.adjust_shop_inventory(v_inv_expired_id, 5, 'restock', 'Expired restock attempt');
  exception when raise_exception then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: adjust_shop_inventory (+delta) permitted expired inventory';
  end if;

  -- Check D: staff cannot adjust inventory or release stock
  perform set_config('request.jwt.claim.sub', v_staff_id::text, true);
  v_caught := false;
  begin
    perform public.adjust_shop_inventory(v_inv_rx_id, 5, 'restock', 'Unauthorized staff test');
  exception when others then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: staff role was allowed to call adjust_shop_inventory';
  end if;

  -- Check E: Patient cancel ('pending' -> 'cancelled' with order_status = 'declined') succeeds under trigger,
  -- terminal reservation cannot revert, and metadata update succeeds.
  perform set_config('request.jwt.claim.sub', v_patient_id::text, true);
  update public.reservations
  set fulfilment_status = 'cancelled', order_status = 'declined', status_reason = 'Changed mind'
  where id = v_res_id;

  v_caught := false;
  begin
    update public.reservations
    set fulfilment_status = 'pending', order_status = 'pending'
    where id = v_res_id;
  exception when others then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: Terminal reservation status reverted out of cancelled';
  end if;

  perform set_config('request.jwt.claim.sub', v_pharmacist_id::text, true);
  update public.reservations
  set pharmacist_note = 'Post-cancel audit note only'
  where id = v_res_id;

  -- Check F: Legacy NULL-expiry sequence with quantity_reserved > 0 (approved reservations):
  --   v_inv_null_exp_id starts with quantity_on_hand = 5, quantity_reserved = 2.
  --   1) Cancelling approved reservation 1 (1 pack) succeeds and leaves quantity_reserved = 1.
  --   2) Fulfilling preparing reservation 2 (1 pack) succeeds and leaves quantity_on_hand = 4, quantity_reserved = 0.
  --   3) Downward write-off and archival succeed on legacy NULL/expired rows.
  perform set_config('request.jwt.claim.role', 'service_role', true);
  insert into public.reservations (
    id, patient_id, shop_id, plan_mode, fulfilment_status, order_status
  ) values
    (v_res_cancel_id, v_patient_id, v_shop_id, 'cheapest', 'approved', 'confirmed'),
    (v_res_fulfill_id, v_patient_id, v_shop_id, 'cheapest', 'preparing', 'confirmed');

  insert into public.reservation_items (
    id, reservation_id, requested_medicine_id, inventory_id, requested_qty, approved_qty, stock_reserved_qty, stock_deducted, needs_pharmacist_verification
  ) values
    (v_res_cancel_item_id, v_res_cancel_id, v_med_legacy_id, v_inv_null_exp_id, 1, 1, 1, false, false),
    (v_res_fulfill_item_id, v_res_fulfill_id, v_med_legacy_id, v_inv_null_exp_id, 1, 1, 1, false, false);

  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', v_pharmacist_id::text, true);

  -- Confirm raw update bypassing release_reservation_stock is blocked by trigger while stock_reserved_qty > 0
  v_caught := false;
  begin
    update public.reservations
    set fulfilment_status = 'cancelled', order_status = 'declined', status_reason = 'Bypass release'
    where id = v_res_cancel_id;
  exception when raise_exception then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'FAIL: Transition to cancelled succeeded while reserved stock remained unreleased';
  end if;

  -- 1) release_reservation_stock succeeds cleanly on NULL-expiry row
  perform public.release_reservation_stock(v_res_cancel_id, 'Cancel legacy hold cleanly', 'cancelled');

  select quantity_reserved into v_qty_reserved_after_cancel
  from public.shop_inventory where id = v_inv_null_exp_id;

  if v_qty_reserved_after_cancel <> 1 then
    raise exception 'FAIL: Expected quantity_reserved = 1 after release, got %', v_qty_reserved_after_cancel;
  end if;

  -- 2) fulfill_reservation_stock succeeds cleanly on NULL-expiry row
  perform public.fulfill_reservation_stock(v_res_fulfill_id);

  select quantity_on_hand, quantity_reserved
  into v_qty_on_hand_after_fulfill, v_qty_reserved_after_fulfill
  from public.shop_inventory where id = v_inv_null_exp_id;

  if v_qty_on_hand_after_fulfill <> 4 or v_qty_reserved_after_fulfill <> 0 then
    raise exception 'FAIL: Expected (on_hand=4, reserved=0) after fulfill, got (%, %)',
      v_qty_on_hand_after_fulfill, v_qty_reserved_after_fulfill;
  end if;

  -- 3) Downward writeoff (-1) and archival succeed cleanly on legacy NULL-expiry row
  perform public.adjust_shop_inventory(v_inv_null_exp_id, -1, 'expired_writeoff', 'Retire legacy stock');
  update public.shop_inventory
  set is_archived = true, is_available = false
  where id = v_inv_null_exp_id;
end $$;

rollback;
