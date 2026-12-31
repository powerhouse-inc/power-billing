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
    /** Where it goes, once that is sure, and whether it went far enough. */
    move(x: number, y: number, at: number): { to: Side; done: boolean } | null {
      if (!from) return null;
      const dx = x - from.x;
      if (!isSide) {
        const across = Math.abs(dx);
        const along = Math.abs(y - from.y);
        if (Math.max(across, along) <= SLOP) return null;
        if (across <= along * 1.5 || at - from.at >= HOLD_MS) {
          stop();
          return null;
        }
        isSide = true;
      }
      return { to: dx > 0 ? "right" : "left", done: Math.abs(dx) >= DISTANCE };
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
    const left = new AbortController();
    const { signal } = left;
    area.addEventListener(
      "touchstart",
      ({ touches, timeStamp }) => {
        isOurs = false;
        finger.stop();
        const [touch] = Array.from(touches);
        if (!now.current.on || touches.length !== 1 || !touch) return;
        finger.start(touch.clientX, touch.clientY, timeStamp);
      },
      { signal, passive: true },
    );
    area.addEventListener(
      "touchmove",
      (event) => {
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
          if (!isOurs) return finger.stop();
        }
        // Else the browser takes a quick swipe for a scroll, and the tap that
        // follows it only for a halt.
        if (event.cancelable) event.preventDefault();
        if (!way.done) return;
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
