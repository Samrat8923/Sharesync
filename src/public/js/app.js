// Global State
let currentTab = 'dashboard';
let sharedFiles = [];
let connectedDevices = [];
let eventSource = null;

const isGuestMode = window.location.pathname !== '/' && window.location.pathname !== '/dashboard';

// Modal variables
let decryptFileId = null;
let decryptCallback = null;

// DOM Elements
document.addEventListener('DOMContentLoaded', () => {
    // Initialize Icons
    if (window.lucide) {
        window.lucide.createIcons();
    }

    // Initialize Theme
    initTheme();

    // Tab Navigation
    document.querySelectorAll('.nav-item').forEach(item => {
        item.addEventListener('click', () => {
            const tabName = item.getAttribute('data-tab');
            switchTab(tabName);
        });
    });

    // Copy URL buttons
    document.body.addEventListener('click', (e) => {
        const copyBtn = e.target.closest('.copy-btn');
        if (copyBtn) {
            const targetId = copyBtn.getAttribute('data-target');
            const targetEl = document.getElementById(targetId);
            if (targetEl) {
                const textToCopy = targetEl.textContent || targetEl.value;
                navigator.clipboard.writeText(textToCopy).then(() => {
                    showToast('Copied to clipboard!', 'success');
                }).catch(() => {
                    showToast('Failed to copy link', 'error');
                });
            }
        }
    });

    // File/Folder Upload setup
    initUploadSystem();

    // Search and Sort
    document.getElementById('file-search').addEventListener('input', renderFilesList);
    document.getElementById('file-sort').addEventListener('change', renderFilesList);

    // Encryption settings toggles
    const encryptCheck = document.getElementById('encrypt-check');
    const encryptFields = document.getElementById('encryption-fields');
    encryptCheck.addEventListener('change', (e) => {
        encryptFields.style.display = e.target.checked ? 'block' : 'none';
        if (!e.target.checked) {
            document.getElementById('encrypt-pass').value = '';
            document.getElementById('encrypt-pass-confirm').value = '';
            updatePasswordStrength('');
        }
    });

    // Password strength check
    document.getElementById('encrypt-pass').addEventListener('input', (e) => {
        updatePasswordStrength(e.target.value);
    });

    // Password show/hide toggle
    document.querySelectorAll('.password-toggle-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const targetId = btn.getAttribute('data-target');
            const input = document.getElementById(targetId);
            const icon = btn.querySelector('i');
            if (input.type === 'password') {
                input.type = 'text';
                icon.setAttribute('data-lucide', 'eye-off');
            } else {
                input.type = 'password';
                icon.setAttribute('data-lucide', 'eye');
            }
            if (window.lucide) window.lucide.createIcons();
        });
    });

    // Decryption Modal controls
    document.getElementById('decrypt-close').addEventListener('click', closeDecryptModal);
    document.getElementById('decrypt-cancel').addEventListener('click', closeDecryptModal);
    document.getElementById('decrypt-submit').addEventListener('click', submitDecryption);
    document.getElementById('decrypt-pass-input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitDecryption();
    });

    // Preview Modal controls
    document.getElementById('preview-close').addEventListener('click', () => {
        document.getElementById('preview-modal').classList.remove('active');
        document.getElementById('preview-body').innerHTML = '';
    });

    // Set Access Point URLs & QR Codes
    const origin = window.location.origin;
    document.getElementById('dash-url-send').textContent = `${origin}/send`;
    document.getElementById('dash-url-receive').textContent = `${origin}/receive`;
    const receiveUrlDisplay = document.getElementById('receive-url-display');
    if (receiveUrlDisplay) receiveUrlDisplay.textContent = `${origin}/receive`;

    const dashQr = document.getElementById('dash-qr');
    const receiveQr = document.getElementById('receive-qr');

    if (dashQr) {
        dashQr.innerHTML = `<img src="/api/qr?text=${encodeURIComponent(origin)}" alt="QR Code" style="width:100%;height:100%;object-fit:contain;">`;
    }
    if (receiveQr) {
        receiveQr.innerHTML = `<img src="/api/qr?text=${encodeURIComponent(origin + '/receive')}" alt="QR Code" style="width:100%;height:100%;object-fit:contain;">`;
    }

    // Handle Client-Side Routing and Guest Mode
    handleRouting();

    // Load initial data
    refreshData();

    // Start SSE stream for real-time updates
    initRealtimeEvents();
});

