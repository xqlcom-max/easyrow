// 后台管理数据操作：仅管理员可用。写权限由数据库 is_admin() RLS 策略保证。
// 鉴权失败或越权时，云数据库返回 error，页面直接展示。
const { cloud } = require('./cloud');
const { isAdmin } = require('./store');
const ability = require('./ability');
const rowing = require('./rowing');

function fail(error) {
    return { data: null, error: { code: error.code || 'ERROR', message: error.message || '操作失败' } };
}

async function guard() {
    const ok = await isAdmin();
    if (!ok) return { data: null, error: { code: 'FORBIDDEN', message: '仅管理员可操作' } };
    return { data: true, error: null };
}

// CSV 导出：把报名明细导出为可在 Excel 打开的 CSV 文本。
async function exportBookingsCSV() {
    const g = await guard();
    if (g.error) return g;
    try {
        const [bRes, wRes, sRes, mRes] = await Promise.all([
            cloud.database.from('bookings').select('*').order('created_at', { ascending: true }),
            cloud.database.from('waitlist').select('*').order('created_at', { ascending: true }),
            cloud.database.from('sessions').select('id,title,session_date,time_slot,capacity,carried'),
            cloud.database.from('members').select('id,name'),
        ]);
        if (bRes.error) return fail(bRes.error);
        if (wRes.error) return fail(wRes.error);
        const sessionMap = {};
        (sRes.data || []).forEach(function (s) {
            sessionMap[s.id] = s.title + ' ' + String(s.session_date).slice(0, 10) + ' ' + (s.time_slot || '');
        });
        const memberMap = {};
        (mRes.data || []).forEach(function (m) { memberMap[m.id] = m.name; });
        const lines = ['记录ID,场次,日期时段,姓名,会员ID,状态,艇位,时间'];
        const pushRow = function (b, status) {
            const seat = b.boat_no ? (b.boat_no + '号艇 ' + (b.seat_pos || '')) : '';
            const cells = [
                b.id,
                sessionMap[b.session_id] || b.session_id,
                '',
                b.display_name,
                b.member_id || '',
                status,
                seat,
                b.created_at ? new Date(b.created_at).toLocaleString('zh-CN') : '',
            ];
            lines.push(cells.map(function (c) {
                const str = String(c == null ? '' : c);
                return '"' + str.replace(/"/g, '""') + '"';
            }).join(','));
        };
        (bRes.data || []).forEach(function (b) { pushRow(b, b.status || 'booked'); });
        (wRes.data || []).forEach(function (w) { pushRow(w, 'waitlist'); });
        const total = (bRes.data || []).length + (wRes.data || []).length;
        return { data: { csv: lines.join('\n'), count: total }, error: null };
    } catch (e) {
        return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '导出失败' } };
    }
}

