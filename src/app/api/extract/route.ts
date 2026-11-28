import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { buildCompositionKey } from "@/lib/clinical/normalize";
import { isNtiComposition, isScheduleHComposition } from "@/lib/clinical/nti-list";
import { findDemoPrescriptionCache, toDemoExtractResponse } from "@/lib/clinical/demo-cache";
import {
  findFuzzyMedicineMatches,
  stripDosageFormPrefixes,
  type CandidateMedicine,
} from "@/lib/clinical/fuzzy-match";
import {
  buildAliasLookupMap,
  extractBrandSearchCandidates,
  resolveDemoItemsWithCatalog,
  selectBestPrefixMatch,
} from "@/lib/clinical/ocr-matching";
import { evaluatePrescriptionSafety } from "@/lib/clinical/safety-check";
import { validatePrescriptionFile } from "@/lib/clinical/file-validator";
import { inspectPdfDocument } from "@/lib/clinical/pdf-inspector.server";
import type {
  ConfidenceLevel,
  ExtractResponse,
  ExtractedMedicineItem,
  MedicineMatchStatus,
  MedicineSuggestion,
} from "@/types/contracts";
import type { Json } from "@/types/database.types";

export const maxDuration = 60;

const extractRequestSchema = z.object({
  storage_path: z.string().min(1, "storage_path is required"),
  image_hash: z.string().optional(),
});

const ocrMedicineItemSchema = z.object({
  raw_name: z.string().default("Unknown Medicine"),
  strength: z.string().nullable().optional(),
  dosage_form: z.string().nullable().optional(),
  dosage_instructions: z.string().nullable().optional(),
  frequency: z.string().nullable().optional(),
  duration: z.string().nullable().optional(),
  quantity: z.number().nullable().optional(),
  quantity_unit: z.string().nullable().optional(),
  confidence: z.enum(["high", "amber"]).catch("amber"),
});

const ocrResponseSchema = z.object({
  patient_name: z.string().nullable().optional(),
  doctor_name: z.string().nullable().optional(),
  prescription_date: z.string().nullable().optional(),
  medicines: z.array(ocrMedicineItemSchema).default([]),
});

/**
 * Checks whether the extracted prescription date is within the last 6 months.
 */
function checkDateValid(dateString: string | null | undefined): boolean | null {
  if (!dateString) return null;
  const parsedDate = new Date(dateString);
  if (isNaN(parsedDate.getTime())) return null;

  const now = new Date();
  const sixMonthsAgo = new Date();
  sixMonthsAgo.setMonth(now.getMonth() - 6);

  const tomorrow = new Date();
  tomorrow.setDate(now.getDate() + 1);

  return parsedDate >= sixMonthsAgo && parsedDate <= tomorrow;
}

/**
 * Compares patient full name from user profile against the extracted name from prescription.
 */
function checkPatientNameMatch(
  userFullName: string | null | undefined,
  extractedName: string | null | undefined
): boolean | null {
  if (!userFullName || !extractedName) return null;

  const cleanUser = userFullName.toLowerCase().replace(/[^a-z0-9\s]/g, " ").trim();
  const cleanExtracted = extractedName.toLowerCase().replace(/[^a-z0-9\s]/g, " ").trim();
  if (!cleanUser || !cleanExtracted) return null;

  if (cleanUser === cleanExtracted) return true;

  const userTokens = cleanUser.split(/\s+/).filter(Boolean);
  const extractedTokens = cleanExtracted.split(/\s+/).filter(Boolean);

  // Consider it a match if at least one meaningful token (length >= 3) overlaps
  return extractedTokens.some(
    (token) => token.length >= 3 && userTokens.includes(token)
  );
}

/**
 * Robustly parses JSON from LLM outputs, handling:
 * - Plain raw JSON
 * - Markdown fenced blocks (```json ... ``` or ``` ... ```)
 * - Leading/trailing conversational text or preamble
 */
function extractJsonFromLlmResponse(raw: string): unknown {
  const trimmed = raw.trim();

  // 1. Direct parse attempt
  try {
    return JSON.parse(trimmed);
  } catch {
    // continue
  }

  // 2. Extract from markdown code fence ```json ... ``` or ``` ... ```
  const codeBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (codeBlockMatch) {
    try {
      return JSON.parse(codeBlockMatch[1].trim());
    } catch {
      // continue
    }
  }

  // 3. Extract from first '{' to last '}'
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    const candidate = trimmed.slice(firstBrace, lastBrace + 1).trim();
    try {
      return JSON.parse(candidate);
    } catch {
      // continue
    }
  }

  throw new Error("No valid JSON structure found in model response");
}

