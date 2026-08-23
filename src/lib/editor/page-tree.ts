/**
 * Mover páginas na árvore de navegação (ADR-0023).
 *
 * Puro, sem `node:fs`, pela mesma razão de `sidebar-validate.ts`: o componente
 * do editor importa este módulo, e um `import` de `node:fs` iria junto para o
 * bundle do navegador.
 *
 * A separação também é a que permite o que a especificação pede em dois pontos:
 * validar **durante** o arraste sem tocar em rede (§23) e validar **de novo** no
 * servidor (§27). Uma regra escrita dentro do componente não teria como rodar
 * nos dois lugares, e a versão do servidor acabaria divergindo.
 *
 * A identidade de um nó é o slug. Não há `id` separado porque não haveria o que
 * ele distinguisse: a validação já recusa o mesmo slug duas vezes
 * (`SB-DUPLICATE`), então slug é chave.
 */

import {
	MAX_NESTING_DEPTH,
	type SidebarConfig,
	type SidebarGroup,
	type SidebarNode,
} from './sidebar-validate';

export type DropPosition = 'before' | 'after' | 'inside';

export type DropInvalidReason =
	| 'SELF_NESTING'
	| 'DESCENDANT_NESTING'
	| 'MAX_DEPTH_EXCEEDED'
	| 'INVALID_TARGET';

/**
 * Onde a página vai cair.
 *
 * `page` é o caso do arraste sobre outra página. `group` é soltar no vazio de
 * um grupo — o gesto que o editor já tinha, e que precisa continuar existindo
 * para haver como esvaziar um nível: sem ele, uma página aninhada não teria
 * como voltar ao primeiro nível de um grupo que não tem outra página lá.
 */
export type DropTarget =
	| { kind: 'page'; slug: string; position: DropPosition }
	| { kind: 'group'; group: number };

export interface MoveRejection {
	ok: false;
	reason: DropInvalidReason;
	message: string;
}

export interface MoveSuccess {
	ok: true;
	config: SidebarConfig;
}

export type MoveResult = MoveSuccess | MoveRejection;

/** Onde um slug está: qual grupo, e o caminho de índices até ele. */
export interface Location {
	group: number;
	/** Índices do primeiro nível até o próprio nó. `[2]` é o terceiro item raiz. */
	path: number[];
	node: SidebarNode;
	depth: number;
}

const MESSAGES: Record<DropInvalidReason, string> = {
	SELF_NESTING: 'Uma página não pode ficar dentro dela mesma.',
	DESCENDANT_NESTING: 'Uma página não pode ficar dentro de uma das suas próprias filhas.',
	MAX_DEPTH_EXCEEDED: `Passaria do nível ${MAX_NESTING_DEPTH}, o limite da navegação.`,
	INVALID_TARGET: 'Destino inexistente.',
};

function reject(reason: DropInvalidReason): MoveRejection {
	return { ok: false, reason, message: MESSAGES[reason] };
}

/** Cópia profunda da configuração. Mover nunca altera o objeto recebido. */
function clone(config: SidebarConfig): SidebarConfig {
	const cloneItems = (items: readonly SidebarNode[]): SidebarNode[] =>
		items.map((item) => ({ slug: item.slug, children: cloneItems(item.children) }));

	return {
		guides: config.guides.map((group) => ({
			label: { ...group.label },
			collapsed: group.collapsed,
			items: cloneItems(group.items),
		})),
	};
}

/** Onde um slug está na configuração, ou `null` se não está em lugar nenhum. */
export function locate(config: SidebarConfig, slug: string): Location | null {
	for (const [group, entry] of config.guides.entries()) {
		const found = search(entry.items, slug, []);
		if (found) return { group, path: found.path, node: found.node, depth: found.path.length };
	}
	return null;
}

function search(
	items: readonly SidebarNode[],
	slug: string,
	prefix: readonly number[]
): { path: number[]; node: SidebarNode } | null {
	for (const [index, item] of items.entries()) {
		const path = [...prefix, index];
		if (item.slug === slug) return { path, node: item };

		const deeper = search(item.children, slug, path);
		if (deeper) return deeper;
	}
	return null;
}

