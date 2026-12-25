import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { status, sync } from "../sync.ts";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function author(cwd: string) {
  git(cwd, "config", "user.name", "Test");
  git(cwd, "config", "user.email", "test@example.invalid");
}
async function commit(cwd: string, file: string, contents: string) {
  await writeFile(join(cwd, file), contents);
  git(cwd, "add", "--", file);
  git(cwd, "commit", "-m", `Update ${file}`);
}
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "machine-sync-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const local = join(root, "local checkout"), arm = join(root, "arm checkout"), x86 = join(root, "x86 checkout");
  await Promise.all([local, arm, x86].map((dir) => mkdir(dir)));
  git(local, "init", "-b", "main");
  author(local);
  await commit(local, "build.sh", "base\n");
  return { local, arm, x86, a: new NodeExecutionEnv({ cwd: local }), b: new NodeExecutionEnv({ cwd: arm }), c: new NodeExecutionEnv({ cwd: x86 }) };
}

test("seeds an empty checkout, transfers binary content, and fast-forwards without an origin", async (t) => {
  const { local, arm, a, b } = await fixture(t);
  assert.equal((await status(b, ctx)).kind, "empty");
  const first = await sync("push", a, b, ctx);
  assert.equal(first.kind, "updated");
  assert.equal(first.destination.head, git(local, "rev-parse", "HEAD"));
  assert.equal(git(arm, "remote"), "");
  const payload = randomBytes(800_000);
  await writeFile(join(local, "binary"), payload);
  git(local, "add", "binary");
  git(local, "commit", "-m", "Binary");
  assert.equal((await sync("push", a, b, ctx)).kind, "updated");
  assert.deepEqual(await readFile(join(arm, "binary")), payload);
  assert.equal((await sync("push", a, b, ctx)).kind, "unchanged");
});

test("sequential pulls preserve local commits and leave real conflicts for the agent", async (t) => {
  const { local, arm, x86, a, b, c } = await fixture(t);
  await sync("push", a, b, ctx);
  await sync("push", a, c, ctx);
  author(arm);
  author(x86);
  await commit(arm, "build.sh", "arm fix\n");
  await commit(x86, "build.sh", "x86 fix\n");
  await commit(local, "local.txt", "local work\n");
  assert.equal((await sync("pull", b, a, ctx)).kind, "updated");
  const second = await sync("pull", c, a, ctx);
  assert.equal(second.kind, "conflicted");
  assert.deepEqual(second.destination.conflicts, ["build.sh"]);
  assert.equal(second.destination.inProgress, true);
  await assert.rejects(sync("pull", b, a, ctx), /unfinished Git operation/);
  await writeFile(join(local, "build.sh"), "arm and x86 fixes\n");
  git(local, "add", "build.sh");
  git(local, "-c", "core.editor=true", "merge", "--continue");
  assert.equal((await status(a, ctx)).inProgress, false);
  assert.equal(await readFile(join(local, "local.txt"), "utf8"), "local work\n");
  assert.equal((await sync("pull", c, a, ctx)).kind, "unchanged");
});

test("refuses dirt, divergence on push, and a folder inside another checkout", async (t) => {
  const { local, arm, a, b } = await fixture(t);
  await sync("push", a, b, ctx);
  author(arm);
  await writeFile(join(arm, "untracked"), "keep me");
  await assert.rejects(sync("push", a, b, ctx), /Destination has uncommitted or untracked files/);
  await rm(join(arm, "untracked"));
  await commit(arm, "build.sh", "remote edit\n");
  await commit(local, "build.sh", "local edit\n");
  await assert.rejects(sync("push", a, b, ctx), /Push must fast-forward/);
  assert.equal(await readFile(join(arm, "build.sh"), "utf8"), "remote edit\n");
  const nested = join(local, "nested");
  await mkdir(nested);
  await assert.rejects(status(new NodeExecutionEnv({ cwd: nested }), ctx), /checkout root/);
});

test("does not overwrite an ignored local file on pull", async (t) => {
  const { local, arm, a, b } = await fixture(t);
  await commit(local, ".gitignore", "config.local\n");
  await sync("push", a, b, ctx);
  author(arm);
  await writeFile(join(arm, "config.local"), "new tracked value\n");
  git(arm, "add", "-f", "config.local");
  git(arm, "commit", "-m", "Track config");
  await writeFile(join(local, "config.local"), "private local value\n");
  await assert.rejects(sync("pull", b, a, ctx), /would be overwritten/);
  assert.equal(await readFile(join(local, "config.local"), "utf8"), "private local value\n");
});

test("standard merge abort restores HEAD, and transfer staging is removed after success and failure", async (t) => {
  const { local, arm } = await fixture(t);
  const staging: string[] = [];
  class TrackedEnv extends NodeExecutionEnv {
    override async createTempDir(...args: Parameters<NodeExecutionEnv["createTempDir"]>) {
      const result = await super.createTempDir(...args);
      if (result.ok) staging.push(result.value);
      return result;
    }
  }
  const a = new TrackedEnv({ cwd: local }), b = new TrackedEnv({ cwd: arm });
  await sync("push", a, b, ctx);
  author(arm);
  await commit(arm, "build.sh", "remote\n");
  await commit(local, "build.sh", "local\n");
  const original = git(local, "rev-parse", "HEAD");
  assert.equal((await sync("pull", b, a, ctx)).kind, "conflicted");
  git(local, "merge", "--abort");
  const restored = await status(a, ctx);
  assert.equal(restored.head, original);
  assert.equal(restored.dirty, false);
  assert.equal(restored.inProgress, false);
  await assert.rejects(sync("push", a, b, ctx), /Push must fast-forward/);
  assert.equal(staging.length, 6);
  for (const dir of staging) {
    const exists = await a.exists(dir, ctx);
    assert.deepEqual(exists, { ok: true, value: false });
  }
});

test("uses the executable named for each endpoint instead of falling back to PATH", async (t) => {
  const { local, arm, a, b } = await fixture(t);
  const absentSource = join(local, "source-git-not-installed");
  const absentDestination = join(arm, "destination-git-not-installed");
  await assert.rejects(sync("push", a, b, ctx, { source: absentSource }), /source-git-not-installed/);
  await assert.rejects(sync("push", a, b, ctx, { destination: absentDestination }), /destination-git-not-installed/);
  assert.equal((await status(b, ctx)).kind, "empty");
});