// Routing and view adjustment helper
function handleRouting() {
    if (isGuestMode) {
        // Hide sidebar navigation for guests
        const sidebar = document.querySelector('.sidebar');
        if (sidebar) sidebar.style.display = 'none';

        // Switch to the target tab based on path
        if (window.location.pathname.startsWith('/receive')) {
            switchTab('send');
            // Change panel headers to guest uploader styling
            document.getElementById('page-title').textContent = 'ShareSync Upload Portal';
            document.getElementById('page-subtitle').textContent = 'Upload files directly to the host machine';
        } else {
            switchTab('files');
            // Change headers to guest downloader styling
            document.getElementById('page-title').textContent = 'ShareSync Download Portal';
            document.getElementById('page-subtitle').textContent = 'Download files shared by the host machine';
        }
    } else {
        // Normal client-side router
        const path = window.location.pathname.replace(/^\//, '') || 'dashboard';
        switchTab(path);
    }
}

// Router popstate listener
window.addEventListener('popstate', () => {
    handleRouting();
});

// Theme Management
function initTheme() {
    const themeBtn = document.getElementById('theme-toggle-btn');
    const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const storedTheme = localStorage.getItem('theme');

    if (storedTheme === 'light' || (!storedTheme && !systemPrefersDark)) {
        document.body.classList.remove('dark-theme');
        document.body.classList.add('light-theme');
    } else {
        document.body.classList.remove('light-theme');
        document.body.classList.add('dark-theme');
    }

    themeBtn.addEventListener('click', () => {
        if (document.body.classList.contains('dark-theme')) {
            document.body.classList.remove('dark-theme');
            document.body.classList.add('light-theme');
            localStorage.setItem('theme', 'light');
        } else {
            document.body.classList.remove('light-theme');
            document.body.classList.add('dark-theme');
            localStorage.setItem('theme', 'dark');
        }
    });
}

// Navigation Tabs
function switchTab(tabName) {
    currentTab = tabName;
    
    // Update nav item active states
    document.querySelectorAll('.nav-item').forEach(item => {
        if (item.getAttribute('data-tab') === tabName) {
            item.classList.add('active');
        } else {
            item.classList.remove('active');
        }
    });

    // Update panel active states
    document.querySelectorAll('.tab-panel').forEach(panel => {
        if (panel.id === `tab-${tabName}`) {
            panel.classList.add('active');
        } else {
            panel.classList.remove('active');
        }
    });

    // Update headers
    const titleMap = {
        dashboard: { title: 'Dashboard', subtitle: 'Overview of your shared assets and activity' },
        send: { title: 'Share Files', subtitle: 'Distribute local files/folders with automatic expiration and GCM encryption' },
        files: { title: 'Shared Files', subtitle: 'Manage active downloads, access links, and file contents' },
        receive: { title: 'Receive Area', subtitle: 'Let other local devices push files directly to you' },
        devices: { title: 'Connected Devices', subtitle: 'View local clients currently scanning or requesting transfers' }
    };

    const header = titleMap[tabName] || titleMap.dashboard;
    document.getElementById('page-title').textContent = header.title;
    document.getElementById('page-subtitle').textContent = header.subtitle;

    // Update browser URL
    if (!isGuestMode) {
        window.history.pushState(null, '', tabName === 'dashboard' ? '/' : '/' + tabName);
    }

    // Refresh tab specific data
    refreshData();
}

// Upload Handling
function initUploadSystem() {
    const dropZone = document.getElementById('drop-zone');
    const filePicker = document.getElementById('file-picker');
    const folderPicker = document.getElementById('folder-picker');
    const clearSelectedBtn = document.getElementById('clear-selected-btn');
    const uploadForm = document.getElementById('upload-form');
    
    let selectedFiles = [];

    const updateSelectedUI = () => {
        const container = document.getElementById('selected-files-container');
        const list = document.getElementById('selected-files-list');
        const countText = document.getElementById('selected-count');

        if (selectedFiles.length === 0) {
            container.style.display = 'none';
            list.innerHTML = '';
            return;
        }

        container.style.display = 'block';
        countText.textContent = `${selectedFiles.length} item(s) selected`;
        
        list.innerHTML = selectedFiles.map((file, idx) => `
            <div class="selected-file-row">
                <i data-lucide="file"></i>
                <span class="selected-file-name" title="${file.name}">${file.name}</span>
                <span class="selected-file-size">${formatBytes(file.size)}</span>
                <button type="button" class="btn btn-sm btn-ghost btn-danger remove-file-btn" data-index="${idx}">&times;</button>
            </div>
        `).join('');

        if (window.lucide) window.lucide.createIcons();

        // Bind individual removals
        list.querySelectorAll('.remove-file-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(btn.getAttribute('data-index'));
                selectedFiles.splice(index, 1);
                updateSelectedUI();
            });
        });
    };

    // Dropzone events
    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('dragover');
    });

    dropZone.addEventListener('dragleave', () => {
        dropZone.classList.remove('dragover');
    });

    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.classList.remove('dragover');
        if (e.dataTransfer.files) {
            selectedFiles = [...selectedFiles, ...Array.from(e.dataTransfer.files)];
            updateSelectedUI();
        }
    });

    // File picker change
    filePicker.addEventListener('change', (e) => {
        if (e.target.files) {
            selectedFiles = [...selectedFiles, ...Array.from(e.target.files)];
            updateSelectedUI();
        }
    });

    // Folder picker change
    folderPicker.addEventListener('change', (e) => {
        if (e.target.files) {
            selectedFiles = [...selectedFiles, ...Array.from(e.target.files)];
            updateSelectedUI();
        }
    });

    // Clear Button
    clearSelectedBtn.addEventListener('click', () => {
        selectedFiles = [];
        updateSelectedUI();
    });

    // Form submission (XHR for progress mapping)
    uploadForm.addEventListener('submit', (e) => {
        e.preventDefault();

        if (selectedFiles.length === 0) {
            showToast('Please select at least one file or folder', 'warning');
            return;
        }

        const isEncrypted = document.getElementById('encrypt-check').checked;
        const password = document.getElementById('encrypt-pass').value;
        const confirmPass = document.getElementById('encrypt-pass-confirm').value;

        if (isEncrypted) {
            if (!password) {
                showToast('Please enter an encryption password', 'error');
                return;
            }
            if (password !== confirmPass) {
                showToast('Passwords do not match', 'error');
                return;
            }
        }

        const formData = new FormData();
        
        // Append all selected files
        selectedFiles.forEach(file => {
            // For folder uploads, browser stores relativePath in file.webkitRelativePath
            const name = file.webkitRelativePath || file.name;
            formData.append('files', file, name);
        });

        formData.append('encrypt', isEncrypted);
        formData.append('password', password);
        formData.append('expiry', document.getElementById('share-expiry').value);
        formData.append('limit', document.getElementById('share-limit').value);
        formData.append('target', window.location.pathname.startsWith('/receive') ? 'receive' : 'send');

        // UI progress update
        const progressCard = document.getElementById('upload-progress-card');
        const progressFill = document.getElementById('progress-fill');
        const progressPct = document.getElementById('progress-pct');
        const progressDetails = document.getElementById('progress-details');
        const submitBtn = document.getElementById('upload-submit-btn');

        progressCard.style.display = 'block';
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="spin-icon">🔄</i> Processing...';

        const xhr = new XMLHttpRequest();
        
        // Upload route depends on whether we are in "Send" panel or "Receive" panel (here we upload to send)
        xhr.open('POST', '/api/shares/upload', true);

        xhr.upload.addEventListener('progress', (event) => {
            if (event.lengthComputable) {
                const pct = Math.round((event.loaded / event.total) * 100);
                progressFill.style.width = `${pct}%`;
                progressPct.textContent = `${pct}%`;
                progressDetails.textContent = `Uploaded ${formatBytes(event.loaded)} of ${formatBytes(event.total)}`;
            }
        });

        xhr.onload = () => {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i data-lucide="upload-cloud"></i> Share Upload';
            if (window.lucide) window.lucide.createIcons();

            if (xhr.status >= 200 && xhr.status < 300) {
                showToast('Upload shared successfully!', 'success');
                selectedFiles = [];
                updateSelectedUI();
                uploadForm.reset();
                encryptFields.style.display = 'none';
                progressCard.style.display = 'none';
                switchTab('files');
            } else {
                showToast(`Upload failed: ${xhr.responseText || 'Server error'}`, 'error');
            }
        };

        xhr.onerror = () => {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i data-lucide="upload-cloud"></i> Share Upload';
            if (window.lucide) window.lucide.createIcons();
            showToast('Network error occurred during upload', 'error');
        };

        xhr.send(formData);
    });
}

