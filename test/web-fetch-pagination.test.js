import { expect, test } from "bun:test";
import { packageFetch, __resetPackageFetchForTests } from "../tools/web/fetch/index.js";

test("web-fetch pages Unicode characters and saves complete responses beyond byte limits", async () => {
  __resetPackageFetchForTests();
  const context = { env: { settings: { web: { readability: false } } } };
  const options = { fetch: async () => new Response("😀abcdef", { headers: { "content-type": "text/plain" } }) };
  const first = await packageFetch({ url: "https://pagination.test/", limit: 2 }, context, options);
  expect(first).toEndWith("😀a");
  expect(first).toContain("offset: 2");
  expect(await packageFetch({ url: "https://pagination.test/", offset: 2, limit: 2 }, context, options)).toEndWith("bc");
  const body = "x".repeat(5_000_001) + "TAIL";
  const complete = await packageFetch({ url: "https://pagination.test/large", offset: 10, limit: 2 }, context, {
    complete: true,
    fetch: async () => new Response(body, { headers: { "content-type": "text/plain" } }),
  });
  expect(complete).toEndWith(body);
  expect(complete).not.toContain("Truncated:");
});
