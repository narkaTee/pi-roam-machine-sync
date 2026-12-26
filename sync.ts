import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import type { Checkout, SyncResult } from "./contract.ts";

type Result<T> = { ok: true; value: T } | { ok: false; error: { message: string } };
const MAX_BYTES = 256 * 1024 * 1024;
const CHUNK_BYTES = 256 * 1024;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const CONFLICT_LIMIT = 200;

function value<T>(result: Result<T>): T {
	if (!result.ok) throw new Error(result.error.message);
	return result.value;
}

async function git(env: ExecutionEnv, executable: string, ctx: Context, ...args: string[]) {
	let stdout = "";
	let stderr = "";
	let truncated = false;
	const result = await env.exec(
		[
			executable,
			"-c",
			"maintenance.auto=false",
			"-c",
			"gc.auto=0",
			"-c",
			"submodule.recurse=false",
			"-c",
			"merge.autoStash=false",
			"-c",
			"rerere.enabled=false",
			...args,
		],
		{
			cwd: env.cwd,
			timeout: 120_000,
			// Only local Git transport is needed. In particular, a partial clone must not
			// lazily reach a promisor remote while building or integrating a bundle.
			env: {
				GIT_TERMINAL_PROMPT: "0",
				GIT_OPTIONAL_LOCKS: "0",
				GIT_NO_LAZY_FETCH: "1",
				GIT_ALLOW_PROTOCOL: "file",
				LC_ALL: "C",
			},
			onOutput(text, _ctx, { stream }) {
				if (stream === "stderr") stderr = (stderr + text).slice(-4000);
				else if (stdout.length < 1_000_000) {
					stdout += text.slice(0, 1_000_000 - stdout.length);
					if (stdout.length === 1_000_000) truncated = true;
				}
			},
		},
		ctx,
	);
	ctx.abortSignal?.throwIfAborted();
	return { code: value(result).exitCode, stdout, stderr, truncated };
}

function checked(result: Awaited<ReturnType<typeof git>>, operation: string): string {
	if (result.code !== 0) throw new Error(`${operation}: ${result.stderr.trim() || `Git exited with ${result.code}`}`);
	return result.stdout;
}

function pathLine(output: string): string {
	return output.replace(/\r?\n$/, "");
}

/** A strict repository root, or an empty directory (including a clean, unborn checkout). */
export async function status(env: ExecutionEnv, ctx: Context, gitPath = "git"): Promise<Checkout> {
	const root = await git(env, gitPath, ctx, "rev-parse", "--show-toplevel");
	const blank = { kind: "empty", dirty: false, inProgress: false, conflicts: [], moreConflicts: false } as const;
	if (root.code !== 0) {
		const entries = value(await env.listDir(env.cwd, ctx));
		if (!entries.length && root.stderr.includes("not a git repository")) return { ...blank, conflicts: [] };
		throw new Error(`Use a Git checkout root or an existing empty directory. ${root.stderr.trim()}`);
	}
	const canonical = async (path: string) => value(await env.canonicalPath(path, ctx));
	if ((await canonical(pathLine(root.stdout))) !== (await canonical(env.cwd))) {
		throw new Error("Choose the Git checkout root, not a folder inside it.");
	}
	const branchResult = await git(env, gitPath, ctx, "symbolic-ref", "--quiet", "--short", "HEAD");
	const branch = branchResult.code === 0 ? pathLine(branchResult.stdout) : undefined;
	const headResult = await git(env, gitPath, ctx, "rev-parse", "--verify", "HEAD");
	const head = headResult.stdout.trim();
	const changes = checked(
		await git(
			env,
			gitPath,
			ctx,
			"status",
			"--porcelain=v1",
			"-z",
			"--untracked-files=normal",
			"--ignore-submodules=none",
		),
		"Git status",
	);
	if (headResult.code !== 0 && branch && !changes) {
		const entries = value(await env.listDir(env.cwd, ctx));
		if (entries.every(({ name }) => name === ".git")) return { ...blank, branch, conflicts: [] };
	}
	if (headResult.code !== 0 || !OID.test(head)) throw new Error("The checkout has no usable committed HEAD.");
	const unmerged = await git(env, gitPath, ctx, "diff", "--name-only", "--diff-filter=U", "-z", "--");
	const paths = checked(unmerged, "List Git conflicts").split("\0");
	paths.pop(); // NUL terminator (or partial final path if output was bounded).
	const markers = checked(
		await git(
			env,
			gitPath,
			ctx,
			"rev-parse",
			"--path-format=absolute",
			...[
				"MERGE_HEAD",
				"CHERRY_PICK_HEAD",
				"REVERT_HEAD",
				"REBASE_HEAD",
				"rebase-merge",
				"rebase-apply",
				"sequencer",
				"BISECT_START",
			].flatMap((name) => ["--git-path", name]),
		),
		"Locate Git operation state",
	)
		.trimEnd()
		.split(/\r?\n/);
	const inProgress =
		paths.length > 0 ||
		unmerged.truncated ||
		(await Promise.all(markers.map(async (file) => value(await env.exists(file, ctx))))).some(Boolean);
	return {
		kind: "checkout",
		head,
		...(branch === undefined ? {} : { branch }),
		dirty: changes.length > 0,
		inProgress,
		conflicts: paths.slice(0, CONFLICT_LIMIT),
		moreConflicts: unmerged.truncated || paths.length > CONFLICT_LIMIT,
	};
}

