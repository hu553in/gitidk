import { userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';

function loginShell() {
  const shell = userInfo().shell;
  return shell && isAbsolute(shell) ? shell : '/bin/zsh';
}

async function shellPath(home: string, env: NodeJS.ProcessEnv) {
  const shell = env['SHELL'] || loginShell();
  if (!isAbsolute(shell) || !isAbsolute(home)) return '';

  // Bash closes extra descriptors on login. Delimit PATH on stdout so profile messages are ignored.
  const signal = AbortSignal.timeout(2000);
  const child = Bun.spawn([shell, '-ilc', String.raw`exec /usr/bin/printf '\0PATH=%s\0' "$PATH"`], {
    cwd: home,
    env: { ...env, HOME: home, PWD: home },
    stdio: ['ignore', 'pipe', 'ignore'],
    detached: true,
  });
  // Stop a stalled profile command with its shell. A successful profile can leave stdout open.
  signal.addEventListener(
    'abort',
    () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    },
    { once: true }
  );
  const stream = child.stdout.pipeThrough(new TextDecoderStream(), { signal });
  let output = '';
  for await (const chunk of stream) {
    output += chunk;
    if (output.length > 64 * 1024) break;
    const value = output.split('\0PATH=')[1];
    if (value?.includes('\0')) return (await child.exited) === 0 ? value.split('\0')[0]! : '';
  }
  return '';
}

export async function configurePath(home: string, env: NodeJS.ProcessEnv) {
  const initial = (env['PATH'] ?? '').split(':').filter(isAbsolute);
  const paths = new Set([...initial, '/opt/homebrew/bin', '/usr/local/bin']);
  if (isAbsolute(home)) paths.add(join(home, '.bun/bin'));
  env['PATH'] = [...paths].join(':');

  const extra = await shellPath(home, { ...env, PATH: initial.join(':') }).catch(() => '');
  env['PATH'] = [...new Set([...extra.split(':').filter(isAbsolute), ...paths])].join(':');
}
