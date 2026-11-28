-- =====================================================================
-- Migration: 202611290000_hotfix_revoke_rpc_exposure.sql
-- Purpose:
--   Standalone idempotent production hotfix to immediately close default
--   PUBLIC / anon EXECUTE privileges on the 4 SECURITY DEFINER stock RPCs
--   currently deployed in production (from 202611290001).
--
--   Safe to apply:
--   - Directly against production (where 202611290001 signatures exist), AND
--   - In clean migration order on a fresh branch DB (no-op before 001, then
--     202611290003 drops old overloads and reapplies tightened grants).
-- =====================================================================

do $$
begin
  if to_regprocedure('public.adjust_shop_inventory(uuid, integer, text, text, uuid)') is not null then
    revoke all on function public.adjust_shop_inventory(uuid, integer, text, text, uuid) from public, anon;
  end if;

  if to_regprocedure('public.fulfill_reservation_stock(uuid)') is not null then
    revoke all on function public.fulfill_reservation_stock(uuid) from public, anon;
  end if;

  if to_regprocedure('public.release_reservation_stock(uuid, text)') is not null then
    revoke all on function public.release_reservation_stock(uuid, text) from public, anon;
  end if;

  if to_regprocedure('public.reserve_reservation_stock(uuid, jsonb)') is not null then
    revoke all on function public.reserve_reservation_stock(uuid, jsonb) from public, anon;
  end if;
end $$;
