// 서버에 닿지 않을 때 훅이 그 사실을 기억해 다음 훅을 기다리게 하지 않는지 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/ai-office.mjs', import.meta.url));
const tempHome = () => mkdtempSync(join(tmpdir(), 'ai-office-hook-'));

test('닿지 않음 표시는 주소와 종류를 함께 기억하고 지울 수 있다', () => {
  // 상태 폴더는 모듈을 읽을 때 정해지므로 읽기 전에 임시 폴더로 돌린다.
  process.env.AI_OFFICE_HOME = tempHome();
  const { DIR, markUnreachable, unreachableKind, clearUnreachable } = createRequire(import.meta.url)('../desktop/state.cjs');
  const A = 'http://127.0.0.1:1';
  const B = 'http://127.0.0.1:2';
  assert.equal(DIR, process.env.AI_OFFICE_HOME);
  assert.equal(unreachableKind(A), null);
  markUnreachable(A, 'timeout');
  assert.equal(unreachableKind(A), 'timeout');
  assert.equal(unreachableKind(B), null, '다른 주소에는 적용하지 않는다');
  markUnreachable(A, 'down');
  assert.equal(unreachableKind(A), 'down');
  markUnreachable(A, 'down', 0);
  assert.equal(unreachableKind(A), null, '시간이 지나면 풀린다');
  markUnreachable(A, 'timeout');
  clearUnreachable();
  assert.equal(unreachableKind(A), null);
  clearUnreachable();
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

const TOOL = { hook_event_name: 'PreToolUse', session_id: 'sess1234', cwd: '/x/shop', tool_name: 'Bash', tool_input: { command: 'ls' } };
const START = { hook_event_name: 'SessionStart', session_id: 'sess1234', cwd: '/x/shop' };
const PROMPT = { hook_event_name: 'UserPromptSubmit', session_id: 'sess1234', cwd: '/x/shop', prompt: '로그인 고쳐 줘' };

/** 연결은 받고 답하지 않는 서버. */
async function silentServer() {
  const sockets = [];
  const server = createServer((socket) => {
    socket.on('error', () => {});
    sockets.push(socket);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    sockets,
    url: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((r) => server.close(r));
    },
  };
}

/** 받은 이벤트를 세는 서버. */
async function countingServer() {
  const bodies = [];
  const server = createHttpServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      bodies.push(...JSON.parse(data));
      res.writeHead(202, { 'Content-Type': 'application/json' }).end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { bodies, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test('응답 없는 서버: 도구 이벤트는 첫 훅만 보내고 세션 시작과 질문은 표시가 있어도 보낸다', async () => {
  const silent = await silentServer();
  const home = tempHome();
  try {
    assert.equal((await runHook(home, silent.url, TOOL)).code, 0);
    assert.equal(silent.sockets.length, 1);
    assert.equal((await runHook(home, silent.url, TOOL)).code, 0);
    assert.equal(silent.sockets.length, 1, '둘째 도구 훅은 연결하지 않아야 한다');
    assert.equal((await runHook(home, silent.url, START)).code, 0);
    assert.equal(silent.sockets.length, 2, '세션 시작은 표시가 있어도 보내야 한다');
    assert.equal((await runHook(home, silent.url, PROMPT)).code, 0);
    assert.equal(silent.sockets.length, 3, '질문은 표시가 있어도 보내야 한다');
  } finally {
    await silent.close();
  }
});

test('응답 없는 서버가 남긴 표시는 다른 주소의 서버를 막지 않는다', async () => {
  const silent = await silentServer();
  const good = await countingServer();
  const home = tempHome();
  try {
    await runHook(home, silent.url, TOOL);
    await runHook(home, good.url, TOOL);
    assert.equal(good.bodies.length > 0, true, '정상 서버로 가는 도구 이벤트가 버려졌다');
  } finally {
    await silent.close();
    await good.close();
  }
});

test('꺼진 서버(연결 거부)는 표시를 남기지 않아 서버가 뜨면 바로 받는다', async () => {
  const probe = await countingServer();
  const url = probe.url;
  const port = Number(new URL(url).port);
  await probe.close();
  const home = tempHome();
  assert.equal((await runHook(home, url, TOOL)).code, 0);
  const server = createHttpServer((req, res) => {
    req.resume();
    req.on('end', () => {
      hits++;
      res.writeHead(202).end('{}');
    });
  });
  let hits = 0;
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    await runHook(home, url, TOOL);
    assert.equal(hits, 1, '서버가 뜬 뒤의 도구 이벤트가 버려졌다');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
