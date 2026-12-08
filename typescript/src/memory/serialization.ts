import { createHash } from "node:crypto";

export function canonicalJson(value: unknown): string {
	return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (value !== null && typeof value === "object") {
		const input = value as Record<string, unknown>;
		const output: Record<string, unknown> = {};
		for (const key of Object.keys(input).sort()) output[key] = sortKeys(input[key]);
		return output;
	}
	return value;
}

export function sha256Hex(body: string | Buffer): string {
	return createHash("sha256").update(body).digest("hex");
}
