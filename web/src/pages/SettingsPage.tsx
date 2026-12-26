/**
 * 设置页：多 Provider（DeepSeek / OpenAI 兼容）+ Key 密码态输入 + 模型名 + 生成参数 + 测试连接。
 * 「管理员 · 全局提示词」已迁移到「病种管理」（/admin/disease-prompts，全局提示词 Tab），
 * 本页对管理员仅保留一条跳转提示。
 * 安全：前端只展示「已配置/未配置」与模型名，绝不接触明文 Key。
 */
import { useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import { settingsApi } from '../api/settings';
import type { SettingsPatch, TestConnectionPayload } from '../api/settings';
import { useApi } from '../hooks/useApi';
import { notify } from '../api/notify';
import { useAuthStore } from '../store/authStore';
import LoadingState from '../components/LoadingState';
import type { Provider } from '../types';

const MODEL_OPTIONS = [
  { value: 'deepseek-chat', label: 'deepseek-chat（通用对话，推荐）' },
  { value: 'deepseek-reasoner', label: 'deepseek-reasoner（推理增强）' },
];

const PROVIDER_OPTIONS: { value: Provider; label: string }[] = [
  { value: 'deepseek', label: 'DeepSeek（默认）' },
  { value: 'openai_compatible', label: 'OpenAI 兼容（通义千问 / 智谱 GLM / Kimi 等）' },
];

interface AiPreset {
  id: string;
  name: string;
  description: string;
  provider: Provider;
  baseUrl?: string;
  modelName: string;
  applyUrl: string;
  modelOptions: string[];
}

/** 国内主流 OpenAI 兼容服务的预配置；接口地址按各家当前兼容路径填写。 */
const AI_PRESETS: AiPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    description: '默认接入，直接使用官方 API。',
    provider: 'deepseek',
    modelName: 'deepseek-chat',
    applyUrl: 'https://platform.deepseek.com/',
    modelOptions: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'qwen',
    name: '通义千问',
    description: '阿里云百炼 DashScope OpenAI 兼容接口。',
    provider: 'openai_compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode',
    modelName: 'qwen-plus',
    applyUrl: 'https://bailian.console.aliyun.com/',
    modelOptions: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen-long'],
  },
  {
    id: 'glm',
    name: '智谱 GLM',
    description: '智谱开放平台 OpenAI 兼容接口。',
    provider: 'openai_compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    modelName: 'glm-4-plus',
    applyUrl: 'https://bigmodel.cn/usercenter/apikeys',
    modelOptions: ['glm-4-plus', 'glm-4-air', 'glm-4-flash'],
  },
  {
    id: 'kimi',
    name: 'Kimi / Moonshot',
    description: 'Moonshot 开放平台 OpenAI 兼容接口。',
    provider: 'openai_compatible',
    baseUrl: 'https://api.moonshot.cn',
    modelName: 'moonshot-v1-8k',
    applyUrl: 'https://platform.moonshot.cn/console/api-keys',
    modelOptions: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
  },
];

