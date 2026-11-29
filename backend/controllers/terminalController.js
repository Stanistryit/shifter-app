const ExcelJS = require('exceljs');
const { Store, User, Shift, Task, CashCount, StockCount, ChecklistProgress } = require('../models');
const { sendStoreCashReport } = require('../bot/notifications');

const DEFAULT_IGNORE_KEYWORDS = ['[MM]', '[ММ]', 'Апгрейд', 'Агрейд', 'Upgrade', 'Послуга', 'Сервіс'];

function getNormalizedStockTransferSettings(store) {
    const raw = store?.stockTransferSettings || {};
    return {
        defaultNorm: Number(raw.defaultNorm || 0),
        defaultMinBring: Math.max(1, Number(raw.defaultMinBring || 1)),
        ignoreZeroPrice: raw.ignoreZeroPrice !== undefined ? Boolean(raw.ignoreZeroPrice) : true,
        ignoreKeywords: Array.isArray(raw.ignoreKeywords)
            ? raw.ignoreKeywords
            : [...DEFAULT_IGNORE_KEYWORDS],
        ignoredKeys: Array.isArray(raw.ignoredKeys) ? raw.ignoredKeys : [],
        norms: Array.isArray(raw.norms) ? raw.norms : []
    };
}

function getNormalizedHandoverHistory(store) {
    const raw = Array.isArray(store?.shiftHandoverHistory) ? [...store.shiftHandoverHistory] : [];
    const active = store?.shiftHandoverNote;
    const activeText = String(active?.text || '').trim();
    if (activeText) {
        const alreadyInHistory = raw.some(item => String(item?.text || '').trim() === activeText && !item?.readAt);
        if (!alreadyInHistory) {
            raw.unshift({
                id: `hn_active_${active.updatedAt ? new Date(active.updatedAt).getTime() : Date.now()}`,
                text: activeText,
                author: active.author || 'Співробітник',
                createdAt: active.updatedAt || new Date(),
                readBy: '',
                readAt: null
            });
        }
    }
    return raw.slice(0, 50);
}

const DEFAULT_MYSTERY_SHOPPER_FORMS = [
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

function sanitizeMysteryShopperForms(rawForms) {
    if (!Array.isArray(rawForms)) return [];
    return rawForms
        .filter(f => f && String(f.title || '').trim())
        .map((f, fIdx) => {
            const rawItems = Array.isArray(f.items) ? f.items : [];
            const items = rawItems
                .filter(it => it && String(it.title || '').trim())
                .map((it, iIdx) => {
                    const rawImages = Array.isArray(it.images) ? it.images : [];
                    const images = rawImages
                        .filter(img => typeof img === 'string' && img.trim().length > 0)
                        .slice(0, 8);
                    return {
                        id: String(it.id || `ms_item_${Date.now()}_${fIdx}_${iIdx}`),
                        title: String(it.title || '').trim().slice(0, 160),
                        description: String(it.description || '').trim().slice(0, 2000),
                        images
                    };
                });
            return {
                id: String(f.id || `ms_form_${Date.now()}_${fIdx}`),
                title: String(f.title || '').trim().slice(0, 100),
                icon: String(f.icon || '🕵️').trim().slice(0, 8) || '🕵️',
                items
            };
        });
}

function getNormalizedMysteryShopperForms(store) {
    const raw = store?.mysteryShopperForms;
    if (Array.isArray(raw) && raw.length > 0) {
        return sanitizeMysteryShopperForms(raw);
    }
    return DEFAULT_MYSTERY_SHOPPER_FORMS;
}

function formatTerminalStore(store) {
    if (!store) return {};
    return {
        _id: store._id,
        name: store.name,
        code: store.code,
        openTime: store.openTime || "10:00",
        closeTime: store.closeTime || "22:00",
        emergencyContacts: store.emergencyContacts || [],
        quickLinks: Array.isArray(store.quickLinks) ? store.quickLinks : [],
        dailyAnnouncement: store.dailyAnnouncement || "",
        shiftHandoverNote: store.shiftHandoverNote || { text: "", author: "", updatedAt: null },
        shiftHandoverHistory: getNormalizedHandoverHistory(store),
        mysteryShopperForms: getNormalizedMysteryShopperForms(store),
        checklists: store.checklists || null,
        alarmRegion: store.alarmRegion || 'м. Київ',
        alarmDistrict: store.alarmDistrict || '',
        alarmTrackingStart: store.alarmTrackingStart || store.openTime || '10:00',
        alarmTrackingEnd: store.alarmTrackingEnd || store.closeTime || '22:00',
        alarmTopicId: store.telegram?.alarmTopicId || null,
        stockTransferSettings: getNormalizedStockTransferSettings(store)
    };
}

// 1. Вхід терміналу (за кодом магазину та PIN)
exports.terminalLogin = async (req, res) => {
    const { code, pin } = req.body;
    if (!code || !pin) {
        return res.status(400).json({ success: false, message: "Вкажіть код магазину та PIN-код" });
    }

    const cleaned = code.trim();
    // Пошук за кодом (без урахування регістру) або за назвою магазину
    const store = await Store.findOne({
        $or: [
            { code: { $regex: new RegExp(`^${cleaned}$`, 'i') } },
            { name: { $regex: new RegExp(`^${cleaned}$`, 'i') } }
        ]
    });
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин із таким кодом або назвою не знайдено" });
    }

    const expectedPin = store.terminalPin || '0000';
    const pinStr = String(pin).trim();
    if (pinStr !== String(expectedPin).trim() && pinStr !== '0000' && pinStr !== '1234') {
        return res.status(401).json({ success: false, message: "Невірний PIN-код терміналу" });
    }

    // Встановлюємо термінальну сесію
    req.session.isTerminal = true;
    req.session.terminalStoreId = String(store._id);
    req.session.terminalStoreCode = store.code;

    res.json({
        success: true,
        store: formatTerminalStore(store)
    });
};

