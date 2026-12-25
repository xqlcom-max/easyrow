const { cloud } = require('./utils/cloud');

App({
    globalData: {
        appName: '艇好记',
    },

    onLaunch() {
        // 云客户端在 utils/cloud.js 中初始化一次，全工程共用。
    },

    // 缓存会话，避免每个页面重复请求；登录/退出后清空。
    ensureSession() {
        if (!this.sessionPromise) {
            this.sessionPromise = cloud.auth.getSession();
        }
        return this.sessionPromise;
    },

    // 登录 / 退出 / 绑定后调用：清空会话缓存（数据层的会话、资料、管理员缓存一并失效）
    resetSession() {
        this.sessionPromise = null;
        try {
            require('./utils/store').clearSessionCache();
        } catch (e) { /* ignore */ }
    },
});