// ---------- 训练数据导出：每位会员的每一条训练记录逐条导出 ----------
function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function csvEsc(c) {
    const str = String(c == null ? '' : c);
    return '"' + str.replace(/"/g, '""') + '"';
}

// 本地时间 YYYY-MM-DD HH:mm（东八区设备即北京时间）
function csvDateTime(v) {
    if (!v) return '';
    const d = new Date(v);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function csvNum(v, digits) {
    if (v == null || v === '') return '';
    const n = Number(v);
    if (isNaN(n)) return '';
    const base = Math.pow(10, digits == null ? 0 : digits);
    return Math.round(n * base) / base;
}

// 排序：先按会员编号（M001… 升序，无编号者置后），同一会员内按训练时间从早到晚
function sortTrainingRows(rows) {
    return (rows || []).slice().sort(function (a, b) {
        const ma = String(a.member_id || '');
        const mb = String(b.member_id || '');
        if (ma !== mb) {
            if (!ma) return 1;
            if (!mb) return -1;
            return ma < mb ? -1 : 1;
        }
        const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
        const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
        if (ta !== tb) return ta - tb;
        return Number(a.id || 0) - Number(b.id || 0);
    });
}

async function exportTrainingCSV() {
    const g = await guard();
    if (g.error) return g;
    try {
        const [lRes, mRes] = await Promise.all([
            cloud.database.from('training_logs').select('*').order('created_at', { ascending: true }),
            cloud.database.from('members').select('id,name'),
        ]);
        if (lRes.error) return fail(lRes.error);
        const memberMap = {};
        (mRes.data || []).forEach(function (m) { memberMap[m.id] = m.name; });
        const rows = sortTrainingRows(lRes.data || []);
        const header = [
            '记录ID', '会员编号', '姓名', '日期', '开始时间', '时长', '时长(秒)', '距离(m)',
            '平均配速(每500m)', '平均配速(秒/500m)', '平均功率(W)', '平均桨频(spm)', '平均心率(bpm)',
            '卡路里(kcal)', '阻力系数', '桨数', '配速稳定性(%)', '机型', '数据来源', '参与画像校准', '采样点数', '记录时间',
        ];
        const lines = [header.map(csvEsc).join(',')];
        const memberSet = {};
        rows.forEach(function (l) {
            const metrics = (l.metrics && typeof l.metrics === 'object') ? l.metrics : {};
            const memberId = l.member_id || '';
            const name = (memberId && memberMap[memberId]) || l.display_name || '';
            if (memberId || name) memberSet[memberId || name] = true;
            const durSec = Number(l.duration_sec) || 0;
            const paceSec = Number(l.avg_pace_sec) || 0;
            const consistency = (l.consistency == null || l.consistency === '') ? '' : (Math.round(Number(l.consistency) * 100) + '%');
            const cells = [
                l.id,
                memberId,
                name,
                l.log_date ? String(l.log_date).slice(0, 10) : '',
                csvDateTime(l.started_at || l.created_at),
                rowing.formatDuration(durSec),
                csvNum(durSec, 0),
                csvNum(l.distance_m, 0),
                paceSec > 0 ? rowing.formatPace(paceSec) : '',
                csvNum(paceSec, 1),
                csvNum(l.avg_power, 0),
                csvNum(l.avg_stroke_rate, 0),
                csvNum(l.avg_heart_rate, 0),
                csvNum(l.calories, 0),
                csvNum(l.drag_factor, 0),
                l.stroke_count == null ? '' : l.stroke_count,
                consistency,
                l.erg_type || '',
                l.source || '',
                metrics.updatedAbility ? '是' : '否',
                metrics.sampleCount == null ? '' : metrics.sampleCount,
                csvDateTime(l.created_at),
            ];
            lines.push(cells.map(csvEsc).join(','));
        });
        return {
            data: {
                csv: lines.join('\n'),
                count: rows.length,
                memberCount: Object.keys(memberSet).length,
                header: header,
                rows: rows,
            },
            error: null,
        };
    } catch (e) {
        return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '导出失败' } };
    }
}

// 场次行排序：日期降序 → 开始时间降序 → id 降序（后台始终最近一场在最上面）。
// 注意：resequence 里写 sort_order 仍用升序（存储层稳定序号），显示层不依赖它。
function sortSessionRows(rows) {
    return (rows || []).slice().sort(function (a, b) {
        const da = String(a.session_date || '').slice(0, 10);
        const db = String(b.session_date || '').slice(0, 10);
        if (da !== db) return da < db ? 1 : -1;
        const sa = slotStartMinutes(a.time_slot);
        const sb = slotStartMinutes(b.time_slot);
        if (sa !== sb) return sb - sa;
        const ia = String(a.id || '');
        const ib = String(b.id || '');
        if (ia !== ib) return ia < ib ? 1 : -1;
        return 0;
    });
}

// 过期口径与会员端一致：归档的，或日期早于今天的场次。
function todayLocal() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function isPastSession(s) {
    const date = String((s && s.session_date) || '').slice(0, 10);
    return !!(s && s.archived) || (!!date && date < todayLocal());
}

// 场次汇总：每场 已报=历史占用+云端报名数，剩余=上限-已报。
async function sessionSummary() {
    const g = await guard();
    if (g.error) return g;
    try {
        const [sRes, bRes, wRes] = await Promise.all([
            cloud.database.from('sessions').select('*').order('sort_order', { ascending: true }),
            cloud.database.from('bookings').select('session_id,display_name,created_at').eq('status', 'booked'),
            cloud.database.from('waitlist').select('session_id,display_name'),
        ]);
        if (sRes.error) return fail(sRes.error);
        if (wRes.error) return fail(wRes.error);
        const grouped = {};
        (bRes.data || []).forEach(function (b) {
            if (!grouped[b.session_id]) grouped[b.session_id] = [];
            grouped[b.session_id].push(b.display_name);
        });
        const waiting = {};
        (wRes.data || []).forEach(function (w) {
            if (!waiting[w.session_id]) waiting[w.session_id] = [];
            waiting[w.session_id].push(w.display_name);
        });
        const rows = sortSessionRows(sRes.data || []).map(function (s) {
            const names = grouped[s.id] || [];
            const wnames = waiting[s.id] || [];
            return {
                id: s.id,
                dateLabel: String(s.session_date).slice(5, 10).replace('-', '/'),
                title: s.title,
                time: s.time_slot,
                carried: s.carried,
                online: names.length,
                used: s.carried + names.length,
                capacity: s.capacity,
                remaining: Math.max(s.capacity - s.carried - names.length, 0),
                names: names,
                waiting: wnames.length,
                waitNames: wnames,
                suggestAdd: wnames.length >= 2,
                archived: !!s.archived,
                isPast: isPastSession(s),
                dateFull: String(s.session_date || '').slice(0, 10),
                type: s.session_type === 'water' ? 'water' : (s.session_type === 'strength' ? 'strength' : 'land'),
                boatType: s.boat_type || '',
                boatCount: Number(s.boat_count) || 1,
                boats: Array.isArray(s.boats) ? s.boats : [],
            };
        });
        return { data: rows, error: null };
    } catch (e) {
        return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '读取失败' } };
    }
}

