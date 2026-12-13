/**
 * Shared rules for the AI assistant, used by the chat widget (client) and the
 * /api/chat route (server). Nothing secret lives here.
 */

export type ChatRole = "user" | "assistant";
export type ChatMessage = { role: ChatRole; content: string };

/** Longest message a visitor can send. */
export const CHAT_MESSAGE_MAX = 500;
/** Longest assistant message accepted back from the client as history. */
export const CHAT_REPLY_MAX = 4000;
/** How many previous messages are sent with each question (oldest are dropped). */
export const CHAT_HISTORY_MAX = 10;

/**
 * Error codes returned by /api/chat. The widget translates them into the
 * visitor's language (dictionary key `chat.errors`).
 */
export const chatErrorCodes = [
  "invalid",
  "empty",
  "tooLong",
  "rateLimited",
  "busy",
  "notConfigured",
  "unavailable",
  "failed",
] as const;
export type ChatErrorCode = (typeof chatErrorCodes)[number];

export function isChatErrorCode(value: unknown): value is ChatErrorCode {
  return chatErrorCodes.includes(value as ChatErrorCode);
}

/**
 * Marker that separates streamed text from a trailing error code, for errors
 * that happen after the answer has started (ASCII "record separator").
 */
export const CHAT_STREAM_ERROR_MARKER = "\u001e";

/** Keeps only the most recent messages, and makes sure the first one is from the visitor. */
export function trimHistory(messages: ChatMessage[]): ChatMessage[] {
  const recent = messages.slice(-CHAT_HISTORY_MAX);
  const firstUser = recent.findIndex((message) => message.role === "user");
  return firstUser === -1 ? [] : recent.slice(firstUser);
}

type ParseResult = { ok: true; messages: ChatMessage[] } | { ok: false; code: ChatErrorCode };

/**
 * Validates an untrusted request body: `{ messages: ChatMessage[] }`.
 * The last message must be the visitor's new question.
 */
export function parseChatRequest(body: unknown): ParseResult {
  if (!body || typeof body !== "object") return { ok: false, code: "invalid" };
  const raw = (body as { messages?: unknown }).messages;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) return { ok: false, code: "invalid" };

  const messages: ChatMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return { ok: false, code: "invalid" };
    const { role, content } = item as { role?: unknown; content?: unknown };
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") {
      return { ok: false, code: "invalid" };
    }
    const text = content.trim();
    const max = role === "user" ? CHAT_MESSAGE_MAX : CHAT_REPLY_MAX;
    if (text.length > max) return { ok: false, code: role === "user" ? "tooLong" : "invalid" };
    if (text) messages.push({ role, content: text });
  }

  const last = raw[raw.length - 1] as { role?: unknown; content?: unknown };
  if (last.role !== "user") return { ok: false, code: "invalid" };
  if (typeof last.content !== "string" || !last.content.trim()) return { ok: false, code: "empty" };

  const trimmed = trimHistory(messages);
  if (trimmed.length === 0) return { ok: false, code: "empty" };
  return { ok: true, messages: trimmed };
}
