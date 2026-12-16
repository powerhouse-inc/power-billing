/**
 * Minimal browser DOM harness for testing React 19 components with
 * `react-dom/client` (`createRoot`) and `act` under Vitest's Node environment.
 *
 * Implements the DOM tree, attribute/property reflection, and capturing +
 * bubbling event dispatch that React's root-level event delegation relies on.
 */
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

type Listener = (event: FakeEvent) => void;

interface RegisteredListener {
  listener: Listener;
  capture: boolean;
}

class FakeEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  target: FakeNode | null = null;
  currentTarget: FakeNode | null = null;
  defaultPrevented = false;
  private propagationStopped = false;
  eventPhase = 0;

  constructor(
    type: string,
    init: { bubbles?: boolean; cancelable?: boolean } = {},
  ) {
    this.type = type;
    this.bubbles = init.bubbles ?? false;
    this.cancelable = init.cancelable ?? false;
  }

  get cancelBubble(): boolean {
    return this.propagationStopped;
  }

  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }

  stopPropagation() {
    this.propagationStopped = true;
  }
}

class FakeMouseEvent extends FakeEvent {
  readonly button = 0;
  readonly buttons = 1;
}

class FakeCustomEvent extends FakeEvent {
  readonly detail: unknown;
  constructor(
    type: string,
    init: { bubbles?: boolean; cancelable?: boolean; detail?: unknown } = {},
  ) {
    super(type, init);
    this.detail = init.detail;
  }
}

function matchesSimpleSelector(
  element: { tagName?: string; attributes: Map<string, string> },
  selector: string,
): boolean {
  let rest = selector.trim();
  if (!rest) return false;
  const tag = rest.match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
  if (tag) {
    if (tag[1].toUpperCase() !== element.tagName) return false;
    rest = rest.slice(tag[0].length);
  }
  while (rest.length > 0) {
    if (rest.startsWith(":not(")) {
      let depth = 0;
      let end = -1;
      for (let i = 5; i < rest.length; i += 1) {
        if (rest[i] === "(") depth += 1;
        else if (rest[i] === ")") {
          if (depth === 0) {
            end = i;
            break;
          }
          depth -= 1;
        }
      }
      if (end === -1) return false;
      if (matchesSimpleSelector(element, rest.slice(5, end))) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      if (end === -1) return false;
      const inside = rest.slice(1, end);
      const eq = inside.indexOf("=");
      if (eq === -1) {
        if (!element.attributes.has(inside.toLowerCase())) return false;
      } else {
        let name = inside.slice(0, eq).trim().toLowerCase();
        let value = inside.slice(eq + 1).trim();
        if (!name.endsWith("]")) {
          // no-op
        }
        if (value.startsWith('"') && value.endsWith('"')) {
          value = value.slice(1, -1);
        }
        if (!element.attributes.has(name)) return false;
        if (element.attributes.get(name) !== value) return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(".")) {
      const match = rest.match(/^\.([a-zA-Z0-9_-]+)/);
      if (!match) return false;
      const classes = (element.attributes.get("class") ?? "").split(/\s+/);
      if (!classes.includes(match[1])) return false;
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith("#")) {
      const match = rest.match(/^#([a-zA-Z0-9_-]+)/);
      if (!match) return false;
      if (element.attributes.get("id") !== match[1]) return false;
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith(" ")) {
      // Descendant combinator: handled by caller's findAll; simple matches
      // only replays the last compound selector.
      const parts = rest.trim().split(/\s+/);
      rest = parts[parts.length - 1] ?? "";
    } else {
      return false;
    }
  }
  return true;
}

export class FakeNode {
  readonly nodeType: number;
  readonly nodeName: string;
  ownerDocument: FakeDocument | null;
  parentNode: FakeNode | null = null;
  readonly childNodes: FakeNode[] = [];
  private readonly listeners = new Map<string, RegisteredListener[]>();

  constructor(
    nodeType: number,
    nodeName: string,
    ownerDocument: FakeDocument | null,
  ) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }

  get nextElementSibling(): FakeElement | null {
    let cur: FakeNode | null = this.nextSibling;
    while (cur && !(cur instanceof FakeElement)) cur = cur.nextSibling;
    return cur ?? null;
  }

  get previousSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }

  get previousElementSibling(): FakeElement | null {
    let cur: FakeNode | null = this.previousSibling;
    while (cur && !(cur instanceof FakeElement)) cur = cur.previousSibling;
    return cur ?? null;
  }

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    if (value !== "" && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(value));
    }
  }

  appendChild<T extends FakeNode>(child: T): T {
    return this.insertBefore(child, null);
  }

  insertBefore<T extends FakeNode>(child: T, reference: FakeNode | null): T {
    if (child.nodeType === 11) {
      for (const grand of [...child.childNodes]) {
        this.insertBefore(grand, reference);
      }
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (reference === null) {
      this.childNodes.push(child);
    } else {
      const idx = this.childNodes.indexOf(reference);
      if (idx === -1) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
    }
    return child;
  }

  removeChild<T extends FakeNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove() {
    this.parentNode?.removeChild(this);
  }

  insertAdjacentElement(position: string, element: FakeNode): FakeNode | null {
    const parent = this.parentNode;
    if (!parent) return null;
    if (position === "afterend") parent.insertBefore(element, this.nextSibling);
    else if (position === "beforebegin") parent.insertBefore(element, this);
    else if (position === "afterbegin")
      this.insertBefore(element, this.firstChild);
    else if (position === "beforeend") this.appendChild(element);
    return element;
  }

  contains(other: FakeNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  addEventListener(
    type: string,
    listener: Listener,
    options?: boolean | { capture?: boolean },
  ) {
    const capture =
      typeof options === "boolean" ? options : (options?.capture ?? false);
    const list = this.listeners.get(type) ?? [];
    if (
      !list.some(
        (entry) => entry.listener === listener && entry.capture === capture,
      )
    ) {
      list.push({ listener, capture });
      this.listeners.set(type, list);
    }
  }

  removeEventListener(
    type: string,
    listener: Listener,
    options?: boolean | { capture?: boolean },
  ) {
    const capture =
      typeof options === "boolean" ? options : (options?.capture ?? false);
    const list = this.listeners.get(type);
    if (!list) return;
    const next = list.filter(
      (entry) => !(entry.listener === listener && entry.capture === capture),
    );
    this.listeners.set(type, next);
  }

  dispatchEvent(event: FakeEvent): boolean {
    event.target = this;
    const path: FakeNode[] = [this];
    let cur: FakeNode | null = this.parentNode;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    // Capture phase (root -> target)
    for (let i = path.length - 1; i >= 0; i--) {
      if (event.cancelBubble) break;
      const node = path[i];
      event.eventPhase = i === 0 ? 2 : 1;
      event.currentTarget = node;
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (entry.capture) entry.listener(event);
      }
    }
    // Target + bubble phase (target -> root)
    for (let i = 0; i < path.length; i++) {
      if (event.cancelBubble) break;
      if (i > 0 && !event.bubbles) break;
      const node = path[i];
      event.eventPhase = i === 0 ? 2 : 3;
      event.currentTarget = node;
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (!entry.capture) entry.listener(event);
      }
    }
    return !event.defaultPrevented;
  }
}

