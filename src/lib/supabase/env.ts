/**
 * Leitura e validação das variáveis do Supabase.
 *
 * A spec (§22) lista `client.ts`, `server.ts`, `admin.ts` e `types.ts`. Este
 * arquivo é um quinto, e existe por um motivo específico: os três primeiros
 * precisam das mesmas variáveis com as mesmas regras de segurança, e a regra que
 * importa — *a chave de serviço nunca sai do servidor* — não sobrevive a três
 * cópias. Uma delas acaba esquecendo a checagem.
 *
 * Nada aqui lança na importação. §30 exige que a documentação continue
 * renderizando com o Supabase ausente ou fora do ar; um `throw` no topo de um
 * módulo importado por uma página derrubaria o build inteiro por falta de uma
 * variável de ambiente.
 */

/**
 * Onde as variáveis moram.
 *
 * `import.meta.env` é o que o Vite inlina no bundle; `process.env` é o que
 * existe no servidor Node. Ler os dois nesta ordem faz o mesmo código funcionar
 * no build estático, no adaptador Node e nos testes com `vitest`.
 */
function readEnv(name: string): string | undefined {
	const fromVite = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[
		name
	];
	if (typeof fromVite === 'string' && fromVite.length > 0) return fromVite;

	const fromNode = typeof process !== 'undefined' ? process.env?.[name] : undefined;
	if (typeof fromNode === 'string' && fromNode.length > 0) return fromNode;

	return undefined;
}

export interface SupabaseEnv {
	url: string;
	anonKey: string;
}

/**
 * URL e chave pública, ou `null` quando o Supabase não está configurado.
 *
 * `null` — e não uma exceção — porque "não configurado" é um estado previsto:
 * um clone que só quer ler a documentação não precisa de banco (§30). Quem
 * chama decide se a ausência é um erro **naquele** caminho.
 */
export function getSupabaseEnv(): SupabaseEnv | null {
	// `PUBLIC_` é o prefixo que o Astro exige para expor uma variável ao
	// navegador. As duas grafias são aceitas para que o mesmo `.env` sirva ao
	// servidor e ao cliente sem duplicar valores.
	const url = readEnv('PUBLIC_SUPABASE_URL') ?? readEnv('SUPABASE_URL');
	const anonKey = readEnv('PUBLIC_SUPABASE_ANON_KEY') ?? readEnv('SUPABASE_ANON_KEY');

	if (!url || !anonKey) return null;
	return { url, anonKey };
}

/** Atalho legível para os guardas de §30. */
export function isSupabaseConfigured(): boolean {
	return getSupabaseEnv() !== null;
}

/**
 * A chave de serviço — **somente no servidor** (§21, §32).
 *
 * A guarda abaixo é a única linha deste módulo que precisa estar certa. Sem ela,
 * uma importação descuidada de `admin.ts` a partir de uma ilha React colocaria
 * uma chave que ignora toda a RLS dentro do bundle do navegador, e nenhuma
 * revisão de código pegaria isso olhando o diff — o vazamento aconteceria no
 * build.
 *
 * `import.meta.env.SSR` é `false` no bundle do cliente; a checagem por `window`
 * cobre o caso de o módulo chegar ao navegador por outro empacotador.
 */
export function getServiceRoleKey(): string | null {
	const isBrowser =
		typeof window !== 'undefined' ||
		(import.meta as unknown as { env?: { SSR?: boolean } }).env?.SSR === false;

	if (isBrowser) {
		throw new Error(
			'SUPABASE_SERVICE_ROLE_KEY não pode ser lida no navegador. ' +
				'Use o cliente de src/lib/supabase/client.ts ou server.ts.'
		);
	}

	// Sem prefixo `PUBLIC_` aceito aqui, de propósito: `PUBLIC_` é exatamente o
	// que faria o Vite inlinar o valor no bundle.
	return readEnv('SUPABASE_SERVICE_ROLE_KEY') ?? null;
}
