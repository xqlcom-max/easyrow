// 云数据层：以云数据库为唯一数据源。
// 所有方法异步，返回 { data, error }，不抛异常；页面只处理 data / error。
// 身份模型：wx.login 微信一键登录 -> 绑定预置会员(profile) -> 报名/候补写云端。

const { cloud } = require('./cloud');
const ability = require('./ability');

const ERR = {
    NOT_SIGNED_IN: { code: 'NOT_SIGNED_IN', message: '请先登录' },
    NOT_BOUND: { code: 'NOT_BOUND', message: '请先在「我的」里绑定你的会员身份' },
    INVALID_NAME: { code: 'INVALID_NAME', message: '姓名不能为空' },
    SESSION_FULL: { code: 'SESSION_FULL', message: '该场次已报满，可加入候补' },
    SESSION_ENDED: { code: 'SESSION_ENDED', message: '该场次已结束' },
    ALREADY_SIGNED: { code: 'ALREADY_SIGNED', message: '你已报名该场次' },
    ALREADY_WAITING: { code: 'ALREADY_WAITING', message: '你已在候补名单中' },
    ALREADY_BOUND: { code: 'ALREADY_BOUND', message: '这个姓名已被其他账号绑定，请联系管理员' },
    BIND_ROSTER_ONLY: { code: 'BIND_ROSTER_ONLY', message: '请从会员名册中选择本人姓名完成认证' },
    MEMBER_EXISTS: { code: 'MEMBER_EXISTS', message: '这个姓名已在会员名单中，请返回名单选择本人；如并非本人请联系管理员' },
    REBIND_FORBIDDEN: { code: 'REBIND_FORBIDDEN', message: '当前账号已完成认证，不能改绑' },
    INVALID_PHONE: { code: 'INVALID_PHONE', message: '手机号格式不正确' },
    INVALID_WECHAT: { code: 'INVALID_WECHAT', message: '微信号格式不正确' },
    NOT_FOUND: { code: 'NOT_FOUND', message: '没有找到这条记录' },
    CLIENT_EXCEPTION: { code: 'CLIENT_EXCEPTION', message: '网络连接失败，请重试' },
};

// 保留底层诊断信息：code / message / status / kind / label（哪张表或哪个动作出错）。
// label 只用于界面灰色小字与 console，不参与业务判断。
function fail(error, fallback, label) {
    let base = fallback || ERR.CLIENT_EXCEPTION;
    if (error && (error.code || error.message)) base = error;
    const out = {
        code: base.code ? String(base.code) : 'ERROR',
        message: String(base.message || '').slice(0, 200),
    };
    if (typeof base.status === 'number' && base.status > 0) out.status = base.status;
    if (base.kind) out.kind = String(base.kind);
    if (label) out.label = label;
    return { data: null, error: out };
}

// 把错误压成一行可读小字，例如「bookings 401 invalid_client ...」。
function describeError(error) {
    if (!error) return '';
    return [error.label, error.status, error.code, error.message]
        .filter(function (v) { return v !== undefined && v !== null && v !== ''; })
        .join(' ')
        .slice(0, 180);
}

function safely(executor) {
    try {
        return executor();
    } catch (e) {
        return Promise.resolve({ data: null, error: ERR.CLIENT_EXCEPTION });
    }
}

function dateOnly(value) {
    if (!value) return '';
    return String(value).slice(0, 10);
}

// 艇型配置（jsonb）：数组或 JSON 字符串都归一成数组，具体校验交给 lineup.normalizeBoats
function rawBoats(v) {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') {
        try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch (e) { return []; }
    }
    return [];
}

function mapSession(row) {
    return {
        id: row.id,
        date: dateOnly(row.session_date),
        weekday: row.weekday || '',
        weekdayEn: row.weekday_en || '',
        time: row.time_slot || '',
        title: row.title || '',
        titleEn: row.title_en || '',
        desc: row.description || '',
        coachIds: Array.isArray(row.coach_ids) ? row.coach_ids : [],
        capacity: typeof row.capacity === 'number' ? row.capacity : 8,
        carried: typeof row.carried === 'number' ? row.carried : 0,
        archived: !!row.archived,
        type: row.session_type === 'water' ? 'water'
            : (row.session_type === 'strength' ? 'strength'
                : (row.session_type === 'other' ? 'other' : 'land')),
        // 「其他」类型的手动输入名称（中文必填 / 英文可选），随场次一起下发用于类型徽章
        typeLabel: row.session_type_label || '',
        typeLabelEn: row.session_type_label_en || '',
        boatType: row.boat_type || '',
        boatCount: Number(row.boat_count) || 1,
        boats: rawBoats(row.boats),
    };
}

function mapCoach(row) {
    return {
        id: row.id,
        name: row.name || '',
        enName: row.en_name || '',
        role: row.role || '',
        roleEn: row.role_en || '',
        initials: row.initials || (row.name ? row.name.slice(0, 1) : '?'),
        tone: row.tone || 'navy',
        tags: Array.isArray(row.tags) ? row.tags : [],
        bio: row.bio || '',
        memberId: row.member_id || '', // 教练本人自编辑的判定依据（coaches.member_id ↔ profiles.member_id）
        placeholder: false,
    };
}

function mapMember(row) {
    return { id: row.id, name: row.name };
}

// ---------- 会话 / 资料 / 管理员缓存 ----------
// 每个页面加载都会用到登录态、本人资料、是否管理员；之前每次调用都重新走网络，
// 页面里还会串联等待（登录→资料→能力→管理员），加载明显偏慢。
// 这里按账号生命周期缓存「进行中的 Promise + 结果」，写操作成功或退出登录时清空。
let _sessionPromise = null;
let _profilePromise = null;
let _adminPromise = null;
let _shopAdminPromise = null;
let _coachAdminPromise = null;
let _opsAdminPromise = null;
let _viewerPromise = null;

