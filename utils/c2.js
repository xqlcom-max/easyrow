// Concept2 PM5 蓝牙数据解析模块
// 依据《PM5 Bluetooth Smart Communications Interface Definition》Rev 1.30
// 所有多字节数值均为小端序（低位字节在前）；配速、功率、距离等换算都在此完成。

// C2 基础 UUID：CE06XXXX-43E5-11E4-916C-0800200C9A66
const BASE_UUID = 'CE06XXXX-43E5-11E4-916C-0800200C9A66';

// 常用服务 / 特征值
const SERVICE = {
    ROWING: 'ce060030-43e5-11e4-916c-0800200c9a66',   // C2 Rowing Service
    CONTROL: 'ce060020-43e5-11e4-916c-0800200c9a66',  // C2 PM Control Service
    DEVINFO: 'ce060010-43e5-11e4-916c-0800200c9a66',  // C2 Device Info Service
};

const CHAR = {
    GENERAL_STATUS: 'ce060031-43e5-11e4-916c-0800200c9a66',       // 0x0031 通用状态
    ADDITIONAL_STATUS_1: 'ce060032-43e5-11e4-916c-0800200c9a66',  // 0x0032 附加状态 1
    ADDITIONAL_STATUS_2: 'ce060033-43e5-11e4-916c-0800200c9a66',  // 0x0033 附加状态 2
    SAMPLE_RATE: 'ce060034-43e5-11e4-916c-0800200c9a66',          // 0x0034 采样率（写）
    STROKE_DATA: 'ce060035-43e5-11e4-916c-0800200c9a66',          // 0x0035 每桨数据
    ADDITIONAL_STROKE: 'ce060036-43e5-11e4-916c-0800200c9a66',    // 0x0036 附加每桨数据
    PM_RECEIVE: 'ce060021-43e5-11e4-916c-0800200c9a66',           // 0x0021 CSAFE 写
    PM_TRANSMIT: 'ce060022-43e5-11e4-916c-0800200c9a66',          // 0x0022 CSAFE 读 / 通知
};

// ArrayBuffer -> Uint8Array（微信回调里 value 为 ArrayBuffer）
function toBytes(buffer) {
    if (!buffer) return new Uint8Array(0);
    if (buffer instanceof Uint8Array) return buffer;
    return new Uint8Array(buffer);
}

// ---- 小端序读取工具 ----
function u8(b, i) { return b[i]; }
function u16(b, i) { return b[i] | (b[i + 1] << 8); }
function u24(b, i) { return b[i] | (b[i + 1] << 8) | (b[i + 2] << 16); }

// ---- 枚举映射（协议英文名；界面显示由页面按语言映射） ----
const WORKOUT_TYPE = [
    'Just Row / No Splits', 'Just Row / Splits', 'Fixed Distance / No Splits',
    'Fixed Distance / Splits', 'Fixed Time / No Splits', 'Fixed Time / Splits',
    'Fixed Time / Interval', 'Fixed Distance / Interval', 'Variable Interval',
    'Variable / Undefined Rest Interval', 'Fixed Calorie', 'Fixed Watt Minutes',
    'Fixed Calories / Interval',
];

const ROWING_STATE = ['Inactive', 'Active'];
const STROKE_STATE = ['Waiting for stroke', 'Drive', 'Recovery'];
const WORKOUT_STATE = [
    'Intro / Waiting', 'Workout', 'Interval Work', 'Interval Rest',
    'Wait to Row', 'Workout End', 'Workout Logged', 'Workout Terminated',
];

const ERG_TYPE = {
    0: 'RowErg D', 1: 'RowErg C', 2: 'RowErg A', 3: 'RowErg B', 5: 'RowErg E',
    7: 'RowErg Simulator', 8: 'RowErg Dynamic',
    16: 'Slides A', 17: 'Slides B', 18: 'Slides C', 19: 'Slides D', 20: 'Slides E',
    32: 'Slides Dynamic', 64: 'Dyno', 128: 'SkiErg', 143: 'SkiErg Simulator',
    192: 'BikeErg', 193: 'BikeErg Arms', 194: 'BikeErg No Arms', 207: 'BikeErg Simulator',
    224: 'MultiErg Row', 225: 'MultiErg Ski', 226: 'MultiErg Bike',
};

