// 由过往数据推导六维能力画像。
// 技术 / 耐力 / 力量 / 速度 ← PM5 训练日志（rowing.targets 逐条算分后取近期均值）。
// 水感 ← 水训报名场次；协作 ← 陆上 / 力量报名场次。
// 数据不足的维度沿用后台基准分，并在 source 中标记来源，便于界面提示。
// 独立成模块是为了避免 ability.js 与 rowing.js 互相 require 造成循环依赖。

const rowing = require('./rowing');
const ability = require('./ability');

const DIMS = ['technique', 'endurance', 'strength', 'speed', 'water', 'teamwork'];
const PM5_DIMS = ['technique', 'endurance', 'strength', 'speed'];
const RECENT = 5; // 只取最近 5 条有效训练，避免久远成绩主导

function clamp(v) {
    const n = Math.round(Number(v));
    if (isNaN(n)) return 3;
    return Math.max(1, Math.min(5, n));
}

// 场次数 → 1-5 分：0 场不给分（返回 null，沿用基准）；1-2→3，3-5→4，6+→5
function sessionsScore(n) {
    const v = Math.max(0, Math.round(Number(n) || 0));
    if (v === 0) return null;
    if (v <= 2) return 3;
    if (v <= 5) return 4;
    return 5;
}

/**
 * @param form 后台基准画像（ability.normalize().form）
 * @param logs 本人训练日志数组（store.mapTrainingLog 形状）
 * @param counts { water, land } 本人报名场次数（water=水训，land=陆上/力量）
 * @return { dims, sources, pm5Count, waterCount, landCount, hasHistory }
 */
function derive(form, logs, counts) {
    const base = ability.sanitize(form || ability.defaults());
    const out = { dims: {}, sources: {}, pm5Count: 0, waterCount: 0, landCount: 0, hasHistory: false };
    const list = Array.isArray(logs) ? logs : [];

    // 有效训练：时长 ≥ 60 秒且距离 ≥ 100 米，与 rowing.meaningfulForAbility 一致
    const valid = list.filter(function (l) {
        return l && Number(l.durationSec) >= 60 && Number(l.distanceM) >= 100;
    }).slice(0, RECENT);
    out.pm5Count = valid.length;

    PM5_DIMS.forEach(function (key) {
        const vals = [];
        valid.forEach(function (l) {
            const t = rowing.targets(l);
            if (t && t[key] != null) vals.push(Number(t[key]));
        });
        if (vals.length) {
            const avg = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
            out.dims[key] = clamp(avg);
            out.sources[key] = 'abSrcPm5';
            out.hasHistory = true;
        } else {
            out.dims[key] = base[key];
            out.sources[key] = 'abSrcBase';
        }
    });

    const water = Math.max(0, Math.round(Number(counts && counts.water) || 0));
    const land = Math.max(0, Math.round(Number(counts && counts.land) || 0));
    out.waterCount = water;
    out.landCount = land;
    const waterScore = sessionsScore(water);
    const landScore = sessionsScore(land);
    if (waterScore != null) {
        out.dims.water = waterScore;
        out.sources.water = 'abSrcWater';
        out.hasHistory = true;
    } else {
        out.dims.water = base.water;
        out.sources.water = 'abSrcBase';
    }
    if (landScore != null) {
        out.dims.teamwork = landScore;
        out.sources.teamwork = 'abSrcLand';
        out.hasHistory = true;
    } else {
        out.dims.teamwork = base.teamwork;
        out.sources.teamwork = 'abSrcBase';
    }

    DIMS.forEach(function (key) {
        if (out.dims[key] == null) out.dims[key] = base[key];
    });
    return out;
}

module.exports = { derive, sessionsScore, DIMS, PM5_DIMS, RECENT };
