import { createHash } from "node:crypto";
import { readdir, readFile, lstat, readlink } from "node:fs/promises";
import { join } from "node:path";

// Hash a path that might be a symlink - if symlink, hash the target path instead of contents
async function hashPath(path: string): Promise<string> {
  const stats = await lstat(path);

  if (stats.isSymbolicLink()) {
    const target = await readlink(path);
    return createHash("sha256")
      .update(`symlink:${target}`)
      .digest("hex")
      .slice(0, 8);
  }

  if (stats.isDirectory()) {
    return hashDirectory(path);
  }

  const content = await readFile(path);
  return createHash("sha256").update(content).digest("hex").slice(0, 8);
}

async function hashDirectory(dir: string): Promise<string> {
  const hash = createHash("sha256");

  async function processDir(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    // Sort for deterministic ordering
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      const relativePath = fullPath.slice(dir.length);

      if (entry.isDirectory()) {
        hash.update(`dir:${relativePath}\n`);
        await processDir(fullPath);
      } else if (entry.isFile()) {
        const content = await readFile(fullPath);
        hash.update(`file:${relativePath}\n`);
        hash.update(content);
      }
    }
  }

  await processDir(dir);
  return hash.digest("hex").slice(0, 8);
}

async function hashFile(filePath: string): Promise<string> {
  const content = await readFile(filePath);
  return createHash("sha256").update(content).digest("hex").slice(0, 8);
}

export async function computeFixtureHash(fixtureDir: string): Promise<string> {
  const [promptHash, evalHash] = await Promise.all([
    hashFile(join(fixtureDir, "prompt.md")),
    hashFile(join(fixtureDir, "eval.md")),
  ]);
  return `${promptHash}:${evalHash}`;
}

export async function computeComboHash(
  fixtureDir: string,
  skillDirs: string[],
  assetDirs: string[],
  cachedFixtureHash?: string,
): Promise<string> {
  const hash = createHash("sha256");

  // Hash fixture content (use cached if available)
  if (cachedFixtureHash) {
    const [promptHash, evalHash] = cachedFixtureHash.split(":");
    hash.update(`prompt:${promptHash}\n`);
    hash.update(`eval:${evalHash}\n`);
  } else {
    const promptHash = await hashFile(join(fixtureDir, "prompt.md"));
    hash.update(`prompt:${promptHash}\n`);

    const evalHash = await hashFile(join(fixtureDir, "eval.md"));
    hash.update(`eval:${evalHash}\n`);
  }

  // Hash each asset (symlink-aware - hashes target path for symlinks)
  const assetHashes = await Promise.all(assetDirs.map((d) => hashPath(d)));
  for (const assetHash of assetHashes.sort()) {
    hash.update(`asset:${assetHash}\n`);
  }

  // Hash each skill directory (symlink-aware)
  const skillHashes = await Promise.all(skillDirs.map((d) => hashPath(d)));
  for (const skillHash of skillHashes.sort()) {
    hash.update(`skill:${skillHash}\n`);
  }

  return hash.digest("hex").slice(0, 8);
}
