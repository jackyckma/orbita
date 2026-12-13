import {
  createCipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import type { Readable } from "node:stream";
import { PassThrough } from "node:stream";

const EXPORT_ENC_MAGIC = Buffer.from("ORBEDUMP1", "utf8");
const SALT_LEN = 16;
const IV_LEN = 16;

export function wrapDumpStreamWithPassphraseEncryption(
  dumpStdout: Readable,
  passphrase: string,
): Readable {
  const salt = randomBytes(SALT_LEN);
  const key = scryptSync(passphrase, salt, 32);
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv("aes-256-ctr", key, iv);
  const out = new PassThrough();
  out.write(Buffer.concat([EXPORT_ENC_MAGIC, salt, iv]));
  dumpStdout.on("error", (err) => out.destroy(err));
  cipher.on("error", (err) => out.destroy(err));
  dumpStdout.pipe(cipher).pipe(out);
  return out;
}