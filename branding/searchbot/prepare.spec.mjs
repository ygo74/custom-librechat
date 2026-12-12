import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = dirname(fileURLToPath(import.meta.url));
const root = resolve(source, '../..');
const panel = 'src/components/UnifiedSidebar/ExpandedPanel.tsx';
const sidebar = 'src/components/UnifiedSidebar/UnifiedSidebar.tsx';

test('Searchbot preparation adds its existing logo without changing upstream sources', async () => {
  const client = await mkdtemp(resolve(tmpdir(), 'searchbot-'));
  const original = await readFile(resolve(root, 'client', panel), 'utf8');
  try {
    for (const file of ['index.html', 'vite.config.ts', panel, sidebar]) {
      await cp(resolve(root, 'client', file), resolve(client, file), { recursive: true });
    }
    execFileSync(process.execPath, [resolve(source, 'prepare.mjs'), client]);
    const prepared = await readFile(resolve(client, panel), 'utf8');
    assert.ok(prepared.includes("import './searchbot.css';"));
    assert.deepEqual(
      await readFile(resolve(client, 'src/components/UnifiedSidebar/searchbot.css')),
      await readFile(resolve(source, 'sidebar.css')),
    );
    assert.equal((prepared.match(/src="assets\/logo.svg"/g) ?? []).length, 1);
    assert.ok(prepared.includes('alt="" className="size-9 shrink-0 self-center object-contain"'));
    assert.ok(prepared.indexOf('src="assets/logo.svg"') < prepared.indexOf('description={toggleSidebarHint}'));
    const scoped = await readFile(resolve(client, sidebar), 'utf8');
    assert.equal((scoped.match(/data-icon-motion-scope="sidebar"/g) ?? []).length, 2);
    assert.equal(await readFile(resolve(root, 'client', panel), 'utf8'), original);
    assert.deepEqual(
      await readFile(resolve(client, 'public/assets/logo.svg')),
      await readFile(resolve(source, 'assets/logo.svg')),
    );
    assert.match(await readFile(resolve(client, 'index.html'), 'utf8'), /<title>Search Bot<\/title>/);
  } finally {
    await rm(client, { recursive: true, force: true });
  }
});
