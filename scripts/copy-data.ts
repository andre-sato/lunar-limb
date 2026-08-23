/**
 * Copia o diretório `data/` para `dist/data` após a build.
 *
 * O servidor Node (astro preview) roda a partir de `dist/`, então precisa
 * acessar os dados de identidade (hashes de senha, tokens de sessão) de lá.
 * Este script roda como pós-build para garantir que `dist/data` sempre tenha
 * os dados mais atualizados.
 */

import { cp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const projectRoot = process.cwd();
const sourceDir = path.join(projectRoot, 'data');
const targetDir = path.join(projectRoot, 'dist', 'data');

async function main() {
	if (!existsSync(sourceDir)) {
		console.log('ℹ️  Nenhum diretório data/ encontrado. Pulando cópia.');
		return;
	}

	try {
		await cp(sourceDir, targetDir, { recursive: true, force: true });
		console.log('✓ Dados copiados: data/ → dist/data/');
	} catch (error) {
		console.error('✗ Erro ao copiar dados:', error);
		process.exit(1);
	}
}

void main();
