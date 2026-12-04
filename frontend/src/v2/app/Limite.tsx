/* Error boundary for v2 screens: a component that throws shows an error state inside the shell
 * instead of blanking the whole page. Resets when the route changes. */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { EstadoVisual, Botao, useT } from '../ds';

function Falha({ aoTentar }: { aoTentar: () => void }) {
  const t = useT();
  return <EstadoVisual tipo="erro" titulo={t('limite.titulo')} texto={t('limite.texto')} acao={<Botao onClick={aoTentar}>{t('acordos.tentarDeNovo')}</Botao>} />;
}

export class Limite extends Component<{ chave: string; children: ReactNode }, { falhou: boolean }> {
  state = { falhou: false };
  static getDerivedStateFromError() { return { falhou: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    // Kept in the console for debugging; nothing is sent anywhere.
    console.error('v2 screen error', error, info.componentStack);
  }
  componentDidUpdate(prev: { chave: string }) {
    if (prev.chave !== this.props.chave && this.state.falhou) this.setState({ falhou: false });
  }
  render() {
    return this.state.falhou ? <Falha aoTentar={() => this.setState({ falhou: false })} /> : this.props.children;
  }
}
