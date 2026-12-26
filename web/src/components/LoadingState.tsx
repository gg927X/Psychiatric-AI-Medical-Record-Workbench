/**
 * 加载 / 空 / 错误 三态通用组件。
 * props.children 仅在加载完成且无错误时渲染。
 */
import type { ReactNode } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

export interface LoadingStateProps {
  loading?: boolean;
  error?: string | null;
  empty?: boolean;
  emptyText?: string;
  emptyAction?: ReactNode;
  loadingText?: string;
  onRetry?: () => void;
  minHeight?: number;
  children?: ReactNode;
}

export default function LoadingState({
  loading = false,
  error = null,
  empty = false,
  emptyText = '暂无数据',
  emptyAction,
  loadingText = '加载中…',
  onRetry,
  minHeight = 200,
  children,
}: LoadingStateProps) {
  if (loading) {
    return (
      <Box
        sx={{
          minHeight,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 1.5,
          color: 'text.secondary',
        }}
      >
        <CircularProgress size={30} />
        <Typography variant="body2">{loadingText}</Typography>
      </Box>
    );
  }

  if (error) {
    return (
      <Box sx={{ minHeight, display: 'flex', alignItems: 'center', justifyContent: 'center', p: 2 }}>
        <Alert
          severity="error"
          sx={{ maxWidth: 560, width: '100%' }}
          action={
            onRetry ? (
              <Button color="inherit" size="small" onClick={onRetry}>
                重试
              </Button>
            ) : undefined
          }
        >
          {error}
        </Alert>
      </Box>
    );
  }

  if (empty) {
    return (
      <Stack
        sx={{ minHeight, alignItems: 'center', justifyContent: 'center', gap: 1.5, p: 3 }}
        spacing={1}
      >
        <Typography color="text.secondary">{emptyText}</Typography>
        {emptyAction}
      </Stack>
    );
  }

  return <>{children}</>;
}
