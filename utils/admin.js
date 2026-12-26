// 后台管理数据操作：多角色权限（v4.21.9）。
//   超级管理员（admin_members）：全部后台功能 + 唯一授权/回收权；向下兼容各角色能力，矩阵中名字不重复出现。
//   教练（coach_members，v4.21.9 由「教练管理员」更名）：发布训练场次、水训/陆训核销。
//   运营管理员（ops_managers，v4.21.9 新增）：教练、会员名册管理。
//   商城管理员（shop_managers）：仅商城页签——商品维护 + 积分页扫码核销。
//   数据观察员（viewer_members）：只读查看与数据导出。
// 角色可兼任：判定函数独立短路（is_xxx 各自含 is_admin 兜底），页签/授权按并集聚合。
// 写权限由数据库 RLS / SECURITY DEFINER RPC 保证（is_admin / is_coach_admin / is_ops_admin / is_shop_admin / is_viewer）。
const { cloud } = require('./cloud');
const { isAdmin, isShopAdmin, isCoachAdmin, isOpsAdmin, isViewer } = require('./store');
const ability = require('./ability');
const rowing = require('./rowing');

function fail(error) {
    return { data: null, error: { code: error.code || 'ERROR', message: error.message || '操作失败' } };
}

async function guard() {
    const ok = await isAdmin();
    if (!ok) return { data: null, error: { code: 'FORBIDDEN', message: '仅超级管理员可操作' } };
    return { data: true, error: null };
}

// 教练守卫：超级管理员或教练（发布/编辑训练场次）
async function guardCoach() {
    const ok = await isAdmin() || await isCoachAdmin();
    if (!ok) return { data: null, error: { code: 'FORBIDDEN', message: '仅教练或超级管理员可操作' } };
    return { data: true, error: null };
}

// 运营管理员守卫：超级管理员或运营管理员（教练、会员名册管理）
async function guardOps() {
    const ok = await isOpsAdmin();
    if (!ok) return { data: null, error: { code: 'FORBIDDEN', message: '仅运营管理员可操作' } };
    return { data: true, error: null };
}

// 导出守卫：超级管理员、数据观察员（v4.21.8：教练管理员不再有数据权限）
async function guardViewer() {
    const ok = await isAdmin() || await isViewer();
    if (!ok) return { data: null, error: { code: 'FORBIDDEN', message: '无数据导出权限' } };
    return { data: true, error: null };
}

// 商城管理员守卫：超级管理员或商城管理员均可
async function guardShop() {
    const ok = await isShopAdmin();
    if (!ok) return { data: null, error: { code: 'FORBIDDEN', message: '仅商城管理员可操作' } };
    return { data: true, error: null };
}

