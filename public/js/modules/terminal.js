
import { postJson, fetchJson } from './api.js';
import { showToast, triggerHaptic } from './ui.js';
import { state } from './state.js';
import { getDisplayName } from './render_utils.js';

// Номінали банкнот України (тільки банкноти, починаючи з 2000 грн)
const DENOMINATIONS = [2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1];

let terminalState = {
    store: null,
    terminalData: null,
    activeTab: 'cash', // 'cash' | 'encashment'
    denominationsCount: {},
    expectedAmounts: [{ id: 1, label: 'X-звіт за сьогодні', amount: 0 }],
    nextExpectedId: 2,
    pollingInterval: null,
    alarmInterval: null,
    clockInterval: null,
    checklistState: {},
    checklistsProgress: { morning: {}, evening: {} },
    checklistManualTab: null, // null (авто за часом) | 'morning' | 'evening'
    checklistForceExpanded: { morning: false, evening: false },
    isContactsExpanded: false,
    latestCashToday: null,
    latestStockToday: null,
    previousStockCount: null,
    isPrevStockExpanded: true,
    alarmStatus: null,
    soundEnabled: localStorage.getItem('shifter_terminal_sound') !== 'off',
    prevAlarmIsAlert: null,
    acknowledgedAlarmKey: null,
    isMandatoryReopen: false,
    lastReopenNagTime: 0,
    titleBlinkInterval: null,
    knownTaskIds: new Set(),
    tasksInitialized: false,
    closingSoundPlayedDate: null
};

// Системні спливаючі сповіщення браузера / ОС (Web Notification API) та індикація вкладки
let activeDesktopAlarmNotif = null;
let activeDesktopReopenNotif = null;

function requestTerminalNotificationPermission() {
    try {
        if ('Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission().catch(() => { });
        }
    } catch (e) { }
}

function showDesktopAlarmNotification(data) {
    try {
        if (!('Notification' in window)) return;
        if (Notification.permission === 'default') {
            Notification.requestPermission().then(p => {
                if (p === 'granted') showDesktopAlarmNotification(data);
            }).catch(() => { });
            return;
        }
        if (Notification.permission !== 'granted') return;

        if (activeDesktopReopenNotif) {
            try { activeDesktopReopenNotif.close(); } catch (e) { }
            activeDesktopReopenNotif = null;
        }
        if (activeDesktopAlarmNotif) {
            try { activeDesktopAlarmNotif.close(); } catch (e) { }
        }

        const storeName = terminalState.store?.name || 'Магазин';
        const isRed = data?.alertLevel === 'red';
        const levelText = isRed ? '🔴 Ракетна небезпека' : '🟡 Загроза БПЛА';

        activeDesktopAlarmNotif = new Notification(`🚨 ПОВІТРЯНА ТРИВОГА! (${storeName})`, {
            body: `${levelText}. Призупиніть роботу точки та пройдіть в укриття!`,
            icon: '/icons/icon-192x192.png',
            tag: 'shifter-terminal-alarm',
            requireInteraction: true,
            renotify: true
        });

        activeDesktopAlarmNotif.onclick = () => {
            try { window.focus(); } catch (e) { }
        };
    } catch (e) {
        console.warn("showDesktopAlarmNotification error:", e);
    }
}

function showDesktopReopenNotification(data) {
    try {
        if (!('Notification' in window)) return;
        if (Notification.permission === 'default') {
            Notification.requestPermission().then(p => {
                if (p === 'granted') showDesktopReopenNotification(data);
            }).catch(() => { });
            return;
        }
        if (Notification.permission !== 'granted') return;

        if (activeDesktopAlarmNotif) {
            try { activeDesktopAlarmNotif.close(); } catch (e) { }
            activeDesktopAlarmNotif = null;
        }
        if (activeDesktopReopenNotif) {
            try { activeDesktopReopenNotif.close(); } catch (e) { }
        }

        const storeName = terminalState.store?.name || 'Магазин';
        const alertMins = data?.lastEvent?.alertDurationMinutes || 0;

        activeDesktopReopenNotif = new Notification(`🟢 ВІДБІЙ ТРИВОГИ! Натисніть «Відкрились»`, {
            body: `ТТ ${storeName}: тривога тривала ${alertMins} хв. Оберіть себе у списку та підтвердіть відкриття магазину!`,
            icon: '/icons/icon-192x192.png',
            tag: 'shifter-terminal-reopen',
            requireInteraction: true,
            renotify: true
        });

        activeDesktopReopenNotif.onclick = () => {
            try {
                window.focus();
                window.openReopenStoreModal(true);
            } catch (e) { }
        };
    } catch (e) {
        console.warn("showDesktopReopenNotification error:", e);
    }
}

function closeDesktopNotifications() {
    try {
        if (activeDesktopAlarmNotif) {
            activeDesktopAlarmNotif.close();
            activeDesktopAlarmNotif = null;
        }
        if (activeDesktopReopenNotif) {
            activeDesktopReopenNotif.close();
            activeDesktopReopenNotif = null;
        }
    } catch (e) { }
}

function updateTerminalTabTitleAlert(mode = 'normal') {
    if (terminalState.titleBlinkInterval) {
        clearInterval(terminalState.titleBlinkInterval);
        terminalState.titleBlinkInterval = null;
    }

    if (mode === 'normal') {
        document.title = 'Shifter';
        return;
    }

    let step = false;
    const textA = mode === 'alarm' ? '🚨 ПОВІТРЯНА ТРИВОГА!' : '⚠️ НАТИСНІТЬ «ВІДКРИЛИСЬ»!';
    const textB = mode === 'alarm' ? '⚠️ В УКРИТТЯ! | Shifter' : '🟢 ВІДБІЙ ТРИВОГИ! | Shifter';

    document.title = textA;
    terminalState.titleBlinkInterval = setInterval(() => {
        step = !step;
        document.title = step ? textB : textA;
    }, 1200);
}

// Синтезатор звукових сповіщень терміналу (Web Audio API, без зовнішніх mp3)
let termAudioCtx = null;
function playTerminalSound(type = 'notification') {
    if (!terminalState.soundEnabled) return;
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        if (!termAudioCtx) termAudioCtx = new AudioCtx();
        if (termAudioCtx.state === 'suspended') {
            termAudioCtx.resume().catch(() => { });
        }

        const now = termAudioCtx.currentTime;

        const playTone = (freq, startTime, duration, wave = 'sine', maxGain = 0.18) => {
            const osc = termAudioCtx.createOscillator();
            const gain = termAudioCtx.createGain();
            osc.type = wave;
            osc.frequency.setValueAtTime(freq, startTime);
            gain.gain.setValueAtTime(0.001, startTime);
            gain.gain.exponentialRampToValueAtTime(maxGain, startTime + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
            osc.connect(gain);
            gain.connect(termAudioCtx.destination);
            osc.start(startTime);
            osc.stop(startTime + duration + 0.02);
        };

        if (type === 'alarm_start') {
            // Тривожний сигнал (3 пульси сирени)
            playTone(880, now, 0.22, 'sawtooth', 0.22);
            playTone(660, now + 0.25, 0.22, 'sawtooth', 0.22);
            playTone(880, now + 0.50, 0.22, 'sawtooth', 0.22);
            playTone(660, now + 0.75, 0.28, 'sawtooth', 0.22);
        } else if (type === 'alarm_end') {
            // Приємний мажорний акорд відбою (C5 -> E5 -> G5)
            playTone(523.25, now, 0.18, 'triangle', 0.2);
            playTone(659.25, now + 0.16, 0.18, 'triangle', 0.2);
            playTone(783.99, now + 0.32, 0.35, 'triangle', 0.22);
        } else if (type === 'test') {
            playTone(659.25, now, 0.12, 'sine', 0.15);
            playTone(880, now + 0.12, 0.18, 'sine', 0.15);
        } else {
            // 'notification' — нова задача або нагадування перед закриттям
            playTone(587.33, now, 0.15, 'sine', 0.18);
            playTone(880.0, now + 0.16, 0.25, 'sine', 0.2);
        }
    } catch (e) {
        console.warn("Audio alert error:", e);
    }
}

function renderSoundToggleBtn() {
    const btn = document.getElementById('termSoundToggleBtn');
    if (!btn) return;
    if (terminalState.soundEnabled) {
        btn.className = "w-8 h-8 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 text-xs font-bold hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors border border-emerald-200/70 dark:border-emerald-800/50 flex items-center justify-center shadow-2xs";
        btn.innerHTML = `<span id="termSoundIcon">🔔</span>`;
        btn.title = "Звукові сповіщення увімкнено (тривоги, відбій, задачі)";
    } else {
        btn.className = "w-8 h-8 rounded-xl bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 text-xs font-bold hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors flex items-center justify-center shadow-2xs";
        btn.innerHTML = `<span id="termSoundIcon">🔕</span>`;
        btn.title = "Звукові сповіщення вимкнено";
    }
}

window.toggleTerminalSound = function () {
    triggerHaptic();
    requestTerminalNotificationPermission();
    terminalState.soundEnabled = !terminalState.soundEnabled;
    localStorage.setItem('shifter_terminal_sound', terminalState.soundEnabled ? 'on' : 'off');
    renderSoundToggleBtn();
    if (terminalState.soundEnabled) {
        playTerminalSound('test');
        showToast("Звукові сповіщення увімкнено 🔔", "success");
    } else {
        showToast("Звукові сповіщення вимкнено 🔕", "info");
    }
};

// Міжвкладкова / міжтермінальна синхронізація в межах браузера
let terminalSyncChannel = null;
try {
    if ('BroadcastChannel' in window) {
        terminalSyncChannel = new BroadcastChannel('shifter_terminal_sync');
        terminalSyncChannel.onmessage = (event) => {
            const data = event.data;
            if (!data || data.storeId !== terminalState.store?._id) return;

            if (data.type === 'checklist_update') {
                if (!terminalState.checklistsProgress) terminalState.checklistsProgress = {};
                terminalState.checklistsProgress[data.checklistType] = data.items;
                renderChecklists(terminalState.store);
            } else if (data.type === 'stock_update') {
                terminalState.latestStockToday = data.stock;
                renderStockTodayStatus(data.stock);
            } else if (data.type === 'cash_update') {
                terminalState.latestCashToday = data.cash;
                renderCashTodayStatus(data.cash);
            } else if (data.type === 'handover_note_update') {
                if (terminalState.store) {
                    terminalState.store.shiftHandoverNote = data.note;
                    if (Array.isArray(data.history)) {
                        terminalState.store.shiftHandoverHistory = data.history;
                    }
                }
                renderShiftHandoverNote(data.note);
            } else if (data.type === 'quick_links_update') {
                if (terminalState.store) {
                    terminalState.store.quickLinks = data.quickLinks;
                }
                renderQuickLinks(data.quickLinks);
            }
        };
    }
} catch (e) {
    console.warn("BroadcastChannel error:", e);
}

// 1. Ініціалізація або перевірка терміналу
export async function initTerminal() {
    startLiveClock();
    renderSoundToggleBtn();
    requestTerminalNotificationPermission();
    document.addEventListener('click', requestTerminalNotificationPermission, { once: true });

    // Перевіряємо локальне збереження точки
    const savedStoreId = localStorage.getItem('shifter_terminal_storeId');
    const savedStoreCode = localStorage.getItem('shifter_terminal_storeCode');

    // Також перевіряємо, чи ми авторизовані як звичайний користувач із магазином
    const userStoreId = state.currentUser?.storeId?._id || state.currentUser?.storeId;

    const targetStoreId = savedStoreId || userStoreId;

    if (!targetStoreId && !savedStoreCode) {
        showTerminalLoginModal();
        return;
    }

    const isSilent = Boolean(terminalState.store && (terminalState.store._id === targetStoreId || terminalState.store.code === savedStoreCode));
    await loadTerminalData(targetStoreId, savedStoreCode, isSilent);

    // Запускаємо фонове автооновлення кожні 20 секунд для міжтермінальної синхронізації
    if (terminalState.pollingInterval) clearInterval(terminalState.pollingInterval);
    terminalState.pollingInterval = setInterval(() => {
        if (terminalState.store?._id) {
            loadTerminalData(terminalState.store._id, null, true);
        }
    }, 20000);

    // Запускаємо моніторинг тривог кожні 15 секунд
    if (terminalState.alarmInterval) clearInterval(terminalState.alarmInterval);
    terminalState.alarmInterval = setInterval(() => {
        if (terminalState.store?._id) {
            loadAlarmStatus(terminalState.store._id);
        }
    }, 15000);
}

// 2. Живий годинник
function startLiveClock() {
    if (terminalState.clockInterval) clearInterval(terminalState.clockInterval);
    let lastMinute = -1;
    const update = () => {
        const now = new Date();
        const el = document.getElementById('termLiveClock');
        if (el) {
            el.innerText = now.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Europe/Kiev' });
        }
        const currentMinute = now.getMinutes();
        if (lastMinute !== currentMinute) {
            lastMinute = currentMinute;
            if (terminalState.todayShifts && terminalState.todayShifts.length > 0) {
                renderActiveShifts(terminalState.todayShifts, terminalState.employees);
            }
            checkClosingReminders();
        }
    };
    update();
    terminalState.clockInterval = setInterval(update, 1000);
}

let isTerminalLoading = false;

// 3. Завантаження даних терміналу
export async function loadTerminalData(storeId, storeCode, isSilent = false) {
    if (isTerminalLoading) return;
    isTerminalLoading = true;
    try {
        let url = `/api/terminal/data`;
        if (storeId) url += `?storeId=${storeId}`;
        else if (storeCode) url += `?code=${storeCode}`;

        const res = await fetchJson(url);
        if (res && res.success) {
            const isInitialConnection = !terminalState.store || terminalState.store._id !== res.store._id;
            if (isInitialConnection) {
                terminalState.tasksInitialized = false;
                terminalState.knownTaskIds = new Set();
                terminalState.prevAlarmIsAlert = null;
                terminalState.checklistManualTab = null;
            }

            terminalState.store = res.store;
            terminalState.terminalData = res;
            terminalState.todayShifts = res.todayShifts || [];
            terminalState.employees = res.employees || [];
            terminalState.checklistsProgress = res.checklistsProgress || { morning: {}, evening: {} };
            terminalState.latestCashToday = res.latestCashToday || null;
            terminalState.lastCashCount = res.lastCashCount || res.latestCashToday || null;
            terminalState.latestStockToday = res.latestStockToday || null;
            terminalState.previousStockCount = res.previousStockCount || null;

            localStorage.setItem('shifter_terminal_storeId', res.store._id);
            localStorage.setItem('shifter_terminal_storeCode', res.store.code);

            // Перевірка на появу нових задач для звукового сповіщення
            const incomingTasks = res.tasks || [];
            if (!terminalState.tasksInitialized) {
                incomingTasks.forEach(t => terminalState.knownTaskIds.add(String(t._id)));
                terminalState.tasksInitialized = true;
            } else {
                const newActiveTasks = incomingTasks.filter(t => !terminalState.knownTaskIds.has(String(t._id)) && t.status !== 'completed' && !t.done);
                incomingTasks.forEach(t => terminalState.knownTaskIds.add(String(t._id)));
                if (newActiveTasks.length > 0) {
                    playTerminalSound('notification');
                    const newTaskTitle = newActiveTasks[0].title || newActiveTasks[0].text || 'Перевірте список задач';
                    showToast(`📌 Нова задача: ${newTaskTitle}`, 'info');
                }
            }

            renderHeader(res.store);
            renderTerminalBirthdays(res.employees, res.todayStr);
            renderActiveShifts(res.todayShifts, res.employees);
            renderTomorrowOpener(res.tomorrowOpener);
            renderShiftHandoverNote(res.store.shiftHandoverNote);
            renderQuickLinks(res.store.quickLinks);
            renderEmergencyContacts(res.store.emergencyContacts);
            renderTasks(res.tasks);
            renderChecklists(res.store);
            renderStockTodayStatus(res.latestStockToday);
            renderPreviousStockCount(terminalState.previousStockCount);
            renderCashTodayStatus(terminalState.lastCashCount);
            loadAlarmStatus(res.store._id);
            populateAuthorSelects(res.employees);

            if (!document.getElementById('termDenominationsRows')?.dataset.initialized) {
                initCashCalculator();
            } else if (isInitialConnection) {
                loadCashDraft();
            }

            checkClosingReminders();

            hideTerminalLoginModal();
            if (!isSilent && isInitialConnection) showToast(`Термінал: ${res.store.name} підключено`, 'success');
        } else {
            showTerminalLoginModal();
        }
    } catch (e) {
        console.error("loadTerminalData error:", e);
        if (!isSilent) showTerminalLoginModal();
    } finally {
        isTerminalLoading = false;
    }
}

// 4. Відображення шапки
function renderHeader(store) {
    if (!store) return;
    const nameEl = document.getElementById('termStoreName');
    const codeEl = document.getElementById('termStoreCode');
    const hoursEl = document.getElementById('termStoreHours');
    const annBox = document.getElementById('termAnnouncementBox');
    const annBoxMob = document.getElementById('termAnnouncementBoxMob');
    const annText = document.getElementById('termAnnouncementText');
    const annTextMob = document.getElementById('termAnnouncementTextMob');

    if (nameEl) nameEl.innerText = store.name || 'Магазин';
    if (codeEl) codeEl.innerText = store.code || '';
    if (hoursEl) hoursEl.innerText = `${store.openTime || '10:00'} - ${store.closeTime || '22:00'}`;

    if (store.dailyAnnouncement && store.dailyAnnouncement.trim()) {
        if (annText) annText.innerText = store.dailyAnnouncement;
        if (annTextMob) annTextMob.innerText = store.dailyAnnouncement;
        annBox?.classList.add('md:block');
        annBoxMob?.classList.remove('hidden');
    } else {
        annBox?.classList.add('hidden');
        annBox?.classList.remove('md:block');
        annBoxMob?.classList.add('hidden');
    }
}

// 4.1 Святковий банер Дня народження в терміналі
function renderTerminalBirthdays(employees, todayStr) {
    const bannerEl = document.getElementById('termBirthdayBanner');
    if (!bannerEl) return;

    const list = (employees || []).filter(e => e && e.status !== 'blocked' && !e.isGuest && e.birthDate);
    if (list.length === 0) {
        bannerEl.classList.add('hidden');
        bannerEl.innerHTML = '';
        return;
    }

    const baseDateStr = todayStr || new Date().toISOString().split('T')[0];
    const [ty, tm, td] = baseDateStr.split('-').map(Number);
    const todayMmDd = `${String(tm).padStart(2, '0')}-${String(td).padStart(2, '0')}`;

    const todayBirthdays = [];
    const upcomingBirthdays = [];

    list.forEach(emp => {
        const bStr = String(emp.birthDate || '').trim();
        const match = bStr.match(/(\d{2})-(\d{2})$/);
        if (!match) return;
        const [, bm, bd] = match;
        const mmDd = `${bm}-${bd}`;
        const displayName = emp.fullName || emp.name;

        if (mmDd === todayMmDd) {
            todayBirthdays.push(displayName);
        } else {
            const todayDate = new Date(ty, tm - 1, td);
            let nextBday = new Date(ty, Number(bm) - 1, Number(bd));
            if (nextBday < todayDate) {
                nextBday = new Date(ty + 1, Number(bm) - 1, Number(bd));
            }
            const diffDays = Math.round((nextBday - todayDate) / (1000 * 60 * 60 * 24));
            if (diffDays >= 1 && diffDays <= 3) {
                upcomingBirthdays.push({ name: displayName, dateStr: `${bd}.${bm}`, diffDays });
            }
        }
    });

    if (todayBirthdays.length > 0) {
        bannerEl.innerHTML = `
            <div class="rounded-2xl px-4 py-2.5 bg-gradient-to-r from-pink-500/15 via-amber-500/15 to-purple-500/15 dark:from-pink-500/20 dark:via-amber-500/15 dark:to-purple-500/20 border border-pink-300/80 dark:border-pink-800/70 flex flex-wrap items-center justify-between gap-2 shadow-sm">
                <div class="flex items-center gap-2.5 text-xs sm:text-sm font-extrabold text-pink-950 dark:text-pink-100">
                    <span class="text-xl animate-bounce">🎂</span>
                    <span>Сьогодні День народження святкує: <b class="underline decoration-pink-400">${todayBirthdays.join(', ')}</b>! Вітаємо! 🥳🎉</span>
                </div>
                <span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-pink-500 text-white shadow-2xs">🎈 Свято в команді</span>
            </div>
        `;
        bannerEl.classList.remove('hidden');
    } else if (upcomingBirthdays.length > 0) {
        upcomingBirthdays.sort((a, b) => a.diffDays - b.diffDays);
        const itemsText = upcomingBirthdays
            .map(u => `<b>${u.name}</b> (${u.dateStr} — ${u.diffDays === 1 ? 'завтра' : `через ${u.diffDays} дн.`})`)
            .join(', ');
        bannerEl.innerHTML = `
            <div class="rounded-xl px-3.5 py-1.5 bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200/70 dark:border-purple-800/50 flex items-center gap-2 text-xs text-purple-900 dark:text-purple-200">
                <span>🎁</span>
                <span>Скоро День народження у команді: ${itemsText}</span>
            </div>
        `;
        bannerEl.classList.remove('hidden');
    } else {
        bannerEl.classList.add('hidden');
        bannerEl.innerHTML = '';
    }
}

// Розрахунок статусу зміни на поточний момент (Europe/Kiev)
function getShiftStatus(startStr, endStr) {
    if (!startStr || !endStr || !startStr.includes(':') || !endStr.includes(':')) {
        return {
            status: 'current',
            order: 1,
            progressPct: 50,
            label: `до ${endStr || '--:--'}`,
            statusText: 'На зміні',
            dotClass: 'bg-green-500 animate-pulse shadow-sm shadow-green-500/50',
            badgeClass: 'bg-green-50 dark:bg-green-900/30 text-green-600 dark:text-green-400 font-bold',
            cardClass: 'bg-white dark:bg-[#1C1C1E] border-gray-200/80 dark:border-gray-800 shadow-2xs'
        };
    }

    const kievTimeStr = new Date().toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kiev', hour: '2-digit', minute: '2-digit', hour12: false });
    const [nowH, nowM] = kievTimeStr.split(':').map(Number);
    const nowMinutes = nowH * 60 + nowM;

    const [sH, sM] = startStr.split(':').map(Number);
    const [eH, eM] = endStr.split(':').map(Number);
    const startMinutes = sH * 60 + sM;
    const endMinutes = eH * 60 + eM;

    // Звичайна денна зміна
    if (endMinutes > startMinutes) {
        if (nowMinutes >= startMinutes && nowMinutes < endMinutes) {
            const totalDur = Math.max(1, endMinutes - startMinutes);
            const elapsed = Math.max(0, nowMinutes - startMinutes);
            const progressPct = Math.min(100, Math.max(4, Math.round((elapsed / totalDur) * 100)));
            return {
                status: 'current',
                order: 1,
                progressPct,
                label: `до ${endStr}`,
                statusText: 'Зараз на зміні',
                dotClass: 'bg-green-500 animate-pulse shadow-sm shadow-green-500/50',
                badgeClass: 'bg-green-50 dark:bg-green-900/30 text-green-600 dark:text-green-400 font-bold',
                cardClass: 'bg-white dark:bg-[#1C1C1E] border-gray-200/80 dark:border-gray-800 shadow-2xs'
            };
        } else if (nowMinutes < startMinutes) {
            return {
                status: 'upcoming',
                order: 2,
                progressPct: 0,
                label: `початок о ${startStr}`,
                statusText: 'Очікується',
                dotClass: 'bg-amber-400 shadow-sm shadow-amber-400/40',
                badgeClass: 'bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 font-bold',
                cardClass: 'bg-amber-50/20 dark:bg-amber-950/10 border-amber-200/40 dark:border-amber-800/30'
            };
        } else {
            return {
                status: 'ended',
                order: 3,
                progressPct: 100,
                label: `завершено о ${endStr}`,
                statusText: 'Зміна завершена',
                dotClass: 'bg-gray-400 dark:bg-gray-600',
                badgeClass: 'bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 font-medium',
                cardClass: 'opacity-55 hover:opacity-90 transition-opacity bg-gray-50/60 dark:bg-[#2C2C2E]/40 border-dashed border-gray-200 dark:border-gray-800'
            };
        }
    } else {
        // Нічна зміна
        const isCurrent = nowMinutes >= startMinutes || nowMinutes < endMinutes;
        if (isCurrent) {
            const totalDur = Math.max(1, (1440 - startMinutes) + endMinutes);
            const elapsed = nowMinutes >= startMinutes ? (nowMinutes - startMinutes) : ((1440 - startMinutes) + nowMinutes);
            const progressPct = Math.min(100, Math.max(4, Math.round((elapsed / totalDur) * 100)));
            return {
                status: 'current',
                order: 1,
                progressPct,
                label: `до ${endStr}`,
                statusText: 'Зараз на зміні',
                dotClass: 'bg-green-500 animate-pulse shadow-sm shadow-green-500/50',
                badgeClass: 'bg-green-50 dark:bg-green-900/30 text-green-600 dark:text-green-400 font-bold',
                cardClass: 'bg-white dark:bg-[#1C1C1E] border-gray-200/80 dark:border-gray-800 shadow-2xs'
            };
        } else {
            return {
                status: 'ended',
                order: 3,
                progressPct: 100,
                label: `завершено о ${endStr}`,
                statusText: 'Зміна завершена',
                dotClass: 'bg-gray-400 dark:bg-gray-600',
                badgeClass: 'bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 font-medium',
                cardClass: 'opacity-55 hover:opacity-90 transition-opacity bg-gray-50/60 dark:bg-[#2C2C2E]/40 border-dashed border-gray-200 dark:border-gray-800'
            };
        }
    }
}

// 5. Відображення співробітників на зміні (Зараз на зміні)
function renderActiveShifts(todayShifts, employees) {
    const listEl = document.getElementById('termActiveShiftsList');
    const badgeEl = document.getElementById('termActiveCountBadge');
    if (!listEl) return;

    if (!todayShifts || todayShifts.length === 0) {
        listEl.innerHTML = `<div class="p-3 text-center text-xs text-gray-400 bg-gray-50 dark:bg-[#2C2C2E] rounded-xl">Немає запланованих змін на сьогодні</div>`;
        if (badgeEl) {
            badgeEl.innerText = '0 на зміні';
            badgeEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400";
        }
        return;
    }

    const getInitials = (name) => {
        const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
        if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
        return String(name || 'С').slice(0, 2).toUpperCase();
    };

    const escapeAttr = (str) => String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    // Визначаємо статус для кожного співробітника
    const items = todayShifts.map(s => {
        const emp = employees ? employees.find(e => e.name === s.name) : null;
        const displayName = emp ? (emp.fullName || emp.name) : s.name;
        const initials = getInitials(displayName);
        const validPos = emp?.position && emp.position !== 'None' && emp.position !== 'null' ? emp.position : '';
        const pos = validPos ? `<span class="text-[9px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-500 font-bold ml-1 shrink-0">${validPos}</span>` : '';
        const badges = getEmployeeBadgesList(emp);
        const info = getShiftStatus(s.start, s.end);
        return { shift: s, emp, displayName, initials, pos, badges, info };
    });

    // Сортування:
    // 1) Працюють зараз (🟢)
    // 2) Почнуть пізніше сьогодні (🟡)
    // 3) Зміна закінчилась (⚪)
    items.sort((a, b) => a.info.order - b.info.order || a.shift.start.localeCompare(b.shift.start));

    const activeCount = items.filter(x => x.info.status === 'current').length;

    if (badgeEl) {
        if (activeCount > 0) {
            badgeEl.innerText = `${activeCount} на зміні`;
            badgeEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300";
        } else {
            badgeEl.innerText = `0 на зміні (з ${todayShifts.length})`;
            badgeEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400";
        }
    }

    listEl.innerHTML = items.map(x => {
        const isCurrent = x.info.status === 'current';
        const avatarBg = isCurrent
            ? 'bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-2xs'
            : (x.info.status === 'upcoming'
                ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300'
                : 'bg-gray-200 dark:bg-gray-800 text-gray-500 dark:text-gray-400');

        const safeEmpName = String(x.shift.name || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const hasBadges = x.badges && x.badges.length > 0;
        const visibleBadges = hasBadges ? x.badges.slice(0, 4) : [];
        const extraBadgesCount = hasBadges ? Math.max(0, x.badges.length - 4) : 0;
        const badgesTooltip = hasBadges
            ? `Нагороди (${x.badges.length}): ${x.badges.map(b => `${b.emoji} ${b.title}`).join(', ')} — натисніть для перегляду`
            : 'Натисніть, щоб переглянути нагороди співробітника';

        const badgesInlineHtml = hasBadges ? `
            <button type="button"
                onclick="event.stopPropagation(); window.openTermEmployeeBadgesModal('${safeEmpName}')"
                title="${escapeAttr(badgesTooltip)}"
                class="ml-1 px-1.5 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/60 border border-amber-200/80 dark:border-amber-800/60 inline-flex items-center gap-0.5 text-[11px] leading-none shrink-0 cursor-pointer active:scale-95 transition-all shadow-2xs">
                ${visibleBadges.map(b => `<span>${b.emoji}</span>`).join('')}
                ${extraBadgesCount > 0 ? `<span class="text-[9px] font-black text-amber-700 dark:text-amber-300 ml-0.5">+${extraBadgesCount}</span>` : ''}
            </button>
        ` : '';

        return `
        <div onclick="window.openTermEmployeeBadgesModal('${safeEmpName}')"
            title="${escapeAttr(badgesTooltip)}"
            class="relative overflow-hidden p-2 rounded-xl border cursor-pointer hover:border-amber-300 dark:hover:border-amber-800/70 transition-all ${x.info.cardClass}">
            <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 overflow-hidden min-w-0">
                    <div class="relative shrink-0">
                        <div class="w-8 h-8 rounded-xl overflow-hidden flex items-center justify-center text-[10px] font-extrabold ${avatarBg}">
                            ${x.emp?.avatar
                ? `<img src="${escapeAttr(x.emp.avatar)}" alt="" class="w-full h-full object-cover" onerror="this.parentElement.innerText='${escapeAttr(x.initials)}'">`
                : x.initials}
                        </div>
                        <span class="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-white dark:ring-[#1C1C1E] ${x.info.dotClass}"></span>
                    </div>
                    <div class="truncate min-w-0">
                        <div class="text-xs font-bold text-gray-900 dark:text-white flex items-center truncate">
                            <span class="truncate">${x.displayName}</span> ${x.pos} ${badgesInlineHtml}
                        </div>
                        <div class="text-[10px] text-gray-400 font-mono flex items-center gap-1.5">
                            <span>${x.shift.start} - ${x.shift.end}</span>
                            ${isCurrent ? `<span class="text-emerald-600 dark:text-emerald-400 font-bold">• ${x.info.progressPct}%</span>` : ''}
                        </div>
                    </div>
                </div>
                <div class="text-right shrink-0">
                    <span class="text-[10px] font-mono px-2 py-0.5 rounded-md ${x.info.badgeClass}">
                        ${x.info.label}
                    </span>
                </div>
            </div>
            ${isCurrent ? `
            <div class="mt-1.5 w-full h-1 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
                <div class="h-full bg-gradient-to-r from-emerald-400 to-green-500 rounded-full transition-all duration-500" style="width: ${x.info.progressPct}%"></div>
            </div>
            ` : ''}
        </div>
        `;
    }).join('');

    autoSelectSingleAuthor();
}

function getEmployeeBadgesList(emp) {
    if (!emp) return [];
    if (Array.isArray(emp.badges)) return emp.badges;
    if (Array.isArray(emp.customBadges)) {
        return emp.customBadges
            .filter(b => b && (b.emoji || b.name))
            .map(b => ({
                emoji: b.emoji || '🏅',
                title: b.name || 'Нагорода',
                description: b.description || '',
                category: 'custom',
                subtitle: b.description || 'Персональна відзнака керівника',
                issuedAt: b.issuedAt || null
            }));
    }
    return [];
}

window.openTermEmployeeBadgesModal = function (empName) {
    triggerHaptic();
    const modal = document.getElementById('termEmployeeBadgesModal');
    if (!modal) return;

    const employees = terminalState.employees || [];
    const todayShifts = terminalState.todayShifts || [];
    const emp = employees.find(e => e.name === empName) || null;
    const shift = todayShifts.find(s => s.name === empName) || null;

    const displayName = emp ? (emp.fullName || emp.name) : (empName || 'Співробітник');
    const parts = String(displayName).trim().split(/\s+/).filter(Boolean);
    const initials = parts.length >= 2
        ? (parts[0][0] + parts[1][0]).toUpperCase()
        : String(displayName || 'С').slice(0, 2).toUpperCase();

    const avatarEl = document.getElementById('termEmpBadgeAvatar');
    const nameEl = document.getElementById('termEmpBadgeName');
    const posEl = document.getElementById('termEmpBadgePos');
    const subEl = document.getElementById('termEmpBadgeSub');
    const listEl = document.getElementById('termEmpBadgesList');
    const totalEl = document.getElementById('termEmpBadgesTotalText');

    if (avatarEl) {
        if (emp?.avatar) {
            avatarEl.innerHTML = `<img src="${emp.avatar}" alt="" class="w-full h-full object-cover" onerror="this.parentElement.innerText='${initials}'">`;
        } else {
            avatarEl.innerText = initials;
        }
    }
    if (nameEl) nameEl.innerText = displayName;
    if (posEl) {
        if (emp?.position && emp.position !== 'None' && emp.position !== 'null') {
            posEl.innerText = emp.position;
            posEl.classList.remove('hidden');
        } else {
            posEl.classList.add('hidden');
        }
    }
    if (subEl) {
        if (shift) {
            const info = getShiftStatus(shift.start, shift.end);
            subEl.innerText = `${info.statusText} • ${shift.start} – ${shift.end}`;
        } else {
            subEl.innerText = '🏅 Нагороди та досягнення';
        }
    }

    const badges = getEmployeeBadgesList(emp);
    if (totalEl) {
        totalEl.innerText = `Всього відзнак: ${badges.length}`;
    }

    const escapeHtml = (str) => String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    if (listEl) {
        if (badges.length === 0) {
            listEl.innerHTML = `
                <div class="py-8 px-4 text-center rounded-2xl bg-gray-50 dark:bg-[#242426] border border-dashed border-gray-200 dark:border-gray-800 space-y-1.5">
                    <div class="text-3xl">🏅</div>
                    <div class="text-xs font-extrabold text-gray-700 dark:text-gray-200">Поки немає відкритих бейджів</div>
                    <div class="text-[11px] text-gray-400">Нагороди з'являються автоматично за досягнення або видаються керівником</div>
                </div>
            `;
        } else {
            listEl.innerHTML = badges.map(b => {
                const isCustom = b.category === 'custom';
                const cardClass = isCustom
                    ? 'bg-gradient-to-r from-purple-50/90 via-amber-50/60 to-amber-50/40 dark:from-purple-950/35 dark:via-amber-950/20 dark:to-[#242426] border-purple-200/80 dark:border-purple-800/60'
                    : 'bg-gray-50/90 dark:bg-[#242426] border-gray-200/80 dark:border-gray-800';
                const iconBoxClass = isCustom
                    ? 'bg-white dark:bg-[#1C1C1E] border border-purple-200/70 dark:border-purple-800/60 shadow-sm'
                    : 'bg-white dark:bg-[#1C1C1E] border border-gray-200/70 dark:border-gray-700 shadow-2xs';
                const tagHtml = isCustom
                    ? `<span class="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300">👑 Відзнака</span>`
                    : `<span class="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">⚡ Досягнення</span>`;

                let dateStr = '';
                if (b.issuedAt) {
                    try {
                        dateStr = new Date(b.issuedAt).toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' });
                    } catch (e) { }
                }

                const customDesc = b.description ? String(b.description).trim() : '';
                const issuerLine = b.issuer ? `Відзнака від: ${b.issuer}` : (isCustom ? 'Персональна відзнака керівника' : '');

                return `
                <div class="p-3 rounded-2xl border ${cardClass} flex items-start gap-3">
                    <div class="w-11 h-11 rounded-2xl ${iconBoxClass} flex items-center justify-center text-2xl shrink-0">
                        ${escapeHtml(b.emoji || '🏅')}
                    </div>
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs sm:text-sm font-black text-gray-900 dark:text-white truncate">
                                ${escapeHtml(b.title)}
                            </span>
                            ${tagHtml}
                        </div>
                        ${customDesc ? `
                            <div class="text-xs text-gray-700 dark:text-gray-200 mt-1 leading-snug break-words">
                                ${escapeHtml(customDesc)}
                            </div>
                            <div class="text-[10px] text-gray-400 mt-1 flex items-center justify-between gap-2">
                                <span class="truncate">${escapeHtml(issuerLine)}</span>
                                ${dateStr ? `<span class="font-mono shrink-0">${dateStr}</span>` : ''}
                            </div>
                        ` : `
                            <div class="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5 flex items-center justify-between gap-2">
                                <span class="truncate">${escapeHtml(b.subtitle || issuerLine || 'Автоматичне досягнення')}</span>
                                ${dateStr ? `<span class="text-[10px] font-mono text-gray-400 shrink-0">${dateStr}</span>` : ''}
                            </div>
                        `}
                    </div>
                </div>
                `;
            }).join('');
        }
    }

    modal.classList.remove('hidden');
};

window.closeTermEmployeeBadgesModal = function () {
    const modal = document.getElementById('termEmployeeBadgesModal');
    if (modal) modal.classList.add('hidden');
};

// Визначає єдиного активного співробітника на зміні (якщо зараз працює 1 людина або всього 1 у графіку на день)
function getSingleActiveShiftEmployee() {
    const allEmployees = terminalState.terminalData?.storeEmployees || [];
    const activeEmployees = allEmployees.filter(e => e.status !== 'blocked');
    const blockedSet = new Set(allEmployees.filter(e => e.status === 'blocked').map(e => e.name));
    const shifts = (terminalState.terminalData?.todayShifts || []).filter(s => !blockedSet.has(s.name));

    const resolveEmp = (name) => {
        const emp = activeEmployees.find(e => e.name === name);
        return {
            name,
            fullName: emp ? (emp.fullName || emp.name) : name
        };
    };

    const currentShifts = shifts.filter(s => getShiftStatus(s.start, s.end).status === 'current');
    if (currentShifts.length === 1) {
        return resolveEmp(currentShifts[0].name);
    }

    if (currentShifts.length === 0 && shifts.length === 1) {
        return resolveEmp(shifts[0].name);
    }

    if (shifts.length === 0 && activeEmployees.length === 1) {
        return {
            name: activeEmployees[0].name,
            fullName: activeEmployees[0].fullName || activeEmployees[0].name
        };
    }

    return null;
}

function autoSelectSingleAuthor() {
    const singleEmp = getSingleActiveShiftEmployee();
    if (!singleEmp) return;

    const cashSelect = document.getElementById('termCashAuthorSelect');
    const stockSelect = document.getElementById('termStockAuthorSelect');
    const transferSelect = document.getElementById('termStockTransferAuthorSelect');
    const handoverSelect = document.getElementById('termHandoverAuthorSelect');

    if (cashSelect && !cashSelect.value) {
        const hasOpt = Array.from(cashSelect.options).some(o => o.value === singleEmp.name);
        if (hasOpt) cashSelect.value = singleEmp.name;
    }
    if (stockSelect && !stockSelect.value) {
        const hasOpt = Array.from(stockSelect.options).some(o => o.value === singleEmp.name);
        if (hasOpt) stockSelect.value = singleEmp.name;
    }
    if (transferSelect && !transferSelect.value) {
        const hasOpt = Array.from(transferSelect.options).some(o => o.value === singleEmp.name);
        if (hasOpt) transferSelect.value = singleEmp.name;
    }
    if (handoverSelect && !handoverSelect.value) {
        const hasOpt = Array.from(handoverSelect.options).some(o => o.value === singleEmp.name);
        if (hasOpt) handoverSelect.value = singleEmp.name;
    }
}

// 6. Хто завтра на відкриття
function renderTomorrowOpener(opener) {
    const box = document.getElementById('termTomorrowOpenerBox');
    if (!box) return;

    if (!opener) {
        box.innerHTML = `<span class="text-xs text-gray-400">Графік на завтра ще не заповнено</span>`;
        return;
    }

    box.innerHTML = `
        <div class="flex items-center gap-2">
            <span class="text-lg">🌅</span>
            <div>
                <div class="text-xs font-black text-orange-950 dark:text-orange-200">${opener.name}</div>
                <div class="text-[10px] text-orange-700/80 dark:text-orange-300 font-mono">Початок зміни: <b>${opener.start}</b></div>
            </div>
        </div>
        <span class="text-[10px] font-bold bg-orange-200/60 dark:bg-orange-900/60 text-orange-850 dark:text-orange-200 px-2 py-1 rounded-lg font-mono">
            ${opener.start} - ${opener.end}
        </span>
    `;
}

// 6.1 Нотатка для наступної зміни («📌 Передати зміні»)
function renderShiftHandoverNote(note) {
    const emptyBtn = document.getElementById('termHandoverEmptyBtn');
    const activeBox = document.getElementById('termHandoverActiveBox');
    const editorBox = document.getElementById('termHandoverEditorBox');
    const textDisplay = document.getElementById('termHandoverTextDisplay');
    const metaEl = document.getElementById('termHandoverMeta');

    if (!emptyBtn || !activeBox || !editorBox) return;

    // Якщо редактор відкритий — не закриваємо його під час фонового полінгу
    if (!editorBox.classList.contains('hidden')) return;

    const cleanText = String(note?.text || '').trim();
    if (cleanText) {
        emptyBtn.classList.add('hidden');
        activeBox.classList.remove('hidden');
        if (textDisplay) textDisplay.innerText = cleanText;

        let timeStr = '';
        if (note.updatedAt) {
            try {
                const dt = new Date(note.updatedAt);
                if (!isNaN(dt.getTime())) {
                    timeStr = dt.toLocaleString('uk-UA', {
                        day: '2-digit',
                        month: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                        timeZone: 'Europe/Kiev'
                    });
                }
            } catch (e) { }
        }
        if (metaEl) {
            metaEl.innerText = `${note.author ? `👤 ${note.author}` : ''}${timeStr ? ` • ${timeStr}` : ''}`;
        }
    } else {
        activeBox.classList.add('hidden');
        emptyBtn.classList.remove('hidden');
    }
}

window.openHandoverNoteEditor = function (isEdit = false) {
    triggerHaptic();
    const emptyBtn = document.getElementById('termHandoverEmptyBtn');
    const activeBox = document.getElementById('termHandoverActiveBox');
    const editorBox = document.getElementById('termHandoverEditorBox');
    const inputEl = document.getElementById('termHandoverInput');

    if (!editorBox || !inputEl) return;

    emptyBtn?.classList.add('hidden');
    activeBox?.classList.add('hidden');
    editorBox.classList.remove('hidden');

    const currentNote = terminalState.store?.shiftHandoverNote;
    editorBox.dataset.isEdit = isEdit ? '1' : '0';
    inputEl.value = isEdit && currentNote?.text ? currentNote.text : '';
    autoSelectSingleAuthor();
    inputEl.focus();
};

window.closeHandoverNoteEditor = function () {
    triggerHaptic();
    const editorBox = document.getElementById('termHandoverEditorBox');
    if (editorBox) editorBox.classList.add('hidden');
    renderShiftHandoverNote(terminalState.store?.shiftHandoverNote);
};

window.saveHandoverNote = async function () {
    triggerHaptic();
    const inputEl = document.getElementById('termHandoverInput');
    const authorSelect = document.getElementById('termHandoverAuthorSelect');
    const editorBox = document.getElementById('termHandoverEditorBox');
    const isEdit = editorBox?.dataset.isEdit === '1';

    const text = String(inputEl?.value || '').trim();
    if (!text) {
        return showToast("Введіть текст нотатки для зміни", "warning");
    }

    let author = authorSelect?.value || '';
    if (!author) {
        const singleEmp = getSingleActiveShiftEmployee();
        if (singleEmp) {
            author = singleEmp.name;
            if (authorSelect) authorSelect.value = singleEmp.name;
        }
    }
    if (!author) {
        author = document.getElementById('termCashAuthorSelect')?.value ||
            document.getElementById('termStockAuthorSelect')?.value || 'Співробітник';
    }

    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const res = await postJson('/api/terminal/handover-note', { storeId, text, author, isEdit });
        if (res && res.success) {
            if (terminalState.store) {
                terminalState.store.shiftHandoverNote = res.shiftHandoverNote;
                if (Array.isArray(res.shiftHandoverHistory)) {
                    terminalState.store.shiftHandoverHistory = res.shiftHandoverHistory;
                }
            }
            if (editorBox) editorBox.classList.add('hidden');
            renderShiftHandoverNote(res.shiftHandoverNote);
            if (terminalSyncChannel && storeId) {
                terminalSyncChannel.postMessage({
                    type: 'handover_note_update',
                    storeId,
                    note: res.shiftHandoverNote,
                    history: res.shiftHandoverHistory
                });
            }
            showToast("Нотатку для зміни збережено 📌", "success");
        }
    } catch (e) {
        showToast("Не вдалося зберегти нотатку", "error");
    }
};

window.clearHandoverNote = async function () {
    triggerHaptic();
    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const singleEmp = getSingleActiveShiftEmployee();
        const readBy = document.getElementById('termHandoverAuthorSelect')?.value ||
            document.getElementById('termCashAuthorSelect')?.value ||
            document.getElementById('termStockAuthorSelect')?.value ||
            singleEmp?.name ||
            'Зміна';
        const res = await postJson('/api/terminal/handover-note', { storeId, text: '', author: '', readBy });
        if (res && res.success) {
            if (terminalState.store) {
                terminalState.store.shiftHandoverNote = res.shiftHandoverNote;
                if (Array.isArray(res.shiftHandoverHistory)) {
                    terminalState.store.shiftHandoverHistory = res.shiftHandoverHistory;
                }
            }
            renderShiftHandoverNote(res.shiftHandoverNote);
            if (terminalSyncChannel && storeId) {
                terminalSyncChannel.postMessage({
                    type: 'handover_note_update',
                    storeId,
                    note: res.shiftHandoverNote,
                    history: res.shiftHandoverHistory
                });
            }
            showToast("Нотатку позначено як прочитану та збережено в історію ✅", "info");
        }
    } catch (e) {
        showToast("Помилка оновлення нотатки", "error");
    }
};

window.openHandoverHistoryModal = function () {
    triggerHaptic();
    const modal = document.getElementById('termHandoverHistoryModal');
    const listEl = document.getElementById('termHandoverHistoryList');
    const totalEl = document.getElementById('termHandoverHistoryTotalText');
    if (!modal || !listEl) return;

    const history = Array.isArray(terminalState.store?.shiftHandoverHistory)
        ? [...terminalState.store.shiftHandoverHistory]
        : [];
    const activeNote = terminalState.store?.shiftHandoverNote;
    if (activeNote?.text && !history.some(h => String(h.text).trim() === String(activeNote.text).trim() && !h.readAt)) {
        history.unshift({
            text: activeNote.text,
            author: activeNote.author || 'Співробітник',
            createdAt: activeNote.updatedAt || new Date(),
            readAt: null
        });
    }

    if (totalEl) totalEl.innerText = `Всього записів: ${history.length}`;

    const formatDt = (val) => {
        if (!val) return '';
        try {
            const dt = new Date(val);
            if (isNaN(dt.getTime())) return '';
            return dt.toLocaleString('uk-UA', {
                day: '2-digit',
                month: '2-digit',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                timeZone: 'Europe/Kiev'
            });
        } catch (e) {
            return '';
        }
    };

    const escapeHtml = (str) => String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    if (history.length === 0) {
        listEl.innerHTML = `
            <div class="py-8 px-4 text-center rounded-2xl bg-gray-50 dark:bg-[#242426] border border-dashed border-gray-200 dark:border-gray-800 space-y-1.5">
                <div class="text-3xl">📌</div>
                <div class="text-xs font-extrabold text-gray-700 dark:text-gray-200">Історія нотаток порожня</div>
                <div class="text-[11px] text-gray-400">Усі залишені для наступної зміни нотатки автоматично зберігатимуться тут</div>
            </div>
        `;
    } else {
        listEl.innerHTML = history.map(item => {
            const isActive = !item.readAt;
            const createdStr = formatDt(item.createdAt);
            const readStr = formatDt(item.readAt);
            const cardClass = isActive
                ? 'bg-amber-50/90 dark:bg-amber-950/35 border-amber-300 dark:border-amber-700/80'
                : 'bg-gray-50/90 dark:bg-[#242426] border-gray-200/80 dark:border-gray-800';
            const statusBadge = isActive
                ? `<span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-500 text-white">📌 Активна зараз</span>`
                : `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">✅ Прочитано${item.readBy ? `: ${escapeHtml(item.readBy)}` : ''}${readStr ? ` (${readStr})` : ''}</span>`;

            return `
                <div class="p-3 rounded-2xl border ${cardClass} space-y-2">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <span class="text-xs font-extrabold text-gray-800 dark:text-gray-100">
                            👤 ${escapeHtml(item.author || 'Співробітник')}
                            ${createdStr ? `<span class="text-[10px] font-mono text-gray-400 font-normal ml-1">• ${createdStr}</span>` : ''}
                        </span>
                        ${statusBadge}
                    </div>
                    <div class="text-xs font-semibold text-gray-900 dark:text-gray-100 whitespace-pre-wrap leading-relaxed bg-white/80 dark:bg-[#1C1C1E]/80 p-2.5 rounded-xl border border-gray-200/60 dark:border-gray-800">
                        ${escapeHtml(item.text)}
                    </div>
                </div>
            `;
        }).join('');
    }

    modal.classList.remove('hidden');
};

window.closeHandoverHistoryModal = function () {
    document.getElementById('termHandoverHistoryModal')?.classList.add('hidden');
};

// 7. Важливі контакти (Акордеон)
window.toggleEmergencyContacts = function () {
    triggerHaptic();
    const listEl = document.getElementById('termEmergencyContactsList');
    const iconEl = document.getElementById('termContactsToggleIcon');
    if (!listEl) return;

    terminalState.isContactsExpanded = !terminalState.isContactsExpanded;
    if (terminalState.isContactsExpanded) {
        listEl.classList.remove('hidden');
        if (iconEl) iconEl.style.transform = 'rotate(180deg)';
    } else {
        listEl.classList.add('hidden');
        if (iconEl) iconEl.style.transform = 'rotate(0deg)';
    }
};

function renderEmergencyContacts(contacts) {
    const listEl = document.getElementById('termEmergencyContactsList');
    const countBadge = document.getElementById('termContactsCountBadge');
    const iconEl = document.getElementById('termContactsToggleIcon');
    if (!listEl) return;

    const validContacts = (contacts || []).filter(c => c && (c.title || c.phone));
    if (countBadge) countBadge.innerText = validContacts.length;

    if (terminalState.isContactsExpanded) {
        listEl.classList.remove('hidden');
        if (iconEl) iconEl.style.transform = 'rotate(180deg)';
    } else {
        listEl.classList.add('hidden');
        if (iconEl) iconEl.style.transform = 'rotate(0deg)';
    }

    if (validContacts.length === 0) {
        listEl.innerHTML = `
            <div class="p-2 rounded-lg bg-gray-50 dark:bg-[#2C2C2E] text-center text-xs text-gray-400">
                Контакти не вказані в налаштуваннях магазину (SM)
            </div>
        `;
        return;
    }

    listEl.innerHTML = validContacts.map(c => `
        <div class="p-2 rounded-lg bg-gray-50 dark:bg-[#2C2C2E] border border-gray-100 dark:border-gray-800 flex justify-between items-center text-xs">
            <span class="font-bold text-gray-700 dark:text-gray-200">${c.title || 'Контакт'}</span>
            <a href="tel:${c.phone || ''}" class="font-mono text-blue-500 hover:underline font-bold flex items-center gap-1">
                <span>📞</span> ${c.phone || '---'}
            </a>
        </div>
    `).join('');
}

// 7.1 Швидкі посилання та QR-коди («🔗 Швидкі посилання та QR»)
let quickLinksFormState = {
    editingId: null,
    type: 'link', // 'link' | 'qr' | 'wifi'
    activeQrCopyValue: ''
};

function getStoreQuickLinks() {
    const raw = terminalState.store?.quickLinks;
    return Array.isArray(raw) ? raw : [];
}

function renderQuickLinks(links) {
    const gridEl = document.getElementById('termQuickLinksGrid');
    const badgeEl = document.getElementById('termQuickLinksCountBadge');
    if (!gridEl) return;

    const validLinks = (links || []).filter(item => item && item.title);
    if (badgeEl) badgeEl.innerText = validLinks.length;

    if (validLinks.length === 0) {
        gridEl.innerHTML = `
            <button type="button" onclick="window.openQuickLinksManager()"
                class="col-span-2 py-2 px-3 rounded-xl border border-dashed border-gray-300 dark:border-gray-700 text-gray-400 hover:text-indigo-500 hover:border-indigo-400 text-xs font-bold transition-colors flex items-center justify-center gap-1.5">
                <span>➕</span> <span>Додати робочі посилання або QR-коди</span>
            </button>
        `;
        return;
    }

    gridEl.innerHTML = validLinks.map(item => {
        const isQr = item.type === 'qr' || item.type === 'wifi';
        const safeId = String(item.id || '').replace(/"/g, '&quot;').replace(/'/g, "\\'");
        const badgeHtml = item.type === 'wifi'
            ? `<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300 shrink-0">Wi-Fi QR</span>`
            : (item.type === 'qr'
                ? `<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 shrink-0">QR</span>`
                : `<span class="text-[10px] font-bold text-gray-400 shrink-0">↗</span>`);

        const cardStyle = isQr
            ? 'bg-indigo-50/50 dark:bg-indigo-950/20 hover:bg-indigo-100/70 dark:hover:bg-indigo-900/40 border-indigo-200/70 dark:border-indigo-800/50'
            : 'bg-gray-50 dark:bg-[#2C2C2E] hover:bg-blue-50/70 dark:hover:bg-blue-950/30 border-gray-200/70 dark:border-gray-800';

        return `
            <button type="button" onclick="window.triggerQuickLink('${safeId}')"
                title="${item.title}"
                class="p-2 rounded-xl border ${cardStyle} flex items-center justify-between gap-1.5 text-left transition-colors group">
                <div class="flex items-center gap-1.5 min-w-0">
                    <span class="text-sm shrink-0">${item.icon || (isQr ? '📱' : '🌐')}</span>
                    <span class="text-xs font-bold text-gray-800 dark:text-gray-100 truncate">${item.title}</span>
                </div>
                ${badgeHtml}
            </button>
        `;
    }).join('');
}

function normalizeUrlForOpen(url) {
    const clean = String(url || '').trim();
    if (!clean) return '';
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)) return clean;
    return `https://${clean}`;
}

function escapeWifiField(str) {
    return String(str || '').replace(/([\\;,:])/g, '\\$1');
}

window.triggerQuickLink = function (id) {
    triggerHaptic();
    const links = getStoreQuickLinks();
    const item = links.find(x => String(x.id) === String(id));
    if (!item) return;

    if (item.type === 'link') {
        const fullUrl = normalizeUrlForOpen(item.url);
        if (!fullUrl) return showToast("Посилання не вказано", "warning");
        window.open(fullUrl, '_blank', 'noopener,noreferrer');
    } else {
        openQrCodeViewer(item);
    }
};

function openQrCodeViewer(item) {
    const modal = document.getElementById('termQrCodeViewerModal');
    const iconEl = document.getElementById('qrViewerIcon');
    const titleEl = document.getElementById('qrViewerTitle');
    const subEl = document.getElementById('qrViewerSubtitle');
    const imgEl = document.getElementById('qrViewerImage');
    const wifiBox = document.getElementById('qrViewerWifiInfoBox');
    const wifiSsidEl = document.getElementById('qrViewerWifiSsid');
    const wifiPassEl = document.getElementById('qrViewerWifiPass');
    const openLinkBtn = document.getElementById('qrViewerOpenLinkBtn');
    const copyBtn = document.getElementById('qrViewerCopyBtn');

    if (!modal || !imgEl) return;

    if (iconEl) iconEl.innerText = item.icon || (item.type === 'wifi' ? '📶' : '📱');
    if (titleEl) titleEl.innerText = item.title || 'QR-код';

    let qrPayload = '';
    if (item.type === 'wifi') {
        const encType = item.wifiPass ? 'WPA' : 'nopass';
        qrPayload = `WIFI:T:${encType};S:${escapeWifiField(item.ssid)};P:${escapeWifiField(item.wifiPass)};;`;
        quickLinksFormState.activeQrCopyValue = item.wifiPass || item.ssid || '';
        if (subEl) subEl.innerText = 'Наведіть камеру для підключення до Wi-Fi';
        if (wifiBox) wifiBox.classList.remove('hidden');
        if (wifiSsidEl) wifiSsidEl.innerText = item.ssid || '—';
        if (wifiPassEl) wifiPassEl.innerText = item.wifiPass || 'Без пароля';
        if (openLinkBtn) openLinkBtn.classList.add('hidden');
        if (copyBtn) copyBtn.innerText = item.wifiPass ? '📋 Скопіювати пароль' : '📋 Скопіювати назву';
    } else {
        qrPayload = String(item.url || '').trim();
        quickLinksFormState.activeQrCopyValue = qrPayload;
        if (subEl) subEl.innerText = item.subtitle || 'Наведіть камеру смартфона на QR-код';
        if (wifiBox) wifiBox.classList.add('hidden');
        if (copyBtn) copyBtn.innerText = '📋 Скопіювати';

        const looksLikeUrl = /^(https?:\/\/|t\.me\/|www\.|[a-zA-Z0-9-]+\.[a-zA-Z]{2,})/i.test(qrPayload);
        if (openLinkBtn) {
            if (looksLikeUrl) {
                openLinkBtn.href = normalizeUrlForOpen(qrPayload);
                openLinkBtn.classList.remove('hidden');
            } else {
                openLinkBtn.classList.add('hidden');
            }
        }
    }

    const encoded = encodeURIComponent(qrPayload || 'https://google.com');
    const primarySrc = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&margin=10&data=${encoded}`;
    const fallbackSrc = `https://quickchart.io/qr?size=320&margin=2&text=${encoded}`;

    imgEl.onerror = () => {
        if (imgEl.src !== fallbackSrc) {
            imgEl.src = fallbackSrc;
        }
    };
    imgEl.src = primarySrc;

    modal.classList.remove('hidden');
}

window.closeQrCodeViewerModal = function () {
    document.getElementById('termQrCodeViewerModal')?.classList.add('hidden');
};

window.copyActiveQrValue = async function () {
    triggerHaptic();
    const val = quickLinksFormState.activeQrCopyValue;
    if (!val) return;
    try {
        await navigator.clipboard.writeText(val);
        showToast("Скопійовано в буфер обміну 📋", "success");
    } catch (e) {
        showToast("Не вдалося скопіювати", "error");
    }
};

window.openQuickLinksManager = function () {
    triggerHaptic();
    const modal = document.getElementById('termQuickLinksManagerModal');
    if (!modal) return;
    window.resetQuickLinkForm();
    renderQuickLinksManagerList();
    modal.classList.remove('hidden');
};

window.closeQuickLinksManager = function () {
    document.getElementById('termQuickLinksManagerModal')?.classList.add('hidden');
};

window.setQuickLinkFormType = function (type) {
    quickLinksFormState.type = ['link', 'qr', 'wifi'].includes(type) ? type : 'link';

    ['link', 'qr', 'wifi'].forEach(t => {
        const btn = document.getElementById(`qlTypeBtn_${t}`);
        if (!btn) return;
        if (t === quickLinksFormState.type) {
            btn.className = "py-1.5 px-2 rounded-lg text-xs font-extrabold bg-indigo-600 text-white transition-all";
        } else {
            btn.className = "py-1.5 px-2 rounded-lg text-xs font-bold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-all";
        }
    });

    const urlBox = document.getElementById('qlUrlFieldsBox');
    const wifiBox = document.getElementById('qlWifiFieldsBox');
    const subInput = document.getElementById('qlInputSubtitle');
    const iconInput = document.getElementById('qlInputIcon');

    if (quickLinksFormState.type === 'wifi') {
        urlBox?.classList.add('hidden');
        wifiBox?.classList.remove('hidden');
        if (iconInput && (iconInput.value === '🌐' || iconInput.value === '📱')) iconInput.value = '📶';
    } else {
        wifiBox?.classList.add('hidden');
        urlBox?.classList.remove('hidden');
        if (quickLinksFormState.type === 'qr') {
            subInput?.classList.remove('hidden');
            if (iconInput && (iconInput.value === '🌐' || iconInput.value === '📶')) iconInput.value = '📱';
        } else {
            subInput?.classList.add('hidden');
            if (iconInput && (iconInput.value === '📱' || iconInput.value === '📶')) iconInput.value = '🌐';
        }
    }
};

window.resetQuickLinkForm = function () {
    quickLinksFormState.editingId = null;
    const headerTitle = document.getElementById('qlFormHeaderTitle');
    const cancelBtn = document.getElementById('qlCancelEditBtn');
    const submitBtn = document.getElementById('qlSubmitBtn');

    if (headerTitle) headerTitle.innerText = '➕ Нова кнопка або QR-код';
    if (cancelBtn) cancelBtn.classList.add('hidden');
    if (submitBtn) submitBtn.innerText = '➕ Додати в термінал';

    const iconInput = document.getElementById('qlInputIcon');
    const titleInput = document.getElementById('qlInputTitle');
    const urlInput = document.getElementById('qlInputUrl');
    const subInput = document.getElementById('qlInputSubtitle');
    const ssidInput = document.getElementById('qlInputWifiSsid');
    const passInput = document.getElementById('qlInputWifiPass');

    if (iconInput) iconInput.value = '🌐';
    if (titleInput) titleInput.value = '';
    if (urlInput) urlInput.value = '';
    if (subInput) subInput.value = '';
    if (ssidInput) ssidInput.value = '';
    if (passInput) passInput.value = '';

    window.setQuickLinkFormType('link');
};

window.editQuickLinkItem = function (id) {
    triggerHaptic();
    const links = getStoreQuickLinks();
    const item = links.find(x => String(x.id) === String(id));
    if (!item) return;

    quickLinksFormState.editingId = item.id;
    window.setQuickLinkFormType(item.type || 'link');

    const headerTitle = document.getElementById('qlFormHeaderTitle');
    const cancelBtn = document.getElementById('qlCancelEditBtn');
    const submitBtn = document.getElementById('qlSubmitBtn');

    if (headerTitle) headerTitle.innerText = `✏️ Редагування: ${item.title}`;
    if (cancelBtn) cancelBtn.classList.remove('hidden');
    if (submitBtn) submitBtn.innerText = '💾 Зберегти зміни';

    const iconInput = document.getElementById('qlInputIcon');
    const titleInput = document.getElementById('qlInputTitle');
    const urlInput = document.getElementById('qlInputUrl');
    const subInput = document.getElementById('qlInputSubtitle');
    const ssidInput = document.getElementById('qlInputWifiSsid');
    const passInput = document.getElementById('qlInputWifiPass');

    if (iconInput) iconInput.value = item.icon || '🌐';
    if (titleInput) titleInput.value = item.title || '';
    if (urlInput) urlInput.value = item.url || '';
    if (subInput) subInput.value = item.subtitle || '';
    if (ssidInput) ssidInput.value = item.ssid || '';
    if (passInput) passInput.value = item.wifiPass || '';
};

window.submitQuickLinkForm = async function () {
    triggerHaptic();
    const type = quickLinksFormState.type || 'link';
    const icon = (document.getElementById('qlInputIcon')?.value || '').trim() || (type === 'wifi' ? '📶' : (type === 'qr' ? '📱' : '🌐'));
    const title = (document.getElementById('qlInputTitle')?.value || '').trim();
    const url = (document.getElementById('qlInputUrl')?.value || '').trim();
    const subtitle = (document.getElementById('qlInputSubtitle')?.value || '').trim();
    const ssid = (document.getElementById('qlInputWifiSsid')?.value || '').trim();
    const wifiPass = (document.getElementById('qlInputWifiPass')?.value || '').trim();

    if (!title) {
        return showToast("Вкажіть назву кнопки", "warning");
    }
    if (type === 'wifi' && !ssid) {
        return showToast("Вкажіть назву мережі Wi-Fi (SSID)", "warning");
    }
    if ((type === 'link' || type === 'qr') && !url) {
        return showToast("Вкажіть посилання (URL) або текст для QR-коду", "warning");
    }

    const links = [...getStoreQuickLinks()];
    const newItem = {
        id: quickLinksFormState.editingId || `ql_${Date.now()}`,
        title,
        icon,
        type,
        url,
        subtitle,
        ssid,
        wifiPass
    };

    if (quickLinksFormState.editingId) {
        const idx = links.findIndex(x => String(x.id) === String(quickLinksFormState.editingId));
        if (idx >= 0) {
            links[idx] = newItem;
        } else {
            links.push(newItem);
        }
    } else {
        links.push(newItem);
    }

    await persistQuickLinks(links, quickLinksFormState.editingId ? "Кнопку оновлено!" : "Кнопку додано в термінал!");
    window.resetQuickLinkForm();
};

window.deleteQuickLinkItem = async function (id) {
    triggerHaptic();
    const links = getStoreQuickLinks().filter(x => String(x.id) !== String(id));
    await persistQuickLinks(links, "Кнопку видалено");
};

window.moveQuickLinkItem = async function (idx, dir) {
    triggerHaptic();
    const links = [...getStoreQuickLinks()];
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= links.length) return;
    const tmp = links[idx];
    links[idx] = links[targetIdx];
    links[targetIdx] = tmp;
    await persistQuickLinks(links);
};

async function persistQuickLinks(links, toastMsg = null) {
    if (!terminalState.store) terminalState.store = {};
    terminalState.store.quickLinks = links;
    renderQuickLinks(links);
    renderQuickLinksManagerList();

    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const res = await postJson('/api/terminal/quick-links', {
            storeId,
            quickLinks: links
        });
        if (res && res.success) {
            terminalState.store.quickLinks = res.quickLinks;
            renderQuickLinks(res.quickLinks);
            renderQuickLinksManagerList();
            if (terminalSyncChannel && storeId) {
                terminalSyncChannel.postMessage({
                    type: 'quick_links_update',
                    storeId,
                    quickLinks: res.quickLinks
                });
            }
            if (toastMsg) showToast(toastMsg, "success");
        }
    } catch (e) {
        showToast("Помилка збереження швидких посилань", "error");
    }
}

function renderQuickLinksManagerList() {
    const listEl = document.getElementById('qlManagerList');
    if (!listEl) return;

    const links = getStoreQuickLinks();
    if (links.length === 0) {
        listEl.innerHTML = `
            <div class="p-4 rounded-xl bg-gray-50 dark:bg-[#2C2C2E] text-center text-xs text-gray-400">
                Ще не додано жодної кнопки. Скористайтеся формою вище, щоб додати робочий сайт, QR-код або Wi-Fi!
            </div>
        `;
        return;
    }

    listEl.innerHTML = links.map((item, idx) => {
        const safeId = String(item.id || '').replace(/"/g, '&quot;').replace(/'/g, "\\'");
        const typeLabel = item.type === 'wifi'
            ? `<span class="px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 text-[10px] font-bold">📶 Wi-Fi QR (${item.ssid})</span>`
            : (item.type === 'qr'
                ? `<span class="px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">📱 QR-код</span>`
                : `<span class="px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 text-[10px] font-bold">🌐 Сайт ↗</span>`);

        const detailText = item.type === 'wifi'
            ? `Мережа: ${item.ssid} • Пароль: ${item.wifiPass || 'без пароля'}`
            : (item.url || '');

        return `
            <div class="p-2.5 rounded-xl bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200/70 dark:border-gray-800 flex items-center justify-between gap-2">
                <div class="flex items-center gap-2.5 min-w-0">
                    <span class="text-base shrink-0">${item.icon || '🌐'}</span>
                    <div class="min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <span class="text-xs font-extrabold text-gray-900 dark:text-white truncate">${item.title}</span>
                            ${typeLabel}
                        </div>
                        <div class="text-[10px] font-mono text-gray-500 dark:text-gray-400 truncate mt-0.5">${detailText}</div>
                    </div>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                    <button type="button" onclick="window.moveQuickLinkItem(${idx}, -1)" ${idx === 0 ? 'disabled' : ''}
                        class="w-6 h-6 rounded-lg bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 text-gray-500 hover:text-gray-800 disabled:opacity-30 text-[10px] font-bold">↑</button>
                    <button type="button" onclick="window.moveQuickLinkItem(${idx}, 1)" ${idx === links.length - 1 ? 'disabled' : ''}
                        class="w-6 h-6 rounded-lg bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 text-gray-500 hover:text-gray-800 disabled:opacity-30 text-[10px] font-bold">↓</button>
                    <button type="button" onclick="window.editQuickLinkItem('${safeId}')" title="Редагувати"
                        class="w-7 h-7 rounded-lg bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 text-indigo-600 hover:bg-indigo-50 text-xs">✏️</button>
                    <button type="button" onclick="window.deleteQuickLinkItem('${safeId}')" title="Видалити"
                        class="w-7 h-7 rounded-lg bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 text-rose-500 hover:bg-rose-50 text-xs">🗑</button>
                </div>
            </div>
        `;
    }).join('');
}

// 8. Оперативні задачі
function renderTasks(tasks) {
    const listEl = document.getElementById('termTasksList');
    const badgeEl = document.getElementById('termTasksCountBadge');
    if (!listEl) return;

    const managerNames = new Set(
        (terminalState.employees || [])
            .filter(u => u.role === 'SM' || u.role === 'admin' || u.position === 'SM')
            .map(u => u.name)
    );
    const filteredTasks = (tasks || []).filter(t => !managerNames.has(t.name));

    const activeTasks = filteredTasks.filter(t => t.status !== 'completed' && !t.done);
    if (badgeEl) badgeEl.innerText = activeTasks.length;

    if (filteredTasks.length === 0) {
        listEl.innerHTML = `<div class="text-center text-xs text-gray-400 py-4">Немає задач на сьогодні</div>`;
        return;
    }

    listEl.innerHTML = filteredTasks.map(t => {
        const isDone = t.status === 'completed' || Boolean(t.done);
        const taskTitle = t.title || t.text || 'Задача';
        const opacity = isDone ? 'opacity-40 line-through' : '';

        let timeBadge = '';
        if (t.start && t.end && !t.isFullDay) {
            timeBadge = `<span class="text-[9px] text-gray-400 font-mono">${t.start}-${t.end}</span>`;
        } else if (t.deadline) {
            let timeStr = '';
            try {
                const dt = new Date(t.deadline);
                if (!isNaN(dt.getTime())) {
                    timeStr = dt.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kiev' });
                }
            } catch (e) { }
            if (!timeStr) {
                const part = t.deadline.includes('T') ? t.deadline.split('T')[1] : t.deadline.split(' ')[1];
                timeStr = part ? part.slice(0, 5) : t.deadline;
            }
            if (timeStr) timeBadge = `<span class="text-[9px] text-purple-600 dark:text-purple-400 font-mono">до ${timeStr}</span>`;
        }

        let subBadge = '';
        if (t.subtasks && t.subtasks.length > 0) {
            const completedCount = t.subtasks.filter(s => s.completed).length;
            subBadge = `<span class="text-[9px] px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 font-mono font-medium" title="Підзадачі">📋 ${completedCount}/${t.subtasks.length}</span>`;
        }

        const hasDesc = t.description && t.description.trim();
        const descBadge = hasDesc ? `<span class="text-[10px] text-gray-400" title="Є опис задачі">📄</span>` : '';
        const hasAtt = Array.isArray(t.attachments) && t.attachments.length > 0;
        const attBadge = hasAtt ? `<span class="text-[9px] px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 font-mono font-medium" title="Прикріплені файли">📎 ${t.attachments.length}</span>` : '';

        return `
            <div onclick="window.openTaskProxy('${t._id}')" title="Натисніть для перегляду деталей" class="p-2 rounded-xl bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200/70 dark:border-gray-800 flex items-center justify-between gap-2 cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700/50 active:scale-[0.99] transition-all ${opacity}">
                <div class="flex items-center gap-2 overflow-hidden flex-1">
                    <button type="button" onclick="event.stopPropagation(); window.toggleTermTask('${t._id}', ${!isDone})" title="${isDone ? 'Повернути в роботу' : 'Позначити як виконану'}" class="w-5 h-5 rounded-md border flex items-center justify-center text-xs shrink-0 active:scale-90 transition-transform ${isDone ? 'bg-green-500 border-green-500 text-white' : 'border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1C1C1E]'}">
                        ${isDone ? '✓' : ''}
                    </button>
                    <span class="text-xs font-medium text-gray-800 dark:text-gray-200 truncate">${taskTitle}</span>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                    ${descBadge}
                    ${attBadge}
                    ${subBadge}
                    ${timeBadge}
                    ${t.name ? `<span class="text-[9px] px-1.5 py-0.5 rounded bg-gray-200 dark:bg-gray-700 font-bold">${t.name}</span>` : ''}
                </div>
            </div>
        `;
    }).join('');
}

window.toggleTermTask = async function (taskId, doneStatus) {
    triggerHaptic();
    try {
        const authorSelect = document.getElementById('termCashAuthorSelect');
        const singleEmp = getSingleActiveShiftEmployee();
        const completedBy = authorSelect?.value || singleEmp?.name || 'Співробітник';
        const res = await postJson('/api/tasks/toggle', { id: taskId, completedBy });
        if (res && res.success) {
            showToast(doneStatus ? 'Задачу виконано' : 'Статус оновлено', 'success');
            if (terminalState.store?._id) {
                loadTerminalData(terminalState.store._id, null, true);
            }
            const modal = document.getElementById('taskDetailsModal');
            if (modal && !modal.classList.contains('hidden')) {
                window.openTaskProxy(taskId);
            }
        }
    } catch (e) {
        showToast('Помилка оновлення задачі', 'error');
    }
};

window.getTerminalTask = function (id) {
    return terminalState.terminalData?.tasks?.find(t => t._id === id || String(t._id) === String(id));
};

window.reloadTerminalTasks = function () {
    if (terminalState.store?._id) {
        loadTerminalData(terminalState.store._id, null, true);
    }
};

// 9. Чек-лісти відкриття та закриття (авто за часом + ручний перемикач Ранок / Вечір)
function getStoreChecklistItems(store, type) {
    const defaultMorning = [
        { id: 'm_rro', text: 'Відкрити зміну РРО / роздрукувати X-звіт' },
        { id: 'm_terminal', text: 'Перевірити зв\'язок банківського терміналу' },
        { id: 'm_cash', text: 'Перерахувати та закласти розмінну монету' },
        { id: 'm_clean', text: 'Перевірити чистоту вітрин та порядок у залі' }
    ];
    const defaultEvening = [
        { id: 'e_cash', text: 'Вечірній перерахунок каси (вкладка Каса)' },
        { id: 'e_encash', text: 'Підготувати та зібрати інкасацію' },
        { id: 'e_stock', text: 'Заповнити вечірній перерахунок складу' },
        { id: 'e_zreport', text: 'Зняти фіскальний Z-звіт на РРО' },
        { id: 'e_safe', text: 'Сховати виручку в сейф та зачинити' },
        { id: 'e_lights', text: 'Вимкнути світло, вивіску та закрити ролети' }
    ];

    if (type === 'morning') {
        if (store?.checklists?.morning && store.checklists.morning.length > 0) {
            return store.checklists.morning.map((text, idx) => ({ id: `m_${idx}`, text }));
        }
        return defaultMorning;
    } else {
        if (store?.checklists?.evening && store.checklists.evening.length > 0) {
            return store.checklists.evening.map((text, idx) => ({ id: `e_${idx}`, text }));
        }
        return defaultEvening;
    }
}

function getStoreChecklistProgress(store, type) {
    if (!store) return {};
    const todayStr = new Date().toISOString().split('T')[0];
    const savedKey = `shifter_checklist_${store._id}_${todayStr}_${type}`;
    let prog = (terminalState.checklistsProgress && terminalState.checklistsProgress[type]) || null;
    if (!prog || Object.keys(prog).length === 0) {
        try {
            prog = JSON.parse(localStorage.getItem(savedKey) || '{}');
        } catch (e) {
            prog = {};
        }
    }
    return prog || {};
}

window.switchTermChecklistTab = function (tab) {
    triggerHaptic();
    terminalState.checklistManualTab = tab;
    if (terminalState.store) {
        renderChecklists(terminalState.store);
    }
};

window.toggleCompletedChecklistExpand = function () {
    triggerHaptic();
    const now = new Date();
    const isMorning = terminalState.checklistManualTab
        ? (terminalState.checklistManualTab === 'morning')
        : (now.getHours() < 14);
    const checklistType = isMorning ? 'morning' : 'evening';
    if (!terminalState.checklistForceExpanded) {
        terminalState.checklistForceExpanded = { morning: false, evening: false };
    }
    terminalState.checklistForceExpanded[checklistType] = !terminalState.checklistForceExpanded[checklistType];
    if (terminalState.store) {
        renderChecklists(terminalState.store);
    }
};

function renderChecklists(store) {
    const titleEl = document.getElementById('termChecklistTitle');
    const badgeEl = document.getElementById('termChecklistBadge');
    const container = document.getElementById('termChecklistItems');
    const mysteryInlineBox = document.getElementById('termMysteryInlineBox');
    const progressBar = document.getElementById('termChecklistProgressBar');
    const completedBanner = document.getElementById('termChecklistCompletedBanner');
    const tabMorningBtn = document.getElementById('termChecklistTabMorning');
    const tabEveningBtn = document.getElementById('termChecklistTabEvening');
    const tabMysteryBtn = document.getElementById('termChecklistTabMystery');
    if (!container || !store) return;

    const now = new Date();
    const currentHour = now.getHours();

    const isMystery = terminalState.checklistManualTab === 'mystery';
    const isMorning = !isMystery && (terminalState.checklistManualTab
        ? (terminalState.checklistManualTab === 'morning')
        : (currentHour < 14));
    const isEvening = !isMystery && !isMorning;
    const checklistType = isMorning ? 'morning' : 'evening';

    const morningItems = getStoreChecklistItems(store, 'morning');
    const eveningItems = getStoreChecklistItems(store, 'evening');
    const morningProg = getStoreChecklistProgress(store, 'morning');
    const eveningProg = getStoreChecklistProgress(store, 'evening');

    const morningDoneCount = morningItems.filter(i => Boolean(morningProg[i.id])).length;
    const eveningDoneCount = eveningItems.filter(i => Boolean(eveningProg[i.id])).length;

    const activeBtnBase = "flex-1 py-1 px-1.5 text-[10px] font-extrabold rounded-lg transition-all bg-white dark:bg-[#1C1C1E] shadow-2xs";
    const inactiveBtnBase = "flex-1 py-1 px-1.5 text-[10px] font-extrabold rounded-lg transition-all text-gray-500 hover:text-gray-800 dark:hover:text-gray-200";

    if (tabMorningBtn) {
        tabMorningBtn.innerText = `🌅 Ранок (${morningDoneCount}/${morningItems.length})`;
        tabMorningBtn.className = isMorning ? `${activeBtnBase} text-blue-600 dark:text-blue-400` : inactiveBtnBase;
    }
    if (tabEveningBtn) {
        tabEveningBtn.innerText = `🌙 Вечір (${eveningDoneCount}/${eveningItems.length})`;
        tabEveningBtn.className = isEvening ? `${activeBtnBase} text-indigo-600 dark:text-indigo-400` : inactiveBtnBase;
    }
    if (tabMysteryBtn) {
        const forms = getStoreMysteryForms(store);
        tabMysteryBtn.innerText = `🕵️ Таємний (${forms.length})`;
        tabMysteryBtn.className = isMystery ? `${activeBtnBase} text-purple-600 dark:text-purple-400` : inactiveBtnBase;
    }

    if (isMystery) {
        if (titleEl) {
            titleEl.innerHTML = `<span>🕵️</span> ТАЄМНИЙ ПОКУПЕЦЬ`;
        }
        container.classList.add('hidden');
        completedBanner?.classList.add('hidden');
        mysteryInlineBox?.classList.remove('hidden');
        renderMysteryInlineWidget(store, badgeEl, progressBar);
        checkClosingReminders();
        return;
    }

    mysteryInlineBox?.classList.add('hidden');

    if (titleEl) {
        titleEl.innerHTML = isMorning ? `<span>🌅</span> РАНКОВИЙ ЧЕК-ЛІСТ` : `<span>🌙</span> ВЕЧІРНІЙ ЧЕК-ЛІСТ`;
    }

    const items = isMorning ? morningItems : eveningItems;
    const activeProgress = isMorning ? morningProg : eveningProg;
    terminalState.checklistState = activeProgress;

    // Підрахунок прогресу виконання
    const totalItems = items.length;
    const completedItems = isMorning ? morningDoneCount : eveningDoneCount;
    const isAllCompleted = totalItems > 0 && completedItems === totalItems;
    const pct = totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;

    if (progressBar) {
        progressBar.style.width = `${pct}%`;
        progressBar.className = isAllCompleted
            ? "h-full bg-emerald-500 transition-all duration-300"
            : (isMorning ? "h-full bg-blue-500 transition-all duration-300" : "h-full bg-indigo-500 transition-all duration-300");
    }

    if (badgeEl) {
        if (isAllCompleted) {
            badgeEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300";
            badgeEl.innerText = `Завершено ✅ (${completedItems}/${totalItems})`;
        } else if (completedItems > 0) {
            badgeEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300";
            badgeEl.innerText = `Виконано ${completedItems}/${totalItems}`;
        } else {
            badgeEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-300";
            badgeEl.innerText = isMorning ? 'Відкриття' : 'Закриття';
        }
    }

    const isForceExpanded = Boolean(terminalState.checklistForceExpanded?.[checklistType]);

    if (completedBanner) {
        if (isAllCompleted) {
            completedBanner.classList.remove('hidden');
            completedBanner.innerHTML = `
                <div class="flex items-center gap-1.5 text-xs font-extrabold text-emerald-700 dark:text-emerald-300">
                    <span>✅</span>
                    <span>${isMorning ? 'Ранковий' : 'Вечірній'} чек-ліст виконано (${completedItems}/${totalItems})</span>
                </div>
                <span class="text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                    ${isForceExpanded ? 'Згорнути ▴' : 'Показати пункти ▾'}
                </span>
            `;
        } else {
            completedBanner.classList.add('hidden');
        }
    }

    if (isAllCompleted && !isForceExpanded) {
        container.classList.add('hidden');
    } else {
        container.classList.remove('hidden');
    }

    container.innerHTML = items.map(item => {
        const record = activeProgress[item.id];
        const isChecked = Boolean(record);
        // Не пишемо, хто заповнює — показуємо лише позначку часу виконання
        const timeText = record && record.time
            ? `<span class="text-[9px] text-green-600 dark:text-green-400 font-mono font-medium ml-1">✓ ${record.time}</span>`
            : '';

        return `
            <div onclick="window.toggleChecklistItem('${item.id}', '${checklistType}')" class="p-2 rounded-xl bg-gray-50 dark:bg-[#2C2C2E] border border-gray-100 dark:border-gray-800 flex items-center justify-between cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700/50 transition-colors select-none">
                <div class="flex items-center gap-2 overflow-hidden">
                    <div class="w-4 h-4 rounded-md border flex items-center justify-center text-[10px] ${isChecked ? 'bg-green-500 border-green-500 text-white font-bold' : 'border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1C1C1E]'}">
                        ${isChecked ? '✓' : ''}
                    </div>
                    <span class="text-xs ${isChecked ? 'line-through text-gray-400' : 'text-gray-800 dark:text-gray-200 font-medium'} truncate">${item.text}</span>
                </div>
                ${timeText}
            </div>
        `;
    }).join('');

    checkClosingReminders();
}

// 9.1 Моніторинг та рендеринг повітряної тривоги + Спливаючі сповіщення
async function loadAlarmStatus(storeId) {
    if (!storeId) return;
    try {
        const res = await fetchJson(`/api/terminal/alarm/status?storeId=${storeId}`);
        if (!res || !res.success) return;

        const currentIsAlert = Boolean(res.isAlert);
        const isWaitingReopen = !currentIsAlert && res.lastEvent && res.lastEvent.status === 'ended_waiting_reopen';
        const stateChanged = terminalState.prevAlarmIsAlert !== null && terminalState.prevAlarmIsAlert !== currentIsAlert;

        if (stateChanged) {
            playTerminalSound(currentIsAlert ? 'alarm_start' : 'alarm_end');
            showToast(
                currentIsAlert ? '🚨 УВАГА! Оголошено повітряну тривогу!' : '🟢 Відбій повітряної тривоги! Натисніть «Відкрились»',
                currentIsAlert ? 'error' : 'success'
            );
        }

        terminalState.alarmStatus = res;
        renderAlarmTile(res);

        if (currentIsAlert) {
            // 1) АКТИВНА ПОВІТРЯНА ТРИВОГА
            updateTerminalTabTitleAlert('alarm');

            // Якщо було відкрите вікно Відкрились — ховаємо його на час нової тривоги
            if (terminalState.isMandatoryReopen) {
                terminalState.isMandatoryReopen = false;
                window.closeReopenStoreModal(true);
            }

            const alarmKey = String(res.enabledAt || res.lastEvent?._id || 'active_alarm');
            if (stateChanged || terminalState.acknowledgedAlarmKey !== alarmKey) {
                showAlarmStartPopup(res);
            }
            if (stateChanged || terminalState.prevAlarmIsAlert === null) {
                showDesktopAlarmNotification(res);
            }
        } else {
            // Ховаємо спливаюче вікно початку тривоги, бо вже відбій
            hideAlarmStartPopup();

            if (isWaitingReopen) {
                // 2) ВІДБІЙ ТРИВОГИ — ОЧІКУЄ НАТИСКАННЯ КНОПКИ «ВІДКРИЛИСЬ» (НЕЗНИКАЮЧЕ ВІКНО)
                updateTerminalTabTitleAlert('reopen');
                terminalState.isMandatoryReopen = true;

                const reopenModal = document.getElementById('termReopenModal');
                if (reopenModal && reopenModal.classList.contains('hidden')) {
                    window.openReopenStoreModal(true);
                } else {
                    refreshReopenModalLiveStats();
                    applyReopenModalMandatoryState(true);
                }

                // Спливаюче системне сповіщення Windows + повторне звукове нагадування кожні 60 сек, поки не натиснуть
                const nowMs = Date.now();
                if (stateChanged || !terminalState.lastReopenNagTime || (nowMs - terminalState.lastReopenNagTime >= 60000)) {
                    if (terminalState.lastReopenNagTime && !stateChanged) {
                        playTerminalSound('alarm_end');
                    }
                    terminalState.lastReopenNagTime = nowMs;
                    showDesktopReopenNotification(res);
                }
            } else {
                // 3) ШТАТНИЙ РЕЖИМ РОБОТИ
                updateTerminalTabTitleAlert('normal');
                terminalState.isMandatoryReopen = false;
                terminalState.lastReopenNagTime = 0;
                closeDesktopNotifications();
                applyReopenModalMandatoryState(false);
            }
        }

        terminalState.prevAlarmIsAlert = currentIsAlert;
    } catch (e) {
        console.warn("loadAlarmStatus error:", e);
    }
}

function showAlarmStartPopup(data) {
    const modal = document.getElementById('termAlarmStartPopupModal');
    if (!modal) return;

    const regionEl = document.getElementById('termAlarmPopupRegion');
    const levelTextEl = document.getElementById('termAlarmPopupLevelText');
    const timeTextEl = document.getElementById('termAlarmPopupTimeText');
    const cardEl = document.getElementById('termAlarmStartPopupCard');
    const headerEl = document.getElementById('termAlarmStartPopupHeader');
    const levelBoxEl = document.getElementById('termAlarmPopupLevelBox');

    const isRed = data.alertLevel === 'red';
    const regionLabel = data.district ? `${data.region} (${data.district})` : (data.region || 'м. Київ');

    if (regionEl) regionEl.innerText = `ПОВІТРЯНА ТРИВОГА • ${regionLabel}`;
    if (levelTextEl) {
        levelTextEl.innerText = isRed ? '🔴 Червоний рівень (Ракетна небезпека)' : '🟡 Жовтий рівень (Загроза БПЛА)';
    }

    if (timeTextEl) {
        if (data.enabledAt) {
            const startD = new Date(data.enabledAt);
            const startH = String(startD.getHours()).padStart(2, '0');
            const startM = String(startD.getMinutes()).padStart(2, '0');
            timeTextEl.innerText = `з ${startH}:${startM}`;
        } else {
            timeTextEl.innerText = 'Триває';
        }
    }

    if (cardEl) {
        cardEl.className = `ios-card w-full max-w-md bg-white dark:bg-[#1C1C1E] border-2 ${isRed ? 'border-red-500 shadow-2xl shadow-red-500/30' : 'border-amber-500 shadow-2xl shadow-amber-500/30'} rounded-2xl overflow-hidden animate-scale-up`;
    }
    if (headerEl) {
        headerEl.className = `p-4 bg-gradient-to-r ${isRed ? 'from-red-600 to-rose-600' : 'from-amber-500 to-orange-600'} text-white flex items-center gap-3`;
    }
    if (levelBoxEl) {
        levelBoxEl.className = `p-3 rounded-xl ${isRed ? 'bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/70 text-red-800 dark:text-red-200' : 'bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 text-amber-900 dark:text-amber-200'} flex items-center justify-between text-xs font-bold`;
    }

    modal.classList.remove('hidden');
}

function hideAlarmStartPopup() {
    const modal = document.getElementById('termAlarmStartPopupModal');
    if (modal) modal.classList.add('hidden');
}

window.acknowledgeAlarmStartPopup = function () {
    triggerHaptic();
    const res = terminalState.alarmStatus;
    const alarmKey = String(res?.enabledAt || res?.lastEvent?._id || 'active_alarm');
    terminalState.acknowledgedAlarmKey = alarmKey;
    hideAlarmStartPopup();
};

function renderAlarmTile(data) {
    const cardEl = document.getElementById('termAlarmCard');
    const iconEl = document.getElementById('termAlarmIcon');
    const titleTextEl = document.getElementById('termAlarmTitleText');
    const regionBadgeEl = document.getElementById('termAlarmRegionBadge');
    const statusBoxEl = document.getElementById('termAlarmStatusBox');
    const statusTextEl = document.getElementById('termAlarmStatusText');
    const timerEl = document.getElementById('termAlarmTimer');
    const subtextEl = document.getElementById('termAlarmSubtext');
    const reopenBtn = document.getElementById('btnTermReopen');

    if (!cardEl || !statusBoxEl) return;

    if (regionBadgeEl) {
        regionBadgeEl.innerText = data.district ? `${data.region} (${data.district})` : (data.region || 'м. Київ');
    }

    if (data.isAlert) {
        // ТРИВОГА АКТИВНА
        const isRed = data.alertLevel === 'red';
        const levelBadge = isRed ? '🔴 Червоний (Ракетна небезпека)' : '🟡 Жовтий (Загроза БПЛА)';

        if (iconEl) iconEl.innerText = '🚨';
        if (titleTextEl) {
            titleTextEl.innerText = 'ПОВІТРЯНА ТРИВОГА';
            titleTextEl.className = 'text-xs font-black text-red-500 animate-pulse tracking-wider flex items-center gap-1.5';
        }

        cardEl.className = `ios-card p-3.5 border-2 ${isRed ? 'border-red-500 bg-red-50/20 dark:bg-red-950/20 shadow-lg shadow-red-500/20' : 'border-amber-500 bg-amber-50/20 dark:bg-amber-950/20 shadow-lg shadow-amber-500/20'} transition-all`;

        statusBoxEl.className = `p-2.5 rounded-xl ${isRed ? 'bg-red-100/60 dark:bg-red-900/40 border border-red-300 dark:border-red-800' : 'bg-amber-100/60 dark:bg-amber-900/40 border border-amber-300 dark:border-amber-800'} flex flex-col gap-1`;

        let durationText = '';
        if (data.enabledAt) {
            const startD = new Date(data.enabledAt);
            const now = new Date();
            const mins = Math.max(0, Math.round((now - startD) / 60000));
            const startH = String(startD.getHours()).padStart(2, '0');
            const startM = String(startD.getMinutes()).padStart(2, '0');
            durationText = `з ${startH}:${startM} (${mins} хв)`;
        }

        if (statusTextEl) {
            statusTextEl.className = `text-xs font-black ${isRed ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300'} flex items-center gap-1.5`;
            statusTextEl.innerHTML = `<span>🚨</span> ТРИВОГА: ${levelBadge}`;
        }

        if (timerEl) {
            timerEl.innerText = durationText || 'Триває';
            timerEl.className = `text-[10px] font-mono font-bold ${isRed ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300'}`;
        }

        if (subtextEl) {
            subtextEl.innerText = '⚠️ Робота точки призупинена! Працівники мають бути в укритті.';
            subtextEl.className = 'text-[10px] font-bold text-red-600 dark:text-red-400';
        }

        if (reopenBtn) {
            reopenBtn.className = 'w-full py-2 px-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 active:scale-95 text-white font-extrabold text-xs rounded-xl shadow-md shadow-emerald-600/20 transition-all flex items-center justify-center gap-1.5';
            reopenBtn.innerHTML = '<span>🏪</span> <span>Відкрились (зафіксувати)</span>';
        }
    } else {
        // ВІДБІЙ ТРИВОГИ / СПОКІЙНО
        if (iconEl) iconEl.innerText = '🟢';
        if (titleTextEl) {
            titleTextEl.innerText = 'СТАТУС БЕЗПЕКИ';
            titleTextEl.className = 'text-xs font-extrabold uppercase tracking-wider text-gray-500 dark:text-gray-400 flex items-center gap-1.5';
        }

        cardEl.className = 'ios-card p-3.5 bg-white dark:bg-[#1C1C1E] border border-gray-200/80 dark:border-gray-800 shadow-md transition-all';

        statusBoxEl.className = 'p-2.5 rounded-xl bg-green-50/70 dark:bg-green-950/30 border border-green-200/60 dark:border-green-800/50 flex flex-col gap-1 transition-colors';

        if (statusTextEl) {
            statusTextEl.className = 'text-xs font-bold text-green-700 dark:text-green-400 flex items-center gap-1.5';
            statusTextEl.innerHTML = '<span>🟢</span> Немає тривоги (Відбій)';
        }

        const lastEv = data.lastEvent;
        if (lastEv && lastEv.status === 'ended_waiting_reopen') {
            // Очікує відкриття!
            if (timerEl) {
                const endD = new Date(lastEv.endedAt);
                const endH = String(endD.getHours()).padStart(2, '0');
                const endM = String(endD.getMinutes()).padStart(2, '0');
                timerEl.innerText = `Відбій о ${endH}:${endM}`;
                timerEl.className = 'text-[10px] font-mono font-bold text-emerald-600 dark:text-emerald-400';
            }
            if (subtextEl) {
                subtextEl.innerHTML = `⚠️ <b>Відбій зафіксовано (${lastEv.alertDurationMinutes || 0} хв).</b> Натисніть кнопку <b>"Відкрились"</b> нижче після відновлення роботи!`;
                subtextEl.className = 'text-[10px] text-amber-600 dark:text-amber-400';
            }
            if (reopenBtn) {
                reopenBtn.className = 'w-full py-2.5 px-3 bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-500 hover:to-green-500 active:scale-95 text-white font-black text-xs rounded-xl shadow-lg shadow-emerald-600/30 transition-all flex items-center justify-center gap-1.5 animate-bounce';
                reopenBtn.innerHTML = '<span>🏪</span> <span>НА ТАЧКУ: НАТИСНІТЬ "ВІДКРИЛИСЬ"</span>';
            }
        } else {
            // Звичайний робочий стан
            if (timerEl) {
                const stats = data.todayStats;
                if (stats?.count) {
                    timerEl.innerText = `${stats.count} тривог (${stats.totalDowntimeMins || 0} хв)`;
                } else if (stats?.totalDowntimeMins > 0) {
                    timerEl.innerText = `Неробочий час: ${stats.totalDowntimeMins} хв`;
                } else {
                    timerEl.innerText = 'Спокійно';
                }
                timerEl.className = 'text-[10px] font-mono text-gray-500 dark:text-gray-400';
            }
            if (subtextEl) {
                subtextEl.innerText = 'Магазин працює у штатному режимі.';
                subtextEl.className = 'text-[10px] text-gray-500 dark:text-gray-400';
            }
            if (reopenBtn) {
                reopenBtn.className = 'w-full py-2 px-3 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold text-xs rounded-xl transition-all flex items-center justify-center gap-1.5';
                reopenBtn.innerHTML = '<span>🏪</span> <span>Відкрились (повідомити)</span>';
            }
        }
    }
}

let selectedReopenName = '';

function applyReopenModalMandatoryState(isMandatory) {
    const closeXBtn = document.getElementById('termReopenCloseXBtn');
    const cancelBtn = document.getElementById('termReopenCancelBtn');
    const mandatoryBadge = document.getElementById('termReopenMandatoryBadge');
    const modalCard = document.getElementById('termReopenModalCard');

    if (closeXBtn) closeXBtn.classList.toggle('hidden', Boolean(isMandatory));
    if (cancelBtn) cancelBtn.classList.toggle('hidden', Boolean(isMandatory));
    if (mandatoryBadge) mandatoryBadge.classList.toggle('hidden', !isMandatory);
    if (modalCard) {
        if (isMandatory) {
            modalCard.classList.add('ring-4', 'ring-emerald-500/70');
        } else {
            modalCard.classList.remove('ring-4', 'ring-emerald-500/70');
        }
    }
}

function refreshReopenModalLiveStats() {
    const now = new Date();
    const timeStr = now.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kiev' });
    const liveTimeEl = document.getElementById('termReopenLiveTime');
    if (liveTimeEl) liveTimeEl.innerText = timeStr;

    const statsRow = document.getElementById('termReopenStatsRow');
    if (statsRow) {
        const lastEv = terminalState.alarmStatus?.lastEvent;
        if (lastEv && (lastEv.status === 'ended_waiting_reopen' || lastEv.status === 'active')) {
            const alertMins = lastEv.alertDurationMinutes || 0;
            const endD = lastEv.endedAt ? new Date(lastEv.endedAt) : now;
            const reopenMins = Math.max(0, Math.round((now - endD) / 60000));
            const totalDowntime = alertMins + reopenMins;

            statsRow.innerHTML = `
                <div class="flex justify-between py-0.5">
                    <span>⏱️ Тривалість тривоги:</span>
                    <span class="font-bold font-mono text-gray-900 dark:text-gray-100">${alertMins > 0 ? `${alertMins} хв` : '0 хв'}</span>
                </div>
                <div class="flex justify-between py-0.5">
                    <span>⏳ Час на відкриття:</span>
                    <span class="font-bold font-mono text-gray-900 dark:text-gray-100">~${reopenMins} хв</span>
                </div>
                <div class="flex justify-between font-black text-gray-900 dark:text-white pt-1 mt-0.5 border-t border-emerald-200/40 dark:border-emerald-800/40">
                    <span>🚫 Загальний неробочий час ТТ:</span>
                    <span class="font-mono text-emerald-600 dark:text-emerald-400">~${totalDowntime} хв</span>
                </div>
            `;
        } else {
            const openTimeStr = terminalState.alarmStatus?.tracking?.start || terminalState.store?.alarmTrackingStart || terminalState.store?.openTime || '10:00';
            const [oH, oM] = openTimeStr.split(':').map(Number);
            const [nH, nM] = timeStr.split(':').map(Number);
            const openMinutes = (oH || 10) * 60 + (oM || 0);
            const nowMinutes = (nH || 0) * 60 + (nM || 0);
            const delayMins = Math.max(0, nowMinutes - openMinutes);

            statsRow.innerHTML = `
                <div class="flex justify-between py-0.5">
                    <span>🕒 Відкриття за графіком:</span>
                    <span class="font-bold font-mono text-gray-900 dark:text-gray-100">${openTimeStr}</span>
                </div>
                <div class="flex justify-between py-0.5">
                    <span>⏳ Час на відкриття (від ${openTimeStr}):</span>
                    <span class="font-bold font-mono text-gray-900 dark:text-gray-100">~${delayMins} хв</span>
                </div>
                <div class="flex justify-between font-black text-gray-900 dark:text-white pt-1 mt-0.5 border-t border-emerald-200/40 dark:border-emerald-800/40">
                    <span>🚫 Загальний неробочий час ТТ:</span>
                    <span class="font-mono text-emerald-600 dark:text-emerald-400">~${delayMins} хв</span>
                </div>
            `;
        }
    }
}

window.openReopenStoreModal = function (isMandatory = false) {
    if (!isMandatory) triggerHaptic();
    if (!terminalState.store?._id) {
        showToast("Магазин не ініціалізовано", "warning");
        return;
    }

    const modal = document.getElementById('termReopenModal');
    if (!modal) return;

    const enforceMandatory = Boolean(isMandatory || terminalState.isMandatoryReopen);
    applyReopenModalMandatoryState(enforceMandatory);
    refreshReopenModalLiveStats();

    // Очищаємо інпут кастомного імені
    const customInput = document.getElementById('termReopenCustomName');
    if (customInput) customInput.value = '';

    // Формуємо список співробітників (без звільнених / заблокованих)
    const listEl = document.getElementById('termReopenEmployeeList');
    if (listEl) {
        const shifts = terminalState.terminalData?.todayShifts || [];
        const allEmployees = (terminalState.employees || []).filter(e => e.status !== 'blocked');
        const blockedSet = new Set((terminalState.employees || []).filter(e => e.status === 'blocked').map(e => e.name));

        // Об'єднуємо унікальних кандидатів
        const candidates = [];
        const seen = new Set();

        // 1. Спочатку ті, хто за графіком сьогодні
        for (const s of shifts) {
            if (s.name && !seen.has(s.name) && !blockedSet.has(s.name)) {
                seen.add(s.name);
                const emp = allEmployees.find(e => e.name === s.name);
                candidates.push({
                    name: s.name,
                    fullName: emp?.fullName || s.name,
                    onShift: true,
                    shiftLabel: s.start && s.end ? `${s.start} - ${s.end}` : 'Сьогодні на зміні'
                });
            }
        }

        // 2. Решта активних співробітників магазину
        for (const e of allEmployees) {
            if (e.name && !seen.has(e.name)) {
                seen.add(e.name);
                candidates.push({
                    name: e.name,
                    fullName: e.fullName || e.name,
                    onShift: false,
                    shiftLabel: 'Команда магазину'
                });
            }
        }

        // За замовчуванням НЕ обираємо нікого, щоб співробітник обов'язково клікнув своє ім'я
        selectedReopenName = '';

        if (candidates.length === 0) {
            listEl.innerHTML = `
                <div class="p-3 text-center text-xs text-gray-400 bg-gray-50 dark:bg-[#2C2C2E] rounded-xl border border-gray-200 dark:border-gray-700">
                    Співробітників не знайдено. Введіть ваше ім'я нижче:
                </div>
            `;
        } else {
            listEl.innerHTML = candidates.map((c) => {
                const targetName = c.fullName || c.name;
                const isSelected = false;
                const initials = targetName.split(' ').map(p => p[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
                return `
                    <button type="button" onclick="window.selectReopenEmployee('${targetName}')"
                        data-reopen-name="${targetName}"
                        class="reopen-emp-item w-full p-2.5 rounded-xl border text-left flex items-center justify-between transition-all active:scale-[0.99] bg-gray-50/70 dark:bg-[#2C2C2E]/60 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600">
                        <div class="flex items-center gap-2.5">
                            <div class="w-8 h-8 rounded-full bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold text-xs flex items-center justify-center flex-shrink-0">
                                ${initials || '👤'}
                            </div>
                            <div>
                                <div class="text-xs font-bold text-gray-900 dark:text-white leading-tight">
                                    ${targetName}
                                </div>
                                <div class="text-[10px] text-gray-500 dark:text-gray-400">
                                    ${c.onShift ? '🟢 ' : ''}${c.shiftLabel}
                                </div>
                            </div>
                        </div>
                        <div class="reopen-check text-emerald-600 dark:text-emerald-400 font-black text-sm hidden">
                            ✓
                        </div>
                    </button>
                `;
            }).join('');

            const singleEmp = getSingleActiveShiftEmployee();
            if (singleEmp) {
                window.selectReopenEmployee(singleEmp.fullName || singleEmp.name);
            }
        }
    }

    updateReopenSubmitButton();
    modal.classList.remove('hidden');
};

window.closeReopenStoreModal = function (forceClose = false) {
    if (terminalState.isMandatoryReopen && !forceClose) {
        showToast("Обов'язково оберіть себе зі списку та натисніть «Відкрити»!", "warning");
        return;
    }
    const modal = document.getElementById('termReopenModal');
    if (modal) modal.classList.add('hidden');
};

window.selectReopenEmployee = function (name) {
    triggerHaptic();
    selectedReopenName = name;

    const customInput = document.getElementById('termReopenCustomName');
    if (customInput) customInput.value = '';

    // Оновлюємо класи підсвітки
    const items = document.querySelectorAll('.reopen-emp-item');
    items.forEach(el => {
        const isMatch = el.dataset.reopenName === name;
        if (isMatch) {
            el.className = 'reopen-emp-item w-full p-2.5 rounded-xl border text-left flex items-center justify-between transition-all active:scale-[0.99] bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500 shadow-sm ring-2 ring-emerald-500';
            el.querySelector('.reopen-check')?.classList.remove('hidden');
            const avatar = el.querySelector('div > div:first-child');
            if (avatar) avatar.className = 'w-8 h-8 rounded-full bg-emerald-500 text-white font-bold text-xs flex items-center justify-center flex-shrink-0';
        } else {
            el.className = 'reopen-emp-item w-full p-2.5 rounded-xl border text-left flex items-center justify-between transition-all active:scale-[0.99] bg-gray-50/70 dark:bg-[#2C2C2E]/60 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600';
            el.querySelector('.reopen-check')?.classList.add('hidden');
            const avatar = el.querySelector('div > div:first-child');
            if (avatar) avatar.className = 'w-8 h-8 rounded-full bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold text-xs flex items-center justify-center flex-shrink-0';
        }
    });

    updateReopenSubmitButton();
};

window.onReopenCustomNameInput = function (val) {
    selectedReopenName = (val && val.trim()) ? val.trim() : '';
    // Знімаємо виділення зі списку
    const items = document.querySelectorAll('.reopen-emp-item');
    items.forEach(el => {
        el.className = 'reopen-emp-item w-full p-2.5 rounded-xl border text-left flex items-center justify-between transition-all active:scale-[0.99] bg-gray-50/70 dark:bg-[#2C2C2E]/60 border-gray-200 dark:border-gray-700';
        el.querySelector('.reopen-check')?.classList.add('hidden');
        const avatar = el.querySelector('div > div:first-child');
        if (avatar) avatar.className = 'w-8 h-8 rounded-full bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold text-xs flex items-center justify-center flex-shrink-0';
    });
    updateReopenSubmitButton();
};

function updateReopenSubmitButton() {
    const btn = document.getElementById('termReopenSubmitBtn');
    const btnText = document.getElementById('termReopenSubmitBtnText');
    if (!btn || !btnText) return;

    if (selectedReopenName) {
        btnText.innerText = `Відкрити: ${selectedReopenName}`;
        btn.disabled = false;
        btn.classList.remove('opacity-50', 'cursor-not-allowed');
    } else {
        btnText.innerText = `👤 Оберіть себе зі списку`;
        btn.disabled = true;
        btn.classList.add('opacity-50', 'cursor-not-allowed');
    }
}

window.submitStoreReopen = async function () {
    triggerHaptic();
    if (!terminalState.store?._id) return;

    const customName = document.getElementById('termReopenCustomName')?.value?.trim();
    const openedBy = selectedReopenName || customName;

    if (!openedBy) {
        showToast("Будь ласка, оберіть своє ім'я зі списку або введіть його!", "warning");
        return;
    }

    const btn = document.getElementById('termReopenSubmitBtn');
    const oldHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span>⏳</span> <span>Відправка...</span>';
    }

    try {
        const res = await postJson('/api/terminal/alarm/reopen', {
            storeId: terminalState.store._id,
            openedBy
        });

        if (res && res.success) {
            terminalState.isMandatoryReopen = false;
            terminalState.lastReopenNagTime = 0;
            closeDesktopNotifications();
            updateTerminalTabTitleAlert('normal');
            showToast(res.message || "Відкриття успішно надіслано в Telegram! ✅", 'success');
            window.closeReopenStoreModal(true);
            await loadAlarmStatus(terminalState.store._id);
        } else {
            showToast(res?.message || "Помилка відправки", 'error');
        }
    } catch (e) {
        console.error("submitStoreReopen error:", e);
        showToast("Помилка зв'язку", 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = oldHtml;
        }
    }
};

window.confirmStoreReopen = function () {
    window.openReopenStoreModal();
};

// 10. Позначення чек-ліста з міжтермінальною синхронізацією
window.toggleChecklistItem = async function (itemId, checklistType) {
    triggerHaptic();
    const store = terminalState.store;
    if (!store) return;

    if (!terminalState.checklistsProgress) terminalState.checklistsProgress = { morning: {}, evening: {} };
    if (!terminalState.checklistsProgress[checklistType]) terminalState.checklistsProgress[checklistType] = {};

    const activeProgress = terminalState.checklistsProgress[checklistType];
    const willBeChecked = !activeProgress[itemId];
    const timeStr = new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });

    // Оптимістичне локальне оновлення
    if (willBeChecked) {
        activeProgress[itemId] = { checked: true, time: timeStr };
        showToast("Пункт чек-ліста виконано", "success");
    } else {
        delete activeProgress[itemId];
        showToast("Пункт відновлено", "info");
    }

    // Резервне збереження в localStorage
    const todayStr = new Date().toISOString().split('T')[0];
    const savedKey = `shifter_checklist_${store._id}_${todayStr}_${checklistType}`;
    try {
        localStorage.setItem(savedKey, JSON.stringify(activeProgress));
    } catch (e) { }

    renderChecklists(store);

    // Миттєва синхронізація через BroadcastChannel (між сусідніми вкладками/вікнами)
    try {
        if (terminalSyncChannel) {
            terminalSyncChannel.postMessage({
                type: 'checklist_update',
                storeId: store._id,
                checklistType,
                items: activeProgress
            });
        }
    } catch (e) { }

    // Збереження в базі даних для синхронізації між різними пристроями/терміналами
    try {
        const res = await postJson('/api/terminal/checklist/toggle', {
            storeId: store._id,
            type: checklistType,
            itemId,
            checked: willBeChecked
        });
        if (res && res.success && res.items) {
            terminalState.checklistsProgress[checklistType] = res.items;
            localStorage.setItem(savedKey, JSON.stringify(res.items));
            renderChecklists(store);
        }
    } catch (err) {
        console.warn("Помилка відправки статусу чек-ліста:", err);
    }
};

// Відображення сьогоднішнього статусу складу
function renderStockTodayStatus(item) {
    const el = document.getElementById('termStockTodayStatus');
    if (!el) return;
    if (item && item.time) {
        el.innerHTML = `<span>✅ Склад уже перераховано о <b>${item.time}</b> (${item.countedBy})</span><button type="button" onclick="window.openStockHistoryModal()" class="text-blue-600 dark:text-blue-400 font-bold hover:underline">Деталі</button>`;
        el.classList.remove('hidden');
    } else {
        el.classList.add('hidden');
    }
    checkClosingReminders();
}

// Показ попереднього (вчорашнього) перерахунку складу поруч та підстановка в 1 клік
function renderPreviousStockCount(prev) {
    const box = document.getElementById('termStockPrevBox');
    const headerEl = document.getElementById('termStockPrevHeader');
    const contentEl = document.getElementById('termStockPrevContent');
    const iconEl = document.getElementById('termStockPrevToggleIcon');
    if (!box || !headerEl || !contentEl) return;

    if (!prev || !prev.content) {
        box.classList.add('hidden');
        return;
    }

    box.classList.remove('hidden');
    headerEl.innerText = `Минулий перерахунок (${prev.date || 'раніше'} о ${prev.time || '--:--'} • ${prev.countedBy || 'СЕ'})`;
    contentEl.innerText = prev.content;

    if (terminalState.isPrevStockExpanded) {
        contentEl.classList.remove('hidden');
        if (iconEl) iconEl.innerText = '▼';
    } else {
        contentEl.classList.add('hidden');
        if (iconEl) iconEl.innerText = '▶';
    }
}

window.togglePrevStockPreview = function () {
    triggerHaptic();
    terminalState.isPrevStockExpanded = !terminalState.isPrevStockExpanded;
    renderPreviousStockCount(terminalState.previousStockCount);
};

window.copyPreviousStockToInput = function () {
    triggerHaptic();
    const prev = terminalState.previousStockCount;
    if (!prev || !prev.content) return;

    const textEl = document.getElementById('termStockText');
    if (!textEl) return;

    if (textEl.value.trim() && textEl.value.trim() !== prev.content.trim()) {
        if (!confirm("Замінити поточний текст у полі на шаблон минулого перерахунку?")) return;
    }

    textEl.value = prev.content;
    textEl.focus();
    showToast("Шаблон минулого перерахунку підставлено! Оновіть цифри 📋", "success");
};

// Відображення сьогоднішнього / останнього статусу каси (разом із розбіжністю, якщо вона була)
function renderCashTodayStatus(item) {
    const el = document.getElementById('termCashTodayStatus');
    if (!el) return;
    if (item && item.time) {
        const typeName = item.type === 'encashment' ? 'Інкасація' : 'Каса';
        const diff = Number(item.difference || 0);
        const hasDiscrepancy = diff !== 0;
        const isToday = item.isToday !== false;
        const whenPrefix = isToday ? 'Сьогодні' : `Останній (${item.date || 'раніше'})`;
        const statusIcon = hasDiscrepancy ? (diff < 0 ? '❗️' : '⚠️') : '✅';

        let diffBadgeHtml = '';
        if (hasDiscrepancy) {
            const sign = diff > 0 ? `+${diff.toLocaleString('uk-UA')}` : diff.toLocaleString('uk-UA');
            const diffBadgeStyle = diff < 0
                ? 'bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-200 border-rose-300 dark:border-rose-700'
                : 'bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700';
            diffBadgeHtml = `<span class="px-1.5 py-0.5 rounded-md border font-mono font-black text-[10px] ${diffBadgeStyle}" title="Розбіжність останнього перерахунку">${sign} грн</span>`;
        }

        if (hasDiscrepancy) {
            el.className = diff < 0
                ? "text-[10px] p-2 rounded-xl bg-rose-50/85 dark:bg-rose-950/35 border border-rose-200/80 dark:border-rose-800/60 text-rose-800 dark:text-rose-200 font-medium mb-2 flex items-center justify-between gap-2 flex-wrap"
                : "text-[10px] p-2 rounded-xl bg-amber-50/85 dark:bg-amber-950/35 border border-amber-200/80 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 font-medium mb-2 flex items-center justify-between gap-2 flex-wrap";
        } else {
            el.className = "text-[10px] p-2 rounded-xl bg-blue-50/80 dark:bg-blue-950/30 border border-blue-200/60 dark:border-blue-800/50 text-blue-700 dark:text-blue-300 font-medium mb-2 flex items-center justify-between gap-2 flex-wrap";
        }

        el.innerHTML = `
            <span>${statusIcon} ${whenPrefix}: <b>${typeName} о ${item.time}</b> (${item.countedBy})</span>
            <span class="inline-flex items-center gap-1.5">
                <span class="font-bold font-mono text-blue-600 dark:text-blue-400">${Number(item.totalCounted || 0).toLocaleString('uk-UA')} грн</span>
                ${diffBadgeHtml}
            </span>
        `;
        el.classList.remove('hidden');
    } else {
        el.classList.add('hidden');
    }
    checkClosingReminders();
}

// Розумне нагадування перед закриттям магазину (за 45 хв до closeTime)
function checkClosingReminders() {
    const store = terminalState.store;
    if (!store) return;

    const bannerEl = document.getElementById('termClosingReminderBanner');
    const titleEl = document.getElementById('termClosingReminderTitle');
    const badgesEl = document.getElementById('termClosingReminderBadges');

    const closeTimeStr = store.closeTime || '22:00';
    if (!closeTimeStr.includes(':')) return;

    const kievTimeStr = new Date().toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kiev', hour: '2-digit', minute: '2-digit', hour12: false });
    const [nowH, nowM] = kievTimeStr.split(':').map(Number);
    const [closeH, closeM] = closeTimeStr.split(':').map(Number);

    const nowMinutes = nowH * 60 + nowM;
    const closeMinutes = closeH * 60 + closeM;
    const minsUntilClose = closeMinutes - nowMinutes;

    // Вікно нагадування: за 45 хвилин до закриття і до 15 хвилин після закриття
    const isClosingWindow = minsUntilClose <= 45 && minsUntilClose >= -15;

    // Перевіряємо виконання 3 обов'язкових вечірніх пунктів
    const eveningItems = getStoreChecklistItems(store, 'evening');
    const eveningProg = getStoreChecklistProgress(store, 'evening');
    const isEveningChecklistDone = eveningItems.length > 0 && eveningItems.every(i => Boolean(eveningProg[i.id]));
    const isCashDone = Boolean(terminalState.latestCashToday && terminalState.latestCashToday.time);
    const isStockDone = Boolean(terminalState.latestStockToday && terminalState.latestStockToday.time);

    const setCardHighlight = (cardId, badgeId, shouldHighlight) => {
        const card = document.getElementById(cardId);
        const badge = document.getElementById(badgeId);
        if (card) {
            if (shouldHighlight) {
                card.classList.add('ring-2', 'ring-amber-400', 'dark:ring-amber-500');
            } else {
                card.classList.remove('ring-2', 'ring-amber-400', 'dark:ring-amber-500');
            }
        }
        if (badge) {
            badge.classList.toggle('hidden', !shouldHighlight);
        }
    };

    setCardHighlight('termCashCard', 'termCashClosingBadge', isClosingWindow && !isCashDone);
    setCardHighlight('termStockCard', 'termStockClosingBadge', isClosingWindow && !isStockDone);
    setCardHighlight('termChecklistCard', 'termChecklistClosingBadge', isClosingWindow && !isEveningChecklistDone);

    if (!bannerEl || !titleEl || !badgesEl) return;

    const missing = [];
    if (!isCashDone) missing.push({ key: 'cash', label: '💵 Каса не здана' });
    if (!isStockDone) missing.push({ key: 'stock', label: '📦 Склад не перераховано' });
    if (!isEveningChecklistDone) {
        const doneCount = eveningItems.filter(i => Boolean(eveningProg[i.id])).length;
        missing.push({ key: 'checklist', label: `🌙 Вечірній чек-ліст (${doneCount}/${eveningItems.length})` });
    }

    if (isClosingWindow && missing.length > 0) {
        bannerEl.classList.remove('hidden');
        if (minsUntilClose > 0) {
            titleEl.innerText = `⏰ До закриття зміни (${closeTimeStr}) залишилось ${minsUntilClose} хв! Не забудьте виконати:`;
        } else {
            titleEl.innerText = `⏰ Час закриття зміни (${closeTimeStr}) настав! Залишилось виконати:`;
        }

        badgesEl.innerHTML = missing.map(m => `
            <button type="button" onclick="window.focusClosingCard('${m.key}')" class="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1C1C1E] border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 text-[11px] font-extrabold shadow-2xs hover:bg-amber-100 dark:hover:bg-amber-900/50 active:scale-95 transition-all">
                ${m.label} →
            </button>
        `).join('');

        // Одноразовий звуковий сигнал за 30 хв до закриття
        if (minsUntilClose <= 30 && minsUntilClose >= 0) {
            const todayKey = new Date().toISOString().split('T')[0];
            if (terminalState.closingSoundPlayedDate !== todayKey) {
                terminalState.closingSoundPlayedDate = todayKey;
                playTerminalSound('notification');
            }
        }
    } else {
        bannerEl.classList.add('hidden');
    }
}

window.focusClosingCard = function (target) {
    triggerHaptic();
    if (target === 'checklist') {
        window.switchTermChecklistTab('evening');
        document.getElementById('termChecklistCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (target === 'stock') {
        document.getElementById('termStockCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        document.getElementById('termStockText')?.focus();
    } else if (target === 'cash') {
        document.getElementById('termCashCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
};

// 11. Заповнення селектів авторів (список активних на зміні) із збереженням обраного значення
function populateAuthorSelects(employees) {
    const cashSelect = document.getElementById('termCashAuthorSelect');
    const stockSelect = document.getElementById('termStockAuthorSelect');
    const transferSelect = document.getElementById('termStockTransferAuthorSelect');
    const handoverSelect = document.getElementById('termHandoverAuthorSelect');

    const prevCashAuthor = cashSelect?.value || '';
    const prevStockAuthor = stockSelect?.value || '';
    const prevTransferAuthor = transferSelect?.value || '';
    const prevHandoverAuthor = handoverSelect?.value || '';

    const activeEmployees = (employees || []).filter(e => e.status !== 'blocked');
    const blockedSet = new Set((employees || []).filter(e => e.status === 'blocked').map(e => e.name));
    const shifts = (terminalState.terminalData?.todayShifts || []).filter(s => !blockedSet.has(s.name));
    const names = shifts.length > 0 ? shifts.map(s => s.name) : activeEmployees.map(e => e.name);

    const optionsHtml = '<option value="">👤 Оберіть співробітника...</option>' +
        names.map(name => {
            const emp = employees ? employees.find(e => e.name === name) : null;
            const full = emp ? (emp.fullName || emp.name) : name;
            return `<option value="${name}">${full}</option>`;
        }).join('');

    if (cashSelect) {
        cashSelect.innerHTML = optionsHtml;
        if (prevCashAuthor && names.includes(prevCashAuthor)) cashSelect.value = prevCashAuthor;
    }
    if (stockSelect) {
        stockSelect.innerHTML = optionsHtml;
        if (prevStockAuthor && names.includes(prevStockAuthor)) stockSelect.value = prevStockAuthor;
    }
    if (transferSelect) {
        transferSelect.innerHTML = optionsHtml;
        if (prevTransferAuthor && names.includes(prevTransferAuthor)) transferSelect.value = prevTransferAuthor;
    }
    if (handoverSelect) {
        handoverSelect.innerHTML = optionsHtml;
        if (prevHandoverAuthor && names.includes(prevHandoverAuthor)) handoverSelect.value = prevHandoverAuthor;
    }

    autoSelectSingleAuthor();
}

// ========================================================
// 12. ПОКУПЮРНИК (КАСА ТА ІНКАСАЦІЯ) + АВТОЗБЕРЕЖЕННЯ ЧЕРНЕТКИ
// ========================================================

function getCashDraftKey() {
    const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId') || 'default';
    return `shifter_cash_draft_${storeId}`;
}

function parseCashCalculatorValue(raw) {
    if (raw === null || raw === undefined) return 0;
    const str = String(raw).replace(/,/g, '.').replace(/\s+/g, '');
    if (!str) return 0;
    const tokens = str.match(/[+-]?\d+(?:\.\d+)?/g);
    if (!tokens || tokens.length === 0) return 0;
    const sum = tokens.reduce((acc, tok) => acc + (parseFloat(tok) || 0), 0);
    return Math.max(0, Math.round(sum * 100) / 100);
}

window.applyEncashCalculatorResult = function () {
    const input = document.getElementById('termEncashTargetInput');
    if (!input) return;
    const val = parseCashCalculatorValue(input.value);
    input.value = val > 0 ? String(val) : '';
    window.calculateCashTotals();
};

window.handleEncashTargetKeydown = function (e) {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        return;
    }
    if (e.key === 'Enter' || e.key === '=') {
        e.preventDefault();
        window.applyEncashCalculatorResult();
    }
};

function saveCashDraft() {
    try {
        const encashTarget = document.getElementById('termEncashTargetInput')?.value || '';
        const hasBills = Object.values(terminalState.denominationsCount || {}).some(c => Number(c) > 0);
        const hasExpected = (terminalState.expectedAmounts || []).some(r => Number(r.amount) > 0 || (r.label && r.label !== 'X-звіт за сьогодні')) || (terminalState.expectedAmounts || []).length > 1;
        const hasEncashTarget = parseCashCalculatorValue(encashTarget) > 0;

        const hasDraftData = hasBills || hasExpected || hasEncashTarget;
        const draftBadge = document.getElementById('termCashDraftBadge');
        if (draftBadge) {
            draftBadge.classList.toggle('hidden', !hasDraftData);
        }

        if (hasDraftData) {
            const draft = {
                activeTab: terminalState.activeTab,
                denominationsCount: terminalState.denominationsCount,
                expectedAmounts: terminalState.expectedAmounts,
                nextExpectedId: terminalState.nextExpectedId,
                encashTarget,
                updatedAt: Date.now()
            };
            localStorage.setItem(getCashDraftKey(), JSON.stringify(draft));
        } else {
            localStorage.removeItem(getCashDraftKey());
        }
    } catch (e) {
        console.warn("saveCashDraft error:", e);
    }
}

function loadCashDraft() {
    try {
        const raw = localStorage.getItem(getCashDraftKey());
        const inputs = document.querySelectorAll('.cash-input');
        const encashInput = document.getElementById('termEncashTargetInput');
        const draftBadge = document.getElementById('termCashDraftBadge');

        if (!raw) {
            inputs.forEach(inp => inp.value = '');
            if (encashInput) encashInput.value = '';
            terminalState.denominationsCount = {};
            terminalState.expectedAmounts = [{ id: 1, label: 'X-звіт за сьогодні', amount: 0 }];
            terminalState.nextExpectedId = 2;
            if (draftBadge) draftBadge.classList.add('hidden');
            renderExpectedRows();
            calculateCashTotals();
            return;
        }

        const draft = JSON.parse(raw);
        terminalState.denominationsCount = draft.denominationsCount || {};
        inputs.forEach(inp => {
            const denom = Number(inp.dataset.denom);
            const cnt = Number(terminalState.denominationsCount[denom]) || 0;
            inp.value = cnt > 0 ? cnt : '';
        });

        if (Array.isArray(draft.expectedAmounts) && draft.expectedAmounts.length > 0) {
            terminalState.expectedAmounts = draft.expectedAmounts;
            const maxId = draft.expectedAmounts.reduce((m, r) => Math.max(m, Number(r.id) || 0), 1);
            terminalState.nextExpectedId = Math.max(Number(draft.nextExpectedId) || 2, maxId + 1);
        } else {
            terminalState.expectedAmounts = [{ id: 1, label: 'X-звіт за сьогодні', amount: 0 }];
            terminalState.nextExpectedId = 2;
        }

        if (encashInput) {
            encashInput.value = draft.encashTarget || '';
        }

        renderExpectedRows();

        if (draft.activeTab === 'encashment' || draft.activeTab === 'cash') {
            window.switchTermCashTab(draft.activeTab, true);
        } else {
            calculateCashTotals();
        }
    } catch (e) {
        console.warn("loadCashDraft error:", e);
    }
}

function clearCashDraft() {
    try {
        localStorage.removeItem(getCashDraftKey());
        const draftBadge = document.getElementById('termCashDraftBadge');
        if (draftBadge) draftBadge.classList.add('hidden');
    } catch (e) { }
}

function getDenomBadgeStyle(denom) {
    switch (denom) {
        case 2000: return 'bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800/60';
        case 1000: return 'bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800/60';
        case 500: return 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60';
        case 200: return 'bg-pink-100 dark:bg-pink-900/40 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-800/60';
        case 100: return 'bg-yellow-100 dark:bg-yellow-900/40 text-yellow-800 dark:text-yellow-300 border-yellow-200 dark:border-yellow-800/60';
        case 50: return 'bg-fuchsia-100 dark:bg-fuchsia-900/40 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-200 dark:border-fuchsia-800/60';
        case 20: return 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60';
        default: return 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';
    }
}

function initCashCalculator() {
    const rowsContainer = document.getElementById('termDenominationsRows');
    if (!rowsContainer) return;

    rowsContainer.dataset.initialized = "true";

    rowsContainer.innerHTML = DENOMINATIONS.map(denom => `
        <div class="grid grid-cols-12 items-center text-xs py-0.5 px-1 rounded-lg hover:bg-gray-50 dark:hover:bg-[#2C2C2E] transition-colors">
            <div class="col-span-4 font-bold font-mono flex items-center">
                <span class="inline-flex items-center justify-center min-w-[54px] px-1.5 py-0.5 rounded-md border text-[11px] font-extrabold ${getDenomBadgeStyle(denom)}">
                    ${denom} ₴
                </span>
            </div>
            <div class="col-span-4 text-center px-1">
                <input type="number" min="0" data-denom="${denom}" value="" placeholder="0" 
                    oninput="window.calculateCashTotals()" 
                    onkeydown="window.handleCashInputKey(event, ${denom})"
                    onwheel="this.blur()"
                    class="cash-input no-spin w-full py-0.5 px-1 text-center font-bold font-mono bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-xs">
            </div>
            <div class="col-span-4 text-right font-mono font-bold text-gray-900 dark:text-gray-200 text-[11px]" id="subtotal-${denom}">
                0 грн
            </div>
        </div>
    `).join('');

    loadCashDraft();
}

// Перемикання між вкладками «Каса» та «Інкасація»
window.switchTermCashTab = function (tab, silent = false) {
    if (!silent) triggerHaptic();
    terminalState.activeTab = tab;

    const cashBtn = document.getElementById('termTabCashBtn');
    const encashBtn = document.getElementById('termTabEncashBtn');
    const cashExpectedSec = document.getElementById('termCashExpectedSection');
    const encashExpectedSec = document.getElementById('termEncashExpectedSection');
    const submitBtn = document.getElementById('termSubmitCashBtn');
    const countedLabel = document.getElementById('termCountedLabel');
    const totalCountedText = document.getElementById('termTotalCountedText');

    if (tab === 'cash') {
        if (cashBtn) cashBtn.className = "flex-1 py-1.5 text-xs font-extrabold rounded-lg transition-all shadow-sm bg-white dark:bg-[#1C1C1E] text-blue-600 dark:text-blue-400";
        if (encashBtn) encashBtn.className = "flex-1 py-1.5 text-xs font-extrabold rounded-lg transition-all text-gray-500 hover:text-gray-900 dark:hover:text-white";
        cashExpectedSec?.classList.remove('hidden');
        encashExpectedSec?.classList.add('hidden');
        if (countedLabel) countedLabel.innerText = "Пораховано в касі:";
        if (totalCountedText) {
            totalCountedText.className = "text-lg font-black text-blue-600 dark:text-blue-400";
        }
        if (submitBtn) {
            submitBtn.className = "flex-1 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:opacity-95 text-white font-extrabold text-xs rounded-xl shadow-md shadow-blue-500/20 active:scale-95 transition-all flex items-center justify-center gap-1.5";
            submitBtn.innerHTML = `<span>💾</span> <span>Зберегти касу та в TG</span>`;
        }
    } else {
        if (encashBtn) encashBtn.className = "flex-1 py-1.5 text-xs font-extrabold rounded-lg transition-all shadow-sm bg-white dark:bg-[#1C1C1E] text-purple-600 dark:text-purple-400";
        if (cashBtn) cashBtn.className = "flex-1 py-1.5 text-xs font-extrabold rounded-lg transition-all text-gray-500 hover:text-gray-900 dark:hover:text-white";
        cashExpectedSec?.classList.add('hidden');
        encashExpectedSec?.classList.remove('hidden');
        if (countedLabel) countedLabel.innerText = "Зібрано в інкасацію:";
        if (totalCountedText) {
            totalCountedText.className = "text-lg font-black text-purple-600 dark:text-purple-400";
        }
        if (submitBtn) {
            submitBtn.className = "flex-1 py-2.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:opacity-95 text-white font-extrabold text-xs rounded-xl shadow-md shadow-purple-500/20 active:scale-95 transition-all flex items-center justify-center gap-1.5";
            submitBtn.innerHTML = `<span>💼</span> <span>Зберегти інкасацію та в TG</span>`;
        }
    }

    calculateCashTotals();
};

// Зручний перехід між номіналами через Enter/Tab та блокування зміни кількості стрілочками
window.handleCashInputKey = function (e, currentDenom) {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        return;
    }
    if (e.key === 'Enter') {
        e.preventDefault();
        const inputs = Array.from(document.querySelectorAll('.cash-input'));
        const index = inputs.findIndex(inp => Number(inp.dataset.denom) === currentDenom);
        if (index !== -1 && index + 1 < inputs.length) {
            inputs[index + 1].focus();
            inputs[index + 1].select();
        }
    }
};

// Підрахунок сум купюр
window.calculateCashTotals = function () {
    let totalCounted = 0;
    const inputs = document.querySelectorAll('.cash-input');

    inputs.forEach(input => {
        const denom = Number(input.dataset.denom);
        const count = parseInt(input.value) || 0;
        const subtotal = count * denom;
        totalCounted += subtotal;

        const subtotalEl = document.getElementById(`subtotal-${denom}`);
        if (subtotalEl) {
            subtotalEl.innerText = `${subtotal.toLocaleString('uk-UA')} грн`;
        }

        terminalState.denominationsCount[denom] = count;
    });

    const totalEl = document.getElementById('termTotalCountedText');
    if (totalEl) totalEl.innerText = `${totalCounted.toLocaleString('uk-UA')} грн`;

    // 1) Якщо це Каса — рахуємо очікувану суму та різницю за звітами
    if (terminalState.activeTab === 'cash') {
        let totalExpected = 0;
        terminalState.expectedAmounts.forEach(row => {
            totalExpected += (Number(row.amount) || 0);
        });

        const totalExpEl = document.getElementById('termTotalExpectedText');
        if (totalExpEl) totalExpEl.innerText = `${totalExpected.toLocaleString('uk-UA')} грн`;

        const diff = totalCounted - totalExpected;
        const diffBadge = document.getElementById('termDifferenceBadge');

        if (diffBadge) {
            if (diff === 0) {
                diffBadge.className = "px-2 py-0.5 rounded-lg text-xs font-black bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300";
                diffBadge.innerText = "0 грн ✅ Каса зійшлася";
            } else if (diff > 0) {
                diffBadge.className = "px-2 py-0.5 rounded-lg text-xs font-black bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300";
                diffBadge.innerText = `+${diff.toLocaleString('uk-UA')} грн (Надлишок)`;
            } else {
                diffBadge.className = "px-2 py-0.5 rounded-lg text-xs font-black bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300";
                diffBadge.innerText = `${diff.toLocaleString('uk-UA')} грн (Нестача ⚠️)`;
            }
        }
    } else {
        // 2) Якщо це Інкасація — рахуємо прогрес від цільової суми до збору та виділяємо різницю
        const targetInput = document.getElementById('termEncashTargetInput');
        const rawTargetStr = String(targetInput?.value || '').trim();
        const target = parseCashCalculatorValue(rawTargetStr);

        const calcHintBadge = document.getElementById('termEncashCalcHintBadge');
        const staticLabel = document.getElementById('termEncashTargetStaticLabel');
        const isExpression = /[+-]/.test(rawTargetStr.replace(/^[+-]/, ''));
        if (calcHintBadge) {
            if (isExpression && target > 0) {
                calcHintBadge.innerText = `🧮 = ${target.toLocaleString('uk-UA')} грн`;
                calcHintBadge.classList.remove('hidden');
                if (staticLabel) staticLabel.classList.add('hidden');
            } else {
                calcHintBadge.classList.add('hidden');
                if (staticLabel) staticLabel.classList.remove('hidden');
            }
        }

        const targetDisplay = document.getElementById('termEncashTargetDisplay');
        if (targetDisplay) targetDisplay.innerText = `${target.toLocaleString('uk-UA')} грн`;

        const countedDisplay = document.getElementById('termEncashCountedDisplay');
        if (countedDisplay) countedDisplay.innerText = `${totalCounted.toLocaleString('uk-UA')} грн`;

        const diffBox = document.getElementById('termEncashDiffBox');
        const diffLabel = document.getElementById('termEncashDiffLabel');
        const statusBadge = document.getElementById('termEncashStatusBadge');
        const progressBar = document.getElementById('termEncashProgressBar');

        if (target <= 0) {
            if (diffBox) {
                diffBox.className = "p-2.5 rounded-xl bg-gray-100 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700 flex items-center justify-between transition-all";
            }
            if (diffLabel) {
                diffLabel.className = "text-xs font-extrabold text-gray-600 dark:text-gray-300";
                diffLabel.innerText = "Різниця:";
            }
            if (statusBadge) {
                statusBadge.className = "text-xs font-black text-gray-500 dark:text-gray-400";
                statusBadge.innerText = "Вкажіть суму для контролю";
            }
            if (progressBar) {
                progressBar.style.width = '0%';
                progressBar.className = "bg-gradient-to-r from-purple-500 to-indigo-500 h-full w-0 transition-all duration-300";
            }
        } else {
            const diff = totalCounted - target;
            const pct = Math.min(100, Math.round((totalCounted / target) * 100));
            if (progressBar) progressBar.style.width = `${pct}%`;

            if (diff === 0) {
                if (diffBox) {
                    diffBox.className = "p-2.5 rounded-xl bg-emerald-100/90 dark:bg-emerald-950/60 border-2 border-emerald-400 dark:border-emerald-700 flex items-center justify-between shadow-sm transition-all";
                }
                if (diffLabel) {
                    diffLabel.className = "text-xs font-black text-emerald-800 dark:text-emerald-300";
                    diffLabel.innerText = "✅ Зійшлося точно:";
                }
                if (statusBadge) {
                    statusBadge.className = "text-sm font-black font-mono text-emerald-700 dark:text-emerald-300";
                    statusBadge.innerText = "0 грн (100%)";
                }
                if (progressBar) {
                    progressBar.className = "bg-gradient-to-r from-emerald-500 to-green-500 h-full transition-all duration-300";
                }
            } else if (diff < 0) {
                if (diffBox) {
                    diffBox.className = "p-2.5 rounded-xl bg-amber-100/90 dark:bg-amber-950/60 border-2 border-amber-400 dark:border-amber-700 flex items-center justify-between shadow-sm transition-all";
                }
                if (diffLabel) {
                    diffLabel.className = "text-xs font-black text-amber-900 dark:text-amber-300";
                    diffLabel.innerText = "⏳ Ще докласти:";
                }
                if (statusBadge) {
                    statusBadge.className = "text-sm font-black font-mono text-amber-800 dark:text-amber-200";
                    statusBadge.innerText = `${Math.abs(diff).toLocaleString('uk-UA')} грн (${pct}%)`;
                }
                if (progressBar) {
                    progressBar.className = "bg-gradient-to-r from-amber-500 to-orange-500 h-full transition-all duration-300";
                }
            } else {
                if (diffBox) {
                    diffBox.className = "p-2.5 rounded-xl bg-rose-100/90 dark:bg-rose-950/60 border-2 border-rose-400 dark:border-rose-700 flex items-center justify-between shadow-sm transition-all";
                }
                if (diffLabel) {
                    diffLabel.className = "text-xs font-black text-rose-800 dark:text-rose-300";
                    diffLabel.innerText = "⚠️ Зайве (перебір):";
                }
                if (statusBadge) {
                    statusBadge.className = "text-sm font-black font-mono text-rose-700 dark:text-rose-300";
                    statusBadge.innerText = `+${diff.toLocaleString('uk-UA')} грн`;
                }
                if (progressBar) {
                    progressBar.className = "bg-gradient-to-r from-rose-500 to-red-600 h-full transition-all duration-300";
                }
            }
        }
    }

    saveCashDraft();
};

// 13. Мульти-ввід очікуваних сум (кілька днів/звітів)
function renderExpectedRows() {
    const container = document.getElementById('termExpectedRowsContainer');
    if (!container) return;

    container.innerHTML = terminalState.expectedAmounts.map((row, idx) => `
        <div class="flex items-center gap-1.5">
            <input type="text" value="${row.label}" oninput="window.updateExpectedRowLabel(${row.id}, this.value)" placeholder="Напр.: X-звіт або Розмін" class="flex-1 p-1 text-[11px] bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 rounded-lg outline-none font-medium">
            <input type="text" inputmode="decimal" value="${row.rawExpr !== undefined ? row.rawExpr : (row.amount || '')}"
                oninput="window.updateExpectedRowAmount(${row.id}, this.value)"
                onblur="window.finalizeExpectedRowAmount(${row.id}, this)"
                onkeydown="if(event.key==='Enter'||event.key==='='){event.preventDefault();window.finalizeExpectedRowAmount(${row.id}, this);}"
                placeholder="Сума (111+222)" class="w-28 p-1 text-right text-[11px] font-mono font-bold bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 rounded-lg outline-none">
            ${terminalState.expectedAmounts.length > 1 ? `
                <button onclick="window.removeExpectedAmountRow(${row.id})" class="text-red-500 hover:text-red-700 px-1 text-xs font-bold">✕</button>
            ` : ''}
        </div>
    `).join('');
}

window.addExpectedAmountRow = function () {
    triggerHaptic();
    const count = terminalState.expectedAmounts.length + 1;
    terminalState.expectedAmounts.push({
        id: terminalState.nextExpectedId++,
        label: `X-звіт день ${count}`,
        amount: 0
    });
    renderExpectedRows();
    calculateCashTotals();
};

window.removeExpectedAmountRow = function (id) {
    triggerHaptic();
    terminalState.expectedAmounts = terminalState.expectedAmounts.filter(r => r.id !== id);
    renderExpectedRows();
    calculateCashTotals();
};

window.updateExpectedRowLabel = function (id, val) {
    const r = terminalState.expectedAmounts.find(x => x.id === id);
    if (r) r.label = val;
    saveCashDraft();
};

window.updateExpectedRowAmount = function (id, val) {
    const r = terminalState.expectedAmounts.find(x => x.id === id);
    if (r) {
        r.rawExpr = val;
        r.amount = parseCashCalculatorValue(val);
    }
    calculateCashTotals();
};

window.finalizeExpectedRowAmount = function (id, inputEl) {
    const r = terminalState.expectedAmounts.find(x => x.id === id);
    if (!r) return;
    const sum = parseCashCalculatorValue(inputEl ? inputEl.value : r.rawExpr);
    r.amount = sum;
    delete r.rawExpr;
    if (inputEl) inputEl.value = sum > 0 ? String(sum) : '';
    calculateCashTotals();
};

// 14. Очищення форми покупюрника
window.resetCashCountInputs = function () {
    triggerHaptic();
    if (!confirm("Очистити всі введені суми та купюри?")) return;

    document.querySelectorAll('.cash-input').forEach(i => i.value = '');
    const encashTarget = document.getElementById('termEncashTargetInput');
    if (encashTarget) encashTarget.value = '';

    terminalState.denominationsCount = {};
    terminalState.expectedAmounts = [{ id: 1, label: 'X-звіт за сьогодні', amount: 0 }];
    terminalState.nextExpectedId = 2;
    clearCashDraft();
    renderExpectedRows();
    calculateCashTotals();
    showToast("Форму та чернетку очищено", "info");
};

// 15. Збереження перерахунку каси / інкасації
window.submitCashCount = async function () {
    triggerHaptic();
    const store = terminalState.store;
    if (!store) return showToast("Магазин не визначено", "error");

    const authorSelect = document.getElementById('termCashAuthorSelect');
    let countedBy = authorSelect?.value;
    if (!countedBy) {
        const singleEmp = getSingleActiveShiftEmployee();
        if (singleEmp) {
            countedBy = singleEmp.name;
            if (authorSelect) authorSelect.value = singleEmp.name;
        }
    }
    if (!countedBy) {
        return showToast("Будь ласка, оберіть співробітника, який проводив перерахунок", "warning");
    }

    let totalCounted = 0;
    const denominations = {};
    const inputs = document.querySelectorAll('.cash-input');
    inputs.forEach(i => {
        const denom = Number(i.dataset.denom);
        const count = parseInt(i.value) || 0;
        if (count > 0) {
            denominations[denom] = count;
        }
        totalCounted += count * denom;
    });

    let totalExpected = 0;
    let expectedAmounts = [];
    let difference = 0;

    if (terminalState.activeTab === 'cash') {
        terminalState.expectedAmounts.forEach(r => totalExpected += (Number(r.amount) || 0));
        difference = totalCounted - totalExpected;
        expectedAmounts = terminalState.expectedAmounts;
    } else {
        const targetInput = document.getElementById('termEncashTargetInput');
        const targetVal = parseCashCalculatorValue(targetInput?.value);
        totalExpected = targetVal;
        difference = targetVal > 0 ? (totalCounted - targetVal) : 0;
        expectedAmounts = targetVal > 0 ? [{ id: 1, label: 'Ціль інкасації', amount: targetVal }] : [];
    }

    const payload = {
        storeId: store._id,
        type: terminalState.activeTab,
        countedBy,
        denominations,
        totalCounted,
        expectedAmounts,
        totalExpected,
        difference
    };

    try {
        const res = await postJson('/api/terminal/cash-count', payload);
        if (res && res.success) {
            const title = terminalState.activeTab === 'encashment' ? 'Інкасацію збережено' : 'Перерахунок каси збережено';
            showToast(`${title} та надіслано в Telegram!`, 'success');

            terminalState.latestCashToday = {
                type: terminalState.activeTab,
                countedBy,
                isToday: true,
                time: new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }),
                totalCounted: Number(totalCounted),
                totalExpected: Number(totalExpected || 0),
                difference: Number(difference || 0)
            };
            terminalState.lastCashCount = terminalState.latestCashToday;
            renderCashTodayStatus(terminalState.latestCashToday);

            try {
                if (terminalSyncChannel && store?._id) {
                    terminalSyncChannel.postMessage({
                        type: 'cash_update',
                        storeId: store._id,
                        cash: terminalState.latestCashToday
                    });
                }
            } catch (e) { }
        } else {
            showToast(res?.message || 'Помилка збереження', 'error');
        }
    } catch (e) {
        showToast("Помилка при збереженні", "error");
    }
};

// 16. Збереження перерахунку складу
window.submitStockCount = async function () {
    triggerHaptic();
    const store = terminalState.store;
    if (!store) return showToast("Магазин не визначено", "error");

    const textEl = document.getElementById('termStockText');
    const content = textEl?.value?.trim();
    if (!content) {
        return showToast("Введіть дані перерахунку складу", "warning");
    }

    const authorSelect = document.getElementById('termStockAuthorSelect');
    let countedBy = authorSelect?.value;
    if (!countedBy) {
        const singleEmp = getSingleActiveShiftEmployee();
        if (singleEmp) {
            countedBy = singleEmp.name;
            if (authorSelect) authorSelect.value = singleEmp.name;
        }
    }
    if (!countedBy) {
        return showToast("Оберіть співробітника (СЕ), який заповнив перерахунок", "warning");
    }

    try {
        const res = await postJson('/api/terminal/stock-count', {
            storeId: store._id,
            countedBy,
            content
        });

        if (res && res.success) {
            textEl.value = '';
            showToast("Перерахунок складу збережено та надіслано в Telegram!", "success");

            terminalState.latestStockToday = {
                countedBy,
                time: new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }),
                preview: content.slice(0, 80)
            };
            renderStockTodayStatus(terminalState.latestStockToday);

            try {
                if (terminalSyncChannel && store?._id) {
                    terminalSyncChannel.postMessage({
                        type: 'stock_update',
                        storeId: store._id,
                        stock: terminalState.latestStockToday
                    });
                }
            } catch (e) { }
        } else {
            showToast(res?.message || 'Помилка збереження', 'error');
        }
    } catch (e) {
        showToast("Помилка збереження складу", "error");
    }
};

// 17. Історія каси та інкасацій (Модалка)
window.openCashHistoryModal = async function () {
    triggerHaptic();
    const modal = document.getElementById('cashHistoryModal');
    const container = document.getElementById('cashHistoryListContainer');
    if (!modal || !container) return;

    modal.classList.remove('hidden');
    container.innerHTML = `<div class="text-center text-xs text-gray-400 py-6">Завантаження...</div>`;

    try {
        const storeId = terminalState.store?._id;
        const res = await fetchJson(`/api/terminal/cash-count/history?storeId=${storeId}`);
        if (res && res.history && res.history.length > 0) {
            container.innerHTML = res.history.map(item => {
                const dateStr = new Date(item.createdAt).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' });
                const isEncash = item.type === 'encashment';
                const typeBadge = isEncash
                    ? `<span class="px-2 py-0.5 rounded bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-bold text-[10px]">Інкасація</span>`
                    : `<span class="px-2 py-0.5 rounded bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 font-bold text-[10px]">Каса</span>`;

                let statusBadge = '';
                if (!isEncash) {
                    statusBadge = item.difference === 0
                        ? `<span class="text-green-600 dark:text-green-400 font-bold text-xs">0 грн ✅</span>`
                        : `<span class="text-red-500 font-bold text-xs">${item.difference > 0 ? '+' : ''}${item.difference.toLocaleString('uk-UA')} грн ⚠️</span>`;
                } else if (item.totalExpected > 0) {
                    if (item.difference === 0) {
                        statusBadge = `<span class="px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 font-black text-xs">Ціль: ${item.totalExpected.toLocaleString('uk-UA')} грн (0 грн ✅)</span>`;
                    } else if (item.difference < 0) {
                        statusBadge = `<span class="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 font-black text-xs">Ціль: ${item.totalExpected.toLocaleString('uk-UA')} грн (${item.difference.toLocaleString('uk-UA')} грн ⏳)</span>`;
                    } else {
                        statusBadge = `<span class="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 font-black text-xs">Ціль: ${item.totalExpected.toLocaleString('uk-UA')} грн (+${item.difference.toLocaleString('uk-UA')} грн ⚠️)</span>`;
                    }
                }

                let expectedHtml = '';
                if (!isEncash && Array.isArray(item.expectedAmounts) && item.expectedAmounts.length > 0) {
                    expectedHtml = `
                        <div class="flex flex-wrap gap-1 pt-1">
                            ${item.expectedAmounts.map(r => `
                                <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-gray-100 dark:bg-[#1C1C1E] text-[10px] text-gray-600 dark:text-gray-300">
                                    <span>📑 ${r.label || 'X-звіт за сьогодні'}:</span>
                                    <span class="font-bold font-mono">${Number(r.amount || 0).toLocaleString('uk-UA')} грн</span>
                                </span>
                            `).join('')}
                        </div>
                    `;
                }

                let denomHtml = '';
                if (item.denominations) {
                    const dObj = (item.denominations instanceof Map)
                        ? Object.fromEntries(item.denominations)
                        : item.denominations;
                    const entries = Object.entries(dObj)
                        .filter(([_, count]) => Number(count) > 0)
                        .sort((a, b) => Number(b[0]) - Number(a[0]));
                    if (entries.length > 0) {
                        denomHtml = `
                            <div class="mt-2 pt-1.5 border-t border-gray-200/50 dark:border-gray-700/50">
                                <div class="text-[10px] text-gray-500 dark:text-gray-400 font-semibold mb-1">Купюри:</div>
                                <div class="flex flex-wrap gap-1">
                                    ${entries.map(([denom, count]) => `
                                        <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 font-mono text-[10px] text-gray-700 dark:text-gray-300 shadow-2xs">
                                            <span class="font-bold text-blue-600 dark:text-blue-400">${denom} грн</span>: <span class="font-bold">${count} шт</span>
                                        </span>
                                    `).join('')}
                                </div>
                            </div>
                        `;
                    }
                }

                return `
                    <div class="p-3 rounded-xl bg-gray-50 dark:bg-[#2C2C2E] border border-gray-100 dark:border-gray-800 space-y-1.5 text-xs">
                        <div class="flex justify-between items-center">
                            <div class="flex items-center gap-2">
                                ${typeBadge}
                                <span class="font-bold text-gray-800 dark:text-gray-200">${item.countedBy}</span>
                            </div>
                            <span class="text-gray-400 font-mono text-[10px]">${dateStr}</span>
                        </div>
                        <div class="flex justify-between items-baseline pt-1 border-t border-gray-200/50 dark:border-gray-700/50">
                            <span class="font-mono text-base font-extrabold text-blue-600 dark:text-blue-400">${item.totalCounted.toLocaleString('uk-UA')} грн</span>
                            ${statusBadge}
                        </div>
                        ${expectedHtml}
                        ${denomHtml}
                    </div>
                `;
            }).join('');
        } else {
            container.innerHTML = `<div class="text-center text-xs text-gray-400 py-6">Історія перерахунків порожня</div>`;
        }
    } catch (e) {
        container.innerHTML = `<div class="text-center text-xs text-red-500 py-6">Не вдалося завантажити історію</div>`;
    }
};

window.closeCashHistoryModal = function () {
    document.getElementById('cashHistoryModal')?.classList.add('hidden');
};

// 18. Історія складу (Модалка)
window.openStockHistoryModal = async function () {
    triggerHaptic();
    const modal = document.getElementById('stockHistoryModal');
    const container = document.getElementById('stockHistoryListContainer');
    if (!modal || !container) return;

    modal.classList.remove('hidden');
    container.innerHTML = `<div class="text-center text-xs text-gray-400 py-6">Завантаження...</div>`;

    try {
        const storeId = terminalState.store?._id;
        const res = await fetchJson(`/api/terminal/stock-count/history?storeId=${storeId}`);
        if (res && res.history && res.history.length > 0) {
            container.innerHTML = res.history.map(item => {
                const dateStr = new Date(item.createdAt).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' });
                return `
                    <div class="p-3 rounded-xl bg-gray-50 dark:bg-[#2C2C2E] border border-gray-100 dark:border-gray-800 space-y-2 text-xs">
                        <div class="flex justify-between items-center">
                            <span class="font-bold text-gray-800 dark:text-gray-200">👤 ${item.countedBy}</span>
                            <span class="text-gray-400 font-mono text-[10px]">${dateStr}</span>
                        </div>
                        <div class="p-2 rounded-lg bg-white dark:bg-[#1C1C1E] border border-gray-100 dark:border-gray-800 text-xs font-mono whitespace-pre-wrap text-gray-700 dark:text-gray-300">
${item.content}
                        </div>
                    </div>
                `;
            }).join('');
        } else {
            container.innerHTML = `<div class="text-center text-xs text-gray-400 py-6">Історія складу порожня</div>`;
        }
    } catch (e) {
        container.innerHTML = `<div class="text-center text-xs text-red-500 py-6">Не вдалося завантажити історію</div>`;
    }
};

window.closeStockHistoryModal = function () {
    document.getElementById('stockHistoryModal')?.classList.add('hidden');
};

// 19. Авторизація терміналу (Вхід на ПК)
function showTerminalLoginModal() {
    document.getElementById('terminalLoginModal')?.classList.remove('hidden');
}

function hideTerminalLoginModal() {
    document.getElementById('terminalLoginModal')?.classList.add('hidden');
}

window.submitTerminalLogin = async function () {
    triggerHaptic();
    const code = document.getElementById('termInputStoreCode')?.value?.trim();
    const pin = document.getElementById('termInputPin')?.value?.trim();

    if (!code || !pin) {
        return showToast("Введіть код точки та PIN-код", "warning");
    }

    try {
        const res = await postJson('/api/terminal/login', { code, pin });
        if (res && res.success) {
            localStorage.setItem('shifter_terminal_storeId', res.store._id);
            localStorage.setItem('shifter_terminal_storeCode', res.store.code);
            hideTerminalLoginModal();
            showToast(`Підключено: ${res.store.name}`, 'success');
            await loadTerminalData(res.store._id, res.store.code, true);
        } else {
            showToast(res?.message || "Невірний код чи PIN", "error");
        }
    } catch (e) {
        showToast("Помилка авторизації ПК", "error");
    }
};

window.terminalLogout = function () {
    triggerHaptic();
    if (!confirm("Вийти з цього магазину на цьому комп'ютері?")) return;
    localStorage.removeItem('shifter_terminal_storeId');
    localStorage.removeItem('shifter_terminal_storeCode');
    showTerminalLoginModal();
    showToast("ПК відключено від магазину", "info");
};

window.terminalRefresh = function () {
    triggerHaptic();
    if (terminalState.store?._id) {
        loadTerminalData(terminalState.store._id, null, true);
        loadAlarmStatus(terminalState.store._id);
        showToast("Дані оновлено", "info");
    }
};

window.cancelTerminalLogin = function () {
    triggerHaptic();
    document.getElementById('terminalLoginModal')?.classList.add('hidden');
    window.exitTerminalMode();
};

window.toggleTerminalFullscreen = function () {
    triggerHaptic();
    if (!document.fullscreenElement) {
        if (document.documentElement.requestFullscreen) {
            document.documentElement.requestFullscreen().catch(() => { });
        }
        const icon = document.getElementById('termFullscreenIcon');
        if (icon) icon.innerText = '🗗';
    } else {
        if (document.exitFullscreen) {
            document.exitFullscreen().catch(() => { });
        }
        const icon = document.getElementById('termFullscreenIcon');
        if (icon) icon.innerText = '⛶';
    }
};

window.exitTerminalMode = function () {
    triggerHaptic();
    if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => { });
        const icon = document.getElementById('termFullscreenIcon');
        if (icon) icon.innerText = '⛶';
    }
    if (terminalState.pollingInterval) {
        clearInterval(terminalState.pollingInterval);
        terminalState.pollingInterval = null;
    }
    if (terminalState.clockInterval) {
        clearInterval(terminalState.clockInterval);
        terminalState.clockInterval = null;
    }

    localStorage.removeItem('shifter_viewMode');

    if (window.location.hash === '#terminal' || window.location.search.includes('terminal')) {
        history.replaceState(null, '', window.location.pathname);
    }

    if (state.currentUser && state.currentUser.role && state.currentUser.role !== 'Terminal' && state.currentUser.role !== 'Guest') {
        if (window.setMode) {
            window.setMode('list');
            return;
        }
    }

    state.currentUser = null;
    if (window.applyTerminalLayout) {
        window.applyTerminalLayout(false);
    }

    const appScreen = document.getElementById('appScreen');
    const loginScreen = document.getElementById('loginScreen');
    const termDiv = document.getElementById('terminal-container');

    if (termDiv) termDiv.classList.add('hidden');
    if (appScreen) appScreen.classList.add('hidden');
    if (loginScreen) {
        loginScreen.classList.remove('hidden');
    } else {
        window.location.href = '/';
    }
};

// ==========================================
// 19. ГРАФІК ЗМІН МАГАЗИНУ (МОДАЛЬНЕ ВІКНО)
// ==========================================

let terminalScheduleState = {
    year: null,
    month: null,
    data: null,
    loading: false
};

const monthNamesUa = [
    'Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
    'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'
];

function timeToDec(t) {
    if (!t || t === 'Відпустка' || t === 'Лікарняний' || t === 'Донорство' || t === 'DELETE') return 0;
    const [h, m] = t.split(':').map(Number);
    return h + ((m || 0) / 60);
}

const shiftColors = [
    'bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-200 border border-blue-200 dark:border-blue-800',
    'bg-purple-100 dark:bg-purple-900/40 text-purple-800 dark:text-purple-200 border border-purple-200 dark:border-purple-800',
    'bg-orange-100 dark:bg-orange-900/40 text-orange-800 dark:text-orange-200 border border-orange-200 dark:border-orange-800',
    'bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-200 border border-green-200 dark:border-green-800',
    'bg-pink-100 dark:bg-pink-900/40 text-pink-800 dark:text-pink-200 border border-pink-200 dark:border-pink-800',
    'bg-teal-100 dark:bg-teal-900/40 text-teal-800 dark:text-teal-200 border border-teal-200 dark:border-teal-800',
    'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800',
    'bg-yellow-100 dark:bg-yellow-900/40 text-yellow-800 dark:text-yellow-200 border border-yellow-200 dark:border-yellow-800',
    'bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800',
    'bg-cyan-100 dark:bg-cyan-900/40 text-cyan-800 dark:text-cyan-200 border border-cyan-200 dark:border-cyan-800'
];

const popularShiftsMap = {
    '10:00-19:00': 0, // blue
    '09:30-18:30': 3, // green
    '11:30-20:30': 2, // orange
    '12:00-21:00': 1, // purple
    '13:00-22:00': 6, // indigo
    '14:00-22:00': 9, // cyan
    '09:00-18:00': 5, // teal
    '08:00-17:00': 7, // yellow
    '10:30-19:30': 4, // pink
    '11:00-20:00': 8  // rose
};

function getTerminalShiftColorClass(start, end) {
    if (!start || !end) return 'bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200 border border-gray-200 dark:border-gray-700';

    const shiftKey = `${start}-${end}`;

    if (popularShiftsMap[shiftKey] !== undefined) {
        return shiftColors[popularShiftsMap[shiftKey]];
    }

    let hash = 5381;
    for (let i = 0; i < shiftKey.length; i++) {
        hash = (hash * 33) ^ shiftKey.charCodeAt(i);
    }

    const colorIndex = Math.abs(hash) % shiftColors.length;
    return shiftColors[colorIndex];
}

async function loadTerminalSchedule() {
    const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
    const container = document.getElementById('termScheduleBody');
    const monthLabel = document.getElementById('termSchedCurrentMonthLabel');
    const badge = document.getElementById('termSchedStoreBadge');

    if (monthLabel) {
        monthLabel.innerText = `${monthNamesUa[terminalScheduleState.month - 1]} ${terminalScheduleState.year}`;
    }
    if (badge && terminalState.store) {
        badge.innerText = terminalState.store.name || terminalState.store.code || '---';
    }

    if (container) {
        container.innerHTML = `
            <div class="text-center text-xs text-gray-400 py-16 flex flex-col items-center justify-center gap-2">
                <div class="w-7 h-7 border-2 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
                <span>Завантаження розкладу...</span>
            </div>
        `;
    }

    try {
        const res = await fetchJson(`/api/terminal/schedule?storeId=${storeId}&year=${terminalScheduleState.year}&month=${terminalScheduleState.month}`);
        if (res && res.success) {
            terminalScheduleState.data = res;
            renderTerminalScheduleTable(res);
        } else {
            if (container) container.innerHTML = `<div class="text-center text-xs text-red-500 py-16">${res?.message || 'Помилка завантаження графіку'}</div>`;
        }
    } catch (e) {
        if (container) container.innerHTML = `<div class="text-center text-xs text-red-500 py-16">Не вдалося завантажити розклад</div>`;
    }
}

function renderTerminalScheduleTable(data) {
    const container = document.getElementById('termScheduleBody');
    if (!container) return;

    const { store, year, month, daysInMonth, todayStr, employees = [], shifts = [], tasks = [] } = data;

    if (!employees || employees.length === 0) {
        container.innerHTML = `
            <div class="text-center text-xs text-gray-400 py-16">
                У цьому магазині поки немає доданих співробітників
            </div>
        `;
        return;
    }

    const monthStr = String(month).padStart(2, '0');
    const viewMonthStr = `${year}-${monthStr}`;
    const activeStoreId = store?._id || terminalState.store?._id;
    const openTime = store?.openTime || terminalState.store?.openTime || "10:00";
    const closeTime = store?.closeTime || terminalState.store?.closeTime || "22:00";
    const lunchMins = (store && store.lunch_duration_minutes !== undefined) ? store.lunch_duration_minutes : 60;
    const monthNorm = (store?.normHours && store.normHours[viewMonthStr]) || 0;
    const storeFte = (store && store.fte !== undefined) ? store.fte : 1;

    // 1. Фільтрація та сортування користувачів так само, як для СЕ в додатку (getUsersForView)
    const filteredUsers = employees.filter(u => {
        if (u.status !== 'blocked') return true;
        return shifts.some(s => s.name === u.name && s.date && s.date.startsWith(viewMonthStr));
    });

    const roleWeights = { 'SM': 1, 'SSE': 2, 'SE': 3, 'RRP': 4, 'Intern': 5 };
    const usersToShow = filteredUsers.sort((a, b) => {
        const orderA = (a.sortOrder !== undefined && a.sortOrder !== null) ? a.sortOrder : 999;
        const orderB = (b.sortOrder !== undefined && b.sortOrder !== null) ? b.sortOrder : 999;
        if (orderA !== orderB) return orderA - orderB;

        const wA = roleWeights[a.position] || 99;
        const wB = roleWeights[b.position] || 99;
        if (wA !== wB) return wA - wB;

        return (a.name || '').localeCompare(b.name || '');
    });

    // Розділяємо співробітників на основний штат (homeUsers) та гостей на підміні (guestUsers)
    const homeUsers = [];
    const guestUsers = [];

    usersToShow.forEach(user => {
        const userHomeStoreId = user.storeId ? (user.storeId._id || user.storeId) : null;
        const isGuest = userHomeStoreId && activeStoreId && String(userHomeStoreId) !== String(activeStoreId);

        if (isGuest) {
            const hasShiftHere = shifts.some(s =>
                s.name === user.name &&
                s.date && s.date.startsWith(viewMonthStr) &&
                String(s.storeId?._id || s.storeId || s.substituteStoreId) === String(activeStoreId)
            );
            if (hasShiftHere) {
                guestUsers.push(user);
            }
        } else {
            homeUsers.push(user);
        }
    });

    // Підрахунок загальних годин та норми магазину
    let storeTotalHours = 0;
    let storeTotalDonorHours = 0;
    let totalMonthShifts = 0;

    usersToShow.forEach(user => {
        const userHomeStoreId = user.storeId ? (user.storeId._id || user.storeId) : null;
        for (let d = 1; d <= daysInMonth; d++) {
            const ds = `${year}-${monthStr}-${String(d).padStart(2, '0')}`;
            const shift = shifts.find(s => s.date === ds && s.name === user.name);
            if (shift) {
                const sStoreId = shift.storeId ? (shift.storeId._id || shift.storeId) : userHomeStoreId;
                const countsForStore = !activeStoreId || (String(sStoreId) === String(activeStoreId)) || (String(shift.substituteStoreId) === String(activeStoreId));
                if (countsForStore) {
                    if (shift.start === 'Донорство') {
                        storeTotalDonorHours += 8;
                    } else if (shift.start !== 'Відпустка' && shift.start !== 'Лікарняний' && shift.start !== 'DELETE') {
                        let rawDur = timeToDec(shift.end) - timeToDec(shift.start);
                        if (rawDur < 0) rawDur += 24;
                        let dur = rawDur - (lunchMins / 60);
                        if (dur < 0) dur = 0;
                        storeTotalHours += dur;
                        totalMonthShifts++;
                    }
                }
            }
        }
    });

    let storeTotalNorm = 0;
    if (monthNorm > 0) {
        if (storeFte > 0) {
            storeTotalNorm = Math.round(monthNorm * storeFte);
        } else {
            storeTotalNorm = monthNorm * homeUsers.length;
        }
    }

    const formattedStoreTotalHours = parseFloat(storeTotalHours.toFixed(1));
    let storeHoursText = `<span class="text-gray-600 dark:text-gray-300">${formattedStoreTotalHours}</span>`;
    if (storeTotalDonorHours > 0) storeHoursText += `<span class="text-indigo-500 text-[8px] ml-0.5">+${storeTotalDonorHours}</span>`;
    if (storeTotalNorm > 0) storeHoursText += `<span class="text-gray-400 font-normal mx-0.5">\\</span><span class="text-gray-500">${storeTotalNorm}</span>`;

    let html = '<table class="w-full text-xs border-collapse">';

    // ================= HEADER =================
    html += '<thead class="sticky top-0 z-40">';
    html += '<tr class="h-10 border-b border-gray-100 dark:border-gray-800">';
    html += '<th class="sticky left-0 z-40 bg-[#F2F2F7] dark:bg-[#1C1C1E] px-2 text-left font-bold min-w-[120px] border-r border-gray-200 dark:border-gray-700 shadow-sm">Співробітник</th>';

    for (let d = 1; d <= daysInMonth; d++) {
        const dStr = `${year}-${monthStr}-${String(d).padStart(2, '0')}`;
        const isToday = dStr === todayStr;
        const dateObj = new Date(year, month - 1, d);
        const dayName = dateObj.toLocaleDateString('uk-UA', { weekday: 'short' });
        const isWeekend = dateObj.getDay() === 0 || dateObj.getDay() === 6;
        const isPast = dStr < todayStr;

        let bgClass = 'bg-white dark:bg-[#1C1C1E] text-gray-500 dark:text-gray-400';
        if (isPast) bgClass = 'bg-gray-100 text-gray-300 dark:bg-[#151515] dark:text-gray-600';
        else if (isWeekend) bgClass = 'bg-red-50 dark:bg-red-900/20 text-red-500';

        let thAttr = '';
        if (isToday) {
            bgClass = 'bg-blue-500 text-white shadow-md shadow-blue-500/30 rounded-t-lg transform scale-105 z-30 ring-2 ring-blue-500';
            thAttr = 'data-sched-today="true"';
        }

        html += `<th ${thAttr} class="px-1 text-center min-w-[40px] font-normal ${bgClass} border-r border-gray-100 dark:border-gray-800 relative group cursor-default">
            <div class="font-bold text-[13px]">${d}</div>
            <div class="text-[9px] opacity-80 uppercase">${dayName}</div>
        </th>`;
    }

    html += `<th class="sticky right-0 z-40 bg-[#F2F2F7] dark:bg-[#1C1C1E] px-2 text-center font-bold min-w-[80px] border-l border-gray-200 dark:border-gray-700 shadow-sm">Години</th>`;
    html += '</tr>';

    // --- Рядок 2: Кількість людей ---
    html += '<tr class="h-6 border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#202022]">';
    html += '<td class="sticky left-0 z-40 bg-[#F2F2F7] dark:bg-[#1C1C1E] px-2 text-[10px] text-gray-400 font-bold border-r border-gray-200 dark:border-gray-700 text-right">Людей:</td>';

    const openTimeDec = timeToDec(openTime);
    let closeTimeDec = timeToDec(closeTime);
    if (closeTimeDec <= 6) closeTimeDec += 24;

    for (let d = 1; d <= daysInMonth; d++) {
        const dStr = `${year}-${monthStr}-${String(d).padStart(2, '0')}`;
        const dayShifts = shifts.filter(s => s.date === dStr && s.start !== 'Відпустка' && s.start !== 'Лікарняний' && s.start !== 'Донорство' && s.start !== 'DELETE');

        const relevantShifts = activeStoreId
            ? dayShifts.filter(s => {
                let sStoreId = s.storeId?._id || s.storeId;
                if (!sStoreId) {
                    const u = employees.find(usr => usr.name === s.name);
                    sStoreId = u?.storeId?._id || u?.storeId;
                }
                return (sStoreId && String(sStoreId) === String(activeStoreId)) || (s.substituteStoreId && String(s.substituteStoreId) === String(activeStoreId));
            })
            : dayShifts;

        let openers = 0;
        let closers = 0;
        let shiftCountForValidation = 0;

        relevantShifts.forEach(s => {
            const startD = timeToDec(s.start);
            let endD = timeToDec(s.end);
            if (startD === 0 && endD === 0) return;

            shiftCountForValidation++;

            if (endD <= 6 && startD > endD) {
                endD += 24;
            } else if (endD === 0 && startD > 0) {
                endD = 24;
            }

            if (startD <= openTimeDec && endD > openTimeDec) openers++;
            if (endD >= closeTimeDec && startD < closeTimeDec) closers++;
        });

        const count = shiftCountForValidation > 0 ? shiftCountForValidation : relevantShifts.length;
        let badgeClass = "text-gray-500";
        let contentHtml = count > 0 ? count : '-';

        if (count > 0 && (openers < 1 || closers < 1)) {
            badgeClass = "bg-red-100 text-red-600 dark:bg-red-950/40 dark:text-red-400 font-bold";
            if (openers < 1 && closers < 1) {
                contentHtml = `<div class="flex items-center justify-center gap-0.5" title="Немає співробітників на відкриття (до ${openTime}) та закриття (після ${closeTime})"><span>${count}</span><span class="text-[8px]">⚠️</span></div>`;
            } else if (openers < 1) {
                contentHtml = `<div class="flex items-center justify-center gap-0.5" title="Немає співробітника на відкриття (до ${openTime})"><span>${count}</span><span class="text-[8px]">🌅</span></div>`;
            } else {
                contentHtml = `<div class="flex items-center justify-center gap-0.5" title="Немає співробітника на закриття (після ${closeTime})"><span>${count}</span><span class="text-[8px]">🌙</span></div>`;
            }
        } else if (count > 0) {
            badgeClass = "text-green-600 dark:text-green-400 font-medium";
            contentHtml = `<span title="Відкриття: ${openers}, Закриття: ${closers}">${count}</span>`;
        }

        html += `<td class="text-center border-r border-gray-100 dark:border-gray-800 text-[10px] ${badgeClass}">
            ${contentHtml}
        </td>`;
    }

    html += `<td class="sticky right-0 z-40 bg-[#F2F2F7] dark:bg-[#1C1C1E] border-l border-gray-200 dark:border-gray-700 text-center px-1 shadow-sm"><div class="flex items-center justify-center h-full text-[9px] font-bold whitespace-nowrap leading-tight">${storeHoursText}</div></td>`;
    html += '</tr>';
    html += '</thead>';

    // ================= BODY =================
    html += '<tbody>';

    homeUsers.forEach(user => {
        const shortName = getDisplayName(user);
        const safeUserFullName = (user.fullName || user.name || '').replace(/'/g, "\\'");
        const safeUserName = (user.name || '').replace(/'/g, "\\'");
        const safeAvatar = (user.avatar || '').replace(/'/g, "\\'");
        const blockedClass = user.status === 'blocked' ? 'opacity-50 grayscale' : '';
        const userHomeStoreId = user.storeId ? (user.storeId._id || user.storeId) : null;

        html += `<tr class="h-10 border-b border-gray-50 dark:border-gray-800/50 hover:bg-gray-50 dark:hover:bg-[#2C2C2E] transition-colors ${blockedClass}">`;
        html += `<td class="sticky left-0 z-30 bg-white dark:bg-[#1C1C1E] px-2 border-r border-gray-200 dark:border-gray-700 font-medium text-[11px] truncate max-w-[120px] shadow-sm" title="${user.fullName || user.name}">${shortName}</td>`;

        let totalHours = 0;
        let donorDays = 0;

        // Враховуємо години задач (як у таблиці СЕ)
        const userTasks = tasks.filter(t => t.name === user.name && t.includeHours && !t.isFullDay && t.date && t.date.startsWith(viewMonthStr));
        userTasks.forEach(t => {
            if (t.start && t.end) {
                let duration = timeToDec(t.end) - timeToDec(t.start);
                if (duration < 0) duration += 24;

                const shift = shifts.find(s => s.date === t.date && s.name === user.name);
                if (shift && shift.start !== 'Відпустка' && shift.start !== 'Лікарняний' && shift.start !== 'Донорство' && shift.start !== 'DELETE') {
                    let ts = timeToDec(t.start);
                    let te = timeToDec(t.end);
                    if (te < ts) te += 24;

                    let ss = timeToDec(shift.start);
                    let se = timeToDec(shift.end);
                    if (se < ss) se += 24;

                    const overlapStart = Math.max(ts, ss);
                    const overlapEnd = Math.min(te, se);
                    if (overlapEnd > overlapStart) {
                        duration -= (overlapEnd - overlapStart);
                    }
                }
                if (duration > 0) totalHours += duration;
            }
        });

        for (let d = 1; d <= daysInMonth; d++) {
            const ds = `${year}-${monthStr}-${String(d).padStart(2, '0')}`;
            const isToday = ds === todayStr;
            const isPast = ds < todayStr;

            const shift = shifts.find(s => s.date === ds && s.name === user.name);

            let sStart, sEnd;
            if (shift) {
                if (shift.start !== 'Відпустка' && shift.start !== 'Лікарняний' && shift.start !== 'Донорство' && shift.start !== 'DELETE') {
                    sStart = shift.start;
                    sEnd = shift.end;
                }
                if (shift.start === 'Донорство') donorDays++;
            }

            let duration = 0;
            let durStr = 0;
            if (sStart && sEnd) {
                let rawDur = timeToDec(sEnd) - timeToDec(sStart);
                if (rawDur < 0) rawDur += 24;
                duration = rawDur - (lunchMins / 60);
                if (duration < 0) duration = 0;
                totalHours += duration;
                durStr = parseFloat(duration.toFixed(1));
            }

            let badgeHtml = '';
            if (duration > 0) {
                badgeHtml = `<div class="absolute -top-1.5 -right-1.5 z-10 bg-white dark:bg-[#3A3A3C] text-black dark:text-white text-[8px] font-bold px-1 rounded-full shadow-sm border border-gray-200 dark:border-gray-600 flex items-center justify-center min-w-[14px] h-[14px] leading-none">${durStr}</div>`;
            }

            let cellClass = '';
            if (isPast) cellClass = 'bg-gray-50/50 dark:bg-[#121212] text-gray-300';
            if (isToday) cellClass = 'bg-blue-50/50 dark:bg-blue-900/20 border-x-2 border-blue-200 dark:border-blue-800 relative z-0';

            let content = '';
            if (shift) {
                const sStoreId = shift.storeId ? (shift.storeId._id || shift.storeId) : userHomeStoreId;
                const shouldRender = !activeStoreId || (String(sStoreId) === String(activeStoreId)) || (String(userHomeStoreId) === String(activeStoreId));

                if (shouldRender) {
                    const isSubstituteRender = activeStoreId && sStoreId && String(sStoreId) !== String(activeStoreId);
                    const isGuestRender = activeStoreId && String(sStoreId) === String(activeStoreId) && userHomeStoreId && String(userHomeStoreId) !== String(activeStoreId);

                    if (shift.start === 'Відпустка') {
                        content = `<div onclick="window.openShiftDetailsModal({ fullName: '${safeUserFullName}', userName: '${safeUserName}', avatar: '${safeAvatar}', date: '${ds}', start: 'Відпустка', shiftId: '${shift._id || ''}' })" class="cursor-pointer text-lg active:scale-95 transition-transform">🌴</div>`;
                    } else if (shift.start === 'Лікарняний') {
                        content = `<div onclick="window.openShiftDetailsModal({ fullName: '${safeUserFullName}', userName: '${safeUserName}', avatar: '${safeAvatar}', date: '${ds}', start: 'Лікарняний', shiftId: '${shift._id || ''}' })" class="cursor-pointer text-lg active:scale-95 transition-transform">💊</div>`;
                    } else if (shift.start === 'Донорство') {
                        content = `<div onclick="window.openShiftDetailsModal({ fullName: '${safeUserFullName}', userName: '${safeUserName}', avatar: '${safeAvatar}', date: '${ds}', start: 'Донорство', shiftId: '${shift._id || ''}' })" class="cursor-pointer text-lg active:scale-95 transition-transform">🩸</div>`;
                    } else {
                        const opacity = isPast ? 'opacity-50 grayscale' : '';

                        if (isSubstituteRender) {
                            const storeName = shift.storeId?.name || 'Інший магазин';
                            const safeStoreName = storeName.replace(/'/g, "\\'");
                            content = `<div onclick="window.openShiftDetailsModal({ fullName: '${safeUserFullName}', userName: '${safeUserName}', avatar: '${safeAvatar}', position: '${user.position || ''}', type: 'substitute', targetStoreName: '${safeStoreName}', date: '${ds}', start: '${shift.start}', end: '${shift.end}', duration: ${durStr}, lunchMins: ${lunchMins}, shiftId: '${shift._id || ''}' })" title="Підміна в магазині: ${storeName}" class="relative text-[9.5px] font-mono leading-tight bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-200 rounded px-1 py-0.5 shadow-sm border border-orange-300 dark:border-orange-800 cursor-pointer active:scale-95 ${opacity}">
                                <div class="text-[7.5px] font-sans font-bold truncate text-orange-700 dark:text-orange-300 leading-none mb-0.5 flex items-center justify-center gap-0.5">
                                    <span class="text-[8px] leading-none">📍</span>
                                    <span class="truncate">${storeName}</span>
                                </div>
                                <div class="leading-none font-bold">${shift.start}<br>${shift.end}</div>
                                ${badgeHtml}
                            </div>`;
                        } else {
                            const colorClass = getTerminalShiftColorClass(shift.start, shift.end);
                            const guestIndicator = isGuestRender ? '<div class="absolute -top-1.5 -left-1.5 z-10 text-[10px] filter drop-shadow-md">📍</div>' : '';
                            content = `<div onclick="window.openShiftDetailsModal({ fullName: '${safeUserFullName}', userName: '${safeUserName}', avatar: '${safeAvatar}', position: '${user.position || ''}', type: 'regular', date: '${ds}', start: '${shift.start}', end: '${shift.end}', duration: ${durStr}, lunchMins: ${lunchMins}, shiftId: '${shift._id || ''}' })" title="${user.fullName || user.name}&#10;⏰ ${shift.start} - ${shift.end} (${durStr} год)" class="relative text-[10px] font-mono leading-tight ${colorClass} rounded px-1 py-0.5 ${opacity} cursor-pointer active:scale-95">
                                ${guestIndicator}
                                ${shift.start}<br>${shift.end}
                                ${badgeHtml}
                            </div>`;
                        }
                    }
                }
            }

            const hasTask = tasks.some(t => t.name === user.name && t.date === ds && t.status !== 'completed');
            const taskHtml = hasTask ? '<div class="absolute top-0 left-0 z-10 text-[11px] drop-shadow-sm pointer-events-none">📌</div>' : '';

            html += `<td data-date="${ds}" data-name="${user.name}" class="shift-cell relative text-center p-0.5 border-r border-gray-100 dark:border-gray-800 ${cellClass} cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors">${taskHtml}${content}</td>`;
        }

        const formattedTotalHours = parseFloat(totalHours.toFixed(1));
        const donorHours = donorDays * 8;
        let hoursHtml = '';

        if (monthNorm > 0) {
            const diff = parseFloat((formattedTotalHours - monthNorm).toFixed(1));
            const diffClass = diff >= 0 ? "text-green-500" : "text-red-500";
            const diffSign = diff > 0 ? "+" : "";
            hoursHtml = `
                <div class="flex flex-col leading-none">
                    <span class="font-bold text-[11px]">${formattedTotalHours}${donorHours > 0 ? ` <span class="text-indigo-500">+${donorHours}</span>` : ''} <span class="text-gray-400 font-normal">/ ${monthNorm}</span></span>
                    <span class="text-[9px] ${diffClass} font-bold">${diffSign}${diff}</span>
                </div>
            `;
        } else if (donorHours > 0) {
            hoursHtml = `<div class="font-bold text-gray-500">${formattedTotalHours} <span class="text-indigo-500 text-[10px]">+${donorHours}</span></div>`;
        } else {
            hoursHtml = `<div class="font-bold text-gray-500">${formattedTotalHours}</div>`;
        }

        html += `<td class="sticky right-0 z-30 bg-white dark:bg-[#1C1C1E] border-l border-gray-200 dark:border-gray-700 text-center px-1 shadow-sm">${hoursHtml}</td>`;
        html += '</tr>';
    });

    // ================= UNIFIED GUESTS / SUBSTITUTES ROW =================
    if (guestUsers.length > 0) {
        let totalGuestsHours = 0;
        let totalGuestsShifts = 0;
        let guestCellsHtml = '';

        for (let d = 1; d <= daysInMonth; d++) {
            const ds = `${year}-${monthStr}-${String(d).padStart(2, '0')}`;
            const isToday = ds === todayStr;
            const isPast = ds < todayStr;

            let cellClass = '';
            if (isPast) cellClass = 'bg-gray-50/50 dark:bg-[#121212] text-gray-300';
            if (isToday) cellClass = 'bg-blue-50/50 dark:bg-blue-900/20 border-x-2 border-blue-200 dark:border-blue-800 relative z-0';

            const dayGuestItems = [];
            guestUsers.forEach(gUser => {
                const shift = shifts.find(s => s.date === ds && s.name === gUser.name);
                if (shift) {
                    const sStoreId = shift.storeId ? (shift.storeId._id || shift.storeId) : (gUser.storeId?._id || gUser.storeId);
                    if ((!activeStoreId || String(sStoreId) === String(activeStoreId) || String(shift.substituteStoreId) === String(activeStoreId)) && !['DELETE', 'Відпустка', 'Лікарняний', 'Донорство'].includes(shift.start)) {
                        dayGuestItems.push({ user: gUser, shift });
                    }
                }
            });

            if (dayGuestItems.length === 0) {
                guestCellsHtml += `<td data-date="${ds}" class="shift-cell relative text-center p-0.5 border-r border-gray-100 dark:border-gray-800/60 ${cellClass}"><span class="opacity-15 text-[8px] text-gray-400">·</span></td>`;
            } else {
                let badgesHtml = '<div class="flex flex-col gap-1 w-full justify-center">';
                dayGuestItems.forEach(item => {
                    let rawDur = timeToDec(item.shift.end) - timeToDec(item.shift.start);
                    if (rawDur < 0) rawDur += 24;
                    let dur = rawDur - (lunchMins / 60);
                    if (dur < 0) dur = 0;
                    totalGuestsHours += dur;
                    totalGuestsShifts++;

                    const durStr = parseFloat(dur.toFixed(1));
                    const gDisplayName = getDisplayName(item.user);
                    const parts = gDisplayName.split(' ');
                    const gShortName = parts.length > 1 ? `${parts[0]} ${parts[1][0]}.` : parts[0];
                    const gFullName = item.user.fullName || item.user.name;
                    const gHomeStoreName = item.user.storeId?.name || 'Інший магазин';

                    const opacity = isPast ? 'opacity-60 grayscale' : '';
                    const safeFullName = gFullName.replace(/'/g, "\\'");
                    const safeHomeStoreName = gHomeStoreName.replace(/'/g, "\\'");
                    const safeGUserName = (item.user.name || '').replace(/'/g, "\\'");
                    const safeGAvatar = (item.user.avatar || '').replace(/'/g, "\\'");

                    badgesHtml += `
                        <div data-date="${ds}"
                             data-name="${item.user.name}"
                             onclick="window.openShiftDetailsModal({
                                 fullName: '${safeFullName}',
                                 userName: '${safeGUserName}',
                                 shortName: '${gShortName}',
                                 avatar: '${safeGAvatar}',
                                 position: '${item.user.position || ''}',
                                 type: 'guest',
                                 homeStoreName: '${safeHomeStoreName}',
                                 date: '${ds}',
                                 start: '${item.shift.start}',
                                 end: '${item.shift.end}',
                                 duration: ${durStr},
                                 lunchMins: ${lunchMins},
                                 shiftId: '${item.shift._id || ''}'
                             })"
                             title="${gFullName}&#10;📍 Гість з: ${gHomeStoreName}&#10;⏰ ${item.shift.start} - ${item.shift.end} (${durStr} год)"
                             class="relative text-[9px] font-mono leading-tight bg-amber-100/90 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 rounded px-1 py-0.5 border border-amber-300 dark:border-amber-700/80 shadow-sm cursor-pointer hover:scale-105 active:scale-95 transition-transform ${opacity}">
                            <div class="text-[7.5px] font-sans font-bold truncate text-amber-800 dark:text-amber-300 leading-none mb-0.5 flex items-center justify-center">
                                <span class="truncate">${gShortName}</span>
                            </div>
                            <div class="leading-none font-bold">${item.shift.start}<br>${item.shift.end}</div>
                            <div class="absolute -top-1.5 -right-1.5 z-10 bg-amber-500 text-white text-[7.5px] font-bold px-1 rounded-full shadow-sm min-w-[13px] h-[13px] flex items-center justify-center leading-none">${durStr}</div>
                        </div>
                    `;
                });
                badgesHtml += '</div>';

                guestCellsHtml += `<td data-date="${ds}" class="shift-cell relative text-center p-0.5 border-r border-gray-100 dark:border-gray-800/60 ${cellClass}">${badgesHtml}</td>`;
            }
        }

        const guestHoursHtml = `
            <div class="flex flex-col items-center justify-center leading-tight">
                <span class="text-[7.5px] uppercase tracking-wider text-amber-700 dark:text-amber-400 font-bold">Підміни</span>
                <span class="font-bold text-amber-900 dark:text-amber-200 text-xs">${parseFloat(totalGuestsHours.toFixed(1))}</span>
                <span class="text-[8px] text-gray-400">${totalGuestsShifts} змін</span>
            </div>
        `;

        html += `<tr class="min-h-10 border-t-2 border-dashed border-amber-200 dark:border-amber-800/60 bg-[#FFFDF9] dark:bg-[#1A1816] transition-colors">`;
        html += `<td class="sticky left-0 z-30 bg-[#FFFDF9] dark:bg-[#1A1816] px-2 py-1.5 border-r border-amber-200 dark:border-amber-800/60 font-medium text-[11px] shadow-sm">
            <div class="flex items-center gap-1.5">
                <span class="text-sm">🤝</span>
                <div class="flex flex-col leading-tight">
                    <span class="font-bold text-amber-900 dark:text-amber-200">Підміни</span>
                    <span class="text-[8.5px] text-gray-400 font-normal">${guestUsers.length} співроб.</span>
                </div>
            </div>
        </td>`;
        html += guestCellsHtml;
        html += `<td class="sticky right-0 z-30 bg-[#FFFDF9] dark:bg-[#1A1816] border-l border-amber-200 dark:border-amber-800/60 text-center px-1 shadow-sm">${guestHoursHtml}</td>`;
        html += `</tr>`;
    }

    html += '</tbody></table>';
    container.innerHTML = html;

    // Оновлюємо статистику в підвалі
    const statsEl = document.getElementById('termSchedSummaryStats');
    if (statsEl) {
        statsEl.innerHTML = `Всього на місяць: <span class="text-blue-600 dark:text-blue-400 font-black">${totalMonthShifts}</span> змін • <span class="text-blue-600 dark:text-blue-400 font-black">${formattedStoreTotalHours}</span> год${storeTotalNorm > 0 ? ` / <span class="text-gray-500">${storeTotalNorm}</span> год` : ''}`;
    }

    // Автоматично прокручуємо до сьогодні, якщо дивимося поточний місяць
    const nowKiev = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kiev" }));
    if (year === nowKiev.getFullYear() && month === (nowKiev.getMonth() + 1)) {
        setTimeout(() => {
            const todayEl = container.querySelector('[data-sched-today="true"]');
            if (todayEl) {
                todayEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
            }
        }, 120);
    }
}

window.openTerminalScheduleModal = function () {
    triggerHaptic();
    const modal = document.getElementById('terminalScheduleModal');
    if (!modal) return;

    modal.classList.remove('hidden');

    if (!terminalScheduleState.year || !terminalScheduleState.month) {
        const nowKiev = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kiev" }));
        terminalScheduleState.year = nowKiev.getFullYear();
        terminalScheduleState.month = nowKiev.getMonth() + 1;
    }

    loadTerminalSchedule();
};

window.closeTerminalScheduleModal = function () {
    triggerHaptic();
    document.getElementById('terminalScheduleModal')?.classList.add('hidden');
};

window.changeTerminalScheduleMonth = function (delta) {
    triggerHaptic();
    terminalScheduleState.month += delta;
    if (terminalScheduleState.month > 12) {
        terminalScheduleState.month = 1;
        terminalScheduleState.year += 1;
    } else if (terminalScheduleState.month < 1) {
        terminalScheduleState.month = 12;
        terminalScheduleState.year -= 1;
    }
    loadTerminalSchedule();
};

window.jumpTerminalScheduleToToday = async function () {
    triggerHaptic();
    const nowKiev = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kiev" }));
    const currYear = nowKiev.getFullYear();
    const currMonth = nowKiev.getMonth() + 1;

    if (terminalScheduleState.year !== currYear || terminalScheduleState.month !== currMonth) {
        terminalScheduleState.year = currYear;
        terminalScheduleState.month = currMonth;
        await loadTerminalSchedule();
    }

    setTimeout(() => {
        const todayEl = document.querySelector('#termScheduleBody [data-sched-today="true"]');
        if (todayEl) {
            todayEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }
    }, 150);
};

// Закриття модалки розкладу по Esc
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const shiftDetails = document.getElementById('shiftDetailsModal');
        if (shiftDetails) {
            if (window.closeShiftDetailsModal) window.closeShiftDetailsModal();
            return;
        }
        const schedModal = document.getElementById('terminalScheduleModal');
        if (schedModal && !schedModal.classList.contains('hidden')) {
            window.closeTerminalScheduleModal();
        }
    }
});


// =========================================================================
// 20. ПІДСОРТ ТОВАРУ ЗІ СКЛАДУ (ПОРІВНЯННЯ EXCEL МАГАЗИН ↔ СКЛАД + НОРМИ)
// =========================================================================

const DEFAULT_CLIENT_IGNORE_KEYWORDS = ['[MM]', '[ММ]', 'Апгрейд', 'Агрейд', 'Upgrade', 'Послуга', 'Сервіс'];

let stockTransferState = {
    activeTab: 'compare',
    filter: 'bring',
    categoryFilter: 'all',
    shopData: null, // { fileName, warehouseName, items, ignoredCount }
    whData: null,   // { fileName, warehouseName, items, ignoredCount }
    uncheckedKeys: new Set(),
    customBringMap: {},
    computedRows: []
};

function getStockTransferCacheKey() {
    const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId') || 'default';
    return `shifter_stock_transfer_cache_${storeId}`;
}

function saveStockTransferCache() {
    try {
        const key = getStockTransferCacheKey();
        if (!stockTransferState.shopData && !stockTransferState.whData) {
            localStorage.removeItem(key);
            return;
        }
        localStorage.setItem(key, JSON.stringify({
            shopData: stockTransferState.shopData,
            whData: stockTransferState.whData,
            updatedAt: Date.now()
        }));
    } catch (e) { }
}

function loadStockTransferCache() {
    try {
        const raw = localStorage.getItem(getStockTransferCacheKey());
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.shopData || parsed.whData)) {
            stockTransferState.shopData = parsed.shopData || null;
            stockTransferState.whData = parsed.whData || null;
        }
    } catch (e) { }
}

function getStoreStockTransferSettings() {
    const raw = terminalState.store?.stockTransferSettings || {};
    return {
        defaultNorm: Number(raw.defaultNorm || 0),
        defaultMinBring: Math.max(1, Number(raw.defaultMinBring || 1)),
        ignoreZeroPrice: raw.ignoreZeroPrice !== undefined ? Boolean(raw.ignoreZeroPrice) : true,
        ignoreKeywords: Array.isArray(raw.ignoreKeywords)
            ? raw.ignoreKeywords
            : [...DEFAULT_CLIENT_IGNORE_KEYWORDS],
        ignoredKeys: Array.isArray(raw.ignoredKeys) ? raw.ignoredKeys : [],
        norms: Array.isArray(raw.norms) ? raw.norms : []
    };
}

function setStoreStockTransferSettings(newSettings) {
    if (!terminalState.store) terminalState.store = {};
    terminalState.store.stockTransferSettings = newSettings;
    const badge = document.getElementById('stockNormsCountBadge');
    if (badge) {
        badge.innerText = (newSettings?.norms || []).length;
    }
}

function isStockItemIgnoredClient(item, settings) {
    if (!item || !item.title) return true;
    if (Array.isArray(settings.ignoredKeys) && settings.ignoredKeys.includes(item.key)) {
        return true;
    }
    const lowerTitle = String(item.title || '').toLowerCase();
    for (const kw of (settings.ignoreKeywords || [])) {
        const cleanKw = String(kw || '').trim().toLowerCase();
        if (cleanKw && lowerTitle.includes(cleanKw)) {
            return true;
        }
    }
    if (settings.ignoreZeroPrice) {
        const p = Number(item.price || 0);
        if (!Number.isFinite(p) || p <= 0) return true;
    }
    return false;
}

window.openStockTransferModal = function (initialTab = null) {
    triggerHaptic();
    const modal = document.getElementById('termStockTransferModal');
    if (!modal) return;

    if (!stockTransferState.shopData && !stockTransferState.whData) {
        loadStockTransferCache();
    }
    loadStockRecountCache();

    populateAuthorSelects(terminalState.terminalData?.storeEmployees || []);
    const transferSelect = document.getElementById('termStockTransferAuthorSelect');
    if (transferSelect && !transferSelect.value) {
        const fallbackAuthor = document.getElementById('termStockAuthorSelect')?.value ||
            document.getElementById('termCashAuthorSelect')?.value || '';
        if (fallbackAuthor) transferSelect.value = fallbackAuthor;
    }

    const settings = getStoreStockTransferSettings();
    const badge = document.getElementById('stockNormsCountBadge');
    if (badge) badge.innerText = (settings.norms || []).length;

    modal.classList.remove('hidden');
    const targetTab = initialTab || stockTransferState.activeTab || 'compare';
    window.switchStockTransferTab(targetTab);
    updateStockDropZoneUI();
    window.renderStockTransferComparison();
};

window.closeStockTransferModal = function () {
    triggerHaptic();
    document.getElementById('termStockTransferModal')?.classList.add('hidden');
};

window.switchStockTransferTab = function (tab) {
    stockTransferState.activeTab = ['compare', 'recount', 'settings'].includes(tab) ? tab : 'compare';

    const tabCompare = document.getElementById('stockTransferTabCompare');
    const tabRecount = document.getElementById('stockTransferTabRecount');
    const tabSettings = document.getElementById('stockTransferTabSettings');
    const btnCompare = document.getElementById('btnStockTransferTabCompare');
    const btnRecount = document.getElementById('btnStockTransferTabRecount');
    const btnSettings = document.getElementById('btnStockTransferTabSettings');
    const footerCompare = document.getElementById('stockTransferFooterCompare');
    const footerRecount = document.getElementById('stockTransferFooterRecount');

    const activeBtnClass = "px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all bg-white dark:bg-[#2C2C2E] text-indigo-600 dark:text-indigo-400 shadow-2xs";
    const activeRecountBtnClass = "px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all bg-white dark:bg-[#2C2C2E] text-emerald-600 dark:text-emerald-400 shadow-2xs";
    const inactiveBtnClass = "px-3 py-1.5 rounded-lg text-xs font-bold transition-all text-gray-500 hover:text-gray-800 dark:hover:text-gray-200";

    tabCompare?.classList.add('hidden');
    tabRecount?.classList.add('hidden');
    tabSettings?.classList.add('hidden');
    if (btnCompare) btnCompare.className = inactiveBtnClass;
    if (btnRecount) btnRecount.className = inactiveBtnClass;
    if (btnSettings) btnSettings.className = inactiveBtnClass;

    if (stockTransferState.activeTab === 'compare') {
        tabCompare?.classList.remove('hidden');
        footerCompare?.classList.remove('hidden');
        footerRecount?.classList.add('hidden');
        if (btnCompare) btnCompare.className = activeBtnClass;
        window.renderStockTransferComparison();
    } else if (stockTransferState.activeTab === 'recount') {
        tabRecount?.classList.remove('hidden');
        footerCompare?.classList.add('hidden');
        footerRecount?.classList.remove('hidden');
        if (btnRecount) btnRecount.className = activeRecountBtnClass;
        // Якщо у вкладці перерахунку ще немає свого файлу, але в "Порівнянні" вже завантажено файл Магазину — підхоплюємо його
        if (!stockRecountState.fileData && stockTransferState.shopData) {
            stockRecountState.fileData = stockTransferState.shopData;
            saveStockRecountCache();
        }
        window.renderStockRecountView();
    } else {
        tabSettings?.classList.remove('hidden');
        footerCompare?.classList.remove('hidden');
        footerRecount?.classList.add('hidden');
        if (btnSettings) btnSettings.className = activeBtnClass;
        renderStockSettingsTab();
    }
};

window.handleStockDragOver = function (e, slot) {
    e.preventDefault();
    e.stopPropagation();
    const zone = document.getElementById(slot === 'shop' ? 'dropZoneShop' : 'dropZoneWarehouse');
    if (zone) {
        zone.classList.add('ring-2', 'ring-indigo-500', 'scale-[1.01]');
    }
};

window.handleStockDragLeave = function (e, slot) {
    e.preventDefault();
    e.stopPropagation();
    const zone = document.getElementById(slot === 'shop' ? 'dropZoneShop' : 'dropZoneWarehouse');
    if (zone) {
        zone.classList.remove('ring-2', 'ring-indigo-500', 'scale-[1.01]');
    }
};

window.handleStockFileDrop = async function (e, targetSlot) {
    e.preventDefault();
    e.stopPropagation();
    window.handleStockDragLeave(e, 'shop');
    window.handleStockDragLeave(e, 'warehouse');

    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;

    await processUploadedStockFiles(files, targetSlot);
};

window.handleStockFileInput = async function (e, targetSlot) {
    const files = Array.from(e.target?.files || []);
    e.target.value = '';
    if (files.length === 0) return;

    await processUploadedStockFiles(files, targetSlot);
};

async function uploadSingleStockExcel(file) {
    const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
    const fd = new FormData();
    fd.append('file', file);
    if (storeId) fd.append('storeId', storeId);

    const resp = await fetch('/api/terminal/stock-transfer/parse', {
        method: 'POST',
        body: fd
    });
    return await resp.json();
}

function guessIsWarehouseFile(parsedData) {
    const str = `${parsedData.warehouseName || ''} ${parsedData.fileName || ''}`.toLowerCase();
    return str.includes('online') || str.includes('склад') || str.includes('wh') || str.includes('warehouse') || str.includes('opt');
}

async function processUploadedStockFiles(files, targetSlot) {
    triggerHaptic();
    try {
        if (files.length >= 2) {
            showToast("Завантаження та аналіз 2 файлів...", "info");
            const [res1, res2] = await Promise.all([
                uploadSingleStockExcel(files[0]),
                uploadSingleStockExcel(files[1])
            ]);

            if (!res1?.success || !res2?.success) {
                return showToast(res1?.message || res2?.message || "Помилка читання файлів Excel", "error");
            }

            if (res2.stockTransferSettings) {
                setStoreStockTransferSettings(res2.stockTransferSettings);
            }

            // Якщо один із файлів схожий на склад (напр. містить "online" або "склад"), автоматично ставимо його у слот Складу
            const is1Wh = guessIsWarehouseFile(res1);
            const is2Wh = guessIsWarehouseFile(res2);

            if (is1Wh && !is2Wh) {
                stockTransferState.shopData = res2;
                stockTransferState.whData = res1;
            } else if (is2Wh && !is1Wh) {
                stockTransferState.shopData = res1;
                stockTransferState.whData = res2;
            } else if (targetSlot === 'warehouse') {
                stockTransferState.whData = res1;
                stockTransferState.shopData = res2;
            } else {
                stockTransferState.shopData = res1;
                stockTransferState.whData = res2;
            }

            saveStockTransferCache();
            updateStockDropZoneUI();
            window.renderStockTransferComparison();
            showToast("Обидва файли успішно порівняно!", "success");
        } else {
            const file = files[0];
            const res = await uploadSingleStockExcel(file);
            if (!res?.success) {
                return showToast(res?.message || "Не вдалося прочитати Excel", "error");
            }

            if (res.stockTransferSettings) {
                setStoreStockTransferSettings(res.stockTransferSettings);
            }

            if (targetSlot === 'warehouse') {
                stockTransferState.whData = res;
            } else {
                stockTransferState.shopData = res;
            }

            saveStockTransferCache();
            updateStockDropZoneUI();
            window.renderStockTransferComparison();
            showToast(`Завантажено: ${res.warehouseName || res.fileName}`, "success");
        }
    } catch (err) {
        showToast("Помилка при обробці Excel-файлу", "error");
    }
}

window.swapStockTransferFiles = function () {
    triggerHaptic();
    const tmp = stockTransferState.shopData;
    stockTransferState.shopData = stockTransferState.whData;
    stockTransferState.whData = tmp;
    saveStockTransferCache();
    updateStockDropZoneUI();
    window.renderStockTransferComparison();
    showToast("Файли Магазину та Складу поміняно місцями", "info");
};

window.clearStockTransferFiles = function () {
    triggerHaptic();
    stockTransferState.shopData = null;
    stockTransferState.whData = null;
    stockTransferState.uncheckedKeys.clear();
    stockTransferState.customBringMap = {};
    saveStockTransferCache();
    updateStockDropZoneUI();
    window.renderStockTransferComparison();
    showToast("Дані порівняння очищено", "info");
};

function updateStockDropZoneUI() {
    const shopTitle = document.getElementById('shopFileStatusTitle');
    const shopSub = document.getElementById('shopFileStatusSub');
    const shopBadge = document.getElementById('shopFileCountBadge');

    const whTitle = document.getElementById('whFileStatusTitle');
    const whSub = document.getElementById('whFileStatusSub');
    const whBadge = document.getElementById('whFileCountBadge');

    const settings = getStoreStockTransferSettings();

    if (stockTransferState.shopData) {
        const d = stockTransferState.shopData;
        const validItems = (d.items || []).filter(i => !isStockItemIgnoredClient(i, settings));
        const totalUnits = validItems.reduce((acc, x) => acc + Number(x.qty || 0), 0);
        if (shopTitle) shopTitle.innerText = `✅ ${d.warehouseName || d.fileName}`;
        if (shopSub) shopSub.innerText = `Файл: ${d.fileName} • Всього ${totalUnits} од.`;
        if (shopBadge) {
            shopBadge.innerText = `${validItems.length} поз.`;
            shopBadge.classList.remove('hidden');
        }
    } else {
        if (shopTitle) shopTitle.innerText = 'Перетягніть файл сюди або натисніть';
        if (shopSub) shopSub.innerText = 'Можна перетягнути одразу 2 файли (Магазин + Склад)';
        if (shopBadge) shopBadge.classList.add('hidden');
    }

    if (stockTransferState.whData) {
        const d = stockTransferState.whData;
        const validItems = (d.items || []).filter(i => !isStockItemIgnoredClient(i, settings));
        const totalUnits = validItems.reduce((acc, x) => acc + Number(x.qty || 0), 0);
        if (whTitle) whTitle.innerText = `✅ ${d.warehouseName || d.fileName}`;
        if (whSub) whSub.innerText = `Файл: ${d.fileName} • Всього ${totalUnits} од.`;
        if (whBadge) {
            whBadge.innerText = `${validItems.length} поз.`;
            whBadge.classList.remove('hidden');
        }
    } else {
        if (whTitle) whTitle.innerText = 'Перетягніть файл складу сюди або натисніть';
        if (whSub) whSub.innerText = 'Товари з ціною 0 та [MM]/Апгрейд відсікаються автоматично';
        if (whBadge) whBadge.classList.add('hidden');
    }
}

window.setStockTransferFilter = function (filterKey) {
    triggerHaptic();
    stockTransferState.filter = filterKey;
    document.querySelectorAll('.stock-filter-btn').forEach(btn => {
        const isActive = btn.getAttribute('data-filter') === filterKey;
        if (isActive) {
            btn.className = "stock-filter-btn px-2.5 py-1.5 rounded-xl text-xs font-extrabold bg-indigo-600 text-white shadow-sm transition-all";
        } else {
            btn.className = "stock-filter-btn px-2.5 py-1.5 rounded-xl text-xs font-bold bg-white dark:bg-[#1C1C1E] text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 hover:border-indigo-400 transition-all";
        }
    });
    window.renderStockTransferComparison();
};

function computeStockTransferRows() {
    const settings = getStoreStockTransferSettings();
    const normsMap = new Map();
    for (const n of (settings.norms || [])) {
        if (n && n.key && !isStockItemIgnoredClient(n, settings)) {
            normsMap.set(n.key, n);
        }
    }

    const shopMap = new Map();
    let clientIgnoredCount = (stockTransferState.shopData?.ignoredCount || 0) + (stockTransferState.whData?.ignoredCount || 0);

    for (const item of (stockTransferState.shopData?.items || [])) {
        if (isStockItemIgnoredClient(item, settings)) {
            clientIgnoredCount++;
            continue;
        }
        shopMap.set(item.key, item);
    }

    const whMap = new Map();
    for (const item of (stockTransferState.whData?.items || [])) {
        if (isStockItemIgnoredClient(item, settings)) {
            clientIgnoredCount++;
            continue;
        }
        whMap.set(item.key, item);
    }

    const allKeys = new Set([
        ...shopMap.keys(),
        ...whMap.keys()
    ]);

    // Також додаємо товари з норм, якщо вони задані (> 0), щоб бачити дефіцит
    if (stockTransferState.shopData || stockTransferState.whData) {
        for (const [k, n] of normsMap.entries()) {
            if (Number(n.targetQty || 0) > 0) {
                allKeys.add(k);
            }
        }
    }

    const rows = [];

    for (const key of allKeys) {
        const shopItem = shopMap.get(key);
        const whItem = whMap.get(key);
        const normItem = normsMap.get(key);

        const title = whItem?.title || shopItem?.title || normItem?.title || key;
        const color = whItem?.color || shopItem?.color || normItem?.color || '';
        const baseCode = whItem?.baseCode || shopItem?.baseCode || normItem?.baseCode || '';
        const price = whItem?.price || shopItem?.price || normItem?.price || 0;

        if (isStockItemIgnoredClient({ key, title, price }, settings)) {
            continue;
        }

        const shopQty = shopItem ? Number(shopItem.qty || 0) : 0;
        const whQty = whItem ? Number(whItem.qty || 0) : 0;
        const targetQty = normItem !== undefined && normItem.targetQty !== undefined
            ? Number(normItem.targetQty || 0)
            : Number(settings.defaultNorm || 0);
        const minBringQty = Math.max(1, Number((normItem && normItem.minBringQty) || settings.defaultMinBring || 1));

        // Якщо норма задана (> 0), рахуємо дефіцит до норми.
        // Якщо норма ще 0, але в магазині 0 шт, а на складі є (> 0) — теж показуємо як потребу поповнення!
        let neededQty = 0;
        let isUnconfiguredZeroShop = false;
        if (targetQty > 0) {
            neededQty = Math.max(0, targetQty - shopQty);
        } else if (shopQty === 0 && whQty > 0) {
            neededQty = whQty;
            isUnconfiguredZeroShop = true;
        }

        let suggestedBring = 0;
        let isBelowMinBring = false;

        if (neededQty > 0 && whQty > 0) {
            if (minBringQty <= 1) {
                suggestedBring = Math.min(neededQty, whQty);
            } else if (shopQty === 0) {
                // Якщо в магазині 0 — нести кратно блокам, а якщо на складі менше 1 блоку — нести все, що є
                const maxPossible = Math.min(neededQty, whQty);
                const fullBlocksQty = Math.floor(maxPossible / minBringQty) * minBringQty;
                suggestedBring = fullBlocksQty > 0 ? fullBlocksQty : maxPossible;
            } else {
                // Якщо в магазині > 0: не турбуємо склад, поки дефіцит менший за мін. принос (блок)
                if (neededQty < minBringQty) {
                    suggestedBring = 0;
                    isBelowMinBring = true;
                } else {
                    const maxPossible = Math.min(neededQty, whQty);
                    suggestedBring = Math.floor(maxPossible / minBringQty) * minBringQty;
                    if (suggestedBring === 0) {
                        isBelowMinBring = true;
                    }
                }
            }
        }

        const toBring = stockTransferState.customBringMap[key] !== undefined
            ? Math.max(0, Math.min(whQty, Number(stockTransferState.customBringMap[key]) || 0))
            : suggestedBring;

        const isZeroShop = shopQty === 0 && whQty > 0;
        const isBelowNorm = shopQty > 0 && toBring > 0;
        const isOutWh = whQty === 0 && (shopQty === 0 || (targetQty > 0 && shopQty < targetQty));
        const isBring = toBring > 0;

        const shopPriceBreakdown = Array.isArray(shopItem?.priceBreakdown) ? shopItem.priceBreakdown : [];
        const whPriceBreakdown = Array.isArray(whItem?.priceBreakdown) ? whItem.priceBreakdown : [];
        const hasMultipleWhPrices = whPriceBreakdown.length > 1;

        const batchesText = (whItem?.batches || [])
            .map(b => {
                const pTag = (hasMultipleWhPrices && b.price > 0) ? ` • ${b.price}₴` : '';
                return b.qty > 0 ? `${b.batch} (${b.qty} шт${pTag})` : b.batch;
            })
            .join(', ');

        const cls = classifyRecountProduct(title);

        rows.push({
            key,
            title,
            color,
            baseCode,
            price,
            shopQty,
            whQty,
            targetQty,
            minBringQty,
            neededQty,
            suggestedBring,
            toBring,
            isBelowMinBring,
            isUnconfiguredZeroShop,
            isZeroShop,
            isBelowNorm,
            isOutWh,
            isBring,
            batchesText,
            shopPriceBreakdown,
            whPriceBreakdown,
            category: cls.category,
            isMiniBlock: cls.isMiniBlock,
            subBrand: cls.subBrand,
            packNum: cls.packNum,
            packLabel: cls.packLabel
        });
    }

    // Сортування: спочатку 0 у магазині (є на складі), потім доповнити до норми, потім решта за алфавітом
    rows.sort((a, b) => {
        if (a.isZeroShop !== b.isZeroShop) return a.isZeroShop ? -1 : 1;
        if (a.isBring !== b.isBring) return a.isBring ? -1 : 1;
        if (a.isOutWh !== b.isOutWh) return a.isOutWh ? -1 : 1;
        return String(a.title || '').localeCompare(String(b.title || ''), 'uk');
    });

    const ignoredBadge = document.getElementById('stockTransferIgnoredBadge');
    if (ignoredBadge) {
        if (clientIgnoredCount > 0) {
            ignoredBadge.innerText = `🚫 Відфільтровано ([MM] / 0 ₴): ${clientIgnoredCount}`;
            ignoredBadge.classList.remove('hidden');
        } else {
            ignoredBadge.classList.add('hidden');
        }
    }

    stockTransferState.computedRows = rows;
    return rows;
}

function renderStockTransferRowHtml(r) {
    const isChecked = r.isBring && !stockTransferState.uncheckedKeys.has(r.key);
    const safeKey = r.key.replace(/"/g, '&quot;').replace(/'/g, "\\'");

    let statusTag = '';
    if (r.isZeroShop) {
        statusTag = `<span class="px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-300 text-[10px] font-black">🔴 0 у маг.</span>`;
    } else if (r.isBelowNorm) {
        statusTag = `<span class="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 text-[10px] font-black">🟡 Доповнити</span>`;
    } else if (r.isBelowMinBring) {
        statusTag = `<span class="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-300 text-[10px] font-bold" title="Дефіцит (${r.neededQty} шт) менший за мінімальний принос (${r.minBringQty} шт)">⏳ Чекає блоку (${r.neededQty}/${r.minBringQty})</span>`;
    } else if (r.isOutWh) {
        statusTag = `<span class="px-1.5 py-0.5 rounded bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400 text-[10px] font-bold">⚪ 0 на складі</span>`;
    } else {
        statusTag = `<span class="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">🟢 В нормі</span>`;
    }

    const packBadge = r.isMiniBlock && r.packLabel
        ? `<span class="px-1.5 py-0.5 rounded-md bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-700/60 text-[10px] font-black">${r.packLabel}</span>`
        : '';

    const shopBadgeClass = r.shopQty === 0
        ? 'bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 border-red-200 dark:border-red-800/60'
        : (r.shopQty < r.targetQty
            ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
            : 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/50');

    const blocksBadge = (r.minBringQty > 1 && r.toBring >= r.minBringQty && r.toBring % r.minBringQty === 0)
        ? `<div class="text-[10px] font-bold text-indigo-500 dark:text-indigo-400 mt-0.5">${r.toBring / r.minBringQty} бл. (по ${r.minBringQty})</div>`
        : '';

    const shopPricesHtml = (Array.isArray(r.shopPriceBreakdown) && r.shopPriceBreakdown.length > 1)
        ? `<div class="mt-1 flex flex-col gap-0.5 items-center">` +
          r.shopPriceBreakdown.map(p => `<span class="px-1.5 py-0.2 rounded bg-amber-100/80 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 font-mono text-[9px] font-extrabold whitespace-nowrap">${p.price}₴: ${p.qty} шт</span>`).join('') +
          `</div>`
        : '';

    const whPricesHtml = (Array.isArray(r.whPriceBreakdown) && r.whPriceBreakdown.length > 1)
        ? `<div class="mt-1 flex flex-col gap-0.5 items-center">` +
          r.whPriceBreakdown.map(p => `<span class="px-1.5 py-0.2 rounded bg-purple-100/80 dark:bg-purple-900/40 text-purple-800 dark:text-purple-200 font-mono text-[9px] font-extrabold whitespace-nowrap">${p.price}₴: ${p.qty} шт</span>`).join('') +
          `</div>`
        : '';

    return `
        <tr class="hover:bg-gray-50/90 dark:hover:bg-[#252528]/70 transition-colors ${isChecked ? '' : 'opacity-70'}">
            <td class="py-2 px-3 text-center">
                ${r.isBring ? `
                    <input type="checkbox" ${isChecked ? 'checked' : ''}
                        onchange="window.toggleStockTransferRowCheck('${safeKey}', this.checked)"
                        class="w-4 h-4 rounded accent-indigo-600 cursor-pointer">
                ` : `<span class="text-gray-300 dark:text-gray-700">—</span>`}
            </td>
            <td class="py-2 px-3">
                <div class="flex items-center gap-1.5 flex-wrap">
                    ${statusTag}
                    ${packBadge}
                    <span class="font-extrabold text-gray-900 dark:text-white">${r.title}</span>
                    ${r.color ? `<span class="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-300 text-[10px] font-bold">${r.color}</span>` : ''}
                    ${r.price > 0 ? `<span class="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 font-mono text-[10px] font-extrabold">${r.price} ₴</span>` : ''}
                </div>
                <div class="text-[10px] text-gray-500 dark:text-gray-400 font-mono mt-0.5 flex items-center gap-2 flex-wrap">
                    ${r.baseCode ? `<span>Код: <b>${r.baseCode}</b></span>` : ''}
                    ${r.batchesText ? `<span>• Партія складу: <b class="text-indigo-600 dark:text-indigo-400">${r.batchesText}</b></span>` : ''}
                    ${r.isUnconfiguredZeroShop ? `<span class="text-amber-600 dark:text-amber-400 font-sans font-bold">• Норма ще не задана (показано весь залишок складу)</span>` : ''}
                </div>
            </td>
            <td class="py-2 px-3 text-center">
                <span class="inline-block px-2.5 py-1 rounded-lg border font-mono font-black text-xs ${shopBadgeClass}">
                    ${r.shopQty} шт
                </span>
                ${shopPricesHtml}
            </td>
            <td class="py-2 px-3 text-center">
                <div class="inline-flex items-center gap-1 bg-gray-100 dark:bg-[#2C2C2E] p-0.5 rounded-lg border border-gray-200 dark:border-gray-700">
                    <button type="button" onclick="window.stepInlineStockNorm('${safeKey}', -1)"
                        class="w-6 h-6 rounded-md bg-white dark:bg-[#1C1C1E] text-gray-600 dark:text-gray-300 hover:bg-gray-200 font-bold text-xs flex items-center justify-center">−</button>
                    <input type="number" min="0" value="${r.targetQty}"
                        onchange="window.updateInlineStockNorm('${safeKey}', this.value)"
                        onwheel="this.blur()" onkeydown="if(event.key==='ArrowUp'||event.key==='ArrowDown') event.preventDefault();"
                        class="no-spin w-11 text-center font-mono font-black text-xs bg-transparent outline-none text-gray-900 dark:text-white">
                    <button type="button" onclick="window.stepInlineStockNorm('${safeKey}', 1)"
                        class="w-6 h-6 rounded-md bg-white dark:bg-[#1C1C1E] text-gray-600 dark:text-gray-300 hover:bg-gray-200 font-bold text-xs flex items-center justify-center">+</button>
                </div>
            </td>
            <td class="py-2 px-3 text-center">
                <div class="inline-flex items-center gap-1 bg-purple-50/70 dark:bg-purple-950/25 p-0.5 rounded-lg border border-purple-200/80 dark:border-purple-800/60" title="Мінімальна кількість / розмір блоку для приносу">
                    <button type="button" onclick="window.stepInlineStockMinBring('${safeKey}', -1)"
                        class="w-6 h-6 rounded-md bg-white dark:bg-[#1C1C1E] text-purple-700 dark:text-purple-300 hover:bg-purple-100 font-bold text-xs flex items-center justify-center">−</button>
                    <input type="number" min="1" value="${r.minBringQty}"
                        onchange="window.updateInlineStockMinBring('${safeKey}', this.value)"
                        onwheel="this.blur()" onkeydown="if(event.key==='ArrowUp'||event.key==='ArrowDown') event.preventDefault();"
                        class="no-spin w-10 text-center font-mono font-black text-xs bg-transparent outline-none text-purple-900 dark:text-purple-200">
                    <button type="button" onclick="window.stepInlineStockMinBring('${safeKey}', 1)"
                        class="w-6 h-6 rounded-md bg-white dark:bg-[#1C1C1E] text-purple-700 dark:text-purple-300 hover:bg-purple-100 font-bold text-xs flex items-center justify-center">+</button>
                </div>
            </td>
            <td class="py-2 px-3 text-center">
                <span class="font-mono font-extrabold text-xs ${r.whQty > 0 ? 'text-purple-700 dark:text-purple-300' : 'text-gray-400'}">
                    ${r.whQty} шт
                </span>
                ${whPricesHtml}
            </td>
            <td class="py-2 px-3 text-center">
                ${r.toBring > 0 ? `
                    <div class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-indigo-600 text-white font-mono font-black text-xs shadow-xs">
                        <span>+${r.toBring} шт</span>
                    </div>
                    ${blocksBadge}
                ` : `
                    <span class="text-[11px] text-gray-400 font-medium">0 шт</span>
                    ${r.isBelowMinBring ? `<div class="text-[9px] text-blue-500 dark:text-blue-400 font-semibold mt-0.5">дефіцит ${r.neededQty} &lt; ${r.minBringQty}</div>` : ''}
                `}
            </td>
            <td class="py-2 px-2 text-center">
                <button type="button" onclick="window.ignoreStockProductKey('${safeKey}')"
                    title="Більше не враховувати цей товар (додати в ігнор)"
                    class="w-7 h-7 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-900/40 text-gray-400 hover:text-rose-600 transition-colors text-xs">
                    🚫
                </button>
            </td>
        </tr>
    `;
}

window.setStockTransferCategoryFilter = function (catKey) {
    triggerHaptic();
    stockTransferState.categoryFilter = catKey || 'all';
    window.renderStockTransferComparison();
};

window.toggleStockTransferCategoryCheck = function (catKey, checked) {
    triggerHaptic();
    const rows = stockTransferState.computedRows || [];
    for (const r of rows) {
        if (r.category === catKey && r.isBring) {
            if (checked) stockTransferState.uncheckedKeys.delete(r.key);
            else stockTransferState.uncheckedKeys.add(r.key);
        }
    }
    window.renderStockTransferComparison();
};

window.toggleStockTransferSubBrandCheck = function (subKey, checked) {
    triggerHaptic();
    const rows = stockTransferState.computedRows || [];
    for (const r of rows) {
        if (r.category === 'Міні-блоки' && (r.subBrand || 'Інші') === subKey && r.isBring) {
            if (checked) stockTransferState.uncheckedKeys.delete(r.key);
            else stockTransferState.uncheckedKeys.add(r.key);
        }
    }
    window.renderStockTransferComparison();
};

window.renderStockTransferComparison = function () {
    const tbody = document.getElementById('stockTransferTableBody');
    const summaryEl = document.getElementById('stockTransferSummaryText');
    const catBar = document.getElementById('stockTransferCategoryBar');
    if (!tbody) return;

    if (!stockTransferState.shopData && !stockTransferState.whData) {
        tbody.innerHTML = `
            <tr>
                <td colspan="8" class="py-10 text-center text-gray-400 text-xs">
                    Перетягніть 2 Excel-файли (Магазин та Склад) у верхні блоки, щоб порівняти залишки
                </td>
            </tr>
        `;
        if (summaryEl) summaryEl.innerText = 'Очікування завантаження файлів (.xlsx)...';
        if (catBar) {
            catBar.innerHTML = '';
            catBar.classList.add('hidden');
        }
        ['cntStockBring', 'cntStockZeroShop', 'cntStockBelowNorm', 'cntStockOutWh', 'cntStockAll'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.innerText = '0';
        });
        return;
    }

    const rows = computeStockTransferRows();
    const cntBring = rows.filter(r => r.isBring).length;
    const cntZeroShop = rows.filter(r => r.isZeroShop).length;
    const cntBelowNorm = rows.filter(r => r.isBelowNorm).length;
    const cntOutWh = rows.filter(r => r.isOutWh).length;

    const setCnt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.innerText = val;
    };
    setCnt('cntStockBring', cntBring);
    setCnt('cntStockZeroShop', cntZeroShop);
    setCnt('cntStockBelowNorm', cntBelowNorm);
    setCnt('cntStockOutWh', cntOutWh);
    setCnt('cntStockAll', rows.length);

    const searchVal = (document.getElementById('stockTransferSearchInput')?.value || '').trim().toLowerCase();
    const activeFilter = stockTransferState.filter || 'bring';

    const statusFiltered = rows.filter(r => {
        if (activeFilter === 'bring' && !r.isBring) return false;
        if (activeFilter === 'zero_shop' && !r.isZeroShop) return false;
        if (activeFilter === 'below_norm' && !r.isBelowNorm) return false;
        if (activeFilter === 'out_of_wh' && !r.isOutWh) return false;

        if (searchVal) {
            const hay = `${r.title} ${r.color} ${r.baseCode} ${r.batchesText} ${r.category} ${r.subBrand || ''}`.toLowerCase();
            if (!hay.includes(searchVal)) return false;
        }
        return true;
    });

    // Рендеримо панель швидкого перемикання категорій (Девайси / TEREA / DELIA / LEVIA / BLENDS / Міні-блоки і т.д.)
    if (catBar) {
        let activeCat = stockTransferState.categoryFilter || 'all';
        const catCounts = new Map();
        for (const r of statusFiltered) {
            catCounts.set(r.category, (catCounts.get(r.category) || 0) + 1);
        }
        if (activeCat !== 'all' && !catCounts.has(activeCat)) {
            activeCat = 'all';
            stockTransferState.categoryFilter = 'all';
        }

        const pillBase = "px-2.5 py-1 rounded-xl text-[11px] font-extrabold transition-all flex items-center gap-1.5 cursor-pointer";
        const pillActive = "bg-indigo-600 text-white shadow-xs";
        const pillInactive = "bg-white dark:bg-[#1C1C1E] text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 hover:border-indigo-400";

        const pills = [
            `<button type="button" onclick="window.setStockTransferCategoryFilter('all')"
                class="${pillBase} ${activeCat === 'all' ? pillActive : pillInactive}">
                <span>🗂 Усі категорії</span>
                <span class="px-1.5 py-0.2 rounded-md text-[10px] font-mono ${activeCat === 'all' ? 'bg-white/20 text-white' : 'bg-gray-100 dark:bg-gray-800 text-gray-500'}">${statusFiltered.length}</span>
            </button>`
        ];

        for (const cat of RECOUNT_CATEGORY_ORDER) {
            const catItems = statusFiltered.filter(r => r.category === cat.key);
            if (catItems.length === 0) continue;
            const catBringUnits = catItems.reduce((acc, r) => acc + Number(r.toBring || 0), 0);
            const isAct = activeCat === cat.key;
            const safeCat = cat.key.replace(/'/g, "\\'");

            pills.push(`
                <button type="button" onclick="window.setStockTransferCategoryFilter('${safeCat}')"
                    class="${pillBase} ${isAct ? pillActive : pillInactive}">
                    <span>${cat.icon} ${cat.key}</span>
                    <span class="px-1.5 py-0.2 rounded-md text-[10px] font-mono ${isAct ? 'bg-white/20 text-white' : 'bg-gray-100 dark:bg-gray-800 text-gray-500'}">${catItems.length}</span>
                    ${catBringUnits > 0 ? `<span class="px-1.5 py-0.2 rounded-md text-[10px] font-mono font-black ${isAct ? 'bg-white text-indigo-700' : 'bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300'}">+${catBringUnits}</span>` : ''}
                </button>
            `);
        }

        catBar.innerHTML = pills.join('');
        catBar.classList.remove('hidden');
    }

    const activeCatFilter = stockTransferState.categoryFilter || 'all';
    const filtered = statusFiltered.filter(r => activeCatFilter === 'all' || r.category === activeCatFilter);

    if (filtered.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="8" class="py-8 text-center text-gray-400 text-xs">
                    У цій категорії немає позицій за вашим фільтром
                </td>
            </tr>
        `;
    } else {
        const htmlChunks = [];

        for (const cat of RECOUNT_CATEGORY_ORDER) {
            const catRows = filtered.filter(r => r.category === cat.key);
            if (catRows.length === 0) continue;

            const catBringRows = catRows.filter(r => r.isBring);
            const catCheckedBringRows = catBringRows.filter(r => !stockTransferState.uncheckedKeys.has(r.key));
            const isCatAllChecked = catBringRows.length > 0 && catCheckedBringRows.length === catBringRows.length;
            const catTotalBringUnits = catRows.reduce((acc, r) => acc + Number(r.toBring || 0), 0);
            const catZeroCount = catRows.filter(r => r.isZeroShop).length;
            const safeCatKey = cat.key.replace(/'/g, "\\'");

            // Заголовок категорії
            htmlChunks.push(`
                <tr class="bg-gray-100/95 dark:bg-[#26262B] border-y border-gray-200 dark:border-gray-700/90">
                    <td class="py-2 px-3 text-center">
                        ${catBringRows.length > 0 ? `
                            <input type="checkbox" ${isCatAllChecked ? 'checked' : ''}
                                title="Обрати / зняти всі позиції категорії «${cat.label}»"
                                onchange="window.toggleStockTransferCategoryCheck('${safeCatKey}', this.checked)"
                                class="w-4 h-4 rounded accent-indigo-600 cursor-pointer">
                        ` : `<span class="text-gray-400 text-[10px]">•</span>`}
                    </td>
                    <td colspan="7" class="py-2 px-3">
                        <div class="flex items-center justify-between gap-2 flex-wrap">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="text-sm">${cat.icon}</span>
                                <span class="font-black text-xs uppercase tracking-wider text-gray-900 dark:text-white">${cat.label}</span>
                                <span class="px-2 py-0.5 rounded-lg text-[10px] font-mono font-extrabold ${cat.badgeBg}">
                                    ${catRows.length} поз.
                                </span>
                                ${catZeroCount > 0 ? `<span class="px-2 py-0.5 rounded-lg bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300 text-[10px] font-black">🔴 0 у маг: ${catZeroCount}</span>` : ''}
                            </div>
                            ${catTotalBringUnits > 0 ? `
                                <span class="px-2.5 py-0.5 rounded-lg bg-indigo-600 text-white font-mono text-[11px] font-black shadow-2xs">
                                    👉 Принести: +${catTotalBringUnits} шт
                                </span>
                            ` : ''}
                        </div>
                    </td>
                </tr>
            `);

            if (cat.key === 'Міні-блоки') {
                // Додатковий поділ усередині Міні-блоків на BLENDS, DELIA, TEREA, LEVIA, Інші
                for (const sub of MINIBLOCK_SUBBRAND_ORDER) {
                    const subRows = catRows.filter(r => (r.subBrand || 'Інші') === sub.key);
                    if (subRows.length === 0) continue;

                    subRows.sort((a, b) => {
                        if (a.packNum !== b.packNum) return a.packNum - b.packNum;
                        if (a.isZeroShop !== b.isZeroShop) return a.isZeroShop ? -1 : 1;
                        if (a.isBring !== b.isBring) return a.isBring ? -1 : 1;
                        return String(a.title || '').localeCompare(String(b.title || ''), 'uk');
                    });

                    const subBringRows = subRows.filter(r => r.isBring);
                    const subCheckedRows = subBringRows.filter(r => !stockTransferState.uncheckedKeys.has(r.key));
                    const isSubAllChecked = subBringRows.length > 0 && subCheckedRows.length === subBringRows.length;
                    const subTotalBringUnits = subRows.reduce((acc, r) => acc + Number(r.toBring || 0), 0);
                    const count3p = subRows.filter(r => r.packNum === 3).length;
                    const count5p = subRows.filter(r => r.packNum === 5).length;
                    const safeSubKey = sub.key.replace(/'/g, "\\'");

                    htmlChunks.push(`
                        <tr class="${sub.headerClass} border-y">
                            <td class="py-1.5 px-3 text-center">
                                ${subBringRows.length > 0 ? `
                                    <input type="checkbox" ${isSubAllChecked ? 'checked' : ''}
                                        title="Обрати / зняти підгрупу «${sub.label}»"
                                        onchange="window.toggleStockTransferSubBrandCheck('${safeSubKey}', this.checked)"
                                        class="w-3.5 h-3.5 rounded accent-purple-600 cursor-pointer">
                                ` : ''}
                            </td>
                            <td colspan="7" class="py-1.5 px-3">
                                <div class="flex items-center justify-between gap-2 flex-wrap">
                                    <div class="flex items-center gap-2 flex-wrap">
                                        <span class="text-xs pl-2">↳ ${sub.icon}</span>
                                        <span class="font-extrabold text-[11px] uppercase tracking-wide">${sub.label}</span>
                                        <span class="px-1.5 py-0.5 rounded bg-white/70 dark:bg-black/30 text-[10px] font-mono font-bold">${subRows.length} поз.</span>
                                        ${count3p > 0 ? `<span class="px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300 text-[10px] font-black">3 пач: ${count3p}</span>` : ''}
                                        ${count5p > 0 ? `<span class="px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 text-[10px] font-black">5 пач: ${count5p}</span>` : ''}
                                    </div>
                                    ${subTotalBringUnits > 0 ? `
                                        <span class="px-2 py-0.5 rounded-md bg-purple-600 text-white font-mono text-[10px] font-black">
                                            +${subTotalBringUnits} шт
                                        </span>
                                    ` : ''}
                                </div>
                            </td>
                        </tr>
                    `);

                    for (const r of subRows) {
                        htmlChunks.push(renderStockTransferRowHtml(r));
                    }
                }
            } else {
                const sortedCatRows = [...catRows].sort((a, b) => {
                    if (activeFilter === 'all') {
                        return String(a.title || '').localeCompare(String(b.title || ''), 'uk');
                    }
                    if (a.isZeroShop !== b.isZeroShop) return a.isZeroShop ? -1 : 1;
                    if (a.isBring !== b.isBring) return a.isBring ? -1 : 1;
                    if (a.isOutWh !== b.isOutWh) return a.isOutWh ? -1 : 1;
                    return String(a.title || '').localeCompare(String(b.title || ''), 'uk');
                });

                for (const r of sortedCatRows) {
                    htmlChunks.push(renderStockTransferRowHtml(r));
                }
            }
        }

        tbody.innerHTML = htmlChunks.join('');
    }

    updateStockTransferSummaryBar();
};

function updateStockTransferSummaryBar() {
    const summaryEl = document.getElementById('stockTransferSummaryText');
    if (!summaryEl) return;

    const selectedRows = (stockTransferState.computedRows || []).filter(
        r => r.isBring && !stockTransferState.uncheckedKeys.has(r.key)
    );
    const totalUnits = selectedRows.reduce((acc, r) => acc + Number(r.toBring || 0), 0);

    if (selectedRows.length === 0) {
        summaryEl.innerHTML = `<span class="text-gray-500">Немає обраних позицій на переміщення</span>`;
    } else {
        summaryEl.innerHTML = `👉 Обрано принести зі складу: <b class="text-indigo-600 dark:text-indigo-400">${selectedRows.length} поз.</b> (всього <b class="text-indigo-600 dark:text-indigo-400">${totalUnits} шт</b>)`;
    }
}

window.toggleStockTransferRowCheck = function (key, checked) {
    if (checked) {
        stockTransferState.uncheckedKeys.delete(key);
    } else {
        stockTransferState.uncheckedKeys.add(key);
    }
    updateStockTransferSummaryBar();
};

window.toggleAllStockTransferCheckboxes = function (checked) {
    if (checked) {
        stockTransferState.uncheckedKeys.clear();
    } else {
        for (const r of (stockTransferState.computedRows || [])) {
            if (r.isBring) stockTransferState.uncheckedKeys.add(r.key);
        }
    }
    window.renderStockTransferComparison();
};

window.stepInlineStockNorm = function (key, delta) {
    const row = (stockTransferState.computedRows || []).find(r => r.key === key);
    const curr = row ? Number(row.targetQty || 0) : 0;
    const next = Math.max(0, curr + delta);
    window.updateInlineStockNorm(key, next);
};

window.updateInlineStockNorm = async function (key, newVal) {
    const targetQty = Math.max(0, parseInt(newVal, 10) || 0);
    const settings = getStoreStockTransferSettings();
    const row = (stockTransferState.computedRows || []).find(r => r.key === key);
    const existing = settings.norms.find(n => n.key === key);

    const normUpdate = {
        key,
        targetQty,
        minBringQty: Math.max(1, Number(existing?.minBringQty || row?.minBringQty || settings.defaultMinBring || 1)),
        title: existing?.title || row?.title || key,
        color: existing?.color || row?.color || '',
        baseCode: existing?.baseCode || row?.baseCode || '',
        price: existing?.price || row?.price || 0
    };

    if (existing) {
        existing.targetQty = targetQty;
    } else {
        settings.norms.push(normUpdate);
    }
    setStoreStockTransferSettings(settings);

    if (stockTransferState.activeTab === 'compare') {
        window.renderStockTransferComparison();
    } else {
        window.renderStockNormsCatalog();
    }

    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const res = await postJson('/api/terminal/stock-transfer/settings', {
            storeId,
            normUpdate
        });
        if (res?.success && res.stockTransferSettings) {
            setStoreStockTransferSettings(res.stockTransferSettings);
        }
    } catch (e) { }
};

window.stepInlineStockMinBring = function (key, delta) {
    const row = (stockTransferState.computedRows || []).find(r => r.key === key);
    const settings = getStoreStockTransferSettings();
    const existing = (settings.norms || []).find(n => n.key === key);
    const curr = row ? Number(row.minBringQty || 1) : Number(existing?.minBringQty || settings.defaultMinBring || 1);
    const next = Math.max(1, curr + delta);
    window.updateInlineStockMinBring(key, next);
};

window.updateInlineStockMinBring = async function (key, newVal) {
    const minBringQty = Math.max(1, parseInt(newVal, 10) || 1);
    const settings = getStoreStockTransferSettings();
    const row = (stockTransferState.computedRows || []).find(r => r.key === key);
    const existing = settings.norms.find(n => n.key === key);

    const normUpdate = {
        key,
        targetQty: existing !== undefined ? Number(existing.targetQty || 0) : Number(row?.targetQty || settings.defaultNorm || 0),
        minBringQty,
        title: existing?.title || row?.title || key,
        color: existing?.color || row?.color || '',
        baseCode: existing?.baseCode || row?.baseCode || '',
        price: existing?.price || row?.price || 0
    };

    if (existing) {
        existing.minBringQty = minBringQty;
    } else {
        settings.norms.push(normUpdate);
    }
    setStoreStockTransferSettings(settings);

    if (stockTransferState.activeTab === 'compare') {
        window.renderStockTransferComparison();
    } else {
        window.renderStockNormsCatalog();
    }

    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const res = await postJson('/api/terminal/stock-transfer/settings', {
            storeId,
            normUpdate
        });
        if (res?.success && res.stockTransferSettings) {
            setStoreStockTransferSettings(res.stockTransferSettings);
        }
    } catch (e) { }
};

window.ignoreStockProductKey = async function (key) {
    triggerHaptic();
    const settings = getStoreStockTransferSettings();
    if (!settings.ignoredKeys.includes(key)) {
        settings.ignoredKeys.push(key);
    }
    setStoreStockTransferSettings(settings);
    updateStockDropZoneUI();
    window.renderStockTransferComparison();
    if (stockTransferState.activeTab === 'settings') {
        renderStockSettingsTab();
    }

    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const res = await postJson('/api/terminal/stock-transfer/settings', {
            storeId,
            ignoredKeys: settings.ignoredKeys
        });
        if (res?.success && res.stockTransferSettings) {
            setStoreStockTransferSettings(res.stockTransferSettings);
            showToast("Товар додано в ігнор-список", "info");
        }
    } catch (e) { }
};

window.unignoreStockProductKey = async function (key) {
    triggerHaptic();
    const settings = getStoreStockTransferSettings();
    settings.ignoredKeys = (settings.ignoredKeys || []).filter(k => k !== key);
    setStoreStockTransferSettings(settings);
    updateStockDropZoneUI();
    renderStockSettingsTab();
    window.renderStockTransferComparison();

    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const res = await postJson('/api/terminal/stock-transfer/settings', {
            storeId,
            ignoredKeys: settings.ignoredKeys
        });
        if (res?.success && res.stockTransferSettings) {
            setStoreStockTransferSettings(res.stockTransferSettings);
            showToast("Товар повернуто з ігнору", "success");
        }
    } catch (e) { }
};

// --- ВКЛАДКА НАЛАШТУВАНЬ НОРМ ТА ІГНОРУ ---

function renderStockSettingsTab() {
    const settings = getStoreStockTransferSettings();

    const chkZero = document.getElementById('chkStockIgnoreZeroPrice');
    if (chkZero) chkZero.checked = Boolean(settings.ignoreZeroPrice);

    const defInput = document.getElementById('inputDefaultStockNorm');
    if (defInput) defInput.value = Number(settings.defaultNorm || 0);

    const defMinInput = document.getElementById('inputDefaultMinBring');
    if (defMinInput) defMinInput.value = Math.max(1, Number(settings.defaultMinBring || 1));

    // 1. Рендеримо стоп-слова
    const kwContainer = document.getElementById('stockIgnoreKeywordsContainer');
    if (kwContainer) {
        const kws = settings.ignoreKeywords || [];
        if (kws.length === 0) {
            kwContainer.innerHTML = `<span class="text-xs text-gray-400">Немає стоп-слів</span>`;
        } else {
            kwContainer.innerHTML = kws.map((kw, idx) => `
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white dark:bg-[#1C1C1E] border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-extrabold shadow-2xs">
                    <span>${kw}</span>
                    <button type="button" onclick="window.removeStockIgnoreKeyword(${idx})" class="text-rose-400 hover:text-rose-700 font-black">✕</button>
                </span>
            `).join('');
        }
    }

    // 2. Рендеримо вручну приховані позиції
    const manualSection = document.getElementById('stockManualIgnoredSection');
    const manualList = document.getElementById('stockManualIgnoredList');
    const ignoredKeys = settings.ignoredKeys || [];
    if (manualSection && manualList) {
        if (ignoredKeys.length === 0) {
            manualSection.classList.add('hidden');
        } else {
            manualSection.classList.remove('hidden');
            manualList.innerHTML = ignoredKeys.map(k => {
                const normEntry = (settings.norms || []).find(n => n.key === k);
                const label = normEntry ? normEntry.title : k;
                const safeKey = k.replace(/"/g, '&quot;').replace(/'/g, "\\'");
                return `
                    <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 text-xs font-bold">
                        <span>🚫 ${label}</span>
                        <button type="button" onclick="window.unignoreStockProductKey('${safeKey}')" class="text-indigo-600 dark:text-indigo-400 hover:underline font-extrabold ml-1">Повернути</button>
                    </span>
                `;
            }).join('');
        }
    }

    window.renderStockNormsCatalog();
}

window.saveStockIgnoreSettings = async function () {
    triggerHaptic();
    const settings = getStoreStockTransferSettings();
    const chkZero = document.getElementById('chkStockIgnoreZeroPrice');
    if (chkZero) {
        settings.ignoreZeroPrice = Boolean(chkZero.checked);
    }
    setStoreStockTransferSettings(settings);
    updateStockDropZoneUI();
    renderStockSettingsTab();

    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const res = await postJson('/api/terminal/stock-transfer/settings', {
            storeId,
            ignoreZeroPrice: settings.ignoreZeroPrice,
            ignoreKeywords: settings.ignoreKeywords
        });
        if (res?.success && res.stockTransferSettings) {
            setStoreStockTransferSettings(res.stockTransferSettings);
            showToast("Налаштування фільтрації збережено", "success");
        }
    } catch (e) { }
};

window.addStockIgnoreKeyword = async function () {
    const input = document.getElementById('inputNewIgnoreKeyword');
    const val = (input?.value || '').trim();
    if (!val) return;

    const settings = getStoreStockTransferSettings();
    if (!settings.ignoreKeywords.includes(val)) {
        settings.ignoreKeywords.push(val);
    }
    if (input) input.value = '';
    await window.saveStockIgnoreSettings();
};

window.removeStockIgnoreKeyword = async function (idx) {
    const settings = getStoreStockTransferSettings();
    settings.ignoreKeywords.splice(idx, 1);
    await window.saveStockIgnoreSettings();
};

window.saveDefaultStockNorm = async function () {
    triggerHaptic();
    const input = document.getElementById('inputDefaultStockNorm');
    const minInput = document.getElementById('inputDefaultMinBring');
    const defaultNorm = Math.max(0, parseInt(input?.value, 10) || 0);
    const defaultMinBring = Math.max(1, parseInt(minInput?.value, 10) || 1);
    const settings = getStoreStockTransferSettings();
    settings.defaultNorm = defaultNorm;
    settings.defaultMinBring = defaultMinBring;
    setStoreStockTransferSettings(settings);

    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const res = await postJson('/api/terminal/stock-transfer/settings', {
            storeId,
            defaultNorm,
            defaultMinBring
        });
        if (res?.success && res.stockTransferSettings) {
            setStoreStockTransferSettings(res.stockTransferSettings);
            showToast(`Збережено: норма ${defaultNorm} шт, мін. принос ${defaultMinBring} шт`, "success");
        }
    } catch (e) { }
};

window.renderStockNormsCatalog = function () {
    const tbody = document.getElementById('normsCatalogTableBody');
    if (!tbody) return;

    const settings = getStoreStockTransferSettings();
    const searchVal = (document.getElementById('normsCatalogSearchInput')?.value || '').trim().toLowerCase();

    const validNorms = (settings.norms || [])
        .filter(n => !isStockItemIgnoredClient(n, settings))
        .map(n => {
            const cls = classifyRecountProduct(n.title);
            return { ...n, ...cls };
        });

    const filtered = validNorms.filter(n => {
        if (!searchVal) return true;
        const hay = `${n.title || ''} ${n.color || ''} ${n.baseCode || ''} ${n.category || ''} ${n.subBrand || ''}`.toLowerCase();
        return hay.includes(searchVal);
    });

    if (filtered.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6" class="py-6 text-center text-gray-400 text-xs">
                    ${validNorms.length === 0
                ? 'Каталог норм порожній. Перетягніть Excel-файл у вкладці «Порівняння», щоб товари завантажились автоматично.'
                : 'За вашим пошуковим запитом товарів не знайдено'}
                </td>
            </tr>
        `;
        return;
    }

    const renderNormRow = (n) => {
        const safeKey = n.key.replace(/"/g, '&quot;').replace(/'/g, "\\'");
        const minBringVal = Math.max(1, Number(n.minBringQty || settings.defaultMinBring || 1));
        const packBadge = n.isMiniBlock && n.packLabel
            ? `<span class="mr-1 px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300 text-[10px] font-black">${n.packLabel}</span>`
            : '';
        return `
            <tr class="hover:bg-gray-50 dark:hover:bg-[#252528]/60 transition-colors">
                <td class="py-2 px-3">
                    ${packBadge}<span class="font-bold text-gray-900 dark:text-white">${n.title}</span>
                    ${n.color ? `<span class="ml-1 px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-300 text-[10px] font-bold">${n.color}</span>` : ''}
                </td>
                <td class="py-2 px-3 font-mono text-[11px] text-gray-500">${n.baseCode || '—'}</td>
                <td class="py-2 px-3 text-right font-mono text-xs font-bold text-gray-700 dark:text-gray-300">${n.price > 0 ? `${n.price} ₴` : '—'}</td>
                <td class="py-2 px-3 text-center">
                    <input type="number" min="0" value="${Number(n.targetQty || 0)}"
                        onchange="window.updateInlineStockNorm('${safeKey}', this.value)"
                        onwheel="this.blur()" onkeydown="if(event.key==='ArrowUp'||event.key==='ArrowDown') event.preventDefault();"
                        class="no-spin w-20 p-1 text-center font-mono font-black text-xs bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500">
                </td>
                <td class="py-2 px-3 text-center">
                    <input type="number" min="1" value="${minBringVal}"
                        onchange="window.updateInlineStockMinBring('${safeKey}', this.value)"
                        onwheel="this.blur()" onkeydown="if(event.key==='ArrowUp'||event.key==='ArrowDown') event.preventDefault();"
                        class="no-spin w-20 p-1 text-center font-mono font-black text-xs bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 rounded-lg outline-none focus:ring-2 focus:ring-purple-500 text-purple-900 dark:text-purple-200">
                </td>
                <td class="py-2 px-2 text-center">
                    <button type="button" onclick="window.ignoreStockProductKey('${safeKey}')"
                        title="Приховати в ігнор"
                        class="w-7 h-7 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-900/40 text-gray-400 hover:text-rose-600 transition-colors text-xs">
                        🚫
                    </button>
                </td>
            </tr>
        `;
    };

    const chunks = [];
    for (const cat of RECOUNT_CATEGORY_ORDER) {
        const catItems = filtered.filter(n => n.category === cat.key);
        if (catItems.length === 0) continue;

        chunks.push(`
            <tr class="bg-gray-100/90 dark:bg-[#26262B] border-y border-gray-200 dark:border-gray-700">
                <td colspan="6" class="py-1.5 px-3">
                    <div class="flex items-center gap-2">
                        <span>${cat.icon}</span>
                        <span class="font-black text-xs uppercase tracking-wider text-gray-900 dark:text-white">${cat.label}</span>
                        <span class="px-2 py-0.5 rounded-lg text-[10px] font-mono font-extrabold ${cat.badgeBg}">${catItems.length} поз.</span>
                    </div>
                </td>
            </tr>
        `);

        if (cat.key === 'Міні-блоки') {
            for (const sub of MINIBLOCK_SUBBRAND_ORDER) {
                const subItems = catItems
                    .filter(n => (n.subBrand || 'Інші') === sub.key)
                    .sort((a, b) => (a.packNum - b.packNum) || String(a.title || '').localeCompare(String(b.title || ''), 'uk'));
                if (subItems.length === 0) continue;
                chunks.push(`
                    <tr class="${sub.headerClass} border-y">
                        <td colspan="6" class="py-1 px-4 text-[11px] font-extrabold">
                            ↳ ${sub.icon} ${sub.label} (${subItems.length} поз.)
                        </td>
                    </tr>
                `);
                for (const n of subItems) chunks.push(renderNormRow(n));
            }
        } else {
            for (const n of catItems) chunks.push(renderNormRow(n));
        }
    }

    tbody.innerHTML = chunks.join('');
};

window.applyBulkStockNorm = async function () {
    triggerHaptic();
    const qtyInput = document.getElementById('inputBulkNormQty');
    const valStr = (qtyInput?.value || '').trim();
    if (valStr === '') {
        return showToast("Введіть кількість (шт) для масового встановлення норми", "warning");
    }
    const targetQty = Math.max(0, parseInt(valStr, 10) || 0);
    const searchVal = (document.getElementById('normsCatalogSearchInput')?.value || '').trim().toLowerCase();

    const settings = getStoreStockTransferSettings();
    const validNorms = (settings.norms || []).filter(n => !isStockItemIgnoredClient(n, settings));
    const matching = validNorms.filter(n => {
        if (!searchVal) return true;
        const cls = classifyRecountProduct(n.title);
        const hay = `${n.title || ''} ${n.color || ''} ${n.baseCode || ''} ${cls.category || ''} ${cls.subBrand || ''}`.toLowerCase();
        return hay.includes(searchVal);
    });

    if (matching.length === 0) {
        return showToast("Немає товарів під поточним фільтром", "warning");
    }

    const bulkNormUpdates = matching.map(n => {
        n.targetQty = targetQty;
        return {
            key: n.key,
            targetQty,
            minBringQty: Math.max(1, Number(n.minBringQty || settings.defaultMinBring || 1)),
            title: n.title,
            color: n.color,
            baseCode: n.baseCode,
            price: n.price
        };
    });

    setStoreStockTransferSettings(settings);
    window.renderStockNormsCatalog();

    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const res = await postJson('/api/terminal/stock-transfer/settings', {
            storeId,
            bulkNormUpdates
        });
        if (res?.success && res.stockTransferSettings) {
            setStoreStockTransferSettings(res.stockTransferSettings);
            showToast(`Встановлено норму ${targetQty} шт для ${bulkNormUpdates.length} товарів!`, "success");
        }
    } catch (e) {
        showToast("Помилка збереження норм", "error");
    }
};

window.applyBulkStockMinBring = async function () {
    triggerHaptic();
    const qtyInput = document.getElementById('inputBulkMinBringQty');
    const valStr = (qtyInput?.value || '').trim();
    if (valStr === '') {
        return showToast("Введіть мін. кількість / блок (напр. 10) для масового встановлення", "warning");
    }
    const minBringQty = Math.max(1, parseInt(valStr, 10) || 1);
    const searchVal = (document.getElementById('normsCatalogSearchInput')?.value || '').trim().toLowerCase();

    const settings = getStoreStockTransferSettings();
    const validNorms = (settings.norms || []).filter(n => !isStockItemIgnoredClient(n, settings));
    const matching = validNorms.filter(n => {
        if (!searchVal) return true;
        const cls = classifyRecountProduct(n.title);
        const hay = `${n.title || ''} ${n.color || ''} ${n.baseCode || ''} ${cls.category || ''} ${cls.subBrand || ''}`.toLowerCase();
        return hay.includes(searchVal);
    });

    if (matching.length === 0) {
        return showToast("Немає товарів під поточним фільтром", "warning");
    }

    const bulkNormUpdates = matching.map(n => {
        n.minBringQty = minBringQty;
        return {
            key: n.key,
            targetQty: Number(n.targetQty || 0),
            minBringQty,
            title: n.title,
            color: n.color,
            baseCode: n.baseCode,
            price: n.price
        };
    });

    setStoreStockTransferSettings(settings);
    window.renderStockNormsCatalog();

    try {
        const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
        const res = await postJson('/api/terminal/stock-transfer/settings', {
            storeId,
            bulkNormUpdates
        });
        if (res?.success && res.stockTransferSettings) {
            setStoreStockTransferSettings(res.stockTransferSettings);
            showToast(`Встановлено мін. принос ${minBringQty} шт для ${bulkNormUpdates.length} товарів!`, "success");
        }
    } catch (e) {
        showToast("Помилка збереження мін. приносу", "error");
    }
};

// --- КОПІЮВАННЯ ТА ВІДПРАВКА В TELEGRAM ---

function getSelectedTransferItemsForExport() {
    const rows = stockTransferState.computedRows || computeStockTransferRows();
    return rows.filter(r => r.isBring && !stockTransferState.uncheckedKeys.has(r.key));
}

function detectClientProductGroup(title) {
    const s = String(title || '').trim();
    const u = s.toUpperCase();
    if (/^[\s"«']*(СИСТЕМА|КОМПЛЕКТ)\b/i.test(s)) return 'Девайси';
    if (u.includes('TEREA')) return 'TEREA';
    if (u.includes('DELIA')) return 'DELIA';
    if (u.includes('LEVIA')) return 'LEVIA';
    if (u.includes('BLENDS')) return 'BLENDS';
    if (u.includes('ZYN')) return 'ZYN';
    if (u.includes('BONDS')) return 'BONDS';
    if (u.includes('HEETS') || u.includes('FIIT')) return 'HEETS / FIIT';
    if (u.includes('VEEV')) return 'VEEV';
    return 'Аксесуари / Інше';
}

function cleanClientProductTitle(title, groupName, color) {
    let s = String(title || '')
        .replace(/,\s*ТВЕН/gi, '')
        .replace(/(?:^|[\s,])ТВЕН(?=$|[\s,.])/gi, '')
        .replace(/нік\.?\s*подушечки/gi, '')
        .replace(/нік\.?\s*подуш\.?/gi, '')
        .replace(/нік\.?\s*под\.?/gi, '')
        .replace(/\bн\.п\.?/gi, '')
        .replace(/Міні\s*-?\s*блок\s*([35])\s*(?:пач(?:ки|ок)?\.?|п\.?)(?=$|[\s,.;:!?)])/gi, 'Мініблок $1п')
        .replace(/\s+/g, ' ')
        .replace(/[,\s]+$/g, '')
        .trim();

    if (groupName && !['Девайси', 'Аксесуари / Інше', 'Інше', 'HEETS / FIIT / BONDS', 'HEETS / FIIT', 'Міні-блоки'].includes(groupName)) {
        const re = new RegExp(`^${groupName}\\s+`, 'i');
        s = s.replace(re, '').trim();
    }
    if (color) {
        s += ` (${color})`;
    }
    return s;
}

window.copyStockTransferList = async function () {
    const items = getSelectedTransferItemsForExport();
    if (items.length === 0) {
        return showToast("Немає позицій для копіювання", "warning");
    }

    const showBatches = Boolean(document.getElementById('chkStockTelegramShowBatches')?.checked);
    const totalUnits = items.reduce((acc, r) => acc + Number(r.toBring || 0), 0);

    const formatItemLine = (r, stripBrand) => {
        const icon = r.shopQty === 0 ? '🔴' : '▫️';
        const shortName = cleanClientProductTitle(r.title, stripBrand, r.color);
        const minBring = Math.max(1, Number(r.minBringQty || 1));
        const blocksStr = (minBring > 1 && r.toBring >= minBring && r.toBring % minBring === 0)
            ? ` (${r.toBring / minBring} бл.)`
            : '';
        const batchStr = (showBatches && r.batchesText) ? ` [${r.batchesText}]` : '';
        return `${icon} ${shortName} — ${r.toBring} шт${blocksStr}${batchStr}`;
    };

    const blocks = [];
    for (const cat of RECOUNT_CATEGORY_ORDER) {
        const catItems = items.filter(r => (r.category || classifyRecountProduct(r.title).category) === cat.key);
        if (catItems.length === 0) continue;

        const catUnits = catItems.reduce((acc, x) => acc + Number(x.toBring || 0), 0);

        if (cat.key === 'Міні-блоки') {
            const subBlocks = [];
            for (const sub of MINIBLOCK_SUBBRAND_ORDER) {
                const subItems = catItems
                    .filter(r => ((r.subBrand || classifyRecountProduct(r.title).subBrand || 'Інші') === sub.key))
                    .sort((a, b) => (a.packNum || 9) - (b.packNum || 9));
                if (subItems.length === 0) continue;
                const subUnits = subItems.reduce((acc, x) => acc + Number(x.toBring || 0), 0);
                const subLines = subItems.map(r => formatItemLine(r, sub.key));
                subBlocks.push(`  ${sub.icon} ${sub.label} (${subUnits} шт):\n` + subLines.map(l => `  ${l}`).join('\n'));
            }
            blocks.push(`${cat.icon} ${cat.label} (${catUnits} шт):\n` + subBlocks.join('\n'));
        } else {
            const lines = catItems.map(r => formatItemLine(r, cat.key));
            blocks.push(`${cat.icon} ${cat.label} (${catUnits} шт):\n` + lines.join('\n'));
        }
    }

    const text = `🚚 Поповнення зі складу (${items.length} поз. • ${totalUnits} шт)\n\n` + blocks.join('\n\n');
    try {
        await navigator.clipboard.writeText(text);
        showToast("Компактний список скопійовано!", "success");
    } catch (e) {
        showToast("Не вдалося скопіювати", "error");
    }
};

window.sendStockTransferToTelegram = async function () {
    const items = getSelectedTransferItemsForExport();
    if (items.length === 0) {
        return showToast("Оберіть хоча б одну позицію для відправки в Telegram", "warning");
    }

    const transferSelect = document.getElementById('termStockTransferAuthorSelect');
    let author = transferSelect?.value || '';
    if (!author) {
        const singleEmp = getSingleActiveShiftEmployee();
        if (singleEmp) {
            author = singleEmp.name;
            if (transferSelect) transferSelect.value = singleEmp.name;
        }
    }
    if (!author) {
        return showToast("Будь ласка, оберіть співробітника у списку знизу вікна", "warning");
    }

    const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
    const showBatches = Boolean(document.getElementById('chkStockTelegramShowBatches')?.checked);

    const btn = document.getElementById('btnSendStockTransferTelegram');
    if (btn) btn.disabled = true;

    try {
        const res = await postJson('/api/terminal/stock-transfer/send-telegram', {
            storeId,
            author,
            showBatches,
            shopWarehouseName: stockTransferState.shopData?.warehouseName || terminalState.store?.name || 'Магазин',
            sourceWarehouseName: stockTransferState.whData?.warehouseName || 'Окремий склад',
            items
        });
        if (res && res.success) {
            showToast("Список поповнення зі складу надіслано в Telegram!", "success");
        } else {
            showToast(res?.message || "Не вдалося надіслати в Telegram", "error");
        }
    } catch (e) {
        showToast("Помилка відправки в Telegram", "error");
    } finally {
        if (btn) btn.disabled = false;
    }
};

// =========================================================================
// 21. ПЕРЕРАХУНОК СКЛАДУ ПО 1 EXCEL-ФАЙЛУ (РОЗПОДІЛ ПО КАТЕГОРІЯХ ТА МІНІ-БЛОКАХ)
// =========================================================================

let stockRecountState = {
    fileData: null,         // { fileName, warehouseName, items, ignoredCount }
    activeCategory: 'all',  // 'all' | 'diff' | categoryKey
    countsMap: {}           // { [itemKey]: number }
};

const RECOUNT_CATEGORY_ORDER = [
    { key: 'Девайси', label: 'Девайси', icon: '📱', badgeBg: 'bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300' },
    { key: 'TEREA', label: 'TEREA', icon: '🌿', badgeBg: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300' },
    { key: 'DELIA', label: 'DELIA', icon: '🍃', badgeBg: 'bg-teal-100 dark:bg-teal-900/40 text-teal-700 dark:text-teal-300' },
    { key: 'LEVIA', label: 'LEVIA', icon: '💧', badgeBg: 'bg-cyan-100 dark:bg-cyan-900/40 text-cyan-700 dark:text-cyan-300' },
    { key: 'BLENDS', label: 'BLENDS', icon: '🍂', badgeBg: 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300' },
    { key: 'Міні-блоки', label: 'Міні-блоки (3 пач / 5 пач)', icon: '📦', badgeBg: 'bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300' },
    { key: 'ZYN', label: 'ZYN', icon: '❄️', badgeBg: 'bg-sky-100 dark:bg-sky-900/40 text-sky-700 dark:text-sky-300' },
    { key: 'VEEV', label: 'VEEV', icon: '💨', badgeBg: 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300' },
    { key: 'HEETS / FIIT / BONDS', label: 'HEETS / FIIT / BONDS', icon: '🔥', badgeBg: 'bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-300' },
    { key: 'Аксесуари / Інше', label: 'Аксесуари / Інше', icon: '🧩', badgeBg: 'bg-gray-200 dark:bg-gray-800 text-gray-700 dark:text-gray-300' }
];

const MINIBLOCK_SUBBRAND_ORDER = [
    { key: 'BLENDS', label: 'Міні-блоки BLENDS', icon: '🍂', headerClass: 'bg-amber-50/90 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200' },
    { key: 'DELIA', label: 'Міні-блоки DELIA', icon: '🍃', headerClass: 'bg-teal-50/90 dark:bg-teal-950/30 border-teal-200 dark:border-teal-800/60 text-teal-900 dark:text-teal-200' },
    { key: 'TEREA', label: 'Міні-блоки TEREA', icon: '🌿', headerClass: 'bg-emerald-50/90 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200' },
    { key: 'LEVIA', label: 'Міні-блоки LEVIA', icon: '💧', headerClass: 'bg-cyan-50/90 dark:bg-cyan-950/30 border-cyan-200 dark:border-cyan-800/60 text-cyan-900 dark:text-cyan-200' },
    { key: 'Інші', label: 'Інші міні-блоки', icon: '📦', headerClass: 'bg-purple-50/90 dark:bg-purple-950/30 border-purple-200 dark:border-purple-800/60 text-purple-900 dark:text-purple-200' }
];

function getStockRecountCacheKey() {
    const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId') || 'default';
    return `shifter_stock_recount_cache_${storeId}`;
}

function saveStockRecountCache() {
    try {
        const key = getStockRecountCacheKey();
        if (!stockRecountState.fileData) {
            localStorage.removeItem(key);
            return;
        }
        localStorage.setItem(key, JSON.stringify({
            fileData: stockRecountState.fileData,
            countsMap: stockRecountState.countsMap || {},
            updatedAt: Date.now()
        }));
    } catch (e) { }
}

function loadStockRecountCache() {
    try {
        const raw = localStorage.getItem(getStockRecountCacheKey());
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.fileData) {
            stockRecountState.fileData = parsed.fileData;
            stockRecountState.countsMap = parsed.countsMap || {};
        }
    } catch (e) { }
}

function classifyRecountProduct(title) {
    const s = String(title || '').trim();
    const u = s.toUpperCase();

    // 1. Перевірка на Міні-блок (3 пач, 5 пач, 3 п, 3п, Мініблок, Міні-блок)
    // Увага: в JS RegExp \b не працює з кирилицею, тому перевіряємо межу після "п" або "пач" явно
    const hasMiniWord = /МІНІ\s*-?\s*БЛОК|МИНИ\s*-?\s*БЛОК|MINIBLOCK|МІНІБЛОК|МИНИБЛОК/i.test(s);
    const packMatch = s.match(/(?:міні\s*-?\s*блок\s*|мини\s*-?\s*блок\s*|[\s(]|^)([35])\s*(?:пач(?:ки|ок)?\.?|п\.?(?=$|[\s,.;:!?)])|pack)/i);

    if (hasMiniWord || packMatch) {
        const packNum = packMatch ? Number(packMatch[1]) : 3;
        const packLabel = packNum === 5 ? '5 пач.' : '3 пач.';

        let subBrand = 'Інші';
        if (u.includes('BLENDS') || u.includes('БЛЕНДС')) subBrand = 'BLENDS';
        else if (u.includes('DELIA') || u.includes('ДЕЛІЯ') || u.includes('ДЕЛИЯ')) subBrand = 'DELIA';
        else if (u.includes('TEREA') || u.includes('ТЕРЕА')) subBrand = 'TEREA';
        else if (u.includes('LEVIA') || u.includes('ЛЕВІЯ') || u.includes('ЛЕВИЯ')) subBrand = 'LEVIA';

        return {
            category: 'Міні-блоки',
            isMiniBlock: true,
            subBrand,
            packNum: packNum || 9,
            packLabel
        };
    }

    // 2. Девайси: назва починається з «Система» або «Комплект»
    if (/^[\s"«']*(СИСТЕМА|КОМПЛЕКТ)\b/i.test(s)) {
        return { category: 'Девайси', isMiniBlock: false, subBrand: null, packNum: 0, packLabel: '' };
    }

    // 3. Звичайні стіки, поди та нікотинові подушечки за брендом
    if (u.includes('TEREA') || u.includes('ТЕРЕА')) {
        return { category: 'TEREA', isMiniBlock: false, subBrand: null, packNum: 0, packLabel: '' };
    }
    if (u.includes('DELIA') || u.includes('ДЕЛІЯ') || u.includes('ДЕЛИЯ')) {
        return { category: 'DELIA', isMiniBlock: false, subBrand: null, packNum: 0, packLabel: '' };
    }
    if (u.includes('LEVIA') || u.includes('ЛЕВІЯ') || u.includes('ЛЕВИЯ')) {
        return { category: 'LEVIA', isMiniBlock: false, subBrand: null, packNum: 0, packLabel: '' };
    }
    if (u.includes('BLENDS') || u.includes('БЛЕНДС')) {
        return { category: 'BLENDS', isMiniBlock: false, subBrand: null, packNum: 0, packLabel: '' };
    }
    if (u.includes('ZYN') || u.includes('ЗІН') || u.includes('ЗИН')) {
        return { category: 'ZYN', isMiniBlock: false, subBrand: null, packNum: 0, packLabel: '' };
    }
    if (u.includes('VEEV')) {
        return { category: 'VEEV', isMiniBlock: false, subBrand: null, packNum: 0, packLabel: '' };
    }
    if (u.includes('HEETS') || u.includes('FIIT') || u.includes('BONDS')) {
        return { category: 'HEETS / FIIT / BONDS', isMiniBlock: false, subBrand: null, packNum: 0, packLabel: '' };
    }

    return { category: 'Аксесуари / Інше', isMiniBlock: false, subBrand: null, packNum: 0, packLabel: '' };
}

function getRecountNormalizedItems() {
    if (!stockRecountState.fileData || !Array.isArray(stockRecountState.fileData.items)) return [];
    const settings = getStoreStockTransferSettings();
    const rawItems = stockRecountState.fileData.items.filter(item => !isStockItemIgnoredClient(item, settings));

    const result = [];

    for (const item of rawItems) {
        const cls = classifyRecountProduct(item.title);
        const breakdown = Array.isArray(item.priceBreakdown) && item.priceBreakdown.length > 0
            ? item.priceBreakdown
            : [{ price: Number(item.price || 0), qty: Number(item.qty || 0), codes: item.code ? [item.code] : [], batches: item.batches || [] }];

        const hasMultiPrice = breakdown.length > 1;
        const totalAllPricesQty = Number(item.qty || 0);

        breakdown.forEach((pEntry, idx) => {
            const priceVal = Number(pEntry.price || 0);
            const expectedQty = Number(pEntry.qty || 0);
            const rowKey = hasMultiPrice ? `${item.key}__price_${priceVal}` : item.key;

            const hasCount = stockRecountState.countsMap[rowKey] !== undefined && stockRecountState.countsMap[rowKey] !== '';
            const factQty = hasCount ? Number(stockRecountState.countsMap[rowKey]) : null;
            const diff = hasCount ? (factQty - expectedQty) : null;

            const priceCodes = Array.isArray(pEntry.codes) && pEntry.codes.length > 0
                ? pEntry.codes.join(', ')
                : (item.baseCode || '');
            const priceBatchesText = (pEntry.batches || [])
                .map(b => b.qty > 0 ? `${b.batch} (${b.qty})` : b.batch)
                .join(', ');

            result.push({
                ...item,
                key: rowKey,
                baseItemKey: item.key,
                price: priceVal,
                expectedQty,
                hasCount,
                factQty,
                diff,
                hasMultiPrice,
                multiPriceIndex: idx + 1,
                multiPriceCount: breakdown.length,
                multiPriceTotalQty: totalAllPricesQty,
                priceCodes,
                priceBatchesText,
                category: cls.category,
                isMiniBlock: cls.isMiniBlock,
                subBrand: cls.subBrand,
                packNum: cls.packNum,
                packLabel: cls.packLabel
            });
        });
    }

    return result;
}

window.handleRecountDragOver = function (e) {
    e.preventDefault();
    e.stopPropagation();
    const zone = document.getElementById('dropZoneRecount');
    if (zone) zone.classList.add('ring-2', 'ring-emerald-500', 'scale-[1.01]');
};

window.handleRecountDragLeave = function (e) {
    e.preventDefault();
    e.stopPropagation();
    const zone = document.getElementById('dropZoneRecount');
    if (zone) zone.classList.remove('ring-2', 'ring-emerald-500', 'scale-[1.01]');
};

window.handleRecountFileDrop = async function (e) {
    e.preventDefault();
    e.stopPropagation();
    window.handleRecountDragLeave(e);
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;
    await processRecountExcelFile(files[0]);
};

window.handleRecountFileInput = async function (e) {
    const files = Array.from(e.target?.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    await processRecountExcelFile(files[0]);
};

async function processRecountExcelFile(file) {
    triggerHaptic();
    try {
        showToast("Завантаження файлу складу для перерахунку...", "info");
        const res = await uploadSingleStockExcel(file);
        if (!res?.success) {
            return showToast(res?.message || "Не вдалося прочитати Excel-файл", "error");
        }
        if (res.stockTransferSettings) {
            setStoreStockTransferSettings(res.stockTransferSettings);
        }

        stockRecountState.fileData = res;
        // Також оновлюємо слот Магазину у вкладці Порівняння, якщо він був порожній
        if (!stockTransferState.shopData && !guessIsWarehouseFile(res)) {
            stockTransferState.shopData = res;
            saveStockTransferCache();
            updateStockDropZoneUI();
        }
        saveStockRecountCache();
        window.renderStockRecountView();
        showToast(`Завантажено для перерахунку: ${res.warehouseName || res.fileName}`, "success");
    } catch (err) {
        showToast("Помилка при обробці Excel-файлу", "error");
    }
}

window.clearRecountFile = function () {
    triggerHaptic();
    stockRecountState.fileData = null;
    stockRecountState.countsMap = {};
    stockRecountState.activeCategory = 'all';
    saveStockRecountCache();
    window.renderStockRecountView();
    showToast("Файл перерахунку очищено", "info");
};

window.resetRecountInputs = function () {
    triggerHaptic();
    if (Object.keys(stockRecountState.countsMap || {}).length === 0) return;
    if (!confirm("Очистити всі введені фактичні кількості?")) return;
    stockRecountState.countsMap = {};
    saveStockRecountCache();
    window.renderStockRecountView();
    showToast("Введені кількості скинуто", "info");
};

window.fillEmptyRecountWithExpected = function (categoryKey = null, subBrandKey = null) {
    triggerHaptic();
    const items = getRecountNormalizedItems();
    let filled = 0;
    items.forEach(item => {
        if (categoryKey && item.category !== categoryKey) return;
        if (subBrandKey && item.subBrand !== subBrandKey) return;
        if (!item.hasCount || categoryKey) {
            stockRecountState.countsMap[item.key] = item.expectedQty;
            filled++;
        }
    });
    if (filled > 0) {
        saveStockRecountCache();
        window.renderStockRecountView();
        showToast(`Заповнено по базі: ${filled} поз.`, "success");
    } else {
        showToast("Всі позиції вже заповнені", "info");
    }
};

window.setRecountActiveCategory = function (catKey) {
    triggerHaptic();
    stockRecountState.activeCategory = catKey;
    window.renderStockRecountView();
};

window.updateRecountItemQty = function (key, rawVal) {
    const cleanStr = String(rawVal ?? '').trim();
    if (cleanStr === '') {
        delete stockRecountState.countsMap[key];
    } else {
        const num = Math.max(0, parseFloat(cleanStr.replace(',', '.')) || 0);
        stockRecountState.countsMap[key] = num;
    }
    saveStockRecountCache();
    window.renderStockRecountView(key);
};

window.stepRecountItemQty = function (key, delta, expectedQty) {
    triggerHaptic('light');
    const hasVal = stockRecountState.countsMap[key] !== undefined && stockRecountState.countsMap[key] !== '';
    const base = hasVal ? Number(stockRecountState.countsMap[key]) : Number(expectedQty || 0);
    const next = Math.max(0, base + delta);
    stockRecountState.countsMap[key] = next;
    saveStockRecountCache();
    window.renderStockRecountView();
};

window.setRecountItemEqual = function (key, expectedQty) {
    triggerHaptic('light');
    stockRecountState.countsMap[key] = Number(expectedQty || 0);
    saveStockRecountCache();
    window.renderStockRecountView();
};

window.handleRecountInputKeydown = function (e, currentKey) {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        // Спочатку фіксуємо поточне значення
        const val = e.target.value;
        const cleanStr = String(val ?? '').trim();
        if (cleanStr === '') {
            delete stockRecountState.countsMap[currentKey];
        } else {
            stockRecountState.countsMap[currentKey] = Math.max(0, parseFloat(cleanStr.replace(',', '.')) || 0);
        }
        saveStockRecountCache();

        const allInputs = Array.from(document.querySelectorAll('.recount-qty-input'));
        const idx = allInputs.indexOf(e.target);
        const nextIdx = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
        const nextKey = allInputs[nextIdx]?.dataset?.itemKey || null;

        window.renderStockRecountView();

        if (nextKey) {
            setTimeout(() => {
                const targetInput = document.querySelector(`.recount-qty-input[data-item-key="${CSS.escape(nextKey)}"]`);
                if (targetInput) {
                    targetInput.focus();
                    targetInput.select();
                }
            }, 10);
        }
    }
};

window.renderStockRecountView = function (preserveFocusKey = null) {
    const titleEl = document.getElementById('recountFileStatusTitle');
    const subEl = document.getElementById('recountFileStatusSub');
    const badgeEl = document.getElementById('recountFileCountBadge');
    const topStatsEl = document.getElementById('recountTopStatsText');
    const catBarEl = document.getElementById('stockRecountCategoryBar');
    const containerEl = document.getElementById('stockRecountGroupsContainer');
    const footerSummaryEl = document.getElementById('stockRecountFooterSummaryText');

    if (!containerEl) return;

    const items = getRecountNormalizedItems();

    if (!stockRecountState.fileData || items.length === 0) {
        if (titleEl) titleEl.innerText = 'Перетягніть 1 Excel-файл складу сюди або натисніть';
        if (subEl) subEl.innerText = 'Автоматичний розподіл: Девайси • TEREA • DELIA • LEVIA • BLENDS • Міні-блоки (3п/5п)';
        if (badgeEl) badgeEl.classList.add('hidden');
        if (topStatsEl) topStatsEl.innerText = 'Очікування завантаження файлу (.xlsx)...';
        if (catBarEl) catBarEl.innerHTML = '';
        if (footerSummaryEl) footerSummaryEl.innerText = 'Завантажте файл складу для перерахунку';
        containerEl.innerHTML = `
            <div class="py-12 text-center text-gray-400 text-xs rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#1C1C1E]">
                Перетягніть Excel-файл залишків у верхній блок, щоб розділити склад по категоріях та міні-блоках і ввести фактичну кількість
            </div>
        `;
        return;
    }

    const d = stockRecountState.fileData;
    const totalExpectedUnits = items.reduce((acc, x) => acc + x.expectedQty, 0);
    const countedItems = items.filter(x => x.hasCount);
    const totalFactUnits = countedItems.reduce((acc, x) => acc + Number(x.factQty || 0), 0);
    const diffItems = countedItems.filter(x => x.diff !== 0);

    if (titleEl) titleEl.innerText = `✅ ${d.warehouseName || d.fileName}`;
    if (subEl) subEl.innerText = `Файл: ${d.fileName} • Всього по базі: ${totalExpectedUnits} од.`;
    if (badgeEl) {
        badgeEl.innerText = `${items.length} поз.`;
        badgeEl.classList.remove('hidden');
    }

    const topDiffHtml = diffItems.length > 0
        ? `<span class="text-rose-600 dark:text-rose-400 ml-1.5">• 🔴 Розбіжностей: ${diffItems.length}</span>`
        : (countedItems.length === items.length
            ? `<span class="text-emerald-600 dark:text-emerald-400 ml-1.5">• 🟢 Все сходиться 100%!</span>`
            : '');

    if (topStatsEl) {
        topStatsEl.innerHTML = `Пораховано: <b class="text-emerald-600 dark:text-emerald-400">${countedItems.length} / ${items.length} поз.</b> (Факт: <b>${totalFactUnits}</b> / База: <b>${totalExpectedUnits} шт</b>)${topDiffHtml}`;
    }
    if (footerSummaryEl) {
        footerSummaryEl.innerHTML = `Пораховано: <b>${countedItems.length}/${items.length} поз.</b> • Факт: <b>${totalFactUnits} шт</b> (База: ${totalExpectedUnits} шт)${topDiffHtml}`;
    }

    // 1. Рендеримо панель категорій-пігулок
    if (catBarEl) {
        const catCounts = new Map();
        const catAllMatched = new Map();

        RECOUNT_CATEGORY_ORDER.forEach(c => {
            const catItems = items.filter(x => x.category === c.key);
            if (catItems.length > 0) {
                catCounts.set(c.key, catItems.length);
                const allCounted = catItems.every(x => x.hasCount);
                const hasDiff = catItems.some(x => x.hasCount && x.diff !== 0);
                catAllMatched.set(c.key, { allCounted, hasDiff });
            }
        });

        const activeCat = stockRecountState.activeCategory || 'all';
        const makePill = (key, label, count, statusDot = '') => {
            const isActive = activeCat === key;
            const cls = isActive
                ? 'px-2.5 py-1.5 rounded-xl text-xs font-extrabold bg-emerald-600 text-white shadow-sm transition-all'
                : 'px-2.5 py-1.5 rounded-xl text-xs font-bold bg-white dark:bg-[#1C1C1E] text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 hover:border-emerald-400 transition-all';
            return `
                <button type="button" onclick="window.setRecountActiveCategory('${key}')" class="${cls}">
                    ${label} (${count})${statusDot}
                </button>
            `;
        };

        let pillsHtml = makePill('all', '📦 Усі', items.length);
        RECOUNT_CATEGORY_ORDER.forEach(c => {
            if (!catCounts.has(c.key)) return;
            const st = catAllMatched.get(c.key);
            const dot = st?.hasDiff ? ' 🔴' : (st?.allCounted ? ' ✅' : '');
            pillsHtml += makePill(c.key, `${c.icon} ${c.key}`, catCounts.get(c.key), dot);
        });
        if (diffItems.length > 0 || activeCat === 'diff') {
            pillsHtml += makePill('diff', '🔴 Розбіжності', diffItems.length);
        }
        catBarEl.innerHTML = pillsHtml;
    }

    // 2. Фільтруємо товари за пошуком та вибраною категорією
    const searchVal = (document.getElementById('stockRecountSearchInput')?.value || '').trim().toLowerCase();
    const activeCat = stockRecountState.activeCategory || 'all';

    const filteredItems = items.filter(item => {
        if (activeCat === 'diff' && (!item.hasCount || item.diff === 0)) return false;
        if (activeCat !== 'all' && activeCat !== 'diff' && item.category !== activeCat) return false;
        if (searchVal) {
            const hay = `${item.title || ''} ${item.color || ''} ${item.baseCode || ''} ${item.priceCodes || ''} ${item.price || ''} ${item.packLabel || ''}`.toLowerCase();
            if (!hay.includes(searchVal)) return false;
        }
        return true;
    });

    if (filteredItems.length === 0) {
        containerEl.innerHTML = `
            <div class="py-10 text-center text-gray-400 text-xs rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#1C1C1E]">
                За обраним фільтром немає позицій
            </div>
        `;
        return;
    }

    const renderItemRow = (item) => {
        const safeKey = item.key.replace(/"/g, '&quot;').replace(/'/g, "\\'");
        const shortTitle = cleanClientProductTitle(item.title, item.isMiniBlock ? item.subBrand : item.category, '');
        const inputVal = item.hasCount ? item.factQty : '';

        let diffBadge = `<span class="text-[11px] text-gray-400 font-medium">⚪ Не введено</span>`;
        let rowBg = '';
        if (item.hasCount) {
            if (item.diff === 0) {
                diffBadge = `<span class="px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 font-mono font-black text-xs">🟢 0 (Йде)</span>`;
                rowBg = 'bg-emerald-50/25 dark:bg-emerald-950/10';
            } else if (item.diff < 0) {
                diffBadge = `<span class="px-2 py-0.5 rounded-lg bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-300 font-mono font-black text-xs">🔴 ${item.diff} шт</span>`;
                rowBg = 'bg-rose-50/40 dark:bg-rose-950/20';
            } else {
                diffBadge = `<span class="px-2 py-0.5 rounded-lg bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 font-mono font-black text-xs">🟡 +${item.diff} шт</span>`;
                rowBg = 'bg-amber-50/40 dark:bg-amber-950/20';
            }
        }

        const packTag = item.packLabel
            ? `<span class="px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300 text-[10px] font-black">${item.packLabel}</span>`
            : '';

        const priceBadge = item.price > 0
            ? (item.hasMultiPrice
                ? `<span class="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700 font-mono text-[11px] font-black shadow-2xs" title="Цей товар є у файлі по кількох різних цінах — кожна ціна рахується окремо">💰 ${item.price} ₴ <span class="text-[9px] font-sans font-extrabold opacity-85">(${item.multiPriceIndex}/${item.multiPriceCount})</span></span>`
                : `<span class="px-1.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/60 font-mono text-[11px] font-extrabold">${item.price} ₴</span>`)
            : '';

        return `
            <tr class="hover:bg-gray-50/90 dark:hover:bg-[#252528]/70 transition-colors ${rowBg}">
                <td class="py-2 px-3">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        ${packTag}
                        <span class="font-extrabold text-gray-900 dark:text-white">${shortTitle}</span>
                        ${priceBadge}
                        ${item.color ? `<span class="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-300 text-[10px] font-bold">${item.color}</span>` : ''}
                    </div>
                    <div class="text-[10px] text-gray-400 font-mono mt-0.5 flex items-center gap-2 flex-wrap">
                        ${(item.priceCodes || item.baseCode) ? `<span>Код: <b>${item.priceCodes || item.baseCode}</b></span>` : ''}
                        ${item.hasMultiPrice ? `<span class="text-amber-600 dark:text-amber-400 font-sans font-extrabold">⚡ Є кілька цін (разом усіх партій: ${item.multiPriceTotalQty} шт)</span>` : ''}
                        <span class="text-gray-400/80 truncate max-w-md" title="${item.title}">${item.title !== shortTitle ? `• ${item.title}` : ''}</span>
                    </div>
                </td>
                <td class="py-2 px-3 text-center w-28">
                    <span class="inline-block px-2.5 py-1 rounded-lg bg-gray-100 dark:bg-[#2C2C2E] text-gray-800 dark:text-gray-200 font-mono font-black text-xs">
                        ${item.expectedQty} шт
                    </span>
                </td>
                <td class="py-2 px-3 text-center w-44">
                    <div class="inline-flex items-center gap-1">
                        <div class="inline-flex items-center gap-1 bg-white dark:bg-[#2C2C2E] p-0.5 rounded-xl border-2 ${item.hasCount ? (item.diff === 0 ? 'border-emerald-400 dark:border-emerald-700' : 'border-rose-400 dark:border-rose-700') : 'border-gray-200 dark:border-gray-700'}">
                            <button type="button" onclick="window.stepRecountItemQty('${safeKey}', -1, ${item.expectedQty})"
                                class="w-7 h-7 rounded-lg bg-gray-100 dark:bg-[#1C1C1E] text-gray-700 dark:text-gray-200 hover:bg-gray-200 font-black text-xs flex items-center justify-center">−</button>
                            <input type="number" min="0" step="any" placeholder="—" value="${inputVal}"
                                data-item-key="${safeKey}"
                                onchange="window.updateRecountItemQty('${safeKey}', this.value)"
                                onkeydown="window.handleRecountInputKeydown(event, '${safeKey}')"
                                onwheel="this.blur()"
                                class="recount-qty-input no-spin w-14 text-center font-mono font-black text-xs bg-transparent outline-none text-gray-900 dark:text-white">
                            <button type="button" onclick="window.stepRecountItemQty('${safeKey}', 1, ${item.expectedQty})"
                                class="w-7 h-7 rounded-lg bg-gray-100 dark:bg-[#1C1C1E] text-gray-700 dark:text-gray-200 hover:bg-gray-200 font-black text-xs flex items-center justify-center">+</button>
                        </div>
                        <button type="button" onclick="window.setRecountItemEqual('${safeKey}', ${item.expectedQty})"
                            title="Швидко поставити Факт = База (${item.expectedQty} шт)"
                            class="w-7 h-7 rounded-lg ${item.hasCount && item.diff === 0 ? 'bg-emerald-600 text-white' : 'bg-gray-100 dark:bg-[#2C2C2E] text-gray-600 dark:text-gray-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 hover:text-emerald-700'} font-black text-xs flex items-center justify-center transition-colors">
                            =
                        </button>
                    </div>
                </td>
                <td class="py-2 px-3 text-center w-32">
                    ${diffBadge}
                </td>
            </tr>
        `;
    };

    // 3. Рендеримо кожну категорію (а всередині «Міні-блоки» — окремо BLENDS, DELIA, TEREA та 3 пач / 5 пач)
    const sectionsHtml = [];

    for (const catMeta of RECOUNT_CATEGORY_ORDER) {
        const catItems = filteredItems.filter(x => x.category === catMeta.key);
        if (catItems.length === 0) continue;

        const catExpected = catItems.reduce((acc, x) => acc + x.expectedQty, 0);
        const catCounted = catItems.filter(x => x.hasCount);
        const catFact = catCounted.reduce((acc, x) => acc + Number(x.factQty || 0), 0);
        const catDiff = catFact - catItems.filter(x => x.hasCount).reduce((acc, x) => acc + x.expectedQty, 0);
        const hasAnyMismatch = catCounted.some(x => x.diff !== 0);

        let catStatusHtml = '';
        if (catCounted.length === catItems.length && !hasAnyMismatch) {
            catStatusHtml = `<span class="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 text-[11px] font-black">🟢 Йдуть (${catFact}/${catExpected} шт)</span>`;
        } else if (hasAnyMismatch) {
            const sign = catDiff > 0 ? `+${catDiff}` : catDiff;
            catStatusHtml = `<span class="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-300 text-[11px] font-black">🔴 Розбіжність (${sign} шт)</span>`;
        } else {
            catStatusHtml = `<span class="px-2 py-0.5 rounded-full bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400 text-[11px] font-bold">⏳ Пораховано ${catCounted.length}/${catItems.length}</span>`;
        }

        if (catMeta.key === 'Міні-блоки') {
            // Спеціальне розділення всередині Міні-блоків: BLENDS, DELIA, TEREA (та поділ 3 пач / 5 пач)
            const subBlocksHtml = [];
            for (const subMeta of MINIBLOCK_SUBBRAND_ORDER) {
                const subItems = catItems.filter(x => x.subBrand === subMeta.key);
                if (subItems.length === 0) continue;

                subItems.sort((a, b) => {
                    if (a.packNum !== b.packNum) return a.packNum - b.packNum;
                    const tCmp = String(a.title || '').localeCompare(String(b.title || ''), 'uk');
                    if (tCmp !== 0) return tCmp;
                    return Number(a.price || 0) - Number(b.price || 0);
                });

                const subExpected = subItems.reduce((acc, x) => acc + x.expectedQty, 0);
                const subCounted = subItems.filter(x => x.hasCount);
                const subFact = subCounted.reduce((acc, x) => acc + Number(x.factQty || 0), 0);
                const subMismatch = subCounted.some(x => x.diff !== 0);
                const subRowsHtml = subItems.map(renderItemRow).join('');

                subBlocksHtml.push(`
                    <div class="rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden bg-white dark:bg-[#1C1C1E]">
                        <div class="px-3 py-2 border-b ${subMeta.headerClass} flex flex-wrap items-center justify-between gap-2">
                            <div class="flex items-center gap-2">
                                <span class="text-sm">${subMeta.icon}</span>
                                <span class="text-xs font-black uppercase tracking-wider">${subMeta.label}</span>
                                <span class="text-[11px] font-mono opacity-80">(${subItems.length} поз. • Факт: <b>${subFact}</b> / База: <b>${subExpected} шт</b>)</span>
                            </div>
                            <div class="flex items-center gap-2">
                                ${subCounted.length === subItems.length && !subMismatch
                                    ? `<span class="text-[10px] font-black text-emerald-700 dark:text-emerald-300">🟢 Йдуть</span>`
                                    : ''}
                                <button type="button" onclick="window.fillEmptyRecountWithExpected('Міні-блоки', '${subMeta.key}')"
                                    class="px-2 py-0.5 rounded-lg bg-white/90 dark:bg-[#1C1C1E] hover:bg-emerald-50 text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-gray-700 text-[10px] font-bold transition-colors">
                                    ✓ Все сходиться (${subMeta.key})
                                </button>
                            </div>
                        </div>
                        <div class="overflow-x-auto">
                            <table class="w-full text-left border-collapse">
                                <thead class="bg-gray-50 dark:bg-[#252528] text-[10px] font-extrabold uppercase tracking-wider text-gray-400 border-b border-gray-100 dark:border-gray-800">
                                    <tr>
                                        <th class="py-1.5 px-3">Міні-блок / Смак та Ціна</th>
                                        <th class="py-1.5 px-3 text-center w-28">По базі</th>
                                        <th class="py-1.5 px-3 text-center w-44">Факт (ввід)</th>
                                        <th class="py-1.5 px-3 text-center w-32">Різниця</th>
                                    </tr>
                                </thead>
                                <tbody class="divide-y divide-gray-100 dark:divide-gray-800/80 text-xs">
                                    ${subRowsHtml}
                                </tbody>
                            </table>
                        </div>
                    </div>
                `);
            }

            sectionsHtml.push(`
                <div class="rounded-2xl border-2 border-purple-200/80 dark:border-purple-900/50 overflow-hidden bg-purple-50/20 dark:bg-purple-950/10 p-3 space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="text-base">${catMeta.icon}</span>
                            <h4 class="text-xs sm:text-sm font-black uppercase tracking-wider text-gray-900 dark:text-white">${catMeta.label}</h4>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold ${catMeta.badgeBg}">${catItems.length} поз. • База: ${catExpected} шт</span>
                            ${catStatusHtml}
                        </div>
                        <button type="button" onclick="window.fillEmptyRecountWithExpected('Міні-блоки')"
                            class="px-2.5 py-1 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-[11px] font-extrabold transition-colors shadow-2xs">
                            ✓ Усі міні-блоки сходяться
                        </button>
                    </div>
                    <div class="space-y-2.5">
                        ${subBlocksHtml.join('')}
                    </div>
                </div>
            `);
        } else {
            // Звичайна категорія (Девайси, TEREA, DELIA, LEVIA, BLENDS, ZYN тощо)
            catItems.sort((a, b) => {
                const tCmp = String(a.title || '').localeCompare(String(b.title || ''), 'uk');
                if (tCmp !== 0) return tCmp;
                return Number(a.price || 0) - Number(b.price || 0);
            });

            sectionsHtml.push(`
                <div class="rounded-2xl border border-gray-200 dark:border-gray-800 overflow-hidden bg-white dark:bg-[#1C1C1E]">
                    <div class="px-3.5 py-2.5 bg-gray-50/90 dark:bg-[#242426] border-b border-gray-200/80 dark:border-gray-800 flex flex-wrap items-center justify-between gap-2">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="text-base">${catMeta.icon}</span>
                            <h4 class="text-xs sm:text-sm font-black uppercase tracking-wider text-gray-900 dark:text-white">${catMeta.label}</h4>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold ${catMeta.badgeBg}">${catItems.length} поз. • База: ${catExpected} шт</span>
                            ${catStatusHtml}
                        </div>
                        <button type="button" onclick="window.fillEmptyRecountWithExpected('${catMeta.key}')"
                            class="px-2.5 py-1 rounded-xl bg-white dark:bg-[#1C1C1E] hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-gray-700 dark:text-gray-200 hover:text-emerald-700 border border-gray-200 dark:border-gray-700 text-[11px] font-extrabold transition-colors shadow-2xs">
                            ✓ Все сходиться (${catMeta.key})
                        </button>
                    </div>
                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse">
                            <thead class="bg-gray-50/60 dark:bg-[#202022] text-[10px] font-extrabold uppercase tracking-wider text-gray-400 border-b border-gray-100 dark:border-gray-800">
                                <tr>
                                    <th class="py-1.5 px-3">Назва товару / Ціна та Колір</th>
                                    <th class="py-1.5 px-3 text-center w-28">По базі</th>
                                    <th class="py-1.5 px-3 text-center w-44">Факт (ввід)</th>
                                    <th class="py-1.5 px-3 text-center w-32">Різниця</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-gray-100 dark:divide-gray-800/80 text-xs">
                                ${catItems.map(renderItemRow).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            `);
        }
    }

    containerEl.innerHTML = sectionsHtml.join('');
};

function buildStockRecountSummaryText() {
    const items = getRecountNormalizedItems();
    if (items.length === 0) return '';

    const lines = [];
    const discrepancies = [];

    for (const catMeta of RECOUNT_CATEGORY_ORDER) {
        const catItems = items.filter(x => x.category === catMeta.key);
        if (catItems.length === 0) continue;

        if (catMeta.key === 'Міні-блоки') {
            const subSummaries = [];
            for (const subMeta of MINIBLOCK_SUBBRAND_ORDER) {
                const subItems = catItems.filter(x => x.subBrand === subMeta.key);
                if (subItems.length === 0) continue;

                const subExp = subItems.reduce((acc, x) => acc + x.expectedQty, 0);
                const subFact = subItems.reduce((acc, x) => acc + (x.hasCount ? Number(x.factQty || 0) : x.expectedQty), 0);
                const subDiffs = subItems.filter(x => x.hasCount && x.diff !== 0);

                if (subDiffs.length === 0) {
                    subSummaries.push(`${subMeta.key} (${subFact} шт ✅)`);
                } else {
                    const diffSum = subFact - subExp;
                    const sign = diffSum > 0 ? `+${diffSum}` : diffSum;
                    subSummaries.push(`${subMeta.key} (${subFact}/${subExp} шт ⚠️ ${sign})`);
                    subDiffs.forEach(d => {
                        const sSign = d.diff > 0 ? `+${d.diff}` : d.diff;
                        const pTag = d.price > 0 ? ` (${d.price} ₴)` : '';
                        discrepancies.push(`• [Міні-блок ${subMeta.key} ${d.packLabel}] ${cleanClientProductTitle(d.title, subMeta.key, d.color)}${pTag}: факт ${d.factQty} / база ${d.expectedQty} (${sSign} шт)`);
                    });
                }
            }
            if (subSummaries.length > 0) {
                lines.push(`📦 Міні-блоки: ${subSummaries.join(', ')}`);
            }
        } else {
            const catExp = catItems.reduce((acc, x) => acc + x.expectedQty, 0);
            const catFact = catItems.reduce((acc, x) => acc + (x.hasCount ? Number(x.factQty || 0) : x.expectedQty), 0);
            const catDiffs = catItems.filter(x => x.hasCount && x.diff !== 0);

            if (catDiffs.length === 0) {
                lines.push(`${catMeta.icon} ${catMeta.key}: йдуть (${catFact} шт ✅)`);
            } else {
                const diffSum = catFact - catExp;
                const sign = diffSum > 0 ? `+${diffSum}` : diffSum;
                lines.push(`${catMeta.icon} ${catMeta.key}: ${catFact}/${catExp} шт (⚠️ ${sign} шт)`);
                catDiffs.forEach(d => {
                    const sSign = d.diff > 0 ? `+${d.diff}` : d.diff;
                    const pTag = d.price > 0 ? ` (${d.price} ₴)` : '';
                    discrepancies.push(`• [${catMeta.key}] ${cleanClientProductTitle(d.title, catMeta.key, d.color)}${pTag}: факт ${d.factQty} / база ${d.expectedQty} (${sSign} шт)`);
                });
            }
        }
    }

    if (discrepancies.length > 0) {
        lines.push(`\n⚠️ Розбіжності (${discrepancies.length} поз.):\n` + discrepancies.join('\n'));
    } else {
        lines.push(`✅ Всі позиції сходяться 100%!`);
    }

    return lines.join('\n');
}

window.copyStockRecountReport = async function () {
    const text = buildStockRecountSummaryText();
    if (!text) {
        return showToast("Завантажте файл складу для формування звіту", "warning");
    }
    try {
        await navigator.clipboard.writeText(text);
        showToast("Звіт перерахунку складу скопійовано! 📋", "success");
    } catch (e) {
        showToast("Не вдалося скопіювати звіт", "error");
    }
};

window.applyRecountToEveningField = async function (autoSubmit = false) {
    triggerHaptic();
    const text = buildStockRecountSummaryText();
    if (!text) {
        return showToast("Завантажте файл складу для перерахунку", "warning");
    }

    const stockInput = document.getElementById('termStockText');
    if (stockInput) {
        stockInput.value = text;
    }

    const transferAuthor = document.getElementById('termStockTransferAuthorSelect')?.value || '';
    const stockAuthorSelect = document.getElementById('termStockAuthorSelect');
    if (stockAuthorSelect && !stockAuthorSelect.value && transferAuthor) {
        stockAuthorSelect.value = transferAuthor;
    }

    window.closeStockTransferModal();

    if (autoSubmit) {
        await window.submitStockCount();
    } else {
        showToast("Підсумок підставлено у Вечірній перерахунок складу 📝", "success");
        stockInput?.focus();
    }
};


// =========================================================================
// 22. ТАЄМНИЙ ПОКУПЕЦЬ (ВИБІР АНКЕТИ, ПУНКТИ З РОЗГОРТАННЯМ ОПИСУ ТА РЕДАКТОР)
// =========================================================================

const DEFAULT_CLIENT_MYSTERY_FORMS = [
    {
        id: 'ms_default_device',
        title: 'Консультація по девайсу',
        icon: '📱',
        items: [
            {
                id: 'ms_d_1',
                title: '1. Привітання та встановлення контакту',
                description: 'Привітатися з клієнтом протягом перших 15 секунд з усмішкою, встановити зоровий контакт та створити доброзичливу атмосферу.'
            },
            {
                id: 'ms_d_2',
                title: '2. Перевірка віку (18+) та виявлення потреб',
                description: 'Уточнити, чи виповнилося клієнту 18 років і чи є він повнолітнім споживачем нікотину. Дізнатися досвід користування та вподобання.'
            },
            {
                id: 'ms_d_3',
                title: '3. Презентація системи та її переваг',
                description: 'Продемонструвати актуальні моделі (ILUMA / lil), розповісти про технологію нагрівання без горіння, попелу та диму, показати кольори.'
            },
            {
                id: 'ms_d_4',
                title: '4. Підбір стіків та додаткових сервісів',
                description: 'Допомогти обрати смаки стіків (TEREA / DELIA / LEVIA), розповісти про гарантію, сервісну підтримку та аксесуари.'
            },
            {
                id: 'ms_d_5',
                title: '5. Завершення візиту та прощання',
                description: 'Перевірити комплектацію та реєстрацію, видати чек, подякувати за покупку та побажати гарного дня.'
            }
        ]
    },
    {
        id: 'ms_default_sticks',
        title: 'Покупка стіків / Швидкий візит',
        icon: '🌿',
        items: [
            {
                id: 'ms_s_1',
                title: '1. Швидке привітання',
                description: 'Привітатися з клієнтом при вході або біля каси, підтримувати позитивний тон спілкування.'
            },
            {
                id: 'ms_s_2',
                title: '2. Ідентифікація клієнта в базі',
                description: 'Запитати номер телефону або QR-код профілю клієнта перед проведенням продажу.'
            },
            {
                id: 'ms_s_3',
                title: '3. Пропозиція новинок або міні-блоків',
                description: 'Повідомити про актуальні новинки смаків або запропонувати зручний формат міні-блоку (3 пач / 5 пач) чи блоку.'
            },
            {
                id: 'ms_s_4',
                title: '4. Розрахунок, чек та прощання',
                description: 'Озвучити суму, провести оплату, обов\'язково видати фіскальний чек та тепло попрощатися.'
            }
        ]
    }
];

let mysteryShopperState = {
    modalTab: 'pass',       // 'pass' | 'edit'
    activeFormId: null,     // id обраної анкети для проходження
    expandedItems: new Set(), // id розгорнутих пунктів (де відкритий опис)
    checkedMap: {},         // { [formId]: { [itemId]: true } }
    editorForms: [],        // копія анкет для редагування
    editorActiveIdx: 0
};

function getStoreMysteryForms(store = terminalState.store) {
    const raw = store?.mysteryShopperForms;
    if (Array.isArray(raw) && raw.length > 0) {
        return raw;
    }
    return DEFAULT_CLIENT_MYSTERY_FORMS;
}

function getMysteryProgressStorageKey() {
    const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId') || 'default';
    return `shifter_mystery_progress_${storeId}`;
}

function loadMysteryProgressCache() {
    try {
        const raw = localStorage.getItem(getMysteryProgressStorageKey());
        if (raw) {
            mysteryShopperState.checkedMap = JSON.parse(raw) || {};
        }
    } catch (e) {
        mysteryShopperState.checkedMap = {};
    }
}

function saveMysteryProgressCache() {
    try {
        localStorage.setItem(getMysteryProgressStorageKey(), JSON.stringify(mysteryShopperState.checkedMap || {}));
    } catch (e) { }
}

function getActiveMysteryForm(store = terminalState.store) {
    const forms = getStoreMysteryForms(store);
    if (forms.length === 0) return null;
    let found = forms.find(f => String(f.id) === String(mysteryShopperState.activeFormId));
    if (!found) {
        found = forms[0];
        mysteryShopperState.activeFormId = found.id;
    }
    return found;
}

function escapeHtmlAttr(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// Стиснення зображення перед збереженням в анкету Таємного покупця (до 1280px, JPEG 0.82)
function compressMysteryImageFile(file) {
    return new Promise((resolve, reject) => {
        if (!file || !file.type || !file.type.startsWith('image/')) {
            return reject(new Error('Оберіть файл зображення'));
        }
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Не вдалося прочитати файл'));
        reader.onload = (ev) => {
            const img = new Image();
            img.onerror = () => reject(new Error('Помилка декодування зображення'));
            img.onload = () => {
                const maxDim = 1280;
                let w = img.width || 800;
                let h = img.height || 600;
                if (w > maxDim || h > maxDim) {
                    if (w >= h) {
                        h = Math.round((h * maxDim) / w);
                        w = maxDim;
                    } else {
                        w = Math.round((w * maxDim) / h);
                        h = maxDim;
                    }
                }
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, w, h);
                resolve(canvas.toDataURL('image/jpeg', 0.82));
            };
            img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
    });
}
window.compressMysteryImageFile = compressMysteryImageFile;

window.openMysteryImageLightbox = function (src) {
    if (!src) return;
    const modal = document.getElementById('termMysteryImageLightbox');
    const img = document.getElementById('termMysteryLightboxImg');
    if (modal && img) {
        img.src = src;
        modal.classList.remove('hidden');
    } else {
        // Fallback якщо відкрито з налаштувань SM поза терміналом
        const overlay = document.createElement('div');
        overlay.className = 'fixed inset-0 z-[150] bg-black/85 backdrop-blur-md flex items-center justify-center p-4 cursor-zoom-out';
        overlay.onclick = () => overlay.remove();
        overlay.innerHTML = `<img src="${escapeHtmlAttr(src)}" class="max-w-[94vw] max-h-[88vh] object-contain rounded-2xl shadow-2xl border border-white/15">`;
        document.body.appendChild(overlay);
    }
};

window.closeMysteryImageLightbox = function () {
    const modal = document.getElementById('termMysteryImageLightbox');
    if (modal) modal.classList.add('hidden');
};

// Вбудований віджет Таємного покупця у картці чек-ліста на головному екрані Терміналу
function renderMysteryInlineWidget(store, badgeEl, progressBar) {
    const box = document.getElementById('termMysteryInlineBox');
    if (!box) return;

    loadMysteryProgressCache();
    const forms = getStoreMysteryForms(store);
    const activeForm = getActiveMysteryForm(store);

    if (!activeForm) {
        box.innerHTML = `
            <div class="p-4 text-center text-xs text-gray-400">
                Немає створених анкет.
                <button type="button" onclick="window.openMysteryShopperModal('edit')" class="block mx-auto mt-2 px-3 py-1.5 rounded-xl bg-purple-600 text-white font-bold">
                    ➕ Створити анкету
                </button>
            </div>
        `;
        return;
    }

    const items = Array.isArray(activeForm.items) ? activeForm.items : [];
    const formChecks = mysteryShopperState.checkedMap[activeForm.id] || {};
    const doneCount = items.filter(it => Boolean(formChecks[it.id])).length;
    const totalCount = items.length;
    const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

    if (progressBar) {
        progressBar.style.width = `${pct}%`;
        progressBar.className = (totalCount > 0 && doneCount === totalCount)
            ? "h-full bg-emerald-500 transition-all duration-300"
            : "h-full bg-purple-500 transition-all duration-300";
    }
    if (badgeEl) {
        badgeEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300";
        badgeEl.innerText = `${doneCount}/${totalCount} (${pct}%)`;
    }

    const formPillsHtml = forms.map(f => {
        const isAct = String(f.id) === String(activeForm.id);
        const safeId = String(f.id).replace(/'/g, "\\'");
        return `
            <button type="button" onclick="window.selectMysteryActiveForm('${safeId}')"
                class="px-2 py-1 rounded-lg text-[10px] font-extrabold transition-all flex items-center gap-1 ${isAct
                    ? 'bg-purple-600 text-white shadow-2xs'
                    : 'bg-gray-100 dark:bg-[#2C2C2E] text-gray-700 dark:text-gray-300 hover:bg-purple-50 dark:hover:bg-purple-900/30'}">
                <span>${f.icon || '🕵️'}</span>
                <span class="truncate max-w-[140px]">${escapeHtmlAttr(f.title)}</span>
            </button>
        `;
    }).join('');

    const itemsHtml = items.map(it => {
        const isChecked = Boolean(formChecks[it.id]);
        const isExpanded = mysteryShopperState.expandedItems.has(it.id);
        const safeFormId = String(activeForm.id).replace(/'/g, "\\'");
        const safeItemId = String(it.id).replace(/'/g, "\\'");
        const hasDesc = Boolean(String(it.description || '').trim());
        const itemImages = Array.isArray(it.images) ? it.images.filter(Boolean) : [];
        const hasImages = itemImages.length > 0;
        const isExpandable = hasDesc || hasImages;

        const inlineImagesHtml = hasImages ? `
            <div class="grid grid-cols-2 sm:grid-cols-3 gap-1.5 ${hasDesc ? 'mt-2' : ''}">
                ${itemImages.map(imgSrc => `
                    <img src="${escapeHtmlAttr(imgSrc)}" alt="Фото пункту"
                        onclick="event.stopPropagation(); window.openMysteryImageLightbox(this.src)"
                        class="w-full h-24 object-cover rounded-lg border border-gray-200 dark:border-gray-700 cursor-zoom-in hover:opacity-90 transition-opacity">
                `).join('')}
            </div>
        ` : '';

        return `
            <div class="rounded-xl border transition-all overflow-hidden ${isChecked
                ? 'bg-emerald-50/40 dark:bg-emerald-950/20 border-emerald-200/80 dark:border-emerald-800/50'
                : 'bg-gray-50 dark:bg-[#2C2C2E] border-gray-200/70 dark:border-gray-800'}">
                <div onclick="window.toggleMysteryItemExpand('${safeItemId}')"
                    class="p-2 flex items-center justify-between gap-2 cursor-pointer hover:bg-gray-100/80 dark:hover:bg-gray-700/40 select-none">
                    <div class="flex items-center gap-2 min-w-0 flex-1">
                        <button type="button"
                            onclick="event.stopPropagation(); window.toggleMysteryItemCheck('${safeFormId}', '${safeItemId}')"
                            class="w-4 h-4 rounded-md border flex items-center justify-center text-[10px] shrink-0 transition-colors ${isChecked
                                ? 'bg-emerald-500 border-emerald-500 text-white font-bold'
                                : 'border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1C1C1E]'}">
                            ${isChecked ? '✓' : ''}
                        </button>
                        <span class="text-xs font-bold ${isChecked ? 'line-through text-gray-400' : 'text-gray-800 dark:text-gray-100'} leading-snug">
                            ${escapeHtmlAttr(it.title)}
                        </span>
                        ${hasImages ? `<span class="px-1.5 py-0.2 rounded bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 text-[9px] font-extrabold shrink-0">🖼️ ${itemImages.length}</span>` : ''}
                    </div>
                    ${isExpandable ? `
                        <span class="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-purple-100/80 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 shrink-0">
                            ${isExpanded ? 'Згорнути ▴' : 'Опис ▾'}
                        </span>
                    ` : ''}
                </div>
                ${(isExpandable && isExpanded) ? `
                    <div class="px-3 py-2 bg-white/90 dark:bg-[#1C1C1E]/90 border-t border-gray-200/60 dark:border-gray-800 text-[11px] text-gray-600 dark:text-gray-300 leading-relaxed">
                        ${hasDesc ? `<div class="whitespace-pre-line">${escapeHtmlAttr(it.description)}</div>` : ''}
                        ${inlineImagesHtml}
                    </div>
                ` : ''}
            </div>
        `;
    }).join('');

    box.innerHTML = `
        <div class="flex items-center justify-between gap-1.5 flex-wrap pb-1 border-b border-gray-100 dark:border-gray-800">
            <div class="flex items-center gap-1 flex-wrap">
                ${formPillsHtml}
            </div>
            <div class="flex items-center gap-1">
                <button type="button" onclick="window.resetMysteryFormProgress()" title="Скинути відмітки для нового візиту"
                    class="px-2 py-1 rounded-lg bg-gray-100 dark:bg-[#2C2C2E] hover:bg-rose-100 text-gray-600 dark:text-gray-300 hover:text-rose-600 text-[10px] font-bold">
                    🔄
                </button>
                <button type="button" onclick="window.openMysteryShopperModal('pass')" title="Відкрити на весь екран"
                    class="px-2 py-1 rounded-lg bg-purple-50 dark:bg-purple-900/30 hover:bg-purple-100 text-purple-600 dark:text-purple-300 text-[10px] font-extrabold">
                    ⛶ Розгорнути
                </button>
                <button type="button" onclick="window.openMysteryShopperModal('edit')" title="Редагувати або створити анкети"
                    class="px-2 py-1 rounded-lg bg-gray-100 dark:bg-[#2C2C2E] hover:bg-indigo-100 text-gray-600 dark:text-gray-300 text-[10px] font-bold">
                    ✏️
                </button>
            </div>
        </div>
        <div class="space-y-1.5 max-h-72 overflow-y-auto custom-scrollbar pr-0.5">
            ${itemsHtml}
        </div>
    `;
}

window.openMysteryShopperModal = function (initialTab = 'pass', formId = null) {
    triggerHaptic();
    const modal = document.getElementById('termMysteryShopperModal');
    if (!modal) return;

    loadMysteryProgressCache();
    if (formId) {
        mysteryShopperState.activeFormId = formId;
    } else if (!mysteryShopperState.activeFormId) {
        const first = getStoreMysteryForms()[0];
        if (first) mysteryShopperState.activeFormId = first.id;
    }

    // Копіюємо анкети в буфер редактора
    mysteryShopperState.editorForms = JSON.parse(JSON.stringify(getStoreMysteryForms()));
    const activeIdx = mysteryShopperState.editorForms.findIndex(f => String(f.id) === String(mysteryShopperState.activeFormId));
    mysteryShopperState.editorActiveIdx = activeIdx >= 0 ? activeIdx : 0;

    modal.classList.remove('hidden');
    window.switchMysteryShopperModalTab(initialTab);
};

window.closeMysteryShopperModal = function () {
    triggerHaptic();
    document.getElementById('termMysteryShopperModal')?.classList.add('hidden');
};

window.switchMysteryShopperModalTab = function (tab) {
    mysteryShopperState.modalTab = tab === 'edit' ? 'edit' : 'pass';

    const tabPass = document.getElementById('mysteryModalTabPass');
    const tabEdit = document.getElementById('mysteryModalTabEdit');
    const btnPass = document.getElementById('btnMysteryModalTabPass');
    const btnEdit = document.getElementById('btnMysteryModalTabEdit');
    const saveBtn = document.getElementById('btnSaveMysteryFormsModal');
    const footerHint = document.getElementById('mysteryModalFooterHint');

    const activeCls = "px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all bg-white dark:bg-[#2C2C2E] text-purple-600 dark:text-purple-400 shadow-2xs";
    const inactiveCls = "px-3 py-1.5 rounded-lg text-xs font-bold transition-all text-gray-500 hover:text-gray-800 dark:hover:text-gray-200";

    if (mysteryShopperState.modalTab === 'pass') {
        tabPass?.classList.remove('hidden');
        tabEdit?.classList.add('hidden');
        if (btnPass) btnPass.className = activeCls;
        if (btnEdit) btnEdit.className = inactiveCls;
        saveBtn?.classList.add('hidden');
        if (footerHint) footerHint.innerText = '💡 Натисніть на будь-який пункт, щоб розгорнути детальний опис / скрипт';
        renderMysteryModalPassTab();
    } else {
        tabPass?.classList.add('hidden');
        tabEdit?.classList.remove('hidden');
        if (btnPass) btnPass.className = inactiveCls;
        if (btnEdit) btnEdit.className = activeCls;
        saveBtn?.classList.remove('hidden');
        if (footerHint) footerHint.innerText = '✏️ Створіть власні анкети або відредагуйте пункти та натисніть «Зберегти анкети»';
        renderMysteryModalEditTab();
    }
};

window.selectMysteryActiveForm = function (formId) {
    triggerHaptic();
    mysteryShopperState.activeFormId = formId;
    renderMysteryModalPassTab();
    if (terminalState.store && terminalState.checklistManualTab === 'mystery') {
        renderChecklists(terminalState.store);
    }
};

window.toggleMysteryItemExpand = function (itemId) {
    triggerHaptic('light');
    if (mysteryShopperState.expandedItems.has(itemId)) {
        mysteryShopperState.expandedItems.delete(itemId);
    } else {
        mysteryShopperState.expandedItems.add(itemId);
    }
    renderMysteryModalPassTab();
    if (terminalState.store && terminalState.checklistManualTab === 'mystery') {
        renderChecklists(terminalState.store);
    }
};

window.toggleAllMysteryDescriptions = function () {
    triggerHaptic();
    const form = getActiveMysteryForm();
    if (!form || !Array.isArray(form.items)) return;

    const allExpanded = form.items.every(it => mysteryShopperState.expandedItems.has(it.id));
    if (allExpanded) {
        form.items.forEach(it => mysteryShopperState.expandedItems.delete(it.id));
    } else {
        form.items.forEach(it => mysteryShopperState.expandedItems.add(it.id));
    }
    renderMysteryModalPassTab();
    if (terminalState.store && terminalState.checklistManualTab === 'mystery') {
        renderChecklists(terminalState.store);
    }
};

window.toggleMysteryItemCheck = function (formId, itemId) {
    triggerHaptic('light');
    if (!mysteryShopperState.checkedMap[formId]) {
        mysteryShopperState.checkedMap[formId] = {};
    }
    if (mysteryShopperState.checkedMap[formId][itemId]) {
        delete mysteryShopperState.checkedMap[formId][itemId];
    } else {
        mysteryShopperState.checkedMap[formId][itemId] = true;
    }
    saveMysteryProgressCache();
    renderMysteryModalPassTab();
    if (terminalState.store && terminalState.checklistManualTab === 'mystery') {
        renderChecklists(terminalState.store);
    }
};

window.resetMysteryFormProgress = function () {
    triggerHaptic();
    const form = getActiveMysteryForm();
    if (!form) return;
    mysteryShopperState.checkedMap[form.id] = {};
    saveMysteryProgressCache();
    renderMysteryModalPassTab();
    if (terminalState.store && terminalState.checklistManualTab === 'mystery') {
        renderChecklists(terminalState.store);
    }
    showToast(`Відмітки анкети «${form.title}» скинуто`, "info");
};

function renderMysteryModalPassTab() {
    const selectorBar = document.getElementById('mysteryFormsSelectorBar');
    const titleEl = document.getElementById('mysteryActiveFormTitle');
    const badgeEl = document.getElementById('mysteryProgressBadge');
    const progressBar = document.getElementById('mysteryModalProgressBar');
    const itemsContainer = document.getElementById('mysteryPassItemsContainer');
    const toggleAllBtn = document.getElementById('btnToggleAllMysteryDesc');

    if (!itemsContainer) return;

    const forms = getStoreMysteryForms();
    const activeForm = getActiveMysteryForm();

    if (!activeForm) {
        if (selectorBar) selectorBar.innerHTML = '';
        itemsContainer.innerHTML = `
            <div class="py-10 text-center text-gray-400 text-xs">
                Немає жодної анкети. Перейдіть у вкладку «✏️ Редактор анкет», щоб створити першу анкету.
            </div>
        `;
        return;
    }

    if (selectorBar) {
        selectorBar.innerHTML = forms.map(f => {
            const isAct = String(f.id) === String(activeForm.id);
            const fChecks = mysteryShopperState.checkedMap[f.id] || {};
            const fItems = Array.isArray(f.items) ? f.items : [];
            const fDone = fItems.filter(i => Boolean(fChecks[i.id])).length;
            const safeId = String(f.id).replace(/'/g, "\\'");

            return `
                <button type="button" onclick="window.selectMysteryActiveForm('${safeId}')"
                    class="px-3.5 py-2 rounded-2xl text-xs font-extrabold transition-all flex items-center gap-2 cursor-pointer ${isAct
                        ? 'bg-purple-600 text-white shadow-md shadow-purple-500/20'
                        : 'bg-gray-100 dark:bg-[#2C2C2E] text-gray-700 dark:text-gray-200 hover:bg-purple-50 dark:hover:bg-purple-900/30 border border-gray-200/80 dark:border-gray-700'}">
                    <span class="text-base">${f.icon || '🕵️'}</span>
                    <span>${escapeHtmlAttr(f.title)}</span>
                    <span class="px-1.5 py-0.5 rounded-lg text-[10px] font-mono ${isAct ? 'bg-white/20 text-white' : 'bg-white dark:bg-[#1C1C1E] text-gray-500'}">
                        ${fDone}/${fItems.length}
                    </span>
                </button>
            `;
        }).join('');
    }

    const items = Array.isArray(activeForm.items) ? activeForm.items : [];
    const formChecks = mysteryShopperState.checkedMap[activeForm.id] || {};
    const doneCount = items.filter(it => Boolean(formChecks[it.id])).length;
    const totalCount = items.length;
    const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

    if (titleEl) titleEl.innerText = `${activeForm.icon || '🕵️'} ${activeForm.title}`;
    if (badgeEl) badgeEl.innerText = `Виконано: ${doneCount} / ${totalCount} (${pct}%)`;
    if (progressBar) progressBar.style.width = `${pct}%`;

    if (toggleAllBtn && items.length > 0) {
        const allExpanded = items.every(it => mysteryShopperState.expandedItems.has(it.id));
        toggleAllBtn.innerText = allExpanded ? '📕 Згорнути всі описи' : '📖 Розгорнути всі описи';
    }

    if (items.length === 0) {
        itemsContainer.innerHTML = `
            <div class="p-8 rounded-2xl border border-dashed border-gray-300 dark:border-gray-700 text-center text-xs text-gray-400">
                В цій анкеті ще немає пунктів. Натисніть «✏️ Редактор анкет», щоб додати пункти та їх описи.
            </div>
        `;
        return;
    }

    const safeFormId = String(activeForm.id).replace(/'/g, "\\'");

    itemsContainer.innerHTML = items.map((it, idx) => {
        const isChecked = Boolean(formChecks[it.id]);
        const isExpanded = mysteryShopperState.expandedItems.has(it.id);
        const safeItemId = String(it.id).replace(/'/g, "\\'");
        const hasDesc = Boolean(String(it.description || '').trim());
        const itemImages = Array.isArray(it.images) ? it.images.filter(Boolean) : [];
        const hasImages = itemImages.length > 0;
        const isExpandable = hasDesc || hasImages;

        const imagesGridHtml = hasImages ? `
            <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 ${hasDesc ? 'mt-3 pt-2.5 border-t border-purple-200/50 dark:border-gray-800' : ''}">
                ${itemImages.map((imgSrc, imgIdx) => `
                    <div class="group relative rounded-xl overflow-hidden border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1C1C1E] shadow-2xs">
                        <img src="${escapeHtmlAttr(imgSrc)}" alt="Ілюстрація #${imgIdx + 1}"
                            onclick="event.stopPropagation(); window.openMysteryImageLightbox(this.src)"
                            class="w-full max-h-56 object-contain bg-black/5 dark:bg-black/40 cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.01]">
                        <div onclick="event.stopPropagation(); window.openMysteryImageLightbox('${escapeHtmlAttr(imgSrc)}')"
                            class="px-2 py-1 text-[10px] font-bold text-gray-500 dark:text-gray-400 flex items-center justify-between cursor-pointer hover:text-purple-600">
                            <span>🖼️ Фото #${imgIdx + 1}</span>
                            <span>🔍 Збільшити</span>
                        </div>
                    </div>
                `).join('')}
            </div>
        ` : '';

        return `
            <div class="rounded-2xl border transition-all overflow-hidden ${isChecked
                ? 'bg-emerald-50/40 dark:bg-emerald-950/15 border-emerald-300/80 dark:border-emerald-800/60'
                : (isExpanded
                    ? 'bg-white dark:bg-[#222225] border-purple-300 dark:border-purple-800/80 shadow-sm'
                    : 'bg-gray-50/80 dark:bg-[#242427] border-gray-200/80 dark:border-gray-800 hover:border-purple-300 dark:hover:border-purple-800/60')}">

                <!-- Шапка пункту: галочка + коротка назва + індикатор розгортання опису -->
                <div onclick="window.toggleMysteryItemExpand('${safeItemId}')"
                    class="p-3.5 flex items-center justify-between gap-3 cursor-pointer select-none">
                    <div class="flex items-center gap-3 min-w-0 flex-1">
                        <button type="button"
                            onclick="event.stopPropagation(); window.toggleMysteryItemCheck('${safeFormId}', '${safeItemId}')"
                            title="${isChecked ? 'Зняти відмітку' : 'Позначити пункт виконаним'}"
                            class="w-6 h-6 rounded-xl border-2 flex items-center justify-center text-xs font-black shrink-0 transition-all active:scale-90 ${isChecked
                                ? 'bg-emerald-500 border-emerald-500 text-white shadow-xs'
                                : 'border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1C1C1E] hover:border-purple-500'}">
                            ${isChecked ? '✓' : ''}
                        </button>
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="text-xs sm:text-sm font-extrabold ${isChecked ? 'line-through text-gray-400 dark:text-gray-500' : 'text-gray-900 dark:text-white'} leading-snug">
                                    ${escapeHtmlAttr(it.title)}
                                </span>
                                ${hasImages ? `
                                    <span class="px-2 py-0.5 rounded-lg bg-indigo-100/90 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 text-[10px] font-extrabold">
                                        🖼️ ${itemImages.length} фото
                                    </span>
                                ` : ''}
                            </div>
                            ${(!isExpanded && hasDesc) ? `
                                <div class="text-[11px] text-gray-400 dark:text-gray-500 truncate mt-0.5">
                                    ${escapeHtmlAttr(it.description)}
                                </div>
                            ` : ''}
                        </div>
                    </div>

                    <div class="flex items-center gap-2 shrink-0">
                        ${isExpandable ? `
                            <span class="px-2.5 py-1 rounded-xl text-[11px] font-extrabold transition-colors ${isExpanded
                                ? 'bg-purple-600 text-white'
                                : 'bg-purple-100/80 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300'}">
                                ${isExpanded ? 'Згорнути ▴' : 'Детальніше ▾'}
                            </span>
                        ` : `<span class="text-[10px] text-gray-400">Без опису</span>`}
                    </div>
                </div>

                <!-- Розгорнутий опис та картинки пункту анкети -->
                ${(isExpandable && isExpanded) ? `
                    <div class="px-4 py-3.5 bg-purple-50/40 dark:bg-[#1A1A1D] border-t border-purple-100 dark:border-gray-800 text-xs sm:text-sm text-gray-700 dark:text-gray-200 leading-relaxed">
                        <div class="text-[10px] font-black uppercase tracking-wider text-purple-600 dark:text-purple-400 mb-1">
                            📌 Опис та стандарти пункту:
                        </div>
                        ${hasDesc ? `<div class="whitespace-pre-line">${escapeHtmlAttr(it.description)}</div>` : ''}
                        ${imagesGridHtml}
                    </div>
                ` : ''}
            </div>
        `;
    }).join('');
}

// --- РЕДАКТОР АНКЕТ У МОДАЛЬНОМУ ВІКНІ ТЕРМІНАЛУ ---

function renderMysteryModalEditTab() {
    const formsBar = document.getElementById('mysteryEditorFormsBar');
    const iconInput = document.getElementById('mysteryEditFormIcon');
    const titleInput = document.getElementById('mysteryEditFormTitle');
    const itemsList = document.getElementById('mysteryEditorItemsList');

    if (!formsBar || !itemsList) return;

    if (!Array.isArray(mysteryShopperState.editorForms) || mysteryShopperState.editorForms.length === 0) {
        mysteryShopperState.editorForms = [
            {
                id: `ms_form_${Date.now()}`,
                title: 'Нова анкета Таємного покупця',
                icon: '🕵️',
                items: [
                    { id: `ms_item_${Date.now()}_1`, title: '1. Привітання з клієнтом', description: 'Привітатися з усмішкою та встановити зоровий контакт.', images: [] }
                ]
            }
        ];
        mysteryShopperState.editorActiveIdx = 0;
    }

    if (mysteryShopperState.editorActiveIdx >= mysteryShopperState.editorForms.length) {
        mysteryShopperState.editorActiveIdx = Math.max(0, mysteryShopperState.editorForms.length - 1);
    }

    const activeForm = mysteryShopperState.editorForms[mysteryShopperState.editorActiveIdx];

    formsBar.innerHTML = mysteryShopperState.editorForms.map((f, idx) => {
        const isAct = idx === mysteryShopperState.editorActiveIdx;
        return `
            <button type="button" onclick="window.selectMysteryEditorForm(${idx})"
                class="px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 ${isAct
                    ? 'bg-purple-600 text-white shadow-sm'
                    : 'bg-white dark:bg-[#1C1C1E] text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 hover:border-purple-400'}">
                <span>${escapeHtmlAttr(f.icon || '🕵️')}</span>
                <span>${escapeHtmlAttr(f.title || `Анкета #${idx + 1}`)}</span>
                <span class="text-[10px] opacity-75">(${(f.items || []).length})</span>
            </button>
        `;
    }).join('');

    if (iconInput) iconInput.value = activeForm.icon || '🕵️';
    if (titleInput) titleInput.value = activeForm.title || '';

    const items = Array.isArray(activeForm.items) ? activeForm.items : [];
    if (items.length === 0) {
        itemsList.innerHTML = `
            <div class="p-6 rounded-xl bg-gray-50 dark:bg-[#242426] text-center text-xs text-gray-400">
                Немає пунктів у цій анкеті. Натисніть «+ Додати пункт» нижче.
            </div>
        `;
        return;
    }

    itemsList.innerHTML = items.map((it, idx) => {
        const itemImages = Array.isArray(it.images) ? it.images.filter(Boolean) : [];
        const thumbsHtml = itemImages.length > 0 ? `
            <div class="flex items-center gap-2 flex-wrap pt-1">
                ${itemImages.map((imgSrc, imgIdx) => `
                    <div class="relative group w-20 h-20 rounded-xl overflow-hidden border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1C1C1E] shadow-2xs">
                        <img src="${escapeHtmlAttr(imgSrc)}" alt="Фото #${imgIdx + 1}"
                            onclick="window.openMysteryImageLightbox(this.src)"
                            class="w-full h-full object-cover cursor-zoom-in">
                        <button type="button" onclick="window.removeMysteryEditorItemImage(${idx}, ${imgIdx})"
                            title="Видалити картинку"
                            class="absolute top-1 right-1 w-5 h-5 rounded-full bg-rose-600/90 hover:bg-rose-600 text-white text-[10px] font-black flex items-center justify-center shadow-sm">
                            ✕
                        </button>
                    </div>
                `).join('')}
            </div>
        ` : '';

        return `
        <div class="p-3 rounded-2xl bg-gray-50 dark:bg-[#242427] border border-gray-200/80 dark:border-gray-800 space-y-2">
            <div class="flex items-center justify-between gap-2 flex-wrap">
                <div class="flex items-center gap-2">
                    <span class="px-2 py-0.5 rounded-md bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-mono text-[10px] font-black">
                        Пункт #${idx + 1}
                    </span>
                    <label class="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-600 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/60 text-[11px] font-extrabold cursor-pointer transition-colors flex items-center gap-1">
                        <span>📷 Додати картинку</span>
                        <input type="file" accept="image/*" multiple class="hidden"
                            onchange="window.handleMysteryItemImageSelect(event, ${idx})">
                    </label>
                </div>
                <div class="flex items-center gap-1">
                    <button type="button" onclick="window.moveMysteryEditorItem(${idx}, -1)" ${idx === 0 ? 'disabled' : ''}
                        title="Перемістити вище"
                        class="w-7 h-7 rounded-lg bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 disabled:opacity-30 text-xs font-bold">↑</button>
                    <button type="button" onclick="window.moveMysteryEditorItem(${idx}, 1)" ${idx === items.length - 1 ? 'disabled' : ''}
                        title="Перемістити нижче"
                        class="w-7 h-7 rounded-lg bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 disabled:opacity-30 text-xs font-bold">↓</button>
                    <button type="button" onclick="window.removeMysteryEditorItem(${idx})"
                        title="Видалити цей пункт"
                        class="w-7 h-7 rounded-lg bg-white dark:bg-[#1C1C1E] hover:bg-rose-50 border border-gray-200 dark:border-gray-700 text-rose-500 text-xs font-bold">✕</button>
                </div>
            </div>
            <div>
                <input type="text" value="${escapeHtmlAttr(it.title)}"
                    placeholder="Коротка назва пункту (напр.: 1. Привітання та зоровий контакт)"
                    oninput="window.updateMysteryEditorItemField(${idx}, 'title', this.value)"
                    class="w-full p-2 text-xs font-extrabold bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 rounded-xl outline-none focus:ring-2 focus:ring-purple-500 text-gray-900 dark:text-white">
            </div>
            <div>
                <textarea rows="2"
                    placeholder="Детальний опис / скрипт пункту (можна також вставити скріншот через Ctrl+V)..."
                    oninput="window.updateMysteryEditorItemField(${idx}, 'description', this.value)"
                    onpaste="window.handleMysteryItemPaste(event, ${idx})"
                    class="w-full p-2 text-xs bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 rounded-xl outline-none focus:ring-2 focus:ring-purple-500 text-gray-700 dark:text-gray-200 resize-y">${escapeHtmlAttr(it.description)}</textarea>
            </div>
            ${thumbsHtml}
        </div>
        `;
    }).join('');
}

window.handleMysteryItemImageSelect = async function (event, itemIdx) {
    const files = Array.from(event.target?.files || []);
    if (event.target) event.target.value = '';
    if (files.length === 0) return;
    await addCompressedImagesToMysteryEditorItem(itemIdx, files);
};

window.handleMysteryItemPaste = async function (event, itemIdx) {
    const items = Array.from(event.clipboardData?.items || []);
    const imageFiles = items
        .filter(it => it.type && it.type.startsWith('image/'))
        .map(it => it.getAsFile())
        .filter(Boolean);
    if (imageFiles.length === 0) return;
    event.preventDefault();
    await addCompressedImagesToMysteryEditorItem(itemIdx, imageFiles);
};

async function addCompressedImagesToMysteryEditorItem(itemIdx, files) {
    const activeForm = mysteryShopperState.editorForms[mysteryShopperState.editorActiveIdx];
    const targetItem = activeForm?.items?.[itemIdx];
    if (!targetItem) return;
    if (!Array.isArray(targetItem.images)) targetItem.images = [];

    for (const file of files) {
        if (targetItem.images.length >= 8) {
            showToast("Максимум 8 картинок до одного пункту", "warning");
            break;
        }
        try {
            const dataUrl = await compressMysteryImageFile(file);
            targetItem.images.push(dataUrl);
        } catch (err) {
            showToast("Не вдалося обробити зображення", "error");
        }
    }
    renderMysteryModalEditTab();
    showToast("Картинку додано до пункту 🖼️", "success");
}

window.removeMysteryEditorItemImage = function (itemIdx, imgIdx) {
    triggerHaptic('light');
    const activeForm = mysteryShopperState.editorForms[mysteryShopperState.editorActiveIdx];
    const targetItem = activeForm?.items?.[itemIdx];
    if (!targetItem || !Array.isArray(targetItem.images)) return;
    targetItem.images.splice(imgIdx, 1);
    renderMysteryModalEditTab();
};

window.selectMysteryEditorForm = function (idx) {
    triggerHaptic();
    mysteryShopperState.editorActiveIdx = idx;
    renderMysteryModalEditTab();
};

window.createNewMysteryForm = function () {
    triggerHaptic();
    const newForm = {
        id: `ms_form_${Date.now()}`,
        title: `Нова анкета #${mysteryShopperState.editorForms.length + 1}`,
        icon: '🕵️',
        items: [
            {
                id: `ms_item_${Date.now()}_1`,
                title: '1. Перший етап візиту',
                description: 'Введіть опис або скрипт, який розгортатиметься по кліку...'
            }
        ]
    };
    mysteryShopperState.editorForms.push(newForm);
    mysteryShopperState.editorActiveIdx = mysteryShopperState.editorForms.length - 1;
    renderMysteryModalEditTab();
    document.getElementById('mysteryEditFormTitle')?.focus();
    document.getElementById('mysteryEditFormTitle')?.select();
};

window.deleteActiveMysteryForm = function () {
    triggerHaptic();
    if (mysteryShopperState.editorForms.length <= 1) {
        return showToast("Повинна залишитись хоча б одна анкета", "warning");
    }
    const activeForm = mysteryShopperState.editorForms[mysteryShopperState.editorActiveIdx];
    if (!confirm(`Видалити анкету «${activeForm?.title || ''}»?`)) return;
    mysteryShopperState.editorForms.splice(mysteryShopperState.editorActiveIdx, 1);
    mysteryShopperState.editorActiveIdx = Math.max(0, mysteryShopperState.editorActiveIdx - 1);
    renderMysteryModalEditTab();
};

window.updateMysteryEditorFormMeta = function () {
    const activeForm = mysteryShopperState.editorForms[mysteryShopperState.editorActiveIdx];
    if (!activeForm) return;
    const iconVal = document.getElementById('mysteryEditFormIcon')?.value || '🕵️';
    const titleVal = document.getElementById('mysteryEditFormTitle')?.value || '';
    activeForm.icon = iconVal;
    activeForm.title = titleVal;

    // Оновлюємо текст активної пігулки без втрати фокусу інпуту
    const formsBar = document.getElementById('mysteryEditorFormsBar');
    if (formsBar && formsBar.children[mysteryShopperState.editorActiveIdx]) {
        const btn = formsBar.children[mysteryShopperState.editorActiveIdx];
        btn.innerHTML = `
            <span>${escapeHtmlAttr(activeForm.icon || '🕵️')}</span>
            <span>${escapeHtmlAttr(activeForm.title || 'Без назви')}</span>
            <span class="text-[10px] opacity-75">(${(activeForm.items || []).length})</span>
        `;
    }
};

window.addMysteryEditorItem = function () {
    triggerHaptic();
    const activeForm = mysteryShopperState.editorForms[mysteryShopperState.editorActiveIdx];
    if (!activeForm) return;
    if (!Array.isArray(activeForm.items)) activeForm.items = [];
    const nextNum = activeForm.items.length + 1;
    activeForm.items.push({
        id: `ms_item_${Date.now()}_${nextNum}`,
        title: `${nextNum}. `,
        description: ''
    });
    renderMysteryModalEditTab();
};

window.removeMysteryEditorItem = function (itemIdx) {
    triggerHaptic();
    const activeForm = mysteryShopperState.editorForms[mysteryShopperState.editorActiveIdx];
    if (!activeForm || !Array.isArray(activeForm.items)) return;
    activeForm.items.splice(itemIdx, 1);
    renderMysteryModalEditTab();
};

window.moveMysteryEditorItem = function (itemIdx, dir) {
    triggerHaptic();
    const activeForm = mysteryShopperState.editorForms[mysteryShopperState.editorActiveIdx];
    if (!activeForm || !Array.isArray(activeForm.items)) return;
    const targetIdx = itemIdx + dir;
    if (targetIdx < 0 || targetIdx >= activeForm.items.length) return;
    const tmp = activeForm.items[itemIdx];
    activeForm.items[itemIdx] = activeForm.items[targetIdx];
    activeForm.items[targetIdx] = tmp;
    renderMysteryModalEditTab();
};

window.updateMysteryEditorItemField = function (itemIdx, field, val) {
    const activeForm = mysteryShopperState.editorForms[mysteryShopperState.editorActiveIdx];
    if (!activeForm || !Array.isArray(activeForm.items) || !activeForm.items[itemIdx]) return;
    activeForm.items[itemIdx][field] = val;
};

window.saveMysteryShopperFormsFromModal = async function () {
    triggerHaptic();
    const forms = (mysteryShopperState.editorForms || [])
        .filter(f => f && String(f.title || '').trim())
        .map((f, fIdx) => ({
            id: f.id || `ms_form_${Date.now()}_${fIdx}`,
            title: String(f.title || '').trim(),
            icon: String(f.icon || '🕵️').trim() || '🕵️',
            items: (f.items || [])
                .filter(it => it && String(it.title || '').trim())
                .map((it, iIdx) => ({
                    id: it.id || `ms_item_${Date.now()}_${fIdx}_${iIdx}`,
                    title: String(it.title || '').trim(),
                    description: String(it.description || '').trim(),
                    images: Array.isArray(it.images) ? it.images.filter(Boolean).slice(0, 8) : []
                }))
        }));

    if (forms.length === 0) {
        return showToast("Додайте хоча б одну анкету з назвою", "warning");
    }

    const storeId = terminalState.store?._id || localStorage.getItem('shifter_terminal_storeId');
    const btn = document.getElementById('btnSaveMysteryFormsModal');
    if (btn) btn.disabled = true;

    try {
        const res = await postJson('/api/terminal/mystery-shopper/forms', {
            storeId,
            forms
        });
        if (res && res.success) {
            if (!terminalState.store) terminalState.store = {};
            terminalState.store.mysteryShopperForms = res.mysteryShopperForms;
            mysteryShopperState.editorForms = JSON.parse(JSON.stringify(res.mysteryShopperForms));

            const editedForm = mysteryShopperState.editorForms[mysteryShopperState.editorActiveIdx] || res.mysteryShopperForms[0];
            if (editedForm) mysteryShopperState.activeFormId = editedForm.id;

            showToast("Анкети Таємного покупця збережено! ✅", "success");
            window.switchMysteryShopperModalTab('pass');
            if (terminalState.store) {
                renderChecklists(terminalState.store);
            }
        } else {
            showToast(res?.message || "Помилка збереження анкет", "error");
        }
    } catch (e) {
        showToast("Помилка зв'язку з сервером", "error");
    } finally {
        if (btn) btn.disabled = false;
    }
};
