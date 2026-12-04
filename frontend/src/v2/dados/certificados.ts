/* NFT certificates of released payments, read through GET /certificates/mine and
 * GET /certificates/payment/:id. The backend serves a certificate only to the producer of the
 * payment, the funder of its agreement or a manager; a producer or investor must have proven the
 * wallet address with a signature first. Read only: nothing here writes.
 * HashScan links are built only from ids that match the ledger's formats; anything else gets no link. */
import { useCallback, useEffect, useRef, useState } from 'react';
import apiClient from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { cancelada, scoreOnchain, statusHttp } from './detalhe';

// Contract of the certificate routes (backend/src/routes/certificates.ts, certificateView).
export interface CertificadoApi {
  id: number;
  paymentId: number;
  agreementId: number;
  status: string;
  // HIP-412 JSON stored by the backend when the certificate was prepared, served only while it
  // matches the SHA-256 recorded then. The content behind metadataUri (IPFS) is not fetched or compared.
  metadata: unknown;
  metadataSha256: string;
  metadataUri: string | null;
  tokenId: string | null;
  serialNumber: number | null;
  scheduleId: string | null;
  mintTransactionHash: string | null;
  createdAt: string | null;
  mintedAt: string | null;
  // Deadline of the scheduled mint (ISO) and when the serial reached the producer; absent on older backends
  scheduleExpiresAt?: string | null;
  deliveredAt?: string | null;
  stationCode: string | null;
  scoreThreshold: number | null;
  periodStart: string | null;
  periodEnd: string | null;
}

export const HASHSCAN_TESTNET = 'https://hashscan.io/testnet';

// Hedera entity id (shard.realm.num), e.g. a token id 0.0.5000
const ENTIDADE = /^\d+\.\d+\.\d+$/;
// Transaction id: payer@seconds.nanos
const ID_TRANSACAO = /^\d+\.\d+\.\d+@\d+\.\d{1,9}$/;
// Transaction hash: 48 bytes (SHA-384) in hex
const HASH_TRANSACAO = /^(0x)?[0-9a-fA-F]{96}$/;

export const ehEntidade = (v: unknown): v is string => typeof v === 'string' && ENTIDADE.test(v);
export const ehSerial = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

// HashScan routes: /:network/token/:tokenId, /:network/token/:tokenId/:serialNumber and
// /:network/transaction/:transactionLoc (a transaction id, timestamp or 48-byte hash).
export const linkToken = (tokenId: unknown): string | null => (ehEntidade(tokenId) ? `${HASHSCAN_TESTNET}/token/${tokenId}` : null);
export const linkNft = (tokenId: unknown, serial: unknown): string | null =>
  (ehEntidade(tokenId) && ehSerial(serial) ? `${HASHSCAN_TESTNET}/token/${tokenId}/${serial}` : null);
export function linkTransacao(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  if (ID_TRANSACAO.test(v)) return `${HASHSCAN_TESTNET}/transaction/${v}`;
  if (HASH_TRANSACAO.test(v)) return `${HASHSCAN_TESTNET}/transaction/${v.replace(/^0x/, '').toLowerCase()}`;
  return null;
}

/** Minted means the backend confirmed the serial on the ledger: status minted with a valid token and serial. */
export const emitido = (c: CertificadoApi) => c.status === 'minted' && ehEntidade(c.tokenId) && ehSerial(c.serialNumber);

const texto = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const inteiro = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
const objeto = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

export interface Metadados {
  nome: string | null; descricao: string | null; criador: string | null; formato: string | null;
  imagem: string | null; tipo: string | null;
  propriedades: [string, string][];
  atributos: [string, string][];
  // Fields the card reads, typed; null when absent or of the wrong type
  idAcordoOnchain: number | null; idPeriodo: number | null; produtor: string | null; valorTinybar: string | null;
  score: number | null; auditHash: string | null; txLiberacao: string | null; txHcs: string | null;
}

// Only plain values are listed; nested objects are not rendered as text
const primitivo = (v: unknown): string | null =>
  (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : null);

/** Reads the HIP-412 JSON defensively: every field is checked for type, nothing is assumed. */
export function lerMetadados(meta: unknown): Metadados {
  const m = objeto(meta) ?? {};
  const p = objeto(m.properties) ?? {};
  const propriedades = Object.entries(p).flatMap(([k, v]) => { const s = primitivo(v); return s == null ? [] : [[k, s] as [string, string]]; });
  const atributos = (Array.isArray(m.attributes) ? m.attributes : []).flatMap((a) => {
    const o = objeto(a); const k = texto(o?.trait_type); const v = primitivo(o?.value);
    return k && v != null ? [[k, v] as [string, string]] : [];
  });
  const valor = texto(p.amountTinybar);
  return {
    nome: texto(m.name), descricao: texto(m.description), criador: texto(m.creator), formato: texto(m.format),
    imagem: texto(m.image), tipo: texto(m.type), propriedades, atributos,
    idAcordoOnchain: inteiro(p.onchainAgreementId), idPeriodo: inteiro(p.periodId), produtor: texto(p.producerAddress),
    valorTinybar: valor && /^\d+$/.test(valor) ? valor : null,
    // The batch score is a 0..1 fraction; the card shows the on-chain 0..100 scale
    score: scoreOnchain(p.score), auditHash: texto(p.auditHash),
    txLiberacao: texto(p.releaseTransactionHash) ?? texto(p.releaseTransactionId), txHcs: texto(p.hcsTransactionId),
  };
}

