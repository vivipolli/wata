/* Measurements (MANAGER): import the canonical INEA CSV, enter measurements by hand, and read what is
 * stored for a station. The import is checked first without storing anything (the backend accounts for
 * every row and lists what would block it); only then can the manager store it. Re-importing the same
 * file stores nothing twice. Nothing here signs or pays. */
import '../ds/i18n-gestao';
import './telas.css';
import './gestao.css';
import { useContext, useId, useRef, useState, type FormEvent } from 'react';
import { Abas, Botao, Campo, Cartao, EstadoVisual, Seletor, Tabela, fmtNum, idAba, idPainel, useT, type Chave } from '../ds';
import { lerFalha, registrarSeInesperada, type Falha } from '../dados/gestao';
import {
  MAX_CSV_BYTES, PARAMETROS, consultarMedicoes, importarInea, invalidosDoLote, lancarMedicoes, lerEstacoes, sha256DoArquivo, shaValido,
  type MedicaoApi, type MedicaoNova, type RelatorioImportacao, type ResultadoImportacao,
} from '../dados/medicoes';
import { AvisoInline, MensagemFalha, dataHoraCurta } from './gestaoComum';
import { SlotMedicoes } from './slotMedicoes';

type Aba = 'importar' | 'lancar' | 'consultar';

const FALHA_IMPORTACAO: Record<string, Chave> = {
  INVALID_INPUT: 'medicoes.falha.INVALID_INPUT', UNSUPPORTED_MEDIA_TYPE: 'medicoes.falha.UNSUPPORTED_MEDIA_TYPE', PAYLOAD_TOO_LARGE: 'medicoes.falha.PAYLOAD_TOO_LARGE',
  IMPORT_BLOCKED: 'medicoes.falha.IMPORT_BLOCKED', FORBIDDEN_ROLE: 'gestao.falha.papel',
};

function Contagem({ r }: { r: RelatorioImportacao }) {
  const t = useT(); const n = (v: number) => fmtNum(v, t.idioma, 0);
  const malformadas = Object.values(r.malformedStations ?? {}).reduce((a, b) => a + b, 0);
  return (
    <dl className="resumo-num">
      <div><dt>{t('medicoes.lidas')}</dt><dd>{n(r.rowsRead)}</dd></div>
      <div><dt>{t('medicoes.dasEstacoes')}</dt><dd>{n(r.inScope)}</dd></div>
      <div><dt>{t('medicoes.aImportar')}</dt><dd>{n(r.imported)}</dd></div>
      <div><dt>{t('medicoes.foraDoEscopo')}</dt><dd>{n(r.outOfScope + malformadas)}</dd></div>
      <div><dt>{t('medicoes.semParametro')}</dt><dd>{n(r.skipped.parameter_not_in_rule)}</dd></div>
      <div><dt>{t('medicoes.semValor')}</dt><dd>{n(r.skipped.no_value)}</dd></div>
      <div><dt>{t('medicoes.rejeitadas')}</dt><dd>{n(r.rejected.invalidRows + r.rejected.unparsable_value)}</dd></div>
    </dl>
  );
}

