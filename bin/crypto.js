const crypto = require('crypto');
const fs = require('fs');
const CryptoJS = require('crypto-js');

class FileCrypto {
    // Standard PBKDF2 parameters
    static ITERATIONS = 100000;
    static KEY_LEN = 32; // 256 bits
    static SALT_LEN = 16;
    static IV_LEN = 12; // 96 bits for GCM
    static TAG_LEN = 16;

    /**
     * Derive key from password and salt
     */
    static deriveKey(password, salt) {
        return crypto.pbkdf2Sync(password, salt, this.ITERATIONS, this.KEY_LEN, 'sha256');
    }

    /**
     * Encrypt a buffer in-memory
     */
    static encryptFile(buffer, password) {
        try {
            const salt = crypto.randomBytes(this.SALT_LEN);
            const iv = crypto.randomBytes(this.IV_LEN);
            const key = this.deriveKey(password, salt);
            
            const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
            const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
            const tag = cipher.getAuthTag();
            
            // Format: Salt (16B) + IV (12B) + Tag (16B) + Encrypted Data
            return Buffer.concat([salt, iv, tag, encrypted]);
        } catch (error) {
            console.error('Encryption failed:', error);
            throw error;
        }
    }

    /**
     * Decrypt a buffer in-memory (with auto fallback to crypto-js)
     */
    static decryptFile(encryptedBuffer, password) {
        try {
            // Check for crypto-js legacy format (starts with "Salted__" in ASCII / hex "53616c7465645f5f")
            const magic = encryptedBuffer.slice(0, 8).toString('utf8');
            if (magic === 'Salted__') {
                console.log('[Crypto] Legacy crypto-js format detected, falling back to legacy decryption');
                return this.decryptLegacy(encryptedBuffer, password);
            }

            // Read headers
            const salt = encryptedBuffer.slice(0, this.SALT_LEN);
            const iv = encryptedBuffer.slice(this.SALT_LEN, this.SALT_LEN + this.IV_LEN);
            const tag = encryptedBuffer.slice(this.SALT_LEN + this.IV_LEN, this.SALT_LEN + this.IV_LEN + this.TAG_LEN);
            const ciphertext = encryptedBuffer.slice(this.SALT_LEN + this.IV_LEN + this.TAG_LEN);

            const key = this.deriveKey(password, salt);
            const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            decipher.setAuthTag(tag);

            return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        } catch (error) {
            console.error('Decryption failed. Please check the password and try again.');
            throw new Error('Invalid password or corrupted file');
        }
    }

    /**
     * Decrypt using legacy crypto-js
     */
    static decryptLegacy(encryptedBuffer, password) {
        try {
            const encryptedBase64 = encryptedBuffer.toString('base64');
            const decrypted = CryptoJS.AES.decrypt(encryptedBase64, password, {
                mode: CryptoJS.mode.CBC,
                padding: CryptoJS.pad.Pkcs7
            });
            const wordArray = CryptoJS.enc.Latin1.stringify(decrypted);
            if (!wordArray) throw new Error('Decryption failed');
            return Buffer.from(wordArray, 'binary');
        } catch (error) {
            throw new Error('Legacy decryption failed: ' + error.message);
        }
    }

    /**
     * Stream encryption from input file path to output file path
     */
    static encryptFileStream(inputPath, outputPath, password) {
        return new Promise((resolve, reject) => {
            try {
                const salt = crypto.randomBytes(this.SALT_LEN);
                const iv = crypto.randomBytes(this.IV_LEN);
                const key = this.deriveKey(password, salt);

                const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
                const inputStream = fs.createReadStream(inputPath);
                const outputStream = fs.createWriteStream(outputPath);

                // Write header: Salt + IV
                outputStream.write(salt);
                outputStream.write(iv);

                inputStream.pipe(cipher).pipe(outputStream);

                outputStream.on('finish', () => {
                    try {
                        const tag = cipher.getAuthTag();
                        // Append the tag at the end of the file
                        const appendStream = fs.createWriteStream(outputPath, { flags: 'a' });
                        appendStream.write(tag, () => {
                            appendStream.end();
                            resolve();
                        });
                    } catch (err) {
                        reject(err);
                    }
                });

                inputStream.on('error', reject);
                cipher.on('error', reject);
                outputStream.on('error', reject);
            } catch (err) {
                reject(err);
            }
        });
    }

    /**
     * Create a decrypted readable stream directly from an encrypted file on disk
     */
    static createDecryptStream(filePath, password) {
        // Read file size and headers first
        const fd = fs.openSync(filePath, 'r');
        const stats = fs.fstatSync(fd);
        const fileSize = stats.size;

        if (fileSize < this.SALT_LEN + this.IV_LEN + this.TAG_LEN) {
            fs.closeSync(fd);
            throw new Error('Encrypted file is too small or corrupted');
        }

        // Read magic bytes to check for legacy format
        const magicBuffer = Buffer.alloc(8);
        fs.readSync(fd, magicBuffer, 0, 8, 0);
        if (magicBuffer.toString('utf8') === 'Salted__') {
            fs.closeSync(fd);
            // Legacy files are decrypted in-memory (they are usually small anyway)
            console.log('[Crypto Stream] Legacy file detected, using in-memory decryption');
            const fileBuf = fs.readFileSync(filePath);
            const decryptedBuf = this.decryptLegacy(fileBuf, password);
            const { Readable } = require('stream');
            return Readable.from(decryptedBuf);
        }

        // Read Salt, IV, and Auth Tag
        const salt = Buffer.alloc(this.SALT_LEN);
        const iv = Buffer.alloc(this.IV_LEN);
        const tag = Buffer.alloc(this.TAG_LEN);

        fs.readSync(fd, salt, 0, this.SALT_LEN, 0);
        fs.readSync(fd, iv, 0, this.IV_LEN, this.SALT_LEN);
        fs.readSync(fd, tag, 0, this.TAG_LEN, fileSize - this.TAG_LEN);
        fs.closeSync(fd);

        // Derive key and create decipher
        const key = this.deriveKey(password, salt);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);

        // Create stream for ciphertext (excluding Salt + IV at start, and Tag at end)
        const startOffset = this.SALT_LEN + this.IV_LEN;
        const endOffset = fileSize - this.TAG_LEN - 1;

        const ciphertextStream = fs.createReadStream(filePath, {
            start: startOffset,
            end: endOffset
        });

        // Pipe ciphertext through decipher
        return ciphertextStream.pipe(decipher);
    }

    static generateKey() {
        return crypto.randomBytes(32).toString('hex');
    }
}

module.exports = FileCrypto;
