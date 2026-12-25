// 划船训练数据：PM5 采样汇总 + 个人能力画像校准。
// 采样来自 PM5 三包（general / additional1 / additional2），由 pm5 页在每次收到数据时记录。
// 能力映射不新增维度，只把「速度 / 耐力 / 力量 / 技术」四个维度向实测值逐步靠拢；水感 / 协作保留人工自评。

const ability = require('./ability');

const MIN_SAVE_SEC = 5;       // 至少运动 5 秒才允许保存日志
const MIN_SAVE_DIST = 10;     // 或者有 10 米以上距离
const ABLE_MIN_SEC = 60;      // 至少 1 分钟才参与能力校准
const ABLE_MIN_DIST = 100;    // 且至少 100 米
const MAX_SAMPLES = 600;

function pad2(n) {
    return n < 10 ? '0' + n : String(n);
}

function clamp(v, lo, hi) {
    if (isNaN(v)) return lo;
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

// 分段线性映射：points 按 x 升序排列的 [x, y]
function interp(x, points) {
    if (!points || !points.length) return 1;
    if (x <= points[0][0]) return points[0][1];
    const last = points[points.length - 1];
    if (x >= last[0]) return last[1];
    for (let i = 1; i < points.length; i += 1) {
        const p0 = points[i - 1];
        const p1 = points[i];
        if (x <= p1[0]) {
            const ratio = (x - p0[0]) / (p1[0] - p0[0]);
            return p0[1] + (p1[1] - p0[1]) * ratio;
        }
    }
    return last[1];
}

function createSession() {
    return { samples: [] };
}

// 记录一次采样（仅保留有意义的数值）
function pushSample(session, sample) {
    if (!session || !sample) return;
    const s = {
        t: sample.t || Date.now(),
        elapsed: Number(sample.elapsed) || 0,
        distance: Number(sample.distance) || 0,
        pace: Number(sample.pace) || 0,
        avgPace: Number(sample.avgPace) || 0,
        power: Number(sample.power) || 0,
        strokeRate: Number(sample.strokeRate) || 0,
        heartRate: Number(sample.heartRate) || 0,
        calories: Number(sample.calories) || 0,
        drag: Number(sample.drag) || 0,
        erg: sample.erg || '',
    };
    const list = session.samples;
    const prev = list[list.length - 1];
    // 完全重复的包（同一秒内多次通知）不重复入队
    if (prev && prev.elapsed === s.elapsed && prev.distance === s.distance && prev.power === s.power && prev.pace === s.pace && prev.strokeRate === s.strokeRate) {
        return;
    }
    list.push(s);
    if (list.length > MAX_SAMPLES) list.shift();
}

function average(list) {
    if (!list.length) return 0;
    let sum = 0;
    for (let i = 0; i < list.length; i += 1) sum += list[i];
    return sum / list.length;
}

// 采样 → 本次训练汇总
function summarize(session) {
    const samples = (session && session.samples) || [];
    if (!samples.length) return null;
    let durationSec = 0;
    let distanceM = 0;
    let power = 0;
    let calories = 0;
    let drag = 0;
    let averagePace = 0;
    let erg = '';
    const strokeRates = [];
    const heartRates = [];
    const paces = [];
    for (let i = 0; i < samples.length; i += 1) {
        const s = samples[i];
        if (s.elapsed > durationSec) durationSec = s.elapsed;
        if (s.distance > distanceM) distanceM = s.distance;
        if (s.power > 0) power = s.power;
        if (s.calories > calories) calories = s.calories;
        if (s.drag > 0) drag = s.drag;
        if (s.avgPace > 0) averagePace = s.avgPace;
        if (s.erg) erg = s.erg;
        if (s.strokeRate > 0) strokeRates.push(s.strokeRate);
        if (s.heartRate > 0) heartRates.push(s.heartRate);
        // 只取运动中（有桨频）的瞬时配速计算稳定性
        if (s.strokeRate > 0 && s.pace > 0 && s.pace < 600) paces.push(s.pace);
    }
    let consistency = 0.5;
    let consistencyKnown = false;
    if (paces.length >= 3) {
        const mean = average(paces);
        let variance = 0;
        for (let i = 0; i < paces.length; i += 1) {
            variance += (paces[i] - mean) * (paces[i] - mean);
        }
        variance /= paces.length;
        const cv = mean > 0 ? Math.sqrt(variance) / mean : 1;
        consistency = Math.round(clamp(1 - cv * 2.5, 0, 1) * 100) / 100;
        consistencyKnown = true;
    }
    const avgStrokeRate = Math.round(average(strokeRates) * 10) / 10;
    const avgHeartRate = Math.round(average(heartRates));
    const computedPace = averagePace > 0 ? averagePace : (durationSec > 0 && distanceM > 0 ? (durationSec / distanceM) * 500 : 0);
    const strokeCount = avgStrokeRate > 0 && durationSec > 0 ? Math.round((durationSec / 60) * avgStrokeRate) : 0;
    return {
        durationSec: Math.round(durationSec * 10) / 10,
        distanceM: Math.round(distanceM),
        avgPaceSec: Math.round(computedPace * 10) / 10,
        avgPower: Math.round(power),
        avgStrokeRate: avgStrokeRate,
        avgHeartRate: avgHeartRate || 0,
        calories: Math.round(calories),
        dragFactor: Math.round(drag),
        strokeCount: strokeCount,
        consistency: consistency,
        consistencyKnown: consistencyKnown,
        ergType: erg || 'PM5',
        sampleCount: samples.length,
    };
}

function canSave(summary) {
    if (!summary) return false;
    return summary.durationSec >= MIN_SAVE_SEC || summary.distanceM >= MIN_SAVE_DIST;
}

function meaningfulForAbility(summary) {
    if (!summary) return false;
    return summary.durationSec >= ABLE_MIN_SEC && summary.distanceM >= ABLE_MIN_DIST;
}

// ---------- 能力目标分（1–5） ----------
// 配速阈值（秒/500m）：越快分越高
const PACE_POINTS = [[118, 5], [138, 4], [160, 3], [185, 2], [210, 1]];
// 平均功率（W）
const POWER_POINTS = [[60, 1], [110, 2], [160, 3], [220, 4], [290, 5]];
// 20 分钟等效距离（m）
const VOLUME_POINTS = [[2800, 1], [3500, 2], [4200, 3], [5000, 4], [5900, 5]];
// 持续时长（秒）
const DURATION_POINTS = [[120, 1], [300, 2], [600, 3], [1200, 4], [1800, 5]];
// 每桨前进距离（m/桨）
const STROKE_LEN_POINTS = [[6, 1], [7.5, 2], [9, 3], [10.5, 4], [12, 5]];

function targets(summary) {
    if (!summary) return null;
    const out = { technique: null, endurance: null, strength: null, speed: null };
    const t = summary;
    if (t.avgPaceSec > 0) {
        out.speed = clamp(interp(t.avgPaceSec, PACE_POINTS), 1, 5);
    }
    if (t.avgPower > 0) {
        out.strength = clamp(interp(t.avgPower, POWER_POINTS), 1, 5);
    }
    if (t.durationSec > 0 && t.distanceM > 0) {
        const equiv20 = t.distanceM * (1200 / t.durationSec);
        const volumeScore = interp(equiv20, VOLUME_POINTS);
        const durationScore = interp(t.durationSec, DURATION_POINTS);
        out.endurance = clamp(volumeScore * 0.6 + durationScore * 0.4, 1, 5);
    }
    if (t.strokeCount > 0 || (t.avgStrokeRate > 0 && t.durationSec > 0)) {
        const strokes = t.strokeCount > 0 ? t.strokeCount : (t.durationSec / 60) * t.avgStrokeRate;
        const distPerStroke = strokes > 0 ? t.distanceM / strokes : 0;
        const lenScore = interp(distPerStroke, STROKE_LEN_POINTS);
        const consScore = 1 + 4 * clamp(t.consistency, 0, 1);
        out.technique = clamp(t.consistencyKnown ? (lenScore * 0.65 + consScore * 0.35) : lenScore, 1, 5);
    }
    return out;
}

const KEYS = ['technique', 'endurance', 'strength', 'speed'];

// 依据一次实测训练，把 6 维画像逐步向实测值靠拢（每次最多进/退 1 分，避免单次异常拉满）
function applySession(currentForm, summary) {
    const base = ability.sanitize(currentForm || ability.defaults());
    const result = {
        updated: false,
        meaningful: meaningfulForAbility(summary),
        targets: targets(summary),
        changes: [],
        form: base,
    };
    if (!result.meaningful || !result.targets) return result;
    let changed = false;
    for (let i = 0; i < KEYS.length; i += 1) {
        const key = KEYS[i];
        const targetRaw = result.targets[key];
        if (targetRaw == null) continue;
        const target = Math.round(targetRaw);
        const old = base[key];
        let next = old;
        if (target > old) next = Math.min(target, old + 1);
        else if (target < old) next = Math.max(target, old - 1);
        if (next !== old) {
            base[key] = next;
            changed = true;
            result.changes.push({ key: key, from: old, to: next });
        }
    }
    result.updated = changed;
    result.form = base;
    return result;
}

function formatPace(secPer500m) {
    const n = Number(secPer500m);
    if (!n || n <= 0) return '--:--';
    const m = Math.floor(n / 60);
    const s = n - m * 60;
    const sText = s.toFixed(1);
    return m + ':' + (sText.length < 4 ? ('000' + sText).slice(-4) : sText);
}

function formatDuration(sec) {
    const n = Number(sec) || 0;
    const total = Math.max(0, Math.round(n));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return h + ':' + pad2(m) + ':' + pad2(s);
    return pad2(m) + ':' + pad2(s);
}

module.exports = {
    MIN_SAVE_SEC,
    MIN_SAVE_DIST,
    ABLE_MIN_SEC,
    ABLE_MIN_DIST,
    createSession,
    pushSample,
    summarize,
    canSave,
    meaningfulForAbility,
    targets,
    applySession,
    formatPace,
    formatDuration,
};
