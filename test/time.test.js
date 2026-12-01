const test = require('node:test');
const assert = require('node:assert/strict');
const {
    wibDate,
    wibMidnightMs,
    endOfWibDayMs,
    formatWibDateTime,
    getJitterMs,
    getBackoffMs
} = require('../src/lib/time');

test('time: wibDate formats correctly in Asia/Jakarta independent of host timezone', () => {
    // 2026-11-08 16:59:59 UTC = 2026-11-08 23:59:59 WIB
    const t1 = Date.parse('2026-11-08T16:59:59.000Z');
    assert.equal(wibDate(t1), '2026-11-08');

    // 2026-11-08 17:00:00 UTC = 2026-11-09 00:00:00 WIB
    const t2 = Date.parse('2026-11-08T17:00:00.000Z');
    assert.equal(wibDate(t2), '2026-11-09');
});

test('time: wibMidnightMs parses YYYY-MM-DD to exact WIB midnight', () => {
    const ms = wibMidnightMs('2026-11-09');
    assert.equal(new Date(ms).toISOString(), '2026-11-08T17:00:00.000Z');
});

test('time: endOfWibDayMs parses YYYY-MM-DD to exact WIB 23:59:59.999', () => {
    const ms = endOfWibDayMs('2026-11-09');
    assert.equal(new Date(ms).toISOString(), '2026-11-09T16:59:59.999Z');
});

test('time: formatWibDateTime produces formatted string ending with WIB', () => {
    const ms = Date.parse('2026-11-08T17:00:00.000Z');
    const str = formatWibDateTime(ms);
    assert.ok(str.includes('WIB'));
    assert.ok(str.includes('2026'));
    assert.ok(str.includes('00:00:00'));
});

test('time: getJitterMs stays within [0, max]', () => {
    for (let i = 0; i < 50; i++) {
        const j = getJitterMs(1000);
        assert.ok(j >= 0 && j <= 1000);
    }
});

test('time: getBackoffMs returns values according to attempt', () => {
    assert.equal(getBackoffMs(0), 0);
    assert.equal(getBackoffMs(1), 60_000);
    assert.equal(getBackoffMs(2), 120_000);
    assert.equal(getBackoffMs(3), 300_000);
    assert.equal(getBackoffMs(4), 600_000);
    assert.equal(getBackoffMs(5), 600_000); // capped at last
});
