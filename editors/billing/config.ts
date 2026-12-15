import type { PHAppConfig } from "@powerhousedao/reactor-browser";

export const editorConfig: PHAppConfig = {
  isDragAndDropEnabled: false,
  allowedDocumentTypes: ["powerhouse/invoice"],
};

/**
 * Optional explicit trusted local-dev Switchboard override (loopback only,
 * e.g. "http://localhost:7292/graphql/billing-api"). Ignored unless both the
 * Connect page origin and this URL are loopback hosts.
 */
export const billingLocalApiOverride: string | null = null;
