import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createTimingSequencer } from "../../apps/desktop/src/test/vitest/timingSequencer.ts";
import {
	buildDesktopReverseImportGraph,
	buildExplicitDesktopVitestArgs,
	checkDesktopRunIncludes,
	checkFullDesktopShardIncludes,
	DESKTOP_VITEST_GIT_SMOKE_INCLUDE,
	desktopVitestProjectName,
	discoverFullDesktopUnitTestRelPaths,
	extractImportSpecifiers,
	getDesktopWorkspace,
	isDesktopUnitTestPath,
	isSafeDesktopScopedSourceFile,
	planScopedDesktopUnitFiles,
	planTargetedDesktopUnitFiles,
	selectDesktopShardFiles,
} from "../ci-desktop-related.mjs";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

const SYNTHETIC_DESKTOP_WORKSPACE = {
	name: "desktop",
	cwd: "apps/desktop",
	status: "required",
	tiers: {
		unit: {
			status: "required",
			command: {
				type: "packageBin",
				bin: "vitest",
				args: ["run", "--pool=forks", "--maxWorkers=4", "--shard=2/8"],
			},
			exclude: [
				"**/*.git-integration.test.ts",
				"**/*.integration.test.ts",
				"**/*.e2e.test.ts",
				"src/main/localDb/**",
				"src/renderer/__tests__/toastZIndex.test.ts",
			],
		},
	},
};

function createVirtualRepo(fileContents) {
	const allFiles = Object.keys(fileContents).sort();
	const readFile = (absPath) => {
		const normalized = absPath.replace(/\\/g, "/");
		for (const rel of allFiles) {
			if (normalized.endsWith(`/${rel}`) || normalized === rel) {
				return fileContents[rel];
			}
		}
		throw new Error(`Unexpected read: ${absPath}`);
	};
	return { allFiles, readFile };
}

test("extractImportSpecifiers captures static, dynamic, alias, vi.mock, URL, and import.meta.glob edges", () => {
	const source = `
		import { a } from './alpha.js';
		export { b } from '../beta?raw';
		import '@/styles/sideEffect';
		const c = await import('./gamma');
		const d = require('../delta');
		vi.mock('@cindy/ext-apps', () => ({}));
		const e = await vi.importActual<typeof import('./epsilon')>('./epsilon');
		const workerUrl = new URL('./worker.mjs', import.meta.url);
		const mods = import.meta.glob<unknown>('./sections/**/*.settings-search.ts', { eager: true });
		const arr = import.meta.glob(['./one/*.ts', '!./one/ignore.ts']);
	`;
	const { specifiers, globs } = extractImportSpecifiers(source);
	assert.deepEqual(
		new Set(specifiers),
		new Set([
			"./alpha.js",
			"../beta",
			"@/styles/sideEffect",
			"./gamma",
			"../delta",
			"@cindy/ext-apps",
			"./epsilon",
			"./worker.mjs",
		]),
	);
	assert.deepEqual(
		new Set(globs),
		new Set(["./sections/**/*.settings-search.ts", "./one/*.ts"]),
	);
});

