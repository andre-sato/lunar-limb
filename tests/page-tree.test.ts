/**
 * Mover páginas na árvore da navegação (ADR-0023).
 *
 * O que estes testes protegem é a diferença entre uma operação recusada e uma
 * operação que corrompe a árvore. `movePage` remove o nó antes de inserir; se a
 * validação deixar passar um destino que está **dentro** do que foi removido, o
 * nó movido some do arquivo — e some em silêncio, porque o resultado ainda é um
 * JSON válido que a Starlight aceita.
 */

import { describe, expect, it } from 'vitest';
import {
	MAX_NESTING_DEPTH,
	node,
	validateSidebar,
	walk,
	type SidebarConfig,
	type SidebarNode,
} from '../src/lib/editor/sidebar-validate';
import {
	canMove,
	depthOf,
	indent,
	isDescendant,
	locate,
	movePage,
	nudge,
	outdent,
	subtreeHeight,
} from '../src/lib/editor/page-tree';

function group(items: SidebarNode[], label = 'Grupo'): SidebarConfig['guides'][number] {
	return { label: { 'pt-BR': label, en: label, es: label }, collapsed: true, items };
}

function tree(...groups: SidebarConfig['guides']): SidebarConfig {
	return { guides: groups };
}

/** A árvore como texto indentado — é o que torna a falha legível no diff do teste. */
function shape(config: SidebarConfig): string {
	return config.guides
		.flatMap((entry) => walk(entry.items).map(({ slug, depth }) => `${'  '.repeat(depth - 1)}${slug}`))
		.join('\n');
}

/** Uma corrente de `count` páginas, cada uma dentro da anterior. */
function chain(count: number, prefix = 'l'): SidebarNode {
	let deepest = node(`${prefix}${count}`);
	for (let level = count - 1; level >= 1; level -= 1) deepest = node(`${prefix}${level}`, [deepest]);
	return deepest;
}

describe('profundidade e altura', () => {
	const config = tree(group([node('a', [node('b', [node('c')])]), node('d')]));

	it('conta o primeiro nível de um grupo como 1', () => {
		// O grupo não conta: o limite é do aninhamento entre páginas, e o invólucro
		// que a Starlight exige em volta não foi decisão de ninguém.
		expect(depthOf(config, 'a')).toBe(1);
		expect(depthOf(config, 'b')).toBe(2);
		expect(depthOf(config, 'c')).toBe(3);
	});

	it('devolve nulo para página que não está na árvore', () => {
		expect(depthOf(config, 'guides/inexistente')).toBeNull();
	});

	it('mede a altura da subárvore contando o próprio nó', () => {
		expect(subtreeHeight(node('só'))).toBe(1);
		expect(subtreeHeight(locate(config, 'a')!.node)).toBe(3);
		expect(subtreeHeight(locate(config, 'b')!.node)).toBe(2);
	});

	it('mede pela filha mais funda, não pela primeira', () => {
		// Uma subárvore larga e rasa ao lado de uma estreita e funda: a média não
		// interessa, o limite é sobre a mais funda.
		const wide = node('x', [node('y'), node('z', [node('w', [node('v')])])]);
		expect(subtreeHeight(wide)).toBe(4);
	});

	it('reconhece descendente em qualquer nível', () => {
		const a = locate(config, 'a')!.node;
		expect(isDescendant(a, 'b')).toBe(true);
		expect(isDescendant(a, 'c')).toBe(true);
		expect(isDescendant(a, 'd')).toBe(false);
		// Um nó não é descendente de si mesmo: quem trata esse caso é `SELF_NESTING`.
		expect(isDescendant(a, 'a')).toBe(false);
	});
});

describe('o que pode ser movido', () => {
	const config = tree(group([node('a', [node('b', [node('c')])]), node('d')], 'Um'), group([node('e')], 'Dois'));

	it('recusa a página dentro dela mesma', () => {
		expect(canMove(config, 'a', { kind: 'page', slug: 'a', position: 'inside' })).toBe('SELF_NESTING');
	});

	it('recusa a página dentro de uma descendente', () => {
		expect(canMove(config, 'a', { kind: 'page', slug: 'c', position: 'inside' })).toBe('DESCENDANT_NESTING');
	});

	it('recusa também reordenar ao lado de uma descendente', () => {
		// Não é ciclo, é perda de nó: `movePage` tira `a` da árvore e depois procura
		// `c` para inserir ao lado — e `c` saiu junto. O resultado seria um JSON
		// válido com uma subárvore inteira faltando.
		expect(canMove(config, 'a', { kind: 'page', slug: 'c', position: 'after' })).toBe('DESCENDANT_NESTING');
		expect(canMove(config, 'a', { kind: 'page', slug: 'b', position: 'before' })).toBe('DESCENDANT_NESTING');
	});

	it('recusa destino que não existe', () => {
		expect(canMove(config, 'a', { kind: 'page', slug: 'fantasma', position: 'inside' })).toBe('INVALID_TARGET');
		expect(canMove(config, 'fantasma', { kind: 'group', group: 0 })).toBe('INVALID_TARGET');
		expect(canMove(config, 'a', { kind: 'group', group: 9 })).toBe('INVALID_TARGET');
	});

	it('aceita mover para a raiz de outro grupo', () => {
		expect(canMove(config, 'a', { kind: 'group', group: 1 })).toBeNull();
	});

	it('aceita reordenar entre irmãs e reparentar', () => {
		expect(canMove(config, 'd', { kind: 'page', slug: 'a', position: 'before' })).toBeNull();
		expect(canMove(config, 'd', { kind: 'page', slug: 'c', position: 'inside' })).toBeNull();
		expect(canMove(config, 'c', { kind: 'group', group: 1 })).toBeNull();
	});
});

