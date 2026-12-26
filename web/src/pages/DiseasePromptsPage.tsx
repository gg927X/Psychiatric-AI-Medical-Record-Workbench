/**
 * 病种管理（管理员）：一个页面两个 Tab。
 *  A) 病种模板：内置 7 个 + 自定义模板的列表/编辑/新增/删除/恢复默认；
 *  B) 全局提示词：原「系统设置 · 管理员 · 全局提示词」迁移至此（按项目分组，默认显示完整生效内容）。
 *
 * 权限：路由由 RequireAdmin 守卫（App.tsx），侧栏入口仅 admin 可见（AppLayout）；
 * 后端 /api/system/* 另有 requireAdmin 兜底。
 */
import { useSearchParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import ProgressionTemplatesPanel from '../components/ProgressionTemplatesPanel';
import GlobalPromptsPanel from '../components/GlobalPromptsPanel';

/** 页面内 Tab：templates=病种模板（默认），global=全局提示词 */
type DiseaseTab = 'templates' | 'global';

function readTab(params: URLSearchParams): DiseaseTab {
  return params.get('tab') === 'global' ? 'global' : 'templates';
}

export default function DiseasePromptsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = readTab(searchParams);

  function handleTabChange(next: DiseaseTab) {
    // 同步到地址栏，便于从「系统设置」等处深链到指定 Tab / 刷新后保持停留位置
    const params = new URLSearchParams();
    if (next === 'global') params.set('tab', 'global');
    setSearchParams(params, { replace: true });
  }

  return (
    <Box>
      {/* 管理区二级导航：管理中心 / 用户管理 / 公告管理 / 病种管理 */}
      <Box sx={{ mb: 2 }}>
        <Typography variant="h5" sx={{ fontWeight: 700 }}>
          病种管理
        </Typography>
        <Typography variant="caption" color="text.secondary">
          维护病种的识别关键词与病程进展提示词，以及全站生效的全局提示词；仅管理员可见。
        </Typography>
      </Box>

      <Box sx={{ mb: 2, borderBottom: '1px solid', borderColor: 'divider' }}>
        <Tabs
          value={view}
          onChange={(_, next: DiseaseTab) => handleTabChange(next)}
          variant="scrollable"
          scrollButtons={false}
          sx={{ minHeight: 40, '& .MuiTab-root': { minHeight: 40, py: 0.75, px: 1.75 } }}
        >
          <Tab value="templates" label="病种模板" />
          <Tab value="global" label="全局提示词" />
        </Tabs>
      </Box>

      {view === 'templates' ? <ProgressionTemplatesPanel /> : <GlobalPromptsPanel />}
    </Box>
  );
}
