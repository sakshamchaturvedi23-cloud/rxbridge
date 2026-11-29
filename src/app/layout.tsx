import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { HistoryProvider } from "@/components/shared/history-provider";
import { DemoStateSwitcher } from "@/components/shared/demo-state-switcher";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "RxBridge — Understand your prescription",
    template: "%s | RxBridge",
  },
  description:
    "See safe medicine alternatives, sample savings, and nearby availability with RxBridge.",
  applicationName: "RxBridge",
};

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#090B0F",
  width: "device-width",
  initialScale: 1,
  userScalable: false,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]`}
      >
        <HistoryProvider>
          {children}
          <DemoStateSwitcher />
        </HistoryProvider>
      </body>
    </html>
  );
}