function clearSessionCache() {
    _sessionPromise = null;
    _profilePromise = null;
    _adminPromise = null;
    _shopAdminPromise = null;
    _coachAdminPromise = null;
    _opsAdminPromise = null;
    _viewerPromise = null;
}

function clearProfileCache() {
    _profilePromise = null;
    _adminPromise = null;
    _shopAdminPromise = null;
    _coachAdminPromise = null;
    _opsAdminPromise = null;
    _viewerPromise = null;
}

// 取当前登录会话（带缓存，并发调用共享同一次请求；失败不缓存，便于重试）
function getSession() {
    if (!_sessionPromise) {
        _sessionPromise = safely(async () => {
            const res = await cloud.auth.getSession();
            if (res.error) return { data: null, error: null };
            const raw = res.data;
            if (!raw) return { data: null, error: null };
            const user = raw.user || (raw.session && raw.session.user) || null;
            return { data: { user: user, raw: raw }, error: null };
        });
        _sessionPromise.then(function (r) {
            if (!r || r.error) _sessionPromise = null;
        });
    }
    return _sessionPromise;
}

async function isSignedIn() {
    const res = await getSession();
    return !!res.data;
}

function signOut() {
    return safely(async () => {
        const res = await cloud.auth.signOut();
        clearSessionCache();
        if (res.error) return fail(res.error);
        return { data: true, error: null };
    });
}

// ---------- 目录：场次 / 教练 / 会员 ----------
async function loadCatalog() {
    return safely(async () => {
        const [sRes, cRes, mRes] = await Promise.all([
            cloud.database.from('sessions').select('*').order('sort_order', { ascending: true }),
            cloud.database.from('coaches').select('*').order('sort_order', { ascending: true }).eq('active', true),
            cloud.database.from('members').select('*').order('sort_order', { ascending: true }).eq('active', true),
        ]);
        if (sRes.error) return fail(sRes.error, null, 'sessions');
        if (cRes.error) return fail(cRes.error, null, 'coaches');
        if (mRes.error) return fail(mRes.error, null, 'members');
        return {
            data: {
                sessions: (sRes.data || []).map(mapSession),
                coaches: (cRes.data || []).map(mapCoach),
                members: (mRes.data || []).map(mapMember),
            },
            error: null,
        };
    });
}

// ---------- 身份绑定 ----------
// 本人资料（带缓存：报名、候补、后台判断共用；绑定/注册/保存资料成功后失效）
function getMyProfile() {
    if (!_profilePromise) {
        _profilePromise = (async function () {
            return safely(async () => {
                const sessionRes = await getSession();
                if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
                const uid = sessionRes.data.user && sessionRes.data.user.id;
                if (!uid) return { data: null, error: ERR.NOT_SIGNED_IN };
                const res = await cloud.database.from('profiles').select('*').eq('owner_id', uid).maybeSingle();
                if (res.error) return fail(res.error, null, 'profiles');
                return { data: res.data || null, error: null };
            });
        })();
        _profilePromise.then(function (r) {
            if (!r || r.error) _profilePromise = null;
        });
    }
    return _profilePromise;
}

// 绑定会员身份：一个会员只能被一个账号绑定。
// 写入统一走服务端 bind_member 函数（SECURITY DEFINER）：服务端校验姓名与编号一致、未被占用、未改绑。
// 客户端不再直接写 profiles 表（表写权限已收回），避免绕过校验伪造身份。
async function bindMember(memberId, displayName) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const name = (displayName || '').trim();
        if (!name) return { data: null, error: ERR.INVALID_NAME };
        if (!memberId) return { data: null, error: ERR.BIND_ROSTER_ONLY };
        const res = await cloud.database.rpc('bind_member', {
            p_member_id: memberId,
            p_display_name: name,
        });
        if (res.error) return bindErr(res);
        clearProfileCache();
        return { data: (res.data && res.data[0]) || null, error: null };
    });
}

// 把服务端抛出的错误码映射到本地文案。
function bindErr(res) {
    const msg = String((res.error && res.error.message) || '');
    if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
    if (msg.indexOf('REBIND_FORBIDDEN') >= 0) return { data: null, error: ERR.REBIND_FORBIDDEN };
    if (msg.indexOf('BIND_ROSTER_ONLY') >= 0) return { data: null, error: ERR.BIND_ROSTER_ONLY };
    if (msg.indexOf('NAME_MISMATCH') >= 0) return { data: null, error: { code: 'NAME_MISMATCH', message: '姓名与会员编号不匹配' } };
    if (msg.indexOf('MEMBER_NOT_FOUND') >= 0) return { data: null, error: { code: 'MEMBER_NOT_FOUND', message: '会员编号不存在' } };
    if (msg.indexOf('ALREADY_BOUND') >= 0 || res.error.code === '23505') return { data: null, error: ERR.ALREADY_BOUND };
    return fail(res.error, null, 'bind_member');
}

