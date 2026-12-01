require('dotenv').config();
process.env.TZ = 'Asia/Jakarta';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const pino = require('pino');

const runFile = promisify(execFile);

const config = require('./lib/config');
const { wibDate, formatWibDateTime } = require('./lib/time');
const { loadState, saveState, ensureDayPlan } = require('./lib/state');
const { MessageStore } = require('./lib/message-store');
const { openSession } = require('./lib/whatsapp');
const { resolveAudience } = require('./lib/audience');
const { postStatus, trackDeliveryReceipts } = require('./lib/post-status');

// Setup file and console logger
fs.mkdirSync(config.LOGS_DIR, { recursive: true });
fs.mkdirSync(config.STATE_DIR, { recursive: true });

const todayStr = wibDate();
const logFilePath = path.join(config.LOGS_DIR, `${todayStr}.log`);
const logStream = fs.createWriteStream(logFilePath, { flags: 'a' });

function log(msg) {
    const time = formatWibDateTime();
    const line = `[${time}] ${msg}`;
    console.log(line);
    logStream.write(line + '\n');
}

function logError(msg, err) {
    const time = formatWibDateTime();
    const detail = err ? ` - ${err.stack || err.message}` : '';
    const line = `[${time}] ❌ ${msg}${detail}`;
    console.error(line);
    logStream.write(line + '\n');
}

async function runGenerator() {
    log('🎨 Generating status image via src/generate.js...');
    const { stdout, stderr } = await runFile(process.execPath, [config.GENERATOR_SCRIPT], {
        cwd: config.PROJECT_ROOT,
        timeout: config.TIMEOUTS.generator
    });
    if (stdout && stdout.trim()) log(`[Generator] ${stdout.trim()}`);
    if (stderr && stderr.trim()) log(`[Generator Stderr] ${stderr.trim()}`);

    if (!fs.existsSync(config.FINAL_IMAGE_PATH)) {
        throw new Error(`Generated image not found at ${config.FINAL_IMAGE_PATH}`);
    }
}