test("planScopedDesktopUnitFiles resolves transitive reverse imports, aliases, globs, and baseline sourceReads", () => {
	const repo = createVirtualRepo({
		"apps/desktop/src/renderer/lib/leaf.ts": "export const leaf = 1;",
		"apps/desktop/src/renderer/lib/mid.ts": "import { leaf } from './leaf.js'; export const mid = leaf;",
		"apps/desktop/src/renderer/components/Card.tsx": "import { mid } from '@/lib/mid'; export const Card = () => mid;",
		"apps/desktop/src/renderer/components/__tests__/Card.test.tsx": "import { Card } from '../Card'; export { Card };",
		"apps/desktop/src/renderer/lib/unrelated.ts": "export const other = 2;",
		"apps/desktop/src/renderer/lib/__tests__/unrelated.test.ts": "import { other } from '../unrelated'; export { other };",
		"apps/desktop/src/renderer/components/settings/foo.settings-search.ts": "export default {};",
		"apps/desktop/src/renderer/components/settings/catalog.ts": "export const m = import.meta.glob('./**/*.settings-search.ts');",
		"apps/desktop/src/renderer/components/settings/__tests__/catalog.test.ts": "import { m } from '../catalog'; export { m };",
		"apps/desktop/src/main/__tests__/legacySourceReader.test.ts": "// baseline sourceRead test",
	});

	const plan = planScopedDesktopUnitFiles({
		root: "/virtual",
		changedFiles: ["apps/desktop/src/renderer/lib/leaf.ts"],
		desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
		allFiles: repo.allFiles,
		readFile: repo.readFile,
		shardCount: 4,
		timings: new Map([
			["src/renderer/components/__tests__/Card.test.tsx", 500],
			["src/main/__tests__/legacySourceReader.test.ts", 200],
		]),
		baselineSourceReadTests: [
			"apps/desktop/src/main/__tests__/legacySourceReader.test.ts",
		],
	});

	assert.equal(plan.mode, "scoped");
	assert.deepEqual(plan.selectedFiles, [
		"apps/desktop/src/main/__tests__/legacySourceReader.test.ts",
		"apps/desktop/src/renderer/components/__tests__/Card.test.tsx",
	]);
	assert.equal(plan.shardBins.length, 4);
	assert.deepEqual(plan.shardBins.flat().sort(), plan.selectedFiles);

	const globPlan = planScopedDesktopUnitFiles({
		root: "/virtual",
		changedFiles: ["apps/desktop/src/renderer/components/settings/foo.settings-search.ts"],
		desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
		allFiles: repo.allFiles,
		readFile: repo.readFile,
		shardCount: 2,
		timings: new Map(),
		baselineSourceReadTests: [],
	});
	assert.equal(globPlan.mode, "scoped");
	assert.deepEqual(globPlan.selectedFiles, [
		"apps/desktop/src/renderer/components/settings/__tests__/catalog.test.ts",
	]);
});

