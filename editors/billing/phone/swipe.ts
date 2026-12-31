/**
 * Sideways swipes on a phone, from anywhere on what they are for: the edge of
 * the screen alone is what Android and iOS keep for their own "back". What
 * uses a sideways finger itself comes first.
 *
 * The same file in every app: a fix in one belongs in the others.
 */
import { useLayoutEffect, useRef, useState } from "react";

export type Side = "left" | "right";

/** Movement up to here is a finger's tremble, in pixels. */
const SLOP = 10;
/**
 * Up to here a finger that goes sideways trembles. A phone's browser tells of
 * one from its eighth pixel on, and what we let pass then is its scroll until
 * the finger is lifted. That still glides when the swipe is done, and the next
 * tap only halts it: the sidebar needed two taps to go. So a step at a slant is
 * kept from it too, until it is sure; the browser can still scroll after that.
 */
const SIDE_SLOP = 6;
/** How far a finger goes sideways until it is a swipe, in pixels. */
const DISTANCE = 56;
/** A finger that rested this long first holds something: a menu, selected text. */
const HOLD_MS = 450;

/** Follows one finger, and says once when it has swiped. */
export function followFinger() {
  let from: { x: number; y: number; at: number } | null = null;
  let isSide = false;
  const stop = () => {
    from = null;
    isSide = false;
  };
  return {
    start(x: number, y: number, at: number) {
      from = { x, y, at };
      isSide = false;
    },
    stop,
    /** Where it goes, whether that is sure yet, and whether it went far enough. */
    move(
      x: number,
      y: number,
      at: number,
    ): { to: Side; sure: boolean; done: boolean } | null {
      if (!from) return null;
      const dx = x - from.x;
      const to = dx > 0 ? "right" : "left";
      if (!isSide) {
        const across = Math.abs(dx);
        const along = Math.abs(y - from.y);
        const goesSide = across > along * 1.5;
        if (Math.max(across, along) <= (goesSide ? SIDE_SLOP : SLOP))
          return across > SIDE_SLOP && across >= along
            ? { to, sure: false, done: false }
            : null;
        if (!goesSide || at - from.at >= HOLD_MS) {
          stop();
          return null;
        }
        isSide = true;
      }
      return { to, sure: true, done: Math.abs(dx) >= DISTANCE };
    },
  };
}

/**
 * What uses a sideways finger itself. Not what is `draggable`: a finger has to
 * rest on that before it moves, and then it is no swipe.
 */
const OWN_TOUCH = [
  "input[type=range], audio, video[controls], canvas",
  "dialog, [role=dialog], [role=alertdialog], [popover]",
  "[role=menu], [role=listbox], [role=slider]",
  "[data-own-touch]",
].join(", ");

/** Whether a finger moving `to` a side scrolls `element`. */
function scrolls(element: Element, to: Side): boolean {
  const { scrollLeft, scrollWidth, clientWidth } = element;
  const room =
    to === "right" ? scrollLeft : scrollWidth - clientWidth - scrollLeft;
  return room >= 1 && /auto|scroll/.test(getComputedStyle(element).overflowX);
}

/** Whether a finger put down on `target` may swipe `area` `to` a side. */
function maySwipe(target: Element, area: Element, to: Side): boolean {
  // Zoomed in, a finger moves the page.
  if ((window.visualViewport?.scale ?? 1) > 1.01) return false;
  const own = target.closest(OWN_TOUCH);
  if (own && own !== area && area.contains(own)) return false;
  // Text that is being written moves its cursor; selected text its ends.
  const field = target.closest("input, textarea, [contenteditable=true]");
  if (field?.contains(document.activeElement)) return false;
  const selection = document.getSelection();
  if (
    selection?.rangeCount &&
    !selection.isCollapsed &&
    selection.getRangeAt(0).intersectsNode(target)
  )
    return false;
  for (
    let element: Element | null = target;
    element && element !== area;
    element = element.parentElement
  ) {
    if (getComputedStyle(element).touchAction === "none") return false;
    if (scrolls(element, to)) return false;
  }
  return true;
}

/** The ref of what a swipe `to` a side does something for, while `on`. */
export function useSwipe(on: boolean, to: Side, onSwipe: () => void) {
  const now = useRef({ on, onSwipe });
  useLayoutEffect(() => {
    now.current = { on, onSwipe };
  });
  const [follow] = useState(() => (area: HTMLElement | null) => {
    if (!area) return;
    const finger = followFinger();
    let isOurs = false;
    /** It has swiped, and isn't lifted yet. */
    let isDone = false;
    const left = new AbortController();
    const { signal } = left;
    area.addEventListener(
      "touchstart",
      ({ touches, timeStamp }) => {
        isOurs = false;
        isDone = false;
        finger.stop();
        const [touch] = Array.from(touches);
        if (!now.current.on || touches.length !== 1 || !touch) return;
        finger.start(touch.clientX, touch.clientY, timeStamp);
      },
      { signal, passive: true },
    );
    // Heard one level above: a browser asks a page about a finger only where a
    // listener's element lies, and an area may lie nowhere (`display: contents`).
    // Each swipe is a scroll then, and the next tap only the end of it.
    (area.parentElement ?? area).addEventListener(
      "touchmove",
      (event) => {
        if (!(event.target instanceof Node && area.contains(event.target)))
          return;
        // What is left of its way would be a scroll as well.
        if (isDone && event.cancelable) event.preventDefault();
        const [touch] = Array.from(event.touches);
        if (!touch) return;
        const way = finger.move(touch.clientX, touch.clientY, event.timeStamp);
        if (!way) return;
        if (!isOurs) {
          const { target } = event;
          isOurs =
            way.to === to &&
            !event.defaultPrevented &&
            target instanceof Element &&
            maySwipe(target, area, to);
          if (!isOurs) {
            if (way.sure) finger.stop();
            return;
          }
        }
        // Else the browser takes a quick swipe for a scroll, and the tap that
        // follows it only for a halt.
        if (event.cancelable) event.preventDefault();
        if (!way.done) return;
        isDone = true;
        finger.stop();
        if (way.to === to) now.current.onSwipe();
      },
      { signal, passive: false },
    );
    area.addEventListener("touchend", finger.stop, { signal });
    area.addEventListener("touchcancel", finger.stop, { signal });
    return () => left.abort();
  });
  return follow;
}
