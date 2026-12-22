import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  engineInvocation,
  prepareWorktree,
  quotaBlocksClaim,
  selectEngine,
} from "../orbita-runner.mjs";

const runnerDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(runnerDir, "orbita-runner.mjs");
const runnerShell = path.join(runnerDir, "orbita-runner.sh");
const KEY = "orb_test_DO_NOT_PRINT_8f3c1a9e";

function listen(onList, options = {}) {
  const calls = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const msg = JSON.parse(body);
      calls.push({
        authorization: req.headers.authorization,
        clientId: req.headers["x-orbita-client-id"],
        accept: req.headers.accept,
        msg,
      });
      const name = msg?.params?.name;
      if (name === "executor_get" && options.executorGetStatus === 500) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "server error" }));
        return;
      }
      let text = "{}";
      if (name === "memory_put") {
        text = JSON.stringify({ key: msg.params.arguments.key, updated: true });
      } else if (name === "executor_get") {
        const payload = options.onExecutorGet
          ? options.onExecutorGet(msg.params.arguments)
          : { executor: { id: "wsl-home-runner" }, history: [] };
        text = JSON.stringify(payload);
      } else if (name === "ticket_list") {
        const listed = onList
          ? onList(msg.params.arguments)
          : { tickets: [], next_cursor: null };
        text = JSON.stringify(listed);
      } else if (name === "ticket_claim" || name === "ticket_block" || name === "ticket_extend") {
        text = JSON.stringify({ ok: true });
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { content: [{ type: "text", text }] },
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        calls,
        url: `http://127.0.0.1:${address.port}/v1/mcp`,
      });
    });
  });
}

