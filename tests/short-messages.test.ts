import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "vite";
import { expect, it } from "vitest";

/**
 * Nobody reads a paragraph in an error, a hint or a confirmation. So every
 * text has two sentences at most, and 160 characters at most: first what
 * happened or what it is, then what the person can do. It finds the texts as
 * `plain-words.test.ts` does, but reads a paragraph as the person does, with
 * its bold words, its values and the longer one of two choices.
 */
const MAX_SENTENCES = 2;
const MAX_LENGTH = 160;

const ROOTS = ["editors", "billing", "subgraphs"];
/** Files whose texts a language model reads, or a developer */
const NOT_FOR_PEOPLE =
  /^editors\/billing\/agent\/(session|tags|tools)\.ts$|^subgraphs\/billing-api\/(assistant[\w-]*|schema|resolvers)\.ts$/;
/** Single texts that may be longer, by how they begin, and why */
const FINE: Record<string, string> = {
  "This drive is bound to workspace":
    "for whoever runs the workspace, before one step that can't be undone",
};

// ---------------------------------------------------------------------------

/** Calls whose texts only developers see */
const UNSEEN =
  /^(console\.\w+|\w*[lL]og(ger)?(\.\w+)?|.*\bonUnexpected|import|require|describe|it)$/;
/** Elements inside a sentence. A command to copy, in <code>, is one value. */
const INLINE = /^(a|abbr|b|em|i|small|span|strong|time)$/;
/** Stands for a value, such as a name or an amount */
const VALUE = "▯";
/** Styles, drawings and queries */
const CODE = /[{}<]|^SELECT /;

/** What is read here of the parts of a file; each kind has some of it */
type Node = {
  type: string;
  start: number;
  end: number;
  operator: string;
  value: unknown;
  name: { name?: unknown };
  left: Node;
  right: Node;
  consequent: Node;
  alternate: Node;
  expression: Node;
  expressions: Node[];
  quasis: { value: { cooked?: string } }[];
  declaration: Node | null;
  callee: Node;
  children: Node[];
  openingElement: {
    name: { name?: unknown };
    attributes: { name?: { name?: unknown } }[];
  };
};

/** The text that an expression gives, or null if it gives none */
function textOf(node: Node | null | undefined): string | null {
  switch (node?.type) {
    case "Literal":
      return typeof node.value === "string" ? node.value : null;
    case "TemplateLiteral":
      return node.quasis
        .map(
          (part, at) =>
            (part.value.cooked ?? "") +
            (at < node.expressions.length
              ? (textOf(node.expressions[at]) ?? VALUE)
              : ""),
        )
        .join("");
    case "BinaryExpression": {
      if (node.operator !== "+") return null;
      const [left, right] = [textOf(node.left), textOf(node.right)];
      if (left === null && right === null) return null;
      return (left ?? VALUE) + (right ?? VALUE);
    }
    case "ConditionalExpression": {
      const [yes, no] = [textOf(node.consequent), textOf(node.alternate)];
      return (yes ?? "").length > (no ?? "").length ? yes : (no ?? yes);
    }
    case "LogicalExpression":
      return textOf(node.right);
    case "ParenthesizedExpression":
      return textOf(node.expression);
    default:
      return null;
  }
}

/** The paragraphs among an element's children; "\n" stands between two */
function paragraphOf(children: Node[]): string {
  return children
    .map((child) => {
      if (child.type === "JSXText")
        return String(child.value).replace(/\s*\n\s*/g, " ");
      if (child.type === "JSXExpressionContainer")
        return paragraphOf([child.expression]);
      if (child.type === "ParenthesizedExpression")
        return paragraphOf([child.expression]);
      if (child.type === "JSXFragment") return paragraphOf(child.children);
      if (child.type === "LogicalExpression") return paragraphOf([child.right]);
      if (child.type === "ConditionalExpression") {
        const yes = paragraphOf([child.consequent]);
        const no = paragraphOf([child.alternate]);
        return yes.length > no.length ? yes : no;
      }
      if (child.type === "JSXEmptyExpression" || child.value === null)
        return "";
      if (child.type !== "JSXElement") return textOf(child) ?? VALUE;
      const { name, attributes } = child.openingElement;
      if (name.name === "code") return VALUE;
      // A hint or an error under a field is a text of its own
      const apart = attributes.some((attribute) =>
        /^(id|role)$/.test(String(attribute.name?.name)),
      );
      return INLINE.test(String(name.name)) && !apart
        ? paragraphOf(child.children)
        : "\n";
    })
    .join("");
}

function textsOf(file: string): { text: string; line: number }[] {
  const code = readFileSync(file, "utf8");
  const found: { text: string; line: number }[] = [];
  const add = (texts: string, start: number) => {
    for (const text of texts.split("\n"))
      if (/\w\s+\w/.test(text))
        found.push({
          text: text.replace(/\s+/g, " ").trim(),
          line: code.slice(0, start).split("\n").length,
        });
  };
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof (node as Node).type !== "string") return;
    const it = node as Node;
    if (
      /^(Import|Export(All|Named)Declaration$|TS(Type|Interface|Literal)|TaggedTemplateExpression$)/.test(
        it.type,
      )
    ) {
      if (it.type === "ExportNamedDeclaration") walk(it.declaration);
      return;
    }
    if (
      it.type === "CallExpression" &&
      UNSEEN.test(code.slice(it.callee.start, it.callee.end))
    )
      return;
    if (it.type === "JSXAttribute" && it.name.name === "className") return;
    if (it.type === "JSXElement" || it.type === "JSXFragment")
      add(paragraphOf(it.children), it.start);
    const text = textOf(it);
    if (text !== null) add(text.replace(/\s+/g, " "), it.start);
    for (const [key, value] of Object.entries(it))
      if (key !== "type" && typeof value === "object") walk(value);
  };
  walk(parseSync(file, code).program);
  return found;
}

const sentencesIn = (text: string) =>
  text
    .replace(/\be\.g\./g, "")
    .split(/(?<=[.!?…][”")]?)\s+(?=\S)/)
    .filter((part) => /\w|▯/.test(part)).length;

const files = ROOTS.flatMap((root) =>
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter(
      (file) =>
        /\.tsx?$/.test(file) &&
        !/\.(test|spec|stories|d|fixture)\.tsx?$|(^|\/)(gen|dev|node_modules|tests|__tests__)\/|(^|\/)test-?\w*\.tsx?$/i.test(
          file,
        ),
    )
    .map((file) => join(root, file)),
);

it("says everything in one or two short sentences", () => {
  expect(files.length).toBeGreaterThan(0);
  const long = files
    .filter((file) => !NOT_FOR_PEOPLE.test(file))
    .flatMap((file) =>
      textsOf(file)
        .filter(
          ({ text }) =>
            (text.length > MAX_LENGTH || sentencesIn(text) > MAX_SENTENCES) &&
            !CODE.test(text) &&
            !Object.keys(FINE).some((start) => text.startsWith(start)),
        )
        .map(
          ({ text, line }) =>
            `${file}:${line} (${sentencesIn(text)} sentences, ${text.length} characters) ${text}`,
        ),
    );
  expect(
    [...new Set(long)],
    "say what happened and what the person can do, in two sentences",
  ).toEqual([]);
});

it("counts a paragraph as people read it", () => {
  expect(sentencesIn("Saved. Find it under Payments.")).toBe(2);
  expect(sentencesIn("Ask about ▯. It reads Billing. It asks first.")).toBe(3);
  expect(sentencesIn('"▯" refused this account.')).toBe(1);
});
