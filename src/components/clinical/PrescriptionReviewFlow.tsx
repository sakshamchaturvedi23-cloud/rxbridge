"use client";

/**
 * src/components/clinical/PrescriptionReviewFlow.tsx
 *
 * P2 Review & Confirmation Container Component:
 * 1. Unified Entry: Accepts extracted OCR prescription medicines OR direct type-ahead search additions.
 * 2. Enforces "Right Medicine First": Hydrates authoritative catalog metadata (is_nti, is_schedule_h,
 *    mrp, composition_key) before finalizing confirmation on fuzzy suggestions.
 * 3. Fetches same-salt alternatives & Jan Aushadhi generic options upon confirmation.
 * 4. Surfaces clinical safety_flags (NTI, Schedule H, allergies, conditions, interactions).
 * 5. Auto-Learning Hook: Persists OCR corrections to `ocr_aliases` via `recordOcrAlias`.
 * 6. Gated Handoff: Ensures only valid UUID catalog items enter `ConfirmedMedicine[]` for P3 `/api/plans`.
 *
 * Owner: P2 (AI Extraction, Clinical Rules & Data Owner)
 * Branch: p2-ai-data
 */

import React, { useRef, useState, useMemo, useCallback, useEffect } from "react";
import {
  Plus,
  Search,
  ArrowRight,
  ShieldCheck,
  RefreshCw,
  Info,
  AlertTriangle,
} from "lucide-react";
import type { ExtractedMedicineItem, ConfirmedMedicine } from "@/types/contracts";
import type { MedicineSearchItem } from "@/lib/clinical/medicine-search";
import { parsePackSize } from "@/lib/clinical/normalize";
import { recordOcrAlias } from "@/lib/clinical/alias-learning";
import { evaluatePrescriptionSafety } from "@/lib/clinical/safety-check";
import {
  buildConfirmedMedicinesPayload,
  buildHydrationFailurePatch,
  isValidMedicineUuid,
  mergeRowClinicalSafetyFlags,
  mergeSafetyEvaluationIntoRows,
  shouldApplyHydrationResult,
  type ReviewHandoffRowInput,
} from "@/lib/clinical/review-handoff";
import {
  MedicineReviewRow,
  type ReviewRowState,
} from "./MedicineReviewRow";

interface PrescriptionReviewFlowProps {
  initialItems?: ExtractedMedicineItem[];
  onContinueToPlan?: (
    confirmedMedicines: ConfirmedMedicine[],
    excludedCustomRows?: ReviewHandoffRowInput[]
  ) => void;
  className?: string;
}

