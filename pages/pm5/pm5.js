// pages/pm5/pm5.js — Concept2 PM5 实时数据（BLE 读取）+ 今日陆上训练签到 + 训练日志 + 能力画像校准
const C2 = require('../../utils/c2');
const i18n = require('../../utils/i18n');
const store = require('../../utils/store');
const rowing = require('../../utils/rowing');
const ability = require('../../utils/ability');
const plan = require('../../utils/plan');

const SERVICE_ID = C2.SERVICE.ROWING;
const CHAR_IDS = [C2.CHAR.GENERAL_STATUS, C2.CHAR.ADDITIONAL_STATUS_1, C2.CHAR.ADDITIONAL_STATUS_2];
const SCAN_TIMEOUT = 20000;
const TAB_INDEX = 2;
// 只用于「疑似划船机」标记，不再用来过滤设备：ErgData 能连说明设备正常，
// 小程序搜不到多半是广播名不在白名单/服务过滤失败，因此全部设备都列出供用户点选。
const PM5_NAME_RE = /pm5|concept2|rowerg|skierg|bikeerg|erg|c2/i;
const DEVICE_LIMIT = 30;

const STATUS_KEYS = {
    idle: 'pm5StatusIdle',
    scanning: 'pm5StatusScanning',
    connecting: 'pm5StatusConnecting',
    connected: 'pm5StatusConnected',
    error: 'pm5StatusError',
};

const STROKE_KEYS = {
    0: 'pm5StrokeWaiting',
    1: 'pm5StrokeDrive',
    2: 'pm5StrokeRecovery',
};

const WORKOUT_KEYS = {
    0: 'pm5WorkoutIntro',
    1: 'pm5WorkoutWorkout',
    2: 'pm5WorkoutIntervalWork',
    3: 'pm5WorkoutIntervalRest',
    4: 'pm5WorkoutWait',
    5: 'pm5WorkoutEnd',
    6: 'pm5WorkoutLogged',
    7: 'pm5WorkoutTerminated',
};

const EMPTY_METRICS = {
    pace: '--:--',
    avgPace: '--:--',
    avgPaceText: '',
    strokeRate: '--',
    power: '--',
    heartRate: '--',
    distance: 0,
    calories: 0,
    elapsed: '00:00.0',
    dragFactor: '--',
    strokeStateText: '--',
    workoutStateText: '--',
    ergType: 'PM5',
};

// UUID 兼容：iOS / Android 可能返回完整 128 位、前 8 位或 16 位短格式（0031）
function sameUuid(actual, target) {
    const a = String(actual || '').toLowerCase();
    const b = String(target || '').toLowerCase();
    if (a === b) return true;
    const head = b.slice(0, 8);
    if (a.indexOf(head) === 0) return true;
    const short = head.slice(-4);
    return a === short || a === '0x' + short || a.indexOf(short) === 0;
}

function findCharacteristic(chars, target) {
    for (let i = 0; i < chars.length; i += 1) {
        if (sameUuid(chars[i].uuid, target)) return chars[i];
    }
    return null;
}

// 标准时间格式：m:ss.s（分:秒，秒保留 1 位小数并补零），与配速显示格式一致。
function formatTwoKTime(totalSec) {
    const n = Number(totalSec);
    if (!isFinite(n) || n <= 0) return '';
    const total = Math.round(n * 10) / 10;
    const m = Math.floor(total / 60);
    const s = (total - m * 60).toFixed(1);
    return m + ':' + (Number(s) < 10 ? '0' : '') + s;
}

// 2K 成绩时间输入器：三列（分 4–16 / 秒 00–59 / 0.1 秒 0–9）
const PICK_MIN_FROM = 4;
const PICK_MIN_TO = 16;
const PICK_MINUTES = (function () {
    const out = [];
    for (let m = PICK_MIN_FROM; m <= PICK_MIN_TO; m += 1) out.push(String(m));
    return out;
})();
const PICK_SECONDS = (function () {
    const out = [];
    for (let s = 0; s < 60; s += 1) out.push(s < 10 ? '0' + s : String(s));
    return out;
})();
const PICK_TENTHS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

// 三列索引 → 2K 总秒数（分 + 秒 + 0.1 秒）
function pickerTotalSeconds(mIdx, sIdx, tIdx) {
    const m = PICK_MIN_FROM + Number(mIdx);
    const s = Number(sIdx);
    const d = Number(tIdx);
    return m * 60 + s + d / 10;
}

// 2K 总秒数 → 三列索引（超出选择器范围时夹取到边界）
function pickerIndexesFromTotal(totalSec) {
    const n = Number(totalSec);
    if (!isFinite(n) || n <= 0) return [3, 30, 0];
    const tenths = Math.round(n * 10);
    let m = Math.floor(tenths / 600);
    const rem = tenths - m * 600;
    let s = Math.floor(rem / 10);
    let d = rem % 10;
    if (m < PICK_MIN_FROM) { m = PICK_MIN_FROM; s = 0; d = 0; }
    if (m > PICK_MIN_TO) { m = PICK_MIN_TO; s = 59; d = 9; }
    return [m - PICK_MIN_FROM, s, d];
}

