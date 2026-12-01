const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { postStatus, trackDeliveryReceipts } = require('../src/lib/post-status');

test('post-status: validates required inputs', async () => {
    const fakeSock = {};
    await assert.rejects(
        () => postStatus({ sock: fakeSock, imageBuffer: null, messageId: '1', audience: ['a@s.whatsapp.net'] }),
        /Image buffer is empty/
    );

    await assert.rejects(
        () => postStatus({ sock: fakeSock, imageBuffer: Buffer.from('x'), messageId: '1', audience: [] }),
        /Audience list is empty/
    );

    await assert.rejects(
        () => postStatus({ sock: fakeSock, imageBuffer: Buffer.from('x'), messageId: null, audience: ['a@s.whatsapp.net'] }),
        /Message ID is required/
    );
});

test('post-status: succeeds when server ACK is verified', async () => {
    const ws = new EventEmitter();
    const ev = new EventEmitter();
    let sentId = null;

    const fakeSock = {
        ws,
        ev,
        sendMessage: async (jid, content, options) => {
            sentId = options.messageId;
            // Emit server ack via websocket stanza shortly
            setTimeout(() => {
                ws.emit('CB:ack,class:message', {
                    attrs: { id: sentId }
                });
            }, 20);
            return {
                key: { id: sentId, remoteJid: jid },
                message: content
            };
        }
    };

    const saved = [];
    const mockStore = {
        save: async (id, msg) => { saved.push({ id, msg }); }
    };

    const result = await postStatus({
        sock: fakeSock,
        imageBuffer: Buffer.from('valid-image-bytes'),
        messageId: 'MSG_TEST_999',
        audience: ['628111@s.whatsapp.net'],
        store: mockStore,
        timeouts: { send: 1000, ack: 1000 }
    });

    assert.equal(result.key.id, 'MSG_TEST_999');
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, 'MSG_TEST_999');
});

test('post-status: rejects on server NACK', async () => {
    const ws = new EventEmitter();
    const ev = new EventEmitter();

    const fakeSock = {
        ws,
        ev,
        sendMessage: async (jid, content, options) => {
            setTimeout(() => {
                ws.emit('CB:ack,class:message', {
                    attrs: { id: options.messageId, error: '500' }
                });
            }, 10);
            return { key: { id: options.messageId } };
        }
    };

    await assert.rejects(
        () => postStatus({
            sock: fakeSock,
            imageBuffer: Buffer.from('data'),
            messageId: 'MSG_FAIL',
            audience: ['628111@s.whatsapp.net'],
            timeouts: { send: 1000, ack: 500 }
        }),
        /Server NACK for message MSG_FAIL with error code: 500/
    );
});

test('post-status: trackDeliveryReceipts counts unique recipient deliveries', () => {
    const ev = new EventEmitter();
    const fakeSock = { ev };

    const tracker = trackDeliveryReceipts(fakeSock, 'MSG_123');

    ev.emit('message-receipt.update', [
        { key: { id: 'MSG_123' }, receipt: { userJid: '628111@s.whatsapp.net' } },
        { key: { id: 'MSG_123' }, receipt: { userJid: '628222@s.whatsapp.net' } },
        { key: { id: 'MSG_123' }, receipt: { userJid: '628111@s.whatsapp.net' } }, // Duplicate receipt
        { key: { id: 'OTHER_MSG' }, receipt: { userJid: '628333@s.whatsapp.net' } } // Different message
    ]);

    const stats = tracker.getStats();
    assert.equal(stats.count, 2);
    assert.ok(stats.recipients.includes('628111@s.whatsapp.net'));
    assert.ok(stats.recipients.includes('628222@s.whatsapp.net'));

    tracker.cleanup();
});
