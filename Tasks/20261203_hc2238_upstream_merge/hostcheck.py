"""hc#2238 step 5: load the built plugin into a throwaway dsh 0.2.2-rc.5 Host
(own DSH_HOME, port 0 on 127.0.0.1) and check that importer-shaped workspace
groups from the profile Config render.

Boot 1 (with the e2e fixture) creates workspaces and reads their ids.
Between boots, with the Host stopped, the profile cordis.patch.yml gets the
row the hc#2232 importer writes: {id: better-workspace, name, config:{groups,
workspaceGroups, workspaceOrder}}. Boot 2 (fixture removed) renders the tree.

Env: BW_REPO, BW_SDK, BW_PRIVATE, BW_NODE, BW_ARTIFACT, BW_EVIDENCE (dir for the screenshot/json).
"""
import asyncio, json, os, re, signal, subprocess, sys, tarfile, tempfile, time
from pathlib import Path

REPO = Path(os.environ['BW_REPO']).resolve()
sys.path.insert(0, str(REPO / 'tests/e2e'))
import run as runner  # link_modules, dismiss_setup, local_only, async_playwright

sdk = Path(os.environ['BW_SDK']).resolve()
node = Path(os.environ['BW_NODE']).resolve()
private = Path(os.environ['BW_PRIVATE']).resolve(); private.mkdir(mode=0o700, parents=True, exist_ok=True)
evidence = Path(os.environ['BW_EVIDENCE']).resolve(); evidence.mkdir(parents=True, exist_ok=True)
root = Path(tempfile.mkdtemp(prefix='bw-hostcheck-', dir=private)); os.chmod(root, 0o700)
home, cwd, catalog = root/'home', root/'cwd', root/'synthetic-catalog'
for d in (home, cwd, catalog): d.mkdir()
profile = home/'.dsh/profiles/web'; profile.mkdir(parents=True)
runner.link_modules(sdk, profile/'node_modules')
package = profile/'node_modules/@workain/dsh-better-workspace'; package.mkdir(parents=True)
with tarfile.open(os.environ['BW_ARTIFACT']) as tar:
    for m in tar.getmembers():
        assert m.name.startswith('package/') and '..' not in Path(m.name).parts
        m.name = m.name[len('package/'):]
        if m.name: tar.extract(m, package, filter='data')
(profile/'node_modules/bw-tree-fixture').symlink_to(REPO/'tests/e2e/fixture')
(profile/'package.json').write_text(json.dumps({'name':'bw-hostcheck-profile','private':True,'dependencies':{},'dsh':{'profile':{'bundles':['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@workain/dsh-better-workspace']}}}))
(profile/'cordis.yml').write_text('[]\n')
fixture_patch = '- insert:\n    - id: bw-tree-fixture\n      name: bw-tree-fixture\n      config:\n        root: '+str(catalog)+'\n'
(profile/'cordis.patch.yml').write_text(fixture_patch)
env = {'HOME':str(home),'DSH_HOME':str(home/'.dsh'),'TMPDIR':str(root),'LANG':'C.UTF-8','PATH':str(node.parent)+':/usr/bin:/bin','DSH_TELEMETRY_DISABLED':'1',
       'XDG_CONFIG_HOME':str(home/'config'),'XDG_DATA_HOME':str(home/'data'),'XDG_STATE_HOME':str(home/'state')}
report = {'dsh_version': json.loads((sdk/'node_modules/@deepseek-ai/dsh/package.json').read_text())['version'],
          'plugin_version': json.loads((package/'package.json').read_text())['version']}

