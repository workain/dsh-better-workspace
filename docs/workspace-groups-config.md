# Workspace groups from settings (Workain)

Workspace names carry no hierarchy (operator rule, 2026-12-02). A workspace's group is set in
this plugin's **profile Config** instead of with `/` in its title. Every browser shares the
Config, and it persists with the profile under DSH_HOME, so it survives sleep/wake. The
harness-control importer writes it directly.

## Where it lives

It lives in the row config of the plugin's cordis insert, `id: better-workspace` (package
`@workain/dsh-better-workspace`). It is the same object that already holds `serviceSessions`,
`compactChains`, `styling` and the other settings. It is written in one of two ways:

- the plugin itself, through the native ConfigForm, using revision-guarded path operations;
- an external writer, such as the importer, through the profile's `cordis.patch.yml`. Note that
  dsh's patch semantics replace the whole row config, so write the full object.

## The contract: three top-level keys

```yaml
- id: better-workspace
  config:
    groups:                       # ordered declarations
      - path: [Inbox]             # literal segments, outermost first
        order: 0                  # optional; overrides array position
        hcGroupId: 1              # optional; carried for the importer, ignored by the UI
      - path: [Inbox, ROAST]
        color: '#d03c3c'          # optional; any CSS colour, tints the folder glyph
        order: 1
        hcGroupId: 7
      - path: [Workain]
      - path: [Workain, ROAST]
        color: '#d03c3c'
        hcGroupId: 7
    workspaceGroups:              # dsh workspaceId -> group path
      f8322373-f05a-4d70-b86b-f9dd8f5d2ec0: [Workain, ROAST]
      ff02925a-a7f8-4c7a-aa05-d1b13e2c6f83: [Inbox]
    workspaceOrder:               # flat list of dsh workspaceIds, display order
      - ff02925a-a7f8-4c7a-aa05-d1b13e2c6f83
      - f8322373-f05a-4d70-b86b-f9dd8f5d2ec0
```

| Key | Type | Meaning |
|---|---|---|
| `groups` | `{ path: string[], color?: string, order?: number, hcGroupId?: any }[]` | Declared groups. Rendered even when empty. Sorted by `order`, then by array position. |
| `workspaceGroups` | `{ [dshWorkspaceId]: string[] }` | The group path of each workspace. A path that is not declared in `groups` still renders. |
| `workspaceOrder` | `string[]` | Workspace display order inside every group (and at the root). Ids not listed follow in registry order. |

## Rules

- **Segments are literal.** They are never split on `/`. Because tree keys join segments with `/`, a `/` inside a segment is displayed as a full-width `／`. Leading and trailing whitespace is trimmed, and empty segments are dropped.
- **Settings groups replace title groups.** As soon as `groups` or `workspaceGroups` holds anything, the workspace name layer comes only from the Config, and titles are never split, whatever the view's grouping mode. With both keys empty, the plugin behaves exactly as before.
- **Layout.** Groups come first in each level, ordered by the Config. Workspaces follow in `workspaceOrder`. A browser's own drag order (local `folderOrder`) wins where it has an opinion, and the Config order fills in the rest.
- **Disk nesting stays.** A workspace whose directory sits inside another registered workspace still nests under it, and its group path applies inside that level. Declared `groups` are placed at the top level.
- **Session groups are unchanged.** They are still read from session titles (`group/leaf`).
- **The project level is part of the path.** harness-control groups are organization-wide and render inside each project, so the importer writes `[project, group]`. The same group name can therefore appear under several projects.

## What the UI writes (Config mode)

Config mode is on when the Config holds groups. It is also on when no `/` title mode is selected
and the Config is writable. In Config mode the group actions write the Config and never rename
a workspace:

| Action | Config change |
|---|---|
| Workspace → *Move to group…*, or dragging a workspace into a group | `workspaceGroups[id] = path` (and the path is appended to `groups` if new). An empty path unsets the membership. |
| Group → *Rename folder*, *Move to group…*, or dragging a group | Every `groups[].path` and `workspaceGroups` entry under the old prefix moves to the new prefix. Other fields such as `color` and `hcGroupId` are kept. |
| *New group* (workspace layer) | Appends `{ path }` to `groups`. |
| *Delete group* (only offered when empty) | Removes that declaration and its declared descendants. |

Every write is a single ConfigForm mutation guarded by the snapshot revision. A browser holding
a stale snapshot is refused and shows an error; it never overwrites a newer map.