function ready(checkout: Checkout, label: string): Checkout {
	if (checkout.inProgress) throw new Error(`${label} has an unfinished Git operation. Resolve or abort it first.`);
	if (checkout.dirty) throw new Error(`${label} has uncommitted or untracked files. Commit or set them aside first.`);
	return checkout;
}

async function temp<T>(env: ExecutionEnv, ctx: Context, run: (dir: string) => Promise<T>): Promise<T> {
	const dir = value(await env.createTempDir("pi-machine-sync-", ctx));
	try {
		return await run(dir);
	} finally {
		await env.remove(dir, { recursive: true, force: true }, BACKGROUND_CONTEXT).catch(() => {});
	}
}

async function relay(
	source: ExecutionEnv,
	from: string,
	dest: ExecutionEnv,
	to: string,
	ctx: Context,
): Promise<number> {
	const reader = value(await source.openBinaryReader(from, { noFollow: true }, ctx));
	try {
		const { size } = value(await reader.info(ctx));
		if (size <= 0 || size > MAX_BYTES)
			throw new Error("The Git bundle is empty or exceeds the 256 MiB transfer limit.");
		value(await dest.writeFile(to, new Uint8Array(), ctx));
		for (let offset = 0; offset < size; ) {
			ctx.abortSignal?.throwIfAborted();
			const length = Math.min(CHUNK_BYTES, size - offset);
			const chunk = value(await reader.read(offset, length, ctx));
			if (chunk.byteLength !== length) throw new Error("The source bundle changed during transfer.");
			value(await dest.appendFile(to, chunk, ctx));
			offset += length;
		}
		return size;
	} finally {
		await reader.close(BACKGROUND_CONTEXT).catch(() => {});
	}
}

export async function sync(
	mode: "push" | "pull",
	source: ExecutionEnv,
	dest: ExecutionEnv,
	ctx: Context,
	paths: { source?: string; destination?: string } = {},
): Promise<SyncResult> {
	const sourceGit = paths.source ?? "git";
	const destGit = paths.destination ?? "git";
	const [from, before] = await Promise.all([status(source, ctx, sourceGit), status(dest, ctx, destGit)]);
	ready(from, "Source");
	ready(before, "Destination");
	const sourceHead = from.head;
	if (!sourceHead) throw new Error("Source must have a committed HEAD.");
	if (!before.head && mode === "pull")
		throw new Error("Pull needs an existing destination checkout. Use push to seed an empty directory.");
	if (before.head && !before.branch) throw new Error("Destination must be on a branch, not a detached HEAD.");
	if (sourceHead === before.head) return { kind: "unchanged", sourceHead, destination: before, bytes: 0 };
	return temp(source, ctx, (sourceDir) =>
		temp(dest, ctx, async (destDir) => {
			const fromPath = value(await source.joinPath([sourceDir, "transfer.bundle"], ctx));
			const toPath = value(await dest.joinPath([destDir, "transfer.bundle"], ctx));
			checked(await git(source, sourceGit, ctx, "bundle", "create", fromPath, "HEAD"), "Create Git bundle");
			const bundled = checked(
				await git(source, sourceGit, ctx, "bundle", "list-heads", fromPath, "HEAD"),
				"Read bundle HEAD",
			);
			if (bundled.trim() !== `${sourceHead} HEAD`)
				throw new Error("Source HEAD changed. Retry to transfer the new commit.");
			const bytes = await relay(source, fromPath, dest, toPath, ctx);
			const recheck = async (branch = before.branch) => {
				const now = ready(await status(dest, ctx, destGit), "Destination");
				if (now.head !== before.head || now.branch !== branch)
					throw new Error("Destination changed during transfer. Retry after reviewing it.");
			};
			await recheck();
			const branch = before.branch ?? "machine-sync";
			if (!before.head && !before.branch) {
				checked(
					await git(
						dest,
						destGit,
						ctx,
						"init",
						`--initial-branch=${branch}`,
						`--object-format=${sourceHead.length === 64 ? "sha256" : "sha1"}`,
					),
					"Initialize destination",
				);
			}
			checked(
				await git(
					dest,
					destGit,
					ctx,
					"fetch",
					"--no-tags",
					"--no-write-fetch-head",
					"--no-recurse-submodules",
					"--refmap=",
					"--",
					toPath,
					"HEAD",
				),
				"Import Git bundle",
			);
			await recheck(branch);
			if (before.head) {
				const base = await git(dest, destGit, ctx, "merge-base", before.head, sourceHead);
				checked(base, "Source and destination must share Git history");
				if (base.stdout.trim() === sourceHead) {
					return { kind: "unchanged", sourceHead, destination: before, bytes };
				}
			}
			const merge = await git(
				dest,
				destGit,
				ctx,
				"merge",
				"--no-edit",
				"--no-autostash",
				"--no-overwrite-ignore",
				mode === "push" ? "--ff-only" : "--ff",
				sourceHead,
			);
			const destination = await status(dest, ctx, destGit);
			if (merge.code && mode === "pull" && destination.inProgress && destination.conflicts.length) {
				return { kind: "conflicted", sourceHead, destination, bytes };
			}
			checked(
				merge,
				mode === "push"
					? "Push must fast-forward the destination; pull its commits before pushing again"
					: "Merge into local checkout",
			);
			return { kind: destination.head === before.head ? "unchanged" : "updated", sourceHead, destination, bytes };
		}),
	);
}
