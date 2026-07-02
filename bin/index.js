#! /usr/bin/env node

const fs = require('fs');
const https = require('https');
const _path = require("path");
const yargs = require("yargs");
const qrcode = require('qrcode-terminal');
const portfinder = require('portfinder');
const { spawn } = require('child_process');

const app = require('./app');
const config = require('./config');
const utils = require('./utils');
const DB = require('../src/services/db');

const RUNNING_SERVERS_PATH = _path.join(__dirname, '..', 'data', 'running_servers.json');

// Helper to check if a process is running
function isProcessRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return false;
    }
}

// Log active process PID
function registerRunningServer(pid, port, type, args) {
    let servers = [];
    try {
        if (fs.existsSync(RUNNING_SERVERS_PATH)) {
            servers = JSON.parse(fs.readFileSync(RUNNING_SERVERS_PATH, 'utf8'));
        }
    } catch (e) {}

    // Filter out dead servers
    servers = servers.filter(s => isProcessRunning(s.pid));

    servers.push({
        pid,
        port,
        type,
        args,
        cwd: process.cwd(),
        startedAt: Date.now()
    });

    fs.writeFileSync(RUNNING_SERVERS_PATH, JSON.stringify(servers, null, 2));
}

// Get the version from package.json
function getVersion() {
    try {
        const pkg = JSON.parse(fs.readFileSync(_path.join(__dirname, '..', 'package.json'), 'utf8'));
        return pkg.version;
    } catch (e) {
        return '1.2.2';
    }
}

// Helper to format table columns
function printTable(headers, rows) {
    const colWidths = headers.map((h, i) => {
        let max = h.length;
        rows.forEach(r => {
            const val = String(r[i] || '');
            if (val.length > max) max = val.length;
        });
        return max + 2;
    });

    // Divider
    const divider = colWidths.map(w => '-'.repeat(w)).join('+');
    
    // Print Header
    console.log(headers.map((h, i) => h.padEnd(colWidths[i])).join('|'));
    console.log(divider);

    // Print Rows
    rows.forEach(r => {
        console.log(r.map((val, i) => String(val).padEnd(colWidths[i])).join('|'));
    });
}

// Format bytes
function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// Usage
const usage = `
Usage:
• Share file or directory
$ sharing /path/to/file-or-directory

• Share clipboard
$ sharing -c

• Receive file
$ sharing /destination/directory --receive;

• Share file with Basic Authentication
$ sharing /path/to/file-or-directory -U user -P password  # also works with --receive

• View history, stats or active devices
$ sharing history
$ sharing stats
$ sharing devices

• Stop active sharing servers
$ sharing stop

• Restart last stopped server
$ sharing restart

• Run Web UI server
$ sharing web`;

