import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { $ } from 'bun';

const licenses: unknown = await $`bun pm licenses --prod --json`.json();
assert.ok(licenses !== null && typeof licenses === 'object', 'Missing Bun license report');
const packages: unknown[] = Object.values(licenses).flat();
const notices: string[] = [];
for (const pkg of packages) {
  assert.ok(pkg !== null && typeof pkg === 'object' && 'paths' in pkg && Array.isArray(pkg.paths));
  assert.ok(pkg.paths.length > 0, 'Missing package location');
  for (const directory of pkg.paths) {
    assert.ok(typeof directory === 'string');
    const files = readdirSync(directory).filter(name =>
      /^(?:licen[cs]e|notice)(?:\.|$)/iu.test(name)
    );
    // lru_map publishes its MIT license at the end of its README.
    if (files.length === 0 && directory.endsWith('/lru_map')) files.push('README.md');
    const name = relative(process.cwd(), directory);
    if (files.length === 0) throw new Error(`Missing license for ${name}`);
    for (const file of files) {
      notices.push(`${name}/${file}\n\n${readFileSync(join(directory, file), 'utf8').trim()}`);
    }
  }
}

assert.ok(notices.length > 0, 'No third-party notices found');
await Bun.write('.hutch/THIRD_PARTY_LICENSES.txt', notices.toSorted().join('\n\n') + '\n');
