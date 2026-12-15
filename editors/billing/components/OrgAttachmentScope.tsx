import { useMemo } from "react";
import type { ReactNode } from "react";
import {
  PHStoreProvider,
  ambientRenownTokenProvider,
} from "@powerhousedao/reactor-browser";
import { createOrgAttachmentStore } from "../lib/orgAttachments.js";

/**
 * Scopes the attachment hooks below it to the organization Switchboard that
 * serves the opened drive. The service lives in this provider's own store, so
 * Connect's global attachment service, and the private-draft guard that holds
 * it, are never touched. Without a trusted endpoint the hooks below get no
 * client at all.
 */
export function OrgAttachmentScope({
  endpointUrl,
  children,
}: {
  endpointUrl: string | null | undefined;
  children: ReactNode;
}) {
  const store = useMemo(
    () =>
      createOrgAttachmentStore({
        endpointUrl,
        getToken: ambientRenownTokenProvider,
      }),
    [endpointUrl],
  );
  return <PHStoreProvider store={store}>{children}</PHStoreProvider>;
}
