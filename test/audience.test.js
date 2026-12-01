const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');
const {
    normalizeContactJid,
    getContactsFromAuthDir,
    resolveAudience
} = require('../src/lib/audience');

test('audience: normalizeContactJid correctly normalises numbers and JIDs', () => {
    assert.equal(normalizeContactJid({ id: '62811112222:0@s.whatsapp.net' }), '62811112222@s.whatsapp.net');
    assert.equal(normalizeContactJid({ id: '62811112222@s.whatsapp.net' }), '62811112222@s.whatsapp.net');
    assert.equal(normalizeContactJid({ phoneNumber: '62833334444' }), '62833334444@s.whatsapp.net');
    assert.equal(normalizeContactJid(null), null);
    assert.equal(normalizeContactJid({}), null);
});

test('audience: getContactsFromAuthDir extracts phone numbers from lid-mapping files', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-lid-'));
    try {
        fs.writeFileSync(path.join(tempDir, 'lid-mapping-6281234567.json'), '{}');
        fs.writeFileSync(path.join(tempDir, 'lid-mapping-6289999888.json'), '{}');
        fs.writeFileSync(path.join(tempDir, 'lid-mapping-reverse-1234.json'), '{}'); // Ignored
        fs.writeFileSync(path.join(tempDir, 'creds.json'), '{}'); // Ignored

        const list = getContactsFromAuthDir(tempDir);
        assert.equal(list.length, 2);
        assert.ok(list.includes('6281234567@s.whatsapp.net'));
        assert.ok(list.includes('6289999888@s.whatsapp.net'));
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test('audience: resolveAudience pulls live snapshot and updates cache', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aud-test-'));
    const cacheFile = path.join(tempDir, 'audience.json');

    const ev = new EventEmitter();
    const fakeSock = {
        ev,
        user: { id: '6280000000:1@s.whatsapp.net' },
        resyncAppState: async (collections, force) => {
            // Emit contacts
            ev.emit('contacts.upsert', [
                { id: '628111@s.whatsapp.net', name: 'Alice' },
                { id: '628222@s.whatsapp.net', name: 'Bob' }
            ]);
        }
    };
    const fakeKeys = {
        set: async () => {}
    };

    try {
        const result = await resolveAudience({
            sock: fakeSock,
            authKeys: fakeKeys,
            cacheFile,
            timeoutMs: 1000
        });

        assert.equal(result.source, 'fresh');
        assert.ok(result.jids.includes('628111@s.whatsapp.net'));
        assert.ok(result.jids.includes('628222@s.whatsapp.net'));
        assert.ok(result.jids.includes('6280000000@s.whatsapp.net')); // Self included
        assert.equal(result.count, 3);

        // Check cache file (Alice, Bob, and Self)
        const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        assert.equal(cached.count, 3);
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test('audience: resolveAudience falls back to cache on timeout/failure', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aud-fallback-'));
    const cacheFile = path.join(tempDir, 'audience.json');

    // Prepopulate cache
    fs.writeFileSync(cacheFile, JSON.stringify({
        timestamp: Date.now(),
        count: 2,
        jids: ['628333@s.whatsapp.net', '628444@s.whatsapp.net']
    }));

    const ev = new EventEmitter();
    const fakeSock = {
        ev,
        user: { id: '6280000000:1@s.whatsapp.net' },
        resyncAppState: async () => {
            throw new Error('Connection lost during sync');
        }
    };
    const fakeKeys = { set: async () => {} };

    try {
        const result = await resolveAudience({
            sock: fakeSock,
            authKeys: fakeKeys,
            cacheFile,
            timeoutMs: 500
        });

        assert.equal(result.source, 'cached fallback');
        assert.ok(result.jids.includes('628333@s.whatsapp.net'));
        assert.ok(result.jids.includes('628444@s.whatsapp.net'));
        assert.ok(result.jids.includes('6280000000@s.whatsapp.net')); // Self included
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
