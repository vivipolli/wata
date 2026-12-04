/* Component gallery (/galeria): every library component with its states, in the current theme
 * and language. Hover and focus states are pinned with .is-hover / .is-foco for reading;
 * the live ones respond to the pointer and keyboard. */
import { useState, type ReactNode } from 'react';
import {
  Abas, idPainel, idAba, Botao, Campo, Seletor, Cartao, Tabela, SeloEstado, ESTADOS, Modal, useAviso, Dica, Progresso, PassosTransacao, Esqueleto,
  EstadoVisual, Hash, ConexaoCarteira, CertificadoNFT, LinhaDoTempoAcordo, SerieTemporal, MedidorScore, ColunasPeriodos, MapaEstacoes, SankeyFluvial,
  Icone, IconeVidro, useT, usePrefs, type EstadoPeriodo, type IconeId,
} from '../ds';
import { ACORDOS, periodosDe, turbidez, COR_ESTACAO, JANELA_REPLAY, FONTE, PERIODOS, estacoesMapa } from './amostra';
import simbolo from '../marca/simbolo-vidro.svg';
import { useTGaleria } from './textos';

function Secao({ id, titulo, mov, children }: { id: string; titulo: string; mov: string; children: ReactNode }) {
  const tg = useTGaleria();
  return (
    <section className="gal-secao" aria-labelledby={`g-${id}`} id={`sec-${id}`}>
      <h2 id={`g-${id}`}>{titulo}</h2>
      <p className="gal-mov"><strong>{tg('galeria.movimento')}:</strong> {mov}</p>
      {children}
    </section>
  );
}
const It = ({ r, children }: { r: string; children: ReactNode }) => <div className="gal-item"><span className="gal-rot">{r}</span>{children}</div>;

