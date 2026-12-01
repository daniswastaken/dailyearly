require('dotenv').config();
process.env.TZ = 'Asia/Jakarta';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const config = require('./lib/config');
const { wibDate, formatWibDateTime, getBackoffMs, endOfWibDayMs } = require('./lib/time');
const { loadState, saveState, ensureDayPlan, acquireLock, releaseLock } = require('./lib/state');

fs.mkdirSync(config.LOGS_DIR, { recursive: true });
fs.mkdirSync(config.STATE_DIR, { recursive: true });

function getLogStream() {
    const todayStr = wibDate();
    const logFilePath = path.join(config.LOGS_DIR, `${todayStr}.log`);
    return fs.createWriteStream(logFilePath, { flags: 'a' });
}

function log(msg) {
    const time = formatWibDateTime();
    const line = `[${time}] [Scheduler] ${msg}`;
    console.log(line);
    try {
        const stream = getLogStream();
        stream.write(line + '\n');
        stream.end();
    } catch {}
}

/**
 * Pure decision function that evaluates current state and clock to determine next scheduler action.
 */
function decideAction(state, nowMs = Date.now(), isJobRunning = false) {
    if (isJobRunning) {
        return { action: 'idle', reason: 'Job is currently running' };
    }

    const today = wibDate(nowMs);

    // 1. Today already succeeded
    if (state.lastSuccessDate === today) {
        if (state.followUpDoneDate !== today && state.lastSuccessMs) {
            const followUpTarget = state.lastSuccessMs + config.DURATIONS.followUpDelayMs;
            const endOfDay = endOfWibDayMs(today);
            if (nowMs >= followUpTarget && nowMs < endOfDay) {
                return { action: 'follow-up' };
            }
        }
        return { action: 'idle', reason: `Status for today (${today}) already posted` };
    }

    // 2. Today not posted yet
    ensureDayPlan(state, nowMs, config.JITTER_WINDOW_MS);

    if (nowMs < state.targetMs) {
        return {
            action: 'idle',
            reason: `Waiting for scheduled target: ${formatWibDateTime(state.targetMs)} (jitter: ${Math.round(state.jitterMs / 1000)}s)`
        };
    }

    // Target reached; check backoff if previous attempts failed today
    if (state.attempts > 0 && state.lastAttemptMs) {
        const backoffMs = getBackoffMs(state.attempts, config.RETRY_BACKOFF_MS);
        const nextAttemptMs = state.lastAttemptMs + backoffMs;
        if (nowMs < nextAttemptMs) {
            return {
                action: 'idle',
                reason: `In retry backoff (attempt ${state.attempts}) until ${formatWibDateTime(nextAttemptMs)}`
            };
        }
    }

    return { action: 'post' };
}

let activeChild = null;
let loggedOutHalt = false;
let lastReportedReason = null;

async function runChildJob(args = []) {
    return new Promise((resolve) => {
        const scriptPath = path.join(__dirname, 'post-job.js');
        const child = spawn(process.execPath, [scriptPath, ...args], {
            cwd: config.PROJECT_ROOT,
            stdio: 'inherit',
            env: process.env
        });

        activeChild = child;

        // Hard timeout watchdog
        const watchdog = setTimeout(() => {
            log(`⚠️ Child job exceeded maximum duration of ${Math.round(config.TIMEOUTS.jobMax / 1000)}s. Terminating...`);
            child.kill('SIGTERM');
            setTimeout(() => {
                if (activeChild === child) child.kill('SIGKILL');
            }, 5000);
        }, config.TIMEOUTS.jobMax);

        child.on('close', (code, signal) => {
            clearTimeout(watchdog);
            activeChild = null;
            resolve({ code, signal });
        });

        child.on('error', (err) => {
            clearTimeout(watchdog);
            activeChild = null;
            log(`❌ Child job failed to spawn: ${err.message}`);
            resolve({ code: config.EXIT_CODES.FATAL, err });
        });
    });
}

async function tick() {
    if (loggedOutHalt) return;

    try {
        const state = await loadState();
        ensureDayPlan(state, Date.now(), config.JITTER_WINDOW_MS);
        await saveState(state);

        const decision = decideAction(state, Date.now(), Boolean(activeChild));

        if (decision.action === 'idle') {
            if (decision.reason !== lastReportedReason) {
                log(`Status: ${decision.reason}`);
                lastReportedReason = decision.reason;
            }
            return;
        }

        lastReportedReason = null;

        if (decision.action === 'post') {
            log(`⏰ Launching scheduled status post job (Day: ${state.day}, Attempt: ${state.attempts + 1})...`);
            const { code } = await runChildJob();
            log(`Child post job completed with code: ${code}`);

            if (code === config.EXIT_CODES.LOGGED_OUT) {
                loggedOutHalt = true;
                log('🚨 Session logged out. Scheduler paused until re-authentication. Run: npm run login');
            }
        } else if (decision.action === 'follow-up') {
            log('🔄 Launching follow-up session job (+45 min)...');
            const { code } = await runChildJob(['--follow-up']);
            log(`Follow-up job completed with code: ${code}`);
        }
    } catch (err) {
        log(`❌ Error in scheduler tick: ${err.message}`);
    }
}

async function start() {
    log('🚀 DailyEarly scheduler starting up...');

    const acquired = await acquireLock();
    if (!acquired) {
        console.error('❌ Another instance of DailyEarly scheduler is already running. Exiting.');
        process.exit(1);
    }

    const state = await loadState();
    ensureDayPlan(state, Date.now(), config.JITTER_WINDOW_MS);
    await saveState(state);

    log(`📅 Initialized for ${state.day}. Target post time: ${formatWibDateTime(state.targetMs)}`);

    const cleanup = async () => {
        log('🛑 Shutting down scheduler gracefully...');
        if (activeChild) {
            activeChild.kill('SIGTERM');
        }
        await releaseLock();
        process.exit(0);
    };

    process.on('SIGINT', cleanup);
    process.on('SIGTERM', cleanup);

    // Initial check immediately
    await tick();

    // Recurring clock tick
    setInterval(tick, config.SCHEDULER_TICK_MS);
}

if (require.main === module) {
    start().catch(err => {
        console.error('Fatal scheduler crash:', err);
        process.exit(1);
    });
}

module.exports = {
    decideAction,
    start
};
