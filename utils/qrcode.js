// 轻量二维码编码器（纯 JS，不依赖网络与第三方库）：Byte 模式、纠错等级 M、版本 1–10 自动选择。
// 输出布尔矩阵：encode(text).modules[row][col] === true 表示深色模块（不含静区）。
// 仅服务于小程序内展示（水训签到码等短文本，最长约 200 字节）。

// ---------- GF(256) 伽罗华域（本原多项式 0x11d） ----------
const EXP = new Array(512);
const LOG = new Array(256);
(function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i += 1) {
        EXP[i] = x;
        LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
})();

function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
}

// RS 生成多项式（最高次项系数在前），长度 ecLen + 1
function rsGenerator(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i += 1) {
        const next = new Array(poly.length + 1).fill(0);
        for (let j = 0; j < poly.length; j += 1) {
            next[j] ^= poly[j];
            next[j + 1] ^= gfMul(poly[j], EXP[i]);
        }
        poly = next;
    }
    return poly;
}

function rsRemainder(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const res = new Array(ecLen).fill(0);
    for (let i = 0; i < data.length; i += 1) {
        const factor = data[i] ^ res[0];
        res.shift();
        res.push(0);
        if (factor !== 0) {
            for (let j = 0; j < ecLen; j += 1) res[j] ^= gfMul(gen[j + 1], factor);
        }
    }
    return res;
}

// ---------- 版本参数（纠错等级 M） ----------
// total：总码字数；blocks：[块数, 每块数据码字数]，纠错码字数 = (total - 数据总数) / 总块数
const VERSIONS = [
    null,
    { total: 26, blocks: [[1, 16]] },
    { total: 44, blocks: [[1, 28]] },
    { total: 70, blocks: [[1, 44]] },
    { total: 100, blocks: [[2, 32]] },
    { total: 134, blocks: [[2, 43]] },
    { total: 172, blocks: [[4, 27]] },
    { total: 196, blocks: [[4, 31]] },
    { total: 242, blocks: [[2, 38], [2, 39]] },
    { total: 292, blocks: [[3, 36], [2, 37]] },
    { total: 346, blocks: [[4, 43], [1, 44]] },
];

const ALIGN = [
    null,
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
];

const MAX_VERSION = 10;
const EC_LEVEL_M_BITS = 0; // L=01, M=00, Q=11, H=10
const MASK = 0; // 固定掩码 0：(row + col) % 2 === 0，格式信息中如实标注，任意掩码均合法

function toUtf8Bytes(text) {
    const out = [];
    const s = String(text == null ? '' : text);
    for (let i = 0; i < s.length; i += 1) {
        let code = s.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
            const low = s.charCodeAt(i + 1);
            if (low >= 0xdc00 && low <= 0xdfff) {
                code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
                i += 1;
            }
        }
        if (code < 0x80) out.push(code);
        else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    return out;
}

function dataCodewords(version) {
    const v = VERSIONS[version];
    let n = 0;
    v.blocks.forEach(function (b) { n += b[0] * b[1]; });
    return n;
}

function pickVersion(byteLen) {
    for (let v = 1; v <= MAX_VERSION; v += 1) {
        const countBits = v <= 9 ? 8 : 16;
        if (dataCodewords(v) * 8 >= 4 + countBits + byteLen * 8) return v;
    }
    return 0;
}

// 写入比特流 → 数据码字 + 分块 RS 纠错 → 交织成最终码字序列
function buildCodewords(bytes, version) {
    const countBits = version <= 9 ? 8 : 16;
    const capacity = dataCodewords(version);
    const bits = [];
    function pushBits(value, len) {
        for (let i = len - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
    }
    pushBits(0x4, 4); // Byte 模式指示符 0100
    pushBits(bytes.length, countBits);
    bytes.forEach(function (b) { pushBits(b, 8); });
    // 结束符最多 4 个 0，补到字节边界
    const maxBits = capacity * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i += 1) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
        let byte = 0;
        for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
        data.push(byte);
    }
    const pads = [0xec, 0x11];
    let pi = 0;
    while (data.length < capacity) {
        data.push(pads[pi % 2]);
        pi += 1;
    }

    const spec = VERSIONS[version];
    const blockList = [];
    let offset = 0;
    spec.blocks.forEach(function (b) {
        for (let i = 0; i < b[0]; i += 1) {
            const chunk = data.slice(offset, offset + b[1]);
            offset += b[1];
            blockList.push(chunk);
        }
    });
    const ecLen = (spec.total - capacity) / blockList.length;
    const ecBlocks = blockList.map(function (chunk) { return rsRemainder(chunk, ecLen); });

    // 交织：先依次取各块第 i 个数据码字，再依次取各块第 i 个纠错码字
    const out = [];
    const maxData = Math.max.apply(null, blockList.map(function (b) { return b.length; }));
    for (let i = 0; i < maxData; i += 1) {
        blockList.forEach(function (b) { if (i < b.length) out.push(b[i]); });
    }
    for (let i = 0; i < ecLen; i += 1) {
        ecBlocks.forEach(function (b) { out.push(b[i]); });
    }
    return out;
}