function Importar() {
  const t = useT();
  const [csv, setCsv] = useState<File | null>(null);
  const [sha, setSha] = useState(''); const [estacoes, setEstacoes] = useState('');
  const [erros, setErros] = useState<{ csv?: string; sha?: string; estacoes?: string }>({});
  const [estado, setEstado] = useState<
    | { fase: 'editar' } | { fase: 'calculandoSha' } | { fase: 'conferindo' }
    | { fase: 'conferido' | 'importando'; r: Extract<ResultadoImportacao, { dryRun: true }>; texto: string; estacoes: string[]; sha: string }
    | { fase: 'importado'; r: Extract<ResultadoImportacao, { dryRun: false }> }
    | { fase: 'falha'; falha: Falha; bloqueios: string[] }>({ fase: 'editar' });
  const ocupado = useRef(false);
  const idCsv = useId(); const idPlanilha = useId();

  async function calcularSha(arquivo: File | undefined) {
    if (!arquivo) return;
    setEstado({ fase: 'calculandoSha' });
    try { setSha(await sha256DoArquivo(arquivo)); setErros(e => ({ ...e, sha: undefined })); }
    catch (e) { console.error('Fingerprinting the spreadsheet failed:', e); setErros(x => ({ ...x, sha: t('medicoes.erro.shaFalhou') })); }
    finally { setEstado({ fase: 'editar' }); }
  }

  async function conferir(ev: FormEvent) {
    ev.preventDefault();
    if (ocupado.current) return;
    const novos: typeof erros = {};
    if (!csv) novos.csv = t('medicoes.erro.semCsv');
    else if (csv.size > MAX_CSV_BYTES) novos.csv = t('medicoes.erro.grande', { mb: 40 });
    if (!shaValido(sha)) novos.sha = t('medicoes.erro.sha');
    const est = lerEstacoes(estacoes);
    if (!est.ok) novos.estacoes = est.invalidas.length ? t('medicoes.erro.estacoesInvalidas', { lista: est.invalidas.join(', ') }) : t('medicoes.erro.semEstacoes');
    setErros(novos);
    const primeiro = (['csv', 'sha', 'estacoes'] as const).find(k => novos[k]);
    if (primeiro || !csv || !est.ok) { document.getElementById(primeiro === 'csv' ? idCsv : primeiro === 'sha' ? 'imp-sha' : 'imp-estacoes')?.focus(); return; }
    ocupado.current = true; setEstado({ fase: 'conferindo' });
    try {
      const texto = await csv.text();
      const r = await importarInea(texto, sha, est.estacoes, true);
      if (r.dryRun) setEstado({ fase: 'conferido', r, texto, estacoes: est.estacoes, sha });
    } catch (e) {
      const f = lerFalha(e); registrarSeInesperada('Checking the INEA import', e, f);
      setEstado({ fase: 'falha', falha: f, bloqueios: [] });
    } finally { ocupado.current = false; }
  }

  async function importar() {
    if (ocupado.current || estado.fase !== 'conferido') return;
    ocupado.current = true; const atual = estado; setEstado({ ...atual, fase: 'importando' });
    try {
      const r = await importarInea(atual.texto, atual.sha, atual.estacoes, false);
      if (!r.dryRun) setEstado({ fase: 'importado', r });
    } catch (e) {
      const f = lerFalha(e); registrarSeInesperada('Storing the INEA import', e, f);
      const bloqueios = Array.isArray(f.dados.blockers) ? (f.dados.blockers as unknown[]).filter((b): b is string => typeof b === 'string') : [];
      setEstado({ fase: 'falha', falha: f, bloqueios });
    } finally { ocupado.current = false; }
  }

  return (
    <div className="pilha">
      <form className="form-grade" onSubmit={conferir} noValidate aria-label={t('medicoes.abaImportar')}>
        <p className="inteira pequeno secundario">{t('medicoes.importarTexto')}</p>
        <div className={`arquivo inteira ${erros.csv ? 'com-erro' : ''}`}>
          <label htmlFor={idCsv}>{t('medicoes.arquivoCsv')}</label>
          <input id={idCsv} type="file" accept=".csv,text/csv" aria-invalid={erros.csv ? true : undefined} aria-describedby={`${idCsv}-a`}
            onChange={e => { setCsv(e.target.files?.[0] ?? null); setEstado({ fase: 'editar' }); }} />
          <p id={`${idCsv}-a`} className={erros.csv ? 'campo-erro' : 'campo-ajuda'}><span>{erros.csv ?? t('medicoes.arquivoCsvAjuda')}</span></p>
        </div>
        <div className="arquivo">
          <label htmlFor={idPlanilha}>{t('medicoes.planilha')}</label>
          <input id={idPlanilha} type="file" accept=".xlsx,.xls,.ods" aria-describedby={`${idPlanilha}-a`} onChange={e => void calcularSha(e.target.files?.[0])} />
          <p id={`${idPlanilha}-a`} className="campo-ajuda"><span>{estado.fase === 'calculandoSha' ? t('medicoes.calculandoSha') : t('medicoes.planilhaAjuda')}</span></p>
        </div>
        <Campo id="imp-sha" rotulo={t('medicoes.sha')} value={sha} onChange={e => setSha(e.target.value)} erro={erros.sha} mono spellCheck={false} autoComplete="off" />
        <Campo id="imp-estacoes" className="inteira" rotulo={t('medicoes.estacoes')} value={estacoes} onChange={e => setEstacoes(e.target.value)} erro={erros.estacoes}
          mono spellCheck={false} autoComplete="off" ajuda={t('medicoes.estacoesAjuda')} />
        <div className="inteira form-acoes">
          <Botao type="submit" variante="secundario" ocupado={estado.fase === 'conferindo'} disabled={estado.fase === 'conferindo' || estado.fase === 'importando' || estado.fase === 'calculandoSha'}>{t('medicoes.conferir')}</Botao>
          <span className="pequeno secundario">{t('medicoes.conferirTexto')}</span>
        </div>
      </form>
      {estado.fase === 'conferindo' && <p role="status">{t('medicoes.conferindo')}</p>}
      {(estado.fase === 'conferido' || estado.fase === 'importando') && (
        <div className="pilha">
          <h3 className="cert-sub">{t('medicoes.relatorio')}</h3>
          <Contagem r={estado.r.report} />
          {estado.r.blockers.length > 0 ? (
            <AvisoInline titulo={t('medicoes.bloqueado')}><ul className="lista-simples">{estado.r.blockers.map(b => <li key={b} className="mono-quebra">{b}</li>)}</ul></AvisoInline>
          ) : estado.r.toImport === 0 ? <AvisoInline tipo="info" titulo={t('medicoes.nadaAImportar')} /> : (
            <div className="form-acoes">
              <Botao onClick={() => void importar()} ocupado={estado.fase === 'importando'} disabled={estado.fase === 'importando'}>{t('medicoes.importar', { n: fmtNum(estado.r.toImport, t.idioma, 0) })}</Botao>
              <span className="pequeno secundario">{t('medicoes.semCusto')}</span>
            </div>
          )}
          {estado.fase === 'importando' && <p role="status">{t('medicoes.importando')}</p>}
        </div>
      )}
      {estado.fase === 'importado' && (
        <AvisoInline tipo="ok" titulo={t('medicoes.importado', { n: fmtNum(estado.r.inserted, t.idioma, 0) })}>
          {estado.r.duplicates > 0 ? t('medicoes.duplicadas', { n: fmtNum(estado.r.duplicates, t.idioma, 0) }) : t('medicoes.semDuplicadas')}
        </AvisoInline>
      )}
      {estado.fase === 'falha' && (
        <MensagemFalha falha={estado.falha} mapa={FALHA_IMPORTACAO} padrao={estado.falha.status === 404 ? 'medicoes.falha.semRota' : 'medicoes.falha.erro'}
          extra={estado.bloqueios.length > 0 ? <ul className="lista-simples">{estado.bloqueios.map(b => <li key={b} className="mono-quebra">{b}</li>)}</ul> : undefined} />
      )}
    </div>
  );
}

