#!/usr/bin/env node
/**
 * 开机自启管理（Windows 任务计划）。
 *
 *   node scripts/autostart.mjs install            # 登录后自动启动（默认，无需管理员）
 *   node scripts/autostart.mjs install --boot     # 开机即启动（需管理员，SYSTEM 身份）
 *   node scripts/autostart.mjs remove             # 取消自启
 *   node scripts/autostart.mjs status             # 查看注册状态与运行状态
 *
 * 为什么用「任务计划 + wscript 隐藏启动器」而不是其它做法：
 *   - 放启动文件夹：登录后才跑，且 .bat/.cmd 会闪一个黑窗口；
 *   - nssm / pm2-windows-service：要额外下载安装第三方程序，医院内网常装不上；
 *   - 计划任务 + `wscript.exe launch-hidden.vbs`：系统自带、无第三方依赖、
 *     进程以「隐藏窗口」方式拉起，**全程没有任何 CMD 窗口**，且能配置失败重启、无超时限制。
 *
 * 默认用「登录时触发」：不需要管理员权限，普通工号即可安装；
 * 需要「开机就起、无需有人登录」时用 `--boot`（需管理员），以 SYSTEM 身份运行。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT, SERVER_DIR, isPortInUse } from './lib/lifecycle.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TASK_NAME = 'PsychMedRecordAssistant';
const WSCRIPT = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
const LAUNCHER = path.join(__dirname, 'launch-hidden.vbs');
const STARTUP_DIR = path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  'Microsoft',
  'Windows',
  'Start Menu',
  'Programs',
  'Startup',
);
const SHORTCUT = path.join(STARTUP_DIR, 'PsychMedRecordAssistant.lnk');

const RUN_DIR = path.join(PROJECT_ROOT, '.run');
const LOG_DIR = path.join(PROJECT_ROOT, 'logs');

const args = process.argv.slice(2);
const action = (args[0] || 'status').toLowerCase();
const bootMode = args.includes('--boot');

/** 端口：`--port 3002` / 环境变量 PORT / 默认 3001 */
function resolvePort() {
  const i = args.indexOf('--port');
  if (i >= 0 && args[i + 1]) return Number.parseInt(args[i + 1], 10);
  return Number.parseInt(process.env.PORT || '3001', 10);
}
const PORT = resolvePort();

/** 守护进程 PID 文件（与 daemon.mjs 一致：按端口区分） */
const PID_FILE = path.join(RUN_DIR, `daemon-${PORT}.pid`);

const say = (s = '') => console.log(s);
const step = (s) => console.log(`\n▶ ${s}`);

/** 执行命令（不弹窗口），返回 {ok, out} */
function run(cmd, cmdArgs) {
  try {
    const out = execFileSync(cmd, cmdArgs, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000,
    });
    return { ok: true, out: String(out || '') };
  } catch (err) {
    return { ok: false, out: `${err?.stdout || ''}${err?.stderr || ''}`.trim() };
  }
}

/** 是否以管理员身份运行 */
function isElevated() {
  const res = run('net', ['session']);
  return res.ok;
}

/** XML 转义 */
const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** 当前用户（DOMAIN\user） */
function currentUser() {
  return `${process.env.USERDOMAIN || '.'}\\${process.env.USERNAME || ''}`;
}

/** 组装任务 XML */
function buildTaskXml() {
  const user = currentUser();
  const trigger = bootMode
    ? `<BootTrigger><Enabled>true</Enabled><Delay>PT30S</Delay></BootTrigger>`
    : `<LogonTrigger><Enabled>true</Enabled><UserId>${esc(user)}</UserId><Delay>PT20S</Delay></LogonTrigger>`;
  const principal = bootMode
    ? `<Principal id="Author"><UserId>S-1-5-18</UserId><LogonType>ServiceAccount</LogonType><RunLevel>HighestAvailable</RunLevel></Principal>`
    : `<Principal id="Author"><UserId>${esc(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>`;

  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>${esc(user)}</Author>
    <Description>AI病历生成与结果分析系统（精神科）：后台常驻运行，无窗口。由 scripts/autostart.mjs 创建。</Description>
    <URI>\\${TASK_NAME}</URI>
  </RegistrationInfo>
  <Triggers>
    ${trigger}
  </Triggers>
  <Principals>
    ${principal}
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <DisallowStartOnRemoteAppSession>false</DisallowStartOnRemoteAppSession>
    <UseUnifiedSchedulingEngine>true</UseUnifiedSchedulingEngine>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${esc(WSCRIPT)}</Command>
      <Arguments>&quot;${esc(LAUNCHER)}&quot; ${PORT}</Arguments>
      <WorkingDirectory>${esc(PROJECT_ROOT)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

/** 用 schtasks 注册任务（XML 写入临时文件，UTF-16 带 BOM） */
function registerTask() {
  const xmlPath = path.join(os.tmpdir(), `psy-task-${Date.now()}.xml`);
  const xml = buildTaskXml();
  // schtasks /Create /XML 要求 Unicode（UTF-16 LE + BOM），否则中文描述会乱码甚至导入失败
  fs.writeFileSync(xmlPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]));
  try {
    return run('schtasks.exe', ['/Create', '/TN', TASK_NAME, '/XML', xmlPath, '/F']);
  } finally {
    try {
      fs.rmSync(xmlPath, { force: true });
    } catch {
      /* ignore */
    }
  }
}

