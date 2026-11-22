export function fileDescriptions() {
  return {
    // lines omitted: true for text files, false for binary files.
    // lines: false counts Unicode code points in text files (a newline is one character)
    // and bytes in binary files. lines: true on a binary file is an error naming lines: false.
    // limit omitted: to the end, within the output budget; a cut ends with "more: offset N".
    // Output: header "[text/markdown; lines 10-40 of 812]" or "[...; characters 1-500 of 30112]",
    // then the selection.
    // Binary: header "[application/octet-stream; bytes 1-256 of 4096]", then hex dump rows
    // "<offset>: <hex> <ascii>", offsets 1-based so they can be passed back as offset.
    // Auto media: sent whole through provider file processing; binary: force returns hex. Folder path: error naming file-list.
    // info: "x.md: 812 lines, 30,112 characters, 30,400 bytes, text/markdown, modified <time>";
    // with offset/limit, the totals are of the selection.
    "file-read": {
      safe: true,
      description: "Read one file: decoded UTF-8/UTF-16 text, provider-native files when supported by the active endpoint/model, or text/hex otherwise. Supported files are sent whole; use binary: force for byte selections. Content determines text versus binary, not the extension. Use file-search to find lines, file-list for folders.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["path"],
        properties: {
          path: { type: "string", minLength: 1, description: "File path." },
          offset: { type: "integer", description: "First position, from 1, in the unit selected by lines; negative counts from the end. Default: 1." },
          limit: { type: "integer", minimum: 1, description: "Number of units selected by lines. Default: to the end." },
          lines: { type: "boolean", description: "true: lines; false: Unicode characters in text or bytes in binary files. Default: true for text, false for binary." },
          binary: { type: "string", enum: ["auto", "force"], default: "auto", description: "force binary file output, defaults to auto. Also accepts true (force) or false (auto)." },
          info: { type: "boolean", default: false, description: "Return metadata and totals instead of content." },
        },
      },
    },

    // path omitted or "": "." (the Agent folder).
    // No glob: the folder's own entries. glob: matching files in the whole tree ("**" = everything);
    // folders are not listed when glob is given. A file path returns that one entry.
    // Rows: "src/" or "src/a.js (512 bytes)".
    "file-list": {
      safe: true,
      description: "List a folder's entries (files with sizes, folders ending in /), or with glob, matching files in the whole tree. Never searches contents.",
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: {
          path: { type: "string", default: ".", description: 'File or folder path; "." is the Agent folder.' },
          glob: { type: "string", minLength: 1, maxLength: 4096, description: 'Only files matching, anywhere below path, e.g. "*.md", "src/**/*.{js,ts}", "**".' },
          exclude: { type: "string", minLength: 1, maxLength: 4096, description: 'Skip matching files or subtrees, overriding glob; same pattern syntax, e.g. "generated/**".' },
          ignore: { type: "boolean", default: false, description: "Skip .gitignore/.ignore matches and system files." },
          limit: { type: "integer", minimum: 0, default: 100, description: "Maximum rows." },
          offset: { type: "integer", minimum: 0, default: 0, description: "Skip this many rows." },
        },
      },
    },

    // Searches the whole tree under path (or one file). Same ignore and glob rules as file-list;
    // without ignore: true, a root search includes node_modules and similar folders.
    // Rows: folder "src/a.js:12: text"; file "12: text"; context rows use "-" instead of ":".
    // Matched lines over 2048 characters are excerpted and marked "excerpt; use file-read
    // lines: false"; unmarked rows are exact.
    // Binary, oversized and unreadable files are skipped and reported by count.
    // files: one "src/a.js: 3 matches" row per file with selected lines; inversion
    // counts nonmatching lines, before context is added, never occurrences.
    // Invalid regex: error with the engine message and a hint to set literal: true.
    "file-search": {
      safe: true,
      description: "Find matching lines in one file or a folder tree, or nonmatching lines with invert. Returns path:line: text; unmarked text is exact, excerpts are marked. Context lines count toward pagination; use file-list for names only.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["pattern"],
        properties: {
          pattern: { type: "string", minLength: 1, maxLength: 4096, description: "JavaScript regex, without / delimiters; plain text with literal: true." },
          literal: { type: "boolean", default: false, description: "Match pattern as plain text." },
          ignoreCase: { type: "boolean", default: false, description: "Case-insensitive." },
          invert: { type: "boolean", default: false, description: "Select nonmatching lines before adding context." },
          context: { type: "integer", minimum: 0, maximum: 1000, default: 0, description: "Lines shown before and after each selected line." },
          files: { type: "boolean", default: false, description: "Return files with selected-line counts, excluding context; invert counts nonmatching lines, never occurrences." },
          path: { type: "string", default: ".", description: 'File or folder path; "." is the Agent folder.' },
          glob: { type: "string", minLength: 1, maxLength: 4096, description: 'Only files matching, anywhere below path, e.g. "*.md", "src/**/*.{js,ts}", "**".' },
          exclude: { type: "string", minLength: 1, maxLength: 4096, description: 'Skip matching files or subtrees, overriding glob; same pattern syntax, e.g. "generated/**".' },
          ignore: { type: "boolean", default: false, description: "Skip .gitignore/.ignore matches and system files." },
          limit: { type: "integer", minimum: 0, default: 100, description: "Maximum rows." },
          offset: { type: "integer", minimum: 0, default: 0, description: "Skip this many rows." },
        },
      },
    },

    // Result: "Wrote 120 lines to x.md (created)" or "(replaced)". Not recorded for undo.
    "file-write": {
      trusted: true,
      description: "Create or overwrite a whole text file, creating missing parent folders. Preserve existing UTF-8/UTF-16 encoding and BOM; new files use UTF-8. A leading BOM in content is not doubled when the file already has one. Not undoable; use file-edit for targeted changes.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["path", "content"],
        properties: {
          path: { type: "string", minLength: 1, description: "File path." },
          content: { type: "string", description: "Full file text; empty clears the file." },
        },
      },
    },

    // Matching views map back to original spans; untouched data and BOM are kept.
    // Result: "Replaced 3 matches in x.md. Edit id: <id>"; the diff goes to display only.
    // Errors: no match; several matches (with their line numbers); overlapping edits.
    "file-edit": {
      trusted: true,
      description: "Replace text in one UTF-8/UTF-16 file, preserving untouched data, encoding and BOM. Match exact text first (LF/CRLF equivalent), then tolerate trailing whitespace, smart quotes, Unicode dashes and special spaces; fuzzy use is reported. Matches must be unique unless matchAll; edits must not overlap. New text uses local newline style.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["path", "edits"],
        properties: {
          path: { type: "string", minLength: 1, description: "File path." },
          edits: {
            type: "array", minItems: 1, description: "Replacements, all matched against the original file.",
            items: {
              type: "object", additionalProperties: false, required: ["oldText", "newText"],
              properties: {
                oldText: { type: "string", minLength: 1, description: "Current text; exact matching preferred, conservative whitespace/typography fallback." },
                newText: { type: "string", description: "Replacement text." },
                matchAll: { type: "boolean", default: false, description: "Replace every occurrence." },
              },
            },
          },
        },
      },
    },

    // Inclusive line endpoints; source.to omitted means EOF.
    // Target.to omitted, nonpositive or less than from inserts before from.
    // Runtime also accepts false/null/empty to as insertion; published type stays integer.
    "file-splice": {
      trusted: true,
      description: "Copy lines between existing, distinct UTF-8/UTF-16 files, preserving untouched target data, encoding and BOM; copied lines use the target's local newline style. Ranges use inclusive line numbers; target to omitted or zero inserts before from. Source stays unchanged.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["source", "target"],
        properties: {
          source: {
            type: "object", additionalProperties: false, required: ["path"], description: "Lines to copy.",
            properties: {
              path: { type: "string", minLength: 1, description: "File to copy lines from." },
              from: { type: "integer", minimum: 1, default: 1, description: "First line, inclusive." },
              to: { type: "integer", minimum: 1, description: "Last line, inclusive. Default: end of file." },
            },
          },
          target: {
            type: "object", additionalProperties: false, required: ["path", "from"], description: "Lines to replace, or insertion position.",
            properties: {
              path: { type: "string", minLength: 1, description: "File to change." },
              from: { type: "integer", minimum: 1, description: "First line, inclusive; insertion is before this line. Line count + 1 appends." },
              to: { type: "integer", minimum: 0, description: "Last line, inclusive. Omitted or zero inserts before from." },
            },
          },
        },
      },
    },

    // Result: "Reverted <id> in x.md. Redo id: <id>". Errors: unknown id; path mismatch; drifted text.
    "file-edit-undo": {
      trusted: true,
      description: "Reverse a file-edit or file-splice in a UTF-8/UTF-16 file by its edit id; returns a redo id. Encoding and BOM must remain unchanged. Changed text must remain at its recorded positions; whole-file writes cannot be undone.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["path", "editId"],
        properties: {
          path: { type: "string", minLength: 1, description: "File the edit changed." },
          editId: { type: "string", minLength: 1, description: "Edit id from file-edit, file-splice or a previous undo." },
        },
      },
    },
  };
}
