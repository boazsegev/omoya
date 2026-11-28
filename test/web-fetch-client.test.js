import { describe, test } from "bun:test";
import { webFetchClientCases } from "./web-fetch-client-cases.js";

describe("unified web-fetch HTTP client", () => {
  for (const [name, run] of webFetchClientCases) test(name, run);
});
