/**
 * 更新中心「双目标（主站 + AI站）」后端测试。
 *
 * 覆盖：
 *  - detectPackageTarget：AI站升级包 / 主站根格式 / 主站 public/ 前缀格式 / 混合包 / 未知包；
 *  - AI站升级包校验：含现场数据库/.env/runtime/node_modules/.deploy 或 packageType=full 一律拒绝；
 *  - 上传 auto 自动识别、显式 target 与识别结果不一致 → 400；
 *  - 主站 public/ 前缀：job files 已去掉 public/、辅助文件与受保护路径进入 skipped；可正常部署/回滚；
 *  - AI站 apply：测试模式下只标记 running 并返回 restarting（不真正重启测试服务）；
 *    worker 最终状态文件 → 新进程 reconcile 回写 DB（success / rolled_back）；
 *  - tools/deployer core：assumeStopped + port 覆盖 + 返回 snapshot/backupDir；
 *  - worker 失败路径单测（临时 app 目录 + 假 zip，不触碰真实服务）。
 *
 * 依赖测试实例环境变量（run-all.mjs 已注入）：
 *   SITE_ROOT=./data/qa-site-root  AISITE_DEPLOY_DIR=./data/qa-aisite-deploy  AISITE_UPDATE_TEST_MODE=1
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ApiClient, buildZip } from './helpers.mjs';
import { detectPackageTarget } from '../src/services/site/deployService.js';
import { inspectAisiteUpgradePackage } from '../src/services/site/aisiteDeployService.js';
import { runDeploy } from '../../tools/deployer/lib/core.mjs';
import { openZip } from '../../tools/deployer/lib/unzip.mjs';
import { runWorker } from '../src/scripts/aisite-update-worker.mjs';

/** 后端基址（与 helpers 一致） */
const BASE_URL = process.env.QA_BASE_URL || 'http://127.0.0.1:3001';
/** 测试进程的 server 根（run-all 的 cwd 即 server/） */
const SERVER_ROOT = process.cwd();
const SITE_ROOT = path.resolve(SERVER_ROOT, 'data', 'qa-site-root');
const AISITE_DEPLOY_DIR = path.resolve(SERVER_ROOT, 'data', 'qa-aisite-deploy');

/** 主站根格式包 */
function siteRootZip() {
  return buildZip([
    { name: 'index.html', data: '<!doctype html><html><body>site v2</body></html>' },
    { name: 'assets/js/app.js', data: "console.log('site-v2');\n" },
    { name: 'web.config', data: '<configuration />' },
    { name: 'data/content.js', data: 'window.__content = {};\n' },
  ]);
}

/** 主站 public/ 前缀格式包（主站 官方更新包形态） */
function sitePublicPrefixZip() {
  return buildZip([
    { name: 'public/index.html', data: '<!doctype html><html><body>public v2</body></html>' },
    { name: 'public/assets/js/app.js', data: "console.log('public-v2');\n" },
    { name: 'public/data/content.js', data: 'window.__content = {};\n' },
    { name: 'manifest.json', data: '{"version":"2.0.0","files":[]}' },
    { name: 'apply-on-server.ps1', data: 'Write-Host "apply"\n' },
    { name: 'files-changed.txt', data: 'public/assets/js/app.js\n' },
  ]);
}

/** AI站升级包（合法 update 包） */
function aisiteUpdateZip(extraEntries = [], manifestOverrides = {}) {
  return buildZip([
    {
      name: 'deploy-manifest.json',
      data: JSON.stringify({
        product: 'psych-medrecord-assistant',
        packageType: 'update',
        version: '1.0.1',
        ...manifestOverrides,
      }),
    },
    { name: 'server/src/index.js', data: "console.log('aisite v2');\n" },
    { name: 'server/src/app.js', data: "export const version = '1.0.1';\n" },
    { name: 'server/package.json', data: '{"name":"psych-medrecord-server","version":"1.0.1"}' },
    { name: 'web/dist/index.html', data: '<!doctype html><html><body>aisite</body></html>' },
    ...extraEntries,
  ]);
}

/** 通过 multipart 上传更新包 */
async function uploadZip(client, buffer, { target = 'auto', name = 'update.zip' } = {}) {
  const form = new FormData();
  if (target !== undefined) form.append('target', target);
  form.append('note', '自动化测试');
  form.append('file', new Blob([buffer], { type: 'application/zip' }), name);
  return client.post('/api/site/deploy/upload', undefined, { form });
}

