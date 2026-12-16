import { useEffect, useId, useRef } from "react";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { X } from "lucide-react";
import { getStageMeta } from "../vocabulary.js";
import type { Stage } from "../vocabulary.js";

export function Status({
  value,
  finalRejection = false,
}: {
  value: Stage;
  finalRejection?: boolean;
}) {
  const [label, tone, Icon] = getStageMeta(value, finalRejection);
  return (
    <span className="bl-badge" data-tone={tone}>
      <Icon size={14} aria-hidden />
      {label}
    </span>
  );
}

export function Button({
  kind = "secondary",
  className = "",
  type = "button",
  ...rest
}: ComponentPropsWithRef<"button"> & {
  kind?: "primary" | "secondary" | "quiet" | "danger";
}) {
  return (
    <button
      type={type}
      className={className ? `bl-btn ${className}` : "bl-btn"}
      data-kind={kind}
      {...rest}
    />
  );
}

export function Dialog({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const opener = document.activeElement;
    if (!el.open && typeof el.showModal === "function") {
      el.showModal();
    }
    return () => {
      if (el.open && typeof el.close === "function") {
        el.close();
      }
      const restore =
        opener instanceof HTMLElement && opener.isConnected
          ? opener
          : document.querySelector<HTMLElement>(".billing .bl-content h1");
      restore?.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      className={wide ? "bl-dialog bl-dialog-wide" : "bl-dialog"}
    >
      <div className="bl-between">
        <h2 id={id}>{title}</h2>
        <Button kind="quiet" aria-label="Close dialog" onClick={close}>
          <X />
        </Button>
      </div>
      {children}
    </dialog>
  );
}

export function Segment<T extends string>({
  items,
  value,
  change,
  label,
  badges,
}: {
  items: readonly T[];
  value: T;
  change: (value: T) => void;
  label: string;
  badges?: Partial<Record<T, string | number>>;
}) {
  return (
    <div className="bl-segment" role="group" aria-label={label}>
      {items.map((name) => {
        const badge = badges?.[name];
        return (
          <button
            type="button"
            key={name}
            aria-pressed={name === value}
            onClick={() => change(name)}
          >
            <span>{name}</span>
            {badge !== undefined ? (
              <span className="bl-segment-badge" aria-hidden="true">
                {badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
