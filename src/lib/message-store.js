const fs = require('fs');
const { SENT_MESSAGES_FILE } = require('./config');
const { writeAtomic, readJsonSafe } = require('./state');
const { proto } = require('@whiskeysockets/baileys');

const TTL_MS = 48 * 60 * 60 * 1000; // 48 hours

class MessageStore {
    constructor(filePath = SENT_MESSAGES_FILE) {
        this.filePath = filePath;
        this.cache = new Map();
        this.loaded = false;
    }

    async load() {
        if (this.loaded) return;
        const data = await readJsonSafe(this.filePath, {});
        const now = Date.now();
        for (const [id, entry] of Object.entries(data)) {
            if (entry && entry.timestamp && now - entry.timestamp < TTL_MS) {
                this.cache.set(id, entry);
            }
        }
        this.loaded = true;
    }

    async save(messageId, waMessage) {
        await this.load();
        const messageContent = waMessage.message || waMessage;
        this.cache.set(messageId, {
            id: messageId,
            timestamp: Date.now(),
            message: messageContent
        });
        await this.flush();
    }

    async getMessage(key) {
        await this.load();
        const id = key?.id || key;
        const entry = this.cache.get(id);
        if (!entry) return undefined;
        // Convert plain object back to proto.Message if necessary
        try {
            return proto.Message.fromObject(entry.message);
        } catch {
            return entry.message;
        }
    }

    async flush() {
        const now = Date.now();
        const serializable = {};
        for (const [id, entry] of this.cache.entries()) {
            if (now - entry.timestamp < TTL_MS) {
                serializable[id] = entry;
            } else {
                this.cache.delete(id);
            }
        }
        await writeAtomic(this.filePath, serializable);
    }
}

module.exports = {
    MessageStore
};
