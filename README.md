# ⚡ ShareSync: Premium CLI & Web File-Sharing Platform

ShareSync is a modern, high-performance, and secure command-line tool paired with a premium Single Page Application (SPA) designed to transfer files and directories between computers, smartphones, and tablets on the same network—without needing a third-party app or client.

---

## ✨ Features

- 🚀 **Modern Web UI (SPA)**: A Vercel-inspired glassmorphism Single Page Application built with Vanilla CSS and JS, featuring dark/light modes, instant dashboard status logs, and fluid responsive sidebar navigation.
- 🔒 **Native AES-256-GCM Cryptography**: End-to-end streaming encryption/decryption using Node's native `crypto` module, avoiding high RAM usage while ensuring maximum protection. (Also includes automatic fallback support for legacy `crypto-js` files).
- 📡 **Real-Time Sync**: Server-Sent Events (SSE) push live connection updates, download counts, and share status alerts straight to your browser.
- 🧹 **Automatic Garbage Collection**: An active background cleanup service that purges expired shared files and enforces strict download limits.
- 💻 **CLI Control Suite**: A set of terminal subcommands to inspect history, run/stop/restart background servers, track client devices, and clear local caches.
- 📱 **QR Code Pairing**: QR codes are generated instantly on-screen (and inside the terminal) for easy cross-device mobile scanning.
- 🔐 **Access Protection & SSL**: Supports optional Basic Authentication (`-U`/`-P`) and secure HTTPS protocols (`--ssl`).

---

## 🚀 Getting Started

### Installation
Cloning and running ShareSync locally:
```bash
# Clone the repository
git clone https://github.com/Samrat8923/Sharesync.git
cd Sharesync

# Install dependencies
npm install
```

### Running the Web UI Dashboard
Start the ShareSync Web Dashboard (Single Page Application):
```bash
node bin/index.js web
```
* **Specify custom port**: `node bin/index.js web --port 3005`
* Open `http://localhost:3001` in your browser. Guests accessing the web interface will automatically see a simplified, secure client-mode uploader/downloader with administrative controls hidden.

### Sharing Files/Folders from the Terminal
To share a directory or file immediately:
```bash
node bin/index.js /path/to/your/file-or-folder
```
This starts the local web server, displays a link, and draws a scannable QR code directly inside the terminal.

---

## 💻 CLI Commands Suite

ShareSync provides rich CLI subcommands for full control over active sharing processes:

| Command | Action |
|---|---|
| `node bin/index.js stats` | Prints transfer statistics, total storage used, and download counts. |
| `node bin/index.js history` | Displays a formatted table of all active and past shares, sizes, and encryption status. |
| `node bin/index.js devices` | Lists currently active local device connections (IPs, browser, OS, activity timestamp). |
| `node bin/index.js stop` | Terminates all running background servers registered in the PID storage. |
| `node bin/index.js restart` | Restarts the last executed server configuration in a detached background process. |
| `node bin/index.js clear` | Wipes the share history database and deletes all uploaded temporary files. |
| `node bin/index.js version` | Displays the current platform release version. |

---

## 🔒 Security & Architecture

ShareSync handles file transfers using a robust Node.js pipeline architecture:

```
[Upload Client] ---> [Multer Stream] ---> [AES-256-GCM Encrypter] ---> [Local Disk Store]
                                                                               |
[Download Client] <--- [Stream Res] <--- [AES-256-GCM Decrypter] <-------------+
```

* **Zero-Buffer Streaming**: Files are decrypted and encrypted on-the-fly using Node.js stream pipes. This allows gigabyte-sized files to be shared safely without overflowing memory buffers or crashing the Node process.
* **Authentication Safeguards**: Directory traversal checks ensure clients cannot access files outside of the defined shared scope.
* **Guest Isolation**: Public guest clients are strictly prohibited from modifying/deleting shares or viewing statistics, keeping host telemetry safe.

---

## 📄 License

This project is licensed under the MIT License. Feel free to use, modify, and distribute.
