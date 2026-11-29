import Link from "next/link";
import { Activity } from "lucide-react";

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      href="/"
      className="inline-flex items-center gap-2.5"
      aria-label="RxBridge home"
    >
      <span className="flex size-9 items-center justify-center rounded-xl border border-emerald-400/20 bg-emerald-400/10 text-emerald-400">
        <Activity className="size-[18px]" strokeWidth={2.3} />
      </span>
      {!compact && (
        <span className="text-[17px] font-semibold tracking-[-0.04em] text-white">
          RxBridge<span className="text-emerald-400">.</span>
        </span>
      )}
    </Link>
  );
}
