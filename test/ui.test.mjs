// 화면 코드 스모크 테스트: 캔버스 없이 돌아가는 스토어, 라벨, 색, 2D 카메라, 프레임 조절을 실제 모듈로 검증한다.
// walls.test.mjs와 같은 방식으로 rolldown이 TypeScript를 임시 파일로 번들한다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let M;
let dir;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ai-office-ui-'));
  const out = join(dir, 'ui.mjs');
  const bundle = await rolldown({ input: join(root, 'test/support/ui.entry.ts'), platform: 'node', logLevel: 'silent' });
  await bundle.write({ file: out, format: 'esm' });
  M = await import(pathToFileURL(out).href);
});

after(() => dir && rmSync(dir, { recursive: true, force: true }));

const STATUSES = ['idle', 'thinking', 'working', 'waiting', 'done', 'error', 'offline'];

test('스토어: 로컬 이벤트가 상태와 구독자에게 반영된다', () => {
  const { store } = M;
  let notified = 0;
  const off = store.subscribe(() => notified++);
  store.applyLocal({ type: 'join', agent: 'a1', team: 'T' });
  assert.ok(store.state.agents.a1, '에이전트가 들어온다');
  assert.ok(notified >= 1, '구독자가 호출된다');
  store.applyLocal({ type: 'bogus' });
  assert.equal(Object.keys(store.state.agents).length, 1, '잘못된 이벤트는 무시한다');
  off();
});

test('스토어: select와 setMode는 값이 같으면 알리지 않는다', () => {
  const { store } = M;
  let notified = 0;
  const off = store.subscribe(() => notified++);
  store.select('a1');
  store.select('a1');
  store.setMode('demo');
  store.setMode('demo');
  assert.equal(notified, 2);
  off();
});

test('스토어: 에이전트를 지우면 빈 팀과 선택이 함께 정리된다', () => {
  const { store } = M;
  store.select('a1');
  store.remove(['a1']);
  assert.equal(store.state.agents.a1, undefined);
  assert.equal(store.selected, null);
  assert.equal(Object.keys(store.state.teams).length, 0);
});

test('라벨: 모든 상태에 한글 문구가 있다', () => {
  for (const s of STATUSES) {
    assert.ok(M.STATUS_LABEL_KO[s], `STATUS_LABEL_KO.${s}`);
    assert.ok(M.PILL_KO[s], `PILL_KO.${s}`);
  }
});

test('라벨: pillDetail은 공백을 접고 길면 말줄임표로 줄인다', () => {
  assert.equal(M.pillDetail(undefined), '');
  assert.equal(M.pillDetail('  a \n  b  '), 'a b');
  const out = M.pillDetail('가'.repeat(30), 18);
  assert.equal(out.length, 18);
  assert.ok(out.endsWith('…'));
});

