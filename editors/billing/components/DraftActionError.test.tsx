import { expect, it, vi } from "vitest";
import { FakeElement, mountReact } from "../private/test-dom.js";
import { DraftActionError } from "./DraftActionError.js";

it("says why, and comes into view on a page that is scrolled down", () => {
  const shown = vi.spyOn(FakeElement.prototype, "scrollIntoView");
  const mounted = mountReact(<DraftActionError message="No room left." />);
  const callout = mounted.container.findOne(
    (el) => el.getAttribute("role") === "alert",
  );
  expect(callout?.textContent).toBe("No room left.");
  expect(shown.mock.contexts).toEqual([callout]);
  mounted.unmount();
});
