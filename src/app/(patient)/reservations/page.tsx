"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Loader2,
  AlertTriangle,
  XCircle,
  RefreshCw,
} from "lucide-react";

interface PatientReservationItem {
  id: string;
  requested_medicine_id: string;
  allow_alternative: boolean;
  item_status: string;
  suggested_medicine_id: string | null;
  requested_qty: number;
  approved_qty: number;
  quantity: number | null;
  pack_count: number;
  quantity_unit: string | null;
  needs_pharmacist_verification: boolean;
  final_price: number | null;
  item_note: string | null;
  medicines?: {
    id: string;
    brand_name: string;
    composition_display: string;
    is_nti: boolean;
    is_schedule_h: boolean;
  } | null;
}

interface PatientReservation {
  id: string;
  shop_id: string;
  plan_mode: string;
  verification_status: string;
  order_status: string;
  fulfilment_status: string;
  status_reason: string | null;
  pharmacist_note: string | null;
  estimated_total: number;
  created_at: string | null;
  shops?: {
    id: string;
    name: string;
    address: string;
    shop_type: string;
  } | null;
  reservation_items?: PatientReservationItem[];
}

export default function PatientReservationsPage() {
  const [reservations, setReservations] = useState<PatientReservation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchReservationsList = useCallback(async (): Promise<{
    reservations: PatientReservation[];
    error: string | null;
  }> => {
    try {
      const res = await fetch("/api/reservations", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          reservations: [],
          error:
            res.status === 401
              ? "Please sign in as a patient to view your pharmacy reservations."
              : data.error || "Failed to load reservations.",
        };
      }
      return { reservations: data.reservations ?? [], error: null };
    } catch {
      return { reservations: [], error: "Network error loading reservations." };
    }
  }, []);

  const loadReservations = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await fetchReservationsList();
    setReservations(result.reservations);
    setError(result.error);
    setLoading(false);
  }, [fetchReservationsList]);

  useEffect(() => {
    let active = true;
    void fetchReservationsList().then((result) => {
      if (!active) return;
      setReservations(result.reservations);
      setError(result.error);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [fetchReservationsList]);

  async function handleCancel(reservationId: string) {
    setBusyId(reservationId);
    try {
      const res = await fetch(`/api/reservations/${reservationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "cancel",
          reason: "Cancelled by patient",
        }),
      });
      if (res.ok) {
        await loadReservations();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleSubstituteDecision(
    reservationId: string,
    itemId: string,
    decision: "substitute_approved" | "substitute_rejected"
  ) {
    setBusyId(itemId);
    try {
      const res = await fetch(`/api/reservations/${reservationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "respond_substitute",
          item_decisions: [{ reservation_item_id: itemId, decision }],
        }),
      });
      if (res.ok) {
        await loadReservations();
      }
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] py-8 px-4 sm:px-6 lg:px-8 text-[var(--text-primary)]">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <Link
            href="/plans"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Plans
          </Link>
          <button
            type="button"
            onClick={() => void loadReservations()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#11151c] px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-white/5 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>

        <div className="rounded-2xl border border-white/[0.08] bg-[#11151c] p-6 shadow-sm">
          <h1 className="text-xl font-bold text-white">
            My Pharmacy Reservations
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Each pharmacy stop is tracked independently. Pharmacist prescription verification and stock confirmation happen per shop.
          </p>
        </div>

        {loading ? (
          <div className="rounded-2xl border border-white/[0.08] bg-[#11151c] p-10 text-center">
            <Loader2 className="h-6 w-6 animate-spin text-emerald-400 mx-auto" />
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-xs text-amber-900 flex items-center gap-2.5">
            <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0" />
            <span>{error}</span>
          </div>
        ) : reservations.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
            No reservations submitted yet.{" "}
            <Link href="/upload" className="text-emerald-700 font-semibold underline">
              Upload a prescription
            </Link>{" "}
            to get started.
          </div>
        ) : (
          <div className="space-y-4">
            {reservations.map((res) => {
              const canCancel =
                ["pending", "under_review"].includes(res.fulfilment_status) &&
                res.order_status === "pending";

              return (
                <div
                  key={res.id}
                  className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 text-base">
                          {res.shops?.name || "Pharmacy"}
                        </span>
                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-semibold capitalize text-slate-700">
                          {res.fulfilment_status.replace(/_/g, " ")}
                        </span>
                        <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-[10px] font-semibold capitalize text-sky-800">
                          Rx: {res.verification_status.replace(/_/g, " ")}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {res.shops?.address} • Est. ₹{Number(res.estimated_total).toFixed(2)} • ID{" "}
                        <span className="font-mono">{res.id.slice(0, 8)}</span>
                      </p>
                    </div>

                    {canCancel && (
                      <button
                        type="button"
                        disabled={busyId === res.id}
                        onClick={() => void handleCancel(res.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Cancel
                      </button>
                    )}
                  </div>

                  {(res.status_reason || res.pharmacist_note) && (
                    <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-700">
                      <strong>Pharmacist Note:</strong> {res.pharmacist_note || res.status_reason}
                    </div>
                  )}

                  <div className="divide-y divide-slate-100">
                    {(res.reservation_items ?? []).map((it) => (
                      <div key={it.id} className="py-2.5 flex items-center justify-between text-xs gap-3">
                        <div>
                          <div className="font-semibold text-slate-900 flex items-center gap-2">
                            <span>{it.medicines?.brand_name || it.requested_medicine_id}</span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] capitalize text-slate-700">
                              {it.item_status.replace(/_/g, " ")}
                            </span>
                            {it.needs_pharmacist_verification && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">
                                Verify at pickup
                              </span>
                            )}
                          </div>
                          <div className="text-slate-500 mt-0.5">
                            Packs: {it.pack_count || it.requested_qty}
                            {it.quantity ? ` (${it.quantity} ${it.quantity_unit || "units"})` : ""}
                            {it.approved_qty > 0 ? ` • Approved: ${it.approved_qty}` : ""}
                            {it.item_note ? ` • ${it.item_note}` : ""}
                          </div>
                        </div>

                        {it.item_status === "substitute_suggested" && it.allow_alternative && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={busyId === it.id}
                              onClick={() =>
                                void handleSubstituteDecision(
                                  res.id,
                                  it.id,
                                  "substitute_approved"
                                )
                              }
                              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                            >
                              <CheckCircle2 className="h-3 w-3" /> Accept Sub
                            </button>
                            <button
                              type="button"
                              disabled={busyId === it.id}
                              onClick={() =>
                                void handleSubstituteDecision(
                                  res.id,
                                  it.id,
                                  "substitute_rejected"
                                )
                              }
                              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              <Clock className="h-3 w-3" /> Reject
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
