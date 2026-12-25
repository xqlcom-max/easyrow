// 水上训练配艇：艇型定义、座位表、智能配艇（按能力画像均衡分艇、兼顾左右桨与领桨/舵手）。

const ability = require('./ability');
const i18n = require('./i18n');

const BOAT_TYPES = [
    { key: '8+', zh: '八人单桨有舵手', en: 'Eight with cox', seats: 9, rowers: 8, cox: true, sweep: true },
    { key: '4-', zh: '四人单桨无舵手', en: 'Coxless four', seats: 4, rowers: 4, cox: false, sweep: true },
    { key: '4x', zh: '四人双桨', en: 'Quad scull', seats: 4, rowers: 4, cox: false, sweep: false },
    { key: '2-', zh: '双人单桨无舵手', en: 'Coxless pair', seats: 2, rowers: 2, cox: false, sweep: true },
    { key: '2x', zh: '双人双桨', en: 'Double scull', seats: 2, rowers: 2, cox: false, sweep: false },
    { key: '1x', zh: '单人双桨', en: 'Single scull', seats: 1, rowers: 1, cox: false, sweep: false },
];

// 单场最多艇数（多种艇型合计，不超过 6 条）
const MAX_BOATS = 6;

function findBoatType(key) {
    for (let i = 0; i < BOAT_TYPES.length; i += 1) {
        if (BOAT_TYPES[i].key === key) return BOAT_TYPES[i];
    }
    return null;
}

function getBoatType(key) {
    return findBoatType(key) || BOAT_TYPES[0];
}

// 把场次的艇型配置归一化为 [{ type, count }]。
// 一场水训可以有多种艇型：优先读 boats 数组（如 [{type:'8+',count:1},{type:'4x',count:2}]），
// 旧数据没有 boats 时回退 boatType/boatCount；非法艇型丢弃、重复艇型合并，总艇数封顶 MAX_BOATS。
function normalizeBoats(session) {
    const s = session || {};
    let raw = s.boats;
    if (typeof raw === 'string') {
        try { raw = JSON.parse(raw); } catch (e) { raw = []; }
    }
    const merged = [];
    if (Array.isArray(raw)) {
        raw.forEach(function (item) {
            if (!item) return;
            const info = findBoatType(String(item.type || ''));
            const count = Math.round(Number(item.count));
            if (!info || !(count >= 1)) return;
            let hit = null;
            merged.forEach(function (m) { if (m.type === info.key) hit = m; });
            if (hit) hit.count += count;
            else merged.push({ type: info.key, count: count });
        });
    }
    if (merged.length === 0) {
        const type = getBoatType(s.boatType || '8+').key;
        let count = Math.round(Number(s.boatCount));
        if (!(count >= 1)) count = 1;
        merged.push({ type: type, count: count });
    }
    const out = [];
    let remain = MAX_BOATS;
    merged.forEach(function (m) {
        if (remain <= 0) return;
        const count = Math.min(m.count, remain);
        out.push({ type: m.type, count: count });
        remain -= count;
    });
    return out;
}

// 配置总座位数：各艇型分别按自己的座位数 × 条数累加
function seatsOfConfig(config) {
    let sum = 0;
    (config || []).forEach(function (c) {
        sum += seatsPerBoat(c.type) * (Number(c.count) || 0);
    });
    return sum;
}

// 场次总座位数（多艇型合计），用于容量计算与展示
function capacityOfBoats(session) {
    return seatsOfConfig(normalizeBoats(session));
}

function totalBoats(session) {
    let n = 0;
    normalizeBoats(session).forEach(function (c) { n += c.count; });
    return n;
}

// 场次摘要文案：单一艇型「8+ ×1 艇 · 9 座」；多种艇型「8+ ×1 · 4x ×2 · 15 座」
function metaText(session, capacity) {
    const cfg = normalizeBoats(session);
    const cap = (capacity === undefined || capacity === null || capacity === '') ? seatsOfConfig(cfg) : capacity;
    if (cfg.length > 1) {
        const parts = cfg.map(function (c) { return c.type + ' ×' + c.count; });
        return i18n.fmt('waterMetaMultiFmt', parts.join(' · '), cap);
    }
    const first = cfg[0];
    return i18n.fmt('waterMetaFmt', first.type, first.count, cap);
}

function boatTypeName(key, lang) {
    const info = getBoatType(key);
    return lang === 'en' ? info.en : info.zh;
}

