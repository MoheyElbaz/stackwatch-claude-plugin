// SPDX-License-Identifier: GPL-3.0-or-later
import { cvss3Score, levelFromLabel, levelFromScore } from '../cvss.ts';
import { fetchCached, mapLimit } from '../http.ts';
import { compareVersions, isReleaseVersion } from '../version.ts';
import type { Component, Item, Level, Source } from '../types.ts';
import type { Kev } from './kev.ts';

const HOUR = 3600_000;
const BATCH = 500;
/** A package with more advisories than this many pages is still reported, with a note. */
const MAX_PAGES = 20;

export interface OsvRecord {
  id: string;
  summary?: string;
  details?: string;
  aliases?: string[];
  /** Distribution advisories (ALSA, DEBIAN-CVE) name the CVEs they fix here, not in aliases. */
  upstream?: string[];
  related?: string[];
  published?: string;
  severity?: { type: string; score: string }[];
  database_specific?: { severity?: string };
  affected?: {
    package?: { name?: string; ecosystem?: string };
    ranges?: { events?: { introduced?: string; fixed?: string }[] }[];
  }[];
}

/** Every vulnerability OSV knows for the exact versions given. */
export async function queryOsv(source: Source, components: Component[], problems: string[], timeoutMs: number): Promise<Map<Component, OsvRecord[]>> {
  const checkable = components.filter((c) => c.ecosystem && isReleaseVersion(c.version));
  const hits: { component: Component; id: string; modified: string }[] = [];

  for (let i = 0; i < checkable.length; i += BATCH) {
    const chunk = checkable.slice(i, i + BATCH);
    const body = JSON.stringify({
      queries: chunk.map((c) => ({ package: { name: c.name, ecosystem: c.ecosystem }, version: c.version.replace(/^v(?=\d)/, '') })),
    });
    try {
      const res = await fetchCached(`${source.url}/querybatch`, { method: 'POST', body, ttlMs: (source.ttlMinutes ?? 60) * 60_000, timeoutMs });
      if (res.stale) problems.push(`${source.name}: unreachable, package results are from the last successful check`);
      const parsed = JSON.parse(res.body) as { results: { vulns?: { id: string; modified: string }[]; next_page_token?: string }[] };
      const more: { component: Component; token: string }[] = [];
      parsed.results.forEach((r, j) => {
        r.vulns?.forEach((v) => hits.push({ component: chunk[j]!, id: v.id, modified: v.modified }));
        if (r.next_page_token) more.push({ component: chunk[j]!, token: r.next_page_token });
      });
      // A package with many advisories (a kernel) gets them in pages: read the rest.
      await mapLimit(more, 4, (m) => nextPages(source, m.component, m.token, hits, problems, timeoutMs));
    } catch (error) {
      problems.push(`${source.name}: ${(error as Error).message}`);
    }
  }

  // Distribution bug-fix and enhancement advisories (ALBA, RLBA, ...) are not security issues.
  const security = hits.filter((h) => !/^(AL|RL|RH)[BE]A-/.test(h.id));
  hits.length = 0;
  hits.push(...security);
  const records = new Map<string, OsvRecord>();
  const unique = [...new Map(hits.map((h) => [h.id, h])).values()];
  await mapLimit(unique, 8, async (h) => {
    try {
      // A record only changes when OSV's "modified" does, so that is part of the cache key.
      const res = await fetchCached(`${source.url}/vulns/${encodeURIComponent(h.id)}`, { ttlMs: 30 * 24 * HOUR, timeoutMs, cacheKey: `osv-${h.id}-${h.modified}` });
      records.set(h.id, JSON.parse(res.body) as OsvRecord);
    } catch (error) {
      problems.push(`${source.name} ${h.id}: ${(error as Error).message}`);
    }
  });

  const out = new Map<Component, OsvRecord[]>();
  for (const h of hits) out.set(h.component, [...(out.get(h.component) ?? []), records.get(h.id) ?? { id: h.id }]);
  return out;
}

