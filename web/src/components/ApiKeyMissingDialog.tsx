/**
 * 未配置 DeepSeek API Key 时的全局提示对话框。
 *
 * 触发：任何走统一 http 客户端的请求返回 6001（LLM_KEY_MISSING），见 api/client.ts。
 * 目的：AI 生成按钮分散在多个页面，点击后如果只弹一个 3 秒就消失的 toast，用户往往来不及
 * 看清「要去哪里配置」；这里给出明确出口——「去系统设置」直接跳转，另附申请地址。
 * 说明：挂载在 App 路由之外（与公告台同级），登录后任意页面都能弹出。
 */
import { useLocation, useNavigate } from 'react-router-dom';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import KeyOffIcon from '@mui/icons-material/KeyOff';
import { useApiKeyStore } from '../store/apiKeyStore';

/** DeepSeek 开放平台（申请 API Key） */
const CONSOLE_URL = 'https://platform.deepseek.com/';

export default function ApiKeyMissingDialog() {
  const open = useApiKeyStore((s) => s.open);
  const close = useApiKeyStore((s) => s.closeDialog);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  // 已经在设置页时不再跳转（否则等于原地刷新一次路由），直接关闭让用户就地填写
  function goSettings() {
    close();
    if (pathname !== '/settings') navigate('/settings');
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      maxWidth="xs"
      fullWidth
      // 压过公告台（公告台用 zIndex.modal - 1），保证提示不被遮挡
      sx={{ zIndex: (theme) => theme.zIndex.modal }}
    >
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, pr: 6 }}>
        <KeyOffIcon fontSize="small" color="warning" />
        尚未配置 DeepSeek API Key
      </DialogTitle>
      <DialogContent>
        <DialogContentText component="div">
          <Typography variant="body2" sx={{ mb: 1.2 }}>
            本系统的 AI 能力（病历生成、检验分析、影像解读与综合评估）全部由 DeepSeek API 驱动，
            使用前需要先填写你自己的 API Key。
          </Typography>
          <Typography variant="body2">
            请到「系统设置」页面填入；还没有 Key 的话，可以先到 DeepSeek 开放平台申请。
          </Typography>
          {/* 申请地址单独成行：域名不拆行，避免在句子中间断成「platform.dee / pseek.com」 */}
          <Typography variant="body2" sx={{ mt: 0.8 }}>
            <Link
              href={CONSOLE_URL}
              target="_blank"
              rel="noopener noreferrer"
              underline="hover"
              sx={{ whiteSpace: 'nowrap' }}
            >
              platform.deepseek.com
            </Link>
          </Typography>
        </DialogContentText>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={close}>知道了</Button>
        <Button variant="contained" onClick={goSettings}>
          去系统设置
        </Button>
      </DialogActions>
    </Dialog>
  );
}
