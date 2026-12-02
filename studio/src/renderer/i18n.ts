import { isStudioLocale, type StudioLocale } from '../shared/language.js';
import { zhCN } from './zh-CN.js';

const storedLocale = localStorage.getItem('locale');
let locale: StudioLocale = isStudioLocale(storedLocale) ? storedLocale : /^zh(?:-|$)/i.test(navigator.language) ? 'zh-CN' : 'en';

export const currentLocale = () => locale;

export function setUiLocale(value: StudioLocale) {
  locale = value;
  localStorage.setItem('locale', locale);
}

export function t(text: string) {
  return locale === 'zh-CN' && Object.hasOwn(zhCN, text) ? zhCN[text] : text;
}
