// 个人主页（v4.21.8）：全局点击人名/头像下探到的公开页面。
// 数据源全部为公开只读表（profiles/coaches/members/sessions/bookings/waitlist），
// 游客可直接浏览；只展示姓名/头像/教练头衔/简介/标签/场次参与，不含手机号等私密字段。
const store = require('../../utils/store');
const view = require('../../utils/view');
const i18n = require('../../utils/i18n');

// 简介截断：双排卡片场景简介行高有限，主页展示完整内容，仅在超长时折叠
const BIO_MAX = 300;

Page({
    data: {
        t: {},
        lang: 'zh',
        viewState: 'loading', // loading / ready / notfound / error
        profileId: '',
        errorDetail: '',
        person: null, // getPublicProfile 结果 + 渲染字段
        sessions: [], // 参与/带训场次（最近在上，最多 12 条）
        sessionTotal: 0,
        coachCount: 0, // 带训场次数
        joinCount: 0, // 参与场次数
    },

    onLoad(options) {
        const id = options && options.id ? String(options.id) : '';
        this.setData({ profileId: id, t: i18n.dict(), lang: i18n.getLang() });
        wx.setNavigationBarTitle({ title: i18n.t('profileNav') });
    },

    onShow() {
        if (this.data.profileId) this.load();
    },

    onShareAppMessage() {
        const p = this.data.person || {};
        return {
            title: p.name ? i18n.fmt('profileShareFmt', p.name) : i18n.t('shareIndexTitle'),
            desc: i18n.t('shareIndexDesc'),
            path: '/pages/index/index',
        };
    },

    toggleLang() {
        i18n.toggleLang();
        this.setData(i18n.pageData());
        wx.setNavigationBarTitle({ title: i18n.t('profileNav') });
        this.load();
    },

    handleRetry() {
        this.load();
    },

    async load() {
        const id = this.data.profileId;
        if (!id) {
            this.setData({ viewState: 'notfound' });
            return;
        }
        this.setData({ viewState: 'loading' });
        // 目录（场次/教练/会员）、报名、候补全部公开；一次并发
        const [pRes, catRes, signupsRes, waitRes] = await Promise.all([
            store.getPublicProfile(id),
            store.loadCatalog(),
            store.getAllSignups(),
            store.getAllWaitlist(),
        ]);
        if (pRes.error) {
            const notFound = pRes.error.code === 'NOT_FOUND';
            this.setData({
                viewState: notFound ? 'notfound' : 'error',
                errorDetail: store.describeError(pRes.error),
            });
            return;
        }
        if (catRes.error || signupsRes.error) {
            const fails = [catRes.error, signupsRes.error].filter(function (e) { return !!e; });
            this.setData({ viewState: 'error', errorDetail: fails.map(store.describeError).join(' | ').slice(0, 200) });
            return;
        }
        const catalog = catRes.data;
        const p = pRes.data;
        // 带训场次（教练身份）+ 参与场次（报名），候补不计入
        const coached = [];
        const joined = [];
        // sortSessions 自带拷贝排序，直接传入列表即可（返回日期升序新数组）
        const sessions = view.sortSessions(catalog.sessions || []);
        sessions.forEach(function (s) {
            const isCoach = p.isCoach && (s.coachIds || []).indexOf(p.coachId) >= 0;
            const roster = signupsRes.data[s.id] || [];
            const hit = roster.some(function (b) {
                return (b.memberId && b.memberId === id) || (!b.memberId && b.name && b.name === p.name);
            });
            if (isCoach) coached.push(s);
            if (hit) joined.push(s);
        });
        const toItem = function (s) {
            return {
                id: s.id,
                dateLabel: s.dateLabel,
                weekday: s.weekday,
                weekdayEn: s.weekdayEn,
                weekdayLabel: s.weekdayLabel,
                time: s.time,
                title: s.title,
                titleEn: s.titleEn,
                displayTitle: s.displayTitle || s.title,
                typeBadge: s.typeBadge,
                typeBadgeClass: s.typeBadgeClass,
                status: s.status,
                statusShort: s.statusShort,
                role: 'join',
            };
        };
        // 带训场次标记 coach 徽标；同一场次既带训又参与按带训计
        const coachedIds = {};
        const items = [];
        coached.forEach(function (s) {
            coachedIds[s.id] = true;
            const item = toItem(s);
            item.role = 'coach';
            items.push(item);
        });
        joined.forEach(function (s) {
            if (coachedIds[s.id]) return;
            items.push(toItem(s));
        });
        // 最近的在上：decorate 后的 sessions 已按日期升序，倒序取前 12 条
        items.reverse();
        const display = items.slice(0, 12).map(function (item) {
            return Object.assign({}, item, {
                displayDate: item.dateLabel + ' ' + (this.data.lang === 'en' ? (item.weekdayEn || item.weekday) : item.weekday),
            });
        }, this);
        const tone = p.coachTone || view.toneOf(p.name || '?');
        const initials = p.coachInitials || view.initialsOf(p.name || '?');
        const tags = (p.tags || []).slice(0, 8);
        this.setData({
            viewState: 'ready',
            person: {
                name: p.name || '?',
                memberId: p.memberId,
                avatar: p.avatar || '',
                bio: String(p.bio || '').slice(0, BIO_MAX),
                tags: tags,
                isCoach: p.isCoach,
                coachRole: this.data.lang === 'en' ? (p.coachRoleEn || p.coachRole) : p.coachRole,
                initials: initials,
                tone: tone,
            },
            sessions: display,
            sessionTotal: items.length,
            coachCount: coached.length,
            joinCount: joined.length,
        });
    },

    goSession(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) return;
        wx.navigateTo({ url: '/pages/session/session?id=' + id });
    },

    noop() {},
});
