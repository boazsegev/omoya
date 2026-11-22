import { test, expect } from "bun:test";
import { fileReference } from "../lib/app/web/public/app/logic/file-reference.js";
test("file references name each relative path once and qualify foreign projects without host paths", () => {
  expect(fileReference("README.md", "example", true)).toBe("`README.md`");
  expect(fileReference("docs/guide.md", "sample", false)).toBe("`docs/guide.md`@`sample`");
  expect(fileReference("", "sample", false)).toBe("`.`@`sample`");
  expect(fileReference("a`b.md", "example", true)).toBe("``a`b.md``");
  expect(fileReference("a`b.md", "pro`ject", false)).toBe("``a`b.md``@``pro`ject``");
});
