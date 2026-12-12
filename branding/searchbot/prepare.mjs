import { cp, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = dirname(fileURLToPath(import.meta.url));
const client = resolve(process.argv[2] ?? '/app/client');

// Fail on upstream changes instead of silently shipping partial branding.
async function replace(file, replacements) {
  const path = resolve(client, file);
  let content = await readFile(path, 'utf8');
  for (const [before, after] of replacements) {
    if (!content.includes(before)) {
      throw new Error(`Searchbot branding: expected text missing in ${file}: ${before}`);
    }
    content = content.replace(before, after);
  }
  await writeFile(path, content);
}

await replace('index.html', [
  ['<title>LibreChat</title>', '<title>Search Bot</title>'],
  [
    'LibreChat - An open source chat application with support for multiple AI models',
    'Search Bot - Enterprise search and AI assistants',
  ],
  ['name="theme-color" content="#171717"', 'name="theme-color" content="#7253ed"'],
]);
await replace('vite.config.ts', [
  ["name: 'LibreChat'", "name: 'Search Bot for enterprise search'"],
  ["short_name: 'LibreChat'", "short_name: 'Search Bot'"],
  ["background_color: '#000000'", "background_color: '#ffffff'"],
  ["theme_color: '#009688'", "theme_color: '#7253ed'"],
]);
await replace('src/components/UnifiedSidebar/ExpandedPanel.tsx', [
  ["import { useLocalize } from '~/hooks';", "import { useLocalize } from '~/hooks';\nimport './searchbot.css';"],
  [
    '    <div className="border-border-light bg-surface-sidebar flex h-full shrink-0 flex-col gap-2 border-e px-2 py-2">',
    '    <div className="border-border-light bg-surface-sidebar flex h-full shrink-0 flex-col gap-2 border-e px-2 py-2">\n      <img src="assets/logo.svg" alt="" className="size-9 shrink-0 self-center object-contain" />',
  ],
]);
await replace('src/components/UnifiedSidebar/UnifiedSidebar.tsx', [
  ['      id={MOBILE_DRAWER_ID}', '      id={MOBILE_DRAWER_ID}\n      data-icon-motion-scope="sidebar"'],
  ['        <aside\n', '        <aside\n          data-icon-motion-scope="sidebar"\n'],
]);
await cp(
  resolve(source, 'sidebar.css'),
  resolve(client, 'src/components/UnifiedSidebar/searchbot.css'),
);
await cp(resolve(source, 'assets'), resolve(client, 'public/assets'), {
  recursive: true,
});
