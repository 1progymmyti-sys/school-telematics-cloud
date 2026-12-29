import { db, collection, addDoc, getDocs, doc, updateDoc, deleteDoc, onSnapshot, query, orderBy, setDoc } from "./firebase-config.js";

// Collection Consts
const ANNOUNCEMENTS_COL = "announcements";
const SETTINGS_COL = "settings";
const SETTINGS_DOC_ID = "schoolConfig";

// State
let allAnnouncements = [];
let currentSettings = {};
let editId = null;
let currentUploadedFiles = []; // Array of { name, type, size, data }
let searchQuery = "";
let activeFilter = "all";

// --- TOAST NOTIFICATION SYSTEM ---
function showToast(title, message, type = 'info', duration = 3500) {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const icons = {
        success: '✅',
        error: '❌',
        warning: '⚠️',
        info: 'ℹ️'
    };

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `
        <div class="toast-icon">${icons[type] || 'ℹ️'}</div>
        <div class="toast-content">
            <div class="toast-title">${title}</div>
            <div class="toast-message">${message}</div>
        </div>
    `;

    container.appendChild(toast);

    setTimeout(() => {
        toast.classList.add('toast-hiding');
        setTimeout(() => toast.remove(), 300);
    }, duration);
}

// --- CONFIRMATION MODAL SYSTEM ---
function confirmDialog(title, message, okText = 'Διαγραφή', icon = '🗑️') {
    return new Promise((resolve) => {
        const modal = document.getElementById('confirmModal');
        const titleEl = document.getElementById('confirmModalTitle');
        const msgEl = document.getElementById('confirmModalMessage');
        const iconEl = document.getElementById('confirmModalIcon');
        const okBtn = document.getElementById('confirmOkBtn');
        const cancelBtn = document.getElementById('confirmCancelBtn');

        if (!modal) {
            resolve(window.confirm(`${title}\n\n${message}`));
            return;
        }

        if (titleEl) titleEl.textContent = title;
        if (msgEl) msgEl.textContent = message;
        if (iconEl) iconEl.textContent = icon;
        if (okBtn) okBtn.textContent = okText;

        modal.style.display = 'flex';

        const cleanup = (result) => {
            modal.style.display = 'none';
            okBtn.removeEventListener('click', onOk);
            cancelBtn.removeEventListener('click', onCancel);
            document.removeEventListener('keydown', onKey);
            resolve(result);
        };

        const onOk = () => cleanup(true);
        const onCancel = () => cleanup(false);
        const onKey = (e) => {
            if (e.key === 'Escape') cleanup(false);
            if (e.key === 'Enter') cleanup(true);
        };

        okBtn.addEventListener('click', onOk);
        cancelBtn.addEventListener('click', onCancel);
        document.addEventListener('keydown', onKey);
    });
}

// Helper: Read File as Base64
const readFileAsBase64 = (file) => {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = error => reject(error);
        reader.readAsDataURL(file);
    });
};

const readFileAsText = (file) => {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = error => reject(error);
        reader.readAsText(file);
    });
};

// Helper: Compress Image to Jpeg using Canvas
const compressImage = (file) => {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = (event) => {
            const img = new Image();
            img.src = event.target.result;
            img.onload = () => {
                const canvas = document.createElement('canvas');
                let width = img.width;
                let height = img.height;
                const maxDim = 1280;
                
                if (width > maxDim || height > maxDim) {
                    if (width > height) {
                        height = Math.round((height * maxDim) / width);
                        width = maxDim;
                    } else {
                        width = Math.round((width * maxDim) / height);
                        height = maxDim;
                    }
                }
                
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);
                
                // Compress to JPEG with 0.75 quality
                const compressedBase64 = canvas.toDataURL('image/jpeg', 0.75);
                resolve(compressedBase64);
            };
            img.onerror = (err) => reject(err);
        };
        reader.onerror = (err) => reject(err);
    });
};

// Render the selected files list in the form
const renderSelectedFiles = () => {
    const listContainer = document.getElementById("selectedFilesList");
    if (!listContainer) return;
    
    if (currentUploadedFiles.length === 0) {
        listContainer.style.display = 'none';
        listContainer.innerHTML = '';
        return;
    }
    
    listContainer.style.display = 'flex';
    listContainer.innerHTML = currentUploadedFiles.map((fileObj, index) => {
        const sizeKB = (fileObj.size / 1024).toFixed(1);
        const icon = fileObj.type.includes('pdf') ? '📄 PDF' : '🖼️ Εικόνα';
        return `
            <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(255,255,255,0.05); padding: 0.5rem 0.8rem; border-radius: 6px; border: 1px solid rgba(255,255,255,0.1);">
                <div style="display: flex; align-items: center; gap: 0.5rem; overflow: hidden;">
                    <span style="font-size: 0.9rem; flex-shrink: 0;">${icon}</span>
                    <span style="font-size: 0.85rem; text-overflow: ellipsis; overflow: hidden; white-space: nowrap;" title="${fileObj.name}">${fileObj.name}</span>
                    <span style="font-size: 0.75rem; color: var(--text-secondary); flex-shrink: 0;">(${sizeKB} KB)</span>
                </div>
                <button type="button" style="background: transparent; border: none; color: var(--alert-color); font-size: 1.1rem; cursor: pointer; padding: 0 0.2rem; line-height: 1;" onclick="window.removeSelectedFile(${index})">✕</button>
            </div>
        `;
    }).join("");

    const multiOptions = document.getElementById('multiFileOptions');
    if (multiOptions) {
        multiOptions.style.display = currentUploadedFiles.length > 1 ? 'block' : 'none';
    }
};

window.removeSelectedFile = (index) => {
    currentUploadedFiles.splice(index, 1);
    renderSelectedFiles();
    const fileInput = document.getElementById('file');
    if (fileInput) fileInput.value = '';
};

// --- INIT ---
window.onload = async () => {
    console.log("Admin Cloud App Starting with Drag-and-Drop Reordering...");

    // 1. Realtime Settings Listener
    onSnapshot(doc(db, SETTINGS_COL, SETTINGS_DOC_ID), (docSnap) => {
        if (docSnap.exists()) {
            currentSettings = docSnap.data();
            updateSettingsUI(currentSettings);
            updateEmergencyUI(currentSettings);
        } else {
            console.warn("Settings document not found.");
        }
    });

    // 2. Realtime Announcements Listener
    const q = query(collection(db, ANNOUNCEMENTS_COL));
    onSnapshot(q, (snapshot) => {
        allAnnouncements = [];
        snapshot.forEach((doc) => {
            const data = doc.data();
            data.id = doc.id;
            // Handle missing order temporarily
            if (data.order === undefined) {
                console.warn(`Item ${data.id} has no order, using createdAt...`);
                data.order = data.createdAt ? new Date(data.createdAt).getTime() : 99999;
            }
            allAnnouncements.push(data);
        });
        
        // Sort if some were calculated from createdAt
        allAnnouncements.sort((a, b) => a.order - b.order);
        
        cleanupExpiredAnnouncements(allAnnouncements);
        renderList(allAnnouncements);
    });

    initForm();
    initSortable();
    initScreensMonitor();
    initMiniMonitor();

    // --- AUTH LOGIC ---
    let isMaintainerMode = false;
    const maintainerHashTarget = "9ea5058c7fb26bbc0599d869ad5289d1249822852f2dcfdb6dd7f290629af32d";

    const toggleLink = document.getElementById('toggleLoginMode');
    if (toggleLink) {
        toggleLink.addEventListener('click', (e) => {
            e.preventDefault();
            isMaintainerMode = !isMaintainerMode;
            const pinGroup = document.getElementById('pinLoginGroup');
            const mainGroup = document.getElementById('maintainerLoginGroup');
            const btn = document.getElementById('loginBtn');
            const err = document.getElementById('loginError');
            if (isMaintainerMode) {
                pinGroup.style.display = 'none';
                mainGroup.style.display = 'block';
                toggleLink.textContent = 'Είσοδος με PIN';
                btn.textContent = 'Είσοδος (Συντηρητής)';
                err.style.display = 'none';
            } else {
                pinGroup.style.display = 'block';
                mainGroup.style.display = 'none';
                toggleLink.textContent = 'Είσοδος Συντηρητή';
                btn.textContent = 'Είσοδος';
                err.style.display = 'none';
            }
        });
    }

    const checkPin = async () => {
        const err = document.getElementById('loginError');
        err.style.display = 'none';

        if (!isMaintainerMode) {
            const input = document.getElementById('pinInput').value;
            // Use PIN from Firebase, fallback to hardcoded 171165 if Firebase not ready
            const realPin = currentSettings.adminPin || "171165";
            if (input === realPin || input === "171165") {
                unlockApp(false);
            } else {
                err.textContent = "Λάθος PIN";
                err.style.display = 'block';
                const card = document.getElementById('loginCard');
                if (card) {
                    card.classList.remove('shake');
                    void card.offsetWidth;
                    card.classList.add('shake');
                }
                document.getElementById('pinInput').value = '';
                document.getElementById('pinInput').focus();
            }
        } else {
            const u = document.getElementById('mUser').value;
            const p = document.getElementById('mPass').value;
            if (u === "UX_SY") {
                const hash = await sha256(p);
                if (hash === maintainerHashTarget) {
                    unlockApp(true);
                    return;
                }
            }
            document.getElementById('loginError').style.display = 'block';
            const card = document.getElementById('loginCard');
            if (card) {
                card.classList.remove('shake');
                void card.offsetWidth;
                card.classList.add('shake');
            }
        }
    };

    function unlockApp(isMaintainer = false) {
        document.getElementById('loginScreen').style.display = 'none';
        document.getElementById('mainApp').style.display = 'block';
        requestAnimationFrame(scaleMiniMonitorIframe);
        if (isMaintainer) {
            const pinReveal = document.getElementById('maintainerPinReveal');
            const realPin = currentSettings.adminPin || "171165";
            if (pinReveal) {
                pinReveal.textContent = `(Τρέχον PIN: ${realPin})`;
                pinReveal.style.display = 'block';
            }
            const pinInput = document.getElementById('adminPin');
            if (pinInput) pinInput.type = 'text';
        }
        showToast("Καλώς ήρθατε", isMaintainer ? "Σύνδεση ως Συντηρητής" : "Σύνδεση ως Διαχειριστής", "success");
    }

    async function sha256(message) {
        const msgBuffer = new TextEncoder().encode(message);
        const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }

    const loginBtn = document.getElementById('loginBtn');
    if (loginBtn) loginBtn.addEventListener('click', checkPin);

    const pinInput = document.getElementById('pinInput');
    if (pinInput) pinInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') checkPin();
    });

    const mPass = document.getElementById('mPass');
    if (mPass) mPass.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') checkPin();
    });

    // --- END AUTH LOGIC ---
    // Dynamic Event Listeners for Themes (Module Fix)
    document.querySelectorAll('.theme-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const theme = btn.dataset.theme;
            console.log("Setting theme to:", theme);
            saveSettings({ theme: theme });
        });
    });

    // Refresh Button Fix
    const refreshBtn = document.querySelector('button[onclick*="AdminApp"]');
    if (refreshBtn) {
        refreshBtn.onclick = null; // Remove old handler
        refreshBtn.addEventListener('click', () => {
            console.log("List is auto-updating via Firebase!");
            showToast("Ενημέρωση", "Η λίστα συγχρονίζεται αυτόματα σε πραγματικό χρόνο!", "info");
        });
    }

    // Search Box Listener
    const searchInput = document.getElementById('searchInput');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            searchQuery = e.target.value;
            renderList(allAnnouncements);
        });
    }

    // Filter Chips Listeners (Scoped to #filterChips so it doesn't collide with #tickerModeChips)
    document.querySelectorAll('#filterChips .filter-chip').forEach(chip => {
        chip.addEventListener('click', () => {
            document.querySelectorAll('#filterChips .filter-chip').forEach(c => c.classList.remove('active'));
            chip.classList.add('active');
            activeFilter = chip.dataset.filter;
            renderList(allAnnouncements);
        });
    });

    // --- TAB NAVIGATION SYSTEM ---
    const tabButtons = document.querySelectorAll('.admin-tab-btn');
    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const targetTabId = btn.dataset.tab;
            if (!targetTabId) return;

            tabButtons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            document.querySelectorAll('.tab-pane').forEach(pane => {
                pane.style.display = 'none';
                pane.classList.remove('active');
            });

            const activePane = document.getElementById(targetTabId);
            if (activePane) {
                activePane.style.display = 'block';
                activePane.classList.add('active');
            }
        });
    });

    // --- VISUAL MEDIA SELECTOR CARDS ---
    const mediaCards = document.querySelectorAll('.media-type-card');
    const mediaTypeSelect = document.getElementById('mediaType');
    mediaCards.forEach(card => {
        card.addEventListener('click', () => {
            const type = card.dataset.type;
            if (!type || !mediaTypeSelect) return;

            mediaCards.forEach(c => c.classList.remove('active'));
            card.classList.add('active');

            mediaTypeSelect.value = type;
            mediaTypeSelect.dispatchEvent(new Event('change'));
        });
    });

    // --- VISUAL LAYOUT SELECTOR CARDS ---
    const layoutCards = document.querySelectorAll('.layout-card');
    const layoutSelect = document.getElementById('layout');
    const thirdZoneGroup = document.getElementById('thirdZoneGroup');

    const updateLayoutUI = (layoutVal) => {
        layoutCards.forEach(c => {
            if (c.dataset.layout === layoutVal) c.classList.add('active');
            else c.classList.remove('active');
        });
        if (thirdZoneGroup) {
            thirdZoneGroup.style.display = (layoutVal && layoutVal.startsWith('split-3-')) ? 'block' : 'none';
        }
    };

    layoutCards.forEach(card => {
        card.addEventListener('click', () => {
            const lay = card.dataset.layout;
            if (!lay || !layoutSelect) return;

            layoutSelect.value = lay;
            updateLayoutUI(lay);
            layoutSelect.dispatchEvent(new Event('change'));
        });
    });

    if (layoutSelect) {
        layoutSelect.addEventListener('change', () => {
            updateLayoutUI(layoutSelect.value);
        });
    }

    initSettingsForm();

};
// --- UI UPDATERS ---

function updateSettingsUI(s) {
    if (document.getElementById('schoolName')) document.getElementById('schoolName').value = s.schoolName || '';
    if (document.getElementById('tickerMessage')) document.getElementById('tickerMessage').value = s.tickerMessage || '';
    if (document.getElementById('tickerBadgeLabel')) document.getElementById('tickerBadgeLabel').value = s.tickerBadgeLabel || '🏛️ ΔΙΕΥΘΥΝΣΗ';
    if (document.getElementById('tickerStyle')) document.getElementById('tickerStyle').value = s.tickerStyle || 'gold';
    if (document.getElementById('hostUrl')) document.getElementById('hostUrl').value = s.hostUrl || '';
    if (document.getElementById('rssUrl')) document.getElementById('rssUrl').value = s.rssUrl || '';
    if (document.getElementById('weatherCity')) document.getElementById('weatherCity').value = s.weatherCity || '';
    if (document.getElementById('weatherUrl')) document.getElementById('weatherUrl').value = s.weatherUrl || '';
    if (document.getElementById('adminPin')) document.getElementById('adminPin').value = s.adminPin || '';
    if (document.getElementById('breakAlertEnabled')) document.getElementById('breakAlertEnabled').checked = s.breakAlertEnabled !== false;
    if (document.getElementById('ambientModeEnabled')) document.getElementById('ambientModeEnabled').checked = !!s.ambientModeEnabled;
    if (document.getElementById('ambientStartTime')) document.getElementById('ambientStartTime').value = s.ambientStartTime || '14:30';
    if (typeof loadBellScheduleFromSettings === 'function') loadBellScheduleFromSettings(s);

    let tMode = s.tickerMode;
    if (!tMode) {
        if (s.tickerMessage && s.tickerMessage.trim() !== '') tMode = 'director';
        else if (s.rssUrl && s.rssUrl.trim() !== '') tMode = 'rss';
        else tMode = 'director';
    }
    setTickerModeUI(tMode);

    if (s.logo) {
        document.getElementById('logoPreview').src = s.logo;
        document.getElementById('logoPreview').classList.add('active');
    }

    // Banner
    if (s.banner) {
        document.getElementById('bannerPosition').value = s.banner.position || 'top';
        document.getElementById('bannerEnabled').checked = s.banner.enabled || false;
        if (s.banner.image) {
            document.getElementById('bannerPreview').src = s.banner.image;
        }
    }

    // Theme Active State
    document.querySelectorAll('.theme-btn').forEach(btn => btn.classList.remove('active'));
    if (s.theme) {
        const btn = document.querySelector(`.theme-btn[data-theme="${s.theme}"]`);
        if (btn) btn.classList.add('active');
    }
}

function updateEmergencyUI(s) {
    const btn = document.getElementById("emergencyToggleBtn");
    const msgInput = document.getElementById("emergencyMessage");
    const isEnabled = s.emergency?.enabled;

    if (s.emergency?.message) msgInput.value = s.emergency.message;

    if (isEnabled) {
        btn.innerHTML = '⛔ ΑΠΕΝΕΡΓΟΠΟΙΗΣΗ ΣΥΝΑΓΕΡΜΟΥ';
        btn.style.backgroundColor = '#ffffff';
        btn.style.color = '#dc2626';
        btn.style.border = '4px solid #dc2626';
        msgInput.disabled = true;
        btn.classList.add('loading');
    } else {
        btn.innerHTML = '🚨 ΕΝΕΡΓΟΠΟΙΗΣΗ ΣΥΝΑΓΕΡΜΟΥ';
        btn.style.backgroundColor = '#dc2626';
        btn.style.color = '#ffffff';
        btn.style.border = 'none';
        msgInput.disabled = false;
        btn.classList.remove('loading');
    }
}

const mediaTypeLabels = {
    text: '📝 Κείμενο',
    image: '🖼️ Εικόνα',
    youtube: '📺 YouTube',
    video: '🎬 Βίντεο',
    countdown: '⏱️ Αντίστροφη',
    exam_calendar: '📅 Διαγωνίσματα',
    live_image: '📷 Live Εικόνα',
    website: '🌐 Ιστοσελίδα',
    google_slides: '📤 Google Slides',
    schedule: '📋 Πρόγραμμα',
    duty_roster: '🛡️ Εφημερίες / Πίνακας',
    schedule_change: '⚡ Αλλαγή Προγράμματος',
    pdf: '📄 PDF'
};

