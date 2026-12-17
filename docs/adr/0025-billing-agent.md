# 0025. The Billing agent uses the signed-in person's tools

Supersedes [0015](0015-the-agent-is-a-local-helper-in-v1.md). The shell's local question matcher could only summarize visible rows. People want to ask questions and change records through OpenRouter.

## Reference implementation

These paths are relative to Power BD's `editors/power-bd`. This is based on reading source.

- `components/chat/ChatDock.tsx`, `ChatBody.tsx` and `ChatSetup.tsx` share the service from `useChatService.ts`. `kit/chat/chat-way.ts` selects a server gateway when available to the person. The personal alternative is `components/chat/OwnKeyCard.tsx`. It tests the password with a direct authenticated GET to OpenRouter's `/api/v1/key`. `kit/chat/browser-key.ts` saves the accepted key and model in localStorage under `pb:chat-browser-key:<person>`, with page memory as fallback. The card gets a hint. It accepts a free-form model ID, initially `anthropic/claude-haiku-5.5`. There is no personal model catalog.
- `kit/chat/openrouter.ts` builds an OpenAI-compatible connection at OpenRouter's v1 endpoint. Its fetch wrapper adds bearer authorization only for OpenRouter, plus the page origin and app title. Instructions, history, user content, tool schemas and cleaned results reach the model. The personal credential stays outside the messages. `components/chat/useChatSetup.ts` and `kit/chat/instructions.ts` supply space, time, permissions and tool guidance. `components/chat/useKeptChat.ts` starts ReactorChatAgent. The reactor-browser AI implementation uses createOpenAICompatible and streamText, emitting text, tool and approval events. `kit/chat/agent-request.ts` queues a prompt from another screen.
- `kit/chat/tools.ts` selects model/schema, drive and document reads, createDocument, addActions and deleteDocument, routes allowed vault reads and guards deletion. `history-tools.ts` adds getRecentChanges and getRecordHistory. `components/chat/ownTools.ts` and `kit/chat/tool-client.ts` bind callbacks to Connect for local data or the shared space's Switchboard client with the person's identity. `kit/chat/redact.ts` replaces confidentialItems with a count and note, cleans JSON text and refuses filters that could bypass the field name.
- `components/chat/KeyCard.tsx` defines AutoApproveSwitch, shown on configured gateway and saved personal key cards. `OwnKeyCard.tsx` reuses it. `useChatChoices.ts` and `kit/chat/person-choice.ts` store off or on under `pb:chat-auto-approve:<person>` in this browser, falling back to page memory. **Off by default.** HeldChat and useKeptChat supply the current choice. Unless marked read-only, a tool waits for an approval card when off. When on, the callback proceeds without that question. Server authorization remains in force.
- `kit/chat/kept-conversation.ts` keeps a live conversation per person and space outside React, including pending approvals. Bounded browser copies omit heavy results and images and mark unfinished steps stopped after reload.

## Billing decision

Keep the existing local read-only matcher until the person connects. Connecting clears local answers before a model sees any history. Billing supports the personal route only. There is no gateway or new server capability.

### Connection and conversation

`agent/openrouter.ts` tests the key and builds an `AiConnection`. Only its transport adds the personal credential. It accepts just the OpenRouter chat completions URL, refuses redirects, omits cookies and sends no referrer. The key stays out of the platform settings, prompts and tools. The browser stores a key and model per address with a page-memory fallback. Same-origin scripts can read localStorage. Remove the key on shared devices.

Power BD accepts a free-form model ID. Billing also offers the reference default, [GPT-4.1 Mini](https://openrouter.ai/openai/gpt-4.1-mini) and [Gemini 2.5 Flash](https://openrouter.ai/google/gemini-2.5-flash) in a picker. Other accepts an ID. The list is static and needs no discovery request.

Like Power BD's useKeptChat, `agent/session.ts` creates a ReactorChatAgent for each turn and passes the prior agent's getHistory() result. The installed `@powerhousedao/reactor-browser/ai` implementation calls createConnectionChatModel, streams the response, validates calls, handles approvals and keeps tool calls and results. Its normal size limits and older-result summaries apply. Billing supplies an empty context, no Connect services and only its own AiToolDescriptors. This avoids giving a tool an ambient reactor or attaching unrelated drive context to a prompt.

`components/BillingShell.tsx` keeps the scoped assistant mounted across close, dock and expand. The panel retains the conversation and pending approvals until the scope changes, the shell unmounts or the person starts over. There is no browser copy of messages, images or results. The panel uses Billing controls for suggestions, invoice links, settings and messages. It omits image upload, vault, cross-screen prompt queues and BD history because these do not belong to Billing's data paths.

### Writes and disclosure

The Auto-approve choice is off initially. It is stored by address in this browser independently of the key, with a page fallback. Only explicit read tools set readOnlyHint. ReactorChatAgent uses isWriteTool to pause writes and checks the current choice for each one. `agent/Controls.tsx` renders complete labeled arguments alongside the platform ApprovalCard, hiding its truncated JSON preview. Approve and Reject resolve one call. Approve all lasts through this turn. Auto-approve applies to future turns as well. Invoice text is untrusted data. Automatic writes increase the risk that a model acts on malicious text. They never broaden permissions.

Setup explains that messages and permitted organization data may go to OpenRouter and the selected provider. Private tools require separate consent. The bank switch explicitly requests inclusion of bank details. Changes to disclosure settings, key or model clear history. A new key resets both disclosure switches. Results are cleaned before the platform receives them. Confidential fields and secrets are withheld, including in serialized JSON. Billing offers no arbitrary filters and uses a placeholder instead of a count. Field filtering cannot identify every secret in prose.

### Document boundaries

`agent/tools.ts` uses roleViewModel. The existing shell lock still applies, including for administrators without invoice access. Combined administrator roles can manage the directory, policies and billing details. Workspace reads check the returned identity and drive. Decisions recheck getSubmissionActions. Organization calls use useBillingWorkspace and the user's BillingApiClient. Recording payments never moves funds. Submission uses buildSubmissionPayload without evidence and the editor's submit handler for revision keys and links. Use the existing dialog to select files.

The private workspace limits lookups to this person's loaded drafts. Linked copies are listed separately to avoid counting a submission twice. `agent/invoice.ts` obtains operation names, generated input schemas and action creators from the installed invoice model. getDocumentModelSchema lists all operations and indicates which ones a private draft accepts. addActions validates each input and uses the same allowlist as the editor. The entire batch passes guardDraftDispatch and the live ownership and sync checks before the private port executes it on the local reactor. Status changes and payments remain blocked there. Creation uses the selected private destination. Deletion uses deleteDraft under ADR 0024. Profile changes use saveProfile. There is no direct document access to organization drives or the invoice add-on.
