/**
 * src/lib/routing/multi-stop-router.ts
 *
 * RxBridge P3 Phase 2 - Multi-Stop Route Optimizer & Google Maps Navigation Engine.
 *
 * Responsibilities:
 * 1. Deterministic nearest-neighbour multi-stop route ordering from patient coordinates.
 * 2. Generation of universal Google Maps Directions URLs for individual pharmacy stops.
 * 3. Generation of complete multi-stop Google Maps Directions URLs with waypoints.
 * 4. Safe segmentation for Google Maps waypoint limit boundaries (max 9 waypoints / 10 stops).
 * 5. Strict preservation of fulfillment allocations, medicine items, quantities, and pricing.
 *
 * Owner: P3 (Shops, Optimizer & Pharmacist Operations Owner)
 * Branch: p3-implementation
 */

import type { PlanStop } from "../../types/contracts";

export interface RouteSegment {
  segmentIndex: number;
  label: string;
  url: string;
  stops: PlanStop[];
  isSingleStop: boolean;
}

export interface MultiStopRouteResult {
  orderedStops: PlanStop[];
  primaryUrl: string;
  segments: RouteSegment[];
  hasMultipleSegments: boolean;
  totalStops: number;
  patientOriginAvailable: boolean;
  originDescription: string;
}

/**
 * Validates whether latitude and longitude are valid finite geographic coordinates.
 */
