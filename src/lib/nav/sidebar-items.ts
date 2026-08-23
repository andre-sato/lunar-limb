/**
 * Converte a árvore de `sidebar.json` no formato de itens da Starlight
 * (ADR-0023).
 *
 * O problema que este módulo resolve tem uma causa só: **a Starlight não tem
 * uma entrada que seja link e tenha filhos**. O esquema dela (`schemas/sidebar.ts`)
 * oferece link (`slug`, sem filhos) ou grupo (`label` + `items`, sem link). Uma
 * página com páginas sob ela não tem representação direta.
 *
 * A saída escolhida: o nó com filhos vira um **grupo** rotulado com o título da
 * página, e a própria página é o primeiro item dele. O leitor vê o nome da
 * seção e, logo abaixo, a página que dá nome a ela — e o link para o pai não
 * some, que seria o custo de rotular o grupo e largar a página fora.
 *
 * Fica separado de `astro.config.mjs` para poder ser testado: a configuração da
 * Astro roda dentro do build, e uma regressão aqui só apareceria como uma barra
 * lateral errada num portal já publicado.
 */

import type { SidebarNode } from '../editor/sidebar-validate';

/** O que a Starlight aceita: o slug cru, ou um grupo com rótulo e itens. */
export type StarlightItem =
	| string
	| {
			label: string;
			translations: Record<string, string>;
			collapsed: boolean;
			items: StarlightItem[];
	  };

/** Títulos de uma página por idioma. `en` e `es` faltam quando não há espelho. */
export interface PageTitles {
	'pt-BR': string;
	en?: string;
	es?: string;
}

export type ResolveTitle = (slug: string) => PageTitles;

/**
 * Um grupo criado a partir de uma página vem recolhido.
 *
 * Aberto, ele empurraria as páginas seguintes para fora da tela toda vez que
 * alguém aninhasse alguma coisa — e o motivo de aninhar é justamente encurtar a
 * lista. A Starlight abre sozinha o grupo que contém a página atual.
 */
const NESTED_COLLAPSED = true;

export function toStarlightItems(items: readonly SidebarNode[], resolveTitle: ResolveTitle): StarlightItem[] {
	return items.map((item) => {
		if (item.children.length === 0) return item.slug;

		const titles = resolveTitle(item.slug);
		const translations: Record<string, string> = {};
		// Só declara a tradução que existe: repetir o título em português como se
		// fosse o inglês diria ao leitor que aquela é a versão traduzida.
		if (titles.en) translations.en = titles.en;
		if (titles.es) translations.es = titles.es;

		return {
			label: titles['pt-BR'],
			translations,
			collapsed: NESTED_COLLAPSED,
			// A própria página primeiro: o rótulo do grupo não é clicável na
			// Starlight, então sem esta linha aninhar uma página a tiraria da
			// navegação — ela viraria um cabeçalho.
			items: [item.slug, ...toStarlightItems(item.children, resolveTitle)],
		};
	});
}
