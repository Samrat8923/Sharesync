const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const DB_DIR = path.join(__dirname, '..', '..', 'data');
const DB_PATH = path.join(DB_DIR, 'db.json');

// Ensure db directory exists
if (!fs.existsSync(DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
}

function defaultDb() {
    return {
        shares: [],
        devices: [],
        stats: {
            totalUploads: 0,
            totalDownloads: 0,
            totalFilesShared: 0,
            totalStorageUsed: 0
        }
    };
}

function readDb() {
    try {
        if (!fs.existsSync(DB_PATH)) {
            const def = defaultDb();
            fs.writeFileSync(DB_PATH, JSON.stringify(def, null, 2));
            return def;
        }
        const data = fs.readFileSync(DB_PATH, 'utf8');
        return JSON.parse(data);
    } catch (err) {
        console.error('Error reading db.json, returning default:', err);
        return defaultDb();
    }
}

function writeDb(data) {
    try {
        // Atomic write to prevent corruption
        const tempPath = DB_PATH + '.tmp';
        fs.writeFileSync(tempPath, JSON.stringify(data, null, 2));
        fs.renameSync(tempPath, DB_PATH);
    } catch (err) {
        console.error('Error writing db.json:', err);
    }
}

function parseUserAgent(ua) {
    if (!ua) return { browser: 'Unknown', os: 'Unknown', icon: 'monitor' };
    let browser = 'Unknown Browser';
    let os = 'Unknown OS';
    let icon = 'monitor';

    if (ua.includes('Firefox')) browser = 'Firefox';
    else if (ua.includes('Chrome')) browser = 'Chrome';
    else if (ua.includes('Safari') && !ua.includes('Chrome')) browser = 'Safari';
    else if (ua.includes('Edge')) browser = 'Edge';
    else if (ua.includes('Opera')) browser = 'Opera';

    if (ua.includes('Windows')) { os = 'Windows'; icon = 'monitor'; }
    else if (ua.includes('Macintosh') || ua.includes('Mac OS')) { os = 'macOS'; icon = 'laptop'; }
    else if (ua.includes('Android')) { os = 'Android'; icon = 'smartphone'; }
    else if (ua.includes('iPhone') || ua.includes('iPad')) { os = 'iOS'; icon = 'smartphone'; }
    else if (ua.includes('Linux')) { os = 'Linux'; icon = 'terminal'; }

    return { browser, os, icon };
}

const DB = {
    // --- SHARES ---
    getShares() {
        const db = readDb();
        return db.shares || [];
    },

    getShare(id) {
        const db = readDb();
        return db.shares.find(s => s.id === id);
    },

    addShare({
        name,
        originalPath,
        type,
        size = 0,
        isEncrypted = false,
        password = null,
        targetDir = null,
        storagePath = null,
        isOneTime = false,
        downloadLimit = null,
        expiresInMinutes = null
    }) {
        const db = readDb();
        const id = crypto.randomBytes(4).toString('hex'); // 8-char slug
        
        let passwordHash = null;
        if (isEncrypted && password) {
            passwordHash = bcrypt.hashSync(password, 10);
        }

        let expiresAt = null;
        if (expiresInMinutes) {
            expiresAt = Date.now() + expiresInMinutes * 60 * 1000;
        }

        const newShare = {
            id,
            name,
            originalPath,
            type,
            size,
            uploadedAt: Date.now(),
            downloadsCount: 0,
            isEncrypted,
            passwordHash,
            targetDir,
            storagePath,
            isOneTime,
            downloadLimit,
            expiresAt
        };

        db.shares.push(newShare);
        
        // Update stats
        db.stats.totalFilesShared = (db.stats.totalFilesShared || 0) + 1;
        if (targetDir) {
            db.stats.totalUploads = (db.stats.totalUploads || 0) + 1;
            db.stats.totalStorageUsed = (db.stats.totalStorageUsed || 0) + size;
        }

        writeDb(db);
        return newShare;
    },

    verifyPassword(id, password) {
        const share = this.getShare(id);
        if (!share || !share.isEncrypted || !share.passwordHash) return false;
        return bcrypt.compareSync(password, share.passwordHash);
    },

    incrementDownloadCount(id) {
        const db = readDb();
        const share = db.shares.find(s => s.id === id);
        if (share) {
            share.downloadsCount = (share.downloadsCount || 0) + 1;
            db.stats.totalDownloads = (db.stats.totalDownloads || 0) + 1;
            writeDb(db);
            return share;
        }
        return null;
    },

    deleteShare(id) {
        const db = readDb();
        const index = db.shares.findIndex(s => s.id === id);
        if (index !== -1) {
            const [share] = db.shares.splice(index, 1);
            
            // Recalculate storage used
            if (share.targetDir && share.size) {
                db.stats.totalStorageUsed = Math.max(0, (db.stats.totalStorageUsed || 0) - share.size);
            }
            
            writeDb(db);
            return share;
        }
        return null;
    },

    // --- DEVICES ---
    getDevices() {
        const db = readDb();
        // Return only devices active in the last 15 minutes to keep it fresh
        const cutoff = Date.now() - 15 * 60 * 1000;
        return (db.devices || []).filter(d => d.lastActive > cutoff);
    },

    recordDevice(ip, userAgent) {
        if (!ip) return;
        const db = readDb();
        db.devices = db.devices || [];

        const cleanIp = ip.replace(/^::ffff:/, '');
        const { browser, os, icon } = parseUserAgent(userAgent);
        
        const existingDevice = db.devices.find(d => d.ip === cleanIp && d.userAgent === userAgent);
        
        if (existingDevice) {
            existingDevice.lastActive = Date.now();
        } else {
            db.devices.push({
                ip: cleanIp,
                userAgent,
                browser,
                os,
                icon,
                lastActive: Date.now()
            });
        }

        // Clean up devices not active for 2 hours
        const cleanupCutoff = Date.now() - 2 * 60 * 60 * 1000;
        db.devices = db.devices.filter(d => d.lastActive > cleanupCutoff);

        writeDb(db);
    },

    // --- STATS ---
    getStats() {
        const db = readDb();
        return db.stats || defaultDb().stats;
    },

    clearAll() {
        const db = defaultDb();
        writeDb(db);
    }
};

module.exports = DB;