// 通用 CRUD
function tableOps(table) {
    return {
        async list() {
            try {
                const res = await cloud.database.from(table).select('*').order('sort_order', { ascending: true });
                if (res.error) return fail(res.error);
                const rows = res.data || [];
                return { data: table === 'sessions' ? sortSessionRows(rows) : rows, error: null };
            } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '读取失败' } }; }
        },
        async create(payload) {
            const g = await guard();
            if (g.error) return g;
            try {
                const res = await cloud.database.from(table).insert(payload).select();
                if (res.error) return fail(res.error);
                return { data: (res.data && res.data[0]) || null, error: null };
            } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '新增失败' } }; }
        },
        async update(id, patch) {
            const g = await guard();
            if (g.error) return g;
            try {
                const res = await cloud.database.from(table).update(patch).eq('id', id).select();
                if (res.error) return fail(res.error);
                if (!res.data || res.data.length === 0) return { data: null, error: { code: 'NOT_FOUND', message: '记录不存在或无权修改' } };
                return { data: res.data[0], error: null };
            } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '更新失败' } }; }
        },
        async remove(id) {
            const g = await guard();
            if (g.error) return g;
            try {
                const res = await cloud.database.from(table).delete().eq('id', id).select();
                if (res.error) return fail(res.error);
                if (!res.data || res.data.length === 0) return { data: null, error: { code: 'NOT_FOUND', message: '记录不存在或无权删除' } };
                return { data: { removed: res.data.length }, error: null };
            } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '删除失败' } }; }
        },
    };
}

// ---------- 多管理员 ----------
const admins = {
    async list() {
        try {
            const [aRes, mRes] = await Promise.all([
                cloud.database.from('admin_members').select('member_id'),
                cloud.database.from('members').select('id,name').order('sort_order', { ascending: true }),
            ]);
            if (aRes.error) return fail(aRes.error);
            const nameMap = {};
            (mRes.data || []).forEach(function (m) { nameMap[m.id] = m.name; });
            const ids = (aRes.data || []).map(function (a) { return a.member_id; });
            return {
                data: {
                    ids: ids,
                    rows: ids.map(function (id) { return { member_id: id, name: nameMap[id] || id }; }),
                    candidates: (mRes.data || []).filter(function (m) { return ids.indexOf(m.id) < 0; }),
                },
                error: null,
            };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '读取失败' } }; }
    },
    // 管理员授权统一走服务端 set_admin_by_member：按 member_id 找到已绑定的微信 uid，
    // 写入 admin_owners 白名单（is_admin 只认这张表）。未绑定的会员无法授权，防止 uid 缺失。
    async add(memberId) {
        const g = await guard();
        if (g.error) return g;
        try {
            const res = await cloud.database.rpc('set_admin_by_member', { p_member_id: memberId, p_grant: true });
            if (res.error) {
                const msg = String(res.error.message || '');
                if (msg.indexOf('MEMBER_UNBOUND') >= 0) return { data: null, error: { code: 'MEMBER_UNBOUND', message: '该会员尚未绑定微信账号，无法授权' } };
                if (msg.indexOf('NOT_ADMIN') >= 0) return { data: null, error: { code: 'NOT_ADMIN', message: '只有管理员可以授权' } };
                return fail(res.error);
            }
            return { data: true, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '添加失败' } }; }
    },
    async remove(memberId) {
        const g = await guard();
        if (g.error) return g;
        try {
            const res = await cloud.database.rpc('set_admin_by_member', { p_member_id: memberId, p_grant: false });
            if (res.error) {
                const msg = String(res.error.message || '');
                if (msg.indexOf('NOT_ADMIN') >= 0) return { data: null, error: { code: 'NOT_ADMIN', message: '只有管理员可以操作' } };
                return fail(res.error);
            }
            return { data: true, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '移除失败' } }; }
    },
};

// 场次按时间排序：重算 sort_order（1..n），顺序 = 日期升序 → 开始时间升序 → id。
function slotStartMinutes(slot) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(slot || ''));
    return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

