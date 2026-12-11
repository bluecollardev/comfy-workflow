# ADR-019: The app connects to BH's MCP server: a Remote servers section in Connect › MCP

**Date:** 2026-11-03
**Status:** Proposed (Lucas: "i need to be able to connect to his mcp server too from our app in the MCP connector of the connect modal").
**Extends:** `docs/MCP-ENDPOINTS.md`, ADR-018 (the export API), ADR-017 (source adapters).

## Context

Connect › MCP today lists the two servers **this app provides** (the pod manager and the ComfyUI bridge), with a ready-made setup per
client and a Check that runs `initialize` and `tools/list` (`libs/core/src/mcp.ts`: `probe`, `probeCommand` over stdio, `probeHttp`).
The app is a server there. It is never a client.

BH's Panama console is online (checked 2026-11-03): `https://panama-console.beinghuman.studio/api/mcp` answers `401 missing bearer
key` without a key. A key is made by the person on the console's `/connect` page (shown once, revocable); the role (`internal`,
`partner`, `client`) decides which tools exist for that key (`policy.ts`). ADR-018 wants the app to read exports from it.

## Decision

1. **A second section in the MCP tab, "Remote servers"**, for MCP servers this app *uses*. The first entry is BH's Panama console, with
   its URL prefilled. The section is generic (a name, a URL, a key) so a later server is a row, not a release.
2. **The key is a secret like the others.** Stored in the settings file (`~/.config/runpod-pod-manager/.env`, mode 0600) as
   `PANAMA_CONSOLE_KEY`, entered in the section, shown only as its last four characters, never written to the repo, a log, an
   adapter or a snippet. The URL is a plain setting.
3. **Check reuses the existing probe, with a header.** `probeHttp` gains an `Authorization: Bearer <key>` option; the result shows the
   tools the key's role may call, `whoami` (name and role) when the server has it, and the HTTP reason when it fails (401: no or bad
   key; 403: role). No tool is *called* by Check beyond `tools/list` and `whoami`.
4. **Read first.** The app calls only read tools (`list_exports`, `get_export`, `get_export_urls`, ADR-018, and `whoami`). It exposes no
   BH write tool (`set_shot_stage`, `mark_step_done`...) in its UI; those stay in Claude Code with the person's own key.
5. **One connection, two uses.** The section's connection is what the `panama-console` source adapter (ADR-017) uses to list and fetch
   rounds; the picker in Import Shot Pack shows "BH (Panama console)" when the section has a working key. The AWS-profile source stays
   as the fallback until ADR-018's tools exist on the server.
6. **The key never leaves the machine for anywhere but that URL.** The URL must be `https`; a typed `http` URL is refused except for
   `127.0.0.1` (tests). Redirects to another host are not followed with the key.

## Consequences

- Needs a console key per person; Lucas's role on the console decides what shows (the Panama guide gives his machine read-only access;
  whether that is `partner` or a narrower role is an open question to Kyle, ADR-018).
- Today the console has **no export tools**, so the first Check can only list shot-status and lineage tools. That is still a useful proof
  of the connection; the export tools arrive with ADR-018 on BH's side.
- Tests: the existing MCP browser tests use a fake API; add a fake remote that returns `401` without a header and a tool list with one,
  plus a unit test that the key is sent only to the configured host and masked on the way out.

## Order of work

1. Core: `remote.ts` (settings keys, `probeHttp` with headers, `whoami`), the IPC namespace, the IPC-table entry.
2. UI: the Remote servers section (URL, key field, Check, tools list), strings, the fake and the specs.
3. Later: the source adapter on top of it, when ADR-018's tools exist.

## Amendment 2026-12-11: what the app may call on the console is an allowlist in code, and it is two read tools

Lucas asked for Claude to be able to read BH's shot list through the app. The key stored here has role `partner`, and a `partner` key can
also **write**: the console's tool list includes `set_shot_stage`, `set_shot_planning`, `plan_item`, `mark_step_done`, `reopen_step`,
`reestimate_item`, `set_rounds_left`, `record_round_done`, `log_day_off` and `log_capacity`. Decision 4 above ("the app calls only read
tools") was a promise about the window. Once the MCP can call the console it is an agent's surface, so it is now enforced by construction
instead of by habit: **the app is read-only toward the console, whatever the key can do.**

1. **An allowlist, not a blocklist.** `remote.call(tool, args)` (`libs/core/src/remote.ts`) permits `list_shots` and `get_shot` only
   (`READ_ONLY_TOOLS`, frozen). Every other name, the ten write tools above, anything unknown or merely similar, throws **before any
   request**. Because it is an allowlist, a write tool the console adds later is refused too, until someone adds it there and amends this
   ADR. `whoami` is not callable through `call`; Check still reaches it its own way, unchanged.
2. **The arguments are the shapes the console declares, and nothing else.** `list_shots`: `filter` a string of at most 64 characters,
   `limit` a whole number 1 to 200, `offset` a whole number 0 or more. `get_shot`: `shot` required, `^[a-z0-9-]+$`, at most 64. An argument
   the console does not declare is refused, so nothing rides along.
3. **The transport is Check's.** `POST` `tools/call` with the Bearer key, https only (http for 127.0.0.1 and localhost, for tests), a
   timeout, `redirect: 'manual'` so a redirect is reported and never followed with the key. The answer is read as JSON or as an SSE `data:`
   line, and `result.content[0].text` is parsed. The key is replaced wherever it would appear in an error or a result.
4. **Two MCP tools, no more:** `panama_console_list_shots` (`filter`, `limit`, `offset`, and `all: true`, which pages through every shot
   itself, at most 200 a call, until `total` or a short page, and returns them in one answer) and `panama_console_get_shot` (`shot`). Their
   descriptions say "read-only; the console's write tools are not exposed". There is no tool that takes a console tool name as an argument.
   They can be blocked in Connect > MCP Tools like any tool (ADR-096).
5. **The Remote servers card says it:** Claude can read the shot list through the app, read-only, and the console's write tools are blocked.
6. **Tests.** `libs/core/tests/remote-readonly.test.ts` (mocked fetch only: every write tool and every unknown name refused with no request,
   the argument shapes, the key in no error or result, a redirect not followed, https only) and an end-to-end test in `mcp/server.test.mjs`
   against a fake console on 127.0.0.1 with a made-up key. No test touches the real console or reads the real key.

**Consequences.** The real fix is a console role that cannot write, which is BH's to give (the open question to Kyle above); until then
the app is the guard, and only for what goes through the app. Claude Code connected to the console directly with a person's own key is
outside it, as decision 4 said. The shape of `list_shots`' answer was not checked against the live console (nothing was called): paging
accepts a bare array or an object with the list under `shots`, `items`, `results` or `data` (or its only array) and reads `total` (or
`count`); if the answer has no such list, `all: true` says so instead of guessing.

