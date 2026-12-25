// 唯一云服务客户端：全工程共用这一个实例。
// endpoint / publishableKey 来自开通云服务时返回的 publicConfig，前端可安全持有。
const { createMiniProgramWorkBuddyCloud } = require('@tencent-ai/workbuddy-cloud-sdk/miniprogram');
const { createDiagnosticWx } = require('./workbuddy-cloud-diagnostics');

const PUBLIC_CONFIG = {
    endpoint: 'https://mp-api.app.workbuddy.host',
    publishableKey: 'wbpk_mHkNKEvajQwscu2ggNASQS_VDGHkDKkt9BpRNyoxf4VO6RBj6w6v2Zt',
};

const cloud = createMiniProgramWorkBuddyCloud({
    endpoint: PUBLIC_CONFIG.endpoint,
    publishableKey: PUBLIC_CONFIG.publishableKey,
    wx: createDiagnosticWx(wx),
});

module.exports = { cloud };
