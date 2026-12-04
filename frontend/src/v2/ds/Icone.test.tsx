import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Icone, escaparXml } from './Icone';

describe('Icone label', () => {
  it('renders HTML in the label as text, never as markup', () => {
    const ataque = '</title><image href="x" onerror="alert(1)"/><title>';
    const { container } = render(<Icone id="agua" rotulo={ataque} />);
    expect(container.querySelector('image')).toBeNull();
    expect(container.querySelectorAll('title')).toHaveLength(1);
    expect(container.querySelector('title')!.textContent).toBe(ataque);
    expect(container.querySelector('svg')!.getAttribute('aria-label')).toBe(ataque);
  });

  it('keeps plain labels as they are', () => {
    const { container } = render(<Icone id="agua" rotulo="Água & solo" />);
    expect(container.querySelector('title')!.textContent).toBe('Água & solo');
  });

  it('escapes every XML special character', () => {
    expect(escaparXml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