async function main() {
    const args = process.argv.slice(2);
    const isForce = args.includes('--force');
    const isFollowUp = args.includes('--follow-up');
    const isLoginOnly = args.includes('--login-only');

    const state = await loadState();
    ensureDayPlan(state, Date.now(), config.JITTER_WINDOW_MS);
    await saveState(state);

    const store = new MessageStore();

    // 1. Login-only mode: interactive QR scan
    if (isLoginOnly) {
        log('🔑 Starting interactive login session...');
        let session;
        try {
            session = await openSession({
                authDir: config.AUTH_DIR,
                allowQr: true,
                store
            });
            log('✅ Authentication successful! Syncing address book and contacts (15s)...');
            await new Promise(r => setTimeout(r, 15_000));
            const audience = await resolveAudience({
                sock: session.sock,
                authKeys: session.auth.state.keys,
                authDir: config.AUTH_DIR,
                cacheFile: config.AUDIENCE_CACHE_FILE
            });
            log(`👥 Contact sync complete: found and cached ${audience.count} recipients to state/audience.json.`);
            await session.auth.backup();
            await session.close();
            process.exit(config.EXIT_CODES.SUCCESS);
        } catch (err) {
            logError('Interactive login failed', err);
            process.exit(config.EXIT_CODES.FATAL);
        }
    }

    // 2. Follow-up mode: brief reconnect to serve pending retry receipts
    if (isFollowUp) {
        const today = wibDate();
        if (state.followUpDoneDate === today && !isForce) {
            log(`Follow-up already completed for ${today}. Exiting.`);
            process.exit(config.EXIT_CODES.SUCCESS);
        }

        log(`🔄 Starting follow-up session (+45 min) to handle retry requests...`);
        let session;
        try {
            session = await openSession({
                authDir: config.AUTH_DIR,
                allowQr: false,
                store
            });
            log(`📡 Connected. Lingering for ${Math.round(config.DURATIONS.followUpDurationMs / 1000)}s...`);
            await new Promise(r => setTimeout(r, config.DURATIONS.followUpDurationMs));
            log('✅ Follow-up window ended cleanly.');
            await session.close();

            state.followUpDoneDate = today;
            await saveState(state);
            process.exit(config.EXIT_CODES.SUCCESS);
        } catch (err) {
            logError('Follow-up session error', err);
            if (session) await session.close().catch(() => {});
            process.exit(config.EXIT_CODES.RETRYABLE);
        }
    }

    // 3. Status post mode
    const today = wibDate();
    if (state.lastSuccessDate === today && !isForce) {
        log(`Status for today (${today}) has already been posted successfully. Exiting.`);
        process.exit(config.EXIT_CODES.SUCCESS);
    }

    log(`🚀 Initiating daily status post (Day: ${state.day}, Attempt: ${state.attempts + 1}, Message ID: ${state.messageId})...`);

    // Prepare image: reuse today's cached image on retries to maintain consistency
    const cachedDayImage = path.join(config.STATE_DIR, `status-${today}.jpg`);
    let imageBuffer;
    try {
        if (fs.existsSync(cachedDayImage) && !isForce) {
            log(`♻️ Reusing today's cached image: ${cachedDayImage}`);
            imageBuffer = await fs.promises.readFile(cachedDayImage);
        } else {
            await runGenerator();
            imageBuffer = await fs.promises.readFile(config.FINAL_IMAGE_PATH);
            await fs.promises.copyFile(config.FINAL_IMAGE_PATH, cachedDayImage).catch(() => {});
        }
    } catch (genErr) {
        logError('Image preparation failed', genErr);
        state.attempts++;
        state.lastAttemptMs = Date.now();
        state.lastError = `Image generation error: ${genErr.message}`;
        await saveState(state);
        process.exit(config.EXIT_CODES.RETRYABLE);
    }

    let session;
    try {
        log('🔌 Connecting to WhatsApp...');
        session = await openSession({
            authDir: config.AUTH_DIR,
            allowQr: false,
            store
        });
        log('🤝 Connected & ready (offline presence confirmed).');

        log('👥 Resolving status audience from WhatsApp address book...');
        const audience = await resolveAudience({
            sock: session.sock,
            authKeys: session.auth.state.keys,
            authDir: config.AUTH_DIR,
            cacheFile: config.AUDIENCE_CACHE_FILE,
            timeoutMs: config.TIMEOUTS.contactSync
        });
        log(`👥 Audience ready: ${audience.count} recipients (${audience.source}).`);

        // Post status
        const tracker = trackDeliveryReceipts(session.sock, state.messageId);
        await postStatus({
            sock: session.sock,
            imageBuffer,
            messageId: state.messageId,
            audience: audience.jids,
            store,
            timeouts: config.TIMEOUTS
        });

        // Update state to success immediately upon server ACK
        state.lastSuccessDate = today;
        state.lastSuccessMs = Date.now();
        state.lastError = null;
        await saveState(state);
        await session.auth.backup();
        log('🎉 Status posted successfully! Server ACK confirmed and state recorded.');

        // Linger phase to serve retry decryption receipts
        log(`⏳ Lingering for ${Math.round(config.DURATIONS.lingerMs / 1000)}s to serve decryption receipts...`);
        const lingerStart = Date.now();
        while (Date.now() - lingerStart < config.DURATIONS.lingerMs) {
            await new Promise(r => setTimeout(r, 30_000));
            const stats = tracker.getStats();
            log(`📊 Live delivery receipts: ${stats.count} of ${audience.count} recipient devices have received the status so far.`);
        }
        tracker.cleanup();

        log('🔒 Closing session gracefully.');
        await session.close();
        log('✨ Post job finished successfully.');
        process.exit(config.EXIT_CODES.SUCCESS);

    } catch (err) {
        logError('Status post job failed', err);
        if (session) {
            await session.close().catch(() => {});
        }

        if (err.code === 'LOGGED_OUT') {
            log('🚨 Session logged out or unlinked. Re-link required via: npm run login');
            process.exit(config.EXIT_CODES.LOGGED_OUT);
        }

        state.attempts++;
        state.lastAttemptMs = Date.now();
        state.lastError = err.message;
        await saveState(state);
        process.exit(config.EXIT_CODES.RETRYABLE);
    }
}

main().catch(err => {
    logError('Unhandled fatal error in post-job', err);
    process.exit(config.EXIT_CODES.FATAL);
});
