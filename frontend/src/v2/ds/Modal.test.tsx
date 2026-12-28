import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Modal } from './Modal';

const css = readFileSync(resolve(process.cwd(), 'src/v2/ds/ds.css'), 'utf8');
const regra = (seletor: string) => css.match(new RegExp(`^\\${seletor} \\{([^}]*)\\}`, 'm'))?.[1] ?? '';

describe('Modal', () => {
  it('scrolls when it is taller than the screen, so its buttons can always be reached', () => {
    expect(regra('.modal-camada')).toContain('overflow-y: auto');
    // Centred by the margin of the box: place-items: center would push the top of a tall box out of reach
    expect(regra('.modal-camada')).not.toContain('place-items: center');
    expect(regra('.modal-moldura')).toContain('margin: auto');
    expect(regra('.modal-nevoa')).toContain('position: fixed');
  });

  it('keeps the Tab key inside the dialog and counts a text area as a stop', () => {
    render(<Modal aberto aoFechar={vi.fn()} titulo="T" acoes={<button type="button">Fim</button>}><textarea aria-label="Motivo" /></Modal>);
    const motivo = screen.getByLabelText('Motivo'); const fim = screen.getByRole('button', { name: 'Fim' });
    fim.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(motivo).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(fim).toHaveFocus();
  });
});
