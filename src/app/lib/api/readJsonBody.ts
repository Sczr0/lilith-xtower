const DEFAULT_MAX_CHARS = 64 * 1024;

export type LimitedJsonBody =
  | { ok: true; value: unknown }
  | { ok: false; status: 413 };

/** 读取并解析 JSON 请求体，超出字符上限直接拒绝，避免公共端点被大请求体拖垮。 */
export async function readJsonBodyLimited(
  request: { headers: Pick<Headers, 'get'>; text(): Promise<string> },
  maxChars: number = DEFAULT_MAX_CHARS,
): Promise<LimitedJsonBody> {
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > maxChars) {
    return { ok: false, status: 413 };
  }
  const rawText = await request.text().catch(() => '');
  if (rawText.length > maxChars) {
    return { ok: false, status: 413 };
  }
  try {
    return { ok: true, value: JSON.parse(rawText) };
  } catch {
    return { ok: true, value: null };
  }
}
