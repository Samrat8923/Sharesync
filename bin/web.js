#!/usr/bin/env node

const express = require("express");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const multer = require("multer");
const QRCode = require("qrcode");
const FileCrypto = require("./crypto");
const DB = require("../src/services/db");
const Cleanup = require("../src/services/cleanup");

const ROOT_DIR = path.join(__dirname, "..");
const SEND_DIR = path.join(ROOT_DIR, "web_send");
const RECEIVED_DIR = path.join(ROOT_DIR, "received_files");
const TEMP_DIR = path.join(ROOT_DIR, "data", "temp");

// Ensure directories exist
if (!fs.existsSync(SEND_DIR)) fs.mkdirSync(SEND_DIR, { recursive: true });
if (!fs.existsSync(RECEIVED_DIR)) fs.mkdirSync(RECEIVED_DIR, { recursive: true });
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });

const app = express();
const PORT = process.env.PORT || 3001;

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
  
  if (rateLimitStore[ip].length >= 150) { // Max 150 requests per minute
    return res.status(429).send("Too many requests from this IP. Please try again later.");
  }
  rateLimitStore[ip].push(now);
  next();
});

// Track active devices
app.use((req, res, next) => {
  const ip = req.ip || req.headers["x-forwarded-for"] || req.socket.remoteAddress;
  const ua = req.headers["user-agent"];
  if (ip && !req.path.startsWith("/api/events")) {
    DB.recordDevice(ip, ua);
  }
  next();
});

app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// --- MULTIPLE FILES / FOLDER UPLOAD HANDLING ---
// Sanitization helper to prevent directory traversal
function sanitizePath(filePath) {
  const normalized = path.normalize(filePath).replace(/^(\.\.(\/|\\|$))+/, "");
  return normalized.replace(/^([a-zA-Z]:)?(\/|\\)+/, "");
}

// Multer storage in temporary directory
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, TEMP_DIR);
  },
  filename: (req, file, cb) => {
    // Save as random hex to avoid collisions in temp directory
    const rand = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2);
    cb(null, rand + "_" + Date.now());
  }
});

const upload = multer({ 
  storage,
  limits: {
    fileSize: 1024 * 1024 * 1024 // 1GB limit
  }
});

// Helper to get local IP address
function getLocalIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === "IPv4" && !net.internal) {
        if (
          name.toLowerCase().includes("vmware") ||
          name.toLowerCase().includes("virtual") ||
          name.toLowerCase().includes("loopback")
        ) {
          continue;
        }
        if (
          net.address.startsWith("192.168.") ||
          net.address.startsWith("172.") ||
          net.address.startsWith("10.")
        ) {
          return net.address;
        }
      }
    }
  }
  return "localhost";
}

