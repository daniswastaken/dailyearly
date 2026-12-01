const fs = require('fs');
const path = require('path');
const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const { AUDIENCE_CACHE_FILE, AUTH_DIR, TIMEOUTS } = require('./config');
const { writeAtomic, readJsonSafe } = require('./state');

/**
 * Extracts phone numbers from existing lid-mapping files in the auth directory.
 */
function getContactsFromAuthDir(authDir = AUTH_DIR) {
    if (!fs.existsSync(authDir)) return [];
    try {
        const files = fs.readdirSync(authDir);
        return files
            .filter(f => f.startsWith('lid-mapping-') && f.endsWith('.json') && !f.includes('reverse'))
            .map(f => {
                const phone = f.replace('lid-mapping-', '').replace('.json', '');
                return `${phone}@s.whatsapp.net`;
            });
    } catch {
        return [];
    }
}

/**
 * Normalises a contact object into a status JID.
 */
function normalizeContactJid(contact) {
    if (!contact) return null;
    let raw = contact.phoneNumber || contact.id;
    if (!raw) return null;
    if (!raw.includes('@')) {
        raw = `${raw}@s.whatsapp.net`;
    }
    const normalized = jidNormalizedUser(raw);
    return normalized && normalized.endsWith('@s.whatsapp.net') ? normalized : null;
}

/**
 * Synchronises address book contacts from WhatsApp.
 * Employs app-state resync of 'critical_unblock_low' and listens for contacts from history sync.
 * Merges with cached contacts and auth directory mappings so the audience list is complete and resilient.
 */
async function resolveAudience({ sock, authKeys, authDir = AUTH_DIR, cacheFile = AUDIENCE_CACHE_FILE, timeoutMs = TIMEOUTS.contactSync }) {
    const cached = await readJsonSafe(cacheFile, { jids: [] });
    const cachedJids = Array.isArray(cached.jids) ? cached.jids : [];
    const myJid = sock?.user?.id ? jidNormalizedUser(sock.user.id) : null;

    const collected = new Map();

    const handleContacts = (contacts) => {
        if (!Array.isArray(contacts)) return;
        for (const c of contacts) {
            const jid = normalizeContactJid(c);
            if (jid) {
                collected.set(jid, true);
            }
        }
    };

    const handleHistory = (data) => {
        if (Array.isArray(data?.contacts)) {
            handleContacts(data.contacts);
        }
    };

    let fetchSuccess = false;
    if (sock && sock.ev && authKeys) {
        sock.ev.on('contacts.upsert', handleContacts);
        sock.ev.on('contacts.update', handleContacts);
        sock.ev.on('messaging-history.set', handleHistory);

        try {
            if (sock.resyncAppState) {
                // Force a full snapshot by resetting stored sync version for critical_unblock_low
                await authKeys.set({ 'app-state-sync-version': { critical_unblock_low: null } });

                await Promise.race([
                    sock.resyncAppState(['critical_unblock_low'], true),
                    new Promise((_, reject) =>
                        setTimeout(() => reject(new Error(`Contact sync timed out after ${timeoutMs}ms`)), timeoutMs)
                    )
                ]);
            }

            // Flush Baileys event buffer so all debounced events are emitted
            if (typeof sock.ev.flush === 'function') {
                sock.ev.flush();
            }

            // Brief delay to allow dispatched events to be received
            await new Promise(r => setTimeout(r, 600));

            fetchSuccess = true;
        } catch (err) {
            console.warn(`⚠️ Live contact sync notice: ${err.message}. Checking cached fallback.`);
        } finally {
            sock.ev.off('contacts.upsert', handleContacts);
            sock.ev.off('contacts.update', handleContacts);
            sock.ev.off('messaging-history.set', handleHistory);
        }
    }

    const liveJids = Array.from(collected.keys());
    const authDirJids = getContactsFromAuthDir(authDir);

    // Merge all discovered contacts: live sync, cache, and authDir lid mappings
    const combinedSet = new Set([
        ...cachedJids,
        ...authDirJids,
        ...liveJids
    ]);

    // Always include self
    if (myJid) {
        combinedSet.add(myJid);
    }

    const finalJids = Array.from(combinedSet);
    const source = liveJids.length > 0 ? 'fresh' : 'cached fallback';

    // Update cache if we found new contacts
    if (finalJids.length > cachedJids.length || fetchSuccess) {
        await writeAtomic(cacheFile, {
            timestamp: Date.now(),
            count: finalJids.length,
            jids: finalJids
        });
    }

    return {
        jids: finalJids,
        count: finalJids.length,
        source
    };
}

module.exports = {
    getContactsFromAuthDir,
    normalizeContactJid,
    resolveAudience
};
