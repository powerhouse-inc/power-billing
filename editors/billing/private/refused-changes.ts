import type { useSyncList } from "@powerhousedao/reactor-browser";

type Remote = ReturnType<typeof useSyncList>[number];

/**
 * Whether the host of this drive turned changes away for good, for example
 * because the account may only read it by now. Connect doesn't send them again
 * and still calls the drive connected, so nobody would know.
 */
export function hasRefusedChanges({ channel }: Remote): boolean {
  return channel.deadLetter.items.some(
    // ChannelErrorSource.Outbox, an enum that Connect doesn't give to apps.
    ({ error }) => (error?.source as string | undefined) === "outbox",
  );
}
