const store = require('../../utils/store');
const view = require('../../utils/view');
const i18n = require('../../utils/i18n');

Page({
    data: {
        t: {},
        lang: 'zh',
        viewState: 'checking', // checking / loading / ready / empty / error
        guest: false, // 游客态：未登录也可浏览，报名等操作前引导登录
        loginOpen: false, // 登录弹层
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

    onShareAppMessage() {
        return {
            title: i18n.t('shareIndexTitle'),
            desc: i18n.t('shareIndexDesc'),
            path: '/pages/index/index',
        };
    },

    onShareTimeline() {
        return { title: i18n.t('shareIndexTitle'), query: '' };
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
        // 游客也可浏览（审核要求：先体验功能服务，再自行选择授权登录）。
        // 场次/教练/会员/报名/候补表对 anon 开放只读，未登录直接加载目录，登录后走同一视图。
        this.load();
    },

    async load() {
        const hasContent = this.data.viewState === 'ready' || this.data.viewState === 'empty';
        if (!hasContent) this.setData({ viewState: 'loading' });
        const signed = await store.isSignedIn();
        // 会话、本人资料均有缓存：此处只并发发起真正需要的业务请求（原实现串行等待 getMyName）
        const [catRes, signupsRes, waitRes, myWaitRes, myName] = await Promise.all([
            store.loadCatalog(),
            store.getAllSignups(),
            store.getAllWaitlist(),
            signed ? store.getMyWaitIds() : Promise.resolve({ data: [], error: null }),
            signed ? store.getMyName() : Promise.resolve({ data: '', error: null }),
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
            guest: !signed,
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

    // 游客点「立即登录」：打开登录弹层（login-panel 移入 mask，按需出现）
    openLogin() {
        this.setData({ loginOpen: true });
    },

    closeLogin() {
        this.setData({ loginOpen: false });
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
        this.setData({ loginOpen: false });
        this.restore();
    },

    goSession(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) return;
        wx.navigateTo({ url: '/pages/session/session?id=' + id });
    },

    // 全局下探：点击报名头像打开公开个人主页（catchtap 不触发场次跳转）
    goProfile(event) {
        const id = event.currentTarget.dataset.pid;
        if (!id) return;
        wx.navigateTo({ url: '/pages/profile/profile?id=' + id });
    },

    goMine() {
        wx.switchTab({ url: '/pages/mine/mine' });
    },

    // 弹层内容区点击不冒泡关闭
    noopLogin() {},

    goAdmin() {
        wx.navigateTo({ url: '/pages/admin/admin' });
    },
});
