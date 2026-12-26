/**
 * 更新中心（/site/deploy）——站点更新包的上传 / 部署 / 回滚（仅管理员）。
 *
 * 后端契约（server/src/services/site/deployService.js）：
 *   GET  /api/site/deploy/meta              → 开关 / 目标(targetLabels) / 体积上限 / 受保护路径 / 健康检查 / aisite 元信息
 *   GET  /api/site/deploy/jobs?limit=50     → { items: Job[] }
 *   GET  /api/site/deploy/jobs/:id          → Job + files / skipped / packageInfo
 *   POST /api/site/deploy/upload            → multipart(file, target=auto|site|aisite, note)，仅暂存，不动站点
 *   POST /api/site/deploy/jobs/:id/apply    → 主站同步完成；AI站异步重启（job running，请求可能断连）
 *   POST /api/site/deploy/jobs/:id/rollback → 主站同步；AI站同样异步 running + 重启服务
 *
 * 双目标：
 *   - 主站（site）：静态文件部署，写文件 + 健康检查，无需重启服务；
 *   - AI站（aisite）：完整应用更新，部署/回滚会停服备份、重启服务并健康检查，失败自动回滚；
 *     升级期间服务短暂不可用（约 10–60 秒），前端每 5 秒轮询任务状态，最多 3 分钟。
 *   上传时可「自动识别」（默认）由后端按 zip 内容判定目标，也可显式选主站/AI站做校验/纠错。
 *
 * 流程：上传 → 校验（zip 路径安全 / 受保护路径跳过 / 单文件大小 / JS·JSON·HTML 语法）
 *       → 备份将被覆盖的原文件（站点同级 backup 目录）→ 原子写入 → 健康检查
 *       → 任一步失败自动回滚到部署前；成功后仍可手动回滚。
 *
 * 交互约定：
 *   - 部署 / 回滚必须二次确认；AI站额外明确提示「会停服并重启服务」；
 *   - 失败时把后端 message 原样展示（client 拦截器 toast + 本页 Alert，不改写不截断）；
 *   - 所有写操作成功后刷新任务列表；
 *   - 权限：路由由 RequireAdmin 守卫，editor 不可见；后端 requireAdmin 再兜一层。
 *   - Chrome 90 兼容：不使用 Object.hasOwn / Array.prototype.at / findLast / structuredClone。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import LinearProgress from '@mui/material/LinearProgress';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import CloudUploadIcon from '@mui/icons-material/CloudUpload';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestoreIcon from '@mui/icons-material/Restore';
import SystemUpdateAltIcon from '@mui/icons-material/SystemUpdateAlt';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { siteApi } from '../api/site';
import { notify } from '../api/notify';
import LoadingState from '../components/LoadingState';
import { useApi } from '../hooks/useApi';
import type { SiteDeployJob, SiteDeployJobDetail } from '../types';
import {
  deployStatusLabel,
  deployTargetLabel,
  formatBytes,
  formatDateTime,
  isAisiteTarget,
  shortSha,
} from '../utils/siteFormat';

/** 等宽字体（与其它页面一致，用于路径 / sha / 日志） */
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/** Chip 支持的颜色（供状态映射函数复用） */
type ChipColor = 'default' | 'primary' | 'secondary' | 'error' | 'info' | 'success' | 'warning';

/** 任务状态 → Chip 颜色 */
function statusChipColor(status?: string | null): ChipColor {
  switch (status) {
    case 'uploaded':
      return 'info';
    case 'running':
      return 'warning';
    case 'success':
      return 'success';
    case 'failed':
      return 'error';
    case 'rolled_back':
      return 'default';
    default:
      return 'default';
  }
}

/** 可否部署：仅「已上传」与「失败（后端已自动回滚）」可重新部署 */
function canApply(status?: string | null): boolean {
  return status === 'uploaded' || status === 'failed';
}

/** 可否回滚：仅「部署成功」的任务（后端只允许 success 回滚） */
function canRollback(status?: string | null): boolean {
  return status === 'success';
}

/** 更新目标选择：auto=自动识别（默认），site=主站，aisite=AI站 */
type UploadTarget = 'auto' | 'site' | 'aisite';

/** 上传目标下拉选项（区分是否重启服务，避免误操作 AI站） */
const UPLOAD_TARGET_OPTIONS: Array<{ value: UploadTarget; label: string }> = [
  { value: 'auto', label: '自动识别（推荐）' },
  { value: 'site', label: '主站（静态文件，无需重启）' },
  { value: 'aisite', label: 'AI站（完整更新，会停服重启）' },
];

/** AI站重启轮询：间隔 5 秒、最长 3 分钟（覆盖常见 10–60 秒重启窗口） */
const POLL_INTERVAL_MS = 5000;
const POLL_MAX_MS = 3 * 60 * 1000;

/** 任务是否按「需要重启服务」处理：优先后端 requiresRestart，其次 target=aisite */
function jobRequiresRestart(job: SiteDeployJob): boolean {
  if (job.requiresRestart === true) return true;
  return isAisiteTarget(job.target);
}

/** 目标 Chip 颜色：主站=蓝、AI站=橙（提醒会重启） */
function targetChipColor(target?: string | null): ChipColor {
  return isAisiteTarget(target) ? 'warning' : 'primary';
}

/** 网络层失败（断连 / 超时）：AI站重启期间属预期，不作为致命错误 */
function isNetworkFailure(err: unknown): boolean {
  const e = err as { code?: number; message?: string } | null;
  if (!e) return true;
  if (e.code === 0) return true;
  return typeof e.code === 'undefined' && /网络|超时|timeout|network|ECONN/i.test(e.message || '');
}

