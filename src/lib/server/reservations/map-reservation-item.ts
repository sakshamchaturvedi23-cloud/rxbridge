/**
 * src/lib/server/reservations/map-reservation-item.ts
 *
 * Dedicated Server-Only Module for Reservation Line-Item Ingestion & Mapping.
 */

import "server-only";

export {
  buildServerClinicalContext,
  mapReservationItemToDbInsert,
  type ClinicalVerificationContext,
  type TrustedMedicineRecord,
  type TrustedPrescriptionRecord,
} from "./reservation-mapping-core";
