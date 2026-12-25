import { readFile, access, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
if (manifest.manifest_version !== 3) throw new Error('Manifest must use MV3');
const paths = new Set([manifest.options_ui.page, manifest.action.default_popup,
  ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon),
  ...manifest.content_scripts.flatMap(script => [...script.js, ...(script.css ?? [])]),
  ...manifest.web_accessible_resources.flatMap(entry => entry.resources)]);
for (const path of paths) await access(path);
for (const file of await readdir('src')) {
  if (!file.endsWith('.js')) continue;
  const result = spawnSync(process.execPath, ['--check', `src/${file}`], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
}
console.log(`Manifest references verified (${paths.size} resources); all JavaScript syntax checks passed.`);
