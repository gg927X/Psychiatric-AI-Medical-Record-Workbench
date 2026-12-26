/**
 * 运行状态（/site/status）。
 *
 * 契约：docs/CONSOLE-DESIGN.md 第 5.4 节；实际返回结构见 server/src/services/site/statusService.js。
 * 只读展示：Node 运行时 / 站点目录与 data 文件 / tips 旧服务 / 磁盘 / 计数 / 最近发布 / 最近资源操作。
 * 不展示任何密钥、口令或数据库连接串。
 */
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import RefreshIcon from '@mui/icons-material/Refresh';
import { siteApi } from '../api/site';
import LoadingState from '../components/LoadingState';
import { useApi } from '../hooks/useApi';
import type { ReactNode } from 'react';
import { formatBytes, formatDateTime, formatUptime } from '../utils/siteFormat';

/** 键值行（标签在左、值在右，值可换行） */
function InfoRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.5} alignItems={{ sm: 'baseline' }}>
      <Typography variant="caption" color="text.secondary" sx={{ minWidth: { sm: 110 }, flexShrink: 0 }}>
        {label}
      </Typography>
      <Typography variant="body2" sx={{ wordBreak: 'break-all' }}>
        {value}
      </Typography>
    </Stack>
  );
}

export default function SiteStatusPage() {
  const { data, loading, error, reload } = useApi(() => siteApi.status(), []);
  const status = data;
  const dataFiles = status?.site?.files
    ? Object.keys(status.site.files).map((name) => ({ name, ...status.site.files[name] }))
    : [];
  const diskTotal = status?.disk?.totalBytes ?? 0;
  const diskFree = status?.disk?.freeBytes ?? 0;
  const diskUsed = diskTotal > 0 ? Math.max(diskTotal - diskFree, 0) : 0;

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
            运行状态
          </Typography>
          <Typography variant="caption" color="text.secondary">
            统一后台与站点的运行概况（只读）。服务异常时先看这里，再查看服务端日志。
          </Typography>
        </Box>
        <Button size="small" startIcon={<RefreshIcon />} onClick={() => void reload()} disabled={loading}>
          刷新
        </Button>
      </Stack>

      {error ? <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert> : null}

      <LoadingState loading={loading} error={null} minHeight={320}>
        {status ? (
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' },
              gap: 2,
            }}
          >
            <Card>
              <CardContent>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>
                  Node 运行时
                </Typography>
                <Stack spacing={0.75}>
                  <InfoRow
                    label="应用版本"
                    value={status.app ? `v${status.app.version} · ${status.app.gitSha}` : '—'}
                  />
                  <InfoRow
                    label="构建时间"
                    value={status.app?.buildTime ? formatDateTime(status.app.buildTime) : '—'}
                  />
                  <InfoRow
                    label="数据库版本"
                    value={status.app?.schemaVersion ? `v${status.app.schemaVersion}` : '—'}
                  />
                  <InfoRow label="版本" value={status.node?.version || '—'} />
                  <InfoRow label="运行时长" value={formatUptime(status.node?.uptimeSec)} />
                  <InfoRow
                    label="内存占用"
                    value={typeof status.node?.memoryMB === 'number' ? `${status.node.memoryMB} MB` : '—'}
                  />
                  <InfoRow label="运行环境" value={status.node?.env || '—'} />
                  <InfoRow
                    label="数据库"
                    value={
                      <Typography
                        variant="body2"
                        sx={{
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                          fontSize: 12,
                        }}
                      >
                        {status.node?.dbPath || '—'}
                      </Typography>
                    }
                  />
                </Stack>
              </CardContent>
            </Card>

            <Card>
              <CardContent>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>
                  站点目录
                </Typography>
                <Stack spacing={0.75}>
                  <InfoRow label="站点根" value={status.site?.root || '—'} />
                  <InfoRow
                    label="目录存在"
                    value={
                      status.site?.rootExists ? (
                        <Chip size="small" color="success" label="存在" />
                      ) : (
                        <Chip size="small" color="error" label="不存在" />
                      )
                    }
                  />
                  <InfoRow
                    label="发布开关"
                    value={
                      status.site?.enabled ? (
                        <Chip size="small" color="success" label="已启用" />
                      ) : (
                        <Chip size="small" color="warning" label="已停用" />
                      )
                    }
                  />
                  <InfoRow label="数据目录" value={status.site?.dataDir || '—'} />
                  <InfoRow label="备份目录" value={status.site?.backupDir || '—'} />
                </Stack>
              </CardContent>
            </Card>

            <Card>
              <CardContent>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>
                  发布文件（data/）
                </Typography>
                <Stack spacing={0.75}>
                  {dataFiles.map((file) => (
                    <InfoRow
                      key={file.name}
                      label={file.name}
                      value={
                        file.exists ? (
                          <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flexWrap: 'wrap' }}>
                            <Chip size="small" color="success" label="存在" />
                            <Typography variant="caption" color="text.secondary">
                              {formatBytes(file.size)} · {formatDateTime(file.mtime)}
                            </Typography>
                          </Stack>
                        ) : (
                          <Chip size="small" variant="outlined" label="尚未生成" />
                        )
                      }
                    />
                  ))}
                </Stack>
              </CardContent>
            </Card>

            <Card>
              <CardContent>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>
                  服务与磁盘
                </Typography>
                <Stack spacing={0.75}>
                  <InfoRow
                    label="tips 8002"
                    value={
                      status.services?.tips?.alive ? (
                        <Chip
                          size="small"
                          color="success"
                          label={`存活 · ${status.services.tips.latencyMs} ms`}
                        />
                      ) : (
                        <Chip size="small" color="warning" label="不可达（可能已停用）" />
                      )
                    }
                  />
                  <InfoRow label="磁盘可用" value={formatBytes(diskFree)} />
                  <InfoRow label="磁盘总量" value={formatBytes(diskTotal)} />
                  <InfoRow label="磁盘已用" value={formatBytes(diskUsed)} />
                  <InfoRow
                    label="数据计数"
                    value={
                      status.counts
                        ? `内容 ${status.counts.contents} · 提示 ${status.counts.notes}（待审 ${status.counts.pendingReviews}） · 发布 ${status.counts.releases} · 资源 ${status.counts.assets}`
                        : '—'
                    }
                  />
                </Stack>
              </CardContent>
            </Card>

            <Card sx={{ gridColumn: { xs: 'auto', md: '1 / -1' } }}>
              <CardContent>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>
                  最近一次发布 / 最近资源操作
                </Typography>
                {status.lastRelease ? (
                  <Stack spacing={0.75} sx={{ mb: 2 }}>
                    <InfoRow label="发布编号" value={`#${status.lastRelease.id}`} />
                    <InfoRow label="时间" value={formatDateTime(status.lastRelease.createdAt)} />
                    <InfoRow
                      label="操作者"
                      value={
                        status.lastRelease.actorName || (status.lastRelease.actorId ? `#${status.lastRelease.actorId}` : '—')
                      }
                    />
                    <InfoRow
                      label="文件"
                      value={
                        status.lastRelease.files.length > 0
                          ? status.lastRelease.files.map((f) => f.file).join('、')
                          : '—'
                      }
                    />
                    <InfoRow label="备注" value={status.lastRelease.note || '—'} />
                  </Stack>
                ) : (
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                    暂无发布记录
                  </Typography>
                )}

                <Typography variant="subtitle2" sx={{ mb: 1 }}>
                  最近资源操作
                </Typography>
                {status.recentAssets && status.recentAssets.length > 0 ? (
                  <Stack spacing={0.5}>
                    {status.recentAssets.map((asset) => (
                      <Typography key={`${asset.path}-${asset.createdAt}`} variant="caption" color="text.secondary">
                        {formatDateTime(asset.createdAt)} · {asset.path} · {formatBytes(asset.size)} ·{' '}
                        {asset.actor || '—'}
                      </Typography>
                    ))}
                  </Stack>
                ) : (
                  <Typography variant="body2" color="text.secondary">
                    暂无资源操作记录
                  </Typography>
                )}
              </CardContent>
            </Card>
          </Box>
        ) : null}
      </LoadingState>
    </Box>
  );
}
