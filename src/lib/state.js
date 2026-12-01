const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { STATE_FILE, LOCK_FILE } = require('./config');
const { wibDate, wibMidnightMs, getJitterMs } = require('./time');

const generateMessageID = () => '3EB0' + crypto.randomBytes(18).toString('hex').toUpperCase();

/**
 * Safely writes data to a file atomically via temp file + sync + rename.
 */
async function writeAtomic(filePath, data) {
    const dir = path.dirname(filePath);
    await fs.promises.mkdir(dir, { recursive: true });
    const tmpPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    const content = typeof data === 'string' ? data : JSON.stringify(data, null, 2);

    const fd = await fs.promises.open(tmpPath, 'w');
    try {
        await fd.writeFile(content, 'utf8');
        await fd.sync();
    } finally {
        await fd.close();
    }

    let retries = 5;
    while (retries > 0) {
        try {
            await fs.promises.rename(tmpPath, filePath);
            return;
        } catch (err) {
            retries--;
            if (retries === 0) {
                try {
                    await fs.promises.unlink(filePath).catch(() => {});
                    await fs.promises.rename(tmpPath, filePath);
                    return;
                } catch (finalErr) {
                    await fs.promises.unlink(tmpPath).catch(() => {});
                    throw finalErr;
                }
            }
            await new Promise(r => setTimeout(r, 25));
        }
    }
}

/**
 * Reads JSON file safely, returning fallback if missing or invalid.
 */
async function readJsonSafe(filePath, fallback = {}) {
    try {
        const text = await fs.promises.readFile(filePath, 'utf8');
        return JSON.parse(text);
    } catch {
        return fallback;
    }
}

function getDefaultState() {
    return {
        day: null,
        targetMs: null,
        jitterMs: 0,
        messageId: null,
        attempts: 0,
        lastAttemptMs: null,
        lastError: null,
        lastSuccessDate: null,
        lastSuccessMs: null,
        followUpDoneDate: null
    };
}

/**
 * Loads current state from state.json.
 */
async function loadState(filePath = STATE_FILE) {
    const data = await readJsonSafe(filePath, null);
    if (!data || typeof data !== 'object') {
        return getDefaultState();
    }
    return {
        ...getDefaultState(),
        ...data
    };
}

/**
 * Saves state atomically.
 */
async function saveState(state, filePath = STATE_FILE) {
    await writeAtomic(filePath, state);
}

/**
 * Ensures a day plan exists for today (WIB).
 * If state is empty or from a previous day, sets up target time, jitter, and fresh messageId.
 */
function ensureDayPlan(state, nowMs = Date.now(), maxJitterMs) {
    const today = wibDate(nowMs);
    if (state.day === today && state.targetMs && state.messageId) {
        return state;
    }

    const midnightMs = wibMidnightMs(today);
    const jitter = getJitterMs(maxJitterMs);
    const targetMs = midnightMs + jitter;

    state.day = today;
    state.targetMs = targetMs;
    state.jitterMs = jitter;
    state.messageId = generateMessageID();
    state.attempts = 0;
    state.lastAttemptMs = null;
    state.lastError = null;

    return state;
}

/**
 * Simple process lock management to prevent multiple instances from running concurrently.
 */
async function acquireLock(lockPath = LOCK_FILE) {
    await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });
    try {
        const existing = await fs.promises.readFile(lockPath, 'utf8');
        const { pid } = JSON.parse(existing);
        if (pid && pid !== process.pid) {
            // Check if process is still alive
            try {
                process.kill(pid, 0);
                // Still running
                return false;
            } catch {
                // Stale lock from dead process; we can acquire
            }
        }
    } catch {
        // No valid lock file exists
    }

    await writeAtomic(lockPath, { pid: process.pid, acquiredAt: new Date().toISOString() });
    return true;
}

async function releaseLock(lockPath = LOCK_FILE) {
    try {
        const existing = await fs.promises.readFile(lockPath, 'utf8');
        const { pid } = JSON.parse(existing);
        if (pid === process.pid) {
            await fs.promises.unlink(lockPath);
        }
    } catch {
        // Ignore errors if already released or missing
    }
}

module.exports = {
    writeAtomic,
    readJsonSafe,
    loadState,
    saveState,
    ensureDayPlan,
    acquireLock,
    releaseLock,
    getDefaultState
};
