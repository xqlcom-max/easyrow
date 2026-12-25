const store = require('../../utils/store');
const view = require('../../utils/view');
const i18n = require('../../utils/i18n');

Page({
    data: {
        t: {},
        lang: 'zh',
        viewState: 'checking', // checking / signed-out / loading / ready / empty / error
        todayLabel: '',
        myName: '',
        stats: { openCount: 0, seatsLeft: 0, myCount: 0, waitCount: 0 },
        sessions: [],
        visibleSessions: [],
        filter: 'all', // all / water / land
        filters: [],
        past: [],
        pastOpen: false, // 往期场次默认折叠
        errorMsg: '',
        errorDetail: '',
        demand: [],
    },

    onShow() {
        i18n.syncTabBar(this, 0);
        wx.setNavigationBarTitle({ title: i18n.t('navIndex') });
        this.restore();
    },

    onPullDownRefresh() {
        const that = this;
        this.restore().then(function () { wx.stopPullDownRefresh(); });
    },

    toggleLang() {
        i18n.toggleLang();
        this.setData(i18n.pageData());
        wx.setNavigationBarTitle({ title: i18n.t('navIndex') });
        i18n.syncTabBar(this, 0);
        this.restore();
    },

    async restore() {
        // 已有内容时静默刷新，不再把整页清成转圈；首次进入才显示检查/加载态
        const hasContent = this.data.viewState === 'ready' || this.data.viewState === 'empty';
        if (!hasContent) this.setData({ viewState: 'checking', t: i18n.dict(), lang: i18n.getLang() });
        const signed = await store.isSignedIn();
        if (!signed) {
            this.setData({ viewState: 'signed-out', myName: '', sessions: [], past: [], demand: [] });
            return;
        }
        this.load();
    },

    async load() {
        const hasContent = this.data.viewState === 'ready' || this.data.viewState === 'empty';
        if (!hasContent) this.setData({ viewState: 'loading' });
        // 会话、本人资料均有缓存：此处只并发发起真正需要的业务请求（原实现串行等待 getMyName）
        const [catRes, signupsRes, waitRes, myWaitRes, myName] = await Promise.all([
            store.loadCatalog(),
            store.getAllSignups(),
            store.getAllWaitlist(),
            store.getMyWaitIds(),
            store.getMyName(),
        ]);
        if (catRes.error || signupsRes.error || waitRes.error) {
            const fails = [catRes.error, signupsRes.error, waitRes.error].filter(function (e) { return !!e; });
            console.error('[EasyRow] index load failed', JSON.stringify(fails));
            this.setData({
                viewState: 'error',
                errorMsg: i18n.t('readError'),
                errorDetail: fails.map(store.describeError).join(' | ').slice(0, 200),
            });
            return;
        }
        const catalog = catRes.data;
        catalog.waitlist = waitRes.data || {};
        catalog.myWaitIds = myWaitRes.data || [];
        const all = view.buildAll(signupsRes.data, myName, catalog);
        const mine = view.buildMine(signupsRes.data, myName, catalog);

        let openCount = 0;
        let seatsLeft = 0;
        let waitCount = 0;
        const demand = [];
        all.main.forEach(function (s) {
            if (s.status === 'open') {
                openCount += 1;
                // 力量训练不限人数，不把有限剩余名额计入统计，避免误导。
                if (!s.unlimited) seatsLeft += s.remaining;
            }
            if (s.waitCount > 0) waitCount += s.waitCount;
            if (s.suggestAdd) demand.push({
                id: s.id,
                label: s.dateLabel + ' ' + s.displayTitle,
                count: s.waitCount,
                waitLabel: i18n.fmt('waitingFmt', s.waitCount),
            });
        });

        all.main.forEach(function (s) {
            s.remainingLabel = s.unlimited ? i18n.t('unlimitedSeats') : i18n.fmt('seatsLeftFmt', s.remaining);
            s.waitLabel = i18n.fmt('waitingFmt', s.waitCount);
        });
        const t = i18n.dict();
        const pastFoldLabel = i18n.fmt('pastFoldFmt', all.past.length);
        const total = all.main.length;
        let water = 0;
        all.main.forEach(function (s) { if (s.isWater) water += 1; });
        const filters = [
            { key: 'all', label: t.filterAll + ' ' + total },
            { key: 'water', label: t.filterWater + ' ' + water },
            { key: 'land', label: t.filterLand + ' ' + (total - water) },
        ];
        let filter = this.data.filter || 'all';
        if (filters.every(function (f) { return f.key !== filter; })) filter = 'all';
        const visible = filter === 'all' ? all.main : all.main.filter(function (s) {
            return filter === 'water' ? s.isWater : !s.isWater;
        });
        this.setData({
            viewState: (all.main.length > 0 || all.past.length > 0) ? 'ready' : 'empty',
            todayLabel: all.today.slice(5).replace('-', '/'),
            myName: myName,
            stats: { openCount: openCount, seatsLeft: seatsLeft, myCount: mine.totalCount, waitCount: waitCount },
            sessions: all.main,
            visibleSessions: visible,
            filters: filters,
            filter: filter,
            past: all.past,
            pastFoldLabel: pastFoldLabel,
            demand: demand,
            catalog: catalog,
            errorDetail: '',
        });
    },

    switchFilter(e) {
        const key = e.currentTarget.dataset.key;
        if (!key) return;
        const list = this.data.sessions || [];
        const visible = key === 'all' ? list : list.filter(function (s) {
            return key === 'water' ? s.isWater : !s.isWater;
        });
        this.setData({ filter: key, visibleSessions: visible });
    },

    // 往期场次折叠 / 展开
    togglePast() {
        this.setData({ pastOpen: !this.data.pastOpen });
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

    goMine() {
        wx.switchTab({ url: '/pages/mine/mine' });
    },

    goAdmin() {
        wx.navigateTo({ url: '/pages/admin/admin' });
    },
});
