/* What a signed-in user sees on a screen of another role: a page with its own title, who the screen
 * is for and a way back to their home. Nothing of the screen is mounted, so none of its data is asked for. */
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { EstadoVisual, useT, type Chave } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { inicioDoPapel } from './entrada';
import { papeisDe, podeAbrir, type Papel } from './acesso';

const PERSONA: Record<Papel, Chave> = { PRODUCER: 'persona.produtor', INVESTOR: 'persona.financiador', MANAGER: 'persona.gestor' };
const ehPapel = (r: string | undefined): r is Papel => r === 'PRODUCER' || r === 'INVESTOR' || r === 'MANAGER';

export function SemAcesso({ papeis }: { papeis: readonly Papel[] }) {
  const t = useT(); const { user } = useAuth();
  const nomes = papeis.map(p => t(PERSONA[p]).toLowerCase()).join(` ${t('acesso.ou')} `);
  const papel = ehPapel(user?.role) ? t(PERSONA[user.role]).toLowerCase() : t('acesso.semPapel');
  return (
    <div className="pagina">
      <EstadoVisual tipo="vazio" icone="alerta" nivel={1} titulo={t('acesso.titulo')} texto={t('acesso.texto', { papeis: nomes, papel })}
        acao={<Link className="botao b-secundario" to={inicioDoPapel(user?.role)}><span className="b-nivel" aria-hidden="true" /><span className="b-sup">{t('acesso.inicio')}</span></Link>} />
    </div>
  );
}

/** Route gate of a role-bound screen: the screen mounts only for the roles in acesso.ts. */
export function SoPapel({ children }: { children: ReactNode }) {
  const { pathname } = useLocation(); const { user } = useAuth();
  const papeis = papeisDe(pathname);
  if (papeis && !podeAbrir(pathname, user?.role)) return <SemAcesso papeis={papeis} />;
  return <>{children}</>;
}
