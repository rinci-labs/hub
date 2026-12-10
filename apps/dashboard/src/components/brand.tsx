import { AsciiField, PixelLogo } from "@rinci/brand/react";
import { branding, isDefaultBrand } from "@/branding";

/** Square mark: the install's own image, or the RINCI pixel mark. */
export function BrandMark({ size }: { size: number }) {
  if (branding.markUrl) {
    return (
      <img
        alt=""
        className="shrink-0 rounded-[22%] object-contain"
        height={size}
        src={branding.markUrl}
        width={size}
      />
    );
  }
  if (!isDefaultBrand()) {
    // A renamed install without a mark gets its initial, not the RINCI logo.
    return (
      <span
        aria-hidden="true"
        className="flex shrink-0 items-center justify-center rounded-[22%] bg-signal font-medium text-ink"
        style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }}
      >
        {branding.name.charAt(0).toUpperCase()}
      </span>
    );
  }
  return <PixelLogo label={branding.name} mark width={size} />;
}

/** Wide logo for the sign-in page: own image, the RINCI wordmark, or the name. */
export function BrandWordmark({ height }: { height: number }) {
  if (branding.logoUrl) {
    return <img alt={branding.name} className="w-auto object-contain" src={branding.logoUrl} style={{ height }} />;
  }
  if (isDefaultBrand()) {
    return (
      <span className="flex items-center gap-3">
        <PixelLogo label="Rinci" width={Math.round(height * 3)} />
        <span className="pixel-type text-[11px] text-signal">Hub</span>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-3">
      <BrandMark size={height} />
      <span className="text-[18px] font-medium tracking-tight text-paper">{branding.name}</span>
    </span>
  );
}

/** The animated ASCII mark, unless the install turned it off. Decoration only. */
export function BrandAscii() {
  return branding.asciiArt ? <AsciiField /> : null;
}
