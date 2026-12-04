import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function text(path: string): Promise<string> {
	return readFile(join(ROOT, path), "utf8");
}

function markdownSection(document: string, heading: string): string {
	const start = document.indexOf(`${heading}\n`);
	assert.notEqual(start, -1, `missing section: ${heading}`);
	const bodyStart = start + heading.length + 1;
	const next = document.indexOf("\n## ", bodyStart);
	return document.slice(bodyStart, next === -1 ? document.length : next);
}

test("C-CUT-01 default README route installs and launches only the TypeScript product", async () => {
	const readme = await text("README.md");
	const install = markdownSection(readme, "## Install");
	const configure = markdownSection(readme, "## Configure your API");
	const firstTask = markdownSection(readme, "## Run your first task");
	const packageGuide = await text("typescript/README.md");
	for (const guide of [readme, packageGuide]) {
		const instructions = markdownSection(guide, "## Install");
		assert.equal(instructions.match(/```sh\n([^\n]+)/)?.[1], "npm install -g pan-agent");
	}
	const historical = markdownSection(packageGuide, "## License and distribution status");
	assert.ok(historical.includes("npm install -g --ignore-scripts https://github.com/pym96/Pan-agent/releases/download/v0.1.9/pan-agent-0.1.9.tgz"));
	assert.ok(historical.includes("3f6783bd6674e9e57e49dac7d67a183313a6c61d3a9f1117b476019ab5c3aeab"));
	assert.match(markdownSection(packageGuide, "## Install"), /prebuilt/);
	assert.match(install, /pan-agent demo/);
	assert.match(install, /\[watch a recorded session\]\(https:\/\/[^)]+\.mp4\)/);
	assert.match(readme, /\[Package guide\]\(typescript\/README\.md\)/);
	assert.match(readme, /\[MIT license\]\(LICENSE\)/);
	assert.doesNotMatch(readme, /web_fetch|--native-sandbox|docs\/evidence|source candidate|current public release is/i);
	assert.match(configure, /read -r -s DEEPSEEK_API_KEY/);
	assert.match(configure, /export DEEPSEEK_API_KEY/);
	assert.match(configure, /pan-agent configure/);
	assert.match(firstTask, /project directory/);
	assert.match(firstTask, /\npan-agent\n/);
	assert.match(firstTask, /Create hello\.txt/);
	assert.match(firstTask, /:exit/);
	const workspace = markdownSection(packageGuide, "### Submit your first task");
	assert.match(workspace, /--workspace DIR/);
	assert.match(workspace, /--memory-root DIR/);
	assert.match(workspace, /directories must be disjoint/);
	assert.doesNotMatch(`${install}\n${configure}\n${firstTask}`, /python3|PYTHONPATH|pip install|--prefix typescript/i);
	// The original source-only route and exact wording remain SHA-bound in
	// scripts/history-replay; source development remains a supported entry.
	const sourceRoute = markdownSection(packageGuide, "## Run from source (developers)");
	assert.match(sourceRoute, /npm --prefix typescript ci --ignore-scripts/);
	assert.match(sourceRoute, /npm --prefix typescript run agent --/);
	assert.match(sourceRoute, /--kernel native/);
	assert.match(sourceRoute, /--workspace \/absolute\/path\/to\/workspace/);
	assert.match(sourceRoute, /--memory-root \/absolute\/path\/to\/memory/);
	assert.doesNotMatch(sourceRoute, /python3|PYTHONPATH|pip install/i);
});

test("C-CUT-04 and C-CUT-08 classify every retained non-product lane", async () => {
	const designIndex = await text("docs/design/README.md");
	for (const row of [
		"| TypeScript Native working stack | **Product** |",
		"| Python evented TUI/runtime | **reference-only** |",
		"| ReAct mechanism | **experiment/reference** |",
		"| Protocol reliability | **experiment/reference** |",
		"| DeepSeek campaigns | **experiment/reference** |",
		"| Proof packs and evaluators | **experiment/reference** |",
		"| Benchmark machinery | **experiment/reference** |",
	]) {
		assert.ok(designIndex.includes(row), `missing classification row: ${row}`);
	}
	assert.match(designIndex, /Reference-only Python TUI/);
	assert.match(designIndex, /python3 -m workspace_agent_harness\.tui/);

	assert.match(designIndex, /## Authoritative product/);
	assert.match(designIndex, /## Reference-only implementation/);
	assert.match(designIndex, /## Historical experiment and evaluation designs/);
});

test("C-CUT-06 assignment and ADR record architectural supersession", async () => {
	const assignment = await text("docs/agents/current-assignment.md");
	assert.match(
		assignment,
		/## Accepted foundation \| WorkOrder #43 file input and minimal repair/,
	);
	assert.match(assignment, /## Accepted foundation \| WorkOrder #32 Pan Faux Adapter and product Tools/);
	assert.match(
		assignment,
		/## Accepted foundation \| WorkOrder #31 Pan-owned canonical protocol and seams/,
	);
	assert.match(assignment, /## Accepted foundation \| WorkOrder #28 Native Agent Kernel v0/);
	assert.match(assignment, /## Retained prior mission history \| WorkOrder #24 \(accepted and landed\)/);
	assert.match(assignment, /Bash-only ReAct lane is retired as an active mission/);

	const adr = await text(
		"docs/adr/0016-authoritative-typescript-product-path.md",
	);
	assert.match(adr, /workspace and authority/);
	assert.match(adr, /attributable outcomes/);
	assert.match(adr, /canonical tool semantics/);
	assert.match(adr, /Context behavior/);
	assert.match(adr, /events/);
	assert.match(adr, /Python.*reference-only/s);
	assert.match(adr, /historical Evidence.*preserved/s);
});

test("C-CUT-03 and C-CUT-05 conformance artifacts are language-neutral and the TypeScript specification is readable", async () => {
	const manifest = JSON.parse(
		await text("conformance/fixtures/v1/manifest.json"),
	) as { cases: Array<{ file: string }> };
	const artifacts = await Promise.all([
		text("conformance/README.md"),
		...manifest.cases.map((entry) =>
			text(`conformance/fixtures/v1/${entry.file}`),
		),
	]);
	for (const artifact of artifacts) {
		assert.doesNotMatch(artifact, /workspace_agent_harness|\.py\b|python import/i);
	}
	const runner = await text("typescript/test/conformance.test.ts");
	assert.doesNotMatch(runner, /workspace_agent_harness|from .*\.py|import .*\.py/i);
	assert.match(
		await text("docs/design/typescript-pi-general-agent-working-stack.md"),
		/GeneralAgentSession/,
	);
});

test("C-CUT-09 cutover documentation has no broken local links", async () => {
	const referenceRoot = join(ROOT, "workspace_agent_harness");
	const referencePackagePresent = await access(referenceRoot).then(
		() => true,
		() => false,
	);
	const documents = [
		"README.md",
		"docs/adr/README.md",
		"docs/adr/0016-authoritative-typescript-product-path.md",
		"docs/agents/current-assignment.md",
		"docs/design/README.md",
		"docs/design/pan-faux-and-trusted-local-tools.md",
		"docs/design/pan-owned-canonical-protocol.md",
		"docs/design/typescript-pi-general-agent-working-stack.md",
		"scripts/README.md",
		"tests/README.md",
		"typescript/README.md",
	];
	for (const document of documents) {
		const body = await text(document);
		for (const match of body.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
			const target = match[1] ?? "";
			assert.notEqual(target, "", `${document} has an empty local link`);
			if (/^(?:https?:|mailto:|#)/.test(target)) {
				continue;
			}
			const path = target.split("#", 1)[0] ?? "";
			assert.notEqual(path, "", `${document} has an empty local path`);
			const resolvedTarget = resolve(dirname(join(ROOT, document)), path);
			if (
				!referencePackagePresent &&
				(resolvedTarget === referenceRoot ||
					resolvedTarget.startsWith(`${referenceRoot}${sep}`))
			) {
				continue;
			}
			await assert.doesNotReject(
				access(resolvedTarget),
				`${document} has broken local link: ${target}`,
			);
		}
	}
});
