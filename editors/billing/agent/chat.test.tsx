import { ServerCard } from "./ServerCard.js";
import { accountingPeriod, expenseAccounts, tagActions } from "./tags.js";
import { issueDate, nextInvoiceNumber } from "./numbering.js";
import { Conversation } from "./session.js";
import { isWriteTool } from "@powerhousedao/reactor-browser/ai";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Role, SubmissionDetail } from "../../../billing/protocol.js";
import { BillingAssistant } from "../components/BillingAssistant.js";
import {
  ALICE,
  BOB,
  makeWorkspace,
  makeDetail,
  mount,
  findByLabel,
  findButton,
} from "../components/test-fixtures.js";
import {
  automatic,
  defaultModel,
  preferences,
  redact,
  keyHint,
  privateSpace,
  bankDetails,
  chatView,
} from "./openrouter.js";
import { billingTools, type AgentContext } from "./tools.js";

function context(roles: Role[] = ["contributor"], detail = makeDetail()) {
  const ws = makeWorkspace();
  ws.me.roles = roles;
  const fake = {
    account: ALICE,
    unsubmitted: new Set(["one"]),
    billing: {
      workspace: ws,
      readWorkspace: vi.fn().mockResolvedValue(ws),
      runCommand: vi.fn().mockResolvedValue({
        ok: true,
        data: { workspace: ws, submission: detail },
      }),
    },
    space: {
      profile: null,
      locations: { one: "device" },
      drafts: [
        {
          header: { id: "one", revision: { global: 1 } },
          state: { global: detail.invoice },
        },
      ],
      saveProfile: vi.fn(),
      create: vi.fn().mockResolvedValue("new-id"),
      editDraft: vi.fn(),
      deleteDraft: vi.fn(),
    },
    submit: vi.fn(),
  };
  return fake as unknown as AgentContext;
}
afterEach(() => vi.unstubAllGlobals());
it("isolates settings by person and removes keys", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => data.get(k),
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    },
  });
  const store = preferences("a");
  expect(automatic("a")).toBe(false);
  automatic("a", true);
  expect(automatic("b")).toBe(false);
  expect(automatic("a")).toBe(true);
  expect(store.save({ key: "dummy", model: defaultModel })).toBe(true);
  expect(store.read()?.model).toBe(defaultModel);
  expect(preferences("b").read()).toBeNull();
  store.save(null);
  expect(store.read()).toBeNull();
});
it("redacts nested confidential and bank fields", () => {
  const value = [
    {
      confidentialItems: ["hidden"],
      paymentRouting: { bank: { accountNum: "123" } },
    },
  ];
  expect(redact(value, false)).not.toMatch(/hidden|123/);
  expect(redact({ text: JSON.stringify(value) }, false)).not.toMatch(
    /hidden|123/,
  );
  expect(redact(value, true)).toContain("123");
  expect(redact(value, true)).not.toContain("hidden");
});
it("limits tools to the current role and opt-in", () => {
  expect([...billingTools(context(), false).keys()]).toEqual([
    "workspace",
    "getSubmission",
    "confirmReceipt",
    "reportPaymentIssue",
  ]);
  expect([...billingTools(context(["reviewer"]), true).keys()]).toEqual([
    "workspace",
    "getSubmission",
    "accept",
    "reject",
  ]);
  expect(billingTools(context(["payments"]), true).has("accept")).toBe(false);
  expect(billingTools(context(["admin"]), false).size).toBe(0);
  const former = context([]);
  if (former.billing.workspace) former.billing.workspace.me.former = true;
  expect(billingTools(former, true).has("submit")).toBe(false);
});
const payment = { paymentId: "p" };
const policies = {
  separateApproverAndPayer: true,
  adminRoleChangesNeedAnotherAdmin: true,
  ownInvoiceNeedsAnotherReviewer: true,
  ownInvoiceNeedsAnotherPayer: true,
};
const cases: [string, object, SubmissionDetail["status"]?, boolean?][] = [
  ["accept", {}, "ISSUED"],
  ["reject", { reason: "fix", final: false }, "ISSUED"],
  ["schedulePayment", { processorRef: "ref" }, "ACCEPTED"],
  ["recordPayment", { ...payment, txRef: "tx" }, "PAYMENTSCHEDULED"],
  ["confirmReceipt", { ...payment, amount: 1 }, "PAYMENTSENT", true],
  ["reportPaymentIssue", { ...payment, issue: "late" }, "PAYMENTSENT"],
  ["payAgain", {}, "PAYMENTISSUE"],
  ["closePayment", { reason: "UNDERPAID" }, "PAYMENTISSUE"],
  ["setPolicies", { revision: 1, policies }],
  ["requestPolicyOff", { turnOff: policies }],
  ["confirmPolicyOff", { requestId: "r" }],
  ["cancelPolicyOff", { requestId: "r" }],
  [
    "saveDirectory",
    { directory: { name: "Org", revision: 1, active: true, members: [] } },
  ],
  [
    "setBillingDetails",
    {
      revision: 1,
      billingDetails: {
        legalName: "Org",
        address: null,
        taxId: null,
        corpRegId: null,
        email: null,
        tel: null,
      },
    },
  ],
];
it.each(cases)(
  "gates %s and sends the exact command",
  async (name, fields, status, owner) => {
    const detail = makeDetail({
      status: status ?? "ISSUED",
      contributor: { name: "member", address: owner ? ALICE : BOB },
    });
    if (name === "payAgain" || name === "closePayment")
      detail.problemActions = [name];
    else if (status) detail.can = [name] as SubmissionDetail["can"];
    const c = context(["contributor", "admin", "reviewer", "payments"], detail);
    const args = status ? { ...fields, submissionId: detail.id } : fields;
    const t = billingTools(c, false).get(name);
    expect(isWriteTool(t?.annotations)).toBe(true);
    expect(c.billing.runCommand).not.toHaveBeenCalledWith({
      type: name,
      ...args,
    });
    await t?.callback(args);
    expect(c.billing.runCommand).toHaveBeenLastCalledWith({
      type: name,
      ...args,
    });
  },
);
it("marks reads and scopes document changes to private invoices", async () => {
  const access = context(["admin", "contributor"]);
  const billingDetails = {
    legalName: "Org Inc",
    address: null,
    taxId: null,
    corpRegId: null,
    email: null,
    tel: null,
  };
  if (access.billing.workspace)
    access.billing.workspace.billingDetails = billingDetails;
  const tools = billingTools(access, true);
  const documentId = "one";
  for (const [name, input] of [
    ["workspace", {}],
    ["directoryHistory", {}],
    ["getSubmission", { submissionId: "s" }],
    ["getProfile", {}],
    ["getDocuments", {}],
    ["getDocument", { documentId }],
    ["getDocumentModelSchema", { type: "ADD_LINE_ITEM" }],
  ] as const) {
    const tool = tools.get(name);
    expect(isWriteTool(tool?.annotations)).toBe(false);
    expect(await tool?.callback(input)).toBeDefined();
  }
  expect(access.billing.readWorkspace).toHaveBeenCalledOnce();
  const actions = [
    {
      type: "ADD_LINE_ITEM",
      input: { quantity: 2, id: "l2", currency: "USD", description: "Design" },
    },
  ];
  for (const [name, input, spy] of [
    ["addActions", { documentId, actions }, access.space.editDraft],
    ["createDocument", {}, access.space.create],
    ["saveProfile", { name: "Alice" }, access.space.saveProfile],
    ["submit", { draftId: documentId }, access.submit],
    ["deleteDocument", { documentId }, access.space.deleteDraft],
  ] as const) {
    const tool = tools.get(name);
    expect(isWriteTool(tool?.annotations)).toBe(true);
    await tool?.callback(input);
    expect(spy).toHaveBeenCalledOnce();
  }
  expect(access.space.editDraft).toHaveBeenCalledWith(documentId, [
    expect.objectContaining({ type: "ADD_LINE_ITEM" }),
  ]);
  // A draft the agent creates gets the organization as payer, like New invoice.
  // It also starts with today's date and the next invoice number.
  const year = new Date().getFullYear();
  expect(access.space.create).toHaveBeenCalledWith({
    organizationBillingDetails: billingDetails,
    invoiceNo: `INV-${year}-0001`,
    dateIssued: issueDate(),
  });
  // A second invoice in the same turn gets the following number.
  expect(await tools.get("createDocument")?.callback({})).toMatchObject({
    documentId: "new-id",
    invoiceNo: `INV-${year}-0002`,
  });
  await expect(
    tools
      .get("addActions")
      ?.callback({ documentId, actions: [{ type: "EDIT_STATUS", input: {} }] }),
  ).rejects.toThrow();
  await expect(
    tools.get("deleteDocument")?.callback({ documentId: "foreign" }),
  ).rejects.toThrow();
  expect(access.space.deleteDraft).toHaveBeenCalledOnce();
});
function stream(...parts: unknown[]) {
  const finish = JSON.stringify(parts).includes("tool_calls")
    ? "tool_calls"
    : "stop";
  const events = parts.map((delta) => ({
    choices: [{ index: 0, delta, finish_reason: null }],
  }));
  return new Response(
    [...events, { choices: [{ index: 0, delta: {}, finish_reason: finish }] }]
      .map((chunk) => "data: " + JSON.stringify(chunk) + "\n\n")
      .join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } },
  );
}
function call(name: string) {
  return stream(
    {
      tool_calls: [
        {
          index: 0,
          type: "function",
          id: "c",
          function: { name, arguments: "{" },
        },
      ],
    },
    { tool_calls: [{ index: 0, function: { arguments: "}" } }] },
  );
}
it("streams a tool round trip with credentials only on OpenRouter requests", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(call("workspace"))
    .mockResolvedValueOnce(stream({ content: "Hi" }, { content: "!" }));
  vi.stubGlobal("fetch", fetch);
  const parts: string[] = [];
  const chat = new Conversation();
  const send = (question: string) =>
    chat.send(
      question,
      { model: "custom", key: "dummy" },
      context(),
      false,
      false,
      new AbortController().signal,
      (event) => {
        if (event.type === "text-delta") parts.push(event.delta);
      },
    );
  await send("read");
  expect(parts.join("")).toBe("Hi!");
  const [url, init] = fetch.mock.calls[1] as [string, RequestInit];
  expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
  expect(init.redirect).toBe("error");
  expect(new Headers(init.headers).has("Authorization")).toBe(true);
  expect(init.body).not.toContain("dummy");
  expect(init.body).toContain('"role":"tool"');
  fetch.mockResolvedValueOnce(stream({ content: "Again" }));
  await send("again");
  const later = fetch.mock.calls[2][1] as RequestInit;
  expect(later.body).toContain('"role":"tool"');
  expect(later.body).toContain("Powerhouse");
});
it("connects, picks a model, gates writes, refuses unknown tools and handles errors", async () => {
  const c = context();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response())
    // OpenRouter's public model list, asked for by Change model.
    .mockResolvedValueOnce(
      Response.json({
        data: [
          { id: defaultModel, name: "Claude Haiku" },
          { id: "custom", name: "Custom", supported_parameters: ["tools"] },
          { id: "no-tools", name: "No tools", supported_parameters: ["seed"] },
        ],
      }),
    )
    .mockResolvedValueOnce(call("createDocument"))
    .mockResolvedValueOnce(stream({ content: "Declined" }))
    .mockResolvedValueOnce(call("createDocument"))
    .mockResolvedValueOnce(stream({ content: "Created" }))
    .mockResolvedValueOnce(call("unknown"))
    .mockResolvedValueOnce(stream({ content: "No" }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  const panel = (visible: boolean) => (
    <BillingAssistant
      visible={visible}
      access={c}
      scopeLabel="Test"
      full={false}
      onClose={() => {}}
      onToggleFull={() => {}}
    />
  );
  const tree = mount(panel(true));
  const label = (name: string) => findByLabel(tree, name);
  const click = async (name: string) => {
    await act(async () => {
      (label(name) ?? findButton(tree, name))?.click();
      await new Promise((r) => setTimeout(r, 5));
    });
  };
  const type = (name: string, value: string) =>
    act(() => {
      label(name)?.setInputValue(value);
    });
  const submit = async () =>
    act(async () => {
      tree.container
        .findOne(
          (element) =>
            element.tagName === "FORM" &&
            element.getAttribute("class") === "ba-key__form",
        )
        ?.dispatchEvent(
          new window.Event("submit", {
            bubbles: true,
            cancelable: true,
          }) as never,
        );
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  expect(tree.container.textContent).toContain("Not set");
  type("OpenRouter API key", "dummy");
  await submit();
  expect(tree.container.textContent).toContain("Anything that changes");
  await click("Open set-up");
  expect(tree.container.textContent).toContain(defaultModel);
  await click("Change model");
  // The list comes from OpenRouter, without the key, and only offers models
  // that can use tools. There is no model id to type.
  const [listUrl, listInit] = fetch.mock.calls[1] as [string, RequestInit];
  expect(listUrl).toBe("https://openrouter.ai/api/v1/models");
  expect(new Headers(listInit.headers).has("Authorization")).toBe(false);
  expect(label("Model ID")).toBeNull();
  expect(label("Model")?.textContent).toContain("Custom · custom");
  expect(label("Model")?.textContent).not.toContain("no-tools");
  type("Search models", "cust");
  expect(label("Model")?.textContent).not.toContain("Claude Haiku");
  await submit();
  await click("Open set-up");
  expect(tree.container.textContent).toContain("model custom");
  await click("Private space");
  await click("Back to the conversation");
  const send = async () => {
    act(() => {
      tree.container
        .findOne((element) => element.tagName === "TEXTAREA")
        ?.setInputValue("please");
    });
    await click("Send message");
  };
  await send();
  expect(tree.container.textContent).toContain("Approval required");
  tree.rerender(panel(false));
  expect(
    tree.container
      .findOne((element) => element.tagName === "ASIDE")
      ?.getAttribute("hidden"),
  ).not.toBeNull();
  tree.rerender(panel(true));
  expect(tree.container.textContent).toContain("Approval required");
  await click("Reject");
  expect(c.space.create).not.toHaveBeenCalled();
  await click("Open set-up");
  await click("Auto-approve");
  await click("Back to the conversation");
  await send();
  expect(c.space.create).toHaveBeenCalledOnce();
  await send();
  expect(tree.container.textContent).toContain("unknown");
  await send();
  expect(tree.container.textContent).toContain("could not finish");
  await click("Open set-up");
  fetch
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(new Response());
  await click("Replace key");
  type("OpenRouter API key", "replacement");
  await submit();
  expect(tree.container.textContent).toContain(
    "OpenRouter didn't accept this key. Check it and try again.",
  );
  await submit();
  expect(tree.container.textContent).toContain(
    "OpenRouter couldn't be reached. Check your connection and try again.",
  );
  expect(tree.container.textContent).toContain("model custom");
  await submit();
  await click("Open set-up");
  // A new key keeps the person's switches.
  expect(label("Private space")?.checked).toBe(true);
  expect(label("Auto-approve")?.checked).toBe(true);
  expect(tree.container.textContent).not.toContain("Created");
  await click("Remove key");
  expect(tree.container.textContent).toContain("Keep it");
  await click("Remove key");
  expect(label("Private space")).toBeNull();
});

it("separates retained private copies from unsubmitted drafts", async () => {
  const c = context();
  c.unsubmitted = new Set();
  expect(
    await billingTools(c, true).get("getDocuments")?.callback({}),
  ).toMatchObject({ drafts: [], linkedCopies: [{ documentId: "one" }] });
});

it("provides an input schema for every installed operation", async () => {
  const schema = billingTools(context(), true).get("getDocumentModelSchema")!;
  const operations = (await schema.callback({})) as { type: string }[];
  expect(operations.length).toBeGreaterThan(20);
  for (const operation of operations)
    expect(await schema.callback({ type: operation.type })).toMatchObject({
      input: { type: "object" },
    });
});
it("approves all only for this turn", async () => {
  const access = context();
  access.account = "turn-only";
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(call("createDocument"))
    .mockResolvedValueOnce(call("createDocument"))
    .mockResolvedValueOnce(stream({ content: "Done" }))
    .mockResolvedValueOnce(call("createDocument"))
    .mockResolvedValueOnce(stream({ content: "Skipped" }));
  vi.stubGlobal("fetch", fetch);
  const chat = new Conversation();
  const approvals: string[] = [];
  const send = () =>
    chat.send(
      "Create",
      { model: "custom", key: "dummy" },
      access,
      true,
      false,
      new AbortController().signal,
      (event) => {
        if (event.type === "approval-request") {
          approvals.push(event.name);
          queueMicrotask(() => {
            if (approvals.length === 1) chat.approveAll();
            else chat.reject(event.toolCallId);
          });
        }
      },
    );
  await send();
  expect(approvals).toHaveLength(1);
  expect(access.space.create).toHaveBeenCalledTimes(2);
  await send();
  expect(approvals).toHaveLength(2);
  expect(access.space.create).toHaveBeenCalledTimes(2);
});

it("keeps the composer while moving between the full view and dock", () => {
  const access = context();
  access.account = "presentation";
  const store = preferences(access.account);
  store.save({ key: "dummy", model: defaultModel });
  const panel = (full: boolean, visible = true) => (
    <BillingAssistant
      access={access}
      visible={visible}
      full={full}
      scopeLabel="Test"
      onClose={() => {}}
      onToggleFull={() => {}}
    />
  );
  const tree = mount(panel(true));
  const composer = () =>
    tree.container.findOne((element) => element.tagName === "TEXTAREA");
  expect(tree.container.textContent).toContain("Ready");
  expect(tree.container.textContent).toContain("What the agent reads");
  act(() => composer()?.setInputValue("unfinished"));
  tree.rerender(panel(false));
  expect(composer()?.value).toBe("unfinished");
  tree.rerender(panel(false, false));
  tree.rerender(panel(true));
  expect(composer()?.value).toBe("unfinished");
  store.save(null);
});
it("masks short keys completely and shows only a hint for longer keys", () => {
  expect(keyHint("short")).toBe("…");
  expect(keyHint("x".repeat(18) + "last")).toBe("…last");
});

it("remembers each person's switches and view, off and full until chosen", () => {
  for (const choice of [automatic, privateSpace, bankDetails]) {
    expect(choice("0xremember")).toBe(false);
    choice("0xRemember", true);
    expect(choice("0xremember")).toBe(true);
    expect(choice("0xsomeone-else")).toBe(false);
    choice("0xremember", false);
    expect(choice("0xremember")).toBe(false);
  }
  expect(chatView("0xremember")).toBe("full");
  chatView("0xRemember", "dock");
  expect(chatView("0xremember")).toBe("dock");
  expect(chatView("0xsomeone-else")).toBe("full");
  chatView("0xremember", "full");
});

it("connects a local model, creates a draft, switches without forgetting, and removes it", async () => {
  const c = context();
  c.account = "local-test";
  preferences(c.account).save({ key: "dummy", model: defaultModel });
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [{ id: "local-model" }] }))
    .mockResolvedValueOnce(call("createDocument"))
    .mockResolvedValueOnce(stream({ content: "Local response" }));
  vi.stubGlobal("fetch", send);
  const tree = mount(
    <BillingAssistant
      access={c}
      scopeLabel="Test"
      full
      onClose={() => {}}
      onToggleFull={() => {}}
    />,
  );
  const click = async (name: string) =>
    act(async () => {
      (findByLabel(tree, name) ?? findButton(tree, name))?.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  const submit = async () =>
    act(async () => {
      findByLabel(tree, "Connect your own model")?.dispatchEvent(
        new window.Event("submit", {
          bubbles: true,
          cancelable: true,
        }) as never,
      );
      await Promise.resolve();
    });
  expect(tree.container.textContent).toContain(defaultModel);
  await click("Connect your own model");
  // The form starts on this computer's own server, the usual local port.
  expect(findByLabel(tree, "Base URL")?.value).toBe("http://127.0.0.1:8080/v1");
  await click("Ollama");
  await submit();
  expect(tree.container.textContent).toContain("local-model");
  await submit();
  expect(tree.container.textContent).toContain("stay on this machine");
  await click("Private space");
  act(() =>
    tree.container
      .findOne((element) => element.tagName === "TEXTAREA")
      ?.setInputValue("create a draft"),
  );
  await click("Send message");
  expect(tree.container.textContent).toContain("Approval required");
  await click("Approve");
  expect(c.space.create).toHaveBeenCalledOnce();
  expect(tree.container.textContent).toContain("Local response");
  expect(send.mock.calls.map((args) => args[0] as string)).toEqual([
    "http://localhost:11434/v1/models",
    ...Array<string>(2).fill("http://localhost:11434/v1/chat/completions"),
  ]);
  const init = send.mock.calls[1][1] as RequestInit;
  expect(new Headers(init.headers).has("Authorization")).toBe(false);
  expect(JSON.parse(init.body as string)).toMatchObject({
    model: "local-model",
  });
  await click("OpenRouter");
  expect(tree.container.textContent).not.toContain("Local response");
  expect(tree.container.textContent).toContain(defaultModel);
  expect(findByLabel(tree, "Private space")?.checked).toBe(true);
  await click("localhost:11434 · local-model");
  await click("Remove server");
  await click("Remove server");
  expect(tree.container.textContent).not.toContain("localhost:11434");
  await click("OpenRouter");
  expect(tree.container.textContent).toContain(defaultModel);
});

it("shows server-specific hints and permits a typed model after an empty list", async () => {
  // Each local server that does not answer is followed by a look for the
  // pass-through, which is not running here.
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(Response.json({ data: [] }));
  vi.stubGlobal("fetch", fetch);
  const save = vi.fn();
  const tree = mount(<ServerCard save={save} cancel={() => {}} />);
  const submit = async () =>
    act(async () => {
      findByLabel(tree, "Connect your own model")?.dispatchEvent(
        new window.Event("submit", {
          bubbles: true,
          cancelable: true,
        }) as never,
      );
      await Promise.resolve();
    });
  // This computer's server, the default: why a web page is refused, and the
  // pass-through to run in front of it.
  await submit();
  expect(tree.container.textContent).toContain(
    "node scripts/local-model-proxy.mjs --target http://127.0.0.1:8080 --origin https://connect.example",
  );
  act(() => findButton(tree, "Ollama")?.click());
  await submit();
  expect(tree.container.textContent).toContain(
    'OLLAMA_ORIGINS="https://connect.example" ollama serve',
  );
  act(() => findButton(tree, "LM Studio")?.click());
  await submit();
  expect(tree.container.textContent).toContain("Enable CORS");
  await submit();
  expect(save).not.toHaveBeenCalled();
  act(() => findByLabel(tree, "Server model ID")?.setInputValue("typed"));
  await submit();
  expect(save).toHaveBeenCalledWith({
    baseUrl: "http://localhost:1234/v1",
    model: "typed",
    apiKey: null,
  });
});

it("numbers invoices in sequence within the year and dates them today", () => {
  expect(nextInvoiceNumber([], 2026)).toBe("INV-2026-0001");
  expect(
    nextInvoiceNumber(
      ["INV-2026-0002", " inv-2026-0009 ", "INV-2025-0040", "PH-77", null, ""],
      2026,
    ),
  ).toBe("INV-2026-0010");
  // A new year starts again; a long sequence keeps counting.
  expect(nextInvoiceNumber(["INV-2026-0009"], 2027)).toBe("INV-2027-0001");
  expect(nextInvoiceNumber(["INV-2026-9999"], 2026)).toBe("INV-2026-10000");
  // The person's own calendar day, not the UTC one.
  expect(issueDate(new Date(2026, 0, 5, 23, 30))).toBe("2026-01-05");
});

it("tags line items as the invoice editor does and refuses what it cannot set correctly", async () => {
  expect(accountingPeriod("2026-03")).toEqual({
    value: "2026/3",
    label: "March 2026",
  });
  expect(() => accountingPeriod("March")).toThrow("YYYY-MM");
  expect(() => accountingPeriod("2026-13")).toThrow("YYYY-MM");
  expect(new Set(expenseAccounts.map((a) => a.code)).size).toBe(
    expenseAccounts.length,
  );
  expect(
    tagActions([
      { lineItemId: "l1", accountingPeriod: "2026-12", expenseAccount: "4009" },
    ]).map((action) => action.input),
  ).toEqual([
    {
      lineItemId: "l1",
      dimension: "accounting-period",
      value: "2026/12",
      label: "December 2026",
    },
    {
      lineItemId: "l1",
      dimension: "xero-expense-account",
      value: "4009",
      label: "4009 - Contractor Fees",
    },
  ]);
  expect(() =>
    tagActions([{ lineItemId: "l1", expenseAccount: "Consulting" }]),
  ).toThrow("Unknown expense account");
  expect(() => tagActions([{ lineItemId: "l1" }])).toThrow("No tag");

  // Through the tools: the choices are a read, setting them is a write on a
  // line item of the person's own draft.
  const access = context();
  const lineItemId = "line-1";
  const draft = (
    access.space.drafts[0] as unknown as {
      state: { global: { lineItems: { id: string }[] } };
    }
  ).state.global;
  draft.lineItems = [{ id: lineItemId }];
  const tools = billingTools(access, true);
  const options = tools.get("getLineItemTagOptions");
  expect(isWriteTool(options?.annotations)).toBe(false);
  expect(JSON.stringify(await options?.callback({}))).toContain(
    "4009 - Contractor Fees",
  );
  const tag = tools.get("tagLineItems");
  expect(isWriteTool(tag?.annotations)).toBe(true);
  await tag?.callback({
    documentId: "one",
    tags: [{ lineItemId, accountingPeriod: "2026-12", expenseAccount: "4009" }],
  });
  expect(access.space.editDraft).toHaveBeenCalledWith("one", [
    expect.objectContaining({ type: "SET_LINE_ITEM_TAG" }),
    expect.objectContaining({ type: "SET_LINE_ITEM_TAG" }),
  ]);
  // A tag Billing cannot set correctly is not written, and the agent is told
  // why so it can ask the user.
  for (const [tags, problem] of [
    [[{ lineItemId: "other", expenseAccount: "4009" }], "Unknown line item"],
    [[{ lineItemId, expenseAccount: "9999" }], "Unknown expense account"],
    [[{ lineItemId, accountingPeriod: "next month" }], "YYYY-MM"],
  ] as const) {
    expect(await tag?.callback({ documentId: "one", tags })).toMatchObject({
      saved: false,
      problem: expect.stringContaining(problem) as string,
    });
  }
  expect(access.space.editDraft).toHaveBeenCalledOnce();
});
