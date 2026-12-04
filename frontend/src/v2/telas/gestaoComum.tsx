/* Pieces shared by the manager screens: the paid-action confirmation (what will happen, who pays and the
 * estimated cost with its source), inline notices, the failure message with the support code, and the
 * back link. A paid action is sent only from the confirmation's own button. */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Botao, Icone, Modal, fmtNum, useT, type Chave } from '../ds';
import { CodigoDoErro } from '../app/ErroV2';
import { CUSTOS, type AcaoPaga } from '../dados/custos';
import type { Falha } from '../dados/gestao';
import { formatarHbar } from '../dados/hbar';

/** Tinybar amount shown in HBAR, exact (string math); a dash when there is none. */
export function Hbar({ tinybar }: { tinybar: string | null | undefined }) {
  const t = useT(); const v = tinybar ? formatarHbar(tinybar, t.idioma) : null;
  return v == null ? <>—</> : <span className="num">{v}{' '}<small>HBAR</small></span>;
}

export function Voltar({ para, rotulo }: { para: string; rotulo: string }) {
  return (
    <Link className="voltar pequeno" to={para}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      {rotulo}
    </Link>
  );
}

export function AvisoInline({ tipo = 'alerta', titulo, children, papel }: { tipo?: 'alerta' | 'ok' | 'info'; titulo: string; children?: ReactNode; papel?: 'alert' | 'status' }) {
  const icone = tipo === 'ok' ? 'aprovado' : tipo === 'info' ? 'notificacao' : 'alerta';
  return (
    <div className={`aviso-inline ${tipo === 'ok' ? 'ok' : tipo === 'info' ? 'info' : ''}`} role={papel ?? (tipo === 'alerta' ? 'alert' : 'status')}>
      <Icone id={icone} tamanho={20} animarEm="montar" />
      <div><strong>{titulo}</strong>{children && <div className="pequeno">{children}</div>}</div>
    </div>
  );
}

/** Estimated cost of a paid action, with the payer and the source of the number. */
export function Custo({ acao }: { acao: AcaoPaga }) {
  const t = useT(); const c = CUSTOS[acao];
  const n = (v: number) => fmtNum(v, t.idioma, 3);
  return (
    <div className="custo">
      <p><strong>{t('custo.estimado', { valor: n(c.estimado), min: n(c.min), max: n(c.max) })}</strong></p>
      <p className="pequeno secundario">{t(c.pagador === 'operadora' ? 'custo.pagaOperadora' : 'custo.pagaCarteira')} {t('custo.fonte')}</p>
    </div>
  );
}

/** Confirmation of an action that the server's account signs and pays: nothing is sent before "confirmar". */
export function ConfirmarPaga({ aberto, titulo, acao, itens, aoConfirmar, aoFechar, ocupado, rotuloConfirmar, aviso }: {
  aberto: boolean; titulo: string; acao: AcaoPaga; itens: [string, ReactNode][]; aoConfirmar: () => void; aoFechar: () => void;
  ocupado: boolean; rotuloConfirmar: string; aviso?: ReactNode;
}) {
  const t = useT();
  return (
    <Modal aberto={aberto} aoFechar={() => { if (!ocupado) aoFechar(); }} titulo={titulo} largura={560}
      acoes={<>
        <Botao variante="secundario" onClick={aoFechar} disabled={ocupado}>{t('gestao.cancelar')}</Botao>
        <Botao onClick={aoConfirmar} ocupado={ocupado} disabled={ocupado}>{rotuloConfirmar}</Botao>
      </>}>
      <div className="pilha">
        <p>{t('gestao.confirmarTexto')}</p>
        <dl className="gestor-doc">{itens.map(([k, v]) => <div key={k} className="par"><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        <Custo acao={acao} />
        {aviso}
        {ocupado && <p role="status" className="pequeno">{t('gestao.enviando')}</p>}
      </div>
    </Modal>
  );
}

/** A failed call: the message for its code (or the generic one) and, when the server gave one, the support code. */
export function MensagemFalha({ falha, mapa, padrao, extra }: { falha: Falha; mapa: Record<string, Chave>; padrao: Chave; extra?: ReactNode }) {
  const t = useT();
  const chave = (falha.codigo && mapa[falha.codigo]) || padrao;
  return (
    <div className="aviso-inline" role="alert">
      <Icone id="alerta" tamanho={20} animarEm="montar" />
      <div className="pilha" style={{ gap: 4 }}>
        <strong>{t(chave)}</strong>
        {extra}
        <CodigoDoErro />
      </div>
    </div>
  );
}

export const dataHoraCurta = (iso: string | null | undefined, idioma: 'pt' | 'en') => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString(idioma === 'en' ? 'en-GB' : 'pt-BR', { dateStyle: 'short', timeStyle: 'short' });
};