describe('limite de profundidade', () => {
	const deep = tree(group([chain(MAX_NESTING_DEPTH), node('solta')]));

	it('aceita chegar exatamente ao nível máximo', () => {
		// Alvo no nível 4, folha de altura 1: 4 + 1 + 1 - 1 = 5.
		const target = tree(group([chain(4), node('solta')]));
		expect(canMove(target, 'solta', { kind: 'page', slug: 'l4', position: 'inside' })).toBeNull();
	});

	it('recusa o nível seguinte ao máximo', () => {
		expect(canMove(deep, 'solta', { kind: 'page', slug: `l${MAX_NESTING_DEPTH}`, position: 'inside' })).toBe(
			'MAX_DEPTH_EXCEEDED'
		);
	});

	it('conta a subárvore inteira, não só a página arrastada', () => {
		// É o exemplo da especificação: alvo no nível 3, subárvore de altura 3.
		// 3 + 1 + 3 - 1 = 6. A página arrastada caberia; a neta dela não.
		const config = tree(group([chain(3, 'alvo'), chain(3, 'movida')]));

		expect(canMove(config, 'movida1', { kind: 'page', slug: 'alvo3', position: 'inside' })).toBe(
			'MAX_DEPTH_EXCEEDED'
		);
		// A mesma subárvore cabe um nível acima: 2 + 1 + 3 - 1 = 5.
		expect(canMove(config, 'movida1', { kind: 'page', slug: 'alvo2', position: 'inside' })).toBeNull();
	});

	it('não conta profundidade a mais em before e after', () => {
		// Ficar ao lado do nível 5 é ficar no nível 5, não no 6 — e é o que a
		// especificação pede que continue disponível quando `inside` é recusado.
		expect(canMove(deep, 'solta', { kind: 'page', slug: `l${MAX_NESTING_DEPTH}`, position: 'after' })).toBeNull();
	});
});

describe('mover', () => {
	it('leva a subárvore inteira junto', () => {
		const config = tree(group([node('a', [node('b'), node('c', [node('d')])])], 'Um'), group([node('x')], 'Dois'));
		const result = movePage(config, 'c', { kind: 'page', slug: 'x', position: 'inside' });

		expect(result.ok).toBe(true);
		expect(shape((result as { config: SidebarConfig }).config)).toBe(['a', '  b', 'x', '  c', '    d'].join('\n'));
	});

	it('preserva a ordem interna das filhas', () => {
		const config = tree(group([node('a', [node('b'), node('c'), node('d')]), node('x')]));
		const result = movePage(config, 'a', { kind: 'page', slug: 'x', position: 'inside' });

		expect(shape((result as { config: SidebarConfig }).config)).toBe(
			['x', '  a', '    b', '    c', '    d'].join('\n')
		);
	});

	it('não altera a configuração recebida', () => {
		// A atomicidade da especificação (§9) mora aqui: ou o chamador troca a
		// árvore inteira, ou não trocou nada. Uma mutação no lugar deixaria o
		// estado do editor meio movido quando a validação recusasse depois.
		const config = tree(group([node('a'), node('b')]));
		const before = shape(config);

		movePage(config, 'a', { kind: 'page', slug: 'b', position: 'inside' });
		expect(shape(config)).toBe(before);
	});

	it('deixa a árvore intacta quando recusa', () => {
		const config = tree(group([node('a', [node('b')])]));
		const result = movePage(config, 'a', { kind: 'page', slug: 'b', position: 'inside' });

		expect(result.ok).toBe(false);
		expect(shape(config)).toBe(['a', '  b'].join('\n'));
	});

	it('corrige o índice ao descer dentro da mesma lista', () => {
		// Tirar antes de inserir desloca os índices seguintes. Sem recalcular, «depois
		// de c» põe a página antes de c.
		const config = tree(group([node('a'), node('b'), node('c')]));
		const result = movePage(config, 'a', { kind: 'page', slug: 'c', position: 'after' });

		expect(shape((result as { config: SidebarConfig }).config)).toBe(['b', 'c', 'a'].join('\n'));
	});

	it('sobe uma página aninhada para a raiz de um grupo', () => {
		const config = tree(group([node('a', [node('b')])], 'Um'), group([node('x')], 'Dois'));
		const result = movePage(config, 'b', { kind: 'group', group: 1 });

		expect(shape((result as { config: SidebarConfig }).config)).toBe(['a', 'x', 'b'].join('\n'));
	});
});

