/**
 * An app's sidebar on a phone. The app has the whole screen. A swipe to the
 * right brings the sidebar in from the left, over the page, and Connect's bar
 * of apps with it, from below; a swipe back, a tap beside it and "back" take
 * both away again. Nothing behind them moves.
 *
 * The app draws the sidebar while `stage` isn't null, in a place of its own
 * that is always there:
 *
 *   <div ref={page} inert={behind}>…</div>
 *   <div data-app-place>
 *     {stage && (
 *       <div ref={drawer} inert={stage === "leaving"} data-app-sidebar={stage}>
 *         <button data-app-dim aria-label="Close the menu" onClick={onClose} />
 *         <aside data-app-drawer>…</aside>
 *       </div>
 *     )}
 *   </div>
 *
 * Without that place the page would stop being the last child when the sidebar
 * comes. Connect has a style for whatever stands in something that isn't the
 * last child (its notices), and the browser would go over the styles of the
 * whole page before the first movement.
 *
 * The same file in every app: a fix in one belongs in the others.
 */
import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useBack } from "./back.js";
import { useSwipe } from "./swipe.js";

/** A phone, upright or on its side, and a window as narrow. */
export const PHONE =
  "(max-width: 639px), (pointer: coarse) and (max-width: 767px), (pointer: coarse) and (max-height: 480px)";

const phoneQuery = () =>
  typeof window === "undefined" || typeof window.matchMedia !== "function"
    ? null
    : window.matchMedia(PHONE);
const followPhone = (listener: () => void) => {
  const query = phoneQuery();
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
};

/**
 * Whether the app has the screen of a phone. It goes by the window: the app's
 * own box gets wider when Connect's bar leaves, and would change its mind.
 */
export const usePhone = (): boolean =>
  useSyncExternalStore(
    followPhone,
    () => phoneQuery()?.matches ?? false,
    () => false,
  );

/** As long as the sidebar takes to come and go, here and in the styles below. */
const SLIDE_MS = 200;
/** A slow phone takes this long until a slide begins, so it ends later too. */
const FIRST_MS = 50;
const EASE = "cubic-bezier(0.4, 0, 0.2, 1)";

export type Stage = "open" | "leaving" | null;

/**
 * Keeps what closes on the page until it has moved away. Exported for an app
 * that shows its drawer in a narrow window too, where there is no phone.
 */
export function useStage(open: boolean): Stage {
  const [isAway, setAway] = useState(!open);
  if (open && isAway) setAway(false);
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setAway(true), SLIDE_MS + FIRST_MS);
    return () => clearTimeout(timer);
  }, [open]);
  if (open) return "open";
  return isAway ? null : "leaving";
}

/**
 * Connect's bar goes with the sidebar. It lies over the page then, so nothing
 * behind it moves. Nothing Connect offers says how its bar shows, so this goes
 * by data-connect-sidebar, data-phone and the <nav> in it, as in 6.3.20. Should
 * they change, Connect's own look is what shows.
 */
