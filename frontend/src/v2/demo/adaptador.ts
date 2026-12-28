/* In-memory backend of the demo. Installed as the adapter of the app's single API client, it answers every
 * request from the illustrative scenario (cenario.ts) and never falls through to the browser's network:
 * there is no default adapter behind it. Reads get the shapes the real routes answer; a request that would
 * change something (a paid action, a database write) is announced (acoes.ts) and never answered, so no
 * screen can show a result that did not happen. A read the scenario has no data for answers a JSON 404
 * and is recorded, so a test fails when a screen starts asking for something the demo cannot show. */
import { AxiosError, type AxiosAdapter, type AxiosInstance, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { encodeFunctionData, parseAbi } from 'viem';
import { ABI_DECIDE, ABI_REOPEN, CODIGO_VEREDITO, MOTIVO_MAX, MOTIVO_MIN, jcs, sha256Hex, type Veredito } from '../dados/gestor';
import { anunciar, nuncaResponde, type AcaoDemo } from './acoes';
import { ANOS_IM0010 } from './dadosInea';
import { ENDERECOS, ID_MANDATO, ID_TOKEN, usuarioDemo, type Cenario, type PapelDemo } from './cenario';

/** Marker the build check looks for in the demo chunk (scripts/check-demo.mjs). */
export const MARCA_ADAPTADOR = 'wata-demo:adaptador';

type Resposta = { status: number; corpo: unknown } | { acao: AcaoDemo };
type Rota = { metodo: string; padrao: RegExp; responder: (m: RegExpExecArray, ctx: Contexto) => Resposta | Promise<Resposta> };
interface Contexto { cenario: Cenario; papel: PapelDemo; params: URLSearchParams; corpo: Record<string, unknown> }

const rotasSemDados: string[] = [];
/** Reads the scenario could not answer on this page (each one is a gap of the demo data). */
export const leiturasSemDados = (): readonly string[] => rotasSemDados;

const ok = (data: unknown): Resposta => ({ status: 200, corpo: { success: true, data } });
const falha = (status: number, error: string, data: Record<string, unknown>): Resposta => ({ status, corpo: { success: false, error, data } });
const acao = (a: AcaoDemo): Resposta => ({ acao: a });
const naoEncontrado = () => falha(404, 'Not found', { code: 'NOT_FOUND' });
const ROLE: Record<PapelDemo, string> = { produtor: 'PRODUCER', financiador: 'INVESTOR', comite: 'MANAGER' };

function acordo(ctx: Contexto, id: string) {
  return ctx.cenario.acordos.find(a => a.id === Number(id)) ?? null;
}

// Answer of GET /periods/agreement/:id (backend routes/periods.ts)
function periodos(ctx: Contexto, id: string): Resposta {
  const a = acordo(ctx, id);
  if (!a) return naoEncontrado();
  if (a.blockchain_id == null) return falha(409, 'Agreement is not linked on-chain', { code: 'NOT_LINKED' });
  const lotes = ctx.cenario.lotes[a.id] ?? [];
  return ok({
    agreementId: a.id, onchainId: a.blockchain_id, unit: 'tinybar', source: 'mirror-node', readAt: new Date().toISOString(), truncated: false,
    periods: (ctx.cenario.periodos[a.id] ?? []).map(p => {
      const lote = lotes.find(l => l.id === p.batchId)!;
      return { periodId: p.periodId, batch: { id: lote.id, periodStart: lote.period_start ?? null, periodEnd: lote.period_end ?? null }, state: p.state, reopenings: p.reopenings ?? null, score: p.score, scoreVersion: 1, auditHash: lote.audit_hash, approvalDeadline: p.approvalDeadline,
        expired: p.state === 'PendingApproval' && !!p.approvalDeadline && Date.now() > Date.parse(p.approvalDeadline) };
    }),
    pendingWithdrawal: { address: a.producer_address.toLowerCase(), amount: '0', matchesRegistered: true },
  });
}

function pagamentosDe(ctx: Contexto) {
  return Object.values(ctx.cenario.pagamentos).flat();
}

// Free score preview: the demo holds the engine's result for whole calendar years with stored measurements
function previa(ctx: Contexto): Resposta {
  const de = String(ctx.corpo.from ?? ''); const ate = String(ctx.corpo.to ?? '');
  const ano = /^(\d{4})-01-01T00:00:00(\.000)?Z$/.exec(de)?.[1];
  const dados = ano && ate.startsWith(`${ano}-12-31T23:59:59`) ? ANOS_IM0010[ano] : undefined;
  if (!dados) return acao({ tipo: 'previaAno', detalhe: { anos: Object.keys(ANOS_IM0010).join(', ') } });
  return ok({ status: 'preview', measurements: dados.medicoes.length, report: dados.relatorio });
}

async function chamadaDecisao(ctx: Contexto, acordoId: string, periodoId: string): Promise<Resposta> {
  const veredito = ctx.corpo.verdict as Veredito;
  const a = acordo(ctx, acordoId);
  const p = a ? ctx.cenario.periodos[a.id]?.find(x => x.periodId === Number(periodoId)) : undefined;
  const lote = p ? ctx.cenario.lotes[a!.id].find(l => l.id === p.batchId) : undefined;
  if (!a || !p || !lote || a.blockchain_id == null || (veredito !== 'approve' && veredito !== 'reject')) return falha(404, 'Period not found', { code: 'PERIOD_NOT_PENDING' });
  const caseRef = `urn:coorre:case:wata:296:${ENDERECOS.escrow}:${a.blockchain_id}:${p.periodId}`;
  const document = {
    format: 'coorre-decision/1' as const, hostId: 'wata', decisionPoint: 'approve-or-reject-period', case_ref: caseRef, case_id: await sha256Hex(caseRef),
    chainId: 296, escrow: ENDERECOS.escrow, agreementId: String(a.blockchain_id), periodId: String(p.periodId), auditHash: lote.audit_hash,
    score: String(p.score), scoreVersion: '1', verdict: veredito, mandateId: ID_MANDATO.slice(2), delegate: ENDERECOS.comite, path: 'A',
  };
  const evidenceHash = await sha256Hex(jcs(document));
  const data = encodeFunctionData({ abi: ABI_DECIDE, functionName: 'decide',
    args: [ID_MANDATO, BigInt(a.blockchain_id), BigInt(p.periodId), `0x${lote.audit_hash}` as `0x${string}`, CODIGO_VEREDITO[veredito], `0x${evidenceHash}` as `0x${string}`] });
  return ok({ to: ENDERECOS.portao, data, evidenceHash, document, approvalDeadline: Math.floor(Date.parse(p.approvalDeadline ?? '') / 1000) || 0 });
}

// Answer of POST /decisions/reopen/:agreementId/:periodId (backend routes/decisions.ts): the rules of the contract hold here too
async function chamadaReabertura(ctx: Contexto, acordoId: string, periodoId: string): Promise<Resposta> {
  const motivo = typeof ctx.corpo.reason === 'string' ? ctx.corpo.reason.trim() : '';
  if (motivo.length < MOTIVO_MIN || motivo.length > MOTIVO_MAX) return falha(400, 'Invalid reason', { code: 'INVALID_REASON' });
  const a = acordo(ctx, acordoId);
  const p = a ? ctx.cenario.periodos[a.id]?.find(x => x.periodId === Number(periodoId)) : undefined;
  const lote = p ? ctx.cenario.lotes[a!.id].find(l => l.id === p.batchId) : undefined;
  if (!a || !p || !lote || a.blockchain_id == null) return falha(404, 'Period not found', { code: 'PERIOD_NOT_BELOW_THRESHOLD' });
  if (p.state !== 'BelowThreshold') return falha(409, 'Period not below the threshold', { code: 'PERIOD_NOT_BELOW_THRESHOLD' });
  const caseRef = `urn:coorre:case:wata:296:${ENDERECOS.escrow}:${a.blockchain_id}:${p.periodId}`;
  const reasonHash = await sha256Hex(motivo);
  const document = {
    format: 'coorre-decision/1' as const, hostId: 'wata', decisionPoint: 'reopen-below-threshold-period' as const, case_ref: caseRef, case_id: await sha256Hex(caseRef),
    chainId: 296, escrow: ENDERECOS.escrow, agreementId: String(a.blockchain_id), periodId: String(p.periodId), auditHash: lote.audit_hash,
    score: String(p.score), scoreVersion: '1', verdict: 'reopen' as const, reasonHash, mandateId: ID_MANDATO.slice(2), delegate: ENDERECOS.comite, path: 'A',
  };
  const evidenceHash = await sha256Hex(jcs(document));
  const data = encodeFunctionData({ abi: ABI_REOPEN, functionName: 'reopen',
    args: [ID_MANDATO, BigInt(a.blockchain_id), BigInt(p.periodId), `0x${lote.audit_hash}` as `0x${string}`, `0x${reasonHash}` as `0x${string}`, `0x${evidenceHash}` as `0x${string}`] });
  return ok({ to: ENDERECOS.portao, data, evidenceHash, reasonHash, document });
}

const ABI_DEPOSITO = parseAbi(['function deposit(uint256 agreementId) payable']);

function chamadaDeposito(ctx: Contexto, id: string): Resposta {
  const a = acordo(ctx, id);
  const valor = String(ctx.corpo.amountTinybar ?? '');
  if (!a) return falha(404, 'Agreement not found', { reason: 'not_found' });
  if (a.blockchain_id == null) return falha(409, 'Agreement is not linked', { reason: 'not_linked' });
  if (!/^[1-9]\d*$/.test(valor)) return falha(400, 'Invalid amount', { reason: 'invalid_amount' });
  if (ctx.papel !== 'financiador' || a.investor_address?.toLowerCase() !== ENDERECOS.financiador) return falha(403, 'Not the funder', { reason: 'not_funder' });
  return ok({ contract: ENDERECOS.escrow, function: 'deposit', args: { agreementId: a.blockchain_id }, payableTinybar: valor,
    callData: encodeFunctionData({ abi: ABI_DEPOSITO, functionName: 'deposit', args: [BigInt(a.blockchain_id)] }), signer: ENDERECOS.financiador });
}

const ROTAS: Rota[] = [
  // ------------------------------------------------------------------ reads
  { metodo: 'GET', padrao: /^\/agreements$/, responder: (_m, ctx) => (ctx.papel === 'produtor' ? falha(403, 'Forbidden', { code: 'FORBIDDEN_ROLE' }) : ok(ctx.cenario.acordos)) },
  { metodo: 'GET', padrao: /^\/agreements\/producer\/([^/]+)$/, responder: (m, ctx) => ok(ctx.cenario.acordos.filter(a => a.producer_address.toLowerCase() === decodeURIComponent(m[1]).toLowerCase())) },
  { metodo: 'GET', padrao: /^\/agreements\/(\d+)$/, responder: (m, ctx) => { const a = acordo(ctx, m[1]); return a ? ok(a) : naoEncontrado(); } },
  { metodo: 'GET', padrao: /^\/agreements\/(\d+)\/payments$/, responder: (m, ctx) => ok(ctx.cenario.pagamentos[Number(m[1])] ?? []) },
  { metodo: 'GET', padrao: /^\/agreements\/(\d+)\/balance$/, responder: (m, ctx) => {
    const a = acordo(ctx, m[1]); if (!a) return naoEncontrado();
    const s = ctx.cenario.saldo[a.id];
    return s ? ok({ ...s, readAt: new Date().toISOString() }) : falha(409, 'Agreement is not linked on-chain', { code: 'NOT_LINKED' });
  } },
  { metodo: 'GET', padrao: /^\/periods\/agreement\/(\d+)$/, responder: (m, ctx) => periodos(ctx, m[1]) },
  { metodo: 'GET', padrao: /^\/oracle\/batches\/agreement\/(\d+)$/, responder: (m, ctx) => ok(ctx.cenario.lotes[Number(m[1])] ?? []) },
  { metodo: 'GET', padrao: /^\/oracle\/batch\/(\d+)\/audit-document$/, responder: (m, ctx) => {
    const d = ctx.cenario.documentos[Number(m[1])];
    return d ? ok({ batchId: Number(m[1]), document: d.document, auditHash: d.auditHash }) : naoEncontrado();
  } },
  { metodo: 'GET', padrao: /^\/oracle\/stats$/, responder: () => ok({ pendingBatches: 0, recentSubmissions: 2, lastActivity: '2026-10-12T12:01:00.000Z' }) },
  { metodo: 'GET', padrao: /^\/oracle\/logs$/, responder: (_m, ctx) => ok(Object.values(ctx.cenario.lotes).flat().map(l => ({
    id: l.id, batch_id: l.id, action: 'score_period_submitted', timestamp: l.created_at, transaction_hash: l.transaction_hash ?? null,
  })).sort((a, b) => b.timestamp.localeCompare(a.timestamp))) },
  { metodo: 'GET', padrao: /^\/measurements$/, responder: (_m, ctx) => {
    const estacao = ctx.params.get('station'); const de = ctx.params.get('from'); const ate = ctx.params.get('to');
    const t = (s: string | null, fim: boolean) => (s ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T${fim ? '23:59:59' : '00:00:00'}Z` : s) : NaN);
    return ok(ctx.cenario.medicoes.filter(x => (!estacao || x.station_code === estacao)
      && (!de || Date.parse(x.sampled_at) >= t(de, false)) && (!ate || Date.parse(x.sampled_at) <= t(ate, true))));
  } },
  { metodo: 'GET', padrao: /^\/certificates\/mine$/, responder: (_m, ctx) => ok({ certificates: Object.values(ctx.cenario.certificados), unreadable: [], nextBefore: null }) },
  { metodo: 'GET', padrao: /^\/certificates\/payment\/(\d+)$/, responder: (m, ctx) => {
    const c = ctx.cenario.certificados[Number(m[1])];
    if (c) return ok(c);
    return pagamentosDe(ctx).some(p => p.id === Number(m[1])) ? falha(404, 'No certificate for this payment yet', { code: 'NOT_ISSUED' }) : naoEncontrado();
  } },
  // NFT delivery (backend services/certificateDelivery.ts): minted, still in the illustrative treasury, producer not associated yet
  { metodo: 'GET', padrao: /^\/certificates\/(\d+)\/delivery$/, responder: (m, ctx) => {
    const c = Object.values(ctx.cenario.certificados).find(x => x.id === Number(m[1]));
    if (!c || ctx.papel === 'financiador') return naoEncontrado();
    return ok({ certificateId: c.id, tokenId: ID_TOKEN, serialNumber: c.serialNumber, tokenEvmAddress: ENDERECOS.token, producerAddress: ENDERECOS.produtor,
      producerAccountId: '0.0.0', autoAssociation: false, associated: false, owner: '0.0.0', delivered: false, treasuryAccountId: '0.0.0',
      associateCall: { to: ENDERECOS.token, data: '0x0a754de6' }, deliveryTransactionId: null });
  } },
  { metodo: 'GET', padrao: /^\/certificates\/(\d+)\/signatures$/, responder: (m, ctx) => {
    const c = Object.values(ctx.cenario.certificados).find(x => x.id === Number(m[1]));
    return c ? ok({ scheduleId: '0.0.0', collected: 2, required: 2, executed: true, deleted: false, expiresAt: null, expired: false }) : naoEncontrado();
  } },
  { metodo: 'GET', padrao: /^\/payments\/investments\/(\d+)$/, responder: (m, ctx) => ok(ctx.cenario.depositos[parseInt(m[1], 10)] ?? []) },
  { metodo: 'GET', padrao: /^\/payments\/stats$/, responder: () => ok({ pendingPayments: 0, totalPendingAmount: '0' }) },
  { metodo: 'GET', padrao: /^\/payments\/history$/, responder: (_m, ctx) => ok({ payments: pagamentosDe(ctx) }) },
  { metodo: 'GET', padrao: /^\/auth\/profile$/, responder: (_m, ctx) => {
    const u = usuarioDemo(ctx.papel);
    return ok({ id: u.id, email: u.email, name: u.name, role: u.role, address: u.address, addressVerified: true });
  } },
  // ------------------------------------------------------------------ free calls that only read or prepare
  { metodo: 'POST', padrao: /^\/oracle\/score-period\/preview$/, responder: (_m, ctx) => previa(ctx) },
  { metodo: 'POST', padrao: /^\/payments\/reconcile$/, responder: () => ok([]) },
  { metodo: 'POST', padrao: /^\/decisions\/call\/(\d+)\/(\d+)$/, responder: (m, ctx) => chamadaDecisao(ctx, m[1], m[2]) },
  { metodo: 'POST', padrao: /^\/decisions\/reopen\/(\d+)\/(\d+)$/, responder: (m, ctx) => chamadaReabertura(ctx, m[1], m[2]) },
  { metodo: 'POST', padrao: /^\/payments\/deposit-call\/(\d+)$/, responder: (m, ctx) => chamadaDeposito(ctx, m[1]) },
  { metodo: 'POST', padrao: /^\/payments\/withdraw-call$/, responder: () => falha(409, 'There is nothing to withdraw for this wallet', { reason: 'nothing_to_withdraw' }) },
  { metodo: 'POST', padrao: /^\/certificates\/(\d+)\/confirm$/, responder: (m, ctx) => {
    const c = Object.values(ctx.cenario.certificados).find(x => x.id === Number(m[1]));
    return c ? ok({ status: 'minted', tokenId: c.tokenId, serialNumber: c.serialNumber, metadataUri: c.metadataUri }) : naoEncontrado();
  } },
  // ------------------------------------------------------------------ writes: announced, never sent
  { metodo: 'POST', padrao: /^\/agreements$/, responder: () => acao({ tipo: 'criarAcordo' }) },
  { metodo: 'POST', padrao: /^\/agreements\/\d+\/link-onchain$/, responder: () => acao({ tipo: 'vincular' }) },
  { metodo: 'POST', padrao: /^\/oracle\/score-period$/, responder: () => acao({ tipo: 'nota', custo: 'nota' }) },
  { metodo: 'POST', padrao: /^\/payments\/trigger-check\/\d+$/, responder: () => acao({ tipo: 'liberacao', custo: 'liberacao' }) },
  { metodo: 'POST', padrao: /^\/payments\/process\/\d+$/, responder: () => acao({ tipo: 'reprocessar', custo: 'liberacao' }) },
  { metodo: 'POST', padrao: /^\/certificates\/payment\/\d+\/prepare$/, responder: () => acao({ tipo: 'nftPreparar', custo: 'nftPreparar' }) },
  { metodo: 'POST', padrao: /^\/measurements$/, responder: () => acao({ tipo: 'medicoes' }) },
  { metodo: 'POST', padrao: /^\/measurements\/import-inea$/, responder: () => acao({ tipo: 'importarInea' }) },
  { metodo: 'PUT', padrao: /^\/auth\/profile$/, responder: () => acao({ tipo: 'conta' }) },
  { metodo: 'POST', padrao: /^\/auth\/change-password$/, responder: () => acao({ tipo: 'conta' }) },
];

function caminhoDe(config: InternalAxiosRequestConfig): { caminho: string; params: URLSearchParams } {
  const base = config.baseURL ?? '';
  let url = config.url ?? '';
  if (base && url.startsWith(base)) url = url.slice(base.length);
  const u = new URL(url.startsWith('/') ? url : `/${url}`, 'http://demo.invalid');
  const params = new URLSearchParams(u.search);
  for (const [k, v] of Object.entries((config.params ?? {}) as Record<string, unknown>)) if (v != null) params.set(k, String(v));
  return { caminho: u.pathname.replace(/\/+$/, '') || '/', params };
}

function corpoDe(config: InternalAxiosRequestConfig): Record<string, unknown> {
  if (typeof config.data !== 'string') return (config.data ?? {}) as Record<string, unknown>;
  const ct = String(config.headers?.['Content-Type'] ?? '');
  if (!ct.includes('json')) return {};
  return JSON.parse(config.data) as Record<string, unknown>;
}

/** Adapter answering from the scenario. Unknown writes are announced like the known ones; unknown reads are a 404. */
export function criarAdaptador(papel: PapelDemo, cenario: () => Promise<Cenario>): AxiosAdapter {
  return async (config) => {
    const metodo = (config.method ?? 'get').toUpperCase();
    const { caminho, params } = caminhoDe(config);
    const ctx: Contexto = { cenario: await cenario(), papel, params, corpo: corpoDe(config) };
    const rota = ROTAS.find(r => r.metodo === metodo && r.padrao.test(caminho));
    let r: Resposta;
    if (rota) r = await rota.responder(rota.padrao.exec(caminho)!, ctx);
    else if (metodo === 'GET') {
      rotasSemDados.push(`${metodo} ${caminho}`);
      console.error(`[${MARCA_ADAPTADOR}] the demo has no data for ${metodo} ${caminho}`);
      r = naoEncontrado();
    } else r = acao({ tipo: 'servidor', detalhe: { pedido: `${metodo} ${caminho}` } });
    if ('acao' in r) {
      anunciar(r.acao);
      return nuncaResponde<AxiosResponse>();
    }
    const resposta: AxiosResponse = { data: r.corpo, status: r.status, statusText: String(r.status), headers: {}, config, request: { demo: true } };
    if (r.status >= 400) throw new AxiosError(`Request failed with status code ${r.status}`, r.status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST, config, resposta.request, resposta);
    return resposta;
  };
}

/** Puts the demo adapter on the app's API client. The role decides only what the demo user is. */
export function instalarAdaptador(cliente: AxiosInstance, papel: PapelDemo, cenario: () => Promise<Cenario>): void {
  cliente.defaults.adapter = criarAdaptador(papel, cenario);
}

export const papelDoUsuario = (papel: PapelDemo) => ROLE[papel];