// --- SSE CLIENTS ---
let sseClients = [];
function sendSSEEvent(eventType, data) {
  sseClients.forEach(res => {
    try {
      res.write(`event: ${eventType}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch (e) {
      // client connection might be closed
    }
  });
}

// --- CLEANUP SERVICE INTEGRATION ---
Cleanup.startCleanupInterval((share, reason) => {
  sendSSEEvent("share_expired", { id: share.id, name: share.name, reason });
});

// --- API ROUTES ---

// SSE Event Stream
app.get("/api/events", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive"
  });
  res.write("\n");
  sseClients.push(res);

  req.on("close", () => {
    sseClients = sseClients.filter(c => c !== res);
  });
});

// Get Active Shares
app.get("/api/shares", (req, res) => {
  res.json(DB.getShares());
});

// Get Stats
app.get("/api/stats", (req, res) => {
  const stats = DB.getStats();
  res.json({
    ...stats,
    activeSharesCount: DB.getShares().length
  });
});

// Get Active Devices
app.get("/api/devices", (req, res) => {
  res.json(DB.getDevices());
});

// Generate QR Code Image
app.get("/api/qr", async (req, res) => {
  const text = req.query.text;
  if (!text) return res.status(400).send("Text is required");
  try {
    const dataUrl = await QRCode.toDataURL(text);
    const base64Data = dataUrl.replace(/^data:image\/png;base64,/, "");
    const img = Buffer.from(base64Data, "base64");
    res.writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": img.length
    });
    res.end(img);
  } catch (err) {
    res.status(500).send("Error generating QR code");
  }
});

// Create Share / Upload Files
app.post("/api/shares/upload", upload.array("files"), async (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).send("No files uploaded");
  }

  const shouldEncrypt = req.body.encrypt === "true";
  const password = req.body.password || "";
  const expiry = parseInt(req.body.expiry) || null;
  const limit = parseInt(req.body.limit) || null;
  const isOneTime = limit === 1;

  const targetFolderType = req.body.target === "receive" ? "receive" : "send";
  const destDir = targetFolderType === "receive" ? RECEIVED_DIR : SEND_DIR;

  try {
    for (const file of req.files) {
      // In case files contain path structures (like in folder uploads)
      const sanitizedName = sanitizePath(file.originalname);
      const finalPath = path.join(destDir, shouldEncrypt ? sanitizedName + ".enc" : sanitizedName);
      
      // Ensure target folders exist
      const parentDir = path.dirname(finalPath);
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }

      if (shouldEncrypt && password) {
        await FileCrypto.encryptFileStream(file.path, finalPath, password);
        fs.unlinkSync(file.path);
      } else {
        fs.renameSync(file.path, finalPath);
      }

      const fileStats = fs.statSync(finalPath);

      const share = DB.addShare({
        name: sanitizedName,
        originalPath: finalPath,
        type: "file",
        size: fileStats.size,
        isEncrypted: shouldEncrypt,
        password: shouldEncrypt ? password : null,
        targetDir: targetFolderType === "receive" ? "received_files" : "web_send",
        storagePath: finalPath,
        isOneTime,
        downloadLimit: limit,
        expiresInMinutes: expiry
      });

      sendSSEEvent("share_created", { id: share.id, name: share.name });
    }

    res.sendStatus(200);
  } catch (err) {
    console.error("Error saving uploaded files:", err);
    res.status(500).send("Failed to save files: " + err.message);
  }
});

// Delete Share
app.post("/api/shares/delete/:id", (req, res) => {
  const share = DB.getShare(req.params.id);
  if (!share) return res.status(404).send("Share not found");

  try {
    if (share.storagePath && fs.existsSync(share.storagePath)) {
      fs.unlinkSync(share.storagePath);
    }
    DB.deleteShare(share.id);
    res.sendStatus(200);
  } catch (err) {
    console.error("Error deleting share:", err);
    res.status(500).send("Error deleting share: " + err.message);
  }
});

// --- SECURE DOWNLOAD / STREAM SERVICE ---
app.all("/s/:id", async (req, res) => {
  const share = DB.getShare(req.params.id);
  if (!share) return res.status(404).send("File or link not found");

  // Check Expiration
  if (share.expiresAt && Date.now() > share.expiresAt) {
    if (share.storagePath && fs.existsSync(share.storagePath)) {
      fs.unlinkSync(share.storagePath);
    }
    DB.deleteShare(share.id);
    sendSSEEvent("share_expired", { id: share.id, name: share.name, reason: "expired" });
    return res.status(410).send("Share link expired");
  }

  // Check Download Limit
  if (share.downloadLimit && share.downloadsCount >= share.downloadLimit) {
    if (share.storagePath && fs.existsSync(share.storagePath)) {
      fs.unlinkSync(share.storagePath);
    }
    DB.deleteShare(share.id);
    sendSSEEvent("share_expired", { id: share.id, name: share.name, reason: "limit_reached" });
    return res.status(410).send("Download limit reached");
  }

  // Check Encryption & Password
  const password = req.query.password || "";
  if (share.isEncrypted) {
    if (!password) {
      return res.status(401).send("Password required");
    }
    if (!DB.verifyPassword(share.id, password)) {
      sendSSEEvent("decryption_failed", { id: share.id, name: share.name });
      return res.status(400).send("Invalid password");
    }
  }

  // If password verified, and request is HEAD (used for validation), return OK immediately
  if (req.method === "HEAD") {
    res.setHeader("Content-Length", share.size);
    res.setHeader("Content-Type", "application/octet-stream");
    return res.sendStatus(200);
  }

  // Serve the file
  try {
    if (!fs.existsSync(share.storagePath)) {
      return res.status(404).send("File not found on disk");
    }

    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(share.name)}"`);
    res.setHeader("Content-Length", share.isEncrypted ? share.size - 44 : share.size); // AES GCM header is 44 bytes (16 salt + 12 IV + 16 tag)
    res.setHeader("Content-Type", "application/octet-stream");

    let stream;
    if (share.isEncrypted) {
      stream = FileCrypto.createDecryptStream(share.storagePath, password);
    } else {
      stream = fs.createReadStream(share.storagePath);
    }

    stream.pipe(res);

    stream.on("end", () => {
      // Record download success
      DB.incrementDownloadCount(share.id);
      sendSSEEvent("file_downloaded", { id: share.id, name: share.name });

      // Handle One-Time Download deletion
      if (share.isOneTime) {
        setTimeout(() => {
          if (share.storagePath && fs.existsSync(share.storagePath)) {
            fs.unlinkSync(share.storagePath);
          }
          DB.deleteShare(share.id);
          sendSSEEvent("share_expired", { id: share.id, name: share.name, reason: "onetime_used" });
        }, 1000);
      }
    });

    stream.on("error", (err) => {
      console.error("Stream transfer error:", err);
      if (!res.headersSent) {
        res.status(500).send("Transfer interrupted");
      }
    });
  } catch (err) {
    console.error("Error serving file:", err);
    if (!res.headersSent) {
      res.status(500).send("Server error: " + err.message);
    }
  }
});

// --- STATIC ASSETS & SPA ROUTING ---
app.use(express.static(path.join(ROOT_DIR, "src", "public")));

// Fallback all routes to the main SPA template
app.get("*", (req, res) => {
  res.sendFile(path.join(ROOT_DIR, "src", "public", "index.html"));
});

// Start Server
app.listen(PORT, "0.0.0.0", async () => {
  const ip = getLocalIp();
  console.log("\n========================================");
  console.log("⚡ ShareSync WebUI Active ⚡");
  console.log(`- Local Host: http://localhost:${PORT}`);
  console.log(`- Local Network: http://${ip}:${PORT}`);
  console.log("========================================\n");
});
