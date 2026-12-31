/**
 * Lightweight DOM harness for interactive React 19 component tests under
 * Vitest's Node environment. Supports `<dialog>`, `<input type="file">`,
 * checkboxes, buttons, and bubbling `click`/`change` events.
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

  get previousSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }

  get isConnected(): boolean {
    if (this.ownerDocument === null) return true;
    let cur = this.parentNode;
    while (cur) {
      if (cur === this.ownerDocument) return true;
      cur = cur.parentNode;
    }
    return false;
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

  append(...children: FakeNode[]) {
    for (const child of children) this.appendChild(child);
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
    this.listeners.set(
      type,
      list.filter(
        (entry) => !(entry.listener === listener && entry.capture === capture),
      ),
    );
  }

  dispatchEvent(event: FakeEvent): boolean {
    event.target = this;
    const path: FakeNode[] = [this];
    let cur: FakeNode | null = this.parentNode;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0; i--) {
      if (event.cancelBubble) break;
      const node = path[i];
      event.eventPhase = i === 0 ? 2 : 1;
      event.currentTarget = node;
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (entry.capture) entry.listener(event);
      }
    }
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

export class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly namespaceURI: string;
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  private _value = "";
  private _checked = false;
  selected = false;
  defaultValue = "";
  defaultChecked = false;
  open = false;
  files: File[] | null = null;
  tabIndex = -1;
  oninput: unknown = null;
  onchange: unknown = null;

  get value(): string {
    return this._value;
  }

  set value(v: string) {
    this._value = String(v);
  }

  get checked(): boolean {
    return this._checked;
  }

  set checked(v: boolean) {
    this._checked = Boolean(v);
  }

  get options(): FakeElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }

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

  get type(): string {
    // Like the DOM, an <input> without a type attribute is a text input.
    return (
      this.attributes.get("type") ?? (this.tagName === "INPUT" ? "text" : "")
    );
  }

  set type(value: string) {
    this.setAttribute("type", value);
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

  showModal() {
    this.open = true;
    this.setAttribute("open", "");
  }

  close() {
    this.open = false;
    this.removeAttribute("open");
  }

  scrollTo() {
    // The test DOM has no layout or scroll position.
  }

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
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
      this._checked = !this._checked;
    } else if (this.tagName === "INPUT" && this.type === "radio") {
      this._checked = true;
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
    this._value = String(next);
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

  selectFiles(fileList: File[]) {
    this.files = fileList;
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

  querySelectorAll(selector: string): FakeElement[] {
    const radioMatch = selector.match(
      /^input\[type=radio\]\[name="([^"]+)"\]$/,
    );
    if (radioMatch) {
      const name = radioMatch[1];
      return this.findAll(
        (el) =>
          el.tagName === "INPUT" &&
          el.type === "radio" &&
          el.getAttribute("name") === name,
      );
    }
    return [];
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

  querySelector(): FakeElement | null {
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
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
  const win: Record<string, unknown> = {
    document: doc,
    Event: FakeEvent,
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
    // Set by a test that wants a certain screen.
    matchMedia: (globalThis as { matchMedia?: unknown }).matchMedia,
    getSelection: () => ({
      anchorNode: null,
      anchorOffset: 0,
      focusNode: null,
      focusOffset: 0,
    }),
  };
  win.window = win;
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
    ["MouseEvent", FakeMouseEvent],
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
