import { BILLING_DRIVE_ICON } from "../lib/billing-icon.js";

/**
 * The Billing icon, drawn from the same SVG the Billing drives carry
 * (hosts/connect/branding/billing-icon.svg via lib/billing-icon.ts), so the
 * app, its drives and the design system show one icon.
 */
export function BillingIcon({
  size = 24,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <img
      src={BILLING_DRIVE_ICON}
      width={size}
      height={size}
      className={className}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}