// Password Strength meter calculations
function updatePasswordStrength(pwd) {
    const bar = document.getElementById('strength-bar');
    const label = document.getElementById('strength-label');
    
    // Clear styles
    bar.className = 'strength-bar';
    
    if (!pwd) {
        bar.style.width = '0%';
        label.textContent = 'Enter password';
        return;
    }

    let score = 0;
    if (pwd.length >= 8) score++;
    if (/[A-Z]/.test(pwd)) score++;
    if (/[0-9]/.test(pwd)) score++;
    if (/[^A-Za-z0-9]/.test(pwd)) score++;

    if (score <= 1) {
        bar.classList.add('weak');
        label.textContent = 'Weak password (should be 8+ chars, contain upper, number, symbol)';
    } else if (score === 2) {
        bar.classList.add('fair');
        label.textContent = 'Fair';
    } else if (score === 3) {
        bar.classList.add('good');
        label.textContent = 'Good';
    } else {
        bar.classList.add('strong');
        label.textContent = 'Strong & Secure!';
    }
}

// Data Fetching
async function refreshData() {
    try {
        const statsRes = await fetch('/api/stats');
        const stats = await statsRes.json();
        updateStatsUI(stats);

        const sharesRes = await fetch('/api/shares');
        sharedFiles = await sharesRes.json();
        renderFilesList();

        const devicesRes = await fetch('/api/devices');
        connectedDevices = await devicesRes.json();
        updateDevicesUI(connectedDevices);
    } catch (err) {
        console.error('Error refreshing data:', err);
    }
}