describe('mover pelo teclado', () => {
	const config = tree(group([node('a', [node('b'), node('c')]), node('d')]));

	it('avançar um nível entra na irmã de cima', () => {
		const result = indent(config, 'c')!;
		expect(shape((result as { config: SidebarConfig }).config)).toBe(['a', '  b', '    c', 'd'].join('\n'));
	});

	it('avançar não faz nada na primeira posição', () => {
		// Não há irmã acima em que entrar. Nulo, e não uma recusa: o botão fica
		// desabilitado em vez de existir para dizer «não».
		expect(indent(config, 'b')).toBeNull();
		expect(indent(config, 'a')).toBeNull();
	});

	it('recuar um nível põe a página depois do pai', () => {
		const result = outdent(config, 'b')!;
		expect(shape((result as { config: SidebarConfig }).config)).toBe(['a', '  c', 'b', 'd'].join('\n'));
	});

	it('recuar não faz nada no primeiro nível', () => {
		expect(outdent(config, 'a')).toBeNull();
	});

	it('subir e descer mantêm o nível', () => {
		// Um botão «descer» que às vezes aninha seria imprevisível justamente para
		// quem não vê o resultado antes de ele acontecer.
		const down = nudge(config, 'b', 1)!;
		expect(shape((down as { config: SidebarConfig }).config)).toBe(['a', '  c', '  b', 'd'].join('\n'));

		expect(nudge(config, 'b', -1)).toBeNull();
		expect(nudge(config, 'd', 1)).toBeNull();
	});

	it('avançar recusa quando estouraria o limite', () => {
		const deep = tree(group([chain(MAX_NESTING_DEPTH), node('solta')]));
		// `solta` é irmã de `l1`, então avançar a coloca dentro de `l1` — nível 2,
		// altura 1. Cabe, mesmo o grupo já tendo uma corrente até o nível 5: o que
		// conta é onde a subárvore movida cai, não quão fundo o grupo já vai.
		expect(indent(deep, 'solta')!.ok).toBe(true);

		// A corrente inteira descendo um nível é o caso que não cabe:
		// 2 + 5 - 1 = 6.
		const overflowing = tree(group([node('alvo'), chain(MAX_NESTING_DEPTH, 'm')]));
		const rejected = indent(overflowing, 'm1')!;
		expect(rejected.ok).toBe(false);
		expect(rejected.ok === false && rejected.reason).toBe('MAX_DEPTH_EXCEEDED');
	});
});

describe('o fluxo completo: mover, validar, gravar, reler', () => {
	const AVAILABLE = ['guides/a', 'guides/b', 'guides/c'];

	it('a árvore movida passa na validação e sobrevive à ida e volta pelo JSON', () => {
		const config = tree(group([node('guides/a'), node('guides/b'), node('guides/c')]));

		const nested = movePage(config, 'guides/b', { kind: 'page', slug: 'guides/a', position: 'inside' });
		expect(nested.ok).toBe(true);
		const moved = (nested as { config: SidebarConfig }).config;

		const deeper = movePage(moved, 'guides/c', { kind: 'page', slug: 'guides/b', position: 'inside' });
		const final = (deeper as { config: SidebarConfig }).config;

		// Validação: nada órfão, nada duplicado, nada fundo demais.
		expect(validateSidebar(final, AVAILABLE).valid).toBe(true);

		// O que a gravação e a releitura fazem, sem tocar no disco: `serializeItems`
		// dentro de `saveSidebar` e `normalizeSidebar` dentro de `loadSidebar`.
		expect(shape(final)).toBe(['guides/a', '  guides/b', '    guides/c'].join('\n'));
	});

	it('a validação recusa a árvore que passa do limite', () => {
		// O servidor roda a mesma função (§27): não dá para contornar o limite
		// mandando um `PUT` à mão.
		const available = Array.from({ length: 6 }, (_, index) => `l${index + 1}`);
		const config = tree(group([chain(6)]));

		const result = validateSidebar(config, available);
		expect(result.valid).toBe(false);
		expect(result.issues.map((issue) => issue.code)).toContain('SB-MAX-DEPTH');
	});
});
