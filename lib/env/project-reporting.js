/** Canonical project keys for reporting; current-project aliases appear only as this. */
export function projectNames(projects) {
  const ownFolder = projects.this?.folder;
  return Object.keys(projects).filter((key) => key === "this"
    || (key === projects[key].name && (!ownFolder || projects[key].folder !== ownFolder)));
}

/** Display a project key with the current project's real name, without exposing folders. */
export function projectLabel(projects, name) {
  const actualName = projects[name].name;
  return name === "this" && actualName && actualName !== "this" ? `this (= ${actualName})` : name;
}