// UI Rendering
function updateStatsUI(stats) {
    document.getElementById('stat-storage').textContent = formatBytes(stats.totalStorageUsed || 0);
    document.getElementById('stat-files').textContent = stats.activeSharesCount || 0;
    document.getElementById('stat-downloads').textContent = stats.totalDownloads || 0;
    document.getElementById('stat-uploads').textContent = stats.totalUploads || 0;
}

function updateDevicesUI(devices) {
    const recentList = document.getElementById('recent-devices-list');
    const mainGrid = document.getElementById('devices-grid');
    const badge = document.getElementById('device-count-badge');

    badge.textContent = devices.length;

    // Mini list in Dashboard
    if (devices.length === 0) {
        recentList.innerHTML = `
            <div class="empty-state">
                <i data-lucide="smartphone"></i>
                <p>No active connections</p>
            </div>`;
    } else {
        recentList.innerHTML = devices.slice(0, 5).map(d => `
            <div class="device-row-mini">
                <span class="device-icon-box" style="width:24px;height:24px;font-size:12px;">
                    ${d.os === 'Windows' ? '💻' : d.os === 'macOS' ? '💻' : '📱'}
                </span>
                <span class="device-name" style="font-size:12px;">${d.browser} on ${d.os}</span>
                <span class="device-ip" style="font-size:10px;margin-left:auto;">${d.ip}</span>
            </div>
        `).join('');
    }

    // Devices page grid
    if (devices.length === 0) {
        mainGrid.innerHTML = `
            <div class="empty-state">
                <i data-lucide="smartphone"></i>
                <h3>No connected devices</h3>
                <p>Establish client connections via scanning the QR code.</p>
            </div>`;
    } else {
        mainGrid.innerHTML = devices.map(d => `
            <div class="device-card">
                <div class="device-icon-box">
                    <i data-lucide="${d.icon || 'smartphone'}"></i>
                </div>
                <div class="device-info">
                    <span class="device-name">${d.browser} on ${d.os}</span>
                    <span class="device-ip">${d.ip}</span>
                    <span class="device-time">Active: ${new Date(d.lastActive).toLocaleTimeString()}</span>
                </div>
            </div>
        `).join('');
    }

    if (window.lucide) window.lucide.createIcons();
}

