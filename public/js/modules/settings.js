import { state } from './state.js';
import { fetchJson, postJson } from './api.js';
import { showToast, triggerHaptic } from './ui.js';
import { renderAll } from './render.js';
import { getDisplayName } from './render_utils.js';

// --- STORE SETTINGS (🔥 НОВЕ: Графік роботи) ---

export function openStoreSettingsModal() {
    triggerHaptic();
    const activeStoreId = (state.selectedStoreFilter && state.selectedStoreFilter !== 'all')
        ? state.selectedStoreFilter
        : (state.currentUser.storeId?._id || state.currentUser.storeId);
    let s = state.currentUser.store || {};
    if (state.stores && activeStoreId) {
        const found = state.stores.find(x => String(x._id) === String(activeStoreId) || x.code === activeStoreId);
        if (found) {
            s = { ...found, ...s };
            if (found.fte !== undefined) s.fte = found.fte;
        }
    }
    const reportTime = s.reportTime || "20:00";
    const openTime = s.openTime || "10:00";
    const closeTime = s.closeTime || "22:00";
    const lunchDuration = s.lunch_duration_minutes !== undefined ? s.lunch_duration_minutes : 60;
    const requireSseApproval = s.requireSseApproval !== false; // Default to true
    const terminalPin = s.terminalPin || "0000";
    const dailyAnnouncement = s.dailyAnnouncement || "";

    const emergencyContacts = (s.emergencyContacts && s.emergencyContacts.length > 0) ? s.emergencyContacts : [
        { title: 'Охорона точки', phone: '' },
        { title: 'Інкасація / Банк', phone: '' }
    ];

    const defaultMorning = [
        'Відкрити зміну РРО / роздрукувати X-звіт',
        'Перевірити зв\'язок банківського терміналу',
        'Перерахувати та закласти розмінну монету',
        'Перевірити чистоту вітрин та порядок у залі'
    ];
    const defaultEvening = [
        'Вечірній перерахунок каси (вкладка Каса)',
        'Підготувати та зібрати інкасацію',
        'Заповнити вечірній перерахунок складу',
        'Зняти фіскальний Z-звіт на РРО',
        'Сховати виручку в сейф та зачинити',
        'Вимкнути світло, вивіску та закрити ролети'
    ];

    const morningChecklist = (s.checklists?.morning && s.checklists.morning.length > 0) ? s.checklists.morning : defaultMorning;
    const eveningChecklist = (s.checklists?.evening && s.checklists.evening.length > 0) ? s.checklists.evening : defaultEvening;

    const defaultMysteryForms = [
        {
            id: 'ms_default_device',
            title: 'Консультація по девайсу',
            icon: '📱',
            items: [
                { id: 'ms_d_1', title: '1. Привітання та встановлення контакту', description: 'Привітатися з клієнтом протягом перших 15 секунд з усмішкою, встановити зоровий контакт та створити доброзичливу атмосферу.' },
                { id: 'ms_d_2', title: '2. Перевірка віку (18+) та виявлення потреб', description: 'Уточнити, чи виповнилося клієнту 18 років і чи є він повнолітнім споживачем нікотину. Дізнатися досвід користування та вподобання.' },
                { id: 'ms_d_3', title: '3. Презентація системи та її переваг', description: 'Продемонструвати актуальні моделі (ILUMA / lil), розповісти про технологію нагрівання без горіння, попелу та диму, показати кольори.' },
                { id: 'ms_d_4', title: '4. Підбір стіків та додаткових сервісів', description: 'Допомогти обрати смаки стіків (TEREA / DELIA / LEVIA), розповісти про гарантію, сервісну підтримку та аксесуари.' },
                { id: 'ms_d_5', title: '5. Завершення візиту та прощання', description: 'Перевірити комплектацію та реєстрацію, видати чек, подякувати за покупку та побажати гарного дня.' }
            ]
        },
        {
            id: 'ms_default_sticks',
            title: 'Покупка стіків / Швидкий візит',
            icon: '🌿',
            items: [
                { id: 'ms_s_1', title: '1. Швидке привітання', description: 'Привітатися з клієнтом при вході або біля каси, підтримувати позитивний тон спілкування.' },
                { id: 'ms_s_2', title: '2. Ідентифікація клієнта в базі', description: 'Запитати номер телефону або QR-код профілю клієнта перед проведенням продажу.' },
                { id: 'ms_s_3', title: '3. Пропозиція новинок або міні-блоків', description: 'Повідомити про актуальні новинки смаків або запропонувати зручний формат міні-блоку (3 пач / 5 пач) чи блоку.' },
                { id: 'ms_s_4', title: '4. Розрахунок, чек та прощання', description: 'Озвучити суму, провести оплату, обов\'язково видати фіскальний чек та тепло попрощатися.' }
            ]
        }
    ];

    window._tempSmMysteryForms = JSON.parse(JSON.stringify(
        (Array.isArray(s.mysteryShopperForms) && s.mysteryShopperForms.length > 0) ? s.mysteryShopperForms : defaultMysteryForms
    ));
    window._tempSmMysteryActiveIdx = 0;

    const alarmRegion = s.alarmRegion || "м. Київ";
    const alarmDistrict = s.alarmDistrict || "";
    const alarmTrackingStart = s.alarmTrackingStart || s.openTime || "10:00";
    const alarmTrackingEnd = s.alarmTrackingEnd || s.closeTime || "22:00";
    const alarmTopicId = s.telegram?.alarmTopicId || "";

    const ukraineRegions = [
        'м. Київ', 'Київська область', 'Вінницька область', 'Волинська область',
        'Дніпропетровська область', 'Донецька область', 'Житомирська область',
        'Закарпатська область', 'Запорізька область', 'Івано-Франківська область',
        'Кіровоградська область', 'Луганська область', 'Львівська область',
        'Миколаївська область', 'Одеська область', 'Полтавська область',
        'Рівненська область', 'Сумська область', 'Тернопільська область',
        'Харківська область', 'Херсонська область', 'Хмельницька область',
        'Черкаська область', 'Чернівецька область', 'Чернігівська область'
    ];

    const now = new Date();
    const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const normObj = s.normHours || {};
    const defaultNorm = normObj[defaultMonth] || 0;

    const modalHtml = `
    <div id="storeSettingsModal" class="fixed inset-0 z-[60] flex items-center justify-center p-4">
        <div class="absolute inset-0 bg-black/60 backdrop-blur-md" onclick="document.getElementById('storeSettingsModal').remove()"></div>
        <div class="glass-modal rounded-2xl w-full max-w-sm p-6 relative z-10 animate-slide-up max-h-[90vh] overflow-y-auto">
            <h3 class="font-bold text-xl mb-1">⚙️ Налаштування</h3>
            <p class="text-xs text-gray-500 mb-4">Магазин: <span class="font-mono bg-gray-100 dark:bg-gray-800 px-1 rounded text-blue-500">${s.code || 'Невідомо'}</span></p>
            
            <div class="w-full flex flex-col bg-white dark:bg-[#1C1C1E] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden mb-5">
                <div class="px-4 py-2 bg-gray-50/50 dark:bg-[#2C2C2E]/50 border-b border-gray-100 dark:border-gray-800">
                    <span class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Графік роботи</span>
                </div>
                
                <div class="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-800">
                    <span class="font-medium text-sm text-gray-700 dark:text-gray-200">Відкриття</span>
                    <input type="time" id="set_openTime" value="${openTime}" class="bg-transparent text-right font-bold text-blue-500 outline-none">
                </div>
                
                <div class="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-800">
                    <span class="font-medium text-sm text-gray-700 dark:text-gray-200">Закриття</span>
                    <input type="time" id="set_closeTime" value="${closeTime}" class="bg-transparent text-right font-bold text-blue-500 outline-none">
                </div>
                
                <div class="flex items-center justify-between p-4">
                    <div class="flex flex-col">
                        <span class="font-medium text-sm text-gray-700 dark:text-gray-200">Обід (хв)</span>
                        <span class="text-[10px] text-gray-400">Віднімається від зміни</span>
                    </div>
                    <input type="number" id="set_lunchDuration" value="${lunchDuration}" min="0" class="w-16 bg-gray-100 dark:bg-[#2C2C2E] rounded px-2 py-1 text-center font-bold text-blue-500 outline-none">
                </div>
            </div>

            <div class="w-full flex flex-col bg-white dark:bg-[#1C1C1E] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden mb-5">
                <div class="px-4 py-2 bg-gray-50/50 dark:bg-[#2C2C2E]/50 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                    <span class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Телеграм Звіт</span>
                    <span>🌙</span>
                </div>
                
                <div class="flex items-center justify-between p-4">
                    <div class="flex flex-col">
                        <span class="font-medium text-sm text-gray-700 dark:text-gray-200">Час відправки</span>
                        <span class="text-[10px] text-gray-400">Авто-запит звіту</span>
                    </div>
                    <input type="time" id="set_reportTime" value="${reportTime}" class="bg-transparent text-right font-bold text-blue-500 outline-none">
                </div>
            </div>

            <div class="w-full flex flex-col bg-white dark:bg-[#1C1C1E] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden mb-5">
                <div class="px-4 py-2 bg-gray-50/50 dark:bg-[#2C2C2E]/50 border-b border-gray-100 dark:border-gray-800">
                    <span class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Дозволи</span>
                </div>
                
                <div class="flex items-center justify-between p-4">
                    <div class="flex flex-col pr-4">
                        <span class="font-medium text-sm text-gray-700 dark:text-gray-200">Підтвердження від SM</span>
                        <span class="text-[10px] text-gray-400 leading-tight mt-1">Вимагати підтвердження графіків від заступників (SSE)</span>
                    </div>
                    <label class="relative inline-flex items-center cursor-pointer shrink-0">
                        <input type="checkbox" id="set_requireSseApproval" class="sr-only peer" ${requireSseApproval ? 'checked' : ''}>
                        <div class="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-green-500"></div>
                    </label>
                </div>
            </div>

            <div class="w-full flex flex-col bg-white dark:bg-[#1C1C1E] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden mb-5">
                <div class="px-4 py-2 bg-gray-50/50 dark:bg-[#2C2C2E]/50 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                    <span class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Норма годин</span>
                    <span>⏳</span>
                </div>
                <div class="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-800">
                    <span class="font-medium text-sm text-gray-700 dark:text-gray-200">Місяць</span>
                    <input type="month" id="set_normMonth" value="${defaultMonth}" class="bg-transparent text-right font-bold text-blue-500 outline-none" onchange="window.updateNormHoursInput()">
                </div>
                <div class="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-800">
                    <span class="font-medium text-sm text-gray-700 dark:text-gray-200">FTE (Кількість ставок)</span>
                    <input type="number" step="0.1" id="set_fte" value="${s.fte !== undefined ? s.fte : 1}" class="w-20 bg-gray-100 dark:bg-[#2C2C2E] rounded px-2 py-1 text-center font-bold text-blue-500 outline-none" oninput="window.calcStoreNormHours()">
                </div>
                <div class="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-800">
                    <span class="font-medium text-sm text-gray-700 dark:text-gray-200">План на 1 ставку (год)</span>
                    <input type="number" id="set_baseHours" value="${defaultNorm || 176}" placeholder="176" class="w-20 bg-gray-100 dark:bg-[#2C2C2E] rounded px-2 py-1 text-center font-bold text-blue-500 outline-none" oninput="window.calcStoreNormHours()">
                </div>
                <div class="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-800 bg-blue-50 dark:bg-blue-900/10">
                    <span class="font-bold text-sm text-blue-700 dark:text-blue-300">Загальна норма магазину</span>
                    <span id="calcTotalNorm" class="font-bold text-blue-700 dark:text-blue-300">${Math.round((defaultNorm || 176) * (s.fte || 1))}</span>
                    <input type="hidden" id="set_normHours" value="${defaultNorm}">
                </div>
                <button onclick="window.saveStoreNormHours()" id="btnSaveNormHours" class="w-full p-3 bg-gray-50 dark:bg-[#2C2C2E]/30 text-indigo-500 text-sm font-medium active:bg-gray-100 dark:active:bg-gray-800 transition-colors">
                    Зберегти норму
                </button>
            </div>

            <div class="w-full flex flex-col bg-white dark:bg-[#1C1C1E] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden mb-5">
                <div class="px-4 py-2 bg-gray-50/50 dark:bg-[#2C2C2E]/50 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                    <span class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Google Таблиці (Синхронізація)</span>
                    <span>📊</span>
                </div>
                <div class="p-4 flex flex-col gap-2 border-b border-gray-100 dark:border-gray-800">
                    <span class="font-medium text-sm text-gray-700 dark:text-gray-200">URL веб-додатка Google Apps Script</span>
                    <input type="url" id="set_googleSheetsUrl" value="${s.googleSheetsUrl || ''}" placeholder="https://script.google.com/macros/s/.../exec" class="w-full bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2 text-xs text-blue-500 outline-none focus:ring-2 focus:ring-blue-500/20 font-mono">
                    <span class="text-[10px] text-gray-400">Вставте сюди Web App URL з Apps Script (/exec)</span>
                </div>
                <div class="p-4 flex flex-col gap-2">
                    <span class="font-medium text-sm text-gray-700 dark:text-gray-200">Назва аркуша (вкладки) в таблиці</span>
                    <input type="text" id="set_googleSheetsTab" value="${s.googleSheetsTab || ''}" placeholder="Графік (або вкажіть конкретну назву)" class="w-full bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2 text-xs text-blue-500 outline-none focus:ring-2 focus:ring-blue-500/20">
                    <span class="text-[10px] text-gray-400">Точна назва вкладки (наприклад: "Графік", "Проспект", "Жовтень").</span>
                </div>
            </div>

            <div class="h-px bg-gray-200 dark:bg-gray-700 my-4"></div>
            
            <button onclick="window.openReportConstructorModal()" class="w-full py-3 mb-4 bg-purple-50 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400 rounded-xl text-sm font-bold active:scale-95 transition-transform border border-purple-100 dark:border-purple-800/50 flex items-center justify-center gap-2">
                <span>🪄</span> Конструктор Вечірнього Звіту
            </button>

            <button onclick="window.saveStoreSettings()" class="btn-primary bg-blue-600 shadow-lg shadow-blue-500/30 mb-2">💾 Зберегти налаштування магазину</button>
            <button onclick="document.getElementById('storeSettingsModal').remove()" class="w-full py-3 text-gray-500 font-medium hover:bg-gray-100 dark:hover:bg-gray-800 rounded-xl transition-colors">Скасувати</button>
        </div>
    </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHtml);
}

export async function saveStoreSettings() {
    const reportTime = document.getElementById('set_reportTime').value;
    const openTime = document.getElementById('set_openTime').value;
    const closeTime = document.getElementById('set_closeTime').value;
    const lunch_duration_minutes = parseInt(document.getElementById('set_lunchDuration').value, 10) || 0;
    const requireSseApproval = document.getElementById('set_requireSseApproval').checked;
    const googleSheetsUrl = document.getElementById('set_googleSheetsUrl')?.value?.trim() || '';
    const googleSheetsTab = document.getElementById('set_googleSheetsTab')?.value?.trim() || '';
    const fte = parseFloat(document.getElementById('set_fte')?.value) || 1;

    const activeStoreId = (state.selectedStoreFilter && state.selectedStoreFilter !== 'all')
        ? state.selectedStoreFilter
        : (state.currentUser.storeId?._id || state.currentUser.storeId);

    const btn = document.querySelector('#storeSettingsModal .btn-primary');
    const oldText = btn.innerText;
    btn.innerText = "⏳ ...";

    try {
        const payload = { 
            reportTime, 
            openTime, 
            closeTime, 
            lunch_duration_minutes, 
            requireSseApproval, 
            googleSheetsUrl, 
            googleSheetsTab, 
            fte, 
            storeId: activeStoreId 
        };
        if (window._tempReportTemplate) {
            payload.reportTemplate = window._tempReportTemplate;
        }

        const res = await postJson('/api/admin/store/settings', payload);
        if (res.success) {
            showToast("Налаштування магазину збережено! ✅");

            if (state.currentUser.store) {
                state.currentUser.store.reportTime = reportTime;
                state.currentUser.store.openTime = openTime;
                state.currentUser.store.closeTime = closeTime;
                state.currentUser.store.lunch_duration_minutes = lunch_duration_minutes;
                state.currentUser.store.requireSseApproval = requireSseApproval;
                state.currentUser.store.googleSheetsUrl = googleSheetsUrl;
                state.currentUser.store.googleSheetsTab = googleSheetsTab;
                state.currentUser.store.fte = fte;
                if (window._tempReportTemplate) {
                    state.currentUser.store.telegram.reportTemplate = window._tempReportTemplate;
                }
            }
            if (state.stores && activeStoreId) {
                const foundStore = state.stores.find(x => String(x._id) === String(activeStoreId) || x.code === activeStoreId);
                if (foundStore) {
                    foundStore.fte = fte;
                    foundStore.openTime = openTime;
                    foundStore.closeTime = closeTime;
                    foundStore.lunch_duration_minutes = lunch_duration_minutes;
                    foundStore.requireSseApproval = requireSseApproval;
                    foundStore.googleSheetsUrl = googleSheetsUrl;
                    foundStore.googleSheetsTab = googleSheetsTab;
                }
            }
            window._tempReportTemplate = null;

            if (window.checkEditorButtonVisibility) window.checkEditorButtonVisibility();

            document.getElementById('storeSettingsModal').remove();
            renderAll();
        } else {
            showToast(res.message || "Помилка", 'error');
            btn.innerText = oldText;
        }
    } catch (e) {
        showToast("Помилка збереження", 'error');
        btn.innerText = oldText;
    }
}

// --- TERMINAL SETTINGS MODAL (ДЛЯ SM) ---

export function openTerminalSettingsModal() {
    triggerHaptic();
    const activeStoreId = (state.selectedStoreFilter && state.selectedStoreFilter !== 'all')
        ? state.selectedStoreFilter
        : (state.currentUser.storeId?._id || state.currentUser.storeId);
    let s = state.currentUser.store || {};
    if (state.stores && activeStoreId) {
        const found = state.stores.find(x => String(x._id) === String(activeStoreId) || x.code === activeStoreId);
        if (found) {
            s = { ...found, ...s };
        }
    }

    const terminalPin = s.terminalPin || "0000";
    const dailyAnnouncement = s.dailyAnnouncement || "";

    const emergencyContacts = (s.emergencyContacts && s.emergencyContacts.length > 0) ? s.emergencyContacts : [
        { title: 'Охорона точки', phone: '' },
        { title: 'Інкасація / Банк', phone: '' }
    ];

    const defaultMorning = [
        'Відкрити зміну РРО / роздрукувати X-звіт',
        'Перевірити зв\'язок банківського терміналу',
        'Перерахувати та закласти розмінну монету',
        'Перевірити чистоту вітрин та порядок у залі'
    ];
    const defaultEvening = [
        'Вечірній перерахунок каси (вкладка Каса)',
        'Підготувати та зібрати інкасацію',
        'Заповнити вечірній перерахунок складу',
        'Зняти фіскальний Z-звіт на РРО',
        'Сховати виручку в сейф та зачинити',
        'Вимкнути світло, вивіску та закрити ролети'
    ];

    const morningChecklist = (s.checklists?.morning && s.checklists.morning.length > 0) ? s.checklists.morning : defaultMorning;
    const eveningChecklist = (s.checklists?.evening && s.checklists.evening.length > 0) ? s.checklists.evening : defaultEvening;

    const defaultMysteryForms = [
        {
            id: 'ms_default_device',
            title: 'Консультація по девайсу',
            icon: '📱',
            items: [
                { id: 'ms_d_1', title: '1. Привітання та встановлення контакту', description: 'Привітатися з клієнтом протягом перших 15 секунд з усмішкою, встановити зоровий контакт та створити доброзичливу атмосферу.' },
                { id: 'ms_d_2', title: '2. Перевірка віку (18+) та виявлення потреб', description: 'Уточнити, чи виповнилося клієнту 18 років і чи є він повнолітнім споживачем нікотину. Дізнатися досвід користування та вподобання.' },
                { id: 'ms_d_3', title: '3. Презентація системи та її переваг', description: 'Продемонструвати актуальні моделі (ILUMA / lil), розповісти про технологію нагрівання без горіння, попелу та диму, показати кольори.' },
                { id: 'ms_d_4', title: '4. Підбір стіків та додаткових сервісів', description: 'Допомогти обрати смаки стіків (TEREA / DELIA / LEVIA), розповісти про гарантію, сервісну підтримку та аксесуари.' },
                { id: 'ms_d_5', title: '5. Завершення візиту та прощання', description: 'Перевірити комплектацію та реєстрацію, видати чек, подякувати за покупку та побажати гарного дня.' }
            ]
        },
        {
            id: 'ms_default_sticks',
            title: 'Покупка стіків / Швидкий візит',
            icon: '🌿',
            items: [
                { id: 'ms_s_1', title: '1. Швидке привітання', description: 'Привітатися з клієнтом при вході або біля каси, підтримувати позитивний тон спілкування.' },
                { id: 'ms_s_2', title: '2. Ідентифікація клієнта в базі', description: 'Запитати номер телефону або QR-код профілю клієнта перед проведенням продажу.' },
                { id: 'ms_s_3', title: '3. Пропозиція новинок або міні-блоків', description: 'Повідомити про актуальні новинки смаків або запропонувати зручний формат міні-блоку (3 пач / 5 пач) чи блоку.' },
                { id: 'ms_s_4', title: '4. Розрахунок, чек та прощання', description: 'Озвучити суму, провести оплату, обов\'язково видати фіскальний чек та тепло попрощатися.' }
            ]
        }
    ];

    window._tempSmMysteryForms = JSON.parse(JSON.stringify(
        (Array.isArray(s.mysteryShopperForms) && s.mysteryShopperForms.length > 0) ? s.mysteryShopperForms : defaultMysteryForms
    ));
    window._tempSmMysteryActiveIdx = 0;

    const alarmRegion = s.alarmRegion || "м. Київ";
    const alarmDistrict = s.alarmDistrict || "";
    const alarmTrackingStart = s.alarmTrackingStart || s.openTime || "10:00";
    const alarmTrackingEnd = s.alarmTrackingEnd || s.closeTime || "22:00";
    const alarmTopicId = s.telegram?.alarmTopicId || "";

    const ukraineRegions = [
        'м. Київ', 'Київська область', 'Вінницька область', 'Волинська область',
        'Дніпропетровська область', 'Донецька область', 'Житомирська область',
        'Закарпатська область', 'Запорізька область', 'Івано-Франківська область',
        'Кіровоградська область', 'Луганська область', 'Львівська область',
        'Миколаївська область', 'Одеська область', 'Полтавська область',
        'Рівненська область', 'Сумська область', 'Тернопільська область',
        'Харківська область', 'Херсонська область', 'Хмельницька область',
        'Черкаська область', 'Чернівецька область', 'Чернігівська область'
    ];

    const modalHtml = `
    <div id="terminalSettingsModal" class="fixed inset-0 z-[60] flex items-center justify-center p-4">
        <div class="absolute inset-0 bg-black/60 backdrop-blur-md" onclick="document.getElementById('terminalSettingsModal').remove()"></div>
        <div class="glass-modal rounded-2xl w-full max-w-sm p-6 relative z-10 animate-slide-up max-h-[90vh] overflow-y-auto">
            <h3 class="font-bold text-xl mb-1 flex items-center gap-2"><span>🏪</span> <span>Налаштування терміналу</span></h3>
            <p class="text-xs text-gray-500 mb-4">Магазин: <span class="font-mono bg-gray-100 dark:bg-gray-800 px-1 rounded text-blue-500">${s.code || 'Невідомо'}</span></p>

            <!-- Блок: PIN та оголошення дня -->
            <div class="w-full flex flex-col bg-white dark:bg-[#1C1C1E] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden mb-5">
                <div class="px-4 py-2 bg-gray-50/50 dark:bg-[#2C2C2E]/50 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                    <span class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Робочий ПК Магазину</span>
                    <span>💻</span>
                </div>
                <div class="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-800">
                    <div class="flex flex-col">
                        <span class="font-medium text-sm text-gray-700 dark:text-gray-200">PIN-код терміналу</span>
                        <span class="text-[10px] text-gray-400">Для входу на робочому ПК точки</span>
                    </div>
                    <input type="text" maxlength="6" id="term_set_terminalPin" value="${terminalPin}" placeholder="0000" class="w-20 bg-gray-100 dark:bg-[#2C2C2E] rounded px-2 py-1 text-center font-bold text-blue-500 outline-none">
                </div>
                <div class="p-4 flex flex-col gap-2">
                    <span class="font-medium text-sm text-gray-700 dark:text-gray-200">Оголошення дня від SM</span>
                    <input type="text" id="term_set_dailyAnnouncement" value="${dailyAnnouncement}" placeholder="Важливе оголошення для співробітників на ПК..." class="w-full bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2 text-xs text-blue-500 outline-none focus:ring-2 focus:ring-blue-500/20">
                    <span class="text-[10px] text-gray-400">Відображається у шапці на терміналі ПК точки</span>
                </div>
            </div>

            <!-- Блок: Важливі контакти для терміналу -->
            <div class="w-full flex flex-col bg-white dark:bg-[#1C1C1E] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden mb-5">
                <div class="px-4 py-2 bg-gray-50/50 dark:bg-[#2C2C2E]/50 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                    <span class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Важливі контакти точки</span>
                    <span>📞</span>
                </div>
                <div id="term_set_contacts_list" class="p-3 space-y-2 border-b border-gray-100 dark:border-gray-800">
                    ${emergencyContacts.map(c => `
                        <div class="flex items-center gap-1.5 contact-item-row">
                            <input type="text" placeholder="Назва (напр. Охорона)" value="${c.title || ''}" class="contact-title flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs text-gray-800 dark:text-gray-100 outline-none">
                            <input type="tel" placeholder="Телефон" value="${c.phone || ''}" class="contact-phone flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs text-blue-500 font-mono outline-none">
                            <button type="button" onclick="this.closest('.contact-item-row').remove()" class="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg text-xs" title="Видалити">✕</button>
                        </div>
                    `).join('')}
                </div>
                <button type="button" onclick="window.addTerminalContactRow()" class="p-2.5 text-xs font-bold text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-900/20 text-center transition-colors">
                    + Додати контакт
                </button>
            </div>

            <!-- Блок: Чек-лісти відкриття та закриття -->
            <div class="w-full flex flex-col bg-white dark:bg-[#1C1C1E] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden mb-5">
                <div class="px-4 py-2 bg-gray-50/50 dark:bg-[#2C2C2E]/50 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                    <span class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Чек-лісти зміни (Термінал)</span>
                    <span>✅</span>
                </div>
                
                <!-- Ранковий чек-ліст -->
                <div class="p-3 border-b border-gray-100 dark:border-gray-800 space-y-2">
                    <div class="flex items-center justify-between">
                        <span class="text-xs font-bold text-amber-600 dark:text-amber-400">🌅 Ранковий чек-ліст (до 14:00)</span>
                    </div>
                    <div id="term_set_morning_list" class="space-y-1.5">
                        ${morningChecklist.map(item => `
                            <div class="flex items-center gap-1.5 checklist-item-row">
                                <input type="text" value="${item}" class="checklist-item-input flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs text-gray-800 dark:text-gray-100 outline-none">
                                <button type="button" onclick="this.closest('.checklist-item-row').remove()" class="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg text-xs">✕</button>
                            </div>
                        `).join('')}
                    </div>
                    <button type="button" onclick="window.addTerminalChecklistItem('morning')" class="w-full py-1.5 text-[11px] font-bold text-amber-600 dark:text-amber-400 bg-amber-50/60 dark:bg-amber-950/30 rounded-lg border border-amber-200/50 dark:border-amber-900/40 hover:bg-amber-100/50 transition-colors">
                        + Додати пункт до ранку
                    </button>
                </div>

                <!-- Вечірній чек-ліст -->
                <div class="p-3 space-y-2">
                    <div class="flex items-center justify-between">
                        <span class="text-xs font-bold text-indigo-600 dark:text-indigo-400">🌙 Вечірній чек-ліст (після 14:00)</span>
                    </div>
                    <div id="term_set_evening_list" class="space-y-1.5">
                        ${eveningChecklist.map(item => `
                            <div class="flex items-center gap-1.5 checklist-item-row">
                                <input type="text" value="${item}" class="checklist-item-input flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs text-gray-800 dark:text-gray-100 outline-none">
                                <button type="button" onclick="this.closest('.checklist-item-row').remove()" class="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg text-xs">✕</button>
                            </div>
                        `).join('')}
                    </div>
                    <button type="button" onclick="window.addTerminalChecklistItem('evening')" class="w-full py-1.5 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 bg-indigo-50/60 dark:bg-indigo-950/30 rounded-lg border border-indigo-200/50 dark:border-indigo-900/40 hover:bg-indigo-100/50 transition-colors">
                        + Додати пункт до вечора
                    </button>
                </div>
            </div>

            <!-- Блок: Анкети Таємного покупця -->
            <div class="w-full flex flex-col bg-white dark:bg-[#1C1C1E] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden mb-5">
                <div class="px-4 py-2 bg-gray-50/50 dark:bg-[#2C2C2E]/50 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                    <span class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Анкети Таємного покупця</span>
                    <span>🕵️</span>
                </div>
                <div id="term_set_mystery_container" class="p-3 space-y-2.5">
                </div>
            </div>

            <!-- Блок: Повітряні тривоги (єМапа) -->
            <div class="w-full flex flex-col bg-white dark:bg-[#1C1C1E] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden mb-5">
                <div class="px-4 py-2 bg-gray-50/50 dark:bg-[#2C2C2E]/50 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                    <span class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Повітряні Тривоги (єМапа)</span>
                    <span>🚨</span>
                </div>
                
                <div class="p-3 flex flex-col gap-1.5 border-b border-gray-100 dark:border-gray-800">
                    <span class="font-medium text-xs text-gray-700 dark:text-gray-200">Місто / Регіон</span>
                    <select id="term_set_alarmRegion" class="w-full bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2 text-xs text-gray-800 dark:text-gray-100 outline-none">
                        ${ukraineRegions.map(r => `<option value="${r}" ${r === alarmRegion ? 'selected' : ''}>${r}</option>`).join('')}
                    </select>
                </div>

                <div class="p-3 flex flex-col gap-1.5 border-b border-gray-100 dark:border-gray-800">
                    <span class="font-medium text-xs text-gray-700 dark:text-gray-200">Район (якщо область, наприклад: Вишгородський район)</span>
                    <input type="text" id="term_set_alarmDistrict" value="${alarmDistrict}" placeholder="Залиште порожнім для всієї області/міста" class="w-full bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2 text-xs text-blue-500 outline-none">
                </div>

                <div class="flex items-center justify-between p-3 border-b border-gray-100 dark:border-gray-800">
                    <div class="flex flex-col">
                        <span class="font-medium text-xs text-gray-700 dark:text-gray-200">Час моніторингу тривог</span>
                        <span class="text-[10px] text-gray-400">Робочий інтервал магазину</span>
                    </div>
                    <div class="flex items-center gap-1.5">
                        <input type="time" id="term_set_alarmTrackingStart" value="${alarmTrackingStart}" class="bg-gray-100 dark:bg-[#2C2C2E] rounded px-1.5 py-1 text-xs font-bold text-blue-500 outline-none">
                        <span class="text-xs text-gray-400">-</span>
                        <input type="time" id="term_set_alarmTrackingEnd" value="${alarmTrackingEnd}" class="bg-gray-100 dark:bg-[#2C2C2E] rounded px-1.5 py-1 text-xs font-bold text-blue-500 outline-none">
                    </div>
                </div>

                <div class="p-3 flex flex-col gap-1.5 bg-gray-50/50 dark:bg-[#2C2C2E]/20">
                    <span class="font-medium text-xs text-gray-700 dark:text-gray-200">ID Топіка сповіщень у Telegram</span>
                    <input type="number" id="term_set_alarmTopicId" value="${alarmTopicId}" placeholder="Вкажіть ID топіка або надішліть /set_alarm у групі" class="w-full bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2 text-xs text-blue-500 outline-none">
                    <span class="text-[10px] text-gray-400">💡 У групі магазину в Telegram відкрийте потрібну гілку та напишіть команду <b>/set_alarm</b> для автоматичної прив'язки.</span>
                </div>
            </div>

            <button onclick="window.saveTerminalSettings()" class="btn-primary bg-blue-600 shadow-lg shadow-blue-500/30 mb-2">💾 Зберегти налаштування терміналу</button>
            <button onclick="document.getElementById('terminalSettingsModal').remove()" class="w-full py-3 text-gray-500 font-medium hover:bg-gray-100 dark:hover:bg-gray-800 rounded-xl transition-colors">Скасувати</button>
        </div>
    </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHtml);
    window.renderSmMysteryFormsBuilder();
}

