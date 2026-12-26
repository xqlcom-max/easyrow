// 视图模型：把「场次 + 报名记录 + 当前日期」算成页面直接可渲染的结构。
// 状态规则：日期早于今天 → 已结束；否则报名人数（原表已报 + 小程序新增）达到 8 → 已报满；其余 → 可报名。


const i18n = require('./i18n');
const lineupUtil = require('./lineup');

const STATUS_TEXT = { open: '可报名', full: '已报满', ended: '已结束' };
const STATUS_EN = { open: 'Open', full: 'Full', ended: 'Ended' };

function isEn() {
    return i18n.getLang() === 'en';
}

function statusOf(status) {
    const en = isEn();
    return { main: en ? STATUS_EN[status] : STATUS_TEXT[status], alt: en ? STATUS_TEXT[status] : STATUS_EN[status] };
}

// 界面语言纯净：中文界面只显示中文字段，英文界面只显示英文字段（英文名/编号等专有名词保留）。
function displayTitle(raw) {
    return isEn() ? (raw.titleEn || raw.title || '') : (raw.title || raw.titleEn || '');
}

function displayDesc(raw) {
    return isEn() ? '' : (raw.desc || '');
}

function weekdayLabel(raw) {
    return isEn() ? (raw.weekdayEn || raw.weekday || '') : (raw.weekday || raw.weekdayEn || '');
}

