/**
 * 管理中心（管理员专用首页）。
 *
 * 设计参考：AdminLTE 4（Bootstrap 5 后台模板，MIT）的**信息架构**，不搬它的样式表：
 *   1. 内容页头 = 面包屑 + 标题 + 右侧操作按钮（AdminLTE 的 content-header）；
 *   2. 首屏一排 4 个「指标方块」= small-box：左侧标题 / 大数字 / 右下角图标水印 / 底部「更多信息」条；
 *   3. 中部「近 7 日趋势」与「运行状态」两张卡 = card + card-header + card-body；
 *   4. 底部「最近账号」表格与「公告概况」列表 = 带 header / footer 的卡片（footer 是「查看全部」入口）。
 *
 * 为什么不用它的 CSS / Bootstrap：
 *   本站是深色壁纸 + 玻璃拟态（`theme.ts`），引入 Bootstrap 会把按钮、表格、间距全部推开一套；
 *   这里只借它的**布局语言**（方块指标、卡片分区、页头面包屑），配色与材质继续用本站 token。
 *
 * 权限（三层，缺一不可）：
 *   - 侧栏「管理」分组只对管理员渲染（AppLayout）；
 *   - 本页由 `RequireAdmin` 守卫，普通用户手输 /admin 会被弹回患者列表；
 *   - 数据来自 /api/admin/overview，后端 requireAdmin（非管理员 1005）。
 *
 * 数据隐私：接口只返回聚合数字与账号元信息，**没有任何患者身份信息、密钥或数据库路径**。
 */
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Grid from '@mui/material/Grid';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import AutoAwesomeOutlinedIcon from '@mui/icons-material/AutoAwesomeOutlined';
import CampaignOutlinedIcon from '@mui/icons-material/CampaignOutlined';
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import FolderSharedOutlinedIcon from '@mui/icons-material/FolderSharedOutlined';
import ImageSearchOutlinedIcon from '@mui/icons-material/ImageSearchOutlined';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import PeopleAltOutlinedIcon from '@mui/icons-material/PeopleAltOutlined';
import ScienceOutlinedIcon from '@mui/icons-material/ScienceOutlined';
import SettingsSuggestOutlinedIcon from '@mui/icons-material/SettingsSuggestOutlined';
import VpnKeyOutlinedIcon from '@mui/icons-material/VpnKeyOutlined';
import { adminApi } from '../api/admin';
import { useApi } from '../hooks/useApi';
import LoadingState from '../components/LoadingState';
import type { AdminOverview } from '../types';

/** 指标方块配色：与侧栏各栏 hover 色同一套色相，避免「管理页另起一套颜色」 */
const TINT = {
  users: '96,165,250',
  patients: '52,211,153',
  records: '251,191,36',
  analyses: '167,139,250',
  lab: '251,191,36',
  imaging: '167,139,250',
  announce: '251,146,60',
  key: '34,211,238',
};

const SERIES = [
  { key: 'patients', label: '新增患者', color: 'rgba(52,211,153,0.92)' },
  { key: 'records', label: '生成病历', color: 'rgba(247,201,72,0.92)' },
  { key: 'analyses', label: 'AI 分析', color: 'rgba(167,139,250,0.92)' },
] as const;

/** 千分位整数 */
function fmtInt(n: number): string {
  return Number(n || 0).toLocaleString('zh-CN');
}

