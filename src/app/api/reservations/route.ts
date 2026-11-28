/**
 * src/app/api/reservations/route.ts
 *
 * GET  /api/reservations - Patient-authenticated list of their reservations.
 * POST /api/reservations - Patient-side integration bridge matching `CreateReservationRequest`.
 */

import { NextRequest } from "next/server";
import {
  handleCreatePatientReservation,
  handleListPatientReservations,
} from "@/lib/pharmacist/reservation-handlers";

export async function GET() {
  return handleListPatientReservations();
}

export async function POST(request: NextRequest) {
  const rawBody = await request.json().catch(() => null);
  return handleCreatePatientReservation(rawBody);
}