// 新用户自助注册：不在会员名册里的新同学填写「姓名 + 手机号 + 微信号」。
// 云端 register_member 一次完成：生成下一个会员编号（M0xx）→ 写入 members 名册 → 绑定当前微信账号
// （profiles.member_id / display_name / phone / wechat）。之后与老会员完全一样：名单可见、可报名、可维护能力画像。
// 已认证账号调用会被服务端以 REBIND_FORBIDDEN 拒绝；姓名与名册或已注册账号重名返回 MEMBER_EXISTS。
async function registerMember(input) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const src = input || {};
        const name = String(src.name == null ? '' : src.name).trim();
        const phone = String(src.phone == null ? '' : src.phone).trim();
        const wechat = String(src.wechat == null ? '' : src.wechat).trim();
        if (!name) return { data: null, error: ERR.INVALID_NAME };
        if (name.length > 30) return { data: null, error: { code: 'INVALID_NAME', message: '姓名过长' } };
        if (!phone) return { data: null, error: { code: 'INVALID_PHONE', message: '请填写手机号' } };
        if (!/^[0-9+\-\s]{5,20}$/.test(phone)) return { data: null, error: ERR.INVALID_PHONE };
        if (!wechat) return { data: null, error: { code: 'INVALID_WECHAT', message: '请填写微信号' } };
        if (wechat.length > 40) return { data: null, error: ERR.INVALID_WECHAT };
        const res = await cloud.database.rpc('register_member', {
            p_name: name,
            p_phone: phone,
            p_wechat: wechat,
        });
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
            if (msg.indexOf('REBIND_FORBIDDEN') >= 0) return { data: null, error: ERR.REBIND_FORBIDDEN };
            if (msg.indexOf('MEMBER_EXISTS') >= 0) return { data: null, error: ERR.MEMBER_EXISTS };
            if (msg.indexOf('INVALID_PHONE') >= 0) return { data: null, error: ERR.INVALID_PHONE };
            if (msg.indexOf('INVALID_WECHAT') >= 0) return { data: null, error: ERR.INVALID_WECHAT };
            if (msg.indexOf('INVALID_NAME') >= 0) return { data: null, error: ERR.INVALID_NAME };
            if (res.error.code === '23505') return { data: null, error: ERR.MEMBER_EXISTS };
            return fail(res.error, null, 'register_member');
        }
        clearProfileCache();
        return { data: (res.data && res.data[0]) || true, error: null };
    });
}

// 保存个人可编辑资料（头像/手机号/微信号/性别/生日/紧急联系人）。
// 姓名与会员编号由微信认证绑定决定，一旦绑定不可改（数据库触发器同样禁止改绑）。
async function saveMyProfile(input) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const uid = sessionRes.data.user && sessionRes.data.user.id;
        if (!uid) return { data: null, error: ERR.NOT_SIGNED_IN };
        const src = input || {};
        const clip = function (v, n) { return String(v == null ? '' : v).trim().slice(0, n); };
        const clean = {
            avatar: clip(src.avatar, 400000),
            phone: clip(src.phone, 20),
            wechat: clip(src.wechat, 40),
            gender: ['male', 'female', 'other'].indexOf(src.gender) >= 0 ? src.gender : '',
            birthday: /^\d{4}-\d{2}-\d{2}$/.test(String(src.birthday || '')) ? src.birthday : '',
            emergency_name: clip(src.emergency_name, 30),
            emergency_phone: clip(src.emergency_phone, 20),
        };
        // 写入统一走服务端 save_my_profile 函数：该函数只改可编辑字段，绝不碰 member_id / display_name。
        const res = await cloud.database.rpc('save_my_profile', {
            p_avatar: clean.avatar,
            p_phone: clean.phone,
            p_wechat: clean.wechat,
            p_gender: clean.gender,
            p_birthday: clean.birthday,
            p_emergency_name: clean.emergency_name,
            p_emergency_phone: clean.emergency_phone,
        });
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
            if (msg.indexOf('INVALID_PHONE') >= 0) return { data: null, error: ERR.INVALID_PHONE };
            if (msg.indexOf('INVALID_WECHAT') >= 0) return { data: null, error: ERR.INVALID_WECHAT };
            return fail(res.error, null, 'save_my_profile');
        }
        clearProfileCache();
        return { data: (res.data && res.data[0]) || null, error: null };
    });
}

// 本人的公开展示信息（个人简介 + 标签）：只写 profiles 本人行的 bio/tags，
// 绝不触碰 member_id / display_name / role；姓名与编号仍由微信认证绑定决定。
// 服务端 save_my_showcase 以 auth.uid() 定位本人，游客与未登录无法调用（RPC 仅授权 authenticated）。
function splitTags(input) {
    const src = Array.isArray(input) ? input : String(input == null ? '' : input).split(/[,，;；\s、]+/);
    return src.map(function (x) { return String(x == null ? '' : x).trim().slice(0, 20); })
        .filter(function (x) { return !!x; }).slice(0, 6);
}

async function saveMyShowcase(input) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const src = input || {};
        const res = await cloud.database.rpc('save_my_showcase', {
            p_bio: String(src.bio == null ? '' : src.bio).trim().slice(0, 300),
            p_tags: splitTags(src.tags),
        });
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
            return fail(res.error, null, 'save_my_showcase');
        }
        clearProfileCache();
        return { data: (res.data && res.data[0]) || null, error: null };
    });
}

// 教练编辑自己的教练卡（简介/标签/中英文头衔）：服务端按 profiles.member_id 找
// coaches.member_id 且 active 的那张卡，找不到就 NOT_COACH，天然限定「只能改自己」。
async function saveMyCoachCard(input) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const src = input || {};
        const clip = function (v, n) { return String(v == null ? '' : v).trim().slice(0, n); };
        const res = await cloud.database.rpc('save_my_coach_card', {
            p_bio: clip(src.bio, 300),
            p_tags: splitTags(src.tags),
            p_role: clip(src.role, 20),
            p_role_en: clip(src.role_en, 40),
        });
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
            if (msg.indexOf('NOT_BOUND') >= 0) return { data: null, error: ERR.NOT_BOUND };
            if (msg.indexOf('NOT_COACH') >= 0) return { data: null, error: { code: 'NOT_COACH', message: '仅认证教练可编辑自己的介绍' } };
            return fail(res.error, null, 'save_my_coach_card');
        }
        return { data: (res.data && res.data[0]) || null, error: null };
    });
}

