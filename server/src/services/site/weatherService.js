/**
 * 天气数据源（从 services/tips 迁入）：服务端代理 Open-Meteo，供纯内网终端使用。
 *
 * 缓存：内存 30 分钟 + 磁盘兜底（server/data/weather-cache.json）；
 * 抓取失败时回退磁盘缓存并标记 stale=true；全失败返回 ok=false（前端显示占位）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config/index.js';
import { logger } from '../../utils/logger.js';
import { now } from '../../utils/datetime.js';

const WEATHER_URL =
  'https://api.open-meteo.com/v1/forecast' +
  '?latitude=30.59&longitude=114.31' +
  '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m' +
  '&daily=weather_code,temperature_2m_max,temperature_2m_min' +
  '&timezone=Asia%2FShanghai&forecast_days=5';
const TTL_MS = 30 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;

/** 磁盘缓存文件（与数据库同目录，不对外） */
const CACHE_FILE = path.join(path.dirname(config.dbPath), 'weather-cache.json');

let memCache = { payload: null, fetchedAt: 0 };

function readDiskCache() {
  try {
    return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeDiskCache(payload) {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    const tmp = `${CACHE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    try {
      fs.renameSync(tmp, CACHE_FILE);
    } catch {
      fs.copyFileSync(tmp, CACHE_FILE);
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  } catch (err) {
    logger.warn(`[weather] 磁盘缓存写入失败：${err.message}`);
  }
}

/** 直连 Open-Meteo */
async function fetchWeather() {
  const res = await fetch(WEATHER_URL, {
    headers: { 'user-agent': 'psych-medrecord-weather/1.0' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.json();
  return {
    ok: true,
    stale: false,
    updated_at: now(),
    current: raw.current || {},
    daily: raw.daily || {},
  };
}

/**
 * 取天气：内存缓存 → 实时 → 磁盘缓存 → 失败占位。
 * @param {boolean} [force]
 */
export async function getWeather(force = false) {
  const hit = memCache.payload;
  if (hit && !force && Date.now() - memCache.fetchedAt < TTL_MS) return hit;

  try {
    const payload = await fetchWeather();
    memCache = { payload, fetchedAt: Date.now() };
    writeDiskCache(payload);
    return payload;
  } catch (err) {
    logger.warn(`[weather] 抓取失败：${err.message}`);
    const disk = readDiskCache();
    if (disk && disk.ok) {
      disk.stale = true;
      return disk;
    }
    return { ok: false, stale: true, updated_at: '', current: {}, daily: {} };
  }
}

export default { getWeather };