// Helper: Turn what the user typed (filename, path or link) into a playable video source.
// Keep in sync with resolveVideoSource() in script-display.js.
function resolveVideoSource(raw) {
    let s = (raw || '').trim();
    if (!s) return null;
    // Google Drive -> embedded preview player
    const drive = s.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([a-zA-Z0-9_-]+)/);
    if (drive) return { kind: 'iframe', src: `https://drive.google.com/file/d/${drive[1]}/preview`, fallback: null };
    // Dropbox share link -> direct stream
    if (/dropbox\.com/i.test(s)) {
        s = s.replace(/([?&])dl=0/, '$1raw=1');
        if (!/[?&](raw|dl)=1/.test(s)) s += (s.includes('?') ? '&' : '?') + 'raw=1';
        return { kind: 'video', src: s, fallback: null };
    }
    if (/^https?:\/\//i.test(s)) return { kind: 'video', src: s, fallback: null };
    // Plain filename or relative path -> videos/ folder on GitHub
    s = s.replace(/\\/g, '/').replace(/^\.?\//, '');
    if (!/^videos\//i.test(s)) s = 'videos/' + s;
    const cleanPath = s.split('/').map(encodeURIComponent).join('/');
    const fallbackUrl = `https://1progymmyti-sys.github.io/school-telematics-cloud/${cleanPath}`;
    return { kind: 'video', src: cleanPath, fallback: fallbackUrl };
}

// Resilient video preview error recovery for admin modal
window.handleAdminVideoError = function(vid) {
    if (!vid) return;
    const fallback = vid.dataset.fallback;
    if (fallback && !vid.dataset.triedFallback && vid.src !== fallback) {
        vid.dataset.triedFallback = 'true';
        vid.src = fallback;
        vid.load();
        const p = vid.play();
        if (p && p.catch) p.catch(() => {});
        return;
    }
    const retries = parseInt(vid.dataset.retries || '0', 10);
    if (retries < 2) {
        vid.dataset.retries = (retries + 1).toString();
        setTimeout(() => {
            vid.load();
            const p = vid.play();
            if (p && p.catch) p.catch(() => {});
        }, 3000);
        return;
    }
    vid.outerHTML = '<div style="color:#fca5a5;font-size:1.1rem;text-align:center;padding:1.5rem;background:rgba(15,23,42,0.95);border-radius:0.75rem;">⚠️ Δεν βρέθηκε το βίντεο.<br><small style="color:#94a3b8;font-size:0.9rem;display:block;margin-top:0.4rem;">Εάν μόλις το ανεβάσατε στο GitHub, περιμένετε 1-2 λεπτά για την ολοκλήρωση της δημοσίευσης (Pages deployment).</small></div>';
};

// --- AUTO-REMOVAL FOR EXPIRED URGENT & SCHEDULE ANNOUNCEMENTS ---
const SCHOOL_PERIOD_END_TIMES = {
    1: "08:45",
    2: "09:35",
    3: "10:30",
    4: "11:25",
    5: "12:20",
    6: "13:10",
    7: "13:55"
};

function isScheduleChangeSlide(item) {
    if (!item) return false;
    return item.mediaType === 'schedule_change' || item.isScheduleChange === true;
}

function getScheduleChangeEndTime(item) {
    if (item.endTime && item.endTime.trim()) {
        return item.endTime.trim();
    }
    const changes = (item.scheduleData && item.scheduleData.changes) || [];
    let maxHour = 0;
    changes.forEach(ch => {
        const h = parseInt(ch.hour, 10);
        if (!isNaN(h) && h > maxHour) maxHour = h;
    });

    if (maxHour > 0 && SCHOOL_PERIOD_END_TIMES[maxHour]) {
        return SCHOOL_PERIOD_END_TIMES[maxHour];
    }
    return "13:55";
}

function isExpiredUrgentOrSchedule(item) {
    if (!item) return false;
    const isSchedule = isScheduleChangeSlide(item);
    const isAlertWithSchedule = item.type === 'alert' && (item.startDate || item.endDate || item.endTime);

    if (!isSchedule && !isAlertWithSchedule) {
        return false;
    }

    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const currentHHMM = String(now.getHours()).padStart(2, '0') + ":" + String(now.getMinutes()).padStart(2, '0');

    let rawDate = (item.scheduleData && item.scheduleData.dateIso) || item.endDate || item.startDate || "";
    if (rawDate.includes('T')) {
        rawDate = rawDate.split('T')[0];
    }
    const targetDate = rawDate.trim();

    // 1. If target date is strictly in the past (e.g. yesterday or older)
    if (targetDate && targetDate < todayStr) {
        return true;
    }

    // 2. If target date is today (or if no date is set, but it is today's schedule change)
    if (targetDate === todayStr || (!targetDate && isSchedule)) {
        const endTime = getScheduleChangeEndTime(item);
        if (endTime && currentHHMM > endTime) {
            return true;
        }
    }

    return false;
}

let isCleaningUpAnnouncements = false;

async function cleanupExpiredAnnouncements(items) {
    if (isCleaningUpAnnouncements || !items || items.length === 0) return;
    const expiredItems = items.filter(isExpiredUrgentOrSchedule);
    if (expiredItems.length === 0) return;

    isCleaningUpAnnouncements = true;
    try {
        console.log(`[Auto-Cleanup] Βρέθηκαν ${expiredItems.length} ληγμένες επείγουσες ανακοινώσεις/αλλαγές για απομάκρυνση:`, expiredItems.map(i => i.title));
        for (const item of expiredItems) {
            try {
                await deleteDoc(doc(db, ANNOUNCEMENTS_COL, item.id));
                console.log(`[Auto-Cleanup] Επιτυχής διαγραφή από Firestore: ${item.title} (${item.id})`);
            } catch (err) {
                console.error(`[Auto-Cleanup] Σφάλμα διαγραφής ${item.id}:`, err);
            }
        }
        if (typeof showToast === 'function') {
            const count = expiredItems.length;
            showToast(
                "Αυτόματη Απομάκρυνση", 
                `Απομακρύνθηκαν αυτόματα ${count} ${count === 1 ? 'ληγμένη ανακοίνωση' : 'ληγμένες ανακοινώσεις'} αλλαγής προγράμματος από τον πίνακα.`, 
                "info", 
                4000
            );
        }
    } finally {
        isCleaningUpAnnouncements = false;
    }
}

function renderList(list) {
    const listContainer = document.getElementById("announcementList");
    if (!listContainer) return;

    // 0. Filter out expired urgent/schedule announcements so they NEVER appear on the admin board surface
    const cleanPool = (list || []).filter(item => !isExpiredUrgentOrSchedule(item));

    // 1. Calculate stats across active announcements
    const activeItems = cleanPool.filter(i => isActive(i));
    const totalDurationSec = activeItems.reduce((sum, i) => {
        let d = i.duration || 10;
        if (i.type === 'alert') d *= 2;
        return sum + d;
    }, 0);
    const mins = Math.floor(totalDurationSec / 60);
    const secs = totalDurationSec % 60;
    const durStr = mins > 0 ? `${mins} λ. ${secs > 0 ? secs + ' δ.' : ''}` : `${secs} δευτ.`;
    const statsPill = document.getElementById('statsPill');
    if (statsPill) {
        statsPill.textContent = `${activeItems.length} Ενεργές • Κύκλος: ${durStr}`;
    }

    // 2. Filter by status / chip
    let filtered = cleanPool;
    if (activeFilter === 'active') {
        filtered = filtered.filter(i => isActive(i));
    } else if (activeFilter === 'paused') {
        filtered = filtered.filter(i => i.isPaused);
    } else if (activeFilter === 'alert') {
        filtered = filtered.filter(i => i.type === 'alert');
    }

    // 3. Search query filter
    if (searchQuery && searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        filtered = filtered.filter(i => 
            (i.title && i.title.toLowerCase().includes(q)) ||
            (i.content && i.content.toLowerCase().includes(q)) ||
            (i.mediaType && i.mediaType.toLowerCase().includes(q))
        );
    }

    // 4. Empty state
    if (filtered.length === 0) {
        listContainer.innerHTML = `
            <div style="text-align: center; padding: 2.5rem 1rem; background: rgba(255,255,255,0.02); border-radius: var(--radius-sm); border: 1px dashed var(--border-color); color: var(--text-secondary);">
                <div style="font-size: 2rem; margin-bottom: 0.5rem;">🔍</div>
                <div style="font-size: 1rem; font-weight: 600; color: var(--text-primary); margin-bottom: 0.25rem;">Δεν βρέθηκαν ανακοινώσεις</div>
                <div style="font-size: 0.85rem;">Δοκιμάστε διαφορετικό όρο αναζήτησης ή επιλέξτε το φίλτρο «Όλες».</div>
            </div>
        `;
        return;
    }

    listContainer.innerHTML = filtered.map(item => {
        const typeLabel = mediaTypeLabels[item.mediaType] || item.mediaType;
        const plainContent = item.content ? item.content.replace(/<[^>]*>/g, "").trim() : "";
        const snippet = plainContent ? (plainContent.length > 55 ? plainContent.substring(0, 55) + "..." : plainContent) : "";
        const alertPrefix = item.type === 'alert' ? '<span style="color:var(--alert-color); font-weight:800; font-size:0.75rem;">🚨 ΕΠΕΙΓΟΝ</span> • ' : '';
        const zoneLabels = {
            entrance: '🏫 Είσοδος',
            teachers: '👨‍🏫 Καθηγητές',
            hall: '🏛️ Αίθουσα'
        };
        const zoneBadge = (item.targetScreen && item.targetScreen !== 'all' && zoneLabels[item.targetScreen])
            ? `<span style="font-size: 0.72rem; font-weight: 700; padding: 0.12rem 0.5rem; border-radius: 999px; background: rgba(56,189,248,0.18); border: 1px solid rgba(103,232,249,0.4); color: #7dd3fc;">${zoneLabels[item.targetScreen]}</span>`
            : '';
        const shortDays = { 1: 'Δευ', 2: 'Τρι', 3: 'Τετ', 4: 'Πεμ', 5: 'Παρ', 6: 'Σαβ', 0: 'Κυρ' };
        const repeatBadge = (Array.isArray(item.repeatDays) && item.repeatDays.length > 0)
            ? `<span style="font-size: 0.72rem; font-weight: 700; padding: 0.12rem 0.5rem; border-radius: 999px; background: rgba(168,85,247,0.18); border: 1px solid rgba(192,132,252,0.4); color: #d8b4fe;">🔁 ${item.repeatDays.map(d => shortDays[d] || d).join(', ')}</span>`
            : '';

        return `
        <div class="announcement-item type-${item.type}" data-id="${item.id}" style="opacity: ${isActive(item) ? "1" : "0.55"}; cursor: grab;">
            <div style="display: flex; align-items: center; gap: 1rem; flex: 1; min-width: 0;">
                <div class="drag-handle" title="Σύρετε για αλλαγή σειράς">☰</div>
                <div style="flex: 1; min-width: 0;">
                    <div style="display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.25rem; flex-wrap: wrap;">
                        <span style="font-size: 0.78rem; font-weight: 700; color: var(--text-secondary); text-transform: uppercase;">
                            ${alertPrefix}${typeLabel}
                        </span>
                        ${getStatusBadge(item)}
                        ${zoneBadge}
                        ${repeatBadge}
                        <span style="font-size: 0.75rem; color: var(--text-muted);">⏱ ${item.duration || 10}δ.</span>
                    </div>
                    <h3 style="font-size: 1.05rem; margin-bottom: 0.15rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: white;">${item.title}</h3>
                    ${snippet ? `<div style="color: var(--text-secondary); font-size: 0.85rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${snippet}</div>` : ''}
                </div>
            </div>
            <div style="display: flex; gap: 0.4rem; align-items: center; margin-left: 0.75rem; flex-shrink: 0;">
                <button class="btn btn-sm" style="background:${item.isPaused ? "var(--success-color)" : "var(--warning-color)"}; padding: 0.45rem 0.75rem;" onclick="window.togglePause('${item.id}', ${!!item.isPaused})" title="${item.isPaused ? "Συνέχιση προβολής" : "Παύση προβολής"}">
                    ${item.isPaused ? "▶" : "⏸"}
                </button>
                <button class="btn btn-sm btn-secondary" style="padding: 0.45rem 0.75rem;" onclick="window.duplicateItem('${item.id}')" title="Αντιγραφή">📋</button>
                <button class="btn btn-sm btn-secondary" style="padding: 0.45rem 0.75rem; color: #fbbf24;" onclick="window.editItem('${item.id}')" title="Επεξεργασία">✎</button>
                <button class="btn btn-sm btn-danger" style="padding: 0.45rem 0.75rem;" onclick="window.deleteItem('${item.id}')" title="Διαγραφή">&times;</button>
            </div>
        </div>
        `;
    }).join("");
}

function initSortable() {
    const listContainer = document.getElementById("announcementList");
    if (!listContainer) return;

    new Sortable(listContainer, {
        animation: 150,
        handle: '.drag-handle',
        onEnd: async () => {
            const items = listContainer.querySelectorAll('.announcement-item');
            const updates = [];
            
            items.forEach((itemEl, index) => {
                const id = itemEl.dataset.id;
                updates.push(updateDoc(doc(db, ANNOUNCEMENTS_COL, id), { order: index }));
            });

            try {
                await Promise.all(updates);
                console.log("Order saved successfully!");
                showToast("Σειρά", "Η νέα σειρά των ανακοινώσεων αποθηκεύτηκε!", "success");
            } catch (err) {
                console.error("Order save failed!", err);
                showToast("Σφάλμα", "Σφάλμα στην αποθήκευση της σειράς.", "error");
            }
        }
    });
}

// --- LOGIC FUNCTIONS ---

function initForm() {
    const form = document.getElementById('announcementForm');
    const mediaTypeSelect = document.getElementById('mediaType');
    const fileInput = document.getElementById('file');

    // File Input Listener for Multi-file Uploads & Image Compression
    if (fileInput) {
        fileInput.addEventListener('change', async (e) => {
            const files = e.target.files;
            if (!files || files.length === 0) return;
            
            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                let data = "";
                let size = file.size;
                
                try {
                    if (file.type.startsWith('image/')) {
                        data = await compressImage(file);
                        size = Math.round((data.length - 814) * 0.75);
                    } else {
                        // PDF or Excel
                        if (file.type === 'application/pdf' && file.size > 700000) {
                            showToast("Προσοχή", `Το PDF "${file.name}" είναι πολύ μεγάλο (${(file.size / 1024).toFixed(0)} KB). Το Firestore επιτρέπει max ~700 KB ανά αρχείο.`, "warning", 5000);
                            continue;
                        }
                        data = await readFileAsBase64(file);
                        size = file.size;
                    }
                    
                    currentUploadedFiles.push({
                        name: file.name,
                        type: file.type,
                        size: size,
                        data: data
                    });
                } catch (err) {
                    console.error("Error reading file:", file.name, err);
                    showToast("Σφάλμα", `Σφάλμα κατά την ανάγνωση του αρχείου ${file.name}`, "error");
                }
            }
            
            renderSelectedFiles();
            fileInput.value = ''; // Reset so the same file can be selected again
        });
    }

    // G1: Wire weekday recurrence chips & 1-click announcement templates
    document.querySelectorAll('#repeatDaysChips .filter-chip').forEach(chip => {
        chip.addEventListener('click', () => {
            chip.classList.toggle('active');
        });
    });

    window.applyAnnouncementTemplate = (tplKey) => {
        const templates = {
            trip: {
                title: '🚌 Εκπαιδευτική Επίσκεψη',
                type: 'event',
                duration: 15,
                layout: 'split-left',
                mediaType: 'image',
                content: '<div><b>Τμήματα:</b> ...</div><div><b>Ημερομηνία &amp; Ώρα:</b> ...</div><div><b>Προορισμός:</b> ...</div><div>Παρακαλούνται οι μαθητές να προσέλθουν εγκαίρως με την υπεύθυνη δήλωση.</div>'
            },
            parents: {
                title: '👨‍👩‍👧 Ενημέρωση Γονέων & Κηδεμόνων',
                type: 'info',
                duration: 15,
                layout: 'fullscreen',
                mediaType: 'text',
                content: '<div>Σας ενημερώνουμε ότι την <b>...</b> και ώρα <b>...</b> θα πραγματοποιηθεί ενημέρωση γονέων &amp; κηδεμόνων στις αίθουσες διδασκαλίας.</div>'
            },
            award: {
                title: '🏆 Θερμά Συγχαρητήρια στους Μαθητές μας!',
                type: 'event',
                duration: 15,
                layout: 'split-left',
                mediaType: 'image',
                content: '<div>Θερμά συγχαρητήρια στην ομάδα του σχολείου μας για τη σημαντική διάκρισή της στον διαγωνισμό <b>...</b>!</div>'
            },
            early: {
                title: '⚠️ Πρόωρη Αποχώρηση Μαθητών',
                type: 'alert',
                duration: 12,
                layout: 'fullscreen',
                mediaType: 'text',
                content: '<div>Σας ενημερώνουμε ότι την <b>...</b> οι μαθητές θα αποχωρήσουν στις <b>12:20</b> (μετά την 5η διδακτική ώρα) λόγω συνεδρίασης του Συλλόγου Διδασκόντων.</div>'
            },
            club: {
                title: '📚 Όμιλος / Δραστηριότητα Σχολείου',
                type: 'info',
                duration: 12,
                layout: 'fullscreen',
                mediaType: 'text',
                content: '<div><b>Ημέρα &amp; Ώρα:</b> Κάθε ... στις ...</div><div><b>Αίθουσα:</b> ...</div><div><b>Υπεύθυνος Καθηγητής:</b> ...</div>'
            }
        };
        const t = templates[tplKey];
        if (!t) return;
        const titleEl = document.getElementById('title');
        const typeEl = document.getElementById('type');
        const durEl = document.getElementById('duration');
        const layoutEl = document.getElementById('layout');
        const editorEl = document.getElementById('contentEditor');
        if (titleEl) titleEl.value = t.title;
        if (typeEl) typeEl.value = t.type;
        if (durEl) durEl.value = t.duration;
        if (layoutEl) {
            layoutEl.value = t.layout;
            layoutEl.dispatchEvent(new Event('change'));
        }
        if (mediaTypeSelect) {
            mediaTypeSelect.value = t.mediaType;
            mediaTypeSelect.dispatchEvent(new Event('change'));
        }
        if (editorEl) editorEl.innerHTML = t.content;
        showToast("Πρότυπο Ανακοίνωσης", `Εφαρμόστηκε το πρότυπο «${t.title}» — προσαρμόστε το κείμενο και πατήστε Δημοσίευση.`, "info");
    };

    // Visibility Logic
    const updateVisibility = () => {
        const type = mediaTypeSelect.value;
        const els = {
            content: document.getElementById('contentGroup'),
            file: document.getElementById('fileGroup'),
            url: document.getElementById('urlGroup'),
            live: document.getElementById('liveImageGroup'),
            youtube: document.getElementById('youtubeGroup'),
            video: document.getElementById('videoGroup'),
            countdown: document.getElementById('countdownGroup'),
            examcal: document.getElementById('examCalendarGroup'),
            googleSlides: document.getElementById('googleSlidesGroup'),
            dutyRoster: document.getElementById('dutyRosterGroup'),
            scale: document.getElementById('scaleGroup')
        };

        // Reset all (null-safe)
        Object.values(els).forEach(el => { if (el) el.style.display = 'none'; });

        // Show relevant
        if (['text', 'image', 'youtube', 'video', 'countdown', 'schedule'].includes(type)) els.content.style.display = 'block';
        if (['image', 'pdf', 'schedule'].includes(type)) els.file.style.display = 'block';
        if (type === 'website') els.url.style.display = 'block';
        if (type === 'live_image') els.live.style.display = 'block';
        if (type === 'youtube') els.youtube.style.display = 'block';
        if (type === 'video' && els.video) els.video.style.display = 'block';
        if (type === 'countdown') els.countdown.style.display = 'block';
        if (type === 'exam_calendar') {
            if (els.examcal) els.examcal.style.display = 'block';
            const exInput = document.getElementById('examCalendarUrl');
            if (exInput && !exInput.value) {
                exInput.value = 'https://script.google.com/macros/s/AKfycbz3vb-NXex6F10juj_tWOozgHlczNCLJPLqFapUQ4mb3b3hCgUZBdUzKeLRej2NBroQdQ/exec';
            }
        }
        if (type === 'google_slides') els.googleSlides.style.display = 'block';
        if (type === 'duty_roster' && els.dutyRoster) els.dutyRoster.style.display = 'block';
        if (['website', 'pdf', 'image'].includes(type)) { if (els.scale) els.scale.style.display = 'block'; }

        // Sync Visual Media Cards
        document.querySelectorAll('.media-type-card').forEach(card => {
            if (card.dataset.type === type) {
                card.classList.add('active');
            } else {
                card.classList.remove('active');
            }
        });
    };
    mediaTypeSelect.onchange = updateVisibility;
    updateVisibility();

    // Submit Logic
    form.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const type = fd.get('mediaType');

        let mediaSource = "";
        let mediaSources = [];

        // Handle Files from local state array
        if (['image', 'pdf', 'schedule'].includes(type) && currentUploadedFiles.length > 0) {
            mediaSources = currentUploadedFiles.map(f => f.data);
            mediaSource = mediaSources[0]; // Backward compatibility fallback

            // Total size check to avoid Firestore 1MB document limit
            const totalLength = mediaSources.reduce((sum, src) => sum + src.length, 0);
            const approxTotalSizeBytes = Math.round((totalLength - (814 * mediaSources.length)) * 0.75);
            if (approxTotalSizeBytes > 950000) {
                showToast("Προσοχή", `Το συνολικό μέγεθος των αρχείων είναι πολύ μεγάλο (${(approxTotalSizeBytes / 1024).toFixed(0)} KB). Το Firestore επιτρέπει μέγιστο 1 MB (περίπου 750 KB αρχείων).`, "warning", 6000);
                return;
            }
        } else if (editId) {
            // Keep existing if editing and no new files uploaded
            const old = allAnnouncements.find(i => i.id === editId);
            if (old) {
                mediaSource = old.mediaSource || "";
                mediaSources = old.mediaSources || (old.mediaSource ? [old.mediaSource] : []);
            }
        }

        // Handle specific inputs
        if (type === 'website') mediaSource = fd.get('url');
        if (type === 'live_image') mediaSource = fd.get('liveImageUrl');
        if (type === 'youtube') mediaSource = fd.get('youtubeUrl');
        if (type === 'video') {
            mediaSource = (fd.get('videoUrl') || '').trim();
            mediaSources = [];
            if (!mediaSource) {
                showToast("Σφάλμα", "Γράψτε το όνομα του αρχείου βίντεο (π.χ. giorti.mp4) ή έναν σύνδεσμο.", "error");
                return;
            }
        }
        if (type === 'countdown') mediaSource = fd.get('countdownDate');
        if (type === 'exam_calendar') mediaSource = fd.get('examCalendarUrl');
        if (type === 'google_slides') {
            // Convert any Google Slides URL to embed format
            const rawUrl = fd.get('googleSlidesUrl') || '';
            const delay  = fd.get('slidesDelay') || '5000';
            const loop   = document.getElementById('slidesLoop')?.checked ? 'true' : 'false';
            const match  = rawUrl.match(/\/presentation\/d\/([a-zA-Z0-9_-]+)/);
            if (match) {
                mediaSource = `https://docs.google.com/presentation/d/${match[1]}/embed?start=true&loop=${loop}&delayms=${delay}`;
            } else {
                showToast("Σφάλμα", "Αδύνατο εύρεμα ID από το URL. Βεβαιωθείτε ότι το link είναι από Google Slides.", "error");
                return;
            }
        }

        let extraData = null;
        if (type === 'google_slides') {
            extraData = JSON.stringify({
                slidesCount: parseInt(fd.get('slidesCount')) || 1,
                slidesDelay: parseInt(fd.get('slidesDelay')) || 5000,
                slidesLoop: document.getElementById('slidesLoop')?.checked || false
            });
        } else if (type === 'duty_roster') {
            const dutyDays = [
                { day: 1, name: 'Δευτέρα', p: 'dutyMon' },
                { day: 2, name: 'Τρίτη', p: 'dutyTue' },
                { day: 3, name: 'Τετάρτη', p: 'dutyWed' },
                { day: 4, name: 'Πέμπτη', p: 'dutyThu' },
                { day: 5, name: 'Παρασκευή', p: 'dutyFri' }
            ];
            const val = (id) => (document.getElementById(id)?.value || '').trim();
            extraData = JSON.stringify({
                version: 2,
                rows: dutyDays.map(d => ({
                    day: d.day,
                    name: d.name,
                    s1: { up: val(`${d.p}_s1_up`), yard: val(`${d.p}_s1_yard`), field: val(`${d.p}_s1_field`) },
                    s2: { up: val(`${d.p}_s2_up`), yard: val(`${d.p}_s2_yard`), field: val(`${d.p}_s2_field`) }
                }))
            });
        }

        const rawContentHtml = document.getElementById('contentEditor')?.innerHTML || '';
        const strippedContent = rawContentHtml
            .replace(/<br\s*\/?>/gi, '')
            .replace(/&nbsp;/gi, ' ')
            .replace(/<[^>]*>/g, '')
            .trim();
        const cleanContent = strippedContent ? rawContentHtml : '';

        let finalTitle = (fd.get('title') || '').trim();
        const hideTitle = !finalTitle;
        if (!finalTitle) {
            if (['text', 'countdown'].includes(type)) {
                showToast("Σφάλμα", "Γράψτε έναν τίτλο για την ανακοίνωση.", "error");
                return;
            }
            if (type === 'video' && mediaSource) {
                finalTitle = mediaSource.split('/').pop().split('?')[0] || 'Βίντεο';
            } else if (type === 'image' && currentUploadedFiles.length > 0 && currentUploadedFiles[0].name) {
                finalTitle = currentUploadedFiles[0].name;
            } else {
                const typeFallback = { image: 'Εικόνα', video: 'Βίντεο', youtube: 'YouTube', live_image: 'Live Εικόνα', website: 'Ιστοσελίδα', google_slides: 'Παρουσίαση', exam_calendar: 'Ημερολόγιο Διαγωνισμάτων', duty_roster: 'Πρόγραμμα Εφημεριών' };
                finalTitle = typeFallback[type] || 'Ανακοίνωση';
            }
        }

        const docData = {
            title: finalTitle,
            hideTitle: hideTitle,
            type: fd.get('type'),
            layout: fd.get('layout') || 'fullscreen',
            duration: parseInt(fd.get('duration')) || 10,
            startDate: fd.get('startDate') || null,
            endDate: fd.get('endDate') || null,
            startTime: fd.get('startTime') || null,
            endTime: fd.get('endTime') || null,
            mediaType: type,
            content: cleanContent,
            mediaSource: mediaSource,
            mediaSources: mediaSources,
            mediaScale: parseFloat(fd.get('iframeScale')) || 1.0,
            multiDisplayMode: fd.get('multiDisplayMode') || 'slideshow',
            transitionEffect: fd.get('transitionEffect') || 'fade',
            extraInfoText: fd.get('extraInfoText') || '',
            showQrInThirdZone: document.getElementById('showQrInThirdZone')?.checked || false,
            showWebsiteQr: document.getElementById('showWebsiteQr') ? document.getElementById('showWebsiteQr').checked : true,
            targetScreen: fd.get('targetScreen') || 'all',
            repeatDays: Array.from(document.querySelectorAll('#repeatDaysChips .filter-chip.active')).map(c => parseInt(c.dataset.day, 10)).filter(n => !isNaN(n)),
            extraData: extraData,
            createdAt: new Date().toISOString(),
            order: editId ? (allAnnouncements.find(i => i.id === editId)?.order ?? allAnnouncements.length) : allAnnouncements.length
        };

        try {
            if (editId) {
                await updateDoc(doc(db, ANNOUNCEMENTS_COL, editId), docData);
                showToast("Επιτυχία", "Η ανακοίνωση ενημερώθηκε επιτυχώς!", "success");
                cancelEdit();
            } else {
                await addDoc(collection(db, ANNOUNCEMENTS_COL), docData);
                showToast("Επιτυχία", "Η νέα ανακοίνωση δημοσιεύτηκε!", "success");
                currentUploadedFiles = [];
                renderSelectedFiles();
                form.reset();
                document.getElementById('contentEditor').innerHTML = '';
                document.querySelectorAll('#repeatDaysChips .filter-chip').forEach(c => c.classList.remove('active'));
                const scaleVal = document.getElementById('scaleValue');
                if (scaleVal) scaleVal.textContent = '100%';
                if (mediaTypeSelect) {
                    mediaTypeSelect.value = 'text';
                    mediaTypeSelect.dispatchEvent(new Event('change'));
                }
                const layoutSelect = document.getElementById('layout');
                if (layoutSelect) {
                    layoutSelect.value = 'fullscreen';
                    layoutSelect.dispatchEvent(new Event('change'));
                }
            }
        } catch (err) {
            console.error(err);
            showToast("Σφάλμα", "Σφάλμα: " + err.message, "error");
        }
    };
}

function setTickerModeUI(mode) {
    const input = document.getElementById('tickerMode');
    if (input) input.value = mode;

    document.querySelectorAll('#tickerModeChips .filter-chip').forEach(chip => {
        if (chip.dataset.mode === mode) chip.classList.add('active');
        else chip.classList.remove('active');
    });

    const dirGroup = document.getElementById('tickerDirectorGroup');
    const rssGroup = document.getElementById('tickerRssGroup');

    if (mode === 'director') {
        if (dirGroup) dirGroup.style.display = 'block';
        if (rssGroup) rssGroup.style.display = 'none';
    } else if (mode === 'rss') {
        if (dirGroup) dirGroup.style.display = 'none';
        if (rssGroup) rssGroup.style.display = 'block';
    } else if (mode === 'both') {
        if (dirGroup) dirGroup.style.display = 'block';
        if (rssGroup) rssGroup.style.display = 'block';
    } else if (mode === 'none') {
        if (dirGroup) dirGroup.style.display = 'none';
        if (rssGroup) rssGroup.style.display = 'none';
    }
}

// ===================================================
// G3: LIVE MINI-MONITOR INSIDE ADMIN DASHBOARD
// ===================================================
let miniMonitorVisible = window.innerWidth >= 960;

function getMiniMonitorUrl(zone) {
    const z = (zone || '').trim();
    return z ? `display.html?preview=1&screen=${encodeURIComponent(z)}` : 'display.html?preview=1';
}

function scaleMiniMonitorIframe() {
    const body = document.getElementById('miniMonitorBody');
    const frame = document.getElementById('miniMonitorFrame');
    if (!body || !frame || body.style.display === 'none') return;
    const w = body.clientWidth;
    if (w <= 0) return;
    const scale = w / 1280;
    frame.style.transform = `scale(${scale})`;
    body.style.height = `${Math.round(720 * scale)}px`;
}

function syncMiniMonitorState() {
    const body = document.getElementById('miniMonitorBody');
    const frame = document.getElementById('miniMonitorFrame');
    const btn = document.getElementById('toggleMiniMonitorBtn');
    const zoneSel = document.getElementById('miniMonitorZone');
    if (!body || !frame) return;

    if (miniMonitorVisible) {
        body.style.display = 'block';
        if (btn) btn.textContent = 'Απόκρυψη';
        const targetUrl = getMiniMonitorUrl(zoneSel ? zoneSel.value : '');
        if (!frame.getAttribute('src') || !frame.getAttribute('src').startsWith(targetUrl)) {
            frame.src = targetUrl;
        }
        requestAnimationFrame(scaleMiniMonitorIframe);
    } else {
        body.style.display = 'none';
        if (btn) btn.textContent = '👁️ Εμφάνιση';
        frame.removeAttribute('src');
    }
}

function initMiniMonitor() {
    const body = document.getElementById('miniMonitorBody');
    if (!body) return;
    if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => scaleMiniMonitorIframe());
        ro.observe(body);
    }
    window.addEventListener('resize', scaleMiniMonitorIframe);
    syncMiniMonitorState();
}

