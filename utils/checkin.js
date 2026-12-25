// 水训场次签到二维码内容：EASYROW:WCHECKIN:<场次ID>:<8位签到码>
// 负责人端生成后渲染成二维码；学员端扫一扫解析出 { sessionId, code } 再调用云端 water_checkin 校验。
const PREFIX = 'EASYROW:WCHECKIN:';
const CODE_RE = /^[A-Z0-9]{4,32}$/;

function buildPayload(sessionId, code) {
    const sid = String(sessionId == null ? '' : sessionId).trim();
    const c = String(code == null ? '' : code).trim().toUpperCase();
    if (!sid || !CODE_RE.test(c)) return '';
    return PREFIX + sid + ':' + c;
}

// 解析扫码结果；不是本系统的签到码返回 null（不抛异常）
function parsePayload(text) {
    const s = String(text == null ? '' : text).trim();
    if (s.indexOf(PREFIX) !== 0) return null;
    const rest = s.slice(PREFIX.length);
    const idx = rest.lastIndexOf(':');
    if (idx <= 0 || idx >= rest.length - 1) return null;
    const sessionId = rest.slice(0, idx).trim();
    const code = rest.slice(idx + 1).trim().toUpperCase();
    if (!sessionId || !CODE_RE.test(code)) return null;
    return { sessionId: sessionId, code: code };
}

module.exports = { PREFIX: PREFIX, buildPayload: buildPayload, parsePayload: parsePayload };
