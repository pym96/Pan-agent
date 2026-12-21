import { readFileSync } from "node:fs";

// Shared by both native file gates and operator-selected skill snapshots.
// Use every component, including directories, and never infer authority from a label.
const deniedNames = new Set([
  ".git",
  ".ssh",
  ".pan-agent",
  ".npmrc",
  ".env",
  "id_rsa",
  "id_ed25519",
]);
export function nativeProtectedComponent(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    deniedNames.has(lower) ||
    lower.startsWith(".env.") ||
    lower.endsWith(".pem") ||
    lower.endsWith(".key")
  );
}

export function linuxMountpoints(): string[] {
  return readFileSync("/proc/self/mountinfo", "utf8")
    .trimEnd()
    .split("\n")
    .map((line) =>
      line
        .split(" ")[4]!
        .replace(/\\([0-7]{3})/g, (_, octal: string) =>
          String.fromCharCode(parseInt(octal, 8)),
        ),
    );
}
