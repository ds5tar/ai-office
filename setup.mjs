// ~/.claude/settings.json 을 백업한 뒤 AI 사무실 훅을 추가하거나(기본) 지우는(--remove) 설치 스크립트
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Notification', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd'];
const TAG = 'ai-office-hook.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const hook = path.join(here, TAG).replace(/\\/g, '/');
const file = process.env.CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
const remove = process.argv.includes('--remove');

let cfg = {};
if (fs.existsSync(file)) {
  const text = fs.readFileSync(file, 'utf8');
  cfg = text.trim() ? JSON.parse(text) : {};
  const bak = `${file}.bak-ai-office-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.copyFileSync(file, bak);
  console.log('백업:', bak);
} else {
  fs.mkdirSync(path.dirname(file), { recursive: true });
}

cfg.hooks = cfg.hooks || {};
for (const ev of Object.keys(cfg.hooks)) {
  // 이 스크립트가 넣은 훅만 걷어낸다(다른 훅은 그대로)
  cfg.hooks[ev] = (cfg.hooks[ev] || [])
    .map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !String(h.command || '').includes(TAG)) }))
    .filter(g => g.hooks.length);
  if (!cfg.hooks[ev].length) delete cfg.hooks[ev];
}
if (!remove) {
  for (const ev of EVENTS) {
    (cfg.hooks[ev] = cfg.hooks[ev] || []).push({ hooks: [{ type: 'command', command: `node "${hook}"`, timeout: 5 }] });
  }
}
if (!Object.keys(cfg.hooks).length) delete cfg.hooks;
fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
console.log(remove ? 'AI 사무실 훅을 지웠어요.' : `AI 사무실 훅 ${EVENTS.length}개를 추가했어요.`, file);
console.log('열려 있던 Claude Code 세션은 /exit 후 다시 열어야 적용돼요.');
