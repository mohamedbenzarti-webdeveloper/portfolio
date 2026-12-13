import { ApiError, GoogleGenAI } from "@google/genai";
import { NextResponse } from "next/server";
import { CHAT_STREAM_ERROR_MARKER, parseChatRequest, type ChatErrorCode } from "@/lib/chat";
import { isLocale } from "@/i18n/config";
import { buildSystemInstruction } from "@/lib/server/assistant-prompt";
import { checkChatRateLimit, visitorId } from "@/lib/server/rate-limit";

/**
 * "Mohamed's AI Assistant" endpoint, powered by the Gemini API (free tier).
 *
 * - The API key (GEMINI_API_KEY) and the system instructions stay on the server.
 * - Requests are validated, size-limited and rate-limited before reaching Gemini.
 * - The answer is streamed back as plain text. Errors are returned as
 *   `{ code }` (before streaming) or as CHAT_STREAM_ERROR_MARKER + code (during
 *   streaming); the widget translates the code into the visitor's language.
 */

export const maxDuration = 30;

/** Default model if GEMINI_MODEL isn't set. Check free-tier availability: https://aistudio.google.com/rate-limit */
const DEFAULT_MODEL = "gemini-3.6-flash";
const MAX_BODY_BYTES = 32_000;

function fail(code: ChatErrorCode, status: number, headers?: HeadersInit) {
  return NextResponse.json({ code }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** Only accept requests sent by this site's own pages. */
function isSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return request.headers.get("sec-fetch-site") !== "cross-site";
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

/** Maps Gemini API errors to codes the visitor can understand. */
function geminiErrorCode(error: unknown): { code: ChatErrorCode; status: number } {
  if (error instanceof ApiError) {
    if (error.status === 429) return { code: "busy", status: 429 };
    if (error.status === 503 || error.status === 500) return { code: "busy", status: 503 };
    // 400 / 401 / 403 / 404: bad key, unknown model or model not on the free tier.
    return { code: "unavailable", status: 503 };
  }
  return { code: "failed", status: 502 };
}

let client: GoogleGenAI | null = null;
function gemini(apiKey: string) {
  client ??= new GoogleGenAI({ apiKey });
  return client;
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return fail("invalid", 403);
  if (!request.headers.get("content-type")?.includes("application/json")) return fail("invalid", 415);

  const raw = await request.text().catch(() => "");
  if (!raw || new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return fail("invalid", 413);

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail("invalid", 400);
  }

  const parsed = parseChatRequest(body);
  if (!parsed.ok) return fail(parsed.code, parsed.code === "tooLong" || parsed.code === "empty" ? 422 : 400);

  const requestedLocale = (body as { locale?: unknown }).locale;
  const locale = typeof requestedLocale === "string" && isLocale(requestedLocale) ? requestedLocale : "en";

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error("[chat] GEMINI_API_KEY is not set.");
    return fail("notConfigured", 503);
  }

  const limit = await checkChatRateLimit(visitorId(request));
  if (!limit.ok) {
    return fail(limit.scope === "site" ? "busy" : "rateLimited", 429, { "Retry-After": String(limit.retryAfter) });
  }

  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;

  let stream: AsyncGenerator<{ text?: string }>;
  try {
    stream = await gemini(apiKey).models.generateContentStream({
      model,
      contents: parsed.messages.map((message) => ({
        role: message.role === "assistant" ? "model" : "user",
        parts: [{ text: message.content }],
      })),
      config: {
        systemInstruction: buildSystemInstruction(locale),
        temperature: 0.3,
        maxOutputTokens: 2048,
        abortSignal: request.signal,
      },
    });
  } catch (error) {
    const { code, status } = geminiErrorCode(error);
    console.error(`[chat] Gemini request failed (model: ${model}):`, error);
    return fail(code, status);
  }

  const encoder = new TextEncoder();
  const output = new ReadableStream<Uint8Array>({
    async start(controller) {
      let sent = false;
      try {
        for await (const chunk of stream) {
          const text = chunk.text;
          if (text) {
            sent = true;
            controller.enqueue(encoder.encode(text));
          }
        }
        // Nothing generated (e.g. the answer was blocked by safety filters).
        if (!sent) controller.enqueue(encoder.encode(`${CHAT_STREAM_ERROR_MARKER}failed`));
      } catch (error) {
        if (!request.signal.aborted) {
          console.error(`[chat] Gemini stream failed (model: ${model}):`, error);
          controller.enqueue(encoder.encode(`${CHAT_STREAM_ERROR_MARKER}${geminiErrorCode(error).code}`));
        }
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed (visitor left).
        }
      }
    },
  });

  return new Response(output, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
