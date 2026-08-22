/**
 * Cliente para o navegador (§22).
 *
 * Usa apenas `SUPABASE_ANON_KEY`, que é pública por natureza — o que protege os
 * dados é a RLS da migration 010, não o segredo da chave. É a mesma lógica da
 * chave Search-Only do Algolia já documentada no `.env.sample`: uma chave que
 * vai para o navegador precisa ser inofensiva no navegador.
 *
 * Este módulo nunca importa `admin.ts`. Se importasse, a chave de serviço
 * entraria no grafo de dependências do bundle do cliente.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseEnv } from './env';
import type { Database } from './types';

export type LunarSupabaseClient = SupabaseClient<Database>;

/**
 * Instância única por página.
 *
 * O cliente do Supabase mantém a sessão e um socket de refresh de token. Criar
 * um por componente produziria vários relógios de refresh disputando o mesmo
 * `localStorage`, e o sintoma disso é logout aleatório — difícil de reproduzir e
 * pior ainda de diagnosticar.
 */
let cached: LunarSupabaseClient | null = null;

/**
 * O cliente de navegador, ou `null` se o Supabase não estiver configurado.
 *
 * Devolver `null` é o que sustenta §30: uma ilha React que use isto pode se
 * esconder em vez de quebrar a página de documentação em volta dela.
 */
export function getBrowserClient(): LunarSupabaseClient | null {
	if (cached) return cached;

	const env = getSupabaseEnv();
	if (!env) return null;

	cached = createClient<Database>(env.url, env.anonKey, {
		auth: {
			// A sessão persiste e se renova sozinha: é o comportamento esperado de
			// uma aba aberta o dia inteiro na documentação.
			persistSession: true,
			autoRefreshToken: true,
			// O portal não usa magic link nem OAuth nesta fase (§24), então não há
			// token de recuperação chegando pela URL para ser detectado.
			detectSessionInUrl: false,
		},
	});

	return cached;
}

/** Só para os testes: descarta a instância memoizada. */
export function resetBrowserClient(): void {
	cached = null;
}

// ---------------------------------------------------------------------------
// Autenticação (§24)
// ---------------------------------------------------------------------------

export interface Credentials {
	email: string;
	password: string;
}

export interface AuthOutcome {
	ok: boolean;
	/** Mensagem pronta para a tela. Nunca contém token nem senha (§33). */
	error?: string;
	userId?: string;
}

/**
 * Erro de autenticação em forma segura de registrar.
 *
 * O objeto de erro do Supabase pode carregar o corpo da requisição, e o corpo de
 * um `signIn` contém a senha. Este redutor deixa passar só a mensagem (§32,
 * §33).
 */
function toAuthOutcome(error: { message: string } | null, userId?: string): AuthOutcome {
	if (error) return { ok: false, error: error.message };
	return { ok: true, userId };
}

function notConfigured(): AuthOutcome {
	return { ok: false, error: 'Autenticação indisponível: Supabase não configurado.' };
}

export async function signUp(credentials: Credentials, displayName?: string): Promise<AuthOutcome> {
	const client = getBrowserClient();
	if (!client) return notConfigured();

	const { data, error } = await client.auth.signUp({
		email: credentials.email,
		password: credentials.password,
		// O `display_name` chega ao trigger `handle_new_user` (migration 001) e
		// vira o profile. Sem ele, o trigger usa a parte local do e-mail.
		options: displayName ? { data: { display_name: displayName } } : undefined,
	});

	return toAuthOutcome(error, data.user?.id);
}

export async function signIn(credentials: Credentials): Promise<AuthOutcome> {
	const client = getBrowserClient();
	if (!client) return notConfigured();

	const { data, error } = await client.auth.signInWithPassword(credentials);
	return toAuthOutcome(error, data.user?.id);
}

export async function signOut(): Promise<AuthOutcome> {
	const client = getBrowserClient();
	if (!client) return notConfigured();

	const { error } = await client.auth.signOut();
	return toAuthOutcome(error);
}

/**
 * Dispara o e-mail de redefinição de senha (§24).
 *
 * O fluxo é o nativo do Supabase Auth: a aplicação não gera, não guarda e não
 * valida token de recuperação. Reimplementar isso seria escrever criptografia
 * para resolver um problema já resolvido.
 */
export async function requestPasswordReset(email: string, redirectTo?: string): Promise<AuthOutcome> {
	const client = getBrowserClient();
	if (!client) return notConfigured();

	const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
	return toAuthOutcome(error);
}