// ---------- 公开个人主页（v4.21.8 全局下探） ----------
// 一切数据源均公开可读（profiles/coaches/members/sessions/bookings 全有 read_all 策略），
// 游客也能浏览；不暴露手机号/微信号/紧急联系人等私密字段，只取展示列。
async function getPublicProfile(memberId) {
    return safely(async () => {
        const id = String(memberId || '').trim();
        if (!id) return { data: null, error: ERR.NOT_FOUND };
        const [pRes, cRes, mRes] = await Promise.all([
            cloud.database.from('profiles').select('member_id,display_name,avatar,bio,tags,role').eq('member_id', id).maybeSingle(),
            cloud.database.from('coaches').select('id,name,en_name,role,role_en,initials,tone,tags,bio,member_id,active').eq('member_id', id).maybeSingle(),
            cloud.database.from('members').select('id,name').eq('id', id).maybeSingle(),
        ]);
        if (pRes.error) return fail(pRes.error, null, 'profiles.public');
        if (cRes.error) return fail(cRes.error, null, 'coaches.public');
        if (mRes.error) return fail(mRes.error, null, 'members.public');
        const p = pRes.data || null;
        const c = cRes.data || null;
        const m = mRes.data || null;
        if (!p && !c && !m) return { data: null, error: ERR.NOT_FOUND };
        const name = (p && p.display_name) || (m && m.name) || (c && c.name) || '';
        return {
            data: {
                memberId: id,
                name: name,
                avatar: (p && p.avatar) || '',
                bio: (c && c.bio) || (p && p.bio) || '', // 教练卡简介优先（带训信息更完整）
                tags: (c && Array.isArray(c.tags) && c.tags.length ? c.tags : (p && Array.isArray(p.tags) ? p.tags : [])) || [],
                // 教练身份：coaches 表有对应卡即认证教练
                isCoach: !!(c && c.active),
                coachRole: c ? (c.role || '') : '',
                coachRoleEn: c ? (c.role_en || '') : '',
                coachId: c ? c.id : '',
                coachInitials: c ? (c.initials || (name ? name.slice(0, 1) : '?')) : '',
                coachTone: c ? (c.tone || 'navy') : '',
            },
            error: null,
        };
    });
}

// 是否管理员（带缓存：后台入口与场次页共用；资料变更/退出登录时清空）
function isAdmin() {
    if (!_adminPromise) {
        _adminPromise = (async function () {
            const profileRes = await getMyProfile();
            if (profileRes.error || !profileRes.data || !profileRes.data.member_id) return false;
            const res = await safely(async () => cloud.database.from('admin_members').select('member_id').eq('member_id', profileRes.data.member_id).maybeSingle());
            if (res.error) return false;
            return !!(res.data && res.data.member_id);
        })();
    }
    return _adminPromise;
}

// 是否商城管理员（分级后台：商城管理员只管积分商城；超级管理员也是商城管理员）。
// 调云端 is_shop_admin RPC（shop_managers JOIN profiles 判定，绑定微信后自动生效）。
function isShopAdmin() {
    if (!_shopAdminPromise) {
        _shopAdminPromise = (async function () {
            if (await isAdmin()) return true; // 超级管理员拥有商城管理员全部权限
            const res = await safely(async () => cloud.database.rpc('is_shop_admin', {}));
            if (res.error) return false;
            return !!(res.data && res.data[0] && res.data[0].is_shop_admin === true);
        })();
        _shopAdminPromise.then(function (r) {
            if (!r) _shopAdminPromise = null;
        });
    }
    return _shopAdminPromise;
}

// 是否教练（v4.21.9 由「教练管理员」更名：发布训练场次 + 水训/陆训核销；超级管理员继承全部权限）。
// 云端 is_coach_admin RPC 判定 coach_members JOIN profiles，绑定微信后自动生效。
function isCoachAdmin() {
    if (!_coachAdminPromise) {
        _coachAdminPromise = (async function () {
            if (await isAdmin()) return true;
            const res = await safely(async () => cloud.database.rpc('is_coach_admin', {}));
            if (res.error) return false;
            return !!(res.data && res.data[0] && res.data[0].is_coach_admin === true);
        })();
        _coachAdminPromise.then(function (r) {
            if (!r) _coachAdminPromise = null;
        });
    }
    return _coachAdminPromise;
}

// 是否运营管理员（v4.21.9：管理教练与会员名册；超级管理员继承全部权限）。
// 云端 is_ops_admin RPC 判定 ops_managers JOIN profiles，绑定微信后自动生效。
function isOpsAdmin() {
    if (!_opsAdminPromise) {
        _opsAdminPromise = (async function () {
            if (await isAdmin()) return true;
            const res = await safely(async () => cloud.database.rpc('is_ops_admin', {}));
            if (res.error) return false;
            return !!(res.data && res.data[0] && res.data[0].is_ops_admin === true);
        })();
        _opsAdminPromise.then(function (r) {
            if (!r) _opsAdminPromise = null;
        });
    }
    return _opsAdminPromise;
}

// 是否数据观察员（L3：只读统计与导出；超级管理员继承）。
function isViewer() {
    if (!_viewerPromise) {
        _viewerPromise = (async function () {
            if (await isAdmin()) return true;
            const res = await safely(async () => cloud.database.rpc('is_viewer', {}));
            if (res.error) return false;
            return !!(res.data && res.data[0] && res.data[0].is_viewer === true);
        })();
        _viewerPromise.then(function (r) {
            if (!r) _viewerPromise = null;
        });
    }
    return _viewerPromise;
}

// ---------- 报名（全球同步，云端计数） ----------
// 游客也可读（bookings 对 anon 开放只读）：游客浏览首页/场次页需要报名名单渲染列表。
async function getAllSignups() {
    return safely(async () => {
        const res = await cloud.database.from('bookings').select('*').eq('status', 'booked').order('created_at', { ascending: true });
        if (res.error) return fail(res.error, null, 'bookings');
        const grouped = {};
        (res.data || []).forEach(function (b) {
            if (!grouped[b.session_id]) grouped[b.session_id] = [];
            grouped[b.session_id].push({
                id: b.id,
                name: b.display_name,
                at: b.created_at ? Date.parse(b.created_at) : 0,
                ownerId: b.owner_id,
                memberId: b.member_id,
                boatNo: b.boat_no ? Number(b.boat_no) : 0,
                seatPos: b.seat_pos || '',
                checkedIn: !!(b.checked_in_at),
                checkedInAt: b.checked_in_at || '',
            });
        });
        return { data: grouped, error: null };
    });
}

