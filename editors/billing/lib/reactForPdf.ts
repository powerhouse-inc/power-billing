import * as React from "react";

/**
 * A package is built with the development half of the PDF library's renderer,
 * and a built Connect lends it the production React, which lacks the queue
 * that this half looks into. Without one every export ended with an error.
 */
export function lendActQueue() {
  const shared = (
    React as unknown as Record<string, { actQueue?: unknown } | undefined>
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (shared && shared.actQueue === undefined) shared.actQueue = null;
}
