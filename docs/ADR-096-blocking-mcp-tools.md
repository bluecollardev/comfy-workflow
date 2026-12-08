# ADR-096: Blocking MCP tools

Status: accepted, being built. Date: 2026-12-08. Findings: [ISSUES-2026-12-08](ISSUES-2026-12-08-sync-and-mcp.md).

## Context

Agents connected to the app act in ways the owner did not intend. The owner asked to be able to block
off any endpoint from Connect > MCP.

## Decision

- Each endpoint card (pod manager, ComfyUI bridge) lists its tools with a block switch each, plus
  **Block All** and **Allow All**, and a filter box.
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

## Limits

- Blocks apply on the PC they are set on. Another PC needs a release with this and its own settings.
- This is not a sandbox: an agent with a shell as the same user can edit the file or call services
  directly. The guard is a heuristic. Real separation needs separate keys or accounts.
- Resources (documentation, governance pages) stay readable.