export default function SettingsPage() {
  const user = useAuthStore((s) => s.user);
  const { data, loading, error, reload } = useApi(() => settingsApi.get(), []);
  const settings = data;

  const [provider, setProvider] = useState<Provider>('deepseek');
  const [apiKey, setApiKey] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [showCustomKey, setShowCustomKey] = useState(false);
  const [modelName, setModelName] = useState('deepseek-chat');
  const [style, setStyle] = useState('');
  const [wordMin, setWordMin] = useState<number | ''>('');
  const [wordMax, setWordMax] = useState<number | ''>('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  /** Key 连接测试的内联结果（成功与失败都展示在页面上，失败含上游 request_id） */
  const [testResult, setTestResult] = useState<{
    severity: 'success' | 'error';
    text: string;
  } | null>(null);

  const isCustom = provider === 'openai_compatible';

  // 载入后填充表单
  useEffect(() => {
    if (!settings) return;
    setProvider(settings.provider || 'deepseek');
    setModelName(settings.modelName || 'deepseek-chat');
    setBaseUrl(settings.baseUrl ?? '');
    const gp = settings.genParams ?? {};
    setStyle(typeof gp.style === 'string' ? gp.style : '');
    if (Array.isArray(gp.wordRange) && gp.wordRange.length === 2) {
      setWordMin(gp.wordRange[0]);
      setWordMax(gp.wordRange[1]);
    }
  }, [settings]);

  function handleProviderChange(next: Provider) {
    setProvider(next);
    setTestResult(null);
    // 切回 DeepSeek 时若模型名不是预置下拉项，重置为默认，避免 select 显示空
    if (next === 'deepseek' && !MODEL_OPTIONS.some((m) => m.value === modelName)) {
      setModelName('deepseek-chat');
    }
  }

  /** 应用国内服务商预设：只填接口地址与模型，不代替用户填写/保存 Key */
  function applyPreset(preset: AiPreset) {
    setProvider(preset.provider);
    setBaseUrl(preset.baseUrl ?? '');
    setModelName(preset.modelName);
    setTestResult(null);
    notify(`已填入 ${preset.name} 的接口配置，请填写对应 API Key 后保存`, 'info');
  }

  const activePreset = AI_PRESETS.find(
    (preset) =>
      preset.provider === provider &&
      (preset.provider === 'deepseek' || preset.baseUrl === baseUrl.trim()),
  );

  async function handleSave() {
    if (!modelName.trim()) {
      notify('请填写模型名', 'warning');
      return;
    }
    setSaving(true);
    try {
      const genParams: Record<string, unknown> = {};
      if (style.trim()) genParams.style = style.trim();
      if (wordMin !== '' && wordMax !== '') genParams.wordRange = [Number(wordMin), Number(wordMax)];
      const patch: SettingsPatch = {
        provider,
        modelName: modelName.trim(),
        genParams,
      };
      if (isCustom) {
        if (customApiKey.trim()) patch.customApiKey = customApiKey.trim();
        patch.baseUrl = baseUrl.trim() || undefined;
      } else if (apiKey.trim()) {
        patch.apiKey = apiKey.trim();
      }
      await settingsApi.save(patch);
      notify('配置已保存', 'success');
      setApiKey('');
      setCustomApiKey('');
      reload();
    } catch {
      /* 已 toast */
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    setTestResult(null);
    try {
      const payload: TestConnectionPayload = { provider, modelName: modelName.trim() || undefined };
      if (isCustom) {
        if (customApiKey.trim()) payload.customApiKey = customApiKey.trim();
        payload.baseUrl = baseUrl.trim() || undefined;
      } else if (apiKey.trim()) {
        payload.apiKey = apiKey.trim();
      }
      const res = await settingsApi.test(payload);
      setTestResult({
        severity: 'success',
        text: res.mock ? '连接成功（Mock 模式，未发起真实请求）' : `连接成功：${res.model}`,
      });
      notify('连接测试通过', 'success');
    } catch (err) {
      // 失败时**把后端返回的具体原因落在页面上**（而不是只弹一个 toast），
      // 便于用户看清是「Key 无效 / 余额不足 / 服务繁忙 / 超时」并据此处理；
      // 若后端带回了上游 request_id，一并展示，用户可凭此向模型服务商反馈定位。
      const e = err as { message?: string; data?: { requestId?: string | null } };
      const base = e?.message || '连接测试失败';
      const rid = e?.data?.requestId;
      setTestResult({
        severity: 'error',
        text: rid ? `${base}\n（请向模型服务商反馈时附上 request_id：${rid}）` : base,
      });
      notify(base, 'error');
    } finally {
      setTesting(false);
    }
  }

  return (
    <Box>
      <Typography variant="h5" sx={{ mb: 2 }}>
        系统设置
      </Typography>

      {/*
        首页级提醒：本系统的 AI 能力不随安装包附带 Key，必须由使用者自行申请后填入。
        默认 DeepSeek，也支持 OpenAI 兼容接口；链接用 target="_blank" + rel 避免在 SPA 内被跳走丢状态。
      */}
      <Alert severity="info" sx={{ mb: 2, maxWidth: 720 }}>
        <Typography variant="caption">
          默认使用 DeepSeek，也支持 OpenAI 兼容接口（通义 / Moonshot / Ollama 等）。DeepSeek Key 可在{' '}
          <Link
            href="https://platform.deepseek.com/"
            target="_blank"
            rel="noopener noreferrer"
            underline="hover"
            sx={{ wordBreak: 'break-all' }}
          >
            platform.deepseek.com
          </Link>{' '}
          申请；使用自定义接口时请填写对应服务商的 Base URL、Key 与模型名。
        </Typography>
      </Alert>

      <Grid container spacing={2} alignItems="stretch">
        <Grid item xs={12}>
          <Card variant="outlined" sx={{ height: '100%' }}>
            <CardContent>
              <LoadingState loading={loading} error={error} onRetry={reload} empty={!settings}>
                {settings ? (
                  <Stack spacing={2.5}>
                    <Box>
                      <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                        国内主流 AI 快速配置
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        选择后自动填入接口地址和常用模型；API Key 需到对应平台申请，系统不会代填或回传 Key。
                      </Typography>
                      <Grid container spacing={1.5} sx={{ mt: 1 }}>
                        {AI_PRESETS.map((preset) => {
                          const active = activePreset?.id === preset.id;
                          return (
                            <Grid item xs={12} sm={6} key={preset.id}>
                              <Card
                                variant="outlined"
                                sx={{
                                  p: 1.5,
                                  height: '100%',
                                  borderColor: active ? 'primary.main' : 'divider',
                                  bgcolor: active ? 'rgba(245,190,120,0.05)' : undefined,
                                }}
                              >
                                <Stack spacing={0.75}>
                                  <Stack direction="row" alignItems="center" spacing={1}>
                                    <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                                      {preset.name}
                                    </Typography>
                                    {active ? <Chip size="small" color="primary" label="当前配置" /> : null}
                                  </Stack>
                                  <Typography variant="caption" color="text.secondary">
                                    {preset.description}
                                  </Typography>
                                  <Typography variant="caption" sx={{ color: 'text.secondary', wordBreak: 'break-all' }}>
                                    {preset.baseUrl || 'DeepSeek 官方 API'}
                                  </Typography>
                                  <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
                                    <Button
                                      size="small"
                                      variant={active ? 'contained' : 'outlined'}
                                      onClick={() => applyPreset(preset)}
                                    >
                                      使用此配置
                                    </Button>
                                    <Button
                                      size="small"
                                      component="a"
                                      href={preset.applyUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                    >
                                      申请 API Key
                                    </Button>
                                  </Stack>
                                </Stack>
                              </Card>
                            </Grid>
                          );
                        })}
                      </Grid>
                    </Box>

                    <TextField
                      label="提供商（Provider）"
                      select
                      value={provider}
                      onChange={(e) => handleProviderChange(e.target.value as Provider)}
                      fullWidth
                    >
                      {PROVIDER_OPTIONS.map((p) => (
                        <MenuItem key={p.value} value={p.value}>
                          {p.label}
                        </MenuItem>
                      ))}
                    </TextField>

                    {isCustom ? (
                      <>
                        <TextField
                          label="Base URL"
                          value={baseUrl}
                          onChange={(e) => setBaseUrl(e.target.value)}
                          placeholder="如：https://dashscope.aliyuncs.com/compatible-mode 或 http://localhost:11434"
                          helperText="OpenAI 兼容接口地址（系统会自动补全 /v1/chat/completions）"
                          fullWidth
                        />
                        <Stack direction="row" spacing={1} alignItems="center">
                          <Typography variant="subtitle1">API Key</Typography>
                          {settings.hasApiKey ? (
                            <Chip size="small" color="success" label="已配置" />
                          ) : (
                            <Chip size="small" color="warning" label="未配置" />
                          )}
                        </Stack>
                        <TextField
                          label="API Key"
                          type={showCustomKey ? 'text' : 'password'}
                          value={customApiKey}
                          onChange={(e) => setCustomApiKey(e.target.value)}
                          placeholder={settings.hasApiKey ? '已配置（如需更换请输入新的 Key）' : '请输入 API Key'}
                          fullWidth
                          InputProps={{
                            endAdornment: (
                              <InputAdornment position="end">
                                <IconButton onClick={() => setShowCustomKey((v) => !v)} edge="end" size="small">
                                  {showCustomKey ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
                                </IconButton>
                              </InputAdornment>
                            ),
                          }}
                        />
                        <TextField
                          label="模型名"
                          value={modelName}
                          onChange={(e) => setModelName(e.target.value)}
                          placeholder="如：qwen-plus、moonshot-v1-8k、llama3.1"
                          helperText="自定义 provider 的模型名需手动填写（是否存在以「测试连接」为准）"
                          fullWidth
                        />
                      </>
                    ) : (
                      <>
                        <Stack direction="row" spacing={1} alignItems="center">
                          <Typography variant="subtitle1">DeepSeek API Key</Typography>
                          {settings.hasApiKey ? (
                            <Chip size="small" color="success" label="已配置" />
                          ) : (
                            <Chip size="small" color="warning" label="未配置" />
                          )}
                        </Stack>
                        <TextField
                          label="API Key"
                          type={showKey ? 'text' : 'password'}
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          placeholder={settings.hasApiKey ? '已配置（如需更换请输入新的 Key）' : '请输入 DeepSeek API Key'}
                          fullWidth
                          InputProps={{
                            endAdornment: (
                              <InputAdornment position="end">
                                <IconButton onClick={() => setShowKey((v) => !v)} edge="end" size="small">
                                  {showKey ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
                                </IconButton>
                              </InputAdornment>
                            ),
                          }}
                        />
                        <TextField
                          label="模型名"
                          select
                          value={modelName}
                          onChange={(e) => setModelName(e.target.value)}
                          fullWidth
                        >
                          {MODEL_OPTIONS.map((m) => (
                            <MenuItem key={m.value} value={m.value}>
                              {m.label}
                            </MenuItem>
                          ))}
                        </TextField>
                      </>
                    )}

                    <Alert severity="info" sx={{ py: 0.5 }}>
                      <Typography variant="caption">
                        出于安全考虑，系统不会回传明文 Key。留空表示保持不变；填写则覆盖现有 Key。AI 调用一律由服务端发起。
                      </Typography>
                    </Alert>

                    <Box>
                      <Typography variant="subtitle2" sx={{ mb: 1 }}>
                        生成参数（可选）
                      </Typography>
                      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                        <TextField
                          label="目标字数下限"
                          type="number"
                          value={wordMin}
                          onChange={(e) => setWordMin(e.target.value === '' ? '' : Number(e.target.value))}
                          size="small"
                        />
                        <TextField
                          label="目标字数上限"
                          type="number"
                          value={wordMax}
                          onChange={(e) => setWordMax(e.target.value === '' ? '' : Number(e.target.value))}
                          size="small"
                        />
                        <TextField
                          label="写作风格"
                          placeholder="如：简洁、客观、专业"
                          value={style}
                          onChange={(e) => setStyle(e.target.value)}
                          size="small"
                          fullWidth
                        />
                      </Stack>
                    </Box>

                    {testResult ? (
                      <Alert severity={testResult.severity} sx={{ whiteSpace: 'pre-wrap' }}>
                        {testResult.text}
                      </Alert>
                    ) : null}

                    <Stack direction="row" spacing={1}>
                      <Button variant="contained" onClick={handleSave} disabled={saving}>
                        {saving ? '保存中…' : '保存'}
                      </Button>
                      <Button variant="outlined" onClick={handleTest} disabled={testing}>
                        {testing ? '测试中…' : '测试连接'}
                      </Button>
                    </Stack>
                  </Stack>
                ) : null}
              </LoadingState>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {/* 「管理员 · 全局提示词」已迁移到「病种管理」：本页只保留一条跳转提示（仅管理员可见） */}
      {user?.role === 'admin' ? (
        <Alert severity="info" sx={{ mt: 2, maxWidth: 720 }}>
          <Typography variant="caption">
            「管理员 · 全局提示词」已移入
            <Link
              component={RouterLink}
              to="/admin/disease-prompts?tab=global"
              underline="hover"
              sx={{ mx: 0.5 }}
            >
              病种管理 · 全局提示词
            </Link>
            页面，与病种模板一同维护。
          </Typography>
        </Alert>
      ) : null}

      {/*
        右下角装饰插图（public/assets/images/ds_pic_cut.png，原图 ds_pic.jpg 保留作素材）。
        纯装饰：pointerEvents:none + aria-hidden，<lg（1200px 以下）隐藏，避免压住表单。
      */}
      <Box
        aria-hidden="true"
        sx={{
          position: 'fixed',
          right: { lg: 34, xl: 52 },
          bottom: 20,
          width: { lg: 214, xl: 244 },
          display: { xs: 'none', lg: 'block' },
          pointerEvents: 'none',
          userSelect: 'none',
          opacity: 0.94,
          maskImage:
            'radial-gradient(ellipse 90% 90% at 50% 47%, rgba(0,0,0,1) 0%, rgba(0,0,0,1) 74%, rgba(0,0,0,0.55) 88%, rgba(0,0,0,0) 100%)',
          WebkitMaskImage:
            'radial-gradient(ellipse 90% 90% at 50% 47%, rgba(0,0,0,1) 0%, rgba(0,0,0,1) 74%, rgba(0,0,0,0.55) 88%, rgba(0,0,0,0) 100%)',
          '&::before': {
            content: '""',
            position: 'absolute',
            inset: '-8% -6% 0 -6%',
            borderRadius: '50%',
            background:
              'radial-gradient(circle at 50% 52%, rgba(80,170,205,0.30) 0%, rgba(50,145,180,0.14) 42%, transparent 72%)',
            filter: 'blur(24px)',
            zIndex: -1,
          },
        }}
      >
        <Box
          component="img"
          src="/assets/images/ds_pic_cut.png"
          alt=""
          sx={{
            display: 'block',
            width: '100%',
            height: 'auto',
            filter:
              'brightness(0.95) contrast(1.04) saturate(1.05) drop-shadow(0 14px 24px rgba(4,24,34,0.55))',
          }}
        />
        <Box
          sx={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            height: '10%',
            background:
              'linear-gradient(to top, rgba(12,50,64,0.62) 0%, rgba(12,50,64,0.24) 55%, rgba(12,50,64,0) 100%)',
          }}
        />
      </Box>
    </Box>
  );
}
