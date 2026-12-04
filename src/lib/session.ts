/**
 * Local working-session persistence using the Origin Private File System.
 * Only file bytes the user explicitly opened are stored, in this browser's
 * origin-private storage. Nothing is uploaded.
 */
const ROOT_DIR = "paperly-sessions";
const INDEX_KEY = "paperly.sessions.v1";
const MAX_TOTAL = 200 * 1024 * 1024;
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;

interface SessionFileMeta {
  name: string;
  type: string;
  size: number;
  lastModified: number;
  slot: string;
}

interface SessionManifest {
  toolId: string;
  savedAt: number;
  files: SessionFileMeta[];
}

interface IndexEntry {
  toolId: string;
  size: number;
  savedAt: number;
}

export interface RestoredSession {
  files: File[];
  savedAt: number;
}

function available(): boolean {
  return typeof navigator !== "undefined" && Boolean(navigator.storage?.getDirectory);
}

function readIndex(): IndexEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(INDEX_KEY) ?? "[]") as IndexEntry[];
    return Array.isArray(parsed) ? parsed.filter((entry) => entry && typeof entry.toolId === "string") : [];
  } catch {
    return [];
  }
}

function writeIndex(entries: IndexEntry[]): void {
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(entries));
  } catch {
    /* private mode */
  }
}

async function sessionsRoot(create = true): Promise<FileSystemDirectoryHandle | null> {
  if (!available()) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(ROOT_DIR, { create });
  } catch {
    return null;
  }
}

async function removeDir(root: FileSystemDirectoryHandle, name: string): Promise<void> {
  try {
    await root.removeEntry(name, { recursive: true });
  } catch {
    /* already gone */
  }
}

async function writeFile(dir: FileSystemDirectoryHandle, name: string, data: Blob): Promise<void> {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
}

export async function saveSession(toolId: string, files: File[]): Promise<void> {
  if (!files.length || !available()) return;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_TOTAL) return;
  const root = await sessionsRoot();
  if (!root) return;
  try {
    await removeDir(root, toolId);
    const dir = await root.getDirectoryHandle(toolId, { create: true });
    const manifest: SessionManifest = {
      toolId,
      savedAt: Date.now(),
      files: files.map((file, slot) => ({
        name: file.name,
        type: file.type,
        size: file.size,
        lastModified: file.lastModified,
        slot: `file-${slot}.bin`,
      })),
    };
    for (let index = 0; index < files.length; index++) {
      await writeFile(dir, `file-${index}.bin`, files[index]);
    }
    await writeFile(dir, "manifest.json", new Blob([JSON.stringify(manifest)], { type: "application/json" }));

    // LRU cap across tools: oldest sessions are removed first.
    const entry: IndexEntry = { toolId, size: total, savedAt: manifest.savedAt };
    let entries = [entry, ...readIndex().filter((item) => item.toolId !== toolId)].sort((a, b) => b.savedAt - a.savedAt);
    while (entries.reduce((sum, item) => sum + item.size, 0) > MAX_TOTAL && entries.length > 1) {
      const removed = entries.pop();
      if (removed) await removeDir(root, removed.toolId);
    }
    // Aged-out entries must also be deleted from disk. Dropping them from the
    // index alone leaves up to 200 MB of orphaned OPFS data per tool that the
    // LRU cap can no longer see or count.
    const cutoff = Date.now() - MAX_AGE;
    const agedOut = entries.filter((item) => item.savedAt <= cutoff);
    for (const item of agedOut) await removeDir(root, item.toolId);
    entries = entries.filter((item) => item.savedAt > cutoff);
    writeIndex(entries);
    await sweepOrphanSessions(root, new Set(entries.map((item) => item.toolId)));
  } catch {
    /* quota, private browsing or unsupported OPFS — degrade silently */
  }
}

/**
 * Deletes tool directories that no longer exist in the index — e.g. the
 * leftover of a save that failed part-way through a quota error, or data
 * written before an index reset. Without this sweep, OPFS usage grows without
 * bound while the index still reports "under budget".
 */
async function sweepOrphanSessions(root: FileSystemDirectoryHandle, known: Set<string>): Promise<void> {
  try {
    // The async directory iterator is not in the DOM lib types for all TS
    // versions; browsers that ship OPFS support it.
    const iterable = root as unknown as { entries(): AsyncIterableIterator<[string, FileSystemHandle]> };
    for await (const [name, handle] of iterable.entries()) {
      if (handle.kind !== "directory" || known.has(name)) continue;
      await removeDir(root, name);
    }
  } catch {
    /* directory iteration unsupported — the LRU + age paths still clean up */
  }
}

export async function loadSession(toolId: string): Promise<RestoredSession | null> {
  const root = await sessionsRoot(false);
  if (!root) return null;
  try {
    const dir = await root.getDirectoryHandle(toolId, { create: false });
    const manifestFile = await (await dir.getFileHandle("manifest.json")).getFile();
    const manifest = JSON.parse(await manifestFile.text()) as SessionManifest;
    if (!manifest?.savedAt || Date.now() - manifest.savedAt > MAX_AGE || !Array.isArray(manifest.files) || !manifest.files.length) {
      await clearSession(toolId);
      return null;
    }
    const files: File[] = [];
    for (const meta of manifest.files) {
      const blob = await (await dir.getFileHandle(meta.slot)).getFile();
      files.push(new File([blob], meta.name, { type: meta.type || "application/octet-stream", lastModified: meta.lastModified || Date.now() }));
    }
    return files.length ? { files, savedAt: manifest.savedAt } : null;
  } catch {
    return null;
  }
}

export async function clearSession(toolId: string): Promise<void> {
  const root = await sessionsRoot(false);
  if (root) await removeDir(root, toolId);
  writeIndex(readIndex().filter((entry) => entry.toolId !== toolId));
}

export async function clearAllSessions(): Promise<void> {
  if (!available()) return;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(ROOT_DIR, { recursive: true });
  } catch {
    /* already gone */
  }
  writeIndex([]);
}