export async function saveTerminalSettings() {
    const activeStoreId = (state.selectedStoreFilter && state.selectedStoreFilter !== 'all')
        ? state.selectedStoreFilter
        : (state.currentUser.storeId?._id || state.currentUser.storeId);

    const terminalPin = document.getElementById('term_set_terminalPin')?.value?.trim() || '0000';
    const dailyAnnouncement = document.getElementById('term_set_dailyAnnouncement')?.value?.trim() || '';

    // Збираємо контакти
    const contactRows = document.querySelectorAll('#term_set_contacts_list .contact-item-row');
    const emergencyContacts = [];
    contactRows.forEach(row => {
        const title = row.querySelector('.contact-title')?.value?.trim();
        const phone = row.querySelector('.contact-phone')?.value?.trim();
        if (title || phone) {
            emergencyContacts.push({ title: title || 'Контакт', phone: phone || '' });
        }
    });

    // Збираємо чек-лісти
    const morningRows = document.querySelectorAll('#term_set_morning_list .checklist-item-input');
    const morning = [];
    morningRows.forEach(input => {
        const val = input.value.trim();
        if (val) morning.push(val);
    });

    const eveningRows = document.querySelectorAll('#term_set_evening_list .checklist-item-input');
    const evening = [];
    eveningRows.forEach(input => {
        const val = input.value.trim();
        if (val) evening.push(val);
    });
    const checklists = { morning, evening };

    const mysteryShopperForms = (window._tempSmMysteryForms || [])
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

    // Збираємо налаштування тривоги
    const alarmRegion = document.getElementById('term_set_alarmRegion')?.value?.trim() || 'м. Київ';
    const alarmDistrict = document.getElementById('term_set_alarmDistrict')?.value?.trim() || '';
    const alarmTrackingStart = document.getElementById('term_set_alarmTrackingStart')?.value || '10:00';
    const alarmTrackingEnd = document.getElementById('term_set_alarmTrackingEnd')?.value || '22:00';
    const alarmTopicId = document.getElementById('term_set_alarmTopicId')?.value?.trim() || null;

    const btn = document.querySelector('#terminalSettingsModal .btn-primary');
    const oldText = btn?.innerText || "💾 Зберегти";
    if (btn) btn.innerText = "⏳ ...";

    try {
        const payload = {
            storeId: activeStoreId,
            terminalPin,
            dailyAnnouncement,
            emergencyContacts,
            checklists,
            mysteryShopperForms,
            alarmRegion,
            alarmDistrict,
            alarmTrackingStart,
            alarmTrackingEnd,
            alarmTopicId
        };

        const res = await postJson('/api/admin/store/settings', payload);
        if (res.success) {
            showToast("Налаштування терміналу збережено! ✅");

            if (state.currentUser.store) {
                state.currentUser.store.terminalPin = terminalPin;
                state.currentUser.store.dailyAnnouncement = dailyAnnouncement;
                state.currentUser.store.emergencyContacts = emergencyContacts;
                state.currentUser.store.checklists = checklists;
                state.currentUser.store.mysteryShopperForms = mysteryShopperForms;
                state.currentUser.store.alarmRegion = alarmRegion;
                state.currentUser.store.alarmDistrict = alarmDistrict;
                state.currentUser.store.alarmTrackingStart = alarmTrackingStart;
                state.currentUser.store.alarmTrackingEnd = alarmTrackingEnd;
                if (!state.currentUser.store.telegram) state.currentUser.store.telegram = {};
                state.currentUser.store.telegram.alarmTopicId = alarmTopicId ? Number(alarmTopicId) : null;
            }
            if (state.stores && activeStoreId) {
                const foundStore = state.stores.find(x => String(x._id) === String(activeStoreId) || x.code === activeStoreId);
                if (foundStore) {
                    foundStore.terminalPin = terminalPin;
                    foundStore.dailyAnnouncement = dailyAnnouncement;
                    foundStore.emergencyContacts = emergencyContacts;
                    foundStore.checklists = checklists;
                    foundStore.mysteryShopperForms = mysteryShopperForms;
                    foundStore.alarmRegion = alarmRegion;
                    foundStore.alarmDistrict = alarmDistrict;
                    foundStore.alarmTrackingStart = alarmTrackingStart;
                    foundStore.alarmTrackingEnd = alarmTrackingEnd;
                    if (!foundStore.telegram) foundStore.telegram = {};
                    foundStore.telegram.alarmTopicId = alarmTopicId ? Number(alarmTopicId) : null;
                }
            }

            document.getElementById('terminalSettingsModal')?.remove();
        } else {
            showToast(res.message || "Помилка збереження", 'error');
            if (btn) btn.innerText = oldText;
        }
    } catch (e) {
        showToast("Помилка мережі при збереженні", 'error');
        if (btn) btn.innerText = oldText;
    }
}