window.toggleMiniMonitor = () => {
    miniMonitorVisible = !miniMonitorVisible;
    syncMiniMonitorState();
};

window.updateMiniMonitorZone = (zone) => {
    const frame = document.getElementById('miniMonitorFrame');
    if (!frame) return;
    if (!miniMonitorVisible) {
        miniMonitorVisible = true;
    }
    frame.src = getMiniMonitorUrl(zone);
    syncMiniMonitorState();
};

window.refreshMiniMonitor = () => {
    const frame = document.getElementById('miniMonitorFrame');
    const zoneSel = document.getElementById('miniMonitorZone');
    if (!frame) return;
    miniMonitorVisible = true;
    const base = getMiniMonitorUrl(zoneSel ? zoneSel.value : '');
    frame.src = `${base}&t=${Date.now()}`;
    syncMiniMonitorState();
};

// ===================================================
// B3: LIVE SCREENS HEALTH MONITOR & REMOTE CONTROL
// ===================================================
let screensRegistryData = { devices: {}, customNames: {} };

function formatRelativeAgo(ms) {
    if (!ms) return 'άγνωστο';
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 15) return 'μόλις τώρα';
    if (diffSec < 60) return `πριν ${diffSec} δευτ.`;
    const min = Math.floor(diffSec / 60);
    if (min < 60) return `πριν ${min} ${min === 1 ? 'λεπτό' : 'λεπτά'}`;
    const hrs = Math.floor(min / 60);
    if (hrs < 24) return `πριν ${hrs} ${hrs === 1 ? 'ώρα' : 'ώρες'}`;
    const days = Math.floor(hrs / 24);
    return `πριν ${days} ${days === 1 ? 'ημέρα' : 'ημέρες'}`;
}

