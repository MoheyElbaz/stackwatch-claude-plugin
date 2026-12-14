import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { addComponent, markRead, markUnread, newsReport } from '../src/ops.ts';
import { cacheDir } from '../src/paths.ts';
import { refresh } from '../src/refresh.ts';
import { loadData, saveData, updateData } from '../src/store.ts';

// Every source is answered here: no network. OSV's answer is set per test.
const realFetch = globalThis.fetch;
let osvDown = false;
let duringOsv: (() => void) | null = null;
let requests: string[] = [];
const ID = 'osv:shop:lodash:GHSA-test';

beforeEach(() => {
  process.env.STACKWATCH_HOME = mkdtempSync(join(tmpdir(), 'stackwatch-'));
  osvDown = false;
  duringOsv = null;
  requests = [];
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    requests.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.includes('api.osv.dev')) {
      duringOsv?.();
      if (osvDown) throw new Error('connect ECONNREFUSED');
      if (url.endsWith('/querybatch')) return json({ results: [{ vulns: [{ id: 'GHSA-test', modified: '2026-10-01T00:00:00Z' }] }] });
      return json({ id: 'GHSA-test', summary: 'Prototype pollution', aliases: ['CVE-2026-1111'], database_specific: { severity: 'HIGH' } });
    }
    if (url.includes('known_exploited')) return json({ vulnerabilities: [] });
    if (url.includes('endoflife.date') || url.includes('nvd.nist.gov')) return json({ result: { releases: [] }, vulnerabilities: [] });
    return new Response('<rss><channel></channel></rss>', { status: 200 });
  }) as typeof fetch;
  saveData({ version: 1, stacks: { shop: { project: 'shop', updated: '', manual: [], detected: [{ name: 'lodash', version: '4.17.20', ecosystem: 'npm', source: 'package-lock.json' }] } }, items: [] });
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const item = () => loadData().items.find((i) => i.id === ID);

test('an alert that was announced is not announced again at the next refresh', async () => {
  await refresh({ quick: true });
  assert.ok(item(), 'found');
  updateData((d) => { d.items = d.items.map((i) => (i.id === ID ? { ...i, notifiedAt: '2026-10-21T12:00:00.000Z' } : i)); });
  await refresh({ quick: true });
  assert.equal(item()!.notifiedAt, '2026-10-21T12:00:00.000Z');
});

test('a source that is down keeps the findings it gave before, read marks included', async () => {
  await refresh({ quick: true });
  markRead({ ids: [ID] });
  rmSync(cacheDir(), { recursive: true, force: true });
  osvDown = true;
  const result = await refresh({ quick: true });
  assert.ok(result.problems.some((p) => /OSV/i.test(p)), 'the outage is reported');
  assert.equal(item()?.read, true, 'kept, still read');
});

test('a mark or a stack change made while a refresh runs is not overwritten', async () => {
  await refresh({ quick: true });
  markRead({ ids: [ID] });
  rmSync(cacheDir(), { recursive: true, force: true });
  duringOsv = () => {
    duringOsv = null;
    markUnread([ID]);
    addComponent('shop', { name: 'php', version: '8.3.20', product: 'php' });
  };
  await refresh({ quick: true });
  assert.equal(item()!.read, false, 'the unread mark made meanwhile wins');
  assert.equal(loadData().lastRefresh, undefined, 'findings for the old stack: the next view checks again');
  assert.ok(loadData().stacks.shop!.manual.some((c) => c.name === 'php'));
});

test('a quick refresh is not a full one: the next view asks the slow sources', async () => {
  addComponent('shop', { name: 'php', version: '8.3.20', product: 'php' });
  await refresh({ quick: true });
  const data = loadData();
  assert.ok(data.lastRefresh);
  assert.equal(data.lastFullRefresh, undefined);
  assert.ok(!requests.some((u) => u.includes('nvd.nist.gov')), 'a quick refresh only reads NVD from cache');
  await newsReport();
  assert.ok(loadData().lastFullRefresh, 'the view ran a full refresh');
  assert.ok(requests.some((u) => u.includes('nvd.nist.gov')), 'and asked NVD');
});