window.openTerminalSettingsModal = openTerminalSettingsModal;
window.saveTerminalSettings = saveTerminalSettings;

window.addTerminalContactRow = function() {
    const list = document.getElementById('term_set_contacts_list');
    if (!list) return;
    const row = document.createElement('div');
    row.className = 'flex items-center gap-1.5 contact-item-row';
    row.innerHTML = `
        <input type="text" placeholder="Назва (напр. Охорона)" value="" class="contact-title flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs text-gray-800 dark:text-gray-100 outline-none">
        <input type="tel" placeholder="Телефон" value="" class="contact-phone flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs text-blue-500 font-mono outline-none">
        <button type="button" onclick="this.closest('.contact-item-row').remove()" class="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg text-xs" title="Видалити">✕</button>
    `;
    list.appendChild(row);
    row.querySelector('input').focus();
};

window.addTerminalChecklistItem = function(type) {
    const list = document.getElementById(type === 'morning' ? 'term_set_morning_list' : 'term_set_evening_list');
    if (!list) return;
    const row = document.createElement('div');
    row.className = 'flex items-center gap-1.5 checklist-item-row';
    row.innerHTML = `
        <input type="text" placeholder="Новий пункт чек-ліста..." value="" class="checklist-item-input flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs text-gray-800 dark:text-gray-100 outline-none">
        <button type="button" onclick="this.closest('.checklist-item-row').remove()" class="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg text-xs">✕</button>
    `;
    list.appendChild(row);
    row.querySelector('input').focus();
};

