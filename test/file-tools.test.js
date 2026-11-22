import { test, expect, afterEach } from "bun:test";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { toolDescription } from "../tools/file.js";
const root = `./ai-tmp/file-tools-${process.pid}`;
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
async function setup() {
  await mkdir(root, { recursive: true });
  await writeFile(`${root}/a.txt`, "one\ntwo\n");
  await writeFile(`${root}/b.txt`, "X\nY\n");
  const context = { env: { folder: resolve(root), settings: {} }, storage: {} };
  const tools = toolDescription();
  return (name, args) => tools[name].fn(args, context);
}
test("publishes seven closed additive tool schemas", () => {
  const tools = toolDescription();
  expect(Object.keys(tools)).toHaveLength(7);
  for (const tool of Object.values(tools)) expect(tool.inputSchema.additionalProperties).toBe(false);
});
test("reads positions and rejects zero", async () => {
  const call = await setup();
  expect(await call("file-read", { path: "a.txt", offset: 2, limit: 1 })).toContain("two");
  await expect(call("file-read", { path: "a.txt", offset: 0 })).rejects.toThrow("starts at 1");
});
test("lists and searches", async () => {
  const call = await setup();
  expect(await call("file-list", {})).toContain("a.txt");
  expect(await call("file-search", { pattern: "one" })).toContain("a.txt:1: one");
});
test("edits and undoes", async () => {
  const call = await setup();
  const edited = await call("file-edit", { path: "a.txt", edits: [{ oldText: "one", newText: "ONE" }] });
  expect(await readFile(`${root}/a.txt`, "utf8")).toBe("ONE\ntwo\n");
  await call("file-edit-undo", { path: "a.txt", editId: edited.result.split("Edit id: ")[1] });
  expect(await readFile(`${root}/a.txt`, "utf8")).toBe("one\ntwo\n");
});
test("splices and writes", async () => {
  const call = await setup();
  await call("file-splice", { source: { path: "b.txt" }, target: { path: "a.txt", from: 2, to: 2 } });
  expect(await readFile(`${root}/a.txt`, "utf8")).toBe("one\nX\nY\n");
  await call("file-write", { path: "c.txt", content: "hello" });
  expect(await readFile(`${root}/c.txt`, "utf8")).toBe("hello");
});
test("reads binary bytes using reusable one-based offsets", async () => {
  const call = await setup();
  await writeFile(`${root}/bytes.bin`, Buffer.from([0xff, 1, 2, 3, 4]));
  expect(await call("file-read", { path: "bytes.bin", offset: 3, limit: 2 })).toContain("3: 02 03");
  await expect(call("file-read", { path: "bytes.bin", lines: true })).rejects.toThrow("lines: false");
});
test("rejects overlapping edits and invalid regex without changing data", async () => {
  const call = await setup();
  await expect(call("file-edit", { path: "a.txt", edits: [{ oldText: "one", newText: "x" }, { oldText: "ne", newText: "y" }] })).rejects.toThrow("Overlapping");
  expect(await readFile(`${root}/a.txt`, "utf8")).toBe("one\ntwo\n");
  await expect(call("file-search", { pattern: "[" })).rejects.toThrow("literal: true");
});
test("normalizes scalar inputs and rejects unpublished fields", async () => {
  const call = await setup();
  expect(await call("file-read", { path: "a.txt", offset: "1", limit: "1", lines: "false" })).toContain("o");
  await expect(call("file-write", { path: "a.txt", content: "x", ask: true })).rejects.toThrow("Unknown");
});
test("reports creation, match counts and redo ids", async () => {
  const call = await setup();
  expect(await call("file-write", {path:"new.txt",content:"new"})).toContain("(created)");
  expect(await call("file-write", {path:"new.txt",content:"newer"})).toContain("(replaced)");
  const edit = await call("file-edit", {path:"a.txt",edits:[{oldText:"one",newText:"ONE"}]});
  expect(edit.result).toContain("Replaced 1 matches");
  const undo = await call("file-edit-undo", {path:"a.txt",editId:edit.result.split("Edit id: ")[1]});
  expect(undo.result).toContain("Redo id: ");
  await call("file-edit-undo", {path:"a.txt",editId:undo.result.split("Redo id: ")[1]});
  expect(await readFile(`${root}/a.txt`, "utf8")).toBe("ONE\ntwo\n");
});
test("paginates long reads at complete line boundaries and handles EOF", async () => {
  const call = await setup();
  await writeFile(`${root}/large.txt`, Array.from({length:15000},(_,i)=>`row ${i+1}`).join("\n"));
  const first = await call("file-read", {path:"large.txt"});
  const next = Number(first.match(/more: offset (\d+)/)[1]);
  expect(first).toContain(`row ${next-1}\n`);
  const second = await call("file-read", {path:"large.txt",offset:next,limit:2});
  expect(second).toContain(`row ${next}\nrow ${next+1}`);
  expect(await call("file-read",{path:"a.txt",offset:999})).toContain("empty selection");
});
test("preserves BOM and CRLF on edit and undo", async () => {
  const call = await setup();
  await writeFile(`${root}/a.txt`, "\uFEFFone\r\ntwo\r\n");
  const edit = await call("file-edit", {path:"a.txt",edits:[{oldText:"one",newText:"ONE"}]});
  expect(await readFile(`${root}/a.txt`,"utf8")).toBe("\uFEFFONE\r\ntwo\r\n");
  await call("file-edit-undo",{path:"a.txt",editId:edit.result.split("Edit id: ")[1]});
  expect(await readFile(`${root}/a.txt`,"utf8")).toBe("\uFEFFone\r\ntwo\r\n");
});
test("supports separate-region undo with unrelated drift", async () => {
  const call = await setup();
  await writeFile(`${root}/a.txt`, "aaa\nmiddle\nzzz\n");
  const edit = await call("file-edit",{path:"a.txt",edits:[{oldText:"aaa",newText:"AAA"},{oldText:"zzz",newText:"ZZZ"}]});
  await writeFile(`${root}/a.txt`, "AAA\nMIDDLE\nZZZ\n");
  await call("file-edit-undo",{path:"a.txt",editId:edit.result.split("Edit id: ")[1]});
  expect(await readFile(`${root}/a.txt`,"utf8")).toBe("aaa\nMIDDLE\nzzz\n");
});
test("reads binary metadata, totals and final pages without false continuations", async () => {
  const call = await setup();
  await writeFile(`${root}/control.bin`, Buffer.from([0,1,2,3,4,5,0,255]));
  expect(await call("file-read",{path:"control.bin",info:true,offset:3,limit:2})).toContain("2 bytes");
  await expect(call("file-read",{path:"control.bin",lines:true})).rejects.toThrow("lines: false");
  const last = await call("file-read",{path:"a.txt",offset:-1,limit:1});
  expect(last).toContain("lines 2-2 of 2");
  expect(last).not.toContain("more:");
});
test("metadata counts the full selection independently of output budget", async () => {
  const call = await setup();
  const text = Array.from({length:20000},(_,i)=>`line ${i}`).join("\n");
  await writeFile(`${root}/metadata.txt`,text);
  const whole = await call("file-read",{path:"metadata.txt",info:true});
  expect(whole).toContain("20000 lines");
  expect(whole).toContain(`${Buffer.byteLength(text)} UTF-8 bytes`);
  const selected = await call("file-read",{path:"metadata.txt",info:true,offset:1,limit:10000});
  expect(selected).toContain("10000 lines");
});
test("search pagination reaches every row beyond the serialized output prefix", async () => {
  const call = await setup();
  await writeFile(`${root}/matches.txt`,Array.from({length:12000},(_,i)=>`match ${i}`).join("\n"));
  const collected = [];
  let offset = 0;
  for (let page=0;page<200;page++) {
    const text = await call("file-search",{path:"matches.txt",pattern:"match",offset,limit:100});
    collected.push(...text.split("\n").filter((line)=>/^\d+: /.test(line)));
    const more = text.match(/more: offset (\d+)/);
    if (!more) break;
    expect(Number(more[1])).toBeGreaterThan(offset);
    offset=Number(more[1]);
  }
  expect(collected).toEqual(Array.from({length:12000},(_,i)=>`${i+1}: match ${i}`));
});
test("context row pagination matches a complete ordered oracle", async () => {
  const call = await setup();
  await writeFile(`${root}/context.txt`,Array.from({length:2400},(_,i)=>i%3===1?`hit ${i}`:`context ${i}`).join("\n"));
  const collected=[];
  let offset=0;
  for(let page=0;page<400;page++) {
    const text=await call("file-search",{path:"context.txt",pattern:"hit",context:1,offset,limit:7});
    collected.push(...text.split("\n").filter((line)=>/^\d+[:\-] /.test(line)));
    const more=text.match(/more: offset (\d+)/);
    if(!more) break;
    offset=Number(more[1]);
  }
  expect(collected).toEqual(Array.from({length:2400},(_,i)=>`${i+1}${i%3===1?": hit":"- context"} ${i}`));
});
test("zero-limit and past-end pages do not claim globally empty results", async () => {
  const call=await setup();
  expect(await call("file-list",{limit:0})).toContain("No rows requested");
  expect(await call("file-list",{offset:999})).toContain("No rows on this page");
  expect(await call("file-search",{pattern:"one",limit:0})).toContain("No rows requested");
  expect(await call("file-search",{pattern:"one",offset:999})).toContain("No rows on this page");
});
test("normalizes multiline CRLF edit arguments before matching and saving", async () => {
  const call=await setup();
  await writeFile(`${root}/a.txt`,"\uFEFFone\r\ntwo\r\n");
  const edit=await call("file-edit",{path:"a.txt",edits:[{oldText:"one\r\ntwo",newText:"ONE\r\nTWO"}]});
  expect(await readFile(`${root}/a.txt`,"utf8")).toBe("\uFEFFONE\r\nTWO\r\n");
  await call("file-edit-undo",{path:"a.txt",editId:edit.result.split("Edit id: ")[1]});
  expect(await readFile(`${root}/a.txt`,"utf8")).toBe("\uFEFFone\r\ntwo\r\n");
});
test("matching-file pages collect every matching file", async () => {
  const call=await setup();
  await mkdir(`${root}/files`);
  for(let i=0;i<25;i++) await writeFile(`${root}/files/${i}.txt`,"hit\nhit\n");
  const rows=[];
  for(let offset=0;offset<25;offset+=4) {
    const page=await call("file-search",{path:"files",pattern:"hit",files:true,offset,limit:4});
    rows.push(...page.split("\n").filter((line)=>line.endsWith(": 2 matches")));
  }
  expect(rows).toHaveLength(25);
  expect(new Set(rows).size).toBe(25);
});
test("splice insertion sentinels never delete target lines", async () => {
  const call=await setup();
  for(const to of [undefined,0,false,-1,1,null,"","false","0","-1"]) {
    await writeFile(`${root}/a.txt`,"one\ntwo\n");
    await call("file-splice",{source:{path:"b.txt",from:2,to:2},target:{path:"a.txt",from:2,...(to===undefined?{}:{to})}});
    expect(await readFile(`${root}/a.txt`,"utf8")).toBe("one\nY\ntwo\n");
  }
});
test("splice uses inclusive endpoints and supports append and empty insertion", async () => {
  const call=await setup();
  await call("file-splice",{source:{path:"b.txt",from:2},target:{path:"a.txt",from:1,to:2}});
  expect(await readFile(`${root}/a.txt`,"utf8")).toBe("Y\n");
  await call("file-splice",{source:{path:"b.txt",to:1},target:{path:"a.txt",from:2}});
  expect(await readFile(`${root}/a.txt`,"utf8")).toBe("Y\nX\n");
  await writeFile(`${root}/a.txt`,"");
  await call("file-splice",{source:{path:"b.txt"},target:{path:"a.txt",from:1,to:false}});
  expect(await readFile(`${root}/a.txt`,"utf8")).toBe("X\nY\n");
});
test("splice refuses invalid destructive endpoints without changing target", async () => {
  const call=await setup();
  for(const target of [{from:1,to:99},{from:4},{from:0,to:1},{from:1,to:true},{offset:1,limit:1}]) {
    await expect(call("file-splice",{source:{path:"b.txt"},target:{path:"a.txt",...target}})).rejects.toThrow();
    expect(await readFile(`${root}/a.txt`,"utf8")).toBe("one\ntwo\n");
  }
  await expect(call("file-splice",{source:{path:"b.txt",from:2,to:1},target:{path:"a.txt",from:1,to:1}})).rejects.toThrow("source 2 lines; target 2 lines");
});
test("all new tool schemas publish closed single-type intended inputs", () => {
  const tools=toolDescription();
  function check(schema) {
    expect(typeof schema.type).toBe("string");
    for(const keyword of ["oneOf","anyOf","allOf"]) expect(schema[keyword]).toBeUndefined();
    if(schema.type==="object") {
      expect(schema.additionalProperties).toBe(false);
      for(const key of schema.required??[]) expect(schema.properties[key]).toBeDefined();
      for(const child of Object.values(schema.properties)) check(child);
    }
    if(schema.type==="array") check(schema.items);
  }
  for(const tool of Object.values(tools)) check(tool.inputSchema);
  expect(tools["file-edit"].inputSchema.properties.edits.items.properties.oldText.minLength).toBe(1);
  expect(tools["file-edit-undo"].inputSchema.properties.editId.minLength).toBe(1);
  expect(tools["file-splice"].inputSchema.properties.target.properties.to.minimum).toBe(0);
  expect(tools["file-splice"].description).not.toContain("below from");
});

test("normalizes binary boolean aliases at the published file boundary", async () => {
  const call = await setup();
  for (const binary of [true, "force", "true"]) expect(await call("file-read", { path: "a.txt", binary })).toContain("6f 6e 65");
  for (const binary of [false, "auto", "false"]) expect(await call("file-read", { path: "a.txt", binary })).toContain("one\ntwo");
});
