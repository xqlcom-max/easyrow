// 个性化 C2 训练方案：以个人 2K 配速（秒/500m）为基准生成强度区间配速与训练组合。
// 2K 配速来源：优先本人手动修正值（member_abilities.two_k_pace），
// 否则从训练日志中距离约 2000 米（1900–2100m）的记录取最优（最小）配速。
// 纯函数模块：只依赖 rowing 的配速格式化，不访问云数据库，便于单测。

const rowing = require('./rowing');

const TWO_K_MIN = 1900; // 2K 识别距离下限（米）
const TWO_K_MAX = 2100; // 上限
const MANUAL_MIN = 80;  // 手动配速有效下限（秒/500m）
const MANUAL_MAX = 240;

// 经典 5 档强度区间（相对 2K 配速的秒/500m 差值，源自常见划船训练分区）
// delta>0 更慢更轻松；delta<0 更快更冲刺
const ZONES = [
    { key: 'recovery', delta: 25, labelKey: 'planZoneRecovery', effortKey: 'planEffRecovery', shortZh: '恢复', shortEn: 'Easy', abbr: 'UT2' },
    { key: 'steady', delta: 15, labelKey: 'planZoneSteady', effortKey: 'planEffSteady', shortZh: '有氧', shortEn: 'Aerobic', abbr: 'UT1' },
    { key: 'threshold', delta: 6, labelKey: 'planZoneThreshold', effortKey: 'planEffThreshold', shortZh: '阈值', shortEn: 'Threshold', abbr: 'AT' },
    { key: 'race', delta: 0, labelKey: 'planZoneRace', effortKey: 'planEffRace', shortZh: '竞速', shortEn: 'Race', abbr: 'TR' },
    { key: 'sprint', delta: -8, labelKey: 'planZoneSprint', effortKey: 'planEffSprint', shortZh: '无氧', shortEn: 'Anaerobic', abbr: 'AN' },
];

// 训练组合模板：zone 决定目标配速，标题/说明文案由 i18n 提供（{0} 替换为目标配速）
const WORKOUTS = [
    { zone: 'steady', titleKey: 'planWkSteadyTitle', descKey: 'planWkSteadyDesc' },
    { zone: 'threshold', titleKey: 'planWkThresholdTitle', descKey: 'planWkThresholdDesc' },
    { zone: 'race', titleKey: 'planWkRaceTitle', descKey: 'planWkRaceDesc' },
    { zone: 'sprint', titleKey: 'planWkSprintTitle', descKey: 'planWkSprintDesc' },
    { zone: 'recovery', titleKey: 'planWkRecoveryTitle', descKey: 'planWkRecoveryDesc' },
];

function fmt(template, args) {
    let s = String(template == null ? '' : template);
    for (let i = 0; i < args.length; i += 1) {
        s = s.split('{' + i + '}').join(String(args[i]));
    }
    return s;
}

function round1(n) {
    return Math.round(Number(n) * 10) / 10;
}

// 从训练日志识别 2K 配速。
// @return { pace, date, distanceM, count, source:'log' } 或 null
function detectTwoK(logs) {
    const list = Array.isArray(logs) ? logs : [];
    const matches = list.filter(function (l) {
        const d = Number(l && l.distanceM) || 0;
        const p = Number(l && l.avgPaceSec) || 0;
        return d >= TWO_K_MIN && d <= TWO_K_MAX && p > 0;
    });
    if (!matches.length) return null;
    let best = matches[0];
    for (let i = 1; i < matches.length; i += 1) {
        const p = Number(matches[i].avgPaceSec);
        const bp = Number(best.avgPaceSec);
        // 取最快配速；相同配速取日期更新的一条
        if (p < bp || (p === bp && String(matches[i].date) > String(best.date))) best = matches[i];
    }
    return {
        pace: round1(best.avgPaceSec),
        date: String(best.date || ''),
        distanceM: Math.round(Number(best.distanceM) || 0),
        count: matches.length,
        source: 'log',
    };
}

// 依据 2K 配速生成 5 档强度区间；每个区间附中文简称（short）与英文代号（abbr）。
function buildZones(twoKPace, t, lang) {
    const base = round1(twoKPace);
    const en = lang === 'en';
    return ZONES.map(function (z) {
        const pace = round1(base + z.delta);
        return {
            key: z.key,
            delta: z.delta,
            deltaText: z.delta > 0 ? '+' + z.delta : String(z.delta),
            label: (t && t[z.labelKey]) || z.key,
            short: en ? z.shortEn : z.shortZh,
            shortZh: z.shortZh,
            shortEn: z.shortEn,
            abbr: z.abbr,
            effort: (t && t[z.effortKey]) || '',
            paceSec: pace,
            paceText: rowing.formatPace(pace),
        };
    });
}

// 依据强度区间生成训练组合
function buildWorkouts(zones, t) {
    const byKey = {};
    zones.forEach(function (z) { byKey[z.key] = z; });
    return WORKOUTS.map(function (w) {
        const z = byKey[w.zone] || { label: w.zone, paceText: '--:--', paceSec: 0 };
        return {
            zone: w.zone,
            zoneLabel: z.label,
            title: (t && t[w.titleKey]) || w.titleKey,
            desc: fmt((t && t[w.descKey]) || '', [z.paceText]),
            paceText: z.paceText,
            paceSec: z.paceSec,
        };
    });
}

/**
 * 生成完整方案模型。
 * @param logs 训练日志数组（store.mapTrainingLog 形状）
 * @param manualPace 手动修正的 2K 配速（秒/500m），空/0 表示使用日志识别
 * @param t i18n 字典
 * @param lang 当前语种（zh / en），决定中文简称或英文简称
 * @return { has, pace, paceText, source, sourceText, dateText, count, zones, workouts, hintKey }
 */
function buildPlan(logs, manualPace, t, lang) {
    const manual = Number(manualPace) || 0;
    const detected = detectTwoK(logs);
    let pace = 0;
    let source = '';
    let dateText = '';
    let count = 0;

    if (manual >= MANUAL_MIN && manual <= MANUAL_MAX) {
        pace = round1(manual);
        source = 'manual';
    } else if (detected) {
        pace = detected.pace;
        source = 'log';
        dateText = detected.date;
        count = detected.count;
    } else {
        return {
            has: false,
            source: 'none',
            pace: 0,
            paceText: '--:--',
            sourceText: '',
            dateText: '',
            count: 0,
            zones: [],
            workouts: [],
            hintKey: 'planNo2K',
        };
    }

    const zones = buildZones(pace, t, lang);
    const workouts = buildWorkouts(zones, t);
    let sourceText = '';
    if (source === 'manual') {
        sourceText = fmt((t && t.planSrcManual) || '', []);
    } else {
        const shortDate = dateText ? dateText.slice(5).replace('-', '/') : '';
        sourceText = fmt((t && t.planSrcLog) || '', [count, shortDate]);
    }
    return {
        has: true,
        source: source,
        pace: pace,
        paceText: rowing.formatPace(pace),
        sourceText: sourceText,
        dateText: dateText,
        count: count,
        zones: zones,
        workouts: workouts,
        hintKey: '',
    };
}

module.exports = {
    TWO_K_MIN,
    TWO_K_MAX,
    MANUAL_MIN,
    MANUAL_MAX,
    ZONES,
    WORKOUTS,
    detectTwoK,
    buildZones,
    buildWorkouts,
    buildPlan,
    fmt,
};
