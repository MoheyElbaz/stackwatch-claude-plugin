// SPDX-License-Identifier: GPL-3.0-or-later
/** stackwatch's own version: package.json and plugin.json carry the same (a test checks). */
export const VERSION = '0.1.4';

/** A pre-release tag right after the numbers: "2.0.0-rc1", "5.0.0-beta.2", "8.4.0RC1", "1.2.0-alpha". */
const PRE = /^[-.]?(alpha|beta|rc|pre|preview|dev)[.-]?(\d*)/i;
const PRE_ORDER = ['dev', 'alpha', 'pre', 'preview', 'beta', 'rc'];

/**
 * Compares dotted numeric versions ("8.3.20" < "8.3.36"); a leading "v" is ignored. A pre-release
 * is lower than its release ("2.0.0-rc1" < "2.0.0"), as in semver. Other suffixes ("-MariaDB",
 * a distribution's "-4.el9") are compared number by number, as before.
 */
export function compareVersions(a: string, b: string): number {
  const x = parse(a);
  const y = parse(b);
  const core = compareParts(x.core, y.core);
  if (core) return core;
  if (x.pre || y.pre) {
    if (!x.pre) return 1;
    if (!y.pre) return -1;
    const tag = PRE_ORDER.indexOf(x.pre.tag) - PRE_ORDER.indexOf(y.pre.tag);
    if (tag) return tag < 0 ? -1 : 1;
    return Math.sign(x.pre.n - y.pre.n);
  }
  return compareParts(x.rest, y.rest);
}

function parse(version: string): { core: number[]; pre?: { tag: string; n: number }; rest: number[] } {
  const v = version.replace(/^v/, '');
  const coreText = v.match(/^\d+(?:\.\d+)*/)?.[0] ?? '';
  const tail = v.slice(coreText.length);
  const core = coreText ? coreText.split('.').map(Number) : [];
  const pre = tail.match(PRE);
  if (pre) return { core, pre: { tag: pre[1]!.toLowerCase(), n: pre[2] ? Number(pre[2]) : 0 }, rest: [] };
  return { core, rest: tail.split(/[.+-]/).filter(Boolean).map((p) => Number.parseInt(p, 10)) };
}

function compareParts(x: number[], y: number[]): number {
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = Number.isNaN(x[i]) ? 0 : (x[i] ?? 0);
    const q = Number.isNaN(y[i]) ? 0 : (y[i] ?? 0);
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/** "8.3.20" -> "8.3" */
export function branchOf(version: string): string {
  return version.replace(/^v/, '').split('.').slice(0, 2).join('.');
}

/**
 * The release line a version belongs to, which gets its own fixes: "8.3" for PHP 8.3.20, but "22"
 * for Node 22.11.0, PostgreSQL 16.4 and semver packages, whose lines are the major version.
 */
export function lineOf(version: string, major: boolean): string {
  const v = version.replace(/^v/, '');
  return major ? v.split('.')[0]! : branchOf(v);
}

/** A version OSV can match: starts with a digit, optionally after "v". Not "dev-main". */
export function isReleaseVersion(version: string): boolean {
  return /^v?\d/.test(version) && !/-dev$|^dev-/.test(version);
}
