/**
 * src/lib/optimizer/distance.ts
 *
 * Geographic distance calculations and route distance aggregation for RxBridge optimizer.
 * Uses the spherical Haversine formula with WGS84 coordinates and Earth radius = 6371 km.
 *
 * Owner: P3 (Shops, Optimizer & Pharmacist Operations Owner)
 * Scope: Coordinate validation, pairwise distance, and 1-to-2 stop route distance.
 */

import type { Coordinate } from "./types";

export type { Coordinate };

/** Earth radius in kilometers according to the WGS84 standard spherical approximation */
export const EARTH_RADIUS_KM = 6371;

/** Conversion factor from degrees to radians */
const DEG_TO_RAD = Math.PI / 180;

/**
 * Validates whether latitude and longitude form a valid WGS84 geographic coordinate.
 * Must be finite numbers with -90 <= lat <= 90 and -180 <= lng <= 180.
 *
 * @param lat - Latitude in decimal degrees
 * @param lng - Longitude in decimal degrees
 * @returns true if both lat and lng are valid finite numbers within bounds
 */
export function isValidCoordinate(lat: number, lng: number): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Internal helper to validate a coordinate and throw descriptive errors if invalid.
 */
function assertValidCoordinate(lat: number, lng: number, label: string): void {
  if (typeof lat !== "number" || !Number.isFinite(lat)) {
    throw new TypeError(
      `Invalid latitude for ${label}: expected a finite number, received ${String(lat)} (${typeof lat})`
    );
  }
  if (lat < -90 || lat > 90) {
    throw new RangeError(
      `Latitude out of range for ${label}: expected between -90 and 90, received ${lat}`
    );
  }
  if (typeof lng !== "number" || !Number.isFinite(lng)) {
    throw new TypeError(
      `Invalid longitude for ${label}: expected a finite number, received ${String(lng)} (${typeof lng})`
    );
  }
  if (lng < -180 || lng > 180) {
    throw new RangeError(
      `Longitude out of range for ${label}: expected between -180 and 180, received ${lng}`
    );
  }
}

/**
 * Calculates the great-circle distance between two geographic coordinates using the Haversine formula.
 *
 * Formula:
 *   Δlat = (lat2 - lat1) * (π / 180)
 *   Δlng = (lng2 - lng1) * (π / 180)
 *   a = sin²(Δlat / 2) + cos(lat1 * π / 180) * cos(lat2 * π / 180) * sin²(Δlng / 2)
 *   c = 2 * atan2(√a, √(1 - a))
 *   d = R * c  (where R = 6371 km)
 *
 * Guarantees:
 * - Throws descriptive TypeError / RangeError if any coordinate is invalid, NaN, or out of range.
 * - Returns exactly 0 for identical coordinates without floating-point artifacts.
 * - Retains full double-precision floating-point accuracy without premature rounding.
 *
 * @param lat1 - Latitude of starting point in decimal degrees [-90, 90]
 * @param lng1 - Longitude of starting point in decimal degrees [-180, 180]
 * @param lat2 - Latitude of destination point in decimal degrees [-90, 90]
 * @param lng2 - Longitude of destination point in decimal degrees [-180, 180]
 * @returns Distance in kilometers (full floating-point precision)
 */
export function calculateHaversineDistance(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  assertValidCoordinate(lat1, lng1, "start coordinate (point 1)");
  assertValidCoordinate(lat2, lng2, "destination coordinate (point 2)");

  // Fast path: exact same coordinate returns 0 immediately
  if (lat1 === lat2 && lng1 === lng2) {
    return 0;
  }

  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLng = (lng2 - lng1) * DEG_TO_RAD;

  const lat1Rad = lat1 * DEG_TO_RAD;
  const lat2Rad = lat2 * DEG_TO_RAD;

  const sinHalfDLat = Math.sin(dLat / 2);
  const sinHalfDLng = Math.sin(dLng / 2);

  const a =
    sinHalfDLat * sinHalfDLat +
    Math.cos(lat1Rad) * Math.cos(lat2Rad) * sinHalfDLng * sinHalfDLng;

  // Clamp 'a' to [0, 1] to prevent potential domain errors in Math.sqrt due to floating-point imprecision
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));

  return EARTH_RADIUS_KM * c;
}

/**
 * Calculates the total route distance from the user location through ordered pharmacy stops.
 *
 * Route sequence:
 * - 1 Stop: User -> Stop 1
 * - 2 Stops: User -> Stop 1 -> Stop 2
 *
 * Constraints:
 * - Exactly 1 or 2 pharmacy stops are supported.
 * - Empty stop array is rejected with a RangeError.
 * - More than 2 stops is rejected with a RangeError.
 * - All coordinates are strictly validated.
 * - Keeps full double-precision floating-point precision without premature rounding.
 *
 * @param userCoords - Starting coordinate of the patient
 * @param stopCoords - Array of 1 or 2 pharmacy stop coordinates in traversal order
 * @returns Total route distance in kilometers (full floating-point precision)
 */
export function calculateRouteDistance(
  userCoords: Coordinate,
  stopCoords: Coordinate[]
): number {
  if (!userCoords || typeof userCoords !== "object") {
    throw new TypeError("userCoords must be a valid Coordinate object");
  }
  assertValidCoordinate(userCoords.lat, userCoords.lng, "userCoords");

  if (!Array.isArray(stopCoords)) {
    throw new TypeError("stopCoords must be an array of Coordinate objects");
  }

  if (stopCoords.length === 0) {
    throw new RangeError("Route must have at least one stop (received 0 stops)");
  }

  if (stopCoords.length > 2) {
    throw new RangeError(
      `Route cannot exceed two pharmacy stops (received ${stopCoords.length} stops)`
    );
  }

  for (let i = 0; i < stopCoords.length; i++) {
    const stop = stopCoords[i];
    if (!stop || typeof stop !== "object") {
      throw new TypeError(`stopCoords[${i}] must be a valid Coordinate object`);
    }
    assertValidCoordinate(stop.lat, stop.lng, `stopCoords[${i}]`);
  }

  // Leg 1: User -> Stop 1
  const leg1Distance = calculateHaversineDistance(
    userCoords.lat,
    userCoords.lng,
    stopCoords[0].lat,
    stopCoords[0].lng
  );

  // Single stop route
  if (stopCoords.length === 1) {
    return leg1Distance;
  }

  // Leg 2: Stop 1 -> Stop 2
  const leg2Distance = calculateHaversineDistance(
    stopCoords[0].lat,
    stopCoords[0].lng,
    stopCoords[1].lat,
    stopCoords[1].lng
  );

  return leg1Distance + leg2Distance;
}