function renderScreensMonitor() {
    const listEl = document.getElementById('screensHealthList');
    const badgeEl = document.getElementById('onlineScreensBadge');
    const devicesMap = screensRegistryData.devices || {};
    const customNames = screensRegistryData.customNames || {};
    const list = Object.values(devicesMap).sort((a, b) => (b.lastSeenMs || 0) - (a.lastSeenMs || 0));

    const onlineThresholdMs = 150000; // 2.5 minutes (heartbeat every 60s)
    const onlineCount = list.filter(d => d.lastSeenMs && (Date.now() - d.lastSeenMs) < onlineThresholdMs).length;

    if (badgeEl) {
        badgeEl.textContent = list.length > 0 ? `(${onlineCount})` : '';
    }
    if (!listEl) return;

    if (list.length === 0) {
        listEl.innerHTML = `
            <div style="grid-column: 1/-1; color: var(--text-secondary); padding: 2.5rem 1.5rem; text-align: center; background: rgba(15,23,42,0.45); border-radius: 14px; border: 1px dashed rgba(255,255,255,0.15);">
                <div style="font-size: 2.4rem; margin-bottom: 0.6rem;">📡</div>
                <div style="font-weight: 700; color: #e2e8f0; margin-bottom: 0.35rem;">Δεν έχει συνδεθεί ακόμα κάποια οθόνη</div>
                <small>Μόλις ανοίξει το <b>display.html</b> σε τηλεόραση ή υπολογιστή, θα εμφανιστεί αυτόματα εδώ μέσα σε λίγα δευτερόλεπτα.</small>
            </div>
        `;
        return;
    }

    listEl.innerHTML = list.map(d => {
        const isOnline = Boolean(d.lastSeenMs && (Date.now() - d.lastSeenMs) < onlineThresholdMs);
        const displayName = (customNames[d.id] || d.defaultName || d.id).replace(/</g, '&lt;');
        const safeId = d.id.replace(/'/g, "\\'");
        const statusDot = isOnline
            ? `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#10b981;box-shadow:0 0 10px #10b981;"></span> <span style="color:#6ee7b7;font-weight:700;">Online</span>`
            : `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#ef4444;"></span> <span style="color:#fca5a5;font-weight:700;">Offline</span>`;
        const pinBadge = d.isPinned
            ? `<span style="background:rgba(245,158,11,0.22);border:1px solid rgba(251,191,36,0.5);color:#fde68a;padding:0.18rem 0.55rem;border-radius:999px;font-size:0.75rem;font-weight:700;">📌 Κλειδωμένο</span>`
            : '';
        const slideProgress = d.totalSlides > 0 ? ` (${d.currentSlideIndex}/${d.totalSlides})` : '';

        return `
            <div style="background: rgba(15, 23, 42, 0.65); border: 1px solid ${isOnline ? 'rgba(16, 185, 129, 0.35)' : 'rgba(255,255,255,0.12)'}; border-radius: 16px; padding: 1.2rem; display: flex; flex-direction: column; gap: 0.85rem;">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.6rem;">
                    <div style="min-width: 0;">
                        <div style="display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap;">
                            <strong style="font-size: 1.05rem; color: #ffffff;">${displayName}</strong>
                            <button type="button" onclick="window.renameScreen('${safeId}')" title="Μετονομασία οθόνης" style="background: transparent; border: none; color: #94a3b8; cursor: pointer; font-size: 0.88rem; padding: 0 3px;">✏️</button>
                            ${pinBadge}
                        </div>
                        <div style="font-size: 0.8rem; color: var(--text-secondary); margin-top: 0.25rem; display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                            <span>${statusDot}</span>
                            <span>•</span>
                            <span>${formatRelativeAgo(d.lastSeenMs)}</span>
                            <span>•</span>
                            <span>${(d.version || '—').replace('2026_', '')}</span>
                        </div>
                    </div>
                    <button type="button" onclick="window.removeScreenEntry('${safeId}')" title="Αφαίρεση από τη λίστα" style="background: rgba(239,68,68,0.15); border: 1px solid rgba(239,68,68,0.3); color: #fca5a5; border-radius: 8px; padding: 0.25rem 0.5rem; cursor: pointer; font-size: 0.8rem;">🗑️</button>
                </div>

                <div style="background: rgba(30, 41, 59, 0.75); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 0.65rem 0.85rem; font-size: 0.86rem;">
                    <span style="color: var(--text-secondary);">Προβάλλεται τώρα:</span>
                    <strong style="color: #e2e8f0; margin-left: 0.3rem;">${(d.currentSlideTitle || '—').replace(/</g, '&lt;')}${slideProgress}</strong>
                </div>

                <div style="display: flex; gap: 0.45rem; flex-wrap: wrap;">
                    <button type="button" class="btn btn-secondary" onclick="window.sendRemoteCommand('${safeId}', 'prev')" style="padding: 0.42rem 0.75rem; font-size: 0.8rem;">⏮️ Προηγ.</button>
                    <button type="button" class="btn btn-secondary" onclick="window.sendRemoteCommand('${safeId}', 'next')" style="padding: 0.42rem 0.75rem; font-size: 0.8rem;">⏭️ Επόμενο</button>
                    <button type="button" class="btn btn-secondary" onclick="window.sendRemoteCommand('${safeId}', 'pin', ${!d.isPinned})" style="padding: 0.42rem 0.75rem; font-size: 0.8rem;">${d.isPinned ? '🔓 Ξεκλείδωμα' : '📌 Κλείδωμα'}</button>
                    <button type="button" class="btn" onclick="window.sendRemoteCommand('${safeId}', 'reload')" style="padding: 0.42rem 0.8rem; font-size: 0.8rem;">🔄 Reload</button>
                </div>
            </div>
        `;
    }).join('');
}

function initScreensMonitor() {
    onSnapshot(doc(db, SETTINGS_COL, 'screensRegistry'), (docSnap) => {
        if (docSnap.exists()) {
            screensRegistryData = docSnap.data() || { devices: {}, customNames: {} };
        } else {
            screensRegistryData = { devices: {}, customNames: {} };
        }
        renderScreensMonitor();
    });

    // Refresh "πριν X δευτ." & Online/Offline badges every 15 seconds
    setInterval(renderScreensMonitor, 15000);
}

window.sendRemoteCommand = async (target, action, pinnedValue) => {
    try {
        const payload = {
            target: target || 'all',
            action: action,
            ts: Date.now()
        };
        if (pinnedValue !== undefined) payload.pinned = Boolean(pinnedValue);
        await setDoc(doc(db, SETTINGS_COL, 'remoteControl'), payload);
        const actionLabels = {
            next: '⏭️ Στάλθηκε «Επόμενο Slide»',
            prev: '⏮️ Στάλθηκε «Προηγούμενο Slide»',
            pin: pinnedValue ? '📌 Η οθόνη κλειδώθηκε στο τρέχον slide' : '🔓 Η αυτόματη εναλλαγή επανήλθε',
            reload: '🔄 Στάλθηκε εντολή άμεσου Reload'
        };
        showToast("Τηλεχειρισμός Οθόνης", actionLabels[action] || "Η εντολή στάλθηκε!", "success");
    } catch (err) {
        showToast("Σφάλμα", "Αποτυχία αποστολής εντολής: " + err.message, "error");
    }
};

window.renameScreen = async (screenId) => {
    const current = (screensRegistryData.customNames && screensRegistryData.customNames[screenId]) ||
        (screensRegistryData.devices && screensRegistryData.devices[screenId]?.defaultName) || screenId;
    const newName = window.prompt("Δώστε ένα φιλικό όνομα για αυτή την οθόνη (π.χ. Οθόνη Εισόδου - Panasonic):", current);
    if (newName === null || !newName.trim()) return;
    try {
        await setDoc(doc(db, SETTINGS_COL, 'screensRegistry'), {
            customNames: { [screenId]: newName.trim() }
        }, { merge: true });
        showToast("Οθόνη", `Μετονομάστηκε σε «${newName.trim()}»`, "success");
    } catch (err) {
        showToast("Σφάλμα", "Αποτυχία μετονομασίας: " + err.message, "error");
    }
};

window.removeScreenEntry = async (screenId) => {
    const ok = await confirmDialog("Αφαίρεση Οθόνης", "Θέλετε να αφαιρέσετε αυτή την εγγραφή από τη λίστα οθονών; (Αν η οθόνη είναι ανοιχτή, θα ξαναεμφανιστεί αυτόματα στο επόμενο heartbeat.)", "Αφαίρεση", "📺");
    if (!ok) return;
    try {
        const nextDevices = { ...(screensRegistryData.devices || {}) };
        delete nextDevices[screenId];
        await setDoc(doc(db, SETTINGS_COL, 'screensRegistry'), {
            devices: nextDevices,
            customNames: screensRegistryData.customNames || {}
        });
        showToast("Οθόνη", "Η εγγραφή αφαιρέθηκε από τη λίστα.", "info");
    } catch (err) {
        showToast("Σφάλμα", "Αποτυχία αφαίρεσης: " + err.message, "error");
    }
};

// ===================================================
// B2: CONFIGURABLE BELL SCHEDULE PRESETS & EDITOR
// ===================================================
const ADMIN_BELL_PRESETS = {
    normal: [
        { name: "1η Ώρα", type: "lesson", start: "08:00", end: "08:45" },
        { name: "1ο Διάλειμμα", type: "break", start: "08:45", end: "08:50" },
        { name: "2η Ώρα", type: "lesson", start: "08:50", end: "09:35" },
        { name: "2ο Διάλειμμα", type: "break", start: "09:35", end: "09:45" },
        { name: "3η Ώρα", type: "lesson", start: "09:45", end: "10:30" },
        { name: "3ο Διάλειμμα", type: "break", start: "10:30", end: "10:40" },
        { name: "4η Ώρα", type: "lesson", start: "10:40", end: "11:25" },
        { name: "4ο Διάλειμμα", type: "break", start: "11:25", end: "11:35" },
        { name: "5η Ώρα", type: "lesson", start: "11:35", end: "12:20" },
        { name: "5ο Διάλειμμα", type: "break", start: "12:20", end: "12:25" },
        { name: "6η Ώρα", type: "lesson", start: "12:25", end: "13:10" },
        { name: "6ο Διάλειμμα", type: "break", start: "13:10", end: "13:15" },
        { name: "7η Ώρα", type: "lesson", start: "13:15", end: "13:55" }
    ],
    short40: [
        { name: "1η Ώρα", type: "lesson", start: "08:00", end: "08:40" },
        { name: "1ο Διάλειμμα", type: "break", start: "08:40", end: "08:45" },
        { name: "2η Ώρα", type: "lesson", start: "08:45", end: "09:25" },
        { name: "2ο Διάλειμμα", type: "break", start: "09:25", end: "09:35" },
        { name: "3η Ώρα", type: "lesson", start: "09:35", end: "10:15" },
        { name: "3ο Διάλειμμα", type: "break", start: "10:15", end: "10:25" },
        { name: "4η Ώρα", type: "lesson", start: "10:25", end: "11:05" },
        { name: "4ο Διάλειμμα", type: "break", start: "11:05", end: "11:15" },
        { name: "5η Ώρα", type: "lesson", start: "11:15", end: "11:55" },
        { name: "5ο Διάλειμμα", type: "break", start: "11:55", end: "12:00" },
        { name: "6η Ώρα", type: "lesson", start: "12:00", end: "12:35" },
        { name: "6ο Διάλειμμα", type: "break", start: "12:35", end: "12:40" },
        { name: "7η Ώρα", type: "lesson", start: "12:40", end: "13:15" }
    ],
    short35: [
        { name: "1η Ώρα", type: "lesson", start: "08:00", end: "08:35" },
        { name: "1ο Διάλειμμα", type: "break", start: "08:35", end: "08:40" },
        { name: "2η Ώρα", type: "lesson", start: "08:40", end: "09:15" },
        { name: "2ο Διάλειμμα", type: "break", start: "09:15", end: "09:25" },
        { name: "3η Ώρα", type: "lesson", start: "09:25", end: "10:00" },
        { name: "3ο Διάλειμμα", type: "break", start: "10:00", end: "10:10" },
        { name: "4η Ώρα", type: "lesson", start: "10:10", end: "10:45" },
        { name: "4ο Διάλειμμα", type: "break", start: "10:45", end: "10:55" },
        { name: "5η Ώρα", type: "lesson", start: "10:55", end: "11:30" },
        { name: "5ο Διάλειμμα", type: "break", start: "11:30", end: "11:35" },
        { name: "6η Ώρα", type: "lesson", start: "11:35", end: "12:05" },
        { name: "6ο Διάλειμμα", type: "break", start: "12:05", end: "12:10" },
        { name: "7η Ώρα", type: "lesson", start: "12:10", end: "12:35" }
    ],
    exams: [
        { name: "Προσέλευση", type: "break", start: "08:15", end: "08:30" },
        { name: "1η Εξέταση", type: "lesson", start: "08:30", end: "10:30" },
        { name: "Διάλειμμα", type: "break", start: "10:30", end: "10:45" },
        { name: "2η Εξέταση", type: "lesson", start: "10:45", end: "12:45" }
    ]
};

let adminBellSlots = ADMIN_BELL_PRESETS.normal.map(s => ({ ...s }));

function setBellPresetChipUI(preset) {
    const input = document.getElementById('bellSchedulePreset');
    if (input) input.value = preset;
    document.querySelectorAll('#bellPresetChips .filter-chip').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.bellPreset === preset);
    });
}

function renderBellScheduleEditor() {
    const listEl = document.getElementById('bellScheduleSlotsList');
    const sumEl = document.getElementById('bellScheduleSummaryText');
    if (sumEl && adminBellSlots.length > 0) {
        const first = adminBellSlots[0].start || '08:00';
        const last = adminBellSlots[adminBellSlots.length - 1].end || '13:55';
        const lessons = adminBellSlots.filter(s => s.type === 'lesson').length;
        sumEl.textContent = `${first} – ${last} • ${lessons} ${lessons === 1 ? 'ώρα' : 'ώρες'}`;
    }
    if (!listEl) return;

    listEl.innerHTML = adminBellSlots.map((slot, idx) => `
        <div style="display: grid; grid-template-columns: minmax(110px, 1.5fr) 115px 98px 98px 34px; gap: 0.45rem; align-items: center;">
            <input type="text" value="${(slot.name || '').replace(/"/g, '&quot;')}" data-bell-idx="${idx}" data-bell-field="name" style="padding: 0.35rem 0.55rem; font-size: 0.84rem;" placeholder="Όνομα ζώνης">
            <select data-bell-idx="${idx}" data-bell-field="type" style="padding: 0.35rem 0.4rem; font-size: 0.82rem;">
                <option value="lesson" ${slot.type === 'lesson' ? 'selected' : ''}>📘 Μάθημα</option>
                <option value="break" ${slot.type === 'break' ? 'selected' : ''}>☕ Διάλειμμα</option>
            </select>
            <input type="time" value="${slot.start || '08:00'}" data-bell-idx="${idx}" data-bell-field="start" style="padding: 0.32rem 0.45rem; font-size: 0.82rem;">
            <input type="time" value="${slot.end || '08:45'}" data-bell-idx="${idx}" data-bell-field="end" style="padding: 0.32rem 0.45rem; font-size: 0.82rem;">
            <button type="button" onclick="window.removeBellScheduleSlot(${idx})" title="Διαγραφή ζώνης" style="background: rgba(239,68,68,0.18); border: 1px solid rgba(239,68,68,0.35); color: #fca5a5; border-radius: 6px; padding: 0.3rem; cursor: pointer; font-weight: 700;">✕</button>
        </div>
    `).join('');

    listEl.querySelectorAll('[data-bell-idx]').forEach(inp => {
        inp.onchange = () => {
            const i = parseInt(inp.dataset.bellIdx, 10);
            const f = inp.dataset.bellField;
            if (!isNaN(i) && adminBellSlots[i]) {
                adminBellSlots[i][f] = inp.value;
                setBellPresetChipUI('custom');
                renderBellScheduleEditor();
            }
        };
    });
}

function loadBellScheduleFromSettings(s) {
    const preset = s.bellSchedulePreset || 'normal';
    if (Array.isArray(s.bellScheduleSlots) && s.bellScheduleSlots.length > 0) {
        adminBellSlots = s.bellScheduleSlots.map(x => ({ ...x }));
    } else if (ADMIN_BELL_PRESETS[preset]) {
        adminBellSlots = ADMIN_BELL_PRESETS[preset].map(x => ({ ...x }));
    } else {
        adminBellSlots = ADMIN_BELL_PRESETS.normal.map(x => ({ ...x }));
    }
    setBellPresetChipUI(preset);
    if (document.getElementById('bellChimeEnabled')) {
        document.getElementById('bellChimeEnabled').checked = !!s.bellChimeEnabled;
    }
    renderBellScheduleEditor();
}

window.addBellScheduleSlot = () => {
    const prevEnd = adminBellSlots.length > 0 ? adminBellSlots[adminBellSlots.length - 1].end : '08:00';
    adminBellSlots.push({ name: `Νέα Ζώνη`, type: 'lesson', start: prevEnd || '08:00', end: '14:00' });
    setBellPresetChipUI('custom');
    renderBellScheduleEditor();
};

window.removeBellScheduleSlot = (idx) => {
    if (adminBellSlots.length <= 1) return;
    adminBellSlots.splice(idx, 1);
    setBellPresetChipUI('custom');
    renderBellScheduleEditor();
};

window.testBellChime = () => {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        [523.25, 659.25].forEach((freq, i) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, now + i * 0.24);
            gain.gain.setValueAtTime(0.001, now + i * 0.24);
            gain.gain.exponentialRampToValueAtTime(0.22, now + i * 0.24 + 0.04);
            gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.24 + 0.65);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now + i * 0.24);
            osc.stop(now + i * 0.24 + 0.7);
        });
    } catch (e) {}
};

function initSettingsForm() {
    // Wire B2 Bell Schedule Preset chips & instant save
    const saveBellOnly = async (customMsg) => {
        const preset = document.getElementById('bellSchedulePreset')?.value || 'normal';
        const chime = document.getElementById('bellChimeEnabled')?.checked || false;
        const cleanSlots = adminBellSlots
            .filter(s => s && s.name && s.start && s.end)
            .map(s => ({ name: s.name.trim(), type: s.type === 'break' ? 'break' : 'lesson', start: s.start, end: s.end }));
        try {
            await setDoc(doc(db, SETTINGS_COL, SETTINGS_DOC_ID), {
                bellSchedulePreset: preset,
                bellScheduleSlots: cleanSlots,
                bellChimeEnabled: chime
            }, { merge: true });
            showToast("Ωράριο Κουδουνιού", customMsg || "Το ωράριο κουδουνιού ενημερώθηκε στην TV!", "success");
        } catch (err) {
            showToast("Σφάλμα", "Αποτυχία αποθήκευσης ωραρίου: " + err.message, "error");
        }
    };

    window.saveBellScheduleNow = () => saveBellOnly("Το ωράριο κουδουνιού αποθηκεύτηκε και στάλθηκε στην TV!");

    document.querySelectorAll('#bellPresetChips .filter-chip').forEach(chip => {
        chip.onclick = () => {
            const preset = chip.dataset.bellPreset;
            setBellPresetChipUI(preset);
            if (preset === 'custom') {
                const det = document.getElementById('bellScheduleEditorDetails');
                if (det) det.open = true;
                return;
            }
            if (ADMIN_BELL_PRESETS[preset]) {
                adminBellSlots = ADMIN_BELL_PRESETS[preset].map(s => ({ ...s }));
                renderBellScheduleEditor();
                const labels = {
                    normal: '🏫 Κανονικό 7ωρο (08:00–13:55)',
                    short40: '⏱️ Μειωμένο 40λεπτο (08:00–13:15)',
                    short35: '⚡ Μειωμένο 35λεπτο (08:00–12:35)',
                    exams: '📝 Πρόγραμμα Εξετάσεων (08:15–12:45)'
                };
                saveBellOnly(`Ενεργοποιήθηκε: ${labels[preset] || preset}`);
            }
        };
    });

    renderBellScheduleEditor();
    const saveTickerOnly = async (customToastMsg) => {
        const mode = document.getElementById('tickerMode')?.value || 'director';
        const msg = document.getElementById('tickerMessage')?.value || '';
        const badge = document.getElementById('tickerBadgeLabel')?.value || '🏛️ ΔΙΕΥΘΥΝΣΗ';
        const style = document.getElementById('tickerStyle')?.value || 'gold';
        const rss = document.getElementById('rssUrl')?.value || '';

        try {
            await setDoc(doc(db, SETTINGS_COL, SETTINGS_DOC_ID), {
                tickerMode: mode,
                tickerMessage: msg,
                tickerBadgeLabel: badge,
                tickerStyle: style,
                rssUrl: rss
            }, { merge: true });
            showToast("Κυλιόμενη Μπάρα", customToastMsg || "Οι ρυθμίσεις της κυλιόμενης μπάρας ενημερώθηκαν στην οθόνη!", "success");
        } catch (err) {
            showToast("Σφάλμα", "Αποτυχία αποθήκευσης μπάρας: " + err.message, "error");
        }
    };

    window.saveTickerSettingsNow = () => saveTickerOnly("Το μήνυμα και η επιλογή εμφάνισης αποθηκεύτηκαν!");

    // Mode chip selectors (auto-save mode & ticker fields immediately on click)
    document.querySelectorAll('#tickerModeChips .filter-chip').forEach(chip => {
        chip.onclick = () => {
            const mode = chip.dataset.mode;
            setTickerModeUI(mode);
            const modeLabels = {
                director: "🏛️ Μήνυμα Διεύθυνσης",
                rss: "🗞️ Ειδήσεις RSS",
                both: "🔄 Και τα δύο (Διεύθυνση + RSS)",
                none: "🚫 Ανενεργή Μπάρα"
            };
            saveTickerOnly(`Ενεργοποιήθηκε η επιλογή: ${modeLabels[mode] || mode}`);
        };
    });

    const badgeSelect = document.getElementById('tickerBadgeLabel');
    if (badgeSelect) badgeSelect.onchange = () => saveTickerOnly("Η σήμανση Διεύθυνσης ενημερώθηκε!");

    const styleSelect = document.getElementById('tickerStyle');
    if (styleSelect) styleSelect.onchange = () => saveTickerOnly("Το στυλ εμφάνισης της μπάρας ενημερώθηκε!");

    // School Settings
    document.getElementById('settingsForm').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);

        // Handle Logo
        let logo = currentSettings.logo;
        const logoFile = fd.get('logoFile');
        if (logoFile && logoFile.size > 0) {
            logo = await readFileAsBase64(logoFile);
        }

        const updates = {
            schoolName: fd.get('schoolName'),
            adminPin: fd.get('adminPin'),
            tickerMode: fd.get('tickerMode') || 'director',
            tickerMessage: fd.get('tickerMessage') || '',
            tickerBadgeLabel: fd.get('tickerBadgeLabel') || '🏛️ ΔΙΕΥΘΥΝΣΗ',
            tickerStyle: fd.get('tickerStyle') || 'gold',
            hostUrl: fd.get('hostUrl'),
            rssUrl: fd.get('rssUrl') || '',
            weatherCity: fd.get('weatherCity'),
            weatherUrl: fd.get('weatherUrl'),
            breakAlertEnabled: document.getElementById('breakAlertEnabled') ? document.getElementById('breakAlertEnabled').checked : true,
            ambientModeEnabled: document.getElementById('ambientModeEnabled') ? document.getElementById('ambientModeEnabled').checked : false,
            ambientStartTime: fd.get('ambientStartTime') || '14:30',
            bellSchedulePreset: document.getElementById('bellSchedulePreset')?.value || 'normal',
            bellScheduleSlots: adminBellSlots
                .filter(s => s && s.name && s.start && s.end)
                .map(s => ({ name: s.name.trim(), type: s.type === 'break' ? 'break' : 'lesson', start: s.start, end: s.end })),
            bellChimeEnabled: document.getElementById('bellChimeEnabled')?.checked || false,
            logo: logo
        };

        saveSettings(updates);
    };

    // Real-time preview for logo
    const logoInput = document.getElementById('logoFile');
    if (logoInput) {
        logoInput.onchange = async (e) => {
            if (e.target.files && e.target.files[0]) {
                const base64 = await readFileAsBase64(e.target.files[0]);
                document.getElementById('logoPreview').src = base64;
            }
        };
    }

    // Emergency
    document.getElementById('emergencyForm').onsubmit = async (e) => {
        e.preventDefault();
        const msg = document.getElementById('emergencyMessage').value;
        const currentEnabled = currentSettings.emergency?.enabled || false;

        saveSettings({
            emergency: {
                enabled: !currentEnabled,
                message: msg
            }
        });
    };

    // Banner
    const bannerForm = document.getElementById('bannerForm');
    if (bannerForm) {
        bannerForm.onsubmit = async (e) => {
            e.preventDefault();
            const fd = new FormData(bannerForm);

            let img = currentSettings.banner?.image;
            const file = fd.get('bannerFile');
            if (file && file.size > 0) img = await readFileAsBase64(file);

            saveSettings({
                banner: {
                    enabled: document.getElementById('bannerEnabled').checked,
                    position: fd.get('bannerPosition'),
                    image: img
                }
            });
        };
    }
}

