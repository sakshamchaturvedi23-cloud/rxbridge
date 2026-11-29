"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  BriefcaseMedical,
  Check,
  HeartPulse,
  LockKeyhole,
  Mail,
  ShieldCheck,
} from "lucide-react";
import { Brand } from "@/components/shared/brand";

export default function LoginPage() {
  const [role, setRole] = useState<"patient" | "pharmacist">("patient");
  const [email, setEmail] = useState("");
  const router = useRouter();

  function continueToApp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (role === "patient") {
      router.push("/onboarding");
    } else {
      router.push("/pharmacist/dashboard");
    }
  }

  return (
    <main className="relative flex min-h-screen flex-col">
      <header className="mx-auto flex h-[76px] w-full max-w-7xl items-center justify-between px-5 sm:px-8 lg:px-12">
        <Brand />
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm text-slate-500 transition hover:text-slate-200"
        >
          <ArrowLeft className="size-4" />{" "}
          <span className="hidden sm:inline">Back to home</span>
        </Link>
      </header>

      <div className="relative mx-auto flex w-full max-w-6xl flex-1 items-center justify-center gap-16 px-5 py-10 sm:px-8 lg:px-12">
        <div className="pointer-events-none absolute left-1/2 top-1/2 size-[28rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-emerald-500/[0.05] blur-[120px]" />

        <section className="relative hidden max-w-sm flex-1 lg:block">
          <div className="mb-6 flex size-12 items-center justify-center rounded-2xl border border-emerald-400/15 bg-emerald-400/[0.07] text-emerald-300">
            <HeartPulse className="size-5" />
          </div>
          <h1 className="text-4xl font-semibold leading-tight tracking-[-0.055em] text-white">
            Medicine decisions, with more clarity.
          </h1>
          <p className="mt-4 text-sm leading-7 text-slate-400">
            RxBridge helps patients and local pharmacists compare prescription
            options, with clinical safety checks kept strictly in view.
          </p>
          <div className="mt-8 flex flex-col gap-4 text-xs text-slate-400">
            <div className="flex items-center gap-3">
              <Check className="size-4 text-emerald-400" /> You confirm your
              medicines and health details
            </div>
            <div className="flex items-center gap-3">
              <Check className="size-4 text-emerald-400" /> Substitutions are
              never automatic
            </div>
            <div className="flex items-center gap-3">
              <Check className="size-4 text-emerald-400" /> Your pharmacist
              remains in the loop
            </div>
          </div>
        </section>

        <section className="relative w-full max-w-[440px] rounded-2xl border border-white/[0.08] bg-[#11151c] p-6 shadow-[0_30px_100px_rgba(0,0,0,0.32)] sm:p-8">
          <div className="mb-8 lg:hidden">
            <Brand />
          </div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.17em] text-emerald-400">
            Welcome
          </p>
          <h2 className="mt-2 text-2xl font-semibold tracking-[-0.04em] text-white">
            Continue to RxBridge
          </h2>
          <p className="mt-2 text-sm text-slate-500">
            Choose how you&apos;ll use RxBridge.
          </p>

          <div
            className="mt-6 grid grid-cols-2 gap-2 rounded-xl border border-white/[0.06] bg-[#0d1016] p-1.5"
            role="radiogroup"
            aria-label="Choose your role"
          >
            <button
              type="button"
              role="radio"
              aria-checked={role === "patient"}
              onClick={() => setRole("patient")}
              className={`flex items-center justify-center gap-2 rounded-lg px-3 py-3 text-xs font-medium transition cursor-pointer ${
                role === "patient"
                  ? "bg-[#1b2530] text-white shadow-sm"
                  : "text-slate-500 hover:text-slate-300"
              }`}
            >
              <HeartPulse className="size-4" /> Patient
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={role === "pharmacist"}
              onClick={() => setRole("pharmacist")}
              className={`flex items-center justify-center gap-2 rounded-lg px-3 py-3 text-xs font-medium transition cursor-pointer ${
                role === "pharmacist"
                  ? "bg-[#1b2530] text-white shadow-sm"
                  : "text-slate-500 hover:text-slate-300"
              }`}
            >
              <BriefcaseMedical className="size-4" /> Pharmacist
            </button>
          </div>

          <form className="mt-6" onSubmit={continueToApp}>
            <label
              htmlFor="email"
              className="mb-2 block text-xs font-medium text-slate-300"
            >
              Email address
            </label>
            <div className="flex h-11 items-center gap-2.5 rounded-lg border border-white/[0.1] bg-[#0d1016] px-3.5 transition focus-within:border-emerald-400/50">
              <Mail className="size-4 text-slate-500" />
              <input
                id="email"
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                className="h-full min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-slate-600"
              />
            </div>
            <button
              type="submit"
              className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-emerald-400 text-sm font-semibold text-[#07130f] transition hover:bg-emerald-300 cursor-pointer"
            >
              Continue <ArrowRight className="size-4" />
            </button>
          </form>

          {role === "pharmacist" && (
            <div className="mt-3 text-center">
              <Link
                href="/pharmacist/login"
                className="text-xs text-emerald-400 hover:underline"
              >
                Go to Pharmacist Credentials Login →
              </Link>
            </div>
          )}

          <div className="mt-5 flex items-center justify-center gap-2 text-[11px] text-slate-600">
            <LockKeyhole className="size-3.5" /> Demo sign-in — no account is
            created
          </div>
          <div className="mt-6 rounded-lg border border-sky-400/10 bg-sky-400/[0.035] p-3.5 text-[11px] leading-5 text-slate-500">
            <ShieldCheck className="mr-1 inline size-3.5 text-sky-300" /> Your
            health details are evaluated in secure memory for decision support.
          </div>
        </section>
      </div>

      <footer className="px-5 pb-6 text-center text-[10px] text-slate-600">
        Decision support only. Confirm with your pharmacist.
      </footer>
    </main>
  );
}