function seatsPerBoat(key) {
    return getBoatType(key).seats;
}

function capacityOf(key, count) {
    const n = Math.max(1, Math.min(MAX_BOATS, Number(count) || 1));
    return seatsPerBoat(key) * n;
}

// 座位表：从船头到船尾，舵手在最后；1x 只有领桨位
function seatPlan(typeKey) {
    const info = getBoatType(typeKey);
    const seats = [];
    if (info.rowers === 1) {
        seats.push({ key: 'stroke', kind: 'rower' });
    } else {
        seats.push({ key: 'bow', kind: 'rower' });
        for (let i = 2; i < info.rowers; i += 1) {
            seats.push({ key: String(i), kind: 'rower' });
        }
        seats.push({ key: 'stroke', kind: 'rower' });
    }
    if (info.cox) seats.push({ key: 'cox', kind: 'cox' });
    return seats;
}

function seatLabel(seatKey, typeKey, t) {
    if (seatKey === 'cox') return t.seatCox;
    if (seatKey === 'bow') return t.seatBow;
    if (seatKey === 'stroke') return typeKey === '1x' ? '1x' : t.seatStroke;
    return seatKey;
}

// 展开成逐条艇：按配置顺序连续编号（1 号艇、2 号艇…），每种艇型沿用各自的座位表
function boatDefs(session) {
    const list = [];
    normalizeBoats(session).forEach(function (c) {
        for (let i = 0; i < c.count; i += 1) {
            list.push({ no: list.length + 1, type: c.type });
        }
    });
    return list;
}

// 某条艇（按编号）的艇型；用于座位标签与操作弹层标题
function boatTypeOfNo(session, boatNo) {
    const defs = boatDefs(session);
    const n = Number(boatNo);
    for (let i = 0; i < defs.length; i += 1) {
        if (defs[i].no === n) return defs[i].type;
    }
    return normalizeBoats(session)[0].type;
}

// ---------- 智能配艇 ----------

function memberScore(p) {
    return 0.22 * p.technique + 0.20 * p.endurance + 0.18 * p.strength + 0.12 * p.speed + 0.18 * p.water + 0.10 * p.teamwork;
}

function strokeScore(x) {
    return 1.5 * x.p.technique + 1.0 * x.p.water + 1.0 * x.p.teamwork + 0.5 * x.p.endurance + (x.p.can_stroke ? 0.8 : 0);
}

function cmpName(a, b) {
    const na = String(a.m.name || '');
    const nb = String(b.m.name || '');
    return na < nb ? -1 : (na > nb ? 1 : 0);
}

function boatLoad(b) {
    let sum = 0;
    let n = 0;
    Object.keys(b.seats).forEach(function (k) {
        if (k === 'cox') return;
        sum += b.seats[k].score;
        n += 1;
    });
    return n > 0 ? sum / n : 0;
}

function openRowerSeats(b) {
    const plan = seatPlan(b.type);
    return plan.filter(function (s) {
        return s.kind === 'rower' && !b.seats[s.key];
    });
}

function nextOpenRowerSeat(b, preferStrokeLast) {
    const open = openRowerSeats(b);
    if (open.length === 0) return '';
    if (preferStrokeLast) {
        for (let i = 0; i < open.length; i += 1) {
            if (open[i].key !== 'stroke') return open[i].key;
        }
    }
    return open[0].key;
}

