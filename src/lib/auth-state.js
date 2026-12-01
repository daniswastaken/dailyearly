const fs = require('fs');
const path = require('path');
const { Mutex } = require('async-mutex');
const { BufferJSON, initAuthCreds, proto } = require('@whiskeysockets/baileys');
const { writeAtomic, readJsonSafe } = require('./state');
const { AUTH_BACKUP_DIR } = require('./config');

const fileLocks = new Map();

function getFileLock(filePath) {
    let mutex = fileLocks.get(filePath);
    if (!mutex) {
        mutex = new Mutex();
        fileLocks.set(filePath, mutex);
    }
    return mutex;
}

const fixFileName = (file) => file?.replace(/\//g, '__')?.replace(/:/g, '-');

/**
 * Checks if creds.json in authFolder is valid; if corrupt and a backup exists, restores it.
 */
async function restoreIfCorrupt(authFolder, backupFolder = AUTH_BACKUP_DIR) {
    const credsPath = path.join(authFolder, 'creds.json');
    let isCorrupt = false;
    try {
        if (fs.existsSync(credsPath)) {
            const content = await fs.promises.readFile(credsPath, 'utf8');
            JSON.parse(content, BufferJSON.reviver);
        }
    } catch {
        isCorrupt = true;
    }

    if (isCorrupt && fs.existsSync(backupFolder)) {
        console.warn('⚠️ creds.json is corrupt. Restoring auth from backup directory...');
        await fs.promises.cp(backupFolder, authFolder, { recursive: true, force: true });
        return true;
    }
    return false;
}

/**
 * Creates a backup of the auth folder.
 */
async function backupAuth(authFolder, backupFolder = AUTH_BACKUP_DIR) {
    if (!fs.existsSync(authFolder)) return;
    await fs.promises.mkdir(backupFolder, { recursive: true });
    await fs.promises.cp(authFolder, backupFolder, { recursive: true, force: true });
}

/**
 * Atomic multi-file auth state provider for Baileys.
 * Fully compatible with standard useMultiFileAuthState files while ensuring crash resilience.
 */
async function useAtomicAuthState(folder) {
    await fs.promises.mkdir(folder, { recursive: true });
    await restoreIfCorrupt(folder);

    const pendingWrites = new Set();

    const writeData = async (data, file) => {
        const filePath = path.join(folder, fixFileName(file));
        const mutex = getFileLock(filePath);
        const task = mutex.acquire().then(async (release) => {
            try {
                const serialized = JSON.stringify(data, BufferJSON.replacer);
                await writeAtomic(filePath, serialized);
            } finally {
                release();
            }
        });

        pendingWrites.add(task);
        try {
            await task;
        } finally {
            pendingWrites.delete(task);
        }
    };

    const readData = async (file) => {
        const filePath = path.join(folder, fixFileName(file));
        const mutex = getFileLock(filePath);
        return mutex.acquire().then(async (release) => {
            try {
                const data = await fs.promises.readFile(filePath, { encoding: 'utf-8' });
                return JSON.parse(data, BufferJSON.reviver);
            } catch {
                return null;
            } finally {
                release();
            }
        });
    };

    const removeData = async (file) => {
        const filePath = path.join(folder, fixFileName(file));
        const mutex = getFileLock(filePath);
        const task = mutex.acquire().then(async (release) => {
            try {
                await fs.promises.unlink(filePath).catch(() => {});
            } finally {
                release();
            }
        });

        pendingWrites.add(task);
        try {
            await task;
        } finally {
            pendingWrites.delete(task);
        }
    };

    const creds = (await readData('creds.json')) || initAuthCreds();

    const flush = async () => {
        while (pendingWrites.size > 0) {
            await Promise.all(Array.from(pendingWrites));
        }
    };

    return {
        state: {
            creds,
            keys: {
                get: async (type, ids) => {
                    const data = {};
                    await Promise.all(ids.map(async (id) => {
                        let value = await readData(`${type}-${id}.json`);
                        if (type === 'app-state-sync-key' && value) {
                            value = proto.Message.AppStateSyncKeyData.fromObject(value);
                        }
                        data[id] = value;
                    }));
                    return data;
                },
                set: async (data) => {
                    const tasks = [];
                    for (const category in data) {
                        for (const id in data[category]) {
                            const value = data[category][id];
                            const file = `${category}-${id}.json`;
                            tasks.push(value ? writeData(value, file) : removeData(file));
                        }
                    }
                    await Promise.all(tasks);
                }
            }
        },
        saveCreds: async () => {
            return writeData(creds, 'creds.json');
        },
        flush,
        backup: () => backupAuth(folder),
        readData,
        writeData
    };
}

module.exports = {
    useAtomicAuthState,
    backupAuth,
    restoreIfCorrupt
};
