"""Scoped-rename migration, end to end (ROAST PR #5, B1).

Real `dsh plugin add/remove` in a fresh disposable DSH_HOME:
  1. install the OLD unscoped artifact, write settings through the native
     ConfigForm (dsh persists them as a profile row named after the package);
  2. remove it, add the NEW scoped artifact;
  3. control: on a copy WITHOUT the migration the settings read back empty;
  4. run the migration script SHIPPED IN the new package, boot again and read
     the settings back through the native ConfigForm; write once more and
     check the profile holds exactly one plugin row with both values.

BW_SDK, BW_PRIVATE, BW_NODE as run.py; BW_OLD_ARTIFACT / BW_ARTIFACT are the
unscoped and scoped tarballs; BW_PNPM_DIR is a directory holding `pnpm`.
"""
import asyncio
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import time
import run as runner

REPO = Path(__file__).resolve().parents[2]
KEEP = {'ws-keep': 'sess-keep-me'}


def plugin_rows(text):
    # Rows the plugin owns: "- id: better-workspace" mappings and their name.
    rows = []
    lines = text.split('\n')
    for i, line in enumerate(lines):
        m = re.match(r'^(\s*)- id: better-workspace\s*$', line)
        if not m:
            continue
        col = len(m.group(1)) + 2
        name = None
        for nxt in lines[i + 1:]:
            if nxt.strip() == '':
                continue
            if len(nxt) - len(nxt.lstrip()) < col:
                break
            n = re.match(r'^\s*name:\s*(.+?)\s*$', nxt)
            if n and len(nxt) - len(nxt.lstrip()) == col:
                name = n.group(1).strip('\'"')
        rows.append(name)
    return rows


class Host:
    def __init__(self, env, node, sdk, cwd, log):
        self.env, self.node, self.sdk, self.cwd, self.log = env, node, sdk, cwd, log

    def dsh(self, *args):
        out = subprocess.run([str(self.node), str(self.sdk / 'node_modules/@deepseek-ai/dsh/lib/bin.js'), *args],
                             cwd=self.cwd, env=self.env, capture_output=True, text=True, timeout=300)
        assert out.returncode == 0, (args, out.stdout[-800:], out.stderr[-800:])

    async def session(self, fn):
        with self.log.open('a') as out:
            start = self.log.stat().st_size
            p = subprocess.Popen([str(self.node), str(self.sdk / 'node_modules/@deepseek-ai/dsh/lib/bin.js'), 'web', '--no-open',
                                  '--host', '127.0.0.1', '--port', '0'], cwd=self.cwd, env=self.env, stdout=out,
                                 stderr=subprocess.STDOUT, start_new_session=True)
            try:
                deadline = time.monotonic() + 60
                while time.monotonic() < deadline:
                    assert p.poll() is None, 'isolated server exited; inspect private log'
                    m = re.search(r'https?://[^\s\x1b]+', self.log.read_text()[start:])
                    if m:
                        return await asyncio.wait_for(browse(m.group(), fn, self.env['HOME']), timeout=120)
                    await asyncio.sleep(.2)
                raise TimeoutError('isolated startup timeout')
            finally:
                os.killpg(p.pid, signal.SIGTERM)
                try:
                    p.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(p.pid, signal.SIGKILL)
                    p.wait(timeout=5)


async def browse(url, fn, home):
    async with runner.async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, env={'HOME': home, 'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'})
        try:
            context = await browser.new_context()
            await context.route('**/*', runner.local_only)
            page = await context.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            await page.goto(url, wait_until='networkidle')
            await page.wait_for_function('window.__bwFixture !== undefined')
            await page.wait_for_function("__bwFixture.snapshots().config.status === 'ready'")
            result = await fn(page)
            assert not errors, [e[:120] for e in errors]
            return result
        finally:
            await browser.close()


async def read_config(page):
    return await page.evaluate('__bwFixture.snapshots().config.value')


def write(value):
    async def go(page):
        await page.evaluate('(v)=>__bwFixture.setBindings(v)', value)
        await page.wait_for_function('(v)=>JSON.stringify(__bwFixture.snapshots().config.value.serviceSessions)===JSON.stringify(v)', arg=value)
        return await read_config(page)
    return go


