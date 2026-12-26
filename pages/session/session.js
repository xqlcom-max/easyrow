const store = require('../../utils/store');
const view = require('../../utils/view');
const i18n = require('../../utils/i18n');
const lineupUtil = require('../../utils/lineup');
const admin = require('../../utils/admin');
const checkin = require('../../utils/checkin');
const qrcode = require('../../utils/qrcode');

Page({
    data: {
        t: {},
        lang: 'zh',
        viewState: 'checking', // checking / loading / ready / error / notfound
        guest: false, // 游客态：可浏览详情与名单，操作前引导登录
        loginOpen: false, // 登录弹层
        sessionId: '',
        s: null,
        errorDetail: '',
        myName: '',
        myMemberId: '',
        bound: false,
        catalog: null,
        isAdmin: false,
        canCheckin: false, // 超级管理员 / 认证教练：可生成签到核销二维码（水训与陆训均可）
        seatSheet: { open: false, title: '', options: [] },
        // 训练签到核销：认证教练二维码弹层
        qrOpen: false,
        qrLoading: false,
        qrPayload: '',
        qrExpireText: '',
        qrError: '',
    },

    onLoad(options) {
        const id = options && options.id ? String(options.id) : '';
        this.setData({ sessionId: id });
    },

    onShow() {
        this.restore();
        wx.setNavigationBarTitle({ title: i18n.t('navSession') });
    },

    // 分享到微信群：带场次 id，好友点开直达本场次详情
    onShareAppMessage() {
        const s = this.data.s || {};
        const title = s && s.displayTitle
            ? i18n.fmt('shareSessionTitleFmt', s.dateLabel + ' ' + s.displayTitle)
            : i18n.t('shareIndexTitle');
        return {
            title: title,
            desc: i18n.t('shareSessionDesc'),
            path: '/pages/session/session?id=' + encodeURIComponent(this.data.sessionId || ''),
        };
    },

    onHide() {
        if (this.data.qrOpen) this.setData({ qrOpen: false });
    },

    toggleLang() {
        i18n.toggleLang();
        this.setData(i18n.pageData());
        wx.setNavigationBarTitle({ title: i18n.t('navSession') });
        this.restore();
    },

    async restore() {
        // 已有内容时静默刷新，避免每次进入场次页都整页转圈
        const hasContent = this.data.viewState === 'ready' || this.data.viewState === 'notfound';
        if (!hasContent) this.setData({ viewState: 'checking', t: i18n.dict(), lang: i18n.getLang() });
        // 游客也可浏览场次详情（anon 只读）；报名/候补/签到等操作时再引导登录
        this.load();
    },

    async load() {
        const hasContent = this.data.viewState === 'ready' || this.data.viewState === 'notfound';
        if (!hasContent) this.setData({ viewState: 'loading' });
        const signed = await store.isSignedIn();
        // 身份、管理员判定与业务数据一起并发（游客跳过登录态相关请求）
        const [catRes, signupsRes, waitRes, myWaitRes, abRes, identityRes, isAdmin, isCoachAdmin] = await Promise.all([
            store.loadCatalog(),
            store.getAllSignups(),
            store.getAllWaitlist(),
            signed ? store.getMyWaitIds() : Promise.resolve({ data: [], error: null }),
            signed ? store.loadAbilities() : Promise.resolve({ data: {}, error: null }),
            signed ? store.getMyIdentity() : Promise.resolve({ data: { signedIn: false, bound: false, uid: '', name: '', memberId: '', profile: null }, error: null }),
            signed ? store.isAdmin() : Promise.resolve(false),
            signed ? store.isCoachAdmin() : Promise.resolve(false),
        ]);
        if (catRes.error || signupsRes.error || waitRes.error) {
            const fails = [catRes.error, signupsRes.error, waitRes.error].filter(function (e) { return !!e; });
            console.error('[EasyRow] session load failed', JSON.stringify(fails));
            this.setData({ viewState: 'error', errorDetail: fails.map(store.describeError).join(' | ').slice(0, 200) });
            return;
        }
        const identity = identityRes.data || { bound: false, name: '', memberId: '' };
        const myName = identity.bound ? identity.name : '';
        const myMemberId = identity.memberId || '';
        const abilities = (abRes && !abRes.error && abRes.data) ? abRes.data : {};
        this._abilities = abilities;
        const catalog = catRes.data;
        catalog.waitlist = waitRes.data || {};
        catalog.myWaitIds = myWaitRes.data || [];
        const s = view.getOne(this.data.sessionId, signupsRes.data, myName, catalog);
        if (!s) {
            this.setData({ viewState: 'notfound', s: null });
            return;
        }
        s.remainingLabel = s.unlimited ? i18n.t('unlimitedSeats') : i18n.fmt('seatsRemainFmt', s.remaining);
        s.capacityLabel = s.unlimited ? i18n.t('unlimitedSeats') : String(s.capacity);
        s.peopleLabel = i18n.fmt('peopleFmt', s.used);
        s.carriedLabel = i18n.fmt('carriedFmt', s.carried);
        s.waitingPeopleLabel = i18n.fmt('waitingPeopleFmt', s.waitCount);
        s.checkedInLabel = i18n.fmt('wcCountFmt', s.checkedInCount, s.roster.length);
        const booked = ((signupsRes.data && signupsRes.data[this.data.sessionId]) || []).map(function (b) {
            return {
                bookingId: b.id,
                memberId: b.memberId || '',
                name: b.name,
                boatNo: b.boatNo || 0,
                seatPos: b.seatPos || '',
            };
        });
        s.bookedList = booked;
        if (s.isWater) {
            s.lineup = lineupUtil.buildView({
                session: { type: 'water', boats: s.boats, boatType: s.boatType, boatCount: s.boatCount },
                booked: booked,
                abilities: abilities,
                t: this.data.t,
                lang: this.data.lang,
                myName: myName,
            });
            s.lineupSummary = i18n.fmt('lineupDoneFmt', s.lineup.assignedCount, s.lineup.unassignedCount);
            const coachSet = view.coachNameSet(catalog);
            (s.lineup.boats || []).forEach(function (boat) {
                (boat.seats || []).forEach(function (seat) {
                    if (seat.member) seat.member.isCoach = view.isCoachName(seat.member.name, coachSet);
                });
            });
            (s.lineup.unassigned || []).forEach(function (m) {
                m.isCoach = view.isCoachName(m.name, coachSet);
            });
        }
        this.setData({
            viewState: 'ready', s: s, myName: myName, myMemberId: myMemberId, bound: !!identity.bound,
            guest: !signed, catalog: catalog, isAdmin: isAdmin,
            canCheckin: isAdmin || isCoachAdmin,
        });
    },

    handleRetry() {
        this.load();
    },

    onSignedIn() {
        getApp().resetSession();
        this.setData({ loginOpen: false });
        this.restore();
    },

    // 游客点「立即登录」：打开登录弹层
    openLogin() {
        this.setData({ loginOpen: true });
    },

    closeLogin() {
        this.setData({ loginOpen: false });
    },

    noopLogin() {},

    goHome() {
        wx.switchTab({ url: '/pages/index/index' });
    },

    goCoaches() {
        wx.switchTab({ url: '/pages/coaches/coaches' });
    },

    // 全局下探：点击教练/会员名或头像打开公开个人主页（v4.21.8）
    goProfile(event) {
        const id = event.currentTarget.dataset.pid;
        if (!id) return;
        wx.navigateTo({ url: '/pages/profile/profile?id=' + id });
    },

    sessionLabel() {
        const s = this.data.s;
        return s ? s.dateLabel + ' ' + s.weekdayLabel + ' ' + s.time + ' ' + s.displayTitle : '';
    },

    // 报名 / 候补：游客先弹登录（审核要求体验后再授权），已登录未认证则引导去「我的」绑定。
    promptBind() {
        if (this.data.guest) {
            this.setData({ loginOpen: true });
            return;
        }
        const t = this.data.t;
        wx.showModal({
            title: t.needBindTitle,
            content: t.needBindContent,
            confirmText: t.needBindGo,
            cancelText: t.modalNotNow,
            confirmColor: '#660874',
            success(res) {
                if (res.confirm) wx.switchTab({ url: '/pages/mine/mine' });
            },
        });
    },

    handleJoin() {
        if (!this.data.s) return;
        const name = this.data.myName;
        if (!name) { this.promptBind(); return; }
        this.confirmSignup(name, this.data.myMemberId || null);
    },

    handleWait() {
        if (!this.data.s) return;
        const name = this.data.myName;
        if (!name) { this.promptBind(); return; }
        this.confirmWait(name, this.data.myMemberId || null);
    },

    noop() {},

    confirmSignup(name, memberId) {
        const t = this.data.t;
        const that = this;
        const s = this.data.s || {};
        const content = s.unlimited
            ? i18n.fmt('signupUnlimitedContent', name, this.sessionLabel(), s.used || 0)
            : i18n.fmt('signupContent', name, this.sessionLabel(), s.capacity || 0, s.used || 0, s.remaining || 0);
        wx.showModal({
            title: t.confirmSignup,
            content: content,
            confirmText: t.modalJoin,
            cancelText: t.modalNotNow,
            confirmColor: '#660874',
            success(res) {
                if (res.confirm) that.doSignup(name, memberId);
            },
        });
    },

    confirmWait(name, memberId) {
        const t = this.data.t;
        const that = this;
        const s = this.data.s || {};
        wx.showModal({
            title: t.confirmWait,
            content: i18n.fmt('waitContent', name, this.sessionLabel(), s.capacity || 0, s.used || 0),
            confirmText: t.modalWaitJoin,
            cancelText: t.modalNotNow,
            confirmColor: '#660874',
            success(res) {
                if (res.confirm) that.doJoinWait(name, memberId);
            },
        });
    },

    async doSignup(name, memberId) {
        wx.showLoading({ title: this.data.t.loading });
        const result = await store.signup(this.data.sessionId, name, memberId);
        wx.hideLoading();
        if (result.error) {
            wx.showToast({ title: i18n.errMsg(result.error), icon: 'none', duration: 2500 });
            this.load();
            return;
        }
        this.load();
        wx.showToast({ title: this.data.t.signupOk, icon: 'success', duration: 1800 });
    },

    async doJoinWait(name, memberId) {
        wx.showLoading({ title: this.data.t.loading });
        const result = await store.joinWaitlist(this.data.sessionId, name, memberId);
        wx.hideLoading();
        if (result.error) {
            wx.showToast({ title: i18n.errMsg(result.error), icon: 'none', duration: 2500 });
            this.load();
            return;
        }
        this.load();
        wx.showToast({ title: this.data.t.waitOk, icon: 'success', duration: 1800 });
    },

    handleCancel() {
        const s = this.data.s;
        const t = this.data.t;
        const name = this.data.myName;
        if (!s || !name) return;
        const that = this;
        wx.showModal({
            title: t.cancelSignupTitle,
            content: i18n.fmt('cancelContent', name, s.dateLabel + ' ' + s.title),
            confirmText: t.modalCancelSignup,
            cancelText: t.modalKeep,
            confirmColor: '#D64545',
            success(res) {
                if (res.confirm) that.doCancel();
            },
        });
    },

    async doCancel() {
        wx.showLoading({ title: this.data.t.loading });
        const result = await store.cancelSignup(this.data.sessionId);
        wx.hideLoading();
        if (result.error) {
            wx.showToast({ title: i18n.errMsg(result.error), icon: 'none' });
            this.load();
            return;
        }
        this.load();
        wx.showToast({ title: this.data.t.cancelOk, icon: 'success' });
    },

    handleLeaveWait() {
        const s = this.data.s;
        const t = this.data.t;
        if (!s) return;
        const that = this;
        wx.showModal({
            title: t.cancelWaitTitle,
            content: i18n.fmt('cancelWaitContent', s.dateLabel + ' ' + s.title),
            confirmText: t.modalLeaveWait,
            cancelText: t.modalKeep,
            confirmColor: '#D64545',
            success(res) {
                if (res.confirm) that.doLeaveWait();
            },
        });
    },

    async doLeaveWait() {
        wx.showLoading({ title: this.data.t.loading });
        const result = await store.leaveWaitlist(this.data.sessionId);
        wx.hideLoading();
        if (result.error) {
            wx.showToast({ title: i18n.errMsg(result.error), icon: 'none' });
            this.load();
            return;
        }
        this.load();
        wx.showToast({ title: this.data.t.waitCancelOk, icon: 'success' });
    },

    // ---------- 配艇（仅管理员可调整） ----------
    async autoLineup() {
        const s = this.data.s;
        const t = this.data.t;
        if (!s || !s.isWater || !this.data.isAdmin) return;
        wx.showLoading({ title: t.loading });
        const result = lineupUtil.autoAssign({
            session: { type: 'water', boats: s.boats, boatType: s.boatType, boatCount: s.boatCount },
            members: s.bookedList || [],
            abilities: this._abilities || {},
        });
        const cleared = await admin.lineup.clearSession(this.data.sessionId);
        if (cleared.error) {
            wx.hideLoading();
            wx.showToast({ title: i18n.errMsg(cleared.error), icon: 'none', duration: 2500 });
            return;
        }
        const applied = await admin.lineup.applyAssignments(result.assignments);
        wx.hideLoading();
        if (applied.error) {
            wx.showToast({ title: i18n.errMsg(applied.error), icon: 'none', duration: 2500 });
            this.load();
            return;
        }
        const assignedCount = Object.keys(result.assignments).length;
        const unassignedCount = (result.unassigned || []).length;
        if (result.warnings.indexOf('COX_FALLBACK') >= 0) {
            wx.showToast({ title: t.lineupWarnCox, icon: 'none', duration: 3000 });
        } else if (unassignedCount > 0) {
            wx.showToast({ title: i18n.fmt('lineupDoneFmt', assignedCount, unassignedCount), icon: 'none', duration: 2500 });
        } else {
            wx.showToast({ title: t.lineupDone, icon: 'success' });
        }
        this.load();
    },

    clearLineup() {
        const t = this.data.t;
        const that = this;
        if (!this.data.isAdmin) return;
        wx.showModal({
            title: t.clearLineup,
            content: t.confirmClearLineup,
            confirmText: t.modalClear,
            cancelText: t.modalKeep,
            confirmColor: '#D64545',
            success(res) {
                if (res.confirm) that.doClearLineup();
            },
        });
    },

    async doClearLineup() {
        wx.showLoading({ title: this.data.t.loading });
        const res = await admin.lineup.clearSession(this.data.sessionId);
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
            return;
        }
        wx.showToast({ title: this.data.t.lineupCleared, icon: 'success' });
        this.load();
    },

    // 每条艇各自的艇型（多艇型混合时座位标签不同，如 1x 的领桨位显示 1x）
    boatTypeAt(boatNo) {
        const s = this.data.s || {};
        const boats = (s.lineup && s.lineup.boats) || [];
        for (let i = 0; i < boats.length; i += 1) {
            if (Number(boats[i].no) === Number(boatNo)) return boats[i].type;
        }
        return s.boatType || '8+';
    },

    seatTextOf(boatNo, seatPos) {
        const s = this.data.s;
        const t = this.data.t;
        if (!boatNo || !seatPos) return t.unassignedTitle;
        return i18n.fmt('boatTitleFmt', boatNo) + ' ' + lineupUtil.seatLabel(seatPos, this.boatTypeAt(boatNo), t);
    },

    onSeatTap(e) {
        const s = this.data.s;
        const t = this.data.t;
        if (!s || !s.isWater || !this.data.isAdmin) return;
        const boatNo = Number(e.currentTarget.dataset.boat);
        const seatKey = e.currentTarget.dataset.seat;
        const booked = s.bookedList || [];
        let occupant = null;
        booked.forEach(function (b) {
            if (Number(b.boatNo) === boatNo && b.seatPos === seatKey) occupant = b;
        });
        const options = [];
        if (occupant) {
            options.push({ kind: 'remove', value: occupant.bookingId, label: t.seatRemove, sub: occupant.name + ' · ' + this.seatTextOf(boatNo, seatKey) });
        }
        booked.forEach(function (b) {
            if (occupant && b.bookingId === occupant.bookingId) return;
            options.push({
                kind: 'move',
                value: b.bookingId,
                label: b.name,
                sub: b.boatNo && b.seatPos ? this.seatTextOf(b.boatNo, b.seatPos) : t.unassignedTitle,
            });
        }, this);
        this.setData({
            seatSheet: {
                open: true,
                title: i18n.fmt('boatTitleFmt', boatNo) + ' · ' + lineupUtil.seatLabel(seatKey, this.boatTypeAt(boatNo), t),
                boatNo: boatNo,
                seatKey: seatKey,
                occupantId: occupant ? occupant.bookingId : '',
                options: options,
            },
        });
    },

    closeSeatSheet() {
        this.setData({ 'seatSheet.open': false });
    },

    async onSeatPick(e) {
        const s = this.data.s;
        const t = this.data.t;
        const sheet = this.data.seatSheet;
        const kind = e.currentTarget.dataset.kind;
        const id = e.currentTarget.dataset.id;
        if (!s || !sheet.open || !id) return;
        const booked = s.bookedList || [];
        let target = null;
        let occupant = null;
        booked.forEach(function (b) {
            if (b.bookingId === id) target = b;
            if (sheet.occupantId && b.bookingId === sheet.occupantId) occupant = b;
        });
        wx.showLoading({ title: t.loading });
        let res;
        if (kind === 'remove') {
            res = await admin.lineup.setSeat(id, null, '');
        } else if (target) {
            // 目标人先落到该艇位；原艇员（若有）与目标人互换，或转为待配艇
            const oldBoat = target.boatNo;
            const oldSeat = target.seatPos;
            res = await admin.lineup.setSeat(target.bookingId, sheet.boatNo, sheet.seatKey);
            if (!res.error && occupant && occupant.bookingId !== target.bookingId) {
                res = await admin.lineup.setSeat(occupant.bookingId, oldBoat || null, oldSeat || '');
            }
        } else {
            res = { error: null };
        }
        wx.hideLoading();
        this.setData({ 'seatSheet.open': false });
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 2500 });
        } else {
            wx.showToast({ title: t.lineupDone, icon: 'success' });
        }
        this.load();
    },

    // ---------- 训练签到核销（水训 / 陆训） ----------
    // 超级管理员 / 认证教练：为当前场次生成签到核销二维码（服务端签发 8 位随机码，默认 4 小时有效）
    openCheckinQr() {
        const s = this.data.s;
        if (!this.data.canCheckin || !s) return;
        this.generateCheckinQr();
    },

    async generateCheckinQr() {
        const t = this.data.t;
        const sessionId = this.data.sessionId;
        if (!sessionId) return;
        this.setData({ qrOpen: true, qrLoading: true, qrError: '', qrPayload: '', qrExpireText: '' });
        wx.showLoading({ title: t.qrGenerating });
        const res = await store.createCheckinCode(sessionId, 240);
        wx.hideLoading();
        if (this.data.sessionId !== sessionId) return;
        if (res.error || !res.data || !res.data.payload) {
            const msg = res.error ? (i18n.errMsg(res.error) || t.qrFail) : t.qrFail;
            this.setData({ qrLoading: false, qrError: msg });
            return;
        }
        this._qrPayload = res.data.payload;
        this.setData({
            qrLoading: false,
            qrError: '',
            qrPayload: res.data.payload,
            qrExpireText: this.formatQrExpire(res.data.expires_at, res.data.ttl_minutes),
        }, () => {
            this.drawCheckinQr(res.data.payload);
        });
    },

    refreshCheckinQr() {
        if (this.data.qrLoading) return;
        this.generateCheckinQr();
    },

    closeCheckinQr() {
        this.setData({ qrOpen: false, qrLoading: false });
    },

    // 有效期文案：优先用服务端返回的到期时刻（本地时区 HH:mm）
    formatQrExpire(expiresAt, ttlMinutes) {
        if (expiresAt) {
            const d = new Date(expiresAt);
            if (!isNaN(d.getTime())) {
                const hh = d.getHours() < 10 ? '0' + d.getHours() : '' + d.getHours();
                const mm = d.getMinutes() < 10 ? '0' + d.getMinutes() : '' + d.getMinutes();
                return i18n.fmt('qrValidUntilFmt', hh + ':' + mm);
            }
        }
        if (ttlMinutes) return i18n.fmt('qrValidMinutesFmt', ttlMinutes);
        return '';
    },

    // 把签到二维码内容画到 canvas（2d）
    drawCheckinQr(payload) {
        const text = payload || this._qrPayload || '';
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
        query.select('#checkinQr').fields({ node: true, size: true }).exec(function (res) {
            const info = res && res[0];
            if (!info || !info.node) return;
            const canvas = info.node;
            const ctx = canvas.getContext('2d');
            let dpr = 2;
            try {
                dpr = (wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : wx.getSystemInfoSync().pixelRatio) || 2;
            } catch (e) { dpr = 2; }
            const w = info.width || 280;
            const h = info.height || 280;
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
            ctx.fillStyle = '#1a0b2e';
            for (let r = 0; r < n; r += 1) {
                for (let c = 0; c < n; c += 1) {
                    if (qr.modules[r][c]) ctx.fillRect(ox + c * cell, oy + r * cell, cell, cell);
                }
            }
            that._qrDrawn = text;
        });
    },

    // 学员：扫描负责人出示的签到二维码（游客先登录再签到）
    scanCheckin() {
        const that = this;
        const t = this.data.t;
        if (this.data.guest) {
            this.setData({ loginOpen: true });
            return;
        }
        wx.scanCode({
            onlyFromCamera: false,
            scanType: ['qrCode'],
            success(res) {
                const parsed = checkin.parsePayload(res && res.result);
                if (!parsed) {
                    wx.showToast({ title: t.qrNotOurs, icon: 'none', duration: 2500 });
                    return;
                }
                that.doWaterCheckin(parsed);
            },
            fail(err) {
                const msg = String((err && err.errMsg) || '');
                if (msg.toLowerCase().indexOf('cancel') >= 0) return;
                wx.showToast({ title: t.qrScanFail, icon: 'none', duration: 2500 });
            },
        });
    },

    async doWaterCheckin(parsed) {
        const t = this.data.t;
        wx.showLoading({ title: t.qrChecking });
        const res = await store.waterCheckin(parsed.sessionId, parsed.code);
        wx.hideLoading();
        if (res.error) {
            wx.showToast({ title: i18n.errMsg(res.error), icon: 'none', duration: 3000 });
            return;
        }
        const status = res.data && res.data.status;
        wx.showToast({ title: status === 'already' ? t.qrAlready : t.qrChecked, icon: 'success', duration: 2200 });
        // 签到成功后触发积分发放（服务端幂等；带训场次 x1.5 由服务端判定）
        if (status === 'checked_in') {
            store.grantCheckinPoints(parsed.sessionId).catch(function () {});
        }
        this.load();
    },
});
