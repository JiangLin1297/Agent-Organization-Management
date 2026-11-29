export const providers = ['deepseek', 'glm', 'qwen', 'doubao'] as const;
export type Provider = typeof providers[number];

export const providerNames: Record<Provider, string> = {
  deepseek: 'DeepSeek', glm: 'GLM', qwen: 'Qwen / Alibaba Cloud', doubao: 'Doubao / Volcano Ark',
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
  doubao: { defaultModel: '', api: 'https://ark.cn-beijing.volces.com/api/v3' },
} as const;

export type ProviderConfig = { key: string; model: string; additionalModels?: string[] };
