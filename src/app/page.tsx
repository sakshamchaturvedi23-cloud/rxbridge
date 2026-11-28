import React from "react";
import Link from "next/link";
import {
  UploadCloud,
  FileText,
  Sparkles,
  ShieldCheck,
  MapPin,
  TrendingDown,
  ArrowRight,
  Store,
  CheckCircle2,
  Lock,
} from "lucide-react";

export default function Home() {
  return (
    <div className="min-h-screen bg-slate-50/70 font-sans text-slate-900 flex flex-col justify-between">
      {/* Top Navbar */}
      <header className="border-b border-slate-200/80 bg-white/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white font-black shadow-xs">
              Rx
            </div>
            <div>
              <span className="text-base font-extrabold tracking-tight text-slate-900">
                RxBridge
              </span>
              <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.2 text-[10px] font-bold text-emerald-800">
                Patient Portal
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href="/review"
              className="text-xs font-semibold text-slate-600 hover:text-slate-900 transition-colors"
            >
              Demo Review
            </Link>
            <Link
              href="/upload"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-emerald-700 transition-all"
            >
              <UploadCloud className="h-3.5 w-3.5" />
              Upload Prescription
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-16 space-y-12 flex-1">
        <div className="text-center space-y-4 max-w-2xl mx-auto">
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3.5 py-1 text-xs font-semibold text-emerald-800 shadow-2xs">
            <Sparkles className="h-3.5 w-3.5" />
            Clinical AI OCR • Jan Aushadhi Savings • Multi-Stop Routing
          </div>

          <h1 className="text-3xl sm:text-5xl font-black tracking-tight text-slate-950 leading-tight">
            Smart Prescription Review & Local Pharmacy Route Optimizer
          </h1>

          <p className="text-sm sm:text-base text-slate-600 leading-relaxed max-w-xl mx-auto">
            Upload your prescription photo or PDF. We verify your medicines, find same-salt
            Jan Aushadhi generic savings, and generate optimized multi-stop Google Maps routes
            across local Bhopal pharmacies.
          </p>

          {/* Primary Action Buttons */}
          <div className="pt-4 flex flex-col sm:flex-row items-center justify-center gap-3">
            <Link
              href="/upload"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-3.5 text-sm font-bold text-white shadow-md hover:bg-emerald-700 transition-all cursor-pointer"
            >
              <UploadCloud className="h-4 w-4" />
              Upload Prescription (JPG, PNG, PDF)
              <ArrowRight className="h-4 w-4" />
            </Link>

            <Link
              href="/review"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-3.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 shadow-2xs transition-all cursor-pointer"
            >
              <FileText className="h-4 w-4 text-slate-500" />
              Test with Sample Prescription
            </Link>
          </div>
        </div>

        {/* 3-Step Journey Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 pt-4">
          {/* Card 1 */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-100 text-emerald-800 font-black text-sm">
              1
            </div>
            <h2 className="text-base font-bold text-slate-900">
              1. Document OCR & Clinical Verification
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Upload prescription images or PDFs. Our clinical OCR extracts medicine names,
              strengths, and dosages, matching against our authoritative 1,000+ Indian medicine catalog.
            </p>
            <div className="pt-2 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Magic byte & security inspection
            </div>
          </div>

          {/* Card 2 */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-100 text-indigo-800 font-black text-sm">
              2
            </div>
            <h2 className="text-base font-bold text-slate-900">
              2. Right Medicine First & Generic Savings
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Review and confirm every drug before alternatives are unlocked. High-risk NTI drugs
              (epilepsy, thyroid) are clinically locked to prevent unconsented substitution.
            </p>
            <div className="pt-2 flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700">
              <Lock className="h-3.5 w-3.5" />
              Strict NTI substitution safety
            </div>
          </div>

          {/* Card 3 */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-100 text-sky-800 font-black text-sm">
              3
            </div>
            <h2 className="text-base font-bold text-slate-900">
              3. Multi-Stop Route & Google Maps
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Compare 5 fulfillment modes: Cheapest, Nearest, Generic Saver, Fewest Stops, and Best Balanced.
              Get turn-by-turn multi-stop Google Maps routes covering every pharmacy.
            </p>
            <div className="pt-2 flex items-center gap-1.5 text-[11px] font-semibold text-sky-700">
              <MapPin className="h-3.5 w-3.5" />
              1-click Google Maps navigation
            </div>
          </div>
        </div>

        {/* Security & Privacy Banner */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-800 shrink-0">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div>
              <span className="text-sm font-bold text-slate-900 block">
                Strict Healthcare Privacy Standards
              </span>
              <p className="text-xs text-slate-500">
                Prescription documents are evaluated in-memory and in private storage. We never expose health records through public URLs.
              </p>
            </div>
          </div>

          <Link
            href="/upload"
            className="text-xs font-bold text-emerald-700 hover:text-emerald-900 shrink-0"
          >
            Start Prescription Upload →
          </Link>
        </div>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 bg-white py-6 text-center text-xs text-slate-400">
        RxBridge Prototype Platform • Developed for Bhopal Healthcare Operations
      </footer>
    </div>
  );
}
