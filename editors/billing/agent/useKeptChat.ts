import { type Answerer, credential } from "./connections.js";
import { useLayoutEffect, useRef, useState } from "react";
import type {
  AgentEvent,
  ChatMessage,
  ChatPart,
  PendingApproval,
  UseReactorChatResult,
} from "@powerhousedao/reactor-browser/ai";

import type { AgentContext } from "./tools.js";
import { Conversation } from "./session.js";

const failure =
  "The model could not finish. Check your key, model and connection.";
function updateParts(
  parts: ChatPart[],
  event: AgentEvent,
  waiting: boolean,
): ChatPart[] {
  switch (event.type) {
    case "text-delta": {
      const last = parts.at(-1);
      return last?.type === "text"
        ? [...parts.slice(0, -1), { ...last, text: last.text + event.delta }]
        : [...parts, { type: "text", text: event.delta }];
    }
    case "tool-start":
      return [
        ...parts,
        {
          ...event,
          type: "tool",
          state: waiting ? "awaiting-approval" : "executing",
        },
      ];
    case "approval-request":
    case "approval-resolved":
    case "tool-result":
      return parts.map((part) => {
        if (part.type !== "tool" || part.toolCallId !== event.toolCallId)
          return part;
        if (event.type === "tool-result")
          return {
            ...part,
            state: event.state,
            result: event.result,
            error: event.error
              ? "Billing refused this step, or it failed."
              : undefined,
          };
        if (event.type === "approval-request")
          return { ...part, state: "awaiting-approval" };
        return { ...part, state: event.approved ? "executing" : "rejected" };
      });
    default:
      return parts;
  }
}

// Like Power BD's held chat, adapt platform events without inheriting Connect services.
export function useKeptChat(
  access: AgentContext | undefined,
  connection: Answerer | null,
  privateOn: boolean,
  bank: boolean,
): UseReactorChatResult {
  const [conversation] = useState(() => new Conversation());
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isStreaming, setStreaming] = useState(false);
  const [pendingApprovals, setPending] = useState<PendingApproval[]>([]);
  const active = useRef<AbortController | null>(null);
  const latest = useRef(access);
  useLayoutEffect(() => {
    latest.current = access;
  }, [access]);
  useLayoutEffect(
    () => () => {
      active.current?.abort();
      conversation.reset();
    },
    [conversation],
  );
  function stop() {
    active.current?.abort();
    for (const approval of pendingApprovals)
      conversation.reject(approval.toolCallId);
    active.current = null;
    setStreaming(false);
    setPending([]);
    setMessages((previous) =>
      previous
        .filter((message) => message.parts.length > 0)
        .map((message) => ({
          ...message,
          parts: message.parts.map((part) =>
            part.type === "tool" &&
            ["executing", "awaiting-approval"].includes(part.state)
              ? { ...part, state: "rejected" }
              : part,
          ),
        })),
    );
  }
  function clear() {
    stop();
    conversation.reset();
    setMessages([]);
    setError(null);
  }
  async function send(text: string) {
    const question = text.trim();
    if (!access || !connection || active.current || !question) return;
    const key = credential(connection);
    if (key && question.includes(key)) {
      setError("Keep keys out of messages.");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    const pending = new Map<string, PendingApproval>();
    const id = crypto.randomUUID();
    setMessages((previous) => [
      ...previous,
      {
        role: "user",
        id: crypto.randomUUID(),
        parts: [{ type: "text", text: question }],
      },
      { id, role: "assistant", parts: [] },
    ]);
    setStreaming(true);
    setError(null);
    function handle(event: AgentEvent) {
      if (controller.signal.aborted) return;
      if (event.type === "error") {
        setError(failure);
        return;
      }
      if (event.type === "approval-request")
        pending.set(event.toolCallId, event);
      if (event.type === "approval-resolved") pending.delete(event.toolCallId);
      if (
        event.type === "approval-request" ||
        event.type === "approval-resolved"
      )
        setPending([...pending.values()]);
      const waiting =
        event.type === "tool-start" && pending.has(event.toolCallId);
      setMessages((previous) =>
        previous.map((message) =>
          message.id === id
            ? { ...message, parts: updateParts(message.parts, event, waiting) }
            : message,
        ),
      );
    }
    try {
      await conversation.send(
        question,
        connection,
        access,
        privateOn,
        bank,
        controller.signal,
        handle,
        () => latest.current,
      );
    } catch {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setStreaming(false);
        setPending([]);
        setMessages((previous) =>
          previous.filter(
            (message) => message.id !== id || message.parts.length > 0,
          ),
        );
      }
    }
  }
  return {
    messages,
    error,
    pendingApprovals,
    isStreaming,
    configured: !!connection,
    settings: {
      enabled: !!connection,
      apiKey: "",
      baseUrl:
        connection && "baseUrl" in connection
          ? connection.baseUrl
          : "https://openrouter.ai/api/v1",
      model: connection?.model ?? "",
      autoApproveWrites: false,
    },
    send: (text) => void send(text),
    clear,
    stop,
    approve: (id) => conversation.approve(id),
    approveAll: () => conversation.approveAll(),
    reject: (id) => conversation.reject(id),
  };
}