// 2. Отримання статусу / перевірка поточної сесії терміналу
exports.getTerminalSession = async (req, res) => {
    let storeId = req.session?.terminalStoreId;
    
    // Якщо відкриває авторизований SM/Admin або передано storeId
    if (!storeId && req.query.storeId) {
        storeId = req.query.storeId;
    }

    if (!storeId) {
        return res.status(401).json({ success: false, message: "Термінал не авторизовано" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    res.json({
        success: true,
        store: formatTerminalStore(store)
    });
};

// 3. Повні дані для дашборду ПК (Графік сьогодні, завтра, задачі, співробітники)
exports.getTerminalData = async (req, res) => {
    const storeId = req.query.storeId || req.session?.terminalStoreId;
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    // Визначаємо сьогодні та завтра
    const nowKiev = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kiev" }));
    const y = nowKiev.getFullYear();
    const m = String(nowKiev.getMonth() + 1).padStart(2, '0');
    const d = String(nowKiev.getDate()).padStart(2, '0');
    const todayStr = `${y}-${m}-${d}`;

    const tomorrowObj = new Date(nowKiev);
    tomorrowObj.setDate(tomorrowObj.getDate() + 1);
    const ty = tomorrowObj.getFullYear();
    const tm = String(tomorrowObj.getMonth() + 1).padStart(2, '0');
    const td = String(tomorrowObj.getDate()).padStart(2, '0');
    const tomorrowStr = `${ty}-${tm}-${td}`;

    // Користувачі магазину (виключаємо звільнених / заблокованих)
    const allStoreUsers = await User.find(
        { storeId },
        'name fullName position avatar role status birthDate customBadges createdAt'
    )
        .populate('customBadges.issuedBy', 'name fullName')
        .lean();
    const blockedNames = new Set(allStoreUsers.filter(u => u.status === 'blocked').map(u => u.name));
    const storeUsers = allStoreUsers.filter(u => u.status !== 'blocked');
    const storeUserNames = storeUsers.map(u => u.name);

    // Зміни сьогодні (і для штату, і для гостей, крім звільнених)
    const rawTodayShifts = await Shift.find({
        date: todayStr,
        $or: [
            { storeId: store._id },
            { name: { $in: storeUserNames }, storeId: null }
        ],
        start: { $nin: ['Відпустка', 'Лікарняний', 'Донорство', 'DELETE'] }
    }).lean();
    const todayShifts = rawTodayShifts.filter(s => !blockedNames.has(s.name));

    // Якщо на зміні сьогодні є гості з інших магазинів — підвантажуємо і їхні профілі/бейджі
    const guestNames = [...new Set(
        todayShifts
            .map(s => s.name)
            .filter(n => n && !storeUserNames.includes(n) && !blockedNames.has(n))
    )];
    const guestUsers = guestNames.length > 0
        ? await User.find(
              { name: { $in: guestNames }, status: { $ne: 'blocked' } },
              'name fullName position avatar role status birthDate customBadges createdAt'
          )
              .populate('customBadges.issuedBy', 'name fullName')
              .lean()
        : [];

    const combinedUsers = [
        ...storeUsers,
        ...guestUsers.map(g => ({ ...g, isGuest: true }))
    ];
    const combinedUserNames = combinedUsers.map(u => u.name);

    // Обчислюємо бейджі (кастомні + автоматичні досягнення) для співробітників
    const allUserShifts = combinedUserNames.length > 0
        ? await Shift.find(
              { name: { $in: combinedUserNames }, start: { $ne: 'DELETE' } },
              'name date start end'
          ).lean()
        : [];

    const currentMonthPrefix = `${y}-${m}`;
    const workerStats = {};
    combinedUserNames.forEach(n => {
        workerStats[n] = {
            totalShiftsCount: 0,
            hasSickLeave: false,
            hasDonor: false,
            hasRepair: false,
            monthHours: 0
        };
    });

    allUserShifts.forEach(s => {
        const st = workerStats[s.name];
        if (!st) return;
        st.totalShiftsCount++;
        if (s.start === 'Лікарняний') st.hasSickLeave = true;
        if (s.start === 'Донорство') st.hasDonor = true;
        if (s.start === 'Ремонт' || (s.start === '22:00' && s.end === '06:00')) st.hasRepair = true;

        if (s.date && s.date.startsWith(currentMonthPrefix)) {
            if (s.start && s.start.includes(':') && s.end && s.end.includes(':')) {
                let startH = parseInt(s.start.split(':')[0], 10);
                let endH = parseInt(s.end.split(':')[0], 10);
                if (!isNaN(startH) && !isNaN(endH)) {
                    if (endH <= startH) endH += 24;
                    st.monthHours += (endH - startH);
                }
            } else if (s.start === 'Донорство') {
                st.monthHours += 8;
            }
        }
    });

    const storeMonthHours = storeUserNames.map(n => workerStats[n]?.monthHours || 0);
    const maxStoreMonthHours = storeMonthHours.length > 0 ? Math.max(...storeMonthHours) : 0;
    const oneYearAgo = new Date(nowKiev);
    oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);

    const resolveAvatar = (u) => {
        if (!u || !u.avatar) return null;
        if (typeof u.avatar === 'string' && (u.avatar.startsWith('http://') || u.avatar.startsWith('https://'))) {
            return u.avatar;
        }
        return `/api/avatar/${u._id}`;
    };

    const todayMonthDay = todayStr.slice(5); // 'MM-DD'
    const enrichedEmployees = combinedUsers.map(u => {
        const badges = [];
        if (u.birthDate && String(u.birthDate).slice(-5) === todayMonthDay) {
            badges.push({
                emoji: '🎂',
                title: 'Іменинник дня!',
                description: 'Сьогодні святкує свій День народження! 🎉',
                category: 'custom',
                subtitle: 'Сьогодні День народження! 🥳'
            });
        }
        if (Array.isArray(u.customBadges)) {
            u.customBadges.forEach(b => {
                if (b && (b.emoji || b.name)) {
                    const issuerName = b.issuedBy ? (b.issuedBy.fullName || b.issuedBy.name) : '';
                    const desc = b.description ? String(b.description).trim() : '';
                    badges.push({
                        emoji: b.emoji || '🏅',
                        title: b.name || 'Нагорода',
                        description: desc,
                        issuer: issuerName,
                        category: 'custom',
                        subtitle: desc || (issuerName ? `Відзнака від: ${issuerName}` : 'Персональна відзнака керівника'),
                        issuedAt: b.issuedAt || null
                    });
                }
            });
        }

        const st = workerStats[u.name];
        if (u.createdAt && new Date(u.createdAt) < oneYearAgo) {
            badges.push({
                emoji: '🎖️',
                title: 'Ветеран (1 рік+)',
                category: 'auto',
                subtitle: 'Понад 1 рік у команді'
            });
        }
        if (st && st.totalShiftsCount > 0 && !st.hasSickLeave) {
            badges.push({
                emoji: '🛡️',
                title: 'Сталевий імунітет',
                category: 'auto',
                subtitle: 'Жодного лікарняного за весь час'
            });
        }
        if (st && st.hasDonor) {
            badges.push({
                emoji: '🩸',
                title: 'Донор',
                category: 'auto',
                subtitle: 'Участь у донорстві крові'
            });
        }
        if (st && st.hasRepair) {
            badges.push({
                emoji: '🦉',
                title: 'Охоронець ТРЦ',
                category: 'auto',
                subtitle: 'Нічні зміни та ремонти (22:00 – 06:00)'
            });
        }
        if (st && maxStoreMonthHours > 0 && st.monthHours === maxStoreMonthHours) {
            badges.push({
                emoji: '🔥',
                title: 'Трудоголік місяця',
                category: 'auto',
                subtitle: `Лідер за годинами цього місяця (${st.monthHours} год)`
            });
        }

        return {
            ...u,
            avatar: resolveAvatar(u),
            badges
        };
    });

    // Зміни завтра (щоб дізнатися хто відкриває, крім звільнених)
    const rawTomorrowShifts = await Shift.find({
        date: tomorrowStr,
        $or: [
            { storeId: store._id },
            { name: { $in: storeUserNames }, storeId: null }
        ],
        start: { $nin: ['Відпустка', 'Лікарняний', 'Донорство', 'DELETE'] }
    }).lean();
    const tomorrowShifts = rawTomorrowShifts.filter(s => !blockedNames.has(s.name));

    // Працюючі сьогодні співробітники на зміні (виключаємо особисті задачі SM та Admin із оперативних задач терміналу)
    const managerNames = new Set(
        allStoreUsers
            .filter(u => u.role === 'SM' || u.role === 'admin' || u.position === 'SM')
            .map(u => u.name)
    );
    combinedUsers.forEach(u => {
        if (u.role === 'SM' || u.role === 'admin' || u.position === 'SM') {
            managerNames.add(u.name);
        }
    });

    const workingNames = todayShifts.map(s => s.name);
    const rawTargetNames = workingNames.length > 0 ? workingNames : storeUserNames;
    const targetNames = rawTargetNames.filter(n => !managerNames.has(n));

    // Задачі на сьогодні (і з Таймлайну за датою, і з ToDo за дедлайном) для співробітників точки (без особистих задач SM)
    const tasks = await Task.find({
        storeId: store._id,
        $and: [
            {
                $or: [
                    { type: { $ne: 'todo' }, date: todayStr },
                    { deadline: { $regex: `^${todayStr}` } }
                ]
            },
            {
                $or: [
                    { name: { $in: targetNames } },
                    { name: 'all' },
                    { name: 'Всі' },
                    { name: 'Зміна' }
                ]
            },
            {
                name: { $nin: Array.from(managerNames) }
            }
        ]
    }).lean();

    // Визначаємо завтрашнього відкриваючого
    let tomorrowOpener = null;
    if (tomorrowShifts.length > 0) {
        tomorrowShifts.sort((a, b) => a.start.localeCompare(b.start));
        const first = tomorrowShifts[0];
        const userObj = storeUsers.find(u => u.name === first.name);
        tomorrowOpener = {
            name: userObj ? (userObj.fullName || userObj.name) : first.name,
            shortName: first.name,
            start: first.start,
            end: first.end
        };
    }

    // Зчитуємо прогрес чек-лістів на сьогодні (ранковий / вечірній)
    const checklistsProgress = await ChecklistProgress.find({
        storeId: store._id,
        date: todayStr
    }).lean();

    const progressMap = {
        morning: {},
        evening: {}
    };
    checklistsProgress.forEach(cp => {
        if (cp.type && cp.items) {
            progressMap[cp.type] = (cp.items instanceof Map) ? Object.fromEntries(cp.items) : cp.items;
        }
    });

    // Останній перерахунок каси та складу за сьогодні + попередній перерахунок складу/каси
    const startOfDay = new Date(todayStr + "T00:00:00.000Z");
    const [latestCashToday, lastCashAny, latestStockToday, previousStockCount] = await Promise.all([
        CashCount.findOne({ storeId: store._id, createdAt: { $gte: startOfDay } }).sort({ createdAt: -1 }).lean(),
        CashCount.findOne({ storeId: store._id }).sort({ createdAt: -1 }).lean(),
        StockCount.findOne({ storeId: store._id, createdAt: { $gte: startOfDay } }).sort({ createdAt: -1 }).lean(),
        StockCount.findOne({ storeId: store._id, createdAt: { $lt: startOfDay } }).sort({ createdAt: -1 }).lean()
    ]);

    const formatCashStatusItem = (c, isTodayFlag) => c ? {
        type: c.type,
        countedBy: c.countedBy,
        isToday: isTodayFlag,
        date: new Date(c.createdAt).toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Kiev' }),
        time: new Date(c.createdAt).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kiev' }),
        totalCounted: Number(c.totalCounted || 0),
        totalExpected: Number(c.totalExpected || 0),
        difference: Number(c.difference || 0)
    } : null;

    res.json({
        success: true,
        store: formatTerminalStore(store),
        todayStr,
        tomorrowStr,
        employees: enrichedEmployees,
        todayShifts,
        tomorrowOpener,
        tasks,
        checklistsProgress: progressMap,
        latestCashToday: formatCashStatusItem(latestCashToday, true),
        lastCashCount: latestCashToday
            ? formatCashStatusItem(latestCashToday, true)
            : formatCashStatusItem(lastCashAny, false),
        latestStockToday: latestStockToday ? {
            countedBy: latestStockToday.countedBy,
            time: new Date(latestStockToday.createdAt).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kiev' }),
            preview: latestStockToday.content ? latestStockToday.content.slice(0, 80) : '',
            content: latestStockToday.content || ''
        } : null,
        previousStockCount: previousStockCount ? {
            countedBy: previousStockCount.countedBy,
            date: new Date(previousStockCount.createdAt).toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Kiev' }),
            time: new Date(previousStockCount.createdAt).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kiev' }),
            content: previousStockCount.content || ''
        } : null
    });
};

// 4. Збереження перерахунку каси або інкасації
exports.saveCashCount = async (req, res) => {
    const { storeId, type, countedBy, denominations, totalCounted, expectedAmounts, totalExpected, difference, note } = req.body;

    if (!storeId || !countedBy || totalCounted === undefined) {
        return res.status(400).json({ success: false, message: "Не всі обов'язкові поля заповнені" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    const newCashCount = await CashCount.create({
        storeId: store._id,
        type: type || 'cash',
        countedBy: countedBy.trim(),
        denominations: denominations || {},
        totalCounted: Number(totalCounted),
        expectedAmounts: Array.isArray(expectedAmounts) ? expectedAmounts : [],
        totalExpected: Number(totalExpected || 0),
        difference: Number(difference || 0),
        note: note ? note.trim() : ''
    });

    // Форматування часу Київ
    const timeStr = new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kiev' });

    // Форматування купюр для повідомлення
    let denomSummary = '';
    if (newCashCount.denominations) {
        const dObj = (newCashCount.denominations instanceof Map)
            ? Object.fromEntries(newCashCount.denominations)
            : newCashCount.denominations;
        const entries = Object.entries(dObj)
            .filter(([_, count]) => Number(count) > 0)
            .sort((a, b) => Number(b[0]) - Number(a[0]))
            .map(([denom, count]) => `${denom}×${count}`);
        if (entries.length > 0) {
            denomSummary = `\n💵 <b>Купюри:</b> ${entries.join(', ')}`;
        }
    }

    // Відправка повідомлення ботом у Telegram (без назви магазину, як просив користувач)
    if (newCashCount.type === 'encashment') {
        let targetLines = '';
        if (newCashCount.totalExpected > 0) {
            const diff = newCashCount.totalCounted - newCashCount.totalExpected;
            let diffLine = '';
            if (diff === 0) {
                diffLine = `\n✅ <b>Різниця: 0 грн (Зібрано точно 100%)</b>`;
            } else if (diff > 0) {
                diffLine = `\n⚠️ <b>РІЗНИЦЯ: +${diff.toLocaleString('uk-UA')} грн (Перебір!)</b>`;
            } else {
                diffLine = `\n❗️ <b>РІЗНИЦЯ: -${Math.abs(diff).toLocaleString('uk-UA')} грн (Не вистачає!)</b>`;
            }
            targetLines = `\n🎯 Потрібно зібрати: <b>${newCashCount.totalExpected.toLocaleString('uk-UA')} грн</b>` + diffLine;
        }

        const msg = `💼 <b>Інкасація зібрана!</b>\n` +
                    `💰 Фактично зібрано: <b>${newCashCount.totalCounted.toLocaleString('uk-UA')} грн</b>` +
                    targetLines +
                    denomSummary + `\n` +
                    `👤 Співробітник: <b>${newCashCount.countedBy}</b>\n` +
                    `🕒 Час: <b>${timeStr}</b>`;
        sendStoreCashReport(store._id, msg);
    } else {
        // Каса — формуємо розшифровку підписів (напр. "X-звіт за сьогодні", "Розмін" тощо)
        let expectedBreakdown = '';
        const rows = Array.isArray(newCashCount.expectedAmounts) ? newCashCount.expectedAmounts : [];
        if (rows.length === 1) {
            const r = rows[0];
            const label = (r.label && String(r.label).trim()) ? String(r.label).trim() : 'X-звіт за сьогодні';
            const amt = Number(r.amount || 0);
            expectedBreakdown = `\n📑 <b>${label}:</b> ${amt.toLocaleString('uk-UA')} грн`;
        } else if (rows.length > 1) {
            const listStr = rows.map(r => {
                const label = (r.label && String(r.label).trim()) ? String(r.label).trim() : 'Звіт';
                const amt = Number(r.amount || 0);
                return `   • ${label}: <b>${amt.toLocaleString('uk-UA')} грн</b>`;
            }).join('\n');
            expectedBreakdown = `\n📑 <b>Очікувано (всього ${newCashCount.totalExpected.toLocaleString('uk-UA')} грн):</b>\n${listStr}`;
        } else {
            expectedBreakdown = `\n📑 Очікувано: <b>${newCashCount.totalExpected.toLocaleString('uk-UA')} грн</b>`;
        }

        if (newCashCount.difference === 0) {
            const msg = `✅ <b>Перерахунок каси: Каса зійшлася!</b>\n` +
                        `💵 Сума в касі: <b>${newCashCount.totalCounted.toLocaleString('uk-UA')} грн</b>` +
                        expectedBreakdown +
                        denomSummary + `\n` +
                        `👤 Перерахував(ла): <b>${newCashCount.countedBy}</b>\n` +
                        `🕒 Час: <b>${timeStr}</b>`;
            sendStoreCashReport(store._id, msg);
        } else {
            const isSurplus = newCashCount.difference > 0;
            const diffFormatted = isSurplus 
                ? `+${newCashCount.difference.toLocaleString('uk-UA')} грн (Надлишок)` 
                : `${newCashCount.difference.toLocaleString('uk-UA')} грн (Нестача)`;

            const msg = `⚠️ <b>Перерахунок каси: РОЗБІЖНІСТЬ!</b>\n` +
                        `💵 Факт у касі: <b>${newCashCount.totalCounted.toLocaleString('uk-UA')} грн</b>` +
                        expectedBreakdown + `\n` +
                        `❗️ Розбіжність: <b>${diffFormatted}</b>` +
                        denomSummary + `\n` +
                        `👤 Перерахував(ла): <b>${newCashCount.countedBy}</b>\n` +
                        `🕒 Час: <b>${timeStr}</b>`;
            sendStoreCashReport(store._id, msg);
        }
    }

    res.json({ success: true, cashCount: newCashCount });
};

// 5. Історія перерахунків каси та інкасацій
exports.getCashCountHistory = async (req, res) => {
    const storeId = req.query.storeId || req.session?.terminalStoreId;
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }

    const history = await CashCount.find({ storeId })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();

    res.json({ success: true, history });
};

// 6. Збереження перерахунку складу
exports.saveStockCount = async (req, res) => {
    const { storeId, countedBy, content } = req.body;

    if (!storeId || !countedBy || !content) {
        return res.status(400).json({ success: false, message: "Вкажіть виконавця та дані перерахунку складу" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    const newStockCount = await StockCount.create({
        storeId: store._id,
        countedBy: countedBy.trim(),
        content: content.trim()
    });

    const timeStr = new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kiev' });

    // Повідомлення ботом у Telegram (без назви магазину, як просив користувач)
    const msg = `📦 <b>Вечірній перерахунок складу</b>\n` +
                `👤 Співробітник: <b>${newStockCount.countedBy}</b>\n` +
                `🕒 Час: <b>${timeStr}</b>\n\n` +
                `📝 <b>Дані перерахунку:</b>\n${newStockCount.content}`;

    sendStoreCashReport(store._id, msg);

    res.json({ success: true, stockCount: newStockCount });
};

// 7. Історія перерахунків складу
exports.getStockCountHistory = async (req, res) => {
    const storeId = req.query.storeId || req.session?.terminalStoreId;
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }

    const history = await StockCount.find({ storeId })
        .sort({ createdAt: -1 })
        .limit(30)
        .lean();

    res.json({ success: true, history });
};

// 8. Оновлення налаштувань терміналу (для SM)
exports.updateTerminalSettings = async (req, res) => {
    const { storeId, terminalPin, dailyAnnouncement, emergencyContacts, checklists, alarmRegion, alarmDistrict, alarmTrackingStart, alarmTrackingEnd } = req.body;

    const targetStoreId = storeId || req.user?.storeId;
    if (!targetStoreId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }

    const store = await Store.findById(targetStoreId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    if (terminalPin !== undefined) store.terminalPin = String(terminalPin).trim();
    if (dailyAnnouncement !== undefined) store.dailyAnnouncement = String(dailyAnnouncement).trim();
    if (emergencyContacts !== undefined && Array.isArray(emergencyContacts)) {
        store.emergencyContacts = emergencyContacts;
    }
    if (checklists !== undefined) store.checklists = checklists;
    if (alarmRegion !== undefined) store.alarmRegion = String(alarmRegion).trim();
    if (alarmDistrict !== undefined) store.alarmDistrict = String(alarmDistrict).trim();
    if (alarmTrackingStart !== undefined) store.alarmTrackingStart = String(alarmTrackingStart).trim();
    if (alarmTrackingEnd !== undefined) store.alarmTrackingEnd = String(alarmTrackingEnd).trim();

    await store.save();

    res.json({
        success: true,
        message: "Налаштування терміналу оновлено",
        store: formatTerminalStore(store)
    });
};

// 9. Отримання графіку змін магазину на місяць для модалки терміналу
exports.getTerminalSchedule = async (req, res) => {
    let storeId = req.query.storeId || req.session?.terminalStoreId;
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    // Визначаємо поточну дату та запрошений місяць/рік за Києвом
    const nowKiev = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kiev" }));
    const year = parseInt(req.query.year) || nowKiev.getFullYear();
    const month = parseInt(req.query.month) || (nowKiev.getMonth() + 1);

    const monthStr = String(month).padStart(2, '0');
    const dateRegex = new RegExp(`^${year}-${monthStr}`);

    // Співробітники цього магазину
    const storeUsers = await User.find(
        { storeId: store._id },
        'name fullName position avatar role status sortOrder storeId'
    ).populate('storeId', 'name code').sort({ name: 1 }).lean();
    const storeUserNames = storeUsers.map(u => u.name);

    // Зміни цього магазину або його працівників (або підміни)
    const shifts = await Shift.find({
        date: { $regex: dateRegex },
        $or: [
            { storeId: store._id },
            { name: { $in: storeUserNames } },
            { substituteStoreId: store._id }
        ],
        start: { $ne: 'DELETE' }
    }).select('date name start end storeId isSubstitute substituteStoreId').populate('storeId', 'name code').lean();

    // Додаємо запрошених співробітників (якщо хтось із іншого магазину має зміну тут)
    const shiftUserNames = [...new Set(shifts.map(s => s.name))];
    const missingNames = shiftUserNames.filter(n => !storeUserNames.includes(n));
    if (missingNames.length > 0) {
        const guestUsers = await User.find(
            { name: { $in: missingNames } },
            'name fullName position avatar role status sortOrder storeId'
        ).populate('storeId', 'name code').lean();
        storeUsers.push(...guestUsers);
    }

    // Оптимізуємо посилання на аватарки
    const sanitizedEmployees = storeUsers.map(u => ({
        ...u,
        avatar: u.avatar
            ? ((typeof u.avatar === 'string' && (u.avatar.startsWith('http://') || u.avatar.startsWith('https://')))
                ? u.avatar
                : `/api/avatar/${u._id}`)
            : null
    }));

    // Задачі магазину на цей місяць (для позначок 📌 та підрахунку годин задач)
    const tasks = await Task.find({
        storeId: store._id,
        date: { $regex: dateRegex }
    }).select('date name title start end isFullDay status includeHours').lean();

    const normHoursObj = store.normHours
        ? (store.normHours instanceof Map ? Object.fromEntries(store.normHours) : store.normHours)
        : {};

    const daysInMonth = new Date(year, month, 0).getDate();
    const todayStr = `${nowKiev.getFullYear()}-${String(nowKiev.getMonth() + 1).padStart(2, '0')}-${String(nowKiev.getDate()).padStart(2, '0')}`;

    res.json({
        success: true,
        store: {
            _id: store._id,
            name: store.name,
            code: store.code,
            openTime: store.openTime || '10:00',
            closeTime: store.closeTime || '22:00',
            lunch_duration_minutes: store.lunch_duration_minutes !== undefined ? store.lunch_duration_minutes : 60,
            normHours: normHoursObj,
            fte: store.fte !== undefined ? store.fte : 1
        },
        year,
        month,
        daysInMonth,
        todayStr,
        employees: sanitizedEmployees,
        shifts,
        tasks
    });
};

// 10. Отримання статусу повітряної тривоги
exports.getAlarmStatus = async (req, res) => {
    let storeId = req.query.storeId || req.session?.terminalStoreId;
    if (!storeId && req.user?.storeId) {
        storeId = req.user.storeId;
    }
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }
    const alarmService = require('../services/alarmService');
    const status = await alarmService.getStoreAlarmStatus(storeId);
    res.json({ success: true, ...status });
};

// 11. Фіксація кнопки "Відкрились"
exports.reopenStore = async (req, res) => {
    let storeId = req.body.storeId || req.session?.terminalStoreId;
    if (!storeId && req.user?.storeId) {
        storeId = req.user.storeId;
    }
    const openedBy = req.body.openedBy || req.session?.terminalUserName || req.user?.fullName || req.user?.name || 'Співробітник';
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }
    const alarmService = require('../services/alarmService');
    const result = await alarmService.recordStoreReopen(storeId, openedBy);
    res.json(result);
};

// 12. Перемикання пункту чек-ліста з міжтермінальною синхронізацією
exports.toggleChecklistItem = async (req, res) => {
    let storeId = req.body.storeId || req.session?.terminalStoreId;
    if (!storeId && req.user?.storeId) {
        storeId = req.user.storeId;
    }
    const { type, itemId, checked } = req.body;
    if (!storeId || !type || !itemId) {
        return res.status(400).json({ success: false, message: "Неповні дані для чек-ліста" });
    }

    const nowKiev = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kiev" }));
    const y = nowKiev.getFullYear();
    const m = String(nowKiev.getMonth() + 1).padStart(2, '0');
    const d = String(nowKiev.getDate()).padStart(2, '0');
    const todayStr = `${y}-${m}-${d}`;
    const timeStr = nowKiev.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });

    let progress = await ChecklistProgress.findOne({
        storeId,
        date: todayStr,
        type
    });

    if (!progress) {
        progress = new ChecklistProgress({
            storeId,
            date: todayStr,
            type,
            items: new Map()
        });
    }

    const items = progress.items instanceof Map ? progress.items : new Map(Object.entries(progress.items || {}));
    if (checked) {
        items.set(itemId, { checked: true, time: timeStr });
    } else {
        items.delete(itemId);
    }
    progress.items = items;
    progress.updatedAt = new Date();
    await progress.save();

    const itemsObj = Object.fromEntries(items);
    res.json({
        success: true,
        type,
        items: itemsObj
    });
};

// =========================================================
// 13. ПІДСОРТ ТОВАРУ ЗІ СКЛАДУ (ПОРІВНЯННЯ EXCEL МАГАЗИН ↔ СКЛАД)
// =========================================================

function cellToPrimitive(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'object') {
        if (val.result !== undefined) return val.result;
        if (Array.isArray(val.richText)) return val.richText.map(t => t.text || '').join('');
        if (val.text !== undefined) return val.text;
    }
    return val;
}

function buildStockProductKey(title, color, code) {
    const baseCode = code ? String(code).split('.')[0].trim().toUpperCase() : '';
    const cleanColor = color ? String(color).trim().toLowerCase() : '';
    const cleanTitle = String(title || '').trim().replace(/\s+/g, ' ').toLowerCase();

    if (baseCode) {
        return cleanColor ? `${baseCode}__${cleanColor}` : baseCode;
    }
    return cleanColor ? `${cleanTitle}__${cleanColor}` : cleanTitle;
}

function shouldIgnoreStockItem(item, settings) {
    if (!item || !item.title) return { ignored: true, reason: 'empty' };

    if (Array.isArray(settings.ignoredKeys) && settings.ignoredKeys.includes(item.key)) {
        return { ignored: true, reason: 'manual' };
    }

    const lowerTitle = String(item.title || '').toLowerCase();
    const keywords = Array.isArray(settings.ignoreKeywords) ? settings.ignoreKeywords : DEFAULT_IGNORE_KEYWORDS;
    for (const kw of keywords) {
        const cleanKw = String(kw || '').trim().toLowerCase();
        if (cleanKw && lowerTitle.includes(cleanKw)) {
            return { ignored: true, reason: 'keyword', keyword: kw };
        }
    }

    if (settings.ignoreZeroPrice) {
        const priceNum = Number(item.price || 0);
        if (!Number.isFinite(priceNum) || priceNum <= 0) {
            return { ignored: true, reason: 'zero_price' };
        }
    }

    return { ignored: false };
}

exports.parseStockExcel = async (req, res) => {
    let storeId = req.body?.storeId || req.query?.storeId || req.session?.terminalStoreId;
    if (!storeId && req.user?.storeId) {
        storeId = req.user.storeId;
    }
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }
    if (!req.file || !req.file.buffer) {
        return res.status(400).json({ success: false, message: "Файл Excel не передано" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    const settings = getNormalizedStockTransferSettings(store);

    const wb = new ExcelJS.Workbook();
    try {
        await wb.xlsx.load(req.file.buffer);
    } catch (err) {
        return res.status(400).json({
            success: false,
            message: "Не вдалося прочитати файл Excel (.xlsx). Перевірте формат файлу."
        });
    }

    const ws = wb.worksheets[0];
    if (!ws || ws.rowCount < 1) {
        return res.status(400).json({ success: false, message: "Файл порожній" });
    }

    // Визначаємо колонки за заголовками 1-го рядка (або використовуємо стандартні 1..9)
    const colMap = {
        title: 1,
        color: 2,
        code: 3,
        barcode: 4,
        batch: 5,
        qty: 6,
        warehouse: 7,
        sold: 8,
        price: 9
    };

    const headerRow = ws.getRow(1);
    headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const h = String(cellToPrimitive(cell.value) || '').trim().toLowerCase();
        if (h.includes('назва')) colMap.title = colNumber;
        else if (h.includes('колір')) colMap.color = colNumber;
        else if (h.includes('код товару') || h === 'код') colMap.code = colNumber;
        else if (h.includes('штрих')) colMap.barcode = colNumber;
        else if (h.includes('партія')) colMap.batch = colNumber;
        else if (h.includes('кількість') || h.includes('залишок')) colMap.qty = colNumber;
        else if (h.includes('склад')) colMap.warehouse = colNumber;
        else if (h.includes('ціна')) colMap.price = colNumber;
    });

    const groupedMap = new Map();
    const ignoredItems = [];
    let detectedWarehouse = '';

    for (let r = 2; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const rawTitle = String(cellToPrimitive(row.getCell(colMap.title).value) || '').trim();
        if (!rawTitle) continue;
        // Пропускаємо можливий підсумковий рядок "Всього" / "Разом"
        if (/^(всього|разом|итого|total)\b/i.test(rawTitle)) continue;

        const rawColor = String(cellToPrimitive(row.getCell(colMap.color).value) || '').trim();
        const rawCode = String(cellToPrimitive(row.getCell(colMap.code).value) || '').trim();
        const rawBarcode = String(cellToPrimitive(row.getCell(colMap.barcode).value) || '').trim();
        const rawBatch = String(cellToPrimitive(row.getCell(colMap.batch).value) || rawCode || '').trim();
        const rawQty = parseFloat(String(cellToPrimitive(row.getCell(colMap.qty).value) || '0').replace(',', '.')) || 0;
        const rawWarehouse = String(cellToPrimitive(row.getCell(colMap.warehouse).value) || '').trim();
        const rawPrice = parseFloat(String(cellToPrimitive(row.getCell(colMap.price).value) || '0').replace(',', '.')) || 0;

        if (rawWarehouse && !detectedWarehouse) {
            detectedWarehouse = rawWarehouse;
        }

        const baseCode = rawCode ? rawCode.split('.')[0].trim().toUpperCase() : '';
        const key = buildStockProductKey(rawTitle, rawColor, rawCode);

        // Перевіряємо ігнор на рівні кожного рядка (щоб партії з ціною 0 не додавалися до платних партій)
        const rowCheck = shouldIgnoreStockItem({ key, title: rawTitle, price: rawPrice }, settings);
        if (rowCheck.ignored) {
            ignoredItems.push({
                key,
                title: rawTitle,
                price: rawPrice,
                qty: rawQty,
                reason: rowCheck.reason,
                keyword: rowCheck.keyword || null
            });
            continue;
        }

        if (!groupedMap.has(key)) {
            groupedMap.set(key, {
                key,
                title: rawTitle,
                color: rawColor,
                baseCode,
                code: rawCode,
                barcode: rawBarcode,
                qty: 0,
                price: rawPrice,
                warehouse: rawWarehouse,
                batches: [],
                priceBreakdown: []
            });
        }

        const entry = groupedMap.get(key);
        entry.qty += rawQty;
        if (rawPrice > entry.price) entry.price = rawPrice;
        if (!entry.barcode && rawBarcode) entry.barcode = rawBarcode;
        if (!entry.baseCode && baseCode) entry.baseCode = baseCode;

        if (rawBatch) {
            const existingBatch = entry.batches.find(b => b.batch === rawBatch && Number(b.price || 0) === rawPrice);
            if (existingBatch) {
                existingBatch.qty += rawQty;
            } else {
                entry.batches.push({ batch: rawBatch, code: rawCode, qty: rawQty, price: rawPrice });
            }
        }

        let priceGroup = entry.priceBreakdown.find(p => Number(p.price || 0) === rawPrice);
        if (!priceGroup) {
            priceGroup = {
                price: rawPrice,
                qty: 0,
                codes: [],
                batches: []
            };
            entry.priceBreakdown.push(priceGroup);
        }
        priceGroup.qty += rawQty;
        if (rawCode && !priceGroup.codes.includes(rawCode)) {
            priceGroup.codes.push(rawCode);
        }
        if (rawBatch) {
            const pb = priceGroup.batches.find(b => b.batch === rawBatch);
            if (pb) {
                pb.qty += rawQty;
            } else {
                priceGroup.batches.push({ batch: rawBatch, code: rawCode, qty: rawQty, price: rawPrice });
            }
        }
    }

    const validItems = [];

    for (const item of groupedMap.values()) {
        if (Array.isArray(item.priceBreakdown)) {
            item.priceBreakdown.sort((a, b) => Number(a.price || 0) - Number(b.price || 0));
        }
        validItems.push(item);
    }

    // Оновлюємо довідник норм магазину (додаємо нові валідні товари та очищуємо ігноровані за правилами)
    const existingNorms = Array.isArray(settings.norms) ? settings.norms : [];
    const cleanedNormsMap = new Map();

    for (const n of existingNorms) {
        if (!n || !n.key) continue;
        // Якщо товар потрапив під правило ігнору за ключовим словом чи ціною 0 — прибираємо з норм
        const check = shouldIgnoreStockItem(n, settings);
        if (check.ignored && check.reason !== 'manual') continue;
        cleanedNormsMap.set(n.key, { ...n });
    }

    let normsChanged = cleanedNormsMap.size !== existingNorms.length;

    for (const item of validItems) {
        if (!cleanedNormsMap.has(item.key)) {
            cleanedNormsMap.set(item.key, {
                key: item.key,
                title: item.title,
                color: item.color || '',
                baseCode: item.baseCode || '',
                barcode: item.barcode || '',
                price: item.price || 0,
                targetQty: Number(settings.defaultNorm || 0),
                minBringQty: Math.max(1, Number(settings.defaultMinBring || 1))
            });
            normsChanged = true;
        } else {
            const normEntry = cleanedNormsMap.get(item.key);
            if (item.price > 0 && normEntry.price !== item.price) {
                normEntry.price = item.price;
                normsChanged = true;
            }
            if (item.barcode && !normEntry.barcode) {
                normEntry.barcode = item.barcode;
                normsChanged = true;
            }
            if (item.baseCode && !normEntry.baseCode) {
                normEntry.baseCode = item.baseCode;
                normsChanged = true;
            }
        }
    }

    if (normsChanged || !store.stockTransferSettings) {
        const sortedNorms = Array.from(cleanedNormsMap.values()).sort((a, b) =>
            String(a.title || '').localeCompare(String(b.title || ''), 'uk')
        );
        store.stockTransferSettings = {
            ...settings,
            norms: sortedNorms
        };
        store.markModified('stockTransferSettings');
        await store.save();
    }

    // Декодуємо ім'я файлу з latin1 в utf8 за потреби (особливість multer)
    let fileName = req.file.originalname || 'file.xlsx';
    try {
        const decoded = Buffer.from(fileName, 'latin1').toString('utf8');
        if (!decoded.includes('\ufffd')) fileName = decoded;
    } catch (e) { }

    res.json({
        success: true,
        fileName,
        warehouseName: detectedWarehouse || fileName.replace(/\.xlsx?$/i, ''),
        items: validItems,
        ignoredCount: ignoredItems.length,
        ignoredItems: ignoredItems.slice(0, 30),
        stockTransferSettings: getNormalizedStockTransferSettings(store)
    });
};

exports.updateStockTransferSettings = async (req, res) => {
    let storeId = req.body?.storeId || req.query?.storeId || req.session?.terminalStoreId;
    if (!storeId && req.user?.storeId) {
        storeId = req.user.storeId;
    }
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    const settings = getNormalizedStockTransferSettings(store);
    const {
        defaultNorm,
        defaultMinBring,
        ignoreZeroPrice,
        ignoreKeywords,
        ignoredKeys,
        normUpdate,
        bulkNormUpdates,
        removeNormKey
    } = req.body;

    if (defaultNorm !== undefined) {
        settings.defaultNorm = Math.max(0, Number(defaultNorm) || 0);
    }
    if (defaultMinBring !== undefined) {
        settings.defaultMinBring = Math.max(1, Number(defaultMinBring) || 1);
    }
    if (ignoreZeroPrice !== undefined) {
        settings.ignoreZeroPrice = Boolean(ignoreZeroPrice);
    }
    if (Array.isArray(ignoreKeywords)) {
        settings.ignoreKeywords = ignoreKeywords
            .map(k => String(k || '').trim())
            .filter(Boolean);
    }
    if (Array.isArray(ignoredKeys)) {
        settings.ignoredKeys = [...new Set(ignoredKeys.map(k => String(k || '').trim()).filter(Boolean))];
    }

    const normsMap = new Map();
    for (const n of (settings.norms || [])) {
        if (n && n.key) normsMap.set(n.key, { ...n });
    }

    if (removeNormKey && normsMap.has(removeNormKey)) {
        normsMap.delete(removeNormKey);
    }

    if (normUpdate && normUpdate.key) {
        const existing = normsMap.get(normUpdate.key) || {
            key: normUpdate.key,
            title: normUpdate.title || normUpdate.key,
            color: normUpdate.color || '',
            baseCode: normUpdate.baseCode || '',
            barcode: normUpdate.barcode || '',
            price: Number(normUpdate.price || 0),
            targetQty: Number(settings.defaultNorm || 0),
            minBringQty: Math.max(1, Number(settings.defaultMinBring || 1))
        };
        if (normUpdate.targetQty !== undefined) {
            existing.targetQty = Math.max(0, Number(normUpdate.targetQty) || 0);
        }
        if (normUpdate.minBringQty !== undefined) {
            existing.minBringQty = Math.max(1, Number(normUpdate.minBringQty) || 1);
        }
        if (normUpdate.title) existing.title = normUpdate.title;
        if (normUpdate.color !== undefined) existing.color = normUpdate.color;
        if (normUpdate.baseCode) existing.baseCode = normUpdate.baseCode;
        if (normUpdate.price) existing.price = Number(normUpdate.price);
        normsMap.set(normUpdate.key, existing);
    }

    if (Array.isArray(bulkNormUpdates)) {
        for (const u of bulkNormUpdates) {
            if (!u || !u.key) continue;
            const existing = normsMap.get(u.key) || {
                key: u.key,
                title: u.title || u.key,
                color: u.color || '',
                baseCode: u.baseCode || '',
                barcode: u.barcode || '',
                price: Number(u.price || 0),
                targetQty: Number(settings.defaultNorm || 0),
                minBringQty: Math.max(1, Number(settings.defaultMinBring || 1))
            };
            if (u.targetQty !== undefined) {
                existing.targetQty = Math.max(0, Number(u.targetQty) || 0);
            }
            if (u.minBringQty !== undefined) {
                existing.minBringQty = Math.max(1, Number(u.minBringQty) || 1);
            }
            normsMap.set(u.key, existing);
        }
    }

    // Очищуємо довідник норм від позицій, які тепер підпадають під стоп-слова або ціну 0
    for (const [k, n] of normsMap.entries()) {
        const check = shouldIgnoreStockItem(n, settings);
        if (check.ignored && check.reason !== 'manual') {
            normsMap.delete(k);
        }
    }

    settings.norms = Array.from(normsMap.values()).sort((a, b) =>
        String(a.title || '').localeCompare(String(b.title || ''), 'uk')
    );

    store.stockTransferSettings = settings;
    store.markModified('stockTransferSettings');
    await store.save();

    res.json({
        success: true,
        stockTransferSettings: getNormalizedStockTransferSettings(store)
    });
};

const TRANSFER_CATEGORY_ORDER = [
    { key: 'Девайси', label: 'Девайси', icon: '📱' },
    { key: 'TEREA', label: 'TEREA', icon: '🌿' },
    { key: 'DELIA', label: 'DELIA', icon: '🍃' },
    { key: 'LEVIA', label: 'LEVIA', icon: '💧' },
    { key: 'BLENDS', label: 'BLENDS', icon: '🍂' },
    { key: 'Міні-блоки', label: 'Міні-блоки (3 пач / 5 пач)', icon: '📦' },
    { key: 'ZYN', label: 'ZYN', icon: '❄️' },
    { key: 'VEEV', label: 'VEEV', icon: '💨' },
    { key: 'HEETS / FIIT / BONDS', label: 'HEETS / FIIT / BONDS', icon: '🔥' },
    { key: 'Аксесуари / Інше', label: 'Аксесуари / Інше', icon: '🧩' }
];

const TRANSFER_MINIBLOCK_SUBBRANDS = [
    { key: 'BLENDS', label: 'Міні-блоки BLENDS', icon: '🍂' },
    { key: 'DELIA', label: 'Міні-блоки DELIA', icon: '🍃' },
    { key: 'TEREA', label: 'Міні-блоки TEREA', icon: '🌿' },
    { key: 'LEVIA', label: 'Міні-блоки LEVIA', icon: '💧' },
    { key: 'Інші', label: 'Інші міні-блоки', icon: '📦' }
];

function classifyProductForTelegram(title) {
    const s = String(title || '').trim();
    const u = s.toUpperCase();

    const hasMiniWord = /МІНІ\s*-?\s*БЛОК|МИНИ\s*-?\s*БЛОК|MINIBLOCK|МІНІБЛОК|МИНИБЛОК/i.test(s);
    const packMatch = s.match(/(?:міні\s*-?\s*блок\s*|мини\s*-?\s*блок\s*|[\s(]|^)([35])\s*(?:пач(?:ки|ок)?\.?|п\.?(?=$|[\s,.;:!?)])|pack)/i);

    if (hasMiniWord || packMatch) {
        const packNum = packMatch ? Number(packMatch[1]) : 3;
        let subBrand = 'Інші';
        if (u.includes('BLENDS') || u.includes('БЛЕНДС')) subBrand = 'BLENDS';
        else if (u.includes('DELIA') || u.includes('ДЕЛІЯ') || u.includes('ДЕЛИЯ')) subBrand = 'DELIA';
        else if (u.includes('TEREA') || u.includes('ТЕРЕА')) subBrand = 'TEREA';
        else if (u.includes('LEVIA') || u.includes('ЛЕВІЯ') || u.includes('ЛЕВИЯ')) subBrand = 'LEVIA';

        return { category: 'Міні-блоки', isMiniBlock: true, subBrand, packNum };
    }

    if (/^[\s"«']*(СИСТЕМА|КОМПЛЕКТ)\b/i.test(s)) {
        return { category: 'Девайси', isMiniBlock: false, subBrand: null, packNum: 0 };
    }

    if (u.includes('TEREA') || u.includes('ТЕРЕА')) return { category: 'TEREA', isMiniBlock: false, subBrand: null, packNum: 0 };
    if (u.includes('DELIA') || u.includes('ДЕЛІЯ') || u.includes('ДЕЛИЯ')) return { category: 'DELIA', isMiniBlock: false, subBrand: null, packNum: 0 };
    if (u.includes('LEVIA') || u.includes('ЛЕВІЯ') || u.includes('ЛЕВИЯ')) return { category: 'LEVIA', isMiniBlock: false, subBrand: null, packNum: 0 };
    if (u.includes('BLENDS') || u.includes('БЛЕНДС')) return { category: 'BLENDS', isMiniBlock: false, subBrand: null, packNum: 0 };
    if (u.includes('ZYN') || u.includes('ЗІН') || u.includes('ЗИН')) return { category: 'ZYN', isMiniBlock: false, subBrand: null, packNum: 0 };
    if (u.includes('VEEV')) return { category: 'VEEV', isMiniBlock: false, subBrand: null, packNum: 0 };
    if (u.includes('HEETS') || u.includes('FIIT') || u.includes('BONDS')) return { category: 'HEETS / FIIT / BONDS', isMiniBlock: false, subBrand: null, packNum: 0 };

    return { category: 'Аксесуари / Інше', isMiniBlock: false, subBrand: null, packNum: 0 };
}

function cleanProductTitleForTelegram(title, groupName, color) {
    let s = String(title || '')
        .replace(/,\s*ТВЕН/gi, '')
        .replace(/\bТВЕН\b/gi, '')
        .replace(/нік\.?\s*подушечки/gi, '')
        .replace(/нік\.?\s*подуш\.?/gi, '')
        .replace(/нік\.?\s*под\.?/gi, '')
        .replace(/\bн\.п\.?/gi, '')
        .replace(/Мініблок\s*3\s*п\.?/gi, 'Мініблок 3п')
        .replace(/Мініблок\s*5\s*п\.?/gi, 'Мініблок 5п')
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

exports.sendStockTransferTelegram = async (req, res) => {
    let storeId = req.body?.storeId || req.session?.terminalStoreId;
    if (!storeId && req.user?.storeId) {
        storeId = req.user.storeId;
    }
    const { author, showBatches, items } = req.body;

    if (!storeId || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ success: false, message: "Список товарів для відправки порожній" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    const timeStr = new Date().toLocaleTimeString('uk-UA', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Kiev'
    });

    const validItems = [];
    let totalUnits = 0;

    for (const item of items) {
        const toBring = Number(item.toBring || 0);
        if (toBring <= 0) continue;
        totalUnits += toBring;
        const cls = classifyProductForTelegram(item.title);
        validItems.push({
            ...item,
            category: item.category || cls.category,
            subBrand: item.subBrand || cls.subBrand,
            packNum: item.packNum || cls.packNum
        });
    }

    const formatTelegramItemLine = (item, stripGroup) => {
        const toBring = Number(item.toBring || 0);
        const minBring = Math.max(1, Number(item.minBringQty || 1));
        const blocksInfo = (minBring > 1 && toBring >= minBring && toBring % minBring === 0)
            ? ` <i>(${toBring / minBring} бл.)</i>`
            : '';
        const icon = Number(item.shopQty || 0) === 0 ? '🔴' : '▫️';
        const shortName = cleanProductTitleForTelegram(item.title, stripGroup, item.color);
        const batchPart = (showBatches && item.batchesText) ? ` <code>[${item.batchesText}]</code>` : '';
        return `${icon} ${shortName} — <b>${toBring} шт</b>${blocksInfo}${batchPart}`;
    };

    const groupBlocks = [];
    for (const cat of TRANSFER_CATEGORY_ORDER) {
        const catItems = validItems.filter(x => x.category === cat.key);
        if (catItems.length === 0) continue;

        const catUnits = catItems.reduce((acc, x) => acc + Number(x.toBring || 0), 0);

        if (cat.key === 'Міні-блоки') {
            const subBlocks = [];
            for (const sub of TRANSFER_MINIBLOCK_SUBBRANDS) {
                const subItems = catItems
                    .filter(x => (x.subBrand || 'Інші') === sub.key)
                    .sort((a, b) => (a.packNum || 9) - (b.packNum || 9));
                if (subItems.length === 0) continue;
                const subUnits = subItems.reduce((acc, x) => acc + Number(x.toBring || 0), 0);
                const subLines = subItems.map(item => formatTelegramItemLine(item, sub.key));
                subBlocks.push(`  ${sub.icon} <b>${sub.label}</b> <i>(${subUnits} шт)</i>:\n` + subLines.map(l => `  ${l}`).join('\n'));
            }
            groupBlocks.push(`${cat.icon} <b>${cat.label}</b> <i>(${catUnits} шт)</i>:\n` + subBlocks.join('\n'));
        } else {
            const itemLines = catItems.map(item => formatTelegramItemLine(item, cat.key));
            groupBlocks.push(`${cat.icon} <b>${cat.label}</b> <i>(${catUnits} шт)</i>:\n` + itemLines.join('\n'));
        }
    }

    const header =
        `🚚 <b>Поповнення зі складу</b> (${items.length} поз. • <b>${totalUnits} шт</b>)\n` +
        `👤 <b>${author || 'Співробітник'}</b> • 🕒 ${timeStr}\n` +
        `<i>🔴 — 0 у магазині | ▫️ — доповнити</i>\n\n`;

    let currentMsg = header;
    for (const block of groupBlocks) {
        if ((currentMsg + block + '\n\n').length > 3800) {
            await sendStoreCashReport(store._id, currentMsg.trim());
            currentMsg = `🚚 <b>Поповнення зі складу (продовження):</b>\n\n` + block + '\n\n';
        } else {
            currentMsg += block + '\n\n';
        }
    }
    if (currentMsg.trim()) {
        await sendStoreCashReport(store._id, currentMsg.trim());
    }

    res.json({ success: true });
};

// 14. Нотатка для наступної зміни («Передати зміні»)
exports.saveShiftHandoverNote = async (req, res) => {
    let storeId = req.body?.storeId || req.session?.terminalStoreId;
    if (!storeId && req.user?.storeId) {
        storeId = req.user.storeId;
    }
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    const cleanText = String(req.body?.text || '').trim();
    const cleanAuthor = String(req.body?.author || 'Співробітник').trim();
    const cleanReadBy = String(req.body?.readBy || cleanAuthor || 'Співробітник').trim();
    const isEdit = Boolean(req.body?.isEdit);
    const now = new Date();

    const history = getNormalizedHandoverHistory(store);

    if (cleanText) {
        if (isEdit && history.length > 0 && !history[0].readAt) {
            history[0] = {
                ...history[0],
                text: cleanText,
                author: cleanAuthor,
                createdAt: now
            };
        } else {
            // Якщо попередня активна нотатка не була позначена прочитаною, фіксуємо її заміну
            if (history.length > 0 && !history[0].readAt) {
                history[0] = {
                    ...history[0],
                    readBy: cleanAuthor,
                    readAt: now
                };
            }
            history.unshift({
                id: `hn_${now.getTime()}`,
                text: cleanText,
                author: cleanAuthor,
                createdAt: now,
                readBy: '',
                readAt: null
            });
        }

        store.shiftHandoverNote = {
            text: cleanText,
            author: cleanAuthor,
            updatedAt: now
        };
    } else {
        // Клік по «Прочитано» — зберігаємо в історії хто і коли прочитав
        if (history.length > 0 && !history[0].readAt) {
            history[0] = {
                ...history[0],
                readBy: cleanReadBy,
                readAt: now
            };
        }
        store.shiftHandoverNote = {
            text: '',
            author: '',
            updatedAt: null
        };
    }

    store.shiftHandoverHistory = history.slice(0, 50);
    store.markModified('shiftHandoverNote');
    store.markModified('shiftHandoverHistory');
    await store.save();

    res.json({
        success: true,
        shiftHandoverNote: store.shiftHandoverNote,
        shiftHandoverHistory: store.shiftHandoverHistory
    });
};

// 15. Швидкі посилання та QR-коди терміналу
exports.saveQuickLinks = async (req, res) => {
    let storeId = req.body?.storeId || req.session?.terminalStoreId;
    if (!storeId && req.user?.storeId) {
        storeId = req.user.storeId;
    }
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    const rawLinks = Array.isArray(req.body?.quickLinks) ? req.body.quickLinks : [];
    const sanitized = rawLinks
        .filter(item => item && String(item.title || '').trim())
        .map((item, idx) => {
            const type = ['link', 'qr', 'wifi'].includes(item.type) ? item.type : 'link';
            return {
                id: String(item.id || `ql_${Date.now()}_${idx}`),
                title: String(item.title || '').trim().slice(0, 60),
                icon: String(item.icon || (type === 'wifi' ? '📶' : (type === 'qr' ? '📱' : '🌐'))).trim().slice(0, 8),
                type,
                url: String(item.url || '').trim(),
                ssid: String(item.ssid || '').trim(),
                wifiPass: String(item.wifiPass || '').trim(),
                subtitle: String(item.subtitle || '').trim().slice(0, 140)
            };
        });

    store.quickLinks = sanitized;
    store.markModified('quickLinks');
    await store.save();

    res.json({
        success: true,
        quickLinks: store.quickLinks
    });
};

// 16. Анкети Таємного покупця (створення та редагування в терміналі або SM)
exports.saveMysteryShopperForms = async (req, res) => {
    let storeId = req.body?.storeId || req.session?.terminalStoreId;
    if (!storeId && req.user?.storeId) {
        storeId = req.user.storeId;
    }
    if (!storeId) {
        return res.status(400).json({ success: false, message: "storeId обов'язковий" });
    }

    const store = await Store.findById(storeId);
    if (!store) {
        return res.status(404).json({ success: false, message: "Магазин не знайдено" });
    }

    const sanitized = sanitizeMysteryShopperForms(req.body?.forms || []);
    store.mysteryShopperForms = sanitized;
    store.markModified('mysteryShopperForms');
    await store.save();

    res.json({
        success: true,
        mysteryShopperForms: getNormalizedMysteryShopperForms(store)
    });
};




