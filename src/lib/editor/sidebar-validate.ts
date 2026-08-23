/**
 * Validação da navegação — a parte pura (issue #11, opção A; ADR-0023).
 *
 * Separada de `sidebar.ts` porque o componente do editor precisa dela: importar
 * o outro módulo traria `node:fs` para o bundle do navegador.
 *
 * A separação também garante o que importa: **cliente e servidor rodam a mesma
 * função**. Uma validação duplicada no formulário divergiria da do servidor, e
 * a versão mais frouxa é a que decidiria o que o usuário vê — até o `PUT`
 * recusar, sem explicação que ele pudesse antecipar.
 */

/** O diretório que esta tela organiza. Fora dele, a navegação segue automática. */
export const MANAGED_PREFIX = 'guides';

/**
 * Quantos níveis de páginas aninhadas a navegação aceita (ADR-0023).
 *
 * Cinco é o teto pedido pela especificação, não a recomendação: no arranjo
 * atual o nível 5 fica sob «Guias › Grupo › …», o que dá sete degraus de
 * indentação numa coluna estreita. Três é o que a coluna comporta bem. O número
 * está aqui, e não espalhado, para que baixá-lo seja editar uma linha.
 */
export const MAX_NESTING_DEPTH = 5;

/**
 * Uma página da navegação e as que ficam sob ela.
 *
 * A forma no arquivo é `string | SidebarNode`: uma folha continua sendo o slug
 * cru. Isso mantém `sidebar.json` idêntico enquanto ninguém aninhar nada, e faz
 * o primeiro diff de aninhamento mostrar só a linha que mudou.
 */
export interface SidebarNode {
	/** Slug sem extensão: `guides/sdk`. */
	slug: string;
	children: SidebarNode[];
}

/** O que o arquivo aceita; `normalizeSidebar` converte para `SidebarNode`. */
export type SidebarItemInput = string | { slug?: unknown; children?: unknown };

export interface SidebarGroup {
	label: { 'pt-BR': string; en: string; es: string };
	collapsed: boolean;
	items: SidebarNode[];
}

export interface SidebarConfig {
	guides: SidebarGroup[];
}

export interface SidebarIssue {
	code:
		| 'SB-UNKNOWN-SLUG'
		| 'SB-DUPLICATE'
		| 'SB-ORPHAN'
		| 'SB-EMPTY-GROUP'
		| 'SB-MISSING-LABEL'
		| 'SB-LARGE-GROUP'
		| 'SB-MAX-DEPTH';
	message: string;
	severity: 'error' | 'warning';
}

export interface SidebarValidation {
	valid: boolean;
	issues: SidebarIssue[];
	/** Páginas que existem e não estão em grupo nenhum. */
	orphans: string[];
}

const MAX_COMFORTABLE_GROUP = 8;

/** Cria um nó folha. Existe para os testes e o editor não repetirem `children: []`. */
export function node(slug: string, children: SidebarNode[] = []): SidebarNode {
	return { slug, children };
}

/**
 * Todos os slugs da árvore, em ordem de leitura, com a profundidade de cada um.
 *
 * Um item de primeiro nível dentro de um grupo é profundidade 1 — o grupo não
 * conta. A profundidade é do aninhamento **entre páginas**, que é o que a regra
 * limita; o invólucro que a Starlight exige em volta não é decisão de ninguém.
 */
export function walk(items: readonly SidebarNode[], depth = 1): { slug: string; depth: number }[] {
	const found: { slug: string; depth: number }[] = [];
	for (const item of items) {
		found.push({ slug: item.slug, depth });
		found.push(...walk(item.children, depth + 1));
	}
	return found;
}

/**
 * Confere a navegação proposta contra as páginas que existem.
 *
 * Erro impede salvar; aviso não. A régua é a mesma do resto do portal: bloqueia
 * o que quebra o build ou some com uma página, avisa o resto.
 */
