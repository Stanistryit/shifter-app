const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

// 0. Схема Магазину
const storeSchema = new mongoose.Schema({
    name: { type: String, required: true },
    type: { type: String, enum: ['expansion', 'top', 'kiev', 'standard'], default: 'standard' },
    code: { type: String, unique: true, required: true },

    // Графік роботи магазину (для таймлайну)
    openTime: { type: String, default: '10:00' },
    closeTime: { type: String, default: '22:00' },
    lunch_duration_minutes: { type: Number, default: 0 },
    normHours: { type: Map, of: Number, default: {} },
    fte: { type: Number, default: 1 },
    requireSseApproval: { type: Boolean, default: true },
    googleSheetsUrl: { type: String, default: '' },
    googleSheetsTab: { type: String, default: '' },
    lastScheduleSnapshot: {
        timestamp: { type: Date, default: null },
        month: { type: String, default: '' },
        shifts: { type: [Object], default: [] }
    },

    terminalPin: { type: String, default: '1234' },
    emergencyContacts: { type: [Object], default: [] },
    quickLinks: { type: [Object], default: [] },
    dailyAnnouncement: { type: String, default: '' },
    shiftHandoverNote: {
        text: { type: String, default: '' },
        author: { type: String, default: '' },
        updatedAt: { type: Date, default: null }
    },
    shiftHandoverHistory: { type: [Object], default: [] },
    mysteryShopperForms: { type: [Object], default: [] },
    checklists: {
        morning: {
            type: [String],
            default: [
                'Відкрити зміну РРО / роздрукувати X-звіт',
                'Перевірити зв\'язок банківського терміналу',
                'Перерахувати та закласти розмінну монету',
                'Перевірити чистоту вітрин та порядок у залі'
            ]
        },
        evening: {
            type: [String],
            default: [
                'Вечірній перерахунок каси (вкладка Каса)',
                'Підготувати та зібрати інкасацію',
                'Заповнити вечірній перерахунок складу',
                'Зняти фіскальний Z-звіт на РРО',
                'Сховати виручку в сейф та зачинити',
                'Вимкнути світло, вивіску та закрити ролети'
            ]
        }
    },
    alarmRegion: { type: String, default: 'м. Київ' },
    alarmDistrict: { type: String, default: '' },
    alarmTrackingStart: { type: String, default: '10:00' },
    alarmTrackingEnd: { type: String, default: '22:00' },
    lastAlarmSummaryDate: { type: String, default: null },

    stockTransferSettings: {
        defaultNorm: { type: Number, default: 0 },
        defaultMinBring: { type: Number, default: 1 },
        ignoreZeroPrice: { type: Boolean, default: true },
        ignoreKeywords: {
            type: [String],
            default: ['[MM]', '[ММ]', 'Апгрейд', 'Агрейд', 'Upgrade', 'Послуга', 'Сервіс']
        },
        ignoredKeys: { type: [String], default: [] },
        norms: {
            type: [Object],
            default: []
        }
    },

    telegram: {
        chatId: { type: Number, default: null },
        newsTopicId: { type: Number, default: null },
        requestsTopicId: { type: Number, default: null },
        eveningTopicId: { type: Number, default: null },
        cashTopicId: { type: Number, default: null },
        alarmTopicId: { type: Number, default: null },
        reportTime: { type: String, default: "20:00" },
        reportTemplate: {
            header: { type: String, default: '🌙 <b>План на завтра ({date}):</b>' },
            footer: { type: String, default: 'Good luck! 🚀' },
            blocks: {
                type: [Object],
                default: [
                    { id: 'working', enabled: true, title: '👷‍♂️ <b>На зміні:</b>' },
                    { id: 'vacation', enabled: true, title: '🌴 <b>Відпустка:</b>' },
                    { id: 'donor', enabled: true, title: '🩸 <b>Донорство:</b>' },
                    { id: 'tasks', enabled: true, title: '📌 <b>Задачі:</b>' },
                    { id: 'off', enabled: true, title: '😴 <b>Вихідні:</b>' }
                ]
            }
        }
    },
    createdAt: { type: Date, default: Date.now }
});