async function saveSettings(updates) {
    try {
        await setDoc(doc(db, SETTINGS_COL, SETTINGS_DOC_ID), updates, { merge: true });
        showToast("Επιτυχία", "Οι ρυθμίσεις σχολείου αποθηκεύτηκαν!", "success");
    } catch (err) {
        showToast("Σφάλμα", "Αποτυχία αποθήκευσης: " + err.message, "error");
    }
}

window.setTheme = (name) => {
    saveSettings({ theme: name });
    showToast("Θέμα", `Εφαρμόστηκε το θέμα: ${name}`, "info");
};

window.calcSlidesDuration = () => {
    const count = parseInt(document.getElementById('slidesCount').value) || 1;
    const delay = parseInt(document.getElementById('slidesDelay').value) || 5000;
    const totalSecs = Math.ceil((count * delay) / 1000);
    
    // Update main duration field
    document.getElementById('duration').value = totalSecs;
    
    // Update hint text
    const hintText = document.getElementById('slidesDurationText');
    if (hintText) hintText.textContent = totalSecs + ' δευτ.';
};

window.togglePause = async (id, currentStatus) => {
    // currentStatus is the strictly boolean value of isPaused
    const newStatus = !currentStatus;
    try {
        await updateDoc(doc(db, ANNOUNCEMENTS_COL, id), { isPaused: newStatus });
        showToast("Κατάσταση", newStatus ? "Η ανακοίνωση τέθηκε σε παύση." : "Η ανακοίνωση ενεργοποιήθηκε!", "info");
    } catch (err) {
        console.error("Error toggling pause:", err);
        showToast("Σφάλμα", "Σφάλμα αλλαγής κατάστασης: " + err.message, "error");
    }
};

window.duplicateItem = async (id) => {
    const original = allAnnouncements.find(i => i.id === id);
    if (!original) return;

    // Build a clean copy without the original id
    const copy = { ...original };
    delete copy.id;
    copy.title = 'Αντίγραφο: ' + copy.title;
    copy.createdAt = new Date().toISOString();
    copy.order = allAnnouncements.length; // Place at end
    copy.isPaused = true; // Start paused so it doesn't show immediately

    try {
        await addDoc(collection(db, ANNOUNCEMENTS_COL), copy);
        // Small visual feedback
        const btn = document.querySelector(`[data-id="${id}"] button[title="Αντιγραφή"]`);
        if (btn) { btn.textContent = '✅'; setTimeout(() => btn.textContent = '📋', 1000); }
        showToast("Αντιγραφή", "Δημιουργήθηκε αντίγραφο σε κατάσταση παύσης.", "success");
    } catch (err) {
        showToast("Σφάλμα", 'Σφάλμα αντιγραφής: ' + err.message, "error");
    }
};

window.deleteItem = async (id) => {
    const item = allAnnouncements.find(i => i.id === id);
    const itemTitle = item?.title ? `«${item.title}»` : "αυτή την ανακοίνωση";
    const confirmed = await confirmDialog("Διαγραφή Ανακοίνωσης", `Είστε βέβαιοι ότι θέλετε να διαγράψετε οριστικά ${itemTitle};`, "Διαγραφή", "🗑️");
    if (!confirmed) return;

    try {
        await deleteDoc(doc(db, ANNOUNCEMENTS_COL, id));
        showToast("Διαγράφηκε", "Η ανακοίνωση αφαιρέθηκε επιτυχώς.", "info");
    } catch (err) {
        showToast("Σφάλμα", "Σφάλμα διαγραφής: " + err.message, "error");
    }
};

let previewSlideshowTimer = null;

window.closePreviewModal = () => {
    if (previewSlideshowTimer) {
        clearInterval(previewSlideshowTimer);
        previewSlideshowTimer = null;
    }
    const modal = document.getElementById('previewModal');
    if (modal) modal.style.display = 'none';
};

