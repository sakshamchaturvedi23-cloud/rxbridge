"use client";

/**
 * src/app/(patient)/upload/page.tsx
 *
 * Dedicated Prescription Upload & OCR Extraction Page.
 * Allows patients to upload prescription images (JPG/PNG) or PDFs,
 * runs clinical OCR extraction, and hands off to /review.
 *
 * Owner: P1 (Patient UI Owner)
 * Branch: feat/rx-mock-2-integration
 */

import React from "react";
import Link from "next/link";
import { ArrowLeft, Sparkles, FileText, CheckCircle2 } from "lucide-react";
import { PrescriptionUploadCard } from "@/components/patient/PrescriptionUploadCard";

export default function UploadPage() {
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
            <FileText className="h-3.5 w-3.5" /> Phase 1 Upload & Extraction
          </span>
        </div>

        {/* Step Progression Bar */}
        <div className="grid grid-cols-3 gap-2 text-center text-xs font-semibold pb-2">
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-emerald-300 flex items-center justify-center gap-1.5 shadow-2xs">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-400 text-[#07130f] text-[10px] font-bold">
              1
            </span>
            <span>Upload & OCR</span>
          </div>
          <div className="rounded-xl border border-white/[0.08] bg-[#11151c] p-2.5 text-slate-400 flex items-center justify-center gap-1.5">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-800 text-slate-300 text-[10px] font-bold">
              2
            </span>
            <span>Clinical Review</span>
          </div>
          <div className="rounded-xl border border-white/[0.08] bg-[#11151c] p-2.5 text-slate-400 flex items-center justify-center gap-1.5">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-800 text-slate-300 text-[10px] font-bold">
              3
            </span>
            <span>Pharmacy Plans</span>
          </div>
        </div>

        {/* Main Upload Card */}
        <PrescriptionUploadCard />
      </div>
    </div>
  );
}
