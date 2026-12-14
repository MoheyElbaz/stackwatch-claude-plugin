// SPDX-License-Identifier: GPL-3.0-or-later
import { fetchCached } from '../http.ts';
import { compareVersions } from '../version.ts';
import { levelFromLabel, levelFromScore } from '../cvss.ts';
import type { Component, Item, Source } from '../types.ts';
import type { Kev } from './kev.ts';

interface CpeMatch {
  vulnerable?: boolean;
  criteria?: string;
  versionStartIncluding?: string;
  versionStartExcluding?: string;
  versionEndExcluding?: string;
  versionEndIncluding?: string;
}

interface NvdCve {
  id: string;
  published?: string;
  vulnStatus?: string;
  descriptions?: { lang: string; value: string }[];
  /** v3 and v4 put baseSeverity in cvssData; v2 puts it on the metric entry itself. */
  metrics?: Record<string, { baseSeverity?: string; cvssData?: { baseScore?: number; baseSeverity?: string } }[]>;
  configurations?: { nodes?: { cpeMatch?: CpeMatch[] }[] }[];
}

/**
 * NVD's CVEs for the exact version of a runtime that was not installed by the OS (PHP or Apache
 * compiled by a panel, say): the distribution's advisories don't cover those. NVD allows few
 * requests without a key, so answers are cached for long and a quick refresh only reads the cache.
 */
export async function loadNvd(source: Source, cpe: string, version: string, problems: string[], timeoutMs: number, quick: boolean): Promise<NvdCve[] | null> {
  const url = `${source.url}?virtualMatchString=${encodeURIComponent(`cpe:2.3:a:${cpe}:${version}`)}&noRejected&resultsPerPage=2000`;
  try {
    const res = await fetchCached(url, { ttlMs: (source.ttlMinutes ?? 720) * 60_000, timeoutMs: Math.max(timeoutMs, 30000), cacheOnly: quick });
    if (res.stale) problems.push(`${source.name} (${cpe}): unreachable, using the last copy`);
    return ((JSON.parse(res.body) as { vulnerabilities?: { cve: NvdCve }[] }).vulnerabilities ?? []).map((v) => v.cve);
  } catch (error) {
    if (!quick) problems.push(`${source.name} (${cpe}): ${(error as Error).message}`);
    return null;
  }
}

/** NVD answers 5 requests per 30 s without an API key, and stackwatch uses none: space them out. */
export const NVD_SPACING_MS = 6500;

export function nvdItems(source: Source, project: string, component: Component, cpe: string, cves: NvdCve[], kev: Kev, now: string): Item[] {
  return cves
    .filter((c) => c.vulnStatus !== 'Rejected' && affects(c, cpe, component.version))
    .map((cve) => {
      const exploited = kev.has(cve.id);
      const fixed = fixedFor(cve, cpe, component.version);
      const entry = ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30', 'cvssMetricV2'].map((k) => cve.metrics?.[k]?.[0]).find((m) => m?.cvssData);
      const description = cve.descriptions?.find((d) => d.lang === 'en')?.value ?? cve.id;
      return {
        id: `${source.id}:${project}:${component.name}:${cve.id}`,
        source: source.id,
        kind: 'finding' as const,
        title: description,
        url: `https://nvd.nist.gov/vuln/detail/${cve.id}`,
        published: cve.published ? new Date(cve.published).toISOString() : undefined,
        firstSeen: now,
        cves: [cve.id],
        versions: fixed ? [fixed] : [],
        level: exploited ? 'critical' : nvdLevel(entry),
        exploited,
        confirmed: true,
        matches: [{ project, component: component.name, version: component.version, ...(fixed ? { fixed } : {}) }],
        read: false,
      };
    });
}

/** The severity NVD gives, wherever the metric version keeps it, else from the score; unknown is medium. */
function nvdLevel(entry: { baseSeverity?: string; cvssData?: { baseScore?: number; baseSeverity?: string } } | undefined) {
  const label = levelFromLabel(entry?.cvssData?.baseSeverity ?? entry?.baseSeverity);
  if (label) return label;
  const score = entry?.cvssData?.baseScore;
  return typeof score === 'number' ? levelFromScore(score) : 'medium';
}

/**
 * Whether one of the CVE's vulnerable entries for this product holds this version: the exact
 * version, or a range around it. NVD's version search is loose (asked for Node 22.11.0, it answers
 * CVEs listed for 22.22.3 only, and PHP 4 bugs for PHP 8.2), so its answer is checked here.
 */
export function affects(cve: NvdCve, cpe: string, version: string): boolean {
  const v = version.replace(/^v(?=\d)/, '');
  for (const config of cve.configurations ?? []) {
    for (const node of config.nodes ?? []) {
      for (const m of node.cpeMatch ?? []) {
        if (!m.vulnerable || !m.criteria?.startsWith(`cpe:2.3:a:${cpe}:`)) continue;
        const [, , , , , listed = '*', update = '*'] = m.criteria.split(':');
        // A listed pre-release ("8.2.0" update "rc1") is not the release.
        if (update !== '*' && update !== '-') continue;
        if (listed !== '*' && listed !== '-') {
          if (compareVersions(listed, v) === 0) return true;
          continue;
        }
        if (listed === '-') continue;
        if (m.versionStartIncluding && compareVersions(v, m.versionStartIncluding) < 0) continue;
        if (m.versionStartExcluding && compareVersions(v, m.versionStartExcluding) <= 0) continue;
        if (m.versionEndExcluding && compareVersions(v, m.versionEndExcluding) >= 0) continue;
        if (m.versionEndIncluding && compareVersions(v, m.versionEndIncluding) > 0) continue;
        return true;
      }
    }
  }
  return false;
}

/** The first version NVD says is no longer affected, from the range that holds this version. */
function fixedFor(cve: NvdCve, cpe: string, version: string): string | undefined {
  for (const config of cve.configurations ?? []) {
    for (const node of config.nodes ?? []) {
      for (const m of node.cpeMatch ?? []) {
        if (!m.vulnerable || !m.criteria?.startsWith(`cpe:2.3:a:${cpe}:`) || !m.versionEndExcluding) continue;
        const above = m.versionStartIncluding ? compareVersions(version, m.versionStartIncluding) >= 0 : m.versionStartExcluding ? compareVersions(version, m.versionStartExcluding) > 0 : true;
        if (above && compareVersions(version, m.versionEndExcluding) < 0) return m.versionEndExcluding;
      }
    }
  }
  return undefined;
}