export function isValidCoordinate(lat?: number | null, lng?: number | null): boolean {
  if (typeof lat !== "number" || typeof lng !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

/**
 * Calculates the great-circle Haversine distance between two coordinates in kilometers.
 */
export function calculateHaversineDistance(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  if (lat1 === lat2 && lng1 === lng2) return 0;

  const R = 6371; // Earth's mean radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Deterministically orders pharmacy stops using a greedy Nearest-Neighbour sequence.
 *
 * Algorithm:
 * 1. Start from patient coordinates if valid; otherwise start from the first stop with coordinates.
 * 2. At each step, find the unvisited stop with minimum Haversine distance to the current position.
 * 3. Tie-breaking:
 *    a. Distance asc (tolerance 1e-6 km)
 *    b. shop_id asc (lexicographical)
 *    c. shop_name asc (lexicographical)
 * 4. Move to selected stop and repeat until all stops are visited.
 * 5. Stops without valid coordinates are deterministically appended at the end by shop_id / address.
 *
 * Invariant: Preserves ALL stops, items, and pricing without omission, duplication, or alteration.
 */
export function orderStopsNearestNeighbour(
  stops: readonly PlanStop[],
  startLat?: number | null,
  startLng?: number | null
): PlanStop[] {
  if (!stops || stops.length <= 1) {
    return stops ? [...stops] : [];
  }

  const unvisitedWithCoords: PlanStop[] = [];
  const stopsWithoutCoords: PlanStop[] = [];

  for (const s of stops) {
    if (isValidCoordinate(s.lat, s.lng)) {
      unvisitedWithCoords.push(s);
    } else {
      stopsWithoutCoords.push(s);
    }
  }

  const ordered: PlanStop[] = [];
  let hasCurrentPos = isValidCoordinate(startLat, startLng);
  let curLat = hasCurrentPos ? (startLat as number) : 0;
  let curLng = hasCurrentPos ? (startLng as number) : 0;

  // If patient coordinates are not available, bootstrap from the first stop with coordinates
  if (!hasCurrentPos && unvisitedWithCoords.length > 0) {
    // Deterministic seed: sort initial list by shop_id to select the starting seed
    unvisitedWithCoords.sort((a, b) => a.shop_id.localeCompare(b.shop_id));
    const firstStop = unvisitedWithCoords.shift()!;
    ordered.push(firstStop);
    curLat = firstStop.lat;
    curLng = firstStop.lng;
    hasCurrentPos = true;
  }

  while (unvisitedWithCoords.length > 0) {
    let bestIdx = 0;
    let bestDist = calculateHaversineDistance(
      curLat,
      curLng,
      unvisitedWithCoords[0].lat,
      unvisitedWithCoords[0].lng
    );

    for (let i = 1; i < unvisitedWithCoords.length; i++) {
      const candidate = unvisitedWithCoords[i];
      const dist = calculateHaversineDistance(curLat, curLng, candidate.lat, candidate.lng);

      const diff = dist - bestDist;
      if (diff < -1e-6) {
        bestDist = dist;
        bestIdx = i;
      } else if (Math.abs(diff) <= 1e-6) {
        // Deterministic tie-break
        const cmp = candidate.shop_id.localeCompare(unvisitedWithCoords[bestIdx].shop_id);
        if (cmp < 0) {
          bestDist = dist;
          bestIdx = i;
        } else if (cmp === 0) {
          if (candidate.shop_name.localeCompare(unvisitedWithCoords[bestIdx].shop_name) < 0) {
            bestDist = dist;
            bestIdx = i;
          }
        }
      }
    }

    const nextStop = unvisitedWithCoords.splice(bestIdx, 1)[0];
    ordered.push(nextStop);
    curLat = nextStop.lat;
    curLng = nextStop.lng;
  }

  // Deterministically sort stops without coordinates by shop_id
  if (stopsWithoutCoords.length > 0) {
    stopsWithoutCoords.sort((a, b) => a.shop_id.localeCompare(b.shop_id));
    ordered.push(...stopsWithoutCoords);
  }

  return ordered;
}

/**
 * Builds a Google Maps Directions destination parameter string.
 * Prefers `${lat},${lng}` when coordinates are valid, otherwise falls back to encoded address or name.
 */
export function formatLocationParam(stop: PlanStop): string {
  if (isValidCoordinate(stop.lat, stop.lng)) {
    return `${stop.lat},${stop.lng}`;
  }
  const cleanAddress = stop.address?.trim() || stop.shop_name?.trim();
  return cleanAddress;
}

/**
 * Builds an individual Google Maps navigation URL for a single pharmacy stop.
 * Uses Universal Cross-Platform Google Maps Directions URL format:
 * `https://www.google.com/maps/dir/?api=1&origin=<origin>&destination=<destination>&travelmode=driving`
 */
export function buildSingleStopGoogleMapsUrl(
  stop: PlanStop,
  userLat?: number | null,
  userLng?: number | null
): string {
  const params = new URLSearchParams();
  params.set("api", "1");

  if (isValidCoordinate(userLat, userLng)) {
    params.set("origin", `${userLat},${userLng}`);
  }

  params.set("destination", formatLocationParam(stop));
  params.set("travelmode", "driving");

  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/**
 * Google Maps Universal URL Directions parameters support a maximum of 9 waypoints
 * (plus 1 origin and 1 destination, yielding a maximum single-route capacity of 10 stops).
 */
export const GOOGLE_MAPS_MAX_WAYPOINTS = 9;

/**
 * Generates an optimized multi-stop Google Maps navigation route for a plan's pharmacy stops.
 *
 * Features:
 * 1. Orders stops nearest-neighbour from patient coordinates.
 * 2. If <= 10 stops, constructs a single complete URL with origin, ordered waypoints, and destination.
 * 3. If > 10 stops, splits into sequential linked route segments (e.g. Leg 1: Stops 1–10, Leg 2: Stops 10–19).
 * 4. Ensures every pharmacy stop is covered without omissions or duplicates.
 */
export function buildMultiStopGoogleMapsRoute(
  stops: readonly PlanStop[],
  userLat?: number | null,
  userLng?: number | null
): MultiStopRouteResult {
  const orderedStops = orderStopsNearestNeighbour(stops, userLat, userLng);
  const patientOriginAvailable = isValidCoordinate(userLat, userLng);
  const originDescription = patientOriginAvailable
    ? `Patient Location (${(userLat as number).toFixed(4)}, ${(userLng as number).toFixed(4)})`
    : "Current Device Location";

  if (orderedStops.length === 0) {
    return {
      orderedStops: [],
      primaryUrl: "https://www.google.com/maps/dir/?api=1",
      segments: [],
      hasMultipleSegments: false,
      totalStops: 0,
      patientOriginAvailable,
      originDescription,
    };
  }

  // Single stop: direct route without waypoints
  if (orderedStops.length === 1) {
    const singleUrl = buildSingleStopGoogleMapsUrl(orderedStops[0], userLat, userLng);
    const singleSegment: RouteSegment = {
      segmentIndex: 1,
      label: `Stop 1: ${orderedStops[0].shop_name}`,
      url: singleUrl,
      stops: [orderedStops[0]],
      isSingleStop: true,
    };

    return {
      orderedStops,
      primaryUrl: singleUrl,
      segments: [singleSegment],
      hasMultipleSegments: false,
      totalStops: 1,
      patientOriginAvailable,
      originDescription,
    };
  }

  // Multi-stop route (orderedStops.length >= 2)
  // Max stops per single URL = 1 (destination) + GOOGLE_MAPS_MAX_WAYPOINTS = 10
  const maxStopsPerSegment = GOOGLE_MAPS_MAX_WAYPOINTS + 1; // 10

  if (orderedStops.length <= maxStopsPerSegment) {
    const params = new URLSearchParams();
    params.set("api", "1");

    if (patientOriginAvailable) {
      params.set("origin", `${userLat},${userLng}`);
    }

    const waypoints = orderedStops.slice(0, -1).map(formatLocationParam);
    const destination = formatLocationParam(orderedStops[orderedStops.length - 1]);

    params.set("waypoints", waypoints.join("|"));
    params.set("destination", destination);
    params.set("travelmode", "driving");

    const fullUrl = `https://www.google.com/maps/dir/?${params.toString()}`;
    const segment: RouteSegment = {
      segmentIndex: 1,
      label: `Complete Route (${orderedStops.length} Stops)`,
      url: fullUrl,
      stops: [...orderedStops],
      isSingleStop: false,
    };

    return {
      orderedStops,
      primaryUrl: fullUrl,
      segments: [segment],
      hasMultipleSegments: false,
      totalStops: orderedStops.length,
      patientOriginAvailable,
      originDescription,
    };
  }

  // If stops exceed Google Maps waypoint limitations (> 10 stops), split into sequential segments
  const segments: RouteSegment[] = [];
  let currentStartIdx = 0;
  let segmentNum = 1;

  while (currentStartIdx < orderedStops.length) {
    // Each segment takes up to maxStopsPerSegment
    const segmentStops = orderedStops.slice(
      currentStartIdx,
      currentStartIdx + maxStopsPerSegment
    );
    const params = new URLSearchParams();
    params.set("api", "1");

    if (currentStartIdx === 0 && patientOriginAvailable) {
      params.set("origin", `${userLat},${userLng}`);
    } else if (currentStartIdx > 0) {
      // Connects from the last visited pharmacy of previous segment
      params.set("origin", formatLocationParam(orderedStops[currentStartIdx - 1]));
    }

    const waypoints = segmentStops.slice(0, -1).map(formatLocationParam);
    const destination = formatLocationParam(segmentStops[segmentStops.length - 1]);

    if (waypoints.length > 0) {
      params.set("waypoints", waypoints.join("|"));
    }
    params.set("destination", destination);
    params.set("travelmode", "driving");

    const segUrl = `https://www.google.com/maps/dir/?${params.toString()}`;
    const startStopNum = currentStartIdx + 1;
    const endStopNum = currentStartIdx + segmentStops.length;

    segments.push({
      segmentIndex: segmentNum,
      label: `Leg ${segmentNum}: Stops ${startStopNum}–${endStopNum} (${segmentStops[0].shop_name} → ${segmentStops[segmentStops.length - 1].shop_name})`,
      url: segUrl,
      stops: segmentStops,
      isSingleStop: segmentStops.length === 1,
    });

    currentStartIdx += maxStopsPerSegment;
    segmentNum++;
  }

  return {
    orderedStops,
    primaryUrl: segments[0].url,
    segments,
    hasMultipleSegments: true,
    totalStops: orderedStops.length,
    patientOriginAvailable,
    originDescription,
  };
}
