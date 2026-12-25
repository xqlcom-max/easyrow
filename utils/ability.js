// 个人能力画像：6 项能力（1-5 分）+ 桨位偏好 / 领桨 / 舵手 / 桨龄 / 备注。
// 用于「我的」页雷达图展示与水上训练配艇（utils/lineup.js）。

const i18n = require('./i18n');

const DIMS = [
    { key: 'technique', labelKey: 'abDimTech', shortZh: '技术', shortEn: 'Tech', weight: 0.22 },
    { key: 'endurance', labelKey: 'abDimEndurance', shortZh: '耐力', shortEn: 'Endur.', weight: 0.20 },
    { key: 'strength', labelKey: 'abDimStrength', shortZh: '力量', shortEn: 'Strength', weight: 0.18 },
    { key: 'speed', labelKey: 'abDimSpeed', shortZh: '速度', shortEn: 'Speed', weight: 0.12 },
    { key: 'water', labelKey: 'abDimWater', shortZh: '水感', shortEn: 'Water', weight: 0.18 },
    { key: 'teamwork', labelKey: 'abDimTeam', shortZh: '协作', shortEn: 'Team', weight: 0.10 },
];

const SIDES = ['port', 'starboard', 'both'];

// 身体数据与配艇桨架参数（由管理员/教练导入或维护，展示用；本人编辑画像不改动这些列）
const PHYS = [
    { key: 'height_cm', labelKey: 'phHeight', unit: 'cm' },
    { key: 'weight_kg', labelKey: 'phWeight', unit: 'kg' },
    { key: 'armspan_cm', labelKey: 'phArmspan', unit: 'cm' },
    { key: 'leg_cm', labelKey: 'phLeg', unit: 'cm' },
    { key: 'rig_span_cm', labelKey: 'phRigSpan', unit: 'cm' },
    { key: 'rig_oar_cm', labelKey: 'phRigOar', unit: 'cm' },
    { key: 'rig_inboard_cm', labelKey: 'phRigInboard', unit: 'cm' },
    { key: 'rig_height_cm', labelKey: 'phRigHeight', unit: 'cm' },
];

function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return isNaN(n) ? null : n;
}

function clampScore(v) {
    const n = Math.round(Number(v));
    if (isNaN(n)) return 3;
    if (n < 1) return 1;
    if (n > 5) return 5;
    return n;
}

function clampYears(v) {
    const n = Math.round(Number(v));
    if (isNaN(n) || n < 0) return 0;
    if (n > 60) return 60;
    return n;
}

function defaults() {
    return {
        technique: 3, endurance: 3, strength: 3, speed: 3, water: 3, teamwork: 3,
        side: 'both', can_stroke: false, can_cox: false, years: 0, note: '', self_tags: '',
    };
}

// 归一化后台表记录或表单输入；没有记录时返回 { has:false, ...默认值 }
function normalize(row) {
    if (!row || !row.member_id) return { has: false, member_id: '', form: defaults() };
    const d = defaults();
    d.technique = clampScore(row.technique);
    d.endurance = clampScore(row.endurance);
    d.strength = clampScore(row.strength);
    d.speed = clampScore(row.speed);
    d.water = clampScore(row.water);
    d.teamwork = clampScore(row.teamwork);
    d.side = SIDES.indexOf(row.side) >= 0 ? row.side : 'both';
    d.can_stroke = !!row.can_stroke;
    d.can_cox = !!row.can_cox;
    d.years = clampYears(row.years);
    d.note = String(row.note || '').slice(0, 80);
    PHYS.forEach(function (p) { d[p.key] = numOrNull(row[p.key]); });
    d.rig_note = String(row.rig_note || '');
    d.self_tags = String(row.self_tags || '').slice(0, 200);
    return { has: true, member_id: row.member_id, form: d };
}

// 只保留可写字段并做范围校验（写库前用）
function sanitize(input) {
    const src = input || {};
    const d = defaults();
    d.technique = clampScore(src.technique);
    d.endurance = clampScore(src.endurance);
    d.strength = clampScore(src.strength);
    d.speed = clampScore(src.speed);
    d.water = clampScore(src.water);
    d.teamwork = clampScore(src.teamwork);
    d.side = SIDES.indexOf(src.side) >= 0 ? src.side : 'both';
    d.can_stroke = !!src.can_stroke;
    d.can_cox = !!src.can_cox;
    d.years = clampYears(src.years);
    d.note = String(src.note == null ? '' : src.note).trim().slice(0, 80);
    // 后台可编辑全部字段：身体数据 + 自填标签（与本人在自填弹层里填的字段一致）
    PHYS.forEach(function (p) { d[p.key] = numOrNull(src[p.key]); });
    d.rig_note = String(src.rig_note || '').slice(0, 200);
    d.self_tags = String(src.self_tags == null ? '' : src.self_tags).trim().slice(0, 200);
    return d;
}

// 本人自填白名单：只允许身高 / 体重 / 臂展 / 自定义属性标签，六维分数与桨位等由后台管理。
function sanitizeSelf(input) {
    const src = input || {};
    const bound = function (v, lo, hi) {
        const n = Number(v);
        if (v === '' || v === null || v === undefined || isNaN(n)) return null;
        return Math.max(lo, Math.min(hi, Math.round(n * 10) / 10));
    };
    return {
        height_cm: bound(src.height_cm, 80, 250),
        weight_kg: bound(src.weight_kg, 20, 300),
        armspan_cm: bound(src.armspan_cm, 80, 250),
        self_tags: String(src.self_tags == null ? '' : src.self_tags).trim().slice(0, 200),
    };
}

