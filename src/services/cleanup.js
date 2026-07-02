const fs = require('fs');
const DB = require('./db');

function cleanExpired(onExpiredCallback) {
    const shares = DB.getShares();
    const now = Date.now();

    for (const share of shares) {
        let shouldDelete = false;
        let reason = '';

        // Check expiration time
        if (share.expiresAt && now > share.expiresAt) {
            shouldDelete = true;
            reason = 'expired';
        }

        // Check download limit (for non-one-time, one-time is checked during download flow)
        if (share.downloadLimit && share.downloadsCount >= share.downloadLimit) {
            shouldDelete = true;
            reason = 'limit_reached';
        }

        if (shouldDelete) {
            console.log(`[Cleanup] Deleting ${share.name} (${share.id}) - Reason: ${reason}`);
            
            // Delete file from disk if it was stored
            if (share.storagePath && fs.existsSync(share.storagePath)) {
                try {
                    fs.unlinkSync(share.storagePath);
                    console.log(`[Cleanup] Deleted file from disk: ${share.storagePath}`);
                } catch (err) {
                    console.error(`[Cleanup] Error deleting file ${share.storagePath}:`, err);
                }
            }

            // Remove from database
            DB.deleteShare(share.id);

            // Notify callback if provided
            if (onExpiredCallback) {
                onExpiredCallback(share, reason);
            }
        }
    }
}

let intervalId = null;

function startCleanupInterval(onExpiredCallback, intervalMs = 60000) {
    if (intervalId) return;
    
    // Run immediately on start
    cleanExpired(onExpiredCallback);
    
    intervalId = setInterval(() => {
        cleanExpired(onExpiredCallback);
    }, intervalMs);
    
    console.log(`[Cleanup] Automatic cleanup started (every ${intervalMs / 1000}s)`);
}

function stopCleanupInterval() {
    if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
        console.log('[Cleanup] Automatic cleanup stopped');
    }
}

module.exports = {
    cleanExpired,
    startCleanupInterval,
    stopCleanupInterval
};