// 教练认证：教练页里维护的会员即视为已认证教练。按姓名归一化匹配，兼容 Scott / Scott Caporn 这类简称。
function normName(value) {
    return String(value || '').toLowerCase().replace(/[\s·、,.'-]/g, '');
}

function coachNameSet(catalog) {
    const set = {};
    ((catalog && catalog.coaches) || []).forEach(function (c) {
        const n = normName(c.name || c.realName);
        if (n) set[n] = true;
    });
    return set;
}

function isCoachName(name, set) {
    const n = normName(name);
    if (!n) return false;
    if (set[n]) return true;
    // 仅对较长的拉丁字母姓名允许前缀匹配，避免中文姓名误判。
    if (/^[a-z]+$/.test(n) && n.length >= 4) {
        const keys = Object.keys(set);
        for (let i = 0; i < keys.length; i += 1) {
            const k = keys[i];
            if (/^[a-z]+$/.test(k) && k.length >= 4 && (k.indexOf(n) === 0 || n.indexOf(k) === 0)) return true;
        }
    }
    return false;
}

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
}

function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function coachById(id, coaches) {
    const list = coaches || [];
    for (let i = 0; i < list.length; i += 1) {
        if (list[i].id === id) {
            return list[i];
        }
    }
    return null;
}

function initialsOf(name) {
    if (!name) {
        return '?';
    }
    return name.slice(0, 1).toUpperCase();
}

function toneOf(name) {
    const tones = ['navy', 'pool', 'coral', 'mint'];
    let sum = 0;
    for (let i = 0; i < name.length; i += 1) {
        sum += name.charCodeAt(i);
    }
    return tones[sum % tones.length];
}

function formatClock(ts) {
    const d = new Date(ts);
    return pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

// 单场视图
function decorate(raw, signups, today, myName, catalog) {
    const extra = signups[raw.id] || [];
    const coachSet = coachNameSet(catalog);
    const used = raw.carried + extra.length;
    const remaining = Math.max(raw.capacity - used, 0);
    const waiting = (catalog && catalog.waitlist && catalog.waitlist[raw.id]) || [];
    const myWaitIds = (catalog && catalog.myWaitIds) || [];
    const isWaiting = myWaitIds.indexOf(raw.id) >= 0;
    // 力量训练不限人数：永不因满员变为 full（仅日期已过才 ended）。
    const isStrength = raw.type === 'strength';
    let status = 'open';
    if (raw.date < today) {
        status = 'ended';
    } else if (!isStrength && used >= raw.capacity) {
        status = 'full';
    }
    const st = statusOf(status);
    const waitRoster = waiting.map(function (item) {
        return {
            name: item.name,
            memberId: item.memberId || '',
            initial: initialsOf(item.name),
            tone: toneOf(item.name),
            isMe: item.name === myName,
            isCoach: isCoachName(item.name, coachSet),
        };
    });
    const coaches = (raw.coachIds || []).map(function (id) {
        const c = coachById(id, (catalog && catalog.coaches) || []);
        if (!c) {
            return null;
        }
        return {
            id: c.id,
            name: c.placeholder ? c.role : c.name,
            initials: c.initials,
            tone: c.tone,
            isCoach: !c.placeholder,
            // 个人主页下探：教练卡优先 member_id，未绑定退回 coach id
            profileId: c.memberId || c.id,
        };
    }).filter(function (c) {
        return c !== null;
    });
    const coachNames = coaches.map(function (c) {
        return c.name;
    }).join(' · ');
    const dateLabel = pad2(Number(raw.date.slice(5, 7))) + '/' + pad2(Number(raw.date.slice(8, 10)));
    const roster = extra.map(function (item) {
        return {
            name: item.name,
            memberId: item.memberId || '',
            initial: initialsOf(item.name),
            tone: toneOf(item.name),
            isMe: item.name === myName,
            isCoach: isCoachName(item.name, coachSet),
            checkedIn: !!item.checkedIn,
        };
    });
    // 首页场次卡展示的报名会员头像栈（最多 5 个，其余用 +N 表示）
    const MEMBER_AVATAR_MAX = 5;
    const memberAvatars = roster.slice(0, MEMBER_AVATAR_MAX).map(function (m) {
        return { name: m.name, memberId: m.memberId, initial: m.initial, tone: m.tone, isMe: m.isMe, isCoach: m.isCoach };
    });
    const memberMore = Math.max(0, roster.length - MEMBER_AVATAR_MAX);
    const mine = myName !== '' && extra.some(function (item) {
        return item.name === myName;
    });
    const myCheckedIn = myName !== '' && extra.some(function (item) {
        return item.name === myName && item.checkedIn;
    });
    const isWater = raw.type === 'water';
    const isOther = raw.type === 'other';
    // 「其他」类型：手动输入名称，中文必填、英文可选；英文环境缺英文名时回退中文
    const otherLabel = (isEn() ? (raw.typeLabelEn || raw.typeLabel) : raw.typeLabel) || i18n.t('typeOther');
    // 一场水训可多种艇型：boats 为新配置，旧数据回退 boatType/boatCount
    const boatSession = { boats: raw.boats, boatType: raw.boatType, boatCount: raw.boatCount };
    const boats = isWater ? lineupUtil.normalizeBoats(boatSession) : [];
    const boatType = boats.length ? boats[0].type : (raw.boatType || (isWater ? '8+' : ''));
    const boatCount = boats.length ? lineupUtil.totalBoats(boatSession) : (raw.boatCount || 1);
    const waterMeta = isWater ? lineupUtil.metaText(boatSession, raw.capacity) : '';
    return {
        id: raw.id,
        type: raw.type || 'land',
        isWater: isWater,
        isStrength: isStrength,
        unlimited: isStrength,
        typeKey: isStrength ? 'strength' : (isWater ? 'water' : (isOther ? 'other' : 'land')),
        typeBadgeClass: isStrength ? 'type-chip-strength' : (isWater ? 'type-chip-water' : (isOther ? 'type-chip-other' : 'type-chip-land')),
        boatType: boatType,
        boatCount: boatCount,
        boats: boats,
        waterMeta: waterMeta,
        typeBadge: isStrength ? i18n.t('strengthBadge')
            : (isWater ? i18n.t('waterBadge')
                : (isOther ? otherLabel : i18n.t('landBadge'))),
        date: raw.date,
        dateLabel: dateLabel,
        weekday: raw.weekday,
        weekdayEn: raw.weekdayEn,
        time: raw.time,
        title: raw.title,
        titleEn: raw.titleEn,
        desc: raw.desc,
        displayTitle: displayTitle(raw),
        displayDesc: displayDesc(raw),
        weekdayLabel: weekdayLabel(raw),
        coaches: coaches,
        coachNames: coachNames,
        capacity: raw.capacity,
        carried: raw.carried,
        used: used,
        remaining: remaining,
        percent: raw.capacity > 0 ? Math.min(100, Math.round((used / raw.capacity) * 100)) : 0,
        status: status,
        statusText: st.main,
        statusAlt: st.alt,
        statusShort: st.main,
        isMine: mine,
        myCheckedIn: myCheckedIn,
        roster: roster,
        memberAvatars: memberAvatars,
        memberMore: memberMore,
        checkedInCount: roster.filter(function (m) { return m.checkedIn; }).length,
        waitCount: waiting.length,
        waitRoster: waitRoster,
        isWaiting: isWaiting,
        suggestAdd: waiting.length >= 2,
        archived: !!raw.archived,
    };
}

// 场次排序：日期升序 → 开始时间升序 → id 升序（「全天」等无时刻的按当天最早）。
// 不依赖数据库里的 sort_order，保证任何来源的数据在页面上都是从上到下按时间排列。
function startMinutes(time) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(time || ''));
    return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

function sortSessions(list) {
    return (list || []).slice().sort(function (a, b) {
        const da = String(a.date || '');
        const db = String(b.date || '');
        if (da !== db) return da < db ? -1 : 1;
        const sa = startMinutes(a.time);
        const sb = startMinutes(b.time);
        if (sa !== sb) return sa - sb;
        const ia = String(a.id || '');
        const ib = String(b.id || '');
        if (ia !== ib) return ia < ib ? -1 : 1;
        return 0;
    });
}

function buildAll(signups, myName, catalog) {
    const today = todayStr();
    const list = sortSessions(catalog && catalog.sessions ? catalog.sessions : []).map(function (raw) {
        return decorate(raw, signups || {}, today, myName || '', catalog);
    });
    // 往期场次：归档的，或日期已过（已结束）的场次，都从主列表移入往期。
    const past = list.filter(function (s) {
        return s.archived || s.status === 'ended';
    });
    const main = list.filter(function (s) {
        return !s.archived && s.status !== 'ended';
    });
    return { today: today, main: main, past: past, all: list };
}

function getOne(sessionId, signups, myName, catalog) {
    const list = (catalog && catalog.sessions) || [];
    for (let i = 0; i < list.length; i += 1) {
        if (list[i].id === sessionId) {
            return decorate(list[i], signups || {}, todayStr(), myName || '', catalog);
        }
    }
    return null;
}

const COACH_VISIBLE_COUNT = 3; // 教练页默认直接显示的「最近待训」场次数

function buildCoaches(signups, myName, catalog) {
    // all 已按日期 → 开始时间升序（近 → 远），筛选后仍保持该顺序。
    const all = buildAll(signups, myName, catalog).all;
    const list = (catalog && catalog.coaches) || [];
    return list.map(function (c, idx) {
        const mine = all.filter(function (s) {
            return s.coaches.some(function (x) {
                return x.id === c.id;
            });
        });
        const toItem = function (s) {
            return {
                id: s.id,
                label: s.dateLabel + ' ' + s.weekdayLabel + ' ' + s.time,
                title: s.displayTitle,
                status: s.status,
                statusShort: s.statusShort,
            };
        };
        // 待训：未归档且未结束；已结束：归档或日期已过。
        const upcoming = mine.filter(function (s) {
            return !s.archived && s.status !== 'ended';
        });
        const ended = mine.filter(function (s) {
            return s.archived || s.status === 'ended';
        });
        // 最近三场待训直接显示；其余待训 + 已结束场次进入折叠区（已结束排后）。
        const sessions = upcoming.slice(0, COACH_VISIBLE_COUNT).map(toItem);
        const rest = upcoming.slice(COACH_VISIBLE_COUNT).concat(ended).map(toItem);
        const tags = c.tags || [];
        return {
            idx: idx, // 分组展示后仍能用原下标定位折叠状态
            id: c.id,
            name: c.placeholder ? c.role : c.name,
            realName: c.name,
            enName: c.enName || '',
            role: c.role,
            roleEn: c.roleEn || '',
            displayName: isEn() ? (c.enName || c.name) : c.name,
            displayRoleLabel: isEn() ? (c.roleEn || c.role) : c.role,
            isCoach: !c.placeholder,
            initials: c.initials,
            tone: c.tone,
            tags: tags,
            bio: c.bio || '',
            memberId: c.memberId || '',
            // 个人主页下探：优先会员编号（公开主页按 member_id 聚合），无绑定的教练卡退回 coach id
            profileId: c.memberId || c.id,
            // 有头衔/简介/标签的作为「带训教练」大卡置顶，其余为紧凑的认证教练卡
            featured: !!(c.role || c.bio || tags.length),
            placeholder: !!c.placeholder,
            sessions: sessions,
            restSessions: rest,
            restCount: rest.length,
            restLabel: rest.length > 0 ? i18n.fmt('coachRestFmt', rest.length) : '',
            totalCount: mine.length,
        };
    });
}

// 「我的」页：我的报名列表与会话统计
function buildMine(signups, myName, catalog) {
    const today = todayStr();
    const ordered = sortSessions(catalog && catalog.sessions ? catalog.sessions : []);
    const items = [];
    ordered.forEach(function (raw) {
        const extra = (signups && signups[raw.id]) || [];
        const mine = extra.filter(function (item) {
            return item.name === myName && myName !== '';
        });
        if (mine.length === 0) {
            return;
        }
        const vm = decorate(raw, signups, today, myName, catalog);
        items.push({
            id: vm.id,
            dateLabel: vm.dateLabel,
            weekday: vm.weekday,
            weekdayEn: vm.weekdayEn,
            time: vm.time,
            title: vm.title,
            titleEn: vm.titleEn,
            displayTitle: vm.displayTitle,
            weekdayLabel: vm.weekdayLabel,
            status: vm.status,
            statusText: vm.statusText,
            statusShort: vm.statusShort,
            used: vm.used,
            capacity: vm.capacity,
            unlimited: vm.unlimited,
            isWater: vm.isWater,
            typeBadge: vm.typeBadge,
            signedAt: formatClock(mine[0].at),
            checkedIn: !!mine[0].checkedIn,
        });
    });
    const active = items.filter(function (x) {
        return x.status !== 'ended';
    });
    const past = items.filter(function (x) {
        return x.status === 'ended';
    });
    const myWaitIds = (catalog && catalog.myWaitIds) || [];
    const waitItems = [];
    ordered.forEach(function (raw) {
        if (myWaitIds.indexOf(raw.id) < 0) return;
        const vm = decorate(raw, signups, today, myName, catalog);
        waitItems.push({
            id: vm.id,
            dateLabel: vm.dateLabel,
            weekday: vm.weekday,
            weekdayEn: vm.weekdayEn,
            time: vm.time,
            title: vm.title,
            titleEn: vm.titleEn,
            displayTitle: vm.displayTitle,
            weekdayLabel: vm.weekdayLabel,
            status: vm.status,
            statusText: vm.statusText,
            waitCount: vm.waitCount,
        });
    });
    return {
        myName: myName || '',
        initial: initialsOf(myName),
        tone: toneOf(myName || '我'),
        isCoach: isCoachName(myName, coachNameSet(catalog)),
        items: items,
        activeItems: active,
        pastItems: past,
        waitItems: waitItems,
        waitCount: waitItems.length,
        totalCount: items.length,
        activeCount: active.length,
    };
}

function searchMembers(keyword, members) {
    const kw = (keyword || '').trim().toLowerCase();
    const list = members || [];
    if (kw === '') {
        return list.slice();
    }
    return list.filter(function (m) {
        return m.name.toLowerCase().indexOf(kw) >= 0;
    });
}

module.exports = {
    todayStr,
    sortSessions,
    startMinutes,
    buildAll,
    getOne,
    buildCoaches,
    buildMine,
    searchMembers,
    initialsOf,
    toneOf,
    isCoachName,
    coachNameSet,
};
