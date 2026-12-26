const admin = require('../../utils/admin');
const i18n = require('../../utils/i18n');
const ability = require('../../utils/ability');
const lineupUtil = require('../../utils/lineup');

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

// 本地日期 YYYY-MM-DD（不用 toISOString，避免东八区凌晨取到前一天）
function localToday() {
    const d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

const WEEKDAYS = [
    { zh: '周日', en: 'Sun' }, { zh: '周一', en: 'Mon' }, { zh: '周二', en: 'Tue' }, { zh: '周三', en: 'Wed' },
    { zh: '周四', en: 'Thu' }, { zh: '周五', en: 'Fri' }, { zh: '周六', en: 'Sat' },
];

// 由 YYYY-MM-DD 推出 { zh, en } 星期；非法日期返回 null
function weekdayOf(dateStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (isNaN(d.getTime()) || d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
    return WEEKDAYS[d.getDay()];
}

// 把 "17:00-18:00" 拆成 { start, end }；不是 HH:MM-HH:MM 形式返回空串
function splitSlot(slot) {
    const m = /^(\d{2}:\d{2})\s*[-–—~]\s*(\d{2}:\d{2})$/.exec(String(slot || '').trim());
    return m ? { start: m[1], end: m[2] } : { start: '', end: '' };
}

function blankSession() {
    const today = localToday();
    const wd = weekdayOf(today);
    return {
        id: '', session_type: 'land', session_type_label: '', session_type_label_en: '', boat_type: '', boat_count: 1, boats: [], boatRows: [],
        session_date: today, weekday: wd.zh, weekday_en: wd.en,
        time_start: '17:00', time_end: '18:00', time_slot: '17:00-18:00',
        title: '', title_en: '', description: '', coach_ids: [], capacity: 8, carried: 0, archived: false,
    };
}

// ---------- 水训多艇型表单行 ----------
// 一行 = 一种艇型 + 条数；{ type, count, typeIndex, label } 全部预生成，WXML 直接渲染
// （WXML 不支持 indexOf / 方法调用；picker 的 value 需要数字下标）。
function boatTypeIndex(key) {
    for (let i = 0; i < lineupUtil.BOAT_TYPES.length; i += 1) {
        if (lineupUtil.BOAT_TYPES[i].key === key) return i;
    }
    return 0;
}

function makeBoatRow(type, count, lang) {
    const idx = boatTypeIndex(type);
    const b = lineupUtil.BOAT_TYPES[idx];
    return {
        type: b.key,
        count: count,
        typeIndex: idx,
        label: b.key + ' · ' + (lang === 'en' ? b.en : b.zh),
    };
}

function buildBoatRows(config, lang) {
    return (config || []).map(function (c) { return makeBoatRow(c.type, c.count, lang); });
}

function rowsTotal(rows) {
    let n = 0;
    (rows || []).forEach(function (r) { n += (Number(r.count) || 1); });
    return n;
}

// 容量 = 各艇型座位数 × 条数之和（与 lineup.capacityOfBoats 一致，行数据未归一化所以单独算）
function rowsCapacity(rows) {
    let cap = 0;
    (rows || []).forEach(function (r) { cap += lineupUtil.seatsPerBoat(r.type) * (Number(r.count) || 1); });
    return cap;
}

function withBoatRows(form, rows) {
    const next = Object.assign({}, form);
    next.boatRows = rows;
    next.capacity = rowsCapacity(rows);
    return next;
}

function buildMemberRows(members, abilityMap, t, lang) {
    return (members || []).map(function (m) {
        const row = abilityMap ? abilityMap[m.id] : null;
        const view = ability.buildView(row, t, lang);
        return Object.assign({}, m, {
            hasAbility: view.has,
            abilitySummary: view.has ? i18n.fmt('abSummaryFmt', view.avgLabel, view.sideText) : t.abNoProfileTag,
        });
    });
}

// 自动编号：取现有同前缀编号的数字最大值 + 1。prefix 's' → s1224，'c' → c3，'M' + pad3 → M060。
function nextId(list, prefix, pad) {
    let max = 0;
    (list || []).forEach(function (row) {
        const id = String((row && row.id) || '');
        // 忽略大小写：历史上的 S1218 与自动生成的 s1219 视为同一序列，避免撞号。
        if (id.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) return;
        const n = Number(id.slice(prefix.length));
        if (!isNaN(n) && Math.floor(n) === n && n > max) max = n;
    });
    const next = String(max + 1);
    return prefix + (pad ? ('000' + next).slice(-pad) : next);
}

// 开始时间 + 1 小时（默认时段一小时）；超过当天 23:59 时封顶。
function addOneHour(hhmm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!m) return '';
    let total = Number(m[1]) * 60 + Number(m[2]) + 60;
    if (total > 23 * 60 + 59) total = 23 * 60 + 59;
    return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
}

// 教练多选选项：checked 预先算好（WXML 表达式不支持 indexOf 这类方法调用，不能直接写判断）
function buildCoachOptions(coaches, selectedIds) {
    const ids = Array.isArray(selectedIds) ? selectedIds : [];
    return (coaches || []).map(function (c) {
        return { id: c.id, name: c.name, checked: ids.indexOf(c.id) >= 0 };
    });
}
function blankCoach() {
    return { id: '', name: '', en_name: '', role: '', role_en: '', initials: '', tone: 'navy', tags: [], bio: '', active: true };
}
function blankMember() {
    return { id: '', name: '', active: true };
}

// 职能矩阵：4 级角色 × 9 项职能。一人一角色，超级管理员继承全部能力但不重复挂名。
// v4.21.8：教练（原教练管理员）收掉会员、数据权限——只发布场次 + 水训/陆训核销 + 维护教练介绍。
const MATRIX_COLS = [
    { key: 'publish', labelKey: 'matrixColPublish' },
    { key: 'waterCheckin', labelKey: 'matrixColWaterCheckin' },
    { key: 'landCheckin', labelKey: 'matrixColLandCheckin' },
    { key: 'coaches', labelKey: 'matrixColCoaches' },
    { key: 'members', labelKey: 'matrixColMembers' },
    { key: 'admins', labelKey: 'matrixColAdmins' },
    { key: 'shop', labelKey: 'matrixColShop' },
    { key: 'pointsVerify', labelKey: 'matrixColPointsVerify' },
    { key: 'data', labelKey: 'matrixColData' },
];
const MATRIX_GRANTS = {
    super: ['publish', 'waterCheckin', 'landCheckin', 'coaches', 'members', 'admins', 'shop', 'pointsVerify', 'data'],
    coach: ['publish', 'waterCheckin', 'landCheckin'],
    ops: ['coaches', 'members'],
    shop: ['shop', 'pointsVerify'],
    viewer: ['coaches', 'members', 'data'],
};
// v4.21.9：五角色矩阵。超管向下兼容全角色；「教练」由原「教练管理员」更名；
// 新增运营管理员（教练、会员名册管理）。角色可兼任，同一人可出现在多行。
const MATRIX_ROLES = [
    { role: 'super', nameKey: 'matrixRoleSuper', noteKey: 'matrixSuperNote', src: 'rows' },
    { role: 'coach', nameKey: 'matrixRoleCoach', noteKey: 'matrixCoachNote', src: 'coachManagers' },
    { role: 'ops', nameKey: 'matrixRoleOps', noteKey: 'matrixOpsNote', src: 'opsManagers' },
    { role: 'shop', nameKey: 'matrixRoleShop', noteKey: 'matrixShopNote', src: 'shopManagers' },
    { role: 'viewer', nameKey: 'matrixRoleViewer', noteKey: 'matrixViewerNote', src: 'viewerMembers' },
];
function buildMatrix(adminData, members, t) {
    const cols = MATRIX_COLS.map(function (c) { return { key: c.key, label: t[c.labelKey] }; });
    const data = adminData || {};
    const superIds = (data.rows || []).map(function (r) { return r.member_id; });
    const rows = MATRIX_ROLES.map(function (cfg) {
        const grants = MATRIX_GRANTS[cfg.role] || [];
        // 超管行展示全部超管；下级角色行的成员与候选都剔除超管（超管名字不重复出现，能力已向下兼容）
        const isSuperRow = cfg.role === 'super';
        const assigned = (data[cfg.src] || []).filter(function (r) { return isSuperRow || superIds.indexOf(r.member_id) < 0; });
        // 候选 = 全部会员 − 超管 − 本行已授；其余角色已授的会员仍可作为本角色候选（支持兼任）
        const rowIds = assigned.map(function (r) { return r.member_id; });
        const candidates = (members || []).filter(function (m) {
            return superIds.indexOf(m.id) < 0 && rowIds.indexOf(m.id) < 0;
        });
        return {
            role: cfg.role,
            name: t[cfg.nameKey],
            note: t[cfg.noteKey],
            cells: cols.map(function (c) { return { key: c.key, label: c.label, yes: grants.indexOf(c.key) >= 0 }; }),
            members: assigned,
            candidates: candidates,
            pickIndex: 0,
            pickName: candidates.length ? candidates[0].name : t.matrixPickNone,
        };
    });
    return { cols: cols, rows: rows };
}

// 内置商品图库（小程序本地静态资源，免上传即可复用）
const SHOP_GALLERY = [
    '/assets/shop/card-sleeve.jpg',
    '/assets/shop/hoodie.jpg',
    '/assets/shop/sticky-notes.jpg',
    '/assets/shop/towel.jpg',
    '/assets/shop/water-shirt.jpg',
];

const ALL_TABS = ['sessions', 'coaches', 'members', 'admins', 'shop', 'data'];
// v4.21.9 各角色的基础页签（超管全量）；兼任时取并集，去重保序
const ROLE_TABS = {
    super: ALL_TABS,
    coach: ['sessions'],
    ops: ['coaches', 'members'],
    shop: ['shop'],
    viewer: ['sessions', 'coaches', 'members', 'data'],
};
function buildTabs(role) {
    return (ROLE_TABS[role] || []).map(function (key) {
        return { key: key, label: i18n.t('tab' + key.charAt(0).toUpperCase() + key.slice(1)) };
    });
}
// 兼任聚合：多角色页签并集（去重保序）；可见页签能力按角色放开
function mergeTabs(roles) {
    const seen = {};
    const out = [];
    (roles || []).forEach(function (role) {
        (ROLE_TABS[role] || []).forEach(function (key) {
            if (!seen[key]) { seen[key] = true; out.push(key); }
        });
    });
    // 页签顺序按 ALL_TABS 统一排列
    return ALL_TABS.filter(function (key) { return seen[key]; }).map(function (key) {
        return { key: key, label: i18n.t('tab' + key.charAt(0).toUpperCase() + key.slice(1)) };
    });
}

Page({
    data: {
        t: {},
        lang: 'zh',
        viewState: 'checking', // checking / forbidden / ready / shop
        isSuperAdmin: false, // 超级管理员（全功能）；false 且 viewState='shop' 时为商城管理员（仅商城页签）
        role: '', // super / coach / ops / shop / viewer（兼任时取首个命中角色，页签并集展示）
        visibleTabs: [], // 按角色过滤后的页签
        canEdit: false, // 当前角色可新增/编辑（教练仅限场次）
        canDelete: false, // 删除仅超级管理员
        canExport: false, // 数据导出（L0 / L1 / L3）
        tab: 'sessions', // sessions / coaches / members / admins / shop / data
        summary: [], // 未过期场次（按时间倒序）
        pastSessions: [], // 已过期/归档场次（按时间倒序）
        pastOpen: false, // 过期场次默认折叠
        pastFoldLabel: '',
        sessions: [],
        coaches: [],
        members: [],
        adminRows: [],
        adminCandidates: [], // 超管候选（buildMatrix 同规则另算；此处保留兼容）
        matrixCols: [], // 职能矩阵列
        matrixRows: [], // 职能矩阵行（含成员、下拉候选）
        shopItems: [], // 商城商品（含下架）
        shopEditorOpen: false,
        shopEditorTitle: '',
        shopEditorIsNew: true,
        shopForm: {},
        shopGallery: SHOP_GALLERY,
        shopImgUploading: false,
        demand: [],
        editorOpen: false,
        editorTitle: '',
        editorKind: '',
        editorIsNew: true,
        form: {},
        coachOptions: [],
        memberRows: [],
        abilityMap: {},
        boatTypes: [],
        abilityOpen: false,
        abilityMember: { id: '', name: '' },
        abilityForm: null,
    },

    onShow() {
        this.check();
        wx.setNavigationBarTitle({ title: i18n.t('navAdmin') });
    },

    toggleLang() {
        i18n.toggleLang();
        this.setData(i18n.pageData());
        wx.setNavigationBarTitle({ title: i18n.t('navAdmin') });
        this.loadAll();
    },

    async check() {
        this.setData({ viewState: 'checking', t: i18n.dict(), lang: i18n.getLang() });
        const superAdmin = await admin.isAdmin();
        if (superAdmin) {
            this.setData({
                viewState: 'ready', isSuperAdmin: true, role: 'super', visibleTabs: buildTabs('super'),
                tab: 'sessions', canEdit: true, canDelete: true, canExport: true,
            });
            this.loadAll();
            return;
        }
        // v4.21.9：非超管并发判定四个角色，兼任时页签取并集、能力按位聚合
        const [coachAdmin, opsAdmin, shopAdmin, viewer] = await Promise.all([
            admin.isCoachAdmin(), admin.isOpsAdmin(), admin.isShopAdmin(), admin.isViewer(),
        ]);
        const roles = [];
        if (coachAdmin) roles.push('coach');
        if (opsAdmin) roles.push('ops');
        if (shopAdmin) roles.push('shop');
        if (viewer) roles.push('viewer');
        if (roles.length === 0) {
            this.setData({ viewState: 'forbidden', role: '' });
            return;
        }
        // 纯商城管理员走独立轻量视图（仅商城页签）；其余聚合进完整后台
        if (roles.length === 1 && roles[0] === 'shop') {
            this.setData({
                viewState: 'shop', isSuperAdmin: false, role: 'shop', visibleTabs: buildTabs('shop'),
                tab: 'shop', canEdit: false, canDelete: false, canExport: false,
            });
            this.loadShop();
            return;
        }
        const isCoach = coachAdmin, isOps = opsAdmin, isViewerRole = viewer;
        this.setData({
            viewState: 'ready', isSuperAdmin: false, role: roles[0],
            visibleTabs: mergeTabs(roles),
            tab: 'sessions',
            canEdit: isCoach || isOps, // 教练可编辑场次；运营可编辑教练/会员（列表按钮按页签进一步控制）
            canDelete: false, canExport: isViewerRole,
        });
        this.loadAll();
    },

    async loadAll() {
        wx.showLoading({ title: i18n.t('loadAll') });
        const [sum, cRes, mRes, sRes, aRes, dRes, abRes] = await Promise.all([
            admin.sessionSummary(),
            admin.coaches.list(),
            admin.members.list(),
            admin.sessions.list(),
            admin.admins.list(),
            admin.demandList(),
            admin.abilities.list(),
        ]);
        wx.hideLoading();
        const coaches = cRes.data || [];
        const members = mRes.data || [];
        const abilityMap = (abRes && !abRes.error && abRes.data) ? abRes.data : {};
        const t = this.data.t;
        const lang = i18n.getLang();
        const summary = (sum.data || []).map(function (row) {
            return Object.assign({}, row, {
                typeText: row.type === 'water'
                    ? (t.typeWater + ' · ' + lineupUtil.metaText({ boats: row.boats, boatType: row.boatType, boatCount: row.boatCount }, row.capacity))
                    : (row.type === 'strength' ? t.typeStrength
                        : (row.type === 'other' ? (row.typeLabel || t.typeOther) : t.typeLand)),
                isWater: row.type === 'water',
                isStrength: row.type === 'strength',
                isOther: row.type === 'other',
                waitLabel: i18n.fmt('waitingFmt', row.waiting),
                waitShortLabel: i18n.fmt('waitShortFmt', row.waiting),
                archivedLabel: row.archived ? ' · ' + t.archivedTag : '',
            });
        });
        // 后台场次：按时间倒序（sessionSummary 已排序），过期的移到折叠区
        const currentSessions = summary.filter(function (row) { return !row.isPast; });
        const pastSessions = summary.filter(function (row) { return row.isPast; });
        const adminRows = (aRes.data && aRes.data.rows) || [];
        const adminCandidates = (aRes.data && aRes.data.candidates) || [];
        const matrix = buildMatrix(aRes.data, members, t);
        this.setData({
            summary: currentSessions,
            pastSessions: pastSessions,
            pastFoldLabel: i18n.fmt('pastFoldFmt', pastSessions.length),
            sessions: sRes.data || [],
            coaches: coaches,
            members: members,
            memberRows: buildMemberRows(members, abilityMap, t, lang),
            abilityMap: abilityMap,
            boatTypes: lineupUtil.BOAT_TYPES.map(function (b) {
                return { key: b.key, label: b.key + ' · ' + (lang === 'en' ? b.en : b.zh) };
            }),
            adminRows: adminRows,
            adminCandidates: adminCandidates,
            matrixCols: matrix.cols,
            matrixRows: matrix.rows,
            demand: dRes.data || [],
            coachOptions: buildCoachOptions(coaches, []),
        });
        // 超管停留在商城页签时同步加载商品
        if (this.data.tab === 'shop') this.loadShop();
    },

    // ---------- 商城管理（商城管理员页签，超级管理员也可用） ----------
    async loadShop() {
        wx.showLoading({ title: i18n.t('loading') });
        const res = await admin.shop.list();
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
            return;
        }
        const t = this.data.t;
        const rows = (res.data || []).map(function (item) {
            return Object.assign({}, item, {
                costText: i18n.fmt('shopItemCostFmt', item.cost),
                stockText: item.stock < 0 ? t.shopItemStockUnlimited : i18n.fmt('shopItemStockFmt', item.stock),
                statusText: item.active ? t.shopItemOn : t.shopItemOff,
            });
        });
        this.setData({ shopItems: rows });
    },

    switchShopTab(e) {
        const tab = e.currentTarget.dataset.tab;
        if (tab) this.setData({ tab: tab });
    },

    openShopAdd() {
        this.setData({
            shopEditorOpen: true,
            shopEditorTitle: i18n.t('shopFormTitle'),
            shopEditorIsNew: true,
            shopForm: { id: '', title: '', titleEn: '', desc: '', descEn: '', cost: 999, stock: '', sort: 99, active: true, image: '' },
        });
    },

    openShopEdit(e) {
        const id = e.currentTarget.dataset.id;
        let item = null;
        (this.data.shopItems || []).forEach(function (s) { if (s.id === id) item = s; });
        if (!item) return;
        this.setData({
            shopEditorOpen: true,
            shopEditorTitle: i18n.t('shopFormTitle') + ' · ' + item.title,
            shopEditorIsNew: false,
            shopForm: {
                id: item.id,
                title: item.title,
                titleEn: item.titleEn,
                desc: item.desc,
                descEn: item.descEn,
                cost: item.cost,
                stock: item.stock < 0 ? '' : item.stock,
                sort: item.sort,
                active: item.active,
                image: item.image,
            },
        });
    },

    closeShopEditor() {
        this.setData({ shopEditorOpen: false });
    },

    onShopField(e) {
        const field = e.currentTarget.dataset.field;
        const form = Object.assign({}, this.data.shopForm);
        form[field] = e.detail.value;
        this.setData({ shopForm: form });
    },

    toggleShopActive() {
        const form = Object.assign({}, this.data.shopForm);
        form.active = !form.active;
        this.setData({ shopForm: form });
    },

    async saveShopItem() {
        const f = this.data.shopForm;
        if (!String(f.title || '').trim()) {
            wx.showToast({ title: i18n.t('shopFormTitleZh'), icon: 'none' });
            return;
        }
        wx.showLoading({ title: i18n.t('saving') });
        const res = await admin.shop.saveItem({
            id: this.data.shopEditorIsNew ? null : f.id,
            title: String(f.title || '').trim(),
            titleEn: String(f.titleEn || '').trim(),
            desc: String(f.desc || '').trim(),
            descEn: String(f.descEn || '').trim(),
            cost: Number(f.cost) || 0,
            stock: String(f.stock).trim() === '' ? null : Number(f.stock),
            sort: Number(f.sort) || 0,
            active: !!f.active,
            image: String(f.image || '').trim(),
        });
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
            return;
        }
        this.setData({ shopEditorOpen: false });
        wx.showToast({ title: this.data.t.shopSaveOk, icon: 'success' });
        this.loadShop();
    },

    // 上下架快捷切换（不开编辑器）
    async toggleShopItem(e) {
        const id = e.currentTarget.dataset.id;
        let item = null;
        (this.data.shopItems || []).forEach(function (s) { if (s.id === id) item = s; });
        if (!item) return;
        wx.showLoading({ title: i18n.t('saving') });
        const res = await admin.shop.saveItem({
            id: item.id,
            title: item.title,
            titleEn: item.titleEn,
            desc: item.desc,
            descEn: item.descEn,
            cost: item.cost,
            stock: item.stock < 0 ? null : item.stock,
            sort: item.sort,
            active: !item.active,
            image: item.image,
        });
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
            return;
        }
        this.loadShop();
    },

    // ---------- 商品图片：相册/拍照上传 → 压缩为 base64 DataURL 存入 shop_items.image ----------
    // 说明：云存储签名链接 600 秒过期且游客无法换取，商品图需对游客长期可见，
    // 因此压缩后直接存 DataURL（image 字段为 text，无长度限制）。
    setShopImage(url) {
        const form = Object.assign({}, this.data.shopForm);
        form.image = url || '';
        this.setData({ shopForm: form });
    },

    chooseShopImage() {
        const that = this;
        const t = this.data.t;
        if (!wx.chooseMedia) {
            wx.showToast({ title: t.shopImgFail, icon: 'none' });
            return;
        }
        wx.chooseMedia({
            count: 1,
            mediaType: ['image'],
            sourceType: ['album', 'camera'],
            sizeType: ['compressed'],
            success(res) {
                const file = res && res.tempFiles && res.tempFiles[0];
                if (!file || !file.tempFilePath) return;
                that.setData({ shopImgUploading: true });
                const readAsBase64 = function (path) {
                    wx.getFileSystemManager().readFile({
                        filePath: path,
                        encoding: 'base64',
                        success(r) {
                            that.setData({ shopImgUploading: false });
                            const b64 = String((r && r.data) || '');
                            // 300KB 原图 ≈ 400KB base64；超过则拒绝，避免商品列表过重
                            if (b64.length > 400 * 1024) {
                                wx.showToast({ title: t.shopImgTooLarge, icon: 'none', duration: 2500 });
                                return;
                            }
                            const mime = /\.png$/i.test(path) ? 'image/png' : 'image/jpeg';
                            that.setShopImage('data:' + mime + ';base64,' + b64);
                        },
                        fail() {
                            that.setData({ shopImgUploading: false });
                            wx.showToast({ title: t.shopImgFail, icon: 'none' });
                        },
                    });
                };
                if (wx.compressImage) {
                    wx.compressImage({
                        src: file.tempFilePath,
                        quality: 75,
                        success(r) { readAsBase64((r && r.tempFilePath) || file.tempFilePath); },
                        fail() { readAsBase64(file.tempFilePath); },
                    });
                } else {
                    readAsBase64(file.tempFilePath);
                }
            },
            fail(err) {
                that.setData({ shopImgUploading: false });
                const msg = String((err && err.errMsg) || '');
                if (msg.toLowerCase().indexOf('cancel') >= 0) return;
                wx.showToast({ title: t.shopImgFail, icon: 'none' });
            },
        });
    },

    pickGalleryImage(e) {
        const src = e.currentTarget.dataset.src;
        if (src) this.setShopImage(src);
    },

    clearShopImage() {
        this.setShopImage('');
    },

    // ---------- 职能矩阵：下拉框选择并授权 ----------
    onMatrixPick(e) {
        const role = e.currentTarget.dataset.role;
        const idx = Number(e.detail.value);
        const rows = (this.data.matrixRows || []).map(function (row) {
            if (row.role !== role) return row;
            const cand = row.candidates[idx];
            return Object.assign({}, row, {
                pickIndex: idx,
                pickName: cand ? cand.name : i18n.t('matrixPickNone'),
            });
        });
        this.setData({ matrixRows: rows });
    },

    addMatrixAdmin(e) {
        const role = e.currentTarget.dataset.role;
        let row = null;
        (this.data.matrixRows || []).forEach(function (r) { if (r.role === role) row = r; });
        if (!row || !row.candidates || !row.candidates[row.pickIndex]) return;
        const memberId = row.candidates[row.pickIndex].id;
        const evt = { currentTarget: { dataset: { id: memberId } } };
        if (role === 'shop') this.addShopMgr(evt);
        else if (role === 'coach') this.addCoachMgr(evt);
        else if (role === 'ops') this.addOpsMgr(evt);
        else if (role === 'viewer') this.addViewerMgr(evt);
        else this.addAdmin(evt);
    },

    removeMatrixAdmin(e) {
        const role = e.currentTarget.dataset.role;
        const id = e.currentTarget.dataset.id;
        const name = e.currentTarget.dataset.name || id;
        if (!id) return;
        const that = this;
        wx.showModal({
            title: this.data.t.confirmDelete,
            content: i18n.fmt('matrixRemoveConfirmFmt', name),
            confirmColor: '#D64545',
            success(res) {
                if (!res.confirm) return;
                const calls = {
                    super: admin.admins.remove,
                    coach: admin.admins.removeCoach,
                    ops: admin.admins.removeOps,
                    shop: admin.admins.removeShop,
                    viewer: admin.admins.removeViewer,
                };
                const call = (calls[role] || admin.admins.remove)(id);
                call.then(function (r) {
                    if (r.error) { wx.showToast({ title: i18n.errMsg(r.error), icon: 'none', duration: 2500 }); return; }
                    that.loadAll();
                });
            },
        });
    },

    // 过期场次折叠 / 展开
    togglePast() {
        this.setData({ pastOpen: !this.data.pastOpen });
    },

    // ---------- 会员能力画像（后台代填/调整） ----------
    openAbility(e) {
        const id = e.currentTarget.dataset.id;
        const row = this.data.abilityMap[id] || null;
        const norm = ability.normalize(row);
        let name = id;
        (this.data.members || []).forEach(function (m) { if (m.id === id) name = m.name; });
        this.setData({
            abilityOpen: true,
            abilityMember: { id: id, name: name },
            abilityForm: norm.form,
        });
    },

    closeAbility() {
        this.setData({ abilityOpen: false });
    },

    async onAbilitySave(e) {
        const member = this.data.abilityMember;
        const data = (e.detail && e.detail.data) || {};
        if (!member || !member.id) return;
        wx.showLoading({ title: i18n.t('saving') });
        const res = await admin.abilities.save(member.id, data);
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
            return;
        }
        const abilityMap = Object.assign({}, this.data.abilityMap);
        abilityMap[member.id] = res.data;
        const t = this.data.t;
        this.setData({
            abilityOpen: false,
            abilityMap: abilityMap,
            memberRows: buildMemberRows(this.data.members, abilityMap, t, i18n.getLang()),
        });
        wx.showToast({ title: t.abSaved, icon: 'success' });
    },

    switchTab(e) {
        const tab = e.currentTarget.dataset.tab;
        if (!tab || tab === this.data.tab) return;
        if (!(this.data.visibleTabs || []).some(function (x) { return x.key === tab; })) return;
        this.setData({ tab: tab });
        // 商城页签首次进入时加载商品（商城管理员视图也走这里）
        if (tab === 'shop' && this.data.shopItems.length === 0) this.loadShop();
    },

    // ---------- 多管理员 ----------
    addAdmin(e) {
        const memberId = e.currentTarget.dataset.id;
        if (!memberId) return;
        const that = this;
        admin.admins.add(memberId).then(function (r) {
            if (r.error) { wx.showToast({ title: i18n.errMsg(r.error), icon: 'none' }); return; }
            wx.showToast({ title: that.data.t.add, icon: 'success' });
            that.loadAll();
        });
    },

    removeAdmin(e) {
        const memberId = e.currentTarget.dataset.id;
        if (!memberId) return;
        const that = this;
        wx.showModal({
            title: that.data.t.confirmDelete,
            content: i18n.fmt('deleteContent', memberId),
            confirmColor: '#D64545',
            success(res) {
                if (!res.confirm) return;
                admin.admins.remove(memberId).then(function (r) {
                    if (r.error) { wx.showToast({ title: i18n.errMsg(r.error), icon: 'none' }); return; }
                    that.loadAll();
                });
            },
        });
    },

    // ---------- 商城管理员增删（超级管理员页签内，云端 set_shop_manager） ----------
    addShopMgr(e) {
        const memberId = e.currentTarget.dataset.id;
        if (!memberId) return;
        const that = this;
        admin.admins.addShop(memberId).then(function (r) {
            if (r.error) { wx.showToast({ title: i18n.errMsg(r.error), icon: 'none', duration: 2500 }); return; }
            wx.showToast({ title: that.data.t.add, icon: 'success' });
            that.loadAll();
        });
    },

    removeShopMgr(e) {
        const memberId = e.currentTarget.dataset.id;
        if (!memberId) return;
        const that = this;
        wx.showModal({
            title: that.data.t.confirmDelete,
            content: i18n.fmt('deleteContent', memberId),
            confirmColor: '#D64545',
            success(res) {
                if (!res.confirm) return;
                admin.admins.removeShop(memberId).then(function (r) {
                    if (r.error) { wx.showToast({ title: i18n.errMsg(r.error), icon: 'none', duration: 2500 }); return; }
                    that.loadAll();
                });
            },
        });
    },

    // ---------- 教练 / 运营管理员 / 数据观察员增删（角色矩阵） ----------
    addCoachMgr(e) {
        const memberId = e.currentTarget.dataset.id;
        if (!memberId) return;
        const that = this;
        admin.admins.addCoach(memberId).then(function (r) {
            if (r.error) { wx.showToast({ title: i18n.errMsg(r.error), icon: 'none', duration: 2500 }); return; }
            wx.showToast({ title: that.data.t.add, icon: 'success' });
            that.loadAll();
        });
    },

    addOpsMgr(e) {
        const memberId = e.currentTarget.dataset.id;
        if (!memberId) return;
        const that = this;
        admin.admins.addOps(memberId).then(function (r) {
            if (r.error) { wx.showToast({ title: i18n.errMsg(r.error), icon: 'none', duration: 2500 }); return; }
            wx.showToast({ title: that.data.t.add, icon: 'success' });
            that.loadAll();
        });
    },

    addViewerMgr(e) {
        const memberId = e.currentTarget.dataset.id;
        if (!memberId) return;
        const that = this;
        admin.admins.addViewer(memberId).then(function (r) {
            if (r.error) { wx.showToast({ title: i18n.errMsg(r.error), icon: 'none', duration: 2500 }); return; }
            wx.showToast({ title: that.data.t.add, icon: 'success' });
            that.loadAll();
        });
    },

    // ---------- 编辑器 ----------
    openAdd(e) {
        const kind = e.currentTarget.dataset.kind;
        const form = kind === 'sessions' ? blankSession() : kind === 'coaches' ? blankCoach() : blankMember();
        // ID 自动生成，不再让管理员手填（编辑时同样只读）
        if (kind === 'sessions') form.id = nextId(this.data.sessions, 's', 0);
        else if (kind === 'coaches') form.id = nextId(this.data.coaches, 'c', 0);
        else form.id = nextId(this.data.members, 'M', 3);
        this.setData({
            editorOpen: true, editorTitle: i18n.t('addTitle'), editorKind: kind, editorIsNew: true, form: form,
            coachOptions: buildCoachOptions(this.data.coaches, kind === 'sessions' ? form.coach_ids : []),
        });
    },

    openEdit(e) {
        const kind = e.currentTarget.dataset.kind;
        const id = e.currentTarget.dataset.id;
        const list = kind === 'sessions' ? this.data.sessions : kind === 'coaches' ? this.data.coaches : this.data.members;
        let raw = null;
        for (let i = 0; i < list.length; i += 1) {
            if (list[i].id === id) { raw = list[i]; break; }
        }
        if (!raw) return;
        const form = Object.assign({}, raw);
        if (kind === 'sessions') {
            const dateStr = String(raw.session_date || '').slice(0, 10);
            form.session_date = dateStr;
            const wd = weekdayOf(dateStr);
            if (wd) { form.weekday = wd.zh; form.weekday_en = wd.en; }
            const slot = splitSlot(raw.time_slot);
            form.time_start = slot.start;
            form.time_end = slot.end;
            form.session_type = raw.session_type === 'water' ? 'water'
                : (raw.session_type === 'strength' ? 'strength' : (raw.session_type === 'other' ? 'other' : 'land'));
            // 「其他」类型：回填手动输入的名称（中文必填 / 英文可选）
            form.session_type_label = raw.session_type_label || '';
            form.session_type_label_en = raw.session_type_label_en || '';
            if (form.session_type === 'water') {
                // 优先读 boats（多艇型），旧场次回退 boat_type/boat_count
                const cfg = lineupUtil.normalizeBoats({ boats: raw.boats, boatType: raw.boat_type, boatCount: raw.boat_count });
                form.boatRows = buildBoatRows(cfg, i18n.getLang());
                form.capacity = rowsCapacity(form.boatRows);
                form.boats = cfg;
            } else {
                form.boat_type = raw.boat_type || '';
                form.boat_count = Number(raw.boat_count) || 1;
                form.boats = [];
                form.boatRows = [];
            }
        }
        this.setData({
            editorOpen: true, editorTitle: i18n.t('editTitle'), editorKind: kind, editorIsNew: false, form: form,
            coachOptions: buildCoachOptions(this.data.coaches, kind === 'sessions' ? form.coach_ids : []),
        });
    },

    closeEditor() {
        this.setData({ editorOpen: false });
    },

    onField(e) {
        const field = e.currentTarget.dataset.field;
        const value = e.detail.value;
        const form = Object.assign({}, this.data.form);
        form[field] = value;
        this.setData({ form: form });
    },

    // 日期选择器变化：自动带出星期（中英）
    onDateChange(e) {
        const value = e.detail.value;
        const wd = weekdayOf(value);
        const form = Object.assign({}, this.data.form);
        form.session_date = value;
        if (wd) { form.weekday = wd.zh; form.weekday_en = wd.en; }
        this.setData({ form: form });
    },

    // 时间选择器变化：拼成 HH:MM-HH:MM 写入 time_slot 预览
    onTimeChange(e) {
        const which = e.currentTarget.dataset.which;
        const value = e.detail.value;
        const form = Object.assign({}, this.data.form);
        if (which === 'start') {
            // 时段默认 1 小时：改开始时间后自动带出结束时间（之后仍可单独调整结束时间）
            form.time_start = value;
            const autoEnd = addOneHour(value);
            if (autoEnd) form.time_end = autoEnd;
        } else {
            form.time_end = value;
        }
        if (form.time_start && form.time_end) form.time_slot = form.time_start + '-' + form.time_end;
        this.setData({ form: form });
    },

    // 训练类型：水上训练按多种艇型自动算容量（各艇型座位数×条数之和）；陆上/力量训练容量可手填（力量训练不限人数）
    pickSessionType(e) {
        const v = e.currentTarget.dataset.v;
        const form = Object.assign({}, this.data.form);
        const wasWater = form.session_type === 'water';
        form.session_type = v;
        if (v === 'water') {
            let rows = Array.isArray(form.boatRows) ? form.boatRows.slice() : [];
            if (rows.length === 0) rows = [makeBoatRow('8+', 1, i18n.getLang())];
            form.boatRows = rows;
            form.capacity = rowsCapacity(rows);
        } else {
            // 切到陆上/力量训练：清掉艇型，容量从水上座位数恢复为默认 8
            if (wasWater) form.capacity = 8;
            form.boat_type = '';
            form.boat_count = 1;
            form.boats = [];
            form.boatRows = [];
        }
        this.setData({ form: form });
    },

    // 添加一种艇型：默认选中第一个还没用过的艇型；总艇数上限 MAX_BOATS
    addBoatRow() {
        const form = this.data.form;
        const rows = (form.boatRows || []).slice();
        if (rowsTotal(rows) >= lineupUtil.MAX_BOATS) {
            wx.showToast({ title: i18n.fmt('seBoatMaxTip', lineupUtil.MAX_BOATS), icon: 'none' });
            return;
        }
        let next = '';
        for (let i = 0; i < lineupUtil.BOAT_TYPES.length; i += 1) {
            const key = lineupUtil.BOAT_TYPES[i].key;
            let used = false;
            rows.forEach(function (r) { if (r.type === key) used = true; });
            if (!used) { next = key; break; }
        }
        if (!next) {
            wx.showToast({ title: i18n.fmt('seBoatMaxTip', lineupUtil.MAX_BOATS), icon: 'none' });
            return;
        }
        rows.push(makeBoatRow(next, 1, i18n.getLang()));
        this.setData({ form: withBoatRows(form, rows) });
    },

    removeBoatRow(e) {
        const idx = Number(e.currentTarget.dataset.idx);
        const form = this.data.form;
        const rows = (form.boatRows || []).slice();
        if (rows.length <= 1 || !rows[idx]) return;
        rows.splice(idx, 1);
        this.setData({ form: withBoatRows(form, rows) });
    },

    // 切换某一行艇型：若该艇型已在别的行出现则合并条数（合并后超上限时按上限截断）
    changeBoatRowType(e) {
        const idx = Number(e.currentTarget.dataset.idx);
        const sel = Number(e.detail.value);
        const form = this.data.form;
        const list = lineupUtil.BOAT_TYPES;
        const rows = (form.boatRows || []).map(function (r) { return Object.assign({}, r); });
        const row = rows[idx];
        if (!row || !(sel >= 0 && sel < list.length)) return;
        const target = list[sel];
        if (target.key === row.type) return;
        let dupIdx = -1;
        rows.forEach(function (r, i) { if (i !== idx && r.type === target.key) dupIdx = i; });
        if (dupIdx >= 0) {
            rows[dupIdx].count += row.count;
            rows.splice(idx, 1);
        } else {
            rows[idx] = makeBoatRow(target.key, row.count, i18n.getLang());
        }
        let remain = lineupUtil.MAX_BOATS;
        const clamped = [];
        rows.forEach(function (r) {
            if (remain <= 0) return;
            const c = Math.min(r.count, remain);
            clamped.push(makeBoatRow(r.type, c, i18n.getLang()));
            remain -= c;
        });
        this.setData({ form: withBoatRows(form, clamped) });
    },

    incBoatCount(e) {
        this.stepBoatCount(Number(e.currentTarget.dataset.idx), 1);
    },

    decBoatCount(e) {
        this.stepBoatCount(Number(e.currentTarget.dataset.idx), -1);
    },

    stepBoatCount(idx, delta) {
        const form = this.data.form;
        const rows = (form.boatRows || []).slice();
        const row = rows[idx];
        if (!row) return;
        const others = rowsTotal(rows) - row.count;
        const max = Math.max(1, lineupUtil.MAX_BOATS - others);
        const next = Math.min(max, Math.max(1, row.count + delta));
        if (next === row.count) {
            if (delta > 0 && row.count >= max) {
                wx.showToast({ title: i18n.fmt('seBoatMaxTip', lineupUtil.MAX_BOATS), icon: 'none' });
            }
            return;
        }
        rows[idx] = makeBoatRow(row.type, next, i18n.getLang());
        this.setData({ form: withBoatRows(form, rows) });
    },

    toggleCoach(e) {
        const id = e.currentTarget.dataset.id;
        const form = Object.assign({}, this.data.form);
        const ids = (form.coach_ids || []).slice();
        const idx = ids.indexOf(id);
        if (idx >= 0) ids.splice(idx, 1); else ids.push(id);
        form.coach_ids = ids;
        this.setData({ form: form, coachOptions: buildCoachOptions(this.data.coaches, ids) });
    },

    toggleBool(e) {
        const field = e.currentTarget.dataset.field;
        const form = Object.assign({}, this.data.form);
        form[field] = !form[field];
        this.setData({ form: form });
    },

    parseTags(str) {
        return String(str || '').split(/[,，]/).map(function (x) { return x.trim(); }).filter(function (x) { return x; });
    },

    async save() {
        const kind = this.data.editorKind;
        let form = Object.assign({}, this.data.form);
        if (!form.id || !String(form.id).trim()) {
            wx.showToast({ title: i18n.t('idRequired'), icon: 'none' });
            return;
        }
        if (kind === 'sessions') {
            form.id = String(form.id).trim();
            const dateStr = String(form.session_date || '').slice(0, 10);
            const wd = weekdayOf(dateStr);
            if (!wd) {
                wx.showToast({ title: i18n.t('invalidDate'), icon: 'none' });
                return;
            }
            form.session_date = dateStr;
            form.weekday = wd.zh;
            form.weekday_en = wd.en;
            const hasStart = !!form.time_start;
            const hasEnd = !!form.time_end;
            if (hasStart && hasEnd) {
                form.time_slot = form.time_start + '-' + form.time_end;
            } else if (hasStart !== hasEnd) {
                wx.showToast({ title: i18n.t('invalidTime'), icon: 'none' });
                return;
            } else if (!form.time_slot) {
                wx.showToast({ title: i18n.t('needTimeSlot'), icon: 'none' });
                return;
            }
            form.carried = Number(form.carried) || 0;
            if (form.session_type === 'water') {
                // 多艇型写入 boats；boat_type / boat_count 保留作为旧版本兼容字段（首艇型 + 总艇数）
                let rows = Array.isArray(form.boatRows) ? form.boatRows.slice() : [];
                if (rows.length === 0) rows = [makeBoatRow('8+', 1, i18n.getLang())];
                const cfg = lineupUtil.normalizeBoats({
                    boats: rows.map(function (r) { return { type: r.type, count: r.count }; }),
                });
                form.boats = cfg;
                form.boat_type = cfg[0].type;
                form.boat_count = lineupUtil.totalBoats({ boats: cfg });
                form.capacity = lineupUtil.capacityOfBoats({ boats: cfg });
            } else {
                // 陆上 / 力量 / 其他：保留已在编辑的类型，只有未知类型才归一为 land。
                if (form.session_type !== 'strength' && form.session_type !== 'other') form.session_type = 'land';
                form.boat_type = '';
                form.boat_count = 1;
                form.boats = [];
                form.capacity = Number(form.capacity) || 8;
            }
            // 「其他」类型：手动输入名称中文必填、英文可选；其余类型清空自定义名称
            if (form.session_type === 'other') {
                form.session_type_label = String(form.session_type_label || '').trim().slice(0, 20);
                form.session_type_label_en = String(form.session_type_label_en || '').trim().slice(0, 40);
                if (!form.session_type_label) {
                    wx.showToast({ title: i18n.t('seTypeOtherRequired'), icon: 'none' });
                    return;
                }
            } else {
                form.session_type_label = '';
                form.session_type_label_en = '';
            }
            if (this.data.editorIsNew) {
                let maxSort = 0;
                (this.data.sessions || []).forEach(function (s) {
                    const n = Number(s.sort_order);
                    if (!isNaN(n) && n > maxSort) maxSort = n;
                });
                form.sort_order = maxSort + 1;
            }
            delete form.time_start;
            delete form.time_end;
        }
        if (kind === 'coaches') {
            form.tags = Array.isArray(form.tags) ? form.tags : this.parseTags(form.tags);
        }
        delete form.boatRows;
        delete form.used; delete form.online; delete form.remaining; delete form.dateLabel; delete form.names;
        delete form.waiting; delete form.waitNames; delete form.suggestAdd; delete form.enName;

        wx.showLoading({ title: i18n.t('saving') });
        const isNew = this.data.editorIsNew;
        const res = isNew ? await admin[kind].create(form) : await admin[kind].update(form.id, form);
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
            return;
        }
        // 场次新增/修改后按日期+开始时间重排，保证列表、首页、后台汇总都按时间顺序
        if (kind === 'sessions') await admin.sessions.resequence();
        this.setData({ editorOpen: false });
        wx.showToast({ title: this.data.t.save, icon: 'success' });
        this.loadAll();
    },

    remove(e) {
        const kind = e.currentTarget.dataset.kind;
        const id = e.currentTarget.dataset.id;
        const that = this;
        wx.showModal({
            title: this.data.t.confirmDelete,
            content: i18n.fmt('deleteContent', id),
            confirmColor: '#D64545',
            success(res) {
                if (!res.confirm) return;
                admin[kind].remove(id).then(async function (r) {
                    if (r.error) { wx.showToast({ title: i18n.errMsg(r.error), icon: 'none' }); return; }
                    if (kind === 'sessions') await admin.sessions.resequence();
                    that.loadAll();
                });
            },
        });
    },

    // ---------- 数据导出 ----------
    async exportCSV() {
        wx.showLoading({ title: i18n.t('saving') });
        const res = await admin.exportBookingsCSV();
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none' });
            return;
        }
        const t = this.data.t;
        wx.setClipboardData({
            data: res.data.csv,
            success() {
                wx.showModal({
                    title: i18n.fmt('copiedFmt', res.data.count),
                    content: t.copiedDesc,
                    showCancel: false,
                });
            },
        });
    },

    // 导出训练数据：所有会员的每一条训练记录逐条导出（CSV）
    async exportTrainingCSV() {
        wx.showLoading({ title: i18n.t('saving') });
        const res = await admin.exportTrainingCSV();
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none' });
            return;
        }
        const t = this.data.t;
        if (!res.data.count) {
            wx.showToast({ title: t.exportTrainEmpty, icon: 'none' });
            return;
        }
        wx.setClipboardData({
            data: res.data.csv,
            success() {
                wx.showModal({
                    title: i18n.fmt('copiedTrainFmt', res.data.count),
                    content: t.copiedTrainDesc,
                    showCancel: false,
                });
            },
        });
    },

    goBack() {
        wx.navigateBack();
    },

    noop() {},
});
