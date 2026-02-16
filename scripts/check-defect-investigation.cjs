#!/usr/bin/env node

/**
 * scripts/check-defect-investigation.js
 * CI 门禁脚本：校验同类缺陷联查清单是否满足 DoD 要求
 *
 * 检查规则：
 * 1. implementation_plan.md 中 "## 11. 同类缺陷联查清单" 必须存在
 * 2. 联查表至少有 1 行非模板数据
 * 3. 每行必须有明确处置结论（不得为空或占位符）
 *
 * 退出码：0=通过  1=不通过
 *
 * 用法：node scripts/check-defect-investigation.js [path-to-plan]
 */

const fs = require('fs');
const path = require('path');

// 默认搜索路径（.gemini brain 目录下的 implementation_plan.md）
const DEFAULT_SEARCH_DIRS = [
    path.join(process.cwd(), 'implementation_plan.md'),
];

function findPlanFile(customPath) {
    if (customPath && fs.existsSync(customPath)) return customPath;

    for (const p of DEFAULT_SEARCH_DIRS) {
        if (fs.existsSync(p)) return p;
    }

    // 搜索 .gemini brain 目录
    const brainDir = path.join(process.env.APPDATA || '', '.gemini', 'antigravity', 'brain');
    if (fs.existsSync(brainDir)) {
        const conversations = fs.readdirSync(brainDir);
        for (const conv of conversations.reverse()) {
            const planPath = path.join(brainDir, conv, 'implementation_plan.md');
            if (fs.existsSync(planPath)) return planPath;
        }
    }

    return null;
}

function extractTableRows(content) {
    // 找到联查清单的表格区域
    const sectionRegex = /##\s*11[\s\S]*?同类缺陷联查/;
    const sectionMatch = content.match(sectionRegex);
    if (!sectionMatch) return null;

    // 从匹配位置开始找表格
    const sectionStart = content.indexOf(sectionMatch[0]);
    const sectionContent = content.slice(sectionStart);

    // 提取 markdown 表格行（跳过表头和分隔行）
    const lines = sectionContent.split('\n');
    const tableRows = [];
    let inTable = false;
    let headerSkipped = false;

    for (const line of lines) {
        const trimmed = line.trim();

        if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
            if (!inTable) {
                inTable = true;
                continue; // 跳过表头
            }
            if (!headerSkipped) {
                // 跳过分隔行 (|---|---|---|---|)
                if (/^\|[\s-:|]+\|$/.test(trimmed)) {
                    headerSkipped = true;
                    continue;
                }
            }
            tableRows.push(trimmed);
        } else if (inTable && headerSkipped) {
            break; // 表格结束
        }
    }

    return tableRows;
}

function validateRows(rows) {
    const errors = [];
    const PLACEHOLDER_PATTERNS = [
        /^\s*\(.*填写.*\)\s*$/,
        /^\s*$/,
        /^\s*-\s*$/,
        /^\s*N\/A\s*$/i,
        /^\s*TBD\s*$/i,
        /^\s*TODO\s*$/i,
    ];
    const VALID_CONCLUSIONS = [
        /已修复/,
        /不受影响/,
        /忽略/,
        /无需处理/,
    ];

    for (let i = 0; i < rows.length; i++) {
        const cells = rows[i].split('|').filter(c => c.trim() !== '').map(c => c.trim());

        if (cells.length < 4) {
            errors.push(`第 ${i + 1} 行：列数不足（需要4列：修复点 | 同模式代码位置 | 是否受影响 | 处置）`);
            continue;
        }

        const [fixPoint, , , conclusion] = cells;

        // 检查是否为占位符
        if (PLACEHOLDER_PATTERNS.some(p => p.test(fixPoint))) {
            errors.push(`第 ${i + 1} 行：修复点为占位符`);
            continue;
        }

        // 检查处置结论
        if (!conclusion || PLACEHOLDER_PATTERNS.some(p => p.test(conclusion))) {
            errors.push(`第 ${i + 1} 行「${fixPoint}」：缺少处置结论`);
        } else if (!VALID_CONCLUSIONS.some(p => p.test(conclusion))) {
            errors.push(`第 ${i + 1} 行「${fixPoint}」：处置结论格式不符（需包含 "已修复" / "不受影响" / "忽略" / "无需处理"）`);
        }
    }

    return errors;
}

// ── Main ──

const customPath = process.argv[2];
const planFile = findPlanFile(customPath);

if (!planFile) {
    console.error('❌ 未找到 implementation_plan.md');
    console.error('   使用方法：node scripts/check-defect-investigation.js [path-to-plan]');
    process.exit(1);
}

console.log(`📄 检查文件：${planFile}`);
const content = fs.readFileSync(planFile, 'utf-8');

// 检查 1：联查清单章节存在
if (!/##\s*11[\s\S]*?同类缺陷联查/.test(content)) {
    console.error('❌ 未找到「同类缺陷联查清单」章节（需为 ## 11. 同类缺陷联查清单）');
    process.exit(1);
}
console.log('✅ 联查清单章节存在');

// 检查 2：表格行提取
const rows = extractTableRows(content);
if (!rows || rows.length === 0) {
    console.error('❌ 联查清单表格为空（需至少 1 行非模板数据）');
    process.exit(1);
}
console.log(`✅ 联查清单共 ${rows.length} 行数据`);

// 检查 3：每行处置结论
const errors = validateRows(rows);
if (errors.length > 0) {
    console.error('❌ 联查清单校验失败：');
    errors.forEach(e => console.error(`   • ${e}`));
    process.exit(1);
}

console.log('✅ 所有行均有有效处置结论');
console.log('');
console.log('🎉 同类缺陷联查清单 DoD 校验通过');
process.exit(0);