/** Profundidade de uma página: 1 no primeiro nível de um grupo. */
export function depthOf(config: SidebarConfig, slug: string): number | null {
	return locate(config, slug)?.depth ?? null;
}

/**
 * Quantos níveis a subárvore ocupa contando o próprio nó.
 *
 * Uma folha tem altura 1. É a medida que a regra de profundidade precisa: mover
 * um nó pergunta onde a **filha mais funda** dele vai parar, não onde ele para.
 */
export function subtreeHeight(node: SidebarNode): number {
	if (node.children.length === 0) return 1;
	return 1 + Math.max(...node.children.map(subtreeHeight));
}

/** `true` se `candidate` está em algum lugar sob `ancestor` (sem contar ele mesmo). */
export function isDescendant(ancestor: SidebarNode, candidate: string): boolean {
	return ancestor.children.some((child) => child.slug === candidate || isDescendant(child, candidate));
}

/** A lista de irmãos em que um caminho vive, dentro de um grupo já localizado. */
function siblingsOf(group: SidebarGroup, path: readonly number[]): SidebarNode[] {
	let items = group.items;
	for (const index of path.slice(0, -1)) items = items[index]!.children;
	return items;
}

/**
 * A profundidade em que o nó arrastado cairia, dado o destino.
 *
 * `inside` desce um nível a partir do alvo; `before` e `after` ficam ao lado
 * dele, na mesma profundidade. Soltar no vazio de um grupo é o primeiro nível.
 */
function landingDepth(target: DropTarget, targetLocation: Location | null): number {
	if (target.kind === 'group') return 1;
	if (!targetLocation) return 1;
	return target.position === 'inside' ? targetLocation.depth + 1 : targetLocation.depth;
}

/**
 * O veredito de um destino, sem alterar nada.
 *
 * É o que o `dragover` chama a cada movimento do cursor (§23): decide o
 * feedback visual e não persiste nada. `movePage` chama de novo, porque uma
 * checagem feita só durante o arraste não é garantia — o `drop` pode chegar com
 * o estado já diferente, e o `PUT` pode chegar sem arraste nenhum.
 */
export function canMove(config: SidebarConfig, slug: string, target: DropTarget): DropInvalidReason | null {
	const source = locate(config, slug);
	if (!source) return 'INVALID_TARGET';

	if (target.kind === 'group') {
		if (!config.guides[target.group]) return 'INVALID_TARGET';
		return heightFits(source.node, 1) ? null : 'MAX_DEPTH_EXCEEDED';
	}

	if (target.slug === slug) {
		// `before` e `after` sobre si mesmo não é ciclo, é gesto sem efeito. Mas o
		// motivo que o editor mostra é o mesmo, e não vale inventar um código só
		// para dizer «nada acontece».
		return 'SELF_NESTING';
	}

	const destination = locate(config, target.slug);
	if (!destination) return 'INVALID_TARGET';

	// Vale para as três posições, não só `inside`: colocar A ao lado de C, quando
	// C está dentro de A, tiraria C da árvore junto com A e depois o procuraria
	// para inserir ao lado — o nó de destino já não existiria.
	if (isDescendant(source.node, target.slug)) return 'DESCENDANT_NESTING';

	return heightFits(source.node, landingDepth(target, destination)) ? null : 'MAX_DEPTH_EXCEEDED';
}

/**
 * A conta da especificação (§10), com os nomes que ela usa:
 * `depth + subtreeHeight - 1 <= MAX`. Uma folha que cai no nível 5 dá 5; uma
 * subárvore de altura 3 caindo no nível 4 dá 6, e não passa.
 */
function heightFits(node: SidebarNode, depth: number): boolean {
	return depth + subtreeHeight(node) - 1 <= MAX_NESTING_DEPTH;
}

