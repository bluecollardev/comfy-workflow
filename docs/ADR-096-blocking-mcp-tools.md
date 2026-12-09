# ADR-096: Blocking MCP tools

Status: accepted, built (not yet released). Date: 2026-12-08. Findings: [ISSUES-2026-12-08](ISSUES-2026-12-08-sync-and-mcp.md).

## Context

Agents connected to the app act in ways the owner did not intend. The owner asked to be able to block
off any endpoint from Connect > MCP.

## Decision

- Each endpoint card (pod manager, ComfyUI bridge) has an **MCP Tools** button; the modal it opens
  switches tools on and off (amended 2026-12-09, v1.11.13, see "Amendment" below; v1.11.10 had an
  inline list of block switches on the card, with Block All, Allow All and a filter).
- A blocked tool is left out of `tools/list` and a call to it is refused with a message saying a person
  blocked it in Connect > MCP. Both servers enforce it, over stdio and over HTTP.
- The list is read on every request, so a change applies without a restart (a client may keep showing
  an old tool list until it reconnects; the call is still refused).
- It is kept in its own file, `mcp-blocks.json` (0600) in the config folder, outside the Default
  Configuration, so configuration saves, imports and resets cannot clear it.
- **Only the window can change it.** No MCP tool writes it. A damaged file blocks every tool and says
  so, rather than allowing everything.
- A refused call is written to the History with the client's name and the tool.
- The shell guard also refuses `rsync`, `scp` and `ssh` to a RunPod pod, and the sync and pull
  commands of the CLI.

## Amendment (v1.11.13): the switches live in the MCP Tools modal

The owner: "didn't we also build a feature in UI under Connect > MCP tab, edit docs modal (rename docs
modal to MCP Tools and button MCP Tools). I want to be able to enable or disable each MCP tool / endpoint
individually, or by group."

- The Docs modal and its button are now **MCP Tools** (`McpToolsModal.vue`, test ids `mcp-tools-*`). The
  inline `McpTools.vue` list is gone; the card keeps an "n of m tools enabled" badge beside the button, and
  the damaged-file and write-error banners.
- The words flip from blocking to enabling. The data does not: the file still holds the **blocked** list, and
  a tool is enabled when it is not in it. Nothing in the core, the servers or the MCP tools changed meaning.
- In the modal: an **Enabled** switch per tool (on = allowed); a switch per group that turns every tool of the
  group on or off, **mixed** when some are off (its click turns all on, the next turns all off), with an
  enabled/total count; **Enable All** and **Disable All** for the endpoint; a search over names and
  descriptions that also filters the groups. A disabled tool is dimmed with a **Blocked** badge. A line says
  what disabled means: not listed to agents, calls refused and written to the History.
- Group switches and Enable All / Disable All act on the whole group or endpoint, whatever the search shows
  (as Block All did); the counts do not follow the search.
- Every change is one call, `mcp.setBlocked(endpoint, [tools], blocked)`, so a group or an endpoint is one
  write of the file. One write at a time: every switch waits while one is saved. If it fails, nothing is
  stored, the displayed list is the one last read from the core, every switch is redrawn from it, and the
  error shows in the modal, as a toast and in the pane.
- The modal lists the core's catalog (`mcp.blocks`), not the probe's `tools/list`, which leaves disabled tools
  out. The catalog now carries each tool's input schema, so a disabled tool keeps its parameters in view. It
  also does not need the server to start: with the ComfyUI bridge unreachable, the error shows above the list
  and the tools can still be switched.
- Still window only. No MCP tool changes blocks; the refusals and tests of v1.11.10 stand.

## Limits

- Blocks apply on the PC they are set on. Another PC needs a release with this and its own settings.
- This is not a sandbox: an agent with a shell as the same user can edit the file or call services
  directly. The guard is a heuristic. Real separation needs separate keys or accounts.
- Resources (documentation, governance pages) stay readable.

## As built

- Core `libs/core/src/mcpblocks.ts`; the window's calls are `mcp.blocks` and `mcp.setBlocked`.
- Over a damaged file the window starts from "everything blocked", so repairing one switch
  allows nothing else. The damaged file is kept beside the new one.
- `config_export` refuses to write over `mcp-blocks.json`. It was the one tool found that could
  overwrite a file at any path.
- The guard knows a pod by a `runpod.io` or `runpod.net` host name, or by the direct form
  (`root@<address>`, a port of four or five digits and `/workspace`, all three). A direct
  `ssh root@<address> -p <port>` that names no `/workspace` looks like any other server and is
  let through, as are hosts held in shell variables or `~/.ssh/config` aliases.

