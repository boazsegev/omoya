import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import Context from "../lib/context.js";
import { inspect } from "../tools/file/inspect.js";
import { packageFetch } from "../tools/web/fetch/index.js";

const root = `./ai-tmp/shell-script-mime-${process.pid}`;
const script = "#!/bin/sh\n# not a heading\necho hi\n";
const context = { env: { folder: resolve(root), settings: {} }, agent: { folder: resolve(root) }, io: { fileSupports: () => false } };
beforeAll(async () => {
  await mkdir(root, { recursive: true });
  for (const extension of ["sh", "bash", "zsh"]) await writeFile(`${root}/run.${extension}`, script);
});
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

for (const extension of ["sh", "bash", "zsh"]) {
  test(`.${extension} files are shell scripts to file-read and attachments`, async () => {
    const output = await inspect({ path: `run.${extension}` }, context);
    expect(output).toStartWith("[text/x-shellscript;");
    expect(output).toContain("echo hi");
    expect(Context.contentBinary(`run.${extension}`, Buffer.from(script)).mimetype).toBe("text/x-shellscript");
  });
}

test("web-fetch reads local shell scripts as text", async () => {
  expect(await packageFetch({ url: "file://run.sh" }, context)).toContain("echo hi");
});
