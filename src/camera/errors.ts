export class InputError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const LOCAL_ACTION_HINTS = {
  CITY_UNVERIFIED: "请确认城市名和国家或地区。重名时补充省州，或使用 CC/area/city。",
  CITY_IN_PROMPT: "请移除描述里的城市及关联地标，只通过 geography 提供城市。",
  INPUT_INVALID: "请检查请求字段、分辨率和画幅。",
  CONFIG_INVALID: "请检查 Stella 的模型、参考图数量及授权目录配置。",
  AGENT_NOT_FOUND: "请检查绑定的 Agent ID 是否存在。",
  IDENTITY_UNREADABLE: "请检查绑定 Agent 的工作区和 IDENTITY.md，确保只有一行 Avatar，最多一行 AvatarsDir。",
  NO_VALID_REFERENCE: "请在当前 Agent 的 IDENTITY.md 中设置 Avatar，指向授权目录内不超过 20 MiB 的有效 JPEG、PNG 或 WebP 主头像。AvatarsDir 仅可提供补充参考图。",
  OUTPUT_INVALID: "请由调用方决定是否重新请求；不要假定结果未生成。",
} as const;

/** Local validation hints. Do not reuse upstream provider/network classification. */
export function localActionHint(code: string): string {
  return Object.hasOwn(LOCAL_ACTION_HINTS, code)
    ? LOCAL_ACTION_HINTS[code as keyof typeof LOCAL_ACTION_HINTS]
    : "请检查请求、Agent 绑定及参考图配置。";
}

/** Safe workflow errors. Never return upstream response text or credentials. */
export function normalizeNativeError(error: unknown): { code: string; message: string; actionHint: string } {
  const value = error && typeof error === "object" ? error as Record<string, unknown> : {};
  if (value.code === "CITY_CATALOG_UNAVAILABLE") return {
    code: "CITY_CATALOG_UNAVAILABLE", message: "离线城市表缺失或与当前程序版本不一致。",
    actionHint: "请重新安装完整的 Stella-Selfie 包，保留同版本的 assets/cities.json 和运行脚本。",
  };
  if (value.code === "HOST_QUERY_FAILED") return {
    code: "HOST_QUERY_FAILED", message: "无法读取 OpenClaw 宿主元数据。",
    actionHint: "请检查宿主配置、支持的 Node 版本及 CLI 访问权限；必要时设置 OPENCLAW_CLI_PATH 指向已安装的 openclaw.mjs。",
  };
  const nested = value.error && typeof value.error === "object" ? value.error as Record<string, unknown> : {};
  const rawStatus = value.status ?? value.statusCode ?? nested.code;
  const status = typeof rawStatus === "string" ? Number(rawStatus) : rawStatus;
  const message = String(value.message ?? nested.message ?? error).toLowerCase();
  let code = "UNKNOWN", text = "原生图片请求未成功完成。", hint = "请检查宿主原生图片 provider、模型及网络配置。";
  if (/safety|blockedreason|block_reason/.test(message)) {
    code = "SAFETY_BLOCKED"; text = "请求触发了模型的内容安全限制。"; hint = "请调整提示词后由调用方重新请求。";
  } else if (status === 401 || /no api.?key|unauthenticated|api.?key.*(invalid|missing|not set|not configured)|auth.*profile|credential/.test(message)) {
    code = "AUTH_FAILED"; text = "宿主原生图片认证不可用。"; hint = "请配置绑定 Agent 的宿主原生图片认证。";
  } else if (status === 403 || /permission.denied|blocked.*private|network.*policy/.test(message)) {
    code = "PERMISSION_DENIED"; text = "请求被权限或网络策略拒绝。"; hint = "请检查模型权限和官方 API 域名的网络解析。";
  } else if (status === 429 || /rate.?limit|resource_exhausted/.test(message)) {
    code = "RATE_LIMITED"; text = "宿主生图服务限流。"; hint = "请等待后由调用方决定是否重新请求。";
  } else if (status === 408 || status === 504 || /timeout|timed out|deadline_exceeded/.test(message)) {
    code = "TIMEOUT"; text = "生成等待超时，结果尚无法确认。"; hint = "请由调用方决定是否重新请求；重新请求可能产生额外生成。";
  } else if (status === 400) {
    code = "INPUT_INVALID"; text = "原生模型不接受本次参数。"; hint = "请检查提示词、参考图及模型参数。";
  } else if (status === 404 || /not_found/.test(message)) {
    code = "RESOURCE_NOT_FOUND"; text = "模型或请求资源不存在。"; hint = "请检查宿主支持的图片模型及引用文件。";
  } else if (/no (images|image data|content parts)/.test(message)) {
    code = "NO_OUTPUT"; text = "模型没有返回有效图片。";
  } else if (status === 500 || status === 502 || status === 503 || /unavailable|network|fetch failed|econn|enotfound|eai_again/.test(message)) {
    code = "UPSTREAM_UNAVAILABLE"; text = "网络或原生生图服务暂不可用。";
  }
  return { code, message: text, actionHint: hint };
}
