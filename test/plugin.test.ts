import assert from "node:assert/strict";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { ids, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

test("Pi Roam loads the switched agent tools and refuses a machine not held with Work", async (t) => {
	// Installed Pi Roam's built-in plugin folders must not be below the test plugin root.
	const plugin = await mkdtemp(join(tmpdir(), "pi-machine-sync-plugin-"));
	t.after(() => rm(plugin, { recursive: true, force: true }));
	for (const file of [
		"plugin.json",
		"package.json",
		"tsconfig.json",
		"README.md",
		"plugin.ts",
		"contract.ts",
		"server.ts",
		"worker.ts",
		"web.tsx",
		"sync.ts",
	]) {
		await cp(join(ROOT, file), join(plugin, file));
	}
	await symlink(join(ROOT, "node_modules"), join(plugin, "node_modules"), "junction");
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const local = await server.host.root(
			async (root) => (await root.get(OneThing, { kind: ThisDevice.name })).thing.value,
			ctx,
		);
		assert.ok(local);
		const remote = ids.thing("missing", ThisDevice);
		const harness = await testHarness(server, { plugins: [plugin] }, ctx);
		try {
			const code = `return await tools.narkatee__pi_roam_machine_sync__sync__status(${JSON.stringify({ local: { machine: local, folder: "/tmp" }, remote: { machine: remote, folder: "/tmp" } })});`;
			harness.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("The unavailable machine was refused.")]),
			]);
			assert.equal(
				(await harness.ask("Check sync status.", withAbortSignal(AbortSignal.timeout(12_000), ctx))).status,
				"done",
			);
			assert.match(harness.results()[0]?.text ?? "", /No execution environment.*Work permission/);
			assert.match(harness.sections().get("codemode") ?? "", /narkatee__pi_roam_machine_sync__sync/);
		} finally {
			await harness.close(ctx);
		}
	} finally {
		await server.close(ctx);
	}
});
