/**
 * 注册页（公开页面，无需登录）。
 *
 * 约定：
 *  - 密码**不做复杂度限制**（不要求长度下限、不要求字母数字混合），只需非空；
 *    唯一的硬限制来自后端 bcrypt 的 72 字节有效输入上限，由后端给出提示文案。
 *  - 注册接口不接受角色字段，注册出来的账号恒为普通用户（role=user）。
 *  - 后端注册成功即下发 HttpOnly Cookie，因此「注册即登录」，注册成功后直接进患者列表。
 *  - 是否开放注册由后端 `GET /api/auth/register-status` 决定（server/.env 的 ALLOW_REGISTRATION），
 *    关闭时本页只提示、不提交，不靠前端各自猜测。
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
import PersonAddAltOutlinedIcon from '@mui/icons-material/PersonAddAltOutlined';
import { authApi } from '../api/auth';
import { useAuthStore } from '../store/authStore';
import { notify } from '../api/notify';
import DisclaimerBar from '../components/DisclaimerBar';
import type { AppError } from '../types';

/** 与后端 utils/credentialRules.js 的 usernameSchema 保持一致 */
const USERNAME_RE = /^[A-Za-z0-9_.-]+$/;

export default function RegisterPage() {
  const navigate = useNavigate();
  const register = useAuthStore((s) => s.register);

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** null = 仍在探测是否开放注册 */
  const [enabled, setEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    authApi
      .registerStatus()
      .then((r) => {
        if (alive) setEnabled(Boolean(r?.enabled));
      })
      .catch(() => {
        // 状态探测失败不阻塞用户：直接放行，真正的开关仍由后端 POST 时判定
        if (alive) setEnabled(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  /** 提交前的前端预校验：只为即时反馈，规则以后端为准 */
  function precheck(): string | null {
    if (!username.trim()) return '请输入账号';
    if (username.trim().length < 3 || username.trim().length > 32) return '账号需 3~32 位';
    if (!USERNAME_RE.test(username.trim())) return '账号仅支持字母、数字、下划线、点、短横线';
    if (password.length === 0) return '请输入密码';
    if (password !== confirm) return '两次输入的密码不一致';
    return null;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const msg = precheck();
    if (msg) {
      setError(msg);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await register({
        username: username.trim(),
        password,
        displayName: displayName.trim() || undefined,
      });
      notify('注册成功，已自动登录', 'success');
      navigate('/patients', { replace: true });
    } catch (err) {
      const e2 = err as AppError;
      if (e2?.code === 1003) {
        setError('该账号已被占用，请换一个');
      } else if (e2?.code === 1005) {
        setError(e2.message || '系统已关闭自助注册');
        setEnabled(false);
      } else {
        setError(e2?.message || '注册失败，请稍后重试');
      }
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
        // 与登录页同一套「深色壁纸 + 中心冷光」，玻璃卡片浮起来
        background: 'radial-gradient(680px 420px at 50% 42%, rgba(50,145,180,0.10) 0%, transparent 70%)',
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
            borderTop: '1px solid rgba(50,145,180,0.55)',
            background: 'rgba(255,255,255,0.06)',
            boxShadow:
              '0 30px 70px -30px rgba(0,0,0,0.9), inset 0 1px 0 rgba(255,255,255,0.35), 0 0 40px -10px rgba(50,145,180,0.35)',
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
                    bgcolor: 'rgba(50,145,180,0.85)',
                    color: '#04223a',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: '0 0 26px -4px rgba(50,145,180,0.8), inset 0 1px 0 rgba(255,255,255,0.6)',
                  }}
                >
                  <PersonAddAltOutlinedIcon />
                </Box>
                <Typography variant="h6" sx={{ fontSize: 17 }}>
                  注册新账号
                </Typography>
                <Typography variant="body2" color="text.secondary" align="center">
                  AI病历生成与结果分析系统（精神科）
                </Typography>
              </Stack>

              {enabled === false ? (
                <Alert severity="warning">
                  系统已关闭自助注册，请联系管理员添加账号。
                </Alert>
              ) : null}

              {error ? <Alert severity="error">{error}</Alert> : null}

              <Box component="form" onSubmit={handleSubmit}>
                <Stack spacing={2}>
                  <TextField
                    label="账号"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    helperText="3~32 位，字母 / 数字 / 下划线 / 点 / 短横线"
                    fullWidth
                    autoFocus
                    disabled={enabled === false}
                  />
                  <TextField
                    label="姓名（选填）"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    helperText="用于顶栏显示，留空则显示账号"
                    fullWidth
                    disabled={enabled === false}
                  />
                  <TextField
                    label="密码"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    helperText="不限复杂度，任意字符均可（不能为空）"
                    fullWidth
                    autoComplete="new-password"
                    disabled={enabled === false}
                  />
                  <TextField
                    label="确认密码"
                    type="password"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    error={confirm.length > 0 && password !== confirm}
                    helperText={confirm.length > 0 && password !== confirm ? '两次输入的密码不一致' : ' '}
                    fullWidth
                    autoComplete="new-password"
                    disabled={enabled === false}
                  />
                  <Button
                    type="submit"
                    variant="contained"
                    size="large"
                    disabled={submitting || enabled === false}
                    startIcon={submitting ? <CircularProgress size={18} color="inherit" /> : undefined}
                  >
                    {submitting ? '注册中…' : '注 册'}
                  </Button>
                </Stack>
              </Box>

              <Typography variant="caption" color="text.secondary" align="center">
                已有账号？{' '}
                <Link component={RouterLink} to="/login" underline="hover">
                  返回登录
                </Link>
              </Typography>
            </Stack>
          </CardContent>
        </Card>
      </Box>
    </Box>
  );
}