export function PrescriptionReviewFlow({
  initialItems = [],
  onContinueToPlan,
  className = "",
}: PrescriptionReviewFlowProps) {
  // Convert ExtractedMedicineItem[] into initial ReviewRowState[]
  const [rows, setRows] = useState<ReviewRowState[]>(() => {
    return initialItems.map((item, index) => {
      const { isNti, isScheduleH, safetyFlags } = mergeRowClinicalSafetyFlags(
        item.safety_flags,
        {
          brand_name: item.brand_name || item.raw_text,
          composition_display: item.composition_display,
          composition_key: item.composition_key,
          is_nti: item.is_nti,
          is_schedule_h: item.is_schedule_h,
        }
      );

      const topSuggestion = [...(item.suggestions ?? [])].sort(
        (a, b) => b.similarity - a.similarity
      )[0];
      const selectedSuggestion = topSuggestion && isValidMedicineUuid(topSuggestion.medicine_id)
        ? topSuggestion
        : null;

      return {
        temp_id: item.temp_id || `rx_item_${index}`,
        source: "ocr",
        raw_text: item.raw_text,
        match_status: item.match_status || (selectedSuggestion ? "auto_matched" : "needs_selection"),
        dose: item.dose,
        duration: item.duration,
        suggestions: item.suggestions,

        matched_medicine_id: selectedSuggestion?.medicine_id ?? (isValidMedicineUuid(item.matched_medicine_id)
          ? item.matched_medicine_id
          : null),
        brand_name: selectedSuggestion?.brand_name ?? (item.brand_name || item.raw_text),
        composition_display: selectedSuggestion?.composition_display ?? item.composition_display,
        composition_key: item.composition_key,
        mrp: 0, // Pre-selected catalog matches hydrate immediately without auto-confirming
        is_jan_aushadhi: false,
        is_nti: isNti,
        is_schedule_h: isScheduleH,
        safety_flags: safetyFlags,

        is_custom: false,
        isConfirmed: false, // Right Medicine First: user must verify
        isHydrating: false,
        hydrationError: null,

        alternativesLoading: false,
        alternativesGroup: null,
        selected_alternative_id: null,
        quantity: item.quantity ?? null,
        quantity_unit: (item as { quantity_unit?: string | null }).quantity_unit ?? null,
      };
    });
  });

  // Async race-protection sequence refs
  const hydrationSeqRef = useRef<Record<string, number>>({});
  const safetySeqRef = useRef(0);
  const typeaheadAbortRef = useRef<AbortController | null>(null);
  const autoHydrationStartedRef = useRef(new Set<string>());

  // State for top "+ Add Medicine" type-ahead search
  const [isAddingMedicine, setIsAddingMedicine] = useState(false);
  const [typeaheadQuery, setTypeaheadQuery] = useState("");
  const [typeaheadResults, setTypeaheadResults] = useState<MedicineSearchItem[]>([]);
  const [isSearchingTypeahead, setIsSearchingTypeahead] = useState(false);
  const [typeaheadError, setTypeaheadError] = useState<string | null>(null);
  const [hasSearchedTypeahead, setHasSearchedTypeahead] = useState(false);

  // Evaluate clinical safety across active rows via POST /api/safety (graceful offline/unauth fallback)
  const refreshPrescriptionSafety = useCallback(async (snapshotRows: ReviewRowState[]) => {
    const validRows = snapshotRows.filter((r) => r.brand_name.trim().length > 0);
    if (validRows.length === 0) return;

    const mySeq = ++safetySeqRef.current;
    const safetyInputs = validRows.map((r) => ({
      temp_id: r.temp_id,
      medicine_id: isValidMedicineUuid(r.matched_medicine_id) ? r.matched_medicine_id : null,
      brand_name: r.brand_name,
      composition_display: r.composition_display,
      composition_key: r.composition_key,
      is_nti: r.is_nti,
      is_schedule_h: r.is_schedule_h,
    }));

    try {
      const res = await fetch("/api/safety", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: safetyInputs }),
      });

      if (safetySeqRef.current !== mySeq) return;

      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.items)) {
          setRows((prev) => mergeSafetyEvaluationIntoRows(prev, data.items));
          return;
        }
      }
    } catch {
      // Fall back to deterministic client-side evaluation below
    }

    if (safetySeqRef.current !== mySeq) return;
    const localReport = evaluatePrescriptionSafety(safetyInputs, {});
    setRows((prev) => mergeSafetyEvaluationIntoRows(prev, localReport.items));
  }, []);

  // Hydrate authoritative catalog metadata + alternatives + safety flags before finalizing confirmation
  const hydrateAndConfirmRow = useCallback(async (
    candidateRow: ReviewRowState,
    medicineId: string,
    confirmAfterHydration = true
  ) => {
    const rowId = candidateRow.temp_id;
    const mySeq = (hydrationSeqRef.current[rowId] ?? 0) + 1;
    hydrationSeqRef.current[rowId] = mySeq;

    setRows((prev) =>
      prev.map((r) =>
        r.temp_id === rowId
          ? {
              ...candidateRow,
              isHydrating: true,
              hydrationError: null,
              alternativesLoading: true,
              isConfirmed: false,
            }
          : r
      )
    );

    try {
      const res = await fetch(`/api/medicines/search?medicine_id=${medicineId}`);
      if (!shouldApplyHydrationResult(hydrationSeqRef.current, rowId, mySeq)) {
        return;
      }

      if (!res.ok) {
        const failurePatch = buildHydrationFailurePatch(
          res.status === 404
            ? "Medicine was not found in the catalog. Please search and select again."
            : "Could not verify medicine details from catalog. Please retry."
        );
        setRows((prev) =>
          prev.map((r) => (r.temp_id === rowId ? { ...r, ...failurePatch } : r))
        );
        return;
      }

      const data = await res.json();
      if (!shouldApplyHydrationResult(hydrationSeqRef.current, rowId, mySeq)) {
        return;
      }

      const baseMed: MedicineSearchItem | undefined = data.medicine;
      let nextSnapshot: ReviewRowState[] = [];

      setRows((prev) => {
        nextSnapshot = prev.map((r) => {
          if (r.temp_id !== rowId) return r;
          const mergedBrand = baseMed?.brand_name || r.brand_name;
          const mergedCompDisplay =
            baseMed?.composition_display || r.composition_display;
          const mergedCompKey = baseMed?.composition_key || r.composition_key;
          const { isNti, isScheduleH, safetyFlags } = mergeRowClinicalSafetyFlags(
            r.safety_flags,
            {
              brand_name: mergedBrand,
              composition_display: mergedCompDisplay,
              composition_key: mergedCompKey,
              is_nti: Boolean(baseMed?.is_nti || r.is_nti),
              is_schedule_h: Boolean(baseMed?.is_schedule_h || r.is_schedule_h),
            }
          );

          const parsedPack = parsePackSize(baseMed?.pack_size);
          let computedPackCount = r.pack_count;
          let needsVerification = r.needs_pharmacist_verification ?? false;

          if (r.quantity && r.quantity > 0) {
            if (parsedPack.count && parsedPack.count > 0) {
              computedPackCount = Math.max(1, Math.ceil(r.quantity / parsedPack.count));
              needsVerification = false;
            } else {
              computedPackCount = computedPackCount || 1;
              needsVerification = true;
            }
          } else {
            computedPackCount = 1;
            needsVerification = true;
          }

          return {
            ...r,
            matched_medicine_id: baseMed?.id || medicineId,
            brand_name: mergedBrand,
            composition_display: mergedCompDisplay,
            composition_key: mergedCompKey,
            mrp: baseMed?.mrp ?? r.mrp,
            is_jan_aushadhi: baseMed?.is_jan_aushadhi ?? r.is_jan_aushadhi,
            is_nti: isNti,
            is_schedule_h: isScheduleH,
            safety_flags: safetyFlags,
            selected_alternative_id: isNti ? null : r.selected_alternative_id,
            alternativesGroup: data.groups ?? null,
            alternativesLoading: false,
            isHydrating: false,
            hydrationError: null,
            isConfirmed: confirmAfterHydration,
            pack_count: computedPackCount,
            needs_pharmacist_verification: needsVerification,
          };
        });
        return nextSnapshot;
      });

      if (nextSnapshot.length > 0) {
        void refreshPrescriptionSafety(nextSnapshot);
      }
      return;
    } catch (err) {
      if (!shouldApplyHydrationResult(hydrationSeqRef.current, rowId, mySeq)) {
        return;
      }
      console.warn("Failed to hydrate medicine details:", err);
      const failurePatch = buildHydrationFailurePatch(
        "Network error while verifying medicine details. Please retry."
      );
      setRows((prev) =>
        prev.map((r) => (r.temp_id === rowId ? { ...r, ...failurePatch } : r))
      );
    }
  }, [refreshPrescriptionSafety]);

  useEffect(() => {
    rows.forEach((row) => {
      if (
        !row.isConfirmed &&
        !row.isHydrating &&
        isValidMedicineUuid(row.matched_medicine_id) &&
        !autoHydrationStartedRef.current.has(row.temp_id)
      ) {
        autoHydrationStartedRef.current.add(row.temp_id);
        void hydrateAndConfirmRow(row, row.matched_medicine_id, false);
      }
    });
  }, [rows, hydrateAndConfirmRow]);

  // Row Confirmation Action
  const handleConfirmRow = (confirmedRow: ReviewRowState) => {
    // Auto-learning Hook: If the row was an OCR match that required selection/manual,
    // persist raw_ocr_text -> medicine_id asynchronously without blocking UI
    if (
      confirmedRow.source === "ocr" &&
      confirmedRow.raw_text &&
      isValidMedicineUuid(confirmedRow.matched_medicine_id) &&
      (confirmedRow.match_status === "needs_selection" ||
        confirmedRow.match_status === "manual_required")
    ) {
      recordOcrAlias(confirmedRow.raw_text, confirmedRow.matched_medicine_id);
    }

    // Custom / unlinked entry: confirm locally without catalog alternatives
    if (confirmedRow.is_custom || !isValidMedicineUuid(confirmedRow.matched_medicine_id)) {
      hydrationSeqRef.current[confirmedRow.temp_id] =
        (hydrationSeqRef.current[confirmedRow.temp_id] ?? 0) + 1;
      setRows((prev) =>
        prev.map((r) =>
          r.temp_id === confirmedRow.temp_id
            ? {
                ...confirmedRow,
                matched_medicine_id: null,
                is_custom: true,
                isConfirmed: true,
                isHydrating: false,
                hydrationError: null,
                alternativesLoading: false,
              }
            : r
        )
      );
      return;
    }

    // Hydrate full medicine metadata (is_nti, is_schedule_h, mrp, composition_key) & alternatives
    void hydrateAndConfirmRow(confirmedRow, confirmedRow.matched_medicine_id);
  };

  // Unconfirm row (invalidate any in-flight hydration request)
  const handleUnconfirmRow = (rowId: string) => {
    hydrationSeqRef.current[rowId] = (hydrationSeqRef.current[rowId] ?? 0) + 1;
    setRows((prev) =>
      prev.map((r) =>
        r.temp_id === rowId
          ? {
              ...r,
              isConfirmed: false,
              isHydrating: false,
              hydrationError: null,
              alternativesLoading: false,
              selected_alternative_id: null,
            }
          : r
      )
    );
  };

  // Select alternative (blocked if NTI)
  const handleSelectAlternative = (
    rowId: string,
    alternativeId: string | null
  ) => {
    setRows((prev) =>
      prev.map((r) => {
        if (r.temp_id !== rowId) return r;
        if (r.is_nti) return { ...r, selected_alternative_id: null };
        return {
          ...r,
          selected_alternative_id: alternativeId,
        };
      })
    );
  };

  // Update row details
  const handleUpdateMedicine = (
    rowId: string,
    updated: Partial<ReviewRowState>
  ) => {
    setRows((prev) =>
      prev.map((r) => (r.temp_id === rowId ? { ...r, ...updated } : r))
    );
  };

  // Remove row (invalidate any in-flight hydration request and re-evaluate interactions)
  const handleRemoveRow = (rowId: string) => {
    hydrationSeqRef.current[rowId] = (hydrationSeqRef.current[rowId] ?? 0) + 1;
    let remaining: ReviewRowState[] = [];
    setRows((prev) => {
      remaining = prev.filter((r) => r.temp_id !== rowId);
      return remaining;
    });
    if (remaining.length > 0) {
      void refreshPrescriptionSafety(remaining);
    }
  };

  // Handle type-ahead search for adding medicine directly
  const handleTypeaheadSearch = async (query: string) => {
    setTypeaheadQuery(query);
    setTypeaheadError(null);

    if (typeaheadAbortRef.current) {
      typeaheadAbortRef.current.abort();
      typeaheadAbortRef.current = null;
    }

    if (!query.trim() || query.trim().length < 2) {
      setTypeaheadResults([]);
      setHasSearchedTypeahead(false);
      setIsSearchingTypeahead(false);
      return;
    }

    const controller = new AbortController();
    typeaheadAbortRef.current = controller;
    setIsSearchingTypeahead(true);

    try {
      const res = await fetch(
        `/api/medicines/search?q=${encodeURIComponent(query.trim())}&limit=6`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;

      if (!res.ok) {
        setTypeaheadResults([]);
        setHasSearchedTypeahead(true);
        setTypeaheadError("Catalog search failed. Please try again.");
        return;
      }

      const data = await res.json();
      setTypeaheadResults(data.medicines || []);
      setHasSearchedTypeahead(true);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      console.warn("Direct medicine search error:", err);
      setTypeaheadResults([]);
      setHasSearchedTypeahead(true);
      setTypeaheadError("Unable to reach catalog search. Check your connection.");
    } finally {
      if (!controller.signal.aborted) {
        setIsSearchingTypeahead(false);
      }
    }
  };

  // Add a medicine directly from catalog search
  const handleAddFromSearch = (med: MedicineSearchItem) => {
    const newRowId = `manual_${rows.length + 1}_${med.id}`;
    const { isNti, isScheduleH, safetyFlags } = mergeRowClinicalSafetyFlags([], {
      brand_name: med.brand_name,
      composition_display: med.composition_display,
      composition_key: med.composition_key,
      is_nti: med.is_nti,
      is_schedule_h: med.is_schedule_h,
    });

    const newRow: ReviewRowState = {
      temp_id: newRowId,
      source: "manual_search",
      raw_text: med.brand_name,
      match_status: "exact",
      dose: null,
      duration: null,

      matched_medicine_id: med.id,
      brand_name: med.brand_name,
      composition_display: med.composition_display,
      composition_key: med.composition_key,
      mrp: med.mrp,
      is_jan_aushadhi: med.is_jan_aushadhi,
      is_nti: isNti,
      is_schedule_h: isScheduleH,
      safety_flags: safetyFlags,

      is_custom: false,
      isConfirmed: false,
      isHydrating: true,
      hydrationError: null,

      alternativesLoading: true,
      alternativesGroup: null,
      selected_alternative_id: null,
    };

    setRows((prev) => [...prev, newRow]);
    setIsAddingMedicine(false);
    setTypeaheadQuery("");
    setTypeaheadResults([]);
    setTypeaheadError(null);
    setHasSearchedTypeahead(false);

    void hydrateAndConfirmRow(newRow, med.id);
  };

  // Summary Metrics & Gated Verification Check
  const totalRowsCount = rows.length;
  const confirmedRowsCount = rows.filter((r) => r.isConfirmed && !r.isHydrating).length;
  const allConfirmed = totalRowsCount > 0 && confirmedRowsCount === totalRowsCount;
  const unconfirmedCount = totalRowsCount - confirmedRowsCount;

  const { confirmedMedicines: readyCatalogMedicines, excludedCustomRows } = useMemo(
    () => buildConfirmedMedicinesPayload(rows),
    [rows]
  );

  const canProceedToPlan = allConfirmed && readyCatalogMedicines.length > 0;
  const hasUnpricedCatalogRows = rows.some(
    (row) =>
      isValidMedicineUuid(row.matched_medicine_id) &&
      (row.isHydrating || Number(row.mrp) <= 0)
  );

  // Compute Total MRP and Total Savings
  const { totalOriginalMrp, totalFinalMrp, totalSavings } = useMemo(() => {
    let orig = 0;
    let final = 0;

    for (const r of rows) {
      const packCount = r.pack_count || 1;
      const baseMrp = (Number(r.mrp) || 0) * packCount;
      orig += baseMrp;

      if (!r.is_nti && r.selected_alternative_id && r.alternativesGroup) {
        const allAlts = [
          ...(r.alternativesGroup.janAushadhiOptions || []),
          ...(r.alternativesGroup.lowerPriceAlternatives || []),
        ];
        const alt = allAlts.find((a) => a.id === r.selected_alternative_id);
        if (alt) {
          final += (Number(alt.mrp) || 0) * packCount;
        } else {
          final += baseMrp;
        }
      } else {
        final += baseMrp;
      }
    }

    const savings = Math.max(0, orig - final);
    return {
      totalOriginalMrp: Number(orig.toFixed(2)),
      totalFinalMrp: Number(final.toFixed(2)),
      totalSavings: Number(savings.toFixed(2)),
    };
  }, [rows]);

  // Handle final handoff to downstream P3 /api/plans
  const handleProceed = () => {
    if (!canProceedToPlan) return;
    if (onContinueToPlan) {
      onContinueToPlan(readyCatalogMedicines, excludedCustomRows);
    }
  };

  return (
    <div className={`w-full max-w-4xl mx-auto space-y-6 ${className}`}>
      {/* ----------------- Top Header & Actions ----------------- */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 flex items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-emerald-600" />
            Prescription Review & Medicine Confirmation
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Verify prescribed medicines first, then choose lower-price or Jan Aushadhi generic options.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setIsAddingMedicine((prev) => !prev)}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-50 transition-colors"
        >
          <Plus className="h-4 w-4" /> Add Medicine
        </button>
      </div>

      {/* ----------------- Unified Entry: Direct Type-Ahead Drawer ----------------- */}
      {isAddingMedicine && (
        <div className="rounded-xl border border-sky-300 bg-sky-50/50 p-4 space-y-3 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-sky-950 flex items-center gap-1.5">
              <Search className="h-4 w-4 text-sky-600" /> Add Medicine Directly via Catalog Search
            </span>
            <button
              type="button"
              onClick={() => {
                setIsAddingMedicine(false);
                setTypeaheadResults([]);
              }}
              className="text-xs text-slate-500 hover:text-slate-800"
            >
              Close
            </button>
          </div>

          <div className="relative">
            <input
              type="text"
              value={typeaheadQuery}
              onChange={(e) => handleTypeaheadSearch(e.target.value)}
              placeholder="Search by brand (e.g. Dolo 650, Pan 40) or salt (e.g. Paracetamol)..."
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-4 text-sm placeholder-slate-400 focus:border-sky-500 focus:outline-hidden focus:ring-1 focus:ring-sky-500 shadow-xs"
              autoFocus
            />
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            {isSearchingTypeahead && (
              <RefreshCw className="absolute right-3 top-2.5 h-4 w-4 animate-spin text-slate-400" />
            )}
          </div>

          {typeaheadError && (
            <p className="text-xs text-rose-700 font-medium">{typeaheadError}</p>
          )}

          {!typeaheadError &&
            hasSearchedTypeahead &&
            !isSearchingTypeahead &&
            typeaheadResults.length === 0 && (
              <p className="text-xs text-slate-500 italic">
                No matching medicines found for &ldquo;{typeaheadQuery.trim()}&rdquo;.
              </p>
            )}

          {typeaheadResults.length > 0 && (
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white shadow-sm">
              {typeaheadResults.map((med) => (
                <button
                  key={med.id}
                  type="button"
                  onClick={() => handleAddFromSearch(med)}
                  className="w-full p-3 text-left hover:bg-sky-50/60 flex items-center justify-between transition-colors text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-900 text-sm">
                      {med.brand_name}
                    </div>
                    <div className="text-slate-500 text-xs mt-0.5">
                      {med.composition_display}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="font-bold text-slate-900 text-sm">
                      ₹{med.mrp.toFixed(2)}
                    </span>
                    {med.is_jan_aushadhi && (
                      <span className="block text-[10px] text-teal-600 font-semibold">
                        Jan Aushadhi
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ----------------- Progress Bar: X of Y Confirmed ----------------- */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-700">
            Medicine Verification Progress:
          </span>
          <span
            className={`text-xs font-bold px-2 py-0.5 rounded-full ${
              allConfirmed
                ? "bg-emerald-100 text-emerald-800"
                : "bg-amber-100 text-amber-800"
            }`}
          >
            {confirmedRowsCount} of {totalRowsCount} Confirmed
          </span>
        </div>

        {/* Progress bar line */}
        <div className="w-full sm:w-48 bg-slate-200 h-2 rounded-full overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ${
              allConfirmed ? "bg-emerald-500" : "bg-amber-500"
            }`}
            style={{
              width: `${totalRowsCount > 0 ? (confirmedRowsCount / totalRowsCount) * 100 : 0}%`,
            }}
          />
        </div>
      </div>

      {/* ----------------- List of Medicine Review Cards ----------------- */}
      <div className="space-y-4">
        {rows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center space-y-3 bg-white">
            <Info className="h-8 w-8 text-slate-400 mx-auto" />
            <h3 className="font-semibold text-slate-800">No medicines in review list</h3>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              Scan a prescription or click &ldquo;Add Medicine&rdquo; above to search and compare prices.
            </p>
            <button
              type="button"
              onClick={() => setIsAddingMedicine(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
            >
              <Plus className="h-4 w-4" /> Add Medicine
            </button>
          </div>
        ) : (
          rows.map((row) => (
            <MedicineReviewRow
              key={row.temp_id}
              row={row}
              onConfirmRow={handleConfirmRow}
              onUnconfirmRow={handleUnconfirmRow}
              onSelectAlternative={handleSelectAlternative}
              onUpdateMedicine={handleUpdateMedicine}
              onRemoveRow={handleRemoveRow}
            />
          ))
        )}
      </div>

      {/* ----------------- Gated Handoff Bar ----------------- */}
      {rows.length > 0 && (
        <div className="sticky bottom-4 z-10 rounded-2xl border border-slate-200 bg-white/95 backdrop-blur-md p-4 sm:p-5 shadow-lg space-y-3">
          {excludedCustomRows.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-900 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
              <span>
                {excludedCustomRows.length} unlinked custom medicine(s) will be excluded from automated pharmacy matching until linked to a catalog entry.
              </span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="text-xs text-slate-500">Estimated Total Order Value:</div>
              <div className="flex items-baseline gap-2 mt-0.5">
                <span className="text-2xl font-black text-slate-900">
                  {hasUnpricedCatalogRows
                    ? "Pricing unavailable"
                    : `₹${totalFinalMrp.toFixed(2)}`}
                </span>
                {totalSavings > 0 && (
                  <span className="text-xs font-semibold text-slate-400 line-through">
                    ₹{totalOriginalMrp.toFixed(2)}
                  </span>
                )}
                {totalSavings > 0 && (
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
                    Saving ₹{totalSavings.toFixed(2)}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:items-end gap-1">
              <button
                type="button"
                disabled={!canProceedToPlan}
                onClick={handleProceed}
                className={`inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3 font-semibold text-sm transition-all shadow-md ${
                  canProceedToPlan
                    ? "bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer hover:shadow-lg"
                    : "bg-slate-200 text-slate-400 cursor-not-allowed"
                }`}
              >
                <span>Continue to Pharmacy Plan</span>
                <ArrowRight className="h-4 w-4" />
              </button>

              {!allConfirmed ? (
                <span className="text-[11px] text-amber-700 font-medium">
                  Confirm all {unconfirmedCount} medicine(s) above to continue
                </span>
              ) : readyCatalogMedicines.length === 0 ? (
                <span className="text-[11px] text-amber-700 font-medium">
                  Link at least 1 medicine to the catalog to optimize pharmacy plans
                </span>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
