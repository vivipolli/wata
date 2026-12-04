import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, type InitialEntry } from 'react-router-dom';

// These tests mount the real provider and both full forms; with the whole suite running in parallel
// a render can take longer than the 1 s default, so waits get more room (the assertions are unchanged).
configure({ asyncUtilTimeout: 4000 });

// The real AuthProvider runs; only the HTTP layer is replaced.
const svc = { login: vi.fn(), register: vi.fn(), restoreSession: vi.fn(), logout: vi.fn(async () => undefined) };
vi.mock('../../services/auth', () => ({
  authService: {
    login: (...a: unknown[]) => svc.login(...a),
    register: (...a: unknown[]) => svc.register(...a),
    restoreSession: (...a: unknown[]) => svc.restoreSession(...a),
    logout: () => svc.logout(),
  },
}));

const { AuthProvider } = await import('../../contexts/AuthContext');
const { SESSION_ENDED_EVENT } = await import('../../services/api');
const { Entrar, Cadastro } = await import('./Entrada');
const { RotaProtegida } = await import('../app/RotaProtegida');
const { useAuth } = await import('../../contexts/AuthContext');
const { usePrefs } = await import('../ds');

function Aqui({ nome }: { nome: string }) { const l = useLocation(); return <p>{`${nome}:${l.pathname}${l.search}`}</p>; }
function montar(entrada: InitialEntry) {
  return render(
    <MemoryRouter initialEntries={[entrada]}>
      <AuthProvider>
        <Routes>
          <Route path="/v2/entrar" element={<Entrar />} />
          <Route path="/v2/cadastro" element={<Cadastro />} />
          <Route path="*" element={<Aqui nome="destino" />} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );
}

const usuario = (role: string) => ({ id: 7, email: 'pessoa@exemplo.org', name: 'Pessoa', role });
const sucesso = (role: string) => ({ success: true, user: usuario(role), token: 'tok', refreshToken: 'ref' });
const recusa = (status: number | undefined, message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { status, serverUnavailable: status === undefined || status >= 500, ...extra });

const escrever = (rotulo: string | RegExp, v: string) => fireEvent.change(screen.getByLabelText(rotulo), { target: { value: v } });
const entrarCom = (email: string, senha: string) => {
  escrever('E-mail', email); escrever('Senha', senha);
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
};
const proximoQuadro = () => act(() => new Promise<void>(r => requestAnimationFrame(() => r())));

beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  usePrefs.getState().setIdioma('pt');
});

