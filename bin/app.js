const express = require('express');
const fileUpload = require('express-fileupload');
const basicAuth = require('express-basic-auth');
const handler = require('serve-handler');
const fs = require('fs');
const _path = require("path");
const FileCrypto = require('./crypto');
const readline = require('readline');

const config = require('./config');
const utils = require('./utils');
const DB = require('../src/services/db');
const Cleanup = require('../src/services/cleanup');

const TEMP_DIR = _path.join(__dirname, '..', 'data', 'temp');
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });

// Helper function to get password from CLI terminal
const getPassword = (question) => {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });

    return new Promise((resolve) => {
        rl.question(question, (answer) => {
            rl.close();
            resolve(answer);
        });
        // Hide password input
        rl._writeToOutput = function _writeToOutput(stringToWrite) {
            if (stringToWrite === question) {
                rl.output.write(stringToWrite);
            } else {
                rl.output.write('*');
            }
        };
    });
};

const start = ({ port, path, receive, clipboard, updateClipboardData, onStart, postUploadRedirectUrl }) => {
    const app = express();

    // --- SECURE HTTP HEADERS ---
    app.use((req, res, next) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("X-XSS-Protection", "1; mode=block");
        res.setHeader("Referrer-Policy", "no-referrer");
        next();
    });

    // --- RATE LIMITING MIDDLEWARE ---
    const rateLimitStore = {};
    app.use((req, res, next) => {
        const ip = req.ip || req.headers["x-forwarded-for"] || req.socket.remoteAddress;
        const now = Date.now();
        if (!rateLimitStore[ip]) rateLimitStore[ip] = [];
        rateLimitStore[ip] = rateLimitStore[ip].filter(t => now - t < 60000);
        
        if (rateLimitStore[ip].length >= 100) {
            return res.status(429).send("Too many requests. Please try again later.");
        }
        rateLimitStore[ip].push(now);
        next();
    });

    // Record connected device details
    app.use((req, res, next) => {
        const ip = req.ip || req.headers["x-forwarded-for"] || req.socket.remoteAddress;
        const ua = req.headers["user-agent"];
        if (ip) {
            DB.recordDevice(ip, ua);
        }
        next();
    });

    // Basic Auth
    if (config.auth.username && config.auth.password) {
        app.use(basicAuth({
            challenge: true,
            realm: 'sharing',
            users: { [config.auth.username]: config.auth.password }
        }));
    }

    // Register this CLI sharing target in the DB
    const absoluteTarget = _path.resolve(path);
    const isTargetFile = fs.existsSync(absoluteTarget) && fs.lstatSync(absoluteTarget).isFile();
    const shareName = isTargetFile ? _path.basename(absoluteTarget) : _path.basename(absoluteTarget) || 'CLI-Share';

    const cliShare = DB.addShare({
        name: shareName,
        originalPath: absoluteTarget,
        type: isTargetFile ? 'file' : 'directory',
        size: isTargetFile ? fs.statSync(absoluteTarget).size : 0,
        isEncrypted: false,
        storagePath: absoluteTarget
    });

    // Routing for receiving uploads
    if (receive) {
        app.use(fileUpload({
            useTempFiles: true,
            tempFileDir: TEMP_DIR
        }));

        app.get('/receive', (req, res) => {
            const formPath = `${__dirname}/receive-form.html`;
            const form = fs.readFileSync(formPath, 'utf8');
            // Form replacement for shareAddress
            const protocol = config.ssl.protocol || 'http';
            const host = utils.getNetworkAddress() || 'localhost';
            const receiveShareUrl = `${protocol}://${host}:${port}/s/${cliShare.id}`;
            res.send(form.replace(/\{shareAddress\}/g, receiveShareUrl));
        });

        app.post('/upload', async (req, res) => {
            if (!req.files || Object.keys(req.files).length === 0) {
                return res.status(400).send('No files were received.');
            }

            const selectedFile = req.files.selected;
            const selectedFileName = Buffer.from(selectedFile.name, 'ascii').toString('utf8');

            // Save in target directory
            const correctDir = _path.isAbsolute(path) ? path : _path.join(process.cwd(), path);
            if (!fs.existsSync(correctDir)) {
                fs.mkdirSync(correctDir, { recursive: true });
            }

            const shouldEncrypt = req.body.encrypt === 'true';
            const password = req.body.password || "";
            const finalFileName = shouldEncrypt ? selectedFileName + '.enc' : selectedFileName;
            const uploadPath = _path.join(correctDir, finalFileName);

            try {
                if (shouldEncrypt && password) {
                    await FileCrypto.encryptFileStream(selectedFile.tempFilePath, uploadPath, password);
                    fs.unlinkSync(selectedFile.tempFilePath);
                    console.log(`File encrypted and saved to: ${uploadPath}`);
                } else {
                    fs.renameSync(selectedFile.tempFilePath, uploadPath);
                    console.log(`File received: ${uploadPath}`);
                }

                const fileStats = fs.statSync(uploadPath);

                // Add to database
                DB.addShare({
                    name: selectedFileName,
                    originalPath: uploadPath,
                    type: 'file',
                    size: fileStats.size,
                    isEncrypted: shouldEncrypt,
                    password: shouldEncrypt ? password : null,
                    targetDir: 'received_files',
                    storagePath: uploadPath
                });

                const protocol = config.ssl.protocol || 'http';
                const host = utils.getNetworkAddress() || 'localhost';
                const receiveShareUrl = `${protocol}://${host}:${port}/s/${cliShare.id}`;

                res.send(`
                    <script>
                        window.alert('File saved successfully!');
                        window.location.href = '${receiveShareUrl}';
                    </script>
                `);
            } catch (err) {
                console.error('Error saving uploaded file:', err);
                res.status(500).send('Error saving file: ' + err.message);
            }
        });
    }

    // --- SECURE DOWNLOAD / STREAM SERVICE ROUTE ---
    app.all('/s/:id', async (req, res, next) => {
        const share = DB.getShare(req.params.id);
        if (!share) {
            // Fallback: If it's a directory share sub-path, let it pass to next route
            if (cliShare.type === 'directory' && req.params.id === cliShare.id) {
                return next();
            }
            return res.status(404).send('Share not found');
        }

        // Expiration check
        if (share.expiresAt && Date.now() > share.expiresAt) {
            if (share.storagePath && fs.existsSync(share.storagePath)) {
                try { fs.unlinkSync(share.storagePath); } catch (e) {}
            }
            DB.deleteShare(share.id);
            return res.status(410).send('Share link expired');
        }

        // Limit check
        if (share.downloadLimit && share.downloadsCount >= share.downloadLimit) {
            if (share.storagePath && fs.existsSync(share.storagePath)) {
                try { fs.unlinkSync(share.storagePath); } catch (e) {}
            }
            DB.deleteShare(share.id);
            return res.status(410).send('Download limit reached');
        }

        // Handle directories
        if (share.type === 'directory') {
            return next();
        }

        // Handle files (with encrypted password prompt)
        let password = req.query.password;
        if (share.isEncrypted) {
            if (!password) {
                // If requested via browser GUI, return 401. If CLI download without query parameter, ask terminal
                if (req.headers['accept'] && req.headers['accept'].includes('text/html')) {
                    return res.status(401).send('Password required');
                }
                
                // Terminal prompt fallback
                try {
                    password = await getPassword(`Enter password to decrypt file '${share.name}': `);
                } catch (err) {
                    return res.status(400).send('Terminal prompt error');
                }
            }

            if (!DB.verifyPassword(share.id, password)) {
                return res.status(400).send('Invalid password');
            }
        }

        // If validation request (HEAD)
        if (req.method === 'HEAD') {
            res.setHeader('Content-Length', share.size);
            return res.sendStatus(200);
        }

        // Stream serve file
        try {
            if (!fs.existsSync(share.storagePath)) {
                return res.status(404).send('File not found on disk');
            }

            res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(share.name)}"`);
            res.setHeader('Content-Length', share.isEncrypted ? share.size - 44 : share.size);
            res.setHeader('Content-Type', 'application/octet-stream');

            let stream;
            if (share.isEncrypted) {
                stream = FileCrypto.createDecryptStream(share.storagePath, password);
            } else {
                stream = fs.createReadStream(share.storagePath);
            }

            stream.pipe(res);

            stream.on('end', () => {
                DB.incrementDownloadCount(share.id);
                
                // Handle One-Time
                if (share.isOneTime) {
                    setTimeout(() => {
                        if (share.storagePath && fs.existsSync(share.storagePath)) {
                            try { fs.unlinkSync(share.storagePath); } catch (e) {}
                        }
                        DB.deleteShare(share.id);
                    }, 1000);
                }
            });

            stream.on('error', (err) => {
                console.error('Error streaming file:', err);
                if (!res.headersSent) res.status(500).send('Transfer error');
            });

        } catch (err) {
            console.error('File service error:', err);
            if (!res.headersSent) res.status(500).send('Server error: ' + err.message);
        }
    });

    // Directory listing and file serving for CLI directory shares
    app.use(`/s/${cliShare.id}`, async (req, res, next) => {
        if (clipboard) {
            await updateClipboardData();
        }

        // serve-handler directory browser
        handler(req, res, { 
            public: absoluteTarget, 
            etag: true, 
            prefix: `/s/${cliShare.id}`,
            directoryListing: true,
            icons: true
        });
    });

    // Start background cleanup
    Cleanup.startCleanupInterval();

    // Listen
    const protocol = config.ssl.protocol || 'http';
    const host = utils.getNetworkAddress() || 'localhost';
    const generatedShareUrl = `${protocol}://${host}:${port}/s/${cliShare.id}`;

    config.ssl.protocolModule.createServer(config.ssl.option, app).listen(port, () => {
        // Trigger start printing
        onStart(generatedShareUrl);
    });
}

module.exports = { 
    start
};