window.renderSmMysteryFormsBuilder = function() {
    const container = document.getElementById('term_set_mystery_container');
    if (!container) return;

    const forms = window._tempSmMysteryForms || [];
    if (forms.length === 0) {
        window._tempSmMysteryForms = [{
            id: `ms_form_${Date.now()}`,
            title: 'Нова анкета',
            icon: '🕵️',
            items: [{ id: `ms_item_${Date.now()}_1`, title: '1. Перший пункт', description: '' }]
        }];
        window._tempSmMysteryActiveIdx = 0;
    }

    const activeIdx = Math.min(window._tempSmMysteryActiveIdx || 0, window._tempSmMysteryForms.length - 1);
    window._tempSmMysteryActiveIdx = activeIdx;
    const activeForm = window._tempSmMysteryForms[activeIdx];

    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const tabsHtml = window._tempSmMysteryForms.map((f, idx) => `
        <button type="button" onclick="window._tempSmMysteryActiveIdx=${idx}; window.renderSmMysteryFormsBuilder()"
            class="px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${idx === activeIdx
                ? 'bg-purple-600 text-white shadow-2xs'
                : 'bg-gray-100 dark:bg-[#2C2C2E] text-gray-700 dark:text-gray-300'}">
            ${esc(f.icon || '🕵️')} ${esc(f.title || `Анкета #${idx + 1}`)}
        </button>
    `).join('');

    const itemsHtml = (activeForm.items || []).map((it, iIdx) => {
        const itemImages = Array.isArray(it.images) ? it.images.filter(Boolean) : [];
        const thumbsHtml = itemImages.length > 0 ? `
            <div class="flex items-center gap-1.5 flex-wrap pt-1">
                ${itemImages.map((imgSrc, imgIdx) => `
                    <div class="relative w-14 h-14 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1C1C1E]">
                        <img src="${esc(imgSrc)}" onclick="window.openMysteryImageLightbox && window.openMysteryImageLightbox(this.src)"
                            class="w-full h-full object-cover cursor-zoom-in">
                        <button type="button" onclick="window._tempSmMysteryForms[${activeIdx}].items[${iIdx}].images.splice(${imgIdx}, 1); window.renderSmMysteryFormsBuilder()"
                            class="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-rose-600 text-white text-[9px] font-bold flex items-center justify-center">✕</button>
                    </div>
                `).join('')}
            </div>
        ` : '';

        return `
        <div class="p-2 rounded-xl bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200/70 dark:border-gray-700 space-y-1.5">
            <div class="flex items-center gap-1.5">
                <input type="text" value="${esc(it.title)}" placeholder="Коротка назва пункту..."
                    oninput="window._tempSmMysteryForms[${activeIdx}].items[${iIdx}].title = this.value"
                    class="flex-1 bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 rounded-lg px-2 py-1 text-xs font-bold text-gray-900 dark:text-white outline-none">
                <label class="px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[10px] font-bold cursor-pointer shrink-0" title="Додати картинку">
                    📷
                    <input type="file" accept="image/*" multiple class="hidden"
                        onchange="window.handleSmMysteryItemImageSelect(event, ${activeIdx}, ${iIdx})">
                </label>
                <button type="button" onclick="window._tempSmMysteryForms[${activeIdx}].items.splice(${iIdx}, 1); window.renderSmMysteryFormsBuilder()"
                    class="p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded text-xs">✕</button>
            </div>
            <textarea rows="2" placeholder="Розгорнутий опис пункту (відкривається по кліку)..."
                oninput="window._tempSmMysteryForms[${activeIdx}].items[${iIdx}].description = this.value"
                class="w-full bg-white dark:bg-[#1C1C1E] border border-gray-200 dark:border-gray-700 rounded-lg px-2 py-1 text-[11px] text-gray-700 dark:text-gray-200 outline-none resize-y">${esc(it.description)}</textarea>
            ${thumbsHtml}
        </div>
        `;
    }).join('');

    container.innerHTML = `
        <div class="flex items-center justify-between gap-1.5 flex-wrap">
            <div class="flex items-center gap-1 flex-wrap">${tabsHtml}</div>
            <button type="button" onclick="window.addSmMysteryForm()"
                class="px-2 py-1 rounded-lg bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60 text-[10px] font-bold">
                + Анкета
            </button>
        </div>
        <div class="flex items-center gap-1.5 pt-1">
            <input type="text" maxlength="4" value="${esc(activeForm.icon || '🕵️')}"
                oninput="window._tempSmMysteryForms[${activeIdx}].icon = this.value"
                class="w-11 text-center bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl py-1.5 text-xs outline-none">
            <input type="text" value="${esc(activeForm.title)}" placeholder="Назва анкети..."
                oninput="window._tempSmMysteryForms[${activeIdx}].title = this.value"
                class="flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs font-bold text-gray-900 dark:text-white outline-none">
            ${window._tempSmMysteryForms.length > 1 ? `
                <button type="button" onclick="window._tempSmMysteryForms.splice(${activeIdx}, 1); window._tempSmMysteryActiveIdx=0; window.renderSmMysteryFormsBuilder()"
                    class="px-2 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 text-rose-600 text-xs font-bold" title="Видалити анкету">🗑</button>
            ` : ''}
        </div>
        <div class="space-y-1.5 max-h-60 overflow-y-auto custom-scrollbar pr-0.5">
            ${itemsHtml}
        </div>
        <button type="button" onclick="window.addSmMysteryFormItem()"
            class="w-full py-1.5 text-[11px] font-bold text-purple-600 dark:text-purple-400 bg-purple-50/60 dark:bg-purple-950/30 rounded-lg border border-purple-200/50 dark:border-purple-900/40 hover:bg-purple-100/50 transition-colors">
            + Додати пункт до анкети
        </button>
    `;
};

window.addSmMysteryForm = function() {
    if (!Array.isArray(window._tempSmMysteryForms)) window._tempSmMysteryForms = [];
    window._tempSmMysteryForms.push({
        id: `ms_form_${Date.now()}`,
        title: `Нова анкета #${window._tempSmMysteryForms.length + 1}`,
        icon: '🕵️',
        items: [{ id: `ms_item_${Date.now()}_1`, title: '1. Новий пункт', description: '' }]
    });
    window._tempSmMysteryActiveIdx = window._tempSmMysteryForms.length - 1;
    window.renderSmMysteryFormsBuilder();
};

