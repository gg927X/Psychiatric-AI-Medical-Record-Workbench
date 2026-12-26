/**
 * 影像 AI 分析结果的五大板块渲染器。
 *
 * 为什么抽成共用组件：单份解读卡片与综合评估弹窗展示的是**同一套 schema**（后端用
 * 单一 zod schema 覆盖 single / comprehensive），如果各写一份渲染，排序规则、配色、
 * 兜底文案迟早会漂移成两套。这里只做"给定 result 怎么显示"，不关心数据从哪来。
 */
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type {
  ImagingAiResult,
  ImagingPriority,
  ImagingRiskLevel,
  ImagingSeverity,
} from '../types';
import { PRIORITY_ORDER, SEVERITY_ORDER } from '../utils/imagingText';

/** 严重程度 → 左侧竖条 / 文字颜色（暗色下用低饱和底 + 高对比文字，避免大面积红底刺眼） */
const SEVERITY_COLOR: Record<ImagingSeverity, string> = {
  urgent: '#ff6b6b',
  attention: '#ffb74d',
  normal: '#4ade80',
};

/** 严重程度中文标签 */
const SEVERITY_LABEL: Record<ImagingSeverity, string> = {
  urgent: '需优先关注',
  attention: '需关注',
  normal: '大致正常',
};

/** 检查优先级中文标签 */
const PRIORITY_LABEL: Record<ImagingPriority, string> = {
  urgent: '尽快',
  soon: '近期',
  routine: '常规',
};

/** 风险等级 → 颜色 */
const RISK_COLOR: Record<ImagingRiskLevel, string> = {
  critical: '#ff6b6b',
  warning: '#ffb74d',
  info: '#3291b4',
};

/** 板块标题 */
function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <Typography variant="subtitle2" sx={{ mb: 0.75, color: 'text.primary', letterSpacing: 0.3 }}>
      {children}
    </Typography>
  );
}

/** 空内容兜底文案（不能留白，否则医生会以为是加载失败） */
function EmptyHint({ children }: { children: ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ pl: 1 }}>
      {children}
    </Typography>
  );
}

export interface ImagingAnalysisSectionsProps {
  result: ImagingAiResult;
  /** 点击「来源」Chip 时跳回该份报告（预览模式或综合弹窗中可能不传） */
  onJumpReport?: (reportId: number) => void;
}