type Linha = MedicaoNova & { chave: number };
const QUALIFICADORES = [{ valor: 'medido', q: null }, { valor: 'abaixo', q: '<' }, { valor: 'acima', q: '>' }, { valor: 'indefinido', q: '?' }] as const;
type Qualificador = typeof QUALIFICADORES[number]['valor'];

// A measured value typed in the reader's language. Only that language's decimal separator is accepted and
// no thousands grouping, as for HBAR amounts (dados/unidades.ts): "1.000" is one thousand in PT-BR and one
// in EN, and a value that feeds the score is refused rather than guessed.
export function lerValorMedido(texto: string, idioma: 'pt' | 'en'): number | null {
  const sep = idioma === 'en' ? '.' : ',';
  const m = new RegExp(`^(-?\\d+)(?:\\${sep}(\\d+))?$`).exec(texto.trim());
  if (!m) return null;
  const n = Number(m[2] === undefined ? m[1] : `${m[1]}.${m[2]}`);
  return Number.isFinite(n) ? n : null;
}

function Lancar() {
  const t = useT();
  const [estacao, setEstacao] = useState(''); const [data, setData] = useState('');
  const [parametro, setParametro] = useState(PARAMETROS[0].id); const [valor, setValor] = useState('');
  const [qualificador, setQualificador] = useState<Qualificador>('medido'); const [referencia, setReferencia] = useState('');
  const [erros, setErros] = useState<Partial<Record<'estacao' | 'data' | 'valor' | 'referencia', string>>>({});
  const [linhas, setLinhas] = useState<Linha[]>([]); const proxima = useRef(1);
  const [estado, setEstado] = useState<{ fase: 'editar' | 'gravando' } | { fase: 'gravado'; inserted: number; duplicates: number } | { fase: 'falha'; falha: Falha }>({ fase: 'editar' });
  const ocupado = useRef(false);
  const unidade = PARAMETROS.find(p => p.id === parametro)!.unidade;

  function adicionar(ev: FormEvent) {
    ev.preventDefault();
    const e: typeof erros = {};
    if (!/^[0-9A-Z]{6,20}$/.test(estacao.trim().toUpperCase())) e.estacao = t('novoAcordo.erro.estacao');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) e.data = t('medicoes.erro.data');
    const num = lerValorMedido(valor, t.idioma);
    if (num === null) e.valor = t('medicoes.erro.valor');
    if (referencia.trim().length < 3 || referencia.trim().length > 120) e.referencia = t('medicoes.erro.referencia');
    setErros(e);
    const primeiro = (['estacao', 'data', 'valor', 'referencia'] as const).find(k => e[k]);
    if (primeiro) { document.getElementById(`lanc-${primeiro}`)?.focus(); return; }
    const q = QUALIFICADORES.find(x => x.valor === qualificador)!.q;
    setLinhas(l => [...l, { chave: proxima.current++, stationCode: estacao.trim().toUpperCase(), sampledAt: data, parameter: parametro, value: num as number, unit: unidade, qualifier: q, source: 'MANUAL', sourceRef: referencia.trim() }]);
    setValor(''); setEstado({ fase: 'editar' });
    document.getElementById('lanc-valor')?.focus();
  }

  async function gravar() {
    if (ocupado.current || linhas.length === 0) return;
    ocupado.current = true; setEstado({ fase: 'gravando' });
    try {
      const r = await lancarMedicoes(linhas.map(({ chave: _c, ...m }) => m));
      setEstado({ fase: 'gravado', ...r }); setLinhas([]);
    } catch (e) {
      const f = lerFalha(e); registrarSeInesperada('Storing measurements', e, f);
      setEstado({ fase: 'falha', falha: f });
    } finally { ocupado.current = false; }
  }
  const invalidas = estado.fase === 'falha' ? invalidosDoLote(estado.falha.dados) : [];
  return (
    <div className="pilha">
      <form className="form-grade" onSubmit={adicionar} noValidate aria-label={t('medicoes.abaLancar')}>
        <p className="inteira pequeno secundario">{t('medicoes.lancarTexto')}</p>
        <Campo id="lanc-estacao" rotulo={t('comum.estacao')} value={estacao} onChange={e => setEstacao(e.target.value)} erro={erros.estacao} mono spellCheck={false} autoComplete="off" ajuda={t('novoAcordo.ajuda.estacao')} />
        <Campo id="lanc-data" className="campo-data" type="date" rotulo={t('medicoes.dataColeta')} value={data} onChange={e => setData(e.target.value)} erro={erros.data} />
        <Seletor rotulo={t('operar.nota.parametro')} valor={parametro} aoMudar={setParametro} opcoes={PARAMETROS.map(p => ({ valor: p.id, rotulo: p.id, descricao: p.unidade }))} />
        <Campo id="lanc-valor" rotulo={t('medicoes.valor')} value={valor} onChange={e => setValor(e.target.value)} erro={erros.valor} inputMode="decimal" sufixo={unidade} />
        <Seletor rotulo={t('medicoes.qualificador')} valor={qualificador} aoMudar={setQualificador}
          opcoes={QUALIFICADORES.map(q => ({ valor: q.valor, rotulo: t(`medicoes.q.${q.valor}` as Chave) }))} />
        <Campo id="lanc-referencia" rotulo={t('medicoes.referencia')} value={referencia} onChange={e => setReferencia(e.target.value)} erro={erros.referencia} ajuda={t('medicoes.referenciaAjuda')} />
        <div className="inteira form-acoes"><Botao type="submit" variante="secundario">{t('medicoes.adicionar')}</Botao></div>
      </form>
      {linhas.length > 0 && (
        <>
          <Tabela<Linha> legenda={t('medicoes.aGravar')} chaveLinha={l => String(l.chave)} linhas={linhas}
            colunas={[
              { chave: 'e', titulo: t('comum.estacao'), celula: l => <span className="mono">{l.stationCode}</span> },
              { chave: 'd', titulo: t('comum.data'), celula: l => l.sampledAt },
              { chave: 'p', titulo: t('operar.nota.parametro'), celula: l => <span className="mono">{l.parameter}</span> },
              { chave: 'v', titulo: t('medicoes.valor'), celula: l => `${l.qualifier ?? ''}${fmtNum(l.value, t.idioma, 6)} ${l.unit}`, alinhar: 'fim' },
              { chave: 'r', titulo: t('medicoes.referencia'), celula: l => l.sourceRef },
              { chave: 'x', titulo: t('operar.acoes'), celula: l => <Botao tamanho="p" variante="fantasma" onClick={() => setLinhas(ls => ls.filter(x => x.chave !== l.chave))}>{t('medicoes.remover')}</Botao> },
            ]} />
          <div className="form-acoes">
            <Botao onClick={() => void gravar()} ocupado={estado.fase === 'gravando'} disabled={estado.fase === 'gravando'}>{t('medicoes.gravar', { n: linhas.length })}</Botao>
            <span className="pequeno secundario">{t('medicoes.semCusto')}</span>
          </div>
        </>
      )}
      {estado.fase === 'gravado' && <AvisoInline tipo="ok" titulo={t('medicoes.gravado', { n: estado.inserted })}>{estado.duplicates > 0 ? t('medicoes.duplicadas', { n: estado.duplicates }) : t('medicoes.semDuplicadas')}</AvisoInline>}
      {estado.fase === 'falha' && <MensagemFalha falha={estado.falha} mapa={{ FORBIDDEN_ROLE: 'gestao.falha.papel' }} padrao={invalidas.length ? 'medicoes.falha.invalidas' : 'medicoes.falha.erro'}
        extra={invalidas.length ? <ul className="lista-simples">{invalidas.map(i => <li key={i.index}>{t('medicoes.linhaInvalida', { n: i.index + 1, erros: i.errors.join('; ') })}</li>)}</ul> : undefined} />}
    </div>
  );
}

