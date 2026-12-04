/* Create an agreement (MANAGER). The backend stores it with its escrow terms and answers the exact
 * createAgreement call the admin threshold account (2-of-3) must sign on the escrow; the server never
 * creates it on-chain. The manager then links the on-chain agreement on the operation screen, where
 * the backend checks every term against the chain. Nothing here signs or pays. */
import '../ds/i18n-gestao';
import './telas.css';
import './gestao.css';
import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Botao, Campo, Cartao, Hash, Seletor, useT, type Chave } from '../ds';
import { criarAcordo, lerFalha, registrarSeInesperada, valida, type AcordoCriado, type Falha, type NovoAcordo } from '../dados/gestao';
import { hbarParaTinybar } from '../dados/unidades';
import { formatarHbar } from '../dados/hbar';
import { AvisoInline, MensagemFalha, Voltar } from './gestaoComum';

type CampoForm = 'producerName' | 'producerAddress' | 'funderAddress' | 'stationCode' | 'hectares' | 'baseValue' | 'periodAmount'
  | 'scoreThreshold' | 'periodCount' | 'durationDays' | 'locationLat' | 'locationLng';
const ORDEM: CampoForm[] = ['producerName', 'producerAddress', 'funderAddress', 'stationCode', 'hectares', 'baseValue', 'periodAmount', 'scoreThreshold', 'periodCount', 'durationDays', 'locationLat', 'locationLng'];
const id = (c: CampoForm) => `novo-${c}`;

const FALHAS: Record<string, Chave> = {
  FORBIDDEN_FIELD: 'novoAcordo.falha.campoProibido', INVALID_INPUT: 'novoAcordo.falha.invalido', FORBIDDEN_ROLE: 'gestao.falha.papel',
};

// Decimal coordinate in either language (no thousands grouping), inside its range
function coordenada(v: string, limite: number): number | null | 'erro' {
  const s = v.trim().replace(',', '.');
  if (s === '') return null;
  if (!/^-?\d{1,3}(\.\d{1,8})?$/.test(s)) return 'erro';
  const n = Number(s);
  return Math.abs(n) <= limite ? n : 'erro';
}