function formatBits(mask) {
    const data = (EC_LEVEL_M_BITS << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version) {
    let rem = version;
    for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    return (version << 12) | rem;
}

function encode(text) {
    const bytes = toUtf8Bytes(text);
    const version = pickVersion(bytes.length);
    if (!version) throw new Error('QR payload too long: ' + bytes.length + ' bytes');
    const size = 17 + version * 4;
    const modules = [];
    const isFunc = [];
    for (let r = 0; r < size; r += 1) {
        modules.push(new Array(size).fill(false));
        isFunc.push(new Array(size).fill(false));
    }
    function setFunc(r, c, dark) {
        if (r < 0 || c < 0 || r >= size || c >= size) return;
        modules[r][c] = !!dark;
        isFunc[r][c] = true;
    }
    function finder(row, col) {
        for (let r = -1; r <= 7; r += 1) {
            for (let c = -1; c <= 7; c += 1) {
                const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
                const dark = inside && ((r === 0 || r === 6 || c === 0 || c === 6) || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
                setFunc(row + r, col + c, dark);
            }
        }
    }
    finder(0, 0);
    finder(0, size - 7);
    finder(size - 7, 0);

    // 定位（校正）图形
    const align = ALIGN[version];
    const last = align.length - 1;
    for (let i = 0; i < align.length; i += 1) {
        for (let j = 0; j < align.length; j += 1) {
            if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
            const cr = align[i];
            const cc = align[j];
            for (let dr = -2; dr <= 2; dr += 1) {
                for (let dc = -2; dc <= 2; dc += 1) {
                    const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
                    setFunc(cr + dr, cc + dc, dark);
                }
            }
        }
    }

    // 时序图形
    for (let i = 8; i < size - 8; i += 1) {
        if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
        if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
    }

    // 预留格式信息区域 + 固定深色模块
    for (let i = 0; i <= 8; i += 1) {
        if (!isFunc[8][i]) setFunc(8, i, false);
        if (!isFunc[i][8]) setFunc(i, 8, false);
    }
    for (let i = 0; i < 8; i += 1) {
        setFunc(8, size - 1 - i, false);
        setFunc(size - 1 - i, 8, false);
    }
    setFunc(size - 8, 8, true);

    // 版本信息（版本 7 起）
    if (version >= 7) {
        const vbits = versionBits(version);
        for (let i = 0; i < 18; i += 1) {
            const bit = ((vbits >>> i) & 1) === 1;
            const a = size - 11 + (i % 3);
            const b = Math.floor(i / 3);
            setFunc(a, b, bit);
            setFunc(b, a, bit);
        }
    }

    // 数据区：右下角起两列一组蛇形填充，跳过第 6 列
    const codewords = buildCodewords(bytes, version);
    const totalBits = codewords.length * 8;
    let bitIdx = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let vert = 0; vert < size; vert += 1) {
            for (let j = 0; j < 2; j += 1) {
                const col = right - j;
                const upward = ((right + 1) & 2) === 0;
                const row = upward ? size - 1 - vert : vert;
                if (isFunc[row][col]) continue;
                let dark = false;
                if (bitIdx < totalBits) {
                    dark = ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1;
                }
                bitIdx += 1;
                const mask = ((row + col) % 2) === 0;
                modules[row][col] = dark !== mask;
            }
        }
    }

    // 格式信息（纠错等级 M + 掩码号），两份冗余存放。注意坐标：[行][列]
    // 左上副本：列 8 的 0–5 行、7 行；8 行 8 列、7 列；8 行 5–0 列
    const fbits = formatBits(MASK);
    function bitOf(x, i) { return ((x >>> i) & 1) === 1; }
    for (let i = 0; i <= 5; i += 1) modules[i][8] = bitOf(fbits, i);
    modules[7][8] = bitOf(fbits, 6);
    modules[8][8] = bitOf(fbits, 7);
    modules[8][7] = bitOf(fbits, 8);
    for (let i = 9; i < 15; i += 1) modules[8][14 - i] = bitOf(fbits, i);
    // 右上/左下副本：8 行右侧 8 列；列 8 底部 7 行；固定深色模块
    for (let i = 0; i < 8; i += 1) modules[8][size - 1 - i] = bitOf(fbits, i);
    for (let i = 8; i < 15; i += 1) modules[size - 15 + i][8] = bitOf(fbits, i);
    modules[size - 8][8] = true;

    return { version: version, size: size, modules: modules };
}

module.exports = { encode: encode, pickVersion: pickVersion, MAX_VERSION: MAX_VERSION };
