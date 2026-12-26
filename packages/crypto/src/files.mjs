// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/** Durable, private file writes. */
import { closeSync, constants, fstatSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fail } from "./errors.mjs";

export function syncDirectory(dir) {
  if (process.platform === "win32") return;
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** Readers see the old file or the complete new one, never a part. With `exclusive`, an existing file is kept and EEXIST thrown; this needs hard links. */
export function writeFileAtomic(path, bytes, mode = 0o644, { exclusive = false } = {}) {
  const temporary = join(dirname(path), `.tmp-${randomBytes(8).toString("hex")}`);
  const fd = openSync(temporary, "wx", mode);
  try {
    try {
      for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (exclusive) { linkSync(temporary, path); unlinkSync(temporary); } else renameSync(temporary, path);
  } catch (err) {
    try { unlinkSync(temporary); } catch { /* already renamed */ }
    throw err;
  }
  syncDirectory(dirname(path));
}

/**
 * Like an exclusive writeFileAtomic, but it also works without hard links (exFAT, common on USB drives).
 * There a crash can leave a partial file; the caller reads the file back before it relies on it.
 */
export function writeNewFile(path, bytes, mode, { link = writeFileAtomic } = {}) {
  try { return link(path, bytes, mode, { exclusive: true }); } catch (err) { if (!["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS"].includes(err.code)) throw err; }
  const fd = openSync(path, "wx", mode);
  try {
    for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
    fsyncSync(fd);
  } catch (err) { unlinkSync(path); throw err; } finally { closeSync(fd); }
  return syncDirectory(dirname(path));
}

export function readPrivateFile(path, maxBytes = 65536) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) fail("E_KEYSTORE", "not a key file");
    if (process.platform !== "win32" && (st.mode & 0o077 || st.uid !== process.getuid())) fail("E_KEYSTORE_PERMISSIONS", "key file must be owned by this user with mode 0600");
    return new Uint8Array(readFileSync(fd));
  } finally { closeSync(fd); }
}

/** One writer at a time. A lock left by a dead process is taken over. */
export async function withLock(dir, action) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, ".lock"), guard = join(dir, ".lock.takeover");
  // Created complete, so a lock always names its owner.
  const acquire = (at) => { try { writeFileAtomic(at, Buffer.from(String(process.pid)), 0o600, { exclusive: true }); return true; } catch (err) { if (err.code === "EEXIST") return false; throw err; } };
  const locked = (why) => fail("E_LOCKED", why);
  if (!acquire(path)) {
    // Only the holder of the guard may remove a dead lock, and it looks again first.
    if (!acquire(guard)) locked(`another process is taking over this directory; if none is running, delete ${guard}`);
    try {
      let pid = 0;
      try { pid = Number(readFileSync(path, "utf8")); } catch (err) { if (err.code !== "ENOENT") throw err; }
      let alive = pid > 0;
      if (alive) try { process.kill(pid, 0); } catch (err) { alive = err.code !== "ESRCH"; }
      if (alive) locked(`another process (${pid}) is changing this directory`);
      if (pid) unlinkSync(path);
      if (!acquire(path)) locked("another process took the lock");
    } finally { unlinkSync(guard); }
  }
  try { return await action(); } finally { unlinkSync(path); }
}