// 解析 0x0031 通用状态（19 字节）
function parseGeneralStatus(buffer) {
    const b = toBytes(buffer);
    if (b.length < 19) return null;
    return {
        elapsedTime: u24(b, 0) * 0.01,            // 秒
        distance: u24(b, 3) * 0.1,                // 米
        workoutType: u8(b, 6),
        workoutTypeName: WORKOUT_TYPE[u8(b, 6)] || 'Unknown',
        intervalType: u8(b, 7),
        workoutState: u8(b, 8),
        workoutStateName: WORKOUT_STATE[u8(b, 8)] || 'Unknown',
        rowingState: u8(b, 9),
        rowingStateName: ROWING_STATE[u8(b, 9)] || 'Unknown',
        strokeState: u8(b, 10),
        strokeStateName: STROKE_STATE[u8(b, 10)] || 'Unknown',
        totalWorkDistance: u24(b, 11),            // 米
        workoutDuration: u24(b, 14) * 0.01,       // 秒
        workoutDurationType: u8(b, 17),
        dragFactor: u8(b, 18),                    // 阻力系数
    };
}

// 解析 0x0032 附加状态 1（17 字节）：桨频 / 配速 / 心率 / 速度
function parseAdditionalStatus1(buffer) {
    const b = toBytes(buffer);
    if (b.length < 17) return null;
    const hr = u8(b, 6);
    return {
        elapsedTime: u24(b, 0) * 0.01,
        speed: u16(b, 3) * 0.001,                 // m/s
        strokeRate: u8(b, 5),                     // 桨 / 分
        heartRate: hr === 255 ? null : hr,        // 255 = 无效
        currentPace: u16(b, 7) * 0.01,            // 秒 / 500 米
        averagePace: u16(b, 9) * 0.01,
        restDistance: u16(b, 11),
        restTime: u24(b, 13) * 0.01,
        ergType: u8(b, 16),
        ergTypeName: ERG_TYPE[u8(b, 16)] || 'Unknown',
    };
}

// 解析 0x0033 附加状态 2（20 字节）：平均功率 / 卡路里 / 分段数据
function parseAdditionalStatus2(buffer) {
    const b = toBytes(buffer);
    if (b.length < 20) return null;
    return {
        elapsedTime: u24(b, 0) * 0.01,
        intervalCount: u8(b, 3),
        averagePower: u16(b, 4),                  // 瓦
        totalCalories: u16(b, 6),                 // 千卡
        splitAvgPace: u16(b, 8) * 0.01,
        splitAvgPower: u16(b, 10),
        splitAvgCalories: u16(b, 12),
        lastSplitTime: u24(b, 14) * 0.1,
        lastSplitDistance: u24(b, 17),
    };
}

// 配速：秒/500 米 -> "2:05.3"
function formatPace(secPer500m) {
    if (!secPer500m || secPer500m <= 0) return '--:--';
    const m = Math.floor(secPer500m / 60);
    const s = secPer500m - m * 60;
    const sText = s.toFixed(1);
    return m + ':' + (sText.length < 4 ? ('000' + sText).slice(-4) : sText);
}

// 时间：秒 -> "12:34.5"
function formatTime(sec) {
    if (sec == null || sec < 0) return '--:--';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const d = Math.floor((sec * 10) % 10);
    return pad2(m) + ':' + pad2(s) + '.' + d;
}

function pad2(n) {
    return n < 10 ? '0' + n : String(n);
}

// 把三包数据合并成页面直接渲染的视图模型（不含需要翻译的状态名）
function mergeToViewModel(data) {
    const g = (data && data.general) || {};
    const a1 = (data && data.additional1) || {};
    const a2 = (data && data.additional2) || {};
    const elapsedSec = a1.elapsedTime != null ? a1.elapsedTime : g.elapsedTime;
    return {
        pace: formatPace(a1.currentPace),
        avgPace: formatPace(a1.averagePace),
        strokeRate: a1.strokeRate != null ? a1.strokeRate : '--',
        power: a2.averagePower != null ? a2.averagePower : '--',
        heartRate: a1.heartRate != null ? a1.heartRate : '--',
        distance: g.distance != null ? Math.round(g.distance) : 0,
        calories: a2.totalCalories != null ? a2.totalCalories : 0,
        elapsed: formatTime(elapsedSec),
        dragFactor: g.dragFactor != null ? g.dragFactor : '--',
        strokeState: g.strokeState != null ? g.strokeState : -1,
        strokeStateName: g.strokeStateName || 'Unknown',
        workoutState: g.workoutState != null ? g.workoutState : -1,
        workoutStateName: g.workoutStateName || 'Unknown',
        ergType: a1.ergTypeName || 'PM5',
    };
}

module.exports = {
    BASE_UUID,
    SERVICE,
    CHAR,
    parseGeneralStatus,
    parseAdditionalStatus1,
    parseAdditionalStatus2,
    formatPace,
    formatTime,
    mergeToViewModel,
};
