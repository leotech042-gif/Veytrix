"use client";

/** Transparent Veytrix logo loader with a soft ease-in — pages, rooms, chart. */
export function VeytrixLoader({
  label = "Loading…",
  variant = "overlay",
}: {
  label?: string;
  /** overlay = full panel fade; inline = chart-sized; fullscreen = page boot */
  variant?: "overlay" | "inline" | "fullscreen";
}) {
  return (
    <div
      className={`vx-loader vx-loader-${variant}`}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <span className="vx-loader-glow" aria-hidden="true" />
      <img
        className="vx-loader-logo"
        src="/logo.svg"
        alt=""
        width={72}
        height={72}
        draggable={false}
      />
    </div>
  );
}
