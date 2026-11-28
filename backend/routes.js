const express = require('express');
const router = express.Router();
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage() });
const { validate, schemas } = require('./middleware/validator');
const catchAsync = require('./middleware/catchAsync');

// Імпорт контролерів
const authController = require('./controllers/authController');
const shiftController = require('./controllers/shiftController');
const taskController = require('./controllers/taskController');
const adminController = require('./controllers/adminController');
const noteController = require('./controllers/noteController');
const userController = require('./controllers/userController');
const pushController = require('./controllers/pushController');
const statsController = require('./controllers/statsController');
const sparkController = require('./controllers/sparkController');

// --- AUTH & USER ---
router.get('/stores', catchAsync(authController.getStores));
router.post('/register', catchAsync(authController.register));
router.post('/login', validate(schemas.login), catchAsync(authController.login));
router.post('/forgot-password', validate(schemas.forgotPassword), catchAsync(authController.forgotPassword));
router.post('/reset-password', validate(schemas.resetPassword), catchAsync(authController.resetPassword));
router.post('/user/update', catchAsync(authController.updateUser));
router.post('/user/change-password', catchAsync(authController.changePassword));
router.post('/user/notification-pref', catchAsync(authController.updateNotificationPref));
router.post('/user/reminder-time', catchAsync(authController.updateReminderTime));
router.post('/user/birth-date', catchAsync(authController.updateMyBirthDate));
router.post('/login-telegram', catchAsync(authController.telegramLogin));
router.post('/logout', catchAsync(authController.logout));
router.get('/telegram-link', catchAsync(authController.getTelegramLink));
router.get('/user/calendar-token', catchAsync(authController.getCalendarToken));
router.get('/users', catchAsync(authController.getUsers));
router.get('/me', catchAsync(authController.getMe));
router.get('/avatar/:userId', catchAsync(authController.getAvatar));
router.post('/user/avatar', catchAsync(authController.uploadAvatar));
router.post('/user/notify-badge', catchAsync(authController.notifyBadge));

// --- WEB PUSH ---
router.post('/push/subscribe', catchAsync(pushController.subscribe));
router.post('/push/unsubscribe', catchAsync(pushController.unsubscribe));


// --- USER TRANSFERS ---
router.post('/user/transfer/request', catchAsync(userController.requestTransfer));
router.post('/user/transfer/respond', catchAsync(userController.respondTransfer));

// --- STORES (Global Admin) ---
router.post('/admin/stores/create', catchAsync(adminController.createStore));
router.post('/admin/stores/edit', catchAsync(adminController.editStore));
router.get('/admin/stores', catchAsync(adminController.getAllStores));
router.post('/admin/stores/delete', catchAsync(adminController.deleteStore));

router.get('/admin/store/settings', catchAsync(adminController.getStoreSettings));
router.post('/admin/store/settings', catchAsync(adminController.updateStoreSettings));
router.post('/admin/store/norm-hours', catchAsync(adminController.updateStoreNormHours));
router.get('/admin/store/export', catchAsync(adminController.exportSchedule));
router.get('/admin/store/export-pdf', catchAsync(adminController.exportSchedulePdf));

// --- BADGES ---
router.post('/admin/badges/add', catchAsync(adminController.addCustomBadge));
router.post('/admin/badges/update', catchAsync(adminController.updateCustomBadge));
router.post('/admin/badges/remove', catchAsync(adminController.removeCustomBadge));
// --- TEMP USERS ---
router.post('/admin/temp-user/create', catchAsync(adminController.createTempUser));
router.post('/admin/user/delete', catchAsync(adminController.deleteUser));
router.get('/admin/temp-users', catchAsync(adminController.getTempUsers));



// --- SHIFTS ---
router.get('/shifts', catchAsync(shiftController.getShifts));
router.post('/shifts', validate(schemas.addShift), catchAsync(shiftController.addShift));
router.post('/delete-shift', catchAsync(shiftController.deleteShift));
router.post('/shifts/bulk', catchAsync(shiftController.bulkImport));
router.post('/shifts/sync-sheets', catchAsync(shiftController.syncGoogleSheets));
router.post('/shifts/sync-rollback', catchAsync(shiftController.rollbackGoogleSheetsSync));
router.post('/shifts/clear-day', catchAsync(shiftController.clearDay));
router.post('/shifts/clear-month', catchAsync(shiftController.clearMonth));