/** Year of the scored period, in UTC like the period itself; null without a valid start date. */
export function anoDoPeriodo(iso: string | null): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.getUTCFullYear();
}

/** A row the backend could not serve because it failed its integrity check. */
export interface CertificadoIlegivel { id: number; paymentId: number; agreementId: number }

/** One page of GET /certificates/mine: newest first; nextBefore is the cursor of the next page. */
export interface PaginaCertificados {
  certificados: CertificadoApi[];
  ilegiveis: CertificadoIlegivel[];
  proximo: number | null;
}

const idPositivo = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** Validates the page shape; anything off is an error, never an empty list. */
export function lerPagina(corpo: unknown): PaginaCertificados {
  const d = objeto(corpo);
  const lista = d?.certificates; const ileg = d?.unreadable; const prox = d?.nextBefore;
  if (!Array.isArray(lista) || !Array.isArray(ileg) || !(prox === null || idPositivo(prox))) throw new Error('certificates page');
  // Every row needs the ids the list builds its links and keys from
  if (!lista.every(c => idPositivo(objeto(c)?.id) && idPositivo(objeto(c)?.paymentId))) throw new Error('certificates page row');
  const ilegiveis = ileg.map((x) => {
    const o = objeto(x);
    if (!o || !idPositivo(o.id) || !idPositivo(o.paymentId) || !idPositivo(o.agreementId)) throw new Error('certificates page unreadable');
    return { id: o.id, paymentId: o.paymentId, agreementId: o.agreementId };
  });
  return { certificados: lista as CertificadoApi[], ilegiveis, proximo: prox };
}

export const clienteCertificados = {
  async meus(antesDe: number | null, signal?: AbortSignal): Promise<PaginaCertificados> {
    const r = await apiClient.get('/certificates/mine', { signal, ...(antesDe != null ? { params: { before: antesDe } } : {}) });
    if (!r.data?.success) throw new Error('certificates');
    return lerPagina(r.data.data);
  },
  async doPagamento(paymentId: number, signal?: AbortSignal): Promise<CertificadoApi> {
    const r = await apiClient.get(`/certificates/payment/${paymentId}`, { signal });
    if (!r.data?.success || !r.data.data) throw new Error('certificate');
    return r.data.data as CertificadoApi;
  },
};

function useCarga() {
  const atual = useRef<AbortController | null>(null);
  useEffect(() => () => atual.current?.abort(), []);
  return () => { atual.current?.abort(); const c = new AbortController(); atual.current = c; return c.signal; };
}

export type SituacaoLista =
  | { tipo: 'carregando' }
  | { tipo: 'pronto'; certificados: CertificadoApi[]; ilegiveis: CertificadoIlegivel[]; proximo: number | null; mais: 'ocioso' | 'carregando' | 'erro' }
  | { tipo: 'enderecoNaoVerificado' } | { tipo: 'indisponivel' } | { tipo: 'erro' };

// A backend without the route answers its default 404 page, not a JSON error.
const respostaJson = (e: unknown) => {
  const corpo = (e as { response?: { data?: unknown } }).response?.data;
  return corpo !== null && typeof corpo === 'object' && (corpo as { success?: unknown }).success === false;
};
const codigo = (e: unknown) => ((e as { response?: { data?: { data?: { code?: unknown } } } }).response?.data?.data?.code);
// A producer or investor whose wallet address was not proven by a signature
const semEnderecoProvado = (e: unknown) => statusHttp(e) === 403 && respostaJson(e) && codigo(e) === 'ADDRESS_NOT_VERIFIED';

export function situacaoDoErroLista(e: unknown): SituacaoLista {
  if (semEnderecoProvado(e)) return { tipo: 'enderecoNaoVerificado' };
  return statusHttp(e) === 404 && !respostaJson(e) ? { tipo: 'indisponivel' } : { tipo: 'erro' };
}

/** Producers and funders see certificates only through a wallet proven by signature; managers see all. */
export function podeListarCertificados(user: { role?: string; addressVerified?: boolean } | null | undefined): boolean {
  return user?.role === 'MANAGER' || user?.addressVerified === true;
}

