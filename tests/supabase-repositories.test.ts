/**
 * Testes da camada de repositórios que não precisam de banco (§23, §31).
 *
 * Paginação, tradução de erro e degradação sem Supabase são lógica pura — e são
 * também o que aparece em toda listagem do portal. Testá-las aqui, sem Docker,
 * faz uma regressão nelas custar um segundo em vez de um pipeline inteiro.
 *
 * O comportamento das policies fica em `supabase/tests/rls.test.sql`, onde há um
 * Postgres de verdade para recusar as consultas.
 */

import { describe, expect, it, vi, afterEach } from 'vitest';
import type { PostgrestError } from '@supabase/supabase-js';
import {
	DEFAULT_PAGE_SIZE,
	MAX_PAGE_SIZE,
	RepositoryError,
	notConfigured,
	toPaginated,
	toRange,
	toRepositoryError,
	unwrap,
} from '../src/lib/repositories/shared';
import * as projects from '../src/lib/repositories/projects';
import * as audit from '../src/lib/repositories/audit';
import * as telemetry from '../src/lib/repositories/telemetry';
import * as profiles from '../src/lib/repositories/profiles';

function postgrestError(code: string, message = 'erro do banco'): PostgrestError {
	return { code, message, details: '', hint: '' } as PostgrestError;
}

describe('toRange', () => {
	it('usa o tamanho de página que §31 recomenda', () => {
		expect(toRange()).toEqual({ from: 0, to: 49, page: 0, pageSize: DEFAULT_PAGE_SIZE });
	});

	it('o intervalo é inclusivo nas duas pontas', () => {
		// O PostgREST inclui `to`. Um `to` calculado como `from + pageSize`
		// devolveria 51 linhas numa página de 50 — o clássico erro de um a mais.
		const range = toRange({ page: 2, pageSize: 10 });
		expect(range).toEqual({ from: 20, to: 29, page: 2, pageSize: 10 });
		expect(range.to - range.from + 1).toBe(10);
	});

	it('limita o tamanho ao teto', () => {
		// O tamanho vem da URL. Sem teto, `?pageSize=100000` é um `SELECT *` sem
		// filtro numa tabela de eventos (§31).
		expect(toRange({ pageSize: 100_000 }).pageSize).toBe(MAX_PAGE_SIZE);
	});

	it('corrige valores inválidos em vez de recusá-los', () => {
		// Parâmetro malformado em URL é ruído comum; devolver erro por isso troca
		// uma lista ligeiramente diferente do pedido por uma tela quebrada.
		expect(toRange({ page: -5 }).page).toBe(0);
		expect(toRange({ pageSize: 0 }).pageSize).toBe(DEFAULT_PAGE_SIZE);
		expect(toRange({ pageSize: -1 }).pageSize).toBe(DEFAULT_PAGE_SIZE);
		expect(toRange({ page: Number.NaN }).page).toBe(0);
		expect(toRange({ pageSize: Number.POSITIVE_INFINITY }).pageSize).toBe(DEFAULT_PAGE_SIZE);
		expect(toRange({ page: 1.9, pageSize: 10.7 })).toMatchObject({ page: 1, pageSize: 10 });
	});
});

describe('toPaginated', () => {
	const range = toRange({ pageSize: 2 });

	it('sem contagem, infere "há mais" da página cheia', () => {
		// Pedir `count: 'exact'` em toda listagem custaria um scan a mais por
		// consulta — caro justamente nas tabelas grandes (§31).
		const full = toPaginated({ data: [1, 2], error: null }, range);
		expect(full).toMatchObject({ total: null, hasMore: true });

		const partial = toPaginated({ data: [1], error: null }, range);
		expect(partial).toMatchObject({ total: null, hasMore: false });
	});

	it('com contagem, "há mais" vem do total', () => {
		expect(toPaginated({ data: [1, 2], error: null, count: 10 }, range).hasMore).toBe(true);
		expect(toPaginated({ data: [1, 2], error: null, count: 2 }, range).hasMore).toBe(false);
	});

	it('total ausente é null, nunca zero', () => {
		// ADR-0008: não medido é `null`. Um zero aqui faria "não perguntei quantos"
		// parecer "não há nenhum".
		expect(toPaginated({ data: [], error: null }, range).total).toBeNull();
		expect(toPaginated({ data: [], error: null, count: 0 }, range).total).toBe(0);
	});

	it('data nula vira lista vazia, não erro', () => {
		expect(toPaginated({ data: null, error: null }, range).items).toEqual([]);
	});

	it('propaga o erro do banco', () => {
		expect(() => toPaginated({ data: null, error: postgrestError('42501') }, range)).toThrow(
			RepositoryError
		);
	});
});

describe('toRepositoryError', () => {
	it.each([
		['23505', 'conflict'],
		['23503', 'not_found'],
		['23514', 'invalid_input'],
		['PGRST116', 'not_found'],
		['42501', 'forbidden'],
		['PGRST301', 'forbidden'],
		['XX000', 'unknown'],
	])('%s vira %s', (code, expected) => {
		expect(toRepositoryError(postgrestError(code)).code).toBe(expected);
	});

	it('não distingue "não existe" de "não é seu"', () => {
		// Distingui-los confirmaria a existência de um recurso de outra
		// organização — vazamento por código de status.
		const missing = toRepositoryError(postgrestError('PGRST116'));
		expect(missing.message).toBe('Recurso não encontrado.');
		expect(missing.message).not.toContain('erro do banco');
	});

	it('a mensagem de "sem permissão" não repete o SQL recusado', () => {
		// §33: a mensagem vai para a tela e para o log. O SQL recusado descreveria
		// o schema para quem não pode lê-lo.
		const forbidden = toRepositoryError(
			postgrestError('42501', 'permission denied for table audit_logs')
		);
		expect(forbidden.message).toBe('Sem permissão para esta operação.');
		expect(forbidden.message).not.toContain('audit_logs');
	});
});

