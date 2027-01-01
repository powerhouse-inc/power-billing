import { AlertCircle } from "lucide-react";
import { useEffect, useRef } from "react";

/**
 * Why a new draft could not be made. "New invoice" is in the top bar of every
 * page, also of one that is scrolled down, so this comes into view by itself.
 */
export function DraftActionError({ message }: { message: string }) {
  const callout = useRef<HTMLDivElement>(null);
  useEffect(() => {
    callout.current?.scrollIntoView({ block: "center" });
  }, [message]);

  return (
    <div ref={callout} className="bl-callout" role="alert" data-tone="red">
      <AlertCircle aria-hidden="true" />
      {message}
    </div>
  );
}
