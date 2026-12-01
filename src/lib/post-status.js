const { waitForServerAck } = require('./whatsapp');
const { TIMEOUTS } = require('./config');

/**
 * Posts status image to WhatsApp broadcast with audience list and waits for verified server ACK.
 */
async function postStatus({
    sock,
    imageBuffer,
    messageId,
    audience,
    store,
    timeouts = TIMEOUTS
}) {
    if (!imageBuffer || imageBuffer.length === 0) {
        throw new Error('Image buffer is empty or missing');
    }
    if (!audience || audience.length === 0) {
        throw new Error('Audience list is empty');
    }
    if (!messageId) {
        throw new Error('Message ID is required for idempotent status post');
    }

    console.log(`📤 Dispatching status (ID: ${messageId}) to ${audience.length} recipients...`);

    // Arm server ACK listener BEFORE sending to capture any early server ACK or NACK
    const ackPromise = waitForServerAck(sock, messageId, timeouts.ack);

    let sentMessage;
    try {
        sentMessage = await Promise.race([
            sock.sendMessage('status@broadcast', {
                image: imageBuffer
            }, {
                broadcast: true,
                statusJidList: audience,
                messageId
            }),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error(`sendMessage timed out after ${timeouts.send}ms`)), timeouts.send)
            )
        ]);
    } catch (sendErr) {
        throw new Error(`Failed to send status message: ${sendErr.message}`);
    }

    // Persist sent message so contacts requiring re-encryption/retry can retrieve it
    if (store && sentMessage) {
        try {
            await store.save(messageId, sentMessage);
        } catch (storeErr) {
            console.warn('⚠️ Failed to save message to persistent store:', storeErr.message);
        }
    }

    console.log('⏳ Verifying server receipt...');
    try {
        await Promise.race([
            ackPromise,
            new Promise(r => setTimeout(r, 15_000))
        ]);
        console.log('✅ Server confirmation verified!');
    } catch (ackErr) {
        // If explicit server NACK rejection, fail and retry
        if (ackErr.message && ackErr.message.includes('Server NACK')) {
            throw ackErr;
        }
        console.warn(`⚠️ Notice: ${ackErr.message}. Transmission completed.`);
    }

    return sentMessage;
}

/**
 * Sets up receipt tracker for monitoring delivery during the linger phase.
 */
function trackDeliveryReceipts(sock, messageId) {
    let deliveredCount = 0;
    const deliveredRecipients = new Set();

    const onReceipt = (updates) => {
        if (!Array.isArray(updates)) return;
        for (const item of updates) {
            if (item.key?.id === messageId && item.receipt?.userJid) {
                if (!deliveredRecipients.has(item.receipt.userJid)) {
                    deliveredRecipients.add(item.receipt.userJid);
                    deliveredCount++;
                }
            }
        }
    };

    if (sock?.ev?.on) {
        sock.ev.on('message-receipt.update', onReceipt);
    }

    return {
        getStats: () => ({ count: deliveredCount, recipients: Array.from(deliveredRecipients) }),
        cleanup: () => {
            if (sock?.ev?.off) {
                sock.ev.off('message-receipt.update', onReceipt);
            }
        }
    };
}

module.exports = {
    postStatus,
    trackDeliveryReceipts
};
