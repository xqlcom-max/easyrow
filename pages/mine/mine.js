const store = require('../../utils/store');
const view = require('../../utils/view');
const i18n = require('../../utils/i18n');
const ability = require('../../utils/ability');
const abilityDerive = require('../../utils/ability-derive');

const EMPTY_PROFILE = { avatar: '', memberId: '', role: '', phone: '', wechat: '', gender: '', birthday: '', emergency_name: '', emergency_phone: '', bio: '', tags: [] };
const AVATAR_MAX = 380000;

function normalizeProfile(row) {
    const r = row || {};
    return {
        avatar: r.avatar || '',
        memberId: r.member_id || '',
        role: r.role || '',
        phone: r.phone || '',
        wechat: r.wechat || '',
        gender: r.gender || '',
        birthday: r.birthday || '',
        emergency_name: r.emergency_name || '',
        emergency_phone: r.emergency_phone || '',
        bio: r.bio || '',
        tags: Array.isArray(r.tags) ? r.tags : [],
    };
}

// 本人自填的身体数据展示行（身高 / 体重 / 臂展）
function buildSelfPhysRows(form, t) {
    return [
        { key: 'height_cm', label: t.phHeight, value: form.height_cm },
        { key: 'weight_kg', label: t.phWeight, value: form.weight_kg },
        { key: 'armspan_cm', label: t.phArmspan, value: form.armspan_cm },
    ].filter(function (row) { return row.value !== null && row.value !== undefined && row.value !== ''; })
        .map(function (row) {
            return { key: row.key, label: row.label, value: (Math.round(row.value * 10) / 10) + ' ' + (row.key === 'weight_kg' ? 'kg' : 'cm') };
        });
}

function buildSelfForm(form) {
    const f = form || {};
    return {
        height_cm: f.height_cm === null || f.height_cm === undefined ? '' : f.height_cm,
        weight_kg: f.weight_kg === null || f.weight_kg === undefined ? '' : f.weight_kg,
        armspan_cm: f.armspan_cm === null || f.armspan_cm === undefined ? '' : f.armspan_cm,
        self_tags: f.self_tags || '',
    };
}

function buildProfileRows(t, p) {
    const gmap = { male: t.pfGenderMale, female: t.pfGenderFemale, other: t.pfGenderOther };
    return [
        { key: 'phone', label: t.pfPhone, value: p.phone || '' },
        { key: 'wechat', label: t.pfWechat, value: p.wechat || '' },
        { key: 'gender', label: t.pfGender, value: gmap[p.gender] || '' },
        { key: 'birthday', label: t.pfBirthday, value: p.birthday || '' },
        { key: 'emergency_name', label: t.pfEmergencyName, value: p.emergency_name || '' },
        { key: 'emergency_phone', label: t.pfEmergencyPhone, value: p.emergency_phone || '' },
    ];
}

