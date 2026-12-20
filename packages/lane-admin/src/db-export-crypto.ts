import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import type { Readable } from "node:stream";
import { PassThrough } from "node:stream";

/** File magic for passphrase-encrypted pg_dump archives (see INTERFACE.md E-28). */
export const EXPORT_ENC_MAGIC = Buffer.from("ORBEDUMP1", "utf8");
export const EXPORT_ENC_SALT_LEN = 16;
/** AES-256-GCM nonce (IV). */
export const EXPORT_ENC_IV_LEN = 12;
export const EXPORT_ENC_GCM_TAG_LEN = 16;

/** Byte length of magic + salt + iv (ciphertext follows; auth tag is last). */
export const EXPORT_ENC_HEADER_LEN =
  EXPORT_ENC_MAGIC.length + EXPORT_ENC_SALT_LEN + EXPORT_ENC_IV_LEN;

export function deriveExportEncryptionKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32);
}

export function wrapDumpStreamWithPassphraseEncryption(
  dumpStdout: Readable,
  passphrase: string,
): Readable {
  const salt = randomBytes(EXPORT_ENC_SALT_LEN);
  const key = deriveExportEncryptionKey(passphrase, salt);
  const iv = randomBytes(EXPORT_ENC_IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const out = new PassThrough();

  out.write(Buffer.concat([EXPORT_ENC_MAGIC, salt, iv]));

  dumpStdout.on("error", (err) => out.destroy(err));
  cipher.on("error", (err) => out.destroy(err));
  out.on("error", () => {
    dumpStdout.destroy();
  });

  dumpStdout.pipe(cipher);
  cipher.on("data", (chunk: Buffer) => {
    if (!out.write(chunk)) {
      cipher.pause();
      out.once("drain", () => cipher.resume());
    }
  });
  cipher.on("end", () => {
    const tag = cipher.getAuthTag();
    out.end(tag);
  });

  return out;
}

/**
 * Decrypt a full encrypted export buffer (for restore tooling and tests).
 * Layout: magic | salt (16) | iv (12) | ciphertext | authTag (16).
 */
export function decryptExportArchive(encrypted: Buffer, passphrase: string): Buffer {
  const magicLen = EXPORT_ENC_MAGIC.length;
  if (encrypted.length < EXPORT_ENC_HEADER_LEN + EXPORT_ENC_GCM_TAG_LEN) {
    throw new Error("encrypted export too short");
  }
  if (encrypted.subarray(0, magicLen).compare(EXPORT_ENC_MAGIC) !== 0) {
    throw new Error("invalid export magic");
  }
  let off = magicLen;
  const salt = encrypted.subarray(off, off + EXPORT_ENC_SALT_LEN);
  off += EXPORT_ENC_SALT_LEN;
  const iv = encrypted.subarray(off, off + EXPORT_ENC_IV_LEN);
  off += EXPORT_ENC_IV_LEN;
  const tag = encrypted.subarray(encrypted.length - EXPORT_ENC_GCM_TAG_LEN);
  const ciphertext = encrypted.subarray(off, encrypted.length - EXPORT_ENC_GCM_TAG_LEN);
  const key = deriveExportEncryptionKey(passphrase, salt);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}