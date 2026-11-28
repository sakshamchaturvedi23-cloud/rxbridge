import "server-only";
import { inflateSync } from "node:zlib";

export const MAX_PDF_PAGES = 5;

export interface PdfInspectionResult {
    isValid: boolean;
    pageCount: number;
    isEncrypted: boolean;
    text: string;
    errorMessage?: string;
}

/**
 * Parses and extracts text content and metadata from a PDF buffer in a pure-Node.js, zero-dependency environment.
 * Handles:
 * - Encryption detection (/Encrypt)
 * - Page count limits (up to 5 pages)
 * - FlateDecode zlib stream decompression
 * - Standard text operator parsing (Tj, TJ, ')
 */
export function inspectPdfDocument(
    buffer: Uint8Array | Buffer | ArrayBuffer
): PdfInspectionResult {
    const nodeBuf = Buffer.isBuffer(buffer)
        ? buffer
        : Buffer.from(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));

    if (nodeBuf.length < 8) {
        return {
            isValid: false,
            pageCount: 0,
            isEncrypted: false,
            text: "",
            errorMessage: "File is too small to be a valid PDF document.",
        };
    }

    // Header verification: %PDF-
    const header = nodeBuf.subarray(0, 1024).toString("latin1");
    if (!header.startsWith("%PDF-")) {
        return {
            isValid: false,
            pageCount: 0,
            isEncrypted: false,
            text: "",
            errorMessage: "Document header does not start with valid %PDF- marker.",
        };
    }

    const rawStr = nodeBuf.toString("latin1");

    // Encrypted PDF detection: /Encrypt dictionary
    if (/\/Encrypt\b/.test(rawStr)) {
        return {
            isValid: false,
            pageCount: 0,
            isEncrypted: true,
            text: "",
            errorMessage:
                "The uploaded PDF is password-protected or encrypted. Please upload an unencrypted prescription document or image.",
        };
    }

    // Count pages: count /Type\s*\/Page\b (excluding /Pages)
    const pageMatches = rawStr.match(/\/Type\s*\/Page\b/g);
    let pageCount = pageMatches ? pageMatches.length : 1;

    // Fallback: check /Count in /Pages dictionary
    const countMatch = rawStr.match(/\/Pages[\s\S]*?\/Count\s+(\d+)/);
    if (countMatch) {
        const parsedCount = Number.parseInt(countMatch[1], 10);
        if (Number.isFinite(parsedCount) && parsedCount > 0) {
            pageCount = Math.max(pageCount, parsedCount);
        }
    }

    if (pageCount > MAX_PDF_PAGES) {
        return {
            isValid: false,
            pageCount,
            isEncrypted: false,
            text: "",
            errorMessage: `Prescription PDF has ${pageCount} pages, which exceeds the maximum limit of ${MAX_PDF_PAGES} pages. Please upload only prescription pages.`,
        };
    }

    // Extract text from stream blocks
    const textChunks: string[] = [];
    const streamRegex = /stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g;
    let match: RegExpExecArray | null;



    while ((match = streamRegex.exec(rawStr)) !== null) {
        const rawStream = match[1];
        let streamText = rawStream;

        // Check if stream was compressed with FlateDecode
        const objHeader = rawStr.substring(Math.max(0, match.index - 300), match.index);
        if (objHeader.includes("/FlateDecode")) {
            try {
                const streamBuffer = Buffer.from(rawStream, "latin1");
                const decompressed = inflateSync(streamBuffer);
                streamText = decompressed.toString("latin1");
            } catch {
                // Not a standard flate stream (e.g. image stream), continue
                continue;
            }
        }

        // Extract text in BT ... ET blocks
        const btMatches = streamText.match(/BT[\s\S]*?ET/g);
        if (btMatches) {
            for (const block of btMatches) {
                // Match string literals in (...) Tj
                const tjMatches = block.match(/\(([\s\S]*?)\)\s*Tj/g);
                if (tjMatches) {
                    for (const item of tjMatches) {
                        const inner = item.replace(/^\(/, "").replace(/\)\s*Tj$/, "").trim();
                        if (inner) textChunks.push(inner);
                    }
                }
                // Match array strings in [...] TJ
                const tjArrMatches = block.match(/\[([\s\S]*?)\]\s*TJ/g);
                if (tjArrMatches) {
                    for (const item of tjArrMatches) {
                        const strParts = item.match(/\(([\s\S]*?)\)/g);
                        if (strParts) {
                            const joined = strParts.map((p) => p.slice(1, -1)).join("");
                            if (joined.trim()) textChunks.push(joined.trim());
                        }
                    }
                }
            }
        }
    }

    const extractedText = textChunks.join(" ").replace(/\s+/g, " ").trim();

    return {
        isValid: true,
        pageCount,
        isEncrypted: false,
        text: extractedText,
    };
}