function runTick(env, args = [], command = process.execPath, commandArgs) {
  const argv = commandArgs ?? [runner, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, {
      env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function heartbeatCall(calls) {
  return calls.find((call) => call.msg?.params?.name === "memory_put");
}

function baseEnv(home, extra = {}) {
  const env = { ...process.env, ...extra, HOME: home };
  delete env.ORBITA_API_KEY;
  delete env.ORBITA_CLIENT_ID;
  delete env.ORBITA_MCP_URL;
  delete env.ORBITA_RUNNER_ENV;
  delete env.ORBITA_RUNNER_HOME;
  return env;
}

test("no tickets exits 0, writes a Bearer heartbeat, and does not print the key", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "orbita-runner-"));
  const fake = await listen();
  try {
    const result = await runTick({
      ...baseEnv(home),
      ORBITA_API_KEY: KEY,
      ORBITA_CLIENT_ID: "personal-jacky",
      ORBITA_MCP_URL: fake.url,
      ORBITA_RUNNER_HOME: home,
      ORBITA_RUNNER_ENV: path.join(home, "missing-env"),
    });
    const combined = result.stdout + result.stderr;
    assert.equal(result.code, 0, combined);
    assert.equal(combined.includes(KEY), false);
    assert.match(result.stdout, /heartbeat ok/);
    assert.match(result.stdout, /no tickets/);

    const heartbeat = heartbeatCall(fake.calls);
    assert.ok(heartbeat, "memory_put was not called");
    assert.equal(heartbeat.authorization, `Bearer ${KEY}`);
    assert.equal(heartbeat.clientId, "personal-jacky");
    assert.match(heartbeat.accept, /application\/json/);
    assert.match(heartbeat.accept, /text\/event-stream/);
    assert.equal(heartbeat.msg.method, "tools/call");
    assert.equal(heartbeat.msg.params.arguments.key, "runner/wsl-home/heartbeat");
    const content = JSON.parse(heartbeat.msg.params.arguments.content);
    assert.equal(content.runner_version, "0.1.1");
    assert.equal(typeof content.hostname, "string");
    assert.ok(content.hostname.length > 0);
    assert.equal(typeof content.codex_version, "string");
    assert.ok(content.codex_version.length > 0);
    assert.ok(content.engines && typeof content.engines === "object");
    for (const name of ["codex", "antigravity"]) {
      const value = content.engines[name];
      assert.ok(value === null || (typeof value === "string" && value.length > 0), name);
      if (typeof value === "string") assert.equal(value.includes(KEY), false);
    }
    if (content.engines.codex === null) assert.equal(content.codex_version, "unavailable");
    else assert.equal(content.codex_version, content.engines.codex);
    assert.equal(content.last_result, null);
    assert.match(content.at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(content.at.includes(KEY), false);

    const lists = fake.calls.filter((call) => call.msg?.params?.name === "ticket_list");
    const beatIndex = fake.calls.findIndex((call) => call.msg?.params?.name === "memory_put");
    assert.ok(lists.length > 0);
    assert.ok(fake.calls.indexOf(lists[0]) > beatIndex);
    assert.deepEqual(
      lists.map((call) => call.msg.params.arguments.status),
      ["in_review", "in_progress", "claimed", "approved"],
    );
    for (const call of lists) {
      assert.equal(call.msg.params.arguments.owner, "wsl-home-runner");
      assert.equal(call.authorization, `Bearer ${KEY}`);
      assert.equal(call.msg.params.arguments.cursor, undefined);
    }
  } finally {
    await new Promise((resolve) => fake.server.close(resolve));
    await rm(home, { recursive: true, force: true });
  }
});

test("heartbeat-only sends the stored last_result and does not list tickets or print the key", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "orbita-runner-"));
  await writeFile(
    path.join(home, "state.json"),
    `${JSON.stringify({ last_result: "no_tickets" })}\n`,
  );
  const fake = await listen();
  try {
    const result = await runTick(
      {
        ...baseEnv(home),
        ORBITA_API_KEY: KEY,
        ORBITA_CLIENT_ID: "personal-jacky",
        ORBITA_MCP_URL: fake.url,
        ORBITA_RUNNER_HOME: home,
        ORBITA_RUNNER_ENV: path.join(home, "missing-env"),
      },
      ["--heartbeat-only"],
    );
    const combined = result.stdout + result.stderr;
    assert.equal(result.code, 0, combined);
    assert.equal(combined.includes(KEY), false);
    assert.match(result.stdout, /heartbeat ok/);
    assert.equal(combined.includes("no tickets"), false);
    assert.equal(fake.calls.length, 1);
    const heartbeat = heartbeatCall(fake.calls);
    assert.equal(heartbeat.authorization, `Bearer ${KEY}`);
    const content = JSON.parse(heartbeat.msg.params.arguments.content);
    assert.equal(content.last_result, "no_tickets");
    assert.equal(JSON.stringify(fake.calls).includes("ticket_list"), false);
  } finally {
    await new Promise((resolve) => fake.server.close(resolve));
    await rm(home, { recursive: true, force: true });
  }
});

