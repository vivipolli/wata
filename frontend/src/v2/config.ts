/* Brand configuration of the v2 layer: one place for name, subtitle, symbol and the footer signature. */
import simbolo from './marca/simbolo-vidro.svg';

export const CONFIG = {
  marca: 'W.A.T.A.',
  // Subtitle shown in the header and the footer (English in both languages, by client decision).
  subtitulo: 'Water Accountability and Transaction Automation',
  // Corporate signature in the footer (legal name, fixed spelling).
  assinatura: '© 2026 W.A.T.A. Tecnologia e Impacto Inova Simples (I.S.)',
  SIMBOLO: simbolo,
} as const;
