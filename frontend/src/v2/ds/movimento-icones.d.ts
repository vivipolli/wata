export const MOVIMENTOS: Record<string, { nome: string; gatilho: string; dur: number; curva: string; tipo: string }>;
export function animarIcone(svg: Element, id: string, opts?: { gatilho?: string; duracao?: number; loop?: boolean }): Animation[];
