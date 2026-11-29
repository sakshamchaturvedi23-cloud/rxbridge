"use client";

/**
 * src/app/(patient)/plans/page.tsx
 *
 * Patient-Facing Pharmacy Plans & Route Comparison Page.
 * Displays multi-mode pharmacy optimization results (cheapest, nearest, generic_saver,
 * fewest_stops, best_balanced) computed by P3 /api/plans.
 *
 * Owner: P3 (Shops, Optimizer & Pharmacist Operations Owner)
 * Branch: p3-implementation
 */

import React, {
  useState,
  useEffect,
  useTransition,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type {
  CreateReservationRequest,
  PlanRequest,
  PlanResponse,
  PharmacyPlan,
  PlanMode,
  PlanStop,
  QuotedItem,
} from "@/types/contracts";
import { PharmacyPlanMap } from "@/components/patient/PharmacyPlanMap";
import { buildSingleStopGoogleMapsUrl } from "@/lib/routing/multi-stop-router";
import {
  ArrowLeft,
  TrendingDown,
  MapPin,
  Sparkles,
  Store,
  ShieldCheck,
  AlertTriangle,
  Loader2,
  FileText,
  Building2,
  PackageCheck,
  Navigation,
  RefreshCw,
  ExternalLink,
} from "lucide-react";

const SERVER_SNAPSHOT = "__SERVER__";

function subscribeToSessionStorage() {
  return () => { };
}

function getPlanRequestSnapshot() {
  return sessionStorage.getItem("rxbridge_plan_request");
}

function getServerPlanRequestSnapshot() {
  return SERVER_SNAPSHOT;
}

const CANONICAL_MODES: readonly PlanMode[] = [
  "cheapest",
  "nearest",
  "generic_saver",
  "fewest_stops",
  "best_balanced",
];

interface ModeConfig {
  label: string;
  badge: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const MODE_CONFIG: Record<PlanMode, ModeConfig> = {
  cheapest: {
    label: "Cheapest",
    badge: "Lowest Cost",
    description: "Minimizes total medicine price across local Bhopal pharmacies.",
    icon: TrendingDown,
  },
  nearest: {
    label: "Nearest",
    badge: "Shortest Trip",
    description: "Minimizes direct travel distance from your coordinates.",
    icon: MapPin,
  },
  generic_saver: {
    label: "Generic Saver",
    badge: "Max Savings",
    description: "Maximizes savings by exploring Jan Aushadhi & quality generic substitutes.",
    icon: Sparkles,
  },
  fewest_stops: {
    label: "Fewest Stops",
    badge: "1 Stop",
    description: "Prioritizes fulfilling your entire cart from a single pharmacy.",
    icon: Store,
  },
  best_balanced: {
    label: "Best Balanced",
    badge: "Recommended",
    description: "Optimal balance of low price, short travel distance, and shop reliability.",
    icon: ShieldCheck,
  },
};

export default function PlansPage() {
  const router = useRouter();
  const [, startTransition] = useTransition();

  const storedPlanRequest = useSyncExternalStore(
    subscribeToSessionStorage,
    getPlanRequestSnapshot,
    getServerPlanRequestSnapshot
  );

  const planRequest = useMemo(() => {
    if (!storedPlanRequest || storedPlanRequest === SERVER_SNAPSHOT) {
      return null;
    }

    try {
      const parsed: PlanRequest = JSON.parse(storedPlanRequest);

      if (
        typeof parsed.user_lat !== "number" ||
        typeof parsed.user_lng !== "number" ||
        !Array.isArray(parsed.items) ||
        parsed.items.length === 0
      ) {
        return null;
      }

      return parsed;
    } catch {
      return null;
    }
  }, [storedPlanRequest]);

  const noRequestFound =
    storedPlanRequest !== SERVER_SNAPSHOT && planRequest === null;

  const [planResponse, setPlanResponse] = useState<(PlanResponse & { data_source?: string }) | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeMode, setActiveMode] = useState<PlanMode>("best_balanced");
  const [isReserving, setIsReserving] = useState(false);
  const [reserveResults, setReserveResults] = useState<
    Array<{
      shop_id: string;
      shop_name: string;
      ok: boolean;
      reservation_id?: string;
      error?: string;
      requiresAuth?: boolean;
    }>
  >([]);

  const fetchPlans = useCallback(async (requestPayload: PlanRequest) => {


    try {
      const res = await fetch("/api/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestPayload),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(
          errorData.error || `Plan optimizer returned HTTP error ${res.status}`
        );
      }

      const data: PlanResponse = await res.json();
      setPlanResponse(data);

      if (data.plans && data.plans.length > 0) {
        const hasBalanced = data.plans.some(
          (p) => p.mode === "best_balanced"
        );

        setActiveMode(
          hasBalanced ? "best_balanced" : data.plans[0].mode
        );
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Failed to optimize pharmacy plans. Please try again."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (planRequest) {
      void Promise.resolve().then(() => fetchPlans(planRequest));
    }
  }, [planRequest, fetchPlans]);

  const handleRetry = () => {
    if (planRequest) {
      setIsLoading(true);
      setErrorMessage(null);
      void fetchPlans(planRequest);
    }
  };

  const handleReservePlan = async (plan: PharmacyPlan) => {
    if (!planRequest || isReserving) return;
    setIsReserving(true);
    setReserveResults([]);

    const reqItemByMedId = new Map(
      planRequest.items.map((it) => [it.medicine_id, it])
    );

    const stopResponses = await Promise.all(
      plan.stops.map(async (stop) => {
        const mappedItems: CreateReservationRequest["items"] = [];
        for (const item of stop.items) {
          const origReq = reqItemByMedId.get(item.requested_medicine_id);
          const packs = item.pack_count ?? origReq?.calculated_packs;
          if (
            typeof packs !== "number" ||
            !Number.isInteger(packs) ||
            packs <= 0
          ) {
            return {
              shop_id: stop.shop_id,
              shop_name: stop.shop_name,
              ok: false,
              error: `Invalid calculated pack count for ${item.quoted_brand_name}. Please re-check quantity in Review.`,
            };
          }
          const isNti = Boolean(origReq?.is_nti);
          mappedItems.push({
            requested_medicine_id: item.quoted_medicine_id,
            allow_alternative: isNti
              ? false
              : Boolean(origReq?.allow_alternative ?? !item.is_alternative),
            prescribed_quantity: item.quantity ?? origReq?.prescribed_quantity ?? null,
            quantity_unit: item.quantity_unit ?? origReq?.quantity_unit ?? null,
            calculated_packs: packs,
            needs_pharmacist_verification:
              item.needs_pharmacist_verification ??
              origReq?.needs_pharmacist_verification ??
              true,
          });
        }

        const payload: CreateReservationRequest = {
          shop_id: stop.shop_id,
          prescription_id: planRequest.prescription_id ?? null,
          plan_mode: plan.mode,
          items: mappedItems,
        };

        try {
          const res = await fetch("/api/reservations", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            return {
              shop_id: stop.shop_id,
              shop_name: stop.shop_name,
              ok: false,
              requiresAuth: res.status === 401,
              error: data.error || `Reservation failed (HTTP ${res.status})`,
            };
          }
          return {
            shop_id: stop.shop_id,
            shop_name: stop.shop_name,
            ok: true,
            reservation_id: data.reservation?.id as string | undefined,
          };
        } catch {
          return {
            shop_id: stop.shop_id,
            shop_name: stop.shop_name,
            ok: false,
            error: "Network error submitting reservation.",
          };
        }
      })
    );

    setReserveResults(stopResponses);
    setIsReserving(false);
  };



  // Missing or invalid session request state
  if (noRequestFound) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] py-8 px-4 sm:px-6 lg:px-8 text-[var(--text-primary)]">
        <div className="max-w-2xl mx-auto pt-12 space-y-6">
          <div className="rounded-2xl border border-white/[0.08] bg-[#11151c] p-8 text-center space-y-4 shadow-sm">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-400/10 text-amber-400">
              <AlertTriangle className="h-7 w-7" />
            </div>
            <h2 className="text-xl font-bold text-white">
              No Prescription Plan Found
            </h2>
            <p className="text-sm text-slate-400 max-w-md mx-auto leading-relaxed">
              No confirmed medicines were found in your current session. Please review and
              confirm your prescription medicines first to generate pharmacy plans.
            </p>
            <div className="pt-2">
              <Link
                href="/review"
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-400 px-6 py-2.5 text-sm font-semibold text-[#07130f] shadow-md hover:bg-emerald-300 transition-colors"
              >
                <ArrowLeft className="h-4 w-4" /> Go to Prescription Review
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Active plan for selected mode tab
  const activePlan: PharmacyPlan | undefined = planResponse?.plans.find(
    (p) => p.mode === activeMode
  );

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] py-8 px-4 sm:px-6 lg:px-8 text-[var(--text-primary)]">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Navigation Breadcrumb */}
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              startTransition(() => {
                router.push("/review");
              });
            }}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Review
          </button>
          <span className="text-xs text-slate-500 flex items-center gap-1">
            <FileText className="h-3.5 w-3.5" /> P3 Pharmacy Optimizer
          </span>
        </div>

        {/* Page Header */}
        <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-bold text-slate-900">
                  Pharmacy Fulfillment Plans
                </h1>
                <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                  5 Modes
                </span>
              </div>
              <p className="text-sm text-slate-600 mt-1">
                Optimized combinations across Bhopal pharmacies tailored to your prescription.
              </p>
            </div>

            {planRequest && (
              <div className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-500 bg-slate-100 px-3 py-1.5 rounded-lg shrink-0">
                <Navigation className="h-3.5 w-3.5 text-slate-400" />
                {planRequest.user_lat.toFixed(4)}, {planRequest.user_lng.toFixed(4)}
              </div>
            )}
          </div>

          {/* Stock & Estimate Disclaimer Banner */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-start gap-2.5 text-xs text-slate-600">
            <Building2 className="h-4 w-4 text-slate-500 shrink-0 mt-0.5" />
            <div>
              {planResponse?.data_source === "supabase_live" ? (
                <>
                  <span className="font-semibold text-slate-800">
                    Live Pharmacy Inventory Estimate (Not a Confirmed Reservation):{" "}
                  </span>
                  Prices and availability reflect verified pharmacy records, but stock is not held until you submit a reservation and the pharmacist approves it.
                </>
              ) : (
                <>
                  <span className="font-semibold text-slate-800">
                    Simulated Pharmacy Inventory (Not a Confirmed Reservation):{" "}
                  </span>
                  Inventory availability and archetype pricing discounts are simulated estimates and do not represent a guaranteed stock commitment.
                </>
              )}
            </div>
          </div>
        </div>

        {/* Loading State */}
        {isLoading && (
          <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center shadow-sm space-y-3">
            <Loader2 className="h-8 w-8 animate-spin text-emerald-600 mx-auto" />
            <p className="text-base font-semibold text-slate-800">
              Evaluating Pharmacy Routes...
            </p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              Simulating inventory, archetype pricing, and split-cart routing across Bhopal chemist and Jan Aushadhi shops.
            </p>
          </div>
        )}

        {/* Error State */}
        {!isLoading && errorMessage && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 space-y-4 shadow-sm">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-6 w-6 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-bold text-rose-900">
                  Optimization Request Failed
                </h3>
                <p className="text-sm text-rose-800 mt-1">{errorMessage}</p>
              </div>
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={handleRetry}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-rose-700 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry Optimizer
              </button>
              <button
                type="button"
                onClick={() => router.push("/review")}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-white px-4 py-2 text-xs font-semibold text-rose-900 hover:bg-rose-100/60 cursor-pointer"
              >
                ← Return to Review
              </button>
            </div>
          </div>
        )}

        {/* Successful Plans Display */}
        {!isLoading && planResponse && (
          <div className="space-y-6">
            {/* Mode Selection Tabs */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {CANONICAL_MODES.map((mode) => {
                const config = MODE_CONFIG[mode];
                const IconComponent = config.icon;
                const plan = planResponse.plans.find((p) => p.mode === mode);
                const isSelected = activeMode === mode;
                const isAvailable = Boolean(plan);

                return (
                  <button
                    key={mode}
                    type="button"
                    disabled={!isAvailable}
                    onClick={() => setActiveMode(mode)}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${isSelected
                      ? "border-emerald-500 bg-emerald-50/50 ring-2 ring-emerald-500/20 shadow-sm"
                      : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/50"
                      }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <IconComponent
                        className={`h-4 w-4 ${isSelected ? "text-emerald-700" : "text-slate-500"
                          }`}
                      />
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.2 rounded ${isSelected
                          ? "bg-emerald-200/60 text-emerald-800"
                          : "bg-slate-100 text-slate-600"
                          }`}
                      >
                        {config.badge}
                      </span>
                    </div>

                    <div className="mt-2">
                      <div
                        className={`text-xs font-bold ${isSelected ? "text-emerald-900" : "text-slate-800"
                          }`}
                      >
                        {config.label}
                      </div>

                      {plan ? (
                        <div className="text-[11px] font-semibold text-slate-900 mt-0.5">
                          ₹{plan.final_price.toFixed(2)}
                          {plan.savings > 0 && (
                            <span className="ml-1 text-[10px] font-bold text-emerald-600">
                              (-₹{plan.savings.toFixed(0)})
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          Unavailable
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Active Mode Plan Card */}
            {activePlan ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 space-y-6 shadow-sm">
                {/* Mode Header & Description */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-xl font-bold text-slate-900">
                        {MODE_CONFIG[activePlan.mode].label} Plan
                      </h2>
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                        {activePlan.stops.length === 1 ? "Single Stop" : "2-Stop Split Cart"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      {MODE_CONFIG[activePlan.mode].description}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isReserving}
                      onClick={() => void handleReservePlan(activePlan)}
                      className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      {isReserving ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Submitting {activePlan.stops.length > 1 ? "Independent Reservations..." : "Reservation..."}
                        </>
                      ) : (
                        <>
                          <PackageCheck className="h-3.5 w-3.5" />
                          {activePlan.stops.length > 1
                            ? `Reserve Across ${activePlan.stops.length} Pharmacies`
                            : "Reserve at Pharmacy"}
                        </>
                      )}
                    </button>
                    <Link
                      href="/reservations"
                      className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      My Reservations
                    </Link>
                  </div>
                </div>

                {reserveResults.length > 0 && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs">
                    <div className="font-bold text-slate-800">
                      Reservation Submission Summary (Independent per Pharmacy)
                    </div>
                    {reserveResults.map((r) => (
                      <div
                        key={r.shop_id}
                        className={`flex items-center justify-between rounded-lg border px-3 py-2 ${
                          r.ok
                            ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                            : "border-rose-200 bg-rose-50 text-rose-900"
                        }`}
                      >
                        <div>
                          <span className="font-semibold">{r.shop_name}: </span>
                          {r.ok ? (
                            <span>
                              Submitted (Pending Pharmacist Review) • ID{" "}
                              <span className="font-mono">{r.reservation_id?.slice(0, 8)}</span>
                            </span>
                          ) : (
                            <span>
                              {r.error}
                              {r.requiresAuth ? " — Please sign in as a patient first." : ""}
                            </span>
                          )}
                        </div>
                        {r.ok && (
                          <Link
                            href="/reservations"
                            className="font-semibold underline text-emerald-800 shrink-0 ml-2"
                          >
                            Track Status →
                          </Link>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Key Metrics Banner */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-4">
                  <div>
                    <div className="text-[11px] text-slate-500 uppercase tracking-wider font-medium">
                      Final Cart Price
                    </div>
                    <div className="text-xl font-extrabold text-slate-900 mt-0.5">
                      ₹{activePlan.final_price.toFixed(2)}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-slate-500 uppercase tracking-wider font-medium">
                      Total MRP
                    </div>
                    <div className="text-lg font-semibold text-slate-500 mt-0.5 line-through">
                      ₹{activePlan.total_mrp.toFixed(2)}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-emerald-700 uppercase tracking-wider font-semibold">
                      Total Savings
                    </div>
                    <div className="text-xl font-extrabold text-emerald-600 mt-0.5">
                      ₹{activePlan.savings.toFixed(2)}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-slate-500 uppercase tracking-wider font-medium">
                      Total Route Distance
                    </div>
                    <div className="text-lg font-bold text-slate-800 mt-0.5">
                      {activePlan.total_distance_km.toFixed(1)} km
                    </div>
                  </div>
                </div>

                {/* Interactive Pharmacy Route & Navigation Map */}
                <PharmacyPlanMap
                  plan={activePlan}
                  userLat={planRequest?.user_lat}
                  userLng={planRequest?.user_lng}
                />

                {/* Stops Details */}
                <div className="space-y-4">
                  <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
                    Fulfillment Stops ({activePlan.stops.length})
                  </h3>

                  <div className="space-y-4">
                    {activePlan.stops.map((stop: PlanStop, stopIdx: number) => (
                      <div
                        key={stop.shop_id + stopIdx}
                        className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-xs"
                      >
                        {/* Stop Header */}
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-3">
                          <div className="flex items-start gap-3">
                            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-100 text-emerald-800 font-bold text-xs shrink-0">
                              {stopIdx + 1}
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-slate-900 text-base">
                                  {stop.shop_name}
                                </span>
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${stop.shop_type === "jan_aushadhi"
                                    ? "bg-indigo-100 text-indigo-800"
                                    : "bg-slate-100 text-slate-700"
                                    }`}
                                >
                                  {stop.shop_type === "jan_aushadhi"
                                    ? "Jan Aushadhi Kendra"
                                    : "Chemist"}
                                </span>
                              </div>
                              <p className="text-xs text-slate-500 mt-0.5">
                                {stop.address} • {stop.distance_km.toFixed(1)} km away •{" "}
                                {stop.reliability_score.toFixed(0)}% reliability
                              </p>
                            </div>
                          </div>

                          <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-start gap-2 sm:shrink-0">
                            <div className="text-right">
                              <span className="text-[11px] text-slate-400 block">Stop Subtotal</span>
                              <span className="text-base font-bold text-slate-900">
                                ₹{stop.stop_subtotal.toFixed(2)}
                              </span>
                            </div>
                            <a
                              href={buildSingleStopGoogleMapsUrl(
                                stop,
                                planRequest?.user_lat,
                                planRequest?.user_lng
                              )}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50 hover:border-emerald-300 transition-colors shadow-2xs"
                            >
                              <Navigation className="h-3 w-3 text-emerald-600" />
                              Navigate
                              <ExternalLink className="h-2.5 w-2.5 text-slate-400" />
                            </a>
                          </div>
                        </div>

                        {/* Quoted Items in this Stop */}
                        <div className="divide-y divide-slate-100">
                          {stop.items.map((item: QuotedItem, itemIdx: number) => (
                            <div
                              key={item.quoted_medicine_id + itemIdx}
                              className="py-2.5 flex items-center justify-between text-xs"
                            >
                              <div className="space-y-0.5">
                                <div className="font-semibold text-slate-800 flex items-center gap-2">
                                  <span>{item.quoted_brand_name}</span>
                                  {item.pack_count && item.pack_count > 1 ? (
                                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                                      {item.pack_count} packs {item.quantity ? `(${item.quantity} units)` : ""}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {item.is_alternative && (
                                    <span className="rounded bg-emerald-100 px-1.5 py-0.2 text-[10px] font-semibold text-emerald-800">
                                      Generic Substitute
                                    </span>
                                  )}
                                  {item.is_jan_aushadhi && (
                                    <span className="rounded bg-indigo-100 px-1.5 py-0.2 text-[10px] font-semibold text-indigo-800">
                                      Jan Aushadhi
                                    </span>
                                  )}
                                  <span className="rounded bg-slate-100 px-1.5 py-0.2 text-[10px] text-slate-500">
                                    {item.stock_source === "simulated"
                                      ? "Simulated Stock"
                                      : item.stock_source}
                                  </span>
                                  {item.needs_pharmacist_verification && (
                                    <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[10px] font-medium text-amber-800">
                                      Verify at pickup
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="text-right">
                                <span className="font-bold text-slate-900">
                                  ₹{item.final_price.toFixed(2)}
                                </span>
                                {item.final_price < item.mrp && (
                                  <span className="block text-[10px] text-slate-400 line-through">
                                    MRP ₹{item.mrp.toFixed(2)}
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm space-y-2">
                <PackageCheck className="h-8 w-8 text-slate-400 mx-auto" />
                <h3 className="text-base font-bold text-slate-800">
                  No Complete Plan for {MODE_CONFIG[activeMode].label}
                </h3>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  A complete plan fulfilling all requested prescription items could not be found under this mode&apos;s specific constraints (e.g., single-stop requirement). Try exploring the other modes above.
                </p>
              </div>
            )}

            {/* Unmatched Medicines Alert */}
            {planResponse.unmatched_medicine_ids.length > 0 && (
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5 space-y-3 shadow-xs">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-2 flex-1">
                    <h4 className="text-sm font-bold text-amber-200">
                      Unmatched Medicines ({planResponse.unmatched_medicine_ids.length})
                    </h4>
                    <p className="text-xs text-slate-300 leading-relaxed">
                      The following prescribed medicines could not be fully fulfilled within the 2-stop limit across available Bhopal pharmacies:
                    </p>
                    <div className="space-y-2 pt-1">
                      {planResponse.unmatched_medicine_ids.map((id) => {
                        const reqItem = planRequest?.items.find((it) => it.medicine_id === id);
                        const displayName = reqItem?.brand_name || reqItem?.composition_key || id;
                        const saltDisplay = reqItem?.composition_key ? `Salt: ${reqItem.composition_key}` : null;
                        const isNti = Boolean(reqItem?.is_nti);
                        const reason = isNti
                          ? "Narrow Therapeutic Index (NTI) drug — exact prescribed brand required by law, but out of stock across nearby verified pharmacies."
                          : "Out of stock across nearby verified pharmacies in Bhopal within 2 stops.";

                        return (
                          <div
                            key={id}
                            className="rounded-xl border border-white/[0.08] bg-[#11151c] p-3.5 text-xs space-y-1.5"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-white capitalize">{displayName}</span>
                              <span className="rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 px-2 py-0.5 text-[10px] font-medium">
                                {isNti ? "NTI Clinical Lock" : "Stock Unavailable"}
                              </span>
                            </div>
                            {saltDisplay && (
                              <p className="text-[11px] text-slate-400 font-mono">{saltDisplay}</p>
                            )}
                            <p className="text-[11px] text-amber-300/90 leading-relaxed">{reason}</p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Bottom Actions */}
            <div className="flex justify-between items-center pt-2">
              <button
                type="button"
                onClick={() => router.push("/review")}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 shadow-xs cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back to Prescription Review
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
