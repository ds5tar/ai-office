// 프로젝트·에이전트 파일과 훅 기록을 읽어 3D 사무실 화면에 상태를 주는 로컬 서버(127.0.0.1 전용, 외부 패키지 없음)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec, execFile, spawn } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'office.config.json'), 'utf8'));
const PORT = Number(process.env.AI_OFFICE_PORT || cfg.port || 4777);
const ROOT = (process.env.AI_OFFICE_ROOT || cfg.root).replace(/\\/g, '/').replace(/\/$/, '');
const SESS = process.env.AI_OFFICE_SESSIONS || path.join(os.homedir(), '.ai-office', 'sessions');
const STALE = (cfg.staleHours || 6) * 3600e3;
const norm = p => String(p || '').replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();

// ---------- 에이전트 파일 ----------
function front(text) {
  const m = /^---\s*\n([\s\S]*?)\n---/.exec(text.replace(/\r/g, ''));
  const o = {};
  if (m) for (const line of m[1].split('\n')) { const k = /^(\w+):\s*(.*)$/.exec(line); if (k) o[k[1]] = k[2].replace(/^["']|["']$/g, ''); }
  return o;
}
function agentsOf(folder) {
  const base = path.join(ROOT, folder, '.claude');
  const out = [];
  try {
    for (const f of fs.readdirSync(path.join(base, 'agents'))) {
      if (!f.endsWith('.md')) continue;
      const m = front(fs.readFileSync(path.join(base, 'agents', f), 'utf8'));
      out.push({ name: m.name || f.replace(/\.md$/, ''), desc: (m.description || '').slice(0, 160), kind: 'agent' });
    }
  } catch {}
  try {
    for (const d of fs.readdirSync(path.join(base, 'skills'))) {
      const p = path.join(base, 'skills', d, 'SKILL.md');
      if (!fs.existsSync(p)) continue;
      const m = front(fs.readFileSync(p, 'utf8'));
      out.push({ name: m.name || d, desc: (m.description || '').slice(0, 160), kind: 'skill' });
    }
  } catch {}
  return out;
}

// ---------- 대화 기록 끝부분에서 지금 하는 일 찾기 ----------
const VERB = { Read: '읽는 중', Edit: '고치는 중', MultiEdit: '고치는 중', Write: '쓰는 중', NotebookEdit: '고치는 중', Bash: '명령 실행 중', PowerShell: '명령 실행 중', Grep: '찾는 중', Glob: '찾는 중', WebSearch: '웹 검색 중', WebFetch: '웹 읽는 중', Task: '직원 부르는 중', Agent: '직원 부르는 중', TodoWrite: '할 일 정리 중' };
function tail(file, bytes = 96e3) {
  try {
    const st = fs.statSync(file), fd = fs.openSync(file, 'r'), n = Math.min(bytes, st.size), b = Buffer.alloc(n);
    fs.readSync(fd, b, 0, n, st.size - n); fs.closeSync(fd);
    return { text: b.toString('utf8'), mtime: st.mtimeMs };
  } catch { return null; }
}
function isQuestion(tx) {
  const last = tx.split('\n').map(x => x.replace(/[*_`>#-]/g, '').trim()).filter(Boolean).pop() || '';
  return /[?？]\s*\)?$/.test(last) || /(까요|나요|할지|건가요|주시겠어요|알려\s*주세요|골라\s*주세요|선택해\s*주세요|말씀해\s*주세요|확인해\s*주세요)[.!]?\s*$/.test(last);
}
function lastAction(tp) {
  const t = tail(tp);
  if (!t) return { action: '', mtime: 0, tool: '' };
  const lines = t.text.split('\n');
  // fin: 마지막 대답이 질문으로 끝나면 'question', 그냥 끝났으면 'done' (화면에서 층 색 구분용)
  let fin = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    let j; try { j = JSON.parse(lines[i]); } catch { continue; }
    const c = j?.message?.content;
    if (j.type !== 'assistant' || !Array.isArray(c)) continue;
    const u = [...c].reverse().find(x => x.type === 'tool_use');
    if (!fin) {
      if (u && u.name === 'AskUserQuestion') fin = 'question';
      else if (!u) { const tx = c.filter(x => x.type === 'text').map(x => x.text).join('\n').trim(); if (tx) fin = isQuestion(tx) ? 'question' : 'done'; }
      else fin = 'tool';
    }
    if (!u) continue;
    const inp = u.input || {}, v = VERB[u.name] || `${u.name} 사용 중`;
    const what = inp.file_path ? path.basename(String(inp.file_path)) : inp.description || inp.pattern || inp.query || inp.url || '';
    return { action: (what ? `${String(what).slice(0, 28)} ${v}` : v), mtime: t.mtime, tool: u.name, fin: fin === 'tool' ? '' : fin };
  }
  return { action: '', mtime: t.mtime, tool: '', fin: fin === 'tool' ? '' : fin };
}

// ---------- 훅 기록 → 세션 상태 ----------
const LINGER = 10 * 60e3; // 창이 닫힌 뒤에도 이 시간 동안은 팀장이 자리에 있다
// 일이 없으면 퇴근: 마지막 활동 뒤 이 시간이 지나면 창이 열려 있어도 퇴근한 것으로 본다(질문을 남긴 팀장은 답을 기다리며 더 오래 남는다)
const IDLE_OUT = 1 * 60e3, ASK_OUT = 30 * 60e3;
const goneIdle = (state, fin, at, now) => state === 'idle' && now - at > (fin === 'question' ? ASK_OUT : IDLE_OUT);
function sessions() {
  const out = [];
  let files = [];
  try { files = fs.readdirSync(SESS).filter(f => f.endsWith('.jsonl')); } catch { return out; }
  const now = Date.now();
  for (const f of files) {
    const p = path.join(SESS, f);
    let st; try { st = fs.statSync(p); } catch { continue; }
    if (now - st.mtimeMs > STALE) continue;
    const lines = (tail(p, 200e3)?.text || '').split('\n').filter(Boolean);
    const s = { id: f.replace(/\.jsonl$/, ''), state: 'idle', since: 0, cwd: '', tp: '', msg: '', at: 0, subs: {}, done: [] };
    for (const l of lines) {
      let e; try { e = JSON.parse(l); } catch { continue; }
      s.cwd = e.cwd || s.cwd; s.tp = e.tp || s.tp; s.at = e.t;
      if (e.aid && e.e !== 'SubagentStart' && e.e !== 'SubagentStop') {
        // 서브 에이전트 안에서 난 일(승인 요청 등)
        const k = s.subs[e.aid];
        if (k && (e.e === 'PermissionRequest' || (e.e === 'Notification' && e.nt === 'permission_prompt'))) { k.waiting = e.tool ? `${e.tool} 실행 허락 대기` : (e.msg || '승인 대기'); k.wt = e.t; }
        continue;
      }
      switch (e.e) {
        case 'SessionStart': if (!s.since) s.since = e.t; s.state = 'idle'; break;
        case 'UserPromptSubmit': s.state = 'working'; s.msg = ''; break;
        case 'PermissionRequest': s.state = 'waiting'; s.msg = e.tool ? `${e.tool} 실행 허락 대기` : '승인 대기'; s.wt = e.t; break;
        case 'Notification':
          if (e.nt === 'permission_prompt' || /permission|허락|승인/i.test(e.msg || '')) { s.state = 'waiting'; s.msg = e.msg || '승인 대기'; s.wt = e.t; }
          else if (e.nt === 'idle_prompt') { s.state = 'idle'; }
          break;
        case 'SubagentStart': if (e.aid) s.subs[e.aid] = { id: e.aid, type: e.at || '직원', t: e.t }; if (s.state !== 'waiting') s.state = 'working'; break;
        case 'SubagentStop': if (e.aid && s.subs[e.aid]) { s.done.push({ id: e.aid, type: s.subs[e.aid].type, t: e.t }); delete s.subs[e.aid]; } break;
        case 'Stop': s.state = 'idle'; s.subs = {}; break;
        // 데스크톱 앱은 대답 한 번마다 프로세스를 닫아 SessionEnd 가 온다 → 바로 퇴근시키지 않고 잠시 자리에 둔다
        case 'SessionEnd': s.subs = {}; if (e.why === 'office-close' || e.why === 'prompt_input_exit' || e.why === 'logout') s.state = 'gone'; else { s.state = 'ended'; s.endT = e.t; } break;
      }
    }
    if (!s.since) s.since = lines.length ? JSON.parse(lines[0]).t : st.mtimeMs;
    if (s.state === 'ended') s.state = now - s.endT < LINGER ? 'idle' : 'gone';
    const a = s.tp ? lastAction(s.tp) : { action: '', mtime: 0 };
    // 승인 대기 뒤에 대화 기록이 다시 움직이면 승인된 것으로 본다
    if (s.state === 'waiting' && a.mtime > (s.wt || 0) + 1500) s.state = 'working';
    for (const k of Object.values(s.subs)) if (k.waiting && a.mtime > k.wt + 1500) delete k.waiting;
    const at = Math.max(s.at, a.mtime), fin = s.state === 'idle' ? a.fin || '' : '';
    if (goneIdle(s.state, fin, at, now)) s.state = 'gone';
    out.push({ id: s.id, state: s.state, cwd: s.cwd, since: s.since, at: Math.max(s.at, a.mtime), msg: s.msg, action: a.action, tool: a.tool || '', fin: s.state === 'idle' ? a.fin || '' : '', finT: a.mtime, subs: Object.values(s.subs), done: s.done.slice(-10) });
  }
  // 훅이 없는 세션(훅 설치 전에 켠 창, 원격 제어·앱 세션 등)도 대화 기록 파일로 잡는다
  const have = new Set(out.map(x => x.id));
  for (const t of transcriptSessions()) if (!have.has(t.id)) out.push(t);
  out.push(...cloudSessions(now));
  return out;
}

// ---------- 클라우드 작업이 office/cloud/*.json 에 남긴 상태 ----------
const CLOUD_TTL = 60 * 60e3; // 끝났다는 기록 없이 이 시간이 지나면 퇴근한 것으로 본다
function cloudSessions(now) {
  const dir = path.join(here, 'cloud'), out = [];
  let fl = []; try { fl = fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch { return out; }
  for (const f of fl) {
    let j, at; try { at = fs.statSync(path.join(dir, f)).mtimeMs; j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    if (!['working', 'waiting', 'idle'].includes(j.state)) continue;
    const fin = j.state === 'idle' ? j.fin || 'done' : '';
    if (now - at > CLOUD_TTL || goneIdle(j.state, fin, at, now)) continue;
    out.push({ id: 'cloud-' + f.replace(/\.json$/, ''), state: j.state, cwd: ROOT + '/' + (j.folder || ''), since: at, at, msg: j.msg || '', action: j.action || '', tool: '', fin, finT: at, subs: [], done: [], src: 'cloud' });
  }
  return out;
}

// ---------- 대화 기록(~/.claude/projects)으로 세션 찾기 ----------
const PROJ = process.env.AI_OFFICE_CLAUDE_PROJECTS || path.join(os.homedir(), '.claude', 'projects');
const ACTIVE = 30 * 60e3, BUSY = 25e3;
let tsCache = { t: 0, list: [] };
function transcriptSessions() {
  const now = Date.now();
  if (now - tsCache.t < 1500) return tsCache.list;
  const list = [];
  let dirs = []; try { dirs = fs.readdirSync(PROJ, { withFileTypes: true }).filter(d => d.isDirectory()); } catch {}
  for (const d of dirs) {
    const dp = path.join(PROJ, d.name);
    let fl = []; try { fl = fs.readdirSync(dp).filter(f => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of fl) {
      const fp = path.join(dp, f);
      let st; try { st = fs.statSync(fp); } catch { continue; }
      if (now - st.mtimeMs > ACTIVE) continue;
      const tx = tail(fp, 64e3); if (!tx) continue;
      let cwd = '', ended = false, first = 0;
      const lines = tx.text.split('\n');
      for (let i = lines.length - 1; i >= 0 && !cwd; i--) { try { const j = JSON.parse(lines[i]); if (j.cwd) cwd = j.cwd; } catch {} }
      if (!cwd) continue;
      const id = f.replace(/\.jsonl$/, '');
      // 서브 에이전트 기록(<세션>/subagents/*.jsonl)이 최근에 움직이면 꼬마 직원으로
      const subs = [];
      try { for (const g of fs.readdirSync(path.join(dp, id, 'subagents')).filter(x => x.endsWith('.jsonl'))) { const gs = fs.statSync(path.join(dp, id, 'subagents', g)); if (now - gs.mtimeMs < BUSY) subs.push({ id: g.replace(/\.jsonl$/, ''), type: '서브 에이전트', t: gs.mtimeMs }); } } catch {}
      const a = lastAction(fp);
      const busy = now - st.mtimeMs < BUSY || subs.length > 0;
      if (!busy && goneIdle('idle', a.fin, st.mtimeMs, now)) continue;
      list.push({ id, state: busy ? 'working' : 'idle', cwd, since: st.birthtimeMs || st.mtimeMs, at: st.mtimeMs, msg: '', action: busy ? a.action : '', tool: busy ? a.tool : '', fin: busy ? '' : a.fin || '', finT: st.mtimeMs, subs, done: [], src: 'transcript' });
    }
  }
  tsCache = { t: now, list };
  return list;
}

// ---------- 화면에서 연 Claude Code 창(세션) 관리 ----------
const OPENED_FILE = path.join(path.dirname(SESS), 'opened.json');
let opened = {};
try { opened = JSON.parse(fs.readFileSync(OPENED_FILE, 'utf8')); } catch {}
const saveOpened = () => { try { fs.mkdirSync(path.dirname(OPENED_FILE), { recursive: true }); fs.writeFileSync(OPENED_FILE, JSON.stringify(opened)); } catch {} };
const projById = id => { const [fi, ti] = String(id).split('-').map(Number); const F = cfg.floors[fi]; const pr = F && F.projects[ti]; return pr ? { name: pr[0], folder: pr[1] } : null; };
const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { windowsHide: true }, (e, out, err) => e ? rej(new Error(String(err || e.message).trim())) : res(String(out).trim())));
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function openSession(id) {
  const p = projById(id);
  if (!p) throw new Error('없는 팀이에요');
  if (opened[id] && alive(opened[id].pid)) throw new Error('이미 화면에서 연 창이 있어요');
  const dir = path.join(ROOT, p.folder);
  if (!fs.existsSync(dir)) throw new Error('폴더가 없어요: ' + dir);
  let pid;
  if (process.platform === 'win32') {
    // 새 콘솔 창에서 claude 를 띄우고 그 창(cmd.exe)의 PID를 받는다
    const q = s => "'" + s.replace(/'/g, "''") + "'";
    const ps = `$p = Start-Process -FilePath cmd.exe -ArgumentList '/k','title AI 사무실 - ${p.name.replace(/['"&|<>^%]/g, '')} & claude' -WorkingDirectory ${q(dir)} -PassThru; $p.Id`;
    pid = Number(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]));
  } else {
    const c = spawn(process.platform === 'darwin' ? 'open' : 'x-terminal-emulator', process.platform === 'darwin' ? ['-a', 'Terminal', dir] : ['-e', 'claude'], { cwd: dir, detached: true, stdio: 'ignore' });
    c.on('error', () => {}); c.unref();
    pid = c.pid;
  }
  if (!pid) throw new Error('창을 열지 못했어요');
  opened[id] = { pid, t: Date.now(), name: p.name, folder: p.folder };
  saveOpened();
  return `${p.name} 폴더에서 Claude Code 창을 열었어요`;
}
async function closeSession(id) {
  const o = opened[id];
  if (!o) throw new Error('화면에서 연 창만 닫을 수 있어요. 직접 연 세션은 그 창에서 /exit 해 주세요.');
  if (alive(o.pid)) {
    if (process.platform === 'win32') await run('taskkill.exe', ['/PID', String(o.pid), '/T', '/F']).catch(() => {});
    else { try { process.kill(-o.pid); } catch { try { process.kill(o.pid); } catch {} } }
  }
  // 강제로 닫으면 SessionEnd 훅이 안 오므로, 그 창 이후에 그 폴더에서 시작한 세션을 퇴근 처리한다
  const key = norm(ROOT + '/' + o.folder);
  for (const s of sessions()) {
    const c = norm(s.cwd);
    if (s.state !== 'gone' && (c === key || c.startsWith(key + '/')) && s.since >= o.t - 5000) {
      try { fs.appendFileSync(path.join(SESS, s.id + '.jsonl'), JSON.stringify({ t: Date.now(), e: 'SessionEnd', cwd: s.cwd, why: 'office-close' }) + '\n'); } catch {}
    }
  }
  delete opened[id];
  saveOpened();
  return `${o.name} 창을 닫았어요`;
}

// ---------- 화면에서 보낸 명령을 claude -p 로 실행 ----------
// 명령 글은 명령줄이 아니라 표준입력으로 넘겨서, 글 속 특수문자가 명령으로 실행될 일이 없게 한다
const cmds = {}, cmdHist = {};
// 도구 호출을 한 줄로 요약 (예: "Bash: npm test", "Read: src/a.js")
function toolLine(name, inp = {}) {
  const v = inp.command || inp.file_path || inp.path || inp.pattern || inp.url || inp.description || inp.query || inp.prompt || '';
  const t = String(v || JSON.stringify(inp)).replace(/\s+/g, ' ').trim();
  return `${name}${t ? ': ' + (t.length > 160 ? t.slice(0, 160) + '…' : t) : ''}`;
}
function onStreamLine(job, line) {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === 'assistant' && m.message && Array.isArray(m.message.content)) {
    for (const b of m.message.content) {
      if (b.type === 'tool_use') job.steps.push({ k: 'tool', t: toolLine(b.name, b.input) });
      else if (b.type === 'text' && b.text.trim()) job.steps.push({ k: 'text', t: b.text.trim().slice(0, 600) });
    }
    if (job.steps.length > 60) job.steps.splice(0, job.steps.length - 60);
  } else if (m.type === 'result') {
    job.result = String(m.result || '').slice(-20000);
    job.isError = !!m.is_error;
  }
}
function runClaude(dir, text, edit, cont) {
  // stream-json 으로 받아야 Claude 가 실행하는 명령·읽는 파일을 단계별로 화면에 보여줄 수 있다
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (cont) args.push('--continue');
  if (edit) args.push('--permission-mode', 'acceptEdits');
  const c = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/s', '/c', 'claude ' + args.join(' ')], { cwd: dir, windowsHide: true })
    : spawn('claude', args, { cwd: dir, detached: true });
  c.stdin.end(text);
  return c;
}
function startCommand(id, text, edit, cont) {
  const p = projById(id);
  if (!p) throw new Error('없는 팀이에요');
  text = String(text || '').trim();
  if (!text) throw new Error('명령을 적어 주세요');
  if (text.length > 8000) throw new Error('명령이 너무 길어요 (8000자까지)');
  if (cmds[id] && cmds[id].running) throw new Error('이 팀은 아직 앞 명령을 하는 중이에요');
  const dir = path.join(ROOT, p.folder);
  if (!fs.existsSync(dir)) throw new Error('폴더가 없어요: ' + dir);
  const job = cmds[id] = { running: true, text, edit: !!edit, t: Date.now(), reply: '', ok: null, steps: [] };
  (cmdHist[id] = cmdHist[id] || []).push(job);
  if (cmdHist[id].length > 8) cmdHist[id].shift();
  const go = (withCont) => {
    const c = job.proc = runClaude(dir, text, edit, withCont);
    let out = '', err = '', buf = '';
    job.steps = []; job.result = undefined;
    c.stdout.on('data', d => {
      out = (out + d).slice(-20000); buf += d;
      let i; while ((i = buf.indexOf('\n')) >= 0) { onStreamLine(job, buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
    });
    c.stderr.on('data', d => { err = (err + d).slice(-4000); });
    const timer = setTimeout(() => killJob(job), 30 * 60e3);
    c.on('error', e => { err += e.message; });
    c.on('close', code => {
      clearTimeout(timer);
      if (withCont && code && /no conversation found/i.test(out + err)) return go(false);
      if (buf.trim()) onStreamLine(job, buf.trim());
      job.running = false; job.proc = null; job.end = Date.now();
      job.ok = !code && !job.cancelled && !job.isError;
      job.reply = (job.result != null && job.result.trim() ? job.result : (job.cancelled ? '중지했어요.' : err.trim() || `끝났지만 답이 없어요 (종료 코드 ${code})`)).slice(-20000);
    });
  };
  go(!!cont);
  return `${p.name} 팀에 명령을 보냈어요`;
}
function killJob(job) {
  const c = job.proc; if (!c) return;
  job.cancelled = true;
  if (process.platform === 'win32') execFile('taskkill.exe', ['/PID', String(c.pid), '/T', '/F'], () => {});
  else { try { process.kill(-c.pid); } catch { try { c.kill(); } catch {} } }
}

const pub = ({ running, text, edit, t, end, reply, ok, steps }) => ({ running, text, edit, t, end, reply, ok, steps: (steps || []).slice(-40) });

// ---------- 층·프로젝트에 세션 얹기 ----------
let agentCache = { t: 0, map: {} };
function state() {
  const now = Date.now();
  if (now - agentCache.t > 30e3) {
    agentCache = { t: now, map: {} };
    for (const F of cfg.floors) for (const [, folder] of F.projects) agentCache.map[folder] = agentsOf(folder);
  }
  for (const [id, o] of Object.entries(opened)) if (!alive(o.pid)) { delete opened[id]; saveOpened(); }
  const floors = cfg.floors.map((F, fi) => ({ n: F.n, name: F.name, projects: F.projects.map(([name, folder], ti) => ({ id: `${fi}-${ti}`, name, folder, opened: !!opened[`${fi}-${ti}`], cmd: cmds[`${fi}-${ti}`] ? pub(cmds[`${fi}-${ti}`]) : null, hist: (cmdHist[`${fi}-${ti}`] || []).map(pub), agents: agentCache.map[folder] || [], sessions: [] })) }));
  const all = floors.flatMap(F => F.projects.map(p => ({ p, F, key: norm(ROOT + '/' + p.folder) }))).sort((a, b) => b.key.length - a.key.length);
  const last = floors[floors.length - 1];
  for (const s of sessions()) {
    if (s.state === 'gone') continue;
    const c = norm(s.cwd);
    let hit = all.find(x => c === x.key || c.startsWith(x.key + '/'));
    // root 폴더 자체에서 연 세션(원격 제어 등)은 본부 팀(rootTeam, 기본 AI사무실)으로 본다
    if (!hit && c === norm(ROOT)) hit = all.find(x => x.p.folder === (cfg.rootTeam || 'AI사무실'));
    if (!hit) {
      // 설정에 없는 프로젝트는 맨 위층에 임시로 앉힌다(한 층 최대 6팀)
      const name = path.basename(s.cwd.replace(/\\/g, '/')) || '기타';
      let p = last.projects.find(x => x.name === name);
      if (!p && last.projects.length < 6) { p = { name, folder: '', agents: [], sessions: [], extra: true }; last.projects.push(p); }
      if (!p) continue;
      hit = { p };
    }
    hit.p.sessions.push(s);
  }
  const rank = { waiting: 3, working: 2, idle: 1 };
  for (const F of floors) for (const p of F.projects) {
    const ss = p.sessions.sort((a, b) => (rank[b.state] - rank[a.state]) || b.at - a.at);
    p.session = ss.length ? { ...ss[0], count: ss.length, subs: ss.flatMap(x => x.subs), done: ss.flatMap(x => x.done).sort((a, b) => a.t - b.t).slice(-10) } : null;
    delete p.sessions;
  }
  return { live: true, now, root: ROOT, floors };
}

// ---------- HTTP ----------
const okHost = h => [`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(String(h || '').toLowerCase());
const server = http.createServer((req, res) => {
  if (!okHost(req.headers.host)) { res.writeHead(403); return res.end('forbidden'); }
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if ((url.pathname === '/api/session' || url.pathname === '/api/command') && req.method === 'POST') {
    // 다른 사이트가 몰래 부르지 못하게: 같은 출처 + 전용 헤더 + JSON 만 받는다
    const origin = req.headers.origin;
    if ((origin && !okHost(origin.replace(/^http:\/\//, ''))) || req.headers['x-ai-office'] !== '1' || !/application\/json/.test(req.headers['content-type'] || '')) { res.writeHead(403); return res.end('forbidden'); }
    let body = '';
    req.on('data', c => { body += c; if (body.length > 40000) req.destroy(); });
    req.on('end', async () => {
      const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };
      try {
        const { id, action, text, edit, cont } = JSON.parse(body || '{}');
        let msg;
        if (url.pathname === '/api/command') {
          if (action === 'cancel') { const j = cmds[id]; if (!j || !j.running) throw new Error('하고 있는 명령이 없어요'); killJob(j); msg = '명령을 멈췄어요'; }
          else msg = startCommand(id, text, edit, cont);
        }
        else if (action === 'open') msg = await openSession(id);
        else if (action === 'close') msg = await closeSession(id);
        else if (action === 'reopen') { await closeSession(id); await new Promise(r => setTimeout(r, 1500)); msg = await openSession(id); msg = msg.replace('열었어요', '다시 열었어요'); }
        else return send(400, { ok: false, msg: '알 수 없는 동작이에요' });
        send(200, { ok: true, msg });
      } catch (e) { send(400, { ok: false, msg: e.message }); }
    });
    return;
  }
  if (url.pathname === '/api/state') {
    let body;
    try { body = JSON.stringify(state()); } catch (e) { res.writeHead(500); return res.end(String(e.message)); }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(body);
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const page = path.join(here, cfg.page);
    if (!fs.existsSync(page)) { res.writeHead(404); return res.end('page not found: ' + cfg.page); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(fs.readFileSync(page));
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  // 실사 화면용 3D 모델·조명 파일(office/assets 안의 정해진 확장자만, 경로 이동 불가)
  const am = url.pathname.match(/^\/assets\/((?:people\/)?[\w-]+(?:\.[\w-]+)*\.(glb|exr|hdr|jpg|png))$/);
  if (am) {
    const f = path.join(here, 'assets', am[1]);
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    const ct = { glb: 'model/gltf-binary', exr: 'image/x-exr', hdr: 'application/octet-stream', jpg: 'image/jpeg', png: 'image/png' }[am[2]];
    res.writeHead(200, { 'content-type': ct, 'cache-control': 'max-age=86400' });
    return fs.createReadStream(f).pipe(res);
  }
  res.writeHead(404); res.end('not found');
});
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `포트 ${PORT}을 이미 쓰고 있어요. 서버가 벌써 켜져 있는지 확인하세요.` : e.message); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}`;
  console.log(`AI 사무실: ${url}  (끄려면 이 창을 닫으세요)`);
  if (process.argv.includes('--open')) exec(process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`);
});