/** 兜底：在「启动」文件夹放一个隐藏窗口的快捷方式（仅登录触发模式可用） */
function createStartupShortcut() {
  fs.mkdirSync(STARTUP_DIR, { recursive: true });
  const ps1 = path.join(os.tmpdir(), `psy-lnk-${Date.now()}.ps1`);
  const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const script = [
    '$ws = New-Object -ComObject WScript.Shell',
    `$s = $ws.CreateShortcut(${quote(SHORTCUT)})`,
    `$s.TargetPath = ${quote(WSCRIPT)}`,
    `$s.Arguments = ${quote(`"${LAUNCHER}" ${PORT}`)}`,
    `$s.WorkingDirectory = ${quote(PROJECT_ROOT)}`,
    `$s.Description = 'Psych medrecord assistant (background)'`,
    '$s.WindowStyle = 7',
    '$s.Save()',
  ].join('\r\n');
  fs.writeFileSync(ps1, script, 'utf8');
  try {
    return run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      ps1,
    ]);
  } finally {
    try {
      fs.rmSync(ps1, { force: true });
    } catch {
      /* ignore */
    }
  }
}

/** 安装前检查：依赖/数据库/前端产物是否就绪 */
function preflight() {
  const problems = [];
  if (!fs.existsSync(path.join(SERVER_DIR, 'node_modules'))) problems.push('后端依赖未安装（server/node_modules 不存在）');
  if (!fs.existsSync(path.join(SERVER_DIR, 'data', 'app.db'))) problems.push('数据库未初始化（server/data/app.db 不存在）');
  if (!fs.existsSync(path.join(PROJECT_ROOT, 'web', 'dist', 'index.html')))
    problems.push('前端产物未构建（web/dist/index.html 不存在）');
  if (!fs.existsSync(LAUNCHER)) problems.push('缺少隐藏启动器 scripts/launch-hidden.vbs');
  if (!fs.existsSync(WSCRIPT)) problems.push(`找不到 wscript.exe：${WSCRIPT}`);
  return problems;
}

/** 读取守护 PID（不存在或已退出返回 null） */
function readDaemonPid() {
  try {
    const pid = Number.parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
    if (!Number.isFinite(pid)) return null;
    process.kill(pid, 0); // 探测存活
    return pid;
  } catch {
    return null;
  }
}