window.addSmMysteryFormItem = function() {
    const idx = window._tempSmMysteryActiveIdx || 0;
    const form = window._tempSmMysteryForms?.[idx];
    if (!form) return;
    if (!Array.isArray(form.items)) form.items = [];
    const nextNum = form.items.length + 1;
    form.items.push({
        id: `ms_item_${Date.now()}_${nextNum}`,
        title: `${nextNum}. `,
        description: '',
        images: []
    });
    window.renderSmMysteryFormsBuilder();
};

window.handleSmMysteryItemImageSelect = async function(event, formIdx, itemIdx) {
    const files = Array.from(event.target?.files || []);
    if (event.target) event.target.value = '';
    if (files.length === 0) return;

    const targetItem = window._tempSmMysteryForms?.[formIdx]?.items?.[itemIdx];
    if (!targetItem) return;
    if (!Array.isArray(targetItem.images)) targetItem.images = [];

    for (const file of files) {
        if (targetItem.images.length >= 8) break;
        try {
            if (window.compressMysteryImageFile) {
                const dataUrl = await window.compressMysteryImageFile(file);
                targetItem.images.push(dataUrl);
            }
        } catch (e) {}
    }
    window.renderSmMysteryFormsBuilder();
};

window.addSettingContactRow = function() {
    const list = document.getElementById('set_contacts_list');
    if (!list) return;
    const row = document.createElement('div');
    row.className = 'flex items-center gap-1.5 contact-item-row';
    row.innerHTML = `
        <input type="text" placeholder="Назва (напр. Охорона)" value="" class="contact-title flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs text-gray-800 dark:text-gray-100 outline-none">
        <input type="tel" placeholder="Телефон" value="" class="contact-phone flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs text-blue-500 font-mono outline-none">
        <button type="button" onclick="this.closest('.contact-item-row').remove()" class="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg text-xs" title="Видалити">✕</button>
    `;
    list.appendChild(row);
    row.querySelector('input').focus();
};

