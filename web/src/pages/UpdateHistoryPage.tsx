/**
 * 更新历史一级栏目：展示每个版本中用户可直接感知的变化。
 */
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import UpdateHistoryCard from '../components/UpdateHistoryCard';

export default function UpdateHistoryPage() {
  return (
    <Box>
      <Typography variant="h5" sx={{ mb: 0.5 }}>
        更新历史
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        这里记录每个版本中用户可以直接感受到的功能变化，并补充 1.1.0 之前的每日开发记录。
      </Typography>
      <UpdateHistoryCard />
    </Box>
  );
}
