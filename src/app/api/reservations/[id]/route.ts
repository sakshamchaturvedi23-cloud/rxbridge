/**
 * src/app/api/reservations/[id]/route.ts
 *
 * GET   /api/reservations/[id] - Patient-authenticated read of reservation status, line items, and history.
 * PATCH /api/reservations/[id] - Patient-authenticated cancellation or substitute approval/rejection.
 */

import { NextRequest } from "next/server";
import {
  handleGetPatientReservation,
  handlePatientUpdateReservation,
} from "@/lib/pharmacist/reservation-handlers";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return handleGetPatientReservation(id);
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const rawBody = await request.json().catch(() => null);
  return handlePatientUpdateReservation(id, rawBody);
}