// ---------- 能力画像（member_abilities，按会员编号一条） ----------
async function loadAbilities() {
    return safely(async () => {
        const res = await cloud.database.from('member_abilities').select('*');
        if (res.error) return fail(res.error, null, 'member_abilities');
        const map = {};
        (res.data || []).forEach(function (row) {
            if (row && row.member_id) map[row.member_id] = row;
        });
        return { data: map, error: null };
    });
}

async function getMyAbility() {
    return safely(async () => {
        const profileRes = await getMyProfile();
        if (profileRes.error) return profileRes;
        const memberId = profileRes.data ? profileRes.data.member_id : '';
        if (!memberId) return { data: null, error: null };
        const res = await cloud.database.from('member_abilities').select('*').eq('member_id', memberId).maybeSingle();
        if (res.error) return fail(res.error, null, 'member_abilities');
        return { data: res.data || null, error: null };
    });
}

// 保存本人自填画像：身高 / 体重 / 臂展 / 自定义属性标签。
// 服务端 RPC 只写这几个白名单字段，六维分数与桨位由后台管理、系统校准写入。
async function saveMyAbility(input) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const profileRes = await getMyProfile();
        if (profileRes.error) return profileRes;
        const memberId = profileRes.data ? profileRes.data.member_id : '';
        if (!memberId) return { data: null, error: ERR.NOT_BOUND };
        const clean = ability.sanitizeSelf(input);
        const num = function (v) { return v === null || v === undefined ? null : Number(v); };
        const res = await cloud.database.rpc('save_my_ability_self', {
            p_height_cm: num(clean.height_cm),
            p_weight_kg: num(clean.weight_kg),
            p_armspan_cm: num(clean.armspan_cm),
            p_self_tags: clean.self_tags,
        });
        if (res.error) return fail(res.error, null, 'member_abilities.save');
        return { data: (res.data && res.data[0]) || null, error: null };
    });
}

// 保存本人手动修正的 2K 配速（秒/500m）。传 0 / null 清除，回退到日志自动识别。
// 服务端 RPC 只写 member_abilities.two_k_pace 白名单字段并做范围校验。
async function saveMyTwoK(paceSec) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const n = Number(paceSec);
        const value = (paceSec === null || paceSec === undefined || paceSec === '' || !(n > 0)) ? 0 : round1(n);
        const res = await cloud.database.rpc('save_my_two_k', { p_pace: value });
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
            if (msg.indexOf('NOT_BOUND') >= 0) return { data: null, error: ERR.NOT_BOUND };
            if (msg.indexOf('INVALID_PACE') >= 0) return { data: null, error: { code: 'INVALID_PACE', message: '配速需在 80–240 秒/500m 之间' } };
            return fail(res.error, null, 'save_my_two_k');
        }
        const row = (res.data && res.data[0]) || null;
        return { data: row, error: null };
    });
}

function round1(n) {
    return Math.round(Number(n) * 10) / 10;
}

// 当前微信账号的身份：登录（微信 openid 账号）→ 是否已完成会员认证（绑定姓名）。
// 报名 / 候补 / 取消都只认这个身份，不再每次手动选姓名。
async function getMyIdentity() {
    const profileRes = await getMyProfile();
    if (profileRes.error === ERR.NOT_SIGNED_IN) return { data: { signedIn: false, bound: false, uid: '', name: '', memberId: '', profile: null }, error: null };
    if (profileRes.error) return profileRes;
    const row = profileRes.data || null;
    const sessionRes = await getSession();
    const uid = (sessionRes.data && sessionRes.data.user && sessionRes.data.user.id) || '';
    const name = row ? String(row.display_name || '').trim() : '';
    return {
        data: {
            signedIn: true,
            bound: name !== '',
            uid: uid,
            name: name,
            memberId: row ? (row.member_id || '') : '',
            profile: row,
        },
        error: null,
    };
}

async function getMyName() {
    const profileRes = await getMyProfile();
    return profileRes.data ? (profileRes.data.display_name || '') : '';
}

async function setMyName(name) {
    return bindMember(null, name);
}

// 报名：姓名与会员编号默认取当前微信账号已认证的身份；未认证返回 NOT_BOUND（页面引导去「我的」完成绑定）。
async function signup(sessionId, name, memberId) {
    return safely(async () => {
        const profileRes = await getMyProfile();
        if (profileRes.error === ERR.NOT_SIGNED_IN) return { data: null, error: ERR.NOT_SIGNED_IN };
        if (profileRes.error) return profileRes;
        if (!profileRes.data || !profileRes.data.display_name) return { data: null, error: ERR.NOT_BOUND };
        const trimmed = String(name || profileRes.data.display_name || '').trim();
        if (trimmed === '') return { data: null, error: ERR.INVALID_NAME };
        const res = await cloud.database.rpc('book_session', {
            p_session_id: sessionId,
            p_member_id: profileRes.data.member_id || memberId || null,
            p_display_name: trimmed,
        });
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('SESSION_FULL') >= 0) return { data: null, error: ERR.SESSION_FULL };
            if (msg.indexOf('SESSION_ENDED') >= 0) return { data: null, error: ERR.SESSION_ENDED };
            if (msg.indexOf('ALREADY_SIGNED') >= 0) return { data: null, error: ERR.ALREADY_SIGNED };
            if (msg.indexOf('SESSION_NOT_FOUND') >= 0) return { data: null, error: ERR.NOT_FOUND };
            if (res.error.code === '23505') return { data: null, error: ERR.ALREADY_SIGNED };
            return fail(res.error);
        }
        return { data: (res.data && res.data[0]) || true, error: null };
    });
}