async function resequenceSessions() {
    const g = await guard();
    if (g.error) return g;
    try {
        const res = await cloud.database.from('sessions').select('id,session_date,time_slot,sort_order');
        if (res.error) return fail(res.error);
        const rows = (res.data || []).slice().sort(function (a, b) {
            const da = String(a.session_date || '').slice(0, 10);
            const db = String(b.session_date || '').slice(0, 10);
            if (da !== db) return da < db ? -1 : 1;
            const sa = slotStartMinutes(a.time_slot);
            const sb = slotStartMinutes(b.time_slot);
            if (sa !== sb) return sa - sb;
            return String(a.id) < String(b.id) ? -1 : (String(a.id) > String(b.id) ? 1 : 0);
        });
        for (let i = 0; i < rows.length; i += 1) {
            const want = i + 1;
            if (Number(rows[i].sort_order) !== want) {
                const up = await cloud.database.from('sessions').update({ sort_order: want }).eq('id', rows[i].id);
                if (up.error) return fail(up.error);
            }
        }
        return { data: { count: rows.length }, error: null };
    } catch (e) {
        return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '排序失败' } };
    }
}

// 候补需求提醒：候补人数 >= 2 的场次
async function demandList() {
    const sum = await sessionSummary();
    if (sum.error) return sum;
    return { data: (sum.data || []).filter(function (r) { return r.suggestAdd; }), error: null };
}

const sessionsOps = tableOps('sessions');
sessionsOps.resequence = resequenceSessions;

// ---------- 能力画像（后台可按会员维护） ----------
const abilities = {
    async list() {
        const g = await guard();
        if (g.error) return g;
        try {
            const res = await cloud.database.from('member_abilities').select('*');
            if (res.error) return fail(res.error);
            const map = {};
            (res.data || []).forEach(function (row) { if (row && row.member_id) map[row.member_id] = row; });
            return { data: map, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '读取失败' } }; }
    },
    async save(memberId, input) {
        const g = await guard();
        if (g.error) return g;
        if (!memberId) return { data: null, error: { code: 'NOT_FOUND', message: '缺少会员编号' } };
        try {
            const clean = ability.sanitize(input);
            clean.updated_at = new Date().toISOString();
            const existing = await cloud.database.from('member_abilities').select('member_id').eq('member_id', memberId).maybeSingle();
            if (existing.error) return fail(existing.error);
            let res;
            if (existing.data) {
                res = await cloud.database.from('member_abilities').update(clean).eq('member_id', memberId).select();
            } else {
                res = await cloud.database.from('member_abilities').insert(Object.assign({ member_id: memberId }, clean)).select();
            }
            if (res.error) return fail(res.error);
            return { data: (res.data && res.data[0]) || null, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '保存失败' } }; }
    },
};

// ---------- 配艇：写回 bookings.boat_no / seat_pos（依赖 bookings_admin_update 策略） ----------
const lineup = {
    async setSeat(bookingId, boatNo, seatPos) {
        const g = await guard();
        if (g.error) return g;
        if (!bookingId) return { data: null, error: { code: 'NOT_FOUND', message: '缺少报名记录' } };
        try {
            const patch = { boat_no: boatNo ? Number(boatNo) : null, seat_pos: seatPos || '' };
            const res = await cloud.database.from('bookings').update(patch).eq('id', bookingId).select();
            if (res.error) return fail(res.error);
            return { data: (res.data && res.data[0]) || true, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '保存艇位失败' } }; }
    },
    async applyAssignments(assignments) {
        const g = await guard();
        if (g.error) return g;
        const ids = Object.keys(assignments || {});
        try {
            for (let i = 0; i < ids.length; i += 1) {
                const a = assignments[ids[i]];
                const res = await cloud.database.from('bookings')
                    .update({ boat_no: a.boatNo ? Number(a.boatNo) : null, seat_pos: a.seatPos || '' })
                    .eq('id', ids[i]);
                if (res.error) return fail(res.error);
            }
            return { data: { count: ids.length }, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '保存配艇失败' } }; }
    },
    async clearSession(sessionId) {
        const g = await guard();
        if (g.error) return g;
        try {
            const res = await cloud.database.from('bookings')
                .update({ boat_no: null, seat_pos: '' })
                .eq('session_id', sessionId).select();
            if (res.error) return fail(res.error);
            return { data: { count: (res.data || []).length }, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '清空配艇失败' } }; }
    },
};

module.exports = {
    isAdmin,
    exportBookingsCSV,
    exportTrainingCSV,
    sessionSummary,
    demandList,
    resequenceSessions,
    admins,
    abilities,
    lineup,
    sessions: sessionsOps,
    coaches: tableOps('coaches'),
    members: tableOps('members'),
};