describe('v2 sign-in', () => {
  it('signs a manager in and lands on the agreements, with the trimmed email', async () => {
    svc.login.mockResolvedValue(sucesso('MANAGER'));
    montar('/v2/entrar');
    entrarCom('  pessoa@exemplo.org ', 'Senha@123a');
    expect(await screen.findByText('destino:/v2/acordos')).toBeInTheDocument();
    expect(svc.login).toHaveBeenCalledWith({ email: 'pessoa@exemplo.org', password: 'Senha@123a' });
  });

  it('lands a producer on their own panel', async () => {
    svc.login.mockResolvedValue(sucesso('PRODUCER'));
    montar('/v2/entrar');
    entrarCom('pessoa@exemplo.org', 'x');
    expect(await screen.findByText('destino:/v2/produtor')).toBeInTheDocument();
  });

  it('returns to the protected page that sent the user here', async () => {
    svc.login.mockResolvedValue(sucesso('INVESTOR'));
    montar({ pathname: '/v2/entrar', state: { de: '/v2/acordos/7?aba=saldo' } });
    entrarCom('pessoa@exemplo.org', 'x');
    expect(await screen.findByText('destino:/v2/acordos/7?aba=saldo')).toBeInTheDocument();
  });

  it('ignores a return path outside the v2 app', async () => {
    svc.login.mockResolvedValue(sucesso('INVESTOR'));
    montar({ pathname: '/v2/entrar', state: { de: '//evil.example/x' } });
    entrarCom('pessoa@exemplo.org', 'x');
    expect(await screen.findByText('destino:/v2/acordos')).toBeInTheDocument();
  });

  it('checks the fields before sending anything', async () => {
    montar('/v2/entrar');
    entrarCom('pessoa@exemplo', 'x');
    expect(screen.getByText('Escreva o e-mail no formato nome@dominio.org.')).toBeInTheDocument();
    await proximoQuadro();
    expect(document.activeElement).toBe(screen.getByLabelText('E-mail'));
    entrarCom('pessoa@exemplo.org', '');
    expect(screen.getByText('Escreva a sua senha.')).toBeInTheDocument();
    await proximoQuadro();
    expect(document.activeElement).toBe(screen.getByLabelText('Senha'));
    expect(svc.login).not.toHaveBeenCalled();
  });

  it('refuses before sending an email the backend would refuse', async () => {
    montar('/v2/entrar');
    for (const e of ['a@b..com', 'ana@exemplo..org', 'a@-b.co', 'a@b_c.co', 'a@b.c0m']) {
      entrarCom(e, 'Senha@123a');
      expect(screen.getByLabelText('E-mail')).toHaveAttribute('aria-invalid', 'true');
    }
    expect(svc.login).not.toHaveBeenCalled();
  });

  it('marks and focuses the field the server refused on sign-in', async () => {
    svc.login.mockRejectedValue(recusa(400, 'Validation failed', { details: [{ field: 'email', message: 'Must be a valid email address' }] }));
    montar('/v2/entrar');
    entrarCom('pessoa@exemplo.org', 'Senha@123a');
    await waitFor(() => expect(screen.getByLabelText('E-mail')).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByText('O servidor recusou este campo.')).toBeInTheDocument();
    expect(within(screen.getByRole('alert')).getByText('O servidor recusou alguns campos. Confira os campos marcados.')).toBeInTheDocument();
    await proximoQuadro();
    expect(document.activeElement).toBe(screen.getByLabelText('E-mail'));
  });

  it('never asks to check marked fields when no field can be marked', async () => {
    svc.login.mockRejectedValue(recusa(400, 'Validation failed', { details: [{ field: 'name', message: 'Unexpected field' }] }));
    montar('/v2/entrar');
    entrarCom('pessoa@exemplo.org', 'Senha@123a');
    expect(await within(screen.getByRole('alert')).findByText('HTTP 400 · Validation failed · name: Unexpected field')).toBeInTheDocument();
    expect(screen.queryByText(/Confira os campos marcados/)).toBeNull();
  });

  it('says a wrong password plainly, clears it and keeps the user here', async () => {
    svc.login.mockRejectedValue(recusa(401, 'Invalid email or password'));
    montar('/v2/entrar');
    entrarCom('pessoa@exemplo.org', 'errada');
    expect(await screen.findByText('E-mail ou senha não conferem. Confira e tente de novo.')).toBeInTheDocument();
    expect(screen.getByLabelText('Senha')).toHaveValue('');
    expect(screen.getByLabelText('E-mail')).toHaveValue('pessoa@exemplo.org');
    await proximoQuadro();
    expect(document.activeElement).toBe(screen.getByLabelText('Senha'));
    expect(screen.queryByText(/^destino:/)).toBeNull();
  });

  it('tells a deactivated account, a rate limit, an outage and an unknown answer apart', async () => {
    montar('/v2/entrar');
    const casos: [Error, string | RegExp][] = [
      [recusa(401, 'Account is deactivated'), /Esta conta está desativada/],
      [recusa(429, 'Too many authentication attempts, please try again later'), /Muitas tentativas seguidas/],
      [recusa(undefined, 'Network Error'), /O servidor não respondeu, então você não entrou/],
      [recusa(418, 'teapot'), 'HTTP 418 · teapot'],
    ];
    for (const [erro, texto] of casos) {
      svc.login.mockRejectedValueOnce(erro);
      entrarCom('pessoa@exemplo.org', 'Senha@123a');
      expect(await within(screen.getByRole('alert')).findByText(texto)).toBeInTheDocument();
    }
    // None of them is reported as a wrong password.
    expect(screen.queryByText(/E-mail ou senha não conferem/)).toBeNull();
  });

  it('sends one request even if the form is submitted twice', async () => {
    let soltar!: (v: unknown) => void;
    svc.login.mockReturnValue(new Promise(r => { soltar = r; }));
    montar('/v2/entrar');
    entrarCom('pessoa@exemplo.org', 'Senha@123a');
    fireEvent.submit(screen.getByRole('button', { name: /Entrando/ }).closest('form')!);
    expect(svc.login).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Entrando/ })).toHaveAttribute('aria-busy', 'true');
    await act(async () => { soltar(sucesso('MANAGER')); });
    expect(await screen.findByText('destino:/v2/acordos')).toBeInTheDocument();
  });

  it('says when the server ended the session', async () => {
    montar('/v2/entrar');
    await screen.findByRole('heading', { name: 'Entrar' });
    expect(screen.queryByText(/A sua sessão expirou/)).toBeNull();
    act(() => { window.dispatchEvent(new Event(SESSION_ENDED_EVENT)); });
    expect(await screen.findByText('A sua sessão expirou. Entre de novo para continuar de onde parou.')).toBeInTheDocument();
  });

  it('sends a signed-in user straight on, without showing the form', async () => {
    localStorage.setItem('wata_sessao', '1');
    svc.restoreSession.mockResolvedValue({ success: true, user: usuario('MANAGER') });
    montar('/v2/entrar');
    expect(screen.getByRole('status')).toHaveTextContent('Conferindo a sua sessão');
    expect(screen.queryByLabelText('Senha')).toBeNull();
    expect(await screen.findByText('destino:/v2/acordos')).toBeInTheDocument();
  });

  it('shows the explicit unavailable state when the stored session cannot be checked', async () => {
    localStorage.setItem('wata_sessao', '1');
    svc.restoreSession.mockRejectedValue(recusa(undefined, 'Network Error'));
    montar('/v2/entrar');
    expect(await screen.findByText('O servidor não respondeu')).toBeInTheDocument();
    expect(screen.queryByLabelText('Senha')).toBeNull();
  });

  it('shows and hides the password from a labelled toggle', async () => {
    montar('/v2/entrar');
    const senha = screen.getByLabelText('Senha');
    expect(senha).toHaveAttribute('type', 'password');
    const ver = screen.getByRole('button', { name: 'Mostrar' });
    expect(ver).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(ver);
    expect(senha).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Ocultar' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('speaks English', async () => {
    usePrefs.getState().setIdioma('en');
    svc.login.mockRejectedValue(recusa(401, 'Invalid email or password'));
    montar('/v2/entrar');
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@exemplo.org' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('The email or password does not match. Check them and try again.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/v2/cadastro');
  });
});

