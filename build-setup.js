/**
 * 构建辅助脚本
 * 清理构建目录，执行 TypeScript 构建并做必要后处理。
 * 说明：本文件是 ESM（package.json 中 "type": "module"），使用 import 而非 require。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const buildDir = path.join(__dirname, 'build');

// 清理并重建 build 目录
if (fs.existsSync(buildDir)) {
  fs.rmSync(buildDir, { recursive: true, force: true });
  console.log('🧹 已清理旧的 build 目录');
}
fs.mkdirSync(buildDir, { recursive: true });
console.log('✅ 已创建 build 目录');

// 执行构建
try {
  console.log('🔨 执行 TypeScript 构建...');
  execSync('npm run build', { stdio: 'inherit', cwd: __dirname });
  console.log('✅ 构建完成');
} catch (error) {
  console.error('❌ 构建失败:', error instanceof Error ? error.message : String(error));
  process.exit(1);
}

// 给入口文件加上可执行权限（非 Windows 平台有效）
const entry = path.join(buildDir, 'index.js');
if (fs.existsSync(entry)) {
  try {
    fs.chmodSync(entry, 0o755);
  } catch {
    // Windows 上忽略
  }
}

console.log('\n✨ 全部完成！启动方式：');
console.log('   node build/index.js');
console.log('   或通过 MCP 客户端以 stdio 方式接入（见 README）\n');