async function doInstall() {
  say('============================================================');
  say('  安装开机自启（后台运行 · 无窗口）');
  say('============================================================');

  step('检查运行环境');
  const problems = preflight();
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    console.error('\n请先双击 start.bat 完成首次初始化（安装依赖 / 建库 / 构建前端），再回来执行本脚本。');
    process.exitCode = 1;
    return;
  }
  say('  · 依赖、数据库、前端产物均已就绪。');
  say(`  · Node：${process.execPath}`);
  say(`  · 启动方式：${bootMode ? '开机时（SYSTEM，需管理员）' : `登录当前账号 ${currentUser()} 后`} · 端口 ${PORT}`);

  if (bootMode && !isElevated()) {
    console.error('\n✗ 「开机即启动」需要管理员权限。请右键以管理员身份运行，或改用不带 --boot 的登录自启。');
    process.exitCode = 1;
    return;
  }

  step('注册任务计划');
  const res = registerTask();
  if (res.ok) {
    say(`  · 已创建计划任务「${TASK_NAME}」${bootMode ? '（开机触发，SYSTEM）' : '（登录触发，当前用户）'}`);
    // 计划任务成功时清掉可能残留的启动文件夹快捷方式，避免重复拉起
    if (fs.existsSync(SHORTCUT)) {
      try {
        fs.rmSync(SHORTCUT, { force: true });
        say('  · 已移除旧的启动文件夹快捷方式（避免重复启动）。');
      } catch {
        /* ignore */
      }
    }
  } else {
    if (bootMode) {
      console.error(`  ✗ 计划任务创建失败：${res.out || '未知原因'}`);
      process.exitCode = 1;
      return;
    }
    console.log('  ⚠ 计划任务创建失败，改用「启动文件夹 + 隐藏快捷方式」兜底…');
    const lnk = createStartupShortcut();
    if (!lnk.ok) {
      console.error(`  ✗ 兜底方案也失败：${lnk.out || '未知原因'}`);
      process.exitCode = 1;
      return;
    }
    say(`  · 已放入启动文件夹：${SHORTCUT}`);
  }

  step('立即启动服务（可选，方便马上验证）');
  if (await isPortInUse(PORT)) {
    say(`  · 端口 ${PORT} 已有服务在运行，跳过启动。`);
  } else {
    const startRes = run(WSCRIPT, [LAUNCHER, String(PORT)]);
    if (startRes.ok) say('  · 已在后台拉起服务（无窗口），约 3~5 秒后可访问。');
    else console.error(`  · 启动失败：${startRes.out || '未知原因'}（可查看 logs/launch-error.log）`);
  }

  say('\n============================================================');
  say('安装完成');
  say('============================================================');
  say(`  访问地址：http://localhost:${PORT}`);
  say(`  日志目录：${LOG_DIR}`);
  say('  停止服务：双击 stop.bat（也可运行 node scripts/stop.mjs）');
  say('  取消自启：node scripts/autostart.mjs remove');
  say('============================================================');
}

async function doRemove() {
  say('============================================================');
  say('  取消开机自启');
  say('============================================================');
  const res = run('schtasks.exe', ['/Delete', '/TN', TASK_NAME, '/F']);
  say(res.ok ? `  · 已删除计划任务「${TASK_NAME}」` : `  · 计划任务不存在或删除失败（${res.out || '未知原因'}）`);

  if (fs.existsSync(SHORTCUT)) {
    try {
      fs.rmSync(SHORTCUT, { force: true });
      say('  · 已删除启动文件夹快捷方式。');
    } catch (err) {
      console.error(`  · 删除快捷方式失败：${err?.message || err}`);
    }
  }
  say('\n说明：本次仅取消「下次开机自动启动」，当前正在运行的服务不受影响；');
  say('      如需立即停止，请双击 stop.bat。');
}

async function doStatus() {
  say('============================================================');
  say('  开机自启 / 运行状态');
  say('============================================================');

  const q = run('schtasks.exe', ['/Query', '/TN', TASK_NAME]);
  say(`  计划任务：${q.ok ? `已注册（${TASK_NAME}）` : '未注册'}`);

  const lnkExists = fs.existsSync(SHORTCUT);
  say(`  启动文件夹快捷方式：${lnkExists ? SHORTCUT : '无'}`);

  const pid = readDaemonPid();
  const listening = await isPortInUse(PORT);
  say(`  守护进程：${pid ? `运行中（PID ${pid}）` : '未运行'}`);
  say(`  端口 ${PORT}：${listening ? '监听中' : '未监听'}`);
  if (listening) say(`  访问地址：http://localhost:${PORT}`);

  let latest = '';
  try {
    const files = fs
      .readdirSync(LOG_DIR)
      .filter((f) => /^server-\d{4}-\d{2}-\d{2}\.log$/.test(f))
      .sort();
    if (files.length) latest = path.join(LOG_DIR, files[files.length - 1]);
  } catch {
    /* no logs */
  }
  say(`  最近日志：${latest || '（暂无）'}`);

  if (!q.ok && !lnkExists) {
    say('\n提示：执行 node scripts/autostart.mjs install 可安装开机自启。');
  }
}

async function main() {
  if (process.platform !== 'win32') {
    console.error('本脚本仅支持 Windows（使用任务计划实现开机自启）。');
    process.exitCode = 1;
    return;
  }
  if (action === 'install') return doInstall();
  if (action === 'remove' || action === 'uninstall') return doRemove();
  if (action === 'status') return doStatus();
  console.error(`未知参数：${action}\n用法：node scripts/autostart.mjs [install|remove|status] [--boot] [--port 3001]`);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error('执行失败：', err?.message || err);
  process.exitCode = 1;
});
