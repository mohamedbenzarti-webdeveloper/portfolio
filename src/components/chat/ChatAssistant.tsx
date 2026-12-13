"use client";

import { Fragment, useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUp, CircleAlert, RotateCcw, Sparkles, Trash2, X } from "lucide-react";
import {
  CHAT_MESSAGE_MAX,
  CHAT_STREAM_ERROR_MARKER,
  isChatErrorCode,
  trimHistory,
  type ChatErrorCode,
  type ChatMessage,
} from "@/lib/chat";
import type { Dictionary } from "@/i18n/dictionaries/en";
import type { Locale } from "@/i18n/config";
import { siteConfig } from "@/config/site";
import { cn } from "@/lib/cn";
import { format } from "@/lib/rich";
import { EASE_OUT_EXPO } from "@/components/ui/Reveal";

type ErrorKey = ChatErrorCode | "network";
type Props = { locale: Locale; t: Dictionary["chat"] };

const STORAGE_KEY = "portfolio-chat";

class ChatError extends Error {
  readonly code: ChatErrorCode;
  constructor(code: ChatErrorCode) {
    super(code);
    this.code = code;
  }
}

function loadMessages(): ChatMessage[] {
  if (typeof window === "undefined") return [];
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "[]") as unknown;
    if (!Array.isArray(saved)) return [];
    return saved.filter(
      (m): m is ChatMessage =>
        Boolean(m) && (m.role === "user" || m.role === "assistant") && typeof m.content === "string",
    );
  } catch {
    return [];
  }
}

function saveMessages(messages: ChatMessage[]) {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-30)));
  } catch {
    // Storage unavailable (private mode): the conversation just isn't kept.
  }
}

/* ------------------------------------------------------------------
   Light formatting for answers: paragraphs, "- " lists, **bold**,
   and clickable links / email addresses. No HTML is ever injected.
   ------------------------------------------------------------------ */

const INLINE = /(\*\*[^*\n]+\*\*|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"’]|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g;

function Inline({ text }: { text: string }) {
  const parts = text.split(INLINE);
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
        if (part.startsWith("**")) {
          return (
            <strong key={i} className="font-semibold text-fg">
              {part.slice(2, -2)}
            </strong>
          );
        }
        const isEmail = !part.startsWith("http");
        const href = isEmail ? `mailto:${part}` : part;
        const internal = !isEmail && part.startsWith(siteConfig.url);
        return (
          <a
            key={i}
            href={href}
            {...(internal || isEmail ? {} : { target: "_blank", rel: "noopener noreferrer" })}
            className="break-all text-fg underline decoration-pink/60 underline-offset-2 transition-colors hover:decoration-pink"
          >
            {part}
          </a>
        );
      })}
    </>
  );
}

