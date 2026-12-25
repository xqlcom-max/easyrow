// 微信一键登录组件：wx.login 取 code -> cloud.auth.signInWithWechat(code, appid)。
// 不使用邮箱验证码；登录后由页面引导绑定预置会员身份。成功后触发 signedin 事件。
const { cloud } = require('../../utils/cloud');
const i18n = require('../../utils/i18n');

// 只记录失败摘要：错误码与服务端文案，绝不记录 wx.login 的 code 或任何凭据。
function logLoginFailure(stage, error) {
    console.error('[WorkBuddy Cloud] login failed', JSON.stringify({
        stage: stage,
        code: String((error && error.code) || ''),
        errCode: (error && error.errCode !== undefined && error.errCode !== null) ? error.errCode : '',
        message: String((error && (error.message || error.errMsg)) || ''),
    }));
}

// 把云登录错误翻译成可执行的提示；同时把原始原因作为副行如实展示，便于用户截图定位。
function describeError(error, stage, t) {
    const code = String((error && error.code) || '');
    const message = String((error && (error.message || error.errMsg)) || '');
    const lower = message.toLowerCase();
    let key = 'loginFail';
    if (stage === 'appid') {
        key = 'loginFailAppid';
    } else if (code === 'access_denied' || message.indexOf('未授权给 WorkBuddy') >= 0 || lower.indexOf('not authorized') >= 0) {
        key = 'loginFailUnauthorized';
    } else if (code === 'invalid_grant' || message.indexOf('微信登录失败') >= 0) {
        key = 'loginFailInvalidGrant';
    } else if (lower.indexOf('url not in domain list') >= 0) {
        key = 'loginFailDomain';
    } else if (stage === 'wx.login') {
        key = 'loginFailWechat';
    } else if (lower.indexOf('timeout') >= 0) {
        key = 'loginFailTimeout';
    } else if (lower.indexOf('request:fail') >= 0 || lower.indexOf('network') >= 0) {
        key = 'loginFailNetwork';
    }
    let raw = message;
    if (error && error.errCode !== undefined && error.errCode !== null && error.errCode !== '' && message.indexOf('errCode') < 0) {
        raw = (message ? message + ' ' : '') + 'errCode=' + error.errCode;
    }
    const detail = raw.length > 120 ? raw.slice(0, 120) + '…' : raw;
    return { text: t[key] || t.loginFail, detail: detail };
}

Component({
    properties: {
        lang: { type: String, value: 'zh' },
    },

    data: {
        t: {},
        submitting: false,
        error: '',
        detail: '',
    },

    lifetimes: {
        attached() {
            this.alive = true;
            this.setData({ t: i18n.dict(this.data.lang) });
        },
        detached() {
            this.alive = false;
        },
    },

    observers: {
        lang: function (next) {
            this.setData({ t: i18n.dict(next), error: '', detail: '' });
        },
    },

    methods: {
        signIn() {
            if (this.data.submitting) return;
            const that = this;
            this.setData({ submitting: true, error: '', detail: '' });

            function runLogin(attempt) {
                wx.login({
                    success({ code }) {
                        if (that.alive === false) return;
                        if (!code) {
                            if (attempt === 0) {
                                setTimeout(function () { if (that.alive !== false) runLogin(1); }, 800);
                                return;
                            }
                            logLoginFailure('wx.login', { message: 'EMPTY_CODE' });
                            const view = describeError({ errMsg: 'login:fail empty code' }, 'wx.login', that.data.t);
                            that.setData({ submitting: false, error: view.text, detail: view.detail });
                            return;
                        }
                        let appid = '';
                        try { appid = wx.getAccountInfoSync().miniProgram.appId; } catch (e) { appid = ''; }
                        if (!appid) {
                            logLoginFailure('appid', { message: 'APPID_MISSING' });
                            that.setData({ submitting: false, error: that.data.t.loginFailAppid, detail: '' });
                            return;
                        }
                        cloud.auth.signInWithWechat(code, appid).then(function (res) {
                            if (that.alive === false) return;
                            that.setData({ submitting: false });
                            if (res && res.error) {
                                logLoginFailure('wechat-login-handler', res.error);
                                const view = describeError(res.error, 'handler', that.data.t);
                                that.setData({ error: view.text, detail: view.detail });
                                return;
                            }
                            getApp().resetSession();
                            that.triggerEvent('signedin');
                        }).catch(function (error) {
                            if (that.alive === false) return;
                            logLoginFailure('wechat-login-handler', error);
                            const view = describeError(error, 'handler', that.data.t);
                            that.setData({ submitting: false, error: view.text, detail: view.detail });
                        });
                    },
                    fail(error) {
                        if (that.alive === false) return;
                        // wx.login 偶发瞬时失败（系统错误/正在重启），自动重试一次再报错。
                        if (attempt === 0) {
                            logLoginFailure('wx.login retry', error);
                            setTimeout(function () { if (that.alive !== false) runLogin(1); }, 800);
                            return;
                        }
                        logLoginFailure('wx.login', error);
                        const view = describeError(error, 'wx.login', that.data.t);
                        that.setData({ submitting: false, error: view.text, detail: view.detail });
                    },
                });
            }

            runLogin(0);
        },
    },
});
