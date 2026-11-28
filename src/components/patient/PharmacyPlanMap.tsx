"use client";

/**
 * src/components/patient/PharmacyPlanMap.tsx
 *
 * Interactive Pharmacy Map & Multi-Stop Route Visualizer for RxBridge P3.
 *
 * Features:
 * 1. Visualizes patient starting location and plan pharmacy stops using an interactive SVG projection.
 * 2. Visualizes sequential route vectors with directional indicators and leg distances.
 * 3. Supports interactive marker selection to reveal pharmacy address, assigned medicines, and subtotal.
 * 4. Integrates one-click multi-stop "Navigate All Stops" via Google Maps.
 * 5. Provides individual "Navigate to Pharmacy" actions for each stop.
 * 6. Transparently displays demo/simulated coordinates disclosure without claiming verified road navigation.
 * 7. Seamlessly updates when switching between the 5 optimization modes.
 *
 * Owner: P1 / P3 Shared Integration
 * Branch: p3-implementation
 */

import React, { useState, useMemo } from "react";
import type { PharmacyPlan, PlanStop, QuotedItem } from "../../types/contracts";
import {
  buildMultiStopGoogleMapsRoute,
  buildSingleStopGoogleMapsUrl,
  isValidCoordinate,
  calculateHaversineDistance,
} from "../../lib/routing/multi-stop-router";
import {
  MapPin,
  Navigation,
  Route as RouteIcon,
  ExternalLink,
  Store,
  Sparkles,
  Info,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Compass,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";

interface PharmacyPlanMapProps {
  plan: PharmacyPlan;
  userLat?: number | null;
  userLng?: number | null;
  className?: string;
}

export function PharmacyPlanMap({
  plan,
  userLat,
  userLng,
  className = "",
}: PharmacyPlanMapProps) {
  const [selectedStopIdx, setSelectedStopIdx] = useState<number>(0);
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [activeTab, setActiveTab] = useState<"map" | "route">("map");

  const hasPatientCoords = isValidCoordinate(userLat, userLng);

  // Calculate deterministic nearest-neighbour route and Google Maps URLs
  const routeResult = useMemo(() => {
    return buildMultiStopGoogleMapsRoute(plan.stops, userLat, userLng);
  }, [plan.stops, userLat, userLng]);

  const orderedStops = routeResult.orderedStops;
  const isMultiStop = orderedStops.length > 1;
  const safeSelectedStopIdx =
    selectedStopIdx < orderedStops.length ? selectedStopIdx : 0;

  // Selected stop details
  const activeStop: PlanStop | undefined =
    orderedStops[safeSelectedStopIdx] ?? orderedStops[0];

  // SVG Coordinate Projection Matrix
  const { points, patientPoint, viewBox } = useMemo(() => {
    const width = 800;
    const height = 440;
    const padding = 65;

    // Collect all valid geographic points
    const validLats: number[] = [];
    const validLngs: number[] = [];

    if (hasPatientCoords) {
      validLats.push(userLat as number);
      validLngs.push(userLng as number);
    }

    for (const s of orderedStops) {
      if (isValidCoordinate(s.lat, s.lng)) {
        validLats.push(s.lat);
        validLngs.push(s.lng);
      }
    }

    if (validLats.length === 0) {
      return {
        points: [],
        patientPoint: null,
        viewBox: `0 0 ${width} ${height}`,
      };
    }

    const minLat = Math.min(...validLats);
    const maxLat = Math.max(...validLats);
    const minLng = Math.min(...validLngs);
    const maxLng = Math.max(...validLngs);

    const latSpan = Math.max(maxLat - minLat, 0.015);
    const lngSpan = Math.max(maxLng - minLng, 0.015);

    const project = (lat: number, lng: number) => {
      const x = padding + ((lng - minLng) / lngSpan) * (width - padding * 2);
      // Invert Y so north is top
      const y = height - padding - ((lat - minLat) / latSpan) * (height - padding * 2);
      return { x, y };
    };

    const projectedStops = orderedStops.map((stop, idx) => {
      if (isValidCoordinate(stop.lat, stop.lng)) {
        const { x, y } = project(stop.lat, stop.lng);
        return { stop, idx, x, y, hasCoords: true };
      }
      return { stop, idx, x: width / 2, y: height / 2, hasCoords: false };
    });

    const projectedPatient = hasPatientCoords
      ? {
          lat: userLat as number,
          lng: userLng as number,
          ...project(userLat as number, userLng as number),
        }
      : null;

    return {
      points: projectedStops,
      patientPoint: projectedPatient,
      viewBox: `0 0 ${width} ${height}`,
    };
  }, [orderedStops, hasPatientCoords, userLat, userLng]);

  // Construct SVG route path string
  const routePathD = useMemo(() => {
    const coords: { x: number; y: number }[] = [];
    if (patientPoint) {
      coords.push({ x: patientPoint.x, y: patientPoint.y });
    }
    for (const p of points) {
      if (p.hasCoords) {
        coords.push({ x: p.x, y: p.y });
      }
    }

    if (coords.length < 2) return "";
    return coords.reduce((acc, curr, i) => {
      return i === 0 ? `M ${curr.x} ${curr.y}` : `${acc} L ${curr.x} ${curr.y}`;
    }, "");
  }, [points, patientPoint]);

  return (
    <div
      className={`rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden ${className}`}
    >
      {/* Header bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/70 p-4 sm:px-6">
        <div>
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-600 text-white shadow-xs">
              <Compass className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-bold text-slate-900 tracking-tight">
              Pharmacy Route & Navigation Map
            </h3>
            <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
              {orderedStops.length} {orderedStops.length === 1 ? "Stop" : "Stops"}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {isMultiStop
              ? "Multi-stop sequence optimized from your starting location."
              : "Direct single-stop fulfillment plan."}
          </p>
        </div>

        {/* View toggle */}
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 shadow-2xs text-xs">
            <button
              type="button"
              onClick={() => setActiveTab("map")}
              className={`rounded-md px-3 py-1 font-semibold transition-colors cursor-pointer ${
                activeTab === "map"
                  ? "bg-slate-900 text-white"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Interactive Map
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("route")}
              className={`rounded-md px-3 py-1 font-semibold transition-colors cursor-pointer ${
                activeTab === "route"
                  ? "bg-slate-900 text-white"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Route Steps
            </button>
          </div>
        </div>
      </div>

      {/* Map View Mode */}
      {activeTab === "map" && (
        <div className="relative bg-slate-950 select-none overflow-hidden">
          {/* Subtle Grid Background */}
          <div
            className="absolute inset-0 opacity-15 pointer-events-none"
            style={{
              backgroundImage:
                "radial-gradient(circle at 1px 1px, #94a3b8 1px, transparent 0)",
              backgroundSize: "28px 28px",
            }}
          />

          {/* Interactive SVG Radar Map */}
          <div
            className="w-full transition-transform duration-300 ease-out origin-center"
            style={{ transform: `scale(${zoomLevel})` }}
          >
            <svg
              viewBox={viewBox}
              className="w-full h-[280px] sm:h-[340px] block"
              aria-label="Interactive Pharmacy Route Map"
            >
              <defs>
                {/* Arrowhead marker for route path */}
                <marker
                  id="route-arrow"
                  viewBox="0 0 10 10"
                  refX="6"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 8 5 L 0 9 z" fill="#10b981" />
                </marker>

                {/* Patient radar beacon gradient */}
                <radialGradient id="patient-beacon" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.8" />
                  <stop offset="60%" stopColor="#0284c7" stopOpacity="0.3" />
                  <stop offset="100%" stopColor="#0369a1" stopOpacity="0" />
                </radialGradient>
              </defs>

              {/* Connecting Route Vectors */}
              {routePathD && (
                <>
                  {/* Outer glow stroke */}
                  <path
                    d={routePathD}
                    fill="none"
                    stroke="#059669"
                    strokeWidth="6"
                    strokeOpacity="0.25"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {/* Core dashed line with directional arrows */}
                  <path
                    d={routePathD}
                    fill="none"
                    stroke="#10b981"
                    strokeWidth="2.5"
                    strokeDasharray="6,5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    markerEnd="url(#route-arrow)"
                  />
                </>
              )}

              {/* Patient Origin Beacon */}
              {patientPoint && (
                <g
                  className="transition-transform duration-200"
                  transform={`translate(${patientPoint.x}, ${patientPoint.y})`}
                >
                  {/* Radar beacon pulses */}
                  <circle r="22" fill="url(#patient-beacon)" className="animate-pulse" />
                  <circle
                    r="9"
                    fill="#0284c7"
                    stroke="#ffffff"
                    strokeWidth="2.5"
                    className="shadow-md"
                  />
                  <circle r="3.5" fill="#ffffff" />
                  <text
                    y="-16"
                    textAnchor="middle"
                    className="fill-sky-300 text-[10px] font-bold tracking-wider uppercase pointer-events-none drop-shadow-sm"
                  >
                    You are here
                  </text>
                </g>
              )}

              {/* Pharmacy Stop Markers */}
              {points.map((p) => {
                const isSelected = safeSelectedStopIdx === p.idx;
                const isJanAushadhi = p.stop.shop_type === "jan_aushadhi";
                const pinColor = isJanAushadhi ? "#6366f1" : "#10b981";
                const pinBg = isSelected ? "#ffffff" : pinColor;
                const textColor = isSelected ? "#0f172a" : "#ffffff";

                return (
                  <g
                    key={p.stop.shop_id}
                    transform={`translate(${p.x}, ${p.y})`}
                    onClick={() => setSelectedStopIdx(p.idx)}
                    className="cursor-pointer group"
                  >
                    {/* Selected Ring */}
                    {isSelected && (
                      <circle
                        r="24"
                        fill="none"
                        stroke={pinColor}
                        strokeWidth="3"
                        strokeOpacity="0.7"
                        className="animate-ping"
                      />
                    )}

                    {/* Outer Pin Body */}
                    <circle
                      r={isSelected ? "17" : "14"}
                      fill={pinBg}
                      stroke={isSelected ? pinColor : "#ffffff"}
                      strokeWidth={isSelected ? "3" : "2"}
                      className="transition-all duration-200 group-hover:scale-115 drop-shadow-lg"
                    />

                    {/* Stop Number */}
                    <text
                      y="4"
                      textAnchor="middle"
                      fill={textColor}
                      className="text-xs font-black select-none pointer-events-none"
                    >
                      {p.idx + 1}
                    </text>

                    {/* Shop Name Label */}
                    <g
                      transform="translate(0, 26)"
                      className="pointer-events-none transition-opacity duration-150"
                    >
                      <rect
                        x="-65"
                        y="-10"
                        width="130"
                        height="18"
                        rx="4"
                        fill="#090d16"
                        fillOpacity="0.85"
                        stroke={isSelected ? pinColor : "#334155"}
                        strokeWidth="1"
                      />
                      <text
                        y="3"
                        textAnchor="middle"
                        fill="#f8fafc"
                        className="text-[10px] font-semibold"
                      >
                        {p.stop.shop_name.length > 18
                          ? `${p.stop.shop_name.slice(0, 16)}...`
                          : p.stop.shop_name}
                      </text>
                    </g>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Map Controls */}
          <div className="absolute top-3 right-3 flex flex-col gap-1.5 bg-slate-900/85 backdrop-blur-xs border border-slate-700/60 p-1 rounded-xl shadow-lg">
            <button
              type="button"
              onClick={() => setZoomLevel((z) => Math.min(z + 0.25, 2.0))}
              aria-label="Zoom in on pharmacy map"
              className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <ZoomIn className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoomLevel((z) => Math.max(z - 0.25, 0.75))}
              aria-label="Zoom out on pharmacy map"
              className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <ZoomOut className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoomLevel(1)}
              aria-label="Reset map zoom"
              className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          </div>

          {/* Map Legend / Demo Badge */}
          <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-[11px] text-slate-400 pointer-events-none">
            <div className="inline-flex items-center gap-2 bg-slate-900/85 backdrop-blur-xs px-2.5 py-1 rounded-lg border border-slate-700/60">
              <span className="flex h-2 w-2 rounded-full bg-sky-400" />
              <span>You</span>
              <span className="flex h-2 w-2 rounded-full bg-emerald-500 ml-1" />
              <span>Chemist</span>
              <span className="flex h-2 w-2 rounded-full bg-indigo-500 ml-1" />
              <span>Jan Aushadhi</span>
            </div>

            <div className="hidden sm:inline-flex items-center gap-1 bg-slate-900/85 backdrop-blur-xs px-2.5 py-1 rounded-lg border border-slate-700/60 text-slate-400">
              <Info className="h-3 w-3 text-emerald-400" />
              <span>Simulated Coordinates (Bhopal Demo)</span>
            </div>
          </div>
        </div>
      )}

      {/* Route Steps Mode */}
      {activeTab === "route" && (
        <div className="p-5 sm:p-6 bg-slate-50/50 space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Sequential Visiting Sequence
            </h4>
            <span className="text-xs text-slate-500 font-medium">
              Total Route: {plan.total_distance_km.toFixed(1)} km
            </span>
          </div>

          <div className="space-y-3">
            {/* Origin Step */}
            <div className="flex items-start gap-3 rounded-xl border border-sky-100 bg-sky-50/60 p-3.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-600 text-white text-xs font-bold shrink-0">
                <MapPin className="h-4 w-4" />
              </div>
              <div>
                <span className="text-xs font-bold text-sky-950 block">
                  Starting Point: Your Location
                </span>
                <p className="text-xs text-sky-800 mt-0.5">
                  {routeResult.originDescription}
                </p>
              </div>
            </div>

            {/* Pharmacy Stops */}
            {orderedStops.map((stop, idx) => {
              const legDist =
                idx === 0
                  ? hasPatientCoords
                    ? calculateHaversineDistance(
                        userLat as number,
                        userLng as number,
                        stop.lat,
                        stop.lng
                      ).toFixed(1)
                    : stop.distance_km.toFixed(1)
                  : calculateHaversineDistance(
                      orderedStops[idx - 1].lat,
                      orderedStops[idx - 1].lng,
                      stop.lat,
                      stop.lng
                    ).toFixed(1);

              return (
                <div
                  key={stop.shop_id}
                  onClick={() => setSelectedStopIdx(idx)}
                  className={`flex items-start justify-between gap-3 rounded-xl border p-4 transition-colors cursor-pointer ${
                    safeSelectedStopIdx === idx
                      ? "border-emerald-300 bg-emerald-50/50 shadow-2xs"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={`flex h-7 w-7 items-center justify-center rounded-lg font-bold text-xs text-white shrink-0 ${
                        stop.shop_type === "jan_aushadhi"
                          ? "bg-indigo-600"
                          : "bg-emerald-600"
                      }`}
                    >
                      {idx + 1}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">
                          {stop.shop_name}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.2 text-[10px] font-semibold ${
                            stop.shop_type === "jan_aushadhi"
                              ? "bg-indigo-100 text-indigo-800"
                              : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {stop.shop_type === "jan_aushadhi"
                            ? "Jan Aushadhi"
                            : "Chemist"}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">{stop.address}</p>
                      <div className="text-[11px] text-slate-600 font-medium mt-1">
                        Collect {stop.items.length} {stop.items.length === 1 ? "medicine" : "medicines"} • Subtotal ₹{stop.stop_subtotal.toFixed(2)}
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <span className="text-xs font-semibold text-slate-600 block">
                      +{legDist} km
                    </span>
                    <a
                      href={buildSingleStopGoogleMapsUrl(stop, userLat, userLng)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-900"
                    >
                      Maps <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Selected Stop Details & Action Footer */}
      {activeStop && (
        <div className="border-t border-slate-200 bg-white p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={`flex h-9 w-9 items-center justify-center rounded-xl text-white font-black text-sm shrink-0 shadow-2xs ${
                  activeStop.shop_type === "jan_aushadhi"
                    ? "bg-indigo-600"
                    : "bg-emerald-600"
                }`}
              >
                {safeSelectedStopIdx + 1}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="text-base font-bold text-slate-900">
                    {activeStop.shop_name}
                  </h4>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      activeStop.shop_type === "jan_aushadhi"
                        ? "bg-indigo-100 text-indigo-800"
                        : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    {activeStop.shop_type === "jan_aushadhi"
                      ? "Jan Aushadhi Kendra"
                      : "Chemist"}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">{activeStop.address}</p>
              </div>
            </div>

            {/* Individual Stop Navigate Button */}
            <a
              href={buildSingleStopGoogleMapsUrl(activeStop, userLat, userLng)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 shadow-2xs transition-colors shrink-0"
            >
              <Navigation className="h-3.5 w-3.5 text-emerald-600" />
              Navigate to Stop {safeSelectedStopIdx + 1}
              <ExternalLink className="h-3 w-3 text-slate-400" />
            </a>
          </div>

          {/* Medicines to collect at this stop */}
          <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3.5 space-y-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 block">
              Medicines to collect at this stop ({activeStop.items.length})
            </span>
            <div className="divide-y divide-slate-200/60">
              {activeStop.items.map((item: QuotedItem, idx: number) => (
                <div
                  key={item.quoted_medicine_id + idx}
                  className="py-1.5 flex items-center justify-between text-xs"
                >
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    <span className="font-semibold text-slate-800">
                      {item.quoted_brand_name}
                    </span>
                    {item.is_alternative && (
                      <span className="rounded bg-emerald-100 px-1.5 py-0.2 text-[10px] font-semibold text-emerald-800">
                        Generic Substitute
                      </span>
                    )}
                    {item.is_jan_aushadhi && (
                      <span className="rounded bg-indigo-100 px-1.5 py-0.2 text-[10px] font-semibold text-indigo-800">
                        Jan Aushadhi
                      </span>
                    )}
                  </div>
                  <span className="font-bold text-slate-900">
                    ₹{item.final_price.toFixed(2)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Master Multi-Stop Route Action Bar */}
          <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-100">
            <div className="text-xs text-slate-500">
              {isMultiStop ? (
                <span>
                  Visiting <strong>{orderedStops.length} pharmacies</strong> in sequence saves travel time and guarantees 100% prescription fulfillment.
                </span>
              ) : (
                <span>
                  Single pharmacy fulfills 100% of your cart in one trip.
                </span>
              )}
            </div>

            {isMultiStop ? (
              <div className="flex flex-wrap items-center gap-2">
                {routeResult.segments.map((seg) => (
                  <a
                    key={seg.segmentIndex}
                    href={seg.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white shadow-md hover:bg-emerald-700 transition-all cursor-pointer"
                  >
                    <RouteIcon className="h-4 w-4" />
                    {routeResult.hasMultipleSegments
                      ? `Navigate ${seg.label}`
                      : "Navigate All Stops (Google Maps)"}
                    <ExternalLink className="h-3.5 w-3.5 opacity-80" />
                  </a>
                ))}
              </div>
            ) : (
              <a
                href={routeResult.primaryUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white shadow-md hover:bg-emerald-700 transition-all cursor-pointer"
              >
                <Navigation className="h-4 w-4" />
                Navigate to Pharmacy (Google Maps)
                <ExternalLink className="h-3.5 w-3.5 opacity-80" />
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
