import "./offline-environment.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

// A session may translate a thrown transport error into an ordinary model
// error. Even if the caller swallows it, the test process must fail.
test("offline effects guard fails the process on network or Keychain attempts", () => {
	const guard = new URL("./offline-effects.mjs", import.meta.url).href;
	const probes = [
		["await fetch('https://offline-canary.invalid/no-request')", "fetch offline-canary.invalid"],
		["(await import('node:net')).connect(443, 'offline-canary.invalid')", "socket offline-canary.invalid"],
		["(await import('node:child_process')).spawnSync('security', ['-h'])", "Keychain security"],
	];
	for (const [operation, expected] of probes) {
		const child = spawnSync(process.execPath, ["--import", guard, "--input-type=module", "-e", "try { " + operation + " } catch {}"], {
			env: {HOME: process.env.HOME, PATH: process.env.PATH}, encoding: "utf8", timeout: 5000,
		});
		assert.equal(child.status, 1, child.stderr);
		assert.equal(child.stderr.trim(), "Unexpected offline test operation: " + expected);
	}
});
