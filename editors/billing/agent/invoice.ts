import * as invoice from "@powerhousedao/invoice/document-models/invoice";
import type { Action } from "document-model";
import { z } from "zod";
import { allowsDraftAction } from "../private/guards.js";

// Only the installed model chooses a schema and action creator.
const operations = invoice.Invoice.definition.specifications
  .at(-1)!
  .modules.flatMap((module) => module.operations);
function operationFor(type: string) {
  const operation = operations.find(
    (candidate) => candidate.actionType === type,
  );
  if (!operation) throw new Error("Unknown invoice operation");
  return operation;
}
function inputSchema(operation: ReturnType<typeof operationFor>) {
  if (!operation.input) return z.strictObject({});
  const factory = invoice[
    (operation.input.name + "Schema") as keyof typeof invoice
  ] as () => z.ZodType;
  return factory();
}
export function invoiceSchema(type?: string) {
  if (!type)
    return operations.map((operation) => ({
      type: operation.actionType,
      allowedInDraft: allowsDraftAction(operation.actionType),
    }));
  const operation = operationFor(type);
  return {
    type,
    allowedInDraft: allowsDraftAction(type),
    input: z.toJSONSchema(inputSchema(operation), { unrepresentable: "any" }),
  };
}
export const operationInput = z.strictObject({
  type: z.string(),
  input: z.record(z.string(), z.unknown()),
});
export function invoiceAction({
  type,
  input,
}: z.infer<typeof operationInput>): Action {
  const operation = operationFor(type);
  if (!allowsDraftAction(type))
    throw new Error("Private invoices must remain drafts");
  const create = invoice.actions[
    operation.creatorKey as keyof typeof invoice.actions
  ] as (input: unknown) => Action;
  return create(inputSchema(operation).parse(input));
}
