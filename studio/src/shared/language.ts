import { clientNames } from './connections.js';

export const studioLocales = ['en', 'zh-CN'] as const;
export type StudioLocale = typeof studioLocales[number];

export function isStudioLocale(value: string | null): value is StudioLocale {
  return studioLocales.some(locale => locale === value);
}
export const outputLanguages: Record<StudioLocale, string> = { en: 'English', 'zh-CN': 'Simplified Chinese' };
export const memberNameLimit = 360;

export function defaultMemberName(role: string, client: keyof typeof clientNames, model: string, locale: StudioLocale = 'en') {
  const provider = client === 'mock' && locale === 'zh-CN' ? '模拟' : clientNames[client];
  const identity = client === 'mock' ? provider
    : provider + ' / ' + (model || (locale === 'zh-CN' ? '默认模型' : 'Default model'));
  return [role.trim(), identity].filter(Boolean).join(' · ');
}