export function useCertificados() {
  const [situacao, setSituacao] = useState<SituacaoLista>({ tipo: 'carregando' });
  const nova = useCarga();
  const { user } = useAuth();
  const pode = podeListarCertificados(user);
  const carregar = useCallback(async () => {
    const signal = nova();
    // The server would refuse (403): the answer is known, so no request is sent
    if (!pode) { setSituacao({ tipo: 'enderecoNaoVerificado' }); return; }
    setSituacao({ tipo: 'carregando' });
    try {
      const p = await clienteCertificados.meus(null, signal);
      if (!signal.aborted) setSituacao({ tipo: 'pronto', certificados: p.certificados, ilegiveis: p.ilegiveis, proximo: p.proximo, mais: 'ocioso' });
    } catch (e) {
      if (signal.aborted || cancelada(e)) return;
      const s = situacaoDoErroLista(e);
      // Expected states (wallet not proven, service not configured) are shown, not logged as failures
      if (s.tipo === 'erro') console.error('Listing certificates failed:', e);
      setSituacao(s);
    }
  }, [pode]); // eslint-disable-line react-hooks/exhaustive-deps
  // Next page after the last one shown; a failure keeps what is on screen and offers a retry
  const carregarMais = useCallback(async () => {
    if (situacao.tipo !== 'pronto' || situacao.proximo == null || situacao.mais === 'carregando') return;
    const antes = situacao; const signal = nova();
    setSituacao({ ...antes, mais: 'carregando' });
    try {
      const p = await clienteCertificados.meus(antes.proximo, signal);
      if (signal.aborted) return;
      const vistos = new Set(antes.certificados.map(c => c.id));
      const vistosI = new Set(antes.ilegiveis.map(c => c.id));
      setSituacao({
        tipo: 'pronto', mais: 'ocioso', proximo: p.proximo,
        certificados: [...antes.certificados, ...p.certificados.filter(c => !vistos.has(c.id))],
        ilegiveis: [...antes.ilegiveis, ...p.ilegiveis.filter(c => !vistosI.has(c.id))],
      });
    } catch (e) {
      if (signal.aborted || cancelada(e)) return;
      console.error('Listing more certificates failed:', e);
      setSituacao({ ...antes, mais: 'erro' });
    }
  }, [situacao]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void carregar(); }, [carregar]);
  return { situacao, recarregar: carregar, carregarMais };
}

export type SituacaoCertificado =
  | { tipo: 'carregando' } | { tipo: 'pronto'; certificado: CertificadoApi }
  | { tipo: 'naoEncontrado' } | { tipo: 'naoEmitido' } | { tipo: 'enderecoNaoVerificado' } | { tipo: 'integridade' }
  | { tipo: 'indisponivel' } | { tipo: 'erro' };

export function situacaoDoErroCertificado(e: unknown): SituacaoCertificado {
  if (semEnderecoProvado(e)) return { tipo: 'enderecoNaoVerificado' };
  // The stored record no longer matches its own hash or has bad fields: never shown as a certificate
  if (statusHttp(e) === 500 && respostaJson(e) && codigo(e) === 'INTEGRITY_FAILED') return { tipo: 'integridade' };
  if (statusHttp(e) !== 404) return { tipo: 'erro' };
  if (!respostaJson(e)) return { tipo: 'indisponivel' };
  return codigo(e) === 'NOT_ISSUED' ? { tipo: 'naoEmitido' } : { tipo: 'naoEncontrado' };
}

export function useCertificado(paymentId: number) {
  const [situacao, setSituacao] = useState<SituacaoCertificado>({ tipo: 'carregando' });
  const nova = useCarga();
  const carregar = useCallback(async () => {
    const signal = nova();
    if (!Number.isSafeInteger(paymentId) || paymentId < 0) { setSituacao({ tipo: 'naoEncontrado' }); return; }
    setSituacao({ tipo: 'carregando' });
    try {
      const certificado = await clienteCertificados.doPagamento(paymentId, signal);
      if (signal.aborted) return;
      // The answer must be the certificate that was asked for
      if (certificado.paymentId !== paymentId) {
        console.error(`Certificate answer for payment ${certificado.paymentId} while reading payment ${paymentId}`);
        setSituacao({ tipo: 'erro' });
        return;
      }
      setSituacao({ tipo: 'pronto', certificado });
    } catch (e) {
      if (signal.aborted || cancelada(e)) return;
      if (statusHttp(e) !== 404 && !semEnderecoProvado(e)) console.error(`Reading the certificate of payment ${paymentId} failed:`, e);
      setSituacao(situacaoDoErroCertificado(e));
    }
  }, [paymentId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void carregar(); }, [carregar]);
  return { situacao, recarregar: carregar };
}
