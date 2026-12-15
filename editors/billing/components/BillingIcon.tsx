import { useId } from "react";

export function BillingIcon({
  size = 24,
  className,
}: {
  size?: number;
  className?: string;
}) {
  const gradientId = useId();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 512 512"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#32373b" />
          <stop offset="1" stopColor="#181b1d" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="68" fill={`url(#${gradientId})`} />
      <g
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="20"
      >
        <path
          stroke="#f3f5f7"
          d="M338 223V107H126V389L163 359 199 389 234 359M183 170H278M183 229H240"
        />
        <path stroke="#329dff" d="M274 377 389 262M307 262H389V344" />
      </g>
    </svg>
  );
}
