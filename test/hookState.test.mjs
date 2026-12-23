// 서버에 닿지 않을 때 훅이 그 사실을 기억해 다음 훅을 기다리게 하지 않는지 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/ai-office.mjs', import.meta.url));
const tempHome = () => mkdtempSync(join(tmpdir(), 'ai-office-hook-'));

test('markUnreachable과 isUnreachable', () => {
  // 상태 폴더는 모듈을 읽을 때 정해지므로 읽기 전에 임시 폴더로 돌린다.
  process.env.AI_OFFICE_HOME = tempHome();
  const { DIR, markUnreachable, isUnreachable } = createRequire(import.meta.url)('../desktop/state.cjs');
  assert.equal(DIR, process.env.AI_OFFICE_HOME);
  assert.equal(isUnreachable(), false);
  markUnreachable();
  assert.equal(isUnreachable(), true);
  markUnreachable(0);
  assert.equal(isUnreachable(), false);
});

/** 임시 상태 폴더에서 훅을 실행하고 걸린 시간을 돌려준다. */
function runHook(home, url, payload) {
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const key of Object.keys(env)) if (/^(AI_OFFICE|AGENT_FLOOR)_/.test(key)) delete env[key];
  Object.assign(env, { AI_OFFICE_HOME: home, AI_OFFICE_URL: url, AI_OFFICE_AUTOLAUNCH: '0' });
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'hook', 'claude'], { env, cwd: home, stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, ms: Date.now() - started }));
    child.stdin.end(JSON.stringify(payload));
  });
}

test('응답 없는 서버에는 첫 훅만 보내고 다음 훅은 바로 끝난다', async () => {
  const sockets = [];
  const server = createServer((socket) => {
    socket.on('error', () => {});
    sockets.push(socket);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const home = tempHome();
  const payload = { hook_event_name: 'PreToolUse', session_id: 'sess1234', cwd: '/x/shop', tool_name: 'Bash', tool_input: { command: 'ls' } };
  try {
    assert.equal((await runHook(home, url, payload)).code, 0);
    assert.equal(sockets.length, 1);
    const second = await runHook(home, url, payload);
    assert.equal(second.code, 0);
    assert.equal(sockets.length, 1, '둘째 훅은 연결하지 않아야 한다');
    assert.ok(second.ms < 500, `둘째 훅이 ${second.ms}ms 걸렸다`);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((r) => server.close(r));
  }
});
