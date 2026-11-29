import Link from "next/link";
import {
  ArrowDownRight,
  ArrowRight,
  Check,
  ChevronRight,
  MapPin,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  FileText,
} from "lucide-react";
import { Brand } from "@/components/shared/brand";

const steps = [
  {
    number: "01",
    title: "Upload prescription",
    description:
      "Add a clear photo or PDF of your prescription. Check the medicines we read before moving on.",
    icon: ArrowDownRight,
  },
  {
    number: "02",
    title: "See safe swaps and savings",
    description:
      "Compare suitable same-salt generics and see sample prices from Jan Aushadhi Kendra.",
    icon: Sparkles,
  },
  {
    number: "03",
    title: "Find it nearby",
    description:
      "Explore reported availability and multi-stop routes at local Bhopal pharmacies before you head out.",
    icon: MapPin,
  },
];

export default function HomePage() {
  return (
    <main className="min-h-screen overflow-hidden">
      {/* Header */}
      <header className="mx-auto flex h-[76px] max-w-7xl items-center justify-between px-5 sm:px-8 lg:px-12">
        <Brand />
        <nav className="flex items-center gap-3" aria-label="Main navigation">
          <Link
            href="/review"
            className="hidden px-3 py-2 text-sm text-slate-400 transition hover:text-white sm:inline-flex"
          >
            Demo Review
          </Link>
          <Link
            href="/login"
            className="hidden px-3 py-2 text-sm text-slate-400 transition hover:text-white sm:inline-flex"
          >
            Log in
          </Link>
          <Link
            href="/login"
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-400 px-4 py-2.5 text-sm font-semibold text-[#07130f] transition hover:bg-emerald-300"
          >
            Get started <ArrowRight className="size-4" />
          </Link>
        </nav>
      </header>

      {/* Hero Section */}
      <section className="relative mx-auto grid max-w-7xl items-center gap-12 px-5 pb-20 pt-12 sm:px-8 md:grid-cols-[1.03fr_0.97fr] md:gap-10 md:pb-28 md:pt-20 lg:px-12 lg:pt-24">
        <div className="pointer-events-none absolute -left-48 top-8 size-[30rem] rounded-full bg-emerald-500/[0.07] blur-[110px]" />
        <div className="relative z-10 max-w-2xl">
          <div className="mb-7 inline-flex items-center gap-2 rounded-full border border-emerald-400/15 bg-emerald-400/[0.06] px-3 py-1.5 text-xs font-medium text-emerald-300">
            <ShieldCheck className="size-3.5" /> A clearer way to compare
            prescriptions
          </div>
          <h1 className="max-w-[680px] text-[clamp(2.75rem,6vw,5.25rem)] font-semibold leading-[1.02] tracking-[-0.065em] text-white">
            Your prescription.
            <br />
            <span className="text-emerald-400">More understood.</span>
          </h1>
          <p className="mt-6 max-w-[550px] text-base leading-7 text-slate-400 sm:text-lg sm:leading-8">
            Doctor wrote the brand. RxBridge shows what can be safely swapped,
            how much you save at real Jan Aushadhi prices, and where each
            medicine is available near you in Bhopal.
          </p>
          <div className="mt-9 flex flex-wrap items-center gap-4">
            <Link
              href="/login"
              className="inline-flex h-12 items-center gap-2 rounded-xl bg-emerald-400 px-5 text-sm font-semibold text-[#07130f] shadow-[0_8px_30px_rgba(16,185,129,0.12)] transition hover:bg-emerald-300"
            >
              Get started <ArrowRight className="size-4" />
            </Link>
            <Link
              href="/upload"
              className="inline-flex h-12 items-center gap-2 rounded-xl border border-white/[0.1] bg-white/[0.04] px-4 text-sm font-semibold text-slate-200 transition hover:bg-white/[0.08]"
            >
              <UploadCloud className="size-4 text-emerald-400" /> Upload
              Prescription
            </Link>
            <Link
              href="/review"
              className="inline-flex h-12 items-center gap-2 rounded-xl border border-white/[0.08] bg-transparent px-4 text-sm font-medium text-slate-400 transition hover:text-white"
            >
              <FileText className="size-4" /> Sample Demo
            </Link>
          </div>
          <div className="mt-4 flex items-center gap-2 text-xs text-slate-500">
            <Check className="size-3.5 text-emerald-400" />
            <span>No account required for instant clinical demo</span>
          </div>
          <div className="mt-12 flex items-center gap-3 border-t border-white/[0.07] pt-5">
            <div className="flex -space-x-2" aria-hidden="true">
              <span className="flex size-8 items-center justify-center rounded-full border-2 border-[#090b0f] bg-[#1b3440] text-[10px] font-semibold text-sky-200">
                RS
              </span>
              <span className="flex size-8 items-center justify-center rounded-full border-2 border-[#090b0f] bg-[#3b2d23] text-[10px] font-semibold text-amber-200">
                PK
              </span>
              <span className="flex size-8 items-center justify-center rounded-full border-2 border-[#090b0f] bg-[#293547] text-[10px] font-semibold text-slate-200">
                AM
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Built for patients and neighborhood pharmacists in Bhopal
            </p>
          </div>
        </div>

        {/* Live Preview Card */}
        <div className="relative mx-auto w-full max-w-[520px] md:ml-auto">
          <div className="absolute -inset-8 rounded-[2.5rem] bg-emerald-500/[0.045] blur-3xl" />
          <div className="relative rounded-[22px] border border-white/[0.09] bg-[#11151c] p-4 shadow-[0_28px_100px_rgba(0,0,0,0.4)] sm:p-5">
            <div className="flex items-start justify-between border-b border-white/[0.07] pb-4">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <span className="flex size-7 items-center justify-center rounded-lg bg-emerald-400/10 text-emerald-400">
                    <ShieldCheck className="size-4" />
                  </span>{" "}
                  Prescription overview
                </div>
                <p className="mt-1 pl-9 text-[11px] text-slate-500">
                  Patient-uploaded, unverified
                </p>
              </div>
              <span className="rounded-full border border-slate-700/70 bg-slate-800/60 px-2 py-1 text-[10px] text-slate-400">
                Demo
              </span>
            </div>
            <div className="flex items-center justify-between py-4">
              <div>
                <p className="text-xs text-slate-500">Potential savings</p>
                <p className="price mt-1 text-[28px] font-medium tracking-[-0.04em] text-emerald-300">
                  ₹186
                  <span className="ml-2 text-[11px] tracking-normal text-slate-500">
                    sample data
                  </span>
                </p>
              </div>
              <div className="rounded-lg border border-emerald-400/15 bg-emerald-400/[0.06] px-3 py-2 text-right">
                <p className="text-[10px] text-slate-500">5 medicines</p>
                <p className="mt-1 text-xs font-medium text-emerald-300">
                  3 comparisons
                </p>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              {[
                {
                  name: "Glycomet 500",
                  generic: "Metformin 500 mg",
                  mrp: "₹42",
                  price: "₹18",
                  tag: "Jan Aushadhi",
                },
                {
                  name: "Amlodac 5",
                  generic: "Amlodipine 5 mg",
                  mrp: "₹28",
                  price: "₹9",
                  tag: "Jan Aushadhi",
                },
                {
                  name: "Telma 40",
                  generic: "Telmisartan 40 mg",
                  mrp: "₹68",
                  price: "₹31",
                  tag: "Nearby",
                },
                {
                  name: "Thyronorm 50",
                  generic: "Levothyroxine 50 mcg",
                  mrp: "₹165",
                  price: "—",
                  tag: "NTI lock",
                },
              ].map((item, index) => (
                <div
                  key={item.name}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl border border-white/[0.055] bg-[#151a23] px-3 py-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:px-3.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-200">
                      {item.name}
                    </p>
                    <p className="mt-1 truncate text-[10px] text-slate-500">
                      {item.generic}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="price text-xs text-slate-400">{item.mrp}</p>
                    <p className="mt-1 text-[9px] text-slate-600">
                      sample data
                    </p>
                  </div>
                  <span
                    className={`hidden rounded-md px-2 py-1 text-[10px] sm:inline-flex ${
                      index === 3
                        ? "border border-amber-400/15 bg-amber-400/[0.06] text-amber-300"
                        : "border border-teal-400/15 bg-teal-400/[0.06] text-teal-300"
                    }`}
                  >
                    {item.tag}
                  </span>
                </div>
              ))}
            </div>
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-sky-400/10 bg-sky-400/[0.035] px-3 py-2.5 text-[10px] leading-4 text-slate-400">
              <ShieldCheck className="size-4 shrink-0 text-sky-300" /> Medicine
              comparisons are informational. Confirm changes with your
              pharmacist.
            </div>
          </div>
          <div className="absolute -bottom-5 -left-4 hidden items-center gap-2 rounded-xl border border-white/[0.08] bg-[#171c26] px-3 py-2.5 shadow-xl sm:flex">
            <span className="flex size-7 items-center justify-center rounded-lg bg-teal-400/10 text-teal-300">
              <MapPin className="size-3.5" />
            </span>
            <span>
              <span className="block text-[10px] font-medium text-slate-200">
                Nearby availability
              </span>
              <span className="block text-[9px] text-slate-500">
                2 shops · reported stock
              </span>
            </span>
          </div>
        </div>
      </section>

      {/* 3-Step Journey */}
      <section className="border-y border-white/[0.06] bg-[#0d1016]">
        <div className="mx-auto max-w-7xl px-5 py-14 sm:px-8 md:py-[4.5rem] lg:px-12">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.17em] text-emerald-400">
                Simple by design
              </p>
              <h2 className="mt-3 text-2xl font-semibold tracking-[-0.04em] text-white sm:text-3xl">
                From prescription to informed choice.
              </h2>
            </div>
            <p className="hidden max-w-xs text-sm leading-6 text-slate-500 md:block">
              A little more clarity at every step. Your pharmacist stays part of
              the conversation.
            </p>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            {steps.map(({ number, title, description, icon: Icon }) => (
              <article
                key={number}
                className="rounded-2xl border border-white/[0.065] bg-[#11151c] p-5 sm:p-6"
              >
                <div className="flex items-center justify-between">
                  <span className="price text-xs text-slate-600">{number}</span>
                  <span className="flex size-9 items-center justify-center rounded-xl border border-emerald-400/10 bg-emerald-400/[0.06] text-emerald-300">
                    <Icon className="size-4" />
                  </span>
                </div>
                <h3 className="mt-7 text-base font-semibold text-slate-100">
                  {title}
                </h3>
                <p className="mt-2 max-w-sm text-sm leading-6 text-slate-500">
                  {description}
                </p>
              </article>
            ))}
          </div>
          <div className="mt-6 flex items-start gap-2 text-xs text-slate-500">
            <span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-slate-600" />{" "}
            Demo uses simulated Bhopal shop stock. Prices and availability shown
            in the demo are sample data.
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="mx-auto flex max-w-7xl flex-col gap-3 px-5 py-7 text-[11px] text-slate-600 sm:flex-row sm:items-center sm:justify-between sm:px-8 lg:px-12">
        <Brand />
        <p>Decision support only. Confirm with your pharmacist.</p>
        <Link
          href="/login"
          className="inline-flex items-center gap-1 text-slate-400 hover:text-emerald-300"
        >
          Continue to RxBridge <ChevronRight className="size-3.5" />
        </Link>
      </footer>
    </main>
  );
}