def boot(tag, scenario):
    log = root/('server-'+tag+'.log')
    with log.open('w') as out:
        p = subprocess.Popen([str(node), str(sdk/'node_modules/@deepseek-ai/dsh/lib/bin.js'), 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'],
                             cwd=cwd, env=env, stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            deadline = time.monotonic()+60
            while time.monotonic() < deadline:
                if p.poll() is not None: raise RuntimeError('host exited: '+tag)
                m = re.search(r'https?://[^\s\x1b]+', log.read_text())
                if m:
                    port = re.search(r':(\d+)', m.group().split('//',1)[1]).group(1)
                    report['port_'+tag] = int(port)
                    return asyncio.run(asyncio.wait_for(scenario(m.group()), timeout=180))
                time.sleep(.2)
            raise TimeoutError('startup '+tag)
        finally:
            os.killpg(p.pid, signal.SIGTERM)
            try: p.wait(timeout=10)
            except subprocess.TimeoutExpired: os.killpg(p.pid, signal.SIGKILL); p.wait(timeout=5)

async def page_of(p, url):
    browser = await p.chromium.launch(headless=True, env={'HOME':str(home),'PATH':'/usr/bin:/bin','LANG':'C.UTF-8'})
    context = await browser.new_context(viewport={'width':1440,'height':1000})
    await context.route('**/*', runner.local_only)
    page = await context.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    await page.goto(url, wait_until='networkidle')
    return browser, page, errors

async def first(url):
    async with runner.async_playwright() as p:
        browser, page, errors = await page_of(p, url)
        try:
            await page.wait_for_function('window.__bwFixture !== undefined')
            await runner.dismiss_setup(page)
            await page.locator('.bw-root').wait_for()
            await page.wait_for_function("(()=>{const s=__bwFixture.snapshots().workspaces;const l=Array.isArray(s)?s:(s.items||s.list||[]);return l.length>=5})()")
            ws = await page.evaluate("(()=>{const s=__bwFixture.snapshots().workspaces;const l=Array.isArray(s)?s:(s.items||s.list||[]);return l.map(w=>({id:w.workspaceId||w.id,title:w.title}))})()")
            report['boot1_page_errors'] = len(errors)
            return ws
        finally:
            await browser.close()

workspaces = boot('1', first)
by_title = {w['title']: w['id'] for w in workspaces}
A, B = by_title['Container A'], by_title['Container B']
config = {
    'groups': [
        {'path': ['Inbox'], 'order': 0, 'hcGroupId': 1},
        {'path': ['Inbox', 'ROAST'], 'color': '#d03c3c', 'order': 1, 'hcGroupId': 7},
        {'path': ['Workain'], 'order': 2},
    ],
    'workspaceGroups': {A: ['Inbox', 'ROAST'], B: ['Inbox']},
    'workspaceOrder': [B, A],
}
# The importer's row; JSON is valid YAML flow syntax. Fixture removed for boot 2.
(profile/'cordis.patch.yml').write_text('- id: better-workspace\n  name: \'@workain/dsh-better-workspace\'\n  config: '+json.dumps(config)+'\n')
report['config_written'] = config

NAMES = ['Inbox', 'ROAST/Container A', 'Container B', 'Workain']

async def second(url):
    async with runner.async_playwright() as p:
        browser, page, errors = await page_of(p, url)
        try:
            await runner.dismiss_setup(page)
            tree = page.locator('.bw-root')
            await tree.wait_for()
            try:
                for name in NAMES:
                    await tree.get_by_text(name, exact=True).first.wait_for(timeout=20000)
            except Exception:
                (root/'boot2-tree.txt').write_text(await tree.inner_text())
                (root/'boot2-tree.html').write_text(await tree.inner_html())
                await page.screenshot(path=str(root/'boot2-fail.png'))
                raise
            # Document order: Inbox, then its subgroup ROAST (holding A), then B in Inbox; Workain is an empty declared group.
            text = await tree.inner_text()
            lines = [l.strip() for l in text.split('\n') if l.strip()]
            report['tree_lines'] = lines[:30]
            idx = {n: lines.index(n) for n in NAMES}
            # Inbox first; its ROAST subgroup holds only Container A, so the default single-chain
            # compression shows them as one row; then B (Inbox member), then the empty declared Workain.
            report['order_ok'] = idx['Inbox'] < idx['ROAST/Container A'] < idx['Container B'] < idx['Workain']
            report['inbox_row_key'] = await page.locator('[data-row-key="f-Inbox"]').count()
            report['workain_empty_group_rendered'] = 'Workain' in lines
            # Host half: the preset API route is registered by src/index.js apply().
            api = await page.evaluate("fetch('api/better-workspace/presets/list',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(async r=>({status:r.status,body:(await r.text()).slice(0,200)}))")
            report['host_half_preset_api'] = api
            await page.screenshot(path=str(evidence/'hostcheck-config-groups.png'))
            report['boot2_page_errors'] = len(errors)
        finally:
            await browser.close()

boot('2', second)
(evidence/'hostcheck-result.json').write_text(json.dumps(report, indent=2))
print(json.dumps({k: v for k, v in report.items() if k not in ('tree_lines', 'config_written')}, sort_keys=True))
