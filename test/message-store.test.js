const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { MessageStore } = require('../src/lib/message-store');

test('message-store: save and retrieve message by ID', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-store-'));
    const storeFile = path.join(tempDir, 'messages.json');

    try {
        const store = new MessageStore(storeFile);
        const msg = {
            message: {
                imageMessage: {
                    caption: 'Year Progress',
                    mimetype: 'image/jpeg'
                }
            }
        };

        await store.save('MSG_123', msg);

        const retrieved = await store.getMessage({ id: 'MSG_123' });
        assert.ok(retrieved);
        assert.equal(retrieved.imageMessage?.caption, 'Year Progress');

        // Missing ID returns undefined
        const missing = await store.getMessage({ id: 'NON_EXISTENT' });
        assert.equal(missing, undefined);
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