// 取消报名：服务端 cancel_my_booking 只允许删自己 owner_id 的记录，或与本人已绑定会员编号一致的记录（含历史导入名单）。
async function cancelSignup(sessionId) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const res = await cloud.database.rpc('cancel_my_booking', { p_session_id: sessionId });
        if (res.error) return fail(res.error, null, 'cancel');
        const raw = res.data;
        let removed = 0;
        if (typeof raw === 'number') removed = raw;
        else if (typeof raw === 'string' && /^\d+$/.test(raw)) removed = Number(raw);
        else if (Array.isArray(raw)) removed = raw.length;
        if (removed === 0) return { data: null, error: ERR.NOT_FOUND };
        return { data: { removed: removed }, error: null };
    });
}

// ---------- 候补（满员后加入，不占用正式名额） ----------
async function getAllWaitlist() {
    return safely(async () => {
        const res = await cloud.database.from('waitlist').select('*').order('created_at', { ascending: true });
        if (res.error) return fail(res.error, null, 'waitlist');
        const grouped = {};
        (res.data || []).forEach(function (w) {
            if (!grouped[w.session_id]) grouped[w.session_id] = [];
            grouped[w.session_id].push({
                name: w.display_name,
                at: w.created_at ? Date.parse(w.created_at) : 0,
                ownerId: w.owner_id,
                memberId: w.member_id,
            });
        });
        return { data: grouped, error: null };
    });
}

// 我自己的候补场次 id 列表（按 owner_id 判断，改名也不影响）
async function getMyWaitIds() {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: [], error: ERR.NOT_SIGNED_IN };
        const uid = sessionRes.data.user && sessionRes.data.user.id;
        const res = await cloud.database.from('waitlist').select('session_id').eq('owner_id', uid);
        if (res.error) return fail(res.error, null, 'waitlist.mine');
        return { data: (res.data || []).map(function (w) { return w.session_id; }), error: null };
    });
}

function waitErr(res) {
    const msg = String((res.error && res.error.message) || '');
    if (msg.indexOf('SESSION_ENDED') >= 0) return ERR.SESSION_ENDED;
    if (msg.indexOf('SESSION_NOT_FOUND') >= 0) return ERR.NOT_FOUND;
    if (msg.indexOf('ALREADY_SIGNED') >= 0) return ERR.ALREADY_SIGNED;
    if (msg.indexOf('ALREADY_WAITING') >= 0) return ERR.ALREADY_WAITING;
    if (msg.indexOf('SESSION_NOT_FULL') >= 0) return { data: null, error: { code: 'SESSION_NOT_FULL', message: '该场次还有空位，请直接报名' } };
    if (res.error && res.error.code === '23505') return ERR.ALREADY_WAITING;
    return fail(res.error);
}

// 加入候补：同样自动带入当前微信账号已认证的姓名与会员编号。
async function joinWaitlist(sessionId, name, memberId) {
    return safely(async () => {
        const profileRes = await getMyProfile();
        if (profileRes.error === ERR.NOT_SIGNED_IN) return { data: null, error: ERR.NOT_SIGNED_IN };
        if (profileRes.error) return profileRes;
        if (!profileRes.data || !profileRes.data.display_name) return { data: null, error: ERR.NOT_BOUND };
        const trimmed = String(name || profileRes.data.display_name || '').trim();
        if (trimmed === '') return { data: null, error: ERR.INVALID_NAME };
        const res = await cloud.database.rpc('join_waitlist', {
            p_session_id: sessionId,
            p_member_id: profileRes.data.member_id || memberId || null,
            p_display_name: trimmed,
        });
        if (res.error) return waitErr(res);
        return { data: (res.data && res.data[0]) || true, error: null };
    });
}

async function leaveWaitlist(sessionId) {
    return safely(async () => {
        const res = await cloud.database.rpc('leave_waitlist', { p_session_id: sessionId });
        if (res.error) return fail(res.error);
        return { data: true, error: null };
    });
}

function findSession(sessionId, catalog) {
    const list = (catalog && catalog.sessions) || [];
    for (let i = 0; i < list.length; i += 1) {
        if (list[i].id === sessionId) return list[i];
    }
    return null;
}

// ---------- Concept2 PM5：连接即签到 / 保存训练日志 ----------
// 连接 PM5 时调用：服务端找到当天未归档的陆上训练场次（session_type='land'），
// 已报名则标记签到（checked_in_at）；未报名且有名额则自动补报名并签到；满员则返回 full。
// 返回值 action：checked_in（本次签到）/ already（此前已签到）/ booked_in（补报名并签到）/ full（满员未签到）。
async function checkinPm5Today() {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const res = await cloud.database.rpc('checkin_pm5_today', {});
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
            if (msg.indexOf('NOT_BOUND') >= 0) return { data: null, error: ERR.NOT_BOUND };
            return fail(res.error, null, 'checkin_pm5_today');
        }
        const rows = (res.data || []).map(function (r) {
            return {
                sessionId: r.out_session_id,
                title: r.out_title || '',
                titleEn: r.out_title_en || '',
                action: r.out_action || '',
                checkedInAt: r.out_checked_in_at || '',
            };
        });
        return { data: rows, error: null };
    });
}

function mapTrainingLog(row) {
    const r = row || {};
    return {
        id: r.id,
        date: r.log_date ? String(r.log_date).slice(0, 10) : '',
        durationSec: Number(r.duration_sec) || 0,
        distanceM: Number(r.distance_m) || 0,
        avgPaceSec: Number(r.avg_pace_sec) || 0,
        avgPower: Number(r.avg_power) || 0,
        avgStrokeRate: Number(r.avg_stroke_rate) || 0,
        avgHeartRate: Number(r.avg_heart_rate) || 0,
        calories: Number(r.calories) || 0,
        dragFactor: Number(r.drag_factor) || 0,
        strokeCount: Number(r.stroke_count) || 0,
        consistency: Number(r.consistency) || 0,
        ergType: r.erg_type || '',
        createdAt: r.created_at || '',
    };
}