// 1. Схема Користувача
const userSchema = new mongoose.Schema({
    username: { type: String, unique: true, required: true },
    password: { type: String, required: true },

    fullName: { type: String, default: '' },
    email: { type: String, default: '' },
    phone: { type: String, default: '' },
    birthDate: { type: String, default: '' }, // Формат 'YYYY-MM-DD'
    lastBirthdayGreetingYear: { type: Number, default: 0 },

    name: { type: String, required: true },
    avatar: { type: String, default: null },
    telegramChatId: { type: Number, default: null },

    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null },
    role: { type: String, enum: ['admin', 'SM', 'SSE', 'SE', 'RRP', 'Guest'], default: 'Guest' },
    position: { type: String, enum: ['SM', 'SSE', 'SE', 'RRP', 'None'], default: 'None' },
    grade: { type: Number, default: 0 },
    status: { type: String, enum: ['pending', 'active', 'blocked'], default: 'active' },

    // Порядок сортування (чим менше число, тим вище у списку)
    sortOrder: { type: Number, default: 999 },

    // Тимчасові співробітники
    isTemp: { type: Boolean, default: false },
    inviteCode: { type: String, default: '' },

    reminderTime: { type: String, default: 'none' },
    tSalesCookie: { type: String, default: null },

    // Для відновлення пароля через Telegram
    resetPasswordToken: { type: String, default: null },
    resetPasswordExpires: { type: Date, default: null },

    // Для Web Push Сповіщень
    pushSubscriptions: { type: [Object], default: [] },
    notificationPreference: { type: String, enum: ['telegram', 'push', 'both'], default: 'telegram' },

    // Для експорту розкладу
    calendarToken: { type: String, default: () => require('crypto').randomBytes(16).toString('hex'), unique: true, sparse: true },

    // Для гейміфікації (Бейджі)
    customBadges: [{
        emoji: String,
        name: String,
        description: { type: String, default: '' },
        issuedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        issuedAt: { type: Date, default: Date.now }
    }],
    notifiedBadges: { type: [String], default: [] }
});

userSchema.methods.comparePassword = async function (candidatePassword) {
    return await bcrypt.compare(candidatePassword, this.password);
};

// 2. Схема Зміни
const shiftSchema = new mongoose.Schema({
    date: { type: String, required: true },
    name: { type: String, required: true },
    start: { type: String, required: true },
    end: { type: String, required: true },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null },

    // Підміна
    isSubstitute: { type: Boolean, default: false },
    substituteStoreId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null }
});

// 3. Схема Задачі
const taskSchema = new mongoose.Schema({
    title: { type: String, required: true },
    date: { type: String, required: true },
    name: { type: String, required: true },
    description: { type: String, default: '' },
    isFullDay: { type: Boolean, default: false },
    start: { type: String, default: '' },
    end: { type: String, default: '' },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null },
    status: { type: String, enum: ['pending', 'completed'], default: 'pending' },
    includeHours: { type: Boolean, default: false },
    requireCompletion: { type: Boolean, default: true },

    // Нові поля для ToDo List
    type: { type: String, enum: ['timeline', 'todo'], default: 'timeline' },
    deadline: { type: String, default: '' }, // формат наприклад 'YYYY-MM-DD HH:mm'
    reminders: { type: [String], default: [] }, // '1h', '3h', '1d', '1w'
    notifiedReminders: { type: [String], default: [] },
    deadlineNotified: { type: Boolean, default: false },
    postponedDeadline: { type: String, default: '' },
    recurrence: { type: String, enum: ['none', 'weekly', 'monthly', 'yearly'], default: 'none' },
    recurrenceParentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Task', default: null },
    subtasks: [{
        title: { type: String, required: true },
        completed: { type: Boolean, default: false }
    }],
    attachments: [{
        name: { type: String, required: true },
        mimeType: { type: String, default: 'application/octet-stream' },
        size: { type: Number, default: 0 },
        data: { type: String, select: false }
    }]
});

// 4. Схема Новин
const newsPostSchema = new mongoose.Schema({
    messageId: { type: Number, required: true },
    chatId: { type: Number, required: true },
    text: { type: String },
    type: { type: String, default: 'text' },
    readBy: { type: [String], default: [] },
    createdAt: { type: Date, default: Date.now }
});

// 5. Схема Запитів
const requestSchema = new mongoose.Schema({
    type: { type: String, required: true },
    data: { type: Object, required: true },
    createdBy: { type: String, required: true },
    createdAt: { type: Date, default: Date.now }
});

// 6. Схема Нотаток
const noteSchema = new mongoose.Schema({
    date: { type: String, required: true },
    text: { type: String, required: true },
    author: { type: String, required: true },
    type: { type: String, enum: ['private', 'public'], default: 'private' },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null }
});

// 8. Схема Ревізій (Аудиту)
const auditLogSchema = new mongoose.Schema({
    timestamp: { type: Date, default: Date.now },
    performer: { type: String, required: true },
    action: { type: String, required: true },
    details: { type: String }
});


// 11. Схема Налаштувань Місяця 
const monthSettingsSchema = new mongoose.Schema({
    month: { type: String, required: true },
    normHours: { type: Number, required: true },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null }
});

// 12. Схема Відкладених Сповіщень
const pendingNotificationSchema = new mongoose.Schema({
    chatId: { type: Number, required: true },
    text: { type: String, required: true },
    createdAt: { type: Date, default: Date.now }
});


// 🔥 Індекси для швидкодії
storeSchema.index({ 'telegram.chatId': 1 }); // Швидкий пошук магазину по чату
storeSchema.index({ 'telegram.reportTime': 1 }); // Для крон-задачі вечірніх звітів

