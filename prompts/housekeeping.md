---
name: housekeeping
description: Clean AI folders, refresh project brain files, and run documented project housekeeping.
---

# Perform housekeeping

Load the core skill and read the project brain files and housekeeping procedures. Apply their rules; perform maintenance, not unrelated implementation.

1. Audit AI files and brain-file facts against core's ownership rules. Move misplaced files and facts to their owning locations; keep procedures in HOWTO and user facts/preferences in USER. Distinguish durable task artifacts from throwaway files misplaced in `ai-tasks`; route throwaways to `ai-tmp` for cleanup. Update references, avoid overwrites, and preserve uncertain items for review.
2. Empty `ai-tmp`, including hidden and nested files. Move still-needed artifacts to their owning folders and update references first. Defer files with active writers until cleanup is safe.
3. Remove obsolete `ai-cache` entries using documented expiry, supersession, or evidence that they are no longer needed and can be regenerated. Preserve active locks and entries whose status is uncertain.
4. Move verified completed task records and their companion artifacts to `ai-tasks/completed`, preserving filenames, avoiding overwrites, and updating references. Keep active, deferred, or uncertain tasks in place. Review other AI folders for disposable or superseded artifacts; remove them under project retention rules while retaining deliverables and unique evidence.
5. Reconcile project brain files with verified current state. Correct stale facts and paths, consolidate duplicate facts in their owning files, move verified completions from TODO to HISTORY, and apply core size and promotion rules. Preserve unresolved decisions and other tasks' in-flight state.
6. Run documented project-specific housekeeping within its authorized scope. Ask before actions whose scope or authority is unclear.

Verify file and fact placement, cleanup results, remaining artifact references, brain-file limits, and checks required by project procedures. Report what changed, what remains deferred and why, and verification results. Distinguish partial cleanup from completion.
