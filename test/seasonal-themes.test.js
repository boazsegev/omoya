import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createTheme } from "../lib/app/gtui/theme.js";
import { resolveTheme } from "../lib/app/tui/theme-data.js";

function luminance(hex) {
  const channels = hex.slice(1).match(/../g).map((byte) => {
    const value = parseInt(byte, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

for (const name of ["Omoya-Sakura", "Indian-Summer"]) {
  describe(name, () => {
    const themes = JSON.parse(readFileSync(`themes/${name.toLowerCase()}.json`, "utf8"));
    test("dark surfaces stay near-black with a visible elevation hierarchy", () => {
      const palette = themes[name].dark;
      const background = luminance(palette.background.bg);
      const surface = luminance(palette.button.bg);
      const hover = luminance(palette["button.hover"].bg);
      expect(background).toBeLessThan(0.005);
      expect(surface).toBeGreaterThan(background);
      expect(surface).toBeLessThan(0.01);
      expect(hover).toBeGreaterThan(surface);
      expect(hover).toBeLessThan(0.025);
      expect(palette["message.user"].bg).toBe(palette.button.bg);
      expect(palette["md.code"].bg).toBe(palette.button.bg);
    });
    for (const mode of ["light", "dark"]) {
      test(`${mode} resolves every palette role with accessible contrast`, () => {
        const palette = themes[name][mode];
        const theme = createTheme(resolveTheme({ tui: { theme: name }, themes }), { dark: mode === "dark" });
        expect(theme.resolve("md.strong").fg).not.toBe(theme.resolve("md.text").fg);
        expect(themes[name]["md.strong"].bold).toBe(true);
        const accentRoles = ["accent", "md.em", "md.link", "md.code", "tool.result", "notice.action"];
        expect(new Set(accentRoles.map((role) => palette[role].fg)).size).toBe(6);
        const surfaces = [palette.background.bg, palette.button.bg, palette["button.hover"].bg];
        for (const [role, token] of Object.entries(palette)) {
          if (!token.fg) continue;
          expect(theme.resolve(role).fg, role).toBe(token.fg);
          const isGraphic = role.includes("border") || role === "md.hr" || role === "cursor";
          const backgrounds = token.bg ? [token.bg] : surfaces;
          for (const background of backgrounds) {
            expect(contrast(token.fg, background), `${mode} ${role} on ${background}`).toBeGreaterThanOrEqual(isGraphic ? 3 : 4.5);
          }
        }
      });
    }
  });
}