export function Galeria() {
  const t = useT(); const tg = useTGaleria(); const en = t.idioma === 'en'; const tema = usePrefs(s => s.tema); const aviso = useAviso(); const est = estacoesMapa(en);
  const [rodada, setRodada] = useState(0); const [aba, setAba] = useState<'a' | 'b' | 'c'>('a'); const [seg, setSeg] = useState<'claro' | 'escuro'>('claro');
  const [sel, setSel] = useState('EXEMPLO-1'); const [modal, setModal] = useState(false); const [vivo, setVivo] = useState(0); const [pt, setPt] = useState('2018');
  const estadoVivo: EstadoPeriodo = ['None', 'PendingApproval', 'Approved', 'Released'][vivo % 4] as EstadoPeriodo;
  const mc = periodosDe('EXEMPLO-1'); const p0 = PERIODOS.find(p => p.txLiberacao)!;
  const L = { p: tg('galeria.padrao'), h: tg('galeria.hover'), f: tg('galeria.foco'), d: tg('galeria.desabilitado'), e: tg('galeria.erro'), c: tg('galeria.carregando') };
  const icones: IconeId[] = ['agua', 'folha', 'rio', 'sensor-turbidez', 'score', 'hash', 'bloco', 'escrow', 'pagamento', 'liberacao', 'prazo', 'certificado'];
  return (
    <div className="pagina galeria" key={rodada}>
      <header className="pagina-cab">
        <h1>{tg('galeria.titulo')}</h1>
        <p className="lead">{tg('galeria.lead')}</p>
        <div className="linha"><Botao variante="secundario" icone="ciclo" onClick={() => setRodada(r => r + 1)}>{tg('galeria.repetir')}</Botao><span className="pequeno secundario">src/ds · React + TypeScript · CSS + SVG + Web Animations API</span></div>
      </header>

      <Secao id="icones" titulo={en ? 'Icons' : 'Ícones'} mov={en ? 'each icon moves like what it names (hover or focus). Glass from 48 px up only.' : 'cada ícone se move como o que ele nomeia (hover ou foco). Vidro só a partir de 48 px.'}>
        <div className="gal-linha">
          {icones.map(i => <button key={i} type="button" className="gal-icone" aria-label={i}><Icone id={i} tamanho={24} /></button>)}
        </div>
        <div className="gal-linha">{(['agua', 'escrow', 'certificado', 'estacao', 'liberacao'] as const).map(i => <IconeVidro key={i} id={i} tema={tema} tamanho={64} />)}</div>
      </Secao>

      <Secao id="botoes" titulo={en ? 'Buttons' : 'Botões'} mov={en ? 'surface tension: hover raises the water level inside; a press dips the surface and rings out from the touch point; busy fills a small vessel. Focus is a 3 px ring with an offset, visible in both themes.' : 'tensão superficial: o hover sobe o nível da água por dentro; o toque afunda a superfície e abre ondas a partir do ponto tocado; ocupado enche um pequeno vaso. O foco é um anel de 3 px com folga, visível nos dois temas.'}>
        {(['primario', 'secundario', 'vidro', 'perigo', 'fantasma'] as const).map(v => (
          <div className="gal-linha" key={v}>
            <It r={`${v} · ${L.p}`}><Botao variante={v} icone="assinatura">{t('acao.assinarAprovacao')}</Botao></It>
            <It r={L.h}><Botao variante={v} className="is-hover">{t('acao.verCalculo')}</Botao></It>
            <It r={L.f}><Botao variante={v} className="is-foco">{t('acao.verCalculo')}</Botao></It>
            <It r={L.d}><Botao variante={v} disabled>{t('acao.verCalculo')}</Botao></It>
            <It r={L.c}><Botao variante={v} ocupado aria-label={t('comum.carregando')}>{t('acao.verCalculo')}</Botao></It>
          </div>
        ))}
      </Secao>

      <Secao id="campos" titulo={en ? 'Fields' : 'Campos'} mov={en ? 'water line: on focus the underline fills outward from where the field was touched; an error tints it clay and the message condenses while the alert trembles once.' : 'linha d’água: no foco o sublinhado se enche a partir do ponto tocado; o erro tinge de argila e a mensagem se condensa enquanto o alerta treme uma vez.'}>
        <div className="grade">
          <div className="c-4"><Campo rotulo={`${t('campo.email')} · ${L.p}`} defaultValue="nome@exemplo.org" ajuda={t('entrada.emailAjuda')} /></div>
          <div className="c-4"><Campo rotulo={`${t('campo.email')} · ${L.h}`} className="is-hover" defaultValue="nome@exemplo.org" /></div>
          <div className="c-4"><Campo rotulo={`${t('campo.email')} · ${L.f}`} className="is-foco" defaultValue="nome@exemplo.org" /></div>
          <div className="c-4"><Campo rotulo={`${t('campo.email')} · ${L.e}`} defaultValue="nome@exemplo" erro={t('entrada.emailErro')} /></div>
          <div className="c-4"><Campo rotulo={`${t('deposito.valor')} · ${L.d}`} defaultValue="2" sufixo="HBAR" mono disabled /></div>
          <div className="c-4"><Campo rotulo={t('comum.hashAuditoria')} defaultValue={p0.auditHash.slice(0, 24)} mono /></div>
        </div>
      </Secao>

      <Secao id="seletores" titulo={en ? 'Selects' : 'Seletores'} mov={en ? 'a drop forming: the list hangs from the trigger, stretches and settles; options condense in order. Keyboard: arrows, Home/End, Enter, Esc, first letter.' : 'gota que se forma: a lista pende do gatilho, alonga e assenta; as opções se condensam em ordem. Teclado: setas, Home/End, Enter, Esc, primeira letra.'}>
        <div className="grade">
          <div className="c-4"><Seletor rotulo={`${t('comum.estacao')} · ${L.p}`} valor={sel} aoMudar={setSel} opcoes={ACORDOS.map(a => ({ valor: a.estacao, rotulo: a.estacao, descricao: `#${a.idOnchain}` }))} /></div>
          <div className="c-4"><Seletor rotulo={`${t('comum.estacao')} · ${L.f}`} className="is-foco" valor={sel} aoMudar={setSel} opcoes={ACORDOS.map(a => ({ valor: a.estacao, rotulo: a.estacao }))} /></div>
          <div className="c-4"><Seletor rotulo={`${t('comum.estacao')} · ${L.h}`} className="is-hover" valor={sel} aoMudar={setSel} opcoes={ACORDOS.map(a => ({ valor: a.estacao, rotulo: a.estacao }))} /></div>
          <div className="c-4"><Seletor rotulo={`${t('campo.modo')} · ${L.e}`} valor="x" aoMudar={() => {}} erro={en ? 'Choose a mode' : 'Escolha um modo'} opcoes={[{ valor: 'x', rotulo: '—' }, { valor: 'h', rotulo: t('modo.hibrido') }]} /></div>
          <div className="c-4"><Seletor rotulo={`${t('campo.modo')} · ${L.d}`} desabilitado valor="h" aoMudar={() => {}} opcoes={[{ valor: 'h', rotulo: t('modo.hibrido') }]} /></div>
        </div>
      </Secao>

      <Secao id="abas" titulo={en ? 'Tabs and segmented control' : 'Abas e controle segmentado'} mov={en ? 'meniscus: the indicator reaches toward the new tab like a liquid surface, then lets go of the old one (transform only).' : 'menisco: o indicador se estende até a nova aba como uma superfície líquida e depois solta a antiga (só transform).'}>
        <div className="gal-linha">
          <div className="gal-item" style={{ flex: '1 1 340px' }}>
            <Abas prefixo="gal" rotulo={en ? 'Example tabs' : 'Abas de exemplo'} valor={aba} aoMudar={setAba}
              abas={[{ valor: 'a', rotulo: en ? 'Samples' : 'Coletas' }, { valor: 'b', rotulo: 'Score' }, { valor: 'c', rotulo: en ? 'Audit' : 'Auditoria' }, { valor: 'd' as 'a', rotulo: L.d, desabilitada: true }]} />
            <div role="tabpanel" id={idPainel('gal', aba)} aria-labelledby={idAba('gal', aba)} className="pequeno secundario" tabIndex={0}>
              {aba === 'a' ? (en ? 'Sample text for the first tab.' : 'Texto de exemplo da primeira aba.') : aba === 'b' ? (en ? 'Sample text for the second tab.' : 'Texto de exemplo da segunda aba.') : (en ? 'Sample text for the third tab.' : 'Texto de exemplo da terceira aba.')}
            </div>
          </div>
          <It r={en ? 'segmented' : 'segmentado'}><Abas modo="radio" rotulo={t('shell.tema')} valor={seg} aoMudar={setSeg} abas={[{ valor: 'claro', rotulo: t('shell.temaClaro') }, { valor: 'escuro', rotulo: t('shell.temaEscuro') }]} /></It>
        </div>
      </Secao>

      <Secao id="cartoes" titulo={en ? 'Cards' : 'Cartões'} mov={en ? 'condensation on arrival (blur to sharp). On glass, a specular light drifts against the pointer like light refracting through a thick pane.' : 'condensação na chegada (do desfoque ao nítido). No vidro, um reflexo especular se move contra o ponteiro, como luz refratada por uma lâmina grossa.'}>
        <div className="grade">
          <Cartao className="c-4" titulo={en ? 'Solid' : 'Sólido'}><p className="pequeno secundario">{en ? 'Dense content: tables, forms.' : 'Conteúdo denso: tabelas, formulários.'}</p></Cartao>
          <Cartao className="c-4" elevado titulo={en ? 'Raised' : 'Elevado'}><p className="pequeno secundario">{en ? 'Contact shadow, no border.' : 'Sombra de contato, sem borda.'}</p></Cartao>
          <Cartao className="c-4" vidro titulo={en ? 'Glass' : 'Vidro'}><p className="pequeno secundario">{en ? 'Rim light, thickness, specular, backdrop blur.' : 'Aresta iluminada, espessura, especular, desfoque do fundo.'}</p></Cartao>
        </div>
      </Secao>

      <Secao id="tabela" titulo={en ? 'Table' : 'Tabela'} mov={en ? 'decanting: rows settle from the top on arrival; when sorted, rows travel with the current to their new place, softened while moving. Becomes labelled blocks below 720 px.' : 'decantação: as linhas assentam de cima na chegada; ao ordenar, viajam com a corrente até o novo lugar, suavizadas no trajeto. Vira blocos rotulados abaixo de 720 px.'}>
        <Tabela legenda={en ? 'EXEMPLO-1 periods' : 'Períodos da EXEMPLO-1'} legendaVisivel linhas={mc} chaveLinha={p => String(p.ano)} selecionada="2018"
          colunas={[
            { chave: 'a', titulo: t('comum.ano'), celula: p => p.ano, ordenar: p => p.ano },
            { chave: 's', titulo: t('comum.score'), celula: p => p.score, ordenar: p => p.score, alinhar: 'fim' },
            { chave: 'c', titulo: t('comum.coletas'), celula: p => p.coletas, ordenar: p => p.coletas ?? 0, alinhar: 'fim' },
            { chave: 'h', titulo: t('comum.hashAuditoria'), celula: p => <Hash valor={p.auditHash} rotulo={t('comum.hashAuditoria')} /> },
            { chave: 'e', titulo: t('comum.estado'), celula: p => <SeloEstado estado={p.estado} /> },
          ]} />
      </Secao>

      <Secao id="selos" titulo={en ? 'Period status badges' : 'Selos de estado do período'} mov={en ? 'each state moves like what it means: hourglass turns, ring closes, leaf lets go, cross is drawn with a contained tremor, dots breathe, closed settles with weight; the new tint spreads from the icon like dye in water.' : 'cada estado se move como o que significa: a ampulheta vira, o anel fecha, a folha se solta, o X se traça com tremor contido, os pontos respiram, o encerrado assenta com peso; a nova cor se espalha do ícone como tinta na água.'}>
        <div className="gal-linha">{ESTADOS.map(e => <It key={e} r={e}><SeloEstado estado={e} animarAoMontar /></It>)}</div>
        <div className="gal-linha"><It r={en ? 'live change' : 'mudança ao vivo'}><span className="linha"><SeloEstado estado={estadoVivo} tecnico /><Botao variante="secundario" tamanho="p" onClick={() => setVivo(v => v + 1)}>{en ? 'Next state' : 'Próximo estado'}</Botao></span></It></div>
      </Secao>

      <Secao id="modal-avisos" titulo={en ? 'Modal, toasts and tooltip' : 'Modal, avisos e dica'} mov={en ? 'modal condenses out of mist inside a glass bezel and evaporates on close; toasts settle like a drop on glass and their time evaporates as a thin water line; the tooltip forms like a hanging drop.' : 'o modal se condensa da névoa dentro de uma moldura de vidro e evapora ao fechar; o aviso assenta como gota no vidro e o tempo dele evapora numa linha d’água; a dica se forma como gota pendente.'}>
        <div className="gal-linha">
          <Botao variante="secundario" icone="contrato" onClick={() => setModal(true)}>{en ? 'Open modal' : 'Abrir modal'}</Botao>
          <Botao variante="secundario" icone="aprovado" onClick={() => aviso({ tipo: 'sucesso', titulo: t('aviso.periodoAprovado.titulo'), texto: t('aviso.periodoAprovado.texto') })}>{en ? 'Success toast' : 'Aviso de sucesso'}</Botao>
          <Botao variante="secundario" icone="alerta" onClick={() => aviso({ tipo: 'erro', titulo: t('aviso.recusa.titulo'), texto: t('aviso.recusa.texto') })}>{en ? 'Error toast' : 'Aviso de erro'}</Botao>
          <Dica texto={en ? 'Threshold is set when the agreement is created.' : 'O limiar é gravado na criação do acordo.'}><button type="button" className="botao b-fantasma b-p"><span className="b-nivel" /><span className="b-sup">{en ? 'Tooltip on hover/focus' : 'Dica no hover/foco'}</span></button></Dica>
          <span style={{ paddingTop: 44 }}><Dica fixa texto={en ? 'Pinned for reading' : 'Fixada para leitura'}><button type="button" className="botao b-secundario b-p"><span className="b-nivel" /><span className="b-sup">{en ? 'Tooltip open' : 'Dica aberta'}</span></button></Dica></span>
        </div>
        <Modal aberto={modal} aoFechar={() => setModal(false)} titulo={t('modal.aprovar.titulo')}
          acoes={<><Botao variante="secundario" onClick={() => setModal(false)}>{t('acao.cancelar')}</Botao><Botao icone="assinatura" data-foco-inicial onClick={() => setModal(false)}>{t('acao.assinarAprovacao')}</Botao></>}>
          <p>{t('gestor.modal.texto')}</p>
        </Modal>
      </Secao>

      <Secao id="progresso" titulo={en ? 'Progress, transaction steps, skeleton' : 'Progresso, passos de transação, esqueleto'} mov={en ? 'a glass tube filling, a meniscus riding the front; one pulse of current only while really loading. Water runs down the pipe to the current step. Skeleton: mist drifting over a tide line.' : 'tubo de vidro enchendo, menisco na frente; um pulso de corrente só durante carregamento real. A água desce o cano até o passo atual. Esqueleto: névoa sobre a linha da maré.'}>
        <div className="grade">
          <div className="c-4"><Progresso rotulo="0%" valor={0} texto="0 / 19" /></div>
          <div className="c-4"><Progresso rotulo={t('comum.periodos')} valor={18} max={19} texto={`18 / 19`} /></div>
          <div className="c-4"><Progresso rotulo={tg('galeria.carregando')} indeterminado /></div>
          <div className="c-6"><PassosTransacao rotulo="tx" passos={[{ rotulo: t('tx.enviada'), estado: 'feito' }, { rotulo: t('tx.confirmada'), estado: 'atual' }, { rotulo: t('tx.registrada'), estado: 'futuro' }]} /></div>
          <div className="c-6"><PassosTransacao rotulo="tx" passos={[{ rotulo: t('tx.enviada'), estado: 'feito' }, { rotulo: t('tx.confirmada'), estado: 'falha' }, { rotulo: t('tx.registrada'), estado: 'futuro' }]} /></div>
          <div className="c-6"><Esqueleto linhas={4} /></div>
          <div className="c-6"><Esqueleto altura={80} /></div>
        </div>
      </Secao>

      <Secao id="estados" titulo={en ? 'Empty and error' : 'Vazio e erro'} mov={en ? 'empty floats once like something set on water; error trembles once. Both say what happened and what to do.' : 'o vazio flutua uma vez como algo pousado na água; o erro treme uma vez. Os dois dizem o que aconteceu e o que fazer.'}>
        <div className="grade">
          <Cartao className="c-6"><EstadoVisual tipo="vazio" titulo={t('vazio.titulo')} texto={t('vazio.texto')} acao={<Botao variante="secundario">{t('vazio.acao')}</Botao>} /></Cartao>
          <Cartao className="c-6"><EstadoVisual tipo="erro" titulo={t('erro.titulo')} texto={t('erro.texto')} acao={<Botao icone="ciclo">{t('acao.tentarNovamente')}</Botao>} /></Cartao>
        </div>
      </Secao>

      <Secao id="carteira" titulo={en ? 'Wallet connection' : 'Conexão de carteira'} mov={en ? 'the wallet flap lifts on connection and one glint crosses the glass pill; while waiting a small vessel fills. Wrong network is explicit, with the way out.' : 'a aba da carteira se ergue ao conectar e um brilho cruza a pílula de vidro; na espera, um pequeno vaso enche. Rede errada é explícita, com a saída.'}>
        <div className="gal-linha">
          <It r="desconectada"><ConexaoCarteira estado="desconectada" aoConectar={() => {}} aoDesconectar={() => {}} /></It>
          <It r="conectando"><ConexaoCarteira estado="conectando" aoConectar={() => {}} aoDesconectar={() => {}} /></It>
          <It r="conectada"><ConexaoCarteira estado="conectada" conta={FONTE.financiador} aoConectar={() => {}} aoDesconectar={() => {}} /></It>
          <It r="redeErrada"><ConexaoCarteira estado="redeErrada" aoConectar={() => {}} aoDesconectar={() => {}} aoTrocarRede={() => {}} /></It>
        </div>
      </Secao>

      <Secao id="hash" titulo={en ? 'Audit hash' : 'Hash de auditoria'} mov={en ? 'copy draws the hash glyph (cipher motion); failure is reported in words.' : 'copiar desenha o glifo do hash (movimento de cifrar); a falha é dita em palavras.'}>
        <div className="gal-linha"><Hash valor={p0.auditHash} rotulo={t('comum.hashAuditoria')} /><Hash valor={p0.txLiberacao!} rotulo={t('comum.transacao')} /></div>
      </Secao>

      <Secao id="certificado" titulo={en ? 'NFT certificate card' : 'Cartão de certificado NFT'} mov={en ? 'a thick glass plate turns once with a glint, then tilts toward the pointer while its specular moves the other way. The issued state is printed on the plate.' : 'uma placa de vidro grossa gira uma vez com um brilho e depois se inclina para o ponteiro, com o especular indo ao contrário. O estado de emissão vem impresso na placa.'}>
        <CertificadoNFT d={{ estacao: p0.estacao, ano: p0.ano, score: p0.score, limiar: 70, auditHash: p0.auditHash, txLiberacao: p0.txLiberacao!, txHcs: p0.txHcs, produtor: FONTE.produtor, valorHbar: 2, idAcordo: 1, idPeriodo: p0.idPeriodo, simbolo }} />
      </Secao>

      <Secao id="linha" titulo={en ? 'Agreement timeline' : 'Linha do tempo do acordo'} mov={en ? 'water runs only up to the last period with an on-chain result; reached periods crystallise into facets in sequence.' : 'a água corre só até o último período com resultado on-chain; os períodos alcançados se cristalizam em facetas, em sequência.'}>
        <Cartao vidro><LinhaDoTempoAcordo rotulo="EXEMPLO-1" selecionado={pt} aoSelecionar={setPt} periodos={[...mc.map(p => ({ id: String(p.ano), rotulo: String(p.ano), score: p.score, estado: p.estado })), { id: '2021', rotulo: en ? 'next' : 'próximo', score: null, estado: 'None' as const }]} /></Cartao>
      </Secao>

      <Secao id="graficos" titulo={en ? 'Charts' : 'Gráficos'} mov={en ? 'level rises from the bed and samples drip in; lines advance with the current; the drop fills and its meniscus rocks once; tubes fill with a damped settle; rivers fill downstream; the deposit river fills its channels.' : 'o nível sobe do leito e as coletas pingam; as linhas avançam com a corrente; a gota enche e o menisco balança uma vez; os tubos enchem com assentamento amortecido; os rios enchem rio abaixo; o rio do depósito enche os canais.'}>
        <div className="grade">
          <Cartao className="c-12"><SerieTemporal titulo={`${t('detalhe.serieTitulo')} · EXEMPLO-1`} unidade={t('comum.unt')} dominio={JANELA_REPLAY} limite={{ valor: 100, rotulo: `${t('comum.limite')} 100 ${t('comum.unt')}` }}
            faixas={[2015, 2016, 2017, 2018, 2019, 2020].map(y => ({ t0: Date.UTC(y, 0, 1), t1: Date.UTC(y, 11, 31), rotulo: String(y), destaque: y === 2018 }))}
            series={[{ id: 'EXEMPLO-1', nome: 'EXEMPLO-1', cor: 'var(--c-acento)', pontos: turbidez('EXEMPLO-1') }]} nota={en ? 'Fictional sample values' : 'Valores fictícios de exemplo'} /></Cartao>
          <Cartao className="c-12"><SerieTemporal titulo={`${t('produtor.qualidade')} · 4`} unidade={t('comum.unt')} dominio={JANELA_REPLAY} limite={{ valor: 100, rotulo: `${t('comum.limite')} 100 ${t('comum.unt')}` }}
            series={ACORDOS.map(a => ({ id: a.estacao, nome: a.estacao, cor: COR_ESTACAO[a.estacao], pontos: turbidez(a.estacao) }))} nota={en ? 'Fictional sample values' : 'Valores fictícios de exemplo'} /></Cartao>
          <Cartao className="c-4"><MedidorScore score={96} limiar={70} rotulo="EXEMPLO-1 2018" /></Cartao>
          <Cartao className="c-4"><MedidorScore score={63} limiar={70} rotulo="EXEMPLO-4 2018" /></Cartao>
          <Cartao className="c-4"><ColunasPeriodos titulo="EXEMPLO-2" limiar={70} colunas={periodosDe('EXEMPLO-2').map(p => ({ rotulo: String(p.ano), valor: p.score }))} /></Cartao>
          <Cartao className="c-6"><MapaEstacoes titulo={t('acordos.mapa')} estacoes={est} nota={t('acordos.mapaNota')} /></Cartao>
          <Cartao className="c-6"><SankeyFluvial titulo={t('financiador.rio')} origem={t('financiador.depositadoEscrow')} unidade="HBAR" ramos={[
            { rotulo: t('financiador.liberadoProdutor'), valor: 36, cor: 'var(--c-estado-liberado)' }, { rotulo: t('comum.saldoLivre'), valor: 2, cor: 'var(--c-texto-2)' },
            { rotulo: t('financiador.comprometido'), valor: 0, cor: 'var(--c-estado-aprovado)' }, { rotulo: t('financiador.reembolsado'), valor: 0, cor: 'var(--c-estado-revisao)' }]} /></Cartao>
        </div>
      </Secao>
    </div>
  );
}
