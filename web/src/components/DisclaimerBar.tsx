/**
 * 全局免责提示条（琥珀色）。
 *
 * `dismissible` 为 true 时右侧出现关闭按钮：
 *  - 关闭状态记在 sessionStorage（键 `psy.disclaimerHidden`），页面跳转、刷新都保持关闭，
 *    不会一换页又弹回来；
 *  - 但**不做永久关闭**——重新打开浏览器 / 重新登录（登录页会清掉该状态）后会再出现一次，
 *    合规提示不宜彻底消失；
 *  - 登录页始终不可关闭（`dismissible` 默认 false），首次进入必须先看到这段声明。
 */
import { useState } from 'react';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import CloseIcon from '@mui/icons-material/Close';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';

const HIDE_KEY = 'psy.disclaimerHidden';

/** sessionStorage 在隐私模式/禁用存储时会抛异常，读不到就当「未关闭」 */
function readHidden(): boolean {
  try {
    return sessionStorage.getItem(HIDE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeHidden(hidden: boolean): void {
  try {
    if (hidden) sessionStorage.setItem(HIDE_KEY, '1');
    else sessionStorage.removeItem(HIDE_KEY);
  } catch {
    /* ignore */
  }
}

/** 供登录页调用：重新登录时让横幅再出现一次 */
export function resetDisclaimerDismissed(): void {
  writeHidden(false);
}

export default function DisclaimerBar({ dismissible = false }: { dismissible?: boolean }) {
  const [hidden, setHidden] = useState(readHidden);

  if (dismissible && hidden) return null;

  return (
    <Box
      className="app-disclaimer"
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        pl: 2,
        pr: dismissible ? 0.5 : 2,
        py: 0.75,
        fontSize: 13,
      }}
    >
      <WarningAmberIcon fontSize="small" />
      <Typography variant="caption" sx={{ fontWeight: 500, flexGrow: 1 }}>
        本系统生成内容为 AI 模拟结果，仅供临床辅助参考，须由具备资质的医师审核后方可使用；检验数据以院内原始报告为准。
      </Typography>
      {dismissible ? (
        <IconButton
          size="small"
          aria-label="关闭提示"
          onClick={() => {
            writeHidden(true);
            setHidden(true);
          }}
          sx={{ color: 'inherit', opacity: 0.75, '&:hover': { opacity: 1, bgcolor: 'rgba(255,183,77,0.16)' } }}
        >
          <CloseIcon fontSize="small" />
        </IconButton>
      ) : null}
    </Box>
  );
}