const preencherCadastro = (o: { nome?: string; email?: string; senha?: string; confirmar?: string; papel?: RegExp | null } = {}) => {
  if (o.papel !== null) fireEvent.click(screen.getByRole('radio', { name: o.papel ?? /Financiador/ }));
  escrever('Nome', o.nome ?? 'Pessoa Teste');
  escrever('E-mail', o.email ?? 'pessoa@exemplo.org');
  escrever('Senha', o.senha ?? 'Senha@123a');
  escrever('Confirme a senha', o.confirmar ?? o.senha ?? 'Senha@123a');
  fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }));
};

describe('v2 sign-up', () => {
  it('offers producer and investor only, never manager', () => {
    montar('/v2/cadastro');
    const radios = within(screen.getByRole('group', { name: 'Como você participa' })).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map(r => r.value)).toEqual(['PRODUCER', 'INVESTOR']);
    expect(radios.every(r => !r.checked)).toBe(true);
    expect(screen.queryByRole('radio', { name: /Gestor/ })).toBeNull();
  });

  it('creates an investor account and lands on the agreements', async () => {
    svc.register.mockResolvedValue(sucesso('INVESTOR'));
    montar('/v2/cadastro');
    preencherCadastro({ nome: '  Pessoa Teste ', email: ' pessoa@exemplo.org ' });
    expect(await screen.findByText('destino:/v2/acordos')).toBeInTheDocument();
    expect(svc.register).toHaveBeenCalledWith({ email: 'pessoa@exemplo.org', name: 'Pessoa Teste', password: 'Senha@123a', role: 'INVESTOR' });
  });

  it('accepts and sends an accented name, as the server now does', async () => {
    svc.register.mockResolvedValue(sucesso('INVESTOR'));
    montar('/v2/cadastro');
    preencherCadastro({ nome: "João D'Ávila da Conceição" });
    expect(await screen.findByText('destino:/v2/acordos')).toBeInTheDocument();
    expect(svc.register.mock.calls[0][0].name).toBe("João D'Ávila da Conceição");
  });

  it('creates a producer account and lands on their own panel', async () => {
    svc.register.mockResolvedValue(sucesso('PRODUCER'));
    montar('/v2/cadastro');
    preencherCadastro({ papel: /Produtor/ });
    expect(await screen.findByText('destino:/v2/produtor')).toBeInTheDocument();
    expect(svc.register.mock.calls[0][0].role).toBe('PRODUCER');
  });

  it('requires an explicit role', async () => {
    montar('/v2/cadastro');
    preencherCadastro({ papel: null });
    expect(screen.getByText('Escolha como você participa.')).toBeInTheDocument();
    await proximoQuadro();
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Produtor/ }));
    expect(svc.register).not.toHaveBeenCalled();
  });

  it('never sends a role that is not self-service, even if the radio value is tampered with', async () => {
    montar('/v2/cadastro');
    const radio = screen.getByRole('radio', { name: /Financiador/ }) as HTMLInputElement;
    radio.value = 'MANAGER';
    preencherCadastro();
    await proximoQuadro();
    expect(svc.register).toHaveBeenCalledTimes(1);
    expect(svc.register.mock.calls[0][0].role).toBe('INVESTOR');
  });

  it('lists what the password still lacks and checks the confirmation', () => {
    montar('/v2/cadastro');
    preencherCadastro({ senha: 'senhafraca', confirmar: 'outra' });
    expect(screen.getByText('A senha ainda precisa de: uma letra maiúscula; um número; um destes símbolos: @ $ ! % * ? &.')).toBeInTheDocument();
    expect(screen.getByText('As duas senhas precisam ser iguais.')).toBeInTheDocument();
    expect(svc.register).not.toHaveBeenCalled();
  });

  it('refuses a name the server would refuse, before sending', () => {
    montar('/v2/cadastro');
    preencherCadastro({ nome: 'Jo@o' });
    expect(screen.getByText('Use de 2 a 100 caracteres: letras, espaços, hífen ou apóstrofo.')).toBeInTheDocument();
    expect(svc.register).not.toHaveBeenCalled();
  });

  it('marks the email when it is already in use', async () => {
    svc.register.mockRejectedValue(recusa(400, 'User with this email already exists'));
    montar('/v2/cadastro');
    preencherCadastro();
    await waitFor(() => expect(screen.getByLabelText('E-mail')).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getAllByText(/Já existe uma conta com este e-mail/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^destino:/)).toBeNull();
  });

  it('marks the fields the server refused', async () => {
    svc.register.mockRejectedValue(recusa(400, 'Validation failed', { details: [{ field: 'name', message: 'Name can only contain letters and spaces' }] }));
    montar('/v2/cadastro');
    preencherCadastro();
    expect(await screen.findByText('O servidor recusou este campo.')).toBeInTheDocument();
    expect(screen.getByLabelText('Nome')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('O servidor recusou alguns campos. Confira os campos marcados.')).toBeInTheDocument();
  });

  it('shows the server words for refused fields the form has no field for', async () => {
    svc.register.mockRejectedValue(recusa(400, 'Validation failed', { details: [{ field: 'address', message: 'Address must be a valid Hedera address format (0.0.123456)' }] }));
    montar('/v2/cadastro');
    preencherCadastro();
    expect(await within(screen.getByRole('alert')).findByText('HTTP 400 · Validation failed · address: Address must be a valid Hedera address format (0.0.123456)')).toBeInTheDocument();
    expect(screen.queryByText(/Confira os campos marcados/)).toBeNull();
  });

  it('marks what it can and still shows a refusal it cannot mark', async () => {
    svc.register.mockRejectedValue(recusa(400, 'Validation failed', { details: [
      { field: 'email', message: 'Must be a valid email address' }, { field: 'address', message: 'Bad address' }] }));
    montar('/v2/cadastro');
    preencherCadastro();
    await waitFor(() => expect(screen.getByLabelText('E-mail')).toHaveAttribute('aria-invalid', 'true'));
    expect(within(screen.getByRole('alert')).getByText('address: Bad address')).toBeInTheDocument();
  });

  it('keeps the manager explanation in the role group description when the role is missing', async () => {
    montar('/v2/cadastro');
    preencherCadastro({ papel: null });
    const grupo = screen.getByRole('group', { name: 'Como você participa' });
    expect(grupo).toHaveAccessibleDescription(/Escolha como você participa\..*conta de gestão/);
  });

  it('is honest when the server did not answer about the new account', async () => {
    svc.register.mockRejectedValue(recusa(undefined, 'Network Error'));
    montar('/v2/cadastro');
    preencherCadastro();
    expect(await screen.findByText(/Se ela tiver sido criada, entre com o mesmo e-mail e senha/)).toBeInTheDocument();
  });

  it('sends one request even if the form is submitted twice', async () => {
    let soltar!: (v: unknown) => void;
    svc.register.mockReturnValue(new Promise(r => { soltar = r; }));
    montar('/v2/cadastro');
    preencherCadastro();
    fireEvent.submit(screen.getByRole('button', { name: /Criando conta/ }).closest('form')!);
    expect(svc.register).toHaveBeenCalledTimes(1);
    await act(async () => { soltar(sucesso('INVESTOR')); });
    expect(await screen.findByText('destino:/v2/acordos')).toBeInTheDocument();
  });

  it('keeps the return path when switching between the two screens', async () => {
    svc.login.mockResolvedValue(sucesso('MANAGER'));
    montar({ pathname: '/v2/cadastro', state: { de: '/v2/acordos/3' } });
    fireEvent.click(screen.getByRole('link', { name: 'Entrar' }));
    entrarCom('pessoa@exemplo.org', 'x');
    expect(await screen.findByText('destino:/v2/acordos/3')).toBeInTheDocument();
  });

  it('speaks English', () => {
    usePrefs.getState().setIdioma('en');
    montar('/v2/cadastro');
    expect(screen.getByRole('heading', { name: 'Create an account' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'How you take part' })).toBeInTheDocument();
    expect(screen.getByText('Management accounts are created by the pilot operators, not here.')).toBeInTheDocument();
  });
});