def main():
    sdk = Path(os.environ['BW_SDK']).resolve()
    private = Path(os.environ['BW_PRIVATE']).resolve()
    node = Path(os.environ['BW_NODE']).resolve()
    old, new = Path(os.environ['BW_OLD_ARTIFACT']).resolve(), Path(os.environ['BW_ARTIFACT']).resolve()
    private.mkdir(mode=0o700, parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix='bw-migrate-', dir=private))
    report = {}

    def host_for(home):
        cwd = home.parent / 'cwd'
        cwd.mkdir(exist_ok=True)
        env = {'HOME': str(home), 'DSH_HOME': str(home / '.dsh'), 'TMPDIR': str(root), 'LANG': 'C.UTF-8',
               'PATH': str(node.parent) + ':' + os.environ['BW_PNPM_DIR'] + ':/usr/bin:/bin', 'DSH_TELEMETRY_DISABLED': '1'}
        for key, sub in [('XDG_CONFIG_HOME', 'config'), ('XDG_DATA_HOME', 'data'), ('XDG_STATE_HOME', 'state')]:
            env[key] = str(home / sub)
        return Host(env, node, sdk, cwd, root / 'server.log')

    def mount_fixture(home):
        profile = home / '.dsh/profiles/web'
        link = profile / 'node_modules/bw-tree-fixture'
        if not link.exists():
            link.symlink_to(REPO / 'tests/e2e/fixture')
        catalog = home.parent / 'synthetic-catalog'
        catalog.mkdir(exist_ok=True)
        patch = profile / 'cordis.patch.yml'
        text = patch.read_text() if patch.exists() else ''
        if 'bw-tree-fixture' not in text:
            # A fresh profile's template ends in an empty list literal: drop it.
            text = re.sub(r'(?m)^\[\]\s*$', '', text).rstrip('\n')
            text = (text + '\n' if text else '') + '- insert:\n    - id: bw-tree-fixture\n      name: bw-tree-fixture\n      config:\n        root: ' + str(catalog) + '\n'
            patch.write_text(text)
        return patch

    a = root / 'a' / 'home'
    a.mkdir(parents=True)
    host = host_for(a)
    # 1. OLD unscoped package + a settings write through the native ConfigForm.
    host.dsh('plugin', '--profile', 'web', 'add', str(old))
    patch = mount_fixture(a)
    asyncio.run(host.session(write(KEEP)))
    assert plugin_rows(patch.read_text()) == ['dsh-better-workspace'], patch.read_text()
    report['old_package_settings_row'] = 'pass'
    # 2. Swap packages with the real CLI. The settings row survives both steps.
    host.dsh('plugin', '--profile', 'web', 'remove', 'dsh-better-workspace')
    host.dsh('plugin', '--profile', 'web', 'add', str(new))
    mount_fixture(a)
    assert plugin_rows(patch.read_text()) == ['dsh-better-workspace']
    # 3. Control: the same state WITHOUT migration reads back empty (B1 reproduced).
    b = root / 'b' / 'home'
    shutil.copytree(a, b, symlinks=True)
    control = host_for(b)
    value = asyncio.run(control.session(read_config))
    assert not (value or {}).get('serviceSessions'), value
    report['control_unmigrated_reads_empty'] = 'pass'
    # 4. Migrate with the script shipped in the NEW package, then read back.
    script = a / '.dsh/profiles/web/node_modules/@workain/dsh-better-workspace/scripts/migrate-profile.mjs'
    assert script.exists(), 'the migration script must ship in the package'
    out = subprocess.run([str(node), str(script)], env=host.env, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr
    assert plugin_rows(patch.read_text()) == ['@workain/dsh-better-workspace'], patch.read_text()
    value = asyncio.run(host.session(read_config))
    assert value.get('serviceSessions') == KEEP, value
    report['migrated_settings_read_back'] = 'pass'
    both = {**KEEP, 'ws-after': 'sess-after'}
    asyncio.run(host.session(write(both)))
    assert plugin_rows(patch.read_text()) == ['@workain/dsh-better-workspace'], patch.read_text()
    value = asyncio.run(host.session(read_config))
    assert value.get('serviceSessions') == both, value
    report['first_write_after_migration_single_row'] = 'pass'
    # A second run is a no-op.
    again = subprocess.run([str(node), str(script)], env=host.env, capture_output=True, text=True, timeout=60)
    assert again.returncode == 0 and 'nothing to migrate' in again.stdout, again.stdout
    report['idempotent'] = 'pass'
    (root / 'result.json').write_text(json.dumps(report, indent=2))
    print(json.dumps(report, sort_keys=True))


if __name__ == '__main__':
    main()