// 保存本次划船成绩：服务端 save_pm5_log 写入 training_logs（仅本人可读），
// 并在 nextAbility 存在时把校准后的画像分同步写入 member_abilities（pm5_sessions 计数 +1）。
async function savePm5Log(summary, nextAbility) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const s = summary || {};
        const upd = !!nextAbility;
        const num = function (v) { const n = Number(v); return isNaN(n) ? 0 : n; };
        const res = await cloud.database.rpc('save_pm5_log', {
            p_duration_sec: num(s.durationSec),
            p_distance_m: num(s.distanceM),
            p_avg_pace_sec: num(s.avgPaceSec),
            p_avg_power: num(s.avgPower),
            p_avg_stroke_rate: num(s.avgStrokeRate),
            p_avg_heart_rate: num(s.avgHeartRate),
            p_calories: num(s.calories),
            p_drag_factor: num(s.dragFactor),
            p_stroke_count: Math.round(num(s.strokeCount)),
            p_consistency: num(s.consistency),
            p_erg_type: String(s.ergType || ''),
            p_metrics: {
                sampleCount: Math.round(num(s.sampleCount)),
                consistencyKnown: !!s.consistencyKnown,
                updatedAbility: upd,
            },
            p_update_ability: upd,
            p_technique: upd ? Number(nextAbility.technique) : 3,
            p_endurance: upd ? Number(nextAbility.endurance) : 3,
            p_strength: upd ? Number(nextAbility.strength) : 3,
            p_speed: upd ? Number(nextAbility.speed) : 3,
        });
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
            if (msg.indexOf('NOT_BOUND') >= 0) return { data: null, error: ERR.NOT_BOUND };
            return fail(res.error, null, 'save_pm5_log');
        }
        const row = (res.data && res.data[0]) || {};
        return {
            data: {
                log: row.out_log || null,
                ability: row.out_ability || null,
            },
            error: null,
        };
    });
}

// ---------- 水训场次二维码签到 ----------
// rpc 返回 jsonb 时不同通道可能给出对象或单元素数组，这里统一成对象。
function jsonResult(data) {
    if (Array.isArray(data)) return data[0] || null;
    return data || null;
}

// 负责人在水训场次页生成签到二维码：服务端校验管理员 + 水训场次，生成/轮换 8 位签到码。
async function createCheckinCode(sessionId, ttlMinutes) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        if (!sessionId) return { data: null, error: ERR.NOT_FOUND };
        const res = await cloud.database.rpc('create_water_checkin_code', {
            p_session_id: sessionId,
            p_ttl_minutes: ttlMinutes || 240,
        });
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('NOT_ADMIN') >= 0) return { data: null, error: { code: 'NOT_ADMIN', message: '仅管理员可生成签到码' } };
            if (msg.indexOf('NOT_WATER') >= 0) return { data: null, error: { code: 'NOT_WATER', message: '仅水训场次支持扫码签到' } };
            if (msg.indexOf('SESSION_ENDED') >= 0) return { data: null, error: ERR.SESSION_ENDED };
            if (msg.indexOf('SESSION_NOT_FOUND') >= 0) return { data: null, error: ERR.NOT_FOUND };
            if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
            return fail(res.error, null, 'create_water_checkin_code');
        }
        return { data: jsonResult(res.data), error: null };
    });
}

// 学员扫码签到：服务端校验签到码（有效、未过期）、必须是该场次已报名会员，再写入签到时间。
async function waterCheckin(sessionId, code) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const res = await cloud.database.rpc('water_checkin', {
            p_session_id: sessionId,
            p_code: code,
        });
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
            if (msg.indexOf('NOT_BOUND') >= 0) return { data: null, error: ERR.NOT_BOUND };
            if (msg.indexOf('NOT_BOOKED') >= 0) return { data: null, error: { code: 'NOT_BOOKED', message: '你尚未报名该场次，请先报名再签到' } };
            if (msg.indexOf('CODE_EXPIRED') >= 0) return { data: null, error: { code: 'CODE_EXPIRED', message: '签到二维码已过期，请负责人重新生成' } };
            if (msg.indexOf('INVALID_CODE') >= 0) return { data: null, error: { code: 'INVALID_CODE', message: '签到二维码无效，请扫描负责人最新生成的二维码' } };
            if (msg.indexOf('CODE_NOT_FOUND') >= 0) return { data: null, error: { code: 'INVALID_CODE', message: '签到二维码无效，请扫描负责人最新生成的二维码' } };
            if (msg.indexOf('NOT_WATER') >= 0) return { data: null, error: { code: 'NOT_WATER', message: '仅水训场次支持扫码签到' } };
            if (msg.indexOf('SESSION_ENDED') >= 0) return { data: null, error: ERR.SESSION_ENDED };
            if (msg.indexOf('SESSION_NOT_FOUND') >= 0) return { data: null, error: ERR.NOT_FOUND };
            return fail(res.error, null, 'water_checkin');
        }
        return { data: jsonResult(res.data), error: null };
    });
}

// 我的训练日志（最近 N 条，RLS 仅返回本人记录）
async function getMyLogs(limit) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: [], error: ERR.NOT_SIGNED_IN };
        const res = await cloud.database
            .from('training_logs')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(limit || 10);
        if (res.error) return fail(res.error, null, 'training_logs');
        return { data: (res.data || []).map(mapTrainingLog), error: null };
    });
}

// ---------- 积分系统 ----------
function mapLedger(row) {
    const r = row || {};
    return {
        id: r.id,
        delta: Number(r.delta) || 0,
        reason: r.reason || '',
        sessionId: r.session_id || '',
        createdAt: r.created_at || '',
        meta: r.meta || {},
    };
}

