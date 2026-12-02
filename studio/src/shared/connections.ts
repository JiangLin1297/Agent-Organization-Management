export const providers = ['deepseek', 'glm', 'qwen', 'doubao', 'a2a'] as const;
export type Provider = typeof providers[number];

export const providerNames: Record<Provider, string> = {
  deepseek: 'DeepSeek', glm: 'GLM', qwen: 'Qwen / Alibaba Cloud', doubao: 'Doubao / Volcano Ark', a2a: 'Local A2A agent',
};

export const nativeClients = ['codex', 'claude', 'claude-deepseek', 'claude-glm'] as const;
export const realClients = [...nativeClients, ...providers] as const;
export const clientNames = {
  codex: 'Codex · ChatGPT', claude: 'Claude Code · Anthropic',
  'claude-deepseek': 'Claude Code · DeepSeek', 'claude-glm': 'Claude Code · GLM',
  ...providerNames, mock: 'Simulation',
};

export const providerProfiles = {
  deepseek: { defaultModel: 'deepseek-flash', api: 'https://api.deepseek.com', anthropic: 'https://api.deepseek.com/anthropic' },
  glm: { defaultModel: '', api: 'https://open.bigmodel.cn/api/paas/v4', anthropic: 'https://open.bigmodel.cn/api/anthropic' },
  qwen: { defaultModel: '', api: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  a2a: { defaultModel: 'agent', api: 'http://127.0.0.1:9999' },
  doubao: { defaultModel: '', api: 'https://ark.cn-beijing.volces.com/api/v3' },
} as const;

// Restrict custom connections to the machine itself; never send a key to an arbitrary host.
export function localEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === '[::1]') &&
      !url.username && !url.password && !url.search && !url.hash && !value.endsWith('/');
  } catch { return false; }
}

export type ProviderConfig = { key: string; model: string; additionalModels?: string[]; endpoint?: string };