/**
 * POST /api/extract
 *
 * Extracts medicines and clinical trust checks from uploaded prescription images.
 * Supports:
 * - Deterministic offline demo cache for 5 synthetic demo prescriptions.
 * - Live Vision LLM OCR via OpenAI SDK with fallback and clinical database matching.
 */
export async function POST(request: NextRequest) {
  const contentType = request.headers.get("content-type") || "";

  // 1. Resolve Supabase client: prefer authenticated user, fallback to admin client for guest extraction
  let supabase: Awaited<ReturnType<typeof createClient>> | ReturnType<typeof createAdminClient> =
    createAdminClient();
  let user: { id: string } | null = null;
  try {
    const supabaseUserClient = await createClient();
    const { data: authData } = await supabaseUserClient.auth.getUser();
    if (authData?.user) {
      user = authData.user;
      supabase = supabaseUserClient;
    } else {
      supabase = createAdminClient();
    }
  } catch {
    supabase = createAdminClient();
  }

  // 2. Fetch patient profile for name trust checks and clinical safety evaluation
  let userFullName = "";
  let patientSafetyProfile = {
    allergies: [] as string[],
    chronic_conditions: [] as string[],
    current_meds: [] as string[],
  };

  if (user?.id) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("full_name, allergies, chronic_conditions, current_meds")
      .eq("id", user.id)
      .maybeSingle();

    userFullName = profile?.full_name?.trim() || "";
    patientSafetyProfile = {
      allergies: profile?.allergies ?? [],
      chronic_conditions: profile?.chronic_conditions ?? [],
      current_meds: profile?.current_meds ?? [],
    };
  }

  let storage_path = "";
  let image_hash: string | undefined = undefined;
  let inMemoryDataUrl: string | null = null;
  let inMemoryMimeType: string | null = null;
  let isFileUpload = false;
  let fileBuffer: Buffer | null = null;
  let explicitDemoKey = "";

  // 3. Handle multipart/form-data file uploads
  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData().catch(() => null);
    if (!formData) {
      return NextResponse.json({ error: "Invalid form data payload" }, { status: 400 });
    }

    const file = formData.get("file") as File | null;
    const demoKey = (formData.get("demo_key") as string | null)?.trim() || "";
    explicitDemoKey = demoKey;

    if (!file && !demoKey) {
      return NextResponse.json(
        { error: "No prescription file or demo key provided" },
        { status: 400 }
      );
    }

    if (file) {
      isFileUpload = true;
      const arrayBuffer = await file.arrayBuffer();
      fileBuffer = Buffer.from(arrayBuffer);
      const u8 = new Uint8Array(arrayBuffer).slice(0, 16);
      const validation = validatePrescriptionFile(file.name, file.size, u8);

      if (!validation.isValid) {
        return NextResponse.json(
          { error: validation.errorMessage || "Invalid file" },
          { status: 400 }
        );
      }

      storage_path = file.name;
      image_hash = demoKey || undefined;
      inMemoryMimeType = validation.mimeType || "image/jpeg";
      const base64Data = fileBuffer.toString("base64");
      inMemoryDataUrl = `data:${inMemoryMimeType};base64,${base64Data}`;
    } else {
      storage_path = demoKey;
      image_hash = demoKey;
    }
  } else {
    // 4. Handle JSON requests
    const body = await request.json().catch(() => null);
    const parseResult = extractRequestSchema.safeParse(body);

    if (!parseResult.success) {
      return NextResponse.json(
        { error: "Invalid request payload", details: parseResult.error.format() },
        { status: 400 }
      );
    }

    storage_path = parseResult.data.storage_path;
    image_hash = parseResult.data.image_hash;

    // For non-demo private storage requests, require authentication and enforce user directory ownership
    const isDemoQuery = Boolean(findDemoPrescriptionCache({ storage_path, image_hash }));
    if (!isDemoQuery) {
      if (!user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (
        storage_path.includes("..") ||
        storage_path.includes("\\") ||
        !storage_path.startsWith(`${user.id}/`)
      ) {
        return NextResponse.json({ error: "Forbidden storage_path" }, { status: 403 });
      }
    }
  }

  // 5. Duplicate check against existing prescriptions for this user
  let isDuplicate = false;
  if (user?.id && image_hash) {
    const { data: existingRx } = await supabase
      .from("prescriptions")
      .select("id")
      .eq("patient_id", user.id)
      .eq("image_hash", image_hash)
      .limit(1);

    if (existingRx && existingRx.length > 0) {
      isDuplicate = true;
    }
  }

  // --------------------------------------------------------------------------
  // 6. Demo Cache Path
  // --------------------------------------------------------------------------
  // Uploaded files NEVER match synthetic demo presets unless demo_key was explicitly passed.
  const matchedDemo = isFileUpload
    ? (explicitDemoKey ? findDemoPrescriptionCache({ demo_key: explicitDemoKey }) : null)
    : findDemoPrescriptionCache({ storage_path, image_hash, demo_key: explicitDemoKey || undefined });
  if (matchedDemo) {
    const effectiveHash = image_hash || matchedDemo.image_hash;

    // Check duplicate using demo hash if not already checked
    if (!isDuplicate && effectiveHash && user) {
      const { data: existingRx } = await supabase
        .from("prescriptions")
        .select("id")
        .eq("patient_id", user.id)
        .eq("image_hash", effectiveHash)
        .limit(1);

      if (existingRx && existingRx.length > 0) {
        isDuplicate = true;
      }
    }

    const patientNameMatch = checkPatientNameMatch(userFullName, matchedDemo.patient_name);
    const dateValid = checkDateValid(matchedDemo.prescription_date) ?? matchedDemo.trust_checks.date_valid;

    // Resolve demo items against catalog medicines when available (preserves offline fallback if unavailable)
    let resolvedDemoSeedItems: ExtractedMedicineItem[] = [...matchedDemo.items];
    try {
      const demoQueries = matchedDemo.items
        .map((it) => extractBrandSearchCandidates(it.brand_name).prefixToken)
        .filter((t): t is string => Boolean(t));

      if (demoQueries.length > 0) {
        const orFilter = Array.from(new Set(demoQueries))
          .map((t) => `brand_name.ilike.${t}%`)
          .join(",");
        const { data: demoCatalogHits } = await supabase
          .from("medicines")
          .select("id, brand_name, composition_display, composition_key, is_nti, is_schedule_h")
          .or(orFilter)
          .limit(100);

        if (demoCatalogHits && demoCatalogHits.length > 0) {
          resolvedDemoSeedItems = resolveDemoItemsWithCatalog(
            resolvedDemoSeedItems,
            demoCatalogHits as CandidateMedicine[]
          );
        }
      }
    } catch (demoResolveErr) {
      console.warn("⚠️ Demo catalog hydration skipped (offline fallback):", demoResolveErr);
    }

    // Evaluate clinical safety (NTI lock, Schedule H, allergies, chronic conditions, interactions)
    const demoSafetyReport = evaluatePrescriptionSafety(
      resolvedDemoSeedItems.map((item) => ({
        temp_id: item.temp_id,
        medicine_id: item.matched_medicine_id,
        brand_name: item.brand_name,
        composition_display: item.composition_display,
        composition_key: item.composition_key,
        is_nti: item.is_nti,
        is_schedule_h: item.is_schedule_h,
      })),
      patientSafetyProfile
    );

    // Ensure all NTI items strictly keep allow_alternative: false
    const demoItems: ExtractedMedicineItem[] = resolvedDemoSeedItems.map((item, idx) => {
      const safetyEval = demoSafetyReport.items[idx];
      const isNti = Boolean(safetyEval?.is_nti || item.is_nti);
      return {
        ...item,
        is_nti: isNti,
        is_schedule_h: Boolean(safetyEval?.is_schedule_h || item.is_schedule_h),
        allow_alternative: isNti ? false : item.allow_alternative,
        safety_flags: safetyEval?.safety_flags ?? item.safety_flags,
      };
    });

    const computedTrustChecks = {
      date_valid: dateValid,
      patient_name_match: patientNameMatch,
      is_duplicate: isDuplicate,
    };

    // Persist to prescriptions table if authenticated
    let demoPrescriptionId = `demo-${matchedDemo.key}`;
    if (user) {
      const { data: newPrescription, error: insertError } = await supabase
        .from("prescriptions")
        .insert({
          patient_id: user.id,
          image_url: storage_path,
          image_hash: effectiveHash,
          extracted_items: demoItems as unknown as Json,
          trust_checks: computedTrustChecks,
          confirmed_by_patient: false,
        })
        .select("id")
        .single();

      if (insertError) {
        console.warn("⚠️ Failed to persist demo prescription row:", insertError.message);
      } else if (newPrescription?.id) {
        demoPrescriptionId = newPrescription.id;
      }
    }

    const response = toDemoExtractResponse(
      { ...matchedDemo, items: demoItems },
      demoPrescriptionId
    );
    response.trust_checks = computedTrustChecks;

    return NextResponse.json(response);
  }

  // --------------------------------------------------------------------------
  // 7. Live Vision OCR Path (Non-cached)
  // --------------------------------------------------------------------------
  let dataUrl = inMemoryDataUrl;

  if (!dataUrl) {
    // Create short-lived 300s signed URL using admin client
    const adminClient = createAdminClient();
    const objectPath = storage_path.replace(/^prescriptions\//, "");

    const { data: signedData, error: signedError } = await adminClient.storage
      .from("prescriptions")
      .createSignedUrl(objectPath, 300);

    if (signedError || !signedData?.signedUrl) {
      return NextResponse.json(
        { error: `Failed to create signed URL for image: ${signedError?.message || "Storage error"}` },
        { status: 500 }
      );
    }

    // Fetch the image from the signed URL and convert to base64 data URL
    const imageResponse = await fetch(signedData.signedUrl);
    if (!imageResponse.ok) {
      return NextResponse.json(
        { error: `Failed to download image from storage: ${imageResponse.statusText}` },
        { status: 500 }
      );
    }

    const rawContentType = imageResponse.headers.get("content-type") || "image/jpeg";
    let mimeType = rawContentType.split(";")[0].trim() || "image/jpeg";
    if (!mimeType || mimeType === "application/octet-stream") {
      if (objectPath.endsWith(".pdf")) mimeType = "application/pdf";
      else if (objectPath.endsWith(".png")) mimeType = "image/png";
      else if (objectPath.endsWith(".webp")) mimeType = "image/webp";
      else mimeType = "image/jpeg";
    }

    const arrayBuffer = await imageResponse.arrayBuffer();
    fileBuffer = Buffer.from(arrayBuffer);
    const base64Data = fileBuffer.toString("base64");
    inMemoryMimeType = mimeType;
    dataUrl = `data:${mimeType};base64,${base64Data}`;
  }

  // PDF inspection and safeguards (enforces <= 5 pages and no encryption)
  const isPdf =
    inMemoryMimeType === "application/pdf" ||
    storage_path.toLowerCase().endsWith(".pdf");
  let pdfExtractedText = "";

  if (isPdf) {
    if (!fileBuffer && dataUrl) {
      const b64Part = dataUrl.split(",")[1];
      if (b64Part) fileBuffer = Buffer.from(b64Part, "base64");
    }
    if (fileBuffer) {
      const pdfInspection = inspectPdfDocument(fileBuffer);
      if (!pdfInspection.isValid) {
        return NextResponse.json(
          { error: pdfInspection.errorMessage || "Invalid or encrypted PDF document" },
          { status: 400 }
        );
      }
      pdfExtractedText = pdfInspection.text;
    }
  }

  // Check OCR credentials & resolve provider
  const customVisionApiKey = process.env.VISION_LLM_API_KEY?.trim();
  const openAiApiKey = process.env.OPENAI_API_KEY?.trim();
  const geminiApiKey = process.env.GEMINI_API_KEY?.trim();

  let provider: "custom" | "openai" | "gemini" | null = null;
  if (customVisionApiKey) {
    provider = "custom";
  } else if (openAiApiKey) {
    provider = "openai";
  } else if (geminiApiKey) {
    provider = "gemini";
  }

  if (!provider) {
    return NextResponse.json(
      {
        prescription_id: `rx-unconfigured-${Date.now()}`,
        from_demo_cache: false,
        ocr_configured: false,
        items: [],
        trust_checks: {
          date_valid: null,
          patient_name_match: null,
          is_duplicate: false,
        },
        error: "NO_OCR_API_KEY",
        message:
          "Vision OCR requires GEMINI_API_KEY, OPENAI_API_KEY, or VISION_LLM_API_KEY in .env.local. You can test end-to-end OCR with the 5 demo presets or enter medicines manually.",
      },
      { status: 200 }
    );
  }

  const systemPrompt = `You are an expert Indian clinical prescription OCR AI assistant.
Extract all prescribed medicines and clinical details from the provided prescription document.
Return a valid JSON object matching this schema:
{
  "patient_name": string | null,
  "doctor_name": string | null,
  "prescription_date": string | null (in YYYY-MM-DD format if visible),
  "medicines": [
    {
      "raw_name": string (brand name or active ingredient as written on prescription),
      "strength": string | null (e.g. "500mg", "625mg", "10mg"),
      "dosage_form": string | null (e.g. "tablet", "capsule", "syrup"),
      "dosage_instructions": string | null (e.g. "1 tab BD x 5 days", "OD before food"),
      "duration": string | null (e.g. "5 days", "1 month"),
      "quantity": number | null (total units or packs prescribed),
      "confidence": "high" | "amber" ("amber" if handwriting is difficult, messy, ambiguous, or partially obscured)
    }
  ]
}
Do not hallucinate medicines that are not clearly visible. Always output pure JSON.`;

  let rawContent = "";
  const attemptErrors: string[] = [];

  if (provider === "gemini") {
    // Gemini native document & vision extraction
    const candidateModels = Array.from(
      new Set(
        [
          process.env.VISION_LLM_MODEL?.trim(),
          ...(process.env.VISION_LLM_MODELS
            ? process.env.VISION_LLM_MODELS.split(",").map((m) => m.trim())
            : []),
          "gemini-2.5-flash",
          "gemini-1.5-flash",
          "gemini-2.0-flash",
        ].filter(Boolean) as string[]
      )
    );

    const base64Data = fileBuffer
      ? fileBuffer.toString("base64")
      : dataUrl!.split(",")[1];
    const mimeType = isPdf ? "application/pdf" : (inMemoryMimeType || "image/jpeg");

    const ai = new GoogleGenAI({ apiKey: geminiApiKey! });

    for (const candidateModel of candidateModels) {
      try {
        const response = await ai.models.generateContent({
          model: candidateModel,
          contents: [
            {
              inlineData: {
                data: base64Data,
                mimeType,
              },
            },
            {
              text: `${systemPrompt}\n\nExtract all prescribed medicines and clinical details from this prescription ${isPdf ? "PDF document" : "image"}.`,
            },
          ],
          config: {
            responseMimeType: "application/json",
          },
        });
        rawContent = response.text || "{}";
        console.log(`[OCR Model]: ${candidateModel}, provider: gemini`);
        break;
      } catch (geminiErr) {
        const errMsg = geminiErr instanceof Error ? geminiErr.message : "Gemini error";
        attemptErrors.push(`${candidateModel}: ${errMsg}`);
      }
    }
  } else {
    // OpenAI or Custom provider
    const apiKey = provider === "custom" ? customVisionApiKey! : openAiApiKey!;
    const baseURL = provider === "custom" ? process.env.VISION_LLM_BASE_URL : undefined;
    const openai = new OpenAI({ apiKey, baseURL });

    const customModels = process.env.VISION_LLM_MODELS
      ? process.env.VISION_LLM_MODELS.split(",").map((m) => m.trim()).filter(Boolean)
      : [];

    const candidateModels =
      provider === "custom"
        ? Array.from(
          new Set([process.env.VISION_LLM_MODEL?.trim() || "auto", ...customModels])
        )
        : Array.from(
          new Set(
            [
              process.env.VISION_LLM_MODEL?.trim(),
              ...(process.env.VISION_LLM_MODELS
                ? process.env.VISION_LLM_MODELS.split(",").map((m) => m.trim())
                : []),
              "gpt-4o-mini",
              "gpt-4o",
            ].filter(Boolean) as string[]
          )
        );

    const createChatCompletion = async (
      model: string,
      messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[]
    ) => {
      try {
        return await openai.chat.completions.create(
          {
            model,
            messages,
            response_format: { type: "json_object" },
          },
          { timeout: 30000 }
        );
      } catch (callErr) {
        const errMsg = callErr instanceof Error ? callErr.message : "";
        // If gateway rejects response_format parameter, retry once without it
        if (
          errMsg.toLowerCase().includes("response_format") ||
          errMsg.toLowerCase().includes("json_object") ||
          errMsg.toLowerCase().includes("unsupported")
        ) {
          return await openai.chat.completions.create(
            {
              model,
              messages,
            },
            { timeout: 30000 }
          );
        }
        throw callErr;
      }
    };

    if (isPdf) {
      if (pdfExtractedText && pdfExtractedText.trim().length > 0) {
        for (const candidateModel of candidateModels) {
          try {
            const completion = await createChatCompletion(candidateModel, [
              { role: "system", content: systemPrompt },
              {
                role: "user",
                content: `Extract all prescribed medicines and clinical details from the following prescription document text:\n\n${pdfExtractedText}`,
              },
            ]);
            rawContent = completion.choices[0]?.message?.content || "{}";
            console.log(`[OCR Model]: ${completion.model}, provider: ${provider} (PDF text)`);
            break;
          } catch (llmError) {
            const errMsg = llmError instanceof Error ? llmError.message : "LLM error";
            attemptErrors.push(`${candidateModel}: ${errMsg}`);
          }
        }
      } else {
        // Scanned PDF with no digital text streams: attempt sending dataUrl as document image to gateway
        let scannedPdfSucceeded = false;
        for (const candidateModel of candidateModels) {
          try {
            const completion = await createChatCompletion(candidateModel, [
              { role: "system", content: systemPrompt },
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: "Extract all prescribed medicines, strengths, dosage instructions, prescription date, and patient name as structured JSON from this prescription document.",
                  },
                  {
                    type: "image_url",
                    image_url: { url: dataUrl! },
                  },
                ],
              },
            ]);
            rawContent = completion.choices[0]?.message?.content || "{}";
            console.log(`[OCR Model]: ${completion.model}, provider: ${provider} (PDF document)`);
            scannedPdfSucceeded = true;
            break;
          } catch (llmError) {
            const errMsg = llmError instanceof Error ? llmError.message : "LLM error";
            attemptErrors.push(`${candidateModel}: ${errMsg}`);
          }
        }

        if (!scannedPdfSucceeded) {
          return NextResponse.json(
            {
              error: "SCANNED_PDF_UNSUPPORTED",
              message:
                "The uploaded PDF is a scanned image with no embedded text streams and the configured LLM gateway rejected document vision processing. Scanned PDF document OCR requires GEMINI_API_KEY, or please upload an image (JPG/PNG).",
              details: attemptErrors,
            },
            { status: 422 }
          );
        }
      }
    } else {
      for (const candidateModel of candidateModels) {
        try {
          const completion = await createChatCompletion(candidateModel, [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Extract all prescribed medicines, strengths, dosage instructions, prescription date, and patient name as structured JSON.",
                },
                {
                  type: "image_url",
                  image_url: { url: dataUrl! },
                },
              ],
            },
          ]);
          rawContent = completion.choices[0]?.message?.content || "{}";
          console.log(`[OCR Model]: ${completion.model}, provider: ${provider}`);
          break;
        } catch (llmError) {
          const errMsg = llmError instanceof Error ? llmError.message : "LLM error";
          attemptErrors.push(`${candidateModel}: ${errMsg}`);
        }
      }
    }
  }

  if (!rawContent || rawContent.trim() === "") {
    return NextResponse.json(
      {
        error: "Vision OCR extraction failed across all fallback models",
        details: attemptErrors,
      },
      { status: 502 }
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = extractJsonFromLlmResponse(rawContent);
  } catch {
    return NextResponse.json(
      { error: "Failed to parse OCR response as JSON", raw: rawContent },
      { status: 502 }
    );
  }

  const ocrParsed = ocrResponseSchema.safeParse(parsedJson);
  if (!ocrParsed.success) {
    return NextResponse.json(
      {
        error: "OCR response did not match expected schema",
        details: ocrParsed.error.format(),
      },
      { status: 502 }
    );
  }
  const ocrData = ocrParsed.data;

  // Compute trust checks
  const dateValid = checkDateValid(ocrData.prescription_date);
  const patientNameMatch = checkPatientNameMatch(userFullName, ocrData.patient_name);

  // Lazy catalog & alias caches outside the item loop: loaded at most once if needed
  let catalogCache: CandidateMedicine[] | null = null;
  async function getCatalogForFuzzy(): Promise<CandidateMedicine[]> {
    if (catalogCache !== null) return catalogCache;

    const all: CandidateMedicine[] = [];
    const pageSize = 1000;

    for (let from = 0; ; from += pageSize) {
      const { data, error } = await supabase
        .from("medicines")
        .select("id, brand_name, composition_display, composition_key, is_nti, is_schedule_h")
        .range(from, from + pageSize - 1);

      if (error) {
        console.warn("⚠️ Failed to load medicines catalog for fuzzy match:", error.message);
        break;
      }

      if (!data || data.length === 0) break;
      all.push(...(data as CandidateMedicine[]));
      if (data.length < pageSize) break;
    }

    catalogCache = all;
    return catalogCache;
  }

  let aliasLookupCache: Record<string, string> | null = null;
  async function getAliasLookupMap(): Promise<Record<string, string>> {
    if (aliasLookupCache !== null) return aliasLookupCache;

    const rows: Array<{ raw_text: string; brand_name?: string | null }> = [];
    const pageSize = 1000;
    for (let from = 0; from < 10000; from += pageSize) {
      const { data, error } = await supabase
        .from("ocr_aliases")
        .select("raw_text, medicines(brand_name)")
        .range(from, from + pageSize - 1);

      if (error) {
        console.warn("⚠️ Failed to load ocr_aliases for normalized lookup:", error.message);
        break;
      }
      if (!data || data.length === 0) break;
      for (const row of data) {
        const medObj = row.medicines as { brand_name?: string } | null;
        rows.push({ raw_text: row.raw_text, brand_name: medObj?.brand_name ?? null });
      }
      if (data.length < pageSize) break;
    }

    aliasLookupCache = buildAliasLookupMap(rows);
    return aliasLookupCache;
  }

  // Process medicines and match against database / aliases / fuzzy matcher / clinical rules
  const items: ExtractedMedicineItem[] = [];

  for (let i = 0; i < ocrData.medicines.length; i++) {
    const medItem = ocrData.medicines[i];
    const rawText = [medItem.raw_name, medItem.strength].filter(Boolean).join(" ").trim();
    let matchedMedId: string | null = null;
    let brandName = medItem.raw_name;
    let compositionDisplay = [medItem.raw_name, medItem.strength].filter(Boolean).join(" ");
    let compositionKey = buildCompositionKey(compositionDisplay);
    let isNti = isNtiComposition(compositionDisplay);
    let isScheduleH = isScheduleHComposition(compositionDisplay);
    let matchStatus: MedicineMatchStatus = "manual_required";
    let suggestions: MedicineSuggestion[] = [];

    // 1. Check ocr_aliases for verified patient corrections (rawText, raw_name, and dosage-stripped forms)
    const strippedRawText = stripDosageFormPrefixes(rawText);
    const strippedRawName = stripDosageFormPrefixes(medItem.raw_name);
    const aliasProbeCandidates = Array.from(
      new Set(
        [rawText, medItem.raw_name.trim(), strippedRawText, strippedRawName].filter(
          (s) => s.length >= 2
        )
      )
    );

    let alias: {
      matched_medicine_id: string;
      medicines: unknown;
    } | null = null;

    for (const probe of aliasProbeCandidates) {
      const { data: aliasHit } = await supabase
        .from("ocr_aliases")
        .select("matched_medicine_id, medicines(*)")
        .ilike("raw_text", probe)
        .limit(1)
        .maybeSingle();

      if (aliasHit?.medicines) {
        alias = aliasHit;
        break;
      }
    }

    if (alias?.medicines) {
      const dbMed = alias.medicines as {
        id: string;
        brand_name: string;
        composition_display: string;
        composition_key: string;
        is_nti: boolean;
        is_schedule_h: boolean;
      };
      matchedMedId = dbMed.id;
      brandName = dbMed.brand_name;
      compositionDisplay = dbMed.composition_display;
      compositionKey = dbMed.composition_key;
      isNti = dbMed.is_nti || isNtiComposition(dbMed.composition_display || dbMed.brand_name);
      isScheduleH =
        dbMed.is_schedule_h || isScheduleHComposition(dbMed.composition_display || dbMed.brand_name);
      matchStatus = "alias";
    } else {
      // 2. Query medicines catalog by dosage-stripped brand_name (never matching "Tab"/"Cap")
      const { exactQueries, prefixToken } = extractBrandSearchCandidates(
        medItem.raw_name,
        medItem.strength
      );

      type DbMedRow = {
        id: string;
        brand_name: string;
        composition_display: string;
        composition_key: string;
        is_nti: boolean;
        is_schedule_h: boolean;
      };

      let exactDbMatch: DbMedRow | null = null;
      for (const eqQuery of exactQueries) {
        const { data: medMatches } = await supabase
          .from("medicines")
          .select("id, brand_name, composition_display, composition_key, is_nti, is_schedule_h")
          .ilike("brand_name", eqQuery)
          .limit(1);

        if (medMatches && medMatches.length > 0) {
          exactDbMatch = medMatches[0] as DbMedRow;
          break;
        }
      }

      if (exactDbMatch) {
        matchedMedId = exactDbMatch.id;
        brandName = exactDbMatch.brand_name;
        compositionDisplay = exactDbMatch.composition_display;
        compositionKey = exactDbMatch.composition_key;
        isNti =
          exactDbMatch.is_nti ||
          isNtiComposition(exactDbMatch.composition_display || exactDbMatch.brand_name);
        isScheduleH =
          exactDbMatch.is_schedule_h ||
          isScheduleHComposition(exactDbMatch.composition_display || exactDbMatch.brand_name);
        matchStatus = "exact";
      } else {
        let handledByPrefix = false;
        if (prefixToken) {
          const { data: prefixMatches } = await supabase
            .from("medicines")
            .select("id, brand_name, composition_display, composition_key, is_nti, is_schedule_h")
            .ilike("brand_name", `${prefixToken}%`)
            .limit(10);

          if (prefixMatches && prefixMatches.length > 0) {
            const prefixSelection = selectBestPrefixMatch(
              rawText || medItem.raw_name,
              prefixMatches as CandidateMedicine[],
              medItem.dosage_instructions
            );
            if (prefixSelection.status) {
              handledByPrefix = true;
              suggestions = prefixSelection.suggestions;
              matchStatus = prefixSelection.status;
              if (prefixSelection.matchedMedicine) {
                const pm = prefixSelection.matchedMedicine;
                matchedMedId = pm.id;
                brandName = pm.brand_name;
                compositionDisplay = pm.composition_display;
                compositionKey = pm.composition_key || buildCompositionKey(pm.composition_display);
                isNti = pm.is_nti || isNtiComposition(pm.composition_display || pm.brand_name);
                isScheduleH =
                  pm.is_schedule_h ||
                  isScheduleHComposition(pm.composition_display || pm.brand_name);
              }
            }
          }
        }

        if (!handledByPrefix) {
          // 3. Lazy-loaded fuzzy fallback with dosageHint + normalized aliases
          const [catalog, aliasesMap] = await Promise.all([
            getCatalogForFuzzy(),
            getAliasLookupMap(),
          ]);
          const fuzzyResult = findFuzzyMedicineMatches(rawText || medItem.raw_name, catalog, {
            dosageHint: medItem.dosage_instructions,
            aliases: aliasesMap,
          });
          suggestions = fuzzyResult.suggestions;
          matchStatus = fuzzyResult.status;

          if (fuzzyResult.status === "auto_matched" && fuzzyResult.matchedMedicine) {
            const fuzzyMed = fuzzyResult.matchedMedicine;
            matchedMedId = fuzzyMed.id;
            brandName = fuzzyMed.brand_name;
            compositionDisplay = fuzzyMed.composition_display;
            compositionKey =
              fuzzyMed.composition_key || buildCompositionKey(fuzzyMed.composition_display);
            isNti =
              fuzzyMed.is_nti ||
              isNtiComposition(fuzzyMed.composition_display || fuzzyMed.brand_name);
            isScheduleH =
              fuzzyMed.is_schedule_h ||
              isScheduleHComposition(fuzzyMed.composition_display || fuzzyMed.brand_name);
          }
        }
      }
    }

    // Strictly enforce NTI Do-Not-Substitute lock
    const allowAlternative = isNti ? false : true;

    items.push({
      temp_id: `item-${i + 1}`,
      raw_text: rawText,
      matched_medicine_id: matchedMedId,
      brand_name: brandName,
      composition_key: compositionKey || null,
      composition_display: compositionDisplay || null,
      dose: medItem.dosage_instructions || null,
      duration: medItem.duration || null,
      confidence: medItem.confidence as ConfidenceLevel,
      is_nti: isNti,
      is_schedule_h: isScheduleH,
      allow_alternative: allowAlternative,
      safety_flags: [],
      match_status: matchStatus,
      suggestions,
      quantity: medItem.quantity ?? null,
      dosage_form: medItem.dosage_form ?? null,
      strength: medItem.strength ?? null,
    });
  }

  // Evaluate clinical safety across all extracted items (NTI, Schedule H, allergies, conditions, interactions)
  const safetyReport = evaluatePrescriptionSafety(
    items.map((item) => ({
      temp_id: item.temp_id,
      medicine_id: item.matched_medicine_id,
      brand_name: item.brand_name,
      composition_display: item.composition_display,
      composition_key: item.composition_key,
      is_nti: item.is_nti,
      is_schedule_h: item.is_schedule_h,
    })),
    patientSafetyProfile
  );

  for (let i = 0; i < items.length; i++) {
    const evalResult = safetyReport.items[i];
    if (evalResult) {
      items[i].is_nti = evalResult.is_nti;
      items[i].is_schedule_h = evalResult.is_schedule_h;
      items[i].allow_alternative = evalResult.is_nti ? false : items[i].allow_alternative;
      items[i].safety_flags = evalResult.safety_flags;
    }
  }

  const trustChecks = {
    date_valid: dateValid,
    patient_name_match: patientNameMatch,
    is_duplicate: isDuplicate,
  };

  // Insert row into prescriptions table if authenticated
  let savedPrescriptionId = `rx-${Date.now()}`;
  if (user) {
    const { data: newPrescription, error: insertError } = await supabase
      .from("prescriptions")
      .insert({
        patient_id: user.id,
        image_url: storage_path,
        image_hash: image_hash || null,
        extracted_items: items as unknown as Json,
        trust_checks: trustChecks,
        confirmed_by_patient: false,
      })
      .select("id")
      .single();

    if (insertError || !newPrescription) {
      return NextResponse.json(
        { error: `Failed to save prescription: ${insertError?.message || "Insert error"}` },
        { status: 500 }
      );
    }
    savedPrescriptionId = newPrescription.id;
  }

  const response: ExtractResponse = {
    prescription_id: savedPrescriptionId,
    from_demo_cache: false,
    items,
    trust_checks: trustChecks,
  };

  return NextResponse.json(response);
}