function Consultar() {
  const t = useT();
  const [estacao, setEstacao] = useState(''); const [de, setDe] = useState(''); const [ate, setAte] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [estado, setEstado] = useState<{ fase: 'parado' | 'lendo' } | { fase: 'pronto'; itens: MedicaoApi[] } | { fase: 'falha'; falha: Falha }>({ fase: 'parado' });
  async function ler(ev: FormEvent) {
    ev.preventDefault();
    if (!/^[0-9A-Z]{6,20}$/.test(estacao.trim().toUpperCase()) || !/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) {
      setErro(t('medicoes.erro.consulta')); document.getElementById('cons-estacao')?.focus(); return;
    }
    setErro(null); setEstado({ fase: 'lendo' });
    try { setEstado({ fase: 'pronto', itens: await consultarMedicoes(estacao.trim().toUpperCase(), `${de}T00:00:00Z`, `${ate}T23:59:59Z`) }); }
    catch (e) { const f = lerFalha(e); registrarSeInesperada('Reading measurements', e, f); setEstado({ fase: 'falha', falha: f }); }
  }
  return (
    <div className="pilha">
      <form className="form-grade" onSubmit={ler} noValidate aria-label={t('medicoes.abaConsultar')}>
        <Campo id="cons-estacao" className="inteira" rotulo={t('comum.estacao')} value={estacao} onChange={e => setEstacao(e.target.value)} erro={erro} mono spellCheck={false} autoComplete="off" />
        <Campo id="cons-de" className="campo-data" type="date" rotulo={t('operar.nota.de')} value={de} onChange={e => setDe(e.target.value)} />
        <Campo id="cons-ate" className="campo-data" type="date" rotulo={t('operar.nota.ate')} value={ate} onChange={e => setAte(e.target.value)} />
        <div className="inteira form-acoes"><Botao type="submit" variante="secundario" ocupado={estado.fase === 'lendo'} disabled={estado.fase === 'lendo'}>{t('medicoes.consultar')}</Botao></div>
      </form>
      {estado.fase === 'lendo' && <p role="status">{t('comum.carregando')}</p>}
      {estado.fase === 'falha' && <MensagemFalha falha={estado.falha} mapa={{}} padrao="medicoes.falha.consulta" />}
      {estado.fase === 'pronto' && (estado.itens.length === 0 ? <EstadoVisual tipo="vazio" titulo={t('medicoes.vazioTitulo')} texto={t('medicoes.vazioTexto')} /> : (
        <Tabela<MedicaoApi> legenda={t('medicoes.abaConsultar')} chaveLinha={m => String(m.id)} linhas={estado.itens}
          colunas={[
            { chave: 'd', titulo: t('comum.data'), celula: m => dataHoraCurta(m.sampled_at, t.idioma) ?? '—', ordenar: m => m.sampled_at },
            { chave: 'p', titulo: t('operar.nota.parametro'), celula: m => <span className="mono">{m.parameter}</span> },
            { chave: 'v', titulo: t('medicoes.valor'), celula: m => `${m.qualifier ?? ''}${fmtNum(m.value, t.idioma, 6)} ${m.unit}`, alinhar: 'fim' },
            { chave: 'f', titulo: t('medicoes.fonte'), celula: m => <span className="mono-quebra pequeno">{m.source}</span> },
          ]} />
      ))}
    </div>
  );
}

export function Medicoes() {
  const t = useT(); const [aba, setAba] = useState<Aba>('importar'); const base = 'medicoes';
  const extra = useContext(SlotMedicoes);
  return (
    <div className="pagina">
      <header className="pagina-cab">
        <h1>{t('medicoes.titulo')}</h1>
        <p className="lead">{t('medicoes.lead')}</p>
        <div className="linha"><span className="rotulo-dado real">{t('comum.testnet')}</span></div>
      </header>
      <div className="grade">
        <Cartao className="c-12">
          <div className="pilha">
            <Abas rotulo={t('medicoes.titulo')} valor={aba} aoMudar={setAba} prefixo={base}
              abas={[{ valor: 'importar', rotulo: t('medicoes.abaImportar') }, { valor: 'lancar', rotulo: t('medicoes.abaLancar') }, { valor: 'consultar', rotulo: t('medicoes.abaConsultar') }]} />
            <div role="tabpanel" id={idPainel(base, aba)} aria-labelledby={idAba(base, aba)} tabIndex={0}>
              {aba === 'importar' ? <Importar /> : aba === 'lancar' ? <Lancar /> : <Consultar />}
            </div>
          </div>
        </Cartao>
        {extra}
      </div>
    </div>
  );
}