// CSV 导出：把报名明细导出为可在 Excel 打开的 CSV 文本。
async function exportBookingsCSV() {
    const g = await guardViewer();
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
    const g = await guardViewer();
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
                type: s.session_type === 'water' ? 'water'
                    : (s.session_type === 'strength' ? 'strength'
                        : (s.session_type === 'other' ? 'other' : 'land')),
                // 「其他」类型的手动输入名称，后台列表直接显示
                typeLabel: s.session_type_label || '',
                typeLabelEn: s.session_type_label_en || '',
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

// 通用 CRUD（writeGuard 可放宽新增/编辑权限；删除始终仅超级管理员）
function tableOps(table, opts) {
    const writeGuard = (opts && opts.writeGuard) || guard;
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
            const g = await writeGuard();
            if (g.error) return g;
            try {
                const res = await cloud.database.from(table).insert(payload).select();
                if (res.error) return fail(res.error);
                return { data: (res.data && res.data[0]) || null, error: null };
            } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '新增失败' } }; }
        },
        async update(id, patch) {
            const g = await writeGuard();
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
            const [aRes, mRes, smRes, cmRes, omRes, vmRes] = await Promise.all([
                cloud.database.from('admin_members').select('member_id'),
                cloud.database.from('members').select('id,name').order('sort_order', { ascending: true }),
                cloud.database.from('shop_managers').select('member_id,granted_at'),
                cloud.database.from('coach_members').select('member_id,granted_at'),
                cloud.database.from('ops_managers').select('member_id,granted_at'),
                cloud.database.from('viewer_members').select('member_id,granted_at'),
            ]);
            if (aRes.error) return fail(aRes.error);
            const nameMap = {};
            (mRes.data || []).forEach(function (m) { nameMap[m.id] = m.name; });
            const toRows = function (list) {
                return (list || []).map(function (x) { return { member_id: x.member_id, name: nameMap[x.member_id] || x.member_id }; });
            };
            const ids = (aRes.data || []).map(function (a) { return a.member_id; });
            const shopIds = (smRes.data || []).map(function (s) { return s.member_id; });
            const coachIds = (cmRes && !cmRes.error && cmRes.data ? cmRes.data : []).map(function (c) { return c.member_id; });
            const opsIds = (omRes && !omRes.error && omRes.data ? omRes.data : []).map(function (o) { return o.member_id; });
            const viewerIds = (vmRes && !vmRes.error && vmRes.data ? vmRes.data : []).map(function (v) { return v.member_id; });
            return {
                data: {
                    ids: ids,
                    rows: toRows(aRes.data),
                    candidates: (mRes.data || []).filter(function (m) { return ids.indexOf(m.id) < 0; }),
                    // 商城管理员（商品维护 + 积分页扫码核销）
                    shopManagers: toRows(smRes.data),
                    // 教练（发布训练场次 + 水训/陆训核销；v4.21.9 由「教练管理员」更名）
                    coachManagers: toRows(cmRes && !cmRes.error ? cmRes.data : []),
                    // 运营管理员（教练、会员名册管理；v4.21.9 新增）
                    opsManagers: toRows(omRes && !omRes.error ? omRes.data : []),
                    // 数据观察员（只读统计与导出）
                    viewerMembers: toRows(vmRes && !vmRes.error ? vmRes.data : []),
                    allAssigned: ids.concat(shopIds, coachIds, opsIds, viewerIds),
                },
                error: null,
            };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '读取失败' } }; }
    },
    // 超级管理员授权统一走服务端 set_admin_by_member：允许先挂 member_id 授权，
    // 会员绑定微信时 bind_member 自动同步 admin_owners（is_admin 只认这张表）。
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
                if (msg.indexOf('LAST_ADMIN') >= 0) return { data: null, error: { code: 'LAST_ADMIN', message: '系统至少保留一位超级管理员' } };
                if (msg.indexOf('MEMBER_NOT_FOUND') >= 0) return { data: null, error: { code: 'MEMBER_NOT_FOUND', message: '会员不存在' } };
                return fail(res.error);
            }
            return { data: true, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '移除失败' } }; }
    },
    // 商城管理员授权（云端 set_shop_manager：仅超级管理员可调；未绑定微信的会员授权后绑定即生效）
    async addShop(memberId) {
        const g = await guard();
        if (g.error) return g;
        try {
            const res = await cloud.database.rpc('set_shop_manager', { p_member_id: memberId, p_grant: true });
            if (res.error) {
                const msg = String(res.error.message || '');
                if (msg.indexOf('MEMBER_NOT_FOUND') >= 0) return { data: null, error: { code: 'MEMBER_NOT_FOUND', message: '会员不存在' } };
                if (msg.indexOf('NOT_ADMIN') >= 0) return { data: null, error: { code: 'NOT_ADMIN', message: '只有管理员可以授权' } };
                return fail(res.error);
            }
            return { data: true, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '添加失败' } }; }
    },
    async removeShop(memberId) {
        const g = await guard();
        if (g.error) return g;
        try {
            const res = await cloud.database.rpc('set_shop_manager', { p_member_id: memberId, p_grant: false });
            if (res.error) {
                const msg = String(res.error.message || '');
                if (msg.indexOf('NOT_ADMIN') >= 0) return { data: null, error: { code: 'NOT_ADMIN', message: '只有管理员可以操作' } };
                if (msg.indexOf('LAST_ADMIN') >= 0) return { data: null, error: { code: 'LAST_ADMIN', message: '系统至少保留一位超级管理员' } };
                if (msg.indexOf('MEMBER_NOT_FOUND') >= 0) return { data: null, error: { code: 'MEMBER_NOT_FOUND', message: '会员不存在' } };
                return fail(res.error);
            }
            return { data: true, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '移除失败' } }; }
    },
    // 角色统一授权入口：仅超级管理员可调；允许先授权未绑定微信的会员，绑定后自动生效。
    // 角色可兼任：同一个人可同时出现在多张角色表里。
    async setRole(memberId, role, grant) {
        const g = await guard();
        if (g.error) return g;
        const rpc = role === 'coach' ? 'set_coach_manager'
            : role === 'ops' ? 'set_ops_manager'
            : role === 'viewer' ? 'set_viewer_manager'
            : 'set_shop_manager';
        try {
            const res = await cloud.database.rpc(rpc, { p_member_id: memberId, p_grant: grant });
            if (res.error) {
                const msg = String(res.error.message || '');
                if (msg.indexOf('MEMBER_NOT_FOUND') >= 0) return { data: null, error: { code: 'MEMBER_NOT_FOUND', message: '会员不存在' } };
                if (msg.indexOf('NOT_ADMIN') >= 0) return { data: null, error: { code: 'NOT_ADMIN', message: '只有超级管理员可以授权' } };
                return fail(res.error);
            }
            return { data: true, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: grant ? '添加失败' : '移除失败' } }; }
    },
    async addCoach(memberId) { return admins.setRole(memberId, 'coach', true); },
    async removeCoach(memberId) { return admins.setRole(memberId, 'coach', false); },
    async addOps(memberId) { return admins.setRole(memberId, 'ops', true); },
    async removeOps(memberId) { return admins.setRole(memberId, 'ops', false); },
    async addViewer(memberId) { return admins.setRole(memberId, 'viewer', true); },
    async removeViewer(memberId) { return admins.setRole(memberId, 'viewer', false); },
};

