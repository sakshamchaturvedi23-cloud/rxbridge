"use client";

import { useState } from "react";
import { ChevronDown, FlaskConical } from "lucide-react";
import { useHistoryStatus, type HistoryStatus } from "./history-provider";

const states: { value: HistoryStatus; label: string }[] = [
  { value: "provided", label: "History provided" },
  { value: "partial", label: "Partial history" },
  { value: "none", label: "No history" },
];

export function DemoStateSwitcher() {
  const [open, setOpen] = useState(false);
  const { historyStatus, setHistoryStatus } = useHistoryStatus();

  return (
    <div className="fixed bottom-4 left-4 z-40">
      {open && (
        <div
          className="mb-2 w-48 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2 shadow-2xl backdrop-blur-md"
          role="group"
          aria-label="Demo patient history"
        >
          <p className="px-2 pb-2 pt-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--text-muted)]">
            Patient history
          </p>
          {states.map((state) => (
            <button
              key={state.value}
              type="button"
              onClick={() => {
                setHistoryStatus(state.value);
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2 py-2 text-left text-xs transition-colors hover:bg-white/5 cursor-pointer ${
                historyStatus === state.value
                  ? "text-emerald-300 font-semibold"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              {state.label}
              {historyStatus === state.value && <span aria-label="selected">●</span>}
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] shadow-lg transition hover:border-emerald-500/40 hover:text-white cursor-pointer"
      >
        <FlaskConical className="size-3.5 text-emerald-400" /> Demo only{" "}
        <ChevronDown
          className={`size-3 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
    </div>
  );
}