const STYLES = `
@keyframes app-from-left { from { transform: translateX(calc(-100% - env(safe-area-inset-left))); } }
@keyframes app-to-left { to { transform: translateX(calc(-100% - env(safe-area-inset-left))); } }
@keyframes app-from-below { from { transform: translateY(100%); } }
@keyframes app-to-below { to { transform: translateY(100%); } }
@keyframes app-dim-in { from { opacity: 0; } }
@keyframes app-dim-out { to { opacity: 0; } }

[data-app-place] { display: contents; }
[data-app-sidebar] { position: absolute; inset: 0; z-index: 42; }
[data-app-dim] {
  position: absolute; inset: 0; margin: 0; padding: 0; border: 0; border-radius: 0;
  background: rgb(0 0 0 / 0.5); animation: app-dim-in ${SLIDE_MS}ms ease-out;
}
[data-app-drawer] {
  position: absolute; top: 0; bottom: var(--app-bar, 0px); left: var(--app-bar-side, 0px);
  animation: app-from-left ${SLIDE_MS}ms ${EASE};
}
[data-app-sidebar="leaving"] { pointer-events: none; }
[data-app-sidebar="leaving"] [data-app-dim] { animation: app-dim-out ${SLIDE_MS}ms ease-out forwards; }
[data-app-sidebar="leaving"] [data-app-drawer] { animation: app-to-left ${SLIDE_MS}ms ${EASE} forwards; }

@media ${PHONE} {
  /* Connect's page is 100vh high, which a phone's browser counts as if its
     address bar were hidden. This is the height one can see. */
  [data-app-full] .h-screen { height: 100dvh !important; }
  [data-app-full]:not([data-app-nav]) [data-connect-sidebar] { display: none !important; }
  /* With the phone on its side the bar is on the left. */
  [data-app-full][data-app-nav] [data-connect-sidebar] {
    position: fixed !important;
    /* Beside the notch and not under it, as Connect has it, with its page. */
    inset: 0 auto 0 env(safe-area-inset-left) !important;
    /* Over the sidebar's dark, and under the dialogs. */
    z-index: 45 !important; animation: app-from-left ${SLIDE_MS}ms ${EASE};
  }
  [data-app-full][data-app-nav="leaving"] [data-connect-sidebar] {
    animation: app-to-left ${SLIDE_MS}ms ${EASE} forwards; pointer-events: none;
  }
}
/* Upright it is below. */
@media (width < 40rem) {
  [data-app-full][data-app-nav] [data-connect-sidebar] {
    inset: auto 0 0 !important; animation-name: app-from-below;
  }
  [data-app-full][data-app-nav="leaving"] [data-connect-sidebar] { animation-name: app-to-below; }
  /* With its row above, Connect keeps the edges of the screen free itself: the
     upper one in the row, the lower one under the page. */
  [data-app-full] [data-connect-sidebar][data-phone="top"] ~ * {
    padding-top: env(safe-area-inset-top); margin-bottom: calc(-1 * env(safe-area-inset-bottom));
  }
  [data-app-nav] [data-connect-sidebar][data-phone="top"] {
    padding-top: 0 !important; border-width: 1px 0 0 !important;
  }
  /* How the bar is arranged stands under data-app-full, which stays. Rules for
     any element under data-app-nav would have the browser go over the styles of
     the whole page each time it changes, and that holds up the slide. */
  [data-app-full] [data-connect-sidebar][data-phone] {
    /* The name of the open app, what the dock folds up to. */
    > :has(> button[aria-expanded]):not(:last-child), > button { display: none !important; }
    /* The way home, which goes when the dock folds up. */
    &[data-slim] > :first-child { display: flex !important; }
    > :has(> nav) {
      position: static !important; display: block !important; flex: 1 1 0% !important;
      min-width: 0; padding: 0 !important; overflow: auto hidden !important;
      border-radius: 0 !important; box-shadow: none !important;
    }
    > * > nav { display: flex !important; flex-direction: row !important; width: max-content; }
  }
  [data-app-full] [data-connect-sidebar][data-phone="top"] > * > nav > * { width: 4.25rem; flex: none; }
}
@media (prefers-reduced-motion: reduce) {
  [data-app-full] [data-connect-sidebar], [data-app-dim], [data-app-drawer],
  [data-app-sidebar="leaving"] [data-app-dim], [data-app-sidebar="leaving"] [data-app-drawer] {
    animation-duration: 1ms !important;
  }
}
`;

/**
 * They stand behind <body>, for the same reason as the sidebar's own place:
 * after each step in the history Connect puts something behind <body> for a
 * moment, to read a colour, and <body> must not stop being the last child then.
 */
function useStyles(): void {
  useLayoutEffect(() => {
    const style = document.createElement("style");
    style.textContent = STYLES;
    document.documentElement.append(style);
    return () => style.remove();
  }, []);
}