export function NovoAcordoTela() {
  const t = useT();
  const [v, setV] = useState<Record<CampoForm, string>>({ producerName: '', producerAddress: '', funderAddress: '', stationCode: '', hectares: '', baseValue: '', periodAmount: '', scoreThreshold: '', periodCount: '', durationDays: '', locationLat: '', locationLng: '' });
  const [modo, setModo] = useState<'AUTO' | 'HYBRID'>('HYBRID');
  const [erros, setErros] = useState<Partial<Record<CampoForm, string>>>({});
  const [estado, setEstado] = useState<{ fase: 'editar' } | { fase: 'enviando' } | { fase: 'falha'; falha: Falha } | { fase: 'criado'; acordo: AcordoCriado }>({ fase: 'editar' });
  const enviando = useRef(false);
  const muda = (c: CampoForm) => (e: React.ChangeEvent<HTMLInputElement>) => setV(x => ({ ...x, [c]: e.target.value }));

  function validar(): { erros: Partial<Record<CampoForm, string>>; corpo?: NovoAcordo } {
    const e: Partial<Record<CampoForm, string>> = {};
    if (v.producerName.trim().length < 2) e.producerName = t('novoAcordo.erro.nome');
    if (!valida.evm(v.producerAddress)) e.producerAddress = t('novoAcordo.erro.endereco');
    if (!valida.evm(v.funderAddress)) e.funderAddress = t('novoAcordo.erro.endereco');
    else if (v.funderAddress.trim().toLowerCase() === v.producerAddress.trim().toLowerCase()) e.funderAddress = t('novoAcordo.erro.mesmaConta');
    if (!valida.estacao(v.stationCode)) e.stationCode = t('novoAcordo.erro.estacao');
    if (!valida.inteiroPositivo(v.hectares)) e.hectares = t('novoAcordo.erro.inteiro');
    if (!valida.inteiroPositivo(v.baseValue)) e.baseValue = t('novoAcordo.erro.inteiro');
    const valor = hbarParaTinybar(v.periodAmount, t.idioma);
    if (!valor.ok) e.periodAmount = t(`novoAcordo.erro.valor.${valor.erro}` as Chave);
    const limiar = Number(v.scoreThreshold);
    if (!/^\d{1,3}$/.test(v.scoreThreshold.trim()) || limiar < 1 || limiar > 100) e.scoreThreshold = t('novoAcordo.erro.limiar');
    if (!valida.periodos(v.periodCount)) e.periodCount = t('novoAcordo.erro.periodos');
    if (v.durationDays.trim() !== '' && !valida.inteiroPositivo(v.durationDays)) e.durationDays = t('novoAcordo.erro.inteiro');
    const lat = coordenada(v.locationLat, 90); const lng = coordenada(v.locationLng, 180);
    if (lat === 'erro') e.locationLat = t('novoAcordo.erro.latitude');
    if (lng === 'erro') e.locationLng = t('novoAcordo.erro.longitude');
    if ((lat === null) !== (lng === null) && lat !== 'erro' && lng !== 'erro') e[lat === null ? 'locationLat' : 'locationLng'] = t('novoAcordo.erro.par');
    if (Object.keys(e).length > 0 || !valor.ok) return { erros: e };
    return {
      erros: e,
      corpo: {
        producerName: v.producerName.trim(), producerAddress: v.producerAddress.trim(), funderAddress: v.funderAddress.trim(),
        // guard-allow: float-money hectares and baseValue are integers of at most 9 digits (checked above), exact as numbers; the amount is valor.tinybar
        stationCode: v.stationCode.trim(), hectares: Number(v.hectares), baseValue: Number(v.baseValue), periodAmount: valor.tinybar,
        scoreThreshold: limiar, periodCount: Number(v.periodCount), governanceMode: modo,
        ...(v.durationDays.trim() ? { durationDays: Number(v.durationDays) } : {}),
        ...(typeof lat === 'number' && typeof lng === 'number' ? { locationLat: lat, locationLng: lng } : {}),
      },
    };
  }

  async function enviar(ev: FormEvent) {
    ev.preventDefault();
    if (enviando.current) return;
    const r = validar(); setErros(r.erros);
    const primeiro = ORDEM.find(c => r.erros[c]);
    if (primeiro || !r.corpo) { if (primeiro) document.getElementById(id(primeiro))?.focus(); return; }
    enviando.current = true; setEstado({ fase: 'enviando' });
    try {
      setEstado({ fase: 'criado', acordo: await criarAcordo(r.corpo) });
    } catch (e) {
      const f = lerFalha(e); registrarSeInesperada('Creating the agreement', e, f);
      // A field the server named gets its own message next to the field
      const campo = typeof f.dados.field === 'string' && (ORDEM as string[]).includes(f.dados.field) ? f.dados.field as CampoForm : null;
      if (campo) { setErros({ [campo]: t('novoAcordo.erro.servidor') }); document.getElementById(id(campo))?.focus(); }
      setEstado({ fase: 'falha', falha: f });
    } finally { enviando.current = false; }
  }

  if (estado.fase === 'criado') {
    const a = estado.acordo; const args = a.escrowCall.args;
    const valor = formatarHbar(args.periodAmount, t.idioma);
    return (
      <div className="pagina">
        <header className="pagina-cab">
          <Voltar para="/v2/acordos" rotulo={t('acordos.titulo')} />
          <h1>{t('novoAcordo.criadoTitulo', { id: a.id })}</h1>
          <p className="lead">{t('novoAcordo.criadoLead')}</p>
        </header>
        <div className="grade">
          <Cartao className="c-12" titulo={t('novoAcordo.chamadaTitulo')}>
            <div className="pilha">
              <p className="pequeno secundario">{t('novoAcordo.chamadaTexto')}</p>
              <dl className="gestor-doc">
                <div className="par"><dt>{t('novoAcordo.funcao')}</dt><dd className="mono">createAgreement</dd></div>
                <div className="par"><dt>{t('acordos.produtor')}</dt><dd><Hash valor={args.producer} rotulo={t('acordos.produtor')} curto={false} /></dd></div>
                <div className="par"><dt>{t('novoAcordo.financiador')}</dt><dd><Hash valor={args.funder} rotulo={t('novoAcordo.financiador')} curto={false} /></dd></div>
                <div className="par"><dt>{t('comum.valorPeriodo')}</dt><dd className="mono">{args.periodAmount} tinybar{valor ? ` (${valor} HBAR)` : ''}</dd></div>
                <div className="par"><dt>{t('comum.limiar')}</dt><dd className="mono">{args.scoreThreshold}</dd></div>
                <div className="par"><dt>{t('novoAcordo.periodosPermitidos')}</dt><dd className="mono">{args.periodCount}</dd></div>
                <div className="par"><dt>{t('novoAcordo.modo')}</dt><dd className="mono">{args.mode}</dd></div>
                <div className="par"><dt>{t('novoAcordo.hashLocal')}</dt><dd><Hash valor={a.agreementHash} rotulo={t('novoAcordo.hashLocal')} /></dd></div>
              </dl>
              <AvisoInline tipo="info" titulo={t('novoAcordo.proximoTitulo')}>{t('novoAcordo.proximoTexto')}</AvisoInline>
              <div className="form-acoes">
                <Link className="botao b-primario b-m" to={`/v2/operar/${a.id}`}><span className="b-nivel" aria-hidden="true" /><span className="b-sup">{t('novoAcordo.irVincular')}</span></Link>
                <Link className="pequeno" to={`/v2/acordos/${a.id}`}>{t('acordos.abrir')}</Link>
              </div>
            </div>
          </Cartao>
        </div>
      </div>
    );
  }

  const c = (k: CampoForm, extra: Partial<React.ComponentProps<typeof Campo>> = {}) => (
    <Campo id={id(k)} rotulo={t(`novoAcordo.campo.${k}` as Chave)} value={v[k]} onChange={muda(k)} erro={erros[k]} {...extra} />
  );
  return (
    <div className="pagina">
      <header className="pagina-cab">
        <Voltar para="/v2/acordos" rotulo={t('acordos.titulo')} />
        <h1>{t('novoAcordo.titulo')}</h1>
        <p className="lead">{t('novoAcordo.lead')}</p>
        <div className="linha"><span className="rotulo-dado real">{t('comum.testnet')}</span></div>
      </header>
      <div className="grade">
        <Cartao className="c-12">
          <form className="form-grade" onSubmit={enviar} noValidate aria-label={t('novoAcordo.titulo')}>
            <h2 className="form-secao">{t('novoAcordo.secaoPartes')}</h2>
            {c('producerName', { autoComplete: 'off', className: 'inteira' })}
            {c('producerAddress', { mono: true, autoComplete: 'off', spellCheck: false, ajuda: t('novoAcordo.ajuda.produtor') })}
            {c('funderAddress', { mono: true, autoComplete: 'off', spellCheck: false, ajuda: t('novoAcordo.ajuda.financiador') })}
            <h2 className="form-secao">{t('novoAcordo.secaoArea')}</h2>
            {c('stationCode', { mono: true, autoComplete: 'off', spellCheck: false, ajuda: t('novoAcordo.ajuda.estacao') })}
            {c('hectares', { inputMode: 'numeric' })}
            {c('baseValue', { inputMode: 'numeric', ajuda: t('novoAcordo.ajuda.valorBase') })}
            {c('durationDays', { inputMode: 'numeric', ajuda: t('novoAcordo.ajuda.opcional') })}
            {c('locationLat', { inputMode: 'decimal', ajuda: t('novoAcordo.ajuda.opcional') })}
            {c('locationLng', { inputMode: 'decimal', ajuda: t('novoAcordo.ajuda.opcional') })}
            <h2 className="form-secao">{t('novoAcordo.secaoTermos')}</h2>
            {c('periodAmount', { inputMode: 'decimal', sufixo: 'HBAR', ajuda: t('novoAcordo.ajuda.valorPeriodo') })}
            {c('scoreThreshold', { inputMode: 'numeric', ajuda: t('novoAcordo.ajuda.limiar') })}
            {c('periodCount', { inputMode: 'numeric', ajuda: t('novoAcordo.ajuda.periodos') })}
            <Seletor rotulo={t('novoAcordo.modo')} valor={modo} aoMudar={setModo}
              opcoes={[{ valor: 'HYBRID', rotulo: t('comum.hibrido'), descricao: t('novoAcordo.modoHibrido') }, { valor: 'AUTO', rotulo: t('comum.automatico'), descricao: t('novoAcordo.modoAuto') }]} />
            <div className="inteira pilha">
              {estado.fase === 'falha' && <MensagemFalha falha={estado.falha} mapa={FALHAS} padrao="novoAcordo.falha.erro" />}
              <p className="pequeno secundario">{t('novoAcordo.semCusto')}</p>
              <div className="form-acoes"><Botao type="submit" ocupado={estado.fase === 'enviando'} disabled={estado.fase === 'enviando'}>{t('novoAcordo.criar')}</Botao></div>
            </div>
          </form>
        </Cartao>
      </div>
    </div>
  );
}
