// 能力画像编辑弹层：6 项 1–5 分 + 左右桨 + 领桨/舵手 + 桨龄 + 备注。
// 「我的」页（自评）与后台会员页（代填/调整）共用；保存由父页面处理。
const ability = require('../../utils/ability');
const i18n = require('../../utils/i18n');

function buildDims(form, t) {
    return ability.DIMS.map(function (d) {
        const v = form[d.key];
        const dots = [];
        for (let n = 1; n <= 5; n += 1) dots.push({ n: n, on: n <= v });
        return { key: d.key, label: t[d.labelKey] || d.key, value: v, dots: dots };
    });
}

Component({
    properties: {
        visible: { type: Boolean, value: false },
        value: { type: Object, value: null },
        title: { type: String, value: '' },
        subtitle: { type: String, value: '' },
        lang: { type: String, value: 'zh' },
    },

    data: {
        t: {},
        form: ability.defaults(),
        dims: [],
        sideOptions: [],
    },

    observers: {
        'visible, value, lang': function (visible, value, lang) {
            const t = i18n.dict(lang);
            if (visible) {
                const form = ability.sanitize(value || ability.defaults());
                this.setData({
                    t: t,
                    form: form,
                    dims: buildDims(form, t),
                    sideOptions: this.sideOptions(t),
                });
            } else {
                this.setData({ t: t, sideOptions: this.sideOptions(t) });
            }
        },
    },

    methods: {
        sideOptions(t) {
            return [
                { v: 'port', label: t.abSidePort },
                { v: 'starboard', label: t.abSideStarboard },
                { v: 'both', label: t.abSideBoth },
            ];
        },

        refresh(form) {
            const t = this.data.t;
            this.setData({ form: form, dims: buildDims(form, t) });
        },

        onDot(e) {
            const key = e.currentTarget.dataset.key;
            const n = Number(e.currentTarget.dataset.n);
            const form = Object.assign({}, this.data.form);
            form[key] = n;
            this.refresh(form);
        },

        pickSide(e) {
            const form = Object.assign({}, this.data.form);
            form.side = e.currentTarget.dataset.v;
            this.setData({ form: form });
        },

        toggleFlag(e) {
            const field = e.currentTarget.dataset.field;
            const form = Object.assign({}, this.data.form);
            form[field] = !form[field];
            this.setData({ form: form });
        },

        onYears(e) {
            const form = Object.assign({}, this.data.form);
            form.years = e.detail.value;
            this.setData({ form: form });
        },

        onNote(e) {
            const form = Object.assign({}, this.data.form);
            form.note = e.detail.value;
            this.setData({ form: form });
        },

        onPhysical(e) {
            const field = e.currentTarget.dataset.field;
            const form = Object.assign({}, this.data.form);
            form[field] = e.detail.value;
            this.setData({ form: form });
        },

        save() {
            this.triggerEvent('save', { data: ability.sanitize(this.data.form) });
        },

        close() {
            this.triggerEvent('close');
        },

        noop() {},
    },
});
