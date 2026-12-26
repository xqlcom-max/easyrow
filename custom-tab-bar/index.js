const i18n = require('../utils/i18n');

const LIST = [
    { pagePath: '/pages/index/index', iconPath: '/assets/tab/camp.png', selectedIconPath: '/assets/tab/camp-active.png', key: 'tabTrain' },
    { pagePath: '/pages/coaches/coaches', iconPath: '/assets/tab/coach.png', selectedIconPath: '/assets/tab/coach-active.png', key: 'tabCoach' },
    { pagePath: '/pages/pm5/pm5', iconPath: '/assets/tab/pm5.png', selectedIconPath: '/assets/tab/pm5-active.png', key: 'tabPm5' },
    { pagePath: '/pages/points/points', iconPath: '/assets/tab/pts.png', selectedIconPath: '/assets/tab/pts-active.png', key: 'tabPts' },
    { pagePath: '/pages/mine/mine', iconPath: '/assets/tab/me.png', selectedIconPath: '/assets/tab/me-active.png', key: 'tabMe' },
];

// 文字标签在 JS 层按当前语种预先算好（不依赖 WXML 动态取键），保证四个标签都能显示
function buildList(lang) {
    const d = i18n.dict(lang);
    return LIST.map(function (item) {
        const label = d && d[item.key] ? d[item.key] : '';
        return {
            pagePath: item.pagePath,
            iconPath: item.iconPath,
            selectedIconPath: item.selectedIconPath,
            key: item.key,
            label: label,
        };
    });
}

Component({
    data: {
        selected: 0,
        list: buildList(),
    },

    lifetimes: {
        attached() {
            this._apply(i18n.getLang(), null);
        },
    },

    // 每次标签页显示时刷新文字标签（切换语言或从后台回来都能同步）
    pageLifetimes: {
        show() {
            this._apply(i18n.getLang(), null);
        },
    },

    methods: {
        _apply(lang, selected) {
            const patch = { list: buildList(lang) };
            if (typeof selected === 'number') patch.selected = selected;
            this.setData(patch);
        },
        sync(lang, selected) {
            this._apply(lang, selected);
        },
        switchTab(e) {
            const data = e.currentTarget.dataset;
            const index = Number(data.index);
            if (!isNaN(index)) this.setData({ selected: index });
            wx.switchTab({ url: data.path });
        },
    },
});
