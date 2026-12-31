/**
 * "Back" closes what is open over the app instead of leaving it:
 * Android's button and gesture, the swipe from an iPhone's edge, and the
 * browser's arrow. For each thing that opens, the history gets an entry with
 * the same address, which says how many are open there. Closed another way,
 * the entry goes too, so nobody presses back for nothing.
 *
 * The browsers' own way for this, CloseWatcher, is missing on iPhones, which
 * would need the entries all the same.
 *
 * The same file in every app: a fix in one belongs in the others.
 */
import { type RouterHistory, useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef } from "react";

/** In an entry's state: how many things are open over the page there. */
const OPEN = "appOpen";
/** None of this leaves the page, so nobody has to be asked about it. */
const UNASKED = { ignoreBlocker: true };
/** How long a step in the history may take. A browser asked too often drops one. */
const PATIENCE_MS = 1500;

type Entries = Pick<
  RouterHistory,
  "location" | "push" | "replace" | "go" | "flush" | "subscribe"
>;

export function createBack(history: Entries, patience = PATIENCE_MS) {
  /** Closes what is open, the last one on top. */
  const open: Array<() => void> = [];
  /** Our own step is on its way, by so many entries: the browser takes a moment. */
  let leaving: { by: number; timer: ReturnType<typeof setTimeout> } | null =
    null;
  /** Someone went elsewhere before that step was taken, which it then undoes. */
  let diverted = false;
  /** What waits for that step. */
  let next: (() => void) | null = null;
  /** What this writes itself tells it nothing. */
  let writing = false;

  /** Which entry this is, and how many things are open over the page there. */
  const placeNow = () => {
    const { state } = history.location;
    const level =
      OPEN in state && typeof state[OPEN] === "number" ? state[OPEN] : 0;
    return { index: state.__TSR_index, level };
  };
  let here = placeNow();
  /** The last entry known to be there. */
  let last = here.index;
  /**
   * An address someone wrote while something was open. It went into the entry
   * of what is open; the ones below get it when one comes by.
   */
  let under: { href: string; state: object; base: number } | null = null;

  const write = (
    how: "push" | "replace",
    level: number,
    { href, state }: { href: string; state: object } = history.location,
  ) => {
    writing = true;
    // The router writes an entry a moment later, and two of them as one. So
    // the last one is written first: a step back would leave the page.
    history.flush();
    history[how](href, { ...state, [OPEN]: level }, UNASKED);
    writing = false;
    here = placeNow();
    if (how === "push") last = here.index;
  };
  // An entry that is spare already, as after a step the browser dropped, is
  // taken instead of another one.
  const addEntry = () =>
    write(here.level >= open.length ? "replace" : "push", open.length);
  const step = (by: number) => {
    history.flush();
    const timer = setTimeout(() => {
      // It never came. Whatever is spare now goes with the next step.
      if (by > 0) last = here.index;
      leaving = null;
      diverted = false;
      settle();
    }, patience);
    leaving = { by, timer };
    history.go(by, UNASKED);
  };
  /**
   * Leaves entries of what is closed, also of what a reload has closed.
   * `onward` after a step forward: there it leads on to what came after.
   */
  const dropEntries = (onward = false) => {
    const spare = here.level - open.length;
    if (leaving || spare <= 0) return;
    step(onward && here.index < last ? 1 : -spare);
  };
  const settle = () => {
    if (here.level < open.length) addEntry();
    if (leaving) return;
    const then = next;
    next = null;
    then?.();
  };

  history.subscribe(({ action }) => {
    if (writing) return;
    const from = here;
    here = placeNow();
    last = action.type === "PUSH" ? here.index : Math.max(last, here.index);
    const ours = leaving !== null && action.type === "GO";
    if (ours && leaving) {
      const { by, timer } = leaving;
      clearTimeout(timer);
      leaving = null;
      if (diverted) {
        // The step was counted from where they went: back there.
        diverted = false;
        step(-by);
        return;
      }
    }
    if (action.type === "REPLACE") {
      // The page's address was rewritten. What is open stays open, and keeps
      // its entry, which the address was written into.
      if (from.level > 0) {
        const { href, state } = history.location;
        under = { href, state, base: here.index - from.level };
        write("replace", from.level);
      }
    } else if (!ours) {
      if (leaving && action.type === "PUSH") diverted = true;
      // Connect copies the state of the entry before into one with another
      // search. Nothing is open over a page that someone has just gone to.
      if (action.type === "PUSH" && here.level > 0) write("replace", 0);
      // Someone went back, or somewhere else.
      while (open.length > here.level) open.pop()?.();
    }
    if (under && here.index - here.level === under.base) {
      if (history.location.href !== under.href)
        write("replace", here.level, under);
      if (here.level === 0) under = null;
    } else if (under && here.index < under.base) under = null;
    dropEntries(
      action.type === "FORWARD" || (action.type === "GO" && action.index > 0),
    );
    settle();
  });
  dropEntries();

  return {
    /** Back calls `close` from now on, until the returned call. */
    cover(close: () => void): () => void {
      open.push(close);
      if (!leaving) addEntry();
      return () => {
        const at = open.lastIndexOf(close);
        if (at === -1) return;
        open.splice(at, 1);
        dropEntries();
      };
    },
    /**
     * Closes everything, and calls `then` once its entries are gone: whoever
     * replaced one of them would leave the entry below it in the way back.
     */
    clear(then: () => void) {
      while (open.length > 0) open.pop()?.();
      dropEntries();
      if (leaving) next = then;
      else then();
    },
  };
}

