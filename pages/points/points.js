// 积分页：余额、明细、商城兑换、兑换记录、规则
const store = require('../../utils/store');
const admin = require('../../utils/admin');
const qrcode = require('../../utils/qrcode');
const rowing = require('../../utils/rowing');
const i18n = require('../../utils/i18n');

// tab 索引：训练 0 / 教练 1 / 划船 2 / 积分 3 / 我的 4（与 custom-tab-bar LIST 顺序一致）
const TAB_INDEX = 3;

// reason → 文案键 + 收/支方向
const REASON_KEYS = {
    checkin_water: { key: 'ptsEarnWater', earn: true },
    checkin_land: { key: 'ptsEarnLand', earn: true },
    checkin_carry: { key: 'ptsEarnCarryFmt', earn: true, fmt: true },
    pm5_workout: { key: 'ptsEarnPm5', earn: true },
    adjust: { key: 'ptsEarnAdjust', earn: null },
    redeem: { key: 'ptsEarnRedeem', earn: false },
    refund: { key: 'ptsEarnRefund', earn: true },
    revoke: { key: 'ptsEarnRevoked', earn: false },
};

Page({
    data: {
        t: {},
        lang: 'zh',
        viewState: 'checking', // checking / loading / ready / error
        guest: false, // 游客态：可逛商城与规则，兑换前引导登录
        loginOpen: false, // 登录弹层
        canVerify: false, // 商城管理员 / 超管：积分页扫码核销入口
        verifyOpen: false, // 核销弹层（扫码为主，手输兜底）
        verifyCode: '',
        verifyResult: null,
        qrOpen: false, // 兑换码二维码展示弹层（供管理员扫码）
        qrCode: '',
        qrPayload: '',
        qrError: '',
        errorDetail: '',
        balance: 0,
        balanceText: '0',
        rules: [],
        ledger: [],
        shop: [],
        redemptions: [],
        tab: 'ledger', // ledger / shop / history
    },

    onShow() {
        i18n.syncTabBar(this, TAB_INDEX);
        wx.setNavigationBarTitle({ title: i18n.t('navPts') });
        this.restore();
    },

    onPullDownRefresh() {
        this.restore().then(function () { wx.stopPullDownRefresh(); });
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
        wx.setNavigationBarTitle({ title: i18n.t('navPts') });
        i18n.syncTabBar(this, TAB_INDEX);
        this.restore();
    },

    async restore() {
        const hasContent = this.data.viewState === 'ready';
        if (!hasContent) this.setData({ viewState: 'checking', t: i18n.dict(), lang: i18n.getLang() });
        const signed = await store.isSignedIn();
        // 游客也可逛商城与规则（shop_items 对 anon 开放只读）；明细/兑换记录需登录，兑换时引导。
        if (!signed) {
            const shopRes = await store.getShopItems();
            if (shopRes.error) {
                this.setData({ viewState: 'error', errorDetail: store.describeError(shopRes.error), guest: true, canVerify: false });
                return;
            }
            this.render(null, shopRes.data, []);
            this.setData({ guest: true, canVerify: false, tab: 'shop' });
            return;
        }
        const shopAdmin = await admin.isShopAdmin();
        this.setData({ guest: false, canVerify: !!shopAdmin });
        this.load();
    },

    async load() {
        const hasContent = this.data.viewState === 'ready';
        if (!hasContent) this.setData({ viewState: 'loading' });
        const [ptsRes, shopRes, redRes] = await Promise.all([
            store.getMyPoints(50),
            store.getShopItems(),
            store.getMyRedemptions(),
        ]);
        if (ptsRes.error || shopRes.error || redRes.error) {
            const fails = [ptsRes.error, shopRes.error, redRes.error].filter(function (e) { return !!e; });
            this.setData({
                viewState: 'error',
                errorDetail: fails.map(store.describeError).join(' | ').slice(0, 200),
            });
            return;
        }
        this.render(ptsRes.data, shopRes.data, redRes.data);
    },

    render(points, shop, redemptions) {
        const t = i18n.dict();
        const lang = i18n.getLang();
        const balance = points ? points.balance : 0;

        // 规则卡片（数值与服务端一致）
        const rules = [
            i18n.fmt('ptsRuleWaterFmt', 10),
            i18n.fmt('ptsRuleLandFmt', 5),
            i18n.fmt('ptsRuleCarryFmt', 1.5),
            i18n.fmt('ptsRulePm5Fmt', 8),
        ];

        // 明细：reason → 本地化文案
        const ledger = (points ? points.ledger : []).map(function (r) {
            const def = REASON_KEYS[r.reason] || { key: 'ptsEarnAdjust', earn: r.delta > 0 };
            let label = t[def.key] || r.reason;
            if (def.fmt) {
                const mult = r.meta && r.meta.mult ? Number(r.meta.mult) : 1.5;
                label = i18n.fmt(def.key, mult);
            }
            const d = new Date(r.createdAt);
            const p = function (n) { return n < 10 ? '0' + n : '' + n; };
            return {
                id: r.id,
                label: label,
                deltaText: (r.delta > 0 ? '+' : '') + r.delta,
                earn: r.delta > 0,
                dateText: (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()),
            };
        });

        // 商品
        const shopView = (shop || []).map(function (item) {
            const title = lang === 'en' ? (item.titleEn || item.title) : item.title;
            const desc = lang === 'en' ? (item.descEn || item.desc) : item.desc;
            let stockText = '';
            if (item.soldOut) stockText = t.ptsShopSoldOut;
            else if (item.stock > 0) stockText = i18n.fmt('ptsShopStockFmt', item.stock);
            else stockText = t.ptsShopUnlimited;
            return {
                id: item.id,
                title: title,
                desc: desc,
                image: item.image || '',
                cost: item.cost,
                costText: i18n.fmt('ptsShopCostFmt', item.cost),
                stockText: stockText,
                soldOut: item.soldOut,
                affordable: balance >= item.cost && !item.soldOut,
            };
        });

        // 兑换记录
        const redView = (redemptions || []).map(function (r) {
            const d = new Date(r.createdAt);
            const p = function (n) { return n < 10 ? '0' + n : '' + n; };
            return {
                id: r.id,
                itemTitle: r.itemTitle,
                codeText: i18n.fmt('ptsCodeFmt', r.code),
                code: r.code,
                dateText: (d.getMonth() + 1) + '/' + d.getDate(),
                done: !!r.redeemedAt,
                statusText: r.redeemedAt ? t.ptsRedeemed : t.ptsPending,
            };
        });

        this.setData({
            viewState: 'ready',
            balance: balance,
            balanceText: i18n.fmt('ptsBalanceFmt', balance),
            rules: rules,
            ledger: ledger,
            shop: shopView,
            redemptions: redView,
        });
    },

    switchTab(e) {
        const tab = e.currentTarget.dataset.tab;
        if (tab && tab !== this.data.tab) this.setData({ tab: tab });
    },

    // 游客点「立即兑换」：先弹登录弹层，登录后自动恢复页面
    openLogin() {
        this.setData({ loginOpen: true });
    },

    closeLogin() {
        this.setData({ loginOpen: false });
    },

    noopLogin() {},

    onSignedIn() {
        getApp().resetSession();
        this.setData({ loginOpen: false });
        this.restore();
    },

    async redeem(e) {
        const id = e.currentTarget.dataset.id;
        const item = this.data.shop.filter(function (s) { return s.id === id; })[0];
        if (!item || item.soldOut) return;
        // 游客先登录再兑换（审核要求：体验浏览后再自行选择授权登录）
        if (this.data.guest) {
            this.setData({ loginOpen: true });
            return;
        }
        if (!item.affordable) {
            wx.showToast({ icon: 'none', title: i18n.t('ptsNoEnough'), duration: 2200 });
            return;
        }
        const that = this;
        wx.showModal({
            title: i18n.t('ptsRedeemBtn'),
            content: i18n.fmt('ptsRedeemConfirmFmt', item.cost, item.title),
            confirmColor: '#660874',
            success(res) {
                if (!res.confirm) return;
                that.doRedeem(id);
            },
        });
    },

    async doRedeem(id) {
        wx.showLoading({ title: '' });
        const res = await store.redeemShopItem(id);
        wx.hideLoading();
        if (res.error) {
            const msg = i18n.errMsg(res.error) || i18n.t('ptsRedeemFail');
            wx.showToast({ icon: 'none', title: msg, duration: 2500 });
            return;
        }
        wx.showToast({ icon: 'success', title: i18n.t('ptsRedeemOk') });
        this.load();
    },

    copyCode(e) {
        const code = e.currentTarget.dataset.code || '';
        if (!code) return;
        wx.setClipboardData({
            data: code,
            success() { wx.showToast({ icon: 'none', title: i18n.t('ptsCopied'), duration: 1800 }); },
        });
    },

    // ---------- 核销：管理员在「我的积分」页扫码核销 ----------
    // 二维码内容约定：ROWREDEEM:<码>；同时兼容直接扫纯兑换码
    parseRedeemCode(raw) {
        const s = String(raw || '').trim();
        const m = /^ROWREDEEM[:：]\s*([A-Za-z0-9]{6,16})$/i.exec(s);
        if (m) return m[1].toUpperCase();
        if (/^[A-Za-z0-9]{6,16}$/.test(s)) return s.toUpperCase();
        return '';
    },

    openVerify() {
        this.setData({ verifyOpen: true, verifyCode: '', verifyResult: null });
    },

    closeVerify() {
        this.setData({ verifyOpen: false });
    },

    onVerifyInput(e) {
        this.setData({ verifyCode: e.detail.value });
    },

    // 扫码核销：管理员扫学员出示的兑换码二维码
    scanVerify() {
        const that = this;
        if (!this.data.canVerify) {
            wx.showToast({ icon: 'none', title: i18n.t('ptsVerifyFailPerm') });
            return;
        }
        wx.scanCode({
            onlyFromCamera: false,
            scanType: ['qrCode'],
            success(res) {
                const code = that.parseRedeemCode(res && res.result);
                if (!code) {
                    wx.showToast({ icon: 'none', title: i18n.t('ptsVerifyBadQr'), duration: 2200 });
                    return;
                }
                that.doVerify(code, true);
            },
            fail(err) {
                const msg = String((err && err.errMsg) || '');
                if (msg.toLowerCase().indexOf('cancel') >= 0) return;
                wx.showToast({ icon: 'none', title: i18n.t('ptsVerifyScanFail'), duration: 2200 });
            },
        });
    },

    submitVerify() {
        const code = this.parseRedeemCode(this.data.verifyCode);
        if (!code) {
            wx.showToast({ icon: 'none', title: i18n.t('shopVerifyEmpty') });
            return;
        }
        this.doVerify(code, false);
    },

    async doVerify(code, fromScan) {
        if (!this.data.canVerify) {
            wx.showToast({ icon: 'none', title: i18n.t('ptsVerifyFailPerm') });
            return;
        }
        const t = this.data.t;
        wx.showLoading({ title: t.ptsVerifyChecking });
        const res = await admin.shop.verifyCode(code);
        wx.hideLoading();
        let result;
        if (res.error) {
            const msg = res.error.code === 'CODE_NOT_FOUND' ? t.ptsVerifyFailNotFound
                : (res.error.code === 'FORBIDDEN' ? t.ptsVerifyFailPerm : i18n.errMsg(res.error));
            result = { ok: false, text: msg };
        } else {
            // 服务端语义：status=verified 新核销；status=already 重复核销（提示但不算失败）
            const data = (res.data && typeof res.data === 'object') ? res.data : {};
            const already = data.status === 'already';
            result = {
                ok: !already,
                text: already
                    ? t.shopVerifyAlready + '（' + (data.display_name || data.member_name || '') + '）'
                    : i18n.fmt('shopVerifyOkFmt', data.item_title || data.itemTitle || '', data.display_name || data.member_name || ''),
            };
        }
        // 扫码后自动展开结果卡，让管理员立即看到核销结果
        this.setData({ verifyResult: result, verifyCode: '', verifyOpen: !!fromScan || this.data.verifyOpen });
        this.load();
    },

    // ---------- 兑换码二维码展示（学员出示给管理员扫） ----------
    showCodeQr(e) {
        const code = e.currentTarget.dataset.code || '';
        if (!code) return;
        const payload = 'ROWREDEEM:' + code;
        this.setData({ qrOpen: true, qrCode: code, qrPayload: payload, qrError: '' }, () => {
            this.drawRedeemQr(payload);
        });
    },

    closeCodeQr() {
        this.setData({ qrOpen: false });
    },

    noopQr() {},

    drawRedeemQr(payload) {
        const text = payload || this.data.qrPayload || '';
        if (!text) return;
        let qr;
        try {
            qr = qrcode.encode(text);
        } catch (e) {
            this.setData({ qrError: i18n.t('qrFail') });
            return;
        }
        const that = this;
        const query = wx.createSelectorQuery().in(this);
        query.select('#redeemQr').fields({ node: true, size: true }).exec(function (res) {
            const info = res && res[0];
            if (!info || !info.node) return;
            const canvas = info.node;
            const ctx = canvas.getContext('2d');
            let dpr = 2;
            try {
                dpr = (wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : wx.getSystemInfoSync().pixelRatio) || 2;
            } catch (e) { dpr = 2; }
            const w = info.width || 400;
            const h = info.height || 400;
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
            ctx.scale(dpr, dpr);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
            const n = qr.size;
            const quiet = 4;
            const total = n + quiet * 2;
            const side = Math.min(w, h);
            const cell = Math.max(1, Math.floor(side / total));
            const usedSize = cell * total;
            const ox = Math.floor((w - usedSize) / 2) + cell * quiet;
            const oy = Math.floor((h - usedSize) / 2) + cell * quiet;
            ctx.fillStyle = '#3a0750';
            for (let r = 0; r < n; r += 1) {
                for (let c = 0; c < n; c += 1) {
                    if (qr.modules[r][c]) ctx.fillRect(ox + c * cell, oy + r * cell, cell, cell);
                }
            }
            that._qrDrawn = text;
        });
    },
});
