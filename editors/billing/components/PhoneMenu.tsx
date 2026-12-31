import { useEffect, useRef } from "react";
import type { ReactNode, Ref } from "react";
import type { Stage } from "../phone/phone-sidebar.js";

/**
 * Billing's sidebar over the page, on a phone. No <dialog>, which would lie
 * over Connect's bar of apps: that comes with it (phone/phone-sidebar.ts).
 */
export function PhoneMenu({
  ref,
  stage,
  onClose,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  stage: NonNullable<Stage>;
  onClose: () => void;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const isOpen = stage === "open";
  useEffect(() => {
    if (!isOpen) return;
    const opener = document.activeElement;
    menu.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, [isOpen]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Billing menu"
      inert={!isOpen}
      data-app-sidebar={stage}
    >
      <button
        type="button"
        data-app-dim
        aria-label="Close menu"
        onClick={onClose}
      />
      <div ref={menu} data-app-drawer tabIndex={-1} className="ba-drawer">
        {children}
      </div>
    </div>
  );
}