function renderFilesList() {
    const grid = document.getElementById('shared-files-grid');
    const searchVal = document.getElementById('file-search').value.toLowerCase();
    const sortVal = document.getElementById('file-sort').value;

    let filtered = sharedFiles.filter(f => f.name.toLowerCase().includes(searchVal));

    // Sort files
    filtered.sort((a, b) => {
        if (sortVal === 'date-desc') return b.uploadedAt - a.uploadedAt;
        if (sortVal === 'date-asc') return a.uploadedAt - b.uploadedAt;
        if (sortVal === 'name-asc') return a.name.localeCompare(b.name);
        if (sortVal === 'name-desc') return b.name.localeCompare(a.name);
        if (sortVal === 'size-desc') return b.size - a.size;
        if (sortVal === 'size-asc') return a.size - b.size;
        if (sortVal === 'type-asc') {
            const extA = a.name.split('.').pop() || '';
            const extB = b.name.split('.').pop() || '';
            return extA.localeCompare(extB);
        }
        return 0;
    });

    if (filtered.length === 0) {
        grid.innerHTML = `
            <div class="empty-state">
                <i data-lucide="folder-open"></i>
                <h3>No matching files found</h3>
                <p>Try refining your search term or upload a new file.</p>
            </div>`;
        if (window.lucide) window.lucide.createIcons();
        return;
    }

    grid.innerHTML = filtered.map(f => {
        const isEncrypted = f.isEncrypted;
        const icon = getFileIcon(f.name);
        const relativeDownloadUrl = `/s/${f.id}`;
        const absoluteDownloadUrl = `${window.location.origin}${relativeDownloadUrl}`;

        // Create badges HTML
        let badgesHtml = '';
        if (isEncrypted) badgesHtml += `<span class="file-badge badge-encrypted">Encrypted</span>`;
        if (f.isOneTime) badgesHtml += `<span class="file-badge badge-onetime">One-Time</span>`;
        if (f.expiresAt) {
            const timeLeft = Math.max(0, Math.round((f.expiresAt - Date.now()) / (60 * 1000)));
            badgesHtml += `<span class="file-badge badge-expiry">Exp: ${timeLeft}m</span>`;
        }

        // Hide delete action button if in guest mode
        const deleteBtnHtml = isGuestMode 
            ? '' 
            : `<button class="btn btn-sm btn-ghost btn-danger" onclick="deleteShare('${f.id}')">
                   <i data-lucide="trash-2"></i>
               </button>`;

        return `
            <div class="file-card" data-id="${f.id}">
                <div class="file-preview-area" onclick="triggerFilePreview('${f.id}')">
                    <div class="badge-overlay">${badgesHtml}</div>
                    <i data-lucide="${icon}" class="file-preview-icon"></i>
                </div>
                <div class="file-info-area">
                    <div class="file-title-row">
                        <i data-lucide="file" class="file-type-icon"></i>
                        <span class="file-title" title="${f.name}">${f.name}</span>
                    </div>
                    <div class="file-meta-row">
                        <span>${formatBytes(f.size)}</span>
                        <span>•</span>
                        <span>${f.downloadsCount || 0} dl</span>
                        <span>•</span>
                        <span>${new Date(f.uploadedAt).toLocaleDateString()}</span>
                    </div>
                </div>
                <div class="file-actions-row">
                    <input type="hidden" id="link-${f.id}" value="${absoluteDownloadUrl}">
                    <button class="btn btn-sm btn-icon copy-btn" data-target="link-${f.id}" title="Copy Link">
                        <i data-lucide="copy"></i>
                    </button>
                    ${isEncrypted 
                        ? `<button class="btn btn-sm btn-primary" onclick="triggerDownloadSecure('${f.id}')">
                             <i data-lucide="lock"></i> Decrypt
                           </button>` 
                        : `<a class="btn btn-sm btn-primary" href="${relativeDownloadUrl}" download="${f.name}">
                             <i data-lucide="download"></i> Download
                           </a>`
                    }
                    ${deleteBtnHtml}
                </div>
            </div>
        `;
    }).join('');

    if (window.lucide) window.lucide.createIcons();
}