describe('unwrap', () => {
	it('devolve os dados quando não há erro', () => {
		expect(unwrap({ data: { id: 'x' }, error: null })).toEqual({ id: 'x' });
	});

	it('linha ausente sem erro vira not_found', () => {
		// É o `.single()` que não encontrou nada. Devolver `null` adiante faria um
		// método tipado `Promise<Project>` entregar `null` em silêncio.
		expect(() => unwrap({ data: null, error: null })).toThrow(
			expect.objectContaining({ code: 'not_found' })
		);
	});
});

describe('degradação sem Supabase (§30)', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('notConfigured nomeia as variáveis que faltam', () => {
		const error = notConfigured();
		expect(error.code).toBe('not_configured');
		expect(error.message).toContain('SUPABASE_URL');
		expect(error.message).toContain('SUPABASE_ANON_KEY');
	});

	it('uma leitura sem cliente falha de forma reconhecível', async () => {
		// A rota que chama isto pode responder 503 em vez de 500 — a diferença
		// entre "o banco não está configurado" e "algo quebrou".
		await expect(projects.listForCurrentUser(null)).rejects.toMatchObject({
			code: 'not_configured',
		});
	});

	it('registrar auditoria sem cliente não lança', async () => {
		// Perder o registro é ruim; derrubar a operação que o originou é pior.
		await expect(audit.record(null, {
			organizationId: 'org',
			action: 'project.created',
			resourceType: 'project',
		})).resolves.toBeUndefined();
	});

	it('registrar telemetria sem cliente não lança', async () => {
		// Telemetria é observação, não funcionalidade: ela nunca pode entrar no
		// caminho crítico da leitura de documentação (ADR-0016).
		await expect(
			telemetry.record(null, { projectId: 'p', eventType: 'documentation.viewed' })
		).resolves.toBeUndefined();

		await expect(
			telemetry.recordBatch(null, [{ projectId: 'p', eventType: 'documentation.viewed' }])
		).resolves.toBeUndefined();
	});
});

describe('lote de telemetria', () => {
	it('limita o lote a 100 eventos', async () => {
		// Um lote sem teto é um payload sem teto — e §4 pede o contrário.
		const insert = vi.fn().mockResolvedValue({ error: null });
		const client = { from: () => ({ insert }) } as never;

		const events = Array.from({ length: 250 }, (_, index) => ({
			projectId: 'p',
			eventType: `evento.${index}`,
		}));

		await telemetry.recordBatch(client, events);

		expect(insert).toHaveBeenCalledTimes(1);
		expect(insert.mock.calls[0][0]).toHaveLength(100);
	});

	it('lote vazio não vai ao banco', async () => {
		const insert = vi.fn();
		const client = { from: () => ({ insert }) } as never;

		await telemetry.recordBatch(client, []);

		expect(insert).not.toHaveBeenCalled();
	});
});

describe('profiles.ensure (§25)', () => {
	/**
	 * Cliente mínimo com as duas formas de chamada que `ensure` faz: o `upsert`
	 * encadeado e o `select` do `get` seguinte.
	 *
	 * `upsertReturns` é o ponto do teste. Com `ignoreDuplicates`, o PostgREST não
	 * devolve linha nenhuma quando a linha já existia — `{ data: null, error:
	 * null }`, e não um erro.
	 */
	function clientWith(upsertReturns: unknown, existingRow: unknown) {
		return {
			from: () => ({
				upsert: () => ({
					select: () => ({ maybeSingle: async () => upsertReturns }),
				}),
				select: () => ({
					eq: () => ({ maybeSingle: async () => ({ data: existingRow, error: null }) }),
				}),
			}),
		} as never;
	}

	it('é idempotente: um profile que já existe é devolvido, não recusado', async () => {
		// O caminho normal. O trigger `on_auth_user_created` já criou a linha, e
		// `ensure` existe justamente para ser chamado sem saber disso. Se ele
		// lançar aqui, a rede de segurança derruba o caso que ela deveria cobrir.
		const existing = { id: 'u1', display_name: 'Ana', avatar_url: null };
		const client = clientWith({ data: null, error: null }, existing);

		await expect(profiles.ensure(client, 'u1')).resolves.toEqual(existing);
	});

	it('propaga erro real do upsert', async () => {
		// A ausência de linha é esperada; um erro do banco não é.
		const client = clientWith({ data: null, error: postgrestError('42501') }, null);

		await expect(profiles.ensure(client, 'u1')).rejects.toMatchObject({ code: 'forbidden' });
	});
});

describe('profiles.updateCurrent sem sessão', () => {
	it('falha com um código que o chamador reconhece', async () => {
		// Um `Error` cru não tem `code`, cai no ramo desconhecido de quem mapeia
		// erro para status, e "não está logado" chega ao cliente como 500.
		const client = { auth: { getUser: async () => ({ data: { user: null } }) } } as never;

		await expect(profiles.updateCurrent(client, { display_name: 'Ana' })).rejects.toMatchObject({
			code: 'forbidden',
		});
	});
});
