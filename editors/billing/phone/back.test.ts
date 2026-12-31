import { createBrowserHistory } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vitest";
import { createBack, stayPut } from "./back.js";

/** A browser's history: a step in it takes a moment, a new entry doesn't. */
function browser(states: unknown[] = [null]) {
  const page = new EventTarget();
  const entries = states.map((state) => ({ state, href: "/d/chat?a=1" }));
  let at = entries.length - 1;
  /** Whether a step went past the first entry, which closes an app. */
  let left = false;
  /** How many steps the browser drops, as one does that is asked too often. */
  let deaf = 0;
  const go = (by: number) =>
    void setTimeout(() => {
      if (deaf-- > 0) return;
      if (at + by < 0) left = true;
      if (!entries[at + by]) return;
      at += by;
      page.dispatchEvent(new Event("popstate"));
    }, 5);
  const win = Object.assign(page, {
    history: {
      get state() {
        return entries[at].state;
      },
      get length() {
        return entries.length;
      },
      pushState(state: unknown, _: string, href?: string) {
        entries.splice(++at, Infinity, { state, href: href ?? "" });
      },
      replaceState(state: unknown, _: string, href?: string) {
        entries[at] = { state, href: href ?? entries[at].href };
      },
      go,
      back: () => go(-1),
      forward: () => go(1),
    },
    location: {
      get pathname() {
        return entries[at].href.split("?")[0];
      },
      get search() {
        const [, search] = entries[at].href.split("?");
        return search ? `?${search}` : "";
      },
      hash: "",
    },
  });
  return {
    win,
    /** Where one is, of how many, once every step has been taken. */
    place: async () => {
      await new Promise((done) => setTimeout(done, 40));
      return left ? "left" : `${at + 1} of ${entries.length}`;
    },
    href: () => entries[at].href,
    hrefs: () => entries.map(({ href }) => href),
    drop: (steps: number) => void (deaf = steps),
    states: () => entries.map(({ state }) => state),
  };
}

function setup(states?: unknown[]) {
  const page = browser(states);
  const history = createBrowserHistory({ window: page.win });
  const back = createBack(history, 20);
  const closed: string[] = [];
  const open = (name: string) => back.cover(() => closed.push(name));
  return { ...page, history, back, open, closed };
}

