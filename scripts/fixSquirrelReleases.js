// Forge postMake hook: make the Squirrel.Windows RELEASES file work with
// update.electronjs.org when it lists delta packages.
//
// update.electronjs.org serves the latest GitHub release's RELEASES file, but
// it rewrites only the *first* `.nupkg` entry into a GitHub download URL
// (https://github.com/electron/update.electronjs.org/issues/59). Squirrel
// resolves the remaining bare filenames relative to update.electronjs.org,
// which answers with a small JSON document, so the update fails with
// "Checksummed file size doesn't match". And if the first entry is already an
// absolute URL, the service prefixes it a second time.
//
// Squirrel accepts an absolute http(s) URL in place of any filename, so we
// rewrite RELEASES to:
//   1. this version's full package, as a bare filename (the entry the service
//      rewrites, correctly);
//   2. every other entry (this version's delta, older packages) as an absolute
//      URL to the GitHub release that holds it, which the service leaves alone.
//
// It also drops this version's delta when Squirrel couldn't apply it. Squirrel
// stores the checksum of each changed file as "<sha1> <file name> <size>" in
// `<file>.shasum` and parses that back with a pattern that allows no spaces
// (https://github.com/Squirrel/Squirrel.Windows/issues/1898), so a delta in
// which a file with a space in its name changed always fails. Squirrel then
// falls back to the full package, but only after downloading the delta for
// nothing. Pluto's own sources have such files (e.g. `saving and loading.jl`).

import fs from 'node:fs';
import path from 'node:path';

const DOWNLOAD_BASE = 'https://github.com/JuliaPluto/PlutoDesktop/releases/download';

const BOM = '\uFEFF';
const ENTRY_REGEX = /^([0-9a-fA-F]{40})\s+(\S+)\s+(\d+)\s*$/;
// <id>-<version>-<full|delta>.nupkg, e.g. pluto_desktop-1.1.1-build001-delta.nupkg
const FILENAME_REGEX = /^(.+?)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)-(full|delta)\.nupkg$/;

const parseEntry = (line) => {
  const m = ENTRY_REGEX.exec(line);
  if (!m) throw new Error(`fixSquirrelReleases: unexpected RELEASES line: ${line}`);
  const [, sha1, location, size] = m;
  const filename = location.split('?')[0].split('/').pop();
  const f = FILENAME_REGEX.exec(filename);
  if (!f) throw new Error(`fixSquirrelReleases: unexpected package filename: ${filename}`);
  return { sha1, location, size, filename, version: f[2], kind: f[3] };
};

/** The entries of a zip file (names and uncompressed sizes), from its central directory. */
export const listZipEntries = (file) => {
  const fd = fs.openSync(file, 'r');
  try {
    const read = (length, position) => {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, position);
      return buf;
    };
    const fileSize = fs.fstatSync(fd).size;
    const tailStart = Math.max(0, fileSize - (65535 + 22));
    const tail = read(fileSize - tailStart, tailStart);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd === -1) throw new Error(`${file}: not a zip file`);
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      // ZIP64: the real values are in the ZIP64 end of central directory record.
      const locator = eocd - 20;
      if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) {
        throw new Error(`${file}: ZIP64 locator not found`);
      }
      const record = read(56, Number(tail.readBigUInt64LE(locator + 8)));
      if (record.readUInt32LE(0) !== 0x06064b50) throw new Error(`${file}: bad ZIP64 record`);
      count = Number(record.readBigUInt64LE(32));
      cdSize = Number(record.readBigUInt64LE(40));
      cdOffset = Number(record.readBigUInt64LE(48));
    }
    const cd = read(cdSize, cdOffset);
    const entries = [];
    for (let p = 0, i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error(`${file}: bad central directory`);
      const nameLength = cd.readUInt16LE(p + 28);
      entries.push({
        name: cd.toString('utf8', p + 46, p + 46 + nameLength),
        size: cd.readUInt32LE(p + 24),
      });
      p += 46 + nameLength + cd.readUInt16LE(p + 30) + cd.readUInt16LE(p + 32);
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
};

/**
 * The changed files in a Squirrel delta package that it can't apply because of
 * a space in the file name. Unchanged files have an empty `.shasum` entry.
 */
export const unappliableDeltaFiles = (deltaPath) =>
  listZipEntries(deltaPath)
    .filter((e) => e.name.endsWith('.shasum') && e.size > 0)
    .map((e) => e.name.slice(0, -'.shasum'.length))
    .filter((name) => path.posix.basename(name).includes(' '));

/**
 * Rewrites the contents of a RELEASES file (see the comment at the top).
 * With `dropDelta`, leaves out this version's delta package.
 * Idempotent; preserves the BOM and the line endings.
 */
export const rewriteReleases = (text, version, { dropDelta = false } = {}) => {
  const hasBom = text.startsWith(BOM);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const entries = (hasBom ? text.slice(BOM.length) : text)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map(parseEntry)
    .filter((e) => !(dropDelta && e.version === version && e.kind === 'delta'));

  const isCurrentFull = (e) => e.version === version && e.kind === 'full';
  const currentFull = entries.filter(isCurrentFull);
  if (currentFull.length !== 1) {
    throw new Error(
      `fixSquirrelReleases: expected one full package for version ${version} in RELEASES, found ${currentFull.length}`,
    );
  }

  const lines = [currentFull[0], ...entries.filter((e) => !isCurrentFull(e))].map((e, i) => {
    const location = i === 0 ? e.filename : `${DOWNLOAD_BASE}/v${e.version}/${e.filename}`;
    return `${e.sha1} ${location} ${e.size}`;
  });
  return (hasBom ? BOM : '') + lines.join(eol);
};

export default async (_forgeConfig, makeResults) =>
  makeResults.map((result) => {
    if (result.platform !== 'win32') return result;
    const { version } = result.packageJSON;

    const delta = result.artifacts.find((a) => a.endsWith(`-${version}-delta.nupkg`));
    let dropDelta = false;
    if (delta) {
      let reason;
      try {
        const files = unappliableDeltaFiles(delta);
        if (files.length > 0) {
          reason = `these changed files have a space in their name:\n  ${files.join('\n  ')}`;
        }
      } catch (error) {
        reason = `could not inspect it: ${error.message}`;
      }
      if (reason) {
        console.warn(`Not publishing ${path.basename(delta)}: Squirrel can't apply it, because ${reason}`);
        fs.rmSync(delta);
        dropDelta = true;
      }
    }

    for (const artifact of result.artifacts) {
      if (path.basename(artifact) !== 'RELEASES') continue;
      const after = rewriteReleases(fs.readFileSync(artifact, 'utf8'), version, { dropDelta });
      fs.writeFileSync(artifact, after, 'utf8');
      console.log(`Rewrote ${artifact} for update.electronjs.org:\n${after.replace(BOM, '')}`);
    }
    return dropDelta ? { ...result, artifacts: result.artifacts.filter((a) => a !== delta) } : result;
  });