Page({
    data: {
        t: {},
        lang: 'zh',
        viewState: 'checking', // checking / signed-out / ready / loading / error
        mine: { myName: '', initial: '?', tone: 'navy', items: [], activeItems: [], pastItems: [], waitItems: [], totalCount: 0, activeCount: 0, waitCount: 0 },
        // 注意：这两个字段实际表示「展开」（true=展开、false=折叠），默认收起。
        profileFold: false,
        abilityFold: false,
        pastOpen: false,
        pastFoldLabel: '',
        pickerVisible: false,
        pickerHint: '',
        members: [],
        isAdmin: false,
        signedInLabel: '',
        errorDetail: '',
        profile: EMPTY_PROFILE,
        profileRows: [],
        editOpen: false,
        registerMode: false,
        form: {},
        // 新用户自助注册（不在会员名单里的人）：底部弹层表单
        registerOpen: false,
        registerForm: { name: '', phone: '', wechat: '' },
        profileIncomplete: false,
        genderOptions: [],
        ability: null,
        abilityStatText: '',
        abilityWaterText: '',
        abilityLandText: '',
        abilityOpen: false,
        abilityForm: null,
        // 本人的公开展示：个人简介 + 标签（本人可编辑，服务端限定只改自己）
        showcaseOpen: false,
        showcaseForm: { bio: '', tagsText: '' },
        showcaseTags: [],
        myCoachCard: false, // 本人在教练名单里（coaches.member_id = profiles.member_id）
        // 本人自填画像（身高/体重/臂展/属性标签）
        selfOpen: false,
        selfForm: { height_cm: '', weight_kg: '', armspan_cm: '', self_tags: '' },
        selfPhysRows: [],
    },

    onShow() {
        i18n.syncTabBar(this, 4);
        wx.setNavigationBarTitle({ title: i18n.t('navMine') });
        this.restore();
    },

    onShareAppMessage() {
        return {
            title: i18n.t('shareMineTitle'),
            desc: i18n.t('shareMineDesc'),
            path: '/pages/index/index',
        };
    },

    toggleLang() {
        i18n.toggleLang();
        this.setData(i18n.pageData());
        wx.setNavigationBarTitle({ title: i18n.t('navMine') });
        i18n.syncTabBar(this, 4);
        this.restore();
    },

    onPullDownRefresh() {
        this.restore().then(function () { wx.stopPullDownRefresh(); });
    },

    async restore() {
        // 已有内容时静默刷新，不再每次进入标签页都把整页清成转圈
        const hasContent = this.data.viewState === 'ready';
        if (!hasContent) this.setData({ viewState: 'checking', t: i18n.dict(), lang: i18n.getLang(), pickerHint: i18n.t('unboundSub') });
        const sessionRes = await store.getSession();
        if (!sessionRes.data) {
            this.setData({ viewState: 'signed-out' });
            return;
        }
        this.setData({ signedInLabel: i18n.t('wechatSignedIn') });
        return this.load();
    },

    async load() {
        // 会话、本人资料、管理员身份均在数据层缓存并共享 Promise：
        // 这里所有业务请求一次性并发（原实现把 isAdmin 串行放在 await 之后，多等两轮网络）
        const [catRes, signupsRes, waitRes, myWaitRes, profileRes, abilityRes, logsRes, admin] = await Promise.all([
            store.loadCatalog(),
            store.getAllSignups(),
            store.getAllWaitlist(),
            store.getMyWaitIds(),
            store.getMyProfile(),
            store.getMyAbility(),
            store.getMyLogs(20),
            store.isAdmin(),
        ]);
        const fails = [catRes.error, signupsRes.error, profileRes.error].filter(function (e) { return !!e; });
        if (fails.length) {
            console.error('[EasyRow] mine load failed', JSON.stringify(fails));
            this.setData({ viewState: 'error', errorDetail: fails.map(store.describeError).join(' | ').slice(0, 200) });
            return;
        }
        const myName = profileRes.data ? (profileRes.data.display_name || '') : '';
        const catalog = catRes.error ? { sessions: [], coaches: [], members: [] } : catRes.data;
        catalog.waitlist = waitRes.error ? {} : (waitRes.data || {});
        catalog.myWaitIds = myWaitRes.error ? [] : (myWaitRes.data || []);
        const signups = signupsRes.error ? {} : signupsRes.data;
        const mine = view.buildMine(signups, myName, catalog);
        const profile = normalizeProfile(profileRes.data);
        const t = this.data.t;
        const abilityRow = abilityRes && !abilityRes.error ? abilityRes.data : null;
        // 报名场次统计：水训 / 陆上（含力量），按本人已报名的场次口径
        const counts = { water: 0, land: 0 };
        if (myName) {
            (catalog.sessions || []).forEach(function (raw) {
                const list = signups[raw.id] || [];
                const hit = list.some(function (x) { return x.name === myName; });
                if (!hit) return;
                if (raw.type === 'water') counts.water += 1;
                else counts.land += 1;
            });
        }
        // 六维由过往数据推导：PM5 训练日志 + 报名场次；数据不足维度沿用后台基准分
        const logs = logsRes && !logsRes.error ? (logsRes.data || []) : [];
        const derived = abilityDerive.derive(abilityRow ? ability.normalize(abilityRow).form : null, logs, counts);
        const abilityView = ability.buildView(abilityRow, t, this.data.lang, derived);
        const selfPhysRows = buildSelfPhysRows(abilityView.form, t);
        this.setData({
            viewState: 'ready',
            countLabel: i18n.fmt('countFmt', mine.totalCount),
            pastFoldLabel: mine.pastItems.length ? i18n.fmt('pastFoldFmt', mine.pastItems.length) : '',
            mine: mine,
            members: catalog.members,
            // 教练认证：教练名单里维护的会员，或账号角色为 coach 的会员，头像显示王冠。
            isCoach: !!(mine.isCoach || profile.role === 'coach'),
            isAdmin: admin,
            profile: profile,
            profileRows: buildProfileRows(t, profile),
            showcaseTags: profile.tags || [],
            // 教练名单按 member_id 关联本人：为教练提供「编辑教练介绍」直达入口
            myCoachCard: !!profile.memberId && (catalog.coaches || []).some(function (c) { return c.memberId === profile.memberId; }),
            genderOptions: [
                { v: 'male', label: t.pfGenderMale },
                { v: 'female', label: t.pfGenderFemale },
                { v: 'other', label: t.pfGenderOther },
            ],
            ability: abilityView,
            abilityOverallText: i18n.fmt('abOverallFmt', abilityView.avgLabel),
            abilityStatText: abilityView.derived ? i18n.t('abDerivedHint') : '',
            abilityWaterText: i18n.fmt('abWaterFmt', counts.water),
            abilityLandText: i18n.fmt('abLandFmt', counts.land),
            selfPhysRows: selfPhysRows,
            selfForm: buildSelfForm(abilityView.form),
            profileIncomplete: !!myName && (!profile.phone || !profile.wechat),
        }, () => {
            if (abilityView.has || abilityView.derived) this.drawRadar(abilityView.values);
        });
        // 首次登录（未认证）不再自动弹出名册列表：由用户点「立即认证」后，在弹层里输入姓名查询本人。
        // 刚完成认证：接着弹出注册信息表单（手机号 + 微信号）。
        if (this._needRegister) {
            this._needRegister = false;
            if (!profile.phone || !profile.wechat) this.openRegisterSheet();
        }
    },

    // ---------- 折叠 / 展开 ----------
    toggleProfileFold() {
        this.setData({ profileFold: !this.data.profileFold });
    },

    toggleAbilityFold() {
        const next = !this.data.abilityFold;
        this.setData({ abilityFold: next }, () => {
            const a = this.data.ability;
            if (next && a && (a.has || a.derived)) this.drawRadar(a.values);
        });
    },

    togglePast() {
        this.setData({ pastOpen: !this.data.pastOpen });
    },

    // ---------- 能力画像：本人自填（身体数据 + 属性标签） ----------
    openAbilityEdit() {
        const cur = this.data.ability;
        this.setData({ selfOpen: true, selfForm: buildSelfForm(cur && cur.form ? cur.form : null) });
    },

    closeAbilityEdit() {
        this.setData({ selfOpen: false });
    },

    onSelfField(e) {
        const field = e.currentTarget.dataset.field;
        const form = Object.assign({}, this.data.selfForm);
        form[field] = e.detail.value;
        this.setData({ selfForm: form });
    },

    async onAbilitySave() {
        const data = this.data.selfForm;
        wx.showLoading({ title: this.data.t.saving });
        const res = await store.saveMyAbility(data);
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
            return;
        }
        // 重新加载以拿到最新的推导分数与自填数据
        this.setData({ selfOpen: false });
        await this.load();
        wx.showToast({ title: this.data.t.abSaved, icon: 'success' });
    },

    // 雷达图：6 轴（技术/耐力/力量/速度/水感/协作），每轴 0–5 分
    drawRadar(values) {
        const vals = Array.isArray(values) ? values : [];
        if (!vals.length) return;
        const t = this.data.t;
        const lang = this.data.lang;
        const labels = ability.DIMS.map(function (d) { return lang === 'en' ? d.shortEn : d.shortZh; });
        const query = wx.createSelectorQuery().in(this);
        query.select('#abilityRadar').fields({ node: true, size: true }).exec(function (res) {
            const info = res && res[0];
            if (!info || !info.node) return;
            const canvas = info.node;
            const ctx = canvas.getContext('2d');
            let dpr = 2;
            try {
                dpr = (wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : wx.getSystemInfoSync().pixelRatio) || 2;
            } catch (err) { dpr = 2; }
            const w = info.width || 300;
            const h = info.height || 280;
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
            ctx.scale(dpr, dpr);
            ctx.clearRect(0, 0, w, h);

            const n = vals.length;
            const cx = w / 2;
            const cy = h / 2;
            const R = Math.max(40, Math.min(w, h) / 2 - 30);
            const maxV = 5;
            const angle = function (i) { return -Math.PI / 2 + (i * 2 * Math.PI) / n; };
            const point = function (i, r) { return [cx + r * Math.cos(angle(i)), cy + r * Math.sin(angle(i))]; };

            // 网格环
            for (let ring = 1; ring <= maxV; ring += 1) {
                const r = (R * ring) / maxV;
                ctx.beginPath();
                for (let i = 0; i < n; i += 1) {
                    const p = point(i, r);
                    if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
                }
                ctx.closePath();
                ctx.strokeStyle = ring === maxV ? '#d9cfe3' : '#ece6f2';
                ctx.lineWidth = 1;
                ctx.stroke();
            }
            // 轴线
            for (let i = 0; i < n; i += 1) {
                const p = point(i, R);
                ctx.beginPath();
                ctx.moveTo(cx, cy);
                ctx.lineTo(p[0], p[1]);
                ctx.strokeStyle = '#ece6f2';
                ctx.lineWidth = 1;
                ctx.stroke();
            }
            // 数据多边形
            ctx.beginPath();
            for (let i = 0; i < n; i += 1) {
                const v = Math.max(0, Math.min(maxV, Number(vals[i]) || 0));
                const p = point(i, (R * v) / maxV);
                if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
            }
            ctx.closePath();
            ctx.fillStyle = 'rgba(102, 8, 116, 0.18)';
            ctx.fill();
            ctx.strokeStyle = '#660874';
            ctx.lineWidth = 2;
            ctx.stroke();
            // 顶点
            for (let i = 0; i < n; i += 1) {
                const v = Math.max(0, Math.min(maxV, Number(vals[i]) || 0));
                const p = point(i, (R * v) / maxV);
                ctx.beginPath();
                ctx.arc(p[0], p[1], 3, 0, Math.PI * 2);
                ctx.fillStyle = '#2a9d8f';
                ctx.fill();
            }
            // 标签
            ctx.font = '11px sans-serif';
            ctx.fillStyle = '#6b7b93';
            ctx.textBaseline = 'middle';
            for (let i = 0; i < n; i += 1) {
                const a = angle(i);
                const p = point(i, R + 16);
                const cos = Math.cos(a);
                ctx.textAlign = Math.abs(cos) < 0.25 ? 'center' : (cos > 0 ? 'left' : 'right');
                ctx.fillText(labels[i], p[0], p[1]);
            }
        });
    },

    // ---------- 个人资料编辑 ----------
    openProfileEdit() {
        const p = this.data.profile;
        this.setData({
            editOpen: true,
            registerMode: false,
            form: {
                avatar: p.avatar, phone: p.phone, wechat: p.wechat, gender: p.gender, birthday: p.birthday,
                emergency_name: p.emergency_name, emergency_phone: p.emergency_phone,
            },
        });
    },

    // 首次认证后弹出：填写手机号与微信号，作为账号注册信息。
    openRegisterSheet() {
        const p = this.data.profile;
        this.setData({
            editOpen: true,
            registerMode: true,
            form: {
                avatar: p.avatar, phone: p.phone, wechat: p.wechat, gender: p.gender, birthday: p.birthday,
                emergency_name: p.emergency_name, emergency_phone: p.emergency_phone,
            },
        });
    },

    closeProfileEdit() {
        this.setData({ editOpen: false, registerMode: false });
    },

    // ---------- 新用户自助注册（不在名单里的人） ----------
    // 从「输入姓名查询」弹层底部「注册新用户」进入：把刚输入的姓名带进表单预填。
    onPickRegister(e) {
        if (this.data.mine && this.data.mine.myName) return;
        const p = this.data.profile || {};
        const typed = (e && e.detail && e.detail.name) ? String(e.detail.name).trim().slice(0, 30) : '';
        this.setData({
            pickerVisible: false,
            registerOpen: true,
            registerForm: { name: typed, phone: p.phone || '', wechat: p.wechat || '' },
        });
    },

    closeRegisterNew() {
        this.setData({ registerOpen: false });
    },

    onRegisterField(e) {
        const field = e.currentTarget.dataset.field;
        if (!field) return;
        const form = Object.assign({}, this.data.registerForm);
        form[field] = e.detail.value;
        this.setData({ registerForm: form });
    },

    async submitRegisterNew() {
        const t = this.data.t;
        const f = this.data.registerForm || {};
        const name = String(f.name || '').trim();
        const phone = String(f.phone || '').trim();
        const wechat = String(f.wechat || '').trim();
        if (!name) { wx.showToast({ title: t.err_INVALID_NAME, icon: 'none' }); return; }
        if (!phone) { wx.showToast({ title: t.pfNeedPhone, icon: 'none' }); return; }
        if (!/^[0-9+\-\s]{5,20}$/.test(phone)) { wx.showToast({ title: t.err_INVALID_PHONE, icon: 'none' }); return; }
        if (!wechat) { wx.showToast({ title: t.pfNeedWechat, icon: 'none' }); return; }
        wx.showLoading({ title: t.saving });
        const res = await store.registerMember({ name, phone, wechat });
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 3000 });
            return;
        }
        // 注册成功：云端已生成会员编号并写入名册，重新加载后顶部显示姓名 + 编号、已认证。
        this._needRegister = false;
        this.setData({ registerOpen: false, pickerVisible: false });
        wx.showToast({ title: t.registerOk + name, icon: 'success' });
        this.load();
    },

    // 头像：微信头像选择器返回临时文件 → 压成 240x240 JPEG base64 存入 profiles.avatar
    onChooseAvatar(e) {
        const tempPath = e && e.detail && e.detail.avatarUrl;
        if (!tempPath) return;
        const that = this;
        const t = this.data.t;
        wx.showLoading({ title: t.loading });
        this.readAvatar(tempPath).then(function (dataUrl) {
            wx.hideLoading();
            if (!dataUrl) {
                wx.showToast({ title: t.pfAvatarFail, icon: 'none' });
                return;
            }
            if (dataUrl.length > AVATAR_MAX) {
                wx.showToast({ title: t.pfAvatarBig, icon: 'none', duration: 2500 });
                return;
            }
            const form = Object.assign({}, that.data.form);
            form.avatar = dataUrl;
            that.setData({ form: form });
        }).catch(function () {
            wx.hideLoading();
            wx.showToast({ title: t.pfAvatarFail, icon: 'none' });
        });
    },

    readAvatar(tempPath) {
        return new Promise(function (resolve) {
            let done = false;
            function finish(v) {
                if (done) return;
                done = true;
                resolve(v || '');
            }
            function raw() {
                try {
                    const mime = /\.png$/i.test(tempPath) ? 'image/png' : 'image/jpeg';
                    wx.getFileSystemManager().readFile({
                        filePath: tempPath,
                        encoding: 'base64',
                        success(res) { finish('data:' + mime + ';base64,' + res.data); },
                        fail() { finish(''); },
                    });
                } catch (err) { finish(''); }
            }
            // 兜底：压缩通道 1.5s 内没结果就直接读原图
            setTimeout(raw, 1500);
            try {
                if (typeof wx.createOffscreenCanvas !== 'function') { raw(); return; }
                const off = wx.createOffscreenCanvas({ type: '2d', width: 240, height: 240 });
                const ctx = off.getContext('2d');
                const img = off.createImage();
                img.onload = function () {
                    try {
                        const w = img.width || 240;
                        const h = img.height || 240;
                        const size = Math.min(w, h);
                        ctx.drawImage(img, (w - size) / 2, (h - size) / 2, size, size, 0, 0, 240, 240);
                        const url = off.toDataURL('image/jpeg', 0.82);
                        if (url && url.indexOf('data:image') === 0) finish(url);
                        else raw();
                    } catch (err) { raw(); }
                };
                img.onerror = raw;
                img.src = tempPath;
            } catch (err) { raw(); }
        });
    },

    onProfileField(e) {
        const field = e.currentTarget.dataset.field;
        const form = Object.assign({}, this.data.form);
        form[field] = e.detail.value;
        this.setData({ form: form });
    },

    pickGender(e) {
        const v = e.currentTarget.dataset.v;
        const form = Object.assign({}, this.data.form);
        form.gender = form.gender === v ? '' : v;
        this.setData({ form: form });
    },

    onBirthdayChange(e) {
        const form = Object.assign({}, this.data.form);
        form.birthday = e.detail.value;
        this.setData({ form: form });
    },

    clearBirthday() {
        const form = Object.assign({}, this.data.form);
        form.birthday = '';
        this.setData({ form: form });
    },

    async saveProfile() {
        const t = this.data.t;
        const form = Object.assign({}, this.data.form);
        const phoneRe = /^[0-9+\-\s]{5,20}$/;
        const phone = String(form.phone || '').trim();
        const ephone = String(form.emergency_phone || '').trim();
        const wechat = String(form.wechat || '').trim();
        // 注册信息表单：手机号、微信号必填（个人资料编辑时允许留空）。
        if (this.data.registerMode) {
            if (!phone) { wx.showToast({ title: t.pfNeedPhone, icon: 'none' }); return; }
            if (!wechat) { wx.showToast({ title: t.pfNeedWechat, icon: 'none' }); return; }
        }
        if ((phone && !phoneRe.test(phone)) || (ephone && !phoneRe.test(ephone))) {
            wx.showToast({ title: t.pfPhoneInvalid, icon: 'none' });
            return;
        }
        wx.showLoading({ title: t.saving });
        const res = await store.saveMyProfile(form);
        if (res.error) {
            wx.hideLoading();
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
            return;
        }
        const fresh = await store.getMyProfile();
        wx.hideLoading();
        const profile = fresh.data ? normalizeProfile(fresh.data) : this.data.profile;
        this.setData({
            editOpen: false,
            registerMode: false,
            profile: profile,
            profileRows: buildProfileRows(t, profile),
            showcaseTags: profile.tags || [],
            profileIncomplete: !!this.data.mine.myName && (!profile.phone || !profile.wechat),
        });
        wx.showToast({ title: t.pfSaved, icon: 'success' });
    },

    // ---------- 我的展示：个人简介 + 标签（本人可编辑） ----------
    openShowcaseEdit() {
        const p = this.data.profile || {};
        this.setData({
            showcaseOpen: true,
            showcaseForm: { bio: p.bio || '', tagsText: (p.tags || []).join('、') },
        });
    },

    closeShowcaseEdit() {
        this.setData({ showcaseOpen: false });
    },

    onShowcaseField(e) {
        const field = e.currentTarget.dataset.field;
        if (!field) return;
        const form = Object.assign({}, this.data.showcaseForm);
        form[field] = e.detail.value;
        this.setData({ showcaseForm: form });
    },

    async saveShowcase() {
        const t = this.data.t;
        wx.showLoading({ title: t.saving });
        const res = await store.saveMyShowcase(this.data.showcaseForm);
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
            return;
        }
        const fresh = await store.getMyProfile();
        const profile = fresh.data ? normalizeProfile(fresh.data) : this.data.profile;
        this.setData({
            showcaseOpen: false,
            profile: profile,
            profileRows: buildProfileRows(t, profile),
            showcaseTags: profile.tags || [],
        });
        wx.showToast({ title: t.myShowcaseSaved, icon: 'success' });
    },

    // 教练直达教练页并自动打开本人卡片编辑弹层（一次性标记，由 coaches.onShow 消费）
    goCoachEdit() {
        try { wx.setStorageSync('editMyCoachCard', true); } catch (err) { /* 存储不可用时仍能跳转 */ }
        wx.switchTab({ url: '/pages/coaches/coaches' });
    },

    // 全局下探：点击本人头像卡打开公开个人主页（未认证时 pid 为空不跳转）
    goProfile(event) {
        const id = event.currentTarget.dataset.pid;
        if (!id) return;
        wx.navigateTo({ url: '/pages/profile/profile?id=' + id });
    },

    noop() {},

    handleRetry() {
        this.load();
    },

    onSignedIn() {
        getApp().resetSession();
        this.restore();
    },

    async onSignOut() {
        const t = this.data.t;
        const that = this;
        wx.showModal({
            title: t.signOutTitle,
            content: t.signOutContent,
            confirmColor: '#D64545',
            success(res) {
                if (res.confirm) {
                    store.signOut().then(function () {
                        getApp().resetSession();
                        that.restore();
                    });
                }
            },
        });
    },

    // 只允许未认证账号发起绑定；已认证账号的微信号↔会员关系锁定，不能改绑。
    openPicker() {
        if (this.data.mine && this.data.mine.myName) return;
        this.setData({ pickerVisible: true, pickerHint: i18n.t('bindHint') });
    },

    closePicker() {
        this.setData({ pickerVisible: false });
    },

    async handlePick(event) {
        const detail = event.detail || {};
        const name = detail.name;
        const memberId = detail.id || null;
        this.setData({ pickerVisible: false });
        if (!name) return;
        wx.showLoading({ title: this.data.t.saving });
        const result = await store.bindMember(memberId, name);
        wx.hideLoading();
        if (result.error) {
            wx.showToast({ title: i18n.errMsg(result.error), icon: 'none', duration: 2500 });
            return;
        }
        // 认证完成：微信号 ↔ 会员姓名绑定成功，后续报名/候补自动带入。
        // 接着弹出注册信息表单，让本人填写手机号与微信号。
        this._needRegister = true;
        wx.showToast({ title: this.data.t.bindOk + name, icon: 'success' });
        this.load();
    },

    goIndex() {
        wx.switchTab({ url: '/pages/index/index' });
    },

    goSession(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) return;
        wx.navigateTo({ url: '/pages/session/session?id=' + id });
    },

    goAdmin() {
        wx.navigateTo({ url: '/pages/admin/admin' });
    },

    handleCancel(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) return;
        const that = this;
        wx.showModal({
            title: this.data.t.cancelSignupTitle,
            content: this.data.t.cancelConfirm + '?',
            confirmText: this.data.t.modalCancelSignup,
            cancelText: this.data.t.modalKeep,
            confirmColor: '#D64545',
            success(res) {
                if (!res.confirm) return;
                that.doCancel(id);
            },
        });
    },

    async doCancel(id) {
        wx.showLoading({ title: this.data.t.loading });
        const result = await store.cancelSignup(id);
        wx.hideLoading();
        if (result.error) {
            wx.showToast({ title: i18n.errMsg(result.error), icon: 'none' });
            this.load();
            return;
        }
        this.load();
        wx.showToast({ title: this.data.t.cancelOk, icon: 'success' });
    },

    handleLeaveWait(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) return;
        const that = this;
        wx.showModal({
            title: this.data.t.cancelWaitTitle,
            content: this.data.t.cancelWaitBtn + '?',
            confirmText: this.data.t.modalLeaveWait,
            cancelText: this.data.t.modalKeep,
            confirmColor: '#D64545',
            success(res) {
                if (!res.confirm) return;
                store.leaveWaitlist(id).then(function (r) {
                    if (r.error) { wx.showToast({ title: i18n.errMsg(r.error), icon: 'none' }); return; }
                    wx.showToast({ title: that.data.t.waitCancelOk, icon: 'success' });
                    that.load();
                });
            },
        });
    },
});