// Download flow
function triggerDownloadSecure(id) {
    openDecryptModal(id, (password) => {
        // Trigger download with password query parameter
        const relativeUrl = `/s/${id}?password=${encodeURIComponent(password)}`;
        const a = document.createElement('a');
        a.href = relativeUrl;
        a.download = ''; // Let browser use Content-Disposition header
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        
        // Refresh grid download count
        setTimeout(refreshData, 1000);
    });
}

// File Previews
function triggerFilePreview(id) {
    const file = sharedFiles.find(f => f.id === id);
    if (!file) return;

    if (file.isEncrypted) {
        openDecryptModal(id, (password) => {
            // Fetch decrypted content as a Blob using password
            showPreviewLoading();
            fetch(`/s/${id}?password=${encodeURIComponent(password)}`)
                .then(res => {
                    if (!res.ok) throw new Error('Decryption verification failed');
                    return res.blob();
                })
                .then(blob => {
                    const objectUrl = URL.createObjectURL(blob);
                    renderPreviewContent(file.name, objectUrl);
                })
                .catch(err => {
                    showToast('Decryption failed. Please check the password.', 'error');
                });
        });
    } else {
        showPreviewLoading();
        const objectUrl = `/s/${id}`;
        renderPreviewContent(file.name, objectUrl);
    }
}

function showPreviewLoading() {
    const modal = document.getElementById('preview-modal');
    const body = document.getElementById('preview-body');
    document.getElementById('preview-title').textContent = 'Loading Preview...';
    
    body.innerHTML = `
        <div class="align-center justify-center" style="display:flex;flex-direction:column;gap:12px;padding:32px;">
            <div class="spin-icon" style="font-size:32px;">🔄</div>
            <p class="text-muted">Loading preview, please wait...</p>
        </div>`;
    modal.classList.add('active');
}

function renderPreviewContent(fileName, srcUrl) {
    const body = document.getElementById('preview-body');
    document.getElementById('preview-title').textContent = fileName;
    
    const ext = fileName.split('.').pop().toLowerCase();
    
    const imageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp'];
    const audioExtensions = ['mp3', 'wav', 'ogg', 'aac', 'm4a', 'flac'];
    const videoExtensions = ['mp4', 'webm', 'ogg', 'mkv', 'mov'];
    const textExtensions = ['txt', 'js', 'json', 'css', 'html', 'md', 'py', 'java', 'c', 'cpp', 'sh', 'xml', 'yaml', 'yml'];

    if (imageExtensions.includes(ext)) {
        body.innerHTML = `<img src="${srcUrl}" class="media-preview-box" alt="Preview">`;
    } else if (audioExtensions.includes(ext)) {
        body.innerHTML = `<audio src="${srcUrl}" controls class="media-preview-box" autoplay style="width: 80%;"></audio>`;
    } else if (videoExtensions.includes(ext)) {
        body.innerHTML = `<video src="${srcUrl}" controls class="media-preview-box" autoplay style="width: 90%;"></video>`;
    } else if (ext === 'pdf') {
        body.innerHTML = `<embed src="${srcUrl}" type="application/pdf" class="pdf-preview-box">`;
    } else if (textExtensions.includes(ext)) {
        fetch(srcUrl)
            .then(res => res.text())
            .then(text => {
                body.innerHTML = `<pre class="text-preview-box"><code id="code-snippet">${escapeHtml(text)}</code></pre>`;
            })
            .catch(err => {
                body.innerHTML = `<p class="text-muted">Failed to load text preview</p>`;
            });
    } else {
        body.innerHTML = `
            <div class="empty-state">
                <i data-lucide="eye-off"></i>
                <p>Previews are not supported for this file type (${ext})</p>
                <a class="btn btn-primary" href="${srcUrl}" download="${fileName}">Download File</a>
            </div>`;
        if (window.lucide) window.lucide.createIcons();
    }
}

// Decrypt Modal logic
function openDecryptModal(id, callback) {
    decryptFileId = id;
    decryptCallback = callback;
    document.getElementById('decrypt-pass-input').value = '';
    document.getElementById('decrypt-error').style.display = 'none';
    document.getElementById('decrypt-modal').classList.add('active');
    document.getElementById('decrypt-pass-input').focus();
}

