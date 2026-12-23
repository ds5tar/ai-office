// Claude Code 훅이 부를 때마다 세션 이벤트 한 줄을 ~/.ai-office/sessions/<세션>.jsonl 에 남기는 기록 스크립트
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = path.join(os.homedir(), '.ai-office', 'sessions');

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => { raw += c; });
process.stdin.on('end', () => {
  try {
    const i = JSON.parse(raw || '{}');
    if (!i.session_id) return;
    const ev = {
      t: Date.now(),
      e: i.hook_event_name,
      cwd: i.cwd,
      tp: i.transcript_path,
      aid: i.agent_id,
      at: i.agent_type,
      tool: i.tool_name,
      nt: i.notification_type,
      msg: typeof i.message === 'string' ? i.message.slice(0, 200) : undefined,
      src: i.source,
      why: i.reason,
    };
    fs.mkdirSync(DIR, { recursive: true });
    const safe = String(i.session_id).replace(/[^\w.-]/g, '_');
    fs.appendFileSync(path.join(DIR, safe + '.jsonl'), JSON.stringify(ev) + '\n');
  } catch {
    // 훅은 Claude Code를 절대 막지 않는다
  }
});
