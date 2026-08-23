/**
 * A árvore de `sidebar.json` virando itens da Starlight (ADR-0023).
 *
 * O que estes testes protegem é a página que dá nome a um grupo. A Starlight
 * não tem entrada que seja link **e** tenha filhas: um nó com filhas vira grupo,
 * e o rótulo de um grupo não é clicável. Esquecer de pôr a própria página como
 * primeiro item transformaria «aninhar uma página» em «tirar a página da
 * navegação e usar o título dela como cabeçalho» — sem erro nenhum no build.
 */

import { describe, expect, it } from 'vitest';
import { node } from '../src/lib/editor/sidebar-validate';
import { toStarlightItems, type PageTitles } from '../src/lib/nav/sidebar-items';

const titles: Record<string, PageTitles> = {
	'guides/editor': { 'pt-BR': 'Editor', en: 'Editor', es: 'Editor' },
	'guides/sdk': { 'pt-BR': 'SDK' },
};

const resolve = (slug: string): PageTitles => titles[slug] ?? { 'pt-BR': slug };

describe('itens da Starlight', () => {
	it('deixa a folha como o slug cru', () => {
		expect(toStarlightItems([node('guides/a'), node('guides/b')], resolve)).toEqual(['guides/a', 'guides/b']);
	});

	it('põe a própria página como primeiro item do grupo que a representa', () => {
		const items = toStarlightItems([node('guides/editor', [node('guides/a')])], resolve);

		expect(items).toEqual([
			{
				label: 'Editor',
				translations: { en: 'Editor', es: 'Editor' },
				collapsed: true,
				items: ['guides/editor', 'guides/a'],
			},
		]);
	});

	it('não inventa tradução para a página sem espelho de idioma', () => {
		// Repetir o título em português como se fosse o inglês diria ao leitor que
		// aquela é a versão traduzida.
		const items = toStarlightItems([node('guides/sdk', [node('guides/a')])], resolve);
		expect((items[0] as { translations: Record<string, string> }).translations).toEqual({});
	});

	it('cai no slug quando a página não tem título', () => {
		const items = toStarlightItems([node('guides/sem-titulo', [node('guides/a')])], resolve);
		expect((items[0] as { label: string }).label).toBe('guides/sem-titulo');
	});

	it('desce por toda a árvore', () => {
		const items = toStarlightItems([node('a', [node('b', [node('c')])])], resolve);

		expect(items).toEqual([
			{
				label: 'a',
				translations: {},
				collapsed: true,
				items: ['a', { label: 'b', translations: {}, collapsed: true, items: ['b', 'c'] }],
			},
		]);
	});

	it('preserva a ordem dos irmãos', () => {
		const items = toStarlightItems([node('a'), node('b', [node('x'), node('y')]), node('c')], resolve);

		expect(items[0]).toBe('a');
		expect(items[2]).toBe('c');
		expect((items[1] as { items: string[] }).items).toEqual(['b', 'x', 'y']);
	});
});
