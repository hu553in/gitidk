import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { configurePath } from '../src/shellPath';

let home: string;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'gitidk home ')));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function finder() {
  return { HOME: home, ZDOTDIR: home, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' };
}

test('Hooks find tools from a noisy interactive login shell without importing other variables', async () => {
  const tool = join(home, 'custom tools/gitidk-hook-tool');
  await Bun.write(tool, '#!/bin/sh\necho found\n');
  await chmod(tool, 0o755);
  await Bun.write(join(home, '.zprofile'), 'export PATH="$PWD/login:/bin"\n');
  await Bun.write(
    join(home, '.zshrc'),
    `echo '/noise:/other'
echo 'PATH=/error' >&2
export OTHER=value
export PATH="$HOME/custom tools::.:../bin:$PATH:$HOME/custom tools"
`
  );
  const env = finder();
  await configurePath(home, env);
  const hook = Bun.spawnSync(['/bin/sh', '-c', 'gitidk-hook-tool'], { cwd: home, env });
  expect(hook.stdout.toString()).toBe('found\n');
  expect(env).toEqual({
    ...finder(),
    PATH: `${home}/custom tools:${home}/login:/bin:/usr/bin:/opt/homebrew/bin:/usr/local/bin:${home}/.bun/bin`,
  });
});

test('A Bash login profile can supply tools even when it starts a background job', async () => {
  await Bun.write(
    join(home, '.bash_profile'),
    `echo "PATH=/noise"
case ":$PATH:" in
  *":$HOME/.bun/bin:"*) ;;
  *) export PATH="$HOME/.bun/bin:$PATH" ;;
esac
/bin/sleep 3 &
`
  );
  const env = { ...finder(), SHELL: '/bin/bash' };
  await configurePath(home, env);
  expect(env.PATH.split(':')[0]).toBe(join(home, '.bun/bin'));
});

test.each(['exit 1', 'exec /bin/sleep 10'])(
  'The fallback is available immediately and survives a broken profile (%s)',
  async profile => {
    await Bun.write(join(home, '.zshrc'), profile);
    const env = finder();
    env.PATH = ':/usr/bin:relative:.:/bin:/bin';
    const ready = configurePath(home, env);
    const fallback = `/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:${home}/.bun/bin`;
    expect(env.PATH).toBe(fallback);
    await ready;
    expect(env.PATH).toBe(fallback);
  }
);
