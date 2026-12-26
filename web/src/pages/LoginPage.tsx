/**
 * 登录页。
 */
import { useEffect, useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import CircularProgress from '@mui/material/CircularProgress';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import { authApi } from '../api/auth';
import { useAuthStore } from '../store/authStore';
import { notify } from '../api/notify';
import { homePathForRole } from '../utils/role';
import DisclaimerBar, { resetDisclaimerDismissed } from '../components/DisclaimerBar';
import { formatBuildTime, versionLabel } from '../buildInfo';
import type { AppError } from '../types';

export default function LoginPage() {
  const navigate = useNavigate();
  const login = useAuthStore((s) => s.login);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 是否开放自助注册（未探测完成前先不显示入口，避免闪一下又消失） */
  const [canRegister, setCanRegister] = useState(false);

  // 每次回到登录页（含退出后重登）都让顶栏免责横幅重新出现，避免被永久关掉
  useEffect(() => {
    resetDisclaimerDismissed();
  }, []);

  // 探测是否开放自助注册：关闭时（server/.env ALLOW_REGISTRATION=0）不显示「注册账号」入口
  useEffect(() => {
    let alive = true;
    authApi
      .registerStatus()
      .then((r) => {
        if (alive) setCanRegister(Boolean(r?.enabled));
      })
      .catch(() => {
        /* 探测失败就不显示入口，用户仍可通过 /register 直达并由后端判定 */
      });
    return () => {
      alive = false;
    };
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('请输入账号与密码');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await login(username.trim(), password);
      notify('登录成功', 'success');
      // 按角色分流：editor（内容编辑）直接进站点内容中心，admin / user 仍进患者列表
      navigate(homePathForRole(useAuthStore.getState().user?.role), { replace: true });
    } catch (err) {
      const e2 = err as AppError;
      setError(e2?.code === 1001 ? '账号或密码错误' : e2?.message || '登录失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        // 黑金主题：粒子画布负责近黑底，这里只叠一层中心暖金光晕
        background: 'radial-gradient(680px 420px at 50% 42%, rgba(216,180,106,0.10) 0%, transparent 70%)',
      }}
    >
      <DisclaimerBar />
      <Box
        sx={{
          flexGrow: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          p: 2,
        }}
      >
        <Card
          sx={{
            width: 420,
            maxWidth: '100%',
            borderTop: '1px solid rgba(216,180,106,0.55)',
            background: 'rgba(20,16,10,0.40)',
            boxShadow:
              '0 30px 70px -30px rgba(0,0,0,0.95), inset 0 1px 0 rgba(255,245,215,0.22), 0 0 40px -10px rgba(216,180,106,0.30)',
          }}
        >
          <CardContent sx={{ p: 4 }}>
            <Stack spacing={2.5} alignItems="stretch">
              <Stack alignItems="center" spacing={1}>
                <Box
                  sx={{
                    width: 52,
                    height: 52,
                    borderRadius: '50%',
                    bgcolor: 'rgba(216,180,106,0.88)',
                    color: '#14100a',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: '0 0 26px -4px rgba(216,180,106,0.75), inset 0 1px 0 rgba(255,255,255,0.6)',
                  }}
                >
                  <LockOutlinedIcon />
                </Box>
                <Typography variant="h6" sx={{ fontSize: 17 }}>
                  AI病历生成与结果分析系统（精神科）
                </Typography>
              </Stack>

              {error ? <Alert severity="error">{error}</Alert> : null}

              <Box component="form" onSubmit={handleSubmit}>
                <Stack spacing={2}>
                  <TextField
                    label="账号"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    fullWidth
                    autoFocus
                    size="medium"
                  />
                  <TextField
                    label="密码"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    fullWidth
                  />
                  <Button
                    type="submit"
                    variant="contained"
                    size="large"
                    disabled={submitting}
                    startIcon={submitting ? <CircularProgress size={18} color="inherit" /> : undefined}
                  >
                    {submitting ? '登录中…' : '登 录'}
                  </Button>
                </Stack>
              </Box>

              {canRegister ? (
                <Typography variant="caption" color="text.secondary" align="center">
                  还没有账号？{' '}
                  <Link component={RouterLink} to="/register" underline="hover">
                    注册新账号
                  </Link>
                </Typography>
              ) : null}
            </Stack>
          </CardContent>
        </Card>
      </Box>

      {/* 页面页脚：版权 + 开源许可。许可为 CC BY-NC 4.0（可修改分发、不可商用），全文见仓库根目录 LICENSE */}
      <Box component="footer" sx={{ pb: 2, px: 2, textAlign: 'center' }}>
        <Typography variant="caption" color="text.secondary">
          © @//github/ GG927X · 本项目采用{' '}
          <Link
            href="https://creativecommons.org/licenses/by-nc/4.0/deed.zh-hans"
            target="_blank"
            rel="noopener noreferrer"
            underline="hover"
            color="inherit"
          >
            CC BY-NC 4.0
          </Link>{' '}
          许可（可修改分发，禁止商业使用）
        </Typography>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: 'block', mt: 0.5, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', opacity: 0.75 }}
        >
          {versionLabel()} · 构建 {formatBuildTime()}
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5, opacity: 0.72 }}>
          本系统使用{' '}
          <Link
            href="/fonts/OPPO-Sans-4.0-License.txt"
            target="_blank"
            rel="noopener noreferrer"
            underline="hover"
            color="inherit"
          >
            OPPO Sans 4.0
          </Link>{' '}
          字体
        </Typography>
      </Box>
    </Box>
  );
}