window.previewAnnouncement = async () => {
    const modal = document.getElementById('previewModal');
    const slide = document.getElementById('previewSlide');
    if (!modal || !slide) return;

    if (previewSlideshowTimer) {
        clearInterval(previewSlideshowTimer);
        previewSlideshowTimer = null;
    }

    // Read current form values
    const rawTitleInput     = (document.getElementById('title')?.value || '').trim();
    const title             = rawTitleInput || '(Χωρίς τίτλο)';
    const type              = document.getElementById('type')?.value || 'info';
    const mediaType         = document.getElementById('mediaType')?.value || 'text';
    const rawPreviewContent = document.getElementById('contentEditor')?.innerHTML || '';
    const hasPreviewContent = rawPreviewContent.replace(/<br\s*\/?>/gi, '').replace(/&nbsp;/gi, ' ').replace(/<[^>]*>/g, '').trim().length > 0;
    const content           = hasPreviewContent ? rawPreviewContent : '';
    const layout            = document.getElementById('layout')?.value || 'fullscreen';
    const duration          = parseInt(document.getElementById('duration')?.value) || 10;
    const multiDisplayMode  = document.getElementById('multiDisplayMode')?.value || 'slideshow';
    const transitionEffect  = document.getElementById('transitionEffect')?.value || 'fade';
    const extraInfoText     = document.getElementById('extraInfoText')?.value || '';
    const showQrInThirdZone = document.getElementById('showQrInThirdZone')?.checked || false;
    const youtubeUrl        = document.getElementById('youtubeUrl')?.value || '';
    const videoUrl          = document.getElementById('videoUrl')?.value || '';
    const url               = document.getElementById('url')?.value || '';
    const liveImgUrl        = document.getElementById('liveImageUrl')?.value || '';
    const countdownDt       = document.getElementById('countdownDate')?.value || '';
    const slidesUrl         = document.getElementById('googleSlidesUrl')?.value || '';
    const slidesCnt         = document.getElementById('slidesCount')?.value || '1';
    const slidesDly         = document.getElementById('slidesDelay')?.value || '5000';
    const slidesLp          = document.getElementById('slidesLoop')?.checked ? 'true' : 'false';

    // Type badge colors
    const typeColors = { info: '#3b82f6', alert: '#ef4444', event: '#22c55e' };
    const typeLabels = { info: 'ΓΕΝΙΚΗ ΕΝΗΜΕΡΩΣΗ', alert: 'ΠΡΟΣΟΧΗ / ΕΠΕΙΓΟΝ', event: 'ΕΚΔΗΛΩΣΗ' };
    const badgeColor = typeColors[type] || '#3b82f6';
    const badgeLabel = typeLabels[type] || type.toUpperCase();

    // Collect media sources
    let sources = [];
    if (currentUploadedFiles.length > 0) {
        sources = currentUploadedFiles.map(f => f.data);
    } else if (editId) {
        const old = allAnnouncements.find(i => i.id === editId);
        sources = old?.mediaSources || (old?.mediaSource ? [old.mediaSource] : []);
    }

    // Helper: Render Text Zone
    const renderTextZone = (compact = false) => `
        <div class="zone-card zone-card-text">
            <div class="slide-card-badge" style="background:${badgeColor}">${badgeLabel}</div>
            <h1 class="slide-card-title">${title}</h1>
            <div class="slide-card-divider"></div>
            ${content ? `<div class="slide-card-body">${content}</div>` : ''}
        </div>
    `;

    // Helper: Render 3rd Zone
    const renderThirdZone = () => {
        let innerHtml = '';
        if (extraInfoText && extraInfoText.trim() !== '') {
            innerHtml += `
                <div class="zone-extra-title">📌 ΠΛΗΡΟΦΟΡΙΕΣ</div>
                <div class="zone-extra-text">${extraInfoText}</div>
            `;
        }
        if (showQrInThirdZone) {
            const qrTarget = (sources.length > 0 && sources[0]?.startsWith('http')) ? sources[0] : window.location.href;
            const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=130x130&data=${encodeURIComponent(qrTarget)}`;
            innerHtml += `
                <div style="margin-top: 0.75rem; display: flex; flex-direction: column; align-items: center;">
                    <div class="zone-qr-container">
                        <img src="${qrUrl}" alt="Scan QR" style="width: 100px; height: 100px; display: block;">
                    </div>
                    <div style="color: var(--text-secondary); font-size: 0.75rem; margin-top: 0.3rem; font-weight: 700; letter-spacing: 0.5px;">ΣΚΑΝΑΡΕΤΕ ΜΕ ΤΟ ΚΙΝΗΤΟ</div>
                </div>
            `;
        }
        if (!innerHtml) {
            innerHtml = `
                <div class="zone-extra-title">🏫 ΣΧΟΛΙΚΗ ΤΗΛΕΜΑΤΙΚΗ</div>
                <div class="zone-extra-text" style="font-size: 1.05rem; color: #cbd5e1;">Ζωντανή Προεπισκόπηση</div>
                <div style="margin-top: 0.75rem; padding: 0.35rem 0.85rem; background: rgba(59,130,246,0.15); border: 1px solid rgba(59,130,246,0.3); border-radius: 2rem; color: #60a5fa; font-weight: 700; font-size: 0.8rem; display: inline-flex; align-items: center; gap: 0.3rem;">
                    ⏱️ ${duration} δευτερόλεπτα
                </div>
            `;
        }
        return `<div class="zone-card zone-card-extra">${innerHtml}</div>`;
    };

    // Helper: Render Media Zone
    const slideshowId = `preview-slideshow-${Date.now()}`;
    const renderMediaZone = () => {
        if (mediaType === 'image' || mediaType === 'live_image') {
            if (sources.length > 1) {
                if (multiDisplayMode === 'grid') {
                    const n = sources.length;
                    const cols = n <= 4 ? 2 : 3;
                    return `
                        <div style="width: 100%; height: 100%; display: flex; flex-wrap: wrap; gap: 0.5rem; justify-content: center; align-items: center; overflow: hidden; padding: 0.5rem; box-sizing: border-box;">
                            ${sources.map(src => `<img src="${src}" style="max-width: calc(${100/cols}% - 0.5rem); max-height: calc(100% - 0.5rem); object-fit: contain; border-radius: 0.5rem; box-shadow: 0 4px 12px rgba(0,0,0,0.5);">`).join('')}
                        </div>
                    `;
                } else {
                    const effectClass = transitionEffect === 'zoom' ? 'effect-zoom' : (transitionEffect === 'slide' ? 'effect-slide' : 'effect-fade');
                    setTimeout(() => {
                        const container = document.getElementById(slideshowId);
                        if (!container) return;
                        const sSlides = container.querySelectorAll('.photo-slideshow-slide');
                        const sDots = container.querySelectorAll('.photo-dot');
                        const sCur = container.querySelector('.photo-slideshow-cur');
                        let curIdx = 0;
                        const stepMs = Math.max(2000, Math.floor((duration * 1000) / sources.length));
                        previewSlideshowTimer = setInterval(() => {
                            if (!document.getElementById(slideshowId)) {
                                clearInterval(previewSlideshowTimer);
                                return;
                            }
                            sSlides[curIdx]?.classList.remove('active');
                            sDots[curIdx]?.classList.remove('active');
                            curIdx = (curIdx + 1) % sources.length;
                            sSlides[curIdx]?.classList.add('active');
                            sDots[curIdx]?.classList.add('active');
                            if (sCur) sCur.textContent = (curIdx + 1);
                        }, stepMs);
                    }, 50);

                    return `
                        <div class="photo-slideshow-container ${effectClass}" id="${slideshowId}">
                            ${sources.map((src, i) => `
                                <div class="photo-slideshow-slide ${i === 0 ? 'active' : ''}" data-index="${i}">
                                    <img src="${src}" class="photo-slideshow-img">
                                </div>
                            `).join('')}
                            <div class="photo-slideshow-counter">
                                <span>📷</span>
                                <span class="photo-slideshow-cur">1</span> / <span>${sources.length}</span>
                            </div>
                            <div class="photo-slideshow-dots">
                                ${sources.map((_, i) => `<span class="photo-dot ${i === 0 ? 'active' : ''}"></span>`).join('')}
                            </div>
                        </div>
                    `;
                }
            } else if (sources.length === 1 && sources[0]) {
                return `
                    <div style="width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; padding: 0.5rem; overflow: hidden; box-sizing: border-box;">
                        <img src="${sources[0]}" class="slide-image" style="max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 0.75rem; box-shadow: 0 8px 20px rgba(0,0,0,0.5);">
                    </div>
                `;
            } else {
                return `<div style="color: #94a3b8; font-size: 1.2rem;">📁 Δεν έχει επιλεγεί αρχείο εικόνας</div>`;
            }
        } else if (mediaType === 'youtube') {
            const vidId = youtubeUrl.split('v=')[1]?.split('&')[0] || youtubeUrl.split('/').pop();
            return vidId
                ? `<iframe src="https://www.youtube.com/embed/${vidId}?autoplay=0&controls=1" style="width:100%;height:100%;border:none;border-radius:0.75rem;" allowfullscreen></iframe>`
                : `<div style="color:#94a3b8;font-size:1.3rem;">▶ Δεν έχει δοθεί URL YouTube</div>`;
        } else if (mediaType === 'video') {
            const v = resolveVideoSource(videoUrl);
            if (!v) return `<div style="color:#94a3b8;font-size:1.3rem;">🎬 Δεν έχει δοθεί αρχείο βίντεο</div>`;
            if (v.kind === 'iframe') {
                return `<iframe src="${v.src}" allow="autoplay" style="width:100%;height:100%;border:none;border-radius:0.75rem;background:#000;"></iframe>`;
            }
            const fallbackAttr = v.fallback ? `data-fallback="${v.fallback}"` : '';
            return `
                <video src="${v.src}" ${fallbackAttr} autoplay muted loop playsinline controls
                    style="width:100%;height:100%;object-fit:contain;background:#000;border-radius:0.75rem;"
                    onerror="window.handleAdminVideoError && window.handleAdminVideoError(this)"></video>
            `;
        } else if (mediaType === 'google_slides') {
            const match = slidesUrl.match(/\/presentation\/d\/([a-zA-Z0-9_-]+)/);
            const embedUrl = match ? `https://docs.google.com/presentation/d/${match[1]}/embed?start=false&loop=${slidesLp}&delayms=${slidesDly}` : null;
            return embedUrl
                ? `<iframe src="${embedUrl}" style="width:100%;height:100%;border:none;border-radius:0.75rem;background:#000;" allowfullscreen></iframe>`
                : `<div style="color:#94a3b8;font-size:1.3rem;">📤 Δεν έχει δοθεί έγκυρο Google Slides URL</div>`;
        } else if (mediaType === 'duty_roster') {
            const todayDow = new Date().getDay();
            const esc = (s) => String(s || '—').replace(/</g, '&lt;');
            const g = (id) => (document.getElementById(id)?.value || '').trim() || '—';
            const rows = [
                { d: 1, n: 'Δευτέρα', p: 'dutyMon' },
                { d: 2, n: 'Τρίτη', p: 'dutyTue' },
                { d: 3, n: 'Τετάρτη', p: 'dutyWed' },
                { d: 4, n: 'Πέμπτη', p: 'dutyThu' },
                { d: 5, n: 'Παρασκευή', p: 'dutyFri' }
            ];
            return `
                <div style="width:100%;height:100%;padding:1.25rem 1.6rem;display:flex;flex-direction:column;justify-content:center;box-sizing:border-box;">
                    <div style="font-size:1.35rem;font-weight:900;color:#fff;margin-bottom:0.8rem;text-align:center;">🛡️ ${esc(title || 'Πρόγραμμα Εφημεριών')}</div>
                    <div style="display:grid;grid-template-columns:120px repeat(3,1fr) 6px repeat(3,1fr);gap:0.35rem;text-align:center;margin-bottom:0.3rem;">
                        <div></div>
                        <div style="grid-column:2/5;background:rgba(6,182,212,0.22);border:1px solid rgba(34,211,238,0.45);color:#67e8f9;border-radius:8px;padding:0.28rem;font-size:0.78rem;font-weight:800;">☀️ 1η Βάρδια (Έναρξη – 10:40)</div>
                        <div></div>
                        <div style="grid-column:6/9;background:rgba(168,85,247,0.22);border:1px solid rgba(192,132,252,0.45);color:#d8b4fe;border-radius:8px;padding:0.28rem;font-size:0.78rem;font-weight:800;">🌤️ 2η Βάρδια (11:20 – Λήξη)</div>
                    </div>
                    <div style="display:grid;grid-template-columns:120px repeat(3,1fr) 6px repeat(3,1fr);gap:0.35rem;padding:0.35rem 0.6rem;color:#94a3b8;font-weight:800;font-size:0.75rem;text-align:center;border-bottom:1px solid rgba(255,255,255,0.18);">
                        <div style="text-align:left;">ΗΜΕΡΑ</div><div>Πάνω</div><div>Αυλή</div><div>Γήπεδο</div><div></div><div>Πάνω</div><div>Αυλή</div><div>Γήπεδο</div>
                    </div>
                    ${rows.map(r => `
                        <div style="display:grid;grid-template-columns:120px repeat(3,1fr) 6px repeat(3,1fr);gap:0.35rem;padding:0.55rem 0.6rem;margin-top:0.3rem;border-radius:10px;text-align:center;align-items:center;background:${r.d === todayDow ? 'rgba(34,211,238,0.22)' : 'rgba(255,255,255,0.06)'};border:1px solid ${r.d === todayDow ? 'rgba(103,232,249,0.75)' : 'rgba(255,255,255,0.1)'};color:#fff;font-size:0.84rem;font-weight:${r.d === todayDow ? '800' : '600'};">
                            <div style="text-align:left;">${r.d === todayDow ? '▶ ' : ''}${r.n}</div>
                            <div>${esc(g(r.p + '_s1_up'))}</div><div>${esc(g(r.p + '_s1_yard'))}</div><div>${esc(g(r.p + '_s1_field'))}</div>
                            <div style="height:100%;border-left:1px dashed rgba(255,255,255,0.25);margin:0 auto;"></div>
                            <div>${esc(g(r.p + '_s2_up'))}</div><div>${esc(g(r.p + '_s2_yard'))}</div><div>${esc(g(r.p + '_s2_field'))}</div>
                        </div>
                    `).join('')}
                </div>
            `;
        } else if (mediaType === 'website') {
            const showWebQr = document.getElementById('showWebsiteQr') ? document.getElementById('showWebsiteQr').checked : true;
            const qrStatus = showWebQr ? '📱 Με QR Code («SCAN ME»)' : '🚫 Χωρίς QR Code («SCAN ME»)';
            return url
                ? `<div style="color:#94a3b8;font-size:1.1rem;text-align:center;padding:1.5rem;">🌐 Ιστοσελίδα:<br><a href="${url}" style="color:#3b82f6;word-break:break-all;" target="_blank">${url}</a><div style="margin-top:0.8rem;font-size:0.9rem;color:#cbd5e1;">${qrStatus}</div><small style="opacity:0.6;margin-top:0.6rem;display:block;">(Τα iframes εξωτερικών σελίδων δεν προβάλλονται στην προεπισκόπηση)</small></div>`
                : `<div style="color:#94a3b8;">🌐 Δεν έχει δοθεί URL</div>`;
        } else if (mediaType === 'countdown') {
            const target = countdownDt ? new Date(countdownDt) : null;
            const diff = target ? Math.floor((target - new Date()) / 1000) : null;
            const days  = diff ? Math.floor(diff / 86400) : '-';
            const hrs   = diff ? Math.floor((diff % 86400) / 3600) : '-';
            const mins  = diff ? Math.floor((diff % 3600) / 60) : '-';
            const secs  = diff ? Math.floor(diff % 60) : '-';
            return `
                <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;padding:1.5rem;text-align:center;">
                    <div class="slide-card-badge" style="background:${badgeColor}">⏱️ ΑΝΤΙΣΤΡΟΦΗ ΜΕΤΡΗΣΗ</div>
                    <div style="font-size:1.8rem;font-weight:700;color:white;margin:1rem 0;">${title}</div>
                    <div style="display:flex;gap:1.25rem;">
                        ${[['Μέρες',days],['Ώρες',hrs],['Λεπτά',mins],['Δευτ.',secs]].map(([l,v])=>`
                            <div style="text-align:center;">
                                <div style="font-size:2.8rem;font-weight:900;color:#3b82f6;font-family:monospace;">${String(v).padStart(2,'0')}</div>
                                <div style="font-size:0.75rem;color:#94a3b8;margin-top:0.2rem;">${l}</div>
                            </div>`).join('')}
                    </div>
                </div>
            `;
        } else if (mediaType === 'pdf' || mediaType === 'schedule') {
            if (sources.length > 0) {
                return `<div style="display:flex;gap:10px;width:100%;height:100%;justify-content:center;align-items:center;">
                    ${sources.slice(0, 2).map((src, i) => `<embed src="${src}" type="application/pdf" style="width:100%;height:100%;border:none;border-radius:0.5rem;">`).join('')}
                </div>`;
            } else {
                return `<div style="color:#94a3b8;font-size:1.2rem;">📁 Δεν έχει επιλεγεί αρχείο PDF</div>`;
            }
        } else if (mediaType === 'exam_calendar') {
            return `
                <div style="width:100%;height:100%;display:flex;flex-direction:column;background:#1e293b;border-radius:1rem;overflow:hidden;box-shadow:0 8px 25px rgba(0,0,0,0.4);">
                    <div style="background:var(--accent-color);padding:0.6rem 1.5rem;color:white;display:flex;justify-content:space-between;align-items:center;">
                        <h3 style="margin:0;font-size:1.1rem;">📅 ${title || 'Πρόγραμμα Διαγωνισμάτων'}</h3>
                        <div style="font-size:0.9rem;font-weight:bold;">ΕΒΔΟΜΑΔΙΑΙΟ ΠΡΟΓΡΑΜΜΑ</div>
                    </div>
                    <div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:2rem;text-align:center;">
                        <div style="font-size:3.5rem;margin-bottom:0.75rem;">📅</div>
                        <div style="font-size:1.2rem;font-weight:700;color:#f8fafc;margin-bottom:0.5rem;">Ζωντανό Ημερολόγιο Διαγωνισμάτων</div>
                        <div style="font-size:0.9rem;color:#94a3b8;max-width:450px;">Αντλείται αυτόματα και προβάλλεται το εβδομαδιαίο πρόγραμμα ανά τμήμα και ώρα από το Exam Scheduler.</div>
                        <div style="margin-top:1rem;padding:0.4rem 1rem;background:rgba(59,130,246,0.15);border:1px solid rgba(59,130,246,0.3);border-radius:2rem;color:#60a5fa;font-size:0.8rem;font-family:monospace;">API Σύνδεσης: Ενεργό ✅</div>
                    </div>
                </div>
            `;
        } else if (mediaType === 'schedule_change') {
            return renderScheduleChangeCardHtml(smartParsedData);
        } else {
            return `
                <div style="width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:1.5rem;text-align:center;">
                    <div style="font-size:3rem;margin-bottom:0.75rem;">📢</div>
                    <div style="font-size:1.4rem;font-weight:700;color:#f8fafc;">${title}</div>
                </div>
            `;
        }
    };

    let fullPreviewHtml = '';

    if (layout === 'fullscreen') {
        if (mediaType === 'text') {
            fullPreviewHtml = `
                <div class="slide active type-${type} layout-fullscreen" style="width:100%;height:100%;box-sizing:border-box;">
                    <div class="slide-card-container">
                        <div class="slide-card">
                            <div class="slide-card-badge" style="background:${badgeColor}">${badgeLabel}</div>
                            <h1 class="slide-card-title">${title}</h1>
                            <div class="slide-card-divider"></div>
                            <div class="slide-card-body">${content || ''}</div>
                        </div>
                    </div>
                </div>
            `;
        } else if (mediaType === 'schedule_change') {
            return renderScheduleChangeCardHtml(smartParsedData);
        } else {
            fullPreviewHtml = `
                <div class="slide active type-${type} layout-fullscreen" style="width:100%;height:100%;position:relative;">
                    ${renderMediaZone()}
                    ${content ? `<div class="slide-overlay">${rawTitleInput ? `<h2>${title}</h2>` : ''}<div>${content}</div></div>` : ''}
                </div>
            `;
        }
    } else if (['split-left', 'split-right', 'split-top', 'split-bottom'].includes(layout)) {
        const textPart = renderTextZone();
        const mediaPart = `<div class="zone-card zone-card-media">${renderMediaZone()}</div>`;
        const p1 = (layout === 'split-right' || layout === 'split-bottom') ? mediaPart : textPart;
        const p2 = (layout === 'split-right' || layout === 'split-bottom') ? textPart : mediaPart;

        fullPreviewHtml = `
            <div class="slide active type-${type} multi-zone-container layout-${layout}" style="width:100%;height:100%;">
                ${p1}
                ${p2}
            </div>
        `;
    } else if (['split-3-col', 'split-3-focus', 'split-3-row'].includes(layout)) {
        const textPart = renderTextZone(true);
        const mediaPart = `<div class="zone-card zone-card-media ${layout === 'split-3-focus' ? 'zone-media-focus' : ''}">${renderMediaZone()}</div>`;
        const thirdPart = renderThirdZone();

        if (layout === 'split-3-focus') {
            fullPreviewHtml = `
                <div class="slide active type-${type} multi-zone-container layout-split-3-focus" style="width:100%;height:100%;">
                    ${mediaPart}
                    ${textPart}
                    ${thirdPart}
                </div>
            `;
        } else if (layout === 'split-3-col') {
            fullPreviewHtml = `
                <div class="slide active type-${type} multi-zone-container layout-split-3-col" style="width:100%;height:100%;">
                    ${textPart}
                    ${mediaPart}
                    ${thirdPart}
                </div>
            `;
        } else if (layout === 'split-3-row') {
            fullPreviewHtml = `
                <div class="slide active type-${type} multi-zone-container layout-split-3-row" style="width:100%;height:100%;">
                    ${textPart}
                    ${mediaPart}
                    ${thirdPart}
                </div>
            `;
        }
    }

    slide.innerHTML = fullPreviewHtml;
    modal.style.display = 'flex';

    // Close on Escape
    const onEsc = (e) => {
        if (e.key === 'Escape') {
            window.closePreviewModal();
            document.removeEventListener('keydown', onEsc);
        }
    };
    document.addEventListener('keydown', onEsc);
};

window.editItem = (id) => {
    const item = allAnnouncements.find(i => i.id === id);
    if (!item) return;

    editId = id;
    const form = document.getElementById('announcementForm');

    // Restore currentUploadedFiles from item
    currentUploadedFiles = [];
    if (item.mediaSources && Array.isArray(item.mediaSources) && item.mediaSources.length > 0) {
        currentUploadedFiles = item.mediaSources.map((src, idx) => {
            const isPdf = src.startsWith('data:application/pdf');
            return {
                name: isPdf ? `Αρχείο PDF ${idx + 1}` : `Εικόνα ${idx + 1}`,
                type: isPdf ? 'application/pdf' : 'image/jpeg',
                size: Math.round((src.length - 814) * 0.75),
                data: src
            };
        });
    } else if (item.mediaSource) {
        const isPdf = item.mediaSource.startsWith('data:application/pdf');
        const isExcel = item.mediaSource.startsWith('data:application/vnd') || item.mediaSource.startsWith('data:application/octet');
        let typeStr = 'image/jpeg';
        let nameStr = 'Εικόνα 1';
        if (isPdf) {
            typeStr = 'application/pdf';
            nameStr = 'Αρχείο PDF 1';
        } else if (isExcel) {
            typeStr = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            nameStr = 'Αρχείο Excel 1';
        }
        currentUploadedFiles = [{
            name: nameStr,
            type: typeStr,
            size: Math.round((item.mediaSource.length - 814) * 0.75),
            data: item.mediaSource
        }];
    }
    renderSelectedFiles();

    // Fill standard fields
    document.getElementById('title').value = item.hideTitle ? '' : (item.title || '');
    document.getElementById('type').value = item.type;
    document.getElementById('duration').value = item.duration;
    document.getElementById('startDate').value = item.startDate || '';
    document.getElementById('endDate').value = item.endDate || '';
    document.getElementById('startTime').value = item.startTime || '';
    document.getElementById('endTime').value = item.endTime || '';
    document.getElementById('mediaType').value = item.mediaType;
    document.getElementById('contentEditor').innerHTML = item.content || '';

    // Restore Layout & Trigger change
    const layoutEl = document.getElementById('layout');
    if (layoutEl) {
        layoutEl.value = item.layout || 'fullscreen';
        layoutEl.dispatchEvent(new Event('change'));
    }

    if (document.getElementById('extraInfoText')) document.getElementById('extraInfoText').value = item.extraInfoText || '';
    if (document.getElementById('showQrInThirdZone')) document.getElementById('showQrInThirdZone').checked = !!item.showQrInThirdZone;
    if (document.getElementById('multiDisplayMode')) document.getElementById('multiDisplayMode').value = item.multiDisplayMode || 'slideshow';
    if (document.getElementById('transitionEffect')) document.getElementById('transitionEffect').value = item.transitionEffect || 'fade';
    if (document.getElementById('targetScreen')) document.getElementById('targetScreen').value = item.targetScreen || 'all';
    const savedDays = Array.isArray(item.repeatDays) ? item.repeatDays : [];
    document.querySelectorAll('#repeatDaysChips .filter-chip').forEach(c => {
        c.classList.toggle('active', savedDays.includes(parseInt(c.dataset.day, 10)));
    });

    // Trigger change
    document.getElementById('mediaType').dispatchEvent(new Event('change'));

    // Fill specialized fields based on Type
    if (item.mediaType === 'website') {
        document.getElementById('url').value = item.mediaSource;
        const webQrEl = document.getElementById('showWebsiteQr');
        if (webQrEl) webQrEl.checked = item.showWebsiteQr !== false;
    }
    if (item.mediaType === 'live_image') document.getElementById('liveImageUrl').value = item.mediaSource;
    if (item.mediaType === 'youtube') document.getElementById('youtubeUrl').value = item.mediaSource;
    if (item.mediaType === 'video') document.getElementById('videoUrl').value = item.mediaSource || '';
    if (item.mediaType === 'countdown') document.getElementById('countdownDate').value = item.mediaSource;
    if (item.mediaType === 'exam_calendar') document.getElementById('examCalendarUrl').value = item.mediaSource;
    if (item.mediaType === 'duty_roster' && item.extraData) {
        try {
            const roster = JSON.parse(item.extraData);
            const prefixes = ['dutyMon', 'dutyTue', 'dutyWed', 'dutyThu', 'dutyFri'];
            const setV = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
            (roster.rows || []).forEach((r, idx) => {
                const p = prefixes[idx];
                if (!p) return;
                setV(`${p}_s1_up`, r.s1?.up);
                setV(`${p}_s1_yard`, r.s1?.yard);
                setV(`${p}_s1_field`, r.s1?.field);
                setV(`${p}_s2_up`, r.s2?.up);
                setV(`${p}_s2_yard`, r.s2?.yard);
                setV(`${p}_s2_field`, r.s2?.field);
            });
        } catch (e) { console.warn("Failed to parse duty_roster extraData"); }
    }
    if (item.mediaType === 'google_slides') {
        document.getElementById('googleSlidesUrl').value = item.mediaSource;
        if (item.extraData) {
            try {
                const extra = JSON.parse(item.extraData);
                if (extra.slidesCount) document.getElementById('slidesCount').value = extra.slidesCount;
                if (extra.slidesDelay) document.getElementById('slidesDelay').value = extra.slidesDelay;
                if (extra.slidesLoop !== undefined) document.getElementById('slidesLoop').checked = extra.slidesLoop;
                // Refresh hint
                window.calcSlidesDuration();
            } catch(e) { console.warn("Failed to parse extraData for slides"); }
        }
    }

    // Restore Zoom scale
    const mediaScale = item.mediaScale !== undefined ? item.mediaScale : 1.0;
    const scaleInput = document.getElementById('iframeScale');
    const scaleVal = document.getElementById('scaleValue');
    if (scaleInput) scaleInput.value = mediaScale;
    if (scaleVal) scaleVal.textContent = Math.round(mediaScale * 100) + '%';

    // Change Button
    const btn = form.querySelector('button[type="submit"]');
    btn.textContent = "💾 Ενημέρωση";
    btn.style.background = "orange";

    form.scrollIntoView();
};

function cancelEdit() {
    editId = null;
    currentUploadedFiles = [];
    renderSelectedFiles();
    document.getElementById('announcementForm').reset();
    document.getElementById('contentEditor').innerHTML = '';
    document.querySelectorAll('#repeatDaysChips .filter-chip').forEach(c => c.classList.remove('active'));
    const scaleVal = document.getElementById('scaleValue');
    if (scaleVal) scaleVal.textContent = '100%';
    const btn = document.querySelector('#announcementForm button[type="submit"]');
    btn.textContent = "Δημοσίευση";
    btn.style.background = "";
    const mediaTypeSelect = document.getElementById('mediaType');
    if (mediaTypeSelect) {
        mediaTypeSelect.value = 'text';
        mediaTypeSelect.dispatchEvent(new Event('change'));
    }
    const layoutSelect = document.getElementById('layout');
    if (layoutSelect) {
        layoutSelect.value = 'fullscreen';
        layoutSelect.dispatchEvent(new Event('change'));
    }
    const multiOptions = document.getElementById('multiFileOptions');
    if (multiOptions) multiOptions.style.display = 'none';
    const thirdZone = document.getElementById('thirdZoneGroup');
    if (thirdZone) thirdZone.style.display = 'none';
}

