/**
 * Cliente autenticado do lado do servidor (§22).
 *
 * Roda com a chave pública e **com a sessão do usuário** — ou seja, sujeito à
 * RLS. É este o cliente que rotas de API e páginas com renderização no servidor
 * devem usar: a resposta que ele devolve é exatamente a que aquele usuário tem
 * direito de ver, sem a rota precisar lembrar de filtrar por organização.
 *
 * A alternativa — usar `admin.ts` no servidor e filtrar na aplicação — funciona
 * até a primeira rota que esquece o filtro. E o `where` esquecido numa rota de
 * chave de serviço não devolve zero linhas: devolve as de todo mundo.
 */

import { createServerClient, parseCookieHeader, type CookieOptions } from '@supabase/ssr';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { getSupabaseEnv } from './env';
import type { Database, OrganizationRole } from './types';

export type LunarSupabaseClient = SupabaseClient<Database>;

/**
 * O contrato mínimo de que precisamos do Astro.
 *
 * Tipado à mão em vez de importado de `astro`: mantém este módulo testável em
 * `vitest` puro, do mesmo jeito que o resto de `src/lib` já é. O formato é o do
 * `APIContext` do Astro, então uma rota passa `Astro` ou o contexto direto.
 */
export interface ResponseCookies {
	set(name: string, value: string, options?: CookieOptions): void;
}

export interface ServerContext {
	/** A requisição — é dela que saem os cookies de entrada. */
	request: Request;
	/** Onde os cookies renovados são escritos. */
	cookies: ResponseCookies;
}

/**
 * Cliente ligado aos cookies desta requisição, ou `null` sem configuração.
 *
 * Não é memoizado, e não pode ser: um cliente por processo compartilharia a
 * sessão da primeira requisição com todas as seguintes. Num servidor com várias
 * pessoas conectadas, isso serve os dados de uma para outra — a falha exata que
 * a RLS existe para tornar impossível, reintroduzida acima dela.
 */
export function getServerClient(context: ServerContext): LunarSupabaseClient | null {
	const env = getSupabaseEnv();
	if (!env) return null;

	return createServerClient<Database>(env.url, env.anonKey, {
		cookies: {
			// `getAll` e `setAll`, e não `get`/`set`/`remove`: a sessão pode ocupar
			// vários cookies quando o token é grande, e a API por nome não dá conta
			// de reagrupar os pedaços — quem lê um pedaço só lê um token truncado.
			getAll: () =>
				parseCookieHeader(context.request.headers.get('cookie') ?? '').map((cookie) => ({
					name: cookie.name,
					value: cookie.value ?? '',
				})),
			setAll: (cookies) => {
				for (const { name, value, options } of cookies) {
					context.cookies.set(name, value, {
						...options,
						// O cookie de sessão não tem por que ser legível por JavaScript:
						// `httpOnly` tira o token do alcance de um XSS.
						httpOnly: true,
						sameSite: 'lax',
						secure: import.meta.env?.PROD ?? true,
						path: '/',
					});
				}
			},
		},
	});
}

/**
 * O usuário autenticado, ou `null`.
 *
 * Usa `getUser()` e não `getSession()`. A diferença é de segurança, não de
 * conveniência: `getSession()` devolve o que está no cookie sem validá-lo, e o
 * cookie chega pela requisição — quer dizer, pelo cliente. `getUser()` verifica
 * o token contra o servidor de Auth antes de responder.
 */
export async function getCurrentUser(context: ServerContext): Promise<User | null> {
	const client = getServerClient(context);
	if (!client) return null;

	try {
		const { data, error } = await client.auth.getUser();
		if (error) {
			// §33: falha de autenticação é registrada; o token, nunca.
			console.warn('[supabase] falha de autenticação:', error.message);
			return null;
		}
		return data.user ?? null;
	} catch (error) {
		// §30: o Supabase fora do ar não pode derrubar a página. Sem usuário, a
		// documentação continua servida — o que quebra é só o que depende de login.
		console.error('[supabase] indisponível ao resolver o usuário:', (error as Error).message);
		return null;
	}
}

/**
 * O papel do usuário atual numa organização, ou `null` se não for membro.
 *
 * Serve à UI — esconder um botão que o banco recusaria de qualquer jeito. Não
 * serve para autorizar: quem autoriza é a RLS.
 */
export async function getOrganizationRole(
	context: ServerContext,
	organizationId: string
): Promise<OrganizationRole | null> {
	const client = getServerClient(context);
	if (!client) return null;

	const { data, error } = await client.rpc('current_organization_role', {
		org_id: organizationId,
	});

	if (error) {
		console.warn('[supabase] falha ao resolver papel:', error.message);
		return null;
	}

	return (data as OrganizationRole | null) ?? null;
}
