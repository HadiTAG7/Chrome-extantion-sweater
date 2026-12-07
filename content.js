/*
 * مساعد حجوزات سويتر (Sweater bookings helper)
 *
 * Runs on https://ssp-portal.sweater.sa/bookings and:
 *   - hides finished washes, and cancelled bookings GRACE_MINUTES after their slot; a wash that
 *     isn't finished stays on screen whatever the time,
 *   - sorts the rows by booking time (default) or by the column picked in a header,
 *   - shows each biker's wash number of the day under the name ("2/4"),
 *   - colours "Initiated" and "On the Way" bookings close to (or past) their time yellow / red,
 *     and "Reached" ones (the biker is there but hasn't started) red once their time comes,
 *   - times the washes in progress (green, then yellow / red when they run long),
 *   - marks bookings that appeared or were cancelled since the last refreshes, with a Windows
 *     notification and a sound, and alerts (once) when a booking turns red; the red count also
 *     shows in the tab's title,
 *   - rounds the portal's service times ("58.46666666666667m" → "58m"),
 *   - refreshes the page every few minutes (set from the pill; follows "today" past midnight),
 *     the phone version without reloading it,
 *   - keeps the whole day in one table: pageSize = PAGE_SIZE in the address (the most the server
 *     gives at once), and the day's other pages joined to the first (page.js),
 *   - shows a status pill at the bottom of the page: countdown (and a refresh-now button), day
 *     summary, a live per-biker panel (what each one is doing now, what's next, a copy-for-WhatsApp
 *     button) and the controls,
 *   - with subscriptions set up (LICENSE_URL), does all this for a valid code only: the owner's
 *     Google Sheet says which (tools/subscriptions.gs), and the pill asks for the code otherwise.
 *
 * And on the portal's other pages:
 *   - keeps the alerts going (the day's bookings read from the portal's backend), with a short
 *     pill and the red count in the title; one tab watches for all of them, and an alert is given
 *     once whichever tab or page saw it first,
 *   - alerts when a booking enters one of the Daily Operations lists, and on that page shows how
 *     late each card is, the latest first, with call and WhatsApp links for the biker.
 *
 * The portal is a React SPA whose table rows are keyed by index: React rewrites the text of
 * existing <tr>s in place. So every pass re-reads the rows from their text, rows are never
 * removed, and they are only reordered inside their own <tbody>.
 */
