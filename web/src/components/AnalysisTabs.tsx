/**
 * 检验检测分析二级导航：检验分析 / 检查分析 / 综合分析。
 * 三个页面共用，切换时保留当前患者上下文。
 */
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import { useNavigate, useSearchParams } from 'react-router-dom';

export type AnalysisTabKey = 'labs' | 'imaging' | 'comprehensive';

export default function AnalysisTabs({
  patientId,
  current,
}: {
  patientId: number;
  current: AnalysisTabKey;
}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const visitId = searchParams.get('visitId');
  const suffix = visitId ? `?visitId=${encodeURIComponent(visitId)}` : '';
  return (
    <Tabs
      value={current}
      onChange={(_, value: AnalysisTabKey) => navigate(`/patients/${patientId}/${value}${suffix}`)}
      sx={{ mb: 1.5, borderBottom: '1px solid', borderColor: 'divider' }}
      aria-label="检验检测分析子栏目"
    >
      <Tab value="labs" label="检验分析" />
      <Tab value="imaging" label="检查分析" />
      <Tab value="comprehensive" label="综合分析" />
    </Tabs>
  );
}