/** Tells Connect's page around the app how it is shown, for the styles above. */
function useMark(name: string, value: string | null): void {
  useLayoutEffect(() => {
    if (value === null) return;
    const root = document.documentElement;
    root.setAttribute(name, value);
    return () => root.removeAttribute(name);
  }, [name, value]);
}

/**
 * What would hold up the slide, and so waits: it runs by itself once it has
 * begun.
 *
 * `behind`: what lies behind gets inert, which has the browser go over the
 * styles of all of it. From when the sidebar has come until it is on its way
 * out, so that a finger counts there again at once.
 *
 * `standing`: "back" gets its entry in the history, which has Connect draw its
 * page anew. From when the sidebar has come until it has gone, else 0; another
 * number each time it is opened, also when it was still on its way out.
 */
function useStanding(stage: Stage): { behind: boolean; standing: number } {
  const [now, setNow] = useState({
    stage,
    turn: 1,
    stands: false,
    behind: false,
  });
  if (now.stage !== stage)
    setNow({
      stage,
      turn: stage === "open" ? now.turn + 1 : now.turn,
      stands: now.stands && stage !== null,
      behind: now.behind && stage !== null,
    });
  useEffect(() => {
    if (stage === null) return;
    const isOpen = stage === "open";
    const timer = setTimeout(
      () =>
        setNow((last) => ({
          ...last,
          stands: last.stands || isOpen,
          behind: isOpen,
        })),
      isOpen ? SLIDE_MS : FIRST_MS,
    );
    return () => clearTimeout(timer);
  }, [stage]);
  return { behind: now.behind, standing: now.stands ? now.turn : 0 };
}

/** What the bar covered last. It mostly does again, so the sidebar starts with it. */
const room = { "--app-bar": "0px", "--app-bar-side": "0px" };

/**
 * How much of the page Connect's bar covers, below or on the left, for the
 * sidebar to end there. Called after the marks it goes by.
 */
function useBarRoom(on: boolean): void {
  useLayoutEffect(() => {
    const bar =
      on && document.querySelector<HTMLElement>("[data-connect-sidebar]");
    if (!bar) return;
    // Said to the sidebar alone: at the top of the page all of it would listen.
    const { style } =
      document.querySelector<HTMLElement>("[data-app-sidebar]") ??
      document.documentElement;
    // Written only where it changes: each time the whole sidebar listens.
    const write = () => {
      for (const [name, value] of Object.entries(room))
        if (style.getPropertyValue(name) !== value)
          style.setProperty(name, value);
    };
    const measure = () => {
      const covers = getComputedStyle(bar).position === "fixed";
      const isBelow = bar.offsetWidth > bar.offsetHeight;
      const pixels = (counts: boolean, size: number) =>
        `${covers && counts ? size : 0}px`;
      room["--app-bar"] = pixels(isBelow, bar.offsetHeight);
      room["--app-bar-side"] = pixels(!isBelow, bar.offsetWidth);
      write();
    };
    write();
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      style.removeProperty("--app-bar");
      style.removeProperty("--app-bar-side");
    };
  }, [on]);
}

/**
 * `on` where the app has a sidebar that lies over the page on a phone. Where
 * it has none, as before somebody signed in, Connect's bar has to stay: it is
 * the only way out.
 */
export function usePhoneSidebar({
  on,
  open,
  onOpen,
  onClose,
  hasOwnBack = false,
}: {
  on: boolean;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** The app has its own way for "back" to close the sidebar. */
  hasOwnBack?: boolean;
}) {
  const stage = useStage(on && open);
  useStyles();
  useMark("data-app-full", on ? "" : null);
  useMark("data-app-nav", on ? stage : null);
  useBarRoom(on && stage !== null);
  const page = useSwipe(on && !open, "right", onOpen);
  const drawer = useSwipe(on && open, "left", onClose);
  const { behind, standing } = useStanding(on ? stage : null);
  useBack(standing > 0 && !hasOwnBack, onClose, standing);
  return { stage: on ? stage : null, page, drawer, behind };
}
