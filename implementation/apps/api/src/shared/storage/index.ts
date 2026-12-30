import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { env, REPO_ROOT } from "../env.js";

export interface StoredFileMeta {
  storageKey: string;
  sizeBytes: number;
}

const baseStorageDir = path.isAbsolute(env.LOCAL_STORAGE_PATH)
  ? env.LOCAL_STORAGE_PATH
  : path.join(REPO_ROOT, env.LOCAL_STORAGE_PATH);

export async function savePrivateFile(
  buffer: Buffer,
  originalExt: string,
): Promise<StoredFileMeta> {
  await fs.mkdir(baseStorageDir, { recursive: true });
  const safeExt = originalExt.replace(/[^a-zA-Z0-9.]/g, "").slice(0, 10) || ".bin";
  const storageKey = `${crypto.randomUUID()}${safeExt}`;
  const fullPath = path.join(baseStorageDir, storageKey);
  await fs.writeFile(fullPath, buffer);
  return { storageKey, sizeBytes: buffer.byteLength };
}

export async function readPrivateFile(storageKey: string): Promise<Buffer> {
  const safeKey = path.basename(storageKey);
  const fullPath = path.join(baseStorageDir, safeKey);
  return fs.readFile(fullPath);
}

export function getPrivateFilePath(storageKey: string): string {
  return path.join(baseStorageDir, path.basename(storageKey));
}