// The real gate and session: what the next person sees after a sign-out or an expired session.
function Protegida() { const { logout } = useAuth(); return <><Aqui nome="protegida" /><button type="button" onClick={logout}>Sair</button></>; }
const montarComGate = (entrada: InitialEntry) => render(
  <MemoryRouter initialEntries={[entrada]}>
    <AuthProvider>
      <Routes>
        <Route path="/v2/entrar" element={<Entrar />} />
        <Route path="*" element={<RotaProtegida><Protegida /></RotaProtegida>} />
      </Routes>
    </AuthProvider>
  </MemoryRouter>
);

describe('return path across sessions', () => {
  it('a sign-out leaves no return path for the next person', async () => {
    svc.login.mockResolvedValueOnce(sucesso('INVESTOR')).mockResolvedValueOnce(sucesso('PRODUCER'));
    montarComGate('/v2/acordos/7');
    entrarCom('pessoa@exemplo.org', 'Senha@123a');
    expect(await screen.findByText('protegida:/v2/acordos/7')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sair' }));
    await screen.findByRole('heading', { name: 'Entrar' });
    entrarCom('outra@exemplo.org', 'Senha@123a');
    // The next person lands on their own home (a producer's panel), not on the previous person's page
    expect(await screen.findByText('protegida:/v2/produtor')).toBeInTheDocument();
    expect(screen.queryByText('protegida:/v2/acordos/7')).toBeNull();
  });

  it('a session ended by the server brings the same person back to the page', async () => {
    svc.login.mockResolvedValue(sucesso('INVESTOR'));
    montarComGate('/v2/acordos/7');
    entrarCom('pessoa@exemplo.org', 'Senha@123a');
    expect(await screen.findByText('protegida:/v2/acordos/7')).toBeInTheDocument();
    act(() => { window.dispatchEvent(new Event(SESSION_ENDED_EVENT)); });
    expect(await screen.findByText(/A sua sessão expirou/)).toBeInTheDocument();
    entrarCom('pessoa@exemplo.org', 'Senha@123a');
    expect(await screen.findByText('protegida:/v2/acordos/7')).toBeInTheDocument();
  });

});