window.addChecklistSettingItem = function(type) {
    const list = document.getElementById(type === 'morning' ? 'set_morning_list' : 'set_evening_list');
    if (!list) return;
    const row = document.createElement('div');
    row.className = 'flex items-center gap-1.5 checklist-item-row';
    row.innerHTML = `
        <input type="text" placeholder="Новий пункт чек-ліста..." value="" class="checklist-item-input flex-1 bg-gray-50 dark:bg-[#2C2C2E] border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 text-xs text-gray-800 dark:text-gray-100 outline-none">
        <button type="button" onclick="this.closest('.checklist-item-row').remove()" class="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg text-xs">✕</button>
    `;
    list.appendChild(row);
    row.querySelector('input').focus();
};

window.openReportConstructorModal = function() {
    triggerHaptic();
    const s = state.currentUser.store || {};
    let template = window._tempReportTemplate;
    if (!template) {
        template = (s.telegram && s.telegram.reportTemplate) ? s.telegram.reportTemplate : {
            header: '🌙 <b>План на завтра ({date}):</b>\\n',
            footer: 'Good luck! 🚀',
            blocks: [
                { id: 'working', enabled: true, title: '👷‍♂️ <b>На зміні:</b>' },
                { id: 'vacation', enabled: true, title: '🌴 <b>Відпустка:</b>' },
                { id: 'donor', enabled: true, title: '🩸 <b>Донорство:</b>' },
                { id: 'tasks', enabled: true, title: '📌 <b>Задачі:</b>' },
                { id: 'off', enabled: true, title: '😴 <b>Вихідні:</b>' }
            ]
        };
    }

    // deep copy to avoid mutating original state before save
    const t = JSON.parse(JSON.stringify(template));
    
    // Fallback for missing blocks if older template is saved
    const defaultBlocks = [
        { id: 'working', title: '👷‍♂️ <b>На зміні:</b>' },
        { id: 'vacation', title: '🌴 <b>Відпустка:</b>' },
        { id: 'donor', title: '🩸 <b>Донорство:</b>' },
        { id: 'tasks', title: '📌 <b>Задачі:</b>' },
        { id: 'off', title: '😴 <b>Вихідні:</b>' }
    ];
    defaultBlocks.forEach(db => {
        if (!t.blocks.find(b => b.id === db.id)) {
            t.blocks.push({ id: db.id, enabled: true, title: db.title });
        }
    });

    const modalHtml = `
    <div id="reportConstructorModal" class="fixed inset-0 z-[70] flex items-center justify-center p-4">
        <div class="absolute inset-0 bg-black/60 backdrop-blur-md" onclick="document.getElementById('reportConstructorModal').remove()"></div>
        <div class="glass-modal rounded-2xl w-full max-w-md p-6 relative z-10 animate-slide-up max-h-[90vh] overflow-y-auto flex flex-col">
            <h3 class="font-bold text-xl mb-2 flex items-center gap-2">🪄 Конструктор Звіту</h3>
            <p class="text-xs text-gray-400 mb-4">Налаштуйте вигляд вечірнього звіту. Перетягуйте блоки, щоб змінити їх порядок.</p>
            
            <div class="space-y-4 mb-6 flex-1 overflow-y-auto pr-1 pb-4">
                <div>
                    <label class="block text-xs font-bold text-gray-400 mb-1">Заголовок звіту</label>
                    <textarea id="set_reportHeader" class="ios-input w-full text-sm font-mono h-16 resize-none">${t.header}</textarea>
                    <p class="text-[10px] text-gray-500 mt-1">{date} - буде замінено на завтрашню дату</p>
                </div>
                
                <div>
                    <label class="block text-xs font-bold text-gray-400 mb-2">Блоки звіту</label>
                    <div id="reportBlocksContainer" class="space-y-2">
                        ${t.blocks.map((b, idx) => `
                        <div class="report-block-item flex items-center gap-2 bg-gray-50 dark:bg-[#1C1C1E] p-2 rounded-xl border border-gray-100 dark:border-gray-800 transition-all" data-id="${b.id}">
                            <div class="text-gray-400 cursor-move px-1 block-drag-handle hidden md:block">≡</div>
                            <div class="flex flex-col md:hidden items-center justify-center">
                                <button type="button" onclick="window.moveBlockUp(this)" class="text-gray-400 active:bg-gray-200 dark:active:bg-gray-700 rounded w-6 h-6 flex items-center justify-center">▲</button>
                                <button type="button" onclick="window.moveBlockDown(this)" class="text-gray-400 active:bg-gray-200 dark:active:bg-gray-700 rounded w-6 h-6 flex items-center justify-center">▼</button>
                            </div>
                            <input type="checkbox" class="w-4 h-4 rounded text-blue-500 block-enabled" ${b.enabled ? 'checked' : ''}>
                            <input type="text" class="ios-input flex-1 py-1 text-sm block-title" value="${b.title.replace(/"/g, '&quot;')}">
                        </div>
                        `).join('')}
                    </div>
                </div>

                <div>
                    <label class="block text-xs font-bold text-gray-400 mb-1">Текст в кінці звіту</label>
                    <textarea id="set_reportFooter" class="ios-input w-full text-sm font-mono h-16 resize-none">${t.footer}</textarea>
                </div>
            </div>

            <div class="mt-auto pt-4 border-t border-gray-100 dark:border-gray-800 bg-white/5 dark:bg-black/5">
                <button onclick="window.applyReportTemplate()" class="btn-primary bg-purple-600 shadow-lg shadow-purple-500/30 mb-2">Застосувати</button>
                <button onclick="document.getElementById('reportConstructorModal').remove()" class="w-full py-3 text-gray-500 font-medium hover:bg-gray-100 dark:hover:bg-gray-800 rounded-xl transition-colors">Скасувати</button>
            </div>
        </div>
    </div>
    `;
    
    document.body.insertAdjacentHTML('beforeend', modalHtml);
    
    // Init simple Drag and Drop logic
    initDragAndDrop(document.getElementById('reportBlocksContainer'));
};

window.applyReportTemplate = function() {
    const header = document.getElementById('set_reportHeader').value;
    const footer = document.getElementById('set_reportFooter').value;
    
    const blocksContainer = document.getElementById('reportBlocksContainer');
    const blockEls = blocksContainer.querySelectorAll('.report-block-item');
    const blocks = [];
    
    blockEls.forEach(el => {
        blocks.push({
            id: el.getAttribute('data-id'),
            enabled: el.querySelector('.block-enabled').checked,
            title: el.querySelector('.block-title').value
        });
    });
    
    window._tempReportTemplate = { header, footer, blocks };
    document.getElementById('reportConstructorModal').remove();
    showToast('Шаблон збережено локально. Натисніть "Зберегти" в основному вікні.');
};

window.moveBlockUp = function(btn) {
    const item = btn.closest('.report-block-item');
    if (item.previousElementSibling) {
        item.parentNode.insertBefore(item, item.previousElementSibling);
        triggerHaptic();
    }
};

window.moveBlockDown = function(btn) {
    const item = btn.closest('.report-block-item');
    if (item.nextElementSibling) {
        item.parentNode.insertBefore(item.nextElementSibling, item);
        triggerHaptic();
    }
};

function initDragAndDrop(container) {
    let draggedItem = null;
    
    const items = container.querySelectorAll('.report-block-item');
    items.forEach(item => {
        const handle = item.querySelector('.block-drag-handle');
        
        handle.addEventListener('mousedown', () => item.setAttribute('draggable', true));
        handle.addEventListener('mouseup', () => item.removeAttribute('draggable'));
        
        item.addEventListener('dragstart', (e) => {
            draggedItem = item;
            setTimeout(() => item.classList.add('opacity-50'), 0);
        });
        
        item.addEventListener('dragend', () => {
            draggedItem = null;
            item.classList.remove('opacity-50');
            item.removeAttribute('draggable');
        });
        
        item.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (draggedItem !== item) {
                const rect = item.getBoundingClientRect();
                const next = (e.clientY - rect.top) / (rect.bottom - rect.top) > 0.5;
                container.insertBefore(draggedItem, next ? item.nextSibling : item);
            }
        });
    });
}

window.updateNormHoursInput = function() {
    const month = document.getElementById('set_normMonth').value;
    const activeStoreId = (state.selectedStoreFilter && state.selectedStoreFilter !== 'all')
        ? state.selectedStoreFilter
        : (state.currentUser.storeId?._id || state.currentUser.storeId);
    let s = state.currentUser.store || {};
    if (state.stores && activeStoreId) {
        const found = state.stores.find(x => String(x._id) === String(activeStoreId) || x.code === activeStoreId);
        if (found) {
            s = { ...found, ...s };
            if (found.fte !== undefined) s.fte = found.fte;
        }
    }
    const normObj = s.normHours || {};
    const val = normObj[month] || 0;
    const fte = parseFloat(document.getElementById('set_fte')?.value) || s.fte || 1;
    
    document.getElementById('set_normHours').value = val;
    document.getElementById('calcTotalNorm').innerText = val;
    
    if (fte > 0 && val > 0) {
        // Here val is the base hours
        document.getElementById('set_baseHours').value = val;
        document.getElementById('calcTotalNorm').innerText = Math.round(val * fte);
    } else {
        document.getElementById('set_baseHours').value = 176;
        document.getElementById('calcTotalNorm').innerText = Math.round(176 * fte);
    }
};