test("shell wrapper refuses a readable env file and does not print the key", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "orbita-runner-"));
  const envFile = path.join(home, "env");
  await mkdir(path.dirname(envFile), { recursive: true });
  await writeFile(envFile, `ORBITA_API_KEY=${KEY}\nORBITA_CLIENT_ID=personal-jacky\n`);
  await chmod(envFile, 0o644);
  try {
    const result = await runTick(
      { ...baseEnv(home), ORBITA_RUNNER_ENV: envFile },
      [],
      "bash",
      [runnerShell],
    );
    const combined = result.stdout + result.stderr;
    assert.notEqual(result.code, 0);
    assert.equal(combined.includes(KEY), false);
    assert.match(result.stderr, /chmod 600/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a page of finished tickets does not hide a later approved task", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "orbita-runner-"));
  const taskId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const fake = await listen((args) => {
    if (args.cursor === "page-2") {
      return {
        tickets: [
          {
            id: taskId,
            kind: "task",
            status: "approved",
            owner: "wsl-home-runner",
            title: "new work",
          },
        ],
        next_cursor: null,
      };
    }
    const tickets = Array.from({ length: 50 }, (_, index) => ({
      id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, "0")}`,
      kind: "task",
      status: "done",
      owner: "wsl-home-runner",
      title: "old",
    }));
    return { tickets, next_cursor: "page-2" };
  });
  try {
    const result = await runTick({
      ...baseEnv(home),
      ORBITA_API_KEY: KEY,
      ORBITA_CLIENT_ID: "personal-jacky",
      ORBITA_MCP_URL: fake.url,
      ORBITA_RUNNER_HOME: home,
      ORBITA_RUNNER_ENV: path.join(home, "missing-env"),
    });
    const combined = result.stdout + result.stderr;
    assert.equal(result.code, 0, combined);
    assert.equal(combined.includes(KEY), false);
    assert.equal(combined.includes("no tickets"), false);
    const cursors = fake.calls
      .filter((call) => call.msg?.params?.name === "ticket_list")
      .map((call) => call.msg.params.arguments.cursor);
    assert.ok(cursors.includes("page-2"));
    const claim = fake.calls.find((call) => call.msg?.params?.name === "ticket_claim");
    assert.equal(claim.msg.params.arguments.ticket_id, taskId);
    assert.ok(fake.calls.some((call) => call.msg?.params?.name === "ticket_block"));
  } finally {
    await new Promise((resolve) => fake.server.close(resolve));
    await rm(home, { recursive: true, force: true });
  }
});

test("ticket engine overrides the env default and selects the CLI invocation", () => {
  assert.equal(selectEngine({}, {}), "codex");
  assert.equal(
    selectEngine({ data: { engine: "  " } }, { ORBITA_RUNNER_ENGINE: "antigravity" }),
    "antigravity",
  );
  assert.equal(selectEngine({}, { ORBITA_RUNNER_ENGINE: "antigravity" }), "antigravity");
  assert.equal(
    selectEngine({ data: { engine: "codex" } }, { ORBITA_RUNNER_ENGINE: "antigravity" }),
    "codex",
  );
  assert.equal(
    selectEngine({ data: { engine: "Antigravity" } }, { ORBITA_RUNNER_ENGINE: "codex" }),
    "antigravity",
  );
  assert.equal(
    selectEngine({ engine: "antigravity" }, { ORBITA_RUNNER_ENGINE: "codex" }),
    "antigravity",
  );
  assert.equal(
    selectEngine({ data: { engine: "codex" }, engine: "antigravity" }, {}),
    "codex",
  );
  assert.throws(() => selectEngine({ data: { engine: "gpt" } }, {}), /codex or antigravity/);
  assert.throws(
    () => selectEngine({}, { ORBITA_RUNNER_ENGINE: "gemini" }),
    /codex or antigravity/,
  );

  const tree = "/tmp/orbita-runner-tree";
  const prompt = "do the work";
  const agy = engineInvocation("antigravity", tree, prompt);
  assert.ok(agy.cmd === "agy" || agy.cmd.endsWith(`${path.sep}agy`));
  assert.deepEqual(agy.args, ["-p", prompt]);
  assert.equal(agy.cwd, tree);
  const codex = engineInvocation("codex", tree, prompt);
  assert.equal(codex.cmd, "codex");
  assert.deepEqual(codex.args, [
    "exec",
    "--full-auto",
    "--skip-git-repo-check",
    "--cd",
    tree,
    prompt,
  ]);
  assert.equal(codex.cwd, tree);
});

test("an unknown ticket engine is blocked before claim and does not print the key", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "orbita-runner-"));
  const taskId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const fake = await listen(() => ({
    tickets: [
      {
        id: taskId,
        kind: "task",
        status: "approved",
        owner: "wsl-home-runner",
        title: "wrong engine",
        data: { engine: "gpt", repo: "jackyckma/orbita" },
      },
    ],
    next_cursor: null,
  }));
  try {
    const result = await runTick({
      ...baseEnv(home),
      ORBITA_API_KEY: KEY,
      ORBITA_CLIENT_ID: "personal-jacky",
      ORBITA_MCP_URL: fake.url,
      ORBITA_RUNNER_HOME: home,
      ORBITA_RUNNER_ENV: path.join(home, "missing-env"),
      ORBITA_RUNNER_ENGINE: "codex",
    });
    const combined = result.stdout + result.stderr;
    assert.equal(result.code, 0, combined);
    assert.equal(combined.includes(KEY), false);
    assert.match(result.stderr, /engine must be codex or antigravity/);
    assert.equal(
      fake.calls.some((call) => call.msg?.params?.name === "ticket_claim"),
      false,
    );
    const block = fake.calls.find((call) => call.msg?.params?.name === "ticket_block");
    assert.equal(block.msg.params.arguments.ticket_id, taskId);
    assert.match(block.msg.params.arguments.blocked_on, /engine must be codex or antigravity/);
    assert.equal(String(block.msg.params.arguments.blocked_on).includes(KEY), false);
    assert.equal(String(block.msg.params.arguments.reason).includes(KEY), false);
    assert.equal(String(block.msg.params.arguments.comment).includes(KEY), false);
  } finally {
    await new Promise((resolve) => fake.server.close(resolve));
    await rm(home, { recursive: true, force: true });
  }
});

test("symlink entry resolves the real script directory", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "orbita-runner-"));
  const bin = path.join(home, "bin");
  const link = path.join(bin, "orbita-runner");
  const envFile = path.join(home, "env");
  const fake = await listen();
  await mkdir(bin);
  await symlink(runnerShell, link);
  await writeFile(
    envFile,
    `ORBITA_API_KEY=${KEY}\nORBITA_CLIENT_ID=personal-jacky\nORBITA_MCP_URL=${fake.url}\nORBITA_RUNNER_HOME=${path.join(home, "run")}\n`,
  );
  await chmod(envFile, 0o600);
  try {
    const result = await runTick(
      { ...baseEnv(home), ORBITA_RUNNER_ENV: envFile },
      [],
      "bash",
      [link, "--heartbeat-only"],
    );
    const combined = result.stdout + result.stderr;
    assert.equal(result.code, 0, combined);
    assert.equal(combined.includes(KEY), false);
    assert.match(result.stdout, /heartbeat ok/);
    assert.equal(fake.calls.some((call) => call.msg?.params?.name === "ticket_list"), false);
  } finally {
    await new Promise((resolve) => fake.server.close(resolve));
    await rm(home, { recursive: true, force: true });
  }
});

function git(cwd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`git ${args.join(" ")} exit ${code}: ${stderr}`));
    });
  });
}

test("quotaBlocksClaim matches fresh short and rejects stale or invalid estimates", () => {
  const now = Date.parse("2026-06-01T12:00:00.000Z");
  const fresh = {
    quota_remaining: 0,
    quota_estimated_at: "2026-06-01T11:00:00.000Z",
    quota_resets_at: "2026-06-02T00:00:00.000Z",
  };
  assert.equal(quotaBlocksClaim(fresh, now), true);

  assert.equal(quotaBlocksClaim({ ...fresh, quota_remaining: undefined }, now), false);
  const old = {
    ...fresh,
    quota_estimated_at: "2026-05-30T11:00:00.000Z",
  };
  assert.equal(quotaBlocksClaim(old, now), false);
  const pastReset = {
    ...fresh,
    quota_resets_at: "2026-06-01T11:00:00.000Z",
  };
  assert.equal(quotaBlocksClaim(pastReset, now), false);
  assert.equal(quotaBlocksClaim({ ...fresh, quota_remaining: 1 }, now), false);
  assert.equal(
    quotaBlocksClaim({ ...fresh, quota_estimated_at: "not-a-date" }, now),
    false,
  );
});

test("fresh quota 0 defers claim after heartbeat without listing tickets", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "orbita-runner-"));
  const nowMs = Date.now();
  const fake = await listen(null, {
    onExecutorGet: () => ({
      executor: {
        id: "wsl-home-runner",
        quota_remaining: 0,
        quota_estimated_at: new Date(nowMs - 60 * 60 * 1000).toISOString(),
        quota_resets_at: new Date(nowMs + 24 * 60 * 60 * 1000).toISOString(),
      },
      history: [],
    }),
  });
  try {
    const result = await runTick({
      ...baseEnv(home),
      ORBITA_API_KEY: KEY,
      ORBITA_CLIENT_ID: "personal-jacky",
      ORBITA_MCP_URL: fake.url,
      ORBITA_RUNNER_HOME: home,
      ORBITA_RUNNER_ENV: path.join(home, "missing-env"),
    });
    const combined = result.stdout + result.stderr;
    assert.equal(result.code, 0, combined);
    assert.equal(combined.includes(KEY), false);
    assert.match(result.stdout, /heartbeat ok/);
    assert.match(result.stdout, /quota deferred/);
    assert.equal(
      fake.calls.some((call) => call.msg?.params?.name === "ticket_list"),
      false,
    );
    assert.equal(
      fake.calls.some((call) => call.msg?.params?.name === "ticket_claim"),
      false,
    );
    const state = JSON.parse(await readFile(path.join(home, "state.json"), "utf8"));
    assert.equal(state.last_result, "quota_deferred");
    assert.ok(fake.calls.some((call) => call.msg?.params?.name === "executor_get"));
  } finally {
    await new Promise((resolve) => fake.server.close(resolve));
    await rm(home, { recursive: true, force: true });
  }
});

test("executor_get HTTP 500 still lists tickets", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "orbita-runner-"));
  const fake = await listen(null, { executorGetStatus: 500 });
  try {
    const result = await runTick({
      ...baseEnv(home),
      ORBITA_API_KEY: KEY,
      ORBITA_CLIENT_ID: "personal-jacky",
      ORBITA_MCP_URL: fake.url,
      ORBITA_RUNNER_HOME: home,
      ORBITA_RUNNER_ENV: path.join(home, "missing-env"),
    });
    const combined = result.stdout + result.stderr;
    assert.equal(result.code, 0, combined);
    assert.equal(combined.includes(KEY), false);
    assert.match(result.stdout, /no tickets/);
    assert.ok(fake.calls.some((call) => call.msg?.params?.name === "ticket_list"));
  } finally {
    await new Promise((resolve) => fake.server.close(resolve));
    await rm(home, { recursive: true, force: true });
  }
});

test("resume keeps unpushed commits and uncommitted files", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "orbita-runner-work-"));
  const source = path.join(home, "src");
  const previousHome = process.env.ORBITA_RUNNER_HOME;
  process.env.ORBITA_RUNNER_HOME = home;
  const ticketId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  try {
    await mkdir(source);
    await git(source, ["init", "-b", "main"]);
    await git(source, ["config", "user.email", "runner-test@example.com"]);
    await git(source, ["config", "user.name", "runner test"]);
    await writeFile(path.join(source, "README"), "base\n");
    await git(source, ["add", "README"]);
    await git(source, ["commit", "-m", "base"]);
    const first = await prepareWorktree(
      { slug: "example/demo", url: source, base: "main" },
      ticketId,
    );
    await writeFile(path.join(first.tree, "committed.txt"), "keep\n");
    await git(first.tree, ["add", "committed.txt"]);
    await git(first.tree, ["-c", "user.email=runner-test@example.com", "-c", "user.name=runner test", "commit", "-m", "local"]);
    await writeFile(path.join(first.tree, "dirty.txt"), "dirty\n");
    const second = await prepareWorktree(
      { slug: "example/demo", url: source, base: "main" },
      ticketId,
    );
    assert.equal(second.tree, first.tree);
    assert.equal(await readFile(path.join(second.tree, "committed.txt"), "utf8"), "keep\n");
    assert.equal(await readFile(path.join(second.tree, "dirty.txt"), "utf8"), "dirty\n");
  } finally {
    if (previousHome === undefined) delete process.env.ORBITA_RUNNER_HOME;
    else process.env.ORBITA_RUNNER_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
