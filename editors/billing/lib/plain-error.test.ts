import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isPlain, plainError } from "./plain-error.js";

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("what a person reads when something fails", () => {
  it.each([
    [new TypeError("Failed to fetch"), "Check your connection and try again."],
    [new TypeError("Load failed"), "Check your connection and try again."],
    [
      new Error("The Switchboard answered HTTP 502."),
      "Please try again in a moment.",
    ],
    [new Error("GraphQL request failed: 401"), "Please sign in again."],
    [
      new Error("Forbidden: insufficient permissions to read this document"),
      "You don't have access to it.",
    ],
    [
      new Error('Document with id "8BLuK0QPuBAjbg0N" not found'),
      "Check your connection and try again.",
    ],
    [
      {
        message:
          'Forbidden: {"response":{"status":200},"request":{"query":"401"}}',
        response: { errors: [{ extensions: { code: "FORBIDDEN" } }] },
      },
      "You don't have access to it.",
    ],
    [new Error("Document not found"), "It may have been deleted or moved."],
    [{ status: 413 }, "It's too large."],
    [
      { status: 429, message: "Too Many Requests" },
      "That was a lot at once. Wait a moment and try again.",
    ],
    [
      new Error('Cannot query field "botRuns" on type "Query".'),
      "Please try again.",
    ],
    [
      new Error("Cannot read properties of undefined (reading 'id')"),
      "Please try again.",
    ],
    [undefined, "Please try again."],
  ])("says what to do about %s", (error, then) => {
    expect(plainError(error, "load your messages")).toBe(
      `We couldn't load your messages. ${then}`,
    );
  });

  it.each([
    "This name is taken. Choose another one.",
    "This message was deleted.",
    "Check your connection and try again.",
    "You blocked john_doe. Unblock them first.",
    "A member of this chat is called “api”. Pick another name.",
    "@fleet already goes to a service in this chat.",
    "report.pdf is larger than 25 MB.",
    "A chat has at most 500 webhooks. Delete one first.",
    "Paste the whole address, with https:// in front.",
    "Only people who manage the server can do this.",
    "Open it at https://switchboard.example.com/d/billing instead.",
    "We cannot read this file. Choose another one.",
  ])("keeps %s, which was written for people, and logs nothing", (text) => {
    expect(plainError(new Error(text))).toBe(text);
    expect(logged).not.toHaveBeenCalled();
  });

  it("finds a code that an error works out by itself", () => {
    class Refused extends Error {
      get extensions() {
        return { code: "UNAUTHENTICATED" };
      }
    }
    expect(plainError(new Refused("x"), "send this")).toBe(
      "We couldn't send this. Please sign in again.",
    );
  });

  it("shows the sentence of our own server, not the request behind it", () => {
    expect(
      plainError(
        new Error(
          'This name is taken.: {"response":{"status":200},"request":{}}',
        ),
      ),
    ).toBe("This name is taken.");
  });

  it("puts the cause where a developer finds it", () => {
    const error = new Error("GraphQL request failed: 500");
    plainError(error, "save your note");
    expect(logged).toHaveBeenCalledWith("Couldn't save your note:", error);
  });

  it("says so when the device is offline", () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(plainError(new TypeError("Failed to fetch"))).toBe(
      "We couldn't complete your request. You're offline. Check your connection and try again.",
    );
  });

  it.each([
    "The Switchboard doesn't answer.",
    "duplicate key value violates unique constraint",
    "SOMETHING_WRONG happened.",
    "connect ECONNREFUSED 127.0.0.1:5432.",
    "The request failed with status 500.",
    "Uncaught TypeError.",
    "Forbidden",
    "Document 3f2a9c1e-77aa-4bcd-9e11-000000000000 is gone.",
  ])("doesn't take %s for a text for people", (text) => {
    expect(isPlain(text)).toBe(false);
  });
});