test("planScopedDesktopUnitFiles falls back to full on unsafe paths, deleted files, test harness edges, and limits", () => {
	const repo = createVirtualRepo({
		"apps/desktop/src/renderer/lib/helper.ts": "export const x = 1;",
		"apps/desktop/src/test/vitest/setup.ts": "import '../../renderer/lib/helper';",
		"apps/desktop/src/renderer/lib/leaf.ts": "export const y = 2;",
		"apps/desktop/src/renderer/lib/__tests__/leaf.test.ts": "import { y } from '../leaf'; export { y };",
		"apps/desktop/src/renderer/lib/__tests__/leaf2.test.ts": "import { y } from '../leaf'; export { y };",
		"apps/desktop/src/renderer/styles/app.css": "body {}",
	});

	const testHarness = planScopedDesktopUnitFiles({
		root: "/virtual",
		changedFiles: ["apps/desktop/src/renderer/lib/helper.ts"],
		desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
		allFiles: repo.allFiles,
		readFile: repo.readFile,
		shardCount: 2,
		baselineSourceReadTests: [],
	});
	assert.equal(testHarness.mode, "full");
	assert.match(testHarness.reason, /shared test harness/);

	const deleted = planScopedDesktopUnitFiles({
		root: "/virtual",
		changedFiles: ["apps/desktop/src/renderer/lib/removed.ts"],
		desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
		allFiles: repo.allFiles,
		readFile: repo.readFile,
		shardCount: 2,
		baselineSourceReadTests: [],
	});
	assert.equal(deleted.mode, "full");
	assert.match(deleted.reason, /deleted or missing/);

	const css = planScopedDesktopUnitFiles({
		root: "/virtual",
		changedFiles: ["apps/desktop/src/renderer/styles/app.css"],
		desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
		allFiles: repo.allFiles,
		readFile: repo.readFile,
		shardCount: 2,
		baselineSourceReadTests: [],
	});
	assert.equal(css.mode, "full");

	const unreadableBaseline = planScopedDesktopUnitFiles({
		root: "/virtual",
		changedFiles: ["apps/desktop/src/renderer/lib/leaf.ts"],
		desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
		allFiles: repo.allFiles,
		readFile: repo.readFile,
		shardCount: 2,
		baselineSourceReadTests: null,
	});
	assert.equal(unreadableBaseline.mode, "full");
	assert.match(unreadableBaseline.reason, /baseline unreadable/);

	const tooManyTests = planScopedDesktopUnitFiles({
		root: "/virtual",
		changedFiles: ["apps/desktop/src/renderer/lib/leaf.ts"],
		desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
		allFiles: repo.allFiles,
		readFile: repo.readFile,
		shardCount: 2,
		baselineSourceReadTests: [],
		maxScopedTests: 1,
	});
	assert.equal(tooManyTests.mode, "full");
	assert.match(tooManyTests.reason, /exceeds scoped limit/);

	const cmdBudget = planScopedDesktopUnitFiles({
		root: "/virtual",
		changedFiles: ["apps/desktop/src/renderer/lib/leaf.ts"],
		desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
		allFiles: repo.allFiles,
		readFile: repo.readFile,
		shardCount: 2,
		baselineSourceReadTests: [],
		maxShardCmdChars: 500,
	});
	assert.equal(cmdBudget.mode, "full");
	assert.match(cmdBudget.reason, /command length/);

	for (const unsafe of [
		"apps/desktop/src/main/index.ts",
		"apps/desktop/src/renderer/index.tsx",
		"apps/desktop/src/renderer/main.tsx",
		"apps/desktop/src/renderer/App.tsx",
		"apps/desktop/src/main/localDb/schema.ts",
		"apps/desktop/src/preload/preload.ts",
		"apps/desktop/src/shared/ipc-errors.ts",
		"apps/desktop/src/test/vitest/electron-stub.ts",
		"apps/desktop/src/renderer/i18n/locales/en/common.json",
		"apps/desktop/src/renderer/vite-env.d.ts",
	]) {
		assert.equal(isSafeDesktopScopedSourceFile(unsafe), false, unsafe);
	}
	assert.equal(isSafeDesktopScopedSourceFile("apps/desktop/src/renderer/lib/imageRef.ts"), true);
	assert.equal(isSafeDesktopScopedSourceFile("apps/desktop/src/main/usage/usageHistory.ts"), true);
});

test("planTargetedDesktopUnitFiles runs changed unit tests plus importers and rejects excluded tiers", () => {
	const repo = createVirtualRepo({
		"apps/desktop/src/main/__tests__/a.test.ts": "export const helper = 1;",
		"apps/desktop/src/main/__tests__/b.test.ts": "import { helper } from './a.test'; export { helper };",
		"apps/desktop/src/main/localDb/__tests__/db.test.ts": "export {};",
		"apps/desktop/src/renderer/__tests__/toastZIndex.test.ts": "export {};",
	});

	const targeted = planTargetedDesktopUnitFiles({
		root: "/virtual",
		changedFiles: ["apps/desktop/src/main/__tests__/a.test.ts"],
		desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
		allFiles: repo.allFiles,
		readFile: repo.readFile,
	});
	assert.equal(targeted.mode, "targeted");
	assert.deepEqual(targeted.selectedFiles, [
		"apps/desktop/src/main/__tests__/a.test.ts",
		"apps/desktop/src/main/__tests__/b.test.ts",
	]);

	for (const excluded of [
		"apps/desktop/src/main/localDb/__tests__/db.test.ts",
		"apps/desktop/src/renderer/__tests__/toastZIndex.test.ts",
	]) {
		assert.equal(isDesktopUnitTestPath(excluded, SYNTHETIC_DESKTOP_WORKSPACE), false, excluded);
		const fallback = planTargetedDesktopUnitFiles({
			root: "/virtual",
			changedFiles: [excluded],
			desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
			allFiles: repo.allFiles,
			readFile: repo.readFile,
		});
		assert.equal(fallback.mode, "full", excluded);
	}
});