/** 体积（只用于展示数据库文件大小） */
function fmtBytes(bytes: number): string {
  if (!bytes) return '—';
  const mb = bytes / 1024 / 1024;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** 本地时间 HH:mm:ss（用于「数据更新于」） */
function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

/** 指标方块（small-box）：标题 + 大数字 + 图标水印 + 底部入口条 */
function StatTile({
  title,
  value,
  hint,
  tint,
  icon,
  to,
  linkText,
}: {
  title: string;
  value: number;
  hint: string;
  tint: string;
  icon: React.ReactNode;
  to: string;
  linkText: string;
}) {
  return (
    <Card sx={{ position: 'relative', overflow: 'hidden', height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* 图标水印：压在右上角，只作装饰，不进读屏 */}
      <Box
        aria-hidden
        sx={{
          position: 'absolute',
          top: -14,
          right: -14,
          width: 92,
          height: 92,
          borderRadius: '50%',
          display: 'grid',
          placeItems: 'center',
          color: `rgba(${tint},0.9)`,
          background: `radial-gradient(circle at 50% 50%, rgba(${tint},0.22) 0%, rgba(${tint},0.04) 62%, transparent 72%)`,
          pointerEvents: 'none',
          '& svg': { fontSize: 40, opacity: 0.55 },
        }}
      >
        {icon}
      </Box>

      <CardContent sx={{ position: 'relative', flexGrow: 1, pr: 9 }}>
        <Typography sx={{ fontSize: 12.5, letterSpacing: 0.3, color: 'rgba(255,255,255,0.7)' }}>
          {title}
        </Typography>
        <Typography
          sx={{
            fontSize: 34,
            fontWeight: 700,
            lineHeight: 1.15,
            mt: 0.5,
            fontVariantNumeric: 'tabular-nums',
            letterSpacing: 0.2,
          }}
        >
          {fmtInt(value)}
        </Typography>
        <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.55)' }}>
          {hint}
        </Typography>
      </CardContent>

      <Box
        component={RouterLink}
        to={to}
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          px: 2,
          py: 0.75,
          borderTop: '1px solid rgba(170,220,235,0.16)',
          background: 'rgba(255,255,255,0.04)',
          color: 'rgba(255,255,255,0.76)',
          textDecoration: 'none',
          fontSize: 12.5,
          transition: 'background-color .18s ease, color .18s ease',
          '&:hover': { background: 'rgba(255,255,255,0.1)', color: '#ffffff' },
          '& svg': { fontSize: 14 },
        }}
      >
        {linkText}
        <NavigateNextIcon />
      </Box>
    </Card>
  );
}

/** 通用卡片壳：header（标题 + 右侧操作）+ body + footer */
function Panel({
  title,
  subtitle,
  action,
  footer,
  children,
  bodySx,
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  bodySx?: object;
}) {
  return (
    <Card sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 1,
          px: 2,
          py: 1.25,
          borderBottom: '1px solid rgba(170,220,235,0.16)',
          background: 'rgba(255,255,255,0.03)',
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Typography sx={{ fontSize: 14, fontWeight: 600, lineHeight: 1.3 }}>{title}</Typography>
          {subtitle ? (
            <Typography sx={{ fontSize: 11.5, color: 'rgba(255,255,255,0.55)', mt: 0.25 }}>
              {subtitle}
            </Typography>
          ) : null}
        </Box>
        {action}
      </Box>

      <Box sx={{ p: 2, flexGrow: 1, minHeight: 0, ...bodySx }}>{children}</Box>

      {footer ? (
        <Box
          sx={{
            px: 2,
            py: 1,
            borderTop: '1px solid rgba(170,220,235,0.16)',
            background: 'rgba(255,255,255,0.03)',
            fontSize: 12.5,
          }}
        >
          {footer}
        </Box>
      ) : null}
    </Card>
  );
}

/** 运行状态里的一行：小图标 + 名称 + 值 */
function RuntimeRow({
  icon,
  tint,
  label,
  value,
  strong,
}: {
  icon: React.ReactNode;
  tint: string;
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <Stack direction="row" alignItems="center" spacing={1.25} sx={{ py: 0.75 }}>
      <Box
        aria-hidden
        sx={{
          width: 28,
          height: 28,
          borderRadius: '8px',
          display: 'grid',
          placeItems: 'center',
          color: `rgba(${tint},0.95)`,
          background: `rgba(${tint},0.14)`,
          border: `1px solid rgba(${tint},0.22)`,
          flexShrink: 0,
          '& svg': { fontSize: 16 },
        }}
      >
        {icon}
      </Box>
      <Typography sx={{ fontSize: 12.5, color: 'rgba(255,255,255,0.66)', flexGrow: 1 }}>
        {label}
      </Typography>
      <Typography
        sx={{
          fontSize: 12.5,
          fontWeight: strong ? 600 : 400,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          color: strong ? '#ffffff' : 'rgba(255,255,255,0.86)',
          textAlign: 'right',
        }}
      >
        {value}
      </Typography>
    </Stack>
  );
}

