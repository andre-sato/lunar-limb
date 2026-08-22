/**
 * Testes do schema, lidos direto do SQL (§34, §36).
 *
 * O que estes testes cobrem é diferente do que `supabase/tests/rls.test.sql`
 * cobre, e a divisão é deliberada:
 *
 * - **Aqui**, propriedades estruturais que podem ser verificadas sem banco:
 *   RLS habilitada em toda tabela, índice para cada caminho de consulta de §28,
 *   ausência de policy de escrita onde o append-only exige.
 * - **Lá**, o comportamento das policies com usuários de verdade.
 *
 * A separação importa porque estes rodam em qualquer clone, sem Docker, junto
 * com o resto de `npm test`. Um esquecimento de `enable row level security`
 * numa tabela nova aparece aqui, no mesmo segundo, e não só no CI — e RLS
 * esquecida é a falha mais cara que este schema pode ter.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { APPEND_ONLY_TABLES } from '../src/lib/supabase/types';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

/** Toda tabela do schema operacional (§6 a §15). */
const TABLES = [
	'profiles',
	'organizations',
	'organization_members',
	'projects',
	'audit_logs',
	'telemetry_events',
	'evaluation_runs',
	'evaluation_results',
	'healing_runs',
	'workspaces',
] as const;

let sql = '';
/** O SQL sem comentários — o que o Postgres de fato executa. */
let executable = '';
/** O executável sem os corpos `$$ ... $$`, isto é, só o nível de cima. */
let topLevel = '';
let files: string[] = [];

/**
 * Remove comentários de linha e de bloco.
 *
 * Sem isso, um teste que procura por um termo proibido encontra a própria
 * explicação de por que ele é proibido — e falha justamente no arquivo mais
 * bem documentado.
 */