userSchema.index({ storeId: 1, role: 1 }); // Списки юзерів в межах магазину
userSchema.index({ name: 1 }); // Часто шукаємо юзера по імені для призначення задач
userSchema.index({ telegramChatId: 1 }); // Швидка ідентифікація при запитах з бота

shiftSchema.index({ storeId: 1, date: 1 }); // Вивантаження графіка магазину на місяць/день
shiftSchema.index({ date: 1, name: 1 }); // Допомагає при перевірці дублів змін

taskSchema.index({ storeId: 1, date: 1 }); // Вивантаження задач для конкретного дня
taskSchema.index({ date: 1, name: 1 }); // Задачі для конкретного працівника на день


const Store = mongoose.models.Store || mongoose.model('Store', storeSchema);
const User = mongoose.models.User || mongoose.model('User', userSchema);
const Shift = mongoose.models.Shift || mongoose.model('Shift', shiftSchema);
const Task = mongoose.models.Task || mongoose.model('Task', taskSchema);
const NewsPost = mongoose.models.NewsPost || mongoose.model('NewsPost', newsPostSchema);
const Request = mongoose.models.Request || mongoose.model('Request', requestSchema);
const Note = mongoose.models.Note || mongoose.model('Note', noteSchema);
const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
const MonthSettings = mongoose.models.MonthSettings || mongoose.model('MonthSettings', monthSettingsSchema);
const PendingNotification = mongoose.models.PendingNotification || mongoose.model('PendingNotification', pendingNotificationSchema);

// 15. Схема In-App Сповіщень
const notificationSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    type: { type: String, default: 'info' }, // 'info', 'warning', 'success', 'error'
    isRead: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now }
});
notificationSchema.index({ userId: 1, isRead: 1 });
const Notification = mongoose.models.Notification || mongoose.model('Notification', notificationSchema);

// 16. Схема Перерахунку Каси та Інкасації
const cashCountSchema = new mongoose.Schema({
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    type: { type: String, enum: ['cash', 'encashment'], default: 'cash' },
    countedBy: { type: String, required: true },
    denominations: { type: Map, of: Number, default: {} },
    totalCounted: { type: Number, required: true },
    expectedAmounts: { type: [Object], default: [] },
    totalExpected: { type: Number, default: 0 },
    difference: { type: Number, default: 0 },
    note: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now }
});
cashCountSchema.index({ storeId: 1, createdAt: -1 });
const CashCount = mongoose.models.CashCount || mongoose.model('CashCount', cashCountSchema);

// 17. Схема Вечірнього Перерахунку Складу
const stockCountSchema = new mongoose.Schema({
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    countedBy: { type: String, required: true },
    content: { type: String, required: true },
    createdAt: { type: Date, default: Date.now }
});
stockCountSchema.index({ storeId: 1, createdAt: -1 });
const StockCount = mongoose.models.StockCount || mongoose.model('StockCount', stockCountSchema);

// 18. Схема Подій Повітряної Тривоги
const alarmEventSchema = new mongoose.Schema({
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    date: { type: String, required: true }, // 'YYYY-MM-DD' (Kyiv date)
    region: { type: String, default: 'м. Київ' },
    district: { type: String, default: '' },
    alertLevel: { type: String, default: null }, // 'yellow', 'red', null

    startedAt: { type: Date, required: true },
    effectiveStartedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    effectiveEndedAt: { type: Date, default: null },
    reopenedAt: { type: Date, default: null },

    alertDurationMinutes: { type: Number, default: 0 },
    reopenDurationMinutes: { type: Number, default: 0 },
    betweenAlarmsMinutes: { type: Number, default: 0 },
    totalDowntimeMinutes: { type: Number, default: 0 },

    status: {
        type: String,
        enum: ['active', 'ended_waiting_reopen', 'reopened', 'closed_at_end_of_day'],
        default: 'active'
    },
    closingNoticeSent: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now }
});
alarmEventSchema.index({ storeId: 1, date: 1, status: 1 });
const AlarmEvent = mongoose.models.AlarmEvent || mongoose.model('AlarmEvent', alarmEventSchema);

// 19. Схема Прогресу Чек-лістів Терміналу
const checklistProgressSchema = new mongoose.Schema({
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    date: { type: String, required: true }, // 'YYYY-MM-DD' (Kyiv date)
    type: { type: String, enum: ['morning', 'evening'], required: true },
    items: { type: Map, of: Object, default: {} }, // { "m_0": { checked: true, time: "10:15" } }
    updatedAt: { type: Date, default: Date.now }
});
checklistProgressSchema.index({ storeId: 1, date: 1, type: 1 }, { unique: true });
const ChecklistProgress = mongoose.models.ChecklistProgress || mongoose.model('ChecklistProgress', checklistProgressSchema);

module.exports = { Store, User, Shift, Task, NewsPost, Request, Note, AuditLog, MonthSettings, PendingNotification, Notification, CashCount, StockCount, AlarmEvent, ChecklistProgress };