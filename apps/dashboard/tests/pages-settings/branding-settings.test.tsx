import { describe, expect, it } from "bun:test";
import { screen, waitFor } from "@testing-library/react";

import type { BrandingOverrides, BrandingSettingsView } from "@/api";
import {
  BrandingSettings,
  MAX_BRANDING_IMAGE_BYTES,
  cleanBranding,
  readBrandingImage,
  sameBranding,
} from "@/dashboard/branding-settings";
import { confirmWith, fakeApi, renderPage } from "../pages-core/helpers";
import { quietQueryErrors } from "../pages-build/render-page";

quietQueryErrors();

function renderBranding(stored: BrandingOverrides = {}) {
  const saved: BrandingOverrides[] = [];
  let applied = 0;
  const { client } = fakeApi({
    brandingSettings: async () => ({ branding: stored, updatedAt: null }),
    updateBrandingSettings: async (branding): Promise<BrandingSettingsView> => {
      saved.push(branding);
      return { branding, updatedAt: "2026-12-15T10:00:00.000Z" };
    },
  });
  const utils = renderPage(
    <BrandingSettings
      cacheKey="test"
      client={client}
      onApplied={() => {
        applied += 1;
      }}
    />,
  );
  return { ...utils, saved, applied: () => applied };
}

const saveButton = () => screen.getByRole("button", { name: "Save branding" }) as HTMLButtonElement;

describe("BrandingSettings", () => {
  it("edits the name, tagline and accent, previews them, and saves only what is set", async () => {
    const { user, saved, applied } = renderBranding();
    const name = await screen.findByLabelText(/^Name/);
    expect(saveButton().disabled).toBe(true);
    await user.type(name, "Mulfu");
    await user.type(screen.getByLabelText(/^Tagline/), "Mail for Mulfu");
    const accent = screen.getByRole("textbox", { name: "Accent colour" });
    await user.clear(accent);
    // Pasted: Rinci UI's InputColor commits a 3-digit hex while typing
    // ("#22c" becomes #2222CC), so typing a 6-digit value key by key fails.
    await user.click(accent);
    await user.paste("#22c55e");
    const preview = screen.getByTestId("branding-preview");
    expect(preview.textContent).toContain("Mulfu");
    expect(preview.textContent).toContain("Mail for Mulfu");

    await user.click(saveButton());
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({ name: "Mulfu", tagline: "Mail for Mulfu", colors: { signal: "#22C55E" } });
    expect(applied()).toBe(1);
  });

  it("flags an accent that is not a colour and saves nothing", async () => {
    const { user } = renderBranding();
    const accent = await screen.findByRole("textbox", { name: "Accent colour" });
    await user.clear(accent);
    await user.type(accent, "notacolour");
    expect(accent.getAttribute("aria-invalid")).toBe("true");
    expect(saveButton().disabled).toBe(true);
  });


  it("puts a stored icon back to the default, and resets everything after confirming", async () => {
    const icon = "data:image/png;base64,AAAA";
    const { user, saved } = renderBranding({ name: "Mulfu", markUrl: icon, corners: "round" });
    await screen.findByDisplayValue("Mulfu");
    await user.click(screen.getByRole("button", { name: "Use default" }));
    await user.click(saveButton());
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({ name: "Mulfu", corners: "round" });

    await user.click(screen.getByRole("button", { name: "Reset all" }));
    await confirmWith(user, "Reset branding?", "Reset branding");
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]).toEqual({});
  });
});

describe("BrandingSettings: accent", () => {
  it("drops an accent override with Use default under the field", async () => {
    const { user, saved } = renderBranding({ colors: { signal: "#0A54FF" } });
    const accent = await screen.findByRole("textbox", { name: "Accent colour" });
    expect((accent as HTMLInputElement).value).toBe("#0A54FF");
    await user.click(screen.getByRole("button", { name: "Use default" }));
    await user.click(saveButton());
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({});
  });
});

describe("branding settings helpers", () => {
  it("cleans and compares values field by field", () => {
    expect(cleanBranding({ name: "", tagline: "x", colors: { signal: undefined }, landing: { enabled: false } })).toEqual({
      tagline: "x",
      landing: { enabled: false },
    });
    expect(sameBranding({ name: "a", colors: { signal: "#fff" } }, { colors: { signal: "#fff" }, name: "a", tagline: "" })).toBe(true);
    expect(sameBranding({ name: "a" }, { name: "b" })).toBe(false);
  });

  it("reads images as data URLs and refuses other types and large files", async () => {
    const png = new File([new Uint8Array([137, 80, 78, 71])], "mark.png", { type: "image/png" });
    expect(await readBrandingImage(png)).toStartWith("data:image/png;base64,");
    const html = new File(["<p>x</p>"], "x.html", { type: "text/html" });
    await expect(readBrandingImage(html)).rejects.toThrow("Use a PNG, JPEG, WebP, GIF or SVG image.");
    const big = new File([new Uint8Array(MAX_BRANDING_IMAGE_BYTES + 1)], "big.png", { type: "image/png" });
    await expect(readBrandingImage(big)).rejects.toThrow("larger than 256 KB");
  });
});