/**
 * Move uma página — com tudo o que estiver sob ela — para o destino.
 *
 * Devolve uma configuração nova ou o motivo da recusa; nunca altera a recebida.
 * É o que dá a atomicidade que a §9 pede: não existe estado intermediário em
 * que parte da subárvore esteja no pai antigo. Ou o chamador troca a árvore
 * inteira, ou não troca nada.
 */
export function movePage(config: SidebarConfig, slug: string, target: DropTarget): MoveResult {
	const reason = canMove(config, slug, target);
	if (reason) return reject(reason);

	const next = clone(config);
	const source = locate(next, slug)!;

	// Tirar antes de localizar o destino, e não depois: a remoção desloca os
	// índices dos irmãos seguintes, e um caminho calculado antes dela apontaria
	// para o vizinho quando o movimento é para baixo dentro da mesma lista.
	const from = siblingsOf(next.guides[source.group]!, source.path);
	const [moved] = from.splice(source.path[source.path.length - 1]!, 1);

	if (target.kind === 'group') {
		next.guides[target.group]!.items.push(moved!);
		return { ok: true, config: next };
	}

	const destination = locate(next, target.slug);
	// Só acontece se o alvo era a própria página movida, e isso `canMove` já
	// recusou. Devolver a árvore intacta é melhor que perder o nó movido.
	if (!destination) return reject('INVALID_TARGET');

	if (target.position === 'inside') {
		destination.node.children.push(moved!);
		return { ok: true, config: next };
	}

	const siblings = siblingsOf(next.guides[destination.group]!, destination.path);
	const at = destination.path[destination.path.length - 1]!;
	siblings.splice(target.position === 'before' ? at : at + 1, 0, moved!);

	return { ok: true, config: next };
}

/**
 * Recuar um nível: a página passa a ficar logo depois do seu pai.
 *
 * É o `outdent` de um editor de tópicos, e o par acessível de arrastar para
 * fora. Devolve `null` quando a página já está no primeiro nível — aí não há
 * para onde recuar, e o botão fica desabilitado em vez de não fazer nada.
 */
export function outdent(config: SidebarConfig, slug: string): MoveResult | null {
	const source = locate(config, slug);
	if (!source || source.path.length < 2) return null;

	const parentPath = source.path.slice(0, -1);
	let items = config.guides[source.group]!.items;
	for (const index of parentPath.slice(0, -1)) items = items[index]!.children;
	const parent = items[parentPath[parentPath.length - 1]!]!;

	return movePage(config, slug, { kind: 'page', slug: parent.slug, position: 'after' });
}

/**
 * Avançar um nível: a página entra na irmã imediatamente acima dela.
 *
 * O `indent` do editor de tópicos. Sem irmã acima não há dentro de quê entrar,
 * e a resposta é `null` — a mesma distinção do recuar.
 */
export function indent(config: SidebarConfig, slug: string): MoveResult | null {
	const source = locate(config, slug);
	if (!source) return null;

	const at = source.path[source.path.length - 1]!;
	if (at === 0) return null;

	const siblings = siblingsOf(config.guides[source.group]!, source.path);
	return movePage(config, slug, { kind: 'page', slug: siblings[at - 1]!.slug, position: 'inside' });
}

/**
 * Trocar de posição com a irmã vizinha, mantendo a profundidade.
 *
 * Subir e descer não mudam o nível: quem quer mudar de nível usa recuar e
 * avançar. Um botão «descer» que às vezes aninha a página seria imprevisível
 * justamente para quem não vê o resultado antes de ele acontecer.
 */
export function nudge(config: SidebarConfig, slug: string, direction: -1 | 1): MoveResult | null {
	const source = locate(config, slug);
	if (!source) return null;

	const siblings = siblingsOf(config.guides[source.group]!, source.path);
	const at = source.path[source.path.length - 1]!;
	const neighbour = siblings[at + direction];
	if (!neighbour) return null;

	return movePage(config, slug, {
		kind: 'page',
		slug: neighbour.slug,
		position: direction === -1 ? 'before' : 'after',
	});
}