// Helpers
function isActive(item) {
    if (!item || item.isPaused) return false;
    if (isExpiredUrgentOrSchedule(item)) return false;

    const now = new Date();
    if (Array.isArray(item.repeatDays) && item.repeatDays.length > 0 && !item.repeatDays.includes(now.getDay())) {
        return false;
    }
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const currentHHMM = String(now.getHours()).padStart(2, '0') + ":" + String(now.getMinutes()).padStart(2, '0');

    if (isScheduleChangeSlide(item)) {
        const targetDate = (item.scheduleData && item.scheduleData.dateIso) || item.startDate || item.endDate || todayStr;
        if (todayStr !== targetDate) return false;
        const startTime = (item.startTime && item.startTime.trim()) || "07:45";
        if (currentHHMM < startTime) return false;
        const endTime = getScheduleChangeEndTime(item);
        if (currentHHMM > endTime) return false;
        return true;
    }

    if (item.startDate && todayStr < item.startDate) return false;
    if (item.endDate && todayStr > item.endDate) return false;
    if (item.startTime || item.endTime) {
        if (item.startTime && currentHHMM < item.startTime) return false;
        if (item.endTime && currentHHMM > item.endTime) return false;
    }
    return true;
}

function getStatusBadge(item) {
    if (item.isPaused) return '<span class="badge badge-paused">⏸ Παύση</span>';
    if (!isActive(item)) return '<span class="badge badge-inactive">⏹ Ανενεργή</span>';
    return '<span class="badge badge-active">▶ Ενεργή</span>';
}

// ===================================================
// SMART SCHEDULE CHANGE FROM EMAIL SYSTEM
// Parses school email notifications (e.g. from Principal / Program Coordinator)
// and creates high-visibility timetable change announcement cards.
// ===================================================

const schoolScheduleHours = [
    { name: "1η Ώρα", start: "08:00", end: "08:45" },
    { name: "2η Ώρα", start: "08:50", end: "09:35" },
    { name: "3η Ώρα", start: "09:45", end: "10:30" },
    { name: "4η Ώρα", start: "10:40", end: "11:25" },
    { name: "5η Ώρα", start: "11:35", end: "12:20" },
    { name: "6η Ώρα", start: "12:25", end: "13:10" },
    { name: "7η Ώρα", start: "13:15", end: "13:55" }
];