// ---------- 积分商城管理（商城管理员页签：商品维护 + 兑换码核销） ----------
const shop = {
    // 商品全量列表（含已下架；云端 RLS 对 authenticated 只放行 active=true 的行，
    // 走服务端视角由 RPC 兜底——此处直接查表，下架商品若无权限返回则仅显示上架项）
    async list() {
        const g = await guardShop();
        if (g.error) return g;
        try {
            const res = await cloud.database
                .from('shop_items')
                .select('id,title,title_en,description,description_en,cost,stock,active,sort_order,image')
                .order('sort_order', { ascending: true });
            if (res.error) return fail(res.error);
            const rows = (res.data || []).map(function (r) {
                return {
                    id: r.id,
                    title: r.title || '',
                    titleEn: r.title_en || '',
                    desc: r.description || '',
                    descEn: r.description_en || '',
                    cost: Number(r.cost) || 0,
                    stock: (r.stock === null || r.stock === undefined) ? -1 : Number(r.stock),
                    active: !!r.active,
                    sort: Number(r.sort_order) || 0,
                    image: r.image || '',
                    soldOut: Number(r.stock) === 0,
                };
            });
            return { data: rows, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '读取失败' } }; }
    },
    // 新增/更新商品：统一走服务端 save_shop_item RPC（10 参，p_image 可选，传 null 保留旧图）。
    // 新增时 id 必填：服务端拒绝空 id，这里自动生成 si+序号。
    async saveItem(payload) {
        const g = await guardShop();
        if (g.error) return g;
        try {
            let itemId = String(payload.id || '').trim();
            if (!itemId) itemId = await nextShopItemId();
            const res = await cloud.database.rpc('save_shop_item', {
                p_id: itemId,
                p_title: payload.title || '',
                p_title_en: payload.titleEn || payload.title_en || '',
                p_description: payload.desc || payload.description || '',
                p_description_en: payload.descEn || payload.description_en || '',
                p_cost: Math.max(1, Math.round(Number(payload.cost) || 0)),
                p_stock: (payload.stock === null || payload.stock === undefined || String(payload.stock).trim() === '') ? null : Math.round(Number(payload.stock)),
                p_active: payload.active !== false,
                p_sort_order: Math.round(Number(payload.sort) || 0),
                p_image: payload.image || null,
            });
            if (res.error) {
                const msg = String(res.error.message || '');
                if (msg.indexOf('NOT_SHOP_ADMIN') >= 0 || msg.indexOf('NOT_ADMIN') >= 0 || msg.indexOf('FORBIDDEN') >= 0) return { data: null, error: { code: 'FORBIDDEN', message: '仅商城管理员可操作' } };
                if (msg.indexOf('BAD_COST') >= 0) return { data: null, error: { code: 'BAD_COST', message: '兑换积分需大于 0' } };
                return fail(res.error);
            }
            return { data: (res.data && typeof res.data === 'object' ? res.data : { ok: true, id: itemId }), error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '保存失败' } }; }
    },
    // 核销兑换码（服务端 verify_redemption；重复核销返回 status=already，不报错）
    async verifyCode(code) {
        const g = await guardShop();
        if (g.error) return g;
        const clean = String(code || '').trim();
        if (!clean) return { data: null, error: { code: 'INVALID_CODE', message: '请输入兑换码' } };
        try {
            const res = await cloud.database.rpc('verify_redemption', { p_code: clean });
            if (res.error) {
                const msg = String(res.error.message || '');
                if (msg.indexOf('CODE_NOT_FOUND') >= 0) return { data: null, error: { code: 'CODE_NOT_FOUND', message: '兑换码不存在' } };
                if (msg.indexOf('NOT_SHOP_ADMIN') >= 0 || msg.indexOf('NOT_ADMIN') >= 0 || msg.indexOf('FORBIDDEN') >= 0) return { data: null, error: { code: 'FORBIDDEN', message: '仅商城管理员可操作' } };
                return fail(res.error);
            }
            return { data: (res.data && typeof res.data === 'object') ? res.data : { status: 'verified' }, error: null };
        } catch (e) { return { data: null, error: { code: 'CLIENT_EXCEPTION', message: '核销失败' } }; }
    },
};

