const { JITTER_WINDOW_MS, RETRY_BACKOFF_MS } = require('./config');

const WIB_FORMATTER = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
});

const WIB_TIME_FORMATTER = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
});

/**
 * Returns 'YYYY-MM-DD' in Asia/Jakarta timezone.
 */
function wibDate(nowMs = Date.now()) {
    return WIB_FORMATTER.format(new Date(nowMs));
}

/**
 * Returns epoch ms of 00:00:00.000 in Asia/Jakarta for dateStr ('YYYY-MM-DD').
 */
function wibMidnightMs(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        throw new Error(`Invalid date format for wibMidnightMs: "${dateStr}". Expected YYYY-MM-DD.`);
    }
    return Date.parse(`${dateStr}T00:00:00.000+07:00`);
}

/**
 * Returns epoch ms of 23:59:59.999 in Asia/Jakarta for dateStr ('YYYY-MM-DD').
 */
function endOfWibDayMs(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        throw new Error(`Invalid date format for endOfWibDayMs: "${dateStr}". Expected YYYY-MM-DD.`);
    }
    return Date.parse(`${dateStr}T23:59:59.999+07:00`);
}

/**
 * Formats a timestamp into readable WIB string.
 */
function formatWibDateTime(nowMs = Date.now()) {
    return `${WIB_TIME_FORMATTER.format(new Date(nowMs))} WIB`;
}

/**
 * Computes a random jitter in milliseconds [0, maxJitterMs].
 */
function getJitterMs(maxJitterMs = JITTER_WINDOW_MS) {
    return Math.floor(Math.random() * (maxJitterMs + 1));
}

/**
 * Gets backoff delay based on 1-based attempt count.
 */
function getBackoffMs(attemptNumber, backoffs = RETRY_BACKOFF_MS) {
    if (attemptNumber <= 0) return 0;
    const index = Math.min(attemptNumber - 1, backoffs.length - 1);
    return backoffs[index];
}

module.exports = {
    wibDate,
    wibMidnightMs,
    endOfWibDayMs,
    formatWibDateTime,
    getJitterMs,
    getBackoffMs
};