function stripComments(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

/**
 * Remove os corpos de função (`$$ ... $$`).
 *
 * O que sobra é o que a migration executa diretamente. A distinção importa: um
 * `insert` dentro de um trigger é lógica de schema; um `insert` no nível de
 * cima é dado semeado no repositório.
 */
function stripFunctionBodies(source: string): string {
	return source.replace(/\$\$[\s\S]*?\$\$/g, ' ');
}

beforeAll(async () => {
	files = (await readdir(MIGRATIONS_DIR)).filter((file) => file.endsWith('.sql')).sort();

	const contents = await Promise.all(
		files.map((file) => readFile(path.join(MIGRATIONS_DIR, file), 'utf8'))
	);
	sql = contents.join('\n').toLowerCase();
	executable = stripComments(sql);
	topLevel = stripFunctionBodies(executable);
});

describe('migrations', () => {
	it('estão versionadas na ordem que a spec define', () => {
		// §18. A numeração é a da spec e não a de timestamp que o
		// `supabase migration new` gera — mudar isso reordenaria o schema.
		expect(files).toEqual([
			'001_profiles.sql',
			'002_organizations.sql',
			'003_organization_members.sql',
			'004_projects.sql',
			'005_audit_logs.sql',
			'006_telemetry.sql',
			'007_evaluations.sql',
			'008_healing.sql',
			'009_workspaces.sql',
			'010_rls.sql',
		]);
	});

	it('criam todas as tabelas do modelo de dados', () => {
		for (const table of TABLES) {
			expect(sql, `tabela ${table} ausente`).toContain(`create table if not exists public.${table}`);
		}
	});
});

describe('row level security', () => {
	// §17, §32: obrigatória. Uma tabela sem esta linha é multi-tenant só na
	// aplicação — e a aplicação não é o único caminho até o PostgREST.
	it.each(TABLES)('está habilitada em %s', (table) => {
		expect(sql).toContain(`alter table public.${table} enable row level security`);
	});

	it('não concede nada ao papel anônimo', () => {
		// A documentação é pública e estática; nada em `public` precisa ser
		// legível sem autenticação (§30).
		for (const table of TABLES) {
			expect(sql, `revoke ausente para ${table}`).toContain(
				`revoke all on public.${table} from anon`
			);
		}
	});

	it('só cria policies para usuários autenticados', () => {
		// Uma policy `to anon` — ou sem `to`, que vale para todos os papéis —
		// abriria a tabela para quem tem só a chave pública.
		const policies = sql.match(/create policy[\s\S]*?(?=\n\ncreate|\n--|\Z)/g) ?? [];
		expect(policies.length).toBeGreaterThan(0);

		for (const policy of policies) {
			expect(policy, `policy sem "to authenticated": ${policy.slice(0, 80)}`).toContain(
				'to authenticated'
			);
		}
	});
});

describe('append-only', () => {
	it.each(APPEND_ONLY_TABLES)('%s não concede update nem delete', (table) => {
		// §10 e §32. As policies ausentes já bastariam; o revoke é a defesa em
		// profundidade contra uma policy `for all` criada por engano depois.
		expect(sql).toMatch(
			new RegExp(`revoke\\s+(insert,\\s*)?update,\\s*delete on public\\.${table}`)
		);
	});

	it('a auditoria é protegida por trigger, e não só por policy', () => {
		// A chave de serviço ignora a RLS. Sem o trigger, o append-only da
		// auditoria seria uma promessa da aplicação sobre si mesma.
		expect(sql).toContain('create trigger audit_logs_append_only');
		expect(sql).toContain('append-only: update não é permitido');
	});

	it('a poda da auditoria exige declaração explícita', () => {
		expect(sql).toContain("current_setting('app.audit_prune', true)");
	});
});

describe('índices (§28)', () => {
	// Cada entrada é um caminho de consulta que a spec nomeia. §4 também pede o
	// contrário — não criar índice sem necessidade —, e por isso a lista é
	// exatamente a de §28, sem acréscimos.
	const expected: ReadonlyArray<[string, string]> = [
		['organization_members_user_id_idx', 'public.organization_members (user_id)'],
		['organization_members_organization_id_idx', 'public.organization_members (organization_id)'],
		['projects_organization_id_idx', 'public.projects (organization_id)'],
		['audit_logs_organization_created_idx', 'public.audit_logs (organization_id, created_at desc)'],
		['telemetry_events_project_created_idx', 'public.telemetry_events (project_id, created_at desc)'],
		['evaluation_runs_project_created_idx', 'public.evaluation_runs (project_id, started_at desc)'],
		['healing_runs_project_created_idx', 'public.healing_runs (project_id, started_at desc)'],
		['workspaces_project_idx', 'public.workspaces (project_id)'],
	];

	it.each(expected)('%s cobre %s', (name, target) => {
		expect(sql).toContain(`create index if not exists ${name}`);
		expect(sql).toContain(`on ${target}`);
	});
});

describe('Free Tier (§4)', () => {
	it('todo jsonb tem teto de tamanho', () => {
		// Sem teto, um `metadata` grande transforma a tabela de eventos no maior
		// consumo de disco do projeto — e o Free Tier tem 500 MB.
		const jsonbColumns = ['audit_logs', 'telemetry_events', 'evaluation_runs', 'evaluation_results'];
		for (const table of jsonbColumns) {
			expect(sql, `sem teto de metadata em ${table}`).toContain(
				`constraint ${table}_metadata_size check (octet_length(metadata::text)`
			);
		}
		expect(sql).toContain('constraint healing_runs_changes_size');
	});

	it('a telemetria tem retenção', () => {
		// §27: é a tabela de maior cardinalidade, e a que decide se o projeto cabe
		// no Free Tier.
		expect(sql).toContain('function public.prune_telemetry_events');
		expect(sql).toContain('retention_days integer default 30');
	});

	it('não depende de recursos de plano pago', () => {
		// §4 e §38. `pg_cron` e `pg_net` não existem no Free — uma retenção
		// agendada por eles nunca rodaria, e o sintoma seria o banco enchendo.
		expect(executable).not.toContain('pg_cron');
		expect(executable).not.toContain('pg_net');
		expect(executable).not.toContain('cron.schedule');
	});
});

describe('isolamento por organização (§17)', () => {
	it('a cadeia de acesso passa por organization_members', () => {
		expect(sql).toContain('function public.is_organization_member');
		expect(sql).toContain('function public.is_organization_admin');
		expect(sql).toContain('function public.can_access_project');
		expect(sql).toContain('function public.can_write_project');
	});

	it('as funções de RLS são security definer e estáveis', () => {
		// `security definer` corta a recursão de uma policy que consultaria a
		// própria tabela; `stable` deixa o Postgres avaliá-las uma vez por
		// consulta em vez de uma vez por linha.
		const helpers = sql.match(/create or replace function public\.(is_|can_|has_|shares_)[\s\S]*?\$\$;/g) ?? [];
		expect(helpers.length).toBeGreaterThanOrEqual(5);

		for (const helper of helpers) {
			expect(helper).toContain('security definer');
			expect(helper).toContain('stable');
			// Sem `set search_path`, uma função `security definer` pode ser levada a
			// executar código de um schema plantado pelo chamador.
			expect(helper).toContain('set search_path = public');
		}
	});

	it('editor não gerencia membros', () => {
		// §17 é explícito. As policies de `organization_members` só nomeiam admin.
		const memberPolicies =
			sql.match(/create policy organization_members_\w+[\s\S]*?;\n/g) ?? [];
		expect(memberPolicies.length).toBeGreaterThanOrEqual(4);

		for (const policy of memberPolicies) {
			if (policy.includes('_select_')) continue;
			expect(policy).toContain('is_organization_admin');
			expect(policy).not.toContain("'editor'");
		}
	});
});

describe('nenhum dado de usuário é commitado (§37)', () => {
	it('as migrations não semeiam linha nenhuma', () => {
		// Schema no Git, dados no Supabase (§18). Um `insert` no nível de cima
		// colocaria dado operacional no repositório — inclusive num clone público.
		//
		// Os `insert` que existem estão dentro de trigger (`handle_new_user`,
		// `handle_new_organization`) e são lógica de schema: eles reagem a um
		// cadastro, e não trazem dado nenhum junto com a migration.
		expect(topLevel).not.toMatch(/\binsert\s+into\b/);
	});
});

describe('testes de RLS (supabase/tests/rls.test.sql)', () => {
	let rlsTest = '';

	beforeAll(async () => {
		rlsTest = await readFile(path.resolve(process.cwd(), 'supabase/tests/rls.test.sql'), 'utf8');
	});

	it('o plano do pgTAP bate com o número de asserções', () => {
		// pgTAP compara as duas coisas em tempo de execução, e este teste antecipa
		// a comparação: um plano defasado só apareceria no CI, depois de subir um
		// Postgres inteiro. Acrescentar uma asserção e esquecer o plano é o erro
		// mais fácil de cometer neste arquivo.
		const plan = rlsTest.match(/select plan\((\d+)\);/);
		expect(plan, 'sem select plan(n)').not.toBeNull();

		const assertions = rlsTest.match(/^(?:select |	)(?:is|isnt|ok|throws_ok|lives_ok)\(/gm) ?? [];
		expect(Number(plan?.[1])).toBe(assertions.length);
	});

	it('cobre o cenário de isolamento que §34 torna obrigatório', () => {
		expect(rlsTest).toContain('User A NÃO acessa Project B');
		expect(rlsTest).toContain('User B NÃO acessa Project A');
	});
});
