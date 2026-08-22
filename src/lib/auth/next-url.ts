/**
 * Saneamento do parâmetro `next` do login.
 *
 * O login aceita `?next=/onde/eu/estava` para devolver a pessoa à página que ela
 * tentou abrir (veja o middleware). Esse valor vem da URL — ou seja, de quem
 * mandou o link —, e é escrito depois em `Astro.redirect` e em
 * `window.location.href`. Sem saneamento, é um redirecionamento aberto: o link
 * começa no domínio legítimo, passa pelo login de verdade e termina no site de
 * quem montou o link, que é a forma mais convincente de phishing que existe.
 *
 * Mora aqui, e não na página, porque a regra é a mesma nos dois redirecionamentos
 * e porque uma função em `src/lib` pode ser testada — um `.astro` não pode.
 */

/**
 * Devolve um caminho interno seguro, ou `'/'`.
 *
 * A checagem é feita **resolvendo** o valor contra a origem do site, e não
 * comparando o começo da string. A diferença não é estilística: o analisador de
 * URL do navegador trata `\` como `/` em esquemas como http e https, então
 * `/\evil.example` — que começa com `/` e não com `//` — é carregado como
 * `http://evil.example/`. Uma checagem por prefixo aprova esse valor; resolver a
 * URL reproduz exatamente o que o navegador fará com ela, e aí a origem
 * estranha aparece. O mesmo vale para tabulação e quebra de linha no meio do
 * caminho, que o analisador descarta antes de resolver.
 *
 * O retorno é sempre reconstruído a partir das partes resolvidas, para que quem
 * chama receba um caminho já normalizado em vez do texto original aprovado.
 */
export function safeNextPath(value: string | null | undefined, base: string | URL): string {
	if (!value) return '/';

	let origin: URL;
	try {
		origin = new URL(base);
	} catch {
		return '/';
	}

	let resolved: URL;
	try {
		resolved = new URL(value, origin);
	} catch {
		return '/';
	}

	// Origem diferente cobre de uma vez o `//host`, o `/\host`, o `https://host`
	// absoluto e as variantes com caractere de controle no meio.
	if (resolved.origin !== origin.origin) return '/';

	// `javascript:` e `data:` não têm origem comparável à do site, mas o guarda
	// acima já os recusa; esta linha existe para o caso de uma origem opaca
	// coincidir (`null === null`) num ambiente que resolva diferente.
	if (resolved.protocol !== origin.protocol) return '/';

	return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}