/** 从后端（可能继续演进的）对象里取第一个非空字符串字段 */
function firstNonEmptyString(
  obj: Record<string, unknown> | null | undefined,
  keys: string[],
): string | null {
  if (!obj) return null;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

/** 轮询状态（AI站升级/回滚期间每 5 秒读一次任务状态） */
interface PollState {
  jobId: number;
  startedAt: number;
  targetLabel: string;
  action: 'apply' | 'rollback';
}

/**
 * 失败任务的日志摘要：取最后 3 行日志（含后端失败原因 / 回滚结论），页面 Alert 原样展示。
 * 完整日志仍可在「详情」弹窗查看。
 */
function jobFailureDetail(job: SiteDeployJob): string {
  const lines = String(job.log || '')
    .split('\n')
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) return `AI站升级失败（#${job.id}）：后端未返回日志，请打开「详情」排查`;
  return `AI站升级失败（#${job.id}）：\n${lines.slice(-3).join('\n')}`;
}

/** 日志行首时间戳（'YYYY-MM-DD HH:mm:ss '），列表概览里去掉以节省空间 */
function stripLogTime(line: string): string {
  return line.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s*/, '');
}

/**
 * 列表「错误概览」：
 *  - failed      → 日志里最后一条含「失败」的行（去掉时间戳），退回最后一行；
 *  - rolled_back → 一句结论；
 *  - running     → 进行中提示；
 *  - 其它        → 空（不渲染）。
 */
function errorSummary(job: SiteDeployJob): string {
  if (job.status === 'failed') {
    const lines = String(job.log || '')
      .split('\n')
      .filter((line) => line.trim().length > 0);
    const failedLines = lines.filter((line) => line.indexOf('失败') >= 0);
    const picked = failedLines.length > 0 ? failedLines[failedLines.length - 1] : lines[lines.length - 1];
    return picked ? stripLogTime(picked) : '部署失败（后端未返回日志）';
  }
  if (job.status === 'rolled_back') return '已回滚到部署前状态';
  if (job.status === 'running') return '部署进行中…';
  return '';
}

/** 键值信息行（标签在左、值在右，值可换行；mono=true 时用等宽字体展示路径 / sha） */
function InfoRow({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.5} alignItems={{ sm: 'baseline' }}>
      <Typography variant="caption" color="text.secondary" sx={{ minWidth: { sm: 112 }, flexShrink: 0 }}>
        {label}
      </Typography>
      <Typography
        variant="body2"
        sx={{
          wordBreak: 'break-all',
          fontFamily: mono ? MONO : undefined,
          fontSize: mono ? 12 : undefined,
        }}
      >
        {value}
      </Typography>
    </Stack>
  );
}

/** 二次确认弹窗状态（部署 / 回滚共用） */
interface ConfirmState {
  title: string;
  text: string;
  confirmText?: string;
  danger?: boolean;
  run: () => Promise<void>;
}

