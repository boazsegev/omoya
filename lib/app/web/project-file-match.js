/** Byte-verified, bounded lookup for external files whose browser paths are hidden. */
import { realpath, readdir, open } from "node:fs/promises";
import { join } from "node:path";
import { constants } from "node:fs";
import { createHash } from "node:crypto";

const MAX_ENTRIES = 20000;
const MAX_SIZE = 10 * 1024 * 1024;
const MAX_HASH_BYTES = 64 * 1024 * 1024;

/** Find a unique project-relative file with the same name, size and SHA-256.
 * Does not mutate or retain metadata. Symlinks are skipped, including directory
 * links; incomplete or ambiguous searches return null rather than guessing.
 * @param {string} root Existing project directory.
 * @param {{name: string, size: number, sha256: string}} metadata Browser file identity.
 * @returns {Promise<string|null>} Verified relative path, or null.
 * @throws {Error} Invalid metadata or an inaccessible project root.
 */
export async function matchProjectFile(root, { name, size, sha256 } = {}) {
  if (typeof name !== "string" || !name || /[\\/\0]/.test(name) || [".", ".."].includes(name)
    || !Number.isSafeInteger(size) || size < 0 || size > MAX_SIZE || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Invalid file identity");
  root = await realpath(root);
  const folders = [""];
  let count = 0;
  let hashBytes = 0;
  let match = null;
  while (folders.length) {
    const folder = folders.pop();
    let entries;
    try { entries = await readdir(join(root, folder), { withFileTypes: true }); }
    catch { return null; }
    for (const entry of entries) {
      if (++count > MAX_ENTRIES) return null;
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { folders.push(path); continue; }
      if (!entry.isFile() || entry.name !== name) continue;
      let handle;
      try {
        // Re-resolve parent components to reject swapped/escaping directory links.
        const parent = await realpath(join(root, folder));
        if (parent !== join(root, folder)) return null;
        handle = await open(join(parent, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW);
        const before = await handle.stat();
        if (!before.isFile() || before.size !== size) continue;
        hashBytes += size;
        if (hashBytes > MAX_HASH_BYTES) return null;
        const hash = createHash("sha256");
        const buffer = Buffer.alloc(65536);
        let offset = 0;
        while (offset < size) {
          const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
          if (!bytesRead) break;
          hash.update(buffer.subarray(0, bytesRead));
          offset += bytesRead;
        }
        const after = await handle.stat();
        if (offset !== size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || after.size !== size || hash.digest("hex") !== sha256) continue;
        if (match !== null) return null;
        match = path;
      } catch { return null; }
      finally { await handle?.close(); }
    }
  }
  return match;
}