describe("back", () => {
  it("closes what is open, and only then leaves the page", async () => {
    const { win, open, closed, place, href } = setup();
    open("viewer");
    expect(await place()).toBe("2 of 2");
    expect(href()).toBe("/d/chat?a=1");
    win.history.back();
    expect(await place()).toBe("1 of 2");
    expect(closed).toEqual(["viewer"]);
    win.history.back();
    expect(await place()).toBe("left");
  });

  it("takes its entry away when something is closed another way", async () => {
    const { open, closed, place } = setup();
    for (let i = 0; i < 5; i++) {
      const close = open("viewer");
      await place();
      close();
      // The one ahead is replaced by the next, so they don't pile up.
      expect(await place()).toBe("1 of 2");
    }
    expect(closed).toEqual([]);
  });

  it("stays on the page when something opens and closes at once", async () => {
    const { open, place } = setup();
    open("viewer")();
    expect(await place()).toBe("1 of 2");
  });

  it("keeps one that opens while another is closing", async () => {
    const { win, open, closed, place } = setup();
    const close = open("first");
    await place();
    close();
    open("second");
    expect(await place()).toBe("2 of 2");
    expect(closed).toEqual([]);
    win.history.back();
    expect(await place()).toBe("1 of 2");
    expect(closed).toEqual(["second"]);
  });

  it("closes the one on top first", async () => {
    const { win, open, closed, place } = setup();
    open("viewer");
    open("question");
    win.history.back();
    expect(await place()).toBe("2 of 3");
    expect(closed).toEqual(["question"]);
    win.history.back();
    expect(await place()).toBe("1 of 3");
    expect(closed).toEqual(["question", "viewer"]);
  });

  it("closes when a link leads elsewhere, and isn't in the way back", async () => {
    const { win, history, open, closed, place, href } = setup();
    open("viewer");
    await place();
    history.push("/d/other");
    expect(closed).toEqual(["viewer"]);
    expect(await place()).toBe("3 of 3");
    expect(href()).toBe("/d/other");
    win.history.back();
    expect(await place()).toBe("1 of 3");
  });

  it("stays where a new address leads that copied the entry's state", async () => {
    const { win, history, open, closed, place, href } = setup();
    const close = open("sidebar");
    await place();
    // As Connect does for a change of the address's search.
    history.push("/d/chat?a=2", { ...history.location.state });
    close();
    expect(closed).toEqual(["sidebar"]);
    expect(await place()).toBe("3 of 3");
    expect(href()).toBe("/d/chat?a=2");
    win.history.back();
    expect(await place()).toBe("1 of 3");
    expect(href()).toBe("/d/chat?a=1");
  });

  it("closes everything before someone replaces the page's entry", async () => {
    const { history, back, open, closed, place, href, states } = setup();
    const follow = () => history.replace("/d/chat?message=7");
    open("viewer");
    await place();
    open("question");
    await place();
    back.clear(follow);
    expect(closed).toEqual(["question", "viewer"]);
    expect(await place()).toBe("1 of 3");
    expect(href()).toBe("/d/chat?message=7");
    expect(states()[0]).not.toHaveProperty("appOpen");
    // With nothing open, at once.
    back.clear(() => history.replace("/d/chat?message=8"));
    expect(history.location.href).toBe("/d/chat?message=8");
    expect(await place()).toBe("1 of 3");
  });

  it("leaves other steps in the history alone", async () => {
    const { win, history, open, closed, place } = setup();
    history.push("/d/other");
    await place();
    win.history.back();
    expect(await place()).toBe("1 of 2");
    win.history.forward();
    expect(await place()).toBe("2 of 2");
    open("viewer")();
    expect(await place()).toBe("2 of 3");
    expect(closed).toEqual([]);
  });

  it("goes back from what a reload has closed, or forward leads to", async () => {
    const first = setup();
    first.open("viewer");
    await first.place();
    const { win, open, closed, place } = setup(first.states());
    expect(await place()).toBe("1 of 2");
    win.history.forward();
    expect(await place()).toBe("1 of 2");
    open("viewer");
    expect(await place()).toBe("2 of 2");
    expect(closed).toEqual([]);
  });

  it("keeps what others wrote into the entry", async () => {
    const { history, open, place, states } = setup();
    history.replace("/d/chat?a=1", { phOpenedFrom: 3 });
    open("viewer");
    await place();
    expect(states()[1]).toMatchObject({ phOpenedFrom: 3 });
  });

  it("stays open when someone rewrites the address, which is then the page's", async () => {
    const { win, history, open, closed, place, href, hrefs } = setup();
    history.replace("/d/chat?channel=gone");
    open("viewer");
    open("question");
    await place();
    history.replace("/d/chat");
    expect(closed).toEqual([]);
    expect(await place()).toBe("3 of 3");
    win.history.back();
    expect(await place()).toBe("2 of 3");
    expect(closed).toEqual(["question"]);
    expect(href()).toBe("/d/chat");
    win.history.back();
    expect(await place()).toBe("1 of 3");
    expect(closed).toEqual(["question", "viewer"]);
    expect(hrefs()).toEqual(["/d/chat", "/d/chat", "/d/chat"]);
    win.history.back();
    expect(await place()).toBe("left");
  });

  it("gives the page an address written while something was closing", async () => {
    const { history, open, place, hrefs, states } = setup();
    history.replace("/d/chat?channel=7");
    const close = open("drawer");
    await place();
    close();
    history.replace("/d/chat");
    expect(await place()).toBe("1 of 2");
    expect(hrefs()[0]).toBe("/d/chat");
    expect(states()[0]).not.toHaveProperty("appOpen", 1);
  });

  it("leads forward past what a step elsewhere has closed", async () => {
    const { win, history, open, closed, place, href } = setup();
    open("viewer");
    open("question");
    await place();
    history.push("/d/other");
    expect(closed).toEqual(["question", "viewer"]);
    win.history.back();
    expect(await place()).toBe("1 of 4");
    win.history.forward();
    expect(await place()).toBe("4 of 4");
    expect(href()).toBe("/d/other");
    win.history.back();
    expect(await place()).toBe("1 of 4");
  });

  it("ends where someone went while an entry was on its way out", async () => {
    const { history, open, place, href } = setup();
    const close = open("menu");
    await place();
    close();
    history.push("/d/other");
    expect(await place()).toBe("3 of 3");
    expect(href()).toBe("/d/other");
  });

  it("goes on when the browser drops a step", async () => {
    const { win, back, open, closed, place, drop } = setup();
    const close = open("first");
    await place();
    drop(1);
    close();
    let cleared = false;
    back.clear(() => (cleared = true));
    expect(await place()).toBe("2 of 2");
    expect(cleared).toBe(true);
    // The entry that stayed is the next one's.
    open("second");
    expect(await place()).toBe("2 of 2");
    win.history.back();
    expect(await place()).toBe("1 of 2");
    expect(closed).toEqual(["second"]);
    win.history.back();
    expect(await place()).toBe("left");
  });
});

