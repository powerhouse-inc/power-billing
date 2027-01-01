/**
 * The invoice form brings Connect's own document bar with it. Billing hides
 * that bar, but its buttons still ask Connect's store for the open document,
 * and Connect has no draft of this device (ADR 0029): the form would not open.
 *
 * So inside the form the store answers with the draft as it is kept here.
 * Everything else in it is Connect's, and follows it.
 */
import {
  createPHStore,
  getPHStore,
  PHStoreProvider,
  subscribePHStore,
  usePHStore,
} from "@powerhousedao/reactor-browser";
import type { IDocumentCache } from "@powerhousedao/reactor-browser";
import type { PHDocument } from "document-model";
import { useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";

/** As React's `use` reads it: at once, without a fallback in between. */
function loaded(document: PHDocument): Promise<PHDocument> {
  return Object.assign(Promise.resolve(document), {
    status: "fulfilled" as const,
    value: document,
  });
}

/** Connect's document cache, which also knows the one draft. */
function cacheWith(draft: PHDocument, connect: IDocumentCache | undefined) {
  const { id } = draft.header;
  let now = loaded(draft);
  const ears = new Set<() => void>();
  const absent = (asked: string) =>
    Promise.reject(new Error(`Connect has no document ${asked}.`));
  const cache: IDocumentCache = {
    get: (asked, refetch) =>
      asked === id ? now : (connect?.get(asked, refetch) ?? absent(asked)),
    getBatch: (asked, refetch) =>
      asked.includes(id)
        ? Promise.all(asked.map((one) => cache.get(one, refetch)))
        : (connect?.getBatch(asked, refetch) ?? Promise.resolve([])),
    subscribe(asked, ear) {
      const others = [asked].flat().filter((one) => one !== id);
      const stop = others.length > 0 && connect?.subscribe(others, ear);
      ears.add(ear);
      return () => {
        ears.delete(ear);
        if (stop) stop();
      };
    },
  };
  return {
    cache,
    update(document: PHDocument) {
      now = loaded(document);
      for (const ear of [...ears]) ear();
    },
  };
}

export function KeptDraftStore({
  document,
  children,
}: {
  document: PHDocument;
  children: ReactNode;
}) {
  const connect = usePHStore() ?? getPHStore();
  const [{ store, draft }] = useState(() => {
    const draft = cacheWith(document, connect?.documentCache);
    return {
      draft,
      store: createPHStore({ ...connect, documentCache: draft.cache }),
    };
  });
  useLayoutEffect(() => draft.update(document), [draft, document]);
  useLayoutEffect(() => {
    if (!connect) return;
    const follow = () => {
      const { documentCache: _own, ...rest } = connect;
      Object.assign(store, rest);
    };
    follow();
    return subscribePHStore(connect, follow);
  }, [connect, store]);
  return <PHStoreProvider store={store}>{children}</PHStoreProvider>;
}