test("selectDesktopShardFiles partitions deterministically by timings and buildExplicitDesktopVitestArgs strips --shard", () => {
	const files = [
		"apps/desktop/src/main/__tests__/slow.test.ts",
		"apps/desktop/src/main/__tests__/med1.test.ts",
		"apps/desktop/src/main/__tests__/med2.test.ts",
		"apps/desktop/src/main/__tests__/fast.test.ts",
	];
	const timings = new Map([
		["src/main/__tests__/slow.test.ts", 5000],
		["src/main/__tests__/med1.test.ts", 2500],
		["src/main/__tests__/med2.test.ts", 2400],
		["src/main/__tests__/fast.test.ts", 300],
	]);
	const binsA = selectDesktopShardFiles(files, 2, timings);
	const binsB = selectDesktopShardFiles([...files].reverse(), 2, timings);
	assert.deepEqual(binsA, binsB);
	assert.deepEqual(binsA.flat().sort(), [...files].sort());
	assert.deepEqual(binsA[0], ["apps/desktop/src/main/__tests__/slow.test.ts"]);

	const args = buildExplicitDesktopVitestArgs({
		root: "/virtual",
		desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
		selectedFiles: ["apps/desktop/src/main/__tests__/slow.test.ts"],
		env: { CI: "true" },
	});
	assert.ok(args.includes("--pool=forks"));
	assert.ok(args.includes("--maxWorkers=4"));
	assert.ok(args.includes("--retry=3"));
	assert.ok(args.includes("src/main/__tests__/slow.test.ts"));
	assert.ok(args.includes("--exclude"));
	assert.equal(args.some((arg) => arg.startsWith("--shard=")), false);
});

test("buildDesktopReverseImportGraph maps @cindy/ext-apps alias cleanly", () => {
	const repo = createVirtualRepo({
		"apps/desktop/src/main/mcp-apps/viewStateSdk.js": "export const sdk = 1;",
		"apps/desktop/src/main/mcp-apps/__tests__/hook.test.ts": "import { sdk } from '@cindy/ext-apps'; export { sdk };",
	});
	const graph = buildDesktopReverseImportGraph({
		root: "/virtual",
		files: repo.allFiles,
		readFile: repo.readFile,
	});
	assert.deepEqual(
		[...(graph.get("apps/desktop/src/main/mcp-apps/viewStateSdk.js") ?? [])],
		["apps/desktop/src/main/mcp-apps/__tests__/hook.test.ts"],
	);
});

