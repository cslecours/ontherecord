// Shared HTTP helpers with consistent error extraction and AbortSignal support.
import { withBase } from './base';

export interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: BodyInit | null;
  json?: unknown;
  fallbackError?: string;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const text = (await res.text()).trim();
    if (text) return text;
  } catch {
    // Ignore body read failures and fall back to status message.
  }
  return `${fallback}: HTTP ${res.status}`;
}

async function send(url: string, opts: RequestOptions = {}): Promise<Response> {
  const {
    json,
    fallbackError = 'Request failed',
    headers: rawHeaders,
    body: rawBody,
    ...rest
  } = opts;
  const headers = new Headers(rawHeaders);
  let body = rawBody;

  if (json !== undefined) {
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    body = JSON.stringify(json);
  }

  const res = await fetch(withBase(url), { ...rest, headers, body });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, fallbackError));
  }
  return res;
}

export async function requestJSON<T>(url: string, opts: RequestOptions = {}): Promise<T> {
  const res = await send(url, opts);
  return (await res.json()) as T;
}

export async function requestVoid(url: string, opts: RequestOptions = {}): Promise<void> {
  await send(url, opts);
}
