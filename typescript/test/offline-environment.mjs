// node --test isolates files in separate processes. Each process owns this home.
import './offline-effects.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'pan-offline-home-'));
process.env.HOME = home;
for (const key of Object.keys(process.env)) {
  if (/^(DEEPSEEK_API_KEY|KIMI_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_USE_ENV_PROXY|npm_config_(?:https?_)?proxy)$/i.test(key)) delete process.env[key];
}
process.on('exit', () => rmSync(home, {recursive: true, force: true}));
