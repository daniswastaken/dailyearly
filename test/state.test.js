const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
    writeAtomic,
    readJsonSafe,
    loadState,
    saveState,
    ensureDayPlan,
    acquireLock,
    releaseLock,
    getDefaultState
} = require('../src/lib/state');

test('state: writeAtomic and readJsonSafe work seamlessly', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-test-'));
    const testFile = path.join(tempDir, 'data.json');

    try {
        await writeAtomic(testFile, { test: 123, hello: 'world' });
        const read = await readJsonSafe(testFile);
        assert.deepEqual(read, { test: 123, hello: 'world' });

        // Missing file returns fallback
        const fallback = await readJsonSafe(path.join(tempDir, 'missing.json'), { default: true });
        assert.deepEqual(fallback, { default: true });
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test('state: ensureDayPlan sets up fresh day and is idempotent', () => {
    const state = getDefaultState();
    const fixedNow = Date.parse('2026-11-09T01:30:00.000+07:00');

    ensureDayPlan(state, fixedNow, 3000);
    assert.equal(state.day, '2026-11-09');
    assert.ok(state.messageId);
    assert.ok(state.targetMs);
    assert.equal(state.attempts, 0);

    const initialTarget = state.targetMs;
    const initialMsgId = state.messageId;

    // Running again on the same day should preserve targetMs and messageId
    ensureDayPlan(state, fixedNow + 5000, 3000);
    assert.equal(state.targetMs, initialTarget);
    assert.equal(state.messageId, initialMsgId);

    // Advancing to next day generates fresh plan
    const nextDay = Date.parse('2026-11-10T00:05:00.000+07:00');
    ensureDayPlan(state, nextDay, 3000);
    assert.equal(state.day, '2026-11-10');
    assert.notEqual(state.messageId, initialMsgId);
});

test('state: acquireLock and releaseLock manage single-instance PID locking', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-test-'));
    const lockFile = path.join(tempDir, 'test.lock');

    try {
        const acquired = await acquireLock(lockFile);
        assert.equal(acquired, true);

        // Same process can re-acquire or another process check
        const second = await acquireLock(lockFile);
        assert.equal(second, true); // Same PID

        await releaseLock(lockFile);
        assert.equal(fs.existsSync(lockFile), false);
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
