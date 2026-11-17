---
name: changelog
description: "This skill should be used when drafting, updating, or reviewing a release changelog from verified release differences; not for commit messages, marketing announcements, or executing a release."
---

# Write a release changelog

Describe notable user-visible differences between releases, not the sequence of development commits. Prefer these practices for new entries over weaker existing conventions; check parser dependencies before changing heading syntax. Do not cosmetically rewrite published history.

## Establish scope and evidence
- Identify the target package, candidate revision, and previous applicable release in its release line. Record compared revisions in the completion report, not in every entry. Do not assume HEAD's parent or the newest tag is the baseline.
- For an initial release, describe its notable capabilities without inventing a previous version. If the baseline, candidate, or package is ambiguous, ask before asserting a complete release delta.
- Verify claims against the compared revisions and relevant public contracts or tests. Commits, PR titles, labels, and generated notes are evidence to review, not text to copy.
- Include notable effects on capabilities, defaults, configuration, compatibility, supported runtimes, installation, data formats, performance, and security. Include dependency or documentation changes only when their user impact is notable.
- Omit implementation-only refactors, reverted work, intermediate designs, and repairs to features introduced during the same unreleased cycle. Describe the final feature once; do not portray its development repairs as released regressions. A fix to a published prerelease may be listed when that prerelease is the stated baseline.

## Classify and write entries
Use these level-three category headings in order, omitting empty categories:
- Added: new capabilities.
- Changed: changes to existing behavior.
- Deprecated: still-supported capabilities planned for removal.
- Removed: removed capabilities.
- Fixed: defects in the applicable previous release corrected now.
- Security: security-related changes, including vulnerability fixes.

- Write one concise Markdown bullet per distinct user-visible change under its category. Use category headings, not repeated `Added:` or `Fixed:` prefixes. Consolidate related commits; do not duplicate a change across categories.
- State what changed and its practical effect. Preserve exact API, configuration, and command names in backticks. Link relevant issues, PRs, or advisories when useful; links supplement rather than replace the explanation.
- Prefix compatibility-breaking bullets with **BREAKING:** within their category, including breaking fixes. Identify affected users or behavior and the required upgrade action. Use indented sub-bullets for essential migration steps; link longer migration guides.
- For deprecations and removals, give the supported replacement or state that none exists. Include a removal schedule only when confirmed.
- For security entries, describe affected scope and remediation using approved public information; link published advisories when available. Do not expose embargoed details.

## Format releases
- Use `CHANGELOG.md` for a new changelog. Put `## [Unreleased]` first, followed by released versions newest first, using `## [1.2.0] - YYYY-MM-DD` and actual release dates.
- Keep pending entries under Unreleased without inventing a version or date. During authorized release preparation, move them into the confirmed release heading and retain Unreleased for future work; omit empty category headings.
- Provide working version links to release comparisons or release pages where available. Do not invent URLs. Retain withdrawn release records and mark their headings `[YANKED]` when withdrawal is confirmed.
- Preserve actual published version identifiers and dates. Correct verified historical errors or omissions only within the authorized scope; avoid unrelated historical reformatting.
- Follow the declared versioning policy. When SemVer applies, flag incompatibilities inconsistent with the proposed version; account for prereleases and initial development. Changelog work alone does not authorize version bumps, tags, or publication.

## Validate and report
- Check that each bullet is supported, categories are ordered and nonduplicated, and breaking changes, deprecations, removals, and changed requirements are covered.
- Check release order, actual dates, Markdown rendering, links, and `git diff --check`. During release preparation, check the confirmed version against the relevant package metadata.
- Report edited paths, compared revisions, checks run, and unresolved evidence or compatibility issues. Distinguish formatting checks from factual verification; do not claim unrun checks passed.
