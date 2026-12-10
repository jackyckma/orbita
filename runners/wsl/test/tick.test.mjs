import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const runnerDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(runnerDir, "orbita-runner.mjs");
const runnerShell = path.join(runnerDir, "orbita-runner.sh");
const KEY = "orb_test_DO_NOT_PRINT_8f3c1a9e";

function listen() {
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
      let text = "{}";
      if (name === "memory_put") {
        text = JSON.stringify({ key: msg.params.arguments.key, updated: true });
      } else if (name === "ticket_list") {
        text = JSON.stringify({ tickets: [], next_cursor: null });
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
    assert.equal(content.runner_version, "0.1.0");
    assert.equal(typeof content.hostname, "string");
    assert.ok(content.hostname.length > 0);
    assert.equal(typeof content.codex_version, "string");
    assert.ok(content.codex_version.length > 0);
    assert.equal(content.last_result, null);
    assert.match(content.at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(content.at.includes(KEY), false);

    const listIndex = fake.calls.findIndex((call) => call.msg?.params?.name === "ticket_list");
    const beatIndex = fake.calls.findIndex((call) => call.msg?.params?.name === "memory_put");
    assert.ok(listIndex > beatIndex);
    assert.equal(fake.calls[listIndex].msg.params.arguments.owner, "wsl-home-runner");
    assert.equal(fake.calls[listIndex].authorization, `Bearer ${KEY}`);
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