/** 读取文件（不存在返回 null） */
function readText(abs) {
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

/** 等待条件成立（用于轮询 DB reconcile 等） */
async function waitFor(fn, timeoutMs = 5000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

describe('更新中心双目标（site + aisite）', () => {
  /** @type {ApiClient} */
  let admin;
  /** @type {object} */
  let meta;

  before(async () => {
    admin = new ApiClient();
    assert.equal((await admin.login()).code, 0, 'admin 登录失败');
    const res = await admin.get('/api/site/deploy/meta');
    assert.equal(res.code, 0, `读取部署元信息失败：${res.message}`);
    meta = res.data;
    assert.deepEqual(meta.targets, ['site', 'aisite'], 'targets 应为主站 + AI站');
    assert.equal(meta.targetLabels.site, '主站');
    assert.equal(meta.targetLabels.aisite, 'AI站');
    assert.ok(meta.aisite && meta.aisite.testMode, '测试实例必须处于 AISITE_UPDATE_TEST_MODE=1');

    // 准备一次性主站根（run-all 已指向 data/qa-site-root）
    fs.mkdirSync(path.join(SITE_ROOT, 'assets', 'js'), { recursive: true });
    fs.writeFileSync(
      path.join(SITE_ROOT, 'index.html'),
      '<!doctype html><html><body>site v1</body></html>',
      'utf8',
    );
    fs.writeFileSync(path.join(SITE_ROOT, 'assets', 'js', 'app.js'), "console.log('site-v1');\n", 'utf8');
  });

  /* ------------------------------ 检测（单元） ------------------------------ */

  it('T01 detectPackageTarget：AI站 / 主站根格式 / 主站 public 前缀 / 混合 / 未知', () => {
    const ai = detectPackageTarget(aisiteUpdateZip());
    assert.equal(ai.target, 'aisite');
    assert.ok(ai.reason.includes('deploy-manifest.json'), `AI站识别原因应含 manifest：${ai.reason}`);

    const aiNoManifest = detectPackageTarget(
      buildZip([
        { name: 'server/src/index.js', data: 'x' },
        { name: 'web/dist/index.html', data: '<!doctype html><html></html>' },
        { name: 'server/package.json', data: '{}' },
      ]),
    );
    assert.equal(aiNoManifest.target, 'aisite', '无 manifest 时按应用文件识别为 AI站');

    const siteRoot = detectPackageTarget(siteRootZip());
    assert.equal(siteRoot.target, 'site');
    assert.ok(siteRoot.reason.includes('index.html'), siteRoot.reason);

    const sitePublic = detectPackageTarget(sitePublicPrefixZip());
    assert.equal(sitePublic.target, 'site');
    assert.ok(sitePublic.reason.includes('public/'), `public 前缀识别原因：${sitePublic.reason}`);

    const mixed = detectPackageTarget(
      buildZip([
        { name: 'index.html', data: '<!doctype html><html></html>' },
        { name: 'assets/js/app.js', data: 'x' },
        { name: 'server/src/index.js', data: 'x' },
        { name: 'web/dist/index.html', data: '<!doctype html><html></html>' },
      ]),
    );
    assert.equal(mixed.target, null);
    assert.equal(mixed.mixed, true, '混合包应标记 mixed');

    const unknown = detectPackageTarget(buildZip([{ name: 'README.md', data: '# hi' }]));
    assert.equal(unknown.target, null);
    assert.equal(unknown.mixed, false);
  });

  it('T02 AI站升级包校验：full/数据库/.env/runtime/node_modules 一律拒绝，正常 update 包通过', () => {
    const ok = inspectAisiteUpgradePackage(openZip(aisiteUpdateZip()));
    assert.equal(ok.packageType, 'update');
    assert.ok(ok.files.some((f) => f.rel === 'server/src/index.js'));

    assert.throws(
      () =>
        inspectAisiteUpgradePackage(
          openZip(aisiteUpdateZip([], { packageType: 'full', containsDatabase: true })),
        ),
      /升级包/,
      '完整包应被拒绝',
    );
  });

  it('T02b 非法路径逐项拒绝（database/.env/runtime/node_modules/.deploy）', () => {
    const cases = [
      [{ name: 'server/data/app.db', data: 'db' }, /升级包/],
      [{ name: 'server/data/other.db', data: 'db' }, /升级包/],
      [{ name: 'server/.env', data: 'PORT=3001' }, /升级包/],
      [{ name: 'runtime/node.exe', data: 'bin' }, /升级包/],
      [{ name: 'server/node_modules/x/index.js', data: 'x' }, /升级包/],
      [{ name: '.deploy/snapshots/a', data: 'x' }, /升级包/],
    ];
    for (const [entry, pattern] of cases) {
      assert.throws(
        () => inspectAisiteUpgradePackage(openZip(aisiteUpdateZip([entry]))),
        pattern,
        `应拒绝 ${entry.name}`,
      );
    }
  });

  /* ------------------------------ 上传 / 自动识别 ------------------------------ */

  it('T03 上传 auto：AI站包识别为 aisite，主站包识别为 site', async () => {
    const aiJob = await uploadZip(admin, aisiteUpdateZip(), { target: 'auto', name: 'aisite-update.zip' });
    assert.equal(aiJob.code, 0, `AI站包上传失败：${aiJob.message}`);
    assert.equal(aiJob.data.target, 'aisite');
    assert.equal(aiJob.data.targetLabel, 'AI站');
    assert.equal(aiJob.data.requiresRestart, true, 'AI站任务 requiresRestart 应为 true');
    assert.equal(aiJob.data.detectedTarget, 'aisite');
    assert.ok(aiJob.data.files.some((f) => f.rel === 'server/src/index.js'));
    assert.equal(aiJob.data.packageType, 'update');

    const siteJob = await uploadZip(admin, siteRootZip(), { target: 'auto', name: 'site-update.zip' });
    assert.equal(siteJob.code, 0, `主站包上传失败：${siteJob.message}`);
    assert.equal(siteJob.data.target, 'site');
    assert.equal(siteJob.data.targetLabel, '主站');
    assert.equal(siteJob.data.requiresRestart, false);
    assert.equal(siteJob.data.detectedTarget, 'site');
  });

  it('T04 显式目标与检测不一致 / 无法识别 / 非法目标 → 400', async () => {
    const aiAsSite = await uploadZip(admin, aisiteUpdateZip(), { target: 'site' });
    assert.equal(aiAsSite.code, 9004, `AI站包选主站应 9004，实际 ${aiAsSite.code}`);
    assert.match(String(aiAsSite.message), /检测到的目标/);

    const siteAsAi = await uploadZip(admin, siteRootZip(), { target: 'aisite' });
    assert.equal(siteAsAi.code, 9004, `主站包选 AI站应 9004，实际 ${siteAsAi.code}`);

    const unknownAuto = await uploadZip(admin, buildZip([{ name: 'README.md', data: 'x' }]), { target: 'auto' });
    assert.equal(unknownAuto.code, 9004);
    assert.match(String(unknownAuto.message), /无法自动识别/);

    const mixedAuto = await uploadZip(
      admin,
      buildZip([
        { name: 'index.html', data: '<!doctype html><html></html>' },
        { name: 'assets/js/app.js', data: 'x' },
        { name: 'server/src/index.js', data: 'x' },
        { name: 'web/dist/index.html', data: '<!doctype html><html></html>' },
      ]),
      { target: 'auto' },
    );
    assert.equal(mixedAuto.code, 9004);
    assert.match(String(mixedAuto.message), /无法自动识别/);

    const badTarget = await uploadZip(admin, siteRootZip(), { target: 'foo' });
    assert.equal(badTarget.code, 9004);

    const badAi = await uploadZip(
      admin,
      aisiteUpdateZip([{ name: 'server/data/app.db', data: 'db' }]),
      { target: 'auto' },
    );
    assert.equal(badAi.code, 9004, '含现场数据库的包应拒绝');
    assert.match(String(badAi.message), /升级包/);
  });

  /* ------------------------------ 主站 public/ 前缀 ------------------------------ */

  it('T05 主站 public/ 前缀：files 去掉前缀、辅助/受保护进 skipped，可部署与回滚', async () => {
    const job = await uploadZip(admin, sitePublicPrefixZip(), { target: 'auto', name: 'site-public.zip' });
    assert.equal(job.code, 0, `上传 public 前缀包失败：${job.message}`);
    assert.equal(job.data.target, 'site');
    assert.equal(job.data.publicPrefix, true);
    const files = job.data.files.map((f) => f.rel);
    assert.ok(files.includes('index.html'), `files 应含去掉前缀的 index.html：${files.join(',')}`);
    assert.ok(files.includes('assets/js/app.js'), `files 应含去掉前缀的 app.js：${files.join(',')}`);
    assert.ok(!files.some((r) => r.startsWith('public/')), 'files 不应保留 public/ 前缀');
    const skippedNames = job.data.skipped.map((s) => s.name);
    assert.ok(
      skippedNames.includes('manifest.json') || skippedNames.includes('apply-on-server.ps1'),
      `包根辅助文件应进 skipped：${skippedNames.join(',')}`,
    );
    assert.ok(skippedNames.includes('data/content.js'), '受保护路径应进 skipped');

    const apply = await admin.post(`/api/site/deploy/jobs/${job.data.id}/apply`);
    assert.equal(apply.code, 0, `部署 public 前缀包失败：${apply.message}`);
    assert.equal(apply.data.status, 'success');
    assert.equal(apply.data.restarting, undefined, '主站部署不应返回 restarting');
    assert.equal(readText(path.join(SITE_ROOT, 'index.html')), '<!doctype html><html><body>public v2</body></html>');
    assert.match(readText(path.join(SITE_ROOT, 'assets/js/app.js')) || '', /public-v2/);
    assert.equal(fs.existsSync(path.join(SITE_ROOT, 'public')), false, '不应在站点根下产生 public/ 目录');

    const rb = await admin.post(`/api/site/deploy/jobs/${job.data.id}/rollback`);
    assert.equal(rb.code, 0, `回滚失败：${rb.message}`);
    assert.equal(rb.data.status, 'rolled_back');
    assert.equal(readText(path.join(SITE_ROOT, 'index.html')), '<!doctype html><html><body>site v1</body></html>');
    assert.match(readText(path.join(SITE_ROOT, 'assets/js/app.js')) || '', /site-v1/);
  });

  /* ------------------------------ AI站：异步 apply / 状态恢复 ------------------------------ */

  it('T06 AI站 apply：测试模式返回 running + restarting；状态文件可被 reconcile 回写 DB', async () => {
    const upload = await uploadZip(admin, aisiteUpdateZip(), { target: 'auto', name: 'aisite-apply.zip' });
    assert.equal(upload.code, 0, `上传 AI站包失败：${upload.message}`);
    const jobId = upload.data.id;

    const apply = await admin.post(`/api/site/deploy/jobs/${jobId}/apply`);
    assert.equal(apply.code, 0, `AI站 apply 失败：${apply.message}`);
    assert.equal(apply.data.status, 'running', 'AI站 apply 应返回 running（异步）');
    assert.equal(apply.data.restarting, true, 'AI站 apply 应返回 restarting=true');
    assert.equal(apply.data.testMode, true, '测试模式应标记 testMode=true');

    const running = await admin.get(`/api/site/deploy/jobs/${jobId}`);
    assert.equal(running.data.status, 'running');
    assert.equal(running.data.requiresRestart, true);

    // 模拟 worker 完成：写最终状态文件 → 详情/列表应 reconcile 回 DB
    const jobsDir = path.join(AISITE_DEPLOY_DIR, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    const statusPath = path.join(jobsDir, `${jobId}.status.json`);
    const backupDir = path.join(AISITE_DEPLOY_DIR, 'fake-backup');
    const snapshot = { dir: path.join(AISITE_DEPLOY_DIR, 'fake-snapshot', 'files'), count: 2, bytes: 123 };
    fs.writeFileSync(
      statusPath,
      JSON.stringify(
        {
          jobId,
          mode: 'deploy',
          state: 'success',
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          workerPid: null,
          backupDir,
          snapshot,
          log: ['2026-11-24 10:00:00 [ok] worker 部署成功测试'],
        },
        null,
        2,
      ),
      'utf8',
    );

    const done = await admin.get(`/api/site/deploy/jobs/${jobId}`);
    assert.equal(done.data.status, 'success', `reconcile 后应为 success，实际 ${done.data.status}`);
    assert.match(done.data.log, /worker 部署成功测试/, 'worker 日志应回写 DB log');
    assert.equal(done.data.backupDir, backupDir, 'backupDir 应回写');
    assert.ok(done.data.finishedAt, 'finishedAt 应回写');
    assert.equal(done.data.worker.state, 'success');

    const list = await admin.get('/api/site/deploy/jobs?limit=50');
    const listed = list.data.items.find((j) => j.id === jobId);
    assert.ok(listed, '任务列表应包含该任务');
    assert.equal(listed.status, 'success');

    // 回滚：成功任务 → 异步 running → 模拟 worker rolled_back → reconcile
    const rb = await admin.post(`/api/site/deploy/jobs/${jobId}/rollback`);
    assert.equal(rb.code, 0, `AI站回滚失败：${rb.message}`);
    assert.equal(rb.data.status, 'running');
    assert.equal(rb.data.restarting, true);
    fs.writeFileSync(
      statusPath,
      JSON.stringify(
        {
          jobId,
          mode: 'rollback',
          state: 'rolled_back',
          finishedAt: new Date().toISOString(),
          workerPid: null,
          backupDir,
          snapshot,
          log: ['worker 回滚完成测试'],
        },
        null,
        2,
      ),
      'utf8',
    );
    const rolled = await admin.get(`/api/site/deploy/jobs/${jobId}`);
    assert.equal(rolled.data.status, 'rolled_back', `reconcile 后应为 rolled_back，实际 ${rolled.data.status}`);

    // 清理模拟状态，避免影响后续
    try {
      fs.rmSync(statusPath, { force: true });
    } catch {
      /* ignore */
    }
  });

  /* ------------------------------ 工具/worker 单元 ------------------------------ */

  it('T07 tools/deployer runDeploy：assumeStopped 跳过停服、port 覆盖、返回 snapshot/backupDir', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisite-core-'));
    try {
      const zip = openZip(
        buildZip([
          { name: 'server/src/marker.js', data: "export const marker = 'deployed';\n" },
          { name: 'README.md', data: '# deployed\n' },
        ]),
      );
      const result = await runDeploy({
        zip,
        manifest: null,
        packageName: 'core-test.zip',
        targetDir: tmpDir,
        options: { assumeStopped: true, port: 32101, restart: false, backup: true },
        log: () => {},
      });
      assert.equal(result.ok, true, `assumeStopped 部署应成功：${result.error || ''}`);
      assert.equal(result.port, 32101, 'port 应被 options.port 覆盖');
      assert.ok(result.backupDir && fs.existsSync(result.backupDir), '应返回并创建 backupDir');
      assert.ok(result.snapshot && result.snapshot.dir, '应返回 snapshot');
      assert.equal(
        readText(path.join(tmpDir, 'server', 'src', 'marker.js')),
        "export const marker = 'deployed';\n",
        '文件应已写入目标目录',
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T08 worker 失败路径：临时 app 目录 + 假 zip（启动失败→自动回滚→status failed）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisite-worker-'));
    try {
      const appDir = path.join(root, 'app');
      fs.mkdirSync(appDir, { recursive: true });
      const zipPath = path.join(root, 'package.zip');
      fs.writeFileSync(
        zipPath,
        buildZip([
          { name: 'deploy-manifest.json', data: JSON.stringify({ product: 'psych-medrecord-assistant', packageType: 'update' }) },
          { name: 'server/src/index.js', data: "console.log('new');\n" },
          { name: 'web/dist/index.html', data: '<!doctype html><html></html>' },
        ]),
      );
      const statusPath = path.join(root, 'status.json');
      const paramsPath = path.join(root, 'params.json');
      fs.writeFileSync(
        paramsPath,
        JSON.stringify({
          jobId: 990001,
          mode: 'deploy',
          appRoot: appDir,
          port: 32102,
          appPid: 999999, // 不存在的进程，避免误杀
          packagePath: zipPath,
          statusPath,
          snapshot: null,
          backupDir: null,
        }),
        'utf8',
      );

      const status = await runWorker(paramsPath);
      assert.equal(status.state, 'failed', '缺少启动脚本时应为 failed');
      assert.ok(status.error, '应记录失败原因');
      assert.ok(Array.isArray(status.log) && status.log.length > 0, '应有日志');
      const onDisk = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
      assert.equal(onDisk.state, 'failed');
      assert.ok(onDisk.finishedAt, '应有 finishedAt');
      // 写入的文件已被自动回滚（新增文件应删除）
      assert.equal(fs.existsSync(path.join(appDir, 'server', 'src', 'index.js')), false, '新增文件应被回滚删除');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