(() => {
  'use strict';

  // ===== الإعدادات الافتراضية: كلها (إلا PAGE_SIZE) تتغيّر من «⚙ الإعدادات» في الشريط، وهذي قيمها
  // لين أحد يغيّرها هناك. وبعد أي تعديل هنا اضغط زر التحديث ↻ على الإضافة في chrome://extensions =====
  const REFRESH_MINUTES = 5; // كل كم دقيقة تتحدّث الصفحة
  const GRACE_MINUTES = 30; // الغسلة الملغية تختفي بعد موعدها بكم دقيقة (اللي خلصت تختفي على طول)
  const PAGE_SIZE = 100; // كم حجز تطلبه البوابة من السيرفر بالمرة (100 أكثر شي يعطيه)، والباقي تجيبه الإضافة في نفس الجدول
  const LATE_YELLOW_MINUTES = 20; // غسلة لسا Initiated وباقي على موعدها هالكم دقيقة أو أقل: أصفر
  const LATE_RED_MINUTES = 10; // وباقي هالكم دقيقة أو أقل، أو عدى موعدها: أحمر (وما تختفي)
  const ONWAY_YELLOW_MINUTES = 10; // غسلة لسا في الطريق (On the Way) وباقي هالكم دقيقة أو أقل: أصفر
  const ONWAY_RED_MINUTES = 5; // وباقي هالكم دقيقة أو أقل، أو عدى موعدها: أحمر (وما تختفي)
  const REACHED_RED_MINUTES = 0; // البايكر وصل وما بدأ الغسيل: أحمر لما يبقى على موعدها هالكم دقيقة أو أقل (0: أول ما يجي موعدها)
  const WASH_YELLOW_MINUTES = 60; // غسلة بدأ غسيلها: خضراء، ولما يصير له يغسل هالكم دقيقة: صفراء
  const WASH_RED_MINUTES = 70; // ولما يصير له يغسل هالكم دقيقة: حمراء
  const NEW_BADGE_MINUTES = 10; // علامة «جديد» على الحجز الجديد، و«ألغي» على الملغي، تبقى هالكم دقيقة
  // التنبيهات: لكل نوع إشعار (ويندوز، أو الجوال) وصوت الإضافة، والصوت المقفول يخلّي الإشعار ساكت
  const ALERT_DEFAULTS = {
    new: { notification: true, sound: true }, // حجز جديد
    cancel: { notification: true, sound: true }, // حجز ملغي
    red: { notification: true, sound: true }, // غسلة صارت حمراء (تأخير، أو غسيل طويل)، مرة وحدة لكل غسلة
    action: { notification: true, sound: true }, // حجز دخل أعمدة «العمليات اليومية» (المفروض في الطريق، وصل، بدأ، خلص)
  };
  const ALL_PAGES_ALERTS = true; // التنبيهات (الجديدة والملغية والمتأخرة) تشتغل وأنت في أي صفحة بالبوابة، مو بس صفحة الحجوزات

  const VERSION = '1.19.1';
  const MINUTE = 60 * 1000;
  const REFRESH_RANGE = [1, 240]; // minutes the user can pick from the pill
  const REFRESH_PRESETS = [5, 10, 15, 30];
  // What «⚙ الإعدادات» sets, the defaults above until changed there (the refresh interval aside,
  // see setRefreshMinutes): the numbers of minutes, [default, lowest, highest]...
  const NUMBER_SETTINGS = {
    lateYellow: [LATE_YELLOW_MINUTES, 0, 180],
    lateRed: [LATE_RED_MINUTES, 0, 180],
    onwayYellow: [ONWAY_YELLOW_MINUTES, 0, 180],
    onwayRed: [ONWAY_RED_MINUTES, 0, 180],
    reachedRed: [REACHED_RED_MINUTES, 0, 180],
    washYellow: [WASH_YELLOW_MINUTES, 1, 600],
    washRed: [WASH_RED_MINUTES, 1, 600],
    newBadge: [NEW_BADGE_MINUTES, 1, 240],
    grace: [GRACE_MINUTES, 0, 180],
  };
  // ...and the switches: each alert's notification and sound, and the alerts away from the list.
  const SWITCH_SETTINGS = {
    ...Object.fromEntries(
      Object.entries(ALERT_DEFAULTS).flatMap(([kind, on]) => [
        [`notification.${kind}`, on.notification],
        [`sound.${kind}`, on.sound],
      ]),
    ),
    allPages: ALL_PAGES_ALERTS,
  };
  // The alerts (the messages to background.js) by their kind in the settings.
  const ALERT_KINDS = {
    'swx:new-bookings': 'new',
    'swx:cancelled': 'cancel',
    'swx:red-alert': 'red',
    'swx:action-needed': 'action',
  };
  // The portal's own backend: a booking's details say when its wash started.
  const API_BASE = 'https://ssp-portal-backend.sweater.sa/api';
  const LIST_REQUEST_RE = /\/api\/bookings\?/i; // its request for the bookings list
  const API_TIMEOUT_MS = 10 * 1000;
  const API_RETRY_MS = 2 * MINUTE; // a booking whose start time couldn't be read is asked again
  // Subscriptions: the owner's Google Sheet (tools/subscriptions.gs, deployed as a web app) says
  // whether a code is valid, and lets it run on one device. Empty: no subscription needed.
  const LICENSE_URL = '';
  const LICENSE_CONTACT = ''; // how to subscribe or renew, shown without a valid subscription
  const LICENSE_REASONS = ['unknown', 'expired', 'device']; // the sheet's refusals
  const LICENSE_CHECK_MS = 6 * 60 * MINUTE; // a valid code is checked again after this long
  const LICENSE_RECHECK_MS = 60 * MINUTE; // a refused one (renewed since?) after this
  const LICENSE_RETRY_MS = 10 * MINUTE; // and after the sheet couldn't be reached
  const LICENSE_GRACE_MS = 7 * 24 * 60 * MINUTE; // the features run this long without an answer
  const LICENSE_WARN_DAYS = 3; // the pill warns this many days before the end date
  const LICENSE_TIMEOUT_MS = 15 * 1000;
  const LOCK_RELOAD_GUARD_MS = MINUTE; // lock() reloads the page at most this often
  const WASH_KEEP_MS = 24 * 60 * MINUTE; // wash start times are forgotten after a day
  const ALERTED_KEEP_MS = 48 * 60 * MINUTE; // the alerts already given (by any tab) are kept this long
  const WATCH_MS = 2 * MINUTE; // the day's bookings from the backend, away from the bookings list
  const ACTIONS_WATCH_MS = MINUTE; // the Daily Operations lists, at the portal's own pace
  const WATCH_FRESH_MS = 10 * MINUTE; // what the watcher saw is shown (other pages) this long
  const SHARE_MS = MINUTE; // the list tells the other tabs what it shows at least this often
  const SOON_MS = 10 * MINUTE; // a Daily Operations card this close to its time turns yellow
  const BIKERS_REFRESH_MS = 30 * MINUTE; // the active bikers (bikers panel) are read again after this
  const REAPPLY_MS = 15 * 1000; // re-check the times so rows disappear as the clock moves
  const ACTIVITY_GRACE_MS = MINUTE; // no reload within a minute of a click, key or scroll...
  const MAX_ACTIVITY_POSTPONE_MS = 2 * MINUTE; // ...unless the reload is already this late
  const OVERLAY_IDLE_LIMIT_MS = 10 * MINUTE; // an open dialog holds the reload unless left idle
  const OFFLINE_RETRY_MS = 30 * 1000;
  const REFETCH_TIMEOUT_MS = 20 * 1000; // a refresh in place waits this long for the list, twice
  const ASK_AUTOPLAY_MS = 3 * 1000; // Firefox on Android may still be asking the app about sound
  const PROBE_TIMEOUT_MS = 8 * 1000;
  const SPA_FIX_GUARD_MS = 30 * 1000;
  const MAX_JOINED_PAGES = 10; // a day's pages are joined up to this many (1000 bookings)
  const RIYADH_TZ_OFFSET = -180; // Date#getTimezoneOffset() in Saudi Arabia (UTC+3, no DST)
  // The count this script puts before the tab's title: red bookings, or the Daily Operations cards.
  const TITLE_PREFIX_RE = /^(?:🔴|⚠) \d+ · /;

  const LIST_PATH_RE = /^\/bookings\/?$/;
  const LIST_PATH = '/bookings';
  const OPS_PATH_RE = /^\/daily-operations\/?$/;
  const OPS_PATH = '/daily-operations';
  const HEADERS = {
    date: ['booking date', 'تاريخ الحجز'],
    time: ['booking time', 'وقت الحجز'],
    id: ['id', 'الرقم'],
    biker: ['biker', 'السائق'],
    zone: ['zone', 'المنطقة'],
    service: ['service time', 'وقت الخدمة'],
    status: ['status', 'الحالة'],
  };
  // Bookings that are not (or will not be) washed: left out of the bikers' wash numbers.
  const CANCELLED_RE = /cancel|ألغيت|failed|فشلت|rescheduled|معاد جدولتها/i;
  // Washed: Collecting Payment, or Visit Completed (shown as the raw code end_visit).
  const DONE_RE = /collect|تحصيل|end_visit|completed|اكتملت/i;
  // Confirmed but the biker hasn't set off yet.
  const INITIATED_RE = /^(initiated|معتمدة)$/i;
  // The biker has set off but hasn't reached the customer yet.
  const ON_WAY_RE = /^(on the way|on_way|في الطريق)$/i;
  // At the customer, the wash not started yet.
  const REACHED_RE = /^(reached|وصل)$/i;
  // Washing now: the timer runs from the start of the service.
  const WASHING_RE = /^(washing started|start_wash|بدأ الغسيل)$/i;
  // The portal's (Arabic) names for the backend's status codes, for the bookings read from it.
  const STATUS_LABELS = {
    pending: 'قيد الانتظار',
    initiated: 'معتمدة',
    on_way: 'في الطريق',
    cancel_admin: 'ألغيت من المسؤول',
    cancel_client: 'ألغيت من العميل',
    reached: 'وصل',
    start_wash: 'بدأ الغسيل',
    collect_payment: 'تحصيل الدفع',
    end_visit: 'اكتملت الزيارة',
    failed: 'فشلت',
    rescheduled: 'معاد جدولتها',
  };
  // The Daily Operations lists, in the portal's order (its endpoints), and the alert a booking
  // entering each one counts as: late, or washing too long (the same as a red row, see alertOnce).
  const ACTIONS = [
    { kind: 'expected-on-way', alert: 'late' },
    { kind: 'should-arrive', alert: 'late' },
    { kind: 'should-start-wash', alert: 'late' },
    { kind: 'should-finish', alert: 'wash' },
  ];
  // The portal's empty table (as opposed to its loading or error row).
  const EMPTY_RE = /no bookings found|لم يتم العثور على حجوزات/i;
  const SORT_KEYS = ['time', 'biker', 'zone', 'id', 'service'];
  const DEFAULT_SORT = { key: 'time', dir: 'asc' };
  // Columns the portal can't sort: their headers become clickable.
  const OWN_SORT_COLUMNS = ['time', 'biker'];
  // Columns with the portal's own Asc/Desc menu, and the order each choice maps to.
  const MENU_SORT_KEYS = { id: 'id', zone: 'zone', date: 'time', service: 'service' };
  const COLLATOR = new Intl.Collator(['ar', 'en'], { numeric: true, sensitivity: 'base' });
  const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
  const PAGER_LABEL_RE = /^(go to (next|previous) page|الانتقال إلى الصفحة (التالية|السابقة))$/i;
  const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
  const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

  const ATTR_PAST = 'data-swx-past';
  const ATTR_SHOW_PAST = 'data-swx-show-past';
  const ATTR_EMPTY = 'data-swx-empty';
  const ATTR_SEQ = 'data-swx-seq';
  const ATTR_SORTABLE = 'data-swx-sortable';
  const ATTR_TONE = 'data-swx-tone'; // row colour: green, yellow or red
  const ATTR_NOTE = 'data-swx-note'; // the line under the booking time
  const ATTR_NEW = 'data-swx-new';
  const ATTR_CANCELLED = 'data-swx-cancelled';
  const ATTR_SERVICE = 'data-swx-service';
  const ATTR_OPS = 'data-swx-ops'; // a Daily Operations list, its cards in time order

  const TXT = {
    refreshIn: 'التحديث بعد',
    busyOverlay: 'التحديث مؤجل — نافذة مفتوحة',
    busyActivity: 'التحديث مؤجل — استخدام حالي',
    refreshing: 'جارٍ التحديث…',
    refreshNow: '↻ حدّث الحين',
    refreshNowTitle: 'حدّث الصفحة الحين بدون ما تنتظر العد',
    soundOn: '🔊 تشغيل الصوت',
    soundOnTitle:
      'المتصفح يمنع الصوت لين تضغط هنا، والضغطة تكفي طول ما الصفحة مفتوحة. وعلى أندرويد تقدر تسمح بالتشغيل التلقائي للموقع وما تحتاجها أبداً (شوف «على الجوال» في README)',
    // The notifications without the extension (the extension's own are in background.js).
    alertTitles: {
      'swx:new-bookings': (n) => (n === 1 ? 'حجز جديد' : `حجوزات جديدة (${n})`),
      'swx:red-alert': (n) => (n === 1 ? 'تنبيه تأخير' : `تنبيهات تأخير (${n})`),
      'swx:cancelled': (n) => (n === 1 ? 'حجز ملغي' : `حجوزات ملغية (${n})`),
      'swx:action-needed': (n) => (n === 1 ? 'يحتاج إجراء' : `تحتاج إجراء (${n})`),
    },
    // The Daily Operations lists, in the alerts.
    actionNames: {
      'expected-on-way': 'المفروض في الطريق',
      'should-arrive': 'المفروض وصل',
      'should-start-wash': 'المفروض بدأ الغسيل',
      'should-finish': 'المفروض خلص',
    },
    toBookings: 'الحجوزات',
    toBookingsTitle: 'فتح صفحة الحجوزات',
    loginExpired: '⚠ سجّل دخول من جديد عشان التنبيهات',
    call: '📞',
    callTitle: (phone) => `اتصال على ${phone}`,
    whatsapp: 'واتساب',
    whatsappTitle: (phone) => `واتساب ${phone}`,
    offline: 'لا يوجد اتصال — إعادة المحاولة بعد قليل',
    pastCount: 'الغسلات المخفية:',
    show: 'إظهار',
    hide: 'إخفاء',
    toggleTitle: (grace) =>
      `إظهار أو إخفاء الغسلات اللي خلصت، والملغية اللي عدى موعدها أكثر من ${duration(grace)}`,
    noUpcoming: 'لا توجد غسلات باقية',
    noUpcomingHere: 'كل غسلات هالصفحة خلصت، والباقية في الصفحات الثانية',
    sortedBy: 'الترتيب:',
    resetSort: 'رجوع للوقت',
    sortNames: {
      time: 'الوقت',
      biker: 'البايكر',
      zone: 'المنطقة',
      id: 'رقم الحجز',
      service: 'وقت الخدمة',
    },
    seqTitle: (n, total) => `الغسلة ${n} من ${total} لهذا البايكر اليوم`,
    summary: (s) =>
      `الغسلات: ${s.total} · خلصت ${s.done} · باقي ${s.remaining} · ملغية ${s.cancelled}`,
    lateTitle: (s) =>
      `غسلات لسا Initiated: 🔴 باقي ${duration(s.lateRed)} أو أقل أو عدى موعدها،` +
      ` 🟡 باقي ${duration(s.lateYellow)} أو أقل.\n` +
      `غسلات لسا في الطريق: 🔴 باقي ${duration(s.onwayRed)} أو أقل أو عدى موعدها،` +
      ` 🟡 باقي ${duration(s.onwayYellow)} أو أقل.\n` +
      `غسلات بدأ غسيلها: 🟢 من البداية، 🟡 بعد ${duration(s.washYellow)}،` +
      ` 🔴 بعد ${duration(s.washRed)}.\n` +
      `البايكر وصل وما بدأ الغسيل: 🔴 ${
        s.reachedRed > 0 ? `باقي ${duration(s.reachedRed)} أو أقل` : 'لما يجي موعدها'
      }`,
    freshCount: (n) => `جديدة ${n}`,
    minutesLeft: (n) => `باقي ${duration(n)}`,
    minutesLate: (n) => `متأخرة ${duration(n)}`,
    dueNow: 'حان موعدها',
    washing: (clock, exact) => `يغسل ${exact ? '' : '≈'}${clock}`,
    washTitle: (time, exact) =>
      exact
        ? `بدأ الغسيل ${time}`
        : `بدأ الغسيل تقريباً ${time} (أول ما شافته الإضافة، لأن تفاصيل الحجز ما انقرت)`,
    washingFor: (minutes) => `يغسل من ${duration(minutes)}`,
    reachedNow: 'وصل',
    onWayNow: 'في الطريق',
    idle: 'فاضي',
    bikers: 'البايكرية',
    close: 'إغلاق',
    bikerCounts: (done, left) => `خلّص ${done} · باقي ${left}`,
    nextWash: 'الجاية',
    allDone: 'خلّص كل غسلاته',
    noBikers: 'ما فيه غسلات',
    idleHeading: (n) => `بدون غسلات اليوم (${n})`,
    onLeave: 'إجازة',
    bikersActive: (n) => `البايكرية · ${n} نشط`,
    activeTitle: (n, leave) =>
      `${n} بايكر نشط (Active) في البوابة${leave ? `، منهم ${leave} في إجازة اليوم` : ''}`,
    average: (n) => `متوسط غسلات البايكر: ${n}`,
    averageTitle: ({ washes, busy, free, leave }) =>
      [
        `الغسلات كلها (مع الملغية): ${washes}`,
        `÷ البايكرية: ${busy + free} (${busy} عندهم غسلات${free ? ` + ${free} نشط بدون غسلات` : ''})`,
        leave ? `واللي في إجازة ما انحسبوا: ${leave}` : null,
      ]
        .filter(Boolean)
        .join('\n'),
    copy: 'نسخ',
    copied: 'انتسخ ✓',
    copyFailed: 'ما انتسخ',
    copyTitle: 'نسخ غسلاته الباقية كنص للواتساب',
    copyHeader: (name) => `غسلات ${name} الباقية:`,
    refreshTitle: (n) => `تتحدّث كل ${n} دقيقة، اضغط لتغيير الوقت`,
    refreshHeading: 'وقت التحديث',
    every: 'كل',
    minutesUnit: 'دقيقة',
    save: 'حفظ',
    presets: 'اختيار سريع:',
    refreshHint: `من ${REFRESH_RANGE[0]} إلى ${REFRESH_RANGE[1]} دقيقة، وينحفظ لكل تبويبات البوابة`,
    refreshError: `اكتب رقم صحيح من ${REFRESH_RANGE[0]} إلى ${REFRESH_RANGE[1]}`,
    // «⚙ الإعدادات»
    settings: '⚙ الإعدادات',
    settingsTitle: 'الأصوات والتنبيهات والألوان ووقت التحديث',
    settingsHeading: 'الإعدادات',
    alertsHeading: 'التنبيهات',
    notificationColumn: 'إشعار',
    soundColumn: 'صوت',
    alertNames: {
      new: 'حجز جديد',
      cancel: 'حجز ملغي',
      red: 'تأخير (حمراء)',
      action: 'العمليات اليومية',
    },
    preview: '▶',
    previewTitle: 'اسمع الصوت',
    allPagesSetting: 'التنبيهات وأنت في باقي صفحات البوابة',
    firefoxSound:
      'في فايرفوكس إشعار ويندوز يطلع بصوته دايماً؛ تبي بدون صوت أبداً؟ اقفل الإشعار بعد',
    colorsHeading: 'الألوان (بالدقائق)',
    colorRows: { late: 'Initiated', onway: 'في الطريق', reached: 'وصل وما بدأ', wash: 'يغسل' },
    yellowBefore: 'أصفر قبل',
    redBefore: 'أحمر قبل',
    yellowAfter: 'أصفر بعد',
    redAfter: 'أحمر بعد',
    minutesShort: 'د',
    colorsHint: '«قبل»: الوقت الباقي على موعد الحجز (0: لما يجي موعده). «بعد»: من بداية الغسيل.',
    pageHeading: 'الصفحة',
    refreshEvery: 'التحديث كل',
    badgeFor: 'علامة «جديد» و«ألغي» تبقى',
    graceFor: 'الملغية تختفي بعد موعدها بـ',
    resetSettings: 'رجوع للافتراضي',
    settingsHint: 'تنحفظ على طول، ولكل تبويبات البوابة',
    numberError: (min, max) => `اكتب رقم صحيح من ${min} إلى ${max}`,
    unreadable: '⚠ ما قدرت أقرأ أوقات الغسلات',
    morePages: '⚠ فيه صفحات ثانية',
    timezone: '⚠ توقيت الجهاز مو توقيت السعودية',
    licenseEnds: (days) =>
      days <= 0
        ? '⚠ الاشتراك ينتهي اليوم'
        : days === 1
          ? '⚠ الاشتراك ينتهي بكرة'
          : days === 2
            ? '⚠ الاشتراك ينتهي بعد يومين'
            : `⚠ الاشتراك ينتهي بعد ${days} أيام`,
    // Without a valid subscription, by licenseState().
    lockTitle: '🔒 مساعد حجوزات سويتر',
    lockReasons: {
      nocode: 'اكتب كود الاشتراك عشان تشتغل الإضافة',
      pending: 'ما قدرت أتحقق من الكود، تأكد من الإنترنت وجرّب مرة ثانية',
      unknown: 'الكود غير صحيح',
      expired: (until) => (until ? `انتهى اشتراكك بتاريخ ${until}` : 'انتهى اشتراكك'),
      device: 'الكود مفعّل على جهاز ثاني، تواصل معنا لنقله لهذا الجهاز',
      stale: 'ما قدرت أتحقق من الاشتراك من أسبوع، تأكد من الإنترنت واضغط «تفعيل»',
    },
    checkingLicense: 'جارٍ التحقق من الاشتراك…',
    codeLabel: 'كود الاشتراك',
    activate: 'تفعيل',
  };

  // Already running in this page: injected twice, or both the extension (its own JS world) and
  // the phone userscript (the page's) are installed. The attribute is what both of them see.
  if (window.__swx || document.documentElement?.hasAttribute('data-swx-version')) return;
  window.__swx = VERSION;
  document.documentElement?.setAttribute('data-swx-version', VERSION);

  function makeStore(area) {
    // Even reaching the storage object can throw (blocked site data), so it is fetched per call.
    const storage = () => (area === 'local' ? localStorage : sessionStorage);
    return {
      get(key) {
        try {
          return storage().getItem(`swx:${key}`);
        } catch {
          return null;
        }
      },
      set(key, value) {
        try {
          storage().setItem(`swx:${key}`, String(value));
        } catch {}
      },
      del(key) {
        try {
          storage().removeItem(`swx:${key}`);
        } catch {}
      },
    };
  }
  const store = makeStore('session'); // this tab: survives its automatic reloads
  const prefs = makeStore('local'); // the user's settings: every tab of the portal, kept for good

  let overrides = loadOverrides(); // what «⚙ الإعدادات» changed, see withDefaults()
  let settings = withDefaults(overrides);
  let refreshMinutes = loadRefreshMinutes();
  let nextRefreshAt = Date.now() + refreshMinutes * MINUTE;
  let lastApplyAt = 0;
  let lastActivityAt = 0;
  let phase = 'idle'; // idle | overlay | activity | probing | offline
  let refreshing = false;
  let showPast = store.get('showPast') === '1';
  let sort = loadSort();
  let stats = emptyStats();
  let bikers = []; // per-biker summaries for the panel and the average
  let washingRows = []; // the rows being washed at the last pass, for the timers' ticks
  // The phone userscript brings the sounds along and plays them in the page; the extension plays
  // its own from background.js.
  const PAGE_SOUNDS = window.__swxSounds || null;
  const PAGE_WORLD = Boolean(PAGE_SOUNDS); // the phone version runs in the page's own JS world
  // Firefox's add-on: its content scripts run apart from the page (see LOCKS), and its
  // notifications can't be silent (see the settings).
  const IN_FIREFOX = Boolean(globalThis.browser?.runtime?.id);
  // Web Locks, where this script can use them: not in Firefox's content scripts, whose functions
  // and promises the page's lock manager isn't allowed to touch.
  const LOCKS = (() => {
    try {
      return !IN_FIREFOX && navigator.locks?.request ? navigator.locks : null;
    } catch {
      return null;
    }
  })();
  let pagesJoined = false; // see joinPages
  let players = {}; // one <audio> per sound, see player()
  // Firefox on Android only learns the site's autoplay setting (from the app) once the page has
  // made a sound, and again on every load: so the sounds are made right away, and the browser's
  // answer is read again every second (see checkAutoplay) rather than once.
  if (PAGE_SOUNDS) for (const name of Object.keys(PAGE_SOUNDS)) player(name);
  let soundPolicy = PAGE_SOUNDS ? autoplayPolicy() : null; // the browser's last answer
  let soundState = 'on'; // on | asking (no button yet) | blocked | unknown (the 🔊 button)
  if (PAGE_SOUNDS && soundPolicy !== 'allowed') soundState = soundPolicy ? 'asking' : 'unknown';
  const askAutoplayUntil = Date.now() + ASK_AUTOPLAY_MS;
  // The phone version refreshes the table in place (see refetchList), knowing from the bookings
  // lists the portal receives that it worked.
  let listResponses = 0;
  let refetchWait = null; // { count, until } while a refresh in place waits for its list
  const REFETCH = Boolean(PAGE_SOUNDS) && watchListResponses();
  let washStarts = null; // see washStart(); loaded on first use
  const startRequests = new Map(); // booking → when its start time was last asked for
  let panelOpen = false; // the bikers panel
  let editorOpen = false; // the refresh interval editor
  let settingsOpen = false; // «⚙ الإعدادات»
  let lastHref = '';
  let wasOnList = false;
  let lastDates = null;
  let pill = null;
  let observer = null;
  // The subscription: the sheet's last answer about the code typed here (every tab sees it).
  let license = loadLicense();
  let licenseActive = licenseState(Date.now()) === 'ok'; // the features run
  let licenseChecking = null; // the code being checked
  let licenseAsked = false; // a page that loads without the features checks right away
  let device = null; // see deviceId()
  // Away from the list: one tab watches the backend for all of them (see startWatch).
  let watchLeader = false;
  let watchBusy = false; // reading the day's bookings
  let actionsBusy = false; // reading the Daily Operations lists
  let nextWatchAt = 0;
  let nextActionsAt = 0;
  let lastRedCheckAt = 0;
  let watchItems = null; // the day's bookings the watching tab last read
  let watchCache = null; // what the watcher (or the list) last shared, see sharedWatch()
  let alertedMemory = {}; // see loadAlerted()
  let apiDenied = 0; // the backend's refusals in a row (401: the login expired)
  let lastShare = { at: 0, signature: '' }; // see shareList()
  let bikersList; // the active bikers and today's leave, see savedBikers()
  let nextBikersAt = 0;
  let idle = []; // the active bikers with no wash today, for the panel and the average

  // ---------- helpers ----------

  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const onList = () => LIST_PATH_RE.test(location.pathname);
  const onOps = () => OPS_PATH_RE.test(location.pathname);

  function markError(error) {
    console.warn('[Sweater helper]', error);
    try {
      document.documentElement.setAttribute('data-swx-error', String(error?.message || error));
    } catch {}
  }

  function safe(fn) {
    try {
      fn();
    } catch (error) {
      markError(error);
    }
  }

  // Attribute writers that only touch the DOM when the value actually changes.
  function setFlag(el, name, on) {
    if (on !== el.hasAttribute(name)) el.toggleAttribute(name, on);
  }

  function setValue(el, name, value) {
    if (value == null) {
      if (el.hasAttribute(name)) el.removeAttribute(name);
    } else if (el.getAttribute(name) !== value) {
      el.setAttribute(name, value);
    }
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // The element holding a cell's value: td > div.flex > div in the portal's markup.
  const inner = (cell) =>
    cell && (cell.firstElementChild?.firstElementChild || cell.firstElementChild || cell);

  // "3:15 PM", like the portal.
  function fmtTime(ms) {
    const d = new Date(ms);
    return `${d.getHours() % 12 || 12}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
  }

  // The portal's service time format, rounded: "58m", "1h 9m", "2h".
  function fmtMinutes(minutes) {
    const total = Math.round(minutes);
    const h = Math.floor(total / 60);
    const m = total % 60;
    return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
  }

  // "25 د" or "1 س 20 د", for the late labels.
  function duration(minutes) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return h ? `${h} س${m ? ` ${m} د` : ''}` : `${m} د`;
  }

  // "7:05" or "1:02:09", like a stopwatch: how long a wash has been going.
  function stopwatch(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const rest = `${pad(m)}:${pad(seconds % 60)}`;
    return h ? `${h}:${rest}` : rest.replace(/^0/, '');
  }

  // A cookie as the portal writes and reads it (raw, not URI-encoded).
  function cookie(name) {
    const entry = document.cookie.split('; ').find((part) => part.startsWith(`${name}=`));
    return entry ? entry.slice(name.length + 1) : null;
  }

  function emptyStats() {
    return {
      rows: 0,
      parsed: 0,
      past: 0,
      total: 0,
      done: 0,
      remaining: 0,
      cancelled: 0,
      red: 0,
      yellow: 0,
      green: 0,
      fresh: 0,
    };
  }

  // ---------- URL: page size and dates ----------

  function param(name) {
    const value = new URLSearchParams(location.search).get(name);
    return value == null ? null : value.replace(/^"(.*)"$/, '$1');
  }

  // The current URL with some params replaced (null removes one). The other params are kept
  // byte for byte, since the portal stores its filters in them as URL-encoded JSON.
  function withParams(updates) {
    const keys = Object.keys(updates);
    const parts = location.search
      .slice(1)
      .split('&')
      .filter((part) => part && !keys.includes(part.split('=')[0]));
    for (const key of keys) {
      if (updates[key] != null) parts.push(`${key}=${encodeURIComponent(updates[key])}`);
    }
    return location.pathname + (parts.length ? `?${parts.join('&')}` : '') + location.hash;
  }

  const needsPageSize = () => !(Number(param('pageSize')) >= PAGE_SIZE);
  const pageSizeUrl = () => withParams({ pageSize: PAGE_SIZE, page: null });

  // Runs at document_start, before the portal's router reads the URL, so no reload is needed.
  function fixPageSizeEarly() {
    if (onList() && needsPageSize()) history.replaceState(history.state, '', pageSizeUrl());
  }

  // The list without the whole day once the page is up: entered through in-app navigation (the
  // sidebar link carries no pageSize), or a smaller page picked in the portal's «Rows per page»,
  // whose first page would then show only finished washes, all hidden. At most every
  // SPA_FIX_GUARD_MS unless the user just picked it: a portal that kept dropping the size would
  // otherwise loop. True when the page loads again.
  function fixPageSizeInApp() {
    if (!needsPageSize()) return false;
    const now = Date.now();
    const recent = now - (Number(store.get('psFixAt')) || 0) < SPA_FIX_GUARD_MS;
    if (recent && now - lastActivityAt > ACTIVITY_GRACE_MS) return false;
    store.set('psFixAt', now);
    if (PAGE_WORLD) {
      // The phone version runs in the page's own JS world, where the portal's router follows the
      // address: the whole day loads in place (a reload would take the sound away).
      history.replaceState(history.state, '', pageSizeUrl());
      lastHref = location.href;
      return false;
    }
    location.replace(pageSizeUrl());
    return true;
  }

  // The day the board follows: set while the URL shows exactly today, cleared when the dates
  // change to anything else. Lives in sessionStorage so it survives reloads of this tab.
  function noteTrackedDay() {
    const from = param('fromDate');
    const to = param('toDate');
    const dates = `${from}|${to}`;
    const changed = lastDates !== null && dates !== lastDates;
    lastDates = dates;
    const today = ymd(Date.now());
    if (from && from === to && from === today) store.set('trackedDay', today);
    else if (changed) store.del('trackedDay');
  }

  // After midnight, move a board that was following "today" to the new day. The switch waits
  // for the grace period so last night's late slots still expire on screen.
  function rolloverUrl() {
    const tracked = store.get('trackedDay');
    if (!tracked || param('fromDate') !== tracked || param('toDate') !== tracked) return null;
    const day = ymd(Date.now() - graceMs());
    return day > tracked ? withParams({ fromDate: day, toDate: day, page: null }) : null;
  }

  function checkRoute() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    if (onOps()) nextActionsAt = 0; // its lists, fresh as the page opens (in place too)
    const nowOnList = onList();
    const entered = nowOnList && !wasOnList;
    wasOnList = nowOnList;
    if (!nowOnList) {
      panelOpen = editorOpen = settingsOpen = false;
      if (refetchWait) {
        refetchWait = null; // no reload away from the list
        refreshing = false;
        phase = 'idle';
      }
      return;
    }
    if (licenseActive && fixPageSizeInApp()) return;
    if (entered) {
      nextRefreshAt = Date.now() + refreshMinutes * MINUTE;
      phase = 'idle';
    }
    noteTrackedDay();
  }

  // ---------- the whole day in one table ----------

  // page.js joins the day's pages in the portal's own JS world, before its first request (this
  // runs at document start). It takes the settings from here: as an event when the browser ran it
  // there already (Firefox), or from the page when it starts right after this (Chrome) or is
  // loaded as one of the extension's files (elsewhere). The phone version brings it along, in the
  // same world already.
  function joinPages() {
    const join = { pageSize: PAGE_SIZE, maxPages: MAX_JOINED_PAGES };
    if (PAGE_WORLD) {
      window.__swxJoinPages?.(join);
    } else {
      const detail = JSON.stringify(join);
      // Also left on the page for a page.js that starts after this one (see page.js).
      document.documentElement.dataset.swxJoin = detail;
      if (document.dispatchEvent(new CustomEvent('swx:join', { detail, cancelable: true }))) {
        // Nobody took it: page.js isn't in the page yet. In Chrome it starts right after this, but
        // not on the first load after the extension is installed or updated: loaded as a file, it
        // finds it there, or does the joining itself.
        const script = document.createElement('script');
        script.src = chrome.runtime.getURL('page.js');
        script.onload = () => script.remove();
        (document.head || document.documentElement).appendChild(script);
      }
    }
    pagesJoined = true;
  }

  // ---------- refresh interval (chosen from the pill) ----------

  // A whole number within [min, max], typed or kept as text, or null.
  function validNumber(value, min, max) {
    if (value == null || String(value).trim() === '') return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= min && number <= max ? number : null;
  }

  function validMinutes(value) {
    return validNumber(value, ...REFRESH_RANGE);
  }

  function loadRefreshMinutes() {
    return validMinutes(prefs.get('refreshMinutes')) ?? REFRESH_MINUTES;
  }

  // The countdown restarts from the new interval, here and (through the storage event) in the
  // portal's other tabs.
  function setRefreshMinutes(minutes) {
    refreshMinutes = minutes;
    if (minutes === REFRESH_MINUTES) prefs.del('refreshMinutes');
    else prefs.set('refreshMinutes', minutes);
    nextRefreshAt = Date.now() + minutes * MINUTE;
    if (phase !== 'offline') phase = 'idle';
    editorOpen = false;
    renderPill();
  }

  function onStorage(event) {
    if (event.key === 'swx:license') {
      license = loadLicense(); // checked in another tab: the next tick follows
      return;
    }
    if (event.key === 'swx:settings') {
      overrides = loadOverrides(); // changed in another tab
      settingsChanged();
      if (settingsOpen) fillSettings(pill);
      return;
    }
    if (event.key === 'swx:watch') watchCache = null; // shared by another tab: read again
    if (event.key === 'swx:washStarts') washStarts = null;
    if (event.key === 'swx:bikersList') bikersList = undefined;
    if (event.key !== 'swx:refreshMinutes') return;
    refreshMinutes = loadRefreshMinutes();
    nextRefreshAt = Date.now() + refreshMinutes * MINUTE;
    if (settingsOpen) fillSettings(pill);
    renderPill();
  }

  // ---------- settings («⚙ الإعدادات» in the pill) ----------

  // What was changed from the panel, by any tab: only what differs from the defaults, so a default
  // changed in a later version applies to everything left as it was.
  function loadOverrides() {
    let saved = null;
    try {
      saved = JSON.parse(prefs.get('settings') || 'null');
    } catch {}
    return saved && typeof saved === 'object' ? saved : {};
  }

  // The settings in use: the defaults (NUMBER_SETTINGS, SWITCH_SETTINGS) and what was changed.
  function withDefaults(changed) {
    const result = {};
    for (const [key, [def, min, max]] of Object.entries(NUMBER_SETTINGS)) {
      result[key] = validNumber(changed[key], min, max) ?? def;
    }
    for (const [key, def] of Object.entries(SWITCH_SETTINGS)) {
      result[key] = typeof changed[key] === 'boolean' ? changed[key] : def;
    }
    return result;
  }

  // One setting from the panel: kept (also in memory, should the storage be blocked) and in use
  // at once, here and (through the storage event) in the portal's other tabs.
  function saveSetting(key, value) {
    const def = key in NUMBER_SETTINGS ? NUMBER_SETTINGS[key][0] : SWITCH_SETTINGS[key];
    const next = { ...overrides };
    if (value === def) delete next[key];
    else next[key] = value;
    overrides = next;
    if (Object.keys(next).length) prefs.set('settings', JSON.stringify(next));
    else prefs.del('settings');
    settingsChanged();
  }

  // «رجوع للافتراضي»: everything as it came, the refresh interval too.
  function resetSettings() {
    overrides = {};
    prefs.del('settings');
    if (refreshMinutes !== REFRESH_MINUTES) setRefreshMinutes(REFRESH_MINUTES);
    settingsChanged();
    fillSettings(pill);
  }

  // The colours, what's hidden and the marks follow at once on the list; the alerts at their next.
  function settingsChanged() {
    settings = withDefaults(overrides);
    if (onList() && licenseActive) applyAll();
    else renderPill();
  }

  function graceMs() {
    return settings.grace * MINUTE;
  }

  function badgeMs() {
    return settings.newBadge * MINUTE;
  }

  // An alert's notification and sound, as set: { notification, sound }.
  function alertSettings(type) {
    const kind = ALERT_KINDS[type];
    return { notification: settings[`notification.${kind}`], sound: settings[`sound.${kind}`] };
  }

  // Neither: the alert isn't given at all, nor taken as given (see alertOnce).
  function alertWanted(type) {
    const { notification, sound } = alertSettings(type);
    return notification || sound;
  }

  // The phone's 🔊 button is only worth showing with a sound to play.
  function anySound() {
    return Object.values(ALERT_KINDS).some((kind) => settings[`sound.${kind}`]);
  }

  // ---------- reading the table ----------

  function norm(text) {
    return String(text ?? '')
      .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '') // bidi marks
      .replace(/[٠-٩]/g, (digit) => ARABIC_DIGITS.indexOf(digit))
      .replace(/\s+/g, ' ') // also NBSP and U+202F
      .trim();
  }

  const validDate = (y, m, d) => (m >= 0 && m <= 11 && d >= 1 && d <= 31 ? { y, m, d } : null);

  // "Oct 6, 2026" as rendered by the portal, or a raw "2026-10-06..." if its formatting failed.
  function parseDate(text) {
    const s = norm(text);
    let m = /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})$/i.exec(s);
    if (m) {
      const month = MONTHS.indexOf(m[1].toLowerCase());
      return month < 0 ? null : validDate(+m[3], month, +m[2]);
    }
    m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(s);
    return m ? validDate(+m[1], +m[2] - 1, +m[3]) : null;
  }

  // "9:00 AM" as rendered by the portal, or a raw "14:30[:00]" if its formatting failed.
  function parseTime(text) {
    const m = /^(\d{1,2}):(\d{2})(?::\d{2})?(?: ?([ap])\.?m\.?| ?([صم]))?$/i.exec(norm(text));
    if (!m) return null;
    let h = +m[1];
    const mi = +m[2];
    const meridiem = m[3] ? m[3].toLowerCase() : { ص: 'a', م: 'p' }[m[4]];
    if (mi > 59) return null;
    if (meridiem) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (meridiem === 'p' ? 12 : 0);
    } else if (h > 23) {
      return null;
    }
    return { h, mi };
  }

  // Column positions from the header labels (English or Arabic UI). Users can hide columns,
  // so positions are looked up on every pass.
  function columnsOf(table) {
    const cols = Object.fromEntries(Object.keys(HEADERS).map((key) => [key, -1]));
    const head = table.tHead?.rows[0];
    if (!head) return cols;
    Array.from(head.cells).forEach((cell, index) => {
      const label = norm(cell.textContent).toLowerCase();
      for (const key of Object.keys(HEADERS)) {
        if (cols[key] < 0 && HEADERS[key].includes(label)) cols[key] = index;
      }
    });
    return cols;
  }

  function idNumber(cell) {
    const m = cell && /\d+/.exec(norm(cell.textContent));
    return m ? Number(m[0]) : null;
  }

  // "58m", "1h 8.5m" or "58.46666666666667m" as rendered by the portal; "N/A" has no value.
  function serviceMinutes(text) {
    const m = /^(?:(\d+(?:\.\d+)?)h)? ?(?:(\d+(?:\.\d+)?)m)?$/i.exec(text || '');
    return m && (m[1] || m[2]) ? (+m[1] || 0) * 60 + (+m[2] || 0) : null;
  }

  function rowInfo(tr, cols, urlDay) {
    const cells = tr.cells;
    // Loading, "No bookings found." and error rows are a single wide cell: leave them alone.
    if (cells.length < 2) {
      return { tr, data: false, ts: null, id: null, text: norm(tr.textContent) };
    }
    let date = cols.date >= 0 ? parseDate(cells[cols.date]?.textContent) : null;
    let time = cols.time >= 0 ? parseTime(cells[cols.time]?.textContent) : null;
    // A column whose header wasn't found: recognise the value by its shape instead.
    if (cols.date < 0 || cols.time < 0) {
      for (const cell of cells) {
        if (!date && cols.date < 0) date = parseDate(cell.textContent);
        if (!time && cols.time < 0) time = parseTime(cell.textContent);
      }
    }
    if (!date) date = urlDay; // date column hidden while viewing a single day
    const ts = date && time ? new Date(date.y, date.m, date.d, time.h, time.mi).getTime() : null;
    const cell = (key) => (cols[key] >= 0 ? cells[cols[key]] || null : null);
    const text = (key) => norm(cell(key)?.textContent) || null;
    const idCell = cells[cols.id >= 0 ? cols.id : 0];
    const bikerCell = cell('biker');
    const status = text('status') || '';
    return {
      tr,
      data: true,
      ts,
      id: idNumber(idCell),
      idCell,
      idText: norm(idCell.textContent),
      bikerCell,
      biker: text('biker'), // name and mobile number: tells two bikers with the same name apart
      bikerName: norm(bikerCell?.querySelector('span')?.textContent) || text('biker'),
      timeCell: cell('time'),
      serviceCell: cell('service'),
      statusText: status,
      cancelled: CANCELLED_RE.test(status),
      done: DONE_RE.test(status),
      initiated: INITIATED_RE.test(status),
      onWay: ON_WAY_RE.test(status),
      reached: REACHED_RE.test(status),
      washing: WASHING_RE.test(status),
      zone: text('zone'),
      serviceText: text('service'),
      service: serviceMinutes(text('service')),
    };
  }

  function bookingTables() {
    const root = document.getElementById('root');
    const tables = Array.from((root || document).querySelectorAll('table'));
    return root ? tables : tables.filter((table) => !table.closest(OVERLAY_SELECTOR));
  }

  const sortValue = (item) => (sort.key === 'time' ? item.ts : item[sort.key]);

  // The chosen column first (rows without a value last, in both directions), then time, then
  // booking number: sorted by biker, each biker's washes follow each other in time order.
  function compareRows(a, b) {
    const va = sortValue(a);
    const vb = sortValue(b);
    if ((va == null) !== (vb == null)) return va == null ? 1 : -1;
    if (va != null) {
      const primary = typeof va === 'string' ? COLLATOR.compare(va, vb) : va - vb;
      if (primary) return sort.dir === 'desc' ? -primary : primary;
    }
    return (
      (a.ts == null) - (b.ts == null) ||
      (a.ts || 0) - (b.ts || 0) ||
      (a.id == null) - (b.id == null) ||
      (a.id || 0) - (b.id || 0) ||
      a.index - b.index
    );
  }

  // Rows only move inside their own <tbody> and are never removed, so React's later
  // insertBefore/removeChild calls still find them where it expects: inside that <tbody>.
  function sortRows(tbody, items) {
    const wanted = items.map((item, index) => ({ ...item, index })).sort(compareRows);
    wanted.forEach((item, position) => {
      const current = tbody.rows[position];
      if (current !== item.tr) tbody.insertBefore(item.tr, current || null);
    });
  }

  // "2/4" next to the biker: the booking's place among that biker's washes of the day, counting
  // every row of the table (hidden ones too) except cancelled ones.
  function markSequence(items) {
    const groups = new Map();
    for (const item of items) {
      if (item.ts == null || !item.biker || item.cancelled) continue;
      const key = `${item.biker}|${ymd(item.ts)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    const places = new Map();
    for (const list of groups.values()) {
      list.sort((a, b) => a.ts - b.ts || (a.id || 0) - (b.id || 0));
      list.forEach((item, index) => places.set(item, [index + 1, list.length]));
    }
    for (const item of items) {
      if (!item.bikerCell) continue;
      // The mobile number under the name: shorter than the name, so the badge after it doesn't
      // widen the column (and the name itself is truncated by the portal when long).
      const spans = item.bikerCell.querySelectorAll('span');
      const target = spans[spans.length - 1] || item.bikerCell;
      const place = places.get(item);
      setValue(target, ATTR_SEQ, place ? place.join('/') : null);
      setValue(target, 'title', place ? TXT.seqTitle(...place) : null);
    }
  }

  // Booking Time and Biker headers sort on click; aria-sort marks the active column.
  function markHeaders(table, cols) {
    const head = table.tHead?.rows[0];
    if (!head) return;
    Array.from(head.cells).forEach((th, index) => {
      const own = OWN_SORT_COLUMNS.find((key) => cols[key] === index) || null;
      setValue(th, ATTR_SORTABLE, own);
      setValue(th, 'tabindex', own ? '0' : null);
      const active = cols[sort.key] === index;
      setValue(th, 'aria-sort', active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : null);
    });
  }

  // [yellow, red] minutes before the booking time (as set), for the statuses whose wash hasn't
  // started: "Initiated" (the biker hasn't set off), "On the Way" and "Reached" (red only).
  function lateLimits(item) {
    if (item.initiated) return [settings.lateYellow, settings.lateRed];
    if (item.onWay) return [settings.onwayYellow, settings.onwayRed];
    if (item.reached) return [settings.reachedRed, settings.reachedRed];
    return null;
  }

  // Off the screen: a finished wash right away, a cancelled one the grace minutes (as set) after
  // its slot. A wash that isn't finished (on the way, washing...) stays, however late. Without a
  // Status column only the time is known, so then it's the grace after the slot for every row.
  function isHidden(item, now, hasStatus) {
    if (!item.data) return false;
    if (item.done) return true;
    const past = item.ts != null && now - item.ts > graceMs();
    return past && (item.cancelled || !hasStatus);
  }

  // Close to or past the booking time and the wash hasn't started: yellow, then red.
  function lateLevel(item, now) {
    const limits = lateLimits(item);
    if (!limits || item.ts == null) return null;
    const left = (item.ts - now) / MINUTE;
    if (left <= limits[1]) return 'red';
    return left <= limits[0] ? 'yellow' : null;
  }

  // The colour of a row (for the bikers panel): its wash timer, or how late it is.
  function rowTone(item, now) {
    if (!item.washing) return lateLevel(item, now);
    return item.start ? washTone(item.start, now) : 'green';
  }

  function lateLabel(item, now) {
    const left = Math.ceil((item.ts - now) / MINUTE);
    if (left > 0) return TXT.minutesLeft(left);
    const late = Math.floor((now - item.ts) / MINUTE);
    return late > 0 ? TXT.minutesLate(late) : TXT.dueNow;
  }

  // ---------- the portal's backend ----------

  // The portal's own request headers, with its login (its cookies). Null while logged out.
  function apiHeaders() {
    const token = cookie('access_token');
    if (!token) return null;
    const headers = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'Accept-Language': cookie('lang') || 'en',
    };
    const provider = cookie('selected_service_provider');
    if (provider) headers['X-Service-Provider-Id'] = provider;
    return headers;
  }

  // A GET the way the portal makes it: the answer's data, or null (logged out, refused,
  // unreachable or too slow). Refusals in a row mean the login expired: the pill says so.
  async function apiGet(path) {
    const headers = apiHeaders();
    if (!headers) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    try {
      const response = await fetch(`${API_BASE}${path}`, {
        headers,
        cache: 'no-store',
        signal: controller.signal,
      });
      apiDenied = response.status === 401 ? apiDenied + 1 : 0;
      if (!response.ok) return null;
      const body = await response.json();
      return body?.data ?? null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  const numberId = (value) => (/^\d+$/.test(String(value ?? '')) ? Number(value) : null);

  // A booking from the backend in the shape rowInfo() reads from the table (without its cells):
  // what the alerts, the colours and the bikers panel work from.
  function apiBooking(raw) {
    const date = parseDate(raw?.bookingDate);
    const time = parseTime(raw?.timeSlotStartTime);
    const status = norm(raw?.status);
    const name = norm(raw?.bikerFirstName);
    const id = numberId(raw?.id);
    return {
      data: true,
      ts: date && time ? new Date(date.y, date.m, date.d, time.h, time.mi).getTime() : null,
      id,
      idText: id == null ? '' : String(id),
      biker: name ? `${name}${norm(raw?.bikerMobile)}` : null, // as the table's cell reads
      bikerName: name || null,
      companyId: norm(raw?.bikerCompanyId) || null,
      statusText: STATUS_LABELS[status] || status,
      cancelled: CANCELLED_RE.test(status),
      done: DONE_RE.test(status),
      initiated: INITIATED_RE.test(status),
      onWay: ON_WAY_RE.test(status),
      reached: REACHED_RE.test(status),
      washing: WASHING_RE.test(status),
      zone: norm(raw?.zoneName) || null,
    };
  }

  // A day's bookings, all of it (PAGE_SIZE a request, like the portal asks), or null when a page
  // couldn't be read.
  async function fetchDay(day) {
    const items = [];
    const seen = new Set();
    let pages = 1;
    for (let number = 1; number <= Math.min(pages, MAX_JOINED_PAGES); number++) {
      const query = `PageNumber=${number}&PageSize=${PAGE_SIZE}&FromDate=${day}&ToDate=${day}`;
      const data = await apiGet(`/Bookings?${query}`);
      if (!Array.isArray(data?.items)) return null;
      pages = Number(data.totalPages) || 1;
      for (const raw of data.items) {
        const item = apiBooking(raw);
        if (item.id == null || seen.has(item.id)) continue; // moved to the next page meanwhile
        seen.add(item.id);
        items.push(item);
      }
    }
    return items;
  }

  // The provider's active bikers and today's leave, as the portal's Bikers page and calendar ask
  // for them: { day, at, bikers: [{ name, zone, companyId }], leave: [companyId or name] }. Kept
  // for every tab (read again on the storage event).
  function savedBikers() {
    if (bikersList === undefined) {
      let saved = null;
      try {
        saved = JSON.parse(prefs.get('bikersList') || 'null');
      } catch {}
      bikersList =
        saved && Array.isArray(saved.bikers) && Array.isArray(saved.leave) ? saved : null;
    }
    return bikersList;
  }

  // Asked with the pill (by any tab), if what's kept is from another day or older than
  // BIKERS_REFRESH_MS; a failed try waits a minute.
  function refreshBikers(now) {
    const saved = savedBikers();
    const fresh = saved && saved.day === ymd(now) && now - saved.at < BIKERS_REFRESH_MS;
    if (fresh || now < nextBikersAt) return;
    nextBikersAt = now + MINUTE;
    fetchBikers()
      .then((list) => {
        if (!list) return;
        bikersList = list;
        prefs.set('bikersList', JSON.stringify(list));
        renderPill();
      })
      .catch(markError);
  }

  async function fetchBikers() {
    const bikers = [];
    let pages = 1;
    for (let number = 1; number <= Math.min(pages, MAX_JOINED_PAGES); number++) {
      const data = await apiGet(`/Bikers?PageNumber=${number}&PageSize=50&Status=1`); // 1: Active
      if (!Array.isArray(data?.items)) return null;
      pages = Number(data.totalPages) || 1;
      for (const raw of data.items) {
        const name = norm(raw?.name);
        if (name)
          bikers.push({ name, zone: norm(raw?.zone) || null, companyId: norm(raw?.companyId) });
      }
    }
    const away = await apiGet('/calendar/bikers-on-vacation');
    const leave = (Array.isArray(away?.today) ? away.today : [])
      .map((raw) => norm(raw?.companyId) || norm(raw?.bikerName))
      .filter(Boolean);
    const now = Date.now();
    return { day: ymd(now), at: now, bikers, leave };
  }

  // The bikers button's count: the active bikers, and how many of them are on leave today.
  function activeBikers(now) {
    const saved = savedBikers();
    if (!saved) return { count: 0, onLeave: 0 };
    const away = new Set(saved.day === ymd(now) ? saved.leave : []);
    const onLeave = saved.bikers.filter((b) => away.has(b.companyId) || away.has(b.name)).length;
    return { count: saved.bikers.length, onLeave };
  }

  // The bikers button: "البايكرية · 14 نشط" once the active bikers have been read.
  function markBikersButton(p, now) {
    refreshBikers(now);
    const { count, onLeave } = activeBikers(now);
    setText(p.bikersButton, count ? TXT.bikersActive(count) : TXT.bikers);
    setValue(p.bikersButton, 'title', count ? TXT.activeTitle(count, onLeave) : null);
  }

  // The panel's last part: the active bikers with no wash on the day it shows (those whose only
  // bookings were cancelled too), free ones first, then those on leave, each by name.
  function idleBikers(summaries, now) {
    const saved = savedBikers();
    if (!saved || saved.day !== ymd(now)) return [];
    const busy = new Set(summaries.map((biker) => norm(biker.name).toLowerCase()));
    const away = new Set(saved.leave);
    return saved.bikers
      .filter((biker) => !busy.has(biker.name.toLowerCase()))
      .map((biker) => ({
        name: biker.name,
        zone: biker.zone,
        leave: away.has(biker.companyId) || away.has(biker.name),
      }))
      .sort((a, b) => a.leave - b.leave || COLLATOR.compare(a.name, b.name));
  }

  // The pill's average: all the day's washes, the cancelled ones too (the summary's count), per
  // biker working that day, those with washes and the free active ones (not those on leave). Null
  // with nothing to divide.
  function washAverage(washes, summaries, idleList) {
    const free = idleList.filter((biker) => !biker.leave).length;
    const busy = summaries.length;
    if (!washes || !(busy + free)) return null;
    const value = Math.round((washes / (busy + free)) * 10) / 10; // 2.6, or 3 for 3.0
    return { value, washes, busy, free, leave: idleList.length - free };
  }

  // "متوسط غسلات البايكر: 2.6" next to the bikers button, how it's counted in its title.
  function markAverage(p, average) {
    p.average.hidden = !average;
    if (!average) return;
    setText(p.averageText, TXT.average(average.value));
    setValue(p.averageText, 'title', TXT.averageTitle(average));
  }

  // ---------- washes in progress ----------

  // When each wash started, by booking number: { at, exact, saved }. Exact is the start of the
  // service from the booking's details; until those are read it's when this browser first saw
  // the booking washing. Kept in memory (the storage can be blocked) and in the storage for the
  // other tabs and the next loads; an entry is forgotten a day after it was saved.
  function loadWashStarts() {
    try {
      const starts = JSON.parse(prefs.get('washStarts') || '{}');
      return starts && typeof starts === 'object' ? starts : {};
    } catch {
      return {};
    }
  }

  function setWashStart(id, start, now) {
    washStarts[id] = start;
    const all = loadWashStarts(); // what the other tabs saved meanwhile
    for (const [key, mine] of Object.entries(washStarts)) {
      const theirs = all[key];
      if (!theirs?.exact && (mine.exact || !(theirs?.at <= mine.at))) all[key] = mine;
    }
    for (const [key, entry] of Object.entries(all)) {
      if (!(now - entry?.saved < WASH_KEEP_MS)) delete all[key];
    }
    washStarts = all;
    prefs.set('washStarts', JSON.stringify(all));
  }

  function washStart(item, now) {
    washStarts ??= loadWashStarts();
    let start = washStarts[item.id];
    if (!start) {
      start = { at: now, exact: false, saved: now };
      setWashStart(item.id, start, now);
    }
    if (!start.exact) requestStart(item.id);
    return start;
  }

  // Reads the exact start in the background, then redraws. Asked at most every API_RETRY_MS per
  // booking: a failure keeps the first-seen time until the next try.
  function requestStart(id) {
    const last = startRequests.get(id);
    if (last != null && Date.now() - last < API_RETRY_MS) return;
    startRequests.set(id, Date.now());
    fetchStart(id)
      .then((at) => {
        if (at == null) return;
        const now = Date.now();
        setWashStart(id, { at, exact: true, saved: now }, now);
        if (onList()) safe(applyAll);
      })
      .catch(() => {});
  }

  // The request the portal's "View Details" makes: only the start of the service is kept.
  async function fetchStart(id) {
    const data = await apiGet(`/Bookings/${id}`);
    const value = data?.timeline?.startServiceTime;
    const at = value ? new Date(value).getTime() : NaN; // parsed like the portal shows it
    return Number.isFinite(at) && at <= Date.now() + MINUTE ? at : null;
  }

  // A wash's colour without asking or saving anything (the tabs that show what another one saw).
  function itemTone(item, now) {
    if (!item.washing) return lateLevel(item, now);
    washStarts ??= loadWashStarts();
    const start = washStarts[item.id];
    return start ? washTone(start, now) : 'green';
  }

  // Green while washing, then yellow and red after the minutes set.
  function washTone(start, now) {
    const minutes = (now - start.at) / MINUTE;
    if (minutes >= settings.washRed) return 'red';
    return minutes >= settings.washYellow ? 'yellow' : 'green';
  }

  // The washing row's colour and timer, also run every second between the passes.
  function markWashing(item, start, now) {
    setValue(item.tr, ATTR_TONE, washTone(start, now));
    const time = inner(item.timeCell);
    if (!time) return;
    setValue(time, ATTR_NOTE, TXT.washing(stopwatch(now - start.at), start.exact));
    setValue(time, 'title', TXT.washTitle(fmtTime(start.at), start.exact));
  }

  function tickWashing(now) {
    for (const { item, start } of washingRows) {
      if (item.tr.isConnected) markWashing(item, start, now);
    }
  }

  // Per row: day summary counts, colour and the line under the time, rounded service time.
  function markRow(item, now, counts, washing) {
    if (!item.data) return;
    counts.total++;
    if (item.cancelled) counts.cancelled++;
    else if (item.done) counts.done++;
    else counts.remaining++;
    const time = inner(item.timeCell);
    if (item.washing && item.id != null) {
      const start = washStart(item, now);
      item.start = start;
      washing.push({ item, start });
      markWashing(item, start, now);
      item.tone = washTone(start, now);
    } else {
      item.tone = lateLevel(item, now);
      setValue(item.tr, ATTR_TONE, item.tone);
      if (time) {
        setValue(time, ATTR_NOTE, item.tone ? lateLabel(item, now) : null);
        setValue(time, 'title', null);
      }
    }
    if (item.tone) counts[item.tone]++;
    const service = inner(item.serviceCell);
    if (service) {
      const rounded = item.service == null ? null : fmtMinutes(item.service);
      setValue(service, ATTR_SERVICE, rounded && rounded !== item.serviceText ? rounded : null);
    }
  }

  // The filters (URL params) the table was loaded with: a booking is only "new" compared with
  // earlier loads of the same view, never because a date, filter or page changed.
  function viewKey() {
    const params = new URLSearchParams(location.search);
    if (!params.has('page')) params.set('page', '1');
    return [...params]
      .map(([key, value]) => `${key}=${value}`)
      .sort()
      .join('&');
  }

  // Bookings that weren't in this view at its earlier loads (this tab): "new" for the minutes set,
  // plus one Windows notification per batch. The first table seen for a view
  // (or its "No bookings found." row) is only recorded. Returns how many rows are new.
  // `joinedLate`: the table just grew from one page of several to the whole day (page.js came in
  // after the portal's first request): what the other pages bring was there all along, not new.
  function markNew(items, now, joinedLate) {
    const bookings = items.filter((item) => item.data && item.id != null);
    const storeKey = `seen:${viewKey()}`;
    let seen = null;
    try {
      seen = JSON.parse(store.get(storeKey) || 'null');
    } catch {}
    if (!seen) {
      const empty = items.length === 1 && EMPTY_RE.test(items[0].text || '');
      if (!bookings.length && !empty) return 0; // loading or error row: nothing to record yet
      seen = Object.fromEntries(bookings.map((item) => [item.id, 0]));
      store.set(storeKey, JSON.stringify(seen));
    }
    const fresh = bookings.filter((item) => !(item.id in seen));
    if (fresh.length) {
      for (const item of fresh) seen[item.id] = joinedLate ? 0 : now;
      store.set(storeKey, JSON.stringify(seen));
      if (!joinedLate) alertOnce('new', 'swx:new-bookings', fresh, bookingLine);
    }
    let count = 0;
    for (const item of bookings) {
      const isNew = seen[item.id] > 0 && now - seen[item.id] < badgeMs();
      if (isNew) count++;
      setFlag(inner(item.idCell), ATTR_NEW, isNew);
    }
    return count;
  }

  // Bookings that were cancelled since the earlier loads of this view (this tab): "ألغي" for the
  // minutes set, plus one Windows notification per batch, like the new ones. A booking seen
  // for the first time (the first table of a view, or a new booking) is only recorded.
  function markCancelled(items, now) {
    const bookings = items.filter((item) => item.data && item.id != null);
    if (!bookings.length) return; // loading or error row: nothing to compare yet
    const storeKey = `cancel:${viewKey()}`;
    let known = null;
    try {
      known = JSON.parse(store.get(storeKey) || 'null');
    } catch {}
    known ||= {};
    const fresh = [];
    let changed = false;
    for (const item of bookings) {
      const was = known[item.id];
      const cancelled = item.cancelled ? 1 : 0;
      if (was && was.c === cancelled) continue;
      known[item.id] = was && cancelled ? { c: 1, at: now } : { c: cancelled };
      if (was && cancelled) fresh.push(item);
      changed = true;
    }
    if (changed) store.set(storeKey, JSON.stringify(known));
    alertOnce('cancel', 'swx:cancelled', fresh, cancelLine);
    for (const item of bookings) {
      const at = known[item.id]?.at;
      setFlag(inner(item.idCell), ATTR_CANCELLED, at > 0 && now - at < badgeMs());
    }
  }

  const cancelLine = (item) => `${bookingLine(item)} — ${item.statusText}`;

  // Bookings that turned red (late, or washing too long): one notification with the beep per
  // batch, once per booking for being late and once for a long wash (by any tab, see
  // alertOnce). Today's bookings only. `path`: where clicking the notification goes.
  function alertRed(items, now, path = null) {
    if (!alertWanted('swx:red-alert')) return;
    const today = ymd(now);
    const red = items.filter(
      (item) => item.tone === 'red' && item.id != null && item.ts != null && ymd(item.ts) === today,
    );
    const reason = (item) =>
      item.washing && item.start
        ? TXT.washing(stopwatch(now - item.start.at), item.start.exact)
        : `${item.statusText} · ${lateLabel(item, now)}`;
    const line = (item) => `${bookingLine(item, false)} — ${reason(item)}`;
    const kind = (item) => (item.washing ? 'wash' : 'late');
    alertOnce(kind, 'swx:red-alert', red, line, path);
  }

  // "3:15 PM · Kawsar Hosain (1986) · Wurood · B-5583962"
  function bookingLine(item, withId = true) {
    const time = item.ts == null ? null : fmtTime(item.ts);
    return [time, item.bikerName, item.zone, withId ? item.idText : null]
      .filter(Boolean)
      .join(' · ');
  }

  // ---------- alerts given, shared by the portal's tabs ----------

  // The alerts given by every tab of the portal: { "late:123": when }. A booking is told once per
  // kind (new, cancel, late, wash), whoever saw it first: this list, the watcher (another page) or
  // another tab. Also kept in memory, should the storage be blocked.
  function loadAlerted() {
    let saved = null;
    try {
      saved = JSON.parse(prefs.get('alerted') || 'null');
    } catch {}
    return { ...alertedMemory, ...(saved && typeof saved === 'object' ? saved : {}) };
  }

  // What the tabs share is read and written by one of them at a time (Web Locks, see LOCKS).
  function exclusive(fn) {
    if (!LOCKS) return safe(fn);
    LOCKS.request('swx-shared', () => safe(fn)).catch(markError);
  }

  // In exclusive(): the items not told yet as `kind` (a name, or one per item), now marked told.
  function claim(kind, items, now) {
    if (!items.length) return items;
    const alerted = loadAlerted();
    const key = (item) => `${typeof kind === 'function' ? kind(item) : kind}:${item.id}`;
    const fresh = items.filter((item) => !(key(item) in alerted));
    if (!fresh.length) return fresh;
    for (const item of fresh) alerted[key(item)] = now;
    for (const [entry, at] of Object.entries(alerted)) {
      if (!(now - at < ALERTED_KEEP_MS)) delete alerted[entry];
    }
    alertedMemory = alerted;
    prefs.set('alerted', JSON.stringify(alerted));
    return fresh;
  }

  // With its notification and its sound both turned off (the settings), an alert isn't given, nor
  // taken as given: turned on again, it tells what's still to tell (a booking still red).
  function alertOnce(kind, type, items, lineOf, path = null) {
    if (!items.length || !alertWanted(type)) return;
    exclusive(() => {
      const fresh = claim(kind, items, Date.now());
      if (fresh.length) notify(type, fresh, lineOf, path);
    });
  }

  // background.js turns this into the sound and the Windows notification, as set (clicking it
  // brings the tab forward, at `path` if given). Without the extension (the phone userscript, or
  // after the extension was reloaded) the page does what it can.
  function notify(type, items, lineOf, path = null) {
    const { notification, sound } = alertSettings(type);
    const lines = [...items]
      .sort((a, b) => (a.ts ?? Infinity) - (b.ts ?? Infinity))
      .map((item) => lineOf(item)); // map(lineOf) would pass the index as bookingLine's withId
    try {
      if (globalThis.chrome?.runtime?.id) {
        const message = { type, count: items.length, lines, sound, notification, path };
        chrome.runtime.sendMessage(message)?.catch?.(() => {});
        return;
      }
    } catch {}
    pageAlert(type, items.length, lines, sound, notification, path).catch(markError);
  }

  // ---------- sounds and notifications without the extension (phones) ----------

  // Each alert's sound, by its kind in the settings.
  const ALERT_SOUNDS = { new: 'new', cancel: 'cancel', red: 'red', action: 'red' };

  // The sound plays when the browser lets the page play one (on Android: autoplay allowed for the
  // site in Firefox, or a tap since the page loaded), and the notification shows in the phone's
  // bar if the site may send them; each only if turned on.
  async function pageAlert(type, count, lines, sound, notification, path) {
    if (!PAGE_SOUNDS) return;
    const played = sound ? await playSound(ALERT_SOUNDS[ALERT_KINDS[type]]) : false;
    if (!notification || globalThis.Notification?.permission !== 'granted') return;
    const shown = lines.slice(0, 4);
    try {
      const note = new Notification(TXT.alertTitles[type](count), {
        body: shown.join('\n') + (count > shown.length ? `\n+${count - shown.length}` : ''),
        lang: 'ar',
        dir: 'rtl',
        // Our sound instead of the phone's, not both (the phone's when ours couldn't play), and
        // none with the sound turned off.
        silent: sound ? played : true,
      });
      note.onclick = () => {
        window.focus();
        if (path) goTo(path);
      };
    } catch {} // some phone browsers only take notifications from a service worker
  }

  // To another page of the portal: in place where its router follows the address (the phone
  // version, which runs in the page's own world, keeps its permission to play sound that way),
  // else a new load.
  function goTo(path) {
    if (location.pathname.replace(/\/$/, '') === path) return;
    if (PAGE_WORLD) history.pushState(history.state, '', path);
    else location.assign(path);
  }

  // One <audio> per sound, played again for every alert: Safari on the iPhone lets a page play an
  // element only after a tap has started or loaded that very element, and then for as long as the
  // page lives (a new element per alert would be refused every time).
  function player(name) {
    players[name] ||= new Audio(PAGE_SOUNDS[name]);
    return players[name];
  }

  function playSound(name) {
    const audio = player(name);
    if (audio.currentTime) audio.currentTime = 0; // from the start if it played before
    return audio.play().then(
      () => (setSoundState('on'), true),
      () => (setSoundState('blocked'), false),
    );
  }

  // What the browser says before anything plays: Firefox can tell, the others can't (null).
  function autoplayPolicy() {
    try {
      return navigator.getAutoplayPolicy?.('mediaelement') || null;
    } catch {
      return null;
    }
  }

  // Every second: the button goes as soon as the browser's answer turns to "allowed" (Firefox on
  // Android once the app has answered, or after a tap anywhere on the page), and shows if it
  // still says no after ASK_AUTOPLAY_MS. Only a change of answer hides it: a sound that failed
  // for another reason keeps it up.
  function checkAutoplay(now) {
    if (!PAGE_SOUNDS) return;
    const policy = autoplayPolicy();
    if (policy === 'allowed' && soundPolicy !== 'allowed') setSoundState('on');
    else if (soundState === 'asking' && now >= askAutoplayUntil) setSoundState('blocked');
    soundPolicy = policy;
  }

  function setSoundState(state) {
    if (soundState === state) return;
    soundState = state;
    renderPill();
  }

  // The pill's 🔊 button: the tap lets this page play sound for as long as it stays open (the
  // sounds are made and loaded during the tap, for Safari), and is the moment to ask for
  // notifications. With autoplay allowed for the site (Firefox), no tap is needed at all. It
  // plays the first alert sound still turned on (see the settings).
  function enableSound() {
    players = {};
    for (const name of Object.keys(PAGE_SOUNDS)) player(name).load();
    const kind = Object.values(ALERT_KINDS).find((on) => settings[`sound.${on}`]);
    playSound(ALERT_SOUNDS[kind] || 'new');
    if (globalThis.Notification?.permission === 'default') {
      Notification.requestPermission()?.catch?.(() => {});
    }
  }

  // "🔴 2 · " before the tab's title while there are red bookings, so they show from the other
  // tabs too ("⚠ 5 · " on the Daily Operations page: the bookings it lists).
  function markTitle(count, mark = '🔴') {
    const base = document.title.replace(TITLE_PREFIX_RE, '');
    const title = count ? `${mark} ${count} · ${base}` : base;
    if (document.title !== title) document.title = title;
  }

  // What a biker is busy with: the wash being washed, else the customer reached, else the one on
  // the way to. Free otherwise.
  const ACTIVE = [(item) => item.washing, (item) => item.reached, (item) => item.onWay];

  function activity(item, now) {
    const tone = rowTone(item, now);
    if (item.washing) {
      const minutes = item.start ? Math.floor((now - item.start.at) / MINUTE) : 0;
      return { text: TXT.washingFor(minutes), zone: item.zone, note: null, tone };
    }
    const text = item.reached ? TXT.reachedNow : TXT.onWayNow;
    const note = item.ts == null ? null : lateLabel(item, now);
    return { text, zone: item.zone, note, tone };
  }

  // The bikers panel: per biker, washes done and left (cancelled ones don't count), what they're
  // doing now and their next wash, and the remaining list as text to copy. Bikers with a wash
  // coming up first.
  function summarizeBikers(items, now) {
    const byBiker = new Map();
    for (const item of items) {
      if (!item.data || !item.biker || item.cancelled) continue;
      const biker = byBiker.get(item.biker) || { name: item.bikerName, done: 0, left: [] };
      byBiker.set(item.biker, biker);
      if (item.done) biker.done++;
      else biker.left.push(item);
    }
    return [...byBiker.values()]
      .map(({ name, done, left }) => {
        left.sort((a, b) => (a.ts ?? Infinity) - (b.ts ?? Infinity) || (a.id || 0) - (b.id || 0));
        const when = (item) => (item.ts == null ? '—' : fmtTime(item.ts));
        const active = ACTIVE.reduce((found, test) => found || left.find(test), null);
        const upcoming = left.find((item) => item !== active);
        return {
          name,
          done,
          left: left.length,
          nextAt: left[0]?.ts ?? null,
          doing: active
            ? activity(active, now)
            : { text: left.length ? TXT.idle : TXT.allDone, tone: 'idle' },
          upcoming: upcoming && {
            detail: [when(upcoming), upcoming.zone].filter(Boolean).join(' · '),
            tone: rowTone(upcoming, now),
          },
          copy: [
            TXT.copyHeader(name),
            ...left.map(
              (item, i) =>
                `${i + 1}) ${[when(item), item.zone, item.idText].filter(Boolean).join(' - ')}`,
            ),
          ].join('\n'),
        };
      })
      .sort(
        (a, b) =>
          (a.left ? 0 : 1) - (b.left ? 0 : 1) ||
          (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity) ||
          COLLATOR.compare(a.name, b.name),
      );
  }

  function applyAll() {
    if (!licenseActive) return; // the table stays as the portal shows it
    const now = Date.now();
    lastApplyAt = now;
    const from = param('fromDate');
    const urlDay = from && from === param('toDate') ? parseDate(from) : null;
    const next = emptyStats();
    const nextWashing = [];
    let nextBikers = [];
    const otherPages = hasOtherPages(); // more than a page today: the rest isn't on screen
    const shown = []; // the bookings on screen, for the portal's other tabs (see shareList)
    // This view seen as one page of several, now as the whole day: its pages were joined late.
    const partialKey = `partial:${viewKey()}`;
    const joinedLate = !otherPages && store.get(partialKey) === '1';
    for (const table of bookingTables()) {
      const tbody = table.tBodies[0];
      if (!tbody) continue;
      const cols = columnsOf(table);
      markHeaders(table, cols);
      const items = Array.from(tbody.rows, (tr) => rowInfo(tr, cols, urlDay));
      markSequence(items);
      const hasStatus = cols.status >= 0;
      let rows = 0;
      let parsed = 0;
      let past = 0;
      for (const item of items) {
        const hidden = isHidden(item, now, hasStatus);
        setFlag(item.tr, ATTR_PAST, hidden);
        markRow(item, now, next, nextWashing);
        if (item.data) rows++;
        if (item.ts != null) parsed++;
        if (hidden) past++;
      }
      next.fresh += markNew(items, now, joinedLate);
      markCancelled(items, now);
      alertRed(items, now);
      if (parsed) sortRows(tbody, items);
      if (table.parentElement) {
        const allHidden = rows > 0 && past === rows;
        const empty = otherPages ? TXT.noUpcomingHere : TXT.noUpcoming;
        setValue(table.parentElement, ATTR_EMPTY, allHidden ? empty : null);
      }
      next.rows += rows;
      next.parsed += parsed;
      next.past += past;
      nextBikers = nextBikers.concat(summarizeBikers(items, now));
      for (const item of items) if (item.data && item.id != null) shown.push(item);
    }
    if (shown.length && listCoversDay()) shareList(shown, now);
    if (next.rows) {
      // Only a table with bookings says so (not the portal's loading row).
      if (otherPages) store.set(partialKey, '1');
      else if (joinedLate) store.del(partialKey);
    }
    stats = next;
    bikers = nextBikers;
    washingRows = nextWashing;
    markTitle(next.red);
    observer?.takeRecords(); // our own writes must not trigger another pass
    renderPill();
  }

  // ---------- watching from any page ----------

  // The day the watcher follows: the list's "today", which turns the grace minutes after midnight.
  const watchDay = () => ymd(Date.now() - graceMs());

  // The list on screen shows the watched day, all of it (no filter, no other page): it sees (and
  // tells) everything itself.
  const DAY_VIEW_PARAMS = ['fromDate', 'toDate', 'pageSize', 'page'];
  function listCoversDay() {
    const day = watchDay();
    if (!onList() || param('fromDate') !== day || param('toDate') !== day) return false;
    // (Spread rather than keys(): Firefox's content scripts can't iterate what keys() returns.)
    const keys = [...new URLSearchParams(location.search)].map(([key]) => key);
    return keys.every((key) => DAY_VIEW_PARAMS.includes(key)) && !hasOtherPages();
  }

  // The watched day's bookings as last seen by any tab: { day, ids: { id: [cancelled 0/1, when
  // first seen (0: there from the first look)] } }. The watcher tells what's new or cancelled
  // since, whichever tab saw it before.
  function loadDay(day) {
    let saved = null;
    try {
      saved = JSON.parse(prefs.get('watchDay') || 'null');
    } catch {}
    return saved?.day === day && saved.ids && typeof saved.ids === 'object' ? saved.ids : null;
  }

  // Records the day's bookings; `alert`: tells the new and cancelled ones (the watcher; the list
  // tells them itself). The day's first look is only recorded.
  function noteDay(day, items, alert) {
    exclusive(() => {
      const now = Date.now();
      const known = loadDay(day);
      const ids = known || {};
      const fresh = [];
      const cancelled = [];
      for (const item of items) {
        const was = ids[item.id];
        const flag = item.cancelled ? 1 : 0;
        if (!Array.isArray(was)) {
          ids[item.id] = [flag, known ? now : 0];
          if (known) fresh.push(item);
        } else if (was[0] !== flag) {
          ids[item.id] = [flag, was[1]];
          if (flag) cancelled.push(item);
        }
      }
      prefs.set('watchDay', JSON.stringify({ day, ids }));
      if (!alert) return;
      if (alertWanted('swx:new-bookings')) {
        const told = claim('new', fresh, now);
        if (told.length) notify('swx:new-bookings', told, bookingLine, LIST_PATH);
      }
      if (alertWanted('swx:cancelled')) {
        const gone = claim('cancel', cancelled, now);
        if (gone.length) notify('swx:cancelled', gone, cancelLine, LIST_PATH);
      }
    });
  }

  // What the other pages show (the short pill, the title): { day, itemsAt, items, actionsAt,
  // actions, denied }, from the watching tab or a tab with the list. Read again when another tab
  // writes it (onStorage).
  const SHARED_FIELDS = ['id', 'idText', 'ts', 'biker', 'bikerName', 'zone', 'statusText'];
  const SHARED_FLAGS = ['cancelled', 'done', 'initiated', 'onWay', 'reached', 'washing'];
  const sharedItem = (item) => ({
    ...Object.fromEntries(SHARED_FIELDS.map((key) => [key, item[key] ?? null])),
    ...Object.fromEntries(SHARED_FLAGS.map((key) => [key, Boolean(item[key])])),
  });

  function sharedWatch() {
    if (!watchCache) {
      try {
        watchCache = JSON.parse(prefs.get('watch') || 'null');
      } catch {}
      if (!watchCache || typeof watchCache !== 'object') watchCache = {};
    }
    return watchCache;
  }

  function share(part) {
    watchCache = { ...sharedWatch(), ...part };
    prefs.set('watch', JSON.stringify(watchCache));
  }

  // The list showing the watched day tells the other tabs what it shows (when it changes, and
  // every SHARE_MS so they know it's still current).
  function shareList(items, now) {
    const signature = items.map((item) => `${item.id}:${item.statusText}`).join('|');
    if (signature === lastShare.signature && now - lastShare.at < SHARE_MS) return;
    lastShare = { at: now, signature };
    const day = watchDay();
    noteDay(day, items, false);
    share({ day, itemsAt: now, items: items.map(sharedItem) });
  }

  // One tab watches for all the portal's tabs: the first to ask holds the lock until it closes,
  // then the next one takes over. Without Web Locks every tab watches (alertOnce still gives each
  // alert once). Whatever the settings, which can change meanwhile.
  function startWatch() {
    if (!LOCKS) {
      watchLeader = true;
      return;
    }
    LOCKS.request('swx-watch', () => {
      watchLeader = true;
      return new Promise(() => {}); // held for as long as the page lives
    }).catch(markError);
  }

  // Every second: the Daily Operations lists every ACTIONS_WATCH_MS (their alert as set, their
  // count in that page's title either way), the day's bookings every WATCH_MS (with the alerts on
  // the other pages turned on, unless the list on screen shows them), the red ones every REAPPLY_MS.
  function tickWatch(now) {
    if (!watchLeader) return;
    if (!actionsBusy && now >= nextActionsAt) {
      nextActionsAt = now + ACTIONS_WATCH_MS;
      actionsBusy = true;
      watchActions()
        .catch(markError)
        .finally(() => (actionsBusy = false));
    }
    if (!settings.allPages || listCoversDay()) {
      watchItems = null; // turned off, or the list on screen has them
    } else if (!watchBusy && now >= nextWatchAt) {
      nextWatchAt = now + WATCH_MS;
      watchBusy = true;
      watchBookings()
        .catch(markError)
        .finally(() => (watchBusy = false));
    } else if (watchItems && now - lastRedCheckAt >= REAPPLY_MS) {
      checkRed(now);
    }
  }

  async function watchBookings() {
    const day = watchDay();
    const items = await fetchDay(day);
    share({ denied: apiDenied >= 2 });
    if (!items || !licenseActive || listCoversDay()) return; // the next try in WATCH_MS
    watchItems = items;
    noteDay(day, items, true);
    share({ day, itemsAt: Date.now(), items: items.map(sharedItem) });
    checkRed(Date.now());
  }

  function checkRed(now) {
    lastRedCheckAt = now;
    for (const item of watchItems) {
      if (item.washing && item.id != null) item.start = washStart(item, now);
      item.tone = rowTone(item, now);
    }
    alertRed(watchItems, now, LIST_PATH);
  }

  // The Daily Operations lists: the bookings the portal says need something done now, read from
  // the backend whatever the page (the portal's own page stops asking while its tab is hidden).
  // A booking entering one is told once, like a red one: one alert for being late (the first
  // three lists), one for a long wash (the last).
  async function watchActions() {
    const lists = await Promise.all(ACTIONS.map(({ kind }) => apiGet(`/DailyActions/${kind}`)));
    if (!licenseActive || lists.some((list) => !Array.isArray(list))) return;
    const now = Date.now();
    const actions = {};
    const all = [];
    ACTIONS.forEach(({ kind, alert }, index) => {
      actions[kind] = lists[index].map((raw) => actionItem(raw, kind, alert, now));
      all.push(...actions[kind].filter((item) => item.id != null));
    });
    share({ actionsAt: now, actions });
    alertOnce((item) => item.alert, 'swx:action-needed', all, actionLine, OPS_PATH);
  }

  function actionItem(raw, kind, alert, now) {
    const id = numberId(raw?.bookingID);
    const day = parseDate(ymd(now));
    const time = parseTime(raw?.startBookingTime);
    return {
      id,
      idText: id == null ? '' : `#${id}`,
      ts: time ? new Date(day.y, day.m, day.d, time.h, time.mi).getTime() : null,
      bikerName: norm(raw?.bikerName) || null,
      kind,
      alert,
    };
  }

  const actionLine = (item) => `${TXT.actionNames[item.kind]} — ${bookingLine(item)}`;

  // What the short pill and the title show away from the list: the shared bookings and Daily
  // Operations lists, if current. Null when there's nothing to show.
  function watchView(now) {
    const watch = sharedWatch();
    const fresh = (at) => Number.isFinite(at) && now - at < WATCH_FRESH_MS;
    const items =
      watch.day === watchDay() && fresh(watch.itemsAt) && Array.isArray(watch.items)
        ? watch.items.map((item) => ({ ...item, data: true }))
        : null;
    const actions = fresh(watch.actionsAt) && watch.actions ? watch.actions : null;
    const denied = apiDenied >= 2 || watch.denied === true;
    if (!items && !actions && !denied) return null;
    const counts = emptyStats();
    for (const item of items || []) {
      counts.total++;
      if (item.cancelled) counts.cancelled++;
      else if (item.done) counts.done++;
      else counts.remaining++;
      if (item.cancelled || item.done) continue;
      item.tone = itemTone(item, now);
      if (item.washing) item.start = (washStarts ??= loadWashStarts())[item.id] || null;
      if (item.tone) counts[item.tone]++;
    }
    const seen = loadDay(watchDay()) || {};
    counts.fresh = (items || []).filter((item) => {
      const first = seen[item.id]?.[1];
      return first > 0 && now - first < badgeMs();
    }).length;
    const waiting = actions
      ? Object.values(actions).reduce((sum, list) => sum + list.length, 0)
      : 0;
    return { items, counts, waiting, denied };
  }

  // ---------- Daily Operations ----------

  // The portal's four lists of bookings to act on. On each card: how late it is (from its time),
  // its colour, the latest first (by CSS order, so React's nodes stay where it put them), and call
  // and WhatsApp links next to the biker's number.
  function applyOps() {
    if (!licenseActive) return;
    const now = Date.now();
    const day = parseDate(ymd(now));
    for (const list of Array.from(document.querySelectorAll('#root [data-slot="card-content"]'))) {
      const cards = Array.from(list.children).filter((el) =>
        el.matches('.cursor-pointer.border-l-4'),
      );
      setFlag(list, ATTR_OPS, cards.length > 0);
      const items = cards.map((card) => opsCard(card, day));
      items.sort((a, b) => (a.ts ?? Infinity) - (b.ts ?? Infinity) || (a.id ?? 0) - (b.id ?? 0));
      items.forEach((item, order) => {
        if (item.card.style.order !== String(order)) item.card.style.order = String(order);
        const tone =
          item.ts == null
            ? null
            : now >= item.ts
              ? 'red'
              : item.ts - now <= SOON_MS
                ? 'yellow'
                : null;
        setValue(item.card, ATTR_TONE, tone);
        if (item.time)
          setValue(item.time, ATTR_NOTE, item.ts == null ? null : lateLabel(item, now));
        addContact(item);
      });
    }
    observer?.takeRecords(); // our own writes must not trigger another pass
  }

  // A card: "#123" and its time on top, then the biker's name, then the number.
  function opsCard(card, day) {
    const clock = card.querySelector('svg.lucide-clock');
    const phone = card.querySelector('svg.lucide-phone');
    const time = parseTime(clock?.nextElementSibling?.textContent);
    return {
      card,
      id: numberId(norm(card.querySelector('span')?.textContent).replace(/^#/, '')),
      ts: time ? new Date(day.y, day.m, day.d, time.h, time.mi).getTime() : null,
      time: clock?.parentElement || null, // the note goes after the time, on the same line
      phoneRow: phone?.parentElement || null,
      phone: norm(phone?.nextElementSibling?.textContent),
    };
  }

  // Once per card and number: React keeps the nodes it didn't make, and a card it draws again
  // gets them back on the next pass. A click on them doesn't open the booking, as one on the card
  // does.
  function addContact(item) {
    const row = item.phoneRow;
    if (!row) return;
    const number = saudiNumber(item.phone);
    let box = row.querySelector(':scope > .swx-contact');
    if (box && box.dataset.number === number) return;
    box?.remove();
    if (!number) return;
    box = make('span', 'swx-contact');
    box.dataset.number = number;
    const call = make('a', 'swx-call', TXT.call);
    call.href = `tel:+${number}`;
    call.title = TXT.callTitle(item.phone);
    const chat = make('a', 'swx-chat', TXT.whatsapp);
    chat.href = `https://wa.me/${number}`;
    chat.target = '_blank';
    chat.rel = 'noopener noreferrer';
    chat.title = TXT.whatsappTitle(item.phone);
    for (const link of [call, chat]) {
      link.addEventListener('click', (event) => event.stopPropagation());
    }
    box.append(call, chat);
    row.append(box);
  }

  // "0551234567", "551234567" or "+966 55 123 4567" → "966551234567"; null if not a mobile.
  function saudiNumber(text) {
    const m = /^(?:00966|966|0)?(5\d{8})$/.exec(norm(text).replace(/\D/g, ''));
    return m ? `966${m[1]}` : null;
  }

  // ---------- sorting ----------

  // The chosen order lives in sessionStorage so it survives the automatic reloads of this tab.
  function loadSort() {
    const [key, dir] = (store.get('sort') || '').split(':');
    return SORT_KEYS.includes(key) && (dir === 'asc' || dir === 'desc')
      ? { key, dir }
      : { ...DEFAULT_SORT };
  }

  const isDefaultSort = () => sort.key === DEFAULT_SORT.key && sort.dir === DEFAULT_SORT.dir;

  function setSort(key, dir) {
    sort = { key, dir };
    if (isDefaultSort()) store.del('sort');
    else store.set('sort', `${key}:${dir}`);
    applyAll();
  }

  // Same column again flips the direction; another column starts ascending.
  function toggleSort(key) {
    setSort(key, sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc');
  }

  const sortableHeader = (target) =>
    target instanceof Element ? target.closest(`#root thead th[${ATTR_SORTABLE}]`) : null;

  // The portal's own Asc/Desc column menu: its result would be undone by the next pass, so the
  // choice becomes the extension's order instead. "Hide" is left to the portal.
  function sortFromMenu(item) {
    const dir = { asc: 'asc', desc: 'desc' }[norm(item.textContent).toLowerCase()];
    const th = document.querySelector('#root thead button[aria-expanded="true"]')?.closest('th');
    if (!dir || !th) return;
    const label = norm(th.textContent).toLowerCase();
    const column = Object.keys(MENU_SORT_KEYS).find((key) => HEADERS[key].includes(label));
    if (column) setSort(MENU_SORT_KEYS[column], dir);
  }

  function onClick(event) {
    // A click anywhere outside the pill closes its panels.
    const outside = pill && !event.composedPath().includes(pill.host);
    if (anyPanelOpen() && outside) setPanel(null);
    if (!onList()) return;
    const th = sortableHeader(event.target);
    if (th) return toggleSort(th.getAttribute(ATTR_SORTABLE));
    const item = event.target instanceof Element && event.target.closest('[role="menuitem"]');
    if (item) sortFromMenu(item);
  }

  function onKeyDown(event) {
    if (event.key === 'Escape' && anyPanelOpen()) return setPanel(null);
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const th = onList() && sortableHeader(event.target);
    if (!th) return;
    event.preventDefault();
    toggleSort(th.getAttribute(ATTR_SORTABLE));
  }

  // ---------- auto refresh ----------

  function overlayOpen() {
    return Array.from(document.querySelectorAll(OVERLAY_SELECTOR)).some(
      (el) => el.getClientRects().length > 0,
    );
  }

  function busyReason(now) {
    const idle = now - lastActivityAt;
    const open = anyPanelOpen() || overlayOpen();
    if (idle < OVERLAY_IDLE_LIMIT_MS && open) return 'overlay';
    if (idle < ACTIVITY_GRACE_MS && now - nextRefreshAt < MAX_ACTIVITY_POSTPONE_MS) {
      return 'activity';
    }
    return null;
  }

  // Reloading while offline would leave Chrome's error page, without this script, on screen.
  async function isOnline() {
    if (navigator.onLine === false) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      await fetch('/', { method: 'HEAD', cache: 'no-store', signal: controller.signal });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  // `force`: the refresh-now button, which doesn't wait for an open dialog or recent activity.
  async function startRefresh(force = false) {
    refreshing = true;
    phase = 'probing';
    renderPill();
    const online = await isOnline();
    const reason = online && !force ? busyReason(Date.now()) : null;
    if (!online || reason || !onList()) return endRefresh(online ? reason || 'idle' : 'offline');
    const url = rolloverUrl();
    if (url) location.replace(url);
    else if (REFETCH) refetchList();
    else location.reload();
  }

  function endRefresh(next) {
    refreshing = false;
    refetchWait = null;
    phase = next;
    if (next === 'offline') nextRefreshAt = Date.now() + OFFLINE_RETRY_MS;
    renderPill();
  }

  // The phone version's refresh, without reloading the page: a reload would take away the page's
  // permission to play sound (the tap on 🔊), which phones give per page load. The portal's data
  // client (TanStack Query) fetches everything on screen again when the connection comes back, so
  // it is told the connection dropped and came back; its table stays up meanwhile.
  function refetchList() {
    refetchWait = { count: listResponses, until: Date.now() + REFETCH_TIMEOUT_MS, asked: 1 };
    askRefetch();
  }

  function askRefetch() {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  }

  // Done once a bookings list has arrived since. Without one it's asked once more (the phone may
  // have slept meanwhile), then the page reloads after all.
  function checkRefetch(now) {
    if (!refetchWait) return;
    if (listResponses > refetchWait.count) {
      nextRefreshAt = now + refreshMinutes * MINUTE;
      endRefresh('idle');
    } else if (now >= refetchWait.until && refetchWait.asked < 2) {
      refetchWait.asked++;
      refetchWait.until = now + REFETCH_TIMEOUT_MS;
      askRefetch();
    } else if (now >= refetchWait.until) {
      refetchWait = null;
      isOnline()
        .then((online) => {
          if (online && onList()) location.reload();
          else endRefresh(online ? 'idle' : 'offline');
        })
        .catch(markError);
    }
  }

  // The bookings lists the portal receives, counted from the browser's resource timing (a refresh
  // in place ends as soon as one arrives). False where the browser can't tell: the phone version
  // then reloads like the extension.
  function watchListResponses() {
    try {
      new PerformanceObserver((entries) => {
        const before = listResponses;
        for (const entry of entries.getEntries()) {
          if (LIST_REQUEST_RE.test(entry.name)) listResponses++;
        }
        if (listResponses > before) safe(() => checkRefetch(Date.now()));
      }).observe({ type: 'resource' });
      return true;
    } catch {
      return false;
    }
  }

  function tick() {
    safe(() => {
      checkRoute();
      tickLicense(Date.now());
      if (licenseActive) {
        const now = Date.now();
        tickWatch(now);
        checkAutoplay(now);
        if (onOps() && now - lastApplyAt >= REAPPLY_MS) {
          lastApplyAt = now;
          applyOps();
        }
      }
      if (onList() && licenseActive) {
        const now = Date.now();
        if (now - lastApplyAt >= REAPPLY_MS) applyAll();
        else tickWashing(now);
        checkRefetch(now);
        if (!refreshing && now >= nextRefreshAt) {
          const reason = busyReason(now);
          if (reason) phase = reason;
          else startRefresh().catch(markError);
        } else if (!refreshing && phase !== 'offline') {
          phase = 'idle';
        }
      }
      renderPill();
    });
  }

  // ---------- subscription ----------

  // The sheet's last answer about the code typed in this browser: { code, ok, reason, until,
  // okAt, nextAt }, okAt being when the sheet last said yes and nextAt when to ask it again.
  function loadLicense() {
    let saved = null;
    try {
      saved = JSON.parse(prefs.get('license') || 'null');
    } catch {}
    const text = (value) => (typeof value === 'string' ? value : '');
    const time = (value) => (Number.isFinite(value) ? value : 0);
    return {
      code: text(saved?.code),
      ok: saved?.ok === true,
      reason: LICENSE_REASONS.includes(saved?.reason) ? saved.reason : '',
      until: text(saved?.until),
      okAt: time(saved?.okAt),
      nextAt: time(saved?.nextAt),
    };
  }

  function saveLicense(next) {
    license = next;
    prefs.set('license', JSON.stringify(next));
  }

  // This browser, for the sheet that lets a code run on one device: random, made once.
  function deviceId() {
    let id = prefs.get('device');
    if (!/^[a-f0-9]{24}$/.test(id || '')) {
      const bytes = crypto.getRandomValues(new Uint8Array(12));
      id = device || Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      prefs.set('device', id);
    }
    device = id; // kept for this page should the storage be blocked
    return id;
  }

  // The day in Saudi Arabia, as the sheet counts them: "2026-10-18".
  function riyadhDay(ms) {
    return new Date(ms - RIYADH_TZ_OFFSET * MINUTE).toISOString().slice(0, 10);
  }

  // 'ok' while the features may run: the sheet said yes to the code, its end date hasn't passed
  // and the sheet answered within LICENSE_GRACE_MS. Otherwise why not: 'nocode', 'pending' (typed
  // but not confirmed yet), 'unknown', 'expired', 'device' (taken by another device) or 'stale'.
  function licenseState(now) {
    if (!LICENSE_URL) return 'ok';
    if (!license.code) return 'nocode';
    if (!license.ok) return license.reason || 'pending';
    if (license.until && license.until < riyadhDay(now)) return 'expired';
    return now - license.okAt < LICENSE_GRACE_MS ? 'ok' : 'stale';
  }

  // Days left before the end date (0 on the last day), or null.
  function licenseDaysLeft(now) {
    if (!LICENSE_URL || !license.until) return null;
    return Math.round(
      (Date.parse(license.until) - Date.parse(riyadhDay(now))) / (24 * 60 * MINUTE),
    );
  }

  // The sheet's answer, or null when it couldn't be reached or gave no verdict (the last answer
  // then holds). Only the code and this browser's random id are sent.
  async function askLicense(code) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LICENSE_TIMEOUT_MS);
    try {
      const url = new URL(LICENSE_URL);
      url.searchParams.set('code', code);
      url.searchParams.set('device', deviceId());
      const response = await fetch(url, {
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
      });
      const answer = response.ok ? await response.json() : null;
      return answer?.ok === true || LICENSE_REASONS.includes(answer?.reason) ? answer : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function checkLicense() {
    const { code } = license;
    licenseChecking = code;
    licenseAsked = true;
    saveLicense({ ...license, nextAt: Date.now() + LICENSE_RETRY_MS }); // the other tabs wait
    renderPill();
    const answer = await askLicense(code);
    if (licenseChecking === code) licenseChecking = null;
    if (license.code !== code) return; // another code typed meanwhile: its own check counts
    const now = Date.now();
    if (answer) {
      const ok = answer.ok === true;
      saveLicense({
        code,
        ok,
        reason: ok ? '' : answer.reason,
        until: typeof answer.until === 'string' ? answer.until : '',
        okAt: ok ? now : 0,
        nextAt: now + (ok ? LICENSE_CHECK_MS : LICENSE_RECHECK_MS),
      });
    }
    tickLicense(now);
    renderPill();
  }

  // Every second, on any page: asks the sheet when it's time, and starts or stops the features
  // when its answer (or the clock) says so.
  function tickLicense(now) {
    if (!LICENSE_URL) return;
    const due = now >= license.nextAt || (!licenseActive && !licenseAsked);
    if (license.code && licenseChecking == null && due) checkLicense().catch(markError);
    const active = licenseState(now) === 'ok';
    if (active && !licenseActive) unlock();
    else if (!active && licenseActive) lock();
  }

  // The subscription ended (or went unconfirmed too long) with the page open: it loads again
  // without the features, so no row stays hidden, coloured or moved.
  function lock() {
    licenseActive = false;
    panelOpen = editorOpen = settingsOpen = false;
    // At most once a minute, should the storage not keep the answer.
    if (Date.now() - (Number(store.get('lockedAt')) || 0) < LOCK_RELOAD_GUARD_MS) return;
    store.set('lockedAt', Date.now());
    location.reload();
  }

  // A code accepted (or renewed) with the page open: nothing was touched meanwhile, so the
  // features start right away, once the page shows the whole day: it loads again if it didn't ask
  // for all of it, and a table that's one page of several (its pages weren't joined while locked)
  // is refreshed once.
  function unlock() {
    licenseActive = true;
    if (!onList()) {
      if (!pagesJoined) joinPages(); // for the list, should the portal go there in place
      return;
    }
    if (needsPageSize()) {
      location.replace(pageSizeUrl());
      return;
    }
    if (!pagesJoined) joinPages();
    nextRefreshAt = Date.now() + refreshMinutes * MINUTE;
    phase = 'idle';
    applyAll();
    if (hasOtherPages()) startRefresh(true).catch(markError);
  }

  // The pill's «تفعيل»: the code typed is saved and checked; a valid one starts the features.
  function activate(text) {
    const code = norm(text).toUpperCase();
    if (!code) return pill?.code.focus();
    if (code !== license.code) {
      saveLicense({ code, ok: false, reason: '', until: '', okAt: 0, nextAt: 0 });
    }
    if (licenseChecking !== code) checkLicense().catch(markError);
  }

  // ---------- status pill ----------

  const PILL_CSS = `
    .pill, .panel {
      background: var(--popover, #18181b); color: var(--popover-foreground, #fafafa);
      border: 1px solid var(--border, rgba(127, 127, 127, 0.35));
      font: 500 13px/1.5 Tajawal, system-ui, sans-serif;
      box-sizing: border-box;
    }
    /* Two rows: the day at a glance on top, the controls below. */
    .pill {
      display: flex; flex-direction: column; align-items: center; gap: 4px;
      padding: 6px 14px; border-radius: 18px;
      max-width: calc(100vw - 32px);
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
      white-space: nowrap; user-select: none;
    }
    .row {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px 8px;
    }
    .part { display: inline-flex; align-items: center; gap: 8px; }
    .sep { opacity: 0.5; }
    button {
      font: inherit; color: inherit; cursor: pointer;
      background: transparent; border: 1px solid var(--border, rgba(127, 127, 127, 0.35));
      border-radius: 999px; padding: 1px 10px;
    }
    button:hover { background: var(--accent, rgba(127, 127, 127, 0.15)); }
    button:focus-visible { outline: 2px solid var(--ring, #f97316); outline-offset: 2px; }
    button:disabled { opacity: 0.4; cursor: default; }
    .fresh-text { color: #22c55e; }
    .sound-on { color: #f59e0b; border-color: #f59e0b; }
    .warn { color: #f59e0b; }
    .panel {
      position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%);
      width: min(600px, calc(100vw - 32px)); max-height: 55vh; overflow: auto;
      padding: 8px 14px; border-radius: 14px; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
    }
    .panel-head {
      display: flex; align-items: center; justify-content: space-between;
      padding-bottom: 6px; font-weight: 700;
    }
    .biker {
      display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto;
      align-items: center; gap: 12px; padding: 6px 0;
      border-top: 1px solid var(--border, rgba(127, 127, 127, 0.25));
    }
    .biker .name { font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .biker .counts, .biker .now { white-space: nowrap; }
    .biker .counts { opacity: 0.85; }
    .doing { font-weight: 700; }
    .doing.idle { font-weight: 400; opacity: 0.7; }
    .upcoming { font-size: 12px; opacity: 0.75; }
    .doing.green, .upcoming.green { color: #16a34a; opacity: 1; }
    .doing.yellow, .upcoming.yellow { color: #f59e0b; opacity: 1; }
    .doing.red, .upcoming.red { color: #ef4444; opacity: 1; }
    .empty { padding: 8px 0; opacity: 0.7; }
    /* The active bikers with no wash today, after the others. */
    .nowash-head {
      padding: 10px 0 4px; font-weight: 700; opacity: 0.85;
      border-top: 1px solid var(--border, rgba(127, 127, 127, 0.25));
    }
    .nowash {
      display: grid; grid-template-columns: minmax(0, 1fr) auto auto;
      align-items: center; gap: 12px; padding: 3px 0;
    }
    .nowash .name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .nowash .zone { opacity: 0.75; }
    .leave { color: #f59e0b; font-weight: 700; }
    /* The countdown doubles as the button that opens the refresh editor. */
    .status { border: 0; padding: 0; border-radius: 4px; }
    .status:hover { background: none; text-decoration: underline; }
    .panel.refresh { width: min(360px, calc(100vw - 32px)); }
    .refresh-form { display: flex; align-items: center; gap: 8px; padding: 4px 0 8px; }
    .refresh-form input, .lock input, input.number {
      font: inherit; color: inherit; text-align: center;
      background: transparent; border: 1px solid var(--border, rgba(127, 127, 127, 0.35));
      border-radius: 8px; padding: 2px 6px;
    }
    .refresh-form input { width: 5em; }
    /* «⚙ الإعدادات»: the alerts' switches, then the minutes. */
    .panel.settings { width: min(460px, calc(100vw - 32px)); white-space: normal; }
    .section-head {
      padding: 10px 0 4px; font-weight: 700; opacity: 0.85;
      border-top: 1px solid var(--border, rgba(127, 127, 127, 0.25));
    }
    .section-head.first { padding-top: 0; border-top: 0; }
    .alerts {
      display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto;
      align-items: center; gap: 4px 16px;
    }
    .alerts .col { font-size: 12px; opacity: 0.75; text-align: center; }
    .panel input[type='checkbox'] {
      width: 18px; height: 18px; margin: 0; justify-self: center; accent-color: #f97316;
    }
    .preview { padding: 0 8px; font-size: 11px; }
    .switch { display: flex; align-items: center; gap: 8px; padding-top: 8px; }
    .numbers { display: flex; flex-direction: column; gap: 6px; }
    .number-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; }
    .number-row .row-name { min-width: 6.5em; font-weight: 600; }
    .numbers label { display: inline-flex; align-items: center; gap: 6px; }
    input.number { width: 4em; padding: 2px 4px; }
    input.number[aria-invalid='true'] { border-color: #ef4444; }
    .settings-foot {
      display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; padding-top: 10px;
    }
    .settings-foot .hint { padding-top: 0; }
    /* No valid subscription: the pill asks for the code instead. */
    .lock {
      display: flex; flex-direction: column; align-items: center; gap: 6px;
      max-width: 340px; padding: 2px 0; white-space: normal; text-align: center;
    }
    .lock-title { font-weight: 700; }
    .lock-row { display: flex; align-items: center; gap: 8px; }
    .lock input { width: 11em; text-transform: uppercase; }
    .lock-contact { font-size: 12px; opacity: 0.8; }
    .presets { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .hint { padding-top: 6px; font-size: 12px; opacity: 0.7; white-space: normal; }
    .error { padding-top: 6px; font-size: 12px; color: #ef4444; white-space: normal; }
    [hidden] { display: none !important; }
    /* Phones: each biker on three lines (name and copy, counts, what's going on). */
    @media (max-width: 560px) {
      .biker { grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; }
      .biker .name { grid-column: 1; grid-row: 1; }
      .biker .counts { grid-column: 1; grid-row: 2; }
      .biker .copy { grid-column: 2; grid-row: 1 / span 2; }
      .biker .now { grid-column: 1 / -1; grid-row: 3; white-space: normal; }
    }
    /* Touch screens: bigger buttons. */
    @media (pointer: coarse) {
      button { padding: 4px 12px; }
      .panel input[type='checkbox'] { width: 22px; height: 22px; }
    }
  `;

  function ensurePill() {
    if (pill?.host.isConnected) return pill;
    if (!document.body) return null;
    const host = document.createElement('swx-pill');
    // Centred with the whole screen width to grow into (left: 50% would cap it at half, which
    // squeezes it on a phone).
    host.style.cssText =
      'position: fixed !important; bottom: 12px !important; left: 0 !important;' +
      'right: 0 !important; margin: 0 auto !important; width: fit-content !important;' +
      'max-width: calc(100vw - 16px) !important; z-index: 49 !important; display: block !important;';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${PILL_CSS}</style>
      <div class="panel" role="dialog" aria-label="${TXT.bikers}" dir="rtl" lang="ar" hidden>
        <div class="panel-head">
          <span>${TXT.bikers}</span>
          <button type="button" class="close" aria-label="${TXT.close}">×</button>
        </div>
        <div class="panel-list"></div>
      </div>
      <div class="panel refresh" role="dialog" aria-label="${TXT.refreshHeading}" dir="rtl" lang="ar" hidden>
        <div class="panel-head">
          <span>${TXT.refreshHeading}</span>
          <button type="button" class="close-refresh" aria-label="${TXT.close}">×</button>
        </div>
        <form class="refresh-form" novalidate>
          <label>${TXT.every}
            <input class="minutes" type="number" inputmode="numeric" step="1"
              min="${REFRESH_RANGE[0]}" max="${REFRESH_RANGE[1]}">
            ${TXT.minutesUnit}</label>
          <button type="submit">${TXT.save}</button>
        </form>
        <div class="presets">
          <span>${TXT.presets}</span>
          ${REFRESH_PRESETS.map((n) => `<button type="button" data-minutes="${n}">${n}</button>`).join('')}
        </div>
        <div class="hint">${TXT.refreshHint}</div>
        <div class="error" hidden>${TXT.refreshError}</div>
      </div>
      ${settingsHtml()}
      <div class="pill" dir="rtl" lang="ar">
        <div class="row">
          <span class="part clock">
            <button type="button" class="status" aria-expanded="false"></button>
            <button type="button" class="refresh-now">${TXT.refreshNow}</button>
          </span>
          <span class="part summary" hidden><span class="sep">·</span><span class="summary-text"></span></span>
          <span class="part late" hidden><span class="sep">·</span><span class="late-text"></span></span>
          <span class="part fresh" hidden><span class="sep">·</span><span class="fresh-text"></span></span>
        </div>
        <div class="row">
          <span class="part">
            <button type="button" class="bikers" aria-expanded="false">${TXT.bikers}</button>
          </span>
          <span class="part average" hidden><span class="sep">·</span><span class="average-text"></span></span>
          <span class="part goto" hidden>
            <span class="sep">·</span>
            <button type="button" class="to-list">${TXT.toBookings}</button>
          </span>
          <span class="part sound" hidden>
            <span class="sep">·</span>
            <button type="button" class="sound-on">${TXT.soundOn}</button>
          </span>
          <span class="part past" hidden>
            <span class="sep">·</span><span class="count"></span>
            <button type="button" class="toggle" aria-pressed="false"></button>
          </span>
          <span class="part sort" hidden>
            <span class="sep">·</span><span class="sort-text"></span>
            <button type="button" class="reset">${TXT.resetSort}</button>
          </span>
          <span class="part settings-part">
            <span class="sep">·</span>
            <button type="button" class="settings-open" aria-expanded="false">${TXT.settings}</button>
          </span>
          <span class="part warn" hidden><span class="sep">·</span><span class="warn-text"></span></span>
        </div>
        <form class="lock" novalidate hidden>
          <div class="lock-title">${TXT.lockTitle}</div>
          <div class="lock-text" role="status"></div>
          <div class="lock-row">
            <input class="code" type="text" dir="ltr" autocomplete="off" autocapitalize="characters"
              spellcheck="false" placeholder="SWX-XXXX-XXXX" aria-label="${TXT.codeLabel}">
            <button type="submit" class="activate">${TXT.activate}</button>
          </div>
          <div class="lock-contact" hidden></div>
        </form>
      </div>`;
    const find = (selector) => shadow.querySelector(selector);
    pill = {
      host,
      shadow,
      clock: find('.clock'),
      status: find('.status'),
      refreshNow: find('.refresh-now'),
      goto: find('.goto'),
      summary: find('.summary'),
      summaryText: find('.summary-text'),
      late: find('.late'),
      lateText: find('.late-text'),
      fresh: find('.fresh'),
      freshText: find('.fresh-text'),
      past: find('.past'),
      count: find('.count'),
      toggle: find('.toggle'),
      bikersButton: find('.bikers'),
      average: find('.average'),
      averageText: find('.average-text'),
      sound: find('.sound'),
      soundOn: find('.sound-on'),
      sort: find('.sort'),
      sortText: find('.sort-text'),
      warn: find('.warn'),
      warnText: find('.warn-text'),
      panel: find('.panel'),
      list: find('.panel-list'),
      panelSignature: null,
      editor: find('.panel.refresh'),
      minutes: find('.minutes'),
      error: find('.refresh .error'),
      settingsButton: find('.settings-open'),
      settingsPanel: find('.panel.settings'),
      settingInputs: shadow.querySelectorAll('[data-setting]'),
      settingsError: find('.settings-error'),
      rows: shadow.querySelectorAll('.pill > .row'),
      lock: find('.lock'),
      lockText: find('.lock-text'),
      code: find('.code'),
      activate: find('.activate'),
    };
    pill.code.value = license.code;
    const contact = find('.lock-contact');
    contact.textContent = LICENSE_CONTACT;
    contact.hidden = !LICENSE_CONTACT;
    pill.lock.addEventListener('submit', (event) => {
      event.preventDefault();
      safe(() => activate(pill.code.value));
    });
    pill.toggle.addEventListener('click', toggleShowPast);
    pill.bikersButton.addEventListener('click', () => setPanel(panelOpen ? null : 'bikers'));
    pill.soundOn.title = TXT.soundOnTitle;
    pill.soundOn.addEventListener('click', enableSound);
    pill.status.addEventListener('click', () => setPanel(editorOpen ? null : 'refresh'));
    pill.refreshNow.title = TXT.refreshNowTitle;
    pill.refreshNow.addEventListener('click', () => {
      if (!refreshing) startRefresh(true).catch(markError);
    });
    const toList = find('.to-list');
    toList.title = TXT.toBookingsTitle;
    toList.addEventListener('click', () => goTo(LIST_PATH));
    find('.close').addEventListener('click', () => setPanel(null));
    find('.close-refresh').addEventListener('click', () => setPanel(null));
    find('.reset').addEventListener('click', () => setSort(DEFAULT_SORT.key, DEFAULT_SORT.dir));
    find('.refresh-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const minutes = validMinutes(pill.minutes.value);
      if (minutes == null) pill.error.hidden = false;
      else setRefreshMinutes(minutes);
    });
    for (const preset of shadow.querySelectorAll('[data-minutes]')) {
      preset.addEventListener('click', () => setRefreshMinutes(Number(preset.dataset.minutes)));
    }
    pill.settingsButton.title = TXT.settingsTitle;
    pill.settingsButton.addEventListener('click', () => setPanel(settingsOpen ? null : 'settings'));
    pill.settingsPanel.addEventListener('change', (event) =>
      safe(() => changeSetting(event.target)),
    );
    pill.settingsPanel.addEventListener('click', (event) => {
      const kind = event.target.closest('[data-preview]')?.dataset.preview;
      if (kind) safe(() => previewSound(kind));
    });
    find('.close-settings').addEventListener('click', () => setPanel(null));
    find('.reset-settings').addEventListener('click', () => safe(resetSettings));
    document.body.appendChild(host);
    return pill;
  }

  // «⚙ الإعدادات» as ensurePill builds it: per alert its notification, its sound and ▶ to hear
  // it, then the minutes (each box saying which setting it is).
  function settingsHtml() {
    const number = (key) => {
      const [min, max] = key === 'refreshMinutes' ? REFRESH_RANGE : NUMBER_SETTINGS[key].slice(1);
      return `<input class="number" type="number" inputmode="numeric" step="1" min="${min}" max="${max}" data-setting="${key}">`;
    };
    // The colours' rows: per row, its boxes (their label and setting).
    const colours = {
      late: { yellowBefore: 'lateYellow', redBefore: 'lateRed' },
      onway: { yellowBefore: 'onwayYellow', redBefore: 'onwayRed' },
      reached: { redBefore: 'reachedRed' },
      wash: { yellowAfter: 'washYellow', redAfter: 'washRed' },
    };
    const minutes = ([row, boxes]) => {
      const labels = Object.entries(boxes).map(
        ([text, key]) => `<label>${TXT[text]} ${number(key)} ${TXT.minutesShort}</label>`,
      );
      return `<div class="number-row"><span class="row-name">${TXT.colorRows[row]}</span>${labels.join('')}</div>`;
    };
    const alert = (kind) => {
      const name = TXT.alertNames[kind];
      return `<span>${name}</span>
        <input type="checkbox" data-setting="notification.${kind}" aria-label="${TXT.notificationColumn}: ${name}">
        <input type="checkbox" data-setting="sound.${kind}" aria-label="${TXT.soundColumn}: ${name}">
        <button type="button" class="preview" data-preview="${kind}" title="${TXT.previewTitle}"
          aria-label="${TXT.previewTitle}: ${name}">${TXT.preview}</button>`;
    };
    return `<div class="panel settings" role="dialog" aria-label="${TXT.settingsHeading}" dir="rtl" lang="ar" hidden>
        <div class="panel-head">
          <span>${TXT.settingsHeading}</span>
          <button type="button" class="close-settings" aria-label="${TXT.close}">×</button>
        </div>
        <div class="section-head first">${TXT.alertsHeading}</div>
        <div class="alerts">
          <span></span><span class="col">${TXT.notificationColumn}</span><span class="col">${TXT.soundColumn}</span><span></span>
          ${Object.keys(ALERT_DEFAULTS).map(alert).join('')}
        </div>
        <label class="switch"><input type="checkbox" data-setting="allPages">${TXT.allPagesSetting}</label>
        <div class="hint"${IN_FIREFOX ? '' : ' hidden'}>${TXT.firefoxSound}</div>
        <div class="section-head">${TXT.colorsHeading}</div>
        <div class="numbers">${Object.entries(colours).map(minutes).join('')}</div>
        <div class="hint">${TXT.colorsHint}</div>
        <div class="section-head">${TXT.pageHeading}</div>
        <div class="numbers">
          <label>${TXT.refreshEvery} ${number('refreshMinutes')} ${TXT.minutesUnit}</label>
          <label>${TXT.badgeFor} ${number('newBadge')} ${TXT.minutesUnit}</label>
          <label>${TXT.graceFor} ${number('grace')} ${TXT.minutesUnit}</label>
        </div>
        <div class="error settings-error" role="alert" hidden></div>
        <div class="settings-foot">
          <button type="button" class="reset-settings">${TXT.resetSettings}</button>
          <span class="hint">${TXT.settingsHint}</span>
        </div>
      </div>`;
  }

  // One panel at a time above the pill: 'bikers', 'refresh', 'settings' or null (closed).
  function setPanel(which) {
    panelOpen = which === 'bikers';
    editorOpen = which === 'refresh';
    settingsOpen = which === 'settings';
    renderPill();
    if (editorOpen && pill) {
      pill.minutes.value = refreshMinutes;
      pill.error.hidden = true;
      pill.minutes.focus();
      pill.minutes.select();
    }
    if (settingsOpen) fillSettings(pill);
  }

  function anyPanelOpen() {
    return panelOpen || editorOpen || settingsOpen;
  }

  // The panel's boxes from the settings in use: when it opens, after «رجوع للافتراضي», or after a
  // change from another tab (the box being typed in left alone).
  function fillSettings(p) {
    if (!p) return;
    for (const box of p.settingInputs) {
      if (box === p.shadow.activeElement) continue;
      const key = box.dataset.setting;
      if (box.type === 'checkbox') box.checked = settings[key];
      else box.value = key === 'refreshMinutes' ? refreshMinutes : settings[key];
      setValue(box, 'aria-invalid', null);
    }
    p.settingsError.hidden = true;
  }

  // A box changed: a switch as soon as it's clicked, a number once typed in (Enter, or leaving the
  // box) if it's a whole number within its box's range; else the box turns red and says why.
  function changeSetting(box) {
    const key = box.dataset?.setting;
    if (!key) return;
    if (box.type === 'checkbox') return saveSetting(key, box.checked);
    const value = validNumber(box.value, Number(box.min), Number(box.max));
    setValue(box, 'aria-invalid', value == null ? 'true' : null);
    const bad = [...pill.settingInputs].find((other) => other.getAttribute('aria-invalid'));
    pill.settingsError.hidden = !bad;
    if (bad) setText(pill.settingsError, TXT.numberError(bad.min, bad.max));
    if (value == null) return;
    if (key === 'refreshMinutes') setRefreshMinutes(value);
    else saveSetting(key, value);
  }

  // ▶: the alert's sound, played the way the alerts play it (the extension's hidden page; on the
  // phone the page itself, where the tap also lets it play the next ones).
  function previewSound(kind) {
    const sound = ALERT_SOUNDS[kind];
    try {
      if (globalThis.chrome?.runtime?.id) {
        chrome.runtime.sendMessage({ type: 'swx:preview', sound })?.catch?.(() => {});
        return;
      }
    } catch {}
    if (PAGE_SOUNDS) playSound(sound);
  }

  // Rebuilt only when its content changes, so a "copied" confirmation isn't wiped by the ticks.
  function renderPanel(p) {
    p.panel.hidden = !panelOpen;
    if (!panelOpen) {
      p.panelSignature = null;
      return;
    }
    const signature = JSON.stringify([bikers, idle]);
    if (signature === p.panelSignature) return;
    p.panelSignature = signature;
    p.list.textContent = '';
    if (!bikers.length) p.list.append(make('div', 'empty', TXT.noBikers));
    for (const biker of bikers) {
      const copy = make('button', 'copy', TXT.copy);
      copy.type = 'button';
      copy.title = TXT.copyTitle;
      copy.disabled = biker.left === 0;
      copy.addEventListener('click', () => copyText(biker.copy, copy));
      // Now: "يغسل من 25 د · Wurood", "في الطريق · Wurood · باقي 8 د" or "فاضي"; under it the
      // next wash. <bdi> keeps "3:15 PM · Wurood" in its own order inside the Arabic line.
      const { doing, upcoming } = biker;
      const current = make('div', 'now');
      const line = make('div', `doing ${doing.tone || ''}`.trim(), doing.text);
      if (doing.zone) line.append(' · ', make('bdi', null, doing.zone));
      if (doing.note) line.append(` · ${doing.note}`);
      current.append(line);
      if (upcoming) {
        const next = make('div', `upcoming ${upcoming.tone || ''}`.trim(), `${TXT.nextWash} `);
        next.append(make('bdi', null, upcoming.detail));
        current.append(next);
      }
      const row = make('div', 'biker');
      row.append(
        make('div', 'name', biker.name),
        make('div', 'counts', TXT.bikerCounts(biker.done, biker.left)),
        current,
        copy,
      );
      p.list.append(row);
    }
    if (!idle.length) return;
    p.list.append(make('div', 'nowash-head', TXT.idleHeading(idle.length)));
    for (const biker of idle) {
      const row = make('div', 'nowash');
      row.append(
        make('div', 'name', biker.name),
        make('bdi', 'zone', biker.zone || '—'),
        make('div', biker.leave ? 'leave' : 'free', biker.leave ? TXT.onLeave : ''),
      );
      p.list.append(row);
    }
  }

  async function copyText(text, button) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // The Clipboard API can refuse (page not focused); the older execCommand route still works.
      const area = make('textarea');
      area.value = text;
      area.style.cssText = 'position: fixed; opacity: 0;';
      pill.shadow.append(area);
      area.select();
      try {
        ok = document.execCommand('copy');
      } catch {}
      area.remove();
    }
    button.textContent = ok ? TXT.copied : TXT.copyFailed;
    setTimeout(() => (button.textContent = TXT.copy), 2000);
  }

  function statusText() {
    if (phase === 'overlay') return TXT.busyOverlay;
    if (phase === 'activity') return TXT.busyActivity;
    if (phase === 'probing') return TXT.refreshing;
    if (phase === 'offline') return TXT.offline;
    const seconds = Math.ceil(Math.max(0, nextRefreshAt - Date.now()) / 1000);
    return `${TXT.refreshIn} ${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
  }

  function hasOtherPages() {
    return Array.from(document.querySelectorAll('button .sr-only')).some(
      (label) => PAGER_LABEL_RE.test(norm(label.textContent)) && !label.closest('button').disabled,
    );
  }

  function warnings(view = null) {
    const list = [];
    if (view?.denied || apiDenied >= 2) list.push(TXT.loginExpired);
    if (!view && stats.rows > 0 && stats.parsed === 0) list.push(TXT.unreadable);
    if (!view && hasOtherPages()) list.push(TXT.morePages);
    if (new Date().getTimezoneOffset() !== RIYADH_TZ_OFFSET) list.push(TXT.timezone);
    const days = licenseDaysLeft(Date.now());
    if (days != null && days <= LICENSE_WARN_DAYS) list.push(TXT.licenseEnds(days));
    return list;
  }

  // Without a valid subscription: why, and the code box.
  function renderLock(p) {
    p.panel.hidden = p.editor.hidden = p.settingsPanel.hidden = true;
    const reason = TXT.lockReasons[licenseState(Date.now())] || '';
    const until = license.until && license.until.split('-').reverse().join('/'); // 30/11/2026
    const text = typeof reason === 'function' ? reason(until) : reason;
    setText(p.lockText, licenseChecking != null ? TXT.checkingLicense : text);
    p.activate.disabled = licenseChecking != null;
  }

  function renderPill() {
    const p = ensurePill();
    if (!p) return;
    if (!onList()) return renderPagePill(p);
    p.host.style.setProperty('display', 'block', 'important');
    p.lock.hidden = licenseActive;
    for (const row of p.rows) row.hidden = !licenseActive;
    if (!licenseActive) {
      markTitle(0);
      renderLock(p);
      return;
    }
    p.clock.hidden = false;
    p.goto.hidden = true;
    p.bikersButton.parentElement.hidden = false;
    markBikersButton(p, Date.now());
    setText(p.status, statusText());
    p.refreshNow.disabled = refreshing;
    setValue(p.status, 'title', TXT.refreshTitle(refreshMinutes));
    p.status.setAttribute('aria-expanded', String(editorOpen));
    p.editor.hidden = !editorOpen;
    p.summary.hidden = stats.total === 0;
    setText(p.summaryText, TXT.summary(stats));
    const late = [
      stats.red && `🔴 ${stats.red}`,
      stats.yellow && `🟡 ${stats.yellow}`,
      stats.green && `🟢 ${stats.green}`,
    ];
    p.late.hidden = !stats.red && !stats.yellow && !stats.green;
    setText(p.lateText, late.filter(Boolean).join(' · '));
    p.fresh.hidden = stats.fresh === 0;
    setText(p.freshText, TXT.freshCount(stats.fresh));
    p.bikersButton.setAttribute('aria-expanded', String(panelOpen));
    renderCommon(p);
    p.past.hidden = stats.past === 0;
    setText(p.count, `${TXT.pastCount} ${stats.past}`);
    setText(p.toggle, showPast ? TXT.hide : TXT.show);
    setValue(p.toggle, 'title', TXT.toggleTitle(settings.grace));
    p.toggle.setAttribute('aria-pressed', String(showPast));
    p.sort.hidden = isDefaultSort();
    const arrow = sort.dir === 'asc' ? '↑' : '↓';
    setText(p.sortText, `${TXT.sortedBy} ${TXT.sortNames[sort.key]} ${arrow}`);
    const list = warnings();
    p.warn.hidden = list.length === 0;
    setText(p.warnText, list.join(' · '));
    idle = listCoversDay() ? idleBikers(bikers, Date.now()) : [];
    const from = param('fromDate');
    const oneDay = from && from === param('toDate');
    markAverage(p, oneDay ? washAverage(stats.total, bikers, idle) : null);
    renderPanel(p);
  }

  // The same in both pills: the 🔊 button (with a sound to play), ⚙ and its panel, and what the
  // colours mean (as set).
  function renderCommon(p) {
    p.sound.hidden = !PAGE_SOUNDS || soundState === 'on' || soundState === 'asking' || !anySound();
    p.settingsPanel.hidden = !settingsOpen;
    p.settingsButton.setAttribute('aria-expanded', String(settingsOpen));
    setValue(p.late, 'title', TXT.lateTitle(settings));
  }

  // Away from the list: the day at a glance from what the watcher (or a tab with the list) saw,
  // the bikers panel, and the way to the list. Nothing while there's nothing to show.
  function renderPagePill(p) {
    const now = Date.now();
    const view = licenseActive ? watchView(now) : null;
    if (onOps()) markTitle(view?.waiting || 0, '⚠');
    else markTitle(view?.counts.red || 0);
    const visible = Boolean(view && (view.items || view.denied));
    p.host.style.setProperty('display', visible ? 'block' : 'none', 'important');
    if (!visible) return;
    const counts = view.counts;
    p.lock.hidden = true;
    p.editor.hidden = true;
    for (const row of p.rows) row.hidden = false;
    p.clock.hidden = true;
    p.goto.hidden = false;
    p.summary.hidden = counts.total === 0;
    setText(p.summaryText, TXT.summary(counts));
    const late = [
      counts.red && `🔴 ${counts.red}`,
      counts.yellow && `🟡 ${counts.yellow}`,
      counts.green && `🟢 ${counts.green}`,
    ];
    p.late.hidden = !counts.red && !counts.yellow && !counts.green;
    setText(p.lateText, late.filter(Boolean).join(' · '));
    p.fresh.hidden = counts.fresh === 0;
    setText(p.freshText, TXT.freshCount(counts.fresh));
    p.bikersButton.parentElement.hidden = !view.items;
    markBikersButton(p, now);
    p.goto.querySelector('.sep').hidden = !view.items; // first in its row then
    p.bikersButton.setAttribute('aria-expanded', String(panelOpen));
    renderCommon(p);
    p.past.hidden = true;
    p.sort.hidden = true;
    const list = warnings(view);
    p.warn.hidden = list.length === 0;
    setText(p.warnText, list.join(' · '));
    bikers = view.items ? summarizeBikers(view.items, now) : [];
    idle = view.items ? idleBikers(bikers, now) : [];
    markAverage(p, washAverage(counts.total, bikers, idle));
    renderPanel(p);
  }

  function toggleShowPast() {
    showPast = !showPast;
    if (showPast) store.set('showPast', '1');
    else store.del('showPast');
    setFlag(document.documentElement, ATTR_SHOW_PAST, showPast);
    renderPill();
  }

  // ---------- boot ----------

  function start() {
    safe(() => {
      document.documentElement.setAttribute('data-swx-version', VERSION); // if it wasn't there yet
      setFlag(document.documentElement, ATTR_SHOW_PAST, showPast);
      const markActivity = () => {
        lastActivityAt = Date.now();
      };
      for (const type of ['pointerdown', 'keydown', 'wheel', 'input']) {
        window.addEventListener(type, markActivity, { capture: true, passive: true });
      }
      // Capture phase: runs before the portal's own handlers (the Asc/Desc menu among them).
      window.addEventListener('click', (event) => safe(() => onClick(event)), true);
      window.addEventListener('keydown', (event) => safe(() => onKeyDown(event)), true);
      window.addEventListener('storage', (event) => safe(() => onStorage(event)));
      window.addEventListener('online', tick);
      window.addEventListener('pageshow', tick);
      document.addEventListener('visibilitychange', tick);
      setInterval(tick, 1000);
      startWatch();
      if (onList()) applyAll();
      else if (onOps()) applyOps();
      tick();
    });
  }

  if (licenseActive) safe(fixPageSizeEarly);
  if (licenseActive) safe(joinPages);
  lastHref = location.href;
  wasOnList = onList();
  if (wasOnList) noteTrackedDay();

  // Rows arrive and change long after load (the table is fetched and re-rendered by React).
  // Handling mutations synchronously hides rows before they are ever painted.
  observer = new MutationObserver(() => {
    safe(() => {
      checkRoute();
      if (onList()) applyAll();
      else if (onOps()) applyOps();
    });
    observer.takeRecords();
  });
  observer.observe(document, { childList: true, subtree: true, characterData: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