class FakeText extends FakeNode {
  private data: string;

  constructor(data: string, ownerDocument: FakeDocument) {
    super(3, "#text", ownerDocument);
    this.data = data;
  }

  get nodeValue(): string {
    return this.data;
  }

  set nodeValue(value: string) {
    this.data = String(value);
  }

  override get textContent(): string {
    return this.data;
  }

  override set textContent(value: string) {
    this.data = String(value);
  }
}

class FakeComment extends FakeNode {
  data: string;

  constructor(data: string, ownerDocument: FakeDocument) {
    super(8, "#comment", ownerDocument);
    this.data = data;
  }

  override get textContent(): string {
    return "";
  }
}

class FakeDocumentFragment extends FakeNode {
  constructor(ownerDocument: FakeDocument) {
    super(11, "#document-fragment", ownerDocument);
  }
}

type FakeStyle = { [key: string]: unknown } & {
  setProperty: (name: string, value: string) => void;
  removeProperty: (name: string) => void;
};

function createFakeStyle(): FakeStyle {
  return {
    setProperty(name: string, value: string) {
      this[name] = value;
    },
    removeProperty(name: string) {
      delete this[name];
    },
  };
}

function closestElement(node: FakeNode, selector: string): FakeElement | null {
  let cur: FakeNode | null = node;
  while (cur) {
    if (cur instanceof FakeElement && cur.matches(selector)) return cur;
    cur = cur.parentNode;
  }
  return null;
}