function closeDecryptModal() {
    document.getElementById('decrypt-modal').classList.remove('active');
    decryptFileId = null;
    decryptCallback = null;
}

async function submitDecryption() {
    const password = document.getElementById('decrypt-pass-input').value;
    const errorEl = document.getElementById('decrypt-error');

    if (!password) {
        errorEl.textContent = 'Please enter password';
        errorEl.style.display = 'block';
        return;
    }

    try {
        // Send a head or simple verification fetch to check decryption status
        const testRes = await fetch(`/s/${decryptFileId}?password=${encodeURIComponent(password)}`, { method: 'HEAD' });
        
        if (testRes.status === 400 || testRes.status === 401) {
            errorEl.textContent = 'Invalid decryption password. Please check and try again.';
            errorEl.style.display = 'block';
            return;
        }

        if (!testRes.ok) {
            throw new Error();
        }

        // Pass matches
        closeDecryptModal();
        if (decryptCallback) {
            decryptCallback(password);
        }
    } catch (e) {
        errorEl.textContent = 'Verification failed. Password might be incorrect.';
        errorEl.style.display = 'block';
    }
}

// Delete shares
async function deleteShare(id) {
    if (!confirm('Are you sure you want to revoke/delete this share?')) return;
    try {
        const res = await fetch(`/api/shares/delete/${id}`, { method: 'POST' });
        if (res.ok) {
            showToast('Share deleted successfully', 'success');
            refreshData();
        } else {
            showToast('Failed to delete share', 'error');
        }
    } catch (e) {
        showToast('Error deleting share', 'error');
    }
}

// SSE Events
function initRealtimeEvents() {
    eventSource = new EventSource('/api/events');
    
    eventSource.onopen = () => {
        document.getElementById('status-text').textContent = 'Connected (Live)';
        const dot = document.querySelector('.status-dot');
        dot.className = 'status-dot online';
    };

    eventSource.onerror = (e) => {
        document.getElementById('status-text').textContent = 'Connecting...';
        const dot = document.querySelector('.status-dot');
        dot.className = 'status-dot offline';
    };

    eventSource.addEventListener('share_created', (e) => {
        const data = JSON.parse(e.data);
        showToast(`📁 New Share Created: ${data.name}`, 'info');
        refreshData();
    });

    eventSource.addEventListener('file_downloaded', (e) => {
        const data = JSON.parse(e.data);
        showToast(`📥 File Downloaded: ${data.name}`, 'success');
        refreshData();
    });

    eventSource.addEventListener('share_expired', (e) => {
        const data = JSON.parse(e.data);
        showToast(`⏳ Share Expired: ${data.name}`, 'warning');
        refreshData();
    });

    eventSource.addEventListener('decryption_failed', (e) => {
        const data = JSON.parse(e.data);
        showToast(`🔒 Decryption failed for file: ${data.name}`, 'error');
    });
}

// Toast Notifications
function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    
    let iconName = 'info';
    if (type === 'success') iconName = 'check-circle';
    if (type === 'error') iconName = 'alert-triangle';
    if (type === 'warning') iconName = 'clock';

    toast.innerHTML = `
        <i data-lucide="${iconName}"></i>
        <span>${message}</span>
    `;
    
    container.appendChild(toast);
    if (window.lucide) window.lucide.createIcons();

    setTimeout(() => {
        toast.remove();
    }, 3000);
}

// Utility functions
function formatBytes(bytes, decimals = 2) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

function getFileIcon(fileName) {
    const ext = fileName.split('.').pop().toLowerCase();
    const imageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'];
    const audioExtensions = ['mp3', 'wav', 'ogg', 'm4a'];
    const videoExtensions = ['mp4', 'webm', 'ogg', 'mkv', 'mov'];
    
    if (imageExtensions.includes(ext)) return 'file-image';
    if (audioExtensions.includes(ext)) return 'file-audio';
    if (videoExtensions.includes(ext)) return 'file-video';
    if (ext === 'pdf') return 'file-text';
    return 'file';
}

function escapeHtml(text) {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}
