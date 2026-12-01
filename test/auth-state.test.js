const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
    useAtomicAuthState,
    backupAuth,
    restoreIfCorrupt
} = require('../src/lib/auth-state');

test('auth-state: read, write and flush credentials and keys', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-test-'));

    try {
        const auth = await useAtomicAuthState(tempDir);
        assert.ok(auth.state.creds);

        // Modify creds
        auth.state.creds.me = { id: '6281234567@s.whatsapp.net', name: 'Tester' };
        await auth.saveCreds();

        // Write a key
        await auth.state.keys.set({
            'session': {
                'item-1': { key: 'secret' }
            }
        });
        await auth.flush();

        // Read key back
        const keys = await auth.state.keys.get('session', ['item-1']);
        assert.deepEqual(keys['item-1'], { key: 'secret' });

        // Verify file exists
        assert.ok(fs.existsSync(path.join(tempDir, 'creds.json')));
        assert.ok(fs.existsSync(path.join(tempDir, 'session-item-1.json')));
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test('auth-state: backup and restore on corruption', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-corrupt-'));
    const authDir = path.join(tempDir, 'auth');
    const backupDir = path.join(tempDir, 'backup');

    try {
        const auth = await useAtomicAuthState(authDir);
        auth.state.creds.me = { id: '6281234567@s.whatsapp.net' };
        await auth.saveCreds();
        await auth.flush();

        await backupAuth(authDir, backupDir);
        assert.ok(fs.existsSync(path.join(backupDir, 'creds.json')));

        // Intentionally corrupt creds.json in authDir
        fs.writeFileSync(path.join(authDir, 'creds.json'), 'CORRUPTED_JSON{{');

        const restored = await restoreIfCorrupt(authDir, backupDir);
        assert.equal(restored, true);

        // Verify valid json is back
        const content = JSON.parse(fs.readFileSync(path.join(authDir, 'creds.json'), 'utf8'));
        assert.equal(content.me?.id, '6281234567@s.whatsapp.net');
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
