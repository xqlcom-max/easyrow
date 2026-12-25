const store = require('../../utils/store');
const view = require('../../utils/view');
const i18n = require('../../utils/i18n');

Page({
    data: {
        t: {},
        lang: 'zh',
        viewState: 'checking', // checking / signed-out / loading / ready / empty / error
        coaches: [],
        errorDetail: '',
    },

    onShow() {
        i18n.syncTabBar(this, 1);
        wx.setNavigationBarTitle({ title: i18n.t('navCoaches') });
        this.restore();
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
        const signed = await store.isSignedIn();
        if (!signed) {
            this.setData({ viewState: 'signed-out' });
            return;
        }
        this.load();
    },

    async load() {
        const hasContent = this.data.viewState === 'ready' || this.data.viewState === 'empty';
        if (!hasContent) this.setData({ viewState: 'loading' });
        // 目录、报名、本人姓名一次并发（原实现三次串行等待）
        const [catRes, signupsRes, myName] = await Promise.all([
            store.loadCatalog(),
            store.getAllSignups(),
            store.getMyName(),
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
        const raw = view.buildCoaches(signupsRes.data, myName, catRes.data);
        const prev = this._openMap || {};
        const prevRest = this._restOpenMap || {};
        const coaches = raw.map(function (c) {
            // 带训场次块默认展开；用户折叠过的教练保持收起。
            const open = prev[c.id] === undefined ? true : prev[c.id];
            // 其余场次默认折叠；用户展开过的教练保持展开。
            const restOpen = prevRest[c.id] === undefined ? false : prevRest[c.id];
            return Object.assign({}, c, { open: open, restOpen: restOpen });
        });
        this._openMap = prev;
        this._restOpenMap = prevRest;
        this.setData({
            viewState: coaches.length > 0 ? 'ready' : 'empty',
            coaches: coaches,
        });
    },

    toggleSessions(event) {
        const idx = Number(event.currentTarget.dataset.idx);
        const list = this.data.coaches || [];
        const item = list[idx];
        if (!item) return;
        const next = !item.open;
        this._openMap = this._openMap || {};
        this._openMap[item.id] = next;
        this.setData({ ['coaches[' + idx + '].open']: next });
    },

    // 其余场次折叠 / 展开（每个教练独立记忆）
    toggleRest(event) {
        const idx = Number(event.currentTarget.dataset.idx);
        const list = this.data.coaches || [];
        const item = list[idx];
        if (!item) return;
        const next = !item.restOpen;
        this._restOpenMap = this._restOpenMap || {};
        this._restOpenMap[item.id] = next;
        this.setData({ ['coaches[' + idx + '].restOpen']: next });
    },

    handleRetry() {
        this.load();
    },

    onSignedIn() {
        getApp().resetSession();
        this.restore();
    },

    goSession(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) return;
        wx.navigateTo({ url: '/pages/session/session?id=' + id });
    },
});
