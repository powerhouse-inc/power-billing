/**
 * Import this first in tests that mount document-engineering Select /
 * CountryCodeField controls. React DOM records whether a browser exists when
 * it is imported; a tiny browser-shaped global makes its layout effects and
 * portals work under the fake DOM in test-dom.ts.
 */
function stubElement(tag = "div"): Record<string, unknown> {
  return {
    nodeType: 1,
    nodeName: tag.toUpperCase(),
    tagName: tag.toUpperCase(),
    style: {
      setProperty() {},
      removeProperty() {},
      getPropertyValue() {
        return "";
      },
    },
    setAttribute() {},
    removeAttribute() {},
    getAttribute() {
      return null;
    },
    appendChild() {},
    removeChild() {},
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    blur() {},
    click() {},
  };
}

const fakeDocument: Record<string, unknown> = {
  nodeType: 9,
  documentElement: stubElement("html"),
  head: stubElement("head"),
  body: stubElement("body"),
  createElement: (tag: string) => stubElement(tag),
  createTextNode: () => ({ nodeType: 3 }),
  createComment: () => ({ nodeType: 8 }),
  addEventListener() {},
  removeEventListener() {},
  getElementById() {
    return null;
  },
};
const fakeWindow: Record<string, unknown> = {
  document: fakeDocument,
  navigator: { userAgent: "" },
  location: { protocol: "https:" },
  addEventListener() {},
  removeEventListener() {},
  setTimeout,
  clearTimeout,
};
fakeWindow.window = fakeWindow;
fakeWindow.self = fakeWindow;
fakeWindow.top = fakeWindow;

const globals = globalThis as Record<string, unknown>;
globals.window = fakeWindow;
globals.document = fakeDocument;
globals.self = fakeWindow;
