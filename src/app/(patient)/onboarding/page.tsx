"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  FileImage,
  FileText,
  LockKeyhole,
  UploadCloud,
  X,
  Sparkles,
} from "lucide-react";
import { Brand } from "@/components/shared/brand";
import { useHistoryStatus } from "@/components/shared/history-provider";

type UploadedFile = {
  id: string;
  name: string;
  size: string;
  status: "Reading…" | "Read" | "Needs review" | "Could not read";
};

export default function OnboardingPage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const { setHistoryStatus } = useHistoryStatus();
  const router = useRouter();

  function addFiles(fileList: FileList | null) {
    if (!fileList?.length) return;
    const incoming = Array.from(fileList).map((file, index) => ({
      id: `${file.name}-${Date.now()}-${index}`,
      name: file.name,
      size:
        file.size > 1024 * 1024
          ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
          : `${Math.max(1, Math.round(file.size / 1024))} KB`,
      status: "Read" as const,
    }));
    setFiles((current) => [...current, ...incoming]);
  }

  function goToUpload() {
    setHistoryStatus(files.length ? "provided" : "partial");
    router.push("/upload");
  }

  function skipForNow() {
    setHistoryStatus("none");
    router.push("/upload");
  }

  function trySampleReview() {
    setHistoryStatus("provided");
    router.push("/review");
  }

  return (
    <main className="min-h-screen">
      <header className="mx-auto flex h-[76px] max-w-7xl items-center justify-between px-5 sm:px-8 lg:px-12">
        <Brand />
        <Link
          href="/login"
          className="inline-flex items-center gap-2 text-sm text-slate-500 transition hover:text-slate-200"
        >
          <ArrowLeft className="size-4" />
          <span className="hidden sm:inline">Back</span>
        </Link>
      </header>

      <div className="mx-auto max-w-3xl px-5 pb-20 pt-7 sm:px-8 sm:pt-12">
        <div className="mb-7 flex items-center gap-2 text-[11px] font-medium text-slate-600">
          <span className="flex size-5 items-center justify-center rounded-full bg-emerald-400 text-[10px] font-bold text-[#07130f]">
            1
          </span>
          <span className="text-slate-300">Your health history</span>
          <span className="mx-1 h-px w-8 bg-slate-800" />
          <span>Upload & Review</span>
        </div>

        <section className="rounded-2xl border border-white/[0.08] bg-[#11151c] p-5 sm:p-8">
          <div className="flex size-11 items-center justify-center rounded-xl border border-emerald-400/15 bg-emerald-400/[0.07] text-emerald-300">
            <FileText className="size-5" />
          </div>
          <p className="mt-6 text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-400">
            Personalised safety checks
          </p>
          <h1 className="mt-2 max-w-xl text-2xl font-semibold leading-tight tracking-[-0.045em] text-white sm:text-[30px]">
            Want personalised safety checks?
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-400">
            Upload past prescriptions or lab reports. We read them to detect
            conditions, current medications, and known allergies. You confirm
            each item. We never make unconsented clinical assumptions.
          </p>

          <div className="mt-7">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              onDragEnter={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={(event) => {
                event.preventDefault();
                setDragging(false);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                addFiles(event.dataTransfer.files);
              }}
              className={`flex min-h-[170px] w-full flex-col items-center justify-center rounded-xl border border-dashed px-5 py-7 text-center transition cursor-pointer ${
                dragging
                  ? "border-emerald-400 bg-emerald-400/[0.07]"
                  : "border-slate-700 bg-[#0d1016] hover:border-slate-500"
              }`}
            >
              <span className="flex size-11 items-center justify-center rounded-xl border border-white/[0.07] bg-[#171c26] text-slate-300">
                <UploadCloud className="size-5" />
              </span>
              <span className="mt-3 text-sm font-medium text-slate-200">
                Drop past prescriptions or reports here
              </span>
              <span className="mt-1.5 text-xs text-slate-500">
                or <span className="text-emerald-300">browse files</span> · PDF,
                JPG, PNG
              </span>
            </button>
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,image/*"
              multiple
              className="sr-only"
              aria-label="Upload prescriptions or reports"
              onChange={(event) => {
                addFiles(event.target.files);
                event.currentTarget.value = "";
              }}
            />
          </div>

          {files.length > 0 && (
            <ul className="mt-3 flex flex-col gap-2" aria-label="Selected files">
              {files.map((file) => (
                <li
                  key={file.id}
                  className="flex items-center gap-3 rounded-xl border border-white/[0.06] bg-[#0d1016] px-3.5 py-3"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-800/70 text-slate-400">
                    <FileImage className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-slate-200">
                      {file.name}
                    </span>
                    <span className="price mt-1 block text-[10px] text-slate-600">
                      {file.size}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/10 bg-emerald-400/[0.05] px-2 py-1 text-[10px] text-emerald-300">
                    <Check className="size-3" />
                    {file.status}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    onClick={() =>
                      setFiles((current) =>
                        current.filter((item) => item.id !== file.id)
                      )
                    }
                    className="rounded-md p-1 text-slate-600 transition hover:bg-white/5 hover:text-slate-300 cursor-pointer"
                  >
                    <X className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {files.length === 0 && (
            <p className="mt-3 text-[11px] text-slate-600">
              You can add more than one file. Your details remain unconfirmed
              until you review them.
            </p>
          )}

          <div className="mt-7 flex flex-col gap-3 border-t border-white/[0.07] pt-6 sm:flex-row-reverse sm:items-center">
            <button
              type="button"
              onClick={goToUpload}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-emerald-400 px-4 text-sm font-semibold text-[#07130f] transition hover:bg-emerald-300 sm:w-auto cursor-pointer"
            >
              Continue to Upload <ArrowRight className="size-4" />
            </button>
            <button
              type="button"
              onClick={skipForNow}
              className="inline-flex h-11 w-full items-center justify-center rounded-lg border border-rose-400/25 bg-rose-400/[0.04] px-4 text-sm font-semibold text-rose-200 transition hover:bg-rose-400/[0.09] sm:mr-auto sm:w-auto cursor-pointer"
            >
              Skip history for now
            </button>
          </div>

          <div className="mt-4 flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={() => {
                setHistoryStatus("partial");
                router.push("/upload");
              }}
              className="text-xs font-medium text-slate-400 underline decoration-slate-700 underline-offset-4 transition hover:text-slate-200 cursor-pointer"
            >
              Enter details manually
            </button>
            <button
              type="button"
              onClick={trySampleReview}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 hover:text-emerald-300 transition cursor-pointer"
            >
              <Sparkles className="size-3.5" />
              Try sample demo with history →
            </button>
          </div>
          <p className="mt-3 inline-flex items-center gap-1.5 text-[10px] text-slate-600">
            <LockKeyhole className="size-3" /> Files and patient history stay in
            this demo session
          </p>
        </section>

        <p className="mx-auto mt-5 max-w-xl text-center text-xs leading-5 text-slate-500">
          Without history, personalised safety checks and drug interaction
          analysis will be unavailable.
        </p>
        <p className="mt-8 text-center text-[10px] text-slate-600">
          Decision support only. Confirm with your pharmacist.
        </p>
      </div>
    </main>
  );
}
