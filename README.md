# vapor-mcp

A small stdio MCP server that wraps the [Laravel Vapor CLI](https://github.com/laravel/vapor-cli).
It uses whichever account `vapor login` (or `VAPOR_API_TOKEN`) is authenticated with.

## Tools

Always available (read-only): `team_current`, `team_list`, `project_list`,
`database_list`, `cache_list`, `network_list`, `project_describe`, `env_list`,
`env_describe`, `deploy_list`, `hook_output`, `hook_log`, `command_log`,
`metrics`, `tail` (collects logs for 3–120 s, then returns).

Only with `VAPOR_MCP_ALLOW_WRITE=1`, and marked destructive: `deploy`, `redeploy`,
`rollback`, `command`, `tinker` (unrestricted), `down`, `up`.

Only with `VAPOR_MCP_ALLOW_TINKER=1` (independent of the write flag):
`tinker_readonly`. Before your code runs, `tinker.js` sets every database
connection to session-level read-only (MySQL/MariaDB, Postgres, SQLite) and
hooks `beforeExecuting` so only SELECT/SHOW/EXPLAIN-style statements run (no
stacked queries, `FOR UPDATE` or `INTO OUTFILE`). Everything else behaves
exactly like normal Tinker.

The intended workflow is to investigate with `tinker_readonly`, then make small
writes with `tinker`, which your MCP client should ask you to approve.

Only the database is guarded: cache writes, dispatched jobs, mail and HTTP
calls still happen in read-only mode. This guards against accidental database
writes, and is **not a security boundary**: the code runs in the app's process
with the app's credentials, and can read anything the app can, including
`config()` and `env()` secrets. For a hard guarantee, use a database user with
only SELECT grants. Print results with `dump()` or `echo`, since Tinker doesn't
show return values.

Project tools take `project_path` (the directory containing `vapor.yml`) and
fall back to `VAPOR_PROJECT_PATH` and then the current directory.

## Setup

Requires Node 20+ and the Vapor CLI, logged in with `vapor login` or given a
`VAPOR_API_TOKEN`. npx can run the server straight from GitHub.

| Variable | Meaning |
| --- | --- |
| `VAPOR_BIN` | Path to the `vapor` CLI if it isn't on the server's `PATH` |
| `VAPOR_PROJECT_PATH` | Default project directory |
| `VAPOR_MCP_ALLOW_TINKER` | `1` to expose `tinker_readonly` |
| `VAPOR_MCP_ALLOW_WRITE` | `1` to expose the write tools, including `tinker` |

OpenCode V2 (`opencode.json`). OpenCode allows every tool by default, so add
`ask` rules to approve each write:

```jsonc
{
  "mcp": {
    "servers": {
      "vapor": {
        "type": "local",
        "command": ["npx", "-y", "github:kylekanderson/vapor-mcp#v0.1.0"],
        "environment": { "VAPOR_MCP_ALLOW_TINKER": "1", "VAPOR_MCP_ALLOW_WRITE": "1" }
      }
    }
  },
  "permissions": [
    { "action": "vapor_deploy", "resource": "*", "effect": "ask" },
    { "action": "vapor_redeploy", "resource": "*", "effect": "ask" },
    { "action": "vapor_rollback", "resource": "*", "effect": "ask" },
    { "action": "vapor_command", "resource": "*", "effect": "ask" },
    { "action": "vapor_tinker", "resource": "*", "effect": "ask" },
    { "action": "vapor_down", "resource": "*", "effect": "ask" },
    { "action": "vapor_up", "resource": "*", "effect": "ask" }
  ]
}
```

Choosing "Allow always" at the prompt saves a project-wide allow rule for that
tool, so use "Allow once" for writes.

Claude Code: `claude mcp add vapor -e VAPOR_MCP_ALLOW_TINKER=1 -- npx -y github:kylekanderson/vapor-mcp#v0.1.0`

For local development, clone the repo, run `npm install` and point the command
at `node /path/to/vapor-mcp/server.js`.
