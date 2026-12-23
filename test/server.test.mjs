import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../server/index.mjs';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect, createServer as tcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

test('server accepts events and serves state', async () => {
  const floor = await startServer({ port: 0, log: () => {} });
  const { port } = floor.server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const res = await fetch(`${base}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ type: 'join', agent: 'a', team: 'T' }, { type: 'bogus' }]),
    });
    assert.equal(res.status, 202);
    assert.deepEqual(await res.json(), { accepted: 1, rejected: 1 });
    const state = await (await fetch(`${base}/state`)).json();
    assert.ok(state.agents.a);

    const bad = await fetch(`${base}/events`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' });
    assert.equal(bad.status, 400);

    const simple = await fetch(`${base}/events`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"type":"join","agent":"x"}' });
    assert.equal(simple.status, 415, 'non-JSON posts are refused');
  } finally {
    await floor.close();
  }
});

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** fetch는 경로를 고치고 압축을 풀어 버리므로 node:http로 받은 그대로를 본다. */
function raw(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(2000, () => req.destroy(new Error(`응답이 없다: ${path}`)));
    req.on('error', reject);
    req.end();
  });
}

async function withFloor(opts, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-office-server-'));
  const floor = await startServer({ port: 0, log: () => {}, seed: false, auditPath: join(dir, 'audit.log'), ...opts });
  const { port } = floor.server.address();
  try {
    await fn(port, floor, `http://127.0.0.1:${port}`);
  } finally {
    await floor.close();
  }
}

test('잘못된 주소 요청에는 400대로 답하고 서버는 살아 있다', async () => {
  for (const token of ['', 'tt']) {
    await withFloor({ token }, async (port) => {
      const auth = token ? [{}, { Authorization: `Bearer ${token}` }] : [{}];
      for (const headers of auth) {
        for (const path of ['//', '/%']) {
          const res = await raw(port, path, headers);
          assert.ok(res.status >= 400 && res.status < 500, `${path}: ${res.status}`);
          assert.equal((await raw(port, '/health')).status, 200);
        }
      }
    });
  }
});

test('기계용 포트도 잘못된 주소 요청에 400으로 답한다', async () => {
  await withFloor({ token: 'tt', machinePort: 0 }, async (_port, floor) => {
    const port = floor.machineServer.address().port;
    assert.equal((await raw(port, '//')).status, 400);
    assert.equal((await raw(port, '/health')).status, 200);
  });
});

test('agent가 __proto__인 이벤트는 거절한다', async () => {
  await withFloor({}, async (_port, _floor, base) => {
    const res = await fetch(`${base}/events`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify([{ type: 'status', agent: '__proto__', status: 'working' }]),
    });
    assert.equal(res.status, 400);
    assert.equal(({}).status, undefined);
    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
});

test('읽지 않는 SSE 구독자는 끊고 읽는 구독자는 둔다', async () => {
  await withFloor({ sseBacklogMax: 256 * 1024, sseStallMs: 40 }, async (port, floor) => {
    const open = async (read) => {
      const accepted = new Promise((r) => floor.server.once('connection', r));
      const client = connect(port, '127.0.0.1');
      client.on('error', () => {});
      const closed = new Promise((r) => client.once('close', r));
      await new Promise((r) => client.once('connect', r));
      const side = await accepted;
      const first = new Promise((r) => client.once('data', r));
      client.write(`GET /stream HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      await first;
      if (read) client.resume();
      else client.pause();
      return { client, side, closed };
    };
    const reader = await open(true);
    const stuck = await open(false);
    try {
      const long = 'x'.repeat(600);
      // 밀린 양이 상한을 넘은 채로 sseStallMs가 지나야 끊는다. 넘자마자 끊지는 않는다.
      let overAt = 0;
      const deadline = Date.now() + 10_000;
      while (!stuck.side.destroyed && Date.now() < deadline) {
        // 상한을 넘기 전에는 여러 개씩 보내 소켓 버퍼가 큰 환경에서도 빨리 채운다.
        for (let n = overAt ? 1 : 20; n > 0 && !overAt; n--) {
          floor.ingest({ type: 'status', agent: 'a', status: 'working', activity: long, text: long, lastReply: long });
          if (stuck.side.writableLength > 256 * 1024) break;
        }
        if (overAt) floor.ingest({ type: 'status', agent: 'a', status: 'working', activity: long, text: long, lastReply: long });
        if (!overAt && stuck.side.writableLength > 256 * 1024) {
          overAt = Date.now();
          assert.equal(stuck.side.destroyed, false, '상한을 넘자마자 끊었다');
        }
        await new Promise((r) => setTimeout(r, overAt ? 2 : 0));
      }
      assert.ok(overAt, '밀린 양이 상한을 넘지 않았다');
      assert.equal(stuck.side.destroyed, true, '읽지 않는 구독자가 남아 있다');
      assert.ok(Date.now() - overAt >= 40, '정해 둔 시간이 지나기 전에 끊었다');
      assert.equal(reader.side.destroyed, false, '읽는 구독자까지 끊었다');
      stuck.client.resume();
      await stuck.closed;
    } finally {
      reader.client.destroy();
      stuck.client.destroy();
    }
  });
});

test('정적 파일: gzip 압축, Vary, 없는 assets는 404', async () => {
  const staticDir = mkdtempSync(join(tmpdir(), 'ai-office-static-'));
  mkdirSync(join(staticDir, 'assets'));
  const js = 'console.log("고양이 사무실");\n'.repeat(100);
  const index = '<!doctype html><title>office</title>';
  writeFileSync(join(staticDir, 'index.html'), index);
  writeFileSync(join(staticDir, 'assets', 'app.js'), js);
  writeFileSync(join(staticDir, 'assets', 'font.woff2'), Buffer.alloc(4096));
  writeFileSync(join(staticDir, 'small.css'), 'a{}');
  await withFloor({ staticDir }, async (port) => {
    const gzip = { 'Accept-Encoding': 'gzip, br' };
    const refused = await raw(port, '/assets/app.js', { 'Accept-Encoding': 'identity, gzip;q=0' });
    assert.equal(refused.headers['content-encoding'], undefined, 'gzip;q=0에는 압축하지 않는다');
    for (let i = 0; i < 2; i++) {
      const res = await raw(port, '/assets/app.js', gzip);
      assert.equal(res.status, 200);
      assert.equal(res.headers['content-encoding'], 'gzip');
      assert.equal(Number(res.headers['content-length']), res.body.length);
      assert.equal(res.headers.vary, 'Accept-Encoding');
      assert.equal(gunzipSync(res.body).toString('utf8'), js);
    }

    const plain = await raw(port, '/assets/app.js');
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.headers.vary, 'Accept-Encoding');
    assert.equal(Number(plain.headers['content-length']), Buffer.byteLength(js));
    assert.equal(plain.body.toString('utf8'), js);

    const cross = await raw(port, '/assets/app.js', { ...gzip, Origin: 'http://localhost:5173' });
    assert.equal(cross.headers.vary, 'Origin, Accept-Encoding');

    const changed = js + '// 고쳤다\n';
    writeFileSync(join(staticDir, 'assets', 'app.js'), changed);
    const fresh = await raw(port, '/assets/app.js', gzip);
    assert.equal(gunzipSync(fresh.body).toString('utf8'), changed, '파일이 바뀌면 다시 압축한다');

    const font = await raw(port, '/assets/font.woff2', gzip);
    assert.equal(font.headers['content-encoding'], undefined);
    assert.equal(font.body.length, 4096);
    const small = await raw(port, '/small.css', gzip);
    assert.equal(small.headers['content-encoding'], undefined, '1024바이트 미만은 압축하지 않는다');

    assert.equal((await raw(port, encodeURI('/assets/없는파일.js'), gzip)).status, 404);
    const route = await raw(port, encodeURI('/어떤/경로'), gzip);
    assert.equal(route.status, 200);
    assert.equal(route.body.toString('utf8'), index);
  });
});

test('기계용 포트를 열지 못하면 이미 연 포트를 닫고 실패를 알린다', async () => {
  const listenOn = (port) =>
    new Promise((resolve, reject) => {
      const s = tcpServer();
      s.once('error', reject);
      s.listen(port, '127.0.0.1', () => resolve(s));
    });
  const busy = await listenOn(0);
  const probe = await listenOn(0);
  const mainPort = probe.address().port;
  await new Promise((r) => probe.close(r));
  await assert.rejects(
    startServer({ port: mainPort, machinePort: busy.address().port, token: 'tt', log: () => {}, seed: false }),
    (err) => err.code === 'EADDRINUSE' && err.port === busy.address().port,
  );
  // 메인 포트가 다시 비어 있다.
  const again = await listenOn(mainPort);
  await new Promise((r) => again.close(r));
  await new Promise((r) => busy.close(r));
});