export default function SiteDeployPage() {
  /* ---------------- 元信息 + 任务列表 ---------------- */
  const {
    data: meta,
    loading: metaLoading,
    error: metaError,
    reload: reloadMeta,
  } = useApi(() => siteApi.deploy.meta(), []);
  const {
    data: jobsData,
    loading: jobsLoading,
    error: jobsError,
    reload: reloadJobs,
  } = useApi(() => siteApi.deploy.jobs(50), []);

  const jobs = useMemo(() => jobsData ?? [], [jobsData]);
  const deployEnabled = meta ? meta.enabled !== false : false;
  const maxBytes = meta && meta.maxPackageBytes > 0 ? meta.maxPackageBytes : 0;
  const maxMB = maxBytes > 0 ? Math.round(maxBytes / 1024 / 1024) : 0;

  /** AI站（物理机）元信息：只展示后端确实返回的已知字段（字段名在不同后端版本可能不同） */
  const aisiteMeta = meta && meta.aisite ? meta.aisite : null;
  const aisiteRoot = firstNonEmptyString(aisiteMeta, [
    'rootDir',
    'root',
    'appDir',
    'installDir',
    'deployDir',
    'path',
  ]);
  const aisiteHealth = firstNonEmptyString(aisiteMeta, ['healthUrl', 'health', 'healthCheckUrl']);
  const aisiteRestart = firstNonEmptyString(aisiteMeta, [
    'restartNote',
    'startCommand',
    'restartCommand',
    'serviceName',
  ]);
  const aisiteEnabled = aisiteMeta && typeof aisiteMeta.enabled === 'boolean' ? aisiteMeta.enabled : null;

  /** 全部刷新（顶部「刷新」按钮） */
  const refreshAll = useCallback(async () => {
    await Promise.all([reloadMeta(), reloadJobs()]);
  }, [reloadMeta, reloadJobs]);

  /* ---------------- 上传 ---------------- */
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [uploading, setUploading] = useState(false);
  /** 上传进度 0~100；null 表示未知（没有 total 时退化为不确定进度条） */
  const [progress, setProgress] = useState<number | null>(null);
  /** 上传目标：默认 auto（后端自动识别主站/AI站），显式选择只用于校验/纠错 */
  const [uploadTarget, setUploadTarget] = useState<UploadTarget>('auto');
  /** 最近一次上传任务（展示后端识别结果 target/targetLabel/detectionReason） */
  const [lastUpload, setLastUpload] = useState<SiteDeployJobDetail | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileTooLarge = Boolean(file && maxBytes > 0 && file.size > maxBytes);

  /* ---------------- 确认弹窗 / 操作错误 ---------------- */
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [busy, setBusy] = useState(false);
  /** 后端原始错误 message（上传失败 / 部署失败 / 回滚失败），原样展示 */
  const [actionError, setActionError] = useState<string | null>(null);

  /* ---------------- AI站升级/回滚轮询 ---------------- */
  const [poll, setPoll] = useState<PollState | null>(null);
  const [pollElapsed, setPollElapsed] = useState(0);

  /**
   * AI站异步升级：每 5 秒读取一次任务状态，最多 3 分钟。
   * - 服务重启期间 GET 可能失败（连接被拒/超时），属预期，继续等待；
   * - 轮询到 success / failed / rolled_back 即停止并刷新列表；
   * - failed 时把后端日志里的失败原因原样展示在页面 Alert。
   */
  useEffect(() => {
    if (!poll) return undefined;
    let cancelled = false;
    let timer: number | null = null;

    const tick = async () => {
      if (cancelled) return;
      try {
        const job = await siteApi.deploy.job(poll.jobId, { silentError: true });
        if (cancelled) return;
        if (job.status === 'success' || job.status === 'failed' || job.status === 'rolled_back') {
          setPoll(null);
          await reloadJobs();
          // 注意：setPoll(null) 会触发本 effect 清理（cancelled=true），这属于「轮询正常结束」，
          // 因此这里不能再检查 cancelled，否则最终的成功提示 / 失败日志会被吞掉。
          if (job.status === 'failed') {
            setActionError(jobFailureDetail(job));
            notify(`AI站升级失败（#${job.id}），已自动回滚或需人工处理`, 'error');
          } else if (job.status === 'rolled_back') {
            notify(`AI站已回滚到部署前状态（#${job.id}）`, 'warning');
          } else {
            notify(`AI站升级完成（#${job.id}）`, 'success');
          }
          return;
        }
      } catch {
        // AI站重启期间接口暂时不可达：忽略，继续轮询（超时由下面兜底）
      }
      if (cancelled) return;
      if (Date.now() - poll.startedAt >= POLL_MAX_MS) {
        setPoll(null);
        notify('等待 AI站重启超时（约 3 分钟），请稍后手动刷新任务列表', 'warning');
        await reloadJobs();
        return;
      }
      timer = window.setTimeout(() => {
        void tick();
      }, POLL_INTERVAL_MS);
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [poll, reloadJobs]);

  // 轮询计时展示（每秒刷新「已等待约 X 秒」）
  useEffect(() => {
    if (!poll) {
      setPollElapsed(0);
      return undefined;
    }
    const timer = window.setInterval(() => {
      setPollElapsed(Math.floor((Date.now() - poll.startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [poll]);

  /* ---------------- 详情弹窗 ---------------- */
  const [detailId, setDetailId] = useState<number | null>(null);
  const [detail, setDetail] = useState<SiteDeployJobDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  /** 请求序号：连续打开不同任务时，丢弃过期响应 */
  const detailReqRef = useRef(0);

  async function handleUpload() {
    if (!file) {
      notify('请先选择 zip 更新包', 'warning');
      return;
    }
    if (fileTooLarge) {
      notify(`更新包超过上限 ${formatBytes(maxBytes)}，请压缩后再上传`, 'warning');
      return;
    }
    setActionError(null);
    const form = new FormData();
    form.append('file', file, file.name);
    // target=auto 由后端按包内容自动识别主站/AI站；显式选择用于校验/纠错
    form.append('target', uploadTarget);
    form.append('note', note.trim());
    setUploading(true);
    setProgress(0);
    try {
      const created = await siteApi.deploy.upload(form, (percent) => setProgress(percent));
      setLastUpload(created);
      const targetText = deployTargetLabel(created.target, meta ? meta.targetLabels : null);
      notify(`已上传（识别目标：${targetText}），需点击部署`, 'success');
      setFile(null);
      setNote('');
      setProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await reloadJobs();
    } catch (err) {
      // client 拦截器已 toast 后端 message；这里再留一份页面级 Alert，避免一闪而过
      const e = err as { message?: string };
      setActionError(e?.message || '上传失败');
    } finally {
      setUploading(false);
    }
  }

  /** 打开详情：按 id 拉取完整明细（文件清单 / 跳过路径 / 日志） */
  const openDetail = useCallback(async (id: number) => {
    detailReqRef.current += 1;
    const seq = detailReqRef.current;
    setDetailId(id);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const data = await siteApi.deploy.job(id);
      if (detailReqRef.current === seq) setDetail(data);
    } catch (err) {
      if (detailReqRef.current !== seq) return;
      const e = err as { message?: string };
      setDetailError(e?.message || '任务详情加载失败');
    } finally {
      if (detailReqRef.current === seq) setDetailLoading(false);
    }
  }, []);

  /** 关闭详情：递增序号让在途请求作废，避免关闭后又被回填 */
  function closeDetail() {
    detailReqRef.current += 1;
    setDetailId(null);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
  }

  /** 部署（二次确认）；AI站额外提示会停服重启，并启动重启轮询 */
  function requestApply(job: SiteDeployJob) {
    setActionError(null);
    const needsRestart = jobRequiresRestart(job);
    const targetText = deployTargetLabel(job.target, meta ? meta.targetLabels : null);
    const rollbackHint = '部署成功后仍可在列表点「回滚」恢复部署前状态。';
    setConfirm({
      title: `部署确认 · #${job.id} · ${targetText}`,
      text: needsRestart
        ? `目标：AI站（完整应用更新，部署后会自动重启服务）\n` +
          `将把更新包「${job.packageName || `#${job.id}`}」部署到 AI站：\n` +
          '1. 校验包内容并备份将被覆盖的文件到 AI站备份目录；\n' +
          '2. 替换文件后停止并重启 AI站服务；\n' +
          '3. 健康检查通过才视为成功，失败会自动回滚到部署前。\n\n' +
          '⚠ 升级期间 AI站会短暂停服（通常约 10–60 秒），请避开使用高峰。\n' +
          rollbackHint +
          '\n\n确 定 开 始 升 级 吗？'
        : `目标：主站（静态文件，无需重启服务）\n` +
          `将把更新包「${job.packageName || `#${job.id}`}」部署到主站：\n` +
          '1. 逐项校验（zip 路径安全 / 受保护路径跳过 / 单文件大小 / JS·JSON·HTML 语法）；\n' +
          '2. 备份将被覆盖的原文件到站点同级 backup 目录；\n' +
          '3. 原子写入站点文件；\n' +
          '4. 执行健康检查，失败自动回滚并给出原因。\n\n' +
          rollbackHint +
          '\n\n确 定 部 署 吗？',
      confirmText: needsRestart ? '确认升级并重启' : '确认部署',
      run: async () => {
        let updated: SiteDeployJobDetail | null = null;
        try {
          updated = await siteApi.deploy.apply(job.id, { silentError: needsRestart });
        } catch (err) {
          // AI站重启导致请求断连：属预期（升级已开始），改为轮询任务状态
          if (needsRestart && isNetworkFailure(err)) {
            notify('升级已开始，服务正在重启，请在约 10–60 秒后刷新（正在自动轮询）', 'info');
            setPoll({ jobId: job.id, startedAt: Date.now(), targetLabel: targetText, action: 'apply' });
            return;
          }
          throw err;
        }
        if (updated && updated.status === 'running') {
          notify('升级已开始，服务将重启，请在约 10–60 秒后刷新（正在自动轮询）', 'info');
          setPoll({ jobId: job.id, startedAt: Date.now(), targetLabel: targetText, action: 'apply' });
          return;
        }
        notify(`部署成功（#${updated ? updated.id : job.id}）`, 'success');
        await reloadJobs();
      },
    });
  }

  /** 回滚（二次确认；仅 success 任务可点）；AI站回滚同样会停服重启并轮询 */
  function requestRollback(job: SiteDeployJob) {
    setActionError(null);
    const needsRestart = jobRequiresRestart(job);
    const targetText = deployTargetLabel(job.target, meta ? meta.targetLabels : null);
    setConfirm({
      title: `回滚确认 · #${job.id} · ${targetText}`,
      text: needsRestart
        ? `目标：AI站（回滚后会自动重启服务）\n` +
          `将把部署 #${job.id}（${formatDateTime(job.createdAt)}）的文件恢复为部署前状态：\n` +
          '1. 部署前已存在的文件写回原版本；\n' +
          '2. 本次新增的文件被删除；\n' +
          '3. 回滚后任务状态变为「已回滚」。\n\n' +
          '⚠ 回滚期间 AI站会短暂停服并重启（通常约 10–60 秒），请避开使用高峰。\n\n确 定 回 滚 吗？'
        : `目标：主站（静态文件，无需重启服务）\n` +
          `将把部署 #${job.id}（${formatDateTime(job.createdAt)}）的文件恢复为部署前状态：\n` +
          '1. 部署前已存在的文件写回原版本；\n' +
          '2. 本次新增的文件被删除；\n' +
          '3. 回滚后任务状态变为「已回滚」。\n\n' +
          '确 定 回 滚 吗？',
      confirmText: needsRestart ? '确认回滚并重启' : '确认回滚',
      danger: true,
      run: async () => {
        let updated: SiteDeployJobDetail | null = null;
        try {
          updated = await siteApi.deploy.rollback(job.id, { silentError: needsRestart });
        } catch (err) {
          if (needsRestart && isNetworkFailure(err)) {
            notify('回滚已开始，服务正在重启，请在约 10–60 秒后刷新（正在自动轮询）', 'info');
            setPoll({
              jobId: job.id,
              startedAt: Date.now(),
              targetLabel: targetText,
              action: 'rollback',
            });
            return;
          }
          throw err;
        }
        if (updated && updated.status === 'running') {
          notify('回滚已开始，服务将重启，请在约 10–60 秒后刷新（正在自动轮询）', 'info');
          setPoll({ jobId: job.id, startedAt: Date.now(), targetLabel: targetText, action: 'rollback' });
          return;
        }
        notify(`已回滚到部署前状态（#${updated ? updated.id : job.id}）`, 'success');
        await reloadJobs();
      },
    });
  }

  async function handleConfirm() {
    if (!confirm) return;
    setBusy(true);
    setActionError(null);
    try {
      await confirm.run();
      setConfirm(null);
    } catch (err) {
      // 后端 message 原样保留（如「部署失败已回滚：assets/js/app.js：JS 语法错误：…」）；
      // 弹窗保持打开，便于用户看到原因后取消。失败可能已把任务改为 failed，顺手刷新列表。
      const e = err as { message?: string };
      setActionError(e?.message || '操作失败');
      await reloadJobs();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        alignItems={{ xs: 'flex-start', sm: 'center' }}
        justifyContent="space-between"
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h6" sx={{ fontSize: 18 }}>
            更新中心
          </Typography>
          <Typography variant="caption" color="text.secondary">
            上传主站 / AI站更新包（zip）并一键部署；部署前自动备份，失败自动回滚，成功后仍可手动回滚。仅管理员可用。
          </Typography>
        </Box>
        <Button size="small" startIcon={<RefreshIcon />} onClick={() => void refreshAll()} disabled={jobsLoading || metaLoading}>
          刷新
        </Button>
      </Stack>

      <Alert severity="info" sx={{ mb: 2 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>
          支持目标：主站（院内导航站静态文件） / AI站（本系统完整更新）
        </Typography>
        <Typography variant="caption" component="div">
          ① 主站：上传 → 校验 → 备份将被覆盖文件 → 原子写入 → 健康检查；静态文件无需重启服务，任一步失败自动回滚。
        </Typography>
        <Typography variant="caption" component="div">
          ② AI站：上传 → 校验 → 备份 → 替换应用文件 → 停服并重启服务 → 健康检查；失败自动回滚，升级期间服务约 10–60 秒不可用。
        </Typography>
        <Typography variant="caption" component="div">
          上传时默认「自动识别」包类型；备份写入站点同级 backup 目录，部署成功后也可在任务列表手动回滚。
        </Typography>
      </Alert>

      {/* AI站升级/回滚轮询：服务重启期间 5 秒一次读任务状态，最多 3 分钟 */}
      {poll ? (
        <Alert
          severity="info"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={() => setPoll(null)}>
              停止轮询
            </Button>
          }
        >
          <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
            <CircularProgress size={16} />
            <Typography variant="body2">
              {poll.action === 'rollback' ? 'AI站回滚' : 'AI站升级'}中：服务可能正在重启，正在每 5 秒轮询任务 #
              {poll.jobId}（{poll.targetLabel}）状态，已等待约 {pollElapsed} 秒（最多 3 分钟）…
            </Typography>
          </Stack>
        </Alert>
      ) : null}

      {actionError ? (
        <Alert
          severity="error"
          onClose={() => setActionError(null)}
          sx={{ mb: 2, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
        >
          {actionError}
        </Alert>
      ) : null}

      {meta && meta.enabled === false ? (
        <Alert severity="warning" sx={{ mb: 2 }}>
          更新中心未启用（SITE_DEPLOY_ENABLED=0）：上传 / 部署 / 回滚接口会返回「更新中心未启用」，页面仍可查看历史任务。
        </Alert>
      ) : null}

      {/* 上传 + 元信息 */}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1.15fr) minmax(0, 0.85fr)' },
          gap: 2,
          mb: 2,
          alignItems: 'start',
        }}
      >
        <Card>
          <CardContent>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
              上传更新包
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.75 }}>
              仅支持 zip；上传后先暂存并解析清单，不会立即改动站点。确认清单无误后再点任务列表的「部署」。
            </Typography>

            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,application/zip,application/x-zip-compressed"
              style={{ display: 'none' }}
              onChange={(e) => {
                const next = e.target.files && e.target.files[0] ? e.target.files[0] : null;
                setFile(next);
              }}
            />

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25} alignItems={{ sm: 'center' }}>
              <Button
                size="small"
                variant="outlined"
                startIcon={<AttachFileIcon />}
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading || metaLoading || !deployEnabled}
                sx={{ flexShrink: 0 }}
              >
                选择 zip 文件
              </Button>
              <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                <Typography variant="body2" sx={{ wordBreak: 'break-all' }}>
                  {file ? `${file.name}（${formatBytes(file.size)}）` : '未选择文件'}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {meta
                    ? `体积上限 ${formatBytes(meta.maxPackageBytes)}${maxMB > 0 ? `（${maxMB} MB）` : ''}`
                    : '体积上限加载中…'}
                </Typography>
              </Box>
            </Stack>

            {file && fileTooLarge ? (
              <Alert severity="warning" sx={{ mt: 1.5, py: 0.5 }}>
                更新包体积 {formatBytes(file.size)} 超过上限 {formatBytes(maxBytes)}，请压缩后再上传。
              </Alert>
            ) : null}

            <TextField
              select
              fullWidth
              size="small"
              label="更新目标"
              value={uploadTarget}
              onChange={(e) => setUploadTarget(e.target.value as UploadTarget)}
              helperText="默认自动识别：系统按更新包内容判定主站 / AI站；显式选择用于校验/纠错，选错会被后端拒绝"
              disabled={uploading || metaLoading || !deployEnabled}
              sx={{ mt: 1.5 }}
            >
              {UPLOAD_TARGET_OPTIONS.map((option) => (
                <MenuItem key={option.value} value={option.value}>
                  {option.label}
                </MenuItem>
              ))}
            </TextField>

            <TextField
              fullWidth
              size="small"
              label="备注 note"
              value={note}
              onChange={(e) => setNote(e.target.value.slice(0, 200))}
              placeholder="如：修复首页滚动通知样式"
              helperText={`${note.length} / 200`}
              FormHelperTextProps={{ sx: { textAlign: 'right' } }}
              disabled={uploading || !deployEnabled}
              sx={{ mt: 1.5 }}
            />

            {uploading ? (
              <Box sx={{ mt: 1.5 }}>
                <LinearProgress
                  variant={progress === null ? 'indeterminate' : 'determinate'}
                  value={progress ?? 0}
                  sx={{ height: 6, borderRadius: 1 }}
                />
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                  {progress === null ? '上传中…' : `上传中… ${progress}%`}
                </Typography>
              </Box>
            ) : null}

            <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mt: 1.75, flexWrap: 'wrap' }}>
              <Button
                size="small"
                variant="contained"
                startIcon={uploading ? <CircularProgress size={14} color="inherit" /> : <CloudUploadIcon />}
                onClick={() => void handleUpload()}
                disabled={uploading || !deployEnabled || !file || fileTooLarge}
              >
                {uploading ? '上传中…' : '上传'}
              </Button>
              {!deployEnabled && !metaLoading ? (
                <Typography variant="caption" color="warning.main">
                  更新中心未启用，无法上传
                </Typography>
              ) : (
                <Typography variant="caption" color="text.secondary">
                  上传成功后需在下方任务列表点「部署」才会写入站点
                </Typography>
              )}
            </Stack>

            {/* 上传成功后展示后端识别结果（target / targetLabel / detectionReason） */}
            {lastUpload ? (
              <Alert severity="success" sx={{ mt: 1.5 }} onClose={() => setLastUpload(null)}>
                <Stack spacing={0.25}>
                  <Typography variant="body2">
                    识别结果：{deployTargetLabel(lastUpload.target, meta ? meta.targetLabels : null)}
                    {lastUpload.detectedTarget &&
                    lastUpload.detectedTarget !== lastUpload.target
                      ? `（自动识别到 ${deployTargetLabel(
                          lastUpload.detectedTarget,
                          meta ? meta.targetLabels : null,
                        )}）`
                      : jobRequiresRestart(lastUpload)
                        ? '（部署后会自动重启服务）'
                        : '（静态文件，无需重启服务）'}
                  </Typography>
                  {lastUpload.detectionReason ? (
                    <Typography variant="caption" color="text.secondary">
                      识别依据：{lastUpload.detectionReason}
                    </Typography>
                  ) : null}
                  <Typography variant="caption" color="text.secondary">
                    任务 #{lastUpload.id} 已暂存，需在下方任务列表点「部署」才会写入目标。
                  </Typography>
                </Stack>
              </Alert>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardContent>
            <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1.25 }}>
              <Typography variant="subtitle2">部署元信息</Typography>
              {meta ? (
                meta.enabled ? (
                  <Chip size="small" color="success" label="已启用" />
                ) : (
                  <Chip size="small" color="warning" label="已停用" />
                )
              ) : null}
            </Stack>

            {metaLoading ? (
              <LoadingState loading minHeight={140} />
            ) : metaError ? (
              <Alert
                severity="error"
                action={
                  <Button color="inherit" size="small" onClick={() => void reloadMeta()}>
                    重试
                  </Button>
                }
              >
                {metaError}
              </Alert>
            ) : meta ? (
              <Stack spacing={0.9}>
                <InfoRow
                  label="上传上限"
                  value={`${formatBytes(meta.maxPackageBytes)}${maxMB > 0 ? `（${maxMB} MB）` : ''}`}
                />
                <InfoRow
                  label="部署目标"
                  value={
                    meta.targets.length > 0
                      ? meta.targets.map((target) => deployTargetLabel(target, meta.targetLabels)).join(' / ')
                      : '主站 / AI站'
                  }
                />
                <InfoRow label="自动识别" value="已开启（按更新包内容自动判定目标）" />
                <InfoRow
                  label="健康检查"
                  mono={Boolean(meta.healthUrl)}
                  value={meta.healthUrl || '本地检查（index.html 存在 + 变更文件语法正常）'}
                />
                <InfoRow label="备份目录" value="站点同级 backup（服务端 SITE_BACKUP_DIR）" />

                {/* AI站（物理机）信息：后端 meta.aisite 存在时展示已知字段 */}
                {aisiteMeta ? (
                  <Box>
                    <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                      <Typography variant="caption" color="text.secondary">
                        AI站更新（物理机）
                      </Typography>
                      {aisiteEnabled === true ? <Chip size="small" color="success" label="可用" /> : null}
                      {aisiteEnabled === false ? <Chip size="small" color="default" label="未启用" /> : null}
                    </Stack>
                    <Stack spacing={0.6}>
                      {aisiteRoot ? <InfoRow label="部署路径" value={aisiteRoot} mono /> : null}
                      {aisiteHealth ? <InfoRow label="AI站健康检查" value={aisiteHealth} mono /> : null}
                      {aisiteRestart ? <InfoRow label="重启方式" value={aisiteRestart} mono /> : null}
                      {!aisiteRoot && !aisiteHealth && !aisiteRestart ? (
                        <Typography variant="caption" color="text.secondary">
                          AI站更新已启用，详细参数见服务端配置。
                        </Typography>
                      ) : null}
                    </Stack>
                  </Box>
                ) : null}
                <Box>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                    受保护路径（更新包内命中即跳过，绝不覆盖）
                  </Typography>
                  <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', gap: 0.5 }}>
                    {meta.blacklist.length > 0 ? (
                      meta.blacklist.map((item) => <Chip key={item} size="small" variant="outlined" label={item} />)
                    ) : (
                      <Typography variant="caption" color="text.secondary">
                        —
                      </Typography>
                    )}
                  </Stack>
                </Box>
              </Stack>
            ) : null}
          </CardContent>
        </Card>
      </Box>

      {/* 任务列表 */}
      <Card>
        <CardContent sx={{ p: { xs: 1.5, md: 2 } }}>
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1}
            alignItems={{ sm: 'center' }}
            justifyContent="space-between"
            sx={{ mb: 1.5 }}
          >
            <Box>
              <Typography variant="subtitle2">任务列表</Typography>
              <Typography variant="caption" color="text.secondary">
                共 {jobs.length} 个任务（最近 50 条）；失败原因取自部署日志。
              </Typography>
            </Box>
            <Button size="small" startIcon={<RefreshIcon />} onClick={() => void reloadJobs()} disabled={jobsLoading}>
              刷新列表
            </Button>
          </Stack>

          {jobsError ? (
            <Alert
              severity="error"
              sx={{ mb: 1.5 }}
              action={
                <Button color="inherit" size="small" onClick={() => void reloadJobs()}>
                  重试
                </Button>
              }
            >
              {jobsError}
            </Alert>
          ) : null}

          <LoadingState
            loading={jobsLoading}
            empty={!jobsLoading && !jobsError && jobs.length === 0}
            emptyText="暂无更新任务，先在上方上传一个 zip 更新包"
            onRetry={reloadJobs}
          >
            <TableContainer>
              <Table size="small" sx={{ minWidth: 1280 }}>
                <TableHead>
                  <TableRow>
                    <TableCell width={64}>#</TableCell>
                    <TableCell width={210}>更新包</TableCell>
                    <TableCell width={200}>版本 / 更新内容</TableCell>
                    <TableCell width={150}>目标</TableCell>
                    <TableCell width={140}>状态</TableCell>
                    <TableCell width={110}>操作者</TableCell>
                    <TableCell width={190}>时间</TableCell>
                    <TableCell>错误概览</TableCell>
                    <TableCell width={220} align="right">
                      操作
                    </TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {jobs.map((job) => {
                    const summary = errorSummary(job);
                    const applied = canApply(job.status);
                    const rollbackable = canRollback(job.status);
                    return (
                      <TableRow key={job.id} hover>
                        <TableCell>{job.id}</TableCell>
                        <TableCell>
                          <Typography variant="body2" sx={{ wordBreak: 'break-all' }}>
                            {job.packageName || '—'}
                          </Typography>
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ display: 'block', fontFamily: MONO }}
                          >
                            sha256 {shortSha(job.sha256)}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          {job.version || job.gitSha ? (
                            <Typography
                              variant="caption"
                              sx={{ display: 'block', fontFamily: MONO, color: 'text.secondary' }}
                            >
                              {job.version ? `版本 ${job.version}` : ''}
                              {job.version && job.gitSha ? ' · ' : ''}
                              {job.gitSha ? `提交 ${job.gitSha}` : ''}
                            </Typography>
                          ) : (
                            <Typography variant="caption" color="text.secondary">
                              —
                            </Typography>
                          )}
                          {job.releaseNotes ? (
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              title={job.releaseNotes}
                              sx={{
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                                overflow: 'hidden',
                                mt: 0.25,
                                wordBreak: 'break-word',
                              }}
                            >
                              {job.releaseNotes.replace(/\s+/g, ' ').slice(0, 160)}
                            </Typography>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Chip
                            size="small"
                            color={targetChipColor(job.target)}
                            label={deployTargetLabel(job.target, meta ? meta.targetLabels : null)}
                          />
                          {jobRequiresRestart(job) ? (
                            <Typography
                              variant="caption"
                              color="warning.main"
                              sx={{ display: 'block', mt: 0.25 }}
                            >
                              部署后会自动重启服务
                            </Typography>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Chip size="small" color={statusChipColor(job.status)} label={deployStatusLabel(job.status)} />
                        </TableCell>
                        <TableCell>
                          <Typography variant="caption">{job.actor || '—'}</Typography>
                        </TableCell>
                        <TableCell>
                          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                            创建：{formatDateTime(job.createdAt)}
                          </Typography>
                          {job.finishedAt ? (
                            <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                              完成：{formatDateTime(job.finishedAt)}
                            </Typography>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          {summary ? (
                            <Tooltip title={summary}>
                              <Typography
                                variant="caption"
                                sx={{
                                  color: job.status === 'failed' ? 'error.main' : 'text.secondary',
                                  display: '-webkit-box',
                                  WebkitLineClamp: 2,
                                  WebkitBoxOrient: 'vertical',
                                  overflow: 'hidden',
                                  wordBreak: 'break-word',
                                }}
                              >
                                {summary}
                              </Typography>
                            </Tooltip>
                          ) : (
                            <Typography variant="caption" color="text.secondary">
                              —
                            </Typography>
                          )}
                        </TableCell>
                        <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                          <Button
                            size="small"
                            sx={{ minWidth: 0, px: 1 }}
                            startIcon={<VisibilityIcon fontSize="small" />}
                            onClick={() => void openDetail(job.id)}
                          >
                            详情
                          </Button>
                          <Tooltip
                            title={
                              !deployEnabled
                                ? '更新中心未启用，无法部署'
                                : applied
                                  ? ''
                                  : `当前状态「${deployStatusLabel(job.status)}」不可部署`
                            }
                          >
                            <span>
                              <Button
                                size="small"
                                sx={{ minWidth: 0, px: 1 }}
                                startIcon={<SystemUpdateAltIcon fontSize="small" />}
                                disabled={!applied || !deployEnabled || busy || Boolean(poll)}
                                onClick={() => requestApply(job)}
                              >
                                部署
                              </Button>
                            </span>
                          </Tooltip>
                          <Tooltip title={rollbackable ? '' : '只有「部署成功」的任务可回滚'}>
                            <span>
                              <Button
                                size="small"
                                color="error"
                                sx={{ minWidth: 0, px: 1 }}
                                startIcon={<RestoreIcon fontSize="small" />}
                                disabled={!rollbackable || busy || Boolean(poll)}
                                onClick={() => requestRollback(job)}
                              >
                                回滚
                              </Button>
                            </span>
                          </Tooltip>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          </LoadingState>
        </CardContent>
      </Card>

      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
        提示：部署 / 回滚均需二次确认；主站部署无需重启，AI站部署/回滚会停服重启并自动轮询任务状态（每 5 秒，最多 3 分钟）；
        失败会自动回滚并保留原因；若提示「无权限」说明当前账号角色不足。
        AI站更新若 worker 异常退出，watchdog 会自动尝试拉起服务，服务启动后会把残留 running 任务订正为失败，可查看详情后重新部署。
      </Typography>

      {/* 部署 / 回滚二次确认 */}
      <Dialog open={Boolean(confirm)} onClose={() => (busy ? undefined : setConfirm(null))} fullWidth maxWidth="sm">
        <DialogTitle>{confirm?.title || '确认操作'}</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ whiteSpace: 'pre-wrap' }}>{confirm?.text || ''}</DialogContentText>
          {actionError ? (
            <Alert severity="error" sx={{ mt: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {actionError}
            </Alert>
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(null)} disabled={busy}>
            取消
          </Button>
          <Button
            variant="contained"
            color={confirm?.danger ? 'error' : 'primary'}
            startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined}
            onClick={() => void handleConfirm()}
            disabled={busy}
          >
            {busy ? '处理中…' : confirm?.confirmText || '确定'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 任务详情 */}
      <Dialog open={detailId !== null} onClose={closeDetail} fullWidth maxWidth="lg">
        <DialogTitle>更新任务详情 #{detailId}</DialogTitle>
        <DialogContent dividers>
          {detailLoading ? (
            <LoadingState loading minHeight={220} />
          ) : detailError ? (
            <Alert
              severity="error"
              action={
                <Button
                  color="inherit"
                  size="small"
                  onClick={() => {
                    if (detailId !== null) void openDetail(detailId);
                  }}
                >
                  重试
                </Button>
              }
            >
              {detailError}
            </Alert>
          ) : detail ? (
            <Stack spacing={1.75}>
              <Stack direction="row" spacing={1.25} sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
                <Chip size="small" color={statusChipColor(detail.status)} label={deployStatusLabel(detail.status)} />
                <Chip
                  size="small"
                  color={targetChipColor(detail.target)}
                  label={deployTargetLabel(detail.target, meta ? meta.targetLabels : null)}
                />
                <Typography variant="caption" color="text.secondary">
                  操作者：{detail.actor || '—'}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  创建：{formatDateTime(detail.createdAt)}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  完成：{formatDateTime(detail.finishedAt)}
                </Typography>
              </Stack>

              {detail.worker?.error ? (
                <Alert severity={detail.worker.state === 'failed' ? 'error' : 'warning'} sx={{ whiteSpace: 'pre-wrap' }}>
                  更新进程异常：{detail.worker.error}
                </Alert>
              ) : null}

              {detail.version || detail.gitSha || detail.releaseNotes ? (
                <Box>
                  <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
                    版本与更新内容
                  </Typography>
                  <Stack spacing={0.6}>
                    {detail.version ? <InfoRow label="版本" value={detail.version} mono /> : null}
                    {detail.gitSha ? <InfoRow label="提交" value={detail.gitSha} mono /> : null}
                  </Stack>
                  <Box
                    component="pre"
                    sx={{
                      m: 0,
                      mt: 1,
                      p: 1.25,
                      maxHeight: 220,
                      overflow: 'auto',
                      borderRadius: 1,
                      bgcolor: 'rgba(255,255,255,0.04)',
                      border: '1px solid',
                      borderColor: 'divider',
                      fontFamily: MONO,
                      fontSize: 11,
                      lineHeight: 1.6,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {detail.releaseNotes || '（包内未提供 RELEASE-NOTES.md / UPDATE.txt）'}
                  </Box>
                </Box>
              ) : null}

              {jobRequiresRestart(detail) ? (
                <Alert severity="warning" icon={false} sx={{ py: 0.5 }}>
                  <Typography variant="caption">
                    该任务属于 AI站完整更新：部署 / 回滚会停服并自动重启服务，期间服务短暂不可用（约 10–60 秒）。
                  </Typography>
                </Alert>
              ) : null}

              <Box>
                <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
                  任务信息
                </Typography>
                <Stack spacing={0.6}>
                  <InfoRow
                    label="目标"
                    value={`${deployTargetLabel(detail.target, meta ? meta.targetLabels : null)}${
                      jobRequiresRestart(detail) ? '（部署后需重启服务）' : '（静态文件，无需重启服务）'
                    }`}
                  />
                  {detail.targetLabel &&
                  detail.targetLabel !== deployTargetLabel(detail.target, meta ? meta.targetLabels : null) ? (
                    <InfoRow label="目标标签（后端）" value={detail.targetLabel} />
                  ) : null}
                  {detail.detectedTarget ? (
                    <InfoRow
                      label="自动识别目标"
                      value={deployTargetLabel(detail.detectedTarget, meta ? meta.targetLabels : null)}
                    />
                  ) : null}
                  {detail.detectionReason ? (
                    <InfoRow label="识别依据" value={detail.detectionReason} />
                  ) : null}
                  <InfoRow label="更新包" value={detail.packageName || '—'} />
                  <InfoRow label="包 sha256" value={detail.sha256 ? detail.sha256 : '—'} mono={Boolean(detail.sha256)} />
                  <InfoRow label="备份目录" value={detail.backupDir || '—'} mono />
                  <InfoRow
                    label="包信息"
                    value={
                      detail.packageInfo
                        ? `${detail.packageInfo.name} · ${formatBytes(detail.packageInfo.size)} · sha256 ${shortSha(
                            detail.packageInfo.sha256,
                          )}`
                        : '—（旧任务无包信息）'
                    }
                  />
                </Stack>
              </Box>

              <Divider />

              <Box>
                <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
                  文件清单（{detail.files.length} 个）
                </Typography>
                {detail.files.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    （暂无文件清单）
                  </Typography>
                ) : (
                  <TableContainer sx={{ maxHeight: 240 }}>
                    <Table size="small" stickyHeader sx={{ minWidth: 680 }}>
                      <TableHead>
                        <TableRow>
                          <TableCell>相对路径</TableCell>
                          <TableCell width={100} align="right">
                            大小
                          </TableCell>
                          <TableCell width={120}>是否覆盖</TableCell>
                          <TableCell width={160}>部署前 sha 前 8 位</TableCell>
                          <TableCell width={120} align="right">
                            部署前大小
                          </TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {detail.files.map((item) => (
                          <TableRow key={item.rel} hover>
                            <TableCell>
                              <Typography variant="caption" sx={{ fontFamily: MONO, wordBreak: 'break-all' }}>
                                {item.rel}
                              </Typography>
                            </TableCell>
                            <TableCell align="right">{formatBytes(item.size)}</TableCell>
                            <TableCell>
                              {item.existed === true ? (
                                <Chip size="small" color="warning" variant="outlined" label="覆盖已有" />
                              ) : item.existed === false ? (
                                <Chip size="small" color="success" variant="outlined" label="新增" />
                              ) : (
                                <Typography variant="caption" color="text.secondary">
                                  —
                                </Typography>
                              )}
                            </TableCell>
                            <TableCell>
                              <Typography variant="caption" color="text.secondary" sx={{ fontFamily: MONO }}>
                                {item.beforeSha256 ? shortSha(item.beforeSha256) : '—'}
                              </Typography>
                            </TableCell>
                            <TableCell align="right">
                              <Typography variant="caption" color="text.secondary">
                                {typeof item.beforeSize === 'number' ? formatBytes(item.beforeSize) : '—'}
                              </Typography>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableContainer>
                )}
              </Box>

              <Box>
                <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
                  被跳过的受保护路径（{detail.skipped.length} 个）
                </Typography>
                {detail.skipped.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    无
                  </Typography>
                ) : (
                  <Stack spacing={0.5}>
                    {detail.skipped.map((item) => (
                      <Stack key={item.name} direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
                        <Chip size="small" variant="outlined" label={item.name} />
                        <Typography variant="caption" color="text.secondary">
                          {item.reason}
                        </Typography>
                      </Stack>
                    ))}
                  </Stack>
                )}
              </Box>

              <Box>
                <Typography variant="subtitle2" sx={{ mb: 0.75 }}>
                  部署日志
                </Typography>
                <Box
                  component="pre"
                  sx={{
                    m: 0,
                    p: 1.25,
                    maxHeight: 260,
                    overflow: 'auto',
                    borderRadius: '10px',
                    bgcolor: 'rgba(0,0,0,0.25)',
                    border: '1px solid',
                    borderColor: 'divider',
                    fontSize: 11.5,
                    lineHeight: 1.6,
                    fontFamily: MONO,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {detail.log || '（暂无日志）'}
                </Box>
              </Box>
            </Stack>
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDetail}>关闭</Button>
          {detail && detail.status === 'success' ? (
            <Button
              color="error"
              variant="contained"
              startIcon={<RestoreIcon />}
              disabled={busy || Boolean(poll)}
              onClick={() => {
                const target = detail;
                closeDetail();
                requestRollback(target);
              }}
            >
              回滚到部署前
            </Button>
          ) : null}
        </DialogActions>
      </Dialog>
    </Box>
  );
}