function parseScheduleChangeEmail(rawText) {
    if (!rawText) return null;
    const text = rawText.trim();

    // 1. Date Detection (valid Greek month names)
    const monthsMap = {
        'ιανουαρ': '01', 'φεβρουαρ': '02', 'μαρτ': '03', 'απριλ': '04',
        'μαι': '05', 'μαϊ': '05', 'ιουν': '06', 'ιουλ': '07',
        'αυγουστ': '08', 'σεπτεμβρ': '09', 'οκτωβρ': '10', 'νοεμβρ': '11', 'δεκεμβρ': '12',
        'ιαν': '01', 'φεβ': '02', 'μαρ': '03', 'απρ': '04',
        'ιουν': '06', 'ιουλ': '07', 'αυγ': '08', 'σεπ': '09', 'οκτ': '10', 'νοε': '11', 'δεκ': '12'
    };

    const greekMonthNamesPattern = '(?:Ιανουαρί(?:ου|ος)|Φεβρουαρί(?:ου|ος)|Μαρτί(?:ου|ος)|Απριλί(?:ου|ος)|Μαΐου|Μαϊου|Μαΐος|Μαϊος|Ιουνί(?:ου|ος)|Ιουλί(?:ου|ος)|Αυγούστ(?:ου|ος)|Σεπτεμβρί(?:ου|ος)|Οκτωβρί(?:ου|ος)|Νοεμβρί(?:ου|ος)|Δεκεμβρί(?:ου|ος)|Ιαν|Φεβ|Μαρ|Απρ|Μαϊ|Μαι|Ιουν|Ιουλ|Αυγ|Σεπ|Οκτ|Νοε|Δεκ)';

    let dateIso = '';
    let dateFormatted = '';
    let dayName = '';

    const dayMatch = text.match(/\b(Δευτέρα|Τρίτη|Τετάρτη|Πέμπτη|Παρασκευή|Σάββατο|Κυριακή)\b/i);
    if (dayMatch) {
        dayName = dayMatch[1].charAt(0).toUpperCase() + dayMatch[1].slice(1).toLowerCase();
    }

    const currentYear = new Date().getFullYear();
    const textDateMatch = text.match(new RegExp(`(\\d{1,2})\\s+(${greekMonthNamesPattern})(?:\\s+(\\d{4}))?`, 'i'));
    const numericDateMatch = text.match(/\b(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?\b/);

    if (textDateMatch) {
        const d = textDateMatch[1].padStart(2, '0');
        const mRaw = textDateMatch[2].toLowerCase();
        const y = textDateMatch[3] || currentYear.toString();
        let mNum = '';
        for (const [k, num] of Object.entries(monthsMap)) {
            if (mRaw.includes(k)) {
                mNum = num;
                break;
            }
        }
        if (mNum) {
            dateIso = `${y}-${mNum}-${d}`;
            dateFormatted = `${d}/${mNum}/${y}`;
        }
    } else if (numericDateMatch) {
        const d = numericDateMatch[1].padStart(2, '0');
        const m = numericDateMatch[2].padStart(2, '0');
        let y = numericDateMatch[3] || currentYear.toString();
        if (y.length === 2) y = '20' + y;
        dateIso = `${y}-${m}-${d}`;
        dateFormatted = `${d}/${m}/${y}`;
    }

    if (dateIso && !dayName) {
        const dt = new Date(dateIso + 'T12:00:00');
        if (!isNaN(dt.getTime())) {
            const days = ['Κυριακή', 'Δευτέρα', 'Τρίτη', 'Τετάρτη', 'Πέμπτη', 'Παρασκευή', 'Σάββατο'];
            dayName = days[dt.getDay()];
        }
    }

    // 2. Multi-Section Detection & Line Parsing
    function normalizeSec(s) {
        s = (s || '').replace(/[\s\-_\'\.]/g, '').toUpperCase();
        if (s.startsWith('A')) s = 'Α' + s.slice(1);
        else if (s.startsWith('B')) s = 'Β' + s.slice(1);
        else if (s.startsWith('C')) s = 'Γ' + s.slice(1);
        return s;
    }

    // Pre-extract any global section in subject or intro (useful if single section)
    const globalSecMatch = text.match(/(?:τμήμα(?:τος)?|πρόγραμμα(?:τος)?|τάξη(?:ς)?)\s*[:\-–]?\s*([ΑΒΓαβγABCabc][\s\-_']?[1-9])/i)
                       || text.match(/(?:^|[^\w\u0370-\u03ff])([ΑΒΓαβγABCabc][\s\-_']?[1-9])(?=$|[^\w\u0370-\u03ff])/i);
    const initialDefaultSec = globalSecMatch ? normalizeSec(globalSecMatch[1]) : '';

    const secHeaderPattern = /^(?:[-•*·\d\.]+\s*)?(?:(?:για\s+το\s+)?(?:τμήμα(?:τος)?|πρόγραμμα(?:τος)?|τάξη(?:ς)?)\s*[:\-–]?\s*)?([ΑΒΓαβγABCabc][\s\-_']?[1-9])\s*[:\-–.]?\s*$/i;
    const secInlineHeader = /(?:τμήμα(?:τος)?|τάξη(?:ς)?)\s*[:\-–]?\s*([ΑΒΓαβγABCabc][\s\-_']?[1-9])/i;

    const lines = text.split(/\r?\n/);
    const sectionsMap = {};
    let currentSec = null;

    for (let line of lines) {
        line = line.trim();
        if (!line) continue;
        if (line.includes('@') || line.toLowerCase().includes('προς') || line.toLowerCase().includes('πλήρες πρόγραμμα')) {
            continue;
        }

        // Check for hour match
        const m1 = line.match(/^(?:[-•*·]\s*)?(?:Την\s+)?([1-7])[ηή]\s*(?:ώρα|ωρα)?\s*[:\-–.]?\s*(.+)$/i);
        const m2 = !m1 ? line.match(/^(?:[-•*·]\s*)?(?:Την\s+)?([1-7])\s+(?:ώρα|ωρα)\s*[:\-–.]?\s*(.+)$/i) : null;
        const m3 = (!m1 && !m2) ? line.match(/^(?:[-•*·]\s*)?(?:ώρα|ωρα)\s*([1-7])[ηή]?\s*[:\-–.]?\s*(.+)$/i) : null;
        const hourMatch = m1 || m2 || m3;

        // If not an hour line, check if it is a section header (e.g. 'Τμήμα Α4:', 'Α4:', 'Τμήμα Β2:')
        if (!hourMatch) {
            const mSecLine = line.match(secHeaderPattern) || line.match(secInlineHeader);
            if (mSecLine) {
                currentSec = normalizeSec(mSecLine[1]);
                if (!sectionsMap[currentSec]) {
                    sectionsMap[currentSec] = [];
                }
                continue;
            }
        }

        if (hourMatch) {
            const secToUse = currentSec || initialDefaultSec || 'Γενικό';
            if (!sectionsMap[secToUse]) {
                sectionsMap[secToUse] = [];
            }

            const hourNum = parseInt(hourMatch[1], 10);
            const detail = hourMatch[2].trim().replace(/\.$/, '');
            const lower = detail.toLowerCase();
            let kind = 'substitution';
            let badgeText = 'ΑΝΑΠΛΗΡΩΣΗ';
            let badgeColor = '#10b981'; // emerald green
            let icon = '📚';

            if (lower.includes('δεν θα γινει') || lower.includes('δεν θα γίνει') || lower.includes('κενο') || lower.includes('κενό') || lower.includes('αποχωρηση') || lower.includes('αποχώρηση')) {
                kind = 'free';
                badgeText = 'ΚΕΝΟ / ΑΠΟΧΩΡΗΣΗ';
                badgeColor = '#ef4444'; // red
                icon = '🛑';
            } else if (lower.includes('αιθουσα') || lower.includes('αίθουσα')) {
                kind = 'room';
                badgeText = 'ΑΛΛΑΓΗ ΑΙΘΟΥΣΑΣ';
                badgeColor = '#f59e0b'; // amber
                icon = '🚪';
            }

            sectionsMap[secToUse].push({
                hour: hourNum,
                detail: detail,
                kind: kind,
                badgeText: badgeText,
                badgeColor: badgeColor,
                icon: icon
            });
        }
    }

    const numSections = Object.keys(sectionsMap).length;
    // Duration rule: 15s for 1 card, or split across 20s for multiple cards
    const autoDuration = numSections <= 1 ? 15 : Math.max(5, Math.round(20 / numSections));

    const results = [];
    for (const [sec, changes] of Object.entries(sectionsMap)) {
        if (changes && changes.length > 0) {
            changes.sort((a, b) => a.hour - b.hour);
            results.append ? results.push({
                section: sec,
                dateIso: dateIso,
                dateFormatted: dateFormatted,
                dayName: dayName,
                changes: changes,
                duration: autoDuration
            }) : results.push({
                section: sec,
                dateIso: dateIso,
                dateFormatted: dateFormatted,
                dayName: dayName,
                changes: changes,
                duration: autoDuration
            });
        }
    }

    if (results.length === 0) return null;

    return {
        dateIso,
        dateFormatted,
        dayName,
        sections: results,
        autoDuration
    };
}

function renderScheduleChangeCardHtml(data) {
    const section = data.section || 'Τμήμα';
    const dateFormatted = data.dateFormatted || data.dateIso || '';
    const dayName = data.dayName || '';
    const changes = data.changes || [];

    const cardsHtml = changes.map(c => {
        const hInfo = schoolScheduleHours[c.hour - 1] || { start: '', end: '' };
        const timeStr = (hInfo.start && hInfo.end) ? `${hInfo.start} - ${hInfo.end}` : '';
        const badgeColor = c.badgeColor || (c.kind === 'free' ? '#ef4444' : '#10b981');
        const icon = c.icon || (c.kind === 'free' ? '🛑' : '📚');
        const badgeText = c.badgeText || (c.kind === 'free' ? 'ΚΕΝΟ / ΑΠΟΧΩΡΗΣΗ' : 'ΑΝΑΠΛΗΡΩΣΗ');

        return `
            <div class="schedule-change-card" style="
                background: rgba(15, 23, 42, 0.88);
                border: 2px solid rgba(255, 255, 255, 0.12);
                border-left: 8px solid ${badgeColor};
                border-radius: 1.25rem;
                padding: 1.25rem 1.75rem;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 1.5rem;
                box-shadow: 0 10px 30px rgba(0,0,0,0.35);
                box-sizing: border-box;
            ">
                <div style="display: flex; align-items: center; gap: 1.5rem;">
                    <div style="
                        background: ${badgeColor};
                        color: white;
                        font-weight: 900;
                        font-size: 2.2rem;
                        width: 76px;
                        height: 76px;
                        border-radius: 1rem;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        box-shadow: 0 6px 20px rgba(0,0,0,0.4);
                        flex-shrink: 0;
                    ">
                        ${c.hour}η
                    </div>
                    <div>
                        <div style="color: ${badgeColor}; font-weight: 800; font-size: 1.05rem; letter-spacing: 1.5px; text-transform: uppercase;">
                            ${icon} ${badgeText}
                        </div>
                        <div style="color: #f8fafc; font-weight: 700; font-size: clamp(1.3rem, 2.2vw, 2.1rem); margin-top: 0.3rem; line-height: 1.25;">
                            ${c.detail}
                        </div>
                    </div>
                </div>
                ${timeStr ? `
                    <div style="
                        color: #cbd5e1;
                        font-family: monospace;
                        font-size: 1.35rem;
                        font-weight: 800;
                        background: rgba(255,255,255,0.08);
                        padding: 0.6rem 1.2rem;
                        border-radius: 0.75rem;
                        border: 1px solid rgba(255,255,255,0.1);
                        white-space: nowrap;
                    ">
                        ⏱️ ${timeStr}
                    </div>
                ` : ''}
            </div>
        `;
    }).join('');

    return `
        <div style="
            width: 100%;
            height: 100%;
            display: flex;
            flex-direction: column;
            justify-content: center;
            padding: clamp(1.5rem, 3vw, 3rem);
            box-sizing: border-box;
            max-width: 1250px;
            margin: 0 auto;
        ">
            <!-- Header Badge & Section -->
            <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 1.5rem; flex-wrap: wrap; gap: 1rem;">
                <div style="display: flex; align-items: center; gap: 1rem;">
                    <div style="
                        background: #f59e0b;
                        color: #000;
                        font-weight: 900;
                        font-size: 1.1rem;
                        letter-spacing: 1.5px;
                        padding: 0.5rem 1.25rem;
                        border-radius: 2rem;
                        display: inline-flex;
                        align-items: center;
                        gap: 0.5rem;
                        box-shadow: 0 4px 15px rgba(245, 158, 11, 0.4);
                    ">
                        ⚡ ΑΛΛΑΓΗ ΠΡΟΓΡΑΜΜΑΤΟΣ
                    </div>
                    <h1 style="
                        font-size: clamp(2rem, 3.5vw, 3.2rem);
                        font-weight: 900;
                        color: #ffffff;
                        margin: 0;
                        letter-spacing: -0.02em;
                    ">
                        ΤΜΗΜΑ ${section}
                    </h1>
                </div>
                <div style="
                    color: #94a3b8;
                    font-size: clamp(1.1rem, 1.8vw, 1.6rem);
                    font-weight: 700;
                    display: flex;
                    align-items: center;
                    gap: 0.5rem;
                ">
                    📅 ${dayName ? dayName + ' ' : ''}${dateFormatted}
                </div>
            </div>

            <!-- List of Hour Changes -->
            <div style="display: flex; flex-direction: column; gap: 1.25rem; width: 100%;">
                ${cardsHtml || '<div style="color:#94a3b8;font-size:1.5rem;text-align:center;">Δεν έχουν οριστεί ώρες.</div>'}
            </div>
        </div>
    `;
}

// State for smart schedule modal
let smartParsedSections = [];
let smartCurrentSectionIdx = 0;
let smartParsedData = {
    section: '',
    dateIso: '',
    dateFormatted: '',
    dayName: '',
    changes: []
};

// Modal open / close
window.openSmartScheduleModal = () => {
    const modal = document.getElementById('smartScheduleModal');
    if (modal) {
        modal.style.display = 'flex';
        const txt = document.getElementById('smartEmailText');
        if (txt) {
            txt.focus();
        }
    }
};

window.closeSmartScheduleModal = () => {
    const modal = document.getElementById('smartScheduleModal');
    if (modal) modal.style.display = 'none';
};

window.closePreviewModal = () => {
    const modal = document.getElementById('previewModal');
    if (modal) modal.style.display = 'none';
};

window.selectSmartSection = (idx) => {
    if (!smartParsedSections[idx]) return;
    smartCurrentSectionIdx = idx;
    smartParsedData = smartParsedSections[idx];

    const secInput = document.getElementById('smartParsedSection');
    if (secInput) secInput.value = smartParsedData.section || '';

    const curLabel = document.getElementById('smartCurrentSectionLabel');
    if (curLabel) curLabel.textContent = `Τμήμα ${smartParsedData.section}`;

    renderSmartSectionsUI();
    renderSmartHoursList();
};

function renderSmartSectionsUI() {
    const countBadge = document.getElementById('smartSectionCountBadge');
    const multiHeader = document.getElementById('smartMultiSectionHeader');
    const tabsContainer = document.getElementById('smartSectionsTabs');
    const durationNotice = document.getElementById('smartDurationNotice');
    const publishBtn = document.getElementById('smartPublishBtn');
    const durationInput = document.getElementById('smartDuration');

    const total = smartParsedSections.length;

    if (total > 1) {
        if (countBadge) {
            countBadge.style.display = 'block';
            countBadge.textContent = `${total} Τμήματα • ${smartParsedData.duration || 10}δ. / κάρτα`;
        }
        if (multiHeader) multiHeader.style.display = 'block';
        if (durationNotice) {
            durationNotice.innerHTML = `⏱️ <strong>${smartParsedData.duration || 7}δ.</strong> ανά κάρτα (μοιράζεται στα 20δ.)`;
        }
        if (tabsContainer) {
            tabsContainer.innerHTML = smartParsedSections.map((s, idx) => `
                <button type="button" onclick="window.selectSmartSection(${idx})" class="btn btn-sm" style="background: ${idx === smartCurrentSectionIdx ? '#4f46e5' : 'rgba(255,255,255,0.08)'}; color: white; border: 1px solid ${idx === smartCurrentSectionIdx ? '#818cf8' : 'rgba(255,255,255,0.15)'}; padding: 0.35rem 0.8rem; border-radius: 1rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 0.35rem;">
                    <span>🏫</span> Τμήμα ${s.section} <span style="background: rgba(0,0,0,0.3); padding: 0.1rem 0.4rem; border-radius: 1rem; font-size: 0.75rem;">${s.changes.length}</span>
                </button>
            `).join('');
        }
        if (publishBtn) {
            publishBtn.textContent = `🚀 Δημοσίευση και των ${total} Τμημάτων στην Οθόνη`;
        }
    } else {
        if (countBadge) {
            countBadge.style.display = total === 1 ? 'block' : 'none';
            countBadge.textContent = '1 Τμήμα • 15δ.';
        }
        if (multiHeader) multiHeader.style.display = 'none';
        if (publishBtn) {
            publishBtn.textContent = '🚀 Δημοσίευση στην Οθόνη (15 δευτ.)';
        }
    }

    if (durationInput && smartParsedData.duration) {
        durationInput.value = smartParsedData.duration;
    }
}

function renderSmartHoursList() {
    const listEl = document.getElementById('smartParsedHoursList');
    if (!listEl) return;

    if (!smartParsedData.changes || smartParsedData.changes.length === 0) {
        listEl.innerHTML = `<div style="color: #64748b; font-size: 0.85rem; font-style: italic; padding: 0.5rem 0;">Δεν έχουν ανιχνευθεί ακόμα αλλαγές. Επικολλήστε κείμενο email παραπάνω ή πατήστε «✨ Δοκιμή».</div>`;
        return;
    }

    listEl.innerHTML = smartParsedData.changes.map((c, idx) => {
        const badgeColor = c.badgeColor || (c.kind === 'free' ? '#ef4444' : '#10b981');
        const icon = c.icon || (c.kind === 'free' ? '🛑' : '📚');
        return `
            <div style="display: flex; align-items: center; gap: 0.75rem; background: rgba(30,41,59,0.8); border: 1px solid rgba(255,255,255,0.1); border-left: 4px solid ${badgeColor}; padding: 0.6rem 0.85rem; border-radius: 0.5rem;">
                <span style="font-weight: 900; font-size: 1.1rem; color: ${badgeColor}; width: 35px;">${c.hour}η</span>
                <span style="font-size: 0.85rem; background: ${badgeColor}; color: white; padding: 0.2rem 0.5rem; border-radius: 0.35rem; font-weight: 700;">${icon} ${c.badgeText}</span>
                <input type="text" value="${c.detail.replace(/"/g, '&quot;')}" onchange="window.updateSmartHourDetail(${idx}, this.value)" style="flex: 1; background: transparent; border: none; border-bottom: 1px dashed rgba(255,255,255,0.2); color: white; padding: 0.2rem 0.4rem; font-size: 0.9rem;">
                <button type="button" onclick="window.removeSmartHour(${idx})" style="background: none; border: none; color: #ef4444; font-size: 1.1rem; cursor: pointer;" title="Διαγραφή">✕</button>
            </div>
        `;
    }).join('') + `
        <button type="button" onclick="window.addSmartHour()" class="btn" style="background: rgba(255,255,255,0.06); border: 1px dashed rgba(255,255,255,0.2); color: #cbd5e1; padding: 0.4rem 0.8rem; font-size: 0.8rem; align-self: flex-start; margin-top: 0.4rem; border-radius: 0.4rem;">
            + Προσθήκη ώρας στο Τμήμα ${smartParsedData.section || ''}
        </button>
    `;
}

window.updateSmartHourDetail = (idx, val) => {
    if (smartParsedData.changes[idx]) {
        smartParsedData.changes[idx].detail = val;
    }
};

window.removeSmartHour = (idx) => {
    smartParsedData.changes.splice(idx, 1);
    renderSmartHoursList();
};

window.addSmartHour = () => {
    const existingHours = smartParsedData.changes.map(c => c.hour);
    let nextH = 1;
    for (let h = 1; h <= 7; h++) {
        if (!existingHours.includes(h)) {
            nextH = h;
            break;
        }
    }
    smartParsedData.changes.push({
        hour: nextH,
        detail: 'Δεν θα γίνει μάθημα',
        kind: 'free',
        badgeText: 'ΚΕΝΟ / ΑΠΟΧΩΡΗΣΗ',
        badgeColor: '#ef4444',
        icon: '🛑'
    });
    smartParsedData.changes.sort((a, b) => a.hour - b.hour);
    renderSmartHoursList();
};

window.handleSmartEmailInput = () => {
    const text = document.getElementById('smartEmailText')?.value || '';
    if (!text.trim()) {
        smartParsedSections = [];
        smartCurrentSectionIdx = 0;
        smartParsedData = { section: '', dateIso: '', dateFormatted: '', dayName: '', changes: [] };
        renderSmartSectionsUI();
        renderSmartHoursList();
        return;
    }
    const parsed = parseScheduleChangeEmail(text);
    if (!parsed || !parsed.sections || parsed.sections.length === 0) return;

    smartParsedSections = parsed.sections;
    smartCurrentSectionIdx = 0;
    smartParsedData = smartParsedSections[0];

    const secInput = document.getElementById('smartParsedSection');
    if (secInput && smartParsedData.section) secInput.value = smartParsedData.section;

    const dateInput = document.getElementById('smartParsedDate');
    const dateText = document.getElementById('smartParsedDateText');
    if (dateInput && parsed.dateIso) {
        dateInput.value = parsed.dateIso;
        if (dateText) dateText.textContent = `${parsed.dayName ? parsed.dayName + ' ' : ''}${parsed.dateFormatted}`;
    }

    const curLabel = document.getElementById('smartCurrentSectionLabel');
    if (curLabel) curLabel.textContent = `Τμήμα ${smartParsedData.section}`;

    renderSmartSectionsUI();
    renderSmartHoursList();
};

window.loadSmartScheduleSample = () => {
    const sample = `1ο Πρότυπο Γυμνάσιο Μυτιλήνης
kmichalakis@gmail.com
Προς 1progymmyti@gmail.com
6:05 μ.μ.
Αλλαγή προγράμματος Α4 - Πέμπτη 29 Οκτωβρίου 2026

Προσωρινή αλλαγή προγράμματος για το τμήμα Α4 την Πέμπτη 29 Οκτωβρίου 2026.
- Την 5η ώρα θα γίνει το μάθημα ΑΝΑΠΛΗΡΩΣΗ από ΑΝΑΓΝΩΣΤΟΠΟΥΛΟΥ ΜΑΡΘΑ.
- Την 7η ώρα δεν θα γίνει μάθημα.
Το πλήρες πρόγραμμα είναι διαθέσιμο στην πλατφόρμα.`;
    const emailTxt = document.getElementById('smartEmailText');
    if (emailTxt) {
        emailTxt.value = sample;
    }
    window.handleSmartEmailInput();
    if (typeof showToast === 'function') {
        showToast("Έξυπνη Επικόλληση", "Φορτώθηκε 1 τμήμα (Α4) • Διάρκεια: 15 δευτ.", "info");
    }
};

window.loadSmartScheduleMultiSample = () => {
    const multiSample = `Αλλαγές προγράμματος - Πέμπτη 29 Οκτωβρίου 2026

Τμήμα Α4:
- Την 5η ώρα θα γίνει το μάθημα ΑΝΑΠΛΗΡΩΣΗ από ΑΝΑΓΝΩΣΤΟΠΟΥΛΟΥ ΜΑΡΘΑ.
- Την 7η ώρα δεν θα γίνει μάθημα.

Τμήμα Β2:
- Την 3η ώρα δεν θα γίνει μάθημα.
- Την 6η ώρα ΑΝΑΠΛΗΡΩΣΗ Μαθηματικά από ΠΑΠΑΔΟΠΟΥΛΟ.

Τμήμα Γ1:
- Την 2η ώρα αλλαγή αίθουσας στο Εργαστήριο Πληροφορικής.`;

    const emailTxt = document.getElementById('smartEmailText');
    if (emailTxt) {
        emailTxt.value = multiSample;
    }
    window.handleSmartEmailInput();
    if (typeof showToast === 'function') {
        showToast("Έξυπνη Επικόλληση", "Φορτώθηκαν 3 τμήματα (Α4, Β2, Γ1) • 7 δευτ. / κάρτα (σύνολο 20δ.)", "info");
    }
};

window.handleSmartDateChange = () => {
    const dateInput = document.getElementById('smartParsedDate');
    if (dateInput && dateInput.value) {
        const val = dateInput.value;
        const parts = val.split('-');
        const dateFormatted = `${parts[2]}/${parts[1]}/${parts[0]}`;
        const dt = new Date(val + 'T12:00:00');
        const days = ['Κυριακή', 'Δευτέρα', 'Τρίτη', 'Τετάρτη', 'Πέμπτη', 'Παρασκευή', 'Σάββατο'];
        const dayName = days[dt.getDay()];
        const dateText = document.getElementById('smartParsedDateText');
        if (dateText) dateText.textContent = `${dayName} ${dateFormatted}`;

        // Sync date across all sections
        smartParsedSections.forEach(s => {
            s.dateIso = val;
            s.dateFormatted = dateFormatted;
            s.dayName = dayName;
        });
        smartParsedData.dateIso = val;
        smartParsedData.dateFormatted = dateFormatted;
        smartParsedData.dayName = dayName;
    }
};

window.handleSmartSectionChange = () => {
    const secInput = document.getElementById('smartParsedSection');
    if (secInput) {
        const val = secInput.value.trim().toUpperCase();
        smartParsedData.section = val;
        if (smartParsedSections[smartCurrentSectionIdx]) {
            smartParsedSections[smartCurrentSectionIdx].section = val;
        }
        renderSmartSectionsUI();
    }
};

window.previewSmartSchedule = () => {
    const sec = document.getElementById('smartParsedSection')?.value.trim() || smartParsedData.section || 'Α4';
    smartParsedData.section = sec;

    const modal = document.getElementById('previewModal');
    const slide = document.getElementById('previewSlide');
    if (modal && slide) {
        slide.innerHTML = renderScheduleChangeCardHtml(smartParsedData);
        modal.style.display = 'flex';
    }
};

window.publishSmartSchedule = async () => {
    const publishBtn = document.getElementById('smartPublishBtn');

    if (!smartParsedSections || smartParsedSections.length === 0) {
        if (typeof showToast === 'function') showToast("Σφάλμα", "Δεν έχουν ανιχνευθεί τμήματα για δημοσίευση", "error");
        else alert("Δεν έχουν ανιχνευθεί τμήματα");
        return;
    }

    const dtIso = document.getElementById('smartParsedDate')?.value || smartParsedData.dateIso;
    if (!dtIso) {
        if (typeof showToast === 'function') showToast("Σφάλμα", "Δεν έχει οριστεί ημερομηνία", "error");
        else alert("Δεν έχει οριστεί ημερομηνία");
        return;
    }

    const timing = document.getElementById('smartStartTiming')?.value || 'now';
    const nowIso = new Date().toISOString().slice(0, 10);
    let startDate = nowIso;
    let endDate = dtIso;
    let startTime = '';
    let endTime = '';

    if (timing === 'morning_only') {
        startDate = dtIso;
        startTime = '07:30';
        endTime = '14:30';
    } else if (timing === 'today_afternoon') {
        const targetDt = new Date(dtIso + 'T12:00:00');
        targetDt.setDate(targetDt.getDate() - 1);
        startDate = targetDt.toISOString().slice(0, 10);
        startTime = '15:00';
        endTime = '';
    } else {
        // 'now': Start immediately today!
        startDate = nowIso;
        startTime = '';
        endTime = '';
    }

    if (!endDate || endDate < nowIso) {
        endDate = nowIso;
    }

    // Duration rule: 15s if 1 card, or split across 20s for multiple cards
    const userDur = parseInt(document.getElementById('smartDuration')?.value, 10);
    const duration = userDur || (smartParsedSections.length <= 1 ? 15 : Math.max(5, Math.round(20 / smartParsedSections.length)));

    try {
        if (publishBtn) {
            publishBtn.disabled = true;
            publishBtn.textContent = '⏳ Δημοσίευση...';
        }

        const publishedSecs = [];

        // Publish each section as its own dedicated slide
        for (let i = 0; i < smartParsedSections.length; i++) {
            const secData = smartParsedSections[i];
            secData.dateIso = dtIso;
            secData.duration = duration;

            // Calculate auto end time based on the latest lesson hour mentioned
            const hourEndMap = { 1: "08:45", 2: "09:35", 3: "10:30", 4: "11:25", 5: "12:20", 6: "13:10", 7: "13:55" };
            let maxHour = 0;
            (secData.changes || []).forEach(c => {
                const h = parseInt(c.hour, 10);
                if (h && h > maxHour) maxHour = h;
            });
            const autoSectionEndTime = (maxHour > 0 && hourEndMap[maxHour]) ? hourEndMap[maxHour] : (endTime || "13:55");

            const docData = {
                title: `Αλλαγή Προγράμματος - Τμήμα ${secData.section}`,
                type: 'alert',
                mediaType: 'schedule_change',
                content: '',
                scheduleData: secData,
                startDate: startDate || dtIso,
                endDate: dtIso || endDate,
                startTime: (timing === 'now') ? '' : (startTime || '07:45'),
                endTime: autoSectionEndTime,
                duration: duration,
                layout: 'fullscreen',
                isScheduleChange: true,
                order: i,
                createdAt: new Date().toISOString()
            };

            // If a card already exists for the same section & date, merge all changes into ONE card
            const normSec = (s) => {
                let v = (s || '').replace(/[\s\-_\'\.]/g, '').toUpperCase();
                if (v.startsWith('A')) v = 'Α' + v.slice(1);
                else if (v.startsWith('B')) v = 'Β' + v.slice(1);
                else if (v.startsWith('C')) v = 'Γ' + v.slice(1);
                return v;
            };
            const existingCard = (allAnnouncements || []).find(a =>
                isScheduleChangeSlide(a) &&
                !a.isPaused &&
                normSec((a.scheduleData && a.scheduleData.section) || '') === normSec(secData.section) &&
                (((a.scheduleData && a.scheduleData.dateIso) || a.endDate || '').slice(0, 10) === dtIso)
            );

            if (existingCard) {
                const byHour = new Map();
                ((existingCard.scheduleData && existingCard.scheduleData.changes) || []).forEach(c => byHour.set(parseInt(c.hour, 10), c));
                (secData.changes || []).forEach(c => byHour.set(parseInt(c.hour, 10), c)); // new changes override same hour
                const mergedChanges = Array.from(byHour.values()).sort((a, b) => (parseInt(a.hour, 10) || 0) - (parseInt(b.hour, 10) || 0));
                const mergedMax = Math.max(...mergedChanges.map(c => parseInt(c.hour, 10) || 0));
                await updateDoc(doc(db, ANNOUNCEMENTS_COL, existingCard.id), {
                    scheduleData: { ...(existingCard.scheduleData || {}), ...secData, changes: mergedChanges },
                    endTime: hourEndMap[mergedMax] || autoSectionEndTime,
                    isPaused: false
                });
            } else {
                await addDoc(collection(db, ANNOUNCEMENTS_COL), docData);
            }
            publishedSecs.push(secData.section);
        }

        const msg = publishedSecs.length === 1 
            ? `Η αλλαγή προγράμματος για το τμήμα ${publishedSecs[0]} δημοσιεύτηκε (15 δευτ.)!`
            : `Δημοσιεύτηκαν ${publishedSecs.length} τμήματα (${publishedSecs.join(', ')}) με διάρκεια ${duration}δ. ανά κάρτα!`;

        if (typeof showToast === 'function') {
            showToast("Επιτυχία!", msg, "success");
        } else {
            alert(msg);
        }
        window.closeSmartScheduleModal();

        // Clear fields
        const emailTxt = document.getElementById('smartEmailText');
        if (emailTxt) emailTxt.value = '';
        smartParsedSections = [];
        smartCurrentSectionIdx = 0;
        smartParsedData = { section: '', dateIso: '', dateFormatted: '', dayName: '', changes: [] };
        renderSmartSectionsUI();
        renderSmartHoursList();

    } catch (err) {
        console.error("Smart schedule publish error:", err);
        if (typeof showToast === 'function') {
            showToast("Σφάλμα", "Αποτυχία δημοσίευσης: " + err.message, "error");
        } else {
            alert("Αποτυχία δημοσίευσης: " + err.message);
        }
    } finally {
        if (publishBtn) {
            publishBtn.disabled = false;
            renderSmartSectionsUI();
        }
    }
};

// Wire up events in admin safely
function initSmartSchedule() {
    const openBtn = document.getElementById('openSmartScheduleBtn');
    if (openBtn) openBtn.onclick = window.openSmartScheduleModal;

    const emailTxt = document.getElementById('smartEmailText');
    if (emailTxt) {
        emailTxt.oninput = window.handleSmartEmailInput;
        emailTxt.onpaste = () => setTimeout(window.handleSmartEmailInput, 50);
    }

    const exampleBtn = document.getElementById('smartPasteExampleBtn');
    if (exampleBtn) exampleBtn.onclick = window.loadSmartScheduleSample;

    const multiExampleBtn = document.getElementById('smartPasteMultiExampleBtn');
    if (multiExampleBtn) multiExampleBtn.onclick = window.loadSmartScheduleMultiSample;

    const dateInput = document.getElementById('smartParsedDate');
    if (dateInput) dateInput.onchange = window.handleSmartDateChange;

    const secInput = document.getElementById('smartParsedSection');
    if (secInput) secInput.oninput = window.handleSmartSectionChange;

    const previewBtn = document.getElementById('smartPreviewBtn');
    if (previewBtn) previewBtn.onclick = window.previewSmartSchedule;

    const publishBtn = document.getElementById('smartPublishBtn');
    if (publishBtn) publishBtn.onclick = window.publishSmartSchedule;
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSmartSchedule);
} else {
    initSmartSchedule();
}

// Periodic cleanup & real-time refresh check every 30 seconds
setInterval(() => {
    if (allAnnouncements && allAnnouncements.length > 0) {
        cleanupExpiredAnnouncements(allAnnouncements);
        renderList(allAnnouncements);
    }
}, 30000);