// 加权综合分（0–5，保留 1 位小数）
function overall(form) {
    if (!form) return 0;
    let sum = 0;
    DIMS.forEach(function (d) {
        sum += clampScore(form[d.key]) * d.weight;
    });
    return Math.round(sum * 10) / 10;
}

function levelKey(avg) {
    if (avg >= 4.0) return 'elite';
    if (avg >= 3.0) return 'advanced';
    if (avg >= 2.0) return 'intermediate';
    return 'novice';
}

const LEVEL_KEYS = {
    novice: 'abLevelNovice',
    intermediate: 'abLevelInterm',
    advanced: 'abLevelAdv',
    elite: 'abLevelElite',
};

function sideLabel(side, t) {
    if (side === 'port') return t.abSidePort;
    if (side === 'starboard') return t.abSideStarboard;
    return t.abSideBoth;
}

function padScore(n) {
    return (Math.round(n * 10) / 10).toFixed(1);
}

// 渲染模型：雷达图数据 + 维度明细 + 属性标签
// derived 可选：由 ability-derive.derive() 生成，用过往数据覆盖六维分数。
function buildView(row, t, lang, derived) {
    const norm = normalize(row);
    const form = norm.form;
    const dr = derived || null;
    const scoreOf = function (key) {
        return dr && dr.dims && dr.dims[key] != null ? dr.dims[key] : form[key];
    };
    const scoreForm = {};
    DIMS.forEach(function (d) { scoreForm[d.key] = scoreOf(d.key); });
    const avg = overall(scoreForm);
    const lv = levelKey(avg);
    const dims = DIMS.map(function (d) {
        const value = scoreOf(d.key);
        const src = dr && dr.sources ? dr.sources[d.key] : '';
        return {
            key: d.key,
            label: t[d.labelKey] || d.key,
            short: (lang === 'en' ? d.shortEn : d.shortZh),
            value: value,
            percent: Math.round((value / 5) * 100),
            barWidth: Math.max(0, Math.min(100, Math.round((value / 5) * 100))) + '%',
            sourceKey: src,
            sourceText: src && t[src] ? t[src] : '',
        };
    });
    // 身体与桨位数据：只展示有值的行
    const physRows = [];
    let hasPhys = false;
    if (norm.has) {
        PHYS.forEach(function (p) {
            const v = form[p.key];
            if (v === null || v === undefined) return;
            hasPhys = true;
            physRows.push({
                key: p.key,
                label: t[p.labelKey] || p.key,
                value: (Math.round(v * 10) / 10) + ' ' + p.unit,
            });
        });
    }
    const tags = [];
    if (norm.has) {
        tags.push(sideLabel(form.side, t));
        if (form.can_stroke) tags.push(t.abCanStroke);
        if (form.can_cox) tags.push(t.abCanCox);
        if (form.years > 0) tags.push(i18n.fmt('abYearsFmt', form.years));
    }
    const pm5Sessions = norm.has ? Math.max(0, Math.round(Number(row.pm5_sessions) || 0)) : 0;
    const selfTags = [];
    String(form.self_tags || '').split(/[,，、\s]+/).forEach(function (x) {
        const tag = x.trim();
        if (tag && selfTags.indexOf(tag) < 0) selfTags.push(tag);
    });
    return {
        has: norm.has,
        form: form,
        dims: dims,
        values: DIMS.map(function (d) { return scoreOf(d.key); }),
        selfTags: selfTags,
        selfTagsText: form.self_tags || '',
        derived: !!dr,
        waterCount: dr ? dr.waterCount : 0,
        landCount: dr ? dr.landCount : 0,
        avg: avg,
        avgLabel: padScore(avg),
        levelLabel: t[LEVEL_KEYS[lv]] || '',
        pm5Sessions: pm5Sessions,
        pm5Text: pm5Sessions > 0 ? i18n.fmt('abPm5Fmt', pm5Sessions) : '',
        tags: tags,
        sideText: sideLabel(form.side, t),
        note: form.note || '',
        physRows: physRows,
        hasPhys: hasPhys,
        rigNote: norm.has ? (form.rig_note || '') : '',
        strokeText: form.can_stroke ? t.abCanStroke : '—',
        coxText: form.can_cox ? t.abCanCox : '—',
        yearsText: form.years > 0 ? i18n.fmt('abYearsFmt', form.years) : '—',
    };
}

// 配艇用能力对象（没有画像时给默认中等水平，标记 rated:false）
function forLineup(row) {
    const norm = normalize(row);
    const f = norm.form;
    return {
        rated: norm.has,
        technique: f.technique,
        endurance: f.endurance,
        strength: f.strength,
        speed: f.speed,
        water: f.water,
        teamwork: f.teamwork,
        side: f.side,
        can_stroke: f.can_stroke,
        can_cox: f.can_cox,
        years: f.years,
        overall: overall(f),
    };
}

module.exports = {
    DIMS,
    SIDES,
    PHYS,
    defaults,
    normalize,
    sanitize,
    sanitizeSelf,
    overall,
    levelKey,
    sideLabel,
    buildView,
    forLineup,
};