// 自动配艇。members: [{ bookingId, memberId, name }]；abilities: { memberId: row }
// 返回 { assignments: { bookingId: { boatNo, seatPos } }, unassigned: [bookingId], warnings: [] }
function autoAssign(opts) {
    const session = (opts && opts.session) || {};
    const abilities = (opts && opts.abilities) || {};
    const members = ((opts && opts.members) || []).filter(function (m) { return m && m.bookingId; });
    const warnings = [];
    const boats = boatDefs(session).map(function (def) {
        const info = getBoatType(def.type);
        return {
            no: def.no,
            type: def.type,
            sweep: info.sweep,
            cox: info.cox,
            seats: {}, // seatKey -> { m, p, score }
            need: { port: 0, starboard: 0 },
        };
    });
    const pool = members.map(function (m) {
        const p = ability.forLineup(abilities[m.memberId] || null);
        return { m: m, p: p, score: memberScore(p) };
    });
    const taken = {};
    const unassigned = [];
    const assign = function (b, seatKey, x) {
        b.seats[seatKey] = x;
        taken[x.m.bookingId] = true;
    };

    // 1) 舵手：优先「可掌舵」且划桨分最低者；没人标记时由剩余最低分者临时担任
    boats.forEach(function (b) {
        if (!b.cox) return;
        let cands = pool.filter(function (x) { return !taken[x.m.bookingId] && x.p.can_cox; });
        cands.sort(function (a, c) { return a.score - c.score || cmpName(a, c); });
        let pick = cands.length ? cands[0] : null;
        if (!pick) {
            const rest = pool.filter(function (x) { return !taken[x.m.bookingId]; });
            rest.sort(function (a, c) { return a.score - c.score || cmpName(a, c); });
            if (rest.length) {
                pick = rest[0];
                if (warnings.indexOf('COX_FALLBACK') < 0) warnings.push('COX_FALLBACK');
            }
        }
        if (pick) assign(b, 'cox', pick);
        else if (warnings.indexOf('NO_COX') < 0) warnings.push('NO_COX');
    });

    // 2) 领桨：技术/水感/协作最好，可领桨者加分
    boats.forEach(function (b) {
        const cands = pool.filter(function (x) { return !taken[x.m.bookingId]; });
        if (!cands.length) return;
        cands.sort(function (a, c) { return strokeScore(c) - strokeScore(a) || c.score - a.score || cmpName(a, c); });
        assign(b, 'stroke', cands[0]);
    });

    // 3) 单桨艇左右桨配额（领桨先占一侧）
    boats.forEach(function (b) {
        if (!b.sweep || b.type === '1x') return;
        const total = getBoatType(b.type).rowers;
        const half = Math.ceil(total / 2);
        b.need.port = half;
        b.need.starboard = total - half;
        const st = b.seats.stroke;
        if (st) {
            const side = st.p.side;
            if (side === 'port' && b.need.port > 0) b.need.port -= 1;
            else if (side === 'starboard' && b.need.starboard > 0) b.need.starboard -= 1;
            else if (b.need.port >= b.need.starboard && b.need.port > 0) b.need.port -= 1;
            else if (b.need.starboard > 0) b.need.starboard -= 1;
        }
    });

    // 4) 其余划手：左右桨固定者先排，再排「不限」；每条艇按当前均分从低到高接人，保持均衡
    const rest = pool.filter(function (x) { return !taken[x.m.bookingId]; });
    const fixedSide = rest.filter(function (x) { return x.p.side === 'port' || x.p.side === 'starboard'; });
    const flexible = rest.filter(function (x) { return x.p.side !== 'port' && x.p.side !== 'starboard'; });
    const byScoreDesc = function (a, c) { return c.score - a.score || cmpName(a, c); };
    fixedSide.sort(byScoreDesc);
    flexible.sort(byScoreDesc);

    function chooseSide(b, p) {
        if (!b.sweep || b.type === '1x') return '';
        if (p.side === 'port') return b.need.port > 0 ? 'port' : null;
        if (p.side === 'starboard') return b.need.starboard > 0 ? 'starboard' : null;
        if (b.need.port <= 0 && b.need.starboard <= 0) return null;
        if (b.need.port >= b.need.starboard) return 'port';
        return 'starboard';
    }

    function place(x) {
        const open = boats.filter(function (b) { return openRowerSeats(b).length > 0; });
        if (open.length === 0) return false;
        let best = null;
        open.forEach(function (b) {
            const side = chooseSide(b, x.p);
            if (side === null) return;
            const load = boatLoad(b);
            if (!best || load < best.load - 0.001) best = { b: b, side: side, load: load };
        });
        if (!best) {
            // 左右桨配额已满：允许调剂到仍有空位的单桨艇，不阻塞配艇
            open.forEach(function (b) {
                const load = boatLoad(b);
                if (!best || load < best.load - 0.001) {
                    let side = '';
                    if (b.sweep && b.type !== '1x') {
                        side = b.need.port >= b.need.starboard ? 'port' : 'starboard';
                    }
                    best = { b: b, side: side, load: load };
                }
            });
        }
        if (!best) return false;
        const seatKey = nextOpenRowerSeat(best.b, true);
        assign(best.b, seatKey, x);
        if (best.side === 'port' && best.b.need.port > 0) best.b.need.port -= 1;
        if (best.side === 'starboard' && best.b.need.starboard > 0) best.b.need.starboard -= 1;
        return true;
    }

    fixedSide.forEach(function (x) { if (!place(x)) unassigned.push(x.m.bookingId); });
    flexible.forEach(function (x) { if (!place(x)) unassigned.push(x.m.bookingId); });

    const assignments = {};
    boats.forEach(function (b) {
        Object.keys(b.seats).forEach(function (seatKey) {
            const x = b.seats[seatKey];
            assignments[x.m.bookingId] = { boatNo: b.no, seatPos: seatKey };
        });
    });
    if (unassigned.length > 0 && warnings.indexOf('SEATS_SHORT') < 0) warnings.push('SEATS_SHORT');
    return { assignments: assignments, unassigned: unassigned, warnings: warnings };
}