// 商城商品新编号：现有 si 前缀最大数字 + 1（si101, si102…）
async function nextShopItemId() {
    try {
        const res = await cloud.database.from('shop_items').select('id');
        let max = 100;
        (res.data || []).forEach(function (r) {
            const id = String((r && r.id) || '');
            if (id.slice(0, 2).toLowerCase() !== 'si') return;
            const n = Number(id.slice(2));
            if (!isNaN(n) && Math.floor(n) === n && n > max) max = n;
        });
        return 'si' + (max + 1);
    } catch (e) {
        // 查询失败兜底：时间戳后 6 位，撞号概率可忽略
        return 'si' + String(Date.now()).slice(-6);
    }
}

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

// 场次：教练或超级管理员可新增/编辑（水训、陆训），删除仍限超级管理员
const sessionsOps = tableOps('sessions', { writeGuard: guardCoach });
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
    isShopAdmin,
    isCoachAdmin,
    isOpsAdmin,
    isViewer,
    exportBookingsCSV,
    exportTrainingCSV,
    sessionSummary,
    demandList,
    resequenceSessions,
    admins,
    shop,
    abilities,
    lineup,
    sessions: sessionsOps,
    coaches: tableOps('coaches', { writeGuard: guardOps }),
    members: tableOps('members', { writeGuard: guardOps }),
};
