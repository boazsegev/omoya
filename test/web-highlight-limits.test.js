import { test, expect } from "bun:test";
import { highlightEligibility } from "../lib/app/web/public/highlight-limits.js";

test("highlighting includes exact MiB boundaries and disables each tier independently", () => {
  expect(highlightEligibility("a".repeat(1024 * 1024))).toEqual({ local: true, enhanced: true });
  expect(highlightEligibility("a".repeat(1024 * 1024 + 1))).toEqual({ local: true, enhanced: false });
  expect(highlightEligibility("a".repeat(2 * 1024 * 1024))).toEqual({ local: true, enhanced: false });
  expect(highlightEligibility("a".repeat(2 * 1024 * 1024 + 1))).toEqual({ local: false, enhanced: false });
});

test("highlighting measures UTF-8 bytes rather than UTF-16 characters", () => {
  expect(highlightEligibility("é".repeat(512 * 1024))).toEqual({ local: true, enhanced: true });
  expect(highlightEligibility("é".repeat(512 * 1024 + 1))).toEqual({ local: true, enhanced: false });
  expect(highlightEligibility("😀".repeat(512 * 1024 + 1))).toEqual({ local: false, enhanced: false });
});
