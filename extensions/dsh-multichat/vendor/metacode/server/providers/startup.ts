/** Public, provider-neutral launch contract. This module is also safe to use
 * in the browser: no runtime, credential, or Node dependencies belong here. */
export type ProviderStartup = {
  status: "ready" | "needs-check" | "checking" | "blocked";
  ready: boolean;
  canStart: boolean;
  code: string;
  label: string;
  message: string;
  action: "start" | "open-provider" | "open-runtime";
};

export type ProviderStartupInput = {
  registered: boolean;
  supportsConversation: boolean;
  runtimeAvailable: boolean;
  updating: boolean;
  profileId: string;
  connectionStatus: "ready" | "attention" | "unavailable" | "checking";
  connectionMessage?: string;
};

/** Selection is not proof of a successful check. A saved connection may be
 * selected and checked on demand, but execution MUST wait for ready=true. */
export function providerStartup(input: ProviderStartupInput): ProviderStartup {
  const blocked = (code: string, label: string, message: string, action: ProviderStartup["action"]): ProviderStartup =>
    ({ status: "blocked", ready: false, canStart: false, code, label, message, action });
  if (!input.registered || !input.supportsConversation) return blocked("provider-unregistered", "不支持对话", "该 Agent 未注册对话执行器或不支持创建对话", "open-provider");
  if (input.updating) return blocked("runtime-updating", "更新中", "正在安装或更新 CLI，完成后可自动恢复使用", "open-runtime");
  if (!input.runtimeAvailable) return blocked("runtime-unavailable", "CLI 不可用", "请先安装或修复此 Agent 的 CLI", "open-runtime");
  if (!input.profileId) return blocked("connection-missing", "需要配置", "请先保存账号或 API 连接方案", "open-provider");
  if (input.connectionStatus === "ready") return { status: "ready", ready: true, canStart: true, code: "ready", label: "可开始对话", message: "连接已验证，可开始对话；工具、恢复与编排能力分别判断", action: "start" };
  if (input.connectionStatus === "checking") return { status: "checking", ready: false, canStart: true, code: "connection-checking", label: "验证中", message: "正在验证连接，开始时会等待当前检查，不会重复执行任务", action: "start" };
  return { status: "needs-check", ready: false, canStart: true, code: "connection-unverified", label: "开始时自动检查", message: `开始时自动检查连接，通过后继续；不会自动登录、切换模型或重放失败任务${input.connectionMessage ? `。上次状态：${input.connectionMessage}` : ""}`, action: "start" };
}