// ---------- 视图 ----------

function initialsOf(name) {
    return name ? name.slice(0, 1).toUpperCase() : '?';
}

function toneOf(name) {
    const tones = ['navy', 'pool', 'coral', 'mint'];
    let sum = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i += 1) sum += s.charCodeAt(i);
    return tones[sum % tones.length];
}

// booked: [{ bookingId, memberId, name, boatNo, seatPos }]
function buildView(opts) {
    const session = (opts && opts.session) || {};
    const booked = ((opts && opts.booked) || []).slice();
    const abilities = (opts && opts.abilities) || {};
    const t = (opts && opts.t) || {};
    const lang = (opts && opts.lang) || 'zh';
    const myName = (opts && opts.myName) || '';
    const defs = boatDefs(session);
    const bySeat = {}; // "boatNo:seatPos" -> booking
    booked.forEach(function (b) {
        if (b.boatNo && b.seatPos) {
            const k = Number(b.boatNo) + ':' + b.seatPos;
            if (!bySeat[k]) bySeat[k] = b;
        }
    });
    const used = {};
    const boats = defs.map(function (def) {
        const info = getBoatType(def.type);
        const seats = seatPlan(def.type).map(function (seat) {
            const k = def.no + ':' + seat.key;
            const b = bySeat[k];
            let member = null;
            if (b) {
                used[b.bookingId] = true;
                const ab = ability.forLineup(abilities[b.memberId] || null);
                member = {
                    bookingId: b.bookingId,
                    memberId: b.memberId || '',
                    name: b.name,
                    initial: initialsOf(b.name),
                    tone: toneOf(b.name || '?'),
                    isMe: myName !== '' && b.name === myName,
                    sideText: ab.rated ? ability.sideLabel(ab.side, t) : t.abNoProfileTag,
                    rated: ab.rated,
                    isCox: seat.kind === 'cox',
                };
            }
            return {
                key: seat.key,
                label: seatLabel(seat.key, def.type, t),
                kind: seat.kind,
                member: member,
            };
        });
        return {
            no: def.no,
            type: def.type,
            title: i18n.fmt('boatTitleFmt', def.no),
            typeName: boatTypeName(def.type, lang),
            cox: info.cox,
            seats: seats,
        };
    });
    const unassigned = booked.filter(function (b) { return !used[b.bookingId]; }).map(function (b) {
        return {
            bookingId: b.bookingId,
            memberId: b.memberId || '',
            name: b.name,
            initial: initialsOf(b.name),
            tone: toneOf(b.name || '?'),
        };
    });
    let totalSeats = 0;
    defs.forEach(function (d) { totalSeats += seatsPerBoat(d.type); });
    let assignedCount = 0;
    boats.forEach(function (b) {
        b.seats.forEach(function (s) { if (s.member) assignedCount += 1; });
    });
    return {
        boats: boats,
        unassigned: unassigned,
        assignedCount: assignedCount,
        unassignedCount: unassigned.length,
        totalSeats: totalSeats,
        hasBoatInfo: defs.length > 0,
    };
}

module.exports = {
    BOAT_TYPES,
    MAX_BOATS,
    findBoatType,
    getBoatType,
    boatTypeName,
    seatsPerBoat,
    capacityOf,
    normalizeBoats,
    seatsOfConfig,
    capacityOfBoats,
    totalBoats,
    metaText,
    seatPlan,
    seatLabel,
    boatDefs,
    boatTypeOfNo,
    autoAssign,
    buildView,
    initialsOf,
    toneOf,
};