function RichAnswer({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <div className="flex flex-col gap-2.5">
      {blocks.map((block, b) => {
        const lines = block.split("\n").filter((line) => line.trim());
        const isList = lines.length > 0 && lines.every((line) => /^\s*([-*•]|\d+[.)])\s+/.test(line));
        if (isList) {
          return (
            <ul key={b} className="flex flex-col gap-1.5">
              {lines.map((line, l) => (
                <li key={l} className="flex gap-2">
                  <span aria-hidden="true" className="bg-signal mt-[0.6em] size-1.5 shrink-0 rounded-full" />
                  <span>
                    <Inline text={line.replace(/^\s*([-*•]|\d+[.)])\s+/, "")} />
                  </span>
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={b}>
            {lines.map((line, l) => (
              <Fragment key={l}>
                {l > 0 ? <br /> : null}
                <Inline text={line} />
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function AssistantAvatar({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("bg-signal grid size-8 shrink-0 place-items-center rounded-full text-white", className)}
    >
      <Sparkles className="size-4" />
    </span>
  );
}

function TypingDots() {
  return (
    <span className="flex items-center gap-1 py-1.5" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="size-1.5 rounded-full bg-muted"
          animate={{ opacity: [0.3, 1, 0.3], y: [0, -2, 0] }}
          transition={{ duration: 1.1, repeat: Infinity, delay: i * 0.16, ease: "easeInOut" }}
        />
      ))}
    </span>
  );
}

/* ------------------------------------------------------------------
   Widget
   ------------------------------------------------------------------ */

export function ChatAssistant({ locale, t }: Props) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>(loadMessages);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);

  const panelId = useId();
  const titleId = useId();
  const launcherRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const wasOpen = useRef(false);

  // Keep the conversation for this browser tab.
  useEffect(() => {
    if (!pending) saveMessages(messages);
  }, [messages, pending]);

  // Focus the input when the panel opens; give focus back to the launcher when it closes.
  useEffect(() => {
    if (open) {
      inputRef.current?.focus({ preventScroll: true });
    } else if (wasOpen.current) {
      launcherRef.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open]);

  // Escape closes the panel, wherever focus is.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  // Follow the answer as it streams in.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, pending, error, open]);

  // Stop any request in progress when the widget unmounts (e.g. language switch).
  useEffect(() => () => abortRef.current?.abort(), []);

  const errorText = (key: ErrorKey) => format(t.errors[key], { max: CHAT_MESSAGE_MAX });

  async function ask(history: ChatMessage[]) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setMessages(history);
    setPending(true);
    setError(null);

    let answer = "";
    const show = (text: string) =>
      setMessages([...history, { role: "assistant", content: text }]);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale, messages: trimHistory(history) }),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        const data = (await response.json().catch(() => ({}))) as { code?: unknown };
        throw new ChatError(isChatErrorCode(data.code) ? data.code : "failed");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        answer += decoder.decode(value, { stream: true });
        const marker = answer.indexOf(CHAT_STREAM_ERROR_MARKER);
        if (marker !== -1) {
          const code = answer.slice(marker + 1).trim();
          answer = answer.slice(0, marker);
          if (answer.trim()) show(answer);
          throw new ChatError(isChatErrorCode(code) ? code : "failed");
        }
        show(answer);
      }
      answer += decoder.decode();
      if (!answer.trim()) throw new ChatError("failed");
      show(answer);
    } catch (caught) {
      if (controller.signal.aborted) return;
      // Keep a partial answer if one arrived; otherwise remove the empty bubble.
      if (!answer.trim()) setMessages(history);
      setError(caught instanceof ChatError ? caught.code : "network");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setPending(false);
      }
    }
  }

  function submit(text: string) {
    const question = text.trim();
    if (pending) return;
    if (!question) {
      setError("empty");
      return;
    }
    if (question.length > CHAT_MESSAGE_MAX) {
      setError("tooLong");
      return;
    }
    setInput("");
    inputRef.current?.focus({ preventScroll: true });
    void ask([...messages, { role: "user", content: question }]);
  }

  function retry() {
    // Re-ask the last question (drop a partial answer if there is one).
    let lastUser = messages.length - 1;
    while (lastUser >= 0 && messages[lastUser].role !== "user") lastUser--;
    if (lastUser >= 0) void ask(messages.slice(0, lastUser + 1));
  }

  function clear() {
    abortRef.current?.abort();
    abortRef.current = null;
    setPending(false);
    setMessages([]);
    setError(null);
    setInput("");
    inputRef.current?.focus();
  }

  const lastIsUser = messages.at(-1)?.role === "user";
  const canRetry = error !== null && error !== "empty" && error !== "tooLong" && messages.some((m) => m.role === "user");
  const nearLimit = input.length > CHAT_MESSAGE_MAX * 0.8;

  return (
    <>
      {/* Launcher */}
      <motion.button
        ref={launcherRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={open ? t.close : t.open}
        title={open ? t.close : t.name}
        initial={{ opacity: 0, scale: 0.6 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.6, ease: EASE_OUT_EXPO, delay: 0.8 }}
        className={cn(
          "group fixed end-4 bottom-4 z-30 grid size-14 place-items-center rounded-full p-0.5 shadow-[0_10px_40px_-10px_rgb(139_92_246/0.7)] md:end-6 md:bottom-6",
          "bg-signal transition-transform duration-500 ease-out-expo hover:scale-105",
          open && "max-sm:hidden",
        )}
      >
        <span className="grid size-full place-items-center rounded-full bg-ink text-fg transition-colors group-hover:bg-ink/80">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={open ? "close" : "open"}
              initial={{ opacity: 0, rotate: -45, scale: 0.6 }}
              animate={{ opacity: 1, rotate: 0, scale: 1 }}
              exit={{ opacity: 0, rotate: 45, scale: 0.6 }}
              transition={{ duration: 0.25 }}
              className="grid place-items-center"
            >
              {open ? <X className="size-5" aria-hidden="true" /> : <Sparkles className="size-5" aria-hidden="true" />}
            </motion.span>
          </AnimatePresence>
        </span>
        {!open ? (
          <span aria-hidden="true" className="absolute end-0.5 top-0.5 flex size-3">
            <span className="animate-ping-soft absolute inset-0 rounded-full bg-live" />
            <span className="relative size-3 rounded-full border-2 border-ink bg-live" />
          </span>
        ) : null}
      </motion.button>

      {/* Panel */}
      <AnimatePresence>
        {open ? (
          <motion.section
            id={panelId}
            role="dialog"
            aria-modal="false"
            aria-labelledby={titleId}
            initial={{ opacity: 0, y: 24, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 24, scale: 0.97 }}
            transition={{ duration: 0.35, ease: EASE_OUT_EXPO }}
            className={cn(
              "fixed z-60 flex flex-col overflow-hidden border border-line-strong bg-surface text-fg shadow-[0_30px_80px_-20px_rgb(0_0_0/0.6)]",
              // Mobile: full screen. Larger screens: floating card above the launcher.
              "inset-0 h-dvh",
              "sm:inset-auto sm:end-6 sm:bottom-24 sm:h-[min(40rem,calc(100dvh-8rem))] sm:w-[25rem] sm:rounded-2xl",
              "ltr:origin-bottom-right rtl:origin-bottom-left",
            )}
          >
            {/* Gradient hairline */}
            <span aria-hidden="true" className="bg-signal absolute inset-x-0 top-0 h-px opacity-80" />

            {/* Header */}
            <header className="flex items-center gap-3 border-b border-line px-4 py-3.5">
              <AssistantAvatar className="size-10" />
              <div className="min-w-0 flex-1">
                <h2 id={titleId} className="truncate font-display text-base font-semibold tracking-[-0.01em]">
                  {t.name}
                </h2>
                <p className="flex items-center gap-1.5 truncate text-xs text-dim">
                  <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-live" />
                  {t.subtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={clear}
                disabled={messages.length === 0 && !error}
                aria-label={t.clear}
                title={t.clear}
                className="grid size-10 place-items-center rounded-full text-muted transition-colors hover:bg-contrast/6 hover:text-fg disabled:pointer-events-none disabled:opacity-40"
              >
                <Trash2 className="size-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t.close}
                title={t.close}
                className="grid size-10 place-items-center rounded-full text-muted transition-colors hover:bg-contrast/6 hover:text-fg"
              >
                <X className="size-4.5" aria-hidden="true" />
              </button>
            </header>

            {/* Conversation */}
            <div
              ref={listRef}
              role="log"
              aria-live="polite"
              aria-relevant="additions"
              aria-busy={pending}
              className="flex-1 overflow-y-auto overscroll-contain px-4 py-5"
            >
              <div className="flex flex-col gap-4">
                {/* Welcome message (local, never sent to the API) */}
                <div className="flex items-start gap-2.5">
                  <AssistantAvatar />
                  <div className="max-w-[85%] rounded-2xl rounded-ss-md border border-line bg-surface-2 px-4 py-3 text-[0.9375rem] leading-relaxed text-muted">
                    {t.welcome}
                  </div>
                </div>

                {messages.length === 0 ? (
                  <div className="ps-10.5">
                    <p className="eyebrow mb-2.5 text-dim">{t.suggestionsLabel}</p>
                    <ul className="flex flex-wrap gap-2">
                      {t.suggestions.map((suggestion) => (
                        <li key={suggestion}>
                          <button
                            type="button"
                            onClick={() => submit(suggestion)}
                            className="rounded-full border border-line-strong px-3.5 py-2 text-start text-sm text-muted transition-colors hover:border-contrast/40 hover:bg-contrast/4 hover:text-fg"
                          >
                            {suggestion}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {messages.map((message, i) =>
                  message.role === "user" ? (
                    <motion.div
                      key={i}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.3, ease: EASE_OUT_EXPO }}
                      className="flex justify-end"
                    >
                      <p dir="auto" className="max-w-[85%] rounded-2xl rounded-se-md bg-fg px-4 py-2.5 text-[0.9375rem] leading-relaxed break-words whitespace-pre-wrap text-ink">
                        {message.content}
                      </p>
                    </motion.div>
                  ) : (
                    <div key={i} className="flex items-start gap-2.5">
                      <AssistantAvatar />
                      <div dir="auto" className="max-w-[85%] min-w-0 rounded-2xl rounded-ss-md border border-line bg-surface-2 px-4 py-3 text-[0.9375rem] leading-relaxed break-words text-muted">
                        <RichAnswer text={message.content} />
                      </div>
                    </div>
                  ),
                )}

                {pending && lastIsUser ? (
                  <div className="flex items-start gap-2.5">
                    <AssistantAvatar />
                    <div className="rounded-2xl rounded-ss-md border border-line bg-surface-2 px-4 py-2.5">
                      <TypingDots />
                      <span className="sr-only">{t.thinking}</span>
                    </div>
                  </div>
                ) : null}

                {error ? (
                  <div role="alert" className="flex items-start gap-3 rounded-xl border border-danger/40 bg-danger/7 p-3.5 text-sm">
                    <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="text-muted">{errorText(error)}</p>
                      {canRetry ? (
                        <button
                          type="button"
                          onClick={retry}
                          className="mt-2 inline-flex items-center gap-1.5 font-medium text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg"
                        >
                          <RotateCcw className="size-3.5" aria-hidden="true" />
                          {t.retry}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>

            {/* Composer */}
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                submit(input);
              }}
              className="border-t border-line p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
            >
              <div className="flex items-end gap-2 rounded-2xl border border-line-strong bg-ink/60 p-1.5 transition-colors focus-within:border-contrast/50 focus-within:bg-ink">
                <label htmlFor={`${panelId}-input`} className="sr-only">
                  {t.inputLabel}
                </label>
                <textarea
                  id={`${panelId}-input`}
                  ref={inputRef}
                  rows={1}
                  value={input}
                  maxLength={CHAT_MESSAGE_MAX}
                  onChange={(event) => {
                    setInput(event.target.value);
                    if (error === "empty" || error === "tooLong") setError(null);
                    const el = event.target;
                    el.style.height = "auto";
                    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      submit(input);
                      event.currentTarget.style.height = "auto";
                    }
                  }}
                  placeholder={t.placeholder}
                  aria-describedby={`${panelId}-note`}
                  dir="auto"
                  className="max-h-32 min-h-10 flex-1 resize-none bg-transparent px-2.5 py-2 text-base text-fg outline-none placeholder:text-dim focus-visible:outline-none sm:text-[0.9375rem]"
                />
                <button
                  type="submit"
                  disabled={pending || !input.trim()}
                  aria-label={t.send}
                  title={t.send}
                  className="group/send relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-fg text-ink transition-opacity disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span aria-hidden="true" className="bg-signal absolute inset-0 opacity-0 transition-opacity duration-300 group-enabled/send:group-hover/send:opacity-100" />
                  <ArrowUp className="relative size-4.5 transition-colors group-enabled/send:group-hover/send:text-white" aria-hidden="true" />
                </button>
              </div>
              <div className="mt-2 flex items-start justify-between gap-3 px-1">
                <p id={`${panelId}-note`} className="text-[0.6875rem] leading-snug text-dim">
                  {t.disclaimer}
                </p>
                {nearLimit ? (
                  <span className="shrink-0 font-mono text-[0.6875rem] text-dim">
                    {input.length}/{CHAT_MESSAGE_MAX}
                  </span>
                ) : null}
              </div>
            </form>
          </motion.section>
        ) : null}
      </AnimatePresence>
    </>
  );
}
