#!/usr/bin/env node
// MCP server that wraps the Laravel Vapor CLI (`vapor`) over stdio.
//
// Read-only tools are always available. Tools that change an environment
// (deploy, redeploy, rollback, command, tinker, down, up) are registered only when
// VAPOR_MCP_ALLOW_WRITE=1, and are marked destructive so clients ask first.
//
// Env:
//   VAPOR_BIN              path to the vapor CLI (default: "vapor" on PATH)
//   VAPOR_PROJECT_PATH     default project directory containing vapor.yml
//   VAPOR_MCP_ALLOW_WRITE  "1" to expose state-changing tools
//   VAPOR_MCP_ALLOW_TINKER "1" to expose tinker_readonly (independent of WRITE)
//   VAPOR_API_TOKEN        optional; otherwise the CLI's own login is used

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readOnlyTinker } from "./tinker.js";

const VAPOR_BIN = process.env.VAPOR_BIN || "vapor";
const ALLOW_WRITE = process.env.VAPOR_MCP_ALLOW_WRITE === "1";
const ALLOW_TINKER = process.env.VAPOR_MCP_ALLOW_TINKER === "1";
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

function projectDir(path) {
	const dir = resolve(path || process.env.VAPOR_PROJECT_PATH || process.cwd());
	if (!existsSync(join(dir, "vapor.yml"))) {
		throw new Error(`No vapor.yml in ${dir}. Pass project_path or set VAPOR_PROJECT_PATH.`);
	}
	return dir;
}

// Run the CLI and resolve with its text output. `timeoutMs` kills it; with
// `keepOnTimeout` (used for the never-ending `tail`) the output collected so
// far is returned instead of an error.
function vapor(args, { cwd, timeoutMs, keepOnTimeout = false } = {}) {
	timeoutMs ??= 120_000;
	return new Promise((done) => {
		execFile(
			VAPOR_BIN,
			[...args, "--no-interaction", "--no-ansi"],
			{ cwd, timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, env: process.env },
			(err, stdout, stderr) => {
				const text = `${stdout}${stderr ? `\n${stderr}` : ""}`
					.replace(ANSI, "")
					.replace(/^(PHP )?Deprecated: .*\n?/gm, "") // vapor-cli noise on newer PHP
					.replace(/\n{3,}/g, "\n\n")
					.trim();
				const timedOut = err?.killed && err.signal === "SIGTERM";
				if (err && !(timedOut && keepOnTimeout)) {
					const why = timedOut ? `timed out after ${timeoutMs / 1000}s` : `exit ${err.code ?? err.signal}`;
					done({ isError: true, content: [{ type: "text", text: `vapor ${args[0]} failed (${why})\n${text}` }] });
				} else {
					// `vapor command`/`tinker` exit 0 even when the remote command fails.
					const remoteFailed = /^Status Code: [1-9]/m.test(text);
					done({ ...(remoteFailed && { isError: true }), content: [{ type: "text", text: text || "(no output)" }] });
				}
			},
		);
	});
}

const server = new McpServer({ name: "vapor", version: "0.1.0" });

const projectPath = z.string().optional().describe("Directory containing vapor.yml (default: VAPOR_PROJECT_PATH or cwd)");
const environment = z.string().describe("Vapor environment name, e.g. production or staging");
const manifest = z.string().optional().describe("Alternate manifest file instead of vapor.yml");
const withManifest = (args, m) => (m ? [...args, `--manifest=${m}`] : args);

