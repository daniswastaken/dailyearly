const {
    default: makeWASocket,
    DisconnectReason,
    fetchLatestWaWebVersion,
    makeCacheableSignalKeyStore,
    Browsers,
    proto
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const { useAtomicAuthState } = require('./auth-state');
const { AUTH_DIR, TIMEOUTS } = require('./config');

/**
 * Creates and connects a WhatsApp socket session with reconnection support,
 * interactive QR scan handling, and offline settings.
 */
async function openSession({
    authDir = AUTH_DIR,
    logger,
    store,
    allowQr = false,
    timeouts = TIMEOUTS
} = {}) {
    const authLogger = logger || pino({ level: 'silent' });
    const auth = await useAtomicAuthState(authDir);

    let version;
    try {
        const v = await fetchLatestWaWebVersion({ timeout: 10000 });
        version = v.version;
    } catch {
        // Fall back to bundled version
    }

    // In interactive login mode, allow up to 5 minutes for the user to scan the QR
    const maxConnectTimeout = allowQr ? 300_000 : (timeouts.connect || 60_000);

    return new Promise((resolve, reject) => {
        let currentSock = null;
        let isResolved = false;
        let settleTimeout = null;
        let overallTimer = null;
        let qrInactivityTimer = null;

        const cleanupTimers = () => {
            if (settleTimeout) clearTimeout(settleTimeout);
            if (overallTimer) clearTimeout(overallTimer);
            if (qrInactivityTimer) clearTimeout(qrInactivityTimer);
        };

        const createSocket = () => {
            if (isResolved) return;

            const sock = makeWASocket({
                version,
                logger: authLogger,
                auth: {
                    creds: auth.state.creds,
                    keys: makeCacheableSignalKeyStore(auth.state.keys, authLogger)
                },
                browser: Browsers.ubuntu('Chrome'),
                markOnlineOnConnect: false,
                syncFullHistory: false,
                shouldSyncHistoryMessage: ({ syncType }) => {
                    // Do not fetch heavy full chat history, but allow initial/recent sync for contacts and LID mappings
                    return syncType !== proto.HistorySync.HistorySyncType.FULL;
                },
                getMessage: store ? (key) => store.getMessage(key) : undefined,
                defaultQueryTimeoutMs: 120_000,
                connectTimeoutMs: 60_000,
            });

            currentSock = sock;

            sock.ev.on('creds.update', () => {
                auth.saveCreds().catch(err => {
                    console.error('❌ Failed to save credentials:', err.message);
                });
            });

            sock.ev.on('connection.update', (update) => {
                if (currentSock !== sock || isResolved) return;
                const { connection, lastDisconnect, qr, receivedPendingNotifications } = update;

                if (qr) {
                    if (allowQr) {
                        console.log('\n📱 Scan the QR code below in WhatsApp (Linked Devices):');
                        qrcode.generate(qr, { small: true });
                        // Reset QR inactivity timer (allow 90s per QR refresh)
                        if (qrInactivityTimer) clearTimeout(qrInactivityTimer);
                        qrInactivityTimer = setTimeout(() => {
                            if (!isResolved) {
                                finishWithError(new Error('QR scanning timed out due to inactivity'));
                            }
                        }, 90_000);
                    } else {
                        const err = new Error('Authentication required: session is unlinked or logged out');
                        err.code = 'LOGGED_OUT';
                        finishWithError(err);
                        return;
                    }
                }

                if (connection === 'close') {
                    const statusCode = lastDisconnect?.error?.output?.statusCode;
                    const isLoggedOut = statusCode === DisconnectReason.loggedOut;

                    if (isLoggedOut) {
                        const err = new Error('Device logged out. Re-authentication required');
                        err.code = 'LOGGED_OUT';
                        finishWithError(err);
                        return;
                    }

                    // Reconnect on temporary disconnects (e.g. 515 restartRequired after QR scan)
                    const isRestartRequired = statusCode === DisconnectReason.restartRequired || statusCode === 515;
                    if (isRestartRequired) {
                        console.log('🔄 QR code scanned! Initializing secure session...');
                    } else {
                        console.log(`🔌 Connection closed (${statusCode || 'unknown'}). Reconnecting in 2s...`);
                    }

                    setTimeout(() => {
                        if (!isResolved) {
                            try { sock.end(undefined); } catch {}
                            createSocket();
                        }
                    }, 2000);

                } else if (connection === 'open') {
                    console.log('🤝 WhatsApp connection opened!');
                    if (qrInactivityTimer) clearTimeout(qrInactivityTimer);

                    // Settle within 3s or when pending notifications are received
                    settleTimeout = setTimeout(() => {
                        finishSuccess(sock);
                    }, 3000);
                }

                if (receivedPendingNotifications && connection !== 'close') {
                    finishSuccess(sock);
                }
            });
        };

        const finishSuccess = async (sock) => {
            if (isResolved) return;
            isResolved = true;
            cleanupTimers();

            // Ensure device presence is marked offline
            await sock.sendPresenceUpdate('unavailable').catch(() => {});

            const close = async () => {
                try {
                    sock.end(undefined);
                    await auth.flush();
                } catch (err) {
                    console.warn('⚠️ Error during session close:', err.message);
                }
            };

            resolve({
                sock,
                auth,
                close
            });
        };

        const finishWithError = async (err) => {
            if (isResolved) return;
            isResolved = true;
            cleanupTimers();

            if (currentSock) {
                try { currentSock.end(undefined); } catch {}
            }
            try { await auth.flush(); } catch {}
            reject(err);
        };

        overallTimer = setTimeout(() => {
            const err = new Error(`Connection timed out after ${maxConnectTimeout}ms`);
            err.code = 'TIMEOUT';
            finishWithError(err);
        }, maxConnectTimeout);

        createSocket();
    });
}

/**
 * Listens for server ACK for a specific messageId.
 * Resolves on success; rejects on server error attribute or timeout.
 */
function waitForServerAck(sock, messageId, timeoutMs = TIMEOUTS.ack) {
    return new Promise((resolve, reject) => {
        let timer = null;

        const onAckStanza = (node) => {
            if (node?.attrs?.id === messageId) {
                cleanup();
                if (node.attrs.error) {
                    reject(new Error(`Server NACK for message ${messageId} with error code: ${node.attrs.error}`));
                } else {
                    resolve(node);
                }
            }
        };

        const onMessagesUpdate = (updates) => {
            if (!Array.isArray(updates)) return;
            for (const item of updates) {
                if (item.key?.id === messageId) {
                    const status = item.update?.status;
                    // Status 2 is SERVER_ACK, 3 is DELIVERY_ACK, 4 is READ
                    if (status && status >= (proto.WebMessageInfo?.Status?.SERVER_ACK || 2)) {
                        cleanup();
                        resolve(item);
                        return;
                    }
                }
            }
        };

        const cleanup = () => {
            if (timer) clearTimeout(timer);
            if (sock?.ws && sock.ws.off) {
                sock.ws.off('CB:ack,class:message', onAckStanza);
            }
            if (sock?.ev && sock.ev.off) {
                sock.ev.off('messages.update', onMessagesUpdate);
            }
        };

        if (sock?.ws && sock.ws.on) {
            sock.ws.on('CB:ack,class:message', onAckStanza);
        }
        if (sock?.ev && sock.ev.on) {
            sock.ev.on('messages.update', onMessagesUpdate);
        }

        timer = setTimeout(() => {
            cleanup();
            reject(new Error(`Server ACK timed out after ${timeoutMs}ms for message ${messageId}`));
        }, timeoutMs);
    });
}

module.exports = {
    openSession,
    waitForServerAck
};
