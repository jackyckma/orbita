#!/usr/bin/env node
/**
 * Stand-in for pg_dump in lane-admin tests. Mode via ORBITA_FAKE_PG_DUMP_MODE:
 *   binary3mb — write 3 MiB of bytes 0x80..0xff cycling, exit 0
 *   fail1     — write "partial" then exit 1
 *   (default) — write PGDMP prefix only, exit 0
 */
import { once } from "node:events";

const mode = process.env.ORBITA_FAKE_PG_DUMP_MODE ?? "ok";

const pattern = Buffer.alloc(256);
for (let i = 0; i < 256; i++) {
  pattern[i] = 0x80 + (i % 0x80);
}

async function writeChunk(buf) {
  if (!process.stdout.write(buf)) {
    await once(process.stdout, "drain");
  }
}

async function writeBinary3MiB() {
  const target = 3 * 1024 * 1024;
  let written = 0;
  while (written < target) {
    const n = Math.min(64 * 1024, target - written);
    const chunk = Buffer.alloc(n);
    for (let i = 0; i < n; i++) {
      chunk[i] = pattern[i % pattern.length] ?? 0x80;
    }
    await writeChunk(chunk);
    written += n;
  }
}

try {
  if (mode === "binary3mb") {
    await writeBinary3MiB();
    process.exitCode = 0;
  } else if (mode === "fail1") {
    await writeChunk(Buffer.from("partial-output"));
    process.exitCode = 1;
  } else {
    await writeChunk(Buffer.from("PGDMP"));
    process.exitCode = 0;
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}