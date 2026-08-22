/**
 * Repositório de profiles (§6, §23, §25).
 *
 * O profile é criado pelo trigger `on_auth_user_created` (migration 001). Este
 * módulo lê e atualiza; a única escrita de criação que ele oferece é o `ensure`
 * idempotente que §25 pede.
 */

import type { LunarSupabaseClient } from '../supabase/server';
import type { Profile } from '../supabase/types';
import { RepositoryError, notConfigured, toRepositoryError, unwrap } from './shared';

const TABLE = 'profiles';

/** O profile do usuário autenticado, ou `null` se não houver sessão. */
export async function getCurrent(client: LunarSupabaseClient | null): Promise<Profile | null> {
	if (!client) throw notConfigured();

	const { data: auth } = await client.auth.getUser();
	if (!auth.user) return null;

	return get(client, auth.user.id);
}

/**
 * Um profile por id.
 *
 * Devolve `null` para ausente **e** para invisível — a RLS
 * (`profiles_select_self_or_co_member`) esconde quem não compartilha
 * organização, e distinguir os dois casos revelaria que a conta existe.
 */
export async function get(
	client: LunarSupabaseClient | null,
	userId: string
): Promise<Profile | null> {
	if (!client) throw notConfigured();

	const { data, error } = await client.from(TABLE).select('*').eq('id', userId).maybeSingle();

	if (error) throw toRepositoryError(error);
	return data;
}

/**
 * Cria o profile se ele ainda não existir (§25).
 *
 * Idempotente por construção: `upsert` com `ignoreDuplicates` não sobrescreve o
 * que o trigger já escreveu. Existe como rede de segurança para contas criadas
 * antes da migration 001 — não como caminho normal de cadastro.
 */
export async function ensure(
	client: LunarSupabaseClient | null,
	userId: string,
	displayName?: string
): Promise<Profile | null> {
	if (!client) throw notConfigured();

	// Sem `unwrap` aqui, e a razão é o próprio `ignoreDuplicates`: quando a linha
	// já existe, o PostgREST não devolve linha nenhuma — `{ data: null, error:
	// null }`. Para `unwrap` isso é `not_found`, e o resultado seria uma função
	// idempotente que lança exatamente no caso que ela existe para tolerar.
	const { error } = await client
		.from(TABLE)
		.upsert({ id: userId, display_name: displayName ?? null }, { ignoreDuplicates: true })
		.select()
		.maybeSingle();

	// Erro do banco continua sendo erro: o que é esperado é a ausência de linha,
	// não a falha da escrita.
	if (error) throw toRepositoryError(error);

	return get(client, userId);
}

export interface ProfileUpdate {
	display_name?: string | null;
	avatar_url?: string | null;
}

/**
 * Atualiza o próprio profile.
 *
 * Não recebe `userId`: a policy `profiles_update_self` só permite a própria
 * linha, e um parâmetro que o banco vai ignorar é um convite a acreditar que
 * editar o profile de outro é possível.
 */
export async function updateCurrent(
	client: LunarSupabaseClient | null,
	patch: ProfileUpdate
): Promise<Profile> {
	if (!client) throw notConfigured();

	const { data: auth } = await client.auth.getUser();
	// `RepositoryError`, e não um `Error` cru: quem chama distingue os casos pelo
	// `code`. Um erro sem `code` cai no ramo desconhecido e vira 500 — "não está
	// logado" relatado como falha do servidor.
	if (!auth.user) throw new RepositoryError('forbidden', 'Sem sessão para atualizar o profile.');

	return unwrap(
		await client.from(TABLE).update(patch).eq('id', auth.user.id).select().single()
	);
}

/** Profiles de vários ids de uma vez — para listas de membros. */
export async function listByIds(
	client: LunarSupabaseClient | null,
	userIds: readonly string[]
): Promise<Profile[]> {
	if (!client) throw notConfigured();
	// `in` com lista vazia gera SQL inválido no PostgREST; a lista vazia tem
	// resposta óbvia e não precisa de ida ao banco.
	if (userIds.length === 0) return [];

	return unwrap(await client.from(TABLE).select('*').in('id', [...userIds]));
}
