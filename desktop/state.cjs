// Small bits of state shared by the desktop app and the hooks, kept in ~/.ai-office
// (새 폴더가 없고 옛 이름 폴더만 있으면 그것을 계속 쓴다. 규칙은 shared/env.cjs에 있다).
const fs = require('node:fs');
const path = require('node:path');
const { stateDir } = require('../shared/env.cjs');

const DIR = stateDir();
const SNOOZE = path.join(DIR, 'snoozed-until');
const LOCK = path.join(DIR, 'launch.lock');
const UNREACHABLE = path.join(DIR, 'unreachable-until');

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true });
}

/** Stop hooks from opening the app for `hours`. */
function snooze(hours) {
  ensureDir();
  fs.writeFileSync(SNOOZE, String(Date.now() + hours * 3600_000));
}

function isSnoozed() {
  try {
    return Date.now() < Number(fs.readFileSync(SNOOZE, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * Remember that the floor at `url` did not answer, so the next hooks do not hold the agent again.
 * 'timeout': it took the connection and stayed silent. 'down': it did not come up after a launch.
 * The address is kept with it: a project that talks to another floor is not affected.
 */
function markUnreachable(url, kind, ms = 20_000) {
  try {
    ensureDir();
    fs.writeFileSync(UNREACHABLE, JSON.stringify({ until: Date.now() + ms, url, kind }));
  } catch {
    /* a hook must not fail over this */
  }
}

/** 'timeout' or 'down' while a mark for `url` is still fresh, else null. */
function unreachableKind(url) {
  try {
    const mark = JSON.parse(fs.readFileSync(UNREACHABLE, 'utf8'));
    const fresh = mark && mark.url === url && Date.now() < mark.until;
    return fresh && (mark.kind === 'timeout' || mark.kind === 'down') ? mark.kind : null;
  } catch {
    return null;
  }
}

function clearUnreachable() {
  try {
    fs.unlinkSync(UNREACHABLE);
  } catch {
    /* nothing to clear */
  }
}

/**
 * Only one hook may launch the app at a time: parallel subagents fire many
 * hooks at once. Returns true if this process won the right to launch.
 */
function takeLaunchLock(staleMs = 20_000) {
  ensureDir();
  try {
    const age = Date.now() - fs.statSync(LOCK).mtimeMs;
    if (age < staleMs) return false;
    fs.unlinkSync(LOCK);
  } catch {
    /* no lock yet */
  }
  try {
    fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

module.exports = { DIR, snooze, isSnoozed, markUnreachable, unreachableKind, clearUnreachable, takeLaunchLock };