async function nextPages(source: Source, component: Component, first: string, hits: { component: Component; id: string; modified: string }[], problems: string[], timeoutMs: number): Promise<void> {
  let token: string | undefined = first;
  for (let page = 0; token && page < MAX_PAGES; page++) {
    const body = JSON.stringify({ package: { name: component.name, ecosystem: component.ecosystem }, version: component.version.replace(/^v(?=\d)/, ''), page_token: token });
    try {
      const res = await fetchCached(`${source.url}/query`, { method: 'POST', body, ttlMs: (source.ttlMinutes ?? 60) * 60_000, timeoutMs });
      const parsed = JSON.parse(res.body) as { vulns?: { id: string; modified: string }[]; next_page_token?: string };
      parsed.vulns?.forEach((v) => hits.push({ component, id: v.id, modified: v.modified }));
      token = parsed.next_page_token;
    } catch (error) {
      problems.push(`${source.name} (${component.name}, more results): ${(error as Error).message}`);
      return;
    }
  }
  if (token) problems.push(`${source.name}: ${component.name} has more advisories than stackwatch reads; showing the first ${MAX_PAGES + 1} pages`);
}

export function osvItem(source: Source, project: string, component: Component, record: OsvRecord, kev: Kev, now: string): Item {
  const aliases = [...new Set([...(record.aliases ?? []), ...(record.upstream ?? []), ...(record.related ?? [])])].filter((a) => a !== record.id);
  const cves = [record.id, ...aliases].filter((id) => id.startsWith('CVE-'));
  const exploited = cves.some((cve) => kev.has(cve));
  const fixed = fixedVersions(record, component);

  return {
    id: `${source.id}:${project}:${component.name}:${record.id}`,
    source: source.id,
    kind: 'finding',
    title: record.summary || firstLine(record.details) || record.id,
    url: `https://osv.dev/vulnerability/${encodeURIComponent(record.id)}`,
    published: record.published,
    firstSeen: now,
    cves,
    versions: fixed,
    ids: [record.id, ...aliases].filter((id) => !id.startsWith('CVE-')),
    level: exploited ? 'critical' : osvLevel(record),
    exploited,
    confirmed: true,
    matches: [{
      project, component: component.name, version: component.version,
      ...(fixed[0] ? { fixed: fixed[0] } : {}), ...(component.dev ? { dev: true } : {}),
      ...(component.ecosystem?.includes(':') ? { os: component.ecosystem } : {}),
    }],
    read: false,
  };
}

/**
 * GitHub's reviewed label when there is one, then a distribution's own rating ("Important: kernel
 * security update"), then the CVSS v3 score; unknown counts as medium.
 */
export function osvLevel(record: OsvRecord): Level {
  const label = levelFromLabel(record.database_specific?.severity);
  if (label) return label;
  const rating = record.summary?.match(/^(Critical|Important|Moderate|Low):/)?.[1];
  if (rating) return ({ Critical: 'critical', Important: 'high', Moderate: 'medium', Low: 'low' } as const)[rating as 'Critical'];
  for (const s of record.severity ?? []) {
    const score = cvss3Score(s.score);
    if (score !== null) return levelFromScore(score);
  }
  return 'medium';
}

/**
 * The versions that fix this record for the component, the one that fixes the installed version
 * first: the fix of the range that holds it (introduced at or below it), else the lowest fix above
 * it. A record covering several release lines lists a fix for each, and the first is not ours.
 */
export function fixedVersions(record: OsvRecord, component: Component): string[] {
  const installed = plain(component.version);
  const all: string[] = [];
  const ours: string[] = [];
  for (const a of record.affected ?? []) {
    if (a.package?.name !== component.name) continue;
    for (const r of a.ranges ?? []) {
      let introduced: string | undefined;
      for (const e of r.events ?? []) {
        if (e.introduced !== undefined) introduced = e.introduced;
        if (!e.fixed) continue;
        all.push(e.fixed);
        const from = introduced === undefined || introduced === '0' || compareVersions(plain(introduced), installed) <= 0;
        if (from && compareVersions(plain(e.fixed), installed) > 0) ours.push(e.fixed);
      }
    }
  }
  const byVersion = (x: string, y: string) => compareVersions(plain(x), plain(y));
  const above = all.filter((f) => compareVersions(plain(f), installed) > 0).sort(byVersion);
  const first = ours.sort(byVersion)[0] ?? above[0];
  return [...new Set(first ? [first, ...all] : all)];
}

/** A distribution's epoch ("1:") is not part of the version's numbers. */
function plain(version: string): string {
  return version.replace(/^v(?=\d)/, '').replace(/^\d+:/, '');
}

function firstLine(text: string | undefined): string {
  return (text ?? '').split('\n').find((l) => l.trim())?.trim() ?? '';
}