const READ = { readOnlyHint: true, openWorldHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

// Helper: register a tool that runs inside a project directory.
function projectTool(name, description, shape, build, { annotations = READ, timeoutMs, keepOnTimeout } = {}) {
	server.registerTool(
		name,
		{ description, inputSchema: { project_path: projectPath, manifest, ...shape }, annotations },
		async (input) => {
			try {
				const cwd = projectDir(input.project_path);
				const ms = typeof timeoutMs === "function" ? timeoutMs(input) : timeoutMs;
				return await vapor(withManifest(build(input), input.manifest), { cwd, timeoutMs: ms, keepOnTimeout });
			} catch (e) {
				return { isError: true, content: [{ type: "text", text: e.message }] };
			}
		},
	);
}

// Helper: register a team-level tool that needs no project.
function teamTool(name, description, args) {
	server.registerTool(name, { description, inputSchema: {}, annotations: READ }, () => vapor(args));
}

// ---- Read-only, team level -------------------------------------------------
teamTool("team_current", "Show the current Vapor team context.", ["team:current"]);
teamTool("team_list", "List the Vapor teams you belong to.", ["team:list"]);
teamTool("project_list", "List the projects in the current team.", ["project:list"]);
teamTool("database_list", "List databases in the current team.", ["database:list"]);
teamTool("cache_list", "List caches in the current team.", ["cache:list"]);
teamTool("network_list", "List networks in the current team.", ["network:list"]);

// ---- Read-only, project level ----------------------------------------------
projectTool("project_describe", "Describe the project in vapor.yml.", {}, () => ["project:describe", "--list"]);
projectTool("env_list", "List the project's environments.", {}, () => ["env:list"]);
projectTool("env_describe", "Describe an environment (URLs, IDs, settings).", { environment }, (i) => ["env:describe", i.environment, "--list"]);
projectTool("deploy_list", "List recent deployments for an environment.", { environment }, (i) => ["deploy:list", i.environment]);
projectTool(
	"hook_output",
	"Get the output of a deployment hook (ID from a failed deployment).",
	{ hook: z.string().describe("Deployment hook ID") },
	(i) => ["hook:output", i.hook],
);
projectTool("hook_log", "Get the log messages for a deployment hook.", { hook: z.string().describe("Deployment hook ID") }, (i) => ["hook:log", i.hook]);
projectTool("command_log", "Get the log messages for a previously invoked CLI command.", { id: z.string().describe("Command ID") }, (i) => ["command:log", i.id]);
projectTool(
	"metrics",
	"Usage and performance metrics for an environment.",
	{ environment, period: z.string().optional().describe("Period, e.g. 1m, 5m, 30m, 1h, 8h, 1d, 3d, 7d, 1M") },
	(i) => ["metrics", i.environment, ...(i.period ? [i.period] : [])],
);
projectTool(
	"tail",
	"Collect recent log output from an environment for a few seconds.",
	{
		environment,
		filter: z.string().optional().describe("Only show lines containing this text"),
		cli: z.boolean().optional().describe("Tail the CLI function instead of HTTP"),
		seconds: z.number().int().min(3).max(120).default(15).describe("How long to collect logs"),
	},
	(i) => ["tail", i.environment, ...(i.filter ? [`--filter=${i.filter}`] : []), ...(i.cli ? ["--cli"] : [])],
	{ keepOnTimeout: true, timeoutMs: (i) => i.seconds * 1000 },
);

// ---- Read-only Tinker (opt-in) ---------------------------------------------
const TINKER_HINT =
	"Return values are not shown: print results with dump() or echo, e.g. dump(App\\Models\\User::count()). " +
	"Use fully-qualified class names.";
const tinkerCode = z.string().describe("PHP code to run");

if (ALLOW_TINKER) {
	projectTool(
		"tinker_readonly",
		"Run PHP with Laravel Tinker in an environment with the database read-only: connections are set to read-only " +
			"and only SELECT/SHOW/EXPLAIN queries are allowed. Prefer this for investigation. Only the database is " +
			"guarded, so avoid code that writes cache, dispatches jobs, sends mail or calls external services. " +
			TINKER_HINT,
		{ environment, code: tinkerCode },
		(i) => ["tinker", i.environment, `--code=${readOnlyTinker(i.code)}`],
		{ timeoutMs: 5 * 60_000 },
	);
}

// ---- State-changing (opt-in) -----------------------------------------------
if (ALLOW_WRITE) {
	projectTool(
		"deploy",
		"Build locally and deploy an environment. Runs vapor.yml build hooks on this machine; can take many minutes.",
		{
			environment,
			commit: z.string().optional().describe("Git commit hash to record"),
			message: z.string().optional().describe("Deployment message"),
		},
		(i) => ["deploy", i.environment, ...(i.commit ? [`--commit=${i.commit}`] : []), ...(i.message ? [`--message=${i.message}`] : [])],
		{ annotations: WRITE, timeoutMs: 30 * 60_000 },
	);
	projectTool("redeploy", "Redeploy an environment's latest deployment without rebuilding.", { environment }, (i) => ["redeploy", i.environment], {
		annotations: WRITE,
		timeoutMs: 15 * 60_000,
	});
	projectTool(
		"rollback",
		"Roll an environment back to its previous successful deployment.",
		{ environment },
		(i) => ["rollback", i.environment],
		{ annotations: WRITE, timeoutMs: 15 * 60_000 },
	);
	projectTool(
		"command",
		"Run an Artisan/CLI command in the environment's CLI function, e.g. 'php artisan migrate:status'.",
		{ environment, command: z.string().describe("Command to run") },
		(i) => ["command", i.environment, `--command=${i.command}`],
		{ annotations: WRITE, timeoutMs: 15 * 60_000 },
	);
	projectTool(
		"tinker",
		"Run PHP with Laravel Tinker in an environment with no restrictions; it can write. Use only for small, " +
			"targeted changes the user asked for; investigate with tinker_readonly first. " +
			TINKER_HINT,
		{ environment, code: tinkerCode },
		(i) => ["tinker", i.environment, `--code=${i.code}`],
		{ annotations: WRITE, timeoutMs: 5 * 60_000 },
	);
	projectTool("down", "Put an environment into maintenance mode.", { environment }, (i) => ["down", i.environment], { annotations: WRITE });
	projectTool("up", "Take an environment out of maintenance mode.", { environment }, (i) => ["up", i.environment], { annotations: WRITE });
}

await server.connect(new StdioServerTransport());