// --- STATISTICS ---
router.get('/statistics/personal', catchAsync(statsController.getPersonalStats));

// Масове збереження графіку (для Редактора)
router.post('/shifts/save', validate(schemas.saveSchedule), catchAsync(shiftController.saveSchedule));

// --- TASKS ---
const parseTaskMultipart = (req, res, next) => {
    if (req.body && typeof req.body.payload === 'string') {
        try {
            req.body = JSON.parse(req.body.payload);
        } catch (e) {}
    }
    next();
};
router.get('/tasks', catchAsync(taskController.getTasks));
router.get('/tasks/:taskId/attachment/:attId', catchAsync(taskController.getTaskAttachment));
router.post('/tasks', upload.array('files', 5), parseTaskMultipart, validate(schemas.addTask), catchAsync(taskController.addTask));
router.post('/tasks/edit', upload.array('files', 5), parseTaskMultipart, catchAsync(taskController.editTask));
router.post('/tasks/delete', catchAsync(taskController.deleteTask));
router.post('/tasks/toggle', catchAsync(taskController.toggleTaskStatus));
router.post('/tasks/force-remind', catchAsync(taskController.forceRemind));



// --- NOTIFICATIONS (In-App SSE) ---
const notificationController = require('./controllers/notificationController');
router.get('/notifications/stream', notificationController.stream);
router.get('/notifications', catchAsync(notificationController.getNotifications));
router.post('/notifications/read', catchAsync(notificationController.markAsRead));


// --- ADMIN (Logs, Requests, News) ---
router.get('/logs', catchAsync(adminController.getLogs));
router.get('/requests', catchAsync(adminController.getRequests));
router.post('/requests/action', catchAsync(adminController.handleRequestAction));
router.post('/requests/approve-all', catchAsync(adminController.approveAllRequests));
router.post('/news/publish', upload.array('media', 10), catchAsync(adminController.publishNews));
router.post('/admin/bot-broadcast', upload.array('media', 10), catchAsync(adminController.sendBotBroadcast));

// --- NOTES ---
router.get('/notes', catchAsync(noteController.getNotes));
router.post('/notes', catchAsync(noteController.addNote));
router.post('/notes/delete', catchAsync(noteController.deleteNote));

// --- GEMINI SPARK ---
router.post('/spark/sync', validate(schemas.sparkSync), catchAsync(sparkController.syncSchedule));

// --- TERMINAL / PC DASHBOARD ---
const terminalController = require('./controllers/terminalController');
router.post('/terminal/login', catchAsync(terminalController.terminalLogin));
router.get('/terminal/session', catchAsync(terminalController.getTerminalSession));
router.get('/terminal/data', catchAsync(terminalController.getTerminalData));
router.post('/terminal/cash-count', catchAsync(terminalController.saveCashCount));
router.get('/terminal/cash-count/history', catchAsync(terminalController.getCashCountHistory));
router.post('/terminal/stock-count', catchAsync(terminalController.saveStockCount));
router.get('/terminal/stock-count/history', catchAsync(terminalController.getStockCountHistory));
router.post('/terminal/settings', catchAsync(terminalController.updateTerminalSettings));
router.get('/terminal/schedule', catchAsync(terminalController.getTerminalSchedule));
router.get('/terminal/alarm/status', catchAsync(terminalController.getAlarmStatus));
router.post('/terminal/alarm/reopen', catchAsync(terminalController.reopenStore));
router.post('/terminal/checklist/toggle', catchAsync(terminalController.toggleChecklistItem));
router.post('/terminal/stock-transfer/parse', upload.single('file'), catchAsync(terminalController.parseStockExcel));
router.post('/terminal/stock-transfer/settings', catchAsync(terminalController.updateStockTransferSettings));
router.post('/terminal/stock-transfer/send-telegram', catchAsync(terminalController.sendStockTransferTelegram));
router.post('/terminal/handover-note', catchAsync(terminalController.saveShiftHandoverNote));
router.post('/terminal/quick-links', catchAsync(terminalController.saveQuickLinks));
router.post('/terminal/mystery-shopper/forms', catchAsync(terminalController.saveMysteryShopperForms));

module.exports = router;