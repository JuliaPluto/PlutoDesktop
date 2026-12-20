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

/**
 * Rewrites the contents of a RELEASES file (see the comment at the top).
 * Idempotent; preserves the BOM and the line endings.
 */
export const rewriteReleases = (text, version) => {
  const hasBom = text.startsWith(BOM);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const entries = (hasBom ? text.slice(BOM.length) : text)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map(parseEntry);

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

export default async (_forgeConfig, makeResults) => {
  for (const result of makeResults) {
    if (result.platform !== 'win32') continue;
    for (const artifact of result.artifacts) {
      if (path.basename(artifact) !== 'RELEASES') continue;
      const before = fs.readFileSync(artifact, 'utf8');
      const after = rewriteReleases(before, result.packageJSON.version);
      fs.writeFileSync(artifact, after, 'utf8');
      console.log(`Rewrote ${artifact} for update.electronjs.org:\n${after.replace(BOM, '')}`);
    }
  }
  return makeResults;
};
