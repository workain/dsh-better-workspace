# hc#2238: merge upstream into the Workain fork

Branch `issue-2238-upstream-0.47.1`. Based on upstream **v0.45.0**. Upstream 0.47's host-group model is deliberately not adopted (dispatcher decision, 2026-12-03). There is no 0.46.x upstream: `v0.45.0..v0.47.1` holds only the two group-model commits.

## Evidence in this folder

| File | What it shows |
|---|---|
| `e2e-run.json`, `e2e-groups.json`, `e2e-migrate.json` | Final line of each browser suite on npm dsh 0.2.2-rc.5 |
| `hostcheck.py` | Throwaway Host check: own DSH_HOME, `--port 0` on 127.0.0.1, two boots |
| `hostcheck-result.json`, `hostcheck-config-groups.png` | An importer-shaped Config (`groups` / `workspaceGroups` / `workspaceOrder`) written to the profile `cordis.patch.yml` with the Host stopped, rendered after reboot |

Toolchain (scratch, outside the repo): Node 24.23.0, npm `@deepseek-ai/dsh@0.2.2-rc.5`, Python Playwright 1.65.3 (chromium 1255), pnpm 10.34.9 for `migrate.py`. pnpm 9 fails inside dsh's own `pnpm add` with `ERR_PNPM_ADDING_TO_ROOT`. Old artifact for `migrate.py`: `dsh-better-workspace@0.41.0-workain.15-guard512.2`, packed from 7f9924a.

## Observation (pre-existing, not a regression)

A Config group colour does not show on a compressed chain row that ends in a workspace (`ROAST/Container A`). The pre-merge build 0.41.0-workain.17-wsgroups.2 renders the same screenshot.
