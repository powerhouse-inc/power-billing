import { useEffect, useRef, useId } from "react";
import type { ReactNode, ButtonHTMLAttributes } from "react";
import { X } from "lucide-react";
import { stages } from "./vocabulary.js";
import type { Stage } from "./vocabulary.js";

export function Status({ value }: { value: Stage }) {
  const [label, tone, Icon] = stages[value];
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
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: "primary" | "secondary" | "quiet" | "danger";
}) {
  return (
    <button
      type="button"
      className={"bl-btn " + className}
      data-kind={kind}
      {...rest}
    />
  );
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const el = ref.current!;
    const opener = document.activeElement;
    el.showModal();
    return () => {
      el.close();
      const restore =
        opener instanceof HTMLElement && opener.isConnected
          ? opener
          : document.querySelector<HTMLElement>(".ds-content h1");
      restore?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={close}
      className="bl-dialog"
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
export function Segment({
  items,
  value,
  change,
  label,
}: {
  items: readonly string[];
  value: string;
  change: (value: string) => void;
  label: string;
}) {
  return (
    <div className="bl-segment" role="group" aria-label={label}>
      {items.map((name) => (
        <button
          type="button"
          key={name}
          aria-pressed={name === value}
          onClick={() => change(name)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
