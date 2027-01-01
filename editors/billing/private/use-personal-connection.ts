import { useEffect, useState } from "react";
import type { PrivateStoragePort } from "./workspace.js";

const LOOK_EVERY_MS = 2_000;
const TRY_AGAIN_MS = 4_000;
const LATEST_MS = 60_000;

/**
 * Keeps the personal drive's connection alive. Connect drops it for as long as
 * the page is open when the drive's host doesn't answer as the page starts, so
 * nothing would be sent or arrive any more until a reload. This starts it
 * again: after a few seconds, then less often, and at once when the network or
 * the person comes back. Answers whether it is down now.
 */
export function usePersonalConnection(
  port: Pick<PrivateStoragePort, "isRemoteDown" | "restartRemote">,
  personal: { driveId: string; graphqlEndpoint: string } | null,
): boolean {
  const [down, setDown] = useState(false);
  const driveId = personal?.driveId;
  const graphqlEndpoint = personal?.graphqlEndpoint;

  useEffect(() => {
    if (!driveId || !graphqlEndpoint) return;
    const remote = { driveId, graphqlEndpoint };
    let wait = TRY_AGAIN_MS;
    let next = 0;
    let trying = false;

    const look = async () => {
      if (trying) return;
      const isDown = port.isRemoteDown(remote);
      setDown(isDown);
      if (!isDown || document.hidden || Date.now() < next) return;
      trying = true;
      try {
        await port.restartRemote(remote);
        wait = TRY_AGAIN_MS;
      } catch {
        // Its host is still away: what was changed waits on this device.
        next = Date.now() + wait;
        wait = Math.min(wait * 2, LATEST_MS);
      } finally {
        trying = false;
      }
    };
    const atOnce = () => {
      next = 0;
      void look();
    };

    void look();
    const timer = setInterval(() => void look(), LOOK_EVERY_MS);
    window.addEventListener("online", atOnce);
    document.addEventListener("visibilitychange", atOnce);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", atOnce);
      document.removeEventListener("visibilitychange", atOnce);
      setDown(false);
    };
  }, [port, driveId, graphqlEndpoint]);

  return down;
}