window.calcStoreNormHours = function() {
    const fte = parseFloat(document.getElementById('set_fte').value) || 0;
    const base = parseFloat(document.getElementById('set_baseHours').value) || 0;
    const total = Math.round(fte * base);
    document.getElementById('set_normHours').value = base; // Save base as normHours
    document.getElementById('calcTotalNorm').innerText = total;
};

window.saveStoreNormHours = async function() {
    const month = document.getElementById('set_normMonth').value;
    const normHours = parseInt(document.getElementById('set_baseHours').value, 10) || 0; // Save base hours
    const fte = parseFloat(document.getElementById('set_fte').value) || 1;
    const baseHours = normHours;

    if (!month) return showToast("Оберіть місяць", 'error');

    const activeStoreId = (state.selectedStoreFilter && state.selectedStoreFilter !== 'all')
        ? state.selectedStoreFilter
        : (state.currentUser.storeId?._id || state.currentUser.storeId);

    const btn = document.getElementById('btnSaveNormHours');
    const oldText = btn.innerText;
    btn.innerText = "⏳ ...";
    btn.disabled = true;

    try {
        const res = await postJson('/api/admin/store/norm-hours', { month, normHours, fte, baseHours, storeId: activeStoreId });
        if (res.success) {
            showToast(`Норму на ${month} збережено! ✅`);
            
            if (state.currentUser.store) {
                if (!state.currentUser.store.normHours) {
                    state.currentUser.store.normHours = {};
                }
                state.currentUser.store.normHours[month] = normHours;
                state.currentUser.store.fte = fte;
            }
            
            // Якщо є інші магазини в state.stores, їх теж треба оновити, щоб таблиця перемалювалась правильно
            if (state.stores && activeStoreId) {
                const s = state.stores.find(x => String(x._id) === String(activeStoreId) || x.code === activeStoreId);
                if (s) {
                    if (!s.normHours) s.normHours = {};
                    s.normHours[month] = normHours;
                    s.fte = fte;
                }
            }

            renderAll(); // Перемалювати таблицю, щоб показати прогрес бар
        } else {
            showToast(res.message || "Помилка", 'error');
        }
    } catch (e) {
        showToast("Помилка мережі", 'error');
    } finally {
        btn.innerText = oldText;
        btn.disabled = false;
    }
}

// --- STORE DISPLAY & TRANSFER ---

export async function updateStoreDisplay() {
    const me = state.users.find(u => u.name === state.currentUser?.name);
    if (!me || !me.storeId) return;

    try {
        const stores = await fetchJson('/api/stores');

        // 🔥 FIX: Додана перевірка, чи прийшов масив
        if (!Array.isArray(stores)) {
            return;
        }

        const myStore = stores.find(s => s._id === me.storeId || s.code === me.storeId);

        if (myStore) {
            const nameContainer = document.querySelector('#userNameDisplay').parentNode;
            const oldLabel = document.getElementById('storeNameLabel');
            if (oldLabel) oldLabel.remove();

            const label = document.createElement('div');
            label.id = 'storeNameLabel';
            label.className = "text-[10px] text-gray-400 font-bold uppercase tracking-wider mt-0.5";
            label.innerText = myStore.name;
            nameContainer.appendChild(label);
        }
    } catch (e) { console.error(e); }
}

