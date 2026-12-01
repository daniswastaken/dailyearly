const test = require('node:test');
const assert = require('node:assert/strict');
const { decideAction } = require('../src/scheduler');
const { getDefaultState, ensureDayPlan } = require('../src/lib/state');
const { wibMidnightMs, endOfWibDayMs } = require('../src/lib/time');
const config = require('../src/lib/config');

test('scheduler: returns idle if child job is currently running', () => {
    const state = getDefaultState();
    const result = decideAction(state, Date.now(), true);
    assert.equal(result.action, 'idle');
    assert.equal(result.reason, 'Job is currently running');
});

test('scheduler: idle before scheduled target, post when target arrives', () => {
    const today = '2026-11-09';
    const midnight = wibMidnightMs(today);
    const nowBefore = midnight + 10 * 60 * 1000; // 00:10 WIB

    const state = getDefaultState();
    state.day = today;
    state.targetMs = midnight + 30 * 60 * 1000; // scheduled for 00:30 WIB
    state.messageId = 'TEST_MSG_ID';

    // 1. At 00:10 WIB (before 00:30 WIB) -> idle
    const beforeResult = decideAction(state, nowBefore, false);
    assert.equal(beforeResult.action, 'idle');
    assert.ok(beforeResult.reason.includes('Waiting for scheduled target'));

    // 2. At 00:30 WIB (target reached) -> post
    const nowTarget = state.targetMs;
    const postResult = decideAction(state, nowTarget, false);
    assert.equal(postResult.action, 'post');
});

test('scheduler: respects backoff table after failed attempts', () => {
    const today = '2026-11-09';
    const midnight = wibMidnightMs(today);
    const targetMs = midnight + 10 * 60 * 1000;

    const state = getDefaultState();
    state.day = today;
    state.targetMs = targetMs;
    state.messageId = 'TEST_MSG_ID';
    state.attempts = 1; // 1 attempt failed, backoff is 60_000 ms (1 min)
    state.lastAttemptMs = targetMs;

    // At 30 seconds after attempt (still in 60s backoff) -> idle
    const inBackoffResult = decideAction(state, targetMs + 30_000, false);
    assert.equal(inBackoffResult.action, 'idle');
    assert.ok(inBackoffResult.reason.includes('In retry backoff'));

    // At 61 seconds after attempt (backoff expired) -> post
    const retryResult = decideAction(state, targetMs + 61_000, false);
    assert.equal(retryResult.action, 'post');
});

test('scheduler: handles successful post and +45m follow-up window', () => {
    const today = '2026-11-09';
    const midnight = wibMidnightMs(today);
    const postTime = midnight + 15 * 60 * 1000; // 00:15 WIB

    const state = getDefaultState();
    state.day = today;
    state.lastSuccessDate = today;
    state.lastSuccessMs = postTime;
    state.followUpDoneDate = null;

    // 1. Immediately after post -> idle (already posted)
    const afterPost = decideAction(state, postTime + 5000, false);
    assert.equal(afterPost.action, 'idle');
    assert.ok(afterPost.reason.includes('already posted'));

    // 2. At +44 min (not yet 45m) -> idle
    const at44m = postTime + (44 * 60 * 1000);
    const res44 = decideAction(state, at44m, false);
    assert.equal(res44.action, 'idle');

    // 3. At +45 min -> follow-up
    const at45m = postTime + (45 * 60 * 1000);
    const res45 = decideAction(state, at45m, false);
    assert.equal(res45.action, 'follow-up');

    // 4. Once follow-up is recorded as done -> idle
    state.followUpDoneDate = today;
    const afterFollowUp = decideAction(state, at45m + 1000, false);
    assert.equal(afterFollowUp.action, 'idle');
});

test('scheduler: rollover from today to next day creates fresh day plan', () => {
    const today = '2026-11-09';
    const midnightToday = wibMidnightMs(today);

    const state = getDefaultState();
    state.day = today;
    state.targetMs = midnightToday + 1000;
    state.lastSuccessDate = today;

    // Succeeded today
    const resToday = decideAction(state, midnightToday + 5000, false);
    assert.equal(resToday.action, 'idle');
    assert.ok(resToday.reason.includes('already posted'));

    // Rollover to next day at 00:00:01 WIB
    const nextDay = '2026-11-10';
    const midnightTomorrow = wibMidnightMs(nextDay);
    const resTomorrow = decideAction(state, midnightTomorrow + 1, false);

    assert.equal(state.day, nextDay);
    assert.notEqual(state.lastSuccessDate, nextDay);
});
