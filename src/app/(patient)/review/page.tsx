"use client";

/**
 * src/app/(patient)/review/page.tsx
 *
 * Dedicated Prescription Review & Medicine Confirmation Page.
 * Wires into Part A medicine search, fuzzy matching, clinical safety flags, and P2->P3 handoff.
 *
 * Owner: P2 (AI Extraction, Clinical Rules & Data Owner)
 * Branch: p2-ai-data
 */

import React, { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { PrescriptionReviewFlow } from "@/components/clinical/PrescriptionReviewFlow";
import {
  buildValidatedPlanRequest,
  isValidMedicineUuid,
  type ReviewHandoffRowInput,
} from "@/lib/clinical/review-handoff";
import { createClient } from "@/lib/supabase/client";
import type {
  ConfirmedMedicine,
  ExtractedMedicineItem,
  ExtractResponse,
} from "@/types/contracts";
import { CLINICAL_DISCLAIMERS } from "@/lib/clinical/safety-check";
import {
  CheckCircle2,
  ArrowLeft,
  FileText,
  MapPin,
  AlertTriangle,
  Loader2,
  AlertCircle,
  UploadCloud,
  Eye,
  Sparkles,
  X,
} from "lucide-react";
import Link from "next/link";
import { useHistoryStatus } from "@/components/shared/history-provider";

const BHOPAL_DEMO_COORDS = {
  lat: 23.2599,
  lng: 77.4126,
  label: "Bhopal City Center (Hamidia Area)",
};

const SAMPLE_DEMO_ITEMS: ExtractedMedicineItem[] = [
  {
    temp_id: "demo_item_1",
    raw_text: "Tab Augmentin 625 Duo",
    matched_medicine_id: "fa842009-26d5-4730-8ee1-c0bc4eea35e4",
    brand_name: "Augmentin 625 Duo Tablet",
    composition_display: "Amoxycillin (500mg) + Clavulanic Acid (125mg)",
    composition_key: "amoxycillin (500mg)|clavulanic acid (125mg)",
    dose: "1 tablet twice daily after meals",
    duration: "5 days",
    confidence: "high",
    is_nti: false,
    is_schedule_h: true,
    allow_alternative: true,
    safety_flags: [
      {
        severity: "amber",
        category: "schedule_h",
        message:
          "Schedule H prescription drug. Valid prescription & pharmacist verification required.",
        disclaimer: CLINICAL_DISCLAIMERS.schedule_h,
      },
    ],
    match_status: "auto_matched",
    suggestions: [
      {
        medicine_id: "fa842009-26d5-4730-8ee1-c0bc4eea35e4",
        brand_name: "Augmentin 625 Duo Tablet",
        composition_display: "Amoxycillin (500mg) + Clavulanic Acid (125mg)",
        similarity: 0.95,
      },
      {
        medicine_id: "aeba45a6-a99f-4a3f-8e48-3e6a154988b8",
        brand_name: "Mox CV 625 Tablet",
        composition_display: "Amoxycillin (500mg) + Clavulanic Acid (125mg)",
        similarity: 0.78,
      },
    ],
  },
  {
    temp_id: "demo_item_2",
    raw_text: "Cap Pan-D (unclear handwriting)",
    matched_medicine_id: null,
    brand_name: "Pan-D Capsule PR",
    composition_display: "Domperidone (30mg) + Pantoprazole (40mg)",
    composition_key: "domperidone (30mg)|pantoprazole (40mg)",
    dose: "1 capsule empty stomach in morning",
    duration: "10 days",
    confidence: "amber",
    is_nti: false,
    is_schedule_h: true,
    allow_alternative: true,
    safety_flags: [
      {
        severity: "amber",
        category: "schedule_h",
        message:
          "Schedule H prescription drug. Valid prescription & pharmacist verification required.",
        disclaimer: CLINICAL_DISCLAIMERS.schedule_h,
      },
    ],
    match_status: "needs_selection",
    suggestions: [
      {
        medicine_id: "2d79e6c0-db44-4d3a-9aec-b0a963b0827e",
        brand_name: "Pan-D Capsule PR",
        composition_display: "Domperidone (30mg) + Pantoprazole (40mg)",
        similarity: 0.86,
      },
      {
        medicine_id: "d42264d4-3cf0-4494-9c17-9c13e20d24ce",
        brand_name: "Pantocid DSR Capsule",
        composition_display: "Domperidone (30mg) + Pantoprazole (40mg)",
        similarity: 0.72,
      },
    ],
  },
  {
    temp_id: "demo_item_3",
    raw_text: "Tab ZEN 200",
    matched_medicine_id: "1171f843-a7f6-4de8-9c6b-364b6ea145f7",
    brand_name: "ZEN 200 Tablet",
    composition_display: "Carbamazepine (200mg)",
    composition_key: "carbamazepine (200mg)",
    dose: "1 tablet at bedtime",
    duration: "30 days",
    confidence: "high",
    is_nti: true,
    is_schedule_h: true,
    allow_alternative: false,
    safety_flags: [
      {
        severity: "amber",
        category: "nti_lock",
        message:
          "Narrow Therapeutic Index medicine (carbamazepine) detected. Brand substitution is clinically locked.",
        disclaimer: CLINICAL_DISCLAIMERS.nti_lock,
      },
      {
        severity: "amber",
        category: "schedule_h",
        message:
          "Schedule H prescription drug. Valid prescription & pharmacist verification required.",
        disclaimer: CLINICAL_DISCLAIMERS.schedule_h,
      },
    ],
    match_status: "auto_matched",
    suggestions: [
      {
        medicine_id: "1171f843-a7f6-4de8-9c6b-364b6ea145f7",
        brand_name: "ZEN 200 Tablet",
        composition_display: "Carbamazepine (200mg)",
        similarity: 0.98,
      },
    ],
  },
];

export default function ReviewPage() {
  const router = useRouter();
  const { historyStatus } = useHistoryStatus();
  const [confirmedPayload, setConfirmedPayload] = useState<ConfirmedMedicine[] | null>(null);
  const [excludedMedicines, setExcludedMedicines] = useState<ReviewHandoffRowInput[]>([]);
  const [isLocating, setIsLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [showLocationFallbackPrompt, setShowLocationFallbackPrompt] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);

  const [extractedPrescription, setExtractedPrescription] = useState<ExtractResponse | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [showDocumentPreview, setShowDocumentPreview] = useState(false);
  const [showDocumentWarnings, setShowDocumentWarnings] = useState(true);
  const [activeItems, setActiveItems] = useState<ExtractedMedicineItem[]>(SAMPLE_DEMO_ITEMS);

  const isMountedRef = useRef(true);
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    isMountedRef.current = true;

    void Promise.resolve().then(() => {
      if (!isMountedRef.current) return;

      try {
        if (typeof window !== "undefined" && window.sessionStorage) {
          const isManualEntry = sessionStorage.getItem("rxbridge_manual_entry") === "1";
          const storedRx = sessionStorage.getItem("rxbridge_extracted_prescription");
          const storedPreview = sessionStorage.getItem("rxbridge_prescription_preview");

          if (isManualEntry) {
            sessionStorage.removeItem("rxbridge_manual_entry");
            setExtractedPrescription(null);
            setActiveItems([]);
          } else if (storedRx) {
            const parsed: ExtractResponse = JSON.parse(storedRx);

            if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
              setExtractedPrescription(parsed);
              setActiveItems(parsed.items);
            }
          }

          if (storedPreview && !isManualEntry) {
            setPreviewUrl(storedPreview);
          }
        }
      } catch (e) {
        console.warn("Failed to read extracted prescription from sessionStorage:", e);
      }
    });

    return () => {
      isMountedRef.current = false;
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  const handleContinueToPlan = (
    medicines: ConfirmedMedicine[],
    excluded?: ReviewHandoffRowInput[]
  ) => {
    setConfirmedPayload(medicines);
    setExcludedMedicines(excluded || []);
    setLocationError(null);
    setShowLocationFallbackPrompt(false);
    setHandoffError(null);
  };

  const proceedWithCoordinates = async (lat: number, lng: number) => {
    if (!confirmedPayload || confirmedPayload.length === 0) {
      setHandoffError("No confirmed medicines to optimize. Please review your medicines.");
      return;
    }

    try {
      const rxId = extractedPrescription?.prescription_id;
      if (isValidMedicineUuid(rxId)) {
        try {
          const supabase = createClient();
          const {
            data: { user },
          } = await supabase.auth.getUser();
          if (user) {
            await supabase
              .from("prescriptions")
              .update({ confirmed_by_patient: true })
              .eq("id", rxId)
              .eq("patient_id", user.id);
          }
        } catch {
          // Non-blocking if unauthenticated or offline
        }
      }

      const planRequest = buildValidatedPlanRequest(
        confirmedPayload,
        lat,
        lng,
        rxId
      );
      if (!planRequest.items || planRequest.items.length === 0) {
        setHandoffError(
          "None of the confirmed medicines could be matched to catalog items with valid UUIDs. Please edit your selection."
        );
        return;
      }

      // Store only sanitized planRequest in sessionStorage (no patient names or sensitive clinical documents)
      if (typeof window !== "undefined" && window.sessionStorage) {
        sessionStorage.setItem("rxbridge_plan_request", JSON.stringify(planRequest));
      }

      router.push("/plans");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to prepare pharmacy plan request.";
      setHandoffError(msg);
    }
  };

  const handleProceedClick = () => {
    if (isLocating || !confirmedPayload || confirmedPayload.length === 0) return;
    setLocationError(null);
    setShowLocationFallbackPrompt(false);
    setHandoffError(null);

    if (typeof window === "undefined" || !navigator.geolocation) {
      setLocationError(
        "Geolocation is not supported by your browser. You can proceed using the Bhopal demo location."
      );
      setShowLocationFallbackPrompt(true);
      return;
    }

    setIsLocating(true);

    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }

    let completed = false;

    timeoutRef.current = setTimeout(() => {
      if (!completed && isMountedRef.current) {
        completed = true;
        setIsLocating(false);
        setLocationError(
          "Location request timed out. Please allow location permissions or proceed using the Bhopal demo location."
        );
        setShowLocationFallbackPrompt(true);
      }
    }, 8000);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (completed || !isMountedRef.current) return;
        completed = true;
        if (timeoutRef.current) clearTimeout(timeoutRef.current);
        setIsLocating(false);
        proceedWithCoordinates(position.coords.latitude, position.coords.longitude);
      },
      (geoErr) => {
        if (completed || !isMountedRef.current) return;
        completed = true;
        if (timeoutRef.current) clearTimeout(timeoutRef.current);
        setIsLocating(false);

        let errorMsg = "Unable to retrieve your current location.";
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          errorMsg =
            "Location access was denied. To find pharmacies near you, please enable location permissions, or choose the Bhopal demo location below.";
        } else if (geoErr.code === geoErr.POSITION_UNAVAILABLE) {
          errorMsg =
            "Location information is currently unavailable from your device. You can choose the Bhopal demo location below.";
        } else if (geoErr.code === geoErr.TIMEOUT) {
          errorMsg =
            "Location request timed out. You can retry or choose the Bhopal demo location below.";
        }

        setLocationError(errorMsg);
        setShowLocationFallbackPrompt(true);
      },
      {
        enableHighAccuracy: true,
        timeout: 8000,
        maximumAge: 60000,
      }
    );
  };

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] py-8 px-4 sm:px-6 lg:px-8 text-[var(--text-primary)]">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Navigation Breadcrumb */}
        <div className="flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Home
          </Link>
          <span className="text-xs text-slate-500 flex items-center gap-1">
            <FileText className="h-3.5 w-3.5" /> Phase 2 Verification Stage
          </span>
        </div>

        {/* Dynamic Patient History Status Notification */}
        {historyStatus === "none" && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                <strong>No Medical History Provided:</strong> Personalised allergy checks, condition safeguards, and contraindication analysis are disabled.
              </span>
            </div>
            <Link
              href="/onboarding"
              className="text-emerald-400 underline ml-2 whitespace-nowrap text-xs font-semibold hover:text-emerald-300"
            >
              Add history
            </Link>
          </div>
        )}
        {historyStatus === "partial" && (
          <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3.5 text-xs text-sky-200 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Sparkles className="h-4 w-4 shrink-0 text-sky-400" />
              <span>
                <strong>Partial Medical History:</strong> Preliminary allergy check active. Confirm unverified chronic conditions with your pharmacist.
              </span>
            </div>
            <Link
              href="/onboarding"
              className="text-sky-300 underline ml-2 whitespace-nowrap text-xs font-semibold hover:text-white"
            >
              Update history
            </Link>
          </div>
        )}
        {historyStatus === "provided" && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>
                <strong>Patient Medical History Active:</strong> Chronic condition safeguards (Diabetes, Hypertension, Thyroid) and Penicillin allergy screen active.
              </span>
            </div>
            <span className="text-[10px] text-emerald-300 font-mono bg-emerald-500/20 px-2 py-0.5 rounded border border-emerald-500/30">
              Verified History
            </span>
          </div>
        )}

        {confirmedPayload ? (
          /* Success / Downstream Handoff Preview */
          <div className="rounded-2xl border border-emerald-200 bg-white p-6 sm:p-8 space-y-6 shadow-sm">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                <CheckCircle2 className="h-7 w-7" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-slate-900">
                  Medicines Confirmed by Patient (Pending Pharmacist Verification)
                </h2>
                <p className="text-sm text-slate-600">
                  {confirmedPayload.length} medicine(s) confirmed by you with valid catalog UUIDs and clinical safety checks. Final prescription verification is performed by the dispensing pharmacist.
                </p>
              </div>
            </div>

            {/* 1. Included in Pharmacy Optimization */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-slate-700 uppercase tracking-wider px-1">
                <span>Included in Pharmacy Optimization ({confirmedPayload.length})</span>
                <span className="text-emerald-700 font-semibold lowercase">automated split-cart routing</span>
              </div>
              <div className="divide-y divide-slate-100 rounded-xl border border-emerald-200 bg-emerald-50/20">
                {confirmedPayload.map((med, idx) => (
                  <div key={med.medicine_id + idx} className="p-4 flex items-center justify-between text-sm">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">{med.brand_name}</span>
                        {med.quantity && (
                          <span className="text-xs font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md">
                            Qty: {med.quantity} {med.quantity_unit || "units"} ({med.pack_count || 1} {med.pack_count === 1 ? "pack" : "packs"})
                          </span>
                        )}
                        {med.selected_alternative_brand_name && (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-emerald-100/70 px-2 py-0.5 rounded-full">
                            Switched to: {med.selected_alternative_brand_name}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        Salt: {med.composition_key} {med.dosage ? `• ${med.dosage}` : ""}
                      </div>
                      {med.needs_pharmacist_verification && (
                        <div className="text-[11px] font-medium text-amber-700 mt-1 flex items-center gap-1">
                          <AlertCircle className="h-3.5 w-3.5" />
                          <span>Pack quantity requires pharmacist verification at pickup</span>
                        </div>
                      )}
                    </div>
                    <div className="text-right">
                      <span className="font-bold text-slate-800">
                        ₹{(((med.selected_alternative_mrp ?? med.mrp) || 0) * (med.pack_count || 1)).toFixed(2)}
                      </span>
                      {med.is_nti && (
                        <span className="block text-[10px] font-bold text-amber-700">
                          NTI Locked
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 2. Excluded Custom Medicines requiring Pharmacist In-Store Verification */}
            {excludedMedicines.length > 0 && (
              <div className="space-y-2 pt-2">
                <div className="flex items-center justify-between text-xs font-bold text-amber-800 uppercase tracking-wider px-1">
                  <span>Requires Pharmacist In-Store Verification ({excludedMedicines.length})</span>
                  <span className="text-amber-700 font-semibold lowercase">unlinked custom medicines</span>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 space-y-3">
                  <p className="text-xs text-amber-800 leading-relaxed">
                    The following custom medicines are not linked to standardized catalog entries. They cannot be automatically priced or split into pharmacy carts, but will be listed for your pharmacist to verify and dispense in-store.
                  </p>
                  <div className="divide-y divide-amber-200/60">
                    {excludedMedicines.map((item, idx) => (
                      <div key={item.temp_id || idx} className="py-2.5 flex items-center justify-between text-xs">
                        <div>
                          <span className="font-semibold text-amber-950">{item.brand_name}</span>
                          <div className="text-amber-700 mt-0.5">
                            {item.dose ? `Dose: ${item.dose}` : "Dose instructions not specified"}
                            {item.quantity ? ` • Qty: ${item.quantity} ${item.quantity_unit || "units"}` : ""}
                          </div>
                        </div>
                        <span className="rounded-md bg-amber-100 border border-amber-200 px-2 py-0.5 font-medium text-amber-800">
                          Manual In-Store Fulfillment
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Location Fallback Prompt if Geolocation was denied, unavailable, or timed out */}
            {showLocationFallbackPrompt && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
                  <div className="text-sm text-amber-900">
                    <p className="font-semibold">Location Access Needed</p>
                    <p className="mt-1 text-xs text-amber-800 leading-relaxed">{locationError}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      proceedWithCoordinates(BHOPAL_DEMO_COORDS.lat, BHOPAL_DEMO_COORDS.lng)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-amber-700 cursor-pointer"
                  >
                    <MapPin className="h-3.5 w-3.5" />
                    Use Bhopal Demo Location (23.2599, 77.4126)
                  </button>
                  <button
                    type="button"
                    onClick={handleProceedClick}
                    disabled={isLocating}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100/60 cursor-pointer disabled:opacity-50"
                  >
                    Retry Location Access
                  </button>
                </div>
              </div>
            )}

            {/* Submission Error Banner */}
            {handoffError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 flex items-start gap-2.5">
                <AlertCircle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
                <div className="text-xs text-rose-800 leading-relaxed">
                  <p className="font-semibold text-rose-900">Unable to Proceed</p>
                  <p className="mt-0.5">{handoffError}</p>
                </div>
              </div>
            )}

            <div className="flex justify-between items-center pt-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmedPayload(null);
                  setLocationError(null);
                  setShowLocationFallbackPrompt(false);
                  setHandoffError(null);
                }}
                disabled={isLocating}
                className="text-xs text-slate-500 hover:text-slate-800 underline cursor-pointer disabled:opacity-50"
              >
                ← Back to Edit Selection
              </button>

              <button
                type="button"
                disabled={isLocating}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white shadow-md hover:bg-emerald-700 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                onClick={handleProceedClick}
              >
                {isLocating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Obtaining Location...
                  </>
                ) : (
                  <>Proceed to Shop Finder (P3 /api/plans) →</>
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Step Progression Bar */}
            <div className="grid grid-cols-3 gap-2 text-center text-xs font-semibold">
              <Link
                href="/upload"
                className="rounded-xl border border-slate-200 bg-white p-2.5 text-slate-600 hover:bg-slate-50 flex items-center justify-center gap-1.5 transition-colors shadow-2xs"
              >
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <span>1. Upload</span>
              </Link>
              <div className="rounded-xl border border-emerald-500 bg-emerald-50 p-2.5 text-emerald-800 flex items-center justify-center gap-1.5 shadow-2xs">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-white text-[10px] font-bold">
                  2
                </span>
                <span>2. Clinical Review</span>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-2.5 text-slate-400 flex items-center justify-center gap-1.5">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-200 text-slate-600 text-[10px] font-bold">
                  3
                </span>
                <span>3. Pharmacy Plans</span>
              </div>
            </div>

            {/* Extracted Prescription Document Header */}
            {extractedPrescription ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-emerald-800 font-bold shrink-0">
                      <FileText className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-bold text-slate-900">
                          {extractedPrescription.patient_name
                            ? `Prescription: ${extractedPrescription.patient_name}`
                            : "Extracted Prescription Document"}
                        </h3>
                        <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                          {extractedPrescription.from_demo_cache
                            ? "Demo Prescription (Simulated)"
                            : "Clinical AI OCR (Unverified)"}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {extractedPrescription.prescriber_name &&
                          `${extractedPrescription.prescriber_name} • `}
                        {extractedPrescription.prescription_date &&
                          `Date: ${extractedPrescription.prescription_date} • `}
                        {activeItems.length}{" "}
                        {activeItems.length === 1 ? "medicine detected" : "medicines detected"}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {previewUrl && (
                      <button
                        type="button"
                        onClick={() => setShowDocumentPreview((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                      >
                        <Eye className="h-3.5 w-3.5 text-slate-500" />
                        {showDocumentPreview ? "Hide Document" : "View Document"}
                      </button>
                    )}
                    <Link
                      href="/upload"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-900 ml-1"
                    >
                      Upload Different Prescription →
                    </Link>
                  </div>
                </div>

                {/* Collapsible Document Preview */}
                {showDocumentPreview && previewUrl && (
                  <div className="rounded-xl border border-slate-200 bg-slate-900 p-2 overflow-hidden flex justify-center max-h-72">
                    <img
                      src={previewUrl}
                      alt="Prescription document preview"
                      className="max-h-68 w-auto object-contain rounded-lg"
                    />
                  </div>
                )}

                {showDocumentWarnings && (
                  <div className="flex items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2">
                    <details className="min-w-0 text-xs text-amber-950">
                      <summary className="cursor-pointer font-semibold">
                        {extractedPrescription.trust_checks.date_valid === false || extractedPrescription.trust_checks.is_duplicate
                          ? "Review document status"
                          : extractedPrescription.trust_checks.date_valid === true
                            ? "Document checks complete"
                            : "Document date unconfirmed"}
                      </summary>
                      <p className="mt-1 text-amber-800">
                        {extractedPrescription.trust_checks.date_valid === false
                          ? "Prescription date may be expired. "
                          : extractedPrescription.trust_checks.date_valid === true
                            ? "Date is within 6 months (OCR check). "
                            : "Prescription date could not be confirmed. "}
                        {extractedPrescription.trust_checks.is_duplicate
                          ? "This may be a duplicate prescription record."
                          : "No duplicate prescription record detected."}
                      </p>
                    </details>
                    <button
                      type="button"
                      onClick={() => setShowDocumentWarnings(false)}
                      aria-label="Dismiss document status"
                      className="shrink-0 rounded p-1 text-amber-800 hover:bg-amber-100"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                )}
              </div>
            ) : (
              /* Sample Demo Notification with Upload CTA */
              <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-4 sm:p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-2xs">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-600 text-white font-bold shrink-0">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-sky-950 block">
                      Sample Prescription Demo Mode
                    </span>
                    <p className="text-xs text-sky-800 mt-0.5">
                      You are currently reviewing sample prescription medicines. You can upload your own prescription image or PDF anytime.
                    </p>
                  </div>
                </div>
                <Link
                  href="/upload"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-emerald-700 shrink-0 transition-colors"
                >
                  <UploadCloud className="h-3.5 w-3.5" /> Upload Prescription
                </Link>
              </div>
            )}

            <PrescriptionReviewFlow
              key={activeItems.map((i) => i.temp_id).join("_")}
              initialItems={activeItems}
              onContinueToPlan={handleContinueToPlan}
            />
          </div>
        )}
      </div>
    </div>
  );
}