function mapShopItem(row) {
    const r = row || {};
    return {
        id: r.id,
        title: r.title || '',
        titleEn: r.title_en || '',
        desc: r.description || '',
        descEn: r.description_en || '',
        cost: Number(r.cost) || 0,
        stock: typeof r.stock === 'number' ? r.stock : -1,
        image: r.image || '',
        soldOut: r.stock === 0,
    };
}

function mapRedemption(row) {
    const r = row || {};
    return {
        id: r.id,
        itemTitle: r.item_title || '',
        cost: Number(r.cost) || 0,
        code: r.code || '',
        redeemedAt: r.redeemed_at || '',
        createdAt: r.created_at || '',
    };
}

// 积分余额 + 明细（RLS 仅本人）
async function getMyPoints(limit) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const res = await cloud.database
            .from('point_ledger')
            .select('id,delta,reason,session_id,meta,created_at')
            .order('created_at', { ascending: false })
            .limit(limit || 50);
        if (res.error) return fail(res.error, null, 'point_ledger');
        const rows = (res.data || []).map(mapLedger);
        let balance = 0;
        rows.forEach(function (r) { balance += r.delta; });
        return { data: { balance: balance, ledger: rows }, error: null };
    });
}

// 商城商品列表（RLS 只返回上架商品）
async function getShopItems() {
    return safely(async () => {
        // 游客可读（shop_items 对 anon 开放只读）：审核要求先体验后登录，游客可逛商城，兑换时再引导登录。
        const res = await cloud.database
            .from('shop_items')
            .select('id,title,title_en,description,description_en,cost,stock,active,sort_order,image')
            .order('sort_order', { ascending: true });
        if (res.error) return fail(res.error, null, 'shop_items');
        return { data: (res.data || []).map(mapShopItem), error: null };
    });
}

// 兑换记录（RLS 仅本人）
async function getMyRedemptions() {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: [], error: ERR.NOT_SIGNED_IN };
        const res = await cloud.database
            .from('redemptions')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(20);
        if (res.error) return fail(res.error, null, 'redemptions');
        return { data: (res.data || []).map(mapRedemption), error: null };
    });
}

// 积分商城兑换：服务端原子校验余额/库存并扣分，返回 8 位兑换码
async function redeemShopItem(itemId) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        if (!itemId) return { data: null, error: ERR.NOT_FOUND };
        const res = await cloud.database.rpc('redeem_shop_item', { p_item_id: itemId });
        if (res.error) {
            const msg = String(res.error.message || '');
            if (msg.indexOf('NOT_ENOUGH') >= 0) return { data: null, error: { code: 'NOT_ENOUGH', message: '积分不足' } };
            if (msg.indexOf('SOLD_OUT') >= 0) return { data: null, error: { code: 'SOLD_OUT', message: '商品已兑完' } };
            if (msg.indexOf('ITEM_NOT_FOUND') >= 0) return { data: null, error: { code: 'NOT_FOUND', message: '商品不存在或已下架' } };
            if (msg.indexOf('NOT_SIGNED_IN') >= 0) return { data: null, error: ERR.NOT_SIGNED_IN };
            if (msg.indexOf('NOT_BOUND') >= 0) return { data: null, error: ERR.NOT_BOUND };
            return fail(res.error, null, 'redeem_shop_item');
        }
        return { data: jsonResult(res.data), error: null };
    });
}

// 签到积分发放：签到后调用；服务端幂等，重复调用不重复发
async function grantCheckinPoints(sessionId) {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        if (!sessionId) return { data: null, error: ERR.NOT_FOUND };
        const res = await cloud.database.rpc('grant_points_for_checkin', { p_session_id: sessionId });
        if (res.error) {
            const msg = String(res.error.message || '');
            // 未签到/未报名时静默返回 null（不算业务错误，积分本就只在签到后发）
            if (msg.indexOf('NOT_CHECKED_IN') >= 0 || msg.indexOf('NOT_BOOKED') >= 0) return { data: null, error: null };
            return fail(res.error, null, 'grant_points_for_checkin');
        }
        return { data: jsonResult(res.data), error: null };
    });
}

// PM5 训练积分发放：保存训练日志后调用；每天首条有效训练 +8，服务端幂等
async function grantPm5Points() {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const res = await cloud.database.rpc('grant_points_for_pm5', {});
        if (res.error) return fail(res.error, null, 'grant_points_for_pm5');
        return { data: jsonResult(res.data), error: null };
    });
}

// 今日团队 PM5 看板（所有人今日有效日志聚合，按距离排序）
async function getTeamToday() {
    return safely(async () => {
        const sessionRes = await getSession();
        if (!sessionRes.data) return { data: null, error: ERR.NOT_SIGNED_IN };
        const res = await cloud.database.rpc('team_pm5_today', {});
        if (res.error) return fail(res.error, null, 'team_pm5_today');
        return { data: jsonResult(res.data), error: null };
    });
}

function todayStr() {
    const d = new Date();
    const p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

module.exports = {
    ERR,
    describeError,
    getSession,
    isSignedIn,
    signOut,
    loadCatalog,
    getMyProfile,
    getMyIdentity,
    bindMember,
    registerMember,
    saveMyProfile,
    saveMyShowcase,
    saveMyCoachCard,
    getPublicProfile,
    loadAbilities,
    getMyAbility,
    saveMyAbility,
    saveMyTwoK,
    isAdmin,
    isShopAdmin,
    isCoachAdmin,
    isOpsAdmin,
    isViewer,
    getAllSignups,
    getMyName,
    setMyName,
    signup,
    cancelSignup,
    getAllWaitlist,
    getMyWaitIds,
    joinWaitlist,
    leaveWaitlist,
    findSession,
    checkinPm5Today,
    savePm5Log,
    getMyLogs,
    getMyPoints,
    getShopItems,
    getMyRedemptions,
    redeemShopItem,
    grantCheckinPoints,
    grantPm5Points,
    getTeamToday,
    todayStr,
    clearSessionCache,
    createCheckinCode,
    waterCheckin,
};
