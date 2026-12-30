import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { EnvxError, type ProjectExport } from '@envx/core';

const KDF = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const FORMAT = 'envx-export-1';

/** Encrypt projects with a passphrase (scrypt + AES-256-GCM), to carry a vault to another machine. */
export function seal(projects: ProjectExport[], passphrase: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32, KDF), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(projects), 'utf8'), cipher.final()]);
  const b64 = (b: Buffer) => b.toString('base64');
  return JSON.stringify({ format: FORMAT, salt: b64(salt), iv: b64(iv), tag: b64(cipher.getAuthTag()), data: b64(data) }) + '\n';
}

export function unseal(file: string, passphrase: string): ProjectExport[] {
  let box: Record<string, string>;
  try {
    box = JSON.parse(file);
  } catch {
    box = {};
  }
  if (box.format !== FORMAT) throw new EnvxError('INVALID', 'This is not an envx export file.');
  const bytes = (key: string) => Buffer.from(box[key], 'base64');
  try {
    const decipher = createDecipheriv('aes-256-gcm', scryptSync(passphrase, bytes('salt'), 32, KDF), bytes('iv'), { authTagLength: 16 });
    decipher.setAuthTag(bytes('tag'));
    return JSON.parse(Buffer.concat([decipher.update(bytes('data')), decipher.final()]).toString('utf8'));
  } catch {
    throw new EnvxError('INVALID', 'Wrong passphrase, or the file is damaged.');
  }
}

/** Where a project from another machine lives here: its old path, or the longest tail of it under `into`. */
export async function locate(root: string, into: string): Promise<string | null> {
  const parts = root.split(/[\\/]/).filter(Boolean);
  const candidates = [root, ...parts.map((_, i) => join(into, ...parts.slice(i)))];
  for (const path of candidates) if (await access(path).then(() => true, () => false)) return path;
  return null;
}