/** 近 7 日趋势：纯 CSS 柱状图（3 组系列 / 天），无图表库依赖 */
function TrendChart({ trend }: { trend: AdminOverview['trend'] }) {
  const max = Math.max(1, ...trend.flatMap((d) => SERIES.map((s) => d[s.key])));

  return (
    <Box>
      <Stack direction="row" spacing={1.5} sx={{ mb: 1.5, flexWrap: 'wrap', rowGap: 0.5 }}>
        {SERIES.map((s) => (
          <Stack key={s.key} direction="row" spacing={0.5} alignItems="center">
            <Box sx={{ width: 8, height: 8, borderRadius: '2px', background: s.color }} />
            <Typography sx={{ fontSize: 11.5, color: 'rgba(255,255,255,0.62)' }}>{s.label}</Typography>
          </Stack>
        ))}
        <Typography sx={{ fontSize: 11.5, color: 'rgba(255,255,255,0.42)', ml: 'auto' }}>
          近 7 日 · 每日新增
        </Typography>
      </Stack>

      <Box
        sx={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: { xs: 1, md: 1.5 },
          height: 132,
          borderBottom: '1px solid rgba(170,220,235,0.16)',
          pb: 0.5,
        }}
        role="img"
        aria-label={`近 7 日新增趋势：${trend
          .map((d) => `${d.label} 患者${d.patients} 病历${d.records} 分析${d.analyses}`)
          .join('；')}`}
      >
        {trend.map((d) => (
          <Box
            key={d.date}
            sx={{
              flex: 1,
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'flex-end',
              height: '100%',
              gap: 0.75,
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: '3px', height: '100%', width: '100%', justifyContent: 'center' }}>
              {SERIES.map((s) => {
                const v = d[s.key];
                return (
                  <Box
                    key={s.key}
                    title={`${d.date} ${s.label}：${v}`}
                    sx={{
                      width: { xs: 5, md: 7 },
                      height: `${Math.max(3, (v / max) * 100)}%`,
                      borderRadius: '3px 3px 0 0',
                      background: s.color,
                      opacity: v ? 1 : 0.16,
                      transition: 'height .3s ease',
                    }}
                  />
                );
              })}
            </Box>
            <Typography sx={{ fontSize: 11, color: 'rgba(255,255,255,0.55)', fontVariantNumeric: 'tabular-nums' }}>
              {d.label}
            </Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );
}

export default function AdminConsolePage() {
  const { data, loading, error, reload } = useApi(() => adminApi.overview(), []);
  const o = data;

  return (
    <Box>
      {/* 页头：面包屑 + 标题 + 操作（对应 AdminLTE content-header） */}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 2,
          flexWrap: 'wrap',
          mb: 1,
        }}
      >
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 700 }}>
            管理中心
          </Typography>
          <Typography sx={{ fontSize: 12.5, color: 'rgba(255,255,255,0.6)', mt: 0.25 }}>
            系统数据总览与管理员入口，仅管理员账号可见
          </Typography>
        </Box>
        <Stack direction="row" spacing={1} sx={{ pb: 0.5 }}>
          <Button variant="contained" component={RouterLink} to="/users">
            管理用户
          </Button>
          <Button variant="outlined" component={RouterLink} to="/announcements">
            发布公告
          </Button>
        </Stack>
      </Box>
      <LoadingState loading={loading} error={error} onRetry={reload} empty={false}>
        {o ? (
          <Stack spacing={2}>
            {/* ① 指标方块 */}
            <Grid container spacing={2}>
              <Grid item xs={12} sm={6} lg={3}>
                <StatTile
                  title="账号总数"
                  value={o.totals.users}
                  hint={
                    o.today.users > 0
                      ? `今日新增 ${o.today.users} · 管理员 ${o.totals.admins}`
                      : `管理员 ${o.totals.admins} · 今日无新增`
                  }
                  tint={TINT.users}
                  icon={<PeopleAltOutlinedIcon />}
                  to="/users"
                  linkText="更多信息"
                />
              </Grid>
              <Grid item xs={12} sm={6} lg={3}>
                <StatTile
                  title="患者档案"
                  value={o.totals.patients}
                  hint={o.today.patients > 0 ? `今日新增 ${o.today.patients}` : '今日无新增'}
                  tint={TINT.patients}
                  icon={<FolderSharedOutlinedIcon />}
                  to="/patients"
                  linkText="更多信息"
                />
              </Grid>
              <Grid item xs={12} sm={6} lg={3}>
                <StatTile
                  title="生成病历"
                  value={o.totals.records}
                  hint={o.today.records > 0 ? `今日新增 ${o.today.records}` : '今日无新增'}
                  tint={TINT.records}
                  icon={<DescriptionOutlinedIcon />}
                  to="/record"
                  linkText="更多信息"
                />
              </Grid>
              <Grid item xs={12} sm={6} lg={3}>
                <StatTile
                  title="AI 分析记录"
                  value={o.totals.analyses}
                  hint={o.today.analyses > 0 ? `今日新增 ${o.today.analyses}` : '今日无新增'}
                  tint={TINT.analyses}
                  icon={<AutoAwesomeOutlinedIcon />}
                  to="/labs"
                  linkText="更多信息"
                />
              </Grid>
            </Grid>

            {/* ② 趋势 + 运行状态 */}
            <Grid container spacing={2}>
              <Grid item xs={12} lg={8}>
                <Panel
                  title="近 7 日数据增长"
                  subtitle="按创建时间统计，含今天；无数据的日子按 0 补齐"
                  action={
                    <Typography sx={{ fontSize: 11.5, color: 'rgba(255,255,255,0.45)' }}>
                      更新于 {fmtTime(o.runtime.generatedAt)}
                    </Typography>
                  }
                >
                  <TrendChart trend={o.trend} />
                </Panel>
              </Grid>
              <Grid item xs={12} lg={4}>
                <Panel title="系统运行状态" subtitle="只显示连接方式，不显示院内地址与密钥">
                  <RuntimeRow
                    icon={<AutoAwesomeOutlinedIcon />}
                    tint={TINT.analyses}
                    label="大模型调用"
                    value={o.runtime.llmMock ? '离线 Mock' : '真实调用'}
                    strong
                  />
                  <RuntimeRow
                    icon={<ScienceOutlinedIcon />}
                    tint={TINT.lab}
                    label="检验数据通道"
                    value={o.runtime.labFetchMode}
                  />
                  <RuntimeRow
                    icon={<ImageSearchOutlinedIcon />}
                    tint={TINT.imaging}
                    label="影像（RIS）"
                    value={o.runtime.risConfigured ? '已配置' : '未配置'}
                  />
                  <RuntimeRow
                    icon={<VpnKeyOutlinedIcon />}
                    tint={TINT.key}
                    label="已配 Key 账号"
                    value={`${fmtInt(o.totals.usersWithKey)} / ${fmtInt(o.totals.users)}`}
                  />
                  <RuntimeRow
                    icon={<SettingsSuggestOutlinedIcon />}
                    tint={TINT.users}
                    label="数据库体积"
                    value={fmtBytes(o.runtime.dbSizeBytes)}
                  />
                </Panel>
              </Grid>
            </Grid>

            {/* ③ 最近账号 + 公告概况 */}
            <Grid container spacing={2}>
              <Grid item xs={12} lg={7}>
                <Panel
                  title="最近创建的账号"
                  subtitle={`共 ${fmtInt(o.totals.users)} 个账号，其中管理员 ${fmtInt(o.totals.admins)} 个`}
                  bodySx={{ p: 0 }}
                  footer={
                    <Box
                      component={RouterLink}
                      to="/users"
                      sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 0.25,
                        color: 'rgba(255,255,255,0.76)',
                        textDecoration: 'none',
                        '&:hover': { color: '#ffffff', textDecoration: 'underline' },
                      }}
                    >
                      查看全部账号
                      <NavigateNextIcon sx={{ fontSize: 14 }} />
                    </Box>
                  }
                >
                  <Table size="small" aria-label="最近创建的账号">
                    <TableHead>
                      <TableRow>
                        <TableCell>用户ID</TableCell>
                        <TableCell>账号</TableCell>
                        <TableCell>角色</TableCell>
                        <TableCell align="center">Key</TableCell>
                        <TableCell>创建时间</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {o.recentUsers.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} sx={{ textAlign: 'center', color: 'text.secondary', py: 3 }}>
                            暂无账号
                          </TableCell>
                        </TableRow>
                      ) : (
                        o.recentUsers.map((u) => (
                          <TableRow key={u.id} hover>
                            <TableCell
                              sx={{
                                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                                color: 'text.secondary',
                              }}
                            >
                              {u.userNo || '—'}
                            </TableCell>
                            <TableCell>
                              <Typography component="span" sx={{ fontSize: 13 }}>
                                {u.displayName || u.username}
                              </Typography>
                              {u.displayName ? (
                                <Typography
                                  component="span"
                                  sx={{ fontSize: 11.5, color: 'rgba(255,255,255,0.5)', ml: 0.75 }}
                                >
                                  @{u.username}
                                </Typography>
                              ) : null}
                            </TableCell>
                            <TableCell>
                              {u.role === 'admin' ? (
                                <Chip size="small" color="primary" label="管理员" />
                              ) : u.role === 'editor' ? (
                                <Chip size="small" color="warning" label="内容编辑" />
                              ) : (
                                <Chip size="small" variant="outlined" label="普通用户" />
                              )}
                            </TableCell>
                            <TableCell align="center">
                              {u.hasApiKey ? (
                                <Chip size="small" color="success" label="已配置" />
                              ) : (
                                <Chip size="small" color="warning" variant="outlined" label="未配置" />
                              )}
                            </TableCell>
                            <TableCell sx={{ color: 'text.secondary' }}>{u.createdAt}</TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </Panel>
              </Grid>

              <Grid item xs={12} lg={5}>
                <Panel
                  title="公告概况"
                  subtitle={`启用中 ${fmtInt(o.totals.announcementsEnabled)} / 共 ${fmtInt(o.totals.announcements)} 条`}
                  footer={
                    <Box
                      component={RouterLink}
                      to="/announcements"
                      sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 0.25,
                        color: 'rgba(255,255,255,0.76)',
                        textDecoration: 'none',
                        '&:hover': { color: '#ffffff', textDecoration: 'underline' },
                      }}
                    >
                      管理公告
                      <NavigateNextIcon sx={{ fontSize: 14 }} />
                    </Box>
                  }
                >
                  {o.recentAnnouncements.length === 0 ? (
                    <Stack alignItems="center" spacing={1} sx={{ py: 4, color: 'rgba(255,255,255,0.55)' }}>
                      <CampaignOutlinedIcon sx={{ fontSize: 30, opacity: 0.55 }} />
                      <Typography sx={{ fontSize: 12.5 }}>还没有公告，可在「公告管理」发布</Typography>
                    </Stack>
                  ) : (
                    <Stack divider={<Box sx={{ height: '1px', background: 'rgba(170,220,235,0.12)' }} />}>
                      {o.recentAnnouncements.map((a) => (
                        <Box key={a.id} sx={{ py: 1, minWidth: 0 }}>
                          <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mb: 0.25 }}>
                            {a.level === 'important' ? (
                              <Chip
                                size="small"
                                label="重要"
                                sx={{
                                  background: 'rgba(247,201,72,0.18)',
                                  border: '1px solid rgba(247,201,72,0.4)',
                                  color: '#ffe9a6',
                                }}
                              />
                            ) : (
                              <Chip
                                size="small"
                                label="通知"
                                sx={{
                                  background: 'rgba(50,145,180,0.2)',
                                  border: '1px solid rgba(170,220,235,0.3)',
                                  color: '#cfeaf5',
                                }}
                              />
                            )}
                            {!a.enabled ? <Chip size="small" variant="outlined" label="已停用" /> : null}
                            <Typography sx={{ fontSize: 11.5, color: 'rgba(255,255,255,0.45)', ml: 'auto' }}>
                              {a.updatedAt}
                            </Typography>
                          </Stack>
                          <Typography
                            sx={{
                              fontSize: 13,
                              lineHeight: 1.4,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {a.title}
                          </Typography>
                        </Box>
                      ))}
                    </Stack>
                  )}
                </Panel>
              </Grid>
            </Grid>

            {/* ④ 其他模块计数（AdminLTE info-box 的横排形态） */}
            <Panel title="模块数据量" subtitle="全库统计，不含任何患者身份信息">
              <Grid container spacing={2}>
                {[
                  { label: '检验报告', value: o.totals.labReports, icon: <ScienceOutlinedIcon />, tint: TINT.lab },
                  { label: '影像报告', value: o.totals.imagingReports, icon: <ImageSearchOutlinedIcon />, tint: TINT.imaging },
                  { label: '启用公告', value: o.totals.announcementsEnabled, icon: <CampaignOutlinedIcon />, tint: TINT.announce },
                  { label: '已配 Key 账号', value: o.totals.usersWithKey, icon: <VpnKeyOutlinedIcon />, tint: TINT.key },
                ].map((it) => (
                  <Grid key={it.label} item xs={6} md={3}>
                    <Stack direction="row" spacing={1.25} alignItems="center">
                      <Box
                        aria-hidden
                        sx={{
                          width: 38,
                          height: 38,
                          borderRadius: '10px',
                          display: 'grid',
                          placeItems: 'center',
                          color: `rgba(${it.tint},0.95)`,
                          background: `rgba(${it.tint},0.13)`,
                          border: `1px solid rgba(${it.tint},0.24)`,
                          flexShrink: 0,
                          '& svg': { fontSize: 19 },
                        }}
                      >
                        {it.icon}
                      </Box>
                      <Box sx={{ minWidth: 0 }}>
                        <Typography sx={{ fontSize: 20, fontWeight: 700, lineHeight: 1.15, fontVariantNumeric: 'tabular-nums' }}>
                          {fmtInt(it.value)}
                        </Typography>
                        <Typography sx={{ fontSize: 11.5, color: 'rgba(255,255,255,0.58)' }}>{it.label}</Typography>
                      </Box>
                    </Stack>
                  </Grid>
                ))}
              </Grid>
            </Panel>
          </Stack>
        ) : null}
      </LoadingState>
    </Box>
  );
}