// 2K 总成绩（秒）→ 配速（秒/500m，保留 1 位小数）
function twoKPaceFromTotal(totalSec) {
    const n = Number(totalSec);
    if (!isFinite(n) || n <= 0) return 0;
    return Math.round((n / 4) * 10) / 10;
}

Page({
    data: Object.assign({
        t: {},
        lang: 'zh',
        // 连接状态：idle / scanning / connecting / connected / error
        status: 'idle',
        statusText: '',
        connectingTitle: '',
        deviceId: '',
        deviceName: '',
        devices: [],
        devicesLabel: '',
        scanEmpty: false,
        logs: [],
        // 今日陆上训练签到
        signedIn: false,
        bound: false,
        today: [],
        checkinText: '',
        checkinTone: '',
        // 能力画像（PM5 校准）
        ability: null,
        abilityDeltaText: '',
        // 保存训练日志
        saving: false,
        canSave: false,
        saved: false,
        recentLogs: [],
        logCountText: '',
        // 个性化训练方案
        trainingPlan: null,
        planEditOpen: false,
        // 今日团队动态
        teamBoard: { rows: [], rowers: 0, headText: '', totalText: '' },
        // 卡片折叠状态：全部默认折叠，点标题展开（连接引导与实时数据不参与折叠）
        collapsed: { checkin: true, plan: true, team: true, logs: true, connlog: true },
        // 2K 成绩时间输入器（分 / 秒 / 0.1 秒三列滚轮）
        planMinutes: PICK_MINUTES,
        planSeconds: PICK_SECONDS,
        planTenths: PICK_TENTHS,
        planPickValue: [3, 30, 0],
        planPickPreview: '',
    }, EMPTY_METRICS),

    onLoad() {
        this._foundDevices = [];
        this._logs = [];
        this._logSeq = 0;
        this._raw = null;
        this._listening = false;
        this._session = rowing.createSession();
        this._savedForSession = false;
        this._refreshSeq = 0;
        this._lang = i18n.getLang();
        this._onFoundBound = this._onDeviceFound.bind(this);
        this._onDataBound = this._onData.bind(this);
        this.setData(i18n.pageData());
        this.setData({ statusText: this._statusText('idle') });
        wx.setNavigationBarTitle({ title: i18n.t('pm5NavTitle') });
        this._log(i18n.t('pm5LogReady'));
    },

    onShow() {
        i18n.syncTabBar(this, TAB_INDEX);
        wx.setNavigationBarTitle({ title: i18n.t('pm5NavTitle') });
        const lang = i18n.getLang();
        if (lang !== this._lang) {
            this._lang = lang;
            this._applyLang();
        } else {
            this.setData(i18n.pageData());
            this.setData({
                statusText: this._statusText(this.data.status),
                connectingTitle: this.data.deviceName ? i18n.fmt('pm5ConnectingFmt', this.data.deviceName) : '',
            });
        }
        if (this.data.status === 'connected') {
            wx.setKeepScreenOn({ keepScreenOn: true, fail: () => {} });
        }
        this._refresh();
    },

    onHide() {
        // 标签页切换不主动断开蓝牙，只恢复屏幕常亮设置
        wx.setKeepScreenOn({ keepScreenOn: false, fail: () => {} });
    },

    onShareAppMessage() {
        return {
            title: i18n.t('sharePm5Title'),
            desc: i18n.t('sharePm5Desc'),
            path: '/pages/pm5/pm5',
        };
    },

    onShareTimeline() {
        return { title: i18n.t('sharePm5Title'), query: '' };
    },

    // 卡片折叠/展开（点标题切换）
    toggleCard(e) {
        const key = e.currentTarget.dataset.card;
        if (!key || !Object.prototype.hasOwnProperty.call(this.data.collapsed, key)) return;
        const next = {};
        next['collapsed.' + key] = !this.data.collapsed[key];
        this.setData(next);
    },

    onUnload() {
        this._teardown();
    },

    // ---------- 语言 ----------
    toggleLang() {
        i18n.toggleLang();
        this._lang = i18n.getLang();
        this._applyLang();
        this._refresh();
    },

    _applyLang() {
        this.setData(i18n.pageData());
        wx.setNavigationBarTitle({ title: i18n.t('pm5NavTitle') });
        this.setData({
            statusText: this._statusText(this.data.status),
            connectingTitle: this.data.deviceName ? i18n.fmt('pm5ConnectingFmt', this.data.deviceName) : '',
            abilityDeltaText: '',
        });
        this._syncDevices();
        // 旧日志是上一语种生成的，切换后清空并记录当前状态，避免中英混排
        this._logs = [];
        this._logSeq = 0;
        this.setData({ logs: [] });
        if (this.data.status === 'connected') {
            this._log(i18n.t('pm5LogBleOk'));
            this._renderRaw();
        } else if (this.data.status === 'connecting' && this.data.deviceName) {
            this._log(i18n.fmt('pm5LogConnectingFmt', this.data.deviceName));
        } else if (this.data.status === 'scanning') {
            this._log(i18n.t('pm5LogScanning'));
        } else {
            this._log(i18n.t('pm5LogReady'));
        }
    },

    _statusText(status) {
        return i18n.t(STATUS_KEYS[status] || 'pm5StatusIdle');
    },

    // ---------- 日志 ----------
    _log(text) {
        this._logSeq += 1;
        const logs = this._logs.slice();
        logs.unshift({ id: this._logSeq, text: text });
        this._logs = logs.slice(0, 30);
        this.setData({ logs: this._logs });
    },

    _toast(key) {
        wx.showToast({ icon: 'none', title: i18n.t(key) });
    },

    _fail(detailKey) {
        this.setData({
            status: 'error',
            statusText: this._statusText('error'),
            connectingTitle: '',
        });
        wx.setKeepScreenOn({ keepScreenOn: false, fail: () => {} });
        if (detailKey) this._toast(detailKey);
    },

    _resetMetrics() {
        this._raw = null;
        this._session = rowing.createSession();
        this._savedForSession = false;
        this.setData(Object.assign({}, EMPTY_METRICS, {
            canSave: false,
            saved: false,
            saving: false,
            abilityDeltaText: '',
        }));
    },

    // ---------- 页面数据：今日签到 / 能力画像 / 最近日志 ----------
    async _refresh() {
        const seq = (this._refreshSeq || 0) + 1;
        this._refreshSeq = seq;
        const t = i18n.dict();
        const lang = i18n.getLang();
        const sessionRes = await store.getSession();
        if (seq !== this._refreshSeq) return;
        if (!sessionRes.data) {
            this.setData({
                signedIn: false,
                bound: false,
                today: [],
                ability: ability.buildView(null, t, lang),
                recentLogs: [],
                logCountText: '',
                trainingPlan: plan.buildPlan([], null, t, lang),
                teamBoard: { rows: [], rowers: 0, headText: '', totalText: '' },
            });
            return;
        }
        const [catRes, signupsRes, identRes, abilityRes, logsRes, teamRes] = await Promise.all([
            store.loadCatalog(),
            store.getAllSignups(),
            store.getMyIdentity(),
            store.getMyAbility(),
            store.getMyLogs(10),
            store.getTeamToday(),
        ]);
        if (seq !== this._refreshSeq) return;
        const identity = identRes && identRes.data ? identRes.data : { bound: false, name: '', memberId: '' };
        const myName = identity.bound ? identity.name : '';
        const todayStr = store.todayStr();
        const sessions = (catRes && catRes.data && catRes.data.sessions) || [];
        const signups = (signupsRes && signupsRes.data) || {};
        const statusKeys = {
            checked: 'pm5TodayChecked',
            booked: 'pm5TodayBooked',
            none: 'pm5TodayNone',
        };
        const todayList = sessions.filter(function (s) {
            return s.date === todayStr && s.type === 'land' && !s.archived;
        }).map(function (s) {
            const list = signups[s.id] || [];
            const mine = list.filter(function (b) {
                return (myName && b.name === myName) || (identity.memberId && b.memberId === identity.memberId);
            })[0];
            let status = 'none';
            if (mine) status = mine.checkedIn ? 'checked' : 'booked';
            return {
                id: s.id,
                title: lang === 'en' ? (s.titleEn || s.title) : (s.title || s.titleEn),
                time: s.time,
                status: status,
                statusText: t[statusKeys[status]],
            };
        });
        const abilityRow = abilityRes && !abilityRes.error ? abilityRes.data : null;
        const logs = logsRes && !logsRes.error ? logsRes.data : [];
        const manualPace = abilityRow && abilityRow.two_k_pace != null ? Number(abilityRow.two_k_pace) : null;
        this.setData({
            signedIn: true,
            bound: !!identity.bound,
            today: todayList,
            ability: ability.buildView(abilityRow, t, lang),
            recentLogs: logs.map(this._mapLog),
            logCountText: logs.length > 0 ? i18n.fmt('pm5LogCountFmt', logs.length) : '',
            trainingPlan: plan.buildPlan(logs, manualPace, t, lang),
            teamBoard: this._buildTeamBoard(teamRes && !teamRes.error ? teamRes.data : null, identity),
        });
    },

    // 今日团队动态：按距离排序的条形图（条长 = 本人距离 / 团队最大距离）
    _buildTeamBoard(board, identity) {
        const t = i18n.dict();
        const myMemberId = identity && identity.memberId ? identity.memberId : '';
        const rows = board && Array.isArray(board.rows) ? board.rows : [];
        const maxDist = rows.reduce(function (m, r) { return Math.max(m, Number(r.dist) || 0); }, 0);
        const view = rows.slice(0, 8).map(function (r) {
            const isSelf = myMemberId && r.who === myMemberId;
            const dist = Number(r.dist) || 0;
            return {
                who: r.who,
                nameLabel: isSelf ? t.dayBoardSelf : (r.name || '?'),
                isSelf: isSelf,
                distText: i18n.fmt('dayBoardDistFmt', dist),
                barPct: maxDist > 0 ? Math.max(4, Math.round(dist / maxDist * 100)) : 4,
            };
        });
        const rowers = board ? Number(board.rowers) || 0 : 0;
        const totalDist = board ? Number(board.total_dist) || 0 : 0;
        const totalDur = board ? Number(board.total_dur) || 0 : 0;
        return {
            rows: view,
            rowers: rowers,
            headText: rowers > 0 ? i18n.fmt('dayBoardColsFmt', rowers, board.logged || rowers) : '',
            totalText: rowers > 0 ? i18n.fmt('dayBoardTotalFmt', i18n.fmt('dayBoardDistFmt', totalDist), rowing.formatDuration(totalDur)) : '',
        };
    },

    _mapLog(row) {
        const l = row || {};
        const date = String(l.date || '').slice(5).replace('-', '/');
        const parts = [];
        if (l.avgPower > 0) parts.push(i18n.fmt('pm5LogPowerFmt', Math.round(l.avgPower)));
        if (l.avgStrokeRate > 0) parts.push(i18n.fmt('pm5LogRateFmt', l.avgStrokeRate));
        if (l.avgHeartRate > 0) parts.push(i18n.fmt('pm5LogHrFmt', Math.round(l.avgHeartRate)));
        if (l.calories > 0) parts.push(i18n.fmt('pm5LogKcalFmt', Math.round(l.calories)));
        return {
            id: l.id,
            dateLabel: date,
            distanceText: i18n.fmt('pm5LogDistFmt', Math.round(l.distanceM || 0)),
            durationText: rowing.formatDuration(l.durationSec || 0),
            paceText: rowing.formatPace(l.avgPaceSec || 0),
            subText: parts.join(' · '),
        };
    },

    // ---------- 1. 打开蓝牙并搜索设备 ----------
    startScan() {
        // 上一轮连接/异常残留：先释放旧连接再重新搜索
        if (this.data.deviceId) {
            wx.closeBLEConnection({ deviceId: this.data.deviceId, fail: () => {} });
            wx.setKeepScreenOn({ keepScreenOn: false, fail: () => {} });
        }
        this.stopScan(true);
        this._foundDevices = [];
        this.setData({
            status: 'scanning',
            statusText: this._statusText('scanning'),
            connectingTitle: '',
            deviceId: '',
            deviceName: '',
            devices: [],
            devicesLabel: '',
            scanEmpty: false,
            checkinText: '',
            checkinTone: '',
        });
        this._resetMetrics();

        wx.openBluetoothAdapter({
            success: () => this._discover(),
            fail: (err) => {
                const code = err && err.errCode;
                // 适配器已打开时部分机型会回调失败，直接进入搜索
                if (code === 10000) {
                    this._discover();
                    return;
                }
                const key = code === 10001 ? 'pm5BluetoothOff' : 'pm5BluetoothUnavailable';
                this._log(i18n.t('pm5LogAdapterFail'));
                this._fail(key);
            },
        });
    },

    _discover() {
        this._log(i18n.t('pm5LogBluetoothOn'));
        this._log(i18n.t('pm5LogScanning'));
        // 不再按 C2 服务 UUID 过滤：PM5 的广播包未必包含完整 128 位服务 UUID，
        // 一旦按服务过滤，iOS/部分安卓会直接搜不到设备（ErgData 却能连）。
        // 同时开启重复上报，以便从扫描响应里补到广播包没带上的 localName。
        wx.startBluetoothDevicesDiscovery({
            allowDuplicatesKey: true,
            success: () => {
                try { wx.offBluetoothDeviceFound(); } catch (e) { /* ignore */ }
                wx.onBluetoothDeviceFound(this._onFoundBound);
                this._armScanTimer();
            },
            fail: () => {
                this._log(i18n.t('pm5LogScanFail'));
                this._fail('pm5ScanFailed');
            },
        });
    },

    _armScanTimer() {
        clearTimeout(this._scanTimer);
        this._scanTimer = setTimeout(() => {
            this.stopScan();
        }, SCAN_TIMEOUT);
    },

    _onDeviceFound(res) {
        const list = (res && res.devices) || [];
        let changed = false;
        let newlyLikely = [];
        list.forEach((dev) => {
            if (!dev || !dev.deviceId) return;
            // 广播包常常不带名称，扫描响应里才有 localName；重复上报时用更完整的名字覆盖
            const name = dev.localName || dev.name || '';
            const likely = PM5_NAME_RE.test(name);
            const idx = this._foundDevices.findIndex(function (d) { return d.deviceId === dev.deviceId; });
            if (idx === -1) {
                this._foundDevices.push({ deviceId: dev.deviceId, name: name, RSSI: dev.RSSI, likely: likely });
                changed = true;
                if (likely || name) newlyLikely.push(name || i18n.t('pm5DeviceUnknown'));
                return;
            }
            const old = this._foundDevices[idx];
            const betterName = !!name && (!old.name || old.name === dev.deviceId || (!old.likely && likely));
            if (betterName) {
                old.name = name;
                old.likely = likely;
                changed = true;
            }
            if (dev.RSSI != null && dev.RSSI !== old.RSSI) {
                old.RSSI = dev.RSSI;
                changed = true;
            }
        });
        if (!changed) return;
        // 日志只记疑似划船机，其他设备不刷屏；无名称设备也记一条便于诊断
        newlyLikely.slice(0, 5).forEach((name) => {
            this._log(i18n.fmt('pm5LogFoundFmt', name));
        });
        this._syncDevices();
    },

    _syncDevices() {
        const list = this._foundDevices.slice().sort(function (a, b) {
            if (a.likely !== b.likely) return a.likely ? -1 : 1;
            return (b.RSSI == null ? -999 : b.RSSI) - (a.RSSI == null ? -999 : a.RSSI);
        }).slice(0, DEVICE_LIMIT);
        const devices = list.map(function (d) {
            const rssi = d.RSSI == null ? '--' : d.RSSI;
            return {
                deviceId: d.deviceId,
                name: d.name || i18n.t('pm5DeviceUnknown'),
                rssi: rssi,
                signalText: i18n.fmt('pm5SignalFmt', rssi),
                likely: !!d.likely,
                kindText: d.likely ? i18n.t('pm5DeviceLikely') : i18n.t('pm5DeviceOther'),
            };
        });
        this.setData({
            devices: devices,
            devicesLabel: i18n.fmt('pm5DevicesFmt', devices.length),
        });
    },

    stopScan(silent) {
        clearTimeout(this._scanTimer);
        wx.stopBluetoothDevicesDiscovery({ fail: () => {} });
        if (this.data.status === 'scanning') {
            this.setData({
                status: 'idle',
                statusText: this._statusText('idle'),
                scanEmpty: this.data.devices.length === 0,
            });
            // bindtap 会把事件对象传入，只有显式 true 才静默
            if (silent !== true) this._log(i18n.t('pm5LogScanStopped'));
        }
    },

    // ---------- 2. 连接设备 ----------
    connectDevice(e) {
        const dataset = e.currentTarget.dataset;
        const deviceId = dataset.deviceid;
        const name = dataset.name || 'PM5';
        this.stopScan(true);
        this._resetMetrics();
        this.setData({
            status: 'connecting',
            statusText: this._statusText('connecting'),
            deviceId: deviceId,
            deviceName: name,
            connectingTitle: i18n.fmt('pm5ConnectingFmt', name),
            devices: [],
            devicesLabel: '',
            scanEmpty: false,
            checkinText: '',
            checkinTone: '',
        });
        this._log(i18n.fmt('pm5LogConnectingFmt', name));

        wx.createBLEConnection({
            deviceId: deviceId,
            timeout: 10000,
            success: () => {
                this._log(i18n.t('pm5LogBleOk'));
                wx.setKeepScreenOn({ keepScreenOn: true, fail: () => {} });
                setTimeout(() => {
                    if (this.data.deviceId) this._getServices(deviceId);
                }, 300);
            },
            fail: () => {
                this._log(i18n.t('pm5LogBleFail'));
                this._fail('pm5ConnectFailed');
                // PM5 同一时间只能连接一个主机：ErgData 若还连着，小程序必然连不上。
                wx.showModal({
                    title: i18n.t('pm5ConnectFailTitle'),
                    content: i18n.t('pm5ConnectFailDesc'),
                    confirmText: i18n.t('pm5RetryLabel'),
                    cancelText: i18n.t('close'),
                    success: (r) => { if (r.confirm) this.startScan(); },
                });
            },
        });
    },

    // ---------- 3. 发现服务：优先 C2 Rowing，找不到则遍历全部服务 ----------
    _getServices(deviceId) {
        wx.getBLEDeviceServices({
            deviceId: deviceId,
            success: (res) => {
                const services = (res && res.services) || [];
                let svc = null;
                for (let i = 0; i < services.length; i += 1) {
                    if (sameUuid(services[i].uuid, SERVICE_ID)) {
                        svc = services[i];
                        break;
                    }
                }
                if (!svc) {
                    // 不同系统/固件返回的服务 UUID 写法可能不同（大小写、长/短格式）。
                    // 直接遍历所有服务找 0x0031/0x0032/0x0033，避免服务名对不上就放弃连接。
                    this._log(i18n.t('pm5LogServiceFallback'));
                    this._getCharacteristicsAcrossServices(deviceId, services);
                    return;
                }
                this._log(i18n.t('pm5LogServiceOk'));
                this._getCharacteristics(deviceId, svc.uuid);
            },
            fail: () => {
                this._log(i18n.t('pm5LogServiceMissing'));
                this._fail('pm5ServiceMissing');
            },
        });
    },

    // 遍历全部服务的特征（兼容 UUID 格式差异）
    _getCharacteristicsAcrossServices(deviceId, services) {
        const list = services || [];
        if (!list.length) {
            this._log(i18n.t('pm5LogServiceMissing'));
            this._fail('pm5ServiceMissing');
            return;
        }
        let done = 0;
        const entries = [];
        const finish = () => {
            done += 1;
            if (done < list.length) return;
            if (!entries.length) {
                this._log(i18n.t('pm5LogServiceMissing'));
                this._fail('pm5ServiceMissing');
                return;
            }
            this._setupCharacteristics(deviceId, entries);
        };
        list.forEach((s) => {
            wx.getBLEDeviceCharacteristics({
                deviceId: deviceId,
                serviceId: s.uuid,
                success: (r) => {
                    ((r && r.characteristics) || []).forEach((c) => {
                        entries.push({ char: c, serviceId: s.uuid });
                    });
                    finish();
                },
                fail: finish,
            });
        });
    },

    // ---------- 4. 特征值：采样率 + 订阅通知 ----------
    _getCharacteristics(deviceId, serviceId) {
        wx.getBLEDeviceCharacteristics({
            deviceId: deviceId,
            serviceId: serviceId,
            success: (res) => {
                const chars = (res && res.characteristics) || [];
                this._setupCharacteristics(deviceId, chars.map((c) => ({ char: c, serviceId: serviceId })));
            },
            fail: () => {
                this._log(i18n.t('pm5LogServiceMissing'));
                this._fail('pm5ServiceMissing');
            },
        });
    },

    // 统一处理特征：entries = [{ char, serviceId }]
    _setupCharacteristics(deviceId, entries) {
        const chars = (entries || []).map((e) => e.char);

        // 先注册数据监听，再订阅特征值
        if (!this._listening) {
            wx.onBLECharacteristicValueChange(this._onDataBound);
            this._listening = true;
        }

        // 采样率设为 100ms（0x03），数据更流畅
        const rateEntry = (entries || []).filter((e) => findCharacteristic([e.char], C2.CHAR.SAMPLE_RATE))[0];
        if (rateEntry && rateEntry.char.properties && rateEntry.char.properties.write) {
            const buf = new ArrayBuffer(1);
            new Uint8Array(buf)[0] = 0x03;
            wx.writeBLECharacteristicValue({
                deviceId: deviceId,
                serviceId: rateEntry.serviceId,
                characteristicId: rateEntry.char.uuid,
                value: buf,
                success: () => this._log(i18n.t('pm5LogRateSet')),
                fail: () => this._log(i18n.t('pm5LogRateFail')),
            });
        }

        let candidates = 0;
        let failed = 0;
        let subscribed = 0;

        CHAR_IDS.forEach((cid) => {
            // 优先 C2 服务下的特征，找不到再接受其他服务下同 UUID 的特征
            let target = (entries || []).filter(function (e) {
                return findCharacteristic([e.char], cid) && sameUuid(e.serviceId, SERVICE_ID);
            })[0];
            if (!target) target = (entries || []).filter((e) => findCharacteristic([e.char], cid))[0];
            if (!target) return;
            const props = target.char.properties || {};
            if (!props.notify && !props.indicate) return;
            candidates += 1;
            const shortId = String(cid).split('-')[0];
            wx.notifyBLECharacteristicValueChange({
                deviceId: deviceId,
                serviceId: target.serviceId,
                characteristicId: target.char.uuid,
                state: true,
                success: () => {
                    subscribed += 1;
                    this._log(i18n.fmt('pm5LogSubscribedFmt', shortId));
                    if (subscribed === 1) this._markConnected();
                },
                fail: () => {
                    failed += 1;
                    this._log(i18n.fmt('pm5LogSubscribeFailFmt', shortId));
                    if (failed === candidates && subscribed === 0) {
                        this._fail('pm5ServiceMissing');
                    }
                },
            });
        });

        if (candidates === 0) {
            this._log(i18n.t('pm5LogServiceMissing'));
            this._fail('pm5ServiceMissing');
        }
    },

    _markConnected() {
        if (this.data.status === 'connected') return;
        this.setData({
            status: 'connected',
            statusText: this._statusText('connected'),
            connectingTitle: '',
        });
        this._renderRaw();
        wx.showToast({ icon: 'success', title: i18n.t('pm5ConnectedToast') });
        // 连接 PM5 即完成当天陆上训练报名的签到（服务端幂等）
        this._doCheckin();
    },

    // ---------- 5. 连接即签到 ----------
    async _doCheckin() {
        const res = await store.checkinPm5Today();
        if (res.error) {
            const msg = i18n.errMsg(res.error);
            this.setData({ checkinText: msg, checkinTone: 'warn' });
            this._log(msg);
            wx.showToast({ icon: 'none', title: msg, duration: 2500 });
            return;
        }
        const rows = res.data || [];
        if (!rows.length) {
            const text = i18n.t('pm5CheckinNoSession');
            this.setData({ checkinText: text, checkinTone: 'muted' });
            this._log(text);
            return;
        }
        // 签到成功（含补报名后签到）触发积分发放（服务端幂等；带训场次 x1.5 由服务端判定）
        const granted = rows.filter(function (r) { return r.action === 'checked_in' || r.action === 'booked_in'; });
        granted.forEach(function (r) {
            store.grantCheckinPoints(r.sessionId).catch(function () {});
        });
        const lang = i18n.getLang();
        const pickTitle = function (r) {
            return lang === 'en' ? (r.titleEn || r.title) : (r.title || r.titleEn);
        };
        const sep = i18n.t('pm5ListSep');
        const done = rows.filter(function (r) { return r.action === 'checked_in' || r.action === 'booked_in'; });
        const already = rows.filter(function (r) { return r.action === 'already'; });
        const full = rows.filter(function (r) { return r.action === 'full'; });
        let text = '';
        let tone = 'muted';
        let toastKey = '';
        if (done.length) {
            text = i18n.fmt('pm5CheckinDoneFmt', done.map(pickTitle).join(sep));
            tone = 'ok';
            toastKey = 'pm5CheckinToast';
        } else if (already.length) {
            text = i18n.fmt('pm5CheckinAlreadyFmt', already.map(pickTitle).join(sep));
            tone = 'ok';
            toastKey = 'pm5CheckinNoNewToast';
        } else if (full.length) {
            text = i18n.t('pm5CheckinFull');
            tone = 'warn';
            toastKey = 'pm5CheckinFull';
        }
        this.setData({ checkinText: text, checkinTone: tone });
        this._log(text);
        if (toastKey) wx.showToast({ icon: tone === 'ok' ? 'success' : 'none', title: i18n.t(toastKey) });
        this._refresh();
    },

    // ---------- 6. 接收并解析数据 ----------
    _onData(res) {
        const uuid = res && res.characteristicId;
        const buf = res && res.value;
        if (!this._raw) this._raw = {};
        let changed = false;

        if (sameUuid(uuid, C2.CHAR.GENERAL_STATUS)) {
            const parsed = C2.parseGeneralStatus(buf);
            if (parsed) {
                this._raw.general = parsed;
                changed = true;
            }
        } else if (sameUuid(uuid, C2.CHAR.ADDITIONAL_STATUS_1)) {
            const parsed = C2.parseAdditionalStatus1(buf);
            if (parsed) {
                this._raw.additional1 = parsed;
                changed = true;
            }
        } else if (sameUuid(uuid, C2.CHAR.ADDITIONAL_STATUS_2)) {
            const parsed = C2.parseAdditionalStatus2(buf);
            if (parsed) {
                this._raw.additional2 = parsed;
                changed = true;
            }
        }

        if (changed) this._renderRaw();
    },

    _recordSample() {
        if (!this._raw) return;
        const g = this._raw.general || {};
        const a1 = this._raw.additional1 || {};
        const a2 = this._raw.additional2 || {};
        const elapsed = a1.elapsedTime != null ? a1.elapsedTime : (g.elapsedTime || 0);
        const sample = {
            t: Date.now(),
            elapsed: elapsed,
            distance: g.distance || 0,
            pace: a1.currentPace || 0,
            avgPace: a1.averagePace || 0,
            power: a2.averagePower != null ? a2.averagePower : 0,
            strokeRate: a1.strokeRate || 0,
            heartRate: a1.heartRate || 0,
            calories: a2.totalCalories || 0,
            drag: g.dragFactor || 0,
            erg: a1.ergTypeName || '',
        };
        rowing.pushSample(this._session, sample);
    },

    _renderRaw() {
        const vm = C2.mergeToViewModel(this._raw || {});
        this._recordSample();
        const summary = rowing.summarize(this._session);
        const strokeKey = STROKE_KEYS[vm.strokeState];
        const workoutKey = WORKOUT_KEYS[vm.workoutState];
        const canSave = this.data.status === 'connected' && rowing.canSave(summary) && !this._savedForSession;
        this.setData({
            pace: vm.pace,
            avgPace: vm.avgPace,
            avgPaceText: i18n.fmt('pm5AvgFmt', vm.avgPace),
            strokeRate: vm.strokeRate,
            power: vm.power,
            heartRate: vm.heartRate,
            distance: vm.distance,
            calories: vm.calories,
            elapsed: vm.elapsed,
            dragFactor: vm.dragFactor,
            strokeStateText: strokeKey ? i18n.t(strokeKey) : '--',
            workoutStateText: workoutKey ? i18n.t(workoutKey) : '--',
            ergType: vm.ergType && vm.ergType !== 'Unknown' ? vm.ergType : 'PM5',
            canSave: canSave,
            saved: !!this._savedForSession,
        });
    },

    // ---------- 7. 保存本次成绩到训练日志（并校准能力画像） ----------
    // ---------- 个性化训练方案：2K 成绩时间输入器 ----------
    openPlanEdit() {
        const tp = this.data.trainingPlan || {};
        // 已有 2K 基准配速则定位到当前成绩，否则默认 7:30.0
        const total = tp.has ? Number(tp.pace) * 4 : 450;
        this._setPlanPick(pickerIndexesFromTotal(total));
        this.setData({ planEditOpen: true });
    },

    closePlanEdit() {
        this.setData({ planEditOpen: false });
    },

    // 全局下探：点击团队看板人名打开公开个人主页（who 即 member_id）
    goProfile(event) {
        const id = event.currentTarget.dataset.pid;
        if (!id) return;
        wx.navigateTo({ url: '/pages/profile/profile?id=' + id });
    },

    noop() {},

    // 记录滚轮位置并刷新预览（标准 2K 成绩 + 对应配速）
    _setPlanPick(idx) {
        const src = Array.isArray(idx) ? idx : [];
        const value = [
            Math.max(0, Math.min(PICK_MINUTES.length - 1, Number(src[0]) || 0)),
            Math.max(0, Math.min(PICK_SECONDS.length - 1, Number(src[1]) || 0)),
            Math.max(0, Math.min(PICK_TENTHS.length - 1, Number(src[2]) || 0)),
        ];
        const total = pickerTotalSeconds(value[0], value[1], value[2]);
        const totalText = formatTwoKTime(total);
        const paceText = rowing.formatPace(twoKPaceFromTotal(total));
        this.setData({
            planPickValue: value,
            planPickPreview: i18n.fmt('planPickPreviewFmt', totalText, paceText),
        });
    },

    onPlanPickChange(e) {
        this._setPlanPick((e && e.detail && e.detail.value) || []);
    },

    async savePlanTwoK() {
        const v = this.data.planPickValue || [3, 30, 0];
        const pace = twoKPaceFromTotal(pickerTotalSeconds(v[0], v[1], v[2]));
        if (!pace || pace < plan.MANUAL_MIN || pace > plan.MANUAL_MAX) {
            this._toast('planInvalidRange');
            return;
        }
        wx.showLoading({ title: i18n.t('pm5Saving') });
        const res = await store.saveMyTwoK(pace);
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ icon: 'none', title: i18n.errMsg(res.error) || i18n.t('planSaveFail'), duration: 2500 });
            return;
        }
        await this._refresh();
        this.setData({ planEditOpen: false });
        wx.showToast({ icon: 'success', title: i18n.t('planSaved') });
    },

    async clearPlanTwoK() {
        wx.showLoading({ title: i18n.t('pm5Saving') });
        const res = await store.saveMyTwoK(0);
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ icon: 'none', title: i18n.errMsg(res.error) || i18n.t('planSaveFail'), duration: 2500 });
            return;
        }
        await this._refresh();
        this.setData({ planEditOpen: false });
        wx.showToast({ icon: 'success', title: i18n.t('planCleared') });
    },

    async saveLog() {
        if (this.data.saving || this._savedForSession) return;
        const summary = rowing.summarize(this._session);
        if (!rowing.canSave(summary)) {
            this._toast('pm5SaveNeedData');
            return;
        }
        this.setData({ saving: true });
        const t = i18n.dict();
        const curForm = (this.data.ability && this.data.ability.form) ? this.data.ability.form : ability.defaults();
        const applied = rowing.applySession(curForm, summary);
        const updateAbility = applied.meaningful;
        const res = await store.savePm5Log(summary, updateAbility ? applied.form : null);
        if (res.error) {
            this.setData({ saving: false });
            this._log(i18n.t('pm5SaveFail'));
            wx.showToast({ icon: 'none', title: i18n.errMsg(res.error) || i18n.t('pm5SaveFail'), duration: 2500 });
            return;
        }
        this._savedForSession = true;
        let deltaText = '';
        if (updateAbility) {
            if (applied.changes.length) {
                const parts = applied.changes.map(function (c) {
                    const dim = ability.DIMS.filter(function (d) { return d.key === c.key; })[0];
                    const label = dim ? (t[dim.labelKey] || c.key) : c.key;
                    return i18n.fmt('pm5AbilityChangeFmt', label, c.from, c.to);
                });
                deltaText = i18n.fmt('pm5AbilityUpdatedFmt', parts.join(' · '));
            } else {
                deltaText = t.pm5AbilityKept;
            }
        } else {
            deltaText = t.pm5AbilityNotCounted;
        }
        await this._refresh();
        this.setData({ saving: false, saved: true, canSave: false, abilityDeltaText: deltaText });
        this._log(i18n.t('pm5SavedToast'));
        wx.showToast({ icon: 'success', title: i18n.t('pm5SavedToast') });
        // 训练日志保存后触发 PM5 积分发放（每天首条有效训练 +8，服务端幂等）
        store.grantPm5Points().catch(function () {});
    },

    // ---------- 8. 断开连接 ----------
    disconnect() {
        this._teardown();
        this._resetMetrics();
        this.setData({
            status: 'idle',
            statusText: this._statusText('idle'),
            connectingTitle: '',
            deviceId: '',
            deviceName: '',
            devices: [],
            devicesLabel: '',
            checkinText: '',
            checkinTone: '',
        });
        this._log(i18n.t('pm5LogDisconnected'));
        wx.showToast({ icon: 'none', title: i18n.t('pm5DisconnectedToast') });
    },

    _teardown() {
        clearTimeout(this._scanTimer);
        wx.stopBluetoothDevicesDiscovery({ fail: () => {} });
        try { wx.offBluetoothDeviceFound(); } catch (e) { /* ignore */ }
        try { wx.offBLECharacteristicValueChange(); } catch (e) { /* ignore */ }
        try { wx.setKeepScreenOn({ keepScreenOn: false, fail: () => {} }); } catch (e) { /* ignore */ }
        const deviceId = this.data.deviceId;
        if (deviceId) {
            wx.closeBLEConnection({ deviceId: deviceId, fail: () => {} });
        }
        try { wx.closeBluetoothAdapter({ fail: () => {} }); } catch (e) { /* ignore */ }
        this._raw = null;
        this._listening = false;
    },
});