export function validateSidebar(
	config: SidebarConfig,
	available: readonly string[],
	hidden: ReadonlySet<string> = new Set()
): SidebarValidation {
	const issues: SidebarIssue[] = [];
	const known = new Set(available);

	const seen = new Map<string, number>();
	const tooDeep: { slug: string; depth: number }[] = [];

	for (const group of config.guides) {
		for (const entry of walk(group.items)) {
			seen.set(entry.slug, (seen.get(entry.slug) ?? 0) + 1);
			if (entry.depth > MAX_NESTING_DEPTH) tooDeep.push(entry);
		}
	}

	for (const [slug, count] of seen) {
		if (!known.has(slug)) {
			issues.push({
				code: 'SB-UNKNOWN-SLUG',
				severity: 'error',
				message: `\`${slug}\` não corresponde a nenhuma página. A Starlight recusa um slug inexistente e o build inteiro para.`,
			});
		}
		if (count > 1) {
			issues.push({
				code: 'SB-DUPLICATE',
				severity: 'error',
				message: `\`${slug}\` aparece ${count} vezes. A mesma página em dois grupos ensina que a navegação não tem um lugar certo para cada coisa.`,
			});
		}
	}

	for (const entry of tooDeep) {
		issues.push({
			code: 'SB-MAX-DEPTH',
			severity: 'error',
			// Erro, e não aviso: a Starlight renderiza qualquer profundidade, então
			// nada quebraria — a página só ficaria inalcançável na prática, atrás de
			// seis degraus de indentação numa coluna estreita.
			message: `\`${entry.slug}\` está no nível ${entry.depth}. O limite é ${MAX_NESTING_DEPTH} — abaixo disso a página some numa indentação que ninguém varre com o olho.`,
		});
	}

	const orphans = available.filter((slug) => !seen.has(slug) && !hidden.has(slug));
	for (const slug of orphans) {
		issues.push({
			code: 'SB-ORPHAN',
			severity: 'error',
			// Erro, e não aviso: a página continua publicada e acessível por URL,
			// mas sai da navegação sem ninguém decidir isso. Quem quer uma página
			// fora da barra declara `visible: false` — aí ela não é órfã.
			message: `\`${slug}\` não está em grupo nenhum. Ela sairia da navegação sem declarar \`visible: false\`.`,
		});
	}

	config.guides.forEach((group, index) => {
		const name = group.label?.['pt-BR'] || `grupo ${index + 1}`;

		if (!group.label?.['pt-BR'] || !group.label.en || !group.label.es) {
			issues.push({
				code: 'SB-MISSING-LABEL',
				severity: 'error',
				message: `O ${name} não tem rótulo nos três idiomas.`,
			});
		}

		if (group.items.length === 0) {
			issues.push({
				code: 'SB-EMPTY-GROUP',
				severity: 'error',
				message: `O grupo "${name}" está vazio. Um cabeçalho que não abre nada é ruído.`,
			});
		} else if (group.items.length > MAX_COMFORTABLE_GROUP) {
			// Conta os itens de primeiro nível, não a árvore inteira: aninhar é
			// justamente a saída para um grupo grande, e contar os filhos faria o
			// aviso continuar aceso depois de a pessoa ter resolvido o problema.
			issues.push({
				code: 'SB-LARGE-GROUP',
				severity: 'warning',
				message: `"${name}" tem ${group.items.length} itens no primeiro nível. Acima de ${MAX_COMFORTABLE_GROUP}, varrer com o olho vira ler — aninhar os relacionados resolve.`,
			});
		}
	});

	return { valid: !issues.some((issue) => issue.severity === 'error'), issues, orphans };
}

/**
 * Normaliza um item, aceitando as duas formas do arquivo.
 *
 * Devolve `null` para o que não dá para aproveitar — um número no lugar do
 * slug, um objeto sem `slug`. Descartar é melhor que inventar: um item
 * inventado viraria `SB-UNKNOWN-SLUG` e a mensagem apontaria para um slug que
 * ninguém escreveu.
 */
function normalizeItem(input: unknown): SidebarNode | null {
	if (typeof input === 'string') return { slug: input, children: [] };
	if (!input || typeof input !== 'object') return null;

	const { slug, children } = input as { slug?: unknown; children?: unknown };
	if (typeof slug !== 'string') return null;

	return {
		slug,
		children: Array.isArray(children)
			? children.map(normalizeItem).filter((child): child is SidebarNode => child !== null)
			: [],
	};
}

/**
 * Normaliza o que chegou da rede antes de qualquer coisa.
 *
 * O corpo vem de um cliente, e gravar o objeto recebido deixaria a forma do
 * arquivo à mercê de quem o enviou. Reconstruir campo a campo é o que garante
 * que só as chaves conhecidas cheguem ao disco — e, com a árvore, que a
 * recursão pare nos campos que este módulo conhece.
 */
export function normalizeSidebar(input: unknown): SidebarConfig {
	const groups = (input as { guides?: unknown } | undefined)?.guides;
	if (!Array.isArray(groups)) throw new Error('Corpo sem a lista `guides`.');

	return {
		guides: groups.map((group) => {
			const label = (group?.label ?? {}) as Record<string, unknown>;
			const text = (key: string) => (typeof label[key] === 'string' ? (label[key] as string).trim() : '');

			return {
				label: { 'pt-BR': text('pt-BR'), en: text('en'), es: text('es') },
				collapsed: group?.collapsed !== false,
				items: Array.isArray(group?.items)
					? group.items.map(normalizeItem).filter((item: SidebarNode | null): item is SidebarNode => item !== null)
					: [],
			};
		}),
	};
}

/**
 * Devolve a forma de gravação: folha vira string, nó com filhos vira objeto.
 *
 * O arquivo é versionado. Gravar todo item como objeto reescreveria as 45
 * linhas de `sidebar.json` no primeiro salvamento, e o diff da primeira
 * operação de aninhamento esconderia a operação.
 */
export function serializeItems(items: readonly SidebarNode[]): SidebarItemInput[] {
	return items.map((item) =>
		item.children.length === 0 ? item.slug : { slug: item.slug, children: serializeItems(item.children) }
	);
}