export async function openTransferModal() {
    closeAvatarModal();
    triggerHaptic();

    const me = state.users.find(u => u.name === state.currentUser?.name);
    const currentStoreId = me ? me.storeId : null;

    let stores = [];
    try {
        stores = await fetchJson('/api/stores');
        // 🔥 FIX: Тут теж додаємо перевірку, щоб не ламало модалку
        if (!Array.isArray(stores)) throw new Error("Invalid stores data");
    } catch (e) {
        return showToast("Не вдалося завантажити список магазинів", 'error');
    }

    const availableStores = stores.filter(s => s._id !== currentStoreId);

    const modalHtml = `
        <div id="transferModal" class="fixed inset-0 z-[60] flex items-center justify-center p-4">
            <div class="absolute inset-0 bg-black/60 backdrop-blur-md" onclick="document.getElementById('transferModal').remove()"></div>
            <div class="glass-modal rounded-2xl w-full max-w-sm p-6 relative z-10 animate-slide-up text-center">
                <h3 class="font-bold text-xl mb-2">🔄 Переведення</h3>
                <p class="text-sm text-gray-500 mb-6">Оберіть магазин, в який плануєте перейти. SM нової точки отримає запит.</p>
                
                <div class="relative mb-6 text-left">
                    <label class="text-[10px] uppercase font-bold text-gray-400 ml-2 mb-1 block">Новий магазин</label>
                    <div class="relative">
                        <select id="transferStoreSelect" class="ios-input bg-transparent appearance-none w-full p-3 border rounded-xl bg-gray-50 dark:bg-white/5">
                            <option value="" disabled selected>Оберіть зі списку...</option>
                            ${availableStores.map(s => `<option value="${s.code}">${s.name}</option>`).join('')}
                        </select>
                        <div class="absolute right-3 top-3.5 text-gray-400 pointer-events-none">▼</div>
                    </div>
                </div>

                <button onclick="window.submitTransferRequest()" class="btn-primary bg-blue-600 shadow-lg shadow-blue-500/30 mb-3">Надіслати запит</button>
                <button onclick="document.getElementById('transferModal').remove()" class="w-full py-3 text-red-500 font-medium hover:bg-red-50 dark:hover:bg-red-900/10 rounded-xl transition-colors">Скасувати</button>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHtml);
}

window.submitTransferRequest = async function () {
    const select = document.getElementById('transferStoreSelect');
    const targetStoreCode = select.value;

    if (!targetStoreCode) return showToast("Будь ласка, оберіть магазин", 'error');

    const btn = document.querySelector('#transferModal .btn-primary');
    const originalText = btn.innerText;
    btn.innerText = "⏳ Надсилаю...";
    btn.disabled = true;

    try {
        const res = await postJson('/api/user/transfer/request', { targetStoreCode });

        if (res.success) {
            showToast(res.message || "Запит надіслано! ✅");
            document.getElementById('transferModal').remove();
        } else {
            showToast(res.message || "Помилка", 'error');
            btn.innerText = originalText;
            btn.disabled = false;
        }
    } catch (e) {
        showToast("Помилка мережі", 'error');
        btn.innerText = originalText;
        btn.disabled = false;
    }
};

// --- FILTER ---

export function openFilterModal() {
    triggerHaptic();
    document.getElementById('filterModal').classList.remove('hidden');
    renderFilterList();
}

export function closeFilterModal() {
    document.getElementById('filterModal').classList.add('hidden');
}

export function updateFilterUI() {
    const isFiltered = state.filter && state.filter !== 'all';
    const isSubstitutesHidden = !!state.hideSubstitutes;

    const label = !isFiltered ? 'Всі співробітники' : (state.filter.split(' ')[1] || state.filter);
    const elId = document.getElementById('currentFilterLabel');
    if (elId) elId.innerText = label;
    document.querySelectorAll('.currentFilterLabelText').forEach(el => el.innerText = label);

    // Індикатор "Без підмін" на картці фільтра
    const subIndicator = document.getElementById('filterSubstitutesIndicator');
    if (subIndicator) {
        if (isSubstitutesHidden) {
            subIndicator.classList.remove('hidden');
        } else {
            subIndicator.classList.add('hidden');
        }
    }

    // Текст і бейдж у таблиці
    const gridBtnText = document.getElementById('gridFilterBtnText');
    if (gridBtnText) {
        if (isFiltered) {
            gridBtnText.innerText = label;
        } else if (isSubstitutesHidden) {
            gridBtnText.innerText = 'Без підмін';
        } else {
            gridBtnText.innerText = 'Фільтр';
        }
    }

    const gridBadge = document.getElementById('gridFilterBadge');
    if (gridBadge) {
        let count = 0;
        if (isFiltered) count++;
        if (isSubstitutesHidden) count++;
        if (count > 0) {
            gridBadge.innerText = count;
            gridBadge.classList.remove('hidden');
        } else {
            gridBadge.classList.add('hidden');
        }
    }
}

export function renderFilterList() {
    const list = document.getElementById('filterList');
    if (!list) return;

    const isAllStoresAdmin = state.currentUser?.role === 'admin' && state.selectedStoreFilter === 'all';
    const effectiveStoreFilter = (state.currentUser?.role === 'admin' && state.selectedStoreFilter && state.selectedStoreFilter !== 'all')
        ? state.selectedStoreFilter
        : (!isAllStoresAdmin ? (state.currentUser?.storeId?._id || state.currentUser?.storeId) : null);

    let usersToShow = Array.isArray(state.users) ? [...state.users] : [];
    if (effectiveStoreFilter && effectiveStoreFilter !== 'all') {
        usersToShow = usersToShow.filter(u => String(u.storeId?._id || u.storeId) === String(effectiveStoreFilter));
    }

    // Сортуємо як у головній таблиці
    usersToShow.sort((a, b) => {
        if (state.currentUser && a.name === state.currentUser.name) return -1;
        if (state.currentUser && b.name === state.currentUser.name) return 1;
        const roleWeights = { 'SM': 1, 'SSE': 2, 'SE': 3, 'RRP': 4, 'Intern': 5 };
        const wA = roleWeights[a.position] || 99;
        const wB = roleWeights[b.position] || 99;
        if (wA !== wB) return wA - wB;
        return (a.name || '').localeCompare(b.name || '');
    });

    let html = `
        <!-- Блок Підмін -->
        <div class="mb-4 p-3 rounded-2xl bg-gray-50 dark:bg-[#2C2C2E]/80 border border-gray-100 dark:border-gray-800 flex items-center justify-between shadow-sm">
            <div class="flex items-center gap-3">
                <div class="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center text-base shadow-sm">
                    🤝
                </div>
                <div>
                    <div class="font-semibold text-xs text-gray-900 dark:text-gray-100">Приховати підміни</div>
                    <div class="text-[10px] text-gray-400">Сховати співробітників з інших магазинів</div>
                </div>
            </div>
            <label class="relative inline-flex items-center cursor-pointer">
                <input type="checkbox" id="modalHideSubstitutesToggle" onchange="window.toggleHideSubstitutes(this)" ${state.hideSubstitutes ? 'checked' : ''} class="sr-only peer">
                <div class="w-11 h-6 bg-gray-200 dark:bg-gray-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
            </label>
        </div>

        <!-- Секція Співробітники -->
        <div class="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2 px-1 flex items-center gap-1.5">
            <span>👤</span> Співробітник
        </div>

        <div class="space-y-1.5 max-h-[48vh] overflow-y-auto pr-1">
            <button onclick="window.applyFilter('all')" class="w-full text-left p-2.5 rounded-xl flex justify-between items-center transition-colors ${state.filter === 'all' ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 font-bold border border-blue-200 dark:border-blue-800' : 'hover:bg-gray-50 dark:hover:bg-[#2C2C2E] border border-transparent'}">
                <div class="flex items-center gap-2.5">
                    <div class="w-7 h-7 rounded-full bg-blue-100 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center text-xs">👥</div>
                    <span class="font-medium text-xs">Всі співробітники</span>
                </div>
                ${state.filter === 'all' ? '<span class="text-blue-500 font-bold">✓</span>' : ''}
            </button>
    `;

    usersToShow.forEach(u => {
        const isSelected = state.filter === u.name;
        const safeName = u.name.replace(/'/g, "\\'");
        const displayName = getDisplayName(u);
        const avatarHtml = u.avatar
            ? `<img src="${u.avatar}" class="w-7 h-7 rounded-full object-cover">`
            : `<div class="w-7 h-7 rounded-full bg-gray-200 dark:bg-gray-700 text-gray-500 flex items-center justify-center text-[10px]">👤</div>`;

        html += `
            <button onclick="window.applyFilter('${safeName}')" class="w-full text-left p-2.5 rounded-xl flex justify-between items-center transition-colors ${isSelected ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 font-bold border border-blue-200 dark:border-blue-800' : 'hover:bg-gray-50 dark:hover:bg-[#2C2C2E] border border-transparent'}">
                <div class="flex items-center gap-2.5 min-w-0">
                    ${avatarHtml}
                    <span class="font-medium text-xs truncate">${displayName}</span>
                </div>
                ${isSelected ? '<span class="text-blue-500 font-bold">✓</span>' : ''}
            </button>
        `;
    });

    html += `</div>`;
    list.innerHTML = html;
}

export function applyFilter(val) {
    triggerHaptic();
    state.filter = val;
    localStorage.setItem('shifter_filter', val);
    updateFilterUI();
    closeFilterModal();
    renderAll();
    if (window.renderTodoProxy) window.renderTodoProxy();
}

// --- STORE FILTER MODAL ---

export function openStoreFilterModal() {
    triggerHaptic();
    document.getElementById('storeFilterModal').classList.remove('hidden');
    renderStoreFilterList();
}

export function closeStoreFilterModal() {
    document.getElementById('storeFilterModal').classList.add('hidden');
}

export function renderStoreFilterList() {
    const list = document.getElementById('storeFilterList');

    let html = `
        <button onclick="window.changeStoreFilter('all')" class="w-full text-left p-3 rounded-xl flex justify-between items-center ${state.selectedStoreFilter === 'all' ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-500 font-bold' : 'hover:bg-gray-50 dark:hover:bg-[#2C2C2E]'}">
            <span class="font-medium">🌍 Всі магазини</span>
            ${state.selectedStoreFilter === 'all' ? '<span>✓</span>' : ''}
        </button>`;

    state.stores.forEach(s => {
        const isSelected = state.selectedStoreFilter === s._id;
        html += `
            <button onclick="window.changeStoreFilter('${s._id}', '${s.name}')" class="w-full text-left p-3 rounded-xl flex justify-between items-center ${isSelected ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-500 font-bold' : 'hover:bg-gray-50 dark:hover:bg-[#2C2C2E]'}">
                <span class="font-medium">🏪 ${s.name}</span>
                ${isSelected ? '<span>✓</span>' : ''}
            </button>`;
    });

    list.innerHTML = html;
}

// --- AVATAR ---

export function openAvatarModal() {
    triggerHaptic();
    const modal = document.getElementById('avatarModal');
    modal.classList.remove('hidden');

    const img = document.getElementById('avatarPreview');
    const placeholder = document.getElementById('avatarPlaceholder');

    // Reset explicitly or load existing
    if (state.currentUser && state.currentUser.avatarId) {
        img.src = `/api/avatar/${state.currentUser.avatarId}?t=${new Date().getTime()}`;
        img.classList.remove('hidden');
        placeholder.classList.add('hidden');
    } else {
        img.src = '';
        img.classList.add('hidden');
        placeholder.classList.remove('hidden');
    }
}

export function closeAvatarModal() {
    document.getElementById('avatarModal').classList.add('hidden');
}

export function handleAvatarSelect(input) {
    if (input.files && input.files[0]) {
        const reader = new FileReader();
        reader.onload = function (e) {
            const img = document.getElementById('avatarPreview');
            img.src = e.target.result;
            img.classList.remove('hidden');
            document.getElementById('avatarPlaceholder').classList.add('hidden');
            document.getElementById('avatarActions').classList.remove('hidden');
        };
        reader.readAsDataURL(input.files[0]);
    }
}

export function uploadAvatar() {
    const imgElement = document.getElementById('avatarPreview');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const size = 200;

    canvas.width = size;
    canvas.height = size;

    const img = new Image();
    img.onload = function () {
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.7);

        postJson('/api/user/avatar', { avatar: dataUrl }).then(data => {
            if (data.success) {
                const newAvatarUrl = data.avatarUrl || dataUrl;
                if (state.currentUser) {
                    state.currentUser.avatar = newAvatarUrl;
                }
                if (Array.isArray(state.users)) {
                    const myU = state.users.find(u => u.name === state.currentUser?.name);
                    if (myU) myU.avatar = newAvatarUrl;
                }

                // Update top-right small avatar (if it still exists somewhere)
                const smallImg = document.getElementById('userAvatarImg');
                if (smallImg) {
                    smallImg.src = dataUrl;
                    smallImg.classList.remove('hidden');
                }
                const smallPh = document.getElementById('userAvatarPlaceholder');
                if (smallPh) smallPh.classList.add('hidden');

                const deskImg = document.getElementById('userAvatarImgDesk');
                if (deskImg) {
                    deskImg.src = dataUrl;
                    deskImg.classList.remove('hidden');
                }
                const deskPh = document.getElementById('userAvatarPlaceholderDesk');
                if (deskPh) deskPh.classList.add('hidden');

                // Update main Profile view avatar
                const pfImg = document.getElementById('profileAvatarImg');
                if (pfImg) {
                    pfImg.src = dataUrl;
                    pfImg.classList.remove('hidden');
                }
                const pfPlaceholder = document.getElementById('profileAvatarPlaceholder');
                if (pfPlaceholder) pfPlaceholder.classList.add('hidden');

                closeAvatarModal();
                showToast("Аватар оновлено");
            } else {
                showToast("Помилка", 'error');
            }
        });
    };
    img.src = imgElement.src;
}

// --- PASSWORD ---

export function openChangePasswordModal() {
    closeAvatarModal();
    document.getElementById('changePasswordModal').classList.remove('hidden');
}

export function closeChangePasswordModal() {
    document.getElementById('changePasswordModal').classList.add('hidden');
    document.getElementById('oldPassword').value = '';
    document.getElementById('newPassword').value = '';
    document.getElementById('confirmPassword').value = '';
}

export async function submitChangePassword() {
    const oldP = document.getElementById('oldPassword').value;
    const newP = document.getElementById('newPassword').value;
    const confirmP = document.getElementById('confirmPassword').value;

    if (!oldP || !newP || !confirmP) return showToast("Заповніть всі поля", 'error');
    if (newP !== confirmP) return showToast("Нові паролі не співпадають", 'error');
    if (newP.length < 3) return showToast("Пароль закороткий", 'error');

    const d = await postJson('/api/user/change-password', { oldPassword: oldP, newPassword: newP });

    if (d.success) {
        showToast("Пароль змінено! ✅");
        closeChangePasswordModal();
    } else {
        showToast(d.message || "Помилка", 'error');
    }
}

// --- LOGS ---

export async function loadLogs() {
    const logs = await fetchJson('/api/logs');
    const c = document.getElementById('logsList');
    c.innerHTML = '';

    logs.forEach(l => {
        const date = new Date(l.timestamp).toLocaleString('uk-UA');
        c.innerHTML += `
            <div class="bg-gray-50 dark:bg-gray-800 p-2 rounded border-l-2 border-gray-400">
                <div class="font-bold text-[10px] text-gray-400">${date}</div>
                <div><b>${l.performer}</b>: ${l.action} (${l.details})</div>
            </div>`;
    });
}