test("checkFullDesktopShardIncludes matches real TimingSequencer across real fileTimings.json and tied weights", async () => {
	assert.deepEqual(
		[...DESKTOP_VITEST_GIT_SMOKE_INCLUDE],
		["src/main/git-review/__tests__/gitReviewSmoke.test.ts"],
	);
	assert.equal(
		desktopVitestProjectName("src/main/git-review/__tests__/gitReviewSmoke.test.ts"),
		"git-smoke",
	);
	assert.equal(
		desktopVitestProjectName("src/main/__tests__/linuxInstallation.test.ts"),
		"standard",
	);

	const desktopRoot = path.join(ROOT, "apps/desktop");
	const realTimingsPath = path.join(desktopRoot, "src/test/vitest/fileTimings.json");
	const desktopWorkspace = getDesktopWorkspace();
	const vitestBin = path.join(ROOT, "node_modules/vitest/vitest.mjs");
	const vitestExcludeArgs = (desktopWorkspace.tiers?.unit?.exclude ?? []).flatMap(
		(pattern) => ["--exclude", pattern],
	);
	const vitestListOut = execFileSync(
		process.execPath,
		[vitestBin, "list", "--filesOnly", ...vitestExcludeArgs],
		{
			cwd: desktopRoot,
			encoding: "utf8",
			maxBuffer: 20 * 1024 * 1024,
		},
	);
	const vitestEntries = vitestListOut
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			const match = /^\[([^\]]+)\]\s+(.+)$/.exec(line);
			assert.ok(match, `unexpected vitest list line: ${line}`);
			return {
				project: match[1],
				rel: match[2].replace(/\\/g, "/"),
			};
		});
	assert.ok(vitestEntries.length > 0);
	const vitestRelPaths = vitestEntries.map((entry) => entry.rel).sort();
	const discoveredRelPaths = discoverFullDesktopUnitTestRelPaths({ root: ROOT }).sort();
	assert.deepEqual(
		discoveredRelPaths,
		vitestRelPaths,
		"discoverFullDesktopUnitTestRelPaths drifted from real vitest list --filesOnly",
	);
	assert.ok(
		discoveredRelPaths.includes(
			"src/renderer/features/remote-workspace/release/__tests__/PsbPendingReleaseNotice.test.tsx",
		),
	);
	assert.ok(discoveredRelPaths.includes("src/main/__tests__/linuxInstallation.test.ts"));
	assert.ok(discoveredRelPaths.includes("src/main/git-review/__tests__/gitReviewSmoke.test.ts"));
	for (const entry of vitestEntries) {
		assert.equal(
			desktopVitestProjectName(entry.rel),
			entry.project,
			`project mismatch for ${entry.rel}`,
		);
	}

	const allDesktopUnitFiles = discoveredRelPaths.map((rel) => `apps/desktop/${rel}`);
	const realSpecs = vitestEntries.map((entry) => ({
		moduleId: path.join(desktopRoot, ...entry.rel.split("/")),
		project: { name: entry.project },
	}));
	const RealSequencer = createTimingSequencer(realTimingsPath);
	const shardCount = 8;
	let linuxInstallShard = 0;
	let linuxInstallMatches = 0;
	let gitSmokeMatches = 0;
	for (let shardIndex = 1; shardIndex <= shardCount; shardIndex += 1) {
		const sequencer = new RealSequencer({
			config: { root: desktopRoot, shard: { index: shardIndex, count: shardCount } },
		});
		const expectedInShard = new Set(
			(await sequencer.shard(realSpecs)).map((spec) =>
				path.relative(desktopRoot, spec.moduleId).replace(/\\/g, "/"),
			),
		);
		const shardSpec = `${shardIndex}/${shardCount}`;
		for (const target of [
			"src/main/__tests__/linuxInstallation.test.ts",
			"src/main/git-review/__tests__/gitReviewSmoke.test.ts",
			"src/renderer/features/remote-workspace/release/__tests__/PsbPendingReleaseNotice.test.tsx",
			vitestRelPaths[0],
			vitestRelPaths[Math.floor(vitestRelPaths.length / 2)],
			vitestRelPaths[vitestRelPaths.length - 1],
		]) {
			const actual = checkFullDesktopShardIncludes({
				targetRelPath: target,
				shardSpec,
				root: ROOT,
				allFiles: allDesktopUnitFiles,
			});
			assert.equal(
				actual,
				expectedInShard.has(target),
				`shard ${shardSpec} diverged from TimingSequencer for ${target}`,
			);
		}
		if (expectedInShard.has("src/main/__tests__/linuxInstallation.test.ts")) {
			linuxInstallShard = shardIndex;
			linuxInstallMatches += 1;
		}
		if (expectedInShard.has("src/main/git-review/__tests__/gitReviewSmoke.test.ts")) {
			gitSmokeMatches += 1;
		}
	}
	assert.equal(linuxInstallMatches, 1);
	assert.equal(gitSmokeMatches, 1);
	assert.ok(linuxInstallShard >= 1 && linuxInstallShard <= shardCount);
	assert.equal(
		checkFullDesktopShardIncludes({
			targetRelPath: "src/main/__tests__/linuxInstallation.test.ts",
			shardSpec: `${linuxInstallShard}/${shardCount}`,
			root: ROOT,
		}),
		true,
	);
	const otherShard = linuxInstallShard === 1 ? 2 : 1;
	assert.equal(
		checkFullDesktopShardIncludes({
			targetRelPath: "src/main/__tests__/linuxInstallation.test.ts",
			shardSpec: `${otherShard}/${shardCount}`,
			root: ROOT,
		}),
		false,
	);

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cindy-timing-tie-"));
	try {
		const tiedFiles = [
			"apps/desktop/src/main/git-review/__tests__/gitReviewSmoke.test.ts",
			"apps/desktop/src/main/__tests__/alpha.test.ts",
			"apps/desktop/src/main/__tests__/linuxInstallation.test.ts",
			"apps/desktop/src/main/__tests__/zeta.test.ts",
		];
		const tiedRel = tiedFiles.map((file) => file.slice("apps/desktop/".length));
		const tiedTimings = Object.fromEntries(tiedRel.map((rel) => [rel, 1000]));
		const tiedRoot = path.join(tmpDir, "repo");
		const tiedTimingsPath = path.join(tiedRoot, "apps/desktop/src/test/vitest/fileTimings.json");
		fs.mkdirSync(path.dirname(tiedTimingsPath), { recursive: true });
		fs.writeFileSync(tiedTimingsPath, JSON.stringify({ version: 1, files: tiedTimings }));

		const tiedDesktopRoot = path.join(tiedRoot, "apps/desktop");
		const tiedSpecs = tiedRel.map((rel) => ({
			moduleId: path.join(tiedDesktopRoot, ...rel.split("/")),
			project: { name: desktopVitestProjectName(rel) },
		}));
		const TiedSequencer = createTimingSequencer(tiedTimingsPath);
		for (let shardIndex = 1; shardIndex <= 2; shardIndex += 1) {
			const sequencer = new TiedSequencer({
				config: { root: tiedDesktopRoot, shard: { index: shardIndex, count: 2 } },
			});
			const expected = new Set(
				(await sequencer.shard(tiedSpecs)).map((spec) =>
					path.relative(tiedDesktopRoot, spec.moduleId).replace(/\\/g, "/"),
				),
			);
			for (const rel of tiedRel) {
				assert.equal(
					checkFullDesktopShardIncludes({
						targetRelPath: rel,
						shardSpec: `${shardIndex}/2`,
						root: tiedRoot,
						desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
						allFiles: tiedFiles,
					}),
					expected.has(rel),
					`tied-weight shard ${shardIndex}/2 diverged for ${rel}`,
				);
			}
		}

		const missingRoot = path.join(tmpDir, "missing");
		assert.equal(
			checkFullDesktopShardIncludes({
				targetRelPath: "src/main/__tests__/linuxInstallation.test.ts",
				shardSpec: "1/8",
				root: missingRoot,
				desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
				allFiles: tiedFiles,
			}),
			true,
		);

		const brokenRoot = path.join(tmpDir, "broken");
		const brokenTimingsPath = path.join(brokenRoot, "apps/desktop/src/test/vitest/fileTimings.json");
		fs.mkdirSync(path.dirname(brokenTimingsPath), { recursive: true });
		fs.writeFileSync(brokenTimingsPath, "{invalid-json");
		assert.equal(
			checkFullDesktopShardIncludes({
				targetRelPath: "src/main/__tests__/linuxInstallation.test.ts",
				shardSpec: "1/8",
				root: brokenRoot,
				desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
				allFiles: tiedFiles,
			}),
			true,
		);

		for (const badShard of [undefined, "", "bad", "0/8", "9/8"]) {
			assert.equal(
				checkFullDesktopShardIncludes({
					targetRelPath: "src/main/__tests__/linuxInstallation.test.ts",
					shardSpec: badShard,
					root: tiedRoot,
					desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
					allFiles: tiedFiles,
				}),
				true,
				`bad shard ${String(badShard)} must fail closed`,
			);
		}
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("checkDesktopRunIncludes and CLI flags accurately gate targeted, scoped, and full Linux installer tools", () => {
	const repo = createVirtualRepo({
		"apps/desktop/src/main/linuxInstaller.ts": "export const install = 1;",
		"apps/desktop/src/main/__tests__/linuxInstallation.test.ts": "import { install } from '../linuxInstaller'; export { install };",
		"apps/desktop/src/renderer/lib/leaf.ts": "export const leaf = 1;",
		"apps/desktop/src/renderer/lib/__tests__/leaf.test.ts": "import { leaf } from '../leaf'; export { leaf };",
	});

	assert.equal(
		checkDesktopRunIncludes({
			mode: "targeted",
			targetRelPath: "src/main/__tests__/linuxInstallation.test.ts",
			changedFilesJson: JSON.stringify(["apps/desktop/src/renderer/lib/__tests__/leaf.test.ts"]),
			root: "/virtual",
			desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
			allFiles: repo.allFiles,
			readFile: repo.readFile,
		}),
		false,
	);
	assert.equal(
		checkDesktopRunIncludes({
			mode: "targeted",
			targetRelPath: "src/main/__tests__/linuxInstallation.test.ts",
			changedFilesJson: JSON.stringify(["apps/desktop/src/main/__tests__/linuxInstallation.test.ts"]),
			root: "/virtual",
			desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
			allFiles: repo.allFiles,
			readFile: repo.readFile,
		}),
		true,
	);
	assert.equal(
		checkDesktopRunIncludes({
			mode: "scoped",
			targetRelPath: "src/main/__tests__/linuxInstallation.test.ts",
			changedFilesJson: JSON.stringify(["apps/desktop/src/renderer/lib/leaf.ts"]),
			shardSpec: "1/2",
			root: "/virtual",
			desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
			allFiles: repo.allFiles,
			readFile: repo.readFile,
			baselineSourceReadTests: [],
			timings: new Map(),
		}),
		false,
	);
	assert.equal(
		checkDesktopRunIncludes({
			mode: "scoped",
			targetRelPath: "src/main/__tests__/linuxInstallation.test.ts",
			changedFilesJson: "{not-json",
			shardSpec: "1/2",
			root: "/virtual",
			desktopWorkspace: SYNTHETIC_DESKTOP_WORKSPACE,
			allFiles: repo.allFiles,
			readFile: repo.readFile,
		}),
		true,
	);

	const cliScript = path.join(ROOT, "scripts/ci-desktop-related.mjs");
	const relPaths = discoverFullDesktopUnitTestRelPaths({ root: ROOT });
	const allDesktopUnitFiles = relPaths.map((rel) => `apps/desktop/${rel}`);
	let hitShard = 0;
	let missShard = 0;
	for (let shard = 1; shard <= 8; shard += 1) {
		const included = checkFullDesktopShardIncludes({
			targetRelPath: "src/main/__tests__/linuxInstallation.test.ts",
			shardSpec: `${shard}/8`,
			root: ROOT,
			allFiles: allDesktopUnitFiles,
		});
		if (included) hitShard = shard;
		else if (missShard === 0) missShard = shard;
	}
	assert.ok(hitShard >= 1 && missShard >= 1);

	const hitOut = execFileSync(
		process.execPath,
		[cliScript, "--check-full-shard-includes", "src/main/__tests__/linuxInstallation.test.ts"],
		{
			cwd: ROOT,
			env: { ...process.env, XDT_UNIT_TEST_SHARD: `${hitShard}/8` },
			encoding: "utf8",
		},
	).trim();
	assert.equal(hitOut, "true");

	const missOut = execFileSync(
		process.execPath,
		[cliScript, "--check-full-shard-includes", "src/main/__tests__/linuxInstallation.test.ts"],
		{
			cwd: ROOT,
			env: { ...process.env, XDT_UNIT_TEST_SHARD: `${missShard}/8` },
			encoding: "utf8",
		},
	).trim();
	assert.equal(missOut, "false");

	const targetedOut = execFileSync(
		process.execPath,
		[cliScript, "--mode", "targeted", "--check-includes", "src/main/__tests__/linuxInstallation.test.ts"],
		{
			cwd: ROOT,
			env: {
				...process.env,
				XDT_CI_DESKTOP_FILES_JSON: JSON.stringify(["apps/desktop/src/main/__tests__/agentToolPath.test.ts"]),
			},
			encoding: "utf8",
		},
	).trim();
	assert.equal(targetedOut, "false");
});