type Place = { href: string; state: object };
type Restores = (to: { location: never }) => boolean;
type Steps = {
  options: { scrollRestoration?: boolean | Restores };
  subscribe(
    event: "onBeforeLoad" | "onRendered",
    listener: (event: { fromLocation?: Place; toLocation: Place }) => void,
  ): unknown;
};

/**
 * Connect's router remembers for each entry how far everything was scrolled,
 * and brings that back after a step. Our entries never leave the page, so
 * there everything has to stay where it is by now.
 *
 * After a step it also forgets what was scrolled, and writes only that down
 * when somebody leaves the page: a list picked in the sidebar came back as far
 * down as the one before it. So after ours it hears of all that again.
 */
export function stayPut(router: Steps): void {
  let stays = false;
  const scrolled = new Set<EventTarget>();
  if (typeof document !== "undefined")
    document.addEventListener(
      "scroll",
      ({ target }) => void (target && scrolled.add(target)),
      { capture: true, passive: true },
    );
  router.subscribe("onRendered", () => {
    if (!stays) return scrolled.clear();
    for (const target of scrolled) target.dispatchEvent(new Event("scroll"));
  });
  const isOurs = ({ state }: Place) => OPEN in state && Number(state[OPEN]) > 0;
  router.subscribe("onBeforeLoad", ({ fromLocation: from, toLocation: to }) => {
    stays = from?.href === to.href && (isOurs(from) || isOurs(to));
  });
  const { options } = router;
  const { scrollRestoration: before } = options;
  options.scrollRestoration = (to) =>
    !stays && (typeof before === "function" ? before(to) : before === true);
}

type Back = ReturnType<typeof createBack>;
const KEPT = Symbol.for("app-back");
type Kept = Entries & { [KEPT]?: Back };

/**
 * One for the page, whoever opens something. Each app brings a copy of this
 * file, and two of them would take each other's entries for spare ones. So it
 * is kept with the history, where every copy finds it.
 */
export function backOf(history: Kept): Back {
  return (history[KEPT] ??= createBack(history));
}

/**
 * While `open`, "back" calls `onClose` instead of leaving the page. Where that
 * asks first and what was open stays, a new `turn` makes "back" count again.
 */
export function useBack(open: boolean, onClose: () => void, turn = 0): void {
  // Missing only where a test draws the app without Connect around it.
  const router = useRouter({ warn: false }) as
    | (Steps & { history: Kept })
    | null;
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!router) return;
    if (!router.history[KEPT]) stayPut(router);
    const back = backOf(router.history);
    return open ? back.cover(() => close.current()) : undefined;
  }, [router, open, turn]);
}
