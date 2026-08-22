/**
 * Aplica a retenção da telemetria (§27).
 *
 * `pg_cron` não existe no Supabase Free (§4), então a poda precisa de um gatilho
 * externo: este script, chamado por um agendador do CI ou à mão. Deixá-la
 * dependente de um recurso pago seria escrever uma retenção que nunca roda.
 *
 * Uso:
 *
 *     npm run db:prune            # 30 dias, o padrão de §27
 *     npm run db:prune -- 90      # outra janela
 *
 * Exige `SUPABASE_SERVICE_ROLE_KEY` no ambiente: a função é `security definer` e
 * a tabela não concede delete a mais ninguém.
 */

import { pruneTelemetry } from '../src/lib/supabase/admin';
import { isSupabaseConfigured } from '../src/lib/supabase/env';

const DEFAULT_RETENTION_DAYS = 30;

function parseRetention(argument: string | undefined): number {
	if (argument === undefined) return DEFAULT_RETENTION_DAYS;

	const days = Number.parseInt(argument, 10);
	if (!Number.isInteger(days) || days < 1) {
		console.error(`[db:prune] janela inválida: ${argument}. Informe um número de dias >= 1.`);
		process.exit(1);
	}
	return days;
}

async function main(): Promise<void> {
	if (!isSupabaseConfigured()) {
		console.error('[db:prune] Supabase não configurado. Defina SUPABASE_URL e SUPABASE_ANON_KEY.');
		process.exitCode = 1;
		return;
	}

	const days = parseRetention(process.argv[2]);
	const removed = await pruneTelemetry(days);

	if (removed === null) {
		// `null` distingue "não rodou" de "rodou e não apagou nada" — não medido
		// nunca é zero (ADR-0008). Um script que imprimisse "0 eventos removidos"
		// numa falha de conexão faria a retenção parecer em dia.
		console.error('[db:prune] a poda não foi executada. Verifique SUPABASE_SERVICE_ROLE_KEY.');
		process.exitCode = 1;
		return;
	}

	console.log(`[db:prune] ${removed} evento(s) de telemetria removido(s) (retenção: ${days} dias).`);
}

void main();
