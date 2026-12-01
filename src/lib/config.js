const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const STATE_DIR = path.join(PROJECT_ROOT, 'state');
const LOGS_DIR = path.join(PROJECT_ROOT, 'logs');

const jitterMinutes = process.env.JITTER_MINUTES !== undefined
    ? Math.max(0, parseInt(process.env.JITTER_MINUTES, 10) || 0)
    : 60;

module.exports = {
    PROJECT_ROOT,
    AUTH_DIR: process.env.AUTH_DIR || path.join(PROJECT_ROOT, '.baileys_auth'),
    AUTH_BACKUP_DIR: path.join(PROJECT_ROOT, '.baileys_auth.bak'),
    STATE_DIR,
    STATE_FILE: path.join(STATE_DIR, 'state.json'),
    LOCK_FILE: path.join(STATE_DIR, 'scheduler.lock'),
    SENT_MESSAGES_FILE: path.join(STATE_DIR, 'sent-messages.json'),
    AUDIENCE_CACHE_FILE: path.join(STATE_DIR, 'audience.json'),
    LOGS_DIR,
    GENERATOR_SCRIPT: path.join(PROJECT_ROOT, 'src', 'generate.js'),
    FINAL_IMAGE_PATH: path.join(PROJECT_ROOT, 'final_status.jpg'),

    TIMEZONE: 'Asia/Jakarta',
    JITTER_WINDOW_MS: jitterMinutes * 60 * 1000,

    TIMEOUTS: {
        generator: 120_000,
        connect: 60_000,
        ready: 90_000,
        contactSync: 45_000,
        send: 180_000,
        ack: 180_000,
        jobMax: 600_000, // 10 min hard job timeout
    },

    DURATIONS: {
        lingerMs: 180_000, // 3 min linger to answer decryption retries
        followUpDelayMs: 45 * 60 * 1000, // +45 min
        followUpDurationMs: 120_000, // 2 min session
    },

    RETRY_BACKOFF_MS: [
        60_000,       // 1 min
        120_000,      // 2 min
        300_000,      // 5 min
        600_000       // 10 min, then repeats 10 min
    ],

    SCHEDULER_TICK_MS: 30_000,

    EXIT_CODES: {
        SUCCESS: 0,
        RETRYABLE: 10,
        LOGGED_OUT: 20,
        FATAL: 1
    }
};
