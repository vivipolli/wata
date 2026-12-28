/* Strings of the demo page. The demo's own strings join the dictionary (registrarTextos); the "testnet"
 * wording of the real screens is replaced on the demo page only (sobreporTextos), because there the data is
 * illustrative and nothing reads the testnet. */
import { registrarTextos, sobreporTextos, type Par } from '../ds/i18n';
import type { TipoAcao } from './acoes';

export const TEXTOS_DEMO = {
  'demo.selo': { pt: 'Demonstração com dados ilustrativos', en: 'Demonstration with illustrative data' },
  'demo.seloDetalhe': { pt: 'Nada aqui chama o servidor, a rede ou uma carteira. Só são reais as medições do INEA da estação IM0010 (Rio Imboassica), que dão a nota, e, como contexto, a vazão da ANA e as medições do INEA do ponto MC0010 (Rio Macaé).', en: 'Nothing here calls the server, the network or a wallet. Only the INEA measurements of station IM0010 (Rio Imboassica), which give the score, and, as context, the ANA discharge and the INEA measurements of point MC0010 (Rio Macaé) are real.' },
  'demo.nada.titulo': { pt: 'Demonstração: nada foi enviado', en: 'Demo: nothing was sent' },
  'demo.info.titulo': { pt: 'Demonstração', en: 'Demo' },
  'demo.oQue': { pt: 'O que aconteceria no app real', en: 'What would happen in the real app' },
  'demo.nada.texto': { pt: 'Na demonstração nenhum pedido sai do navegador: nem para o servidor, nem para a rede Hedera, nem para uma carteira.', en: 'In the demo no request leaves the browser: not to the server, not to the Hedera network, not to a wallet.' },
  'demo.custo': { pt: 'Custo estimado no app real: cerca de {valor} HBAR, {quem}.', en: 'Estimated cost in the real app: about {valor} HBAR, {quem}.' },
  'demo.custo.operadora': { pt: 'pago pela conta operadora do servidor', en: 'paid by the server operator account' },
  'demo.custo.carteira': { pt: 'pago por quem assina', en: 'paid by whoever signs' },
  'demo.voltar': { pt: 'Entendi, voltar à tela', en: 'Got it, back to the screen' },
  'demo.acao.criarAcordo': { pt: 'O servidor gravaria o acordo com os termos do contrato e devolveria o pedido de criação no contrato para a conta administradora (2 de 3) assinar. Gravar não custa nada ao gestor.', en: 'The server would store the agreement with its contract terms and return the request to create it on the contract for the admin account (2 of 3) to sign. Storing costs the manager nothing.' },
  'demo.acao.vincular': { pt: 'O servidor conferiria cada termo do acordo no contrato de garantia (leitura grátis pelo Mirror Node) e só então gravaria o vínculo.', en: 'The server would check every term of the agreement in the escrow contract (a free Mirror Node read) and only then store the link.' },
  'demo.acao.nota': { pt: 'A conta do oráculo enviaria a nota do período ao contrato de garantia e publicaria o registro de auditoria no serviço de registro da Hedera (HCS).', en: 'The oracle account would send the period score to the escrow contract and publish the audit record on the Hedera Consensus Service (HCS).' },
  'demo.acao.liberacao': { pt: 'A conta operadora pediria ao contrato de garantia a liberação do valor, e o contrato pagaria ao produtor o valor reservado do período.', en: 'The operator account would ask the escrow contract to release the amount, and the contract would pay the producer the amount committed to the period.' },
  'demo.acao.reprocessar': { pt: 'A conta operadora tentaria de novo a liberação, depois de conferir o estado do período na rede.', en: 'The operator account would retry the release after checking the period state on the network.' },
  'demo.acao.nftPreparar': { pt: 'O servidor guardaria os metadados do certificado e agendaria a cunhagem do NFT, que só acontece com 2 das 3 assinaturas da chave de emissão.', en: 'The server would store the certificate metadata and schedule the NFT mint, which only happens with 2 of the 3 signatures of the supply key.' },
  'demo.acao.medicoes': { pt: 'O servidor gravaria as medições, recusando o lote inteiro se uma delas fosse inválida.', en: 'The server would store the measurements, refusing the whole batch if one of them were invalid.' },
  'demo.acao.importarInea': { pt: 'O servidor leria a planilha do INEA, conferiria cada linha e mostraria o relatório antes de gravar qualquer coisa.', en: 'The server would read the INEA spreadsheet, check every row and show the report before storing anything.' },
  'demo.acao.conta': { pt: 'O servidor atualizaria os dados da sua conta.', en: 'The server would update your account details.' },
  'demo.acao.deposito': { pt: 'A sua carteira assinaria o depósito de {valor} HBAR no contrato de garantia, pago pela sua conta; o servidor só registraria o depósito depois de lê-lo na rede.', en: 'Your wallet would sign the deposit of {valor} HBAR into the escrow contract, paid by your account; the server would record it only after reading it on the network.' },
  'demo.acao.saque': { pt: 'A sua carteira assinaria o saque do valor que o contrato guardou para você.', en: 'Your wallet would sign the withdrawal of the amount the contract kept for you.' },
  'demo.acao.decisaoAprovar': { pt: 'A carteira do delegado assinaria a decisão no contrato do mandato CoorRe, que aprovaria o período e reservaria o valor para o produtor.', en: 'The delegate wallet would sign the decision on the CoorRe mandate contract, which would approve the period and commit the amount to the producer.' },
  'demo.acao.reabertura': { pt: 'A carteira do delegado assinaria a reabertura no contrato do mandato CoorRe, que devolveria o período abaixo do limiar ao oráculo para um novo score, com o motivo registrado só pelo hash.', en: 'The delegate wallet would sign the reopening on the CoorRe mandate contract, which would hand the below-threshold period back to the oracle for a new score, with the reason recorded only by its hash.' },
  'demo.acao.decisaoRejeitar': { pt: 'A carteira do delegado assinaria a decisão no contrato do mandato CoorRe, que rejeitaria o período; o valor continuaria livre no contrato.', en: 'The delegate wallet would sign the decision on the CoorRe mandate contract, which would reject the period; the amount would stay free in the contract.' },
  'demo.acao.carteira': { pt: 'A carteira assinaria uma transação.', en: 'The wallet would sign a transaction.' },
  'demo.acao.servidor': { pt: 'O app enviaria o pedido {pedido} ao servidor.', en: 'The app would send the request {pedido} to the server.' },
  'demo.acao.linkExterno': { pt: 'Este link abriria {destino}. Na demonstração os identificadores são fictícios, então essa página não existe.', en: 'This link would open {destino}. In the demo the identifiers are fictitious, so that page does not exist.' },
  'demo.vazao.titulo': { pt: 'Contexto hidrológico', en: 'Hydrological context' },
  'demo.vazao.rotulo': { pt: 'Vazão: ANA, estação {codigo} {nome}, {rio}, cerca de {km} km a montante do ponto INEA {inea}', en: 'Discharge: ANA, station {codigo} {nome}, {rio}, about {km} km upstream of the INEA point {inea}' },
  'demo.vazao.ano': { pt: 'Ano', en: 'Year' },
  'demo.vazao.tabela': { pt: 'Vazão média mensal (ANA) e medições do INEA no ponto MC0010', en: 'Monthly mean discharge (ANA) and INEA measurements at point MC0010' },
  'demo.vazao.mes': { pt: 'Mês', en: 'Month' },
  'demo.vazao.vazao': { pt: 'Vazão média (m³/s)', en: 'Mean discharge (m³/s)' },
  'demo.vazao.turbidez': { pt: 'Turbidez (UNT), dia da coleta', en: 'Turbidity (NTU), sampling day' },
  'demo.vazao.od': { pt: 'Oxigênio dissolvido (mg/L), dia da coleta', en: 'Dissolved oxygen (mg/L), sampling day' },
  'demo.vazao.nota': { pt: 'Dado de contexto: a vazão não entra na nota nem está ligada à estação IM0010. Média mensal consistida pela ANA (nível de consistência 2), área de drenagem de {area} km². Qualidade: INEA, ponto MC0010. Acessado em {data}.', en: 'Context data: the discharge is not an input of the score and is not linked to station IM0010. Monthly mean consolidated by the ANA (consistency level 2), drainage area of {area} km². Quality: INEA, point MC0010. Accessed on {data}.' },
  'demo.acao.previaAno': { pt: 'A demonstração traz o resultado do motor de nota para os anos com medições reais da estação IM0010: {anos}. Escolha de 1º de janeiro a 31 de dezembro de um desses anos.', en: 'The demo holds the score engine result for the years with real measurements of station IM0010: {anos}. Pick January 1 to December 31 of one of those years.' },
} satisfies Record<string, Par>;
export type ChaveDemo = keyof typeof TEXTOS_DEMO;

