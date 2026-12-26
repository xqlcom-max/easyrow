const store = require('../../utils/store');
const view = require('../../utils/view');
const i18n = require('../../utils/i18n');

Page({
    data: {
        t: {},
        lang: 'zh',
        viewState: 'checking', // checking / signed-out / loading / ready / empty / error
        coaches: [], // 双排卡片列表（不分组，含 idx / mine）
        sessionTotal: 0,
        errorDetail: '',
        myMemberId: '',
        // 本人教练卡自编辑弹层
        coachEditOpen: false,
        coachEditId: '',
        coachForm: { bio: '', tagsText: '', role: '', role_en: '' },
    },

    onShow() {
        i18n.syncTabBar(this, 1);
        wx.setNavigationBarTitle({ title: i18n.t('navCoaches') });
        // 「我的」页「编辑教练介绍」跳转过来：一次性标记，加载完自动打开本人编辑弹层
        try {
            this._autoEdit = !!wx.getStorageSync('editMyCoachCard');
            if (this._autoEdit) wx.removeStorageSync('editMyCoachCard');
        } catch (err) { this._autoEdit = false; }
        this.restore();
    },

    onShareAppMessage() {
        return {
            title: i18n.t('shareIndexTitle'),
            desc: i18n.t('shareIndexDesc'),
            path: '/pages/index/index',
        };
    },

    toggleLang() {
        i18n.toggleLang();
        this.setData(i18n.pageData());
        wx.setNavigationBarTitle({ title: i18n.t('navCoaches') });
        i18n.syncTabBar(this, 1);
        this.restore();
    },

    async restore() {
        const hasContent = this.data.viewState === 'ready' || this.data.viewState === 'empty';
        if (!hasContent) this.setData({ viewState: 'checking', t: i18n.dict(), lang: i18n.getLang() });
        // 游客也可浏览教练团队（coaches/bookings 对 anon 开放只读）
        this.load();
    },

    async load() {
        const hasContent = this.data.viewState === 'ready' || this.data.viewState === 'empty';
        if (!hasContent) this.setData({ viewState: 'loading' });
        const signed = await store.isSignedIn();
        // 目录、报名、本人姓名、本人资料一次并发（游客跳过个人请求）
        const [catRes, signupsRes, myName, profileRes] = await Promise.all([
            store.loadCatalog(),
            store.getAllSignups(),
            signed ? store.getMyName() : Promise.resolve({ data: '', error: null }),
            signed ? store.getMyProfile() : Promise.resolve({ data: null, error: null }),
        ]);
        if (catRes.error) {
            console.error('[EasyRow] coaches load failed', JSON.stringify(catRes.error));
            this.setData({ viewState: 'error', errorDetail: store.describeError(catRes.error) });
            return;
        }
        if (signupsRes.error) {
            console.error('[EasyRow] coaches load failed', JSON.stringify(signupsRes.error));
            this.setData({ viewState: 'error', errorDetail: store.describeError(signupsRes.error) });
            return;
        }
        const myMemberId = profileRes && profileRes.data ? (profileRes.data.member_id || '') : '';
        const raw = view.buildCoaches(signupsRes.data, myName, catRes.data);
        // 双排卡片：不分组，bio 截断 + 标签前 3 个，点卡片下探个人主页
        const t = this.data.t;
        const coaches = raw.map(function (c, i) {
            const tags = (c.tags || []).slice(0, 3);
            const moreTags = Math.max(0, (c.tags || []).length - tags.length);
            return Object.assign({}, c, {
                idx: i,
                // 只有 coaches.member_id = 本人 profiles.member_id 才能编辑这张卡
                mine: !!myMemberId && c.memberId === myMemberId,
                cardBio: (c.bio || '').length > 42 ? c.bio.slice(0, 42) + '…' : (c.bio || ''),
                cardTags: tags,
                moreTags: moreTags,
                moreLabel: moreTags > 0 ? i18n.fmt('coachMoreTagsFmt', moreTags) : '',
            });
        });
        const sessionTotal = coaches.reduce(function (n, c) { return n + (c.totalCount || 0); }, 0);
        this.setData({
            viewState: coaches.length > 0 ? 'ready' : 'empty',
            coaches: coaches,
            sessionTotal: sessionTotal,
            myMemberId: myMemberId,
        }, () => {
            if (this._autoEdit) {
                this._autoEdit = false;
                this.openMyCoachEdit();
            }
        });
    },

    // ---------- 全局下探：点击教练卡打开个人主页 ----------
    goProfile(event) {
        const id = event.currentTarget.dataset.pid;
        if (!id) return;
        wx.navigateTo({ url: '/pages/profile/profile?id=' + id });
    },

    // ---------- 教练编辑自己的卡片 ----------
    openMyCoachEdit() {
        const c = (this.data.coaches || []).filter(function (x) { return x.mine; })[0];
        if (!c) {
            wx.showToast({ title: i18n.t('coachEditNotCoach'), icon: 'none' });
            return;
        }
        this.openCoachEdit({ currentTarget: { dataset: { id: c.id } } });
    },

    openCoachEdit(e) {
        const id = e.currentTarget.dataset.id;
        const c = (this.data.coaches || []).filter(function (x) { return x.id === id; })[0];
        // 前端只做展示拦截，服务端 save_my_coach_card 才是权限真相源
        if (!c || !c.mine) return;
        this.setData({
            coachEditOpen: true,
            coachEditId: id,
            coachForm: {
                bio: c.bio || '',
                tagsText: (c.tags || []).join('、'),
                role: c.role || '',
                role_en: c.roleEn || '',
            },
        });
    },

    closeCoachEdit() {
        this.setData({ coachEditOpen: false });
    },

    onCoachEditField(e) {
        const field = e.currentTarget.dataset.field;
        if (!field) return;
        const form = Object.assign({}, this.data.coachForm);
        form[field] = e.detail.value;
        this.setData({ coachForm: form });
    },

    async saveCoachCard() {
        const t = this.data.t;
        wx.showLoading({ title: t.saving });
        const res = await store.saveMyCoachCard(this.data.coachForm);
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
            return;
        }
        this.setData({ coachEditOpen: false });
        await this.load();
        wx.showToast({ title: t.coachEditSaved, icon: 'success' });
    },

    handleRetry() {
        this.load();
    },

    onSignedIn() {
        getApp().resetSession();
        this.restore();
    },

    noop() {},
});
