/**
 * What Power Chat takes of a change that an app offers its bots (`planFrom` in
 * its bots/changes-tool.ts, the same in 1.18.7). A plan outside of this is
 * refused whole, so nobody ever sees its card. An answer and a reason why
 * something can't be done are cut.
 */
export const MOST_OF_AN_ANSWER = 500;
export const MOST_OF_A_REFUSAL = 300;

const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.length <= most;

/** Throws what is wrong with it. */
export function planFrom(given: unknown): void {
  const { title, lines, touches, basis, todo } = given as {
    title: unknown;
    lines: { label: unknown; before?: unknown; after: unknown }[];
    touches: unknown[];
    basis: unknown;
    todo: unknown;
  };
  const parts: Record<string, boolean> = {
    title: isText(title, 120) && title.trim() !== "",
    lines: lines.length <= 30,
    labels: lines.every(({ label }) => isText(label, 120)),
    values: lines.every(
      ({ before, after }) =>
        isText(after, 2_000) && (before == null || isText(before, 2_000)),
    ),
    touches:
      touches.length > 0 &&
      touches.length <= 200 &&
      touches.every((id) => isText(id, 255) && id !== ""),
    basis: isText(basis, 20_000) && basis !== "",
    todo: todo !== undefined && JSON.stringify(todo).length <= 200_000,
  };
  const wrong = Object.keys(parts).filter((part) => !parts[part]);
  if (wrong.length > 0) {
    throw new Error(`Power Chat refuses this plan: ${wrong.join(", ")}`);
  }
}
