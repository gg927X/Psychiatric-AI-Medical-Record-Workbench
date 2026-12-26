/**
 * useApi：统一「加载 / 空 / 错误」三态的数据获取 Hook。
 * 用法：const { data, loading, error, reload, setData } = useApi(() => patientsApi.list(q), [q]);
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppError } from '../types';

export interface UseApiResult<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  errorCode: number | null;
  reload: () => Promise<void>;
  setData: (next: T | null) => void;
}

export function useApi<T>(fn: () => Promise<T>, deps: unknown[] = []): UseApiResult<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<number | null>(null);

  const fnRef = useRef(fn);
  fnRef.current = fn;

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorCode(null);
    try {
      const result = await fnRef.current();
      if (mounted.current) setData(result);
    } catch (err) {
      const e = err as AppError;
      if (mounted.current) {
        setError(e?.message || '加载失败，请重试');
        setErrorCode(typeof e?.code === 'number' ? e.code : null);
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, loading, error, errorCode, reload, setData };
}

export default useApi;
