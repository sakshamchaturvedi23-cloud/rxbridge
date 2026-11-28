/**
 * src/lib/clinical/file-validator.ts
 *
 * RxBridge Prescription File Security & Format Validator.
 *
 * Responsibilities:
 * 1. Validates allowed prescription formats: JPEG (.jpg, .jpeg), PNG (.png), and PDF (.pdf).
 * 2. Enforces 4 MB maximum file size limit (matching Vercel serverless / Next.js body thresholds).
 * 3. Inspects binary magic numbers (file signatures) to prevent malicious or renamed executable uploads.
 * 4. Provides human-readable error messages and formatting helpers.
 *
 * Owner: P2 (AI Extraction, Clinical Rules & Data Owner)
 * Branch: p3-implementation
 */

export const MAX_PRESCRIPTION_FILE_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB

export type SupportedPrescriptionFormat = "jpeg" | "png" | "pdf";

export interface FileValidationResult {
  isValid: boolean;
  format: SupportedPrescriptionFormat | null;
  mimeType: string | null;
  fileSizeBytes: number;
  fileSizeFormatted: string;
  fileName: string;
  errorMessage?: string;
}

/**
 * Formats byte size into human-readable string (e.g. "1.2 MB" or "840 KB").
 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Validates binary header bytes against standard magic numbers:
 * - JPEG: FF D8 FF
 * - PNG:  89 50 4E 47 0D 0A 1A 0A
 * - PDF:  25 50 44 46 (%PDF)
 */
export function detectFormatFromMagicBytes(
  bytes: Uint8Array | ArrayBuffer
): SupportedPrescriptionFormat | null {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 4) return null;

  // JPEG signature: FF D8 FF
  if (u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) {
    return "jpeg";
  }

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    u8.length >= 8 &&
    u8[0] === 0x89 &&
    u8[1] === 0x50 &&
    u8[2] === 0x4e &&
    u8[3] === 0x47 &&
    u8[4] === 0x0d &&
    u8[5] === 0x0a &&
    u8[6] === 0x1a &&
    u8[7] === 0x0a
  ) {
    return "png";
  }

  // PDF signature: 25 50 44 46 ("%PDF")
  if (u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46) {
    return "pdf";
  }

  return null;
}

/**
 * Inspects a file's name, size, and header bytes to validate prescription eligibility.
 */
export function validatePrescriptionFile(
  fileName: string,
  fileSizeBytes: number,
  headerBytes?: Uint8Array | ArrayBuffer | null
): FileValidationResult {
  const cleanName = fileName.trim();
  const lowerName = cleanName.toLowerCase();
  const formattedSize = formatFileSize(fileSizeBytes);

  // 1. File size check
  if (fileSizeBytes <= 0) {
    return {
      isValid: false,
      format: null,
      mimeType: null,
      fileSizeBytes,
      fileSizeFormatted: formattedSize,
      fileName: cleanName,
      errorMessage: "The selected file is empty (0 bytes). Please upload a valid prescription document.",
    };
  }

  if (fileSizeBytes > MAX_PRESCRIPTION_FILE_SIZE_BYTES) {
    return {
      isValid: false,
      format: null,
      mimeType: null,
      fileSizeBytes,
      fileSizeFormatted: formattedSize,
      fileName: cleanName,
      errorMessage: `File size (${formattedSize}) exceeds the 4 MB limit. Please take a clear photo or compress the document before uploading.`,
    };
  }

  // 2. Extension check
  const extMatch = lowerName.match(/\.([a-z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : "";
  const allowedExtensions: Record<string, SupportedPrescriptionFormat> = {
    jpg: "jpeg",
    jpeg: "jpeg",
    png: "png",
    pdf: "pdf",
  };

  const expectedFormat = allowedExtensions[ext] ?? null;
  if (!expectedFormat) {
    return {
      isValid: false,
      format: null,
      mimeType: null,
      fileSizeBytes,
      fileSizeFormatted: formattedSize,
      fileName: cleanName,
      errorMessage: `Unsupported file extension (.${ext || "unknown"}). Only JPG, JPEG, PNG images and PDF documents are supported.`,
    };
  }

  // 3. Binary magic bytes check (if header bytes provided)
  if (headerBytes) {
    const magicFormat = detectFormatFromMagicBytes(headerBytes);
    if (!magicFormat) {
      return {
        isValid: false,
        format: null,
        mimeType: null,
        fileSizeBytes,
        fileSizeFormatted: formattedSize,
        fileName: cleanName,
        errorMessage: "File content does not match a valid JPEG, PNG, or PDF format. Executable and corrupted files are strictly rejected.",
      };
    }

    if (magicFormat !== expectedFormat) {
      return {
        isValid: false,
        format: null,
        mimeType: null,
        fileSizeBytes,
        fileSizeFormatted: formattedSize,
        fileName: cleanName,
        errorMessage: `File extension (.${ext}) does not match actual binary content (${magicFormat.toUpperCase()}). Please upload an authentic document.`,
      };
    }
  }

  const mimeMap: Record<SupportedPrescriptionFormat, string> = {
    jpeg: "image/jpeg",
    png: "image/png",
    pdf: "application/pdf",
  };

  return {
    isValid: true,
    format: expectedFormat,
    mimeType: mimeMap[expectedFormat],
    fileSizeBytes,
    fileSizeFormatted: formattedSize,
    fileName: cleanName,
  };
}