// Main CLI logic
(async () => {
    const options = yargs
        .usage(usage)
        .option("debug", { describe: "enable debuging logs", demandOption: false })
        .option("p", { alias: 'port', describe: "Change default port", demandOption: false })
        .option("ip", { describe: "Your machine public ip address", demandOption: false })
        .option("c", { alias: 'clipboard', describe: "Share Clipboard", demandOption: false })
        .option("t", { alias: 'tmpdir', describe: "Clipboard Temporary files directory", demandOption: false })
        .option("w", { alias: 'on-windows-native-terminal', describe: "Enable QR-Code support for windows native terminal", demandOption: false })
        .option("r", { alias: 'receive', describe: "Receive files", demandOption: false })
        .option("U", { default: 'user', alias: 'username', describe: "set basic authentication username", demandOption: false })
        .option("P", { alias: 'password', describe: "set basic authentication password", demandOption: false })
        .option("S", { alias: 'ssl', describe: "Enabel https", demandOption: false })
        .option("C", { alias: 'cert', describe: "Path to ssl cert file", demandOption: false })
        .option("K", { alias: 'key', describe: "Path to ssl key file", demandOption: false })
        .help(true)
        .argv;

    const command = options._[0];

    // --- VERSION COMMAND ---
    if (command === 'version' || options.version) {
        console.log(`easy-sharing v${getVersion()}`);
        process.exit(0);
    }

    // --- HISTORY COMMAND ---
    if (command === 'history') {
        const shares = DB.getShares();
        if (shares.length === 0) {
            console.log('No files or folders have been shared yet.');
            process.exit(0);
        }
        
        console.log('\n--- Sharing History ---\n');
        const headers = ['ID', 'Name', 'Type', 'Size', 'Encrypted', 'Downloads', 'Created'];
        const rows = shares.map(s => [
            s.id,
            s.name.length > 25 ? s.name.substring(0, 22) + '...' : s.name,
            s.type,
            formatBytes(s.size),
            s.isEncrypted ? 'Yes' : 'No',
            s.downloadsCount || 0,
            new Date(s.uploadedAt).toLocaleString()
        ]);
        printTable(headers, rows);
        console.log();
        process.exit(0);
    }

    // --- STATS COMMAND ---
    if (command === 'stats') {
        const stats = DB.getStats();
        console.log('\n--- Sharing Statistics ---\n');
        console.log(`Total Uploads:      ${stats.totalUploads || 0}`);
        console.log(`Total Downloads:    ${stats.totalDownloads || 0}`);
        console.log(`Total Files Shared: ${stats.totalFilesShared || 0}`);
        console.log(`Active Storage:     ${formatBytes(stats.totalStorageUsed || 0)}`);
        console.log();
        process.exit(0);
    }

    // --- DEVICES COMMAND ---
    if (command === 'devices') {
        const devices = DB.getDevices();
        if (devices.length === 0) {
            console.log('No active devices connected in the last 15 minutes.');
            process.exit(0);
        }

        console.log('\n--- Connected Devices (Active) ---\n');
        const headers = ['IP Address', 'Browser', 'OS', 'Last Active'];
        const rows = devices.map(d => [
            d.ip,
            d.browser,
            d.os,
            new Date(d.lastActive).toLocaleTimeString()
        ]);
        printTable(headers, rows);
        console.log();
        process.exit(0);
    }

    // --- CLEAR COMMAND ---
    if (command === 'clear') {
        DB.clearAll();
        
        // Remove uploaded files inside web_send and received_files
        const ROOT_DIR = _path.join(__dirname, '..');
        const webSend = _path.join(ROOT_DIR, 'web_send');
        const received = _path.join(ROOT_DIR, 'received_files');
        
        const cleanDir = (dir) => {
            if (fs.existsSync(dir)) {
                fs.readdirSync(dir).forEach(file => {
                    try { fs.unlinkSync(_path.join(dir, file)); } catch (e) {}
                });
            }
        };
        cleanDir(webSend);
        cleanDir(received);

        console.log('Database history and temporary storage files cleared successfully.');
        process.exit(0);
    }

    // --- STOP COMMAND ---
    if (command === 'stop') {
        if (!fs.existsSync(RUNNING_SERVERS_PATH)) {
            console.log('No running servers found.');
            process.exit(0);
        }

        let servers = [];
        try {
            servers = JSON.parse(fs.readFileSync(RUNNING_SERVERS_PATH, 'utf8'));
        } catch (e) {}

        const activeServers = servers.filter(s => isProcessRunning(s.pid));
        if (activeServers.length === 0) {
            console.log('No running servers found.');
            fs.writeFileSync(RUNNING_SERVERS_PATH, '[]');
            process.exit(0);
        }

        activeServers.forEach(s => {
            console.log(`Stopping ${s.type.toUpperCase()} server on port ${s.port} (PID ${s.pid})...`);
            try {
                process.kill(s.pid);
            } catch (err) {
                console.log(`Failed to stop process ${s.pid}: ${err.message}`);
            }
        });

        fs.writeFileSync(RUNNING_SERVERS_PATH, '[]');
        console.log('All servers stopped.');
        process.exit(0);
    }

    // --- RESTART COMMAND ---
    if (command === 'restart') {
        if (!fs.existsSync(RUNNING_SERVERS_PATH)) {
            console.log('No previous server configuration found.');
            process.exit(0);
        }

        let servers = [];
        try {
            servers = JSON.parse(fs.readFileSync(RUNNING_SERVERS_PATH, 'utf8'));
        } catch (e) {}

        if (servers.length === 0) {
            console.log('No saved configurations to restart.');
            process.exit(0);
        }

        const lastServer = servers[servers.length - 1];
        console.log(`Restarting last configuration: ${lastServer.type} server on port ${lastServer.port}...`);

        const cmd = process.argv[0]; // node path
        const script = lastServer.type === 'web' ? _path.join(__dirname, 'web.js') : _path.join(__dirname, 'index.js');
        
        // Spawn background server
        const child = spawn(cmd, [script, ...lastServer.args], {
            cwd: lastServer.cwd,
            detached: true,
            stdio: 'ignore'
        });

        child.unref();

        // Register the new server process
        registerRunningServer(child.pid, lastServer.port, lastServer.type, lastServer.args);
        console.log(`Server started in background with PID ${child.pid}`);
        process.exit(0);
    }

    // --- WEB COMMAND ---
    if (command === 'web') {
        const port = options.port || 3001;
        console.log(`Starting WebUI server on port ${port}...`);

        // Register running server PID before requiring
        registerRunningServer(process.pid, port, 'web', process.argv.slice(3));

        // Start WebUI server inline
        process.env.PORT = port;
        require('./web');
        return;
    }

    // --- DEFAULT ACTION: START SHARING ---
    config.debug = options.debug || config.debug;
    config.qrcode.small = !options.onWindowsNativeTerminal;

    if (options.username && options.password) {
        config.auth.username = options.username;
        config.auth.password = options.password;
    }
 
    let path = undefined;
    let fileName = undefined;

    if (options.ssl) {
        if (!options.cert) {
            console.log('Specify the cert path.');
            return;
        }
        
        if (!options.key) {
            console.log('Specify the key path.');
            return;
        }

        config.ssl = {
            protocolModule: https,
            protocol: 'https',
            option: {
                key: fs.readFileSync(_path.resolve(__dirname, options.key)),
                cert: fs.readFileSync(_path.resolve(__dirname, options.cert))
            }
        };
    }

    const updateClipboardData = async () => {
        const clipboard = await import('clipboardy');
        const data = clipboard.default.readSync();
        utils.debugLog(`clipboard data:\n ${data}`);

        let filePath = data;
        if (data.indexOf('file://') !== -1) {
          filePath = data.substring(data.indexOf('file://') + 'file://'.length).trim();
          try { filePath = decodeURI(filePath); } catch (err) {}
        }
        utils.debugLog(`clipboard file path:\n ${filePath}`);

        if (fs.existsSync(filePath)) {
            utils.debugLog(`clipboard file ${filePath} found`);
            path = filePath;
        } else {
            const outPath = options.tmpdir ? _path.join(options.tmpdir, '.clipboard-tmp') : '.clipboard-tmp';
            fs.writeFileSync(outPath, data);
            path = _path.resolve(outPath);
        }
    }

    if (options.clipboard) {
        await updateClipboardData();
    } else {
        path = options._[0];
    }

    if (!path) {
        console.log('Specify directory or file path.');
        process.exit(1);
    }
    if (!fs.existsSync(path)) {
        console.log('Directory or file not found.');
        process.exit(1);
    }

    if (fs.lstatSync(path).isFile()) {
        let trailingSlash = (path.lastIndexOf("/") > -1) ? '/' : '\\';
        fileName = _path.basename(path);
        path = path.substring(0, path.lastIndexOf(trailingSlash) + 1);
    }
    
    options.port = options.port ? options.port : await portfinder.getPortPromise(config.portfinder);

    const uploadAddress = options.ip ? `${config.ssl.protocol}://${options.ip}:${options.port}/receive`: `${config.ssl.protocol}://${utils.getNetworkAddress()}:${options.port}/receive`;

    const onStart = (generatedShareAddress) => {
        // Register running server PID
        registerRunningServer(process.pid, options.port, 'cli', process.argv.slice(2));

        // Handle receive
        if (options.receive) {
            console.log('\nScan the QR-Code to upload your file');
            qrcode.generate(uploadAddress, config.qrcode);
            console.log(`access link: ${uploadAddress}\n`);
        }

        // Handle share
        let usageMessage = '';
        if (options.clipboard) {
            usageMessage = 'Scan the QR-Code to access your Clipboard';
        } else {
            usageMessage = fileName ? `Scan the QR-Code to access '${fileName}' file on your phone` : `Scan the QR-Code to access '${path}' directory on your phone`;
        }

        console.log(usageMessage);
        qrcode.generate(generatedShareAddress, config.qrcode);
        console.log(`access link: ${generatedShareAddress}`);

        // How to exit
        console.log('\nPress ctrl+c to stop sharing\n');
    }

    app.start({ 
        port: options.port,
        path: fileName ? _path.join(path, fileName) : path, // pass exact file or directory target
        receive: options.receive,
        clipboard: options.clipboard,
        updateClipboardData,
        onStart,
        postUploadRedirectUrl: uploadAddress
    });

})();
