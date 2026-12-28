export type Lang = "zh" | "en";

export const LANG_KEY: string;
export function detectLang(language: string | undefined): Lang;
export function getLang(storage?: Storage | null, language?: string): Lang;
export function setLang(lang: Lang, storage?: Storage | null): void;
export function subscribeLang(listener: () => void): () => void;
export function translate(lang: Lang, source: string, values?: Record<string, string | number>): string;