test('색: mix와 hsl이 #rrggbb 형식을 지킨다', () => {
  assert.equal(M.mix('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(M.mix('#fff', '#000', 0), '#ffffff', '3자리 표기를 풀어 쓴다');
  assert.equal(M.lighten('#000000', 1), '#ffffff');
  assert.equal(M.darken('#ffffff', 1), '#000000');
  assert.equal(M.rgba('#ff0000', 0.5), 'rgba(255,0,0,0.5)');
  assert.equal(M.hsl(0, 1, 0.5), '#ff0000');
  assert.match(M.hsl(200, 0.6, 0.4), /^#[0-9a-f]{6}$/);
});

test('카메라: toScreen과 toWorld는 서로 역변환이다', () => {
  const c = new M.Camera2D();
  c.w = 800;
  c.h = 600;
  c.x = 3;
  c.z = -2;
  c.zoom = 1.7;
  const [sx, sy] = c.toScreen(5, 4);
  const [wx, wz] = c.toWorld(sx, sy);
  assert.ok(Math.abs(wx - 5) < 1e-9 && Math.abs(wz - 4) < 1e-9);
});

test('카메라: zoomAt은 커서 아래 세계 좌표를 고정하고 배율 한계를 지킨다', () => {
  const c = new M.Camera2D();
  c.w = 800;
  c.h = 600;
  const before = c.toWorld(200, 150);
  c.zoomAt(200, 150, 2);
  const after = c.toWorld(200, 150);
  assert.ok(Math.abs(before[0] - after[0]) < 1e-9 && Math.abs(before[1] - after[1]) < 1e-9);
  c.zoomAt(200, 150, 1e6);
  assert.equal(c.zoom, M.MAX_ZOOM);
  c.zoomAt(200, 150, 1e-9);
  assert.equal(c.zoom, M.MIN_ZOOM);
});

test('카메라: flyTo는 목표에 수렴해서 멈추고, instant는 바로 이동한다', () => {
  const c = new M.Camera2D();
  c.w = 800;
  c.h = 600;
  c.flyTo(10, 5, 2);
  assert.equal(c.flying, true);
  let frames = 0;
  while (c.update(1 / 60) && frames++ < 1200);
  assert.equal(c.flying, false, '1200프레임 안에 도착한다');
  assert.deepEqual([c.x, c.z, c.zoom], [10, 5, 2]);
  c.flyTo(-4, 1, 1, true);
  assert.deepEqual([c.x, c.z, c.zoom, c.flying], [-4, 1, 1, false]);
});

test('카메라: grab하면 비행이 끊긴다', () => {
  const c = new M.Camera2D();
  c.flyTo(10, 5, 2);
  c.grab();
  assert.equal(c.flying, false);
  assert.equal(c.update(1 / 60), false);
});

test('색: teamAccentCss는 3D가 쓰는 teamAccent의 문자열과 글자까지 같다', () => {
  const hues = [...Array.from({ length: 360 }, (_, i) => i), -390, -30, 360, 400, 725];
  for (const hue of hues) {
    assert.equal(M.teamAccentCss(hue), M.teamAccent(hue).getStyle(), `hue ${hue}`);
  }
});

/** Simulates `ms` of display refreshes at `hz`, without real timers. Returns what due said on each tick. */
function ticks(pacer, hz, from, ms, moving = false) {
  const n = Math.round((ms * hz) / 1000);
  return Array.from({ length: n }, (_, i) => pacer.due(from + (i * 1000) / hz, moving));
}
const ran = (results) => results.filter(Boolean).length;

test('프레임 조절: 움직임이 없으면 주사율이 달라도 초당 30번 안팎만 실행한다', () => {
  assert.equal(M.CALM_FPS, 30);
  for (const [hz, min, max] of [[60, 29, 31], [120, 29, 31], [144, 27, 31]]) {
    const count = ran(ticks(new M.FramePacer(), hz, 1000, 1000));
    assert.ok(count >= min && count <= max, `${hz}Hz에서 ${count}번`);
  }
});

test('프레임 조절: 화면 갱신 간격이 흔들려도 60Hz에서 30fps를 지킨다', () => {
  const p = new M.FramePacer();
  let count = 0;
  for (let i = 0; i < 600; i++) {
    // Each refresh lands up to 1.5 ms early or late (deterministic).
    const now = 1000 + (i * 1000) / 60 + (((i * 7919) % 61) / 60 - 0.5) * 3;
    if (p.due(now, false)) count++;
  }
  assert.ok(count >= 298 && count <= 302, `10초에 ${count}번`);
});

test('프레임 조절: 움직임이 끝난 다음 틱은 건너뛴다', () => {
  const p = new M.FramePacer();
  assert.equal(p.due(1000, false), true);
  assert.equal(p.due(1040, true), true);
  assert.equal(p.due(1050, false), false, '움직인 프레임에서 10ms 뒤');
  assert.equal(p.due(1072, false), true);
});

test('프레임 조절: 움직임이 있으면 모든 틱에서 실행한다', () => {
  const p = new M.FramePacer();
  assert.equal(ran(ticks(p, 120, 1000, 1000, true)), 120);
  assert.equal(p.calm, false);
});

test('프레임 조절: wake 뒤 WAKE_MS 동안은 모든 틱에서 실행하고 그 뒤에는 다시 30fps가 된다', () => {
  const p = new M.FramePacer();
  p.wake(1000);
  p.wake(1000, 100); // an earlier deadline does not count
  const awake = ticks(p, 60, 1000, M.WAKE_MS);
  assert.equal(ran(awake), awake.length);
  assert.equal(p.calm, false);
  const count = ran(ticks(p, 60, 1000 + M.WAKE_MS, 1000));
  assert.ok(count >= 29 && count <= 31, `${count}번`);
  assert.equal(p.calm, true);
});

test('프레임 조절: 잔잔하다가 움직임이 시작되면 그 틱에서 바로 실행한다', () => {
  const p = new M.FramePacer();
  assert.equal(p.due(1000, false), true);
  assert.equal(p.due(1000 + 1000 / 60, true), true);
  assert.equal(p.calm, false);
});

test('프레임 조절: calm은 실행한 프레임에서만 바뀐다', () => {
  const p = new M.FramePacer();
  assert.equal(p.due(1000, false), true);
  assert.equal(p.calm, true, '잔잔하게 실행한 프레임');
  assert.equal(p.due(1008, false), false);
  assert.equal(p.calm, true, '건너뛴 틱 뒤에도 그대로다');
  assert.equal(p.due(1016, true), true);
  assert.equal(p.calm, false);
  assert.equal(p.due(1024, false), false);
  assert.equal(p.calm, false, '건너뛴 틱 뒤에도 그대로다');
});

test('의자 천 색: 해시가 2^31 이상이어도 색이 비지 않는다', () => {
  for (const h of [0, 31, 32, 2 ** 31, 2 ** 31 + 32, 0xffffffff, M.hash('m1'), M.hash('claude:abc'), M.hash('agent-7')]) {
    assert.match(String(M.chairFabric(h)), /^#[0-9a-f]{6}$/, `hash ${h}`);
  }
  const big = Array.from({ length: 200 }, (_, i) => M.hash(`agent-${i}`)).filter((h) => h >= 2 ** 31);
  assert.ok(big.length > 20, '큰 해시가 실제로 흔하다');
});

/** Runs the scaler on a simulated machine for `ms`. `frameTime(ratio, now)` gives seconds per frame. Returns every ratio change. */
function runScaler(scaler, from, ms, frameTime, cap = 1.75) {
  const changes = [];
  let now = from;
  while (now < from + ms) {
    const dt = frameTime(scaler.ratio, now);
    now += dt * 1000;
    const before = scaler.ratio;
    if (scaler.frame(dt, now, cap) !== before) changes.push({ at: now - from, ratio: scaler.ratio });
  }
  return changes;
}

test('해상도 조절: 한 단계 위가 느린 기기에서 두 단계 사이를 계속 오가지 않는다', () => {
  const s = new M.ResolutionScaler(1);
  const changes = runScaler(s, 0, 10 * 60_000, (ratio) => (ratio >= 1 ? 1 / 30 : 1 / 60));
  assert.ok(changes.length <= 12, `10분 동안 ${changes.length}번 바뀌었다`);
  assert.ok(changes.length >= 3, '가끔은 다시 올려 본다');
  const raises = changes.filter((c, i) => i > 0 && c.ratio > changes[i - 1].ratio).map((c) => c.at);
  for (let i = 2; i < raises.length; i++) {
    assert.ok(raises[i] - raises[i - 1] >= raises[i - 1] - raises[i - 2] - 1000 || raises[i] - raises[i - 1] >= M.MAX_HOLD_MS, '다시 올려 보는 간격이 줄지 않는다');
  }
  assert.ok(s.ratio <= 1);
});

test('해상도 조절: 여유가 있으면 상한까지 올리고 그대로 둔다', () => {
  const s = new M.ResolutionScaler(0.75);
  const changes = runScaler(s, 0, 60_000, () => 1 / 60);
  assert.deepEqual(changes.map((c) => c.ratio), [1, 1.25, 1.5, 1.75]);
  const capped = new M.ResolutionScaler(1);
  assert.deepEqual(runScaler(capped, 0, 60_000, () => 1 / 60, 1), []);
});

test('해상도 조절: 계속 느려도 하한 아래로 내리지 않는다', () => {
  const s = new M.ResolutionScaler(1.75);
  runScaler(s, 0, 60_000, () => 1 / 20);
  assert.equal(s.ratio, M.MIN_RATIO);
});

test('해상도 조절: 올린 단계가 버티면 다음 실패는 처음처럼 짧게만 막는다', () => {
  const s = new M.ResolutionScaler(1);
  let slowAtOne = true;
  const machine = (ratio) => (ratio >= 1 && slowAtOne ? 1 / 30 : 1 / 60);
  let t = 0;
  const step = (ms) => { const c = runScaler(s, t, ms, machine, 1); t += ms; return c; };
  step(120_000); // 실패가 몇 번 쌓여 막는 시간이 길어진다
  slowAtOne = false;
  step(6 * 60_000); // 올린 단계가 버틴다
  assert.equal(s.ratio, 1);
  slowAtOne = true;
  const after = step(60_000).filter((c) => c.ratio === 1).map((c) => c.at);
  // 내린 뒤 5초쯤에 한 번 올려 보고(실패), 30초 막힌 뒤 다시 올려 본다.
  assert.equal(after.length, 2, JSON.stringify(after));
  assert.ok(after[1] - after[0] >= M.HOLD_MS && after[1] - after[0] < M.HOLD_MS + 10_000, JSON.stringify(after));
});

test('해상도 조절: 초당 50번으로 버텨도 올린 단계가 버틴 것으로 본다', () => {
  const s = new M.ResolutionScaler(1);
  let mode = 'slow';
  const machine = (ratio) => (ratio < 1 ? 1 / 60 : mode === 'slow' ? 1 / 30 : mode === 'steady' ? 1 / 50 : 1 / 60);
  let t = 0;
  const step = (ms) => { const c = runScaler(s, t, ms, machine, 1); t += ms; return c; };
  step(120_000);
  mode = 'steady'; // 올린 뒤에는 빠르지도 느리지도 않은 프레임만 온다
  step(5 * 60_000 + 20_000);
  assert.equal(s.ratio, 1);
  mode = 'slow';
  const after = step(60_000).filter((c) => c.ratio === 1).map((c) => c.at);
  assert.equal(after.length, 2, JSON.stringify(after));
  assert.ok(after[1] - after[0] < M.HOLD_MS + 10_000, JSON.stringify(after));
});

test('해상도 조절: 올린 뒤 화면이 한참 잔잔했어도 곧바로 느려지면 실패로 기억한다', () => {
  const s = new M.ResolutionScaler(0.75);
  let now = 0;
  const feed = (n, dt) => { for (let i = 0; i < n; i++) { now += dt * 1000; s.frame(dt, now, 1); } };
  feed(301, 1 / 60);
  assert.equal(s.ratio, 1);
  now += 60_000; // 잔잔한 프레임은 들어오지 않는다
  feed(41, 1 / 30);
  assert.equal(s.ratio, 0.75);
  feed(600, 1 / 60); // 10초: 막힌 시간(30초) 안
  assert.equal(s.ratio, 0.75, '실패한 단계로 바로 올리지 않는다');
  feed(1500, 1 / 60);
  assert.equal(s.ratio, 1, '막힌 시간이 지나면 다시 올려 본다');
});

test('해상도 조절: 막는 시간은 5분을 넘지 않는다', () => {
  const s = new M.ResolutionScaler(1);
  const raises = runScaler(s, 0, 60 * 60_000, (ratio) => (ratio >= 1 ? 1 / 30 : 1 / 60)).filter((c) => c.ratio === 1).map((c) => c.at);
  const gaps = raises.slice(1).map((at, i) => at - raises[i]);
  assert.ok(Math.max(...gaps) < M.MAX_HOLD_MS + 10_000, JSON.stringify(gaps));
  assert.ok(gaps.at(-1) >= M.MAX_HOLD_MS);
});
