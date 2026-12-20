import type { PlatformConfig } from 'homebridge';

export class ApiError extends Error {}

export function parseConfig(config: PlatformConfig) {
  let url: URL;
  try {
    url = new URL(config.baseUrl ?? 'http://127.0.0.1:3000');
  } catch {
    throw new ApiError('Invalid Local-Netatmo base URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ApiError('Use an HTTP(S) base URL without credentials, query or fragment.');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/api/readings';
  const seconds = config.pollInterval ?? 30;
  if (!Number.isInteger(seconds) || seconds < 10 || seconds > 3600) {
    throw new ApiError('pollInterval must be an integer from 10 to 3600 seconds.');
  }
  const token = config.apiToken ?? '';
  if (typeof token !== 'string' || /[\r\n]/.test(token)) {
    throw new ApiError('Invalid API token.');
  }
  return { url, token: token.trim(), interval: seconds * 1000 };
}

export interface Reading {
  serviceId: number;
  serviceName?: string;
  metric: string;
  value: number | null;
  status: number;
}

export interface Module {
  id: number;
  name: string;
  readings: Reading[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isReading(item: unknown): item is Reading {
  return isRecord(item) && Number.isSafeInteger(item.serviceId) &&
    (item.serviceName === undefined || typeof item.serviceName === 'string') &&
    typeof item.metric === 'string' && Number.isInteger(item.status) &&
    (item.value === null || Number.isFinite(item.value));
}

function isModule(item: unknown): item is Module {
  return isRecord(item) && Number.isSafeInteger(item.id) && typeof item.name === 'string' &&
    Array.isArray(item.readings) && item.readings.every(isReading);
}

export function parseSnapshot(data: unknown): Module[] {
  if (!isRecord(data) || data.source !== 'homekit' || typeof data.readAt !== 'string' ||
      !Array.isArray(data.accessories) || !data.accessories.every(isModule) ||
      new Set(data.accessories.map(a => a.id)).size !== data.accessories.length) {
    throw new ApiError('Invalid Local-Netatmo response.');
  }
  // readAt is the adapter read time, not the physical measurement time.
  const age = Date.now() - Date.parse(data.readAt);
  if (!Number.isFinite(age) || Math.abs(age) > 120_000) {
    throw new ApiError('Snapshot outside the two-minute window. Check clocks and API cache TTL.');
  }
  return data.accessories;
}

export async function readModules(settings: ReturnType<typeof parseConfig>, shutdown: AbortSignal) {
  const response = await fetch(settings.url, {
    headers: settings.token ? { Authorization: 'Bearer ' + settings.token } : {},
    redirect: 'error',
    signal: AbortSignal.any([shutdown, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ApiError(response.status === 401
      ? 'HTTP 401. Check the Local-Netatmo API token.'
      : 'Local-Netatmo returned HTTP ' + response.status + '.');
  }
  return parseSnapshot(await response.json());
}
