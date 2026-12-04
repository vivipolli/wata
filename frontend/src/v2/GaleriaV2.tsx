/* Entry of the v2 design layer: the component gallery at /v2/galeria. The old screens keep
 * their own stylesheet; everything here is scoped to the .wata-v2 root. */
import './estilos/tokens.css';
import './estilos/base.css';
import './ds/ds.css';
import './galeria/galeria.css';
import { Abas, ProvedorAvisos, useT, usePrefs } from './ds';
import { Galeria } from './galeria/Galeria';

function Barra() {
  const t = useT();
  const { tema, idioma, setTema, setIdioma } = usePrefs();
  return (
    <div className="gal-barra">
      <span className="pequeno secundario">{idioma === 'en' ? 'Fictional sample values. Testnet only.' : 'Valores fictícios de exemplo. Apenas testnet.'}</span>
      <div className="gal-controles">
        <Abas modo="radio" tamanho="p" rotulo={t('shell.tema')} valor={tema} aoMudar={setTema}
          abas={[{ valor: 'claro', rotulo: t('shell.temaClaro') }, { valor: 'escuro', rotulo: t('shell.temaEscuro') }]} />
        <Abas modo="radio" tamanho="p" rotulo={t('shell.idioma')} valor={idioma} aoMudar={setIdioma}
          abas={[{ valor: 'pt', rotulo: 'PT-BR' }, { valor: 'en', rotulo: 'EN' }]} />
      </div>
    </div>
  );
}

export default function GaleriaV2(): React.JSX.Element {
  return (
    <div className="wata-v2">
      <ProvedorAvisos>
        <Barra />
        <main className="gal-conteudo"><Galeria /></main>
      </ProvedorAvisos>
    </div>
  );
}
