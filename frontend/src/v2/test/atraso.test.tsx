/* The delay injection itself: it must slow every mocked promise down, and it must turn a test that reads the
   screen before its data arrived into a failure. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { instalarAtraso } from './atraso';

let desfazer = () => {};
afterEach(() => desfazer());

const tempo = async (p: Promise<unknown>) => { const t = performance.now(); await p.catch(() => undefined); return performance.now() - t; };

// A heading at once, the action only after the list arrives: the shape of the PainelGestor race.
function Tela({ carregar }: { carregar: () => Promise<string[]> }) {
  const [itens, setItens] = useState<string[] | null>(null);
  useEffect(() => { void carregar().then(setItens); }, [carregar]);
  return <section><h1>Decisões</h1>{itens?.map(i => <button key={i}>{i}</button>)}</section>;
}

describe('delay injection', () => {
  it('delays every promise a mock returns, resolved or rejected, and leaves plain values alone', async () => {
    desfazer = instalarAtraso({ ms: 60 });
    const a = vi.fn(async () => 1);
    const b = vi.fn().mockResolvedValue(2);
    const c = vi.fn().mockRejectedValueOnce(new Error('x'));
    const d = vi.fn(() => 3);
    expect(await tempo(a())).toBeGreaterThanOrEqual(55);
    expect(await tempo(b())).toBeGreaterThanOrEqual(55);
    expect(await tempo(c())).toBeGreaterThanOrEqual(55);
    await expect(vi.fn().mockRejectedValue(new Error('y'))()).rejects.toThrow('y');
    expect(d()).toBe(3);
    expect(a).toHaveBeenCalledTimes(1);
  });

  it('turns a read that does not wait for the data into a failure, and lets the waiting read pass', async () => {
    desfazer = instalarAtraso({ ms: 60 });
    const carregar = vi.fn(async () => ['Aprovar']);
    render(<Tela carregar={carregar} />);
    await screen.findByRole('heading', { name: 'Decisões' });
    expect(screen.queryByRole('button', { name: 'Aprovar' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Aprovar' })).toBeInTheDocument();
  });

  it('splits mocks of different sites across seeds, so one is late while the other is not', async () => {
    const tardios: string[] = [];
    for (let semente = 1; semente <= 8; semente++) {
      desfazer = instalarAtraso({ ms: 40, modo: 'sitio', semente });
      const a = vi.fn(async () => 'a');
      const b = vi.fn(async () => 'b');
      const prontos: string[] = [];
      void a().then(v => prontos.push(v)); void b().then(v => prontos.push(v));
      await new Promise(r => setTimeout(r, 5));
      tardios.push(['a', 'b'].filter(x => !prontos.includes(x)).join(''));
      desfazer();
    }
    expect(tardios).toContain('a');
    expect(tardios).toContain('b');
  });
});
