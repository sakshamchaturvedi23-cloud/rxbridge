"use client";

import React, { createContext, useContext, useState } from "react";
import type { ReactNode } from "react";

export type HistoryStatus = "provided" | "partial" | "none";

interface HistoryContextValue {
  historyStatus: HistoryStatus;
  setHistoryStatus: (status: HistoryStatus) => void;
}

const HistoryContext = createContext<HistoryContextValue | null>(null);

export function HistoryProvider({ children }: { children: ReactNode }) {
  const [historyStatus, setHistoryStatus] = useState<HistoryStatus>("provided");
  return (
    <HistoryContext.Provider value={{ historyStatus, setHistoryStatus }}>
      {children}
    </HistoryContext.Provider>
  );
}

export function useHistoryStatus() {
  const context = useContext(HistoryContext);
  if (!context) {
    throw new Error("useHistoryStatus must be used inside HistoryProvider");
  }
  return context;
}