export default function ImagingAnalysisSections({
  result,
  onJumpReport,
}: ImagingAnalysisSectionsProps) {
  const findings = [...(result.keyFindings || [])].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  );
  const exams = [...(result.suggestedExams || [])].sort(
    (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority],
  );
  const followUp = result.followUpPlan || { interval: '', items: [], note: '' };

  return (
    <Stack spacing={1.75}>
      {/* 顶部一句话结论（结构容错后 headline 可能为空串，此时不渲染空标题） */}
      {result.headline ? (
        <Box>
          <Typography
            variant="h6"
            sx={{
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
            title={result.headline}
          >
            {result.headline}
          </Typography>
        </Box>
      ) : null}

      {/* 一、影像要点归纳 */}
      <Box>
        <SectionTitle>一、影像要点归纳</SectionTitle>
        <Stack spacing={0.75}>
          {findings.length === 0 ? (
            <EmptyHint>未提取到明确的影像要点（模型未给出可引用原文的依据）。</EmptyHint>
          ) : (
            findings.map((finding, index) => (
              <Box
                // eslint-disable-next-line react/no-array-index-key
                key={`${finding.statement}-${index}`}
                sx={{
                  pl: 1.25,
                  borderLeft: `3px solid ${SEVERITY_COLOR[finding.severity]}`,
                  background: 'rgba(255,255,255,0.03)',
                  borderRadius: 1,
                  py: 0.75,
                  pr: 1,
                }}
              >
                <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap">
                  <Chip
                    size="small"
                    variant="outlined"
                    label={SEVERITY_LABEL[finding.severity]}
                    sx={{ color: SEVERITY_COLOR[finding.severity], borderColor: 'divider' }}
                  />
                  {finding.location ? (
                    <Typography variant="caption" color="text.secondary">
                      {finding.location}
                    </Typography>
                  ) : null}
                  {(finding.sourceReportIds || []).map((id) => (
                    <Chip
                      key={id}
                      size="small"
                      variant="outlined"
                      label={`来源报告 #${id}`}
                      onClick={onJumpReport ? () => onJumpReport(id) : undefined}
                      sx={{ cursor: onJumpReport ? 'pointer' : 'default' }}
                    />
                  ))}
                </Stack>
                <Typography variant="body2" sx={{ mt: 0.5, whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>
                  {finding.statement}
                </Typography>
              </Box>
            ))
          )}
        </Stack>
      </Box>

      {/* 二、与精神科用药的相关性提示 */}
      <Box>
        <SectionTitle>二、与精神科用药的相关性提示</SectionTitle>
        {(result.psychiatricRelevance || []).length === 0 ? (
          <EmptyHint>未发现明确的用药相关性提示（模型未给出依据）。</EmptyHint>
        ) : (
          <Stack spacing={0.75}>
            {result.psychiatricRelevance.map((item) => (
              <Box key={item.topic}>
                <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap">
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {item.topic}
                  </Typography>
                  {item.confidence === 'low' ? (
                    <Chip size="small" variant="outlined" label="依据有限" />
                  ) : null}
                </Stack>
                <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>
                  {item.detail}
                </Typography>
                {item.relatedMedication ? (
                  <Typography variant="caption" color="text.secondary">
                    相关用药：{item.relatedMedication}
                  </Typography>
                ) : null}
              </Box>
            ))}
          </Stack>
        )}
      </Box>

      {/* 三、建议进一步检查 */}
      <Box>
        <SectionTitle>三、建议进一步检查</SectionTitle>
        {exams.length === 0 ? (
          <EmptyHint>暂无进一步检查建议。</EmptyHint>
        ) : (
          <Stack spacing={0.5}>
            {exams.map((exam, index) => (
              <Stack
                // eslint-disable-next-line react/no-array-index-key
                key={`${exam.item}-${index}`}
                direction="row"
                spacing={0.75}
                alignItems="flex-start"
              >
                <Chip
                  size="small"
                  variant="outlined"
                  label={PRIORITY_LABEL[exam.priority]}
                  color={exam.priority === 'urgent' ? 'warning' : 'default'}
                  sx={{ flexShrink: 0, mt: 0.25 }}
                />
                <Typography variant="body2" sx={{ lineHeight: 1.8 }}>
                  {exam.item}
                  {exam.timing ? `（${exam.timing}）` : ''}：{exam.reason}
                </Typography>
              </Stack>
            ))}
          </Stack>
        )}
      </Box>

      {/* 四、随访建议 */}
      <Box>
        <SectionTitle>四、随访建议</SectionTitle>
        <Typography variant="body2" sx={{ lineHeight: 1.8 }}>
          间隔：{followUp.interval || '按临床判断'}
        </Typography>
        {followUp.items?.length ? (
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {followUp.items.map((item, index) => (
              <Typography
                // eslint-disable-next-line react/no-array-index-key
                key={`${item}-${index}`}
                component="li"
                variant="body2"
                sx={{ lineHeight: 1.8 }}
              >
                {item}
              </Typography>
            ))}
          </Box>
        ) : null}
        {followUp.note ? (
          <Typography variant="caption" color="text.secondary">
            备注：{followUp.note}
          </Typography>
        ) : null}
      </Box>

      {/* 五、风险提示：即使为空也要显示板块——五个板块固定齐全，
          医生才不会因为「少了一块」怀疑内容被截断（QA 缺陷 D5） */}
      <Box>
        <SectionTitle>五、风险提示</SectionTitle>
        {(result.riskAlerts || []).length === 0 ? (
          <EmptyHint>本次未发现需要特别警示的风险点。</EmptyHint>
        ) : (
          <Stack spacing={0.75}>
            {(result.riskAlerts || []).map((alert, index) => (
              <Box
                // eslint-disable-next-line react/no-array-index-key
                key={`${alert.text}-${index}`}
                sx={{
                  pl: 1.25,
                  borderLeft: `3px solid ${RISK_COLOR[alert.level]}`,
                  background: 'rgba(255,255,255,0.03)',
                  borderRadius: 1,
                  py: 0.75,
                  pr: 1,
                }}
              >
                <Typography variant="body2" sx={{ lineHeight: 1.8 }}>
                  {alert.text}
                </Typography>
              </Box>
            ))}
          </Stack>
        )}
      </Box>

      {/* 覆盖说明（仅综合评估） */}
      {result.coverage ? (
        <>
          <Divider />
          <Typography variant="body2" color="text.secondary">
            覆盖说明：共 {result.coverage.totalReportCount} 份报告，本次纳入{' '}
            {result.coverage.consideredReportCount} 份
            {result.coverage.omittedReportCount
              ? `，另有 ${result.coverage.omittedReportCount} 份未纳入`
              : ''}
            {result.coverage.omittedReason ? `（${result.coverage.omittedReason}）` : ''}
          </Typography>
        </>
      ) : null}

      {/* 局限性 */}
      {(result.limitations || []).length > 0 ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', lineHeight: 1.7 }}>
          局限性：{result.limitations.join('；')}
        </Typography>
      ) : null}
    </Stack>
  );
}
