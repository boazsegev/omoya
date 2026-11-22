import { expect, test } from "bun:test";
import { projectFolder, projectListing } from "../tools/request/common.js";
import { toolDescription as requestDescription } from "../tools/request.js";
import { toolDescription as resourceDescription } from "../tools/resource.js";

function fixture() {
  const own = { name: "sample", folder: "/projects/sample", description: "Lorem ipsum project" };
  const peer = { name: "other", folder: "/projects/other", description: " Another project " };
  return { settings: { projects: { this: own, sample: own, [own.folder]: own, other: peer, [peer.folder]: peer } } };
}

test("project reporting lists the current project only as this with its name and description", () => {
  expect(projectListing(fixture())).toEqual([
    "this (= sample) — Lorem ipsum project",
    "other — Another project",
  ]);
});

test("current project without a description still reports its name", () => {
  const env = fixture();
  delete env.settings.projects.this.description;
  expect(projectListing(env)[0]).toBe("this (= sample) — your own project");
});

test("request and resource descriptions share deduplicated project reporting", () => {
  const env = fixture();
  for (const description of [requestDescription(env).request.description, resourceDescription(env).resource.description]) {
    expect(description).toContain("Projects: this (= sample) — Lorem ipsum project; other — Another project.");
  }
});

test("unknown project errors list current project once while its named alias still resolves", () => {
  const env = fixture();
  expect(projectFolder(env, "sample")).toBe("/projects/sample");
  expect(() => projectFolder(env, "missing")).toThrow('Unknown project "missing"; reachable projects: this (= sample), other.');
});
