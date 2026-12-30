import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const bootstrap = fileURLToPath(new URL('./bootstrap.sh', import.meta.url));

test('bootstrap installs both workflow packages from reusable local clones', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'pi-bootstrap-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));

  const home = join(temp, 'home with spaces');
  const bin = join(temp, 'bin');
  const remotes = join(temp, 'remotes');
  const installLog = join(temp, 'installs');
  for (const dir of [home, bin, remotes]) mkdirSync(dir);
  writeFileSync(join(bin, 'pi'), '#!/bin/sh\n[ "$1" = install ] && printf "%s\\n" "$2" >> "$INSTALL_LOG"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'roborev'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    INSTALL_LOG: installLog,
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args) => execFileSync('git', args, { env, stdio: 'pipe' });
  git('config', '--global', `url.${remotes}/.insteadOf`, 'https://github.com/ivan-pan-tfs/');
  for (const name of ['greenfield', 'iterative-development']) {
    const remote = join(remotes, `${name}.git`);
    git('init', '-q', remote);
    writeFileSync(join(remote, 'package.json'), JSON.stringify({ name }));
    git('-C', remote, 'add', 'package.json');
    git('-C', remote, '-c', 'user.name=Bootstrap Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture package');
  }

  const runBootstrap = () => execFileSync('bash', [bootstrap], { env, stdio: 'pipe' });
  const greenfield = join(home, 'Github', 'greenfield');
  const iterative = join(home, 'Github', 'iterative-development');
  const installPaths = () => readFileSync(installLog, 'utf8').trimEnd().split('\n');

  runBootstrap();
  const first = installPaths();
  assert.deepEqual(first.slice(-2), [greenfield, iterative]);
  assert.equal(JSON.parse(readFileSync(join(greenfield, 'package.json'), 'utf8')).name, 'greenfield');
  assert.equal(JSON.parse(readFileSync(join(iterative, 'package.json'), 'utf8')).name, 'iterative-development');

  // A rerun must not need either remote or overwrite local work.
  rmSync(remotes, { recursive: true });
  writeFileSync(join(greenfield, 'package.json'), '{"name":"local-edit"}');
  runBootstrap();
  assert.deepEqual(installPaths(), [...first, ...first]);
  assert.equal(JSON.parse(readFileSync(join(greenfield, 'package.json'), 'utf8')).name, 'local-edit');
});
