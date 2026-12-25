// 带训教练资料
// 已按用户提供的真实姓名填入：c1 王子瑞、c2 Scott。
// 职责分工暂按原占位设定（c1 主教练 / c2 体能力量教练），如有出入只需对调角色字段即可，id 不变自动关联 sessions.js。
// 字段说明：
//   id          教练标识，与 sessions.js 的 coachIds 对应
//   name        中文名（或常用称呼）
//   enName      英文名 / 拼音（可留空）
//   role        头衔（中文）
//   roleEn      头衔（英文）
//   initials    头像圈里显示的字（一般取姓名首字）
//   tone        头像配色：navy / pool / coral / mint
//   tags        擅长方向标签
//   bio         个人介绍（2-3 句）
//   placeholder 是否为占位数据（true 时卡片会显示「示例占位 · 待替换」角标）

const COACHES = [
    {
        id: 'c1',
        name: '王子瑞',
        enName: 'Wang Zirui',
        role: '主教练',
        roleEn: 'Head Coach',
        initials: '王',
        tone: 'navy',
        tags: ['赛艇技术', '耐力周期', '赛前调整'],
        bio: '负责赛艇队训练计划与水上带训，按训练周期安排技术动作与配速练习，兼顾不同水平队员的节奏。',
        placeholder: false,
    },
    {
        id: 'c2',
        name: 'Scott',
        enName: 'Scott',
        role: '体能 / 力量教练',
        roleEn: 'Strength & Conditioning',
        initials: 'S',
        tone: 'pool',
        tags: ['陆上力量', '核心稳定', '损伤预防'],
        bio: '负责陆上力量与体能模块，围绕赛艇专项安排核心与肩背稳定训练，帮助队员把水上技术与力量衔接起来。',
        placeholder: false,
    },
];

module.exports = {
    COACHES,
};
