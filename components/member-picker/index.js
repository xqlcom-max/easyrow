// 会员选择器：底部弹层，预置现有会员名单，支持搜索与临时输入未在名单中的姓名
const view = require('../../utils/view');
const i18n = require('../../utils/i18n');

Component({
    properties: {
        visible: {
            type: Boolean,
            value: false,
        },
        title: {
            type: String,
            value: '',
        },
        hint: {
            type: String,
            value: '',
        },
        selected: {
            type: String,
            value: '',
        },
        members: {
            type: Array,
            value: [],
        },
        lang: {
            type: String,
            value: 'zh',
        },
        // 是否允许输入名册外的临时姓名；微信认证绑定只允许从官方名册选择。
        allowCustom: {
            type: Boolean,
            value: true,
        },
        // 是否展示底部「不在名单里？注册新用户」入口（我的页认证时开启）。
        registerable: {
            type: Boolean,
            value: false,
        },
        // 输入姓名查询模式（默认开）：不直接铺开整份名册，输入关键词后才列出匹配会员；
        // 查询结果为空且 registerable 时，才在底部给出「注册新用户」。
        searchFirst: {
            type: Boolean,
            value: true,
        },
    },

    data: {
        t: {},
        keyword: '',
        list: [],
        customName: '',
        showStart: true,
        noMatch: false,
    },

    observers: {
        visible: function (next) {
            if (next) {
                this.setData({ keyword: '', customName: '' });
                this.refresh();
            }
        },
        lang: function (next) {
            this.setData({ t: i18n.dict(next) });
        },
        // 会员名册是异步加载的：名单到位后要刷新列表，否则首次打开可能为空。
        members: function () {
            this.refresh();
        },
        allowCustom: function () {
            this.refresh();
        },
    },

    lifetimes: {
        attached() {
            this.setData({ t: i18n.dict(this.data.lang) });
            this.refresh();
        },
    },

    methods: {
        refresh() {
            const kw = (this.data.keyword || '').trim();
            const searchFirst = this.data.searchFirst !== false;
            // 查询模式：未输入关键词时不铺开名册，只显示查询引导。
            const matched = (searchFirst && kw === '')
                ? []
                : view.searchMembers(kw, this.data.members || []).map(function (m) {
                    return { id: m.id, name: m.name, initial: view.initialsOf(m.name), tone: view.toneOf(m.name) };
                });
            let customName = '';
            if (this.data.allowCustom && kw !== '') {
                const exact = matched.some(function (m) {
                    return m.name.toLowerCase() === kw.toLowerCase();
                });
                if (!exact) {
                    customName = kw;
                }
            }
            const showStart = searchFirst && kw === '';
            const noMatch = searchFirst && kw !== '' && matched.length === 0 && !customName;
            this.setData({ list: matched, customName: customName, showStart: showStart, noMatch: noMatch });
        },

        handleInput(event) {
            this.setData({ keyword: event.detail.value || '' });
            this.refresh();
        },

        handleSelect(event) {
            const ds = event.currentTarget.dataset;
            const name = ds.name;
            if (!name) {
                return;
            }
            this.triggerEvent('select', { name: name, id: ds.id || null });
        },

        // 名单里查不到本人：把刚才输入的姓名带给父页面，直接填进「注册新用户」表单。
        handleRegister() {
            this.triggerEvent('register', { name: (this.data.keyword || '').trim() });
        },

        handleClose() {
            this.triggerEvent('close');
        },

        noop() {},
    },
});