describe("two apps on one page", () => {
  it("leave each other's entries alone, though each brings this file", async () => {
    const page = browser();
    const history = createBrowserHistory({ window: page.win });
    const copyOf = async () => {
      vi.resetModules();
      return (await import("./back.js")).backOf(history);
    };
    await copyOf();
    const second = await copyOf();
    const closed: string[] = [];
    second.cover(() => closed.push("menu"));
    expect(await page.place()).toBe("2 of 2");
    expect(closed).toEqual([]);
    page.win.history.back();
    expect(await page.place()).toBe("1 of 2");
    expect(closed).toEqual(["menu"]);
  });
});

describe("stayPut", () => {
  const made = (scrollRestoration?: boolean | (() => boolean)) => {
    const heard = new Map<string, (event: never) => void>();
    const options: Parameters<typeof stayPut>[0]["options"] = {
      scrollRestoration,
    };
    stayPut({
      options,
      subscribe: (event, listener) => heard.set(event, listener),
    });
    /** Whether the router brings back old places after this step. */
    return (from: object, to: object, href = "/a") => {
      heard.get("onBeforeLoad")?.({
        fromLocation: { href: "/a", state: from },
        toLocation: { href, state: to },
      } as never);
      heard.get("onRendered")?.(undefined as never);
      const { scrollRestoration: restores } = options;
      return typeof restores === "function"
        ? restores({ location: undefined as never })
        : restores;
    };
  };

  it("lets everything stay where it is when something opens or closes", () => {
    const step = made(true);
    expect(step({}, { appOpen: 1 })).toBe(false);
    expect(step({ appOpen: 2 }, { appOpen: 1 })).toBe(false);
    expect(step({ appOpen: 1 }, { appOpen: 0 })).toBe(false);
  });
  it("leaves other steps as they were", () => {
    expect(made(true)({}, {})).toBe(true);
    expect(made(true)({ appOpen: 1 }, {}, "/b")).toBe(true);
    expect(made(() => true)({}, {}, "/b")).toBe(true);
    expect(made(() => false)({}, {}, "/b")).toBe(false);
    expect(made()({}, {}, "/b")).toBe(false);
  });
  it("tells the router again what was scrolled, until somebody leaves the page", () => {
    // One target for all: here no list stands inside a document.
    const page = new EventTarget();
    vi.stubGlobal("document", page);
    const step = made(true);
    vi.unstubAllGlobals();
    let told = 0;
    step({}, { appOpen: 1 });
    page.dispatchEvent(new Event("scroll"));
    page.addEventListener("scroll", () => told++);
    step({}, { appOpen: 1 });
    step({ appOpen: 1 }, {});
    expect(told).toBe(2);
    step({}, {}, "/b");
    step({}, { appOpen: 1 });
    expect(told).toBe(2);
  });
});