export class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly namespaceURI: string;
  readonly attributes = new Map<string, string>();
  readonly style: FakeStyle = createFakeStyle();
  value = "";
  checked = false;
  tabIndex = -1;

  constructor(
    tagName: string,
    ownerDocument: FakeDocument,
    namespaceURI = "http://www.w3.org/1999/xhtml",
  ) {
    const normalized =
      namespaceURI === "http://www.w3.org/1999/xhtml"
        ? tagName.toUpperCase()
        : tagName;
    super(1, normalized, ownerDocument);
    this.tagName = normalized;
    this.namespaceURI = namespaceURI;
  }

  get id(): string {
    return this.attributes.get("id") ?? "";
  }

  set id(value: string) {
    this.setAttribute("id", value);
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(value: string) {
    this.setAttribute("class", value);
  }

  /** The part of DOMTokenList that Billing uses. */
  get classList() {
    const tokens = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (token: string) => tokens().includes(token),
      toggle: (token: string, force?: boolean) => {
        const has = tokens().includes(token);
        const next = force ?? !has;
        if (next !== has) {
          this.className = next
            ? [...tokens(), token].join(" ")
            : tokens()
                .filter((t) => t !== token)
                .join(" ");
        }
        return next;
      },
    };
  }

  get type(): string {
    return this.attributes.get("type") ?? "";
  }

  set type(value: string) {
    this.setAttribute("type", value);
  }

  get options(): FakeElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }

  get disabled(): boolean {
    return this.attributes.has("disabled");
  }

  set disabled(value: boolean) {
    if (value) this.attributes.set("disabled", "");
    else this.attributes.delete("disabled");
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name.toLowerCase(), String(value));
  }

  setAttributeNS(_ns: string | null, name: string, value: string) {
    this.setAttribute(name, value);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name.toLowerCase());
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  getBoundingClientRect() {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
      toJSON: () => ({}),
    };
  }

  getClientRects() {
    return [] as unknown[];
  }

  scrollIntoView() {
    // no-op in the fake DOM
  }

  scrollTo() {
    // no-op in the fake DOM
  }

  checkVisibility() {
    return true;
  }

  get offsetHeight() {
    return 0;
  }

  get offsetWidth() {
    return 0;
  }

  matches(selector: string): boolean {
    return selector
      .split(",")
      .some((part) => matchesSimpleSelector(this, part));
  }

  closest(selector: string): FakeElement | null {
    return closestElement(this, selector);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.findAll((el) => el.matches(selector));
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  attachEvent() {
    // No-op stub for React's non-DOM input-event polyfill path under Node Vitest
  }

  detachEvent() {
    // No-op stub for React's non-DOM input-event polyfill path under Node Vitest
  }

  blur() {
    if (this.ownerDocument?.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  click() {
    if (this.disabled) return;
    if (this.tagName === "INPUT" && this.type === "checkbox") {
      this.checked = !this.checked;
    } else if (this.tagName === "INPUT" && this.type === "radio") {
      this.checked = true;
    }
    this.dispatchEvent(
      new FakeMouseEvent("click", { bubbles: true, cancelable: true }),
    );
  }

  setInputValue(next: string) {
    this.focus();
    this.dispatchEvent(
      new FakeEvent("focusin", { bubbles: true, cancelable: false }),
    );
    this.dispatchEvent(
      new FakeEvent("focus", { bubbles: false, cancelable: false }),
    );
    this.value = String(next);
    this.dispatchEvent(
      new FakeEvent("input", { bubbles: true, cancelable: false }),
    );
    this.dispatchEvent(
      new FakeEvent("keyup", { bubbles: true, cancelable: false }),
    );
    this.dispatchEvent(
      new FakeEvent("change", { bubbles: true, cancelable: false }),
    );
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const matches: FakeElement[] = [];
    const walk = (node: FakeNode) => {
      for (const child of node.childNodes) {
        if (child instanceof FakeElement) {
          if (predicate(child)) matches.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return matches;
  }

  findOne(predicate: (el: FakeElement) => boolean): FakeElement | null {
    return this.findAll(predicate)[0] ?? null;
  }
}

class FakeDocument extends FakeNode {
  readonly documentElement: FakeElement;
  readonly head: FakeElement;
  readonly body: FakeElement;
  activeElement: FakeElement;
  defaultView: Record<string, unknown> | null = null;

  constructor() {
    super(9, "#document", null);
    this.documentElement = new FakeElement("html", this);
    this.head = new FakeElement("head", this);
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  createElementNS(ns: string, tag: string): FakeElement {
    return new FakeElement(tag, this, ns);
  }

  createTextNode(text: string): FakeText {
    return new FakeText(text, this);
  }

  createComment(data: string): FakeComment {
    return new FakeComment(data, this);
  }

  createDocumentFragment(): FakeDocumentFragment {
    return new FakeDocumentFragment(this);
  }

  getElementById(id: string): FakeElement | null {
    return this.documentElement.findOne((el) => el.id === id);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }

  querySelector(selector: string): FakeElement | null {
    return this.documentElement.querySelector(selector);
  }

  createTreeWalker(root: FakeNode) {
    const nodes = root instanceof FakeElement ? root.findAll(() => true) : [];
    let index = -1;
    const walker: { currentNode: FakeNode; nextNode: () => boolean } = {
      currentNode: root,
      nextNode(): boolean {
        index += 1;
        if (index >= nodes.length) return false;
        walker.currentNode = nodes[index];
        return true;
      },
    };
    return walker;
  }
}

export interface MountedTree {
  container: FakeElement;
  rerender: (element: ReactElement) => void;
  unmount: () => void;
}

const SAVED_GLOBALS = new Map<string, unknown>();

class FakeHTMLIFrameElement extends FakeElement {}

function installFakeDom(): FakeDocument {
  const doc = new FakeDocument();
  const computedStyle = () => {
    const style: Record<string, unknown> = {
      animationName: "none",
      animationFillMode: "none",
      display: "block",
      position: "static",
      zIndex: "auto",
      overflow: "visible",
      overflowX: "visible",
      overflowY: "visible",
      transform: "none",
      willChange: "auto",
      contain: "none",
      filter: "none",
      backdropFilter: "none",
      perspective: "none",
      clipPath: "none",
      mask: "none",
      inset: "auto",
      setProperty: () => undefined,
      removeProperty: () => undefined,
      getPropertyValue: () => "",
    };
    return style;
  };
  const win: Record<string, unknown> = {
    document: doc,
    Event: FakeEvent,
    CustomEvent: FakeCustomEvent,
    MouseEvent: FakeMouseEvent,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeHTMLIFrameElement,
    location: { href: "https://connect.example/d/billing" },
    navigator: { userAgent: "vitest-fake-dom" },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
    getSelection: () => ({
      anchorNode: null,
      anchorOffset: 0,
      focusNode: null,
      focusOffset: 0,
    }),
    getComputedStyle: computedStyle,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (callback: (time: number) => void) =>
      setTimeout(() => callback(0), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
    NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
    CSS: { escape: (value: string) => value },
  };
  win.window = win;
  win.self = win;
  win.top = win;
  doc.defaultView = win;

  const entries: [string, unknown][] = [
    ["IS_REACT_ACT_ENVIRONMENT", true],
    ["window", win],
    ["document", doc],
    ["Node", FakeNode],
    ["Element", FakeElement],
    ["HTMLElement", FakeElement],
    ["HTMLIFrameElement", FakeHTMLIFrameElement],
    ["Event", FakeEvent],
    ["CustomEvent", FakeCustomEvent],
    ["MouseEvent", FakeMouseEvent],
    ["getComputedStyle", win.getComputedStyle],
    ["requestAnimationFrame", win.requestAnimationFrame],
    ["cancelAnimationFrame", win.cancelAnimationFrame],
    ["ResizeObserver", win.ResizeObserver],
    ["MutationObserver", win.MutationObserver],
    ["NodeFilter", win.NodeFilter],
    ["CSS", win.CSS],
  ];

  const target = globalThis as Record<string, unknown>;
  for (const [key, value] of entries) {
    if (!SAVED_GLOBALS.has(key)) {
      SAVED_GLOBALS.set(key, key in target ? target[key] : undefined);
    }
    target[key] = value;
  }
  return doc;
}

function restoreGlobals() {
  const target = globalThis as Record<string, unknown>;
  for (const [key, value] of SAVED_GLOBALS.entries()) {
    if (value === undefined) delete target[key];
    else target[key] = value;
  }
  SAVED_GLOBALS.clear();
}

export function mountReact(element: ReactElement): MountedTree {
  const doc = installFakeDom();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root: Root | null = null;
  act(() => {
    root = createRoot(container as unknown as Element);
    root.render(element);
  });
  return {
    container,
    rerender(next) {
      act(() => {
        root?.render(next);
      });
    },
    unmount() {
      act(() => {
        root?.unmount();
      });
      container.remove();
      restoreGlobals();
    },
  };
}