/** Actions that only inform (a demo limit), as opposed to an action that would have sent something. */
export const SO_INFORMA: ReadonlySet<TipoAcao> = new Set(['linkExterno', 'previaAno']);

// Real-screen strings that state where the data comes from: on the demo page they say it is illustrative
export const SOBREPOSTOS_DEMO: Record<string, Par> = {
  'shell.faixaTestnet': { pt: 'Demonstração com dados ilustrativos: nada aqui chama o servidor nem a rede. Só são reais as medições do INEA da estação IM0010 e, como contexto, a vazão da ANA e as medições do ponto MC0010.', en: 'Demonstration with illustrative data: nothing here calls the server or the network. Only the INEA measurements of station IM0010 and, as context, the ANA discharge and the MC0010 point measurements are real.' },
  'comum.testnet': { pt: 'Dados ilustrativos', en: 'Illustrative data' },
  'rotulo.emTestnet': { pt: 'Ilustrativo', en: 'Illustrative' },
  'acordos.leadReal': { pt: 'Acordos ilustrativos da demonstração. No app real, o vínculo on-chain indica que o acordo já existe no contrato de garantia na Hedera.', en: 'Illustrative agreements of the demo. In the real app, an on-chain link means the agreement already exists in the escrow contract on Hedera.' },
  'saldo.fonte': { pt: 'Valores ilustrativos da demonstração ({hora}); no app real, lidos do contrato pelo Mirror Node.', en: 'Illustrative values of the demo ({hora}); in the real app, read from the contract through the Mirror Node.' },
  'painelProd.periodosFonte': { pt: 'Estados ilustrativos da demonstração ({hora}); no app real, lidos do contrato pelo Mirror Node.', en: 'Illustrative states of the demo ({hora}); in the real app, read from the contract through the Mirror Node.' },
  'certificado.vazioTexto': { pt: 'Um certificado é preparado depois que um pagamento é liberado. Quando houver um para você, ele aparece aqui.', en: 'A certificate is prepared after a payment is released. When there is one for you, it shows up here.' },
  'certificado.naoEmitidoTexto': { pt: 'O certificado é preparado pelo gestor depois da liberação do pagamento.', en: 'The manager prepares the certificate after the payment is released.' },
  'dep.redeTexto': { pt: 'Rede simulada da demonstração', en: 'Simulated network of the demo' },
  'shell.sair': { pt: 'Sair da demonstração', en: 'Leave the demo' },
  'carteira.redeCurta': { pt: 'simulada', en: 'simulated' },
};

let registrado = false;
/** Registers the demo strings and the demo wording of the real screens, once per page. */
export function registrarTextosDemo(): void {
  if (registrado) return;
  registrado = true;
  registrarTextos(TEXTOS_DEMO);
  sobreporTextos(SOBREPOSTOS_DEMO);
}